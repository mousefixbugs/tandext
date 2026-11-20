import https from "node:https";
import { z } from "zod";
import { analyzeText, MAX_CHARACTERS } from "./text-tools";

const textSchema = z.string().min(1).max(MAX_CHARACTERS).refine(value => value.trim().length > 0);
const detectionSchema = z.object({ text: textSchema });
const rewriteSchema = detectionSchema.extend({ tone: z.enum(["Natural", "Casual", "Academic"]) });
const geminiResponse = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }).optional() })).optional() });
const groqResponse = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().optional() }).optional() })).optional() });
const scoresSchema = z.array(z.object({ label: z.string(), score: z.number().min(0).max(1) }));
const aiJudgeSchema = z.object({ aiScore: z.number().min(0).max(100), summary: z.string() });

const GEMINI_HOST = ["generativelanguage", "googleapis", "com"].join(".");
const GROQ_HOST = ["api", "groq", "com"].join(".");
const HF_HOST = ["router", "huggingface", "co"].join(".");

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function postJson(hostname: string, path: string, headers: Record<string, string>, payload: unknown, timeoutMs = 40000): Promise<{ status: number; body: string }> {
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
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function splitParagraphs(text: string): string[] {
  const parts = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts : [text.trim()];
}

function buildHumanizePrompt(tone: "Natural" | "Casual" | "Academic", paragraphText: string, expandMore = false): string {
  const words = countWords(paragraphText);
  const minWords = Math.max(8, Math.round(words * (expandMore ? 0.98 : 0.92)));
  const maxWords = Math.max(minWords + 12, Math.round(words * 1.18));

  const toneVoice =
    tone === "Casual"
      ? "Voice: Everyday conversational English—like a thoughtful person talking plainly to a friend. Use natural contractions (it's, don't, they're, we've, isn't) and simple, direct words."
      : tone === "Academic"
      ? "Voice: Experienced human scholar—clear, direct, and grounded in concrete phrasing without stiff filler, inflated jargon, or repetitive templates."
      : "Voice: Sharp human writer or blogger—clear, warm, direct, and unpretentious. Use natural contractions and active, everyday verbs.";

  return [
    "You are rewriting a single paragraph so it sounds 100% written by a real human and passes strict AI-detection checks (GPTZero, ZeroGPT, Originality).",
    toneVoice,
    `Target length: between ${minWords} and ${maxWords} words (original is ${words} words). Do NOT summarize, skip details, or cut any ideas.`,
    "Follow these mandatory rewriting techniques:",
    "1. Deep structural overhaul: rebuild every sentence from scratch using different clause order and active voice instead of swapping a few synonyms.",
    "2. High burstiness (rhythm contrast): deliberately mix short, punchy 4-to-9-word sentences with longer, flowing 16-to-26-word sentences. Never write three medium sentences of similar length in a row.",
    "3. Break robotic transitions: never start consecutive sentences with 'This', 'It', 'Additionally', 'Moreover', 'Furthermore', 'Consequently', or 'By [verb]ing'.",
    "4. Banned AI vocabulary: never use transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, intricate, robust, or underscores.",
    "5. Keep every single fact, statistic, name, and meaning 100% accurate.",
    "6. Output ONLY the rewritten paragraph—no intro, no labels, no quotes.",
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
  temperature = 1.0,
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
        temperature: 0.95,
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

async function rewriteChunk(
  chunk: string,
  tone: "Natural" | "Casual" | "Academic",
  geminiKey: string,
  groqKey: string,
  errors: string[]
): Promise<string | null> {
  const inputWords = countWords(chunk);

  const attempt = async (expandMore: boolean): Promise<string | null> => {
    const prompt = buildHumanizePrompt(tone, chunk, expandMore);
    if (geminiKey) {
      const g3 = await callGemini("gemini-3-flash-preview", geminiKey, prompt, chunk, 1.0, true);
      if (g3.text) return g3.text;
      if (g3.error) errors.push(g3.error);

      const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, prompt, chunk, 1.0, true);
      if (g3Lite.text) return g3Lite.text;
      if (g3Lite.error) errors.push(g3Lite.error);
    }
    if (groqKey) {
      const gr = await callGroq(groqKey, prompt, chunk);
      if (gr.text) return gr.text;
      if (gr.error) errors.push(gr.error);
    }
    return null;
  };

  const first = await attempt(false);
  if (!first) return null;

  if (inputWords >= 15 && countWords(first) < Math.round(inputWords * 0.85)) {
    const second = await attempt(true);
    if (second && countWords(second) > countWords(first)) {
      return second;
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
  const errors: string[] = [];
  const rewrittenParagraphs: string[] = [];

  for (const para of paragraphs) {
    const rewritten = await rewriteChunk(para, parsed.data.tone, geminiKey, groqKey, errors);
    if (!rewritten) {
      return json({ error: errors.join(" | ") || "Humanization failed." }, 502);
    }
    rewrittenParagraphs.push(rewritten);
  }

  return json({ text: rewrittenParagraphs.join("\n\n") });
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
    "You are a calibrated forensic AI-writing detector. Evaluate whether the text was generated by an LLM or written/heavily edited by a human.",
    "Check these signals carefully:",
    "- AI indicators (raise score toward 75–98): uniform medium sentence lengths, symmetrical 'X is not just Y, it is Z' structures, repetitive transitions (Moreover, Furthermore, In conclusion), and generic LLM buzzwords (transformative, rapidly emerging, delve, tapestry, foster, leverage, crucial, landscape).",
    "- Human indicators (lower score toward 5–25): high burstiness (mix of very short 4-8 word sentences and longer 18+ word sentences), natural contractions, direct concrete verbs, idiomatic phrasing, and varied sentence openings.",
    "Be realistic and well-calibrated: do NOT falsely label genuinely varied, natural human-style writing as AI, and do NOT let formulaic ChatGPT prose pass as human.",
    "Return ONLY valid JSON: {\"aiScore\": number_0_to_100, \"summary\": \"concise 1-sentence explanation\"}",
  ].join("\n");

  const res = await callGemini("gemini-3-flash-preview", geminiKey, judgePrompt, text, 0.1, true);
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
      // fall through to Gemini neural detector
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
