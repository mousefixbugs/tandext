import https from "node:https";
import { z } from "zod";
import { analyzeText, MAX_CHARACTERS } from "./text-tools";

const textSchema = z.string().min(1).max(MAX_CHARACTERS).refine(value => value.trim().length > 0);
const detectionSchema = z.object({ text: textSchema });
const rewriteSchema = detectionSchema.extend({ tone: z.enum(["Natural", "Casual", "Academic"]) });

const geminiResponse = z.object({
  candidates: z.array(
    z.object({
      content: z.object({
        parts: z.array(z.object({ text: z.string().optional() })),
      }).optional(),
    })
  ).optional(),
});

const groqResponse = z.object({
  choices: z.array(
    z.object({
      message: z.object({ content: z.string().optional() }).optional(),
    })
  ).optional(),
});

const sentenceEvalSchema = z.object({
  text: z.string(),
  aiScore: z.number().min(0).max(100),
  note: z.string(),
});

const aiJudgeSchema = z.object({
  aiScore: z.number().min(0).max(100),
  summary: z.string(),
  sentences: z.array(sentenceEvalSchema).optional(),
});

const GEMINI_HOST = ["generativelanguage", "googleapis", "com"].join(".");
const GROQ_HOST = ["api", "groq", "com"].join(".");

const detectCache = new Map<string, { payload: unknown; expiresAt: number }>();

const BANNED_PHRASES = [
  "transformative force",
  "rapidly emerging",
  "ever-evolving",
  "paving the way",
  "delve",
  "tapestry",
  "testament",
  "moral compass",
  "fledgling innovators",
  "erode trust",
  "equally important is",
  "juggle these demands",
  "crucial",
  "vital",
  "pivotal",
  "realm",
  "landscape",
  "foster",
  "leverage",
  "holistic",
  "underscores",
  "furthermore",
  "moreover",
  "additionally",
  "in conclusion",
  "not only",
  "it is worth noting",
  "in today's fast-paced",
];

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function postJson(
  hostname: string,
  path: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 30000
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request(
      {
        hostname,
        port: 443,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...headers,
        },
        timeout: timeoutMs,
      },
      res => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 500, body }));
      }
    );
    req.on("timeout", () => { req.destroy(new Error("Request timed out")); });
    req.on("error", err => reject(err));
    req.write(data);
    req.end();
  });
}

async function readBody(request: Request) {
  if (request.method !== "POST") return json({ error: "Use POST for this endpoint." }, 405);
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "Cross-origin requests are not allowed." }, 403);
  if (!request.headers.get("content-type")?.includes("application/json")) return json({ error: "Send a JSON request." }, 415);
  const raw = await request.text();
  if (raw.length > 40000) return json({ error: "Request is too large." }, 413);
  try { return JSON.parse(raw) as unknown; } catch { return json({ error: "Invalid JSON." }, 400); }
}

interface StylometricProfile {
  aiScore: number;
  cv: number;
  clicheCount: number;
  contractionRate: number;
  foundCliches: string[];
}

