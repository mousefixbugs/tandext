// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDetect, handleHumanize } from "./text-api.server";
import { analyzeText } from "./text-tools";

const sample = "I went outside. The weather was nice, so I stayed a little longer. Nice!";
function request(body: unknown, path = "detect") {
  return new Request(`https://tandext.example/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json", origin: "https://tandext.example" }, body: JSON.stringify(body) });
}
afterEach(() => vi.unstubAllGlobals());

describe("server provider rules", () => {
  it("falls back without HF_TOKEN", async () => {
    expect(await (await handleDetect(request({ text: sample }), undefined)).json()).toEqual(analyzeText(sample));
  });
  it("falls back when Hugging Face is rate limited", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 429 })));
    const data = await (await handleDetect(request({ text: sample }), "test-token")).json();
    expect(data.ai).toBe(analyzeText(sample).ai);
    expect(data.source).toBe("Local estimate · remote detector unavailable");
  });
  it("uses RoBERTa remote scores with complementary percentages", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json([[{ label: "Fake", score: 0.87 }, { label: "Real", score: 0.13 }]]));
    vi.stubGlobal("fetch", fetcher);
    const data = await (await handleDetect(request({ text: sample }), "test-token")).json();
    expect(data.ai).toBe(87); expect(data.human).toBe(13);
    expect(fetcher.mock.calls[0]?.[0]).toContain("roberta-base-openai-detector");
  });
  it.each(["Natural", "Casual", "Academic"])("uses Gemini Flash and the %s tone server-side", async tone => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: "A natural rewrite." }] } }] }));
    vi.stubGlobal("fetch", fetcher);
    const response = await handleHumanize(request({ text: sample, tone }, "humanize"), "test-key");
    expect(await response.json()).toEqual({ text: "A natural rewrite." });
    expect(fetcher.mock.calls[0]?.[0]).toContain("gemini-2.5-flash:generateContent");
    const init = fetcher.mock.calls[0]?.[1];
    expect(JSON.parse(init.body).systemInstruction.parts[0].text).toContain(`${tone.toLowerCase()} tone`);
    expect(init.headers["x-goog-api-key"]).toBe("test-key");
  });
  it("rejects unsupported tones before spending provider quota", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect((await handleHumanize(request({ text: sample, tone: "Formal" }), "test-key")).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("enforces the 5,000-character server limit", async () => {
    expect((await handleDetect(request({ text: "a".repeat(5001) }), undefined)).status).toBe(400);
    expect((await handleDetect(request({ text: "a".repeat(5000) }), undefined)).status).toBe(200);
  });
  it("returns an honest unavailable response without Gemini credentials", async () => {
    expect((await handleHumanize(request({ text: sample, tone: "Natural" }), undefined)).status).toBe(503);
  });
  it("rejects cross-origin calls", async () => {
    const req = request({ text: sample }); req.headers.set("origin", "https://other.example");
    expect((await handleDetect(req, undefined)).status).toBe(403);
  });
  it.each([handleDetect, handleHumanize])("returns JSON when reading the request body throws", async handler => {
    const req = request({ text: sample, tone: "Natural" });
    vi.spyOn(req, "text").mockRejectedValue(new Error("Unreadable request body"));
    const response = await handler(req, "test-credential");
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toHaveProperty("error");
  });
  it.each([handleDetect, handleHumanize])("returns JSON for malformed request JSON", async handler => {
    const req = new Request("https://tandext.example/api/detect", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    const response = await handler(req, "test-credential");
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Invalid JSON." });
  });
  it("returns JSON when Gemini throws instead of a response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Provider offline")));
    const response = await handleHumanize(request({ text: sample, tone: "Natural" }), "test-key");
    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toHaveProperty("error");
  });
  it("falls back when the remote detector returns non-JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("A server error has occurred")));
    const response = await handleDetect(request({ text: sample }), "test-token");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ ...analyzeText(sample), source: "Local estimate · remote detector unavailable" });
  });
});