// Picks the judge for a judge model: the model's catalog provider decides
// which implementation scores. Opus and the Groq models can judge.
import type { TracerProvider } from "@opentelemetry/api";
import { MODEL_CATALOG, modelEntry } from "../../src/server/ai/config";
import { createGroqJudge } from "./groq-judge";
import { createAnthropicJudge, JUDGE_MODEL, type Judge } from "./judge";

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

/**
 * Whether `model` may judge: the calibrated Opus judge, or any Groq model in
 * the catalog. Other Claude models have no judge (the spec's choice).
 */
export function hasJudge(model: string): boolean {
  return model === JUDGE_MODEL || modelEntry(model)?.provider === "groq";
}

/** A Spanish usage error when `model` can't judge; `undefined` when it can. */
export function noJudge(model: string): string | undefined {
  if (hasJudge(model)) return undefined;
  const judges = Object.keys(MODEL_CATALOG).filter(hasJudge);
  return `--judge «${model}» no tiene juez. Modelos que pueden juzgar: ${judges.join(", ")}.`;
}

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
