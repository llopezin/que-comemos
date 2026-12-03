// The timing AI Client wrapper: decorates any AI Client and records, per call,
// the time to its first event and its total time, from an injected clock. The
// use cases stay untouched: time to first token is measured here.
import type { AiCallOptions, AiClient, AiStream } from "../src/server/ai-client";
import type { Clock } from "../src/server/deps";

export interface CallTiming {
  method: "proposeRecipes" | "adaptRecipe";
  /** From the call to its first event; `null` when it failed before any. */
  ttftMs: number | null;
  /** From the call to its last event, or to its failure. */
  totalMs: number;
}

export interface TimedAiClient {
  client: AiClient;
  /** One entry per finished call, in finishing order. */
  readonly calls: readonly CallTiming[];
}

export function timeAiClient(inner: AiClient, clock: Clock): TimedAiClient {
  const calls: CallTiming[] = [];

  // Stamped at the call, not at the generator's first pull.
  function timed(
    method: CallTiming["method"],
    start: (options: AiCallOptions) => AiStream,
    options: AiCallOptions,
  ): AiStream {
    return play(method, clock.now().getTime(), start(options));
  }

  async function* play(
    method: CallTiming["method"],
    startedAt: number,
    stream: AiStream,
  ): AiStream {
    let ttftMs: number | null = null;
    try {
      for await (const event of stream) {
        ttftMs ??= clock.now().getTime() - startedAt;
        yield event;
      }
    } finally {
      calls.push({ method, ttftMs, totalMs: clock.now().getTime() - startedAt });
    }
  }

  return {
    calls,
    client: {
      proposeRecipes: (input, options) =>
        timed("proposeRecipes", (o) => inner.proposeRecipes(input, o), options),
      adaptRecipe: (input, options) =>
        timed("adaptRecipe", (o) => inner.adaptRecipe(input, o), options),
    },
  };
}
