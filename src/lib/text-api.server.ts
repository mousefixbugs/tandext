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

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function postJson(
  hostname: string,
  path: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 45000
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

function buildDeepHumanizePrompt(tone: "Natural" | "Casual" | "Academic", targetWords: number): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.95));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  const toneStyle =
    tone === "Casual"
      ? "Voice: Conversational, warm, and candid—like an articulate person speaking off the cuff. Use natural contractions (it's, don't, we're, can't, that's), idiomatic phrasing, and relaxed rhythm."
      : tone === "Academic"
      ? "Voice: Experienced human scholar—authoritative, clear, and analytical, using concrete subject-verb phrasing rather than padded nominalizations or formulaic transitions."
      : "Voice: Sharp human essayist or journalist—clear, vivid, unpretentious, and engaging. Use natural contractions where they fit and active, concrete verbs.";

  return [
    "You are an elite human ghostwriter and editor. Your job is to completely rewrite the user's draft so it reads 100% like authentic human prose and leaves zero statistical AI fingerprints.",
    toneStyle,
    "CRITICAL REWRITING DIRECTIVES:",
    "1. FULL LENGTH PRESERVATION: The input has " + targetWords + " words. Your output MUST be between " + minWords + " and " + maxWords + " words. Keep EVERY paragraph break, every example, every argument, and every detail. Never summarize or compress.",
    "2. RADICAL SYNTACTIC RESTRUCTURING: Never mirror the input sentence-by-sentence with swapped synonyms. Rebuild sentences from the ground up: invert clause order, turn passive constructions into active voice, combine choppy thoughts, and split bloated AI sentences.",
    "3. EXTREME BURSTINESS & PERPLEXITY: Deliberately vary sentence lengths across a wide range—follow a 22-word nuanced sentence with a crisp 5-word sentence, then an 11-word observation. Never write three sentences of similar length in a row.",
    "4. BREAK ALL LLM PATTERNS: Never start consecutive sentences with the same word. Eliminate symmetrical 'Not only X, but also Y' templates, 'By [verb]ing...' openers, and robotic list-like cadence.",
    "5. STRICT BANNED VOCABULARY: Never use: transformative, rapidly emerging, ever-evolving, paving the way, delve, tapestry, testament, crucial, vital, pivotal, realm, landscape, foster, leverage, holistic, underscores, multifaceted, nuanced, game-changer, furthermore, moreover, additionally, consequently, in conclusion, ultimately.",
    "6. FACTUAL INTEGRITY: Keep every name, statistic, date, and core claim 100% accurate without inventing facts.",
    "7. OUTPUT ONLY THE REWRITTEN TEXT: No preamble, no explanation, no headers, no quotes.",
  ].join("\n");
}

function buildAdversarialPolishPrompt(
  tone: "Natural" | "Casual" | "Academic",
  targetWords: number,
  diagnosticFeedback: string
): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.95));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  return [
    "An AI detector flagged the draft below because: " + diagnosticFeedback,
    "Perform a deep human editorial overhaul in a " + tone.toLowerCase() + " voice so it reads unmistakably like a human writer.",
    "1. Keep the length strictly between " + minWords + " and " + maxWords + " words with all paragraphs and facts intact.",
    "2. Break up uniform sentence cadences: inject short 4-to-8-word sentences alongside longer complex sentences, use natural contractions, em-dashes, or rhetorical turns where organic, and vary every sentence opener.",
    "3. Strip out any remaining stiff, formal, or predictable LLM phrasing.",
    "4. Return ONLY the final polished text.",
  ].join("\n");
}

