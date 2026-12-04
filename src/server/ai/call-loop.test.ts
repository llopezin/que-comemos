// The call loop's own seam: the real loop, driven by a fake provider attempt.
// The Anthropic adapter tests cover the loop through real HTTP; these cover
// what only a second provider needs: a non-streamed call and its own names.
import { SpanStatusCode } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestMetrics } from "../../../test/support/metrics";
import { AiClientError, type Usage } from "../ai-client";
import { loadConfig } from "../config";
import { createLogger } from "../logger";
import {
  callModel,
  type Attempt,
  type AttemptContext,
  type CallPlan,
  type LiveEvent,
  type Provider,
} from "./call-loop";
import { createGenAiInstruments, TELEMETRY_SCOPE } from "./genai-telemetry";

const USAGE: Usage = {
  inputTokens: 100,
  outputTokens: 50,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

const GROQ: Provider = {
  name: "groq",
  attemptSpanName: "groq.attempt",
  logRejected: () => undefined,
};

function setUpLoop() {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const loop = {
    clock: { now: () => new Date() },
    random: () => 0.5,
    logger: createLogger({ destination: { write: () => undefined } }),
    retry: loadConfig({}).ai.retry,
    tracer: tracerProvider.getTracer(TELEMETRY_SCOPE),
    instruments: createGenAiInstruments(createTestMetrics().meterProvider),
  };
  return { loop, spans: () => exporter.getFinishedSpans() };
}

function plan(attempt: Attempt<string>, overrides: Partial<CallPlan<string>> = {}) {
  return {
    provider: GROQ,
    model: "openai/gpt-oss-120b",
    maxTokens: 3000,
    reasoningLevel: "low",
    outputType: "json",
    prompt: {},
    signal: new AbortController().signal,
    live: false,
    timing: { streamed: true },
    attempt,
    ...overrides,
  } satisfies CallPlan<string>;
}

/** Runs a call to the end: its live events, its result, or its error. */
async function settle(stream: AsyncGenerator<LiveEvent, unknown>) {
  const events: LiveEvent[] = [];
  try {
    for (;;) {
      const step = await stream.next();
      if (step.done === true) return { events, result: step.value, error: undefined };
      events.push(step.value);
    }
  } catch (error) {
    return { events, result: undefined, error };
  }
}

/** Waits `ms`, or rejects when the attempt's signal aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    });
  });
}

/** Headers at once, then an upstream event every 20 s, forever. */
function endlessAttempt(seen: AttemptContext[]): Attempt<string> {
  return async function* (context) {
    seen.push(context);
    yield* [];
    context.responded(200);
    for (;;) {
      await wait(20_000, context.signal);
      context.eventStarted();
      context.eventHandled();
    }
  };
}

describe("the call loop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bounds a non-streamed call by its whole-response timeout, past the first-byte and stall timers", async () => {
    const { loop, spans } = setUpLoop();
    const seen: AttemptContext[] = [];
    // An attempt that goes quiet for longer than the stall timer (30 s) and
    // runs past the first-byte timer (60 s): neither applies here.
    const quiet: Attempt<string> = async function* (context) {
      seen.push(context);
      yield* [];
      await wait(45_000, context.signal);
      context.responded(200);
      await wait(1_000_000, context.signal);
      return { output: "{}", stopReason: "end_turn", ...noIds };
    };

    const call = settle(
      callModel(loop, plan(quiet, { timing: { streamed: false, responseTimeoutMs: 90_000 } })),
    );
    await vi.advanceTimersByTimeAsync(89_999);
    expect(seen[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { error } = await call;

    expect(seen).toHaveLength(1);
    expect(seen[0]?.signal.aborted).toBe(true);
    expect(error).toBeInstanceOf(AiClientError);
    expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
    const chat = spans().find((span) => span.name.startsWith("chat "));
    expect(chat?.attributes["gen_ai.request.stream"]).toBe(false);
    expect(chat?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("does not let upstream events extend a non-streamed call's timeout", async () => {
    const { loop } = setUpLoop();
    const seen: AttemptContext[] = [];

    const call = settle(
      callModel(
        loop,
        plan(endlessAttempt(seen), { timing: { streamed: false, responseTimeoutMs: 90_000 } }),
      ),
    );
    await vi.advanceTimersByTimeAsync(90_000);
    const { error } = await call;

    expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
  });

  it("names its spans after the provider", async () => {
    const { loop, spans } = setUpLoop();
    const done: Attempt<string> = async function* (context) {
      await Promise.resolve();
      yield* [];
      context.usage(USAGE);
      return { output: "{}", stopReason: "end_turn", ...noIds };
    };

    const { result } = await settle(callModel(loop, plan(done)));

    expect(result).toMatchObject({ result: { output: "{}" }, usage: USAGE });
    const names = spans().map((span) => span.name);
    expect(names).toEqual(["groq.attempt", "chat openai/gpt-oss-120b"]);
    expect(spans()[1]?.attributes["gen_ai.provider.name"]).toBe("groq");
  });
});

const noIds = { responseId: undefined, responseModel: undefined };
