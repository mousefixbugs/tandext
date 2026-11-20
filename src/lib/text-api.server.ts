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

const BANNED_CLICHES = [
  "transformative", "rapidly emerging", "ever-evolving", "paving the way",
  "delve", "tapestry", "testament", "crucial", "vital", "pivotal",
  "realm", "landscape", "foster", "leverage", "holistic", "underscores",
  "furthermore", "moreover", "additionally", "in conclusion", "not only",
  "moral compass", "fledgling", "erode trust", "juggle", "equally important",
  "beacon", "catalyst", "seamless", "navigate the complexities", "poised to",
  "harness", "embark", "cornerstone", "paradigm", "synergy", "dynamic",
  "multifaceted", "intricate", "profound", "resonate", "elevate", "empower",
  "unleash", "unlock", "game-changer", "at the forefront", "in today's",
  "ultimately", "embracing", "sustainable progress", "global stage", "reshape"
];

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function deterministicSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2147483646;
}

function normalizeCacheKey(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function computeStylometricProfile(text: string): {
  score: number;
  cv: number;
  clicheHits: string[];
  contractions: number;
  tricolons: number;
} {
  const rawSentences = text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => /[a-zA-Z0-9]/.test(s));

  if (rawSentences.length === 0) {
    return { score: 50, cv: 0, clicheHits: [], contractions: 0, tricolons: 0 };
  }

  const lengths = rawSentences.map(s => (s.match(/[a-zA-Z0-9']+/g) ?? []).length);
  const meanLen = lengths.reduce((sum, l) => sum + l, 0) / lengths.length;
  const variance = lengths.reduce((sum, l) => sum + (l - meanLen) ** 2, 0) / lengths.length;
  const stdLen = Math.sqrt(variance);
  const cv = meanLen > 0 ? stdLen / meanLen : 0;

  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9']+/g) ?? [];
  const wordCount = Math.max(1, words.length);

  const clicheHits = BANNED_CLICHES.filter(c => lower.includes(c));
  const contractions = (lower.match(/\b[a-z]+'(?:t|s|re|ve|ll|d|m)\b/g) ?? []).length;
  const contractionRate = contractions / (wordCount / 100);

  const openers = rawSentences
    .map(s => (s.toLowerCase().match(/[a-z']+/) ?? [""])[0])
    .filter(Boolean);
  const uniqueOpenerRatio = openers.length > 0 ? new Set(openers).size / openers.length : 1;

  const tricolons = (lower.match(/\b[a-z]+,\s+[a-z]+,\s+and\s+[a-z]+\b/g) ?? []).length;

  let score = 50;

  if (cv < 0.25) score += 26;
  else if (cv < 0.35) score += 18;
  else if (cv < 0.42) score += 8;
  else if (cv >= 0.62) score -= 28;
  else if (cv >= 0.50) score -= 20;
  else if (cv >= 0.44) score -= 12;

  score += Math.min(32, clicheHits.length * 8);

  if (contractionRate >= 2.0) score -= 22;
  else if (contractionRate >= 1.0) score -= 15;
  else if (contractionRate >= 0.5) score -= 8;
  else if (wordCount > 55 && contractions === 0) score += 12;

  if (uniqueOpenerRatio < 0.65 && openers.length >= 4) score += 10;
  else if (uniqueOpenerRatio >= 0.88 && openers.length >= 4) score -= 8;

  score += Math.min(12, tricolons * 4);

  return {
    score: Math.max(4, Math.min(98, Math.round(score))),
    cv: Number(cv.toFixed(3)),
    clicheHits,
    contractions,
    tricolons,
  };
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

async function callGroqChat(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userText: string,
  options: { temperature?: number; seed?: number; frequencyPenalty?: number; presencePenalty?: number } = {}
): Promise<{ text?: string; error?: string }> {
  try {
    const payloadObj: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userText },
      ],
      temperature: options.temperature ?? 0.9,
      max_tokens: 8192,
    };
    if (typeof options.seed === "number") payloadObj.seed = options.seed;
    if (typeof options.frequencyPenalty === "number") payloadObj.frequency_penalty = options.frequencyPenalty;
    if (typeof options.presencePenalty === "number") payloadObj.presence_penalty = options.presencePenalty;

    const res = await postJson(
      GROQ_HOST,
      "/openai/v1/chat/completions",
      { Authorization: "Bearer " + apiKey },
      payloadObj,
      26000
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const parsed = groqResponse.parse(JSON.parse(res.body));
    const text = parsed.choices?.at(0)?.message?.content?.trim();
    return text ? { text } : { error: "Groq " + model + " returned empty text." };
  } catch (err) {
    return { error: "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function callGeminiChat(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userText: string,
  options: { temperature?: number; seed?: number } = {}
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: 8192,
      temperature: options.temperature ?? 0.9,
      topP: 0.95,
    };
    if (typeof options.seed === "number") generationConfig.seed = options.seed;

    const res = await postJson(
      GEMINI_HOST,
      path,
      {},
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig,
      },
      26000
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const parsed = geminiResponse.parse(JSON.parse(res.body));
    const text = parsed.candidates?.at(0)?.content?.parts.map(p => p.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini " + model + " returned empty text." };
  } catch (err) {
    return { error: "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

function buildHumanizePrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  critique?: string
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.94));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  const voiceRule =
    tone === "Casual"
      ? "Write in an easygoing, conversational human voice—like someone explaining an idea clearly over coffee. Use natural contractions (it's, don't, they're, we'll, that's) and everyday words."
      : tone === "Academic"
      ? "Write in the voice of a clear-headed human researcher—direct, concrete, and analytical, avoiding inflated jargon or stiff filler transitions."
      : "Write like a seasoned human magazine writer—crisp, direct, grounded, and natural. Use contractions where they sound right and choose plain, concrete verbs.";

  const lines = [
    "Rewrite the user's text so it sounds unmistakably written by a real human and passes strict statistical & neural AI detectors. " + voiceRule,
    "STRICT REQUIREMENTS:",
    "1. FULL LENGTH PRESERVATION: Input length is " + targetWords + " words. Output MUST be " + minWords + "–" + maxWords + " words. Keep all paragraphs and cover every single idea without summarizing.",
    "2. EXTREME SENTENCE-LENGTH BURSTINESS: Mix very short 3-to-7-word punchy sentences right next to longer 18-to-28-word sentences. Never write two medium-length sentences of similar length back-to-back.",
    "3. NATURAL CONTRACTIONS & CADENCE: Include natural contractions (at least 1–2 per 80 words unless Academic tone) and vary how every sentence opens.",
    "4. ZERO AI CLICHÉS OR POETIC METAPHORS: Strictly avoid words/phrases like transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, in conclusion, moral compass, fledgling, erode trust, juggle, equally important, beacon, catalyst, seamless, harness, cornerstone, paradigm, empower, or reshape.",
    "5. NO TRICOLON LISTS: Avoid symmetrical 'A, B, and C' three-part lists.",
    "6. KEEP ALL FACTS ACCURATE: Preserve every fact, number, place, and name accurately without adding fake claims.",
    "7. OUTPUT ONLY THE REWRITTEN TEXT: No intro, no labels, no notes, no quotes.",
  ];

  if (critique) {
    lines.push("IMPORTANT REVISION FIXES NEEDED: " + critique);
  }

  return lines.join("\n");
}

async function generateTextWithProviders(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const g70 = await callGroqChat(groqKey, "llama-3.3-70b-versatile", systemPrompt, userText, {
      temperature,
      frequencyPenalty: 0.4,
      presencePenalty: 0.3,
    });
    if (g70.text) return { text: g70.text, errors };
    if (g70.error) errors.push(g70.error);

    const g120 = await callGroqChat(groqKey, "openai/gpt-oss-120b", systemPrompt, userText, {
      temperature,
      frequencyPenalty: 0.35,
      presencePenalty: 0.25,
    });
    if (g120.text) return { text: g120.text, errors };
    if (g120.error) errors.push(g120.error);
  }

  if (geminiKey) {
    const gem = await callGeminiChat(geminiKey, "gemini-3-flash-preview", systemPrompt, userText, { temperature });
    if (gem.text) return { text: gem.text, errors };
    if (gem.error) errors.push(gem.error);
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

  const inputWords = countWords(parsed.data.text);
  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, inputWords);
  const pass1 = await generateTextWithProviders(groqKey, geminiKey, pass1Prompt, parsed.data.text, 1.0);

  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = pass1.text;
  let bestStyle = computeStylometricProfile(bestDraft);
  const minAcceptableWords = Math.round(inputWords * 0.88);

  // Up to 2 automatic adversarial refinement loops until stylometric AI score <= 25 AND full length is preserved
  for (let attempt = 0; attempt < 2; attempt++) {
    const draftWords = countWords(bestDraft);
    const needsLengthFix = inputWords >= 30 && draftWords < minAcceptableWords;
    const needsStyleFix = bestStyle.score > 25;

    if (!needsLengthFix && !needsStyleFix) break;

    const issues: string[] = [];
    if (needsLengthFix) {
      issues.push(
        "Current draft is only " + draftWords + " words; expand it back to " +
          Math.round(inputWords * 0.96) + "–" + Math.round(inputWords * 1.12) +
          " words by restoring every detail from the original text."
      );
    }
    if (bestStyle.cv < 0.5) {
      issues.push(
        "Sentence lengths are still too uniform (burstiness CV=" + bestStyle.cv +
          "). Insert crisp 3–6 word sentences between longer 18–26 word sentences."
      );
    }
    if (bestStyle.clicheHits.length > 0) {
      issues.push("Remove these remaining AI buzzwords: " + bestStyle.clicheHits.join(", ") + ".");
    }
    if (bestStyle.contractions < 2 && parsed.data.tone !== "Academic" && inputWords > 50) {
      issues.push("Add natural contractions (it's, don't, they're, we're, isn't) so it sounds spoken and human.");
    }
    if (bestStyle.tricolons > 0) {
      issues.push("Break up three-part 'A, B, and C' symmetrical lists.");
    }

    const refinePrompt = buildHumanizePrompt(parsed.data.tone, inputWords, issues.join(" "));
    const sourceForRefine = needsLengthFix ? parsed.data.text : bestDraft;
    const refined = await generateTextWithProviders(groqKey, geminiKey, refinePrompt, sourceForRefine, 1.02);

    if (refined.text) {
      const refinedStyle = computeStylometricProfile(refined.text);
      const refinedWords = countWords(refined.text);
      const betterLength = !needsLengthFix || refinedWords >= draftWords;
      if (betterLength && refinedStyle.score <= bestStyle.score) {
        bestDraft = refined.text;
        bestStyle = refinedStyle;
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
  seed: number,
  stylometricScore: number
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are an uncompromising forensic AI text detector. Classify whether the submitted text is raw LLM output, lightly edited AI text, or genuinely human/deeply humanized prose.",
    "STRICT SCORING RUBRIC:",
    "- 85 to 100: Raw ChatGPT/Gemini/Claude writing—smooth formal flow, uniform sentence cadence, zero or near-zero contractions, symmetrical lists, or LLM buzzwords (transformative, crucial, foster, leverage, delve, moreover, furthermore, moral compass, fledgling, erode trust, etc.).",
    "- 45 to 84: Lightly edited AI text or formal corporate prose with moderate cadence uniformity.",
    "- 5 to 25: Authentic human writing OR deeply humanized text—high sentence-length burstiness (mixing 3–7 word sentences with 18–28 word sentences), natural contractions, concrete everyday verbs, and zero AI buzzwords.",
    "Return ONLY valid JSON with keys: aiScore (integer 0-100), summary (1 concise diagnostic sentence), and sentences (up to 5 key sentences with keys text, aiScore, note).",
  ].join("\n");

  const inputPayload = "Stylometric signal baseline: " + stylometricScore + "/100.\n\nText to inspect:\n" + text;
  let rawText: string | undefined;

  if (groqKey) {
    const g70 = await callGroqChat(groqKey, "llama-3.3-70b-versatile", judgePrompt, inputPayload, {
      temperature: 0,
      seed,
    });
    rawText = g70.text;
    if (!rawText) {
      const g120 = await callGroqChat(groqKey, "openai/gpt-oss-120b", judgePrompt, inputPayload, {
        temperature: 0,
        seed,
      });
      rawText = g120.text;
    }
  }

  if (!rawText && geminiKey) {
    const gem = await callGeminiChat(geminiKey, "gemini-3-flash-preview", judgePrompt, inputPayload, {
      temperature: 0,
      seed,
    });
    rawText = gem.text;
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

  const cacheKey = normalizeCacheKey(parsed.data.text);
  const cached = detectionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return json(cached.payload);
  }

  const local = analyzeText(parsed.data.text);
  const style = computeStylometricProfile(parsed.data.text);
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (token || process.env.GEMINI_API_KEY || "").trim();
  const seed = deterministicSeed(cacheKey);

  if (groqKey || geminiKey) {
    const judge = await detectWithLLM(groqKey, geminiKey, parsed.data.text, seed, style.score);
    if (judge) {
      // Blend deterministic stylometric score (45%) + deterministic LLM forensic judge (55%)
      const blendedAi = Math.max(2, Math.min(99, Math.round(style.score * 0.45 + judge.ai * 0.55)));
      const verdict =
        blendedAi >= 65 ? "Likely AI-written" : blendedAi >= 30 ? "Mixed / Edited" : "Likely Human-written";

      const mappedSentences =
        judge.sentences && judge.sentences.length > 0
          ? judge.sentences.map(s => ({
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

      detectionCache.set(cacheKey, { payload: responsePayload, expiresAt: Date.now() + 1000 * 60 * 60 });
      return json(responsePayload);
    }
  }

  const fallbackVerdict =
    style.score >= 65 ? "Likely AI-written" : style.score >= 30 ? "Mixed / Edited" : "Likely Human-written";
  const fallbackPayload = {
    ...local,
    ai: style.score,
    human: 100 - style.score,
    verdict: fallbackVerdict,
    source: "Tandext Stylometric Engine · Burstiness CV " + style.cv,
  };

  detectionCache.set(cacheKey, { payload: fallbackPayload, expiresAt: Date.now() + 1000 * 60 * 60 });
  return json(fallbackPayload);
}
