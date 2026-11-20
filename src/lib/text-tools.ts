export const MAX_CHARACTERS = 5000;
export type Tone = "Natural" | "Casual" | "Academic";
export type Detection = { ai: number; human: number; feedback: { sentence: string; note: string }[]; source: string };

export function limitText(text: string) { return text.slice(0, MAX_CHARACTERS); }

export function analyzeText(text: string): Detection {
  const sentences = text.match(/[^.!?]+[.!?]*/g)?.map(s => s.trim()).filter(Boolean) ?? [];
  const lengths = sentences.map(s => s.split(/\s+/).length);
  const mean = lengths.reduce((a, b) => a + b, 0) / Math.max(lengths.length, 1);
  const variance = lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(lengths.length, 1);
  const burstiness = Math.sqrt(variance) / Math.max(mean, 1);
  const words = text.toLowerCase().match(/\b\w+\b/g) ?? [];
  const diversity = new Set(words).size / Math.max(words.length, 1);
  const formulaic = (text.match(/\b(furthermore|moreover|in conclusion|it is important to note|delve|tapestry|landscape)\b/gi) ?? []).length;
  const ai = Math.max(8, Math.min(92, Math.round(65 - burstiness * 48 + (1 - diversity) * 20 + formulaic * 5)));
  return { ai, human: 100 - ai, source: "Local writing-pattern estimate", feedback: sentences.slice(0, 5).map((sentence, i) => ({ sentence, note: Math.abs((lengths[i] ?? 0) - mean) < mean * .2 ? "Consistent sentence length; a more uniform writing pattern." : "Varied sentence length; a more natural writing rhythm." })) };
}

export async function detectText(text: string): Promise<Detection> {
  try {
    const response = await fetch("/api/detect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error("Detector unavailable");
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || !("ai" in payload) || typeof payload.ai !== "number" || payload.ai < 0 || payload.ai > 100 || !("source" in payload) || typeof payload.source !== "string") throw new Error("Unexpected response");
    return { ...analyzeText(text), ai: payload.ai, human: 100 - payload.ai, source: payload.source };
  } catch { return { ...analyzeText(text), source: "Local estimate · remote detector unavailable" }; }
}

export async function humanizeText(text: string, tone: Tone): Promise<string> {
  const response = await fetch("/api/humanize", { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(55000), body: JSON.stringify({ text, tone }) });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : "Humanization couldn't complete. Please try again.");
  if (typeof data !== "object" || data === null || !("text" in data) || typeof data.text !== "string" || !data.text.trim()) throw new Error("No rewrite was returned. Please try again.");
  return data.text;
}