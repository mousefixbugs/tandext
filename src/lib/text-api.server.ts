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
  timeoutMs = 25000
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
  options: { isRetry?: boolean; auditNote?: string } = {}
): string {
  const minWords = Math.max(4, Math.round(targetWords * 0.94));
  const maxWords = Math.max(8, Math.round(targetWords * 1.16));

  const toneRules =
    tone === "Casual"
      ? "Write like a real person talking naturally—relaxed, conversational, with everyday phrasing and natural contractions (it's, don't, they're, that's, you'll)."
      : tone === "Academic"
      ? "Write like a thoughtful human researcher—clear, precise, and grounded in concrete phrasing rather than inflated buzzwords or repetitive sentence templates."
      : "Write like a sharp human writer or blogger—direct, engaging, warm, and natural. Use contractions where they flow naturally and favor concrete verbs over abstract nouns.";

  const rules = [
    "Rewrite the user's text so it reads 100% like authentic human writing and passes strict AI detection checks. " + toneRules,
    "Mandatory rewriting rules:",
    "1. STRICT LENGTH PRESERVATION: The input has " + targetWords + " words. Your rewritten output MUST be between " + minWords + " and " + maxWords + " words. Do NOT summarize, skip details, or shorten the text—rewrite every single point in full.",
    "2. DEEP STRUCTURAL REWRITE: Do not just swap synonyms. Change sentence order, flip passive/active clauses, merge or split clauses naturally, and vary how every sentence starts.",
    "3. HIGH BURSTINESS (RHYTHM VARIETY): Alternate sharply between short, punchy 4-to-9-word sentences and longer 16-to-28-word sentences. Never write three medium-length sentences in a row.",
    "4. ZERO LLM FINGERPRINTS: Never use overused AI words or transitions such as: transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, furthermore, moreover, additionally, or in conclusion.",
    "5. FACTUAL ACCURACY: Keep every fact, date, statistic, and proper noun completely accurate without inventing anything.",
    "6. OUTPUT FORMAT: Return ONLY the rewritten text—no title, no intro, no bullet notes, and no quotation marks.",
  ];

  if (options.isRetry) {
    rules.push(
      "CRITICAL LENGTH CORRECTION: Your previous draft was too short. Expand every point fully so your output is strictly between " +
        minWords +
        " and " +
        maxWords +
        " words while keeping natural human rhythm."
    );
  }

  if (options.auditNote) {
    rules.push(
      "CRITICAL HUMANIZATION POLISH: An AI detector flagged this draft (" +
        options.auditNote +
        "). Break up uniform sentence cadences, use more direct active verbs, vary sentence openings, and eliminate any remaining robotic phrasing while staying within " +
        minWords +
        " to " +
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

async function callGemini(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  timeoutMs = 24000
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const bodyPayload: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig: {
        maxOutputTokens: 8192,
        temperature,
        topP: 0.96,
      },
    };
    const res = await postJson(GEMINI_HOST, path, {}, bodyPayload, timeoutMs);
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

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.95,
  timeoutMs = 24000
): Promise<{ text?: string; error?: string }> {
  try {
    const res = await postJson(
      GROQ_HOST,
      "/openai/v1/chat/completions",
      { Authorization: "Bearer " + apiKey },
      {
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature,
        max_tokens: 8192,
      },
      timeoutMs
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Groq (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const payload = groqResponse.parse(JSON.parse(res.body));
    const text = payload.choices?.at(0)?.message?.content?.trim();
    return text ? { text } : { error: "Groq returned empty text." };
  } catch (err) {
    return { error: "Groq error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function generateRewriteOnce(
  geminiKey: string,
  groqKey: string,
  tone: "Natural" | "Casual" | "Academic",
  paragraph: string,
  options: { isRetry?: boolean; auditNote?: string } = {}
): Promise<{ text?: string; errors: string[] }> {
  const words = countWords(paragraph);
  const systemPrompt = buildHumanizePrompt(tone, words, options);
  const errors: string[] = [];

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, paragraph, 1.0);
    if (g3.text) return { text: g3.text, errors };
    if (g3.error) errors.push(g3.error);

    const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, paragraph, 1.0);
    if (g3Lite.text) return { text: g3Lite.text, errors };
    if (g3Lite.error) errors.push(g3Lite.error);
  }

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, paragraph, 0.95);
    if (gr.text) return { text: gr.text, errors };
    if (gr.error) errors.push(gr.error);
  }

  return { errors };
}

async function humanizeParagraph(
  geminiKey: string,
  groqKey: string,
  tone: "Natural" | "Casual" | "Academic",
  paragraph: string
): Promise<{ text?: string; errors: string[] }> {
  const originalWords = countWords(paragraph);
  const first = await generateRewriteOnce(geminiKey, groqKey, tone, paragraph, {});
  if (!first.text) return first;

  const firstWords = countWords(first.text);
  if (originalWords >= 25 && firstWords < Math.round(originalWords * 0.85)) {
    const second = await generateRewriteOnce(geminiKey, groqKey, tone, paragraph, { isRetry: true });
    if (second.text && countWords(second.text) > firstWords) {
      return { text: second.text, errors: second.errors };
    }
  }

  return first;
}

async function humanize(request: Request, key: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = rewriteSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters and a Natural, Casual, or Academic tone." }, 400);

  const geminiKey = (key || process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  if (!geminiKey && !groqKey) {
    return json({ error: "No API key found in Vercel environment variables (GEMINI_API_KEY or GROQ_API_KEY)." }, 503);
  }

  const paragraphs = splitParagraphs(parsed.data.text);
  const targets = paragraphs.length > 0 ? paragraphs : [parsed.data.text.trim()];
  const rewrittenParts: string[] = [];
  const allErrors: string[] = [];

  for (const para of targets) {
    const res = await humanizeParagraph(geminiKey, groqKey, parsed.data.tone, para);
    if (res.text) {
      rewrittenParts.push(res.text);
    } else {
      allErrors.push(...res.errors);
      if (rewrittenParts.length === 0) {
        return json({ error: allErrors.join(" | ") || "Humanization failed." }, 502);
      }
      rewrittenParts.push(para);
    }
  }

  let finalDraft = rewrittenParts.join("\n\n");

  try {
    const audit = await detectWithLLM(geminiKey, groqKey, finalDraft, 12000);
    if (audit && audit.ai >= 35) {
      const polished = await generateRewriteOnce(geminiKey, groqKey, parsed.data.tone, finalDraft, {
        auditNote: audit.summary,
      });
      if (polished.text && countWords(polished.text) >= Math.round(countWords(finalDraft) * 0.85)) {
        finalDraft = polished.text;
      }
    }
  } catch {
    // Keep pass-1 draft if verification times out
  }

  return json({ text: finalDraft });
}

export async function handleDetect(request: Request, token: string | undefined): Promise<Response> {
  try {
    return await detect(request, token);
  } catch {
    return json({ error: "Detection couldn't complete. Please try again." }, 500);
  }
}

async function queryHuggingFaceDetector(modelPath: string, hfToken: string, text: string): Promise<number | null> {
  try {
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
  } catch {
    return null;
  }
}

async function runHuggingFaceEnsemble(hfToken: string, text: string): Promise<{ score: number; label: string } | null> {
  const models = [
    { path: "/hf-inference/models/openai-community/roberta-base-openai-detector", label: "Hugging Face · RoBERTa" },
    { path: "/hf-inference/models/Hello-SimpleAI/chatgpt-detector-roberta", label: "Hugging Face · ChatGPT Detector" },
  ];
  for (const model of models) {
    const score = await queryHuggingFaceDetector(model.path, hfToken, text);
    if (score !== null) {
      return { score, label: model.label };
    }
  }
  return null;
}

async function detectWithLLM(
  geminiKey: string,
  groqKey: string,
  text: string,
  timeoutMs = 18000
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are an expert forensic AI writing detector. Evaluate whether the submitted text is raw LLM output, lightly edited AI text, or authentic human writing.",
    "Calibration rules:",
    "- Raw ChatGPT/Gemini/Claude output (uniform sentence length, symmetrical 'Not only X, but Y' structures, LLM buzzwords like transformative, delve, tapestry, foster, leverage, crucial, moreover, furthermore) -> score 75 to 98.",
    "- Mixed or lightly paraphrased AI text -> score 40 to 70.",
    "- Authentic human writing OR well-humanized text (high sentence-length burstiness mixing short 4-9 word sentences with longer ones, natural contractions, varied clause openings, concrete everyday verbs, zero LLM clichés) -> score 5 to 28.",
    "Return ONLY a single valid JSON object with keys: aiScore (integer 0-100), summary (1 short diagnostic sentence), and sentences (array of up to 5 key sentences with keys text, aiScore, note).",
  ].join("\n");

  let rawText: string | undefined;

  if (geminiKey) {
    const res = await callGemini("gemini-3-flash-preview", geminiKey, judgePrompt, text, 0.1, timeoutMs);
    rawText = res.text;
    if (!rawText) {
      const lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, judgePrompt, text, 0.1, timeoutMs);
      rawText = lite.text;
    }
  }

  if (!rawText && groqKey) {
    const gr = await callGroq(groqKey, judgePrompt, text, 0.1, timeoutMs);
    rawText = gr.text;
  }

  if (!rawText) return null;

  try {
    const start = rawText.indexOf("{");
    const end = rawText.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(rawText.slice(start, end + 1)));
    const clampedScore = Math.max(0, Math.min(100, Math.round(parsed.aiScore)));
    return {
      ai: clampedScore,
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

  const local = analyzeText(parsed.data.text);
  const hfToken = (token || process.env.HF_TOKEN || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();

  const [hfOutcome, judgeOutcome] = await Promise.allSettled([
    hfToken ? runHuggingFaceEnsemble(hfToken, parsed.data.text) : Promise.resolve(null),
    geminiKey || groqKey ? detectWithLLM(geminiKey, groqKey, parsed.data.text, 18000) : Promise.resolve(null),
  ]);

  const hfResult = hfOutcome.status === "fulfilled" ? hfOutcome.value : null;
  const judge = judgeOutcome.status === "fulfilled" ? judgeOutcome.value : null;

  if (judge) {
    const finalAi = hfResult !== null ? Math.round(hfResult.score * 0.45 + judge.ai * 0.55) : judge.ai;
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
      source: hfResult !== null ? hfResult.label + " + Tandext Neural Judge" : "Tandext Neural Detector · " + judge.summary,
    });
  }

  if (hfResult !== null) {
    const verdict =
      hfResult.score >= 65 ? "Likely AI-written" : hfResult.score >= 35 ? "Mixed / Edited" : "Likely Human-written";
    return json({ ...local, ai: hfResult.score, human: 100 - hfResult.score, verdict, source: hfResult.label });
  }

  return json({ ...local, source: "Local estimate · remote detector unavailable" });
}