async function callGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  timeoutMs = 35000
): Promise<{ text?: string; error?: string }> {
  try {
    const res = await postJson(
      GROQ_HOST,
      "/openai/v1/chat/completions",
      { Authorization: "Bearer " + apiKey },
      {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature,
        top_p: 0.96,
        frequency_penalty: 0.35,
        presence_penalty: 0.25,
        max_tokens: 8192,
      },
      timeoutMs
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const payload = groqResponse.parse(JSON.parse(res.body));
    const text = payload.choices?.at(0)?.message?.content?.trim();
    return text ? { text } : { error: "Groq " + model + " returned empty text." };
  } catch (err) {
    return { error: "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userText: string,
  temperature = 1.0,
  timeoutMs = 25000
): Promise<{ text?: string; status?: number; error?: string }> {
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
      timeoutMs
    );
    if (res.status < 200 || res.status >= 300) {
      return { status: res.status, error: "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 140) };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const firstCandidate = payload.candidates?.at(0);
    const text = firstCandidate?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini " + model + " returned empty text." };
  } catch (err) {
    return { error: "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function runBestModel(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature: number
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  if (groqKey) {
    const g70 = await callGroq(groqKey, "llama-3.3-70b-versatile", systemPrompt, userText, temperature, 35000);
    if (g70.text) return { text: g70.text, errors };
    if (g70.error) errors.push(g70.error);

    const g120 = await callGroq(groqKey, "openai/gpt-oss-120b", systemPrompt, userText, temperature, 35000);
    if (g120.text) return { text: g120.text, errors };
    if (g120.error) errors.push(g120.error);
  }

  if (geminiKey) {
    const gem3 = await callGemini(geminiKey, "gemini-3-flash-preview", systemPrompt, userText, temperature, 25000);
    if (gem3.text) return { text: gem3.text, errors };
    if (gem3.error) errors.push(gem3.error);

    if (gem3.status !== 429) {
      const gemLite = await callGemini(geminiKey, "gemini-3.1-flash-lite-preview", systemPrompt, userText, temperature, 25000);
      if (gemLite.text) return { text: gemLite.text, errors };
      if (gemLite.error) errors.push(gemLite.error);
    }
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

  const originalWords = countWords(parsed.data.text);
  const pass1Prompt = buildDeepHumanizePrompt(parsed.data.tone, originalWords);
  const pass1 = await runBestModel(groqKey, geminiKey, pass1Prompt, parsed.data.text, 1.0);

  if (!pass1.text) {
    return json({ error: pass1.errors.join(" | ") || "Humanization failed." }, 502);
  }

  let bestDraft = pass1.text;

  // Adversarial AI check + Pass 2 deep human polish if any AI markers remain
  const audit = await runForensicDetector(groqKey, geminiKey, bestDraft);
  const draftWords = countWords(bestDraft);
  const tooShort = originalWords >= 30 && draftWords < Math.round(originalWords * 0.85);
  const stillFlagged = audit !== null && audit.ai >= 30;

  if (stillFlagged || tooShort) {
    const reason = stillFlagged
      ? audit.summary + " (AI score: " + audit.ai + "%)"
      : "Output was too short (" + draftWords + " words vs target " + originalWords + " words).";
    const pass2Prompt = buildAdversarialPolishPrompt(parsed.data.tone, originalWords, reason);
    const pass2 = await runBestModel(groqKey, geminiKey, pass2Prompt, bestDraft, 1.02);

    if (pass2.text) {
      const pass2Words = countWords(pass2.text);
      if (!tooShort || pass2Words >= draftWords) {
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

async function runForensicDetector(
  groqKey: string,
  geminiKey: string,
  text: string
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const judgePrompt = [
    "You are an expert forensic linguistic AI detector. Analyze the submitted text objectively to distinguish raw/lightly-edited LLM prose from authentic human writing.",
    "Evaluate four signals:",
    "1. Perplexity & word choice: predictable high-probability LLM tokens and clichés (transformative, delve, tapestry, foster, leverage, crucial, vital, pivotal, realm, landscape, moreover, furthermore, in conclusion) indicate AI.",
    "2. Burstiness & cadence: uniform 14-20 word sentences with symmetrical structure indicate AI; sharp alternation between short 4-9 word sentences and longer 16-28 word sentences indicates human.",
    "3. Rhetorical voice: natural contractions, concrete verbs, and varied clause openings indicate human.",
    "Calibration:",
    "- Raw ChatGPT/Gemini/Claude output -> 75 to 98.",
    "- Lightly edited or mixed AI text -> 40 to 70.",
    "- Authentic human writing OR deeply humanized prose with high burstiness and zero LLM clichés -> 4 to 26.",
    "Respond ONLY with valid JSON: {\"aiScore\": number, \"summary\": \"1 concise diagnostic sentence\", \"sentences\": [{\"text\": \"...\", \"aiScore\": number, \"note\": \"...\"}]} (include up to 5 key sentences).",
  ].join("\n");

  const res = await runBestModel(groqKey, geminiKey, judgePrompt, text, 0.1);
  if (!res.text) return null;

  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    const clampedAi = Math.max(0, Math.min(100, Math.round(parsed.aiScore)));
    return {
      ai: clampedAi,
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

  const local = analyzeText(parsed.data.text);
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();

  if (groqKey || geminiKey) {
    const forensic = await runForensicDetector(groqKey, geminiKey, parsed.data.text);
    if (forensic) {
      const verdict =
        forensic.ai >= 65
          ? "Likely AI-written"
          : forensic.ai >= 35
          ? "Mixed / Edited"
          : "Likely Human-written";
      const mappedSentences =
        forensic.sentences && forensic.sentences.length > 0
          ? forensic.sentences.map(s => ({
              text: s.text,
              ai: Math.max(0, Math.min(100, Math.round(s.aiScore))),
              note: s.note,
            }))
          : local.sentences;

      return json({
        ...local,
        ai: forensic.ai,
        human: 100 - forensic.ai,
        verdict,
        sentences: mappedSentences,
        source: "Tandext Neural Detector · " + forensic.summary,
      });
    }
  }

  return json({ ...local, source: "Local estimate · add GROQ_API_KEY or GEMINI_API_KEY" });
}
