import type { Usage } from "../ai-client";
import { modelEntry } from "./config";

/**
 * The estimated cost in USD of `usage` on `model`, from the model catalog.
 * Uses Anthropic's raw fields: `inputTokens` excludes the cache tokens.
 * `undefined` for a model with no price.
 */
export function estimateCost(model: string, usage: Usage): number | undefined {
  const price = modelEntry(model)?.price;
  if (price === undefined) return undefined;
  return (
    (usage.inputTokens * price.input +
      usage.cacheCreationInputTokens * price.cacheWrite +
      usage.cacheReadInputTokens * price.cacheRead +
      usage.outputTokens * price.output) /
    1_000_000
  );
}
