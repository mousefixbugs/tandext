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
const scoresSchema = z.array(z.object({ label: z.string(), score: z.number().min(0).max(1) }));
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
const HF_HOST = ["router", "huggingface", "co"].join(".");

interface CachedDetection {
  ai: number;
  human: number;
  verdict: string;
  source: string;
  sentences: Array<{ text: string; ai: number; note: string }>;
}

const detectionCache = new Map<string, CachedDetection>();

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
  "fledgling innovators",
  "moral compass",
  "erode trust",
  "juggle these demands",
  "equally important is",
  "not only",
  "plays a pivotal role",
  "poised to",
  "harness the power",
  "navigate the complexities",
  "game-changer",
  "beacon of",
];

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

function normalizeForCache(text: string): string {
  return text.trim().replace(/\s+/g, " ");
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

interface StylometricProfile {
  heuristicAi: number;
  cv: number;
  clicheCount: number;
  contractionRate: number;
  openerDiversity: number;
  tricolonCount: number;
  reasons: string[];
}

function computeStylometricProfile(text: string): StylometricProfile {
  const sentences = splitSentences(text);
  const wordCounts = sentences.map(s => countWords(s)).filter(c => c > 0);
  const totalWords = Math.max(1, countWords(text));
  const lower = text.toLowerCase();

  let cv = 0.25;
  if (wordCounts.length >= 2) {
    const mean = wordCounts.reduce((a, b) => a + b, 0) / wordCounts.length;
    const variance = wordCounts.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / wordCounts.length;
    cv = mean > 0 ? Math.sqrt(variance) / mean : 0.25;
  }

  let clicheCount = 0;
  for (const phrase of BANNED_CLICHES) {
    if (lower.includes(phrase)) clicheCount++;
  }

  const contractions = text.match(/\b[a-z]+'(?:t|s|re|ve|ll|d|m)\b/gi) ?? [];
  const contractionRate = (contractions.length / totalWords) * 100;

  const openers = sentences
    .map(s => (s.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z]/g, ""))
    .filter(Boolean);
  const openerDiversity = openers.length > 0 ? new Set(openers).size / openers.length : 1;

  const tricolons = text.match(/\b[a-z]+,\s+[a-z]+,\s+and\s+[a-z]+\b/gi) ?? [];
  const tricolonCount = tricolons.length;

  let score = 50;
  const reasons: string[] = [];

  if (cv < 0.22) {
    score += 24;
    reasons.push("highly uniform sentence lengths");
  } else if (cv < 0.34) {
    score += 12;
    reasons.push("moderately uniform cadence");
  } else if (cv >= 0.45) {
    score -= 26;
    reasons.push("strong natural burstiness");
  } else {
    score -= 12;
  }

  if (clicheCount >= 4) {
    score += 24;
    reasons.push("multiple LLM clichés");
  } else if (clicheCount >= 1) {
    score += clicheCount * 6;
    reasons.push("AI-typical phrasing");
  } else {
    score -= 14;
  }

  if (contractionRate < 0.3 && totalWords >= 40) {
    score += 10;
    reasons.push("zero natural contractions");
  } else if (contractionRate >= 0.8) {
    score -= 12;
  }

  if (openerDiversity < 0.65 && sentences.length >= 4) {
    score += 10;
    reasons.push("repetitive sentence starters");
  } else if (openerDiversity >= 0.85) {
    score -= 6;
  }

  if (tricolonCount >= 2) {
    score += 10;
    reasons.push("symmetrical tricolon lists");
  }

  const heuristicAi = Math.max(3, Math.min(98, Math.round(score)));
  return { heuristicAi, cv, clicheCount, contractionRate, openerDiversity, tricolonCount, reasons };
}

function enforceHumanCadence(text: string, tone: "Natural" | "Casual" | "Academic"): string {
  let out = text;

  const replacements: Array<[RegExp, string]> = [
    [/\btransformative force\b/gi, "major shift"],
    [/\btransformative\b/gi, "meaningful"],
    [/\brapidly emerging\b/gi, "growing fast"],
    [/\bever-evolving\b/gi, "constantly shifting"],
    [/\bpaving the way\b/gi, "opening doors"],
    [/\bdelve into\b/gi, "look closely at"],
    [/\bdelve\b/gi, "dig"],
    [/\btapestry\b/gi, "mix"],
    [/\btestament to\b/gi, "proof of"],
    [/\bcrucial\b/gi, "key"],
    [/\bvital\b/gi, "essential"],
    [/\bpivotal\b/gi, "central"],
    [/\brealm\b/gi, "area"],
    [/\blandscape\b/gi, "field"],
    [/\bfoster\b/gi, "build"],
    [/\bleverage\b/gi, "use"],
    [/\bholistic\b/gi, "complete"],
    [/\bunderscores\b/gi, "shows"],
    [/\bfledgling innovators\b/gi, "new builders"],
    [/\bmoral compass\b/gi, "ethical standard"],
    [/\berode trust\b/gi, "hurt public trust"],
    [/\bjuggle these demands\b/gi, "balance these priorities"],
    [/\bequally important is\b/gi, "Just as urgent is"],
    [/^Furthermore,\s+/gim, "On top of that, "],
    [/^Moreover,\s+/gim, "Beyond that, "],
    [/^Additionally,\s+/gim, "Also, "],
    [/^In conclusion,\s+/gim, "In the end, "],
  ];

  for (const [pattern, replacement] of replacements) {
    out = out.replace(pattern, replacement);
  }

  if (tone !== "Academic") {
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
    ];
    for (const [pattern, replacement] of contractions) {
      out = out.replace(pattern, replacement);
    }
  }

  // Boost sentence-length burstiness by splitting long compound clauses cleanly
  const paragraphs = out.split(/\n\s*\n+/);
  const reshapedParagraphs = paragraphs.map(para => {
    const sentences = splitSentences(para);
    const rebuilt: string[] = [];
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      const wc = countWords(s);
      if (wc >= 24 && i % 2 === 0) {
        const splitMatch = s.match(/^(.{45,}?),\s+(and|but|while|which|so)\s+(.{25,})$/i);
        if (splitMatch) {
          const firstPart = splitMatch[1].trim() + ".";
          const connector = splitMatch[2].toLowerCase();
          const rest = splitMatch[3].trim();
          const starter =
            connector === "but"
              ? "Still, "
              : connector === "so"
              ? "Because of that, "
              : connector === "while"
              ? "At the same time, "
              : "";
          const secondRaw = starter ? starter + rest.charAt(0).toLowerCase() + rest.slice(1) : rest.charAt(0).toUpperCase() + rest.slice(1);
          rebuilt.push(firstPart, secondRaw);
          continue;
        }
      }
      rebuilt.push(s);
    }
    return rebuilt.join(" ");
  });

  return reshapedParagraphs.join("\n\n").trim();
}

