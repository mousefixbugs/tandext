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

const BANNED_PHRASES = [
  "transformative", "rapidly emerging", "ever-evolving", "paving the way",
  "delve", "delves", "delving", "tapestry", "testament", "crucial",
  "vital", "pivotal", "realm", "landscape", "foster", "fostering",
  "leverage", "leveraging", "holistic", "underscores", "highlighting",
  "furthermore", "moreover", "additionally", "in conclusion",
  "equally important", "moral compass", "fledgling", "erode trust",
  "seamless", "seamlessly", "cutting-edge", "game-changer", "robust",
  "intricate", "navigating the", "in today's digital age", "not only",
  "but also", "serves as a", "stands as a", "it is worth noting",
  "it is essential to", "plays a pivotal role", "plays a crucial role",
];

const detectionCache = new Map<string, { payload: unknown; expiresAt: number }>();

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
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

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

interface StylometricReport {
  score: number;
  cv: number;
  clicheCount: number;
  contractionRate: number;
  tricolonCount: number;
  openerRepeatRatio: number;
  reasons: string[];
}

function computeStylometricProfile(text: string): StylometricReport {
  const lower = text.toLowerCase();
  const words = countWords(text);
  const sentences = splitSentences(text);
  const lengths = sentences.map(s => countWords(s)).filter(n => n > 0);

  let cv = 0.25;
  if (lengths.length >= 2) {
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const variance = lengths.reduce((sum, n) => sum + Math.pow(n - mean, 2), 0) / lengths.length;
    cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
  }

  let clicheCount = 0;
  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) clicheCount++;
  }

  const contractionMatches = text.match(/\b[a-z]+(?:'|\u2019)(?:t|s|re|ve|ll|d|m)\b/gi) ?? [];
  const contractionRate = words > 0 ? (contractionMatches.length / words) * 100 : 0;

  const tricolonMatches = text.match(/\b[a-zA-Z-]+,\s+[a-zA-Z-]+,\s+and\s+[a-zA-Z-]+\b/g) ?? [];
  const tricolonCount = tricolonMatches.length;

  const openers = sentences.map(s => (s.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z]/g, ""));
  const uniqueOpeners = new Set(openers.filter(Boolean));
  const openerRepeatRatio = openers.length > 1 ? 1 - uniqueOpeners.size / openers.length : 0;

  let score = 48;
  const reasons: string[] = [];

  if (cv < 0.22) {
    score += 24;
    reasons.push("highly uniform sentence lengths");
  } else if (cv < 0.34) {
    score += 13;
    reasons.push("even sentence cadence");
  } else if (cv >= 0.46) {
    score -= 26;
    reasons.push("strong human sentence-length burstiness");
  } else if (cv >= 0.38) {
    score -= 15;
    reasons.push("varied sentence rhythm");
  }

  if (clicheCount > 0) {
    score += Math.min(28, clicheCount * 7);
    reasons.push(clicheCount + " common LLM phrase(s)");
  } else {
    score -= 10;
    reasons.push("no stock AI buzzwords");
  }

  if (words >= 40 && contractionRate < 0.35) {
    score += 12;
    reasons.push("zero natural contractions");
  } else if (contractionRate >= 1.2) {
    score -= 16;
    reasons.push("natural conversational contractions");
  } else if (contractionRate >= 0.6) {
    score -= 9;
  }

  if (tricolonCount >= 2) {
    score += 10;
    reasons.push("symmetrical three-part lists");
  }

  if (openerRepeatRatio > 0.35) {
    score += 10;
    reasons.push("repetitive sentence starters");
  } else if (openerRepeatRatio < 0.15 && sentences.length >= 4) {
    score -= 6;
  }

  const bounded = Math.max(4, Math.min(98, Math.round(score)));
  return {
    score: bounded,
    cv,
    clicheCount,
    contractionRate,
    tricolonCount,
    openerRepeatRatio,
    reasons,
  };
}

