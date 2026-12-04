// Picks the judge for a judge model: the model's catalog provider decides
// which implementation scores. Every provider in the catalog has a judge.
import type { TracerProvider } from "@opentelemetry/api";
import { modelEntry, type ModelProvider } from "../../src/server/ai/config";
import { createGroqJudge } from "./groq-judge";
import { createAnthropicJudge, type Judge } from "./judge";

export interface JudgeKeys {
  anthropicApiKey?: string | undefined;
  groqApiKey?: string | undefined;
}

export interface JudgesDeps {
  tracerProvider: TracerProvider;
  /** The Anthropic SDK's `fetch` option. Tests always pass a fake. */
  anthropicFetch?: typeof globalThis.fetch;
  /** Defaults to `globalThis.fetch`. Tests always pass a fake. */
  groqFetch?: typeof globalThis.fetch;
}

/** The providers with a judge implementation. A judge model must be one of theirs. */
export const JUDGE_PROVIDERS: readonly ModelProvider[] = ["anthropic", "groq"];

/**
 * The judge for a catalogued model. The commands check the catalog and the
 * key first; the judges are built lazily, so nothing is called here.
 */
export function createJudgeFor(keys: JudgeKeys, deps: JudgesDeps): (model: string) => Judge {
  return (model) => {
    const provider = modelEntry(model)?.provider;
    switch (provider) {
      case "anthropic":
        return createAnthropicJudge(
          keys.anthropicApiKey ?? "",
          {
            tracerProvider: deps.tracerProvider,
            ...(deps.anthropicFetch === undefined ? {} : { fetch: deps.anthropicFetch }),
          },
          model,
        );
      case "groq":
        return createGroqJudge(keys.groqApiKey ?? "", model, {
          tracerProvider: deps.tracerProvider,
          fetch: deps.groqFetch ?? globalThis.fetch,
        });
      case undefined:
        throw new Error(`"${model}" is not in MODEL_CATALOG`);
    }
  };
}
