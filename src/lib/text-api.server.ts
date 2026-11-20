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

const BANNED_CLICHES = [
  "transformative",
  "rapidly emerging",
  "ever-evolving",
  "paving the way",
  "delve",
  "tapestry",
  "testament",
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
  "moral compass",
  "fledgling innovators",
  "erode trust",
  "equally important is",
  "double-edged sword",
  "at its core",
  "not only",
  "but also",
  "in today's fast-paced",
  "beacon of",
  "navigating the complexities",
  "seamlessly",
  "paramount",
  "myriad",
  "plethora",
  "synergy",
  "game-changer",
  "cutting-edge",
  "realm of",
];

interface DetectionPayload {
  ai: number;
  human: number;
  verdict: string;
  source: string;
  sentences: Array<{ text: string; ai: number; note: string }>;
  [key: string]: unknown;
}

const detectCache = new Map<string, DetectionPayload>();

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2147483646;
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

interface StylometricStats {
  aiScore: number;
  cv: number;
  clicheCount: number;
  foundCliches: string[];
  contractionRate: number;
  openerDiversity: number;
  tricolonCount: number;
  wordCount: number;
}

function computeStylometricProfile(text: string): StylometricStats {
  const lower = text.toLowerCase();
  const words = text.trim().match(/[a-zA-Z0-9'’-]+/g) ?? [];
  const wordCount = Math.max(1, words.length);
  const sentences = splitSentences(text);
  const lengths = sentences.map(s => Math.max(1, (s.match(/\S+/g) ?? []).length));

  const mean = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  const variance = lengths.reduce((acc, len) => acc + Math.pow(len - mean, 2), 0) / Math.max(1, lengths.length);
  const stdDev = Math.sqrt(variance);
  const cv = mean > 0 ? stdDev / mean : 0;

  const foundCliches = BANNED_CLICHES.filter(phrase => lower.includes(phrase));
  const clicheCount = foundCliches.length;

  const contractions = text.match(/\b[a-zA-Z]+['’](t|s|re|ve|ll|d|m)\b/gi) ?? [];
  const contractionRate = (contractions.length / wordCount) * 100;

  const openers = sentences.map(s => (s.match(/^[a-zA-Z]+/)?.[0] ?? "").toLowerCase()).filter(Boolean);
  const openerDiversity = openers.length > 0 ? new Set(openers).size / openers.length : 1;

  const tricolons = text.match(/\b[a-zA-Z]+,\s+[a-zA-Z]+,\s+and\s+[a-zA-Z]+\b/gi) ?? [];
  const tricolonCount = tricolons.length;

  let score = 50;

  // 1. Burstiness (CV of sentence lengths)
  if (cv < 0.22) score += 26;
  else if (cv < 0.30) score += 16;
  else if (cv < 0.38) score += 4;
  else if (cv >= 0.52) score -= 28;
  else if (cv >= 0.42) score -= 20;
  else score -= 10;

  // 2. Banned LLM clichés & transitions
  score += Math.min(34, clicheCount * 9);
  if (clicheCount === 0) score -= 12;

  // 3. Natural contractions
  if (contractionRate < 0.35 && wordCount >= 35) score += 12;
  else if (contractionRate >= 2.2) score -= 16;
  else if (contractionRate >= 1.1) score -= 10;

  // 4. Sentence opener variety
  if (openerDiversity < 0.65 && sentences.length >= 4) score += 10;
  else if (openerDiversity >= 0.88 && sentences.length >= 4) score -= 7;

  // 5. Symmetrical tricolons
  score += Math.min(12, tricolonCount * 5);

  const clamped = Math.max(4, Math.min(98, Math.round(score)));
  return {
    aiScore: clamped,
    cv: Number(cv.toFixed(3)),
    clicheCount,
    foundCliches,
    contractionRate: Number(contractionRate.toFixed(2)),
    openerDiversity: Number(openerDiversity.toFixed(2)),
    tricolonCount,
    wordCount,
  };
}

function enforceHumanCadence(text: string, tone: "Natural" | "Casual" | "Academic"): string {
  let out = text.trim();

  // Strip lingering robotic transitions at sentence boundaries
  const transitionMap: Array<[RegExp, string]> = [
    [/\bFurthermore,\s*/gi, "On top of that, "],
    [/\bMoreover,\s*/gi, "Plus, "],
    [/\bAdditionally,\s*/gi, "Also, "],
    [/\bIn conclusion,\s*/gi, "In the end, "],
    [/\bEqually important is\s+/gi, "Just as important is "],
    [/\bIt is crucial to\s+/gi, "We really need to "],
    [/\bIt is vital to\s+/gi, "It matters that we "],
    [/\bplay a pivotal role in\b/gi, "shape"],
    [/\bplay a crucial role in\b/gi, "drive"],
    [/\brapidly emerging\b/gi, "fast-growing"],
    [/\bever-evolving\b/gi, "changing"],
    [/\btransformative\b/gi, "major"],
    [/\bdelve into\b/gi, "dig into"],
    [/\bfoster\b/gi, "build"],
    [/\bleverage\b/gi, "use"],
    [/\bunderscores\b/gi, "shows"],
    [/\blandscape\b/gi, "field"],
    [/\brealm\b/gi, "area"],
  ];

  for (const [pattern, replacement] of transitionMap) {
    out = out.replace(pattern, replacement);
  }

  // Apply natural contractions for Natural & Casual tones
  if (tone !== "Academic") {
    const contractions: Array<[RegExp, string]> = [
      [/\bdo not\b/gi, "don't"],
      [/\bdoes not\b/gi, "doesn't"],
      [/\bdid not\b/gi, "didn't"],
      [/\bcannot\b/gi, "can't"],
      [/\bcan not\b/gi, "can't"],
      [/\bwill not\b/gi, "won't"],
      [/\bwould not\b/gi, "wouldn't"],
      [/\bshould not\b/gi, "shouldn't"],
      [/\bcould not\b/gi, "couldn't"],
      [/\bis not\b/gi, "isn't"],
      [/\bare not\b/gi, "aren't"],
      [/\bwas not\b/gi, "wasn't"],
      [/\bwere not\b/gi, "weren't"],
      [/\bhave not\b/gi, "haven't"],
      [/\bhas not\b/gi, "hasn't"],
      [/\bit is\b/gi, "it's"],
      [/\bthat is\b/gi, "that's"],
      [/\bthere is\b/gi, "there's"],
      [/\bthey are\b/gi, "they're"],
      [/\bwe are\b/gi, "we're"],
      [/\byou are\b/gi, "you're"],
      [/\bI am\b/g, "I'm"],
    ];

    for (const [pattern, replacement] of contractions) {
      out = out.replace(pattern, match => {
        if (match[0] === match[0].toUpperCase()) {
          return replacement[0].toUpperCase() + replacement.slice(1);
        }
        return replacement;
      });
    }
  }

  // Break long symmetrical compound sentences into punchy short + medium pairs for high burstiness
  const paragraphs = out.split(/\n\s*\n+/);
  const reshapedParagraphs = paragraphs.map(para => {
    const sentences = splitSentences(para);
    const rebuilt: string[] = [];

    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      const words = s.split(/\s+/);
      if (words.length >= 21 && i % 2 === 0) {
        const splitMatch = s.match(/^(.{35,115}?),\s+(and|but|while|which|so)\s+(.+)$/i);
        if (splitMatch) {
          const firstPart = splitMatch[1].trim().replace(/[,;:]$/, "") + ".";
          const connector = splitMatch[2].toLowerCase();
          let secondPart = splitMatch[3].trim();
          if (connector === "which") {
            secondPart = "This " + secondPart;
          } else if (connector === "and" || connector === "so") {
            secondPart = secondPart[0].toUpperCase() + secondPart.slice(1);
          } else {
            secondPart = connector[0].toUpperCase() + connector.slice(1) + " " + secondPart;
          }
          rebuilt.push(firstPart, secondPart);
          continue;
        }
      }
      rebuilt.push(s);
    }

    return rebuilt.join(" ");
  });

  return reshapedParagraphs.join("\n\n");
}

function buildHumanizePrompt(tone: "Natural" | "Casual" | "Academic", targetWords: number): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.92));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  const toneGuide =
    tone === "Casual"
      ? "Write like a real person talking candidly to a friend—relaxed, direct, with everyday verbs and natural contractions (it's, don't, they're, that's)."
      : tone === "Academic"
      ? "Write like a seasoned human scholar—clear, direct, and grounded in concrete phrasing without stiff filler or repetitive sentence templates."
      : "Write like a sharp human writer—plainspoken, engaging, natural, and direct. Use contractions naturally and concrete everyday words.";

  return [
    "Rewrite the user's text so it sounds 100% written by a human. " + toneGuide,
    "Rules:",
    "1. LENGTH: Input is " + targetWords + " words. Output MUST be " + minWords + "–" + maxWords + " words. Keep all facts and paragraphs; do not summarize.",
    "2. RHYTHM: Mix very short 4–8 word sentences with longer 18–26 word sentences. Never write three medium sentences in a row.",
    "3. STRUCTURE: Reorder clauses, vary sentence openers, and use direct active voice.",
    "4. BANNED WORDS: Never use transformative, rapidly emerging, ever-evolving, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, or moral compass.",
    "5. Output ONLY the rewritten text—no intro, no quotes, no commentary.",
  ].join("\n");
}

function buildPolishPrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  stats: StylometricStats
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.92));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));
  const fixes: string[] = [];

  if (stats.cv < 0.42) {
    fixes.push("Sentence lengths are still too even (CV=" + stats.cv + "). Split several medium sentences into sharp 4–7 word statements next to 20+ word sentences.");
  }
  if (stats.clicheCount > 0) {
    fixes.push("Remove these AI phrases: " + stats.foundCliches.join(", ") + ".");
  }
  if (tone !== "Academic" && stats.contractionRate < 1.2) {
    fixes.push("Add natural contractions (don't, it's, they're, can't, won't) so it sounds spoken rather than stiff.");
  }
  if (fixes.length === 0) {
    fixes.push("Make phrasing even more conversational, concrete, and varied in sentence length.");
  }

  return [
    "Edit the draft below to eliminate remaining AI rhythm markers while keeping it " + minWords + "–" + maxWords + " words.",
    "Fixes required: " + fixes.join(" "),
    "Keep every original fact and paragraph break. Return ONLY the revised text.",
  ].join("\n");
}

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 2600
): Promise<{ text?: string; error?: string; rateLimited?: boolean }> {
  const models = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];
  let lastError = "";

  for (const model of models) {
    try {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature,
        max_tokens: maxTokens,
      };
      if (seed !== undefined) {
        payload.seed = seed;
      } else {
        payload.frequency_penalty = 0.35;
        payload.presence_penalty = 0.25;
      }

      const res = await postJson(
        GROQ_HOST,
        "/openai/v1/chat/completions",
        { Authorization: "Bearer " + apiKey },
        payload,
        28000
      );
      if (res.status === 413 || res.status === 429) {
        lastError = "Groq " + model + " (" + res.status + ")";
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        lastError = "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120);
        continue;
      }
      const parsed = groqResponse.parse(JSON.parse(res.body));
      const text = parsed.choices?.at(0)?.message?.content?.trim();
      if (text) return { text };
      lastError = "Groq " + model + " returned empty text.";
    } catch (err) {
      lastError = "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed");
    }
  }

  return { error: lastError, rateLimited: lastError.includes("429") || lastError.includes("413") };
}

