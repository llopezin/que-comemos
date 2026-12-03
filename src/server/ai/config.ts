// The AI Client's config: defaults in code, model ids overridable by env for
// eval variants. Loaded into `Config.ai` by `loadConfig`.

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AiConfig {
  /** The model that proposes recipes. Env: RECIPES_MODEL. */
  recipesModel: string;
  /** Covers thinking plus the answer: 4 cards and a thinking spike. */
  recipesMaxTokens: number;
  recipesEffort: Effort;
  /** The model that adapts a recipe in the Adaptation Chat. Env: ADAPTATION_MODEL. */
  adaptationModel: string;
  /** One short reply plus one complete card in `update_recipe`. */
  adaptationMaxTokens: number;
  adaptationEffort: Effort;
  /** Shared by both routes. */
  retry: RetryConfig;
}

/** The adapter's retry loop and timers (ADR 0006). Times in milliseconds. */
export interface RetryConfig {
  /** Attempts per AI Client call, the first included. */
  maxAttempts: number;
  /** Backoff before the second attempt; it doubles per retry up to `backoffMaxMs`, then takes jitter. */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** A longer `retry-after` gives up at once instead of waiting. */
  retryAfterCapMs: number;
  /** From sending the request to the first upstream SSE event. Well above 20 s, so slow is not an error. */
  firstByteTimeoutMs: number;
  /** The longest gap between upstream SSE events once the stream has started. */
  stallTimeoutMs: number;
}

/** USD per million tokens. `cacheWrite` is the 5-minute TTL write. */
export interface ModelPrice {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
};

/**
 * The shortest prefix each model caches, in tokens. Every model that may serve
 * either route, challengers included: a shorter `system` silently doesn't cache.
 */
export const CACHE_MINIMUM_TOKENS: Readonly<Record<string, number>> = {
  "claude-sonnet-5-5": 512,
  "claude-haiku-5-5": 512,
};

/**
 * Throws when a resolved model has no price, so the server refuses to start
 * rather than leave the Usage Limit uncounted.
 */
export function loadAiConfig(env: Readonly<Record<string, string | undefined>>): AiConfig {
  return {
    recipesModel: pricedModel(
      "RECIPES_MODEL",
      modelFromEnv(env.RECIPES_MODEL, "claude-sonnet-5-5"),
    ),
    recipesMaxTokens: 6000,
    recipesEffort: "low",
    adaptationModel: pricedModel(
      "ADAPTATION_MODEL",
      modelFromEnv(env.ADAPTATION_MODEL, "claude-haiku-5-5"),
    ),
    adaptationMaxTokens: 3000,
    adaptationEffort: "low",
    retry: {
      maxAttempts: 3,
      backoffBaseMs: 1000,
      backoffMaxMs: 8000,
      retryAfterCapMs: 10_000,
      firstByteTimeoutMs: 60_000,
      stallTimeoutMs: 30_000,
    },
  };
}

/** The env's model id, or the default when it is unset or blank. */
function modelFromEnv(value: string | undefined, fallback: string): string {
  const model = value?.trim();
  return model === undefined || model === "" ? fallback : model;
}

function pricedModel(envVar: string, model: string): string {
  if (MODEL_PRICES[model] === undefined) {
    throw new Error(
      `${envVar} is "${model}", which has no price in MODEL_PRICES; add one so its cost counts toward the Usage Limit`,
    );
  }
  return model;
}
