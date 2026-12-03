import { describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { CACHE_MINIMUM_TOKENS, MODEL_PRICES } from "./config";

describe("the AI config", () => {
  it("proposes recipes with Sonnet 5.5, 6,000 max tokens and low effort by default", () => {
    expect(loadConfig({}).ai).toMatchObject({
      recipesModel: "claude-sonnet-5-5",
      recipesMaxTokens: 6000,
      recipesEffort: "low",
    });
  });

  it("adapts recipes with Haiku 5.5, 3,000 max tokens and low effort by default", () => {
    expect(loadConfig({}).ai).toMatchObject({
      adaptationModel: "claude-haiku-5-5",
      adaptationMaxTokens: 3000,
      adaptationEffort: "low",
    });
  });

  it("lets the env override the adaptation model, for eval variants", () => {
    expect(loadConfig({ ADAPTATION_MODEL: "claude-sonnet-5-5" }).ai.adaptationModel).toBe(
      "claude-sonnet-5-5",
    );
    expect(loadConfig({ ADAPTATION_MODEL: "  " }).ai.adaptationModel).toBe("claude-haiku-5-5");
  });

  it("holds the retry numbers and timers, the first-byte timeout well above 20 s", () => {
    const { retry } = loadConfig({}).ai;
    expect(retry).toEqual({
      maxAttempts: 3,
      backoffBaseMs: 1000,
      backoffMaxMs: 8000,
      retryAfterCapMs: 10_000,
      firstByteTimeoutMs: 60_000,
      stallTimeoutMs: 30_000,
    });
    expect(retry.firstByteTimeoutMs).toBeGreaterThanOrEqual(2 * 20_000);
  });

  it("lets the env override the recipes model, for eval variants", () => {
    expect(loadConfig({ RECIPES_MODEL: "claude-haiku-5-5" }).ai.recipesModel).toBe(
      "claude-haiku-5-5",
    );
  });

  it("prices each model per MTok: input, 5-minute cache write, cache read, output", () => {
    expect(MODEL_PRICES).toEqual({
      "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
      "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
      "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
    });
  });

  it("holds the cache minimum of every model that may serve the recipes route", () => {
    expect(CACHE_MINIMUM_TOKENS).toEqual({
      "claude-sonnet-5-5": 512,
      "claude-haiku-5-5": 512,
    });
  });
});
