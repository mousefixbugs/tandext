import { describe, expect, it } from "vitest";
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
  it("requires a Gemini key before rewriting", async () => { await expect(humanizeText("Hello", "Natural", "")).rejects.toThrow("API key"); });
});