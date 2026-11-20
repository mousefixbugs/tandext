import https from "node:https";
import { z } from "zod";
import { analyzeText, MAX_CHARACTERS } from "./text-tools";

const textSchema = z.string().min(1).max(MAX_CHARACTERS).refine(value => value.trim().length > 0);
const detectionSchema = z.object({ text: textSchema });
const rewriteSchema = detectionSchema.extend({ tone: z.enum(["Natural", "Casual", "Academic"]) });
const geminiResponse = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }).optional() })).optional() });
const groqResponse = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().optional() }).optional() })).optional() });
const scoresSchema = z.array(z.object({ label: z.string(), score: z.number().min(0).max(1) }));

const GEMINI_HOST = ["generativelanguage", "googleapis", "com"].join(".");
const GROQ_HOST = ["api", "groq", "com"].join(".");
const HF_HOST = ["router", "huggingface", "co"].join(".");

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function postJson(hostname: string, path: string, headers: Record<string, string>, payload: unknown, timeoutMs = 30000): Promise<{ status: number; body: string }> {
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

function buildHumanizePrompt(tone: "Natural" | "Casual" | "Academic"): string {
  const toneRules =
    tone === "Casual"
      ? "Write like a friendly everyday person speaking naturally. Use contractions and simple everyday words."
      : tone === "Academic"
      ? "Write like a thoughtful human researcher—clear, precise, and well-reasoned, without stiff filler phrases or robotic transitions."
      : "Write like a skilled human journalist or writer—clear, direct, warm, and natural. Use occasional contractions and plain everyday verbs.";

  return [
    `Rewrite the user's text so it sounds genuinely human-written. ${toneRules}`,
    "Strict anti-AI rules:",
    "1. Vary sentence lengths significantly—mix short 6–10 word sentences with medium 14–22 word sentences.",
    "2. Avoid common AI buzzwords such as: transformative force, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, moreover, furthermore, in conclusion, well-positioned to leverage, landscape, foster, and underscores.",
    "3. Keep every original fact, number, name, and meaning accurate without adding fake details.",
    "4. Output ONLY the rewritten text with no intro, commentary, or quotation marks.",
  ].join("\n");
}

export async function handleHumanize(request: Request, key: string | undefined): Promise<Response> {
  try {
    return await humanize(request, key);
  } catch (err) {
    return json({ error: `Server exception: ${err instanceof Error ? err.message : "Unknown error"}` }, 500);
  }
}

async function callGemini(model: string, apiKey: string, systemPrompt: string, userText: string): Promise<{ text?: string; error?: string }> {
  try {
    const path = `/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await postJson(GEMINI_HOST, path, {}, {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig: {
        maxOutputTokens: 4096,
        temperature: 0.9,
        topP: 0.95,
      },
    });
    if (res.status < 200 || res.status >= 300) {
      return { error: `Gemini ${model} (${res.status}): ${res.body.slice(0, 140)}` };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const firstCandidate = payload.candidates?.at(0);
    const text = firstCandidate?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: `Gemini ${model} returned empty text.` };
  } catch (err) {
    return { error: `Gemini ${model} error: ${err instanceof Error ? err.message : "failed"}` };
  }
}

async function callGroq(apiKey: string, systemPrompt: string, userText: string): Promise<{ text?: string; error?: string }> {
  try {
    const res = await postJson(
      GROQ_HOST,
      "/openai/v1/chat/completions",
      { Authorization: `Bearer ${apiKey}` },
      {
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature: 0.85,
        max_tokens: 4096,
      }
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: `Groq (${res.status}): ${res.body.slice(0, 140)}` };
    }
    const payload = groqResponse.parse(JSON.parse(res.body));
    const text = payload.choices?.at(0)?.message?.content?.trim();
    return text ? { text } : { error: "Groq returned empty text." };
  } catch (err) {
    return { error: `Groq error: ${err instanceof Error ? err.message : "failed"}` };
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

  const systemPrompt = buildHumanizePrompt(parsed.data.tone);
  const errors: string[] = [];

  if (geminiKey) {
    const g3 = await callGemini("gemini-3-flash-preview", geminiKey, systemPrompt, parsed.data.text);
    if (g3.text) return json({ text: g3.text });
    if (g3.error) errors.push(g3.error);

    const g3Lite = await callGemini("gemini-3.1-flash-lite-preview", geminiKey, systemPrompt, parsed.data.text);
    if (g3Lite.text) return json({ text: g3Lite.text });
    if (g3Lite.error) errors.push(g3Lite.error);
  }

  if (groqKey) {
    const gr = await callGroq(groqKey, systemPrompt, parsed.data.text);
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
    { Authorization: `Bearer ${hfToken}`, "x-wait-for-model": "true" },
    { inputs: text.slice(0, 1800) },
    25000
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

async function detect(request: Request, token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);
  const local = analyzeText(parsed.data.text);
  const hfToken = (token || process.env.HF_TOKEN || "").trim();
  if (!hfToken) return json(local);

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
    return json({ ...local, source: "Local estimate · remote detector busy" });
  } catch {
return json({ ...local, source: "Local estimate · remote detector unavailable" });
}
}
