// The AI Client's config: defaults in code, model ids overridable by env for
// eval variants. Loaded into `Config.ai` by `loadConfig`.

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AiConfig {
  /** The model that proposes recipes. Env: RECIPES_MODEL. */
  recipesModel: string;
  /** Covers thinking plus the answer: 4 cards and a thinking spike. */
  recipesMaxTokens: number;
  recipesEffort: Effort;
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
 * the recipes route, challengers included: a shorter `system` silently doesn't cache.
 */
export const CACHE_MINIMUM_TOKENS: Readonly<Record<string, number>> = {
  "claude-sonnet-5-5": 512,
  "claude-haiku-5-5": 512,
};

export function loadAiConfig(env: Readonly<Record<string, string | undefined>>): AiConfig {
  const recipesModel = env.RECIPES_MODEL?.trim();
  return {
    recipesModel:
      recipesModel === undefined || recipesModel === "" ? "claude-sonnet-5-5" : recipesModel,
    recipesMaxTokens: 6000,
    recipesEffort: "low",
  };
}
