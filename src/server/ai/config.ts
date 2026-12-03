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
  /** From sending a non-streamed request to its whole response. */
  nonStreamTimeoutMs: number;
}

/** USD per million tokens. `cacheWrite` is the 5-minute TTL write. */
export interface ModelPrice {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Who serves a model. A route's provider is its model's, so a model id alone picks it. */
export type ModelProvider = "anthropic" | "groq";

export interface ModelCatalogEntry {
  provider: ModelProvider;
  price: ModelPrice;
}

/**
 * Every model a route or the eval judge may use. A model outside it has no
 * price, so the server refuses it at startup. Groq charges no cache write:
 * its `cacheWrite` equals `input` and is never used.
 */
export const MODEL_CATALOG: Readonly<Record<string, ModelCatalogEntry>> = {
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
};

/** The catalog entry for an exact model id, or `undefined` for an uncatalogued model. */
export function modelEntry(model: string): ModelCatalogEntry | undefined {
  return Object.hasOwn(MODEL_CATALOG, model) ? MODEL_CATALOG[model] : undefined;
}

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
      nonStreamTimeoutMs: 60_000,
    },
  };
}

/** The env's model id, or the default when it is unset or blank. */
function modelFromEnv(value: string | undefined, fallback: string): string {
  const model = value?.trim();
  return model === undefined || model === "" ? fallback : model;
}

function pricedModel(envVar: string, model: string): string {
  if (modelEntry(model) === undefined) {
    throw new Error(
      `${envVar} is "${model}", which has no price in MODEL_CATALOG; add one so its cost counts toward the Usage Limit`,
    );
  }
  return model;
}