function enforceHumanCadence(text: string, tone: "Natural" | "Casual" | "Academic"): string {
  let out = text.trim();

  // Strip lingering LLM transition openers
  out = out
    .replace(/(^|[.!?]\s+)(?:Furthermore|Moreover|Additionally|Consequently|Notably|Importantly),\s+/gi, "$1")
    .replace(/\bIn today's digital age,\s*/gi, "Today, ")
    .replace(/\bplays a (?:pivotal|crucial|vital) role in\b/gi, "shapes")
    .replace(/\btransformative force\b/gi, "major shift")
    .replace(/\brapidly emerging\b/gi, "fast-growing")
    .replace(/\bever-evolving\b/gi, "changing")
    .replace(/\bpaving the way for\b/gi, "opening doors for")
    .replace(/\berode trust\b/gi, "weaken public trust")
    .replace(/\bmoral compass\b/gi, "clear ethical standards")
    .replace(/\bfledgling innovators\b/gi, "first-time builders")
    .replace(/\bEqually important is\b/gi, "Just as vital is");

  // Inject natural contractions for Natural & Casual tones
  if (tone !== "Academic") {
    out = out
      .replace(/\bdo not\b/gi, m => (m[0] === "D" ? "Don't" : "don't"))
      .replace(/\bdoes not\b/gi, m => (m[0] === "D" ? "Doesn't" : "doesn't"))
      .replace(/\bdid not\b/gi, m => (m[0] === "D" ? "Didn't" : "didn't"))
      .replace(/\bcannot\b/gi, m => (m[0] === "C" ? "Can't" : "can't"))
      .replace(/\bwill not\b/gi, m => (m[0] === "W" ? "Won't" : "won't"))
      .replace(/\bit is\b/gi, m => (m[0] === "I" ? "It's" : "it's"))
      .replace(/\bthey are\b/gi, m => (m[0] === "T" ? "They're" : "they're"))
      .replace(/\bwe are\b/gi, m => (m[0] === "W" ? "We're" : "we're"))
      .replace(/\bthat is\b/gi, m => (m[0] === "T" ? "That's" : "that's"))
      .replace(/\bthere is\b/gi, m => (m[0] === "T" ? "There's" : "there's"))
      .replace(/\bwho are\b/gi, m => (m[0] === "W" ? "Who're" : "who're"))
      .replace(/\bhave not\b/gi, m => (m[0] === "H" ? "Haven't" : "haven't"))
      .replace(/\bhas not\b/gi, m => (m[0] === "H" ? "Hasn't" : "hasn't"));
  }

  // Boost burstiness: split uniform medium/long compound sentences into sharp short + long cadence
  const paragraphs = out.split(/\n\s*\n+/);
  const reshaped = paragraphs.map(para => {
    const sentences = splitSentences(para);
    const nextSentences: string[] = [];
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i]!;
      const wCount = countWords(s);
      if (wCount >= 18 && i % 2 === 1) {
        const splitMatch = s.match(/^(.{32,}?),\s+(?:and|but|which|while|because|so)\s+([a-z].+)$/i);
        if (splitMatch && splitMatch[1] && splitMatch[2]) {
          const part1 = splitMatch[1].trim() + ".";
          const raw2 = splitMatch[2].trim();
          const part2 = raw2.charAt(0).toUpperCase() + raw2.slice(1);
          nextSentences.push(part1, part2);
          continue;
        }
      }
      nextSentences.push(s);
    }
    return nextSentences.join(" ");
  });

  return reshaped.join("\n\n").replace(/\s+([,.!?;:])/g, "$1").trim();
}

function buildHumanizePrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  critique?: string
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.93));
  const maxWords = Math.max(14, Math.round(targetWords * 1.16));

  const toneRules =
    tone === "Casual"
      ? "Write like a real person talking candidly—conversational, direct, using everyday contractions (it's, don't, they're, that's) and plain spoken words."
      : tone === "Academic"
      ? "Write like a seasoned human scholar—clear, direct, grounded in concrete phrasing without inflated buzzwords or robotic transitions."
      : "Write like a sharp human columnist—clear, direct, unpretentious, and lively. Use natural contractions and concrete everyday verbs.";

  const rules = [
    "Rewrite the user's text so it reads 100% like authentic human writing and passes strict forensic AI detectors. " + toneRules,
    "Mandatory rules:",
    "1. FULL LENGTH PRESERVATION: The input has " + targetWords + " words. Keep your output strictly between " + minWords + " and " + maxWords + " words. Rewrite every single idea and detail without summarizing.",
    "2. EXTREME BURSTINESS (SENTENCE RHYTHM): Alternate dramatically between very short 4-to-8-word sentences and longer 18-to-28-word sentences. Never write two medium-length sentences of similar length back to back.",
    "3. DEEP STRUCTURAL REWRITE: Invert sentence order, switch passive voice to active voice, vary every sentence opener, and replace symmetrical 'A, B, and C' lists with natural phrasing.",
    "4. ZERO AI CLICHES: Never use transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, or moral compass.",
    "5. PRESERVE FACTS: Keep every name, statistic, date, and factual claim 100% accurate.",
    "6. OUTPUT ONLY THE REWRITTEN TEXT: No title, no intro, no notes, no quotes.",
  ];

  if (critique) {
    rules.push("EDITORIAL REVISION REQUIRED: Fix these remaining issues from the prior draft: " + critique);
  }

  return rules.join("\n");
}

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  options: { temperature: number; seed?: number; frequencyPenalty?: number; presencePenalty?: number }
): Promise<{ text?: string; error?: string }> {
  const models = ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"];
  let lastError = "Groq failed";

  for (const model of models) {
    try {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature: options.temperature,
        max_tokens: 8192,
      };
      if (typeof options.seed === "number") payload.seed = options.seed;
      if (typeof options.frequencyPenalty === "number") payload.frequency_penalty = options.frequencyPenalty;
      if (typeof options.presencePenalty === "number") payload.presence_penalty = options.presencePenalty;

      const res = await postJson(
        GROQ_HOST,
        "/openai/v1/chat/completions",
        { Authorization: "Bearer " + apiKey },
        payload,
        28000
      );
      if (res.status < 200 || res.status >= 300) {
        lastError = "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120);
        continue;
      }
      const parsed = groqResponse.parse(JSON.parse(res.body));
      const text = parsed.choices?.at(0)?.message?.content?.trim();
      if (text) return { text };
    } catch (err) {
      lastError = "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed");
    }
  }

  return { error: lastError };
}

async function callGemini(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature: number
): Promise<{ text?: string; error?: string }> {
  const models = ["gemini-3-flash-preview", "gemini-3.1-flash-lite-preview"];
  let lastError = "Gemini failed";

  for (const model of models) {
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
        25000
      );
      if (res.status < 200 || res.status >= 300) {
        lastError = "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 120);
        if (res.status === 429) break;
        continue;
      }
      const parsed = geminiResponse.parse(JSON.parse(res.body));
      const text = parsed.candidates?.at(0)?.content?.parts.map(p => p.text ?? "").join("").trim();
      if (text) return { text };
    } catch (err) {
      lastError = "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed");
    }
  }

  return { error: lastError };
}

async function generateText(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  options: { temperature: number; seed?: number; frequencyPenalty?: number; presencePenalty?: number }
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, userText, options);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }

  if (geminiKey) {
    const gm = await callGemini(geminiKey, systemPrompt, userText, options.temperature);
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

  const geminiKey = (key || process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  if (!groqKey && !geminiKey) {
    return json({ error: "Missing GROQ_API_KEY or GEMINI_API_KEY in Vercel Environment Variables." }, 503);
  }

  const originalWords = countWords(parsed.data.text);
  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, originalWords);
  const pass1 = await generateText(groqKey, geminiKey, pass1Prompt, parsed.data.text, {
    temperature: 1.0,
    frequencyPenalty: 0.4,
    presencePenalty: 0.3,
  });

  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = enforceHumanCadence(pass1.text, parsed.data.tone);
  let bestProfile = computeStylometricProfile(bestDraft);

  // Up to 2 targeted editorial passes if stylometric score >= 22 or word length dropped below 88%
  for (let attempt = 1; attempt <= 2; attempt++) {
    const draftWords = countWords(bestDraft);
    const tooShort = originalWords >= 30 && draftWords < Math.round(originalWords * 0.88);
    if (bestProfile.score < 22 && !tooShort) break;

    const critiqueNotes: string[] = [];
    if (tooShort) {
      critiqueNotes.push("Draft is too short (" + draftWords + " words vs " + originalWords + " original words). Expand every detail fully.");
    }
    if (bestProfile.cv < 0.42) {
      critiqueNotes.push("Sentence lengths are still too uniform (CV=" + bestProfile.cv.toFixed(2) + "). Mix ultra-short 4-7 word sentences with 20+ word sentences.");
    }
    if (bestProfile.clicheCount > 0) {
      critiqueNotes.push("Remove remaining formal/AI-sounding phrasing.");
    }
    if (parsed.data.tone !== "Academic" && bestProfile.contractionRate < 0.8) {
      critiqueNotes.push("Use more natural spoken contractions (it's, don't, they're, that's).");
    }

    const polishPrompt = buildHumanizePrompt(
      parsed.data.tone,
      originalWords,
      critiqueNotes.join(" ") || "Increase rhythmic variety and conversational authenticity."
    );

    const nextPass = await generateText(groqKey, geminiKey, polishPrompt, bestDraft, {
      temperature: 1.03,
      frequencyPenalty: 0.45,
      presencePenalty: 0.35,
    });

    if (nextPass.text) {
      const candidate = enforceHumanCadence(nextPass.text, parsed.data.tone);
      const candidateProfile = computeStylometricProfile(candidate);
      if (candidateProfile.score <= bestProfile.score || countWords(candidate) > draftWords) {
        bestDraft = candidate;
        bestProfile = candidateProfile;
      }
    }
  }

  return json({ text: bestDraft });
}