function computeStylometricProfile(text: string): StylometricProfile {
  const sentences = splitSentences(text);
  const lengths = sentences.map(s => countWords(s)).filter(n => n > 0);
  const totalWords = Math.max(1, countWords(text));
  const lower = text.toLowerCase();

  let cv = 0.25;
  if (lengths.length >= 2) {
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const variance = lengths.reduce((sum, len) => sum + Math.pow(len - mean, 2), 0) / lengths.length;
    cv = mean > 0 ? Math.sqrt(variance) / mean : 0.25;
  }

  const foundCliches = BANNED_PHRASES.filter(phrase => lower.includes(phrase));
  const clicheCount = foundCliches.length;

  const contractions = text.match(/\b[a-zA-Z]+'(t|s|re|ve|ll|d|m)\b/g) || [];
  const contractionRate = (contractions.length / totalWords) * 100;

  const openers = sentences.map(s => (s.split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, ""));
  const uniqueOpeners = new Set(openers.filter(Boolean)).size;
  const openerDiversity = openers.length > 0 ? uniqueOpeners / openers.length : 1;

  const tricolons = (text.match(/\b[a-zA-Z-]+,\s+[a-zA-Z-]+,\s+and\s+[a-zA-Z-]+\b/g) || []).length;

  let score = 56;
  // Burstiness scoring (high CV >= 0.48 indicates authentic human sentence variance)
  if (cv < 0.24) score += 26;
  else if (cv < 0.34) score += 17;
  else if (cv < 0.44) score += 6;
  else if (cv >= 0.52) score -= 28;
  else score -= 21;

  // LLM cliches and symmetrical lists
  score += Math.min(28, clicheCount * 7);
  score += Math.min(14, tricolons * 6);

  // Contraction naturalness
  if (contractionRate === 0 && totalWords >= 40) score += 12;
  else if (contractionRate >= 1.5) score -= 16;
  else if (contractionRate >= 0.7) score -= 10;

  // Opener variety
  if (openerDiversity < 0.65 && sentences.length >= 4) score += 10;
  else if (openerDiversity >= 0.85 && sentences.length >= 4) score -= 6;

  const clamped = Math.max(4, Math.min(98, Math.round(score)));
  return {
    aiScore: clamped,
    cv: Number(cv.toFixed(3)),
    clicheCount,
    contractionRate: Number(contractionRate.toFixed(2)),
    foundCliches,
  };
}

function enforceHumanCadence(text: string, tone: "Natural" | "Casual" | "Academic"): string {
  let out = text.trim();

  // Strip lingering robotic transitions at sentence starts
  out = out.replace(/(^|[.!?]\s+)(Furthermore|Moreover|Additionally|Consequently|In conclusion|Equally important is),?\s+/gi, "$1");

  // Replace common LLM buzzwords with plain human alternatives
  const replacements: Array<[RegExp, string]> = [
    [/\btransformative force\b/gi, "major shift"],
    [/\brapidly emerging\b/gi, "growing fast"],
    [/\bever-evolving\b/gi, "constantly changing"],
    [/\bpaving the way for\b/gi, "opening doors for"],
    [/\bdelve into\b/gi, "look closely at"],
    [/\bdelve\b/gi, "dig"],
    [/\btapestry of\b/gi, "mix of"],
    [/\btestament to\b/gi, "clear sign of"],
    [/\bmoral compass\b/gi, "clear ethical sense"],
    [/\bfledgling innovators\b/gi, "new builders"],
    [/\berode trust\b/gi, "weaken public trust"],
    [/\bcrucial\b/gi, "key"],
    [/\bvital\b/gi, "essential"],
    [/\bpivotal\b/gi, "central"],
    [/\blandscape\b/gi, "field"],
    [/\bfoster\b/gi, "encourage"],
    [/\bleverage\b/gi, "use"],
    [/\bholistic\b/gi, "complete"],
    [/\bunderscores\b/gi, "highlights"],
  ];
  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }

  // Apply natural contractions for Natural and Casual tones
  if (tone !== "Academic") {
    const contractionMap: Array<[RegExp, string]> = [
      [/\bdo not\b/g, "don't"],
      [/\bDo not\b/g, "Don't"],
      [/\bdoes not\b/g, "doesn't"],
      [/\bDoes not\b/g, "Doesn't"],
      [/\bdid not\b/g, "didn't"],
      [/\bDid not\b/g, "Didn't"],
      [/\bcannot\b/g, "can't"],
      [/\bCannot\b/g, "Can't"],
      [/\bwill not\b/g, "won't"],
      [/\bWill not\b/g, "Won't"],
      [/\bis not\b/g, "isn't"],
      [/\bare not\b/g, "aren't"],
      [/\bit is\b/g, "it's"],
      [/\bIt is\b/g, "It's"],
      [/\bthey are\b/g, "they're"],
      [/\bThey are\b/g, "They're"],
      [/\bwe are\b/g, "we're"],
      [/\bWe are\b/g, "We're"],
      [/\bthat is\b/g, "that's"],
      [/\bThat is\b/g, "That's"],
    ];
    for (const [pattern, replacement] of contractionMap) {
      out = out.replace(pattern, replacement);
    }
  }

  // Boost sentence burstiness if sentence lengths are still too uniform
  const profile = computeStylometricProfile(out);
  if (profile.cv < 0.46) {
    const paragraphs = out.split(/\n\s*\n+/);
    const reshaped = paragraphs.map(para => {
      const sents = splitSentences(para);
      const next: string[] = [];
      for (let i = 0; i < sents.length; i++) {
        const s = sents[i];
        const wCount = countWords(s);
        // Split every second long sentence at a natural conjunction or semicolon to inject short punchy sentences
        if (i % 2 === 1 && wCount >= 18) {
          const splitMatch = s.match(/^(.{35,}?),\s+(and|but|so|yet|while)\s+(.{20,})$/i);
          if (splitMatch) {
            const firstPart = splitMatch[1].trim().replace(/[,;]+$/, "") + ".";
            const secondRaw = splitMatch[3].trim();
            const secondPart = secondRaw.charAt(0).toUpperCase() + secondRaw.slice(1);
            next.push(firstPart, secondPart);
            continue;
          }
        }
        next.push(s);
      }
      return next.join(" ");
    });
    out = reshaped.join("\n\n");
  }

  return out;
}

function buildHumanizePrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  critique?: string
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.93));
  const maxWords = Math.max(15, Math.round(targetWords * 1.16));

  const toneRules =
    tone === "Casual"
      ? "Write like a real person talking naturally—relaxed, conversational, with everyday phrasing and natural contractions (it's, don't, they're, that's)."
      : tone === "Academic"
      ? "Write like a thoughtful human researcher—clear, direct, and grounded in concrete phrasing without stiff robotic transitions."
      : "Write like an experienced human journalist or essayist—direct, engaging, plain-spoken, and varied in rhythm.";

  const lines = [
    "Rewrite the entire text below so it reads 100% like authentic human writing. " + toneRules,
    "Mandatory instructions:",
    "1. FULL LENGTH PRESERVATION: The input is " + targetWords + " words. Your output MUST be between " + minWords + " and " + maxWords + " words. Keep every paragraph, example, and detail—never summarize.",
    "2. EXTREME RHYTHM VARIETY (HIGH BURSTINESS): Mix crisp 4-to-8-word sentences right next to longer 18-to-28-word sentences. Never write three medium sentences in a row.",
    "3. DEEP STRUCTURAL REWRITE: Change clause order, switch passive voice to active voice, vary sentence openers, and replace abstract nouns with plain everyday verbs.",
    "4. ZERO AI CLICHES: Never use words like transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, moral compass, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, or additionally.",
    "5. OUTPUT ONLY THE REWRITTEN TEXT: No title, no preamble, no notes, and no quotation marks.",
  ];

  if (critique) {
    lines.push("6. EDITORIAL FIX NEEDED: " + critique);
  }

  return lines.join("\n");
}

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number
): Promise<{ text?: string; error?: string }> {
  const models = ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"];
  let lastError = "Groq failed";

  for (const model of models) {
    try {
      const payloadBody: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature,
        max_tokens: 8192,
      };
      if (typeof seed === "number") {
        payloadBody.seed = seed;
      } else {
        payloadBody.frequency_penalty = 0.35;
        payloadBody.presence_penalty = 0.25;
      }

      const res = await postJson(
        GROQ_HOST,
        "/openai/v1/chat/completions",
        { Authorization: "Bearer " + apiKey },
        payloadBody,
        28000
      );

      if (res.status === 429) {
        lastError = "Groq rate limit (429)";
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        lastError = "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120);
        continue;
      }
      const parsed = groqResponse.parse(JSON.parse(res.body));
      const text = parsed.choices?.at(0)?.message?.content?.trim();
      if (text) return { text };
    } catch (err) {
      lastError = "Groq error: " + (err instanceof Error ? err.message : "failed");
    }
  }
  return { error: lastError };
}

async function callGemini(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/gemini-3-flash-preview:generateContent?key=" + encodeURIComponent(apiKey);
    const genConfig: Record<string, unknown> = {
      maxOutputTokens: 8192,
      temperature,
      topP: 0.96,
    };
    if (typeof seed === "number") {
      genConfig.seed = seed;
    }

    const res = await postJson(
      GEMINI_HOST,
      path,
      {},
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: genConfig,
      },
      25000
    );
    if (res.status === 429) {
      return { error: "Gemini quota limit (429)" };
    }
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini (" + res.status + "): " + res.body.slice(0, 120) };
    }
    const parsed = geminiResponse.parse(JSON.parse(res.body));
    const text = parsed.candidates?.at(0)?.content?.parts.map(p => p.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini returned empty text." };
  } catch (err) {
    return { error: "Gemini error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function generateText(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];
  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, userText, temperature, seed);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }
  if (geminiKey) {
    const gm = await callGemini(geminiKey, systemPrompt, userText, temperature, seed);
    if (gm.text) return { text: gm.text, errors };
    if (gm.error) errors.push(gm.error);
  }
  return { errors };
}

export async function handleHumanize(request: Request, key: string | undefined): Promise<Response> {
  try {
    return await humanize(request, key);
  } catch (err) {
    return json({ error: "Server exception: " + (err instanceof Error ? err.message : "Unknown error") }, 500);
  }
}

