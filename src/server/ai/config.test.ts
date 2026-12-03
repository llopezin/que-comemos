import { describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { CACHE_MINIMUM_TOKENS, MODEL_CATALOG, modelEntry } from "./config";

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

  it("holds the retry numbers and timers, the non-stream timeout at 60 s and the first-byte timeout well above 20 s", () => {
    const { retry } = loadConfig({}).ai;
    expect(retry).toEqual({
      maxAttempts: 3,
      backoffBaseMs: 1000,
      backoffMaxMs: 8000,
      retryAfterCapMs: 10_000,
      firstByteTimeoutMs: 60_000,
      stallTimeoutMs: 30_000,
      nonStreamTimeoutMs: 60_000,
    });
    expect(retry.firstByteTimeoutMs).toBeGreaterThanOrEqual(2 * 20_000);
  });

  it("lets the env override the recipes model, for eval variants", () => {
    expect(loadConfig({ RECIPES_MODEL: "claude-haiku-5-5" }).ai.recipesModel).toBe(
      "claude-haiku-5-5",
    );
  });

  it("catalogs each model with its provider and price per MTok: input, cache write, cache read, output", () => {
    expect(MODEL_CATALOG).toEqual({
      "claude-opus-5-5": {
        provider: "anthropic",
        price: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
      },
      "claude-sonnet-5-5": {
        provider: "anthropic",
        price: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
      },
      "claude-haiku-5-5": {
        provider: "anthropic",
        price: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
      },
      "openai/gpt-oss-120b": {
        provider: "groq",
        price: { input: 0.33, cacheWrite: 0.33, cacheRead: 0.165, output: 0.71 },
      },
      "openai/gpt-oss-20b": {
        provider: "groq",
        price: { input: 0.17, cacheWrite: 0.17, cacheRead: 0.085, output: 0.36 },
      },
    });
  });

  it("looks a model up by its full id, with no provider prefix", () => {
    expect(modelEntry("openai/gpt-oss-120b")?.provider).toBe("groq");
    expect(modelEntry("claude-sonnet-5-5")?.provider).toBe("anthropic");
    expect(modelEntry("gpt-oss-120b")).toBeUndefined();
    expect(modelEntry("groq/openai/gpt-oss-120b")).toBeUndefined();
  });

  it("holds the cache minimum of every model that may serve the recipes route", () => {
    expect(CACHE_MINIMUM_TOKENS).toEqual({
      "claude-sonnet-5-5": 512,
      "claude-haiku-5-5": 512,
    });
  });
});
