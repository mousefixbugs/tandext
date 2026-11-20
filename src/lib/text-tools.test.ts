import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeText, limitText, humanizeText } from "./text-tools";

describe("workspace rules", () => {
  it("limits input to 5,000 characters", () => { expect(limitText("a".repeat(5001))).toHaveLength(5000); });
  it("detects without an API key and returns complementary percentages", () => {
    const result = analyzeText("I went outside. The weather was surprisingly nice, so I stayed a little longer than planned. Nice!");
    expect(result.ai).toBeGreaterThanOrEqual(0);
    expect(result.ai).toBeLessThanOrEqual(100);
    expect(result.ai + result.human).toBe(100);
    expect(result.feedback).toHaveLength(3);
  });
  afterEach(() => vi.unstubAllGlobals());
  it("rewrites through the app endpoint without a visitor key", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ text: "Hello there" }));
    vi.stubGlobal("fetch", fetcher);
    expect(await humanizeText("Hello", "Natural")).toBe("Hello there");
    expect(fetcher).toHaveBeenCalledWith("/api/humanize", expect.objectContaining({ body: JSON.stringify({ text: "Hello", tone: "Natural" }) }));
  });
});