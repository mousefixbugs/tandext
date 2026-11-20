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

const detectionCache = new Map<string, { payload: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

const BANNED_CLICHES = [
  "transformative",
  "rapidly emerging",
  "ever-evolving",
  "paving the way",
  "delve",
  "delving",
  "tapestry",
  "testament",
  "crucial",
  "vital",
  "pivotal",
  "realm",
  "landscape",
  "foster",
  "fostering",
  "leverage",
  "leveraging",
  "holistic",
  "underscores",
  "highlighting the importance",
  "plays a crucial role",
  "plays a vital role",
  "in today's fast-paced",
  "in conclusion",
  "furthermore",
  "moreover",
  "additionally",
  "moral compass",
  "fledgling innovators",
  "erode trust",
  "equally important is",
  "double-edged sword",
  "game-changer",
  "seamlessly",
  "intricate",
  "myriad",
  "plethora",
  "beacon",
  "catalyst",
  "nuanced",
  "multifaceted",
  "paradigm",
  "synergy",
];

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function postJson(
  hostname: string,
  path: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 28000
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

function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\n+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

interface StylometricProfile {
  aiScore: number;
  cv: number;
  clicheCount: number;
  contractionRate: number;
  openerDiversity: number;
  tricolonCount: number;
  sentenceCount: number;
  foundCliches: string[];
}

function computeStylometricProfile(text: string): StylometricProfile {
  const sentences = splitSentences(text);
  const lengths = sentences.map(s => countWords(s)).filter(n => n > 0);
  const n = lengths.length;
  const mean = n > 0 ? lengths.reduce((a, b) => a + b, 0) / n : 15;
  const variance = n > 1 ? lengths.reduce((sum, len) => sum + Math.pow(len - mean, 2), 0) / n : 0;
  const stdDev = Math.sqrt(variance);
  const cv = mean > 0 ? stdDev / mean : 0;

  const lower = text.toLowerCase();
  const foundCliches: string[] = [];
  for (const phrase of BANNED_CLICHES) {
    if (lower.includes(phrase)) foundCliches.push(phrase);
  }

  const words = countWords(text);
  const contractionMatches = text.match(/\b[a-z]+(?:'|\u2019)(?:t|s|re|ve|ll|d|m)\b/gi) ?? [];
  const contractionRate = words > 0 ? (contractionMatches.length / words) * 100 : 0;

  const openers = sentences.map(s => {
    const first = s.replace(/^["'(\[]+/, "").split(/\s+/)[0]?.toLowerCase() ?? "";
    return first;
  }).filter(Boolean);
  const uniqueOpeners = new Set(openers);
  const openerDiversity = openers.length > 0 ? uniqueOpeners.size / openers.length : 1;

  const tricolonMatches = text.match(/\b[a-z]{4,},\s+[a-z]{4,},\s+and\s+[a-z]{4,}\b/gi) ?? [];

  let score = 52;
  if (cv < 0.22) score += 26;
  else if (cv < 0.30) score += 18;
  else if (cv < 0.38) score += 8;
  else if (cv >= 0.48) score -= 24;
  else if (cv >= 0.40) score -= 16;

  score += Math.min(28, foundCliches.length * 7);

  if (contractionRate < 0.35) score += 13;
  else if (contractionRate >= 1.5) score -= 18;
  else if (contractionRate >= 0.8) score -= 12;

  if (openerDiversity < 0.65 && openers.length >= 4) score += 10;
  else if (openerDiversity >= 0.88 && openers.length >= 4) score -= 7;

  score += Math.min(14, tricolonMatches.length * 6);

  const shortSentences = lengths.filter(l => l <= 9).length;
  const longSentences = lengths.filter(l => l >= 18).length;
  if (shortSentences >= 1 && longSentences >= 1 && n >= 3) {
    score -= 10;
  } else if (n >= 4 && shortSentences === 0) {
    score += 10;
  }

  const clamped = Math.max(4, Math.min(98, Math.round(score)));
  return {
    aiScore: clamped,
    cv: Number(cv.toFixed(3)),
    clicheCount: foundCliches.length,
    contractionRate: Number(contractionRate.toFixed(2)),
    openerDiversity: Number(openerDiversity.toFixed(2)),
    tricolonCount: tricolonMatches.length,
    sentenceCount: n,
    foundCliches,
  };
}

function enforceHumanCadence(text: string): string {
  let out = text;

  const contractions: Array<[RegExp, string]> = [
    [/\bdo not\b/gi, "don't"],
    [/\bdoes not\b/gi, "doesn't"],
    [/\bdid not\b/gi, "didn't"],
    [/\bcannot\b/gi, "can't"],
    [/\bcan not\b/gi, "can't"],
    [/\bwill not\b/gi, "won't"],
    [/\bwould not\b/gi, "wouldn't"],
    [/\bcould not\b/gi, "couldn't"],
    [/\bshould not\b/gi, "shouldn't"],
    [/\bit is\b/gi, "it's"],
    [/\bthat is\b/gi, "that's"],
    [/\bthere is\b/gi, "there's"],
    [/\bthey are\b/gi, "they're"],
    [/\bwe are\b/gi, "we're"],
    [/\byou are\b/gi, "you're"],
    [/\bhave not\b/gi, "haven't"],
    [/\bhas not\b/gi, "hasn't"],
    [/\bis not\b/gi, "isn't"],
    [/\bare not\b/gi, "aren't"],
  ];

  for (const [pattern, replacement] of contractions) {
    out = out.replace(pattern, match => {
      if (match[0] && match[0] === match[0].toUpperCase()) {
        return replacement[0].toUpperCase() + replacement.slice(1);
      }
      return replacement;
    });
  }

  const clicheSwaps: Array<[RegExp, string]> = [
    [/\bFurthermore,\s*/gi, "On top of that, "],
    [/\bMoreover,\s*/gi, "Beyond that, "],
    [/\bAdditionally,\s*/gi, "Also, "],
    [/\bIn conclusion,\s*/gi, "At the end of the day, "],
    [/\bEqually important is\b/gi, "Just as vital is"],
    [/\btransformative\b/gi, "major"],
    [/\brapidly emerging\b/gi, "fast-growing"],
    [/\bever-evolving\b/gi, "fast-changing"],
    [/\bpaving the way for\b/gi, "opening doors for"],
    [/\bdelve into\b/gi, "dig into"],
    [/\bdelving into\b/gi, "digging into"],
    [/\btapestry of\b/gi, "mix of"],
    [/\btestament to\b/gi, "clear sign of"],
    [/\bunderscores\b/gi, "shows"],
    [/\bfoster\b/gi, "build"],
    [/\bfostering\b/gi, "building"],
    [/\bleverage\b/gi, "use"],
    [/\bleveraging\b/gi, "using"],
    [/\bmoral compass\b/gi, "clear ethical standards"],
    [/\bfledgling innovators\b/gi, "new founders"],
    [/\berode trust\b/gi, "break public trust"],
  ];

  for (const [pattern, replacement] of clicheSwaps) {
    out = out.replace(pattern, replacement);
  }

  const paragraphs = out.split(/\n\s*\n+/);
  const reshaped = paragraphs.map(para => {
    const sents = splitSentences(para);
    if (sents.length < 2) return para;

    const result: string[] = [];
    for (let i = 0; i < sents.length; i++) {
      const s = sents[i];
      const w = countWords(s);
      if (w >= 24 && i % 2 === 1) {
        const splitMatch = s.match(/^(.{35,}?),\s+(and|but|while|which|so|yet)\s+(.{25,})$/i);
        if (splitMatch) {
          const part1 = splitMatch[1].trim() + ".";
          const conn = splitMatch[2].toLowerCase();
          const rest = splitMatch[3].trim();
          const starter =
            conn === "and" ? "Plus, " :
            conn === "but" ? "Still, " :
            conn === "while" ? "Meanwhile, " :
            conn === "so" ? "Because of that, " :
            conn === "yet" ? "Even so, " : "That ";
          const secondSentence = starter + rest[0].toLowerCase() + rest.slice(1);
          result.push(part1, secondSentence);
          continue;
        }
      }
      result.push(s);
    }
    return result.join(" ");
  });

  return reshaped.join("\n\n");
}

function buildHumanizePrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  critique?: string
): string {
  const minWords = Math.max(6, Math.round(targetWords * 0.94));
  const maxWords = Math.max(12, Math.round(targetWords * 1.15));

  const toneGuide =
    tone === "Casual"
      ? "Write like a real person talking candidly—conversational, direct, using natural contractions (it's, don't, they're, we've) and everyday words."
      : tone === "Academic"
      ? "Write like a seasoned human scholar—clear, direct, and grounded in concrete phrasing without stiff filler or robotic transitions."
      : "Write like a sharp human feature writer—clear, direct, unpretentious, and natural. Use contractions where they sound right and favor plain verbs over abstract nouns.";

  const lines = [
    "Rewrite the user's text so it sounds genuinely human-written and passes strict forensic AI detectors. " + toneGuide,
    "Non-negotiable rules:",
    "1. FULL LENGTH PRESERVATION: Input has " + targetWords + " words. Output MUST be " + minWords + " to " + maxWords + " words. Keep every detail and argument intact—never summarize or cut paragraphs.",
    "2. HIGH BURSTINESS (EXTREME RHYTHM VARIETY): Alternate sharply between short 4–8 word punchy sentences and longer 18–28 word sentences. Never write three medium-length sentences in a row.",
    "3. DEEP STRUCTURAL REWRITE: Flip passive/active clauses, change how every sentence starts, and break symmetrical 'A, B, and C' lists.",
    "4. ZERO AI CLICHES: Never use words like transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, or moral compass.",
    "5. OUTPUT ONLY THE REWRITTEN TEXT: No title, no intro, no commentary, no quotation marks.",
  ];

  if (critique) {
    lines.push("EDITORIAL FIX REQUIRED: " + critique);
  }

  return lines.join("\n");
}

export async function handleHumanize(request: Request, key: string | undefined): Promise<Response> {
  try {
    return await humanize(request, key);
  } catch (err) {
    return json({ error: "Server exception: " + (err instanceof Error ? err.message : "Unknown error") }, 500);
  }
}

async function callGemini(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0
): Promise<{ text?: string; error?: string; quotaHit?: boolean }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const res = await postJson(
      GEMINI_HOST,
      path,
      {},
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: {
          maxOutputTokens: 8192,
          temperature,
          topP: 0.96,
        },
      },
      26000
    );
    if (res.status === 429) {
      return { error: "Gemini rate limit", quotaHit: true };
    }
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini " + model + " (" + res.status + ")" };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const text = payload.candidates?.at(0)?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini empty output" };
  } catch (err) {
    return { error: "Gemini error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function callGroqModel(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  seed?: number,
  maxTokens = 3200
): Promise<{ text?: string; error?: string; rateLimited?: boolean }> {
  try {
    const payloadObj: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userText },
      ],
      temperature,
      max_tokens: maxTokens,
    };
    if (typeof seed === "number") {
      payloadObj.seed = seed;
    } else {
      payloadObj.frequency_penalty = 0.35;
      payloadObj.presence_penalty = 0.25;
    }

    const res = await postJson(
      GROQ_HOST,
      "/openai/v1/chat/completions",
      { Authorization: "Bearer " + apiKey },
      payloadObj,
      26000
    );
    if (res.status === 429 || res.status === 413) {
      return { error: "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120), rateLimited: true };
    }
    if (res.status < 200 || res.status >= 300) {
      return { error: "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120) };
    }
    const payload = groqResponse.parse(JSON.parse(res.body));
    const text = payload.choices?.at(0)?.message?.content?.trim();
    return text ? { text } : { error: "Groq returned empty text." };
  } catch (err) {
    return { error: "Groq error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function generateBestDraft(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    // Use llama-3.3-70b-versatile (high 12,000+ TPM limit) and llama-3.1-8b-instant (high TPM backup)
    const primary = await callGroqModel("llama-3.3-70b-versatile", groqKey, systemPrompt, userText, temperature, undefined, 2800);
    if (primary.text) return { text: primary.text, errors };
    if (primary.error) errors.push(primary.error);

    const fastBackup = await callGroqModel("llama-3.1-8b-instant", groqKey, systemPrompt, userText, temperature, undefined, 2800);
    if (fastBackup.text) return { text: fastBackup.text, errors };
    if (fastBackup.error) errors.push(fastBackup.error);
  }

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, userText, temperature);
    if (g3.text) return { text: g3.text, errors };
    if (g3.error) errors.push(g3.error);

    if (!g3.quotaHit) {
      const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, userText, temperature);
      if (g3Lite.text) return { text: g3Lite.text, errors };
      if (g3Lite.error) errors.push(g3Lite.error);
    }
  }

  return { errors };
}

