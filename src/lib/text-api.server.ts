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

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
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

function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n+/)
    .map(p => p.trim())
    .filter(p => p.length > 0);
}

function buildHumanizePrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  passNumber: 1 | 2,
  critique?: string
): string {
  const minWords = Math.max(4, Math.round(targetWords * 0.95));
  const maxWords = Math.max(8, Math.round(targetWords * 1.15));

  const toneRules =
    tone === "Casual"
      ? "Write like a candid, everyday human speaker—conversational, direct, using natural contractions (it's, don't, they're, that's, isn't) and straightforward spoken words."
      : tone === "Academic"
      ? "Write like an experienced human scholar—clear, precise, and analytical, preferring concrete verbs and direct claims over inflated AI filler."
      : "Write like a seasoned human columnist or essayist—sharp, unpretentious, rhythmic, and natural. Use contractions where they sound smooth and choose concrete everyday verbs over abstract nouns.";

  const rules = [
    "You are a master human editor rewriting text so it reads 100% like authentic human prose and passes strict AI detection checks. " + toneRules,
    "Mandatory rewriting rules:",
    "1. FULL LENGTH PRESERVATION: The input has " + targetWords + " words. Your output MUST be between " + minWords + " and " + maxWords + " words. Rewrite every single idea, nuance, and example—never summarize or drop points.",
    "2. DEEP SYNTACTIC REBUILDING: Never do light word-for-word synonym replacement. Invert sentence order, turn noun-heavy clauses into direct action verbs, vary grammatical openings, and break symmetrical LLM phrasing (like 'Not only X, but Y' or 'Equally important is...').",
    "3. EXTREME BURSTINESS (SENTENCE RHYTHM): Alternate sharply between short 4-to-9-word punchy sentences and longer 17-to-28-word multi-clause sentences. Never write two sentences of the same length or rhythm back-to-back.",
    "4. BANNED AI VOCABULARY: Never use words or transitions such as: transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, moral compass, fledgling, juggle, erode trust, furthermore, moreover, additionally, or in conclusion.",
    "5. FACTUAL INTEGRITY: Keep every fact, name, statistic, and claim accurate without inventing anything.",
    "6. CLEAN OUTPUT: Return ONLY the rewritten text—no title, no intro, no notes, and no quotation marks.",
  ];

  if (passNumber === 2) {
    rules.push(
      "CRITICAL SECOND-PASS OVERHAUL: A forensic AI detector flagged the previous draft (" +
        (critique || "uniform rhythm and polished LLM phrasing") +
        "). Rewrite it again with much bolder sentence-length contrast, simpler everyday words, natural contractions, and zero poetic/abstract clichés while staying strictly between " +
        minWords +
        " and " +
        maxWords +
        " words."
    );
  }

  return rules.join("\n");
}

