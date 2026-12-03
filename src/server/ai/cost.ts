import type { Usage } from "../ai-client";
import { MODEL_PRICES } from "./config";

/**
 * The estimated cost in USD of `usage` on `model`, from the price table.
 * Uses Anthropic's raw fields: `inputTokens` excludes the cache tokens.
 * `undefined` for a model with no price.
 */
export function estimateCost(model: string, usage: Usage): number | undefined {
  const price = MODEL_PRICES[model];
  if (price === undefined) return undefined;
  return (
    (usage.inputTokens * price.input +
      usage.cacheCreationInputTokens * price.cacheWrite +
      usage.cacheReadInputTokens * price.cacheRead +
      usage.outputTokens * price.output) /
    1_000_000
  );
}
