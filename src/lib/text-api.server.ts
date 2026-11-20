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
const aiJudgeSchema = z.object({ aiScore: z.number().min(0).max(100), summary: z.string() });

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
  if (origin && origin !== new URL(request.url).origin) {
    return json({ error: "Cross-origin requests are not allowed." }, 403);
  }
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return json({ error: "Send a JSON request." }, 415);
  }
  const raw = await request.text();
  if (raw.length > 40000) return json({ error: "Request is too large." }, 413);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return json({ error: "Invalid JSON." }, 400);
  }
}

function buildHumanizePrompt(tone: "Natural" | "Casual" | "Academic", wordCount: number, charCount: number): string {
  const toneRules =
    tone === "Casual"
      ? "Write like a real person talking clearly to a friend—relaxed, conversational, with natural contractions (it's, don't, they're, that's) and plain everyday words."
      : tone === "Academic"
      ? "Write like an experienced human scholar—clear, direct, and grounded in concrete phrasing without stiff robotic transitions or inflated buzzwords."
      : "Write like a skilled human journalist or blogger—clear, direct, warm, and natural. Use contractions where natural and favor strong everyday verbs over abstract nouns.";

  return [
    "Rewrite the user's text sentence-by-sentence and paragraph-by-paragraph so it reads 100% like authentic human writing. " + toneRules,
    "CRITICAL LENGTH RULE: Do NOT summarize, shorten, or skip any details. Your output MUST stay between " +
      Math.round(wordCount * 0.95) +
      " and " +
      Math.round(wordCount * 1.15) +
      " words (around " +
      charCount +
      " characters). Every paragraph and point in the input must appear in your rewrite.",
    "STRICT ANTI-AI WRITING RULES:",
    "1. High sentence-length variance (burstiness): deliberately alternate between short 5-to-9-word sentences and longer 16-to-26-word sentences. Never write three medium-length sentences in a row.",
    "2. Break predictable LLM patterns: avoid starting consecutive sentences with 'This', 'It', 'Additionally', 'Moreover', 'Furthermore', or 'By [verb]ing'. Use natural human transitions, em-dashes, or direct statements.",
    "3. Zero AI buzzwords: never use words like transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, or underscores.",
    "4. Keep every single fact, date, statistic, and proper noun 100% accurate without inventing anything.",
    "5. Output ONLY the rewritten text—no title, no intro, no notes, no quotes.",
  ].join("\n");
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
  temperature = 0.95,
  disableThinking = true
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: 8192,
      temperature,
      topP: 0.95,
    };
    if (disableThinking) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const res = await postJson(GEMINI_HOST, path, {}, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig,
    });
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

async function callGroq(apiKey: string, systemPrompt: string, userText: string): Promise<{ text?: string; error?: string }> {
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
        temperature: 0.9,
        max_tokens: 8192,
      }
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

  const inputText = parsed.data.text.trim();
  const wordCount = inputText.split(/\s+/).filter(Boolean).length;
  const charCount = inputText.length;
  const systemPrompt = buildHumanizePrompt(parsed.data.tone, wordCount, charCount);
  const errors: string[] = [];

  if (geminiKey) {
    let g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, inputText, 0.95, true);
    if (!g3.text && g3.error?.includes("thinking")) {
      g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, inputText, 0.95, false);
    }
    if (g3.text) {
      if (g3.text.length < charCount * 0.82 && charCount > 250) {
        const expandPrompt =
          systemPrompt +
          "\nIMPORTANT: Your previous draft was too short (" +
          g3.text.length +
          " chars vs " +
          charCount +
          " chars). Rewrite the ENTIRE original text completely without skipping a single sentence or detail so it matches the full original length.";
        const retry = await callGemini("gemini-3-flash-preview", geminiKey, expandPrompt, inputText, 0.9, false);
        if (retry.text && retry.text.length >= g3.text.length) {
          return json({ text: retry.text });
        }
      }
      return json({ text: g3.text });
    }
    if (g3.error) errors.push(g3.error);

    const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, inputText, 0.95, false);
    if (g3Lite.text) return json({ text: g3Lite.text });
    if (g3Lite.error) errors.push(g3Lite.error);
  }

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, inputText);
    if (gr.text) return json({ text: gr.text });
    if (gr.error) errors.push(gr.error);
  }

  return json({ error: errors.join(" | ") || "Humanization failed." }, 502);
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
    20000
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

async function detectWithGemini(geminiKey: string, text: string): Promise<{ ai: number; summary: string } | null> {
  const judgePrompt = [
    "You are an expert forensic AI text detector. Analyze the submitted text for LLM fingerprints vs authentic human writing.",
    "Look closely at: (1) sentence-length burstiness and rhythmic variety, (2) presence of robotic AI buzzwords (transformative, rapidly emerging, delve, tapestry, foster, leverage, crucial, moreover, furthermore), (3) natural contractions, colloquialisms, and uneven human phrasing.",
    "Score from 0 to 100 where 0 = clearly human-written and 100 = clearly raw LLM output.",
    "Respond ONLY with valid JSON with keys aiScore (0-100) and summary (short 1-sentence reason).",
  ].join("\n");

  const res = await callGemini("gemini-3-flash-preview", geminiKey, judgePrompt, text, 0.1, false);
  if (!res.text) return null;
  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    return { ai: Math.round(parsed.aiScore), summary: parsed.summary };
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

  if (hfToken) {
    try {
      const models = [
        { path: "/hf-inference/models/openai-community/roberta-base-openai-detector", label: "Hugging Face · RoBERTa" },
        { path: "/hf-inference/models/Hello-SimpleAI/chatgpt-detector-roberta", label: "Hugging Face · ChatGPT Detector" },
      ];
      for (const model of models) {
        const aiScore = await queryHuggingFaceDetector(model.path, hfToken, parsed.data.text);
        if (aiScore !== null) {
          return json({ ...local, ai: aiScore, human: 100 - aiScore, source: model.label });
        }
      }
    } catch {
      // fall through to Gemini linguistic detector
    }
  }

  if (geminiKey) {
    const judge = await detectWithGemini(geminiKey, parsed.data.text);
    if (judge) {
      return json({
        ...local,
        ai: judge.ai,
        human: 100 - judge.ai,
        verdict: judge.ai >= 65 ? "Likely AI-written" : judge.ai >= 35 ? "Mixed / Edited" : "Likely Human-written",
        source: "Tandext Neural Detector · " + judge.summary,
      });
    }
  }

  return json({ ...local, source: "Local estimate · remote detector unavailable" });
}