async function humanize(request: Request, key: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = rewriteSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters and a Natural, Casual, or Academic tone." }, 400);

  const geminiKey = (key || process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  if (!geminiKey && !groqKey) {
    return json({ error: "No API key found in Vercel environment variables (GROQ_API_KEY or GEMINI_API_KEY)." }, 503);
  }

  const inputWords = countWords(parsed.data.text);
  const prompt1 = buildHumanizePrompt(parsed.data.tone, inputWords);
  const pass1 = await generateBestDraft(groqKey, geminiKey, prompt1, parsed.data.text, 1.0);

  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed. Please try again." }, 502);
  }

  let bestText = enforceHumanCadence(pass1.text);
  let bestProfile = computeStylometricProfile(bestText);

  // Run at most 1 compact polish pass if stylometric AI score is still >= 24% or length dropped below 86%
  const minAllowedWords = Math.round(inputWords * 0.86);
  if (bestProfile.aiScore >= 24 || (inputWords >= 30 && countWords(bestText) < minAllowedWords)) {
    const issues: string[] = [];
    if (inputWords >= 30 && countWords(bestText) < minAllowedWords) {
      issues.push("Output has " + countWords(bestText) + " words; expand back to ~" + inputWords + " words without skipping points.");
    }
    if (bestProfile.cv < 0.44) {
      issues.push("Sentence lengths are too uniform (CV=" + bestProfile.cv + "); add short 4–7 word sentences alongside longer 20+ word sentences.");
    }
    if (bestProfile.foundCliches.length > 0) {
      issues.push("Remove AI buzzwords: " + bestProfile.foundCliches.slice(0, 5).join(", ") + ".");
    }
    if (bestProfile.contractionRate < 0.8) {
      issues.push("Use more natural contractions (it's, don't, they're, can't).");
    }

    const prompt2 = buildHumanizePrompt(parsed.data.tone, inputWords, issues.join(" "));
    const pass2 = await generateBestDraft(groqKey, geminiKey, prompt2, bestText, 1.02);
    if (pass2.text) {
      const candidateText = enforceHumanCadence(pass2.text);
      const candidateProfile = computeStylometricProfile(candidateText);
      const candidateLenOk = inputWords < 30 || countWords(candidateText) >= minAllowedWords;
      const bestLenOk = inputWords < 30 || countWords(bestText) >= minAllowedWords;
      if ((candidateLenOk && !bestLenOk) || (candidateLenOk === bestLenOk && candidateProfile.aiScore < bestProfile.aiScore)) {
        bestText = candidateText;
        bestProfile = candidateProfile;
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

async function runDeterministicJudge(
  groqKey: string,
  geminiKey: string,
  text: string,
  style: StylometricProfile,
  seed: number
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const telemetry =
    "Stylometric metrics: burstiness_CV=" + style.cv +
    ", banned_cliches=" + style.clicheCount +
    ", contraction_rate=" + style.contractionRate + "%" +
    ", opener_diversity=" + style.openerDiversity +
    ", tricolon_lists=" + style.tricolonCount +
    ", baseline_ai=" + style.aiScore + "%.";

  const judgePrompt = [
    "You are a deterministic forensic AI writing detector. Score the text from 0 to 100 (0 = human, 100 = raw LLM).",
    telemetry,
    "Rules:",
    "- Uniform rhythm (CV < 0.32), low contractions (< 0.5%), or AI buzzwords -> score 82 to 97.",
    "- High burstiness (CV >= 0.42), natural contractions (>= 0.8%), varied sentence openers, and zero AI cliches -> score 8 to 24.",
    "Return ONLY valid JSON: {\"aiScore\": integer, \"summary\": \"1 short sentence\", \"sentences\": [{\"text\": \"...\", \"aiScore\": integer, \"note\": \"...\"}]} (max 4 sentences).",
  ].join("\n");

  const compactText = text.slice(0, 3500);
  let rawText: string | undefined;

  if (groqKey) {
    const gr = await callGroqModel("llama-3.3-70b-versatile", groqKey, judgePrompt, compactText, 0, seed, 900);
    rawText = gr.text;
    if (!rawText) {
      const grFast = await callGroqModel("llama-3.1-8b-instant", groqKey, judgePrompt, compactText, 0, seed, 900);
      rawText = grFast.text;
    }
  }

  if (!rawText && geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, judgePrompt, compactText, 0);
    rawText = g3.text;
  }

  if (!rawText) return null;

  try {
    const start = rawText.indexOf("{");
    const end = rawText.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(rawText.slice(start, end + 1)));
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
  const cached = detectionCache.get(normalizedKey);
  if (cached && cached.expiresAt > Date.now()) {
    return json(cached.payload);
  }

  const local = analyzeText(parsed.data.text);
  const style = computeStylometricProfile(parsed.data.text);
  const seed = deterministicHash(normalizedKey) % 2147483647;

  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();

  if (groqKey || geminiKey) {
    const judge = await runDeterministicJudge(groqKey, geminiKey, parsed.data.text, style, seed);
    if (judge) {
      const blendedAi = Math.max(4, Math.min(98, Math.round(style.aiScore * 0.55 + judge.ai * 0.45)));
      const verdict =
        blendedAi >= 65 ? "Likely AI-written" : blendedAi >= 35 ? "Mixed / Edited" : "Likely Human-written";
      const mappedSentences =
        judge.sentences && judge.sentences.length > 0
          ? judge.sentences.slice(0, 4).map(s => ({
              text: s.text,
              ai: Math.max(0, Math.min(100, Math.round(s.aiScore))),
              note: s.note,
            }))
          : local.sentences;

      const responsePayload = {
        ...local,
        ai: blendedAi,
        human: 100 - blendedAi,
        verdict,
        sentences: mappedSentences,
        source: "Tandext Forensic Engine · " + judge.summary,
      };
      detectionCache.set(normalizedKey, { payload: responsePayload, expiresAt: Date.now() + CACHE_TTL_MS });
      return json(responsePayload);
    }
  }

  const fallbackVerdict =
    style.aiScore >= 65 ? "Likely AI-written" : style.aiScore >= 35 ? "Mixed / Edited" : "Likely Human-written";
  const fallbackPayload = {
    ...local,
    ai: style.aiScore,
    human: 100 - style.aiScore,
    verdict: fallbackVerdict,
    source: "Tandext Stylometric Engine · Burstiness CV " + style.cv,
  };
  detectionCache.set(normalizedKey, { payload: fallbackPayload, expiresAt: Date.now() + CACHE_TTL_MS });
  return json(fallbackPayload);
}
