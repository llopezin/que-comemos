import { describe, expect, it } from "vitest";
import { estimateCost } from "./cost";

describe("estimateCost", () => {
  it("prices raw input, cache write, cache read and output separately, in USD", () => {
    const cost = estimateCost("claude-sonnet-5-5", {
      inputTokens: 100,
      cacheCreationInputTokens: 500,
      cacheReadInputTokens: 2000,
      outputTokens: 500,
    });

    // 100 × $2 + 500 × $2.5 + 2,000 × $0.10 + 500 × $10, per million tokens
    expect(cost).toBeCloseTo(0.00665, 10);
  });

  it("uses each model's own prices", () => {
    const usage = {
      inputTokens: 1_000_000,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 1_000_000,
    };

    expect(estimateCost("claude-opus-5-5", usage)).toBeCloseTo(24, 10);
    expect(estimateCost("claude-haiku-5-5", usage)).toBeCloseTo(0.6, 10);
  });

  it("prices both gpt-oss models, with cached input at half the input price", () => {
    const usage = {
      inputTokens: 1_000_000,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 1_000_000,
      outputTokens: 1_000_000,
    };

    // $0.33 + $0.165 + $0.71 and $0.17 + $0.085 + $0.36
    expect(estimateCost("openai/gpt-oss-120b", usage)).toBeCloseTo(1.205, 10);
    expect(estimateCost("openai/gpt-oss-20b", usage)).toBeCloseTo(0.615, 10);
  });

  it("has no estimate for a model without a price", () => {
    const usage = {
      inputTokens: 10,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 10,
    };

    expect(estimateCost("claude-unknown-1", usage)).toBeUndefined();
  });
});