async function callGemini(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 3200
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens,
      temperature,
      topP: 0.95,
    };
    if (seed !== undefined) {
      generationConfig.seed = seed;
    }
    const res = await postJson(
      GEMINI_HOST,
      path,
      {},
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig,
      },
      28000
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 120) };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const firstCandidate = payload.candidates?.at(0);
    const text = firstCandidate?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini " + model + " returned empty text." };
  } catch (err) {
    return { error: "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function generateText(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 2600
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, userText, temperature, seed, maxTokens);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, userText, temperature, seed, maxTokens);
    if (g3.text) return { text: g3.text, errors };
    if (g3.error) errors.push(g3.error);

    const gLite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, userText, temperature, seed, maxTokens);
    if (gLite.text) return { text: gLite.text, errors };
    if (gLite.error) errors.push(gLite.error);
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
  if (!geminiKey && !groqKey) {
    return json({ error: "No API key found in Vercel environment variables (GROQ_API_KEY or GEMINI_API_KEY)." }, 503);
  }

  const inputWords = countWords(parsed.data.text);
  const dynamicMaxTokens = Math.min(2800, Math.max(700, Math.round(inputWords * 2.4)));

  // Pass 1: Full structural rewrite
  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, inputWords);
  const pass1 = await generateText(groqKey, geminiKey, pass1Prompt, parsed.data.text, 0.98, undefined, dynamicMaxTokens);
  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = enforceHumanCadence(pass1.text, parsed.data.tone);
  let bestStats = computeStylometricProfile(bestDraft);

  // Pass 2: Compact targeted polish if score >= 24% or length dropped < 86%
  const minAcceptableWords = Math.round(inputWords * 0.86);
  if (bestStats.aiScore >= 24 || countWords(bestDraft) < minAcceptableWords) {
    const polishPrompt = buildPolishPrompt(parsed.data.tone, inputWords, bestStats);
    const pass2 = await generateText(groqKey, geminiKey, polishPrompt, bestDraft, 1.0, undefined, dynamicMaxTokens);
    if (pass2.text) {
      const candidate = enforceHumanCadence(pass2.text, parsed.data.tone);
      const candidateStats = computeStylometricProfile(candidate);
      if (
        countWords(candidate) >= Math.round(inputWords * 0.82) &&
        candidateStats.aiScore <= bestStats.aiScore
      ) {
        bestDraft = candidate;
        bestStats = candidateStats;
      }
    }
  }

  return json({ text: bestDraft });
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
  stats: StylometricStats,
  seed: number
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are a forensic AI writing detector. Score the text from 0 (human) to 100 (raw AI).",
    "Telemetry: burstiness CV=" + stats.cv + " (<0.30 is uniform AI; >0.42 is varied human), AI clichés=" + stats.clicheCount + ", contractions=" + stats.contractionRate + "%.",
    "Rules:",
    "- Uniform rhythm, formal uncontracted phrasing, or LLM clichés -> score 82 to 98.",
    "- High burstiness (CV>=0.40), natural contractions, concrete everyday words, 0 clichés -> score 6 to 22.",
    "Return ONLY JSON: {\"aiScore\": number, \"summary\": \"1 short sentence\", \"sentences\": [{\"text\": \"...\", \"aiScore\": number, \"note\": \"...\"}]} (up to 4 sentences).",
  ].join("\n");

  const res = await generateText(groqKey, geminiKey, judgePrompt, text.slice(0, 3200), 0, seed, 700);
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

async function detect(request: Request, _token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);

  const normalizedKey = parsed.data.text.trim().replace(/\s+/g, " ");
  const cached = detectCache.get(normalizedKey);
  if (cached) {
    return json(cached);
  }

  const local = analyzeText(parsed.data.text);
  const stats = computeStylometricProfile(parsed.data.text);
  const seed = deterministicHash(normalizedKey);

  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();

  if (groqKey || geminiKey) {
    const judge = await detectWithLLM(groqKey, geminiKey, parsed.data.text, stats, seed);
    if (judge) {
      // Blend stylometric telemetry (60%) with seeded LLM forensic judgment (40%)
      let finalAi = Math.round(stats.aiScore * 0.6 + judge.ai * 0.4);
      if (stats.clicheCount === 0 && stats.cv >= 0.40 && stats.contractionRate >= 0.8) {
        finalAi = Math.min(finalAi, 23);
      } else if (stats.clicheCount >= 2 || stats.cv < 0.28) {
        finalAi = Math.max(finalAi, 84);
      }
      finalAi = Math.max(4, Math.min(98, finalAi));

      const verdict =
        finalAi >= 65 ? "Likely AI-written" : finalAi >= 35 ? "Mixed / Edited" : "Likely Human-written";
      const mappedSentences =
        judge.sentences && judge.sentences.length > 0
          ? judge.sentences.map(s => ({
              text: s.text,
              ai: Math.round(s.aiScore),
              note: s.note,
            }))
          : local.sentences;

      const resultPayload: DetectionPayload = {
        ...local,
        ai: finalAi,
        human: 100 - finalAi,
        verdict,
        sentences: mappedSentences,
        source: "Tandext Neural Detector · " + judge.summary,
      };

      if (detectCache.size > 200) {
        const firstKey = detectCache.keys().next().value;
        if (firstKey) detectCache.delete(firstKey);
      }
      detectCache.set(normalizedKey, resultPayload);
      return json(resultPayload);
    }
  }

  const fallbackVerdict =
    stats.aiScore >= 65 ? "Likely AI-written" : stats.aiScore >= 35 ? "Mixed / Edited" : "Likely Human-written";
  const fallbackPayload: DetectionPayload = {
    ...local,
    ai: stats.aiScore,
    human: 100 - stats.aiScore,
    verdict: fallbackVerdict,
    source: "Tandext Stylometric Engine · CV " + stats.cv,
  };
  detectCache.set(normalizedKey, fallbackPayload);
  return json(fallbackPayload);
}