function postJson(
  hostname: string,
  path: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 35000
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

function buildHumanizePrompt(tone: "Natural" | "Casual" | "Academic", targetWords: number): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.94));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  const toneRules =
    tone === "Casual"
      ? "Write like a real person talking candidly—conversational, direct, using everyday words and natural contractions (it's, don't, they're, that's, can't)."
      : tone === "Academic"
      ? "Write like an experienced human scholar—clear, direct, and grounded in concrete phrasing without stiff filler or repetitive sentence templates."
      : "Write like a sharp human journalist or essayist—clear, direct, grounded, and natural. Use natural contractions and concrete verbs.";

  return [
    "Rewrite the user's text so it sounds genuinely human-written and eliminates every statistical AI signature. " + toneRules,
    "Mandatory rules:",
    "1. FULL LENGTH PRESERVATION: The input has " + targetWords + " words. Your output MUST be between " + minWords + " and " + maxWords + " words. Keep every paragraph break and every factual detail.",
    "2. EXTREME SENTENCE BURSTINESS: Mix short, punchy 4-to-8-word sentences with longer 18-to-28-word sentences. Never write two sentences of similar length back-to-back.",
    "3. DEEP STRUCTURAL REWRITE: Flip clause order, switch passive voice to active voice, vary sentence starters, and avoid symmetrical 'A, B, and C' tricolon lists.",
    "4. ZERO AI METAPHORS OR BUZZWORDS: Never use words or phrases like transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, fledgling innovators, moral compass, erode trust, or equally important.",
    "5. OUTPUT ONLY THE REWRITTEN TEXT—no title, no preamble, no commentary, no quotation marks.",
  ].join("\n");
}

function buildEditorialPolishPrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  critique: string
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.94));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  return [
    "You are a senior human magazine editor fixing a draft that still reads too rhythmic and AI-generated.",
    "Diagnostic issues detected: " + critique,
    "Rewrite the draft in a " + tone.toLowerCase() + " voice following these strict edits:",
    "1. Keep total word count strictly between " + minWords + " and " + maxWords + " words and keep all paragraph breaks and facts intact.",
    "2. Break rhythmic uniformity: create sharp contrast between brief 4-to-7-word statements and rich 18-to-27-word sentences.",
    "3. Replace any poetic metaphors, symmetrical lists, or formal transitions with plain, natural human phrasing and contractions.",
    "4. Output ONLY the final edited text with zero commentary.",
  ].join("\n");
}

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  seed?: number,
  frequencyPenalty = 0.35,
  presencePenalty = 0.25
): Promise<{ text?: string; error?: string }> {
  const models = ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"];
  let lastError = "";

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
        payloadBody.frequency_penalty = frequencyPenalty;
        payloadBody.presence_penalty = presencePenalty;
      }

      const res = await postJson(
        GROQ_HOST,
        "/openai/v1/chat/completions",
        { Authorization: "Bearer " + apiKey },
        payloadBody,
        35000
      );
      if (res.status < 200 || res.status >= 300) {
        lastError = "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 140);
        continue;
      }
      const payload = groqResponse.parse(JSON.parse(res.body));
      const text = payload.choices?.at(0)?.message?.content?.trim();
      if (text) return { text };
      lastError = "Groq " + model + " returned empty text.";
    } catch (err) {
      lastError = "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed");
    }
  }

  return { error: lastError || "Groq failed." };
}