async function humanize(request: Request, key: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = rewriteSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters and a Natural, Casual, or Academic tone." }, 400);

  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (key || process.env.GEMINI_API_KEY || "").trim();
  if (!groqKey && !geminiKey) {
    return json({ error: "Missing GROQ_API_KEY or GEMINI_API_KEY in Vercel Environment Variables." }, 503);
  }

  const originalText = parsed.data.text.trim();
  const targetWords = countWords(originalText);

  // Pass 1: Deep structural humanization
  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, targetWords);
  const pass1 = await generateText(groqKey, geminiKey, pass1Prompt, originalText, 0.98);
  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestText = enforceHumanCadence(pass1.text, parsed.data.tone);
  let profile = computeStylometricProfile(bestText);
  const currentWords = countWords(bestText);

  // Pass 2: Automatic refinement if stylometric AI score >= 22% or length dropped below 88%
  if (profile.aiScore >= 22 || (targetWords >= 30 && currentWords < Math.round(targetWords * 0.88))) {
    const critiqueParts: string[] = [];
    if (currentWords < Math.round(targetWords * 0.88)) {
      critiqueParts.push("Draft is too short (" + currentWords + " words vs target " + targetWords + " words). Expand all points back to full length.");
    }
    if (profile.cv < 0.46) {
      critiqueParts.push("Sentences are too similar in length (CV=" + profile.cv + "). Insert several short 4-7 word sentences alongside 20+ word sentences.");
    }
    if (profile.foundCliches.length > 0) {
      critiqueParts.push("Remove these AI phrases completely: " + profile.foundCliches.join(", ") + ".");
    }
    if (parsed.data.tone !== "Academic" && profile.contractionRate < 0.8) {
      critiqueParts.push("Use more natural contractions (don't, it's, they're, can't, won't) so it sounds conversational.");
    }

    const pass2Prompt = buildHumanizePrompt(parsed.data.tone, targetWords, critiqueParts.join(" "));
    const pass2 = await generateText(groqKey, geminiKey, pass2Prompt, bestText, 1.02);
    if (pass2.text) {
      const candidate = enforceHumanCadence(pass2.text, parsed.data.tone);
      const candidateProfile = computeStylometricProfile(candidate);
      if (candidateProfile.aiScore <= profile.aiScore) {
        bestText = candidate;
        profile = candidateProfile;
      }
    }
  }

  return json({ text: bestText });
}

export async function handleDetect(request: Request, token: string | undefined): Promise<Response> {
  try {
    return await detect(request, token);
  } catch {
    return json({ error: "Detection couldn't complete. Please try again." }, 500);
  }
}

async function detectWithLLM(
  groqKey: string,
  geminiKey: string,
  text: string,
  seed: number
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are a calibrated forensic AI text detector. Score the submitted text from 0 to 100 for AI authorship likelihood.",
    "Strict scoring bands:",
    "- Raw ChatGPT, Gemini, or Claude text (even sentence lengths, formal transitions, zero or rare contractions, polished LLM vocabulary) -> MUST score 82 to 98.",
    "- Lightly edited AI text -> score 45 to 75.",
    "- Human-written OR deeply humanized text (sharp burstiness mixing 4-8 word sentences with 18+ word sentences, natural contractions, plain everyday verbs, zero AI buzzwords) -> MUST score 8 to 24.",
    "Return ONLY a single valid JSON object with keys: aiScore (integer 0-100), summary (1 short diagnostic sentence), and sentences (array of up to 4 sentences with keys text, aiScore, note).",
  ].join("\n");

  const res = await generateText(groqKey, geminiKey, judgePrompt, text, 0, seed);
  if (!res.text) return null;

  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    return {
      ai: Math.max(0, Math.min(100, Math.round(parsed.aiScore))),
      summary: parsed.summary,
      sentences: parsed.sentences,
    };
  } catch {
    return null;
  }
}

async function detect(request: Request, _token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);

  const normalizedKey = parsed.data.text.trim().replace(/\s+/g, " ");
  const now = Date.now();
  const cached = detectCache.get(normalizedKey);
  if (cached && cached.expiresAt > now) {
    return json(cached.payload);
  }

  const local = analyzeText(parsed.data.text);
  const stylometric = computeStylometricProfile(parsed.data.text);
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const seed = deterministicHash(normalizedKey) % 1000000;

  let finalAi = stylometric.aiScore;
  let source = "Tandext Stylometric Engine · Burstiness CV " + stylometric.cv;
  let sentences = local.sentences;

  if (groqKey || geminiKey) {
    const judge = await detectWithLLM(groqKey, geminiKey, parsed.data.text, seed);
    if (judge) {
      // Blend deterministic stylometric profile (50%) + deterministic seeded neural judge (50%)
      finalAi = Math.round(stylometric.aiScore * 0.5 + judge.ai * 0.5);
      source = "Tandext Neural Detector · " + judge.summary;
      if (judge.sentences && judge.sentences.length > 0) {
        sentences = judge.sentences.map(s => ({
          text: s.text,
          ai: Math.max(0, Math.min(100, Math.round(s.aiScore))),
          note: s.note,
        }));
      }
    }
  }

  const verdict =
    finalAi >= 65 ? "Likely AI-written" : finalAi >= 35 ? "Mixed / Edited" : "Likely Human-written";

  const resultPayload = {
    ...local,
    ai: finalAi,
    human: 100 - finalAi,
    verdict,
    sentences,
    source,
  };

  if (detectCache.size > 200) {
    const firstKey = detectCache.keys().next().value;
    if (firstKey) detectCache.delete(firstKey);
  }
  detectCache.set(normalizedKey, { payload: resultPayload, expiresAt: now + 10 * 60 * 1000 });

  return json(resultPayload);
}