export async function handleHumanize(request: Request, key: string | undefined): Promise<Response> {
  try {
    return await humanize(request, key);
  } catch (err) {
    return json({ error: "Server exception: " + (err instanceof Error ? err.message : "Unknown error") }, 500);
  }
}

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  seed?: number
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
        top_p: 0.95,
        frequency_penalty: 0.35,
        presence_penalty: 0.25,
        max_tokens: 8192,
      };
      if (typeof seed === "number") {
        payloadBody.seed = seed;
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

  return { error: lastError || "Groq request failed." };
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
      topP: 0.96,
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
      35000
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

async function generateWithFallback(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  seed?: number
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, userText, temperature, seed);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, userText, temperature, seed);
    if (g3.text) return { text: g3.text, errors };
    if (g3.error) errors.push(g3.error);

    const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, userText, temperature, seed);
    if (g3Lite.text) return { text: g3Lite.text, errors };
    if (g3Lite.error) errors.push(g3Lite.error);
  }

  return { errors };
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
  const pass1Prompt = buildHumanizePrompt(parsed.data.tone, inputWords, 1);
  const pass1 = await generateWithFallback(groqKey, geminiKey, pass1Prompt, parsed.data.text, 1.0);

  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = pass1.text;
  const draftWords = countWords(bestDraft);

  // Run an adversarial AI audit on the draft
  const audit = await detectWithLLM(groqKey, geminiKey, bestDraft);
  const needsSecondPass =
    (inputWords >= 30 && draftWords < Math.round(inputWords * 0.88)) ||
    (audit !== null && audit.ai >= 25);

  if (needsSecondPass) {
    const critique = audit
      ? "AI score " + audit.ai + "%: " + audit.summary
      : "draft was shorter than original (" + draftWords + " vs " + inputWords + " words)";
    const pass2Prompt = buildHumanizePrompt(parsed.data.tone, inputWords, 2, critique);
    const pass2 = await generateWithFallback(groqKey, geminiKey, pass2Prompt, bestDraft, 1.02);

    if (pass2.text) {
      const pass2Words = countWords(pass2.text);
      const pass2Audit = await detectWithLLM(groqKey, geminiKey, pass2.text);
      const pass2BetterScore =
        audit === null || pass2Audit === null ? true : pass2Audit.ai <= audit.ai;
      const pass2GoodLength = inputWords < 30 || pass2Words >= Math.min(draftWords, Math.round(inputWords * 0.88));

      if (pass2BetterScore && pass2GoodLength) {
        bestDraft = pass2.text;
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
    12000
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

function deterministicHash(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

const detectionCache = new Map<string, { ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> }>();

async function detectWithLLM(
  groqKey: string,
  geminiKey: string,
  text: string
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const normalizedKey = text.trim().replace(/\s+/g, " ");
  const cached = detectionCache.get(normalizedKey);
  if (cached) return cached;

  const judgePrompt = [
    "You are a deterministic forensic AI writing detector. Score the submitted text consistently on a 0 to 100 scale.",
    "Strict scoring rubric:",
    "- 80 to 100: Raw LLM output (uniform medium sentence lengths, symmetrical 'Not only X, but Y' / 'Equally important is...' patterns, poetic AI metaphors like 'moral compass', 'fledgling innovators', 'erode trust', 'transformative', 'delve', 'tapestry', 'foster', 'leverage', 'crucial').",
    "- 45 to 79: Lightly edited AI text (some varied vocabulary, but still keeps predictable AI sentence symmetry or formal transitions).",
    "- 5 to 25: Authentic human writing OR deeply humanized prose (high burstiness mixing short 4-9 word sentences with longer 17-28 word sentences, natural contractions, direct concrete verbs, varied sentence openings, zero LLM clichés).",
    "Return ONLY a single valid JSON object with keys: aiScore (integer 0-100), summary (1 concise diagnostic sentence), and sentences (array of up to 5 notable sentences with keys text, aiScore, note).",
  ].join("\n");

  const fixedSeed = deterministicHash(normalizedKey) % 1000000;
  // Use temperature 0 + fixed seed so identical text always receives the exact same score
  const res = await generateWithFallback(groqKey, geminiKey, judgePrompt, text, 0, fixedSeed);
  if (!res.text) return null;

  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    const result = {
      ai: Math.max(0, Math.min(100, Math.round(parsed.aiScore))),
      summary: parsed.summary,
      sentences: parsed.sentences,
    };
    if (detectionCache.size > 200) {
      const firstKey = detectionCache.keys().next().value;
      if (firstKey) detectionCache.delete(firstKey);
    }
    detectionCache.set(normalizedKey, result);
    return result;
  } catch {
    return null;
  }
}

async function detect(request: Request, token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);

  const local = analyzeText(parsed.data.text);
  const hfToken = (token || process.env.HF_TOKEN || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();

  const hfPromise = hfToken
    ? (async () => {
        const models = [
          { path: "/hf-inference/models/openai-community/roberta-base-openai-detector", label: "Hugging Face · RoBERTa" },
          { path: "/hf-inference/models/Hello-SimpleAI/chatgpt-detector-roberta", label: "Hugging Face · ChatGPT Detector" },
        ];
        for (const model of models) {
          const score = await queryHuggingFaceDetector(model.path, hfToken, parsed.data.text);
          if (score !== null) return { score, label: model.label };
        }
        return null;
      })()
    : Promise.resolve(null);

  const llmPromise = groqKey || geminiKey ? detectWithLLM(groqKey, geminiKey, parsed.data.text) : Promise.resolve(null);

  const [hfOutcome, llmOutcome] = await Promise.allSettled([hfPromise, llmPromise]);
  const hfResult = hfOutcome.status === "fulfilled" ? hfOutcome.value : null;
  const judge = llmOutcome.status === "fulfilled" ? llmOutcome.value : null;

  if (judge) {
    const finalAi = hfResult !== null ? Math.round(hfResult.score * 0.4 + judge.ai * 0.6) : judge.ai;
    const verdict =
      finalAi >= 65 ? "Likely AI-written" : finalAi >= 35 ? "Mixed / Edited" : "Likely Human-written";
    const mappedSentences =
      judge.sentences && judge.sentences.length > 0
        ? judge.sentences.map(s => ({
            text: s.text,
            ai: Math.max(0, Math.min(100, Math.round(s.aiScore))),
            note: s.note,
          }))
        : local.sentences;

    return json({
      ...local,
      ai: finalAi,
      human: 100 - finalAi,
      verdict,
      sentences: mappedSentences,
      source: hfResult !== null ? hfResult.label + " + Tandext Neural Detector" : "Tandext Neural Detector · " + judge.summary,
    });
  }

  if (hfResult !== null) {
    const verdict =
      hfResult.score >= 65 ? "Likely AI-written" : hfResult.score >= 35 ? "Mixed / Edited" : "Likely Human-written";
    return json({ ...local, ai: hfResult.score, human: 100 - hfResult.score, verdict, source: hfResult.label });
  }

  return json({ ...local, source: "Local estimate · remote detector unavailable" });
}