async function callGemini(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  seed?: number
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: 8192,
      temperature,
      topP: typeof seed === "number" ? 1 : 0.96,
    };
    if (typeof seed === "number") {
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
      30000
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const firstCandidate = payload.candidates?.at(0);
    const text = firstCandidate?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini " + model + " returned empty text." };
  } catch (err) {
    return { error: "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function runGeneration(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature: number
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, userText, temperature);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, userText, temperature);
    if (g3.text) return { text: g3.text, errors };
    if (g3.error) errors.push(g3.error);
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
    return json({ error: "No API key found in Vercel environment variables (GROQ_API_KEY or GEMINI_API_KEY)." }, 503);
  }

  const originalText = parsed.data.text.trim();
  const targetWords = countWords(originalText);

  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, targetWords);
  const pass1 = await runGeneration(groqKey, geminiKey, pass1Prompt, originalText, 1.0);
  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = enforceHumanCadence(pass1.text, parsed.data.tone);
  let bestProfile = computeStylometricProfile(bestDraft);

  if (bestProfile.heuristicAi >= 26 || countWords(bestDraft) < Math.round(targetWords * 0.85)) {
    const critiqueParts = [...bestProfile.reasons];
    if (countWords(bestDraft) < Math.round(targetWords * 0.85)) {
      critiqueParts.push("draft is shorter than target " + targetWords + " words");
    }
    const polishPrompt = buildEditorialPolishPrompt(
      parsed.data.tone,
      targetWords,
      critiqueParts.join(", ") || "still shows subtle AI rhythm"
    );
    const pass2 = await runGeneration(groqKey, geminiKey, polishPrompt, bestDraft, 1.04);
    if (pass2.text) {
      const candidate = enforceHumanCadence(pass2.text, parsed.data.tone);
      const candidateProfile = computeStylometricProfile(candidate);
      if (
        countWords(candidate) >= Math.round(targetWords * 0.82) &&
        candidateProfile.heuristicAi <= bestProfile.heuristicAi
      ) {
        bestDraft = candidate;
        bestProfile = candidateProfile;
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

async function queryHuggingFaceDetector(modelPath: string, hfToken: string, text: string): Promise<number | null> {
  const res = await postJson(
    HF_HOST,
    modelPath,
    { Authorization: "Bearer " + hfToken, "x-wait-for-model": "true" },
    { inputs: text.slice(0, 1800) },
    10000
  );
  if (res.status < 200 || res.status >= 300) return null;
  const payload: unknown = JSON.parse(res.body);
  const firstItem = Array.isArray(payload) ? payload.at(0) : payload;
  const rows = scoresSchema.parse(Array.isArray(firstItem) ? firstItem : payload);
  const fake = rows.find(row => /^(fake|ai|ai-generated|chatgpt|label_1)$/i.test(row.label));
  const real = rows.find(row => /^(real|human|label_0)$/i.test(row.label));
  if (fake) return Math.round(fake.score * 100);
  if (real) return Math.round((1 - real.score) * 100);
  return null;
}

async function detectWithLLM(
  groqKey: string,
  geminiKey: string,
  text: string,
  seed: number,
  stylo: StylometricProfile
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are a deterministic forensic AI writing detector. Score whether the submitted text is raw LLM output or authentic human prose.",
    "Stylometric signals measured on this text: sentence-length CV=" + stylo.cv.toFixed(2) + ", LLM clichés=" + stylo.clicheCount + ", contraction rate=" + stylo.contractionRate.toFixed(2) + "%.",
    "Strict calibration scale:",
    "- Raw ChatGPT/Gemini/Claude output (uniform sentence rhythm, formal academic/essay structure, zero contractions, LLM clichés) -> score 82 to 99.",
    "- Lightly edited AI text -> score 45 to 75.",
    "- Authentic human writing OR deeply humanized prose (high burstiness CV >= 0.42, natural contractions, zero LLM clichés, varied clause openings) -> score 6 to 24.",
    "Return ONLY one valid JSON object with keys: aiScore (integer 0-100), summary (1 short diagnostic sentence), and sentences (array of up to 5 sentences with keys text, aiScore, note).",
  ].join("\n");

  let rawText: string | undefined;

  if (groqKey) {
    const gr = await callGroq(groqKey, judgePrompt, text, 0, seed);
    rawText = gr.text;
  }

  if (!rawText && geminiKey) {
    const res = await callGemini("gemini-3-flash-preview", geminiKey, judgePrompt, text, 0, seed);
    rawText = res.text;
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

async function detect(request: Request, token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);

  const normalizedKey = normalizeForCache(parsed.data.text);
  const local = analyzeText(parsed.data.text);
  const cached = detectionCache.get(normalizedKey);
  if (cached) {
    return json({ ...local, ...cached });
  }

  const seed = deterministicHash(normalizedKey);
  const stylo = computeStylometricProfile(parsed.data.text);
  const hfToken = (token || process.env.HF_TOKEN || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();

  const [hfOutcome, llmOutcome] = await Promise.allSettled([
    hfToken
      ? queryHuggingFaceDetector("/hf-inference/models/openai-community/roberta-base-openai-detector", hfToken, parsed.data.text)
      : Promise.resolve(null),
    groqKey || geminiKey
      ? detectWithLLM(groqKey, geminiKey, parsed.data.text, seed, stylo)
      : Promise.resolve(null),
  ]);

  const hfScore = hfOutcome.status === "fulfilled" ? hfOutcome.value : null;
  const judge = llmOutcome.status === "fulfilled" ? llmOutcome.value : null;

  let finalAi = stylo.heuristicAi;
  let source = "Tandext Stylometric Engine · " + (stylo.reasons.slice(0, 2).join(", ") || "linguistic burstiness analysis");
  let mappedSentences = local.sentences;

  if (judge && hfScore !== null) {
    finalAi = Math.round(stylo.heuristicAi * 0.4 + judge.ai * 0.4 + hfScore * 0.2);
    source = "Tandext Neural + RoBERTa · " + judge.summary;
  } else if (judge) {
    finalAi = Math.round(stylo.heuristicAi * 0.4 + judge.ai * 0.6);
    source = "Tandext Neural Detector · " + judge.summary;
  } else if (hfScore !== null) {
    finalAi = Math.round(stylo.heuristicAi * 0.5 + hfScore * 0.5);
    source = "Hugging Face RoBERTa + Stylometric Analysis";
  }

  finalAi = Math.max(2, Math.min(99, finalAi));
  const verdict =
    finalAi >= 65 ? "Likely AI-written" : finalAi >= 35 ? "Mixed / Edited" : "Likely Human-written";

  if (judge?.sentences && judge.sentences.length > 0) {
    mappedSentences = judge.sentences.map(s => ({
      text: s.text,
      ai: Math.max(0, Math.min(100, Math.round(s.aiScore))),
      note: s.note,
    }));
  }

  const resultPayload: CachedDetection = {
    ai: finalAi,
    human: 100 - finalAi,
    verdict,
    source,
    sentences: mappedSentences,
  };

  if (detectionCache.size > 200) {
    const firstKey = detectionCache.keys().next().value;
    if (firstKey) detectionCache.delete(firstKey);
  }
  detectionCache.set(normalizedKey, resultPayload);

  return json({ ...local, ...resultPayload });
}
