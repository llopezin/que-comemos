// The scripted fake AI Client (ADR 0006). It drives the use cases, the routes
// and the UI. Give it one script per expected call: retries, corrections and
// regenerations each consume one, and a call past the queue throws.
import {
  AiClientError,
  ZERO_USAGE,
  type AdaptRecipeInput,
  type AiCallOptions,
  type AiClient,
  type AiClientErrorKind,
  type AiClientEvent,
  type AiStream,
  type ProposeRecipesInput,
  type StopReason,
  type Usage,
} from "../../src/server/ai-client";

export type ScriptStep =
  | AiClientEvent
  | { type: "delay"; ms: number }
  | { type: "hangUntilAbort"; usage: Usage }
  | { type: "fail"; kind: AiClientErrorKind; usage: Usage; attempts: number };

export type Script = readonly ScriptStep[];

export type FakeAiCall =
  | { method: "proposeRecipes"; input: ProposeRecipesInput; signal: AbortSignal }
  | { method: "adaptRecipe"; input: AdaptRecipeInput; signal: AbortSignal };

export interface FakeAiClient extends AiClient {
  /** Every call made so far, in order, including one past the queue. */
  readonly calls: readonly FakeAiCall[];
}

export function text(delta: string): ScriptStep {
  return { type: "text", delta };
}

/** An Adaptation's `update_recipe` call has started: comes before its `output`. */
export function outputStarted(): ScriptStep {
  return { type: "output_started" };
}

export function output(value: unknown): ScriptStep {
  return { type: "output", value };
}

export function done(details: { stopReason?: StopReason; usage?: Usage } = {}): ScriptStep {
  return {
    type: "done",
    stopReason: details.stopReason ?? "end_turn",
    usage: details.usage ?? ZERO_USAGE,
  };
}

/** Waits `ms` on `setTimeout`, so fake timers control it. */
export function delay(ms: number): ScriptStep {
  return { type: "delay", ms };
}

/** Waits until the call's signal aborts, then fails as `aborted`. */
export function hangUntilAbort(details: { usage?: Usage } = {}): ScriptStep {
  return { type: "hangUntilAbort", usage: details.usage ?? ZERO_USAGE };
}

export function fail(
  kind: AiClientErrorKind,
  details: { usage?: Usage; attempts?: number } = {},
): ScriptStep {
  return {
    type: "fail",
    kind,
    usage: details.usage ?? ZERO_USAGE,
    attempts: details.attempts ?? 1,
  };
}

export function createFakeAiClient(scripts: readonly Script[]): FakeAiClient {
  const calls: FakeAiCall[] = [];

  // Records the call and takes its script eagerly, so a call past the queue
  // throws at the call site rather than on first iteration.
  function start(call: FakeAiCall): AiStream {
    calls.push(call);
    const script = scripts[calls.length - 1];
    if (script === undefined) {
      throw new Error(
        `unexpected AI Client call #${String(calls.length)} (${call.method}): only ${String(scripts.length)} script(s) were queued`,
      );
    }
    return play(script, call.signal);
  }

  return {
    calls,
    proposeRecipes(input: ProposeRecipesInput, { signal }: AiCallOptions) {
      return start({ method: "proposeRecipes", input, signal });
    },
    adaptRecipe(input: AdaptRecipeInput, { signal }: AiCallOptions) {
      return start({ method: "adaptRecipe", input, signal });
    },
  };
}

async function* play(script: Script, signal: AbortSignal): AiStream {
  for (const step of script) {
    switch (step.type) {
      case "delay":
        await new Promise((resolve) => setTimeout(resolve, step.ms));
        break;
      case "hangUntilAbort":
        await untilAborted(signal);
        throw new AiClientError(
          "aborted",
          { attempts: 1, usage: step.usage },
          { cause: signal.reason },
        );
      case "fail":
        throw new AiClientError(step.kind, { attempts: step.attempts, usage: step.usage });
      default:
        yield step;
    }
  }
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
}