export async function handleDetect(request: Request, _token: string | undefined): Promise<Response> {
  try {
    return await detect(request);
  } catch {
    return json({ error: "Detection couldn't complete. Please try again." }, 500);
  }
}

async function detectWithLLM(
  groqKey: string,
  geminiKey: string,
  text: string,
  seed: number,
  stylo: StylometricReport
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are an objective forensic AI writing detector. Evaluate whether the submitted text is raw LLM prose or human-written/humanized prose.",
    "Measured stylometric telemetry on this sample: sentence-length burstiness CV=" + stylo.cv.toFixed(2) +
      ", stock LLM phrases=" + stylo.clicheCount +
      ", contractions per 100 words=" + stylo.contractionRate.toFixed(2) + ".",
    "Scoring calibration:",
    "- 82 to 98: Raw LLM prose (uniform medium sentences CV < 0.30, symmetrical lists, formal transitions, zero contractions, stock AI metaphors).",
    "- 40 to 75: Partially edited AI text with noticeable synthetic cadence.",
    "- 5 to 26: Authentic human writing or thoroughly humanized prose (high burstiness CV >= 0.40, natural contractions, varied sentence starters, zero AI buzzwords).",
    "Return ONLY valid JSON with keys: aiScore (integer 0-100), summary (1 concise sentence), and sentences (up to 4 key sentences with keys text, aiScore, note).",
  ].join("\n");

  const res = await generateText(groqKey, geminiKey, judgePrompt, text, {
    temperature: 0,
    seed,
  });

  if (!res.text) return null;

  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    return {
      ai: Math.round(parsed.aiScore),
      summary: parsed.summary,
      sentences: parsed.sentences,
    };
  } catch {
    return null;
  }
}

async function detect(request: Request): Promise<Response> {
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
  const stylo = computeStylometricProfile(parsed.data.text);
  const seed = deterministicHash(normalizedKey);
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();

  if (groqKey || geminiKey) {
    const judge = await detectWithLLM(groqKey, geminiKey, parsed.data.text, seed, stylo);
    if (judge) {
      // Blend deterministic stylometric score (55%) + seeded forensic LLM judge (45%)
      const blendedAi = Math.max(
        4,
        Math.min(98, Math.round(stylo.score * 0.55 + judge.ai * 0.45))
      );
      const verdict =
        blendedAi >= 65 ? "Likely AI-written" : blendedAi >= 35 ? "Mixed / Edited" : "Likely Human-written";
      const mappedSentences =
        judge.sentences && judge.sentences.length > 0
          ? judge.sentences.map(s => ({
              text: s.text,
              ai: Math.round(s.aiScore),
              note: s.note,
            }))
          : local.sentences;

      const resultPayload = {
        ...local,
        ai: blendedAi,
        human: 100 - blendedAi,
        verdict,
        sentences: mappedSentences,
        source: "Tandext Forensic Engine · " + judge.summary,
      };
      detectionCache.set(normalizedKey, { payload: resultPayload, expiresAt: Date.now() + 10 * 60 * 1000 });
      return json(resultPayload);
    }
  }

  const fallbackVerdict =
    stylo.score >= 65 ? "Likely AI-written" : stylo.score >= 35 ? "Mixed / Edited" : "Likely Human-written";
  const fallbackPayload = {
    ...local,
    ai: stylo.score,
    human: 100 - stylo.score,
    verdict: fallbackVerdict,
    source: "Tandext Stylometric Engine · " + stylo.reasons.slice(0, 2).join(", "),
  };
  detectionCache.set(normalizedKey, { payload: fallbackPayload, expiresAt: Date.now() + 10 * 60 * 1000 });
  return json(fallbackPayload);
}
