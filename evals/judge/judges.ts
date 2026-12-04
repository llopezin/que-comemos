// Picks the judge for a judge model: the model's catalog provider decides
// which implementation scores. Opus and the Groq models can judge.
import type { TracerProvider } from "@opentelemetry/api";
import { apiKeyOf, type ApiKeys } from "../../src/server/ai-client-factory";
import { MODEL_CATALOG, modelEntry, type ModelProvider } from "../../src/server/ai/config";
import { createGroqJudge } from "./groq-judge";
import { createAnthropicJudge, JUDGE_MODEL, type Judge } from "./judge";

/** The providers' keys; a missing one is checked by the commands first. */
export type JudgeKeys = Partial<ApiKeys>;

export interface JudgesDeps {
  tracerProvider: TracerProvider;
  /** The Anthropic SDK's `fetch` option. Tests always pass a fake. */
  anthropicFetch?: typeof globalThis.fetch;
  /** Defaults to `globalThis.fetch`. Tests always pass a fake. */
  groqFetch?: typeof globalThis.fetch;
}

/** Each provider's judge: which of its models may judge, and how one is built. */
const JUDGES: Readonly<
  Record<
    ModelProvider,
    {
      canJudge(model: string): boolean;
      create(apiKey: string, model: string, deps: JudgesDeps): Judge;
    }
  >
> = {
  anthropic: {
    // Only the calibrated Opus judge: other Claude models have no judge (the spec's choice).
    canJudge: (model) => model === JUDGE_MODEL,
    create: (apiKey, model, deps) =>
      createAnthropicJudge(apiKey, model, {
        tracerProvider: deps.tracerProvider,
        ...(deps.anthropicFetch === undefined ? {} : { fetch: deps.anthropicFetch }),
      }),
  },
  groq: {
    canJudge: () => true,
    create: (apiKey, model, deps) =>
      createGroqJudge(apiKey, model, {
        tracerProvider: deps.tracerProvider,
        fetch: deps.groqFetch ?? globalThis.fetch,
      }),
  },
};

/** Whether `model` may judge: a catalogued model its provider's judge accepts. */
export function hasJudge(model: string): boolean {
  const provider = modelEntry(model)?.provider;
  return provider !== undefined && JUDGES[provider].canJudge(model);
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
    if (provider === undefined) throw new Error(`"${model}" is not in MODEL_CATALOG`);
    return JUDGES[provider].create(apiKeyOf(keys, provider) ?? "", model, deps);
  };
}
