// The real AI Client adapter of each model provider. Only the entry points
// (src/server/main.ts and evals/main.ts) build them: tests never do.
import type { AiClient } from "../ai-client";
import { perProvider, type ProviderClientBuilders } from "../ai-client-factory";
import { createAnthropicAiClient } from "./anthropic-client";
import type { ModelProvider } from "./config";
import { createGroqAiClient, type GroqAiClientDeps } from "./groq-client";

/** What every real adapter is built with. `fetch` is the real one: `globalThis.fetch`. */
export type AdapterDeps = GroqAiClientDeps;

export const ADAPTERS: Readonly<
  Record<ModelProvider, (apiKey: string, deps: AdapterDeps) => AiClient>
> = {
  anthropic: createAnthropicAiClient,
  groq: createGroqAiClient,
};

/** The factory's builders over the real adapters. */
export function realClientBuilders(deps: AdapterDeps): ProviderClientBuilders {
  return perProvider((provider) => (apiKey) => ADAPTERS[provider](apiKey, deps));
}
