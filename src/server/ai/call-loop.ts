// The AI Client's provider-agnostic call loop (ADR 0006). A provider plugs in
// one attempt: one HTTP call that yields normalised live events and returns,
// or throws, a normalised result. The loop owns everything around it:
//
// - the retry policy, capped backoff with jitter and `retry-after` up to a cap;
// - the first-byte and stall timers, or one whole-response timer when the
//   call is not streamed;
// - the caller's abort, and the rule that nothing is retried once a live
//   event has reached the caller;
// - the `chat {model}` span and one `{provider}.attempt` child per attempt;
// - the GenAI instruments, usage summing and the cost estimate.
import {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import {
  AiClientError,
  addUsage,
  ZERO_USAGE,
  type AiClientErrorKind,
  type AiClientEvent,
  type StopReason,
  type Usage,
} from "../ai-client";
import type { AppLogger, Clock, Random } from "../deps";
import type { RetryConfig } from "./config";
import { estimateCost } from "./cost";
import { ATTR, usageAttributes, type GenAiInstruments } from "./genai-telemetry";

/** What the loop needs from its host adapter. */
export interface CallLoop {
  clock: Clock;
  random: Random;
  logger: AppLogger;
  retry: RetryConfig;
  tracer: Tracer;
  instruments: GenAiInstruments;
}

/** The events an attempt streams as they arrive, before its output. */
export type LiveEvent = Extract<AiClientEvent, { type: "text" | "output_started" }>;

/** Where an attempt was when it ended. */
export type StreamPhase = "request" | "response" | "streaming" | "done";

/**
 * What the loop hands one attempt. The attempt reports its progress here as
 * it goes, so a failure midway still carries its usage, phase and status.
 */
export interface AttemptContext {
  /** The caller's signal joined with the loop's timers. Pass it to the HTTP call. */
  signal: AbortSignal;
  /** 1 for the first attempt. */
  number: number;
  /** Response headers arrived. */
  responded(status: number): void;
  /** An upstream event arrived: pauses the timers while it is handled. */
  eventStarted(): void;
  /** The event is handled: the stall timer starts again. */
  eventHandled(): void;
  /** The first text or output chunk arrived. Later calls are ignored. */
  firstChunk(): void;
  /**
   * This attempt's usage so far; the latest value wins. `estimated` marks a
   * usage the provider didn't report, for an attempt that may end without it.
   */
  usage(usage: Usage, options?: { estimated?: boolean }): void;
}

/** What a successful attempt read. `output` is the provider's own. */
export interface AttemptResult<Output> {
  output: Output;
  stopReason: StopReason;
  /** This attempt's usage. */
  usage: Usage;
  /** Set when the usage is an estimate, not what the provider reported. */
  usageEstimated?: boolean;
  responseId: string | undefined;
  responseModel: string | undefined;
}

/** One HTTP call to the provider. Throws an `AttemptFailure`; anything else is a cut. */
export type Attempt<Output> = (
  context: AttemptContext,
) => AsyncGenerator<LiveEvent, AttemptResult<Output>>;

/** Why one attempt failed, in the AI Client's vocabulary. */
export class AttemptFailure extends Error {
  constructor(
    readonly kind: AiClientErrorKind,
    readonly details: {
      /** The provider's error type, else its client's error class. */
      errorType: string;
      /** The provider's finer error code, when it sends one (Groq's `error.code`). */
      errorCode?: string | undefined;
      status?: number | undefined;
      /** A `retry-after` the response asked for, in ms. */
      retryAfterMs?: number | undefined;
      /** The provider's request id, for the rejection log. */
      requestId?: string | undefined;
    },
  ) {
    super(`attempt failed: ${kind}`);
  }
}

/** A model provider behind the AI Client. */
export interface Provider {
  /** `gen_ai.provider.name`. */
  name: string;
  /** The attempt span's name. */
  attemptSpanName: string;
  /**
   * Logs a request the provider rejected. Only ids and the error type: never
   * the prompt, the Person's data or the raw message (ADR 0003).
   */
  logRejected(logger: AppLogger, failure: AttemptFailure): void;
}

/** What a call sends, and how it streams. */
export interface CallPlan<Output> {
  provider: Provider;
  model: string;
  maxTokens: number;
  reasoningLevel: string;
  outputType: "json" | "text";
  /** Prompt name, version and repair kind, on the chat span and every attempt span. */
  prompt: Attributes;
  signal: AbortSignal;
  /**
   * Whether live events reach the caller as they arrive. Once one has, no
   * failure is retried: the Person has already seen part of the reply.
   */
  live: boolean;
  /**
   * A streamed call runs the first-byte and stall timers. A non-streamed one
   * is bounded by a single whole-response timer instead.
   */
  timing: { streamed: true } | { streamed: false; responseTimeoutMs: number };
  attempt: Attempt<Output>;
}

/** One call: the `chat {model}` span around the retry loop. Returns the successful attempt. */
export async function* callModel<Output>(
  loop: CallLoop,
  plan: CallPlan<Output>,
): AsyncGenerator<LiveEvent, { result: AttemptResult<Output>; usage: Usage }> {
  const { model, signal } = plan;
  const shared: Attributes = {
    [ATTR.operationName]: "chat",
    [ATTR.providerName]: plan.provider.name,
    [ATTR.requestModel]: model,
  };
  const chat = loop.tracer.startSpan(`chat ${model}`, {
    kind: SpanKind.CLIENT,
    attributes: {
      ...shared,
      [ATTR.requestMaxTokens]: plan.maxTokens,
      [ATTR.requestReasoningLevel]: plan.reasoningLevel,
      [ATTR.requestStream]: plan.timing.streamed,
      [ATTR.outputType]: plan.outputType,
      ...plan.prompt,
    },
  });
  const chatContext = trace.setSpan(context.active(), chat);
  const startedAt = loop.clock.now().getTime();

  let usage: Usage = ZERO_USAGE;
  /** Whether any attempt's usage in `usage` is an estimate. */
  let usageEstimated = false;
  let attempts = 0;
  let delayMs = 0;
  let yielded = false;
  let success: Success<Output> | undefined;
  let chatEnded = false;
  try {
    for (;;) {
      attempts += 1;
      const attempt = runAttempt(loop, plan, {
        number: attempts,
        retryDelayMs: delayMs,
        chatContext,
        shared,
      });
      try {
        for (;;) {
          const step = await attempt.next();
          if (step.done === true) {
            success = step.value;
            break;
          }
          if (plan.live) {
            yielded = true;
            yield step.value;
          }
        }
        usage = addUsage(usage, success.result.usage);
        usageEstimated ||= success.usageEstimated;
        break;
      } catch (error) {
        const failure =
          error instanceof FailedAttempt
            ? error
            : new FailedAttempt("stream_interrupted", ZERO_USAGE, false, undefined);
        usage = addUsage(usage, failure.usage);
        usageEstimated ||= failure.usageEstimated;
        // After the first event, the reply is cut, never retried.
        if (yielded) throw new AiClientError(afterFirstEvent(failure.kind), { attempts, usage });
        const next = nextStep(loop, failure, attempts);
        if (next.type === "give_up") throw new AiClientError(next.kind, { attempts, usage });
        delayMs = next.delayMs;
        if (!(await sleep(delayMs, signal))) {
          throw new AiClientError("aborted", { attempts, usage });
        }
        loop.instruments.recordRetry(shared);
      } finally {
        // Ends the attempt when the caller stops reading mid-stream.
        await attempt.return(undefined as never);
      }
    }
  } catch (error) {
    endChatWithError(loop, chat, error, { startedAt, shared, usageEstimated });
    chatEnded = true;
    throw error;
  } finally {
    // The caller stopped reading mid-stream: count it as a cancellation.
    if (!chatEnded && success === undefined) {
      endChatWithError(loop, chat, new AiClientError("aborted", { attempts, usage }), {
        startedAt,
        shared,
        usageEstimated,
      });
    }
  }

  const { result, firstChunkAt } = success;
  const seconds = (loop.clock.now().getTime() - startedAt) / 1000;
  const cost = estimateCost(model, usage);
  chat.setAttributes({
    ...(result.responseId === undefined ? {} : { [ATTR.responseId]: result.responseId }),
    ...(result.responseModel === undefined ? {} : { [ATTR.responseModel]: result.responseModel }),
    [ATTR.responseFinishReasons]: [result.stopReason],
    ...usageAttributes(usage),
    [ATTR.attempt]: attempts,
    ...(cost === undefined ? {} : { [ATTR.costEstimated]: cost }),
    ...(usageEstimated ? { [ATTR.usageEstimated]: true } : {}),
  });
  if (firstChunkAt !== undefined) {
    const firstChunk = (firstChunkAt - startedAt) / 1000;
    chat.setAttribute(ATTR.responseTimeToFirstChunk, firstChunk);
    loop.instruments.recordTimeToFirstChunk(firstChunk, shared);
  }
  loop.instruments.recordDuration(seconds, shared);
  chat.end();
  return { result, usage };
}

/** A successful attempt, with when its first chunk arrived (epoch ms). */
interface Success<Output> {
  result: AttemptResult<Output>;
  firstChunkAt: number | undefined;
  usageEstimated: boolean;
}

/** A failed attempt as the retry loop sees it. */
class FailedAttempt extends Error {
  constructor(
    readonly kind: AiClientErrorKind,
    /** This attempt's usage only. */
    readonly usage: Usage,
    readonly usageEstimated: boolean,
    readonly retryAfterMs: number | undefined,
  ) {
    super(`attempt failed: ${kind}`);
  }
}

/**
 * A failure after the first event: the caller's abort and our timers keep
 * their kind; anything else upstream is a cut.
 */
function afterFirstEvent(kind: AiClientErrorKind): AiClientErrorKind {
  return kind === "aborted" || kind === "timeout" || kind === "stalled"
    ? kind
    : "stream_interrupted";
}

/** Kinds the loop retries, before the first event reaches the caller. */
const RETRYABLE: ReadonlySet<AiClientErrorKind> = new Set([
  "rate_limited",
  "overloaded",
  "server_error",
  "stream_interrupted",
]);

type NextStep = { type: "retry"; delayMs: number } | { type: "give_up"; kind: AiClientErrorKind };

/** After a failed attempt: retry after a wait in ms, or give up with a kind. */
function nextStep(loop: CallLoop, failure: FailedAttempt, attempts: number): NextStep {
  const { retry } = loop;
  if (!RETRYABLE.has(failure.kind) || attempts >= retry.maxAttempts) {
    return { type: "give_up", kind: failure.kind };
  }
  if (failure.retryAfterMs !== undefined) {
    // Honoured up to the cap. Above it, waiting would outlast the Person's patience.
    return failure.retryAfterMs > retry.retryAfterCapMs
      ? { type: "give_up", kind: "rate_limited" }
      : { type: "retry", delayMs: failure.retryAfterMs };
  }
  // Capped exponential backoff, keeping 50–100 % of it as jitter.
  const backoff = Math.min(retry.backoffMaxMs, retry.backoffBaseMs * 2 ** (attempts - 1));
  return { type: "retry", delayMs: Math.round(backoff * (0.5 + loop.random() * 0.5)) };
}

/** Waits `ms`. Resolves `false` at once if the signal aborts first. */
function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

interface AttemptOptions {
  number: number;
  /** The wait before this attempt, in ms. */
  retryDelayMs: number;
  chatContext: Context;
  shared: Attributes;
}

/** The caller aborted before the attempt began. */
class AbortedBeforeStart extends Error {}

/**
 * One attempt inside its span and timers. Yields the provider's live events
 * and returns what it read. Throws a `FailedAttempt` carrying this attempt's usage.
 */
async function* runAttempt<Output>(
  loop: CallLoop,
  plan: CallPlan<Output>,
  options: AttemptOptions,
): AsyncGenerator<LiveEvent, Success<Output>> {
  const { retry } = loop;
  const span = loop.tracer.startSpan(
    plan.provider.attemptSpanName,
    {
      attributes: {
        [ATTR.attempt]: options.number,
        ...plan.prompt,
        [ATTR.retryDelay]: options.retryDelayMs / 1000,
      },
    },
    options.chatContext,
  );
  let usage: Usage = ZERO_USAGE;
  let usageEstimated = false;
  let firstChunkAt: number | undefined;
  let phase: StreamPhase = "request";

  // Our own timers abort this attempt only, and say why.
  const attemptController = new AbortController();
  let expired: "timeout" | "stalled" | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, kind: "timeout" | "stalled") => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      expired = kind;
      attemptController.abort();
    }, ms);
  };
  const { streamed } = plan.timing;

  const attemptContext: AttemptContext = {
    signal: AbortSignal.any([plan.signal, attemptController.signal]),
    number: options.number,
    responded: (status) => {
      span.setAttribute(ATTR.httpStatusCode, status);
      phase = "response";
    },
    eventStarted: () => {
      phase = "streaming";
      // The stall timer measures upstream gaps, not the time the caller holds an event.
      if (streamed) clearTimeout(timer);
    },
    eventHandled: () => {
      if (streamed) arm(retry.stallTimeoutMs, "stalled");
    },
    firstChunk: () => {
      firstChunkAt ??= loop.clock.now().getTime();
    },
    usage: (latest, options) => {
      usage = latest;
      usageEstimated = options?.estimated === true;
    },
  };

  try {
    if (plan.signal.aborted) throw new AbortedBeforeStart();
    if (plan.timing.streamed) arm(retry.firstByteTimeoutMs, "timeout");
    else arm(plan.timing.responseTimeoutMs, "timeout");
    const result = yield* plan.attempt(attemptContext);
    usage = result.usage;
    usageEstimated = result.usageEstimated === true;
    phase = "done";
    return { result, firstChunkAt, usageEstimated };
  } catch (error) {
    // The caller first, then our timers: both surface as an abort, or as a quiet end.
    const failure = plan.signal.aborted
      ? new AttemptFailure("aborted", { errorType: "aborted" })
      : expired !== undefined
        ? new AttemptFailure(expired, { errorType: expired })
        : error instanceof AttemptFailure
          ? error
          : new AttemptFailure("stream_interrupted", { errorType: "stream_interrupted" });
    const { status, errorType, retryAfterMs } = failure.details;
    if (status !== undefined) span.setAttribute(ATTR.httpStatusCode, status);
    if (failure.kind === "aborted") {
      // A cancellation is not an error.
      span.setAttributes({
        [ATTR.cancelReason]: "client_disconnect",
        [ATTR.responseFinishReasons]: ["error"],
      });
    } else {
      span.setAttribute(ATTR.errorType, errorType);
      span.setStatus({ code: SpanStatusCode.ERROR, message: `attempt failed: ${failure.kind}` });
      loop.instruments.recordAttemptError(errorType, options.shared);
    }
    if (failure.kind === "rejected_request") plan.provider.logRejected(loop.logger, failure);
    throw new FailedAttempt(failure.kind, usage, usageEstimated, retryAfterMs);
  } finally {
    clearTimeout(timer);
    span.setAttribute(ATTR.streamPhase, phase);
    const cost = estimateCost(plan.model, usage);
    if (cost !== undefined) span.setAttribute(ATTR.costEstimated, cost);
    if (usageEstimated) span.setAttribute(ATTR.usageEstimated, true);
    loop.instruments.recordUsage(usage, cost, options.shared);
    span.end();
  }
}

function endChatWithError(
  loop: CallLoop,
  chat: Span,
  error: unknown,
  {
    startedAt,
    shared,
    usageEstimated,
  }: { startedAt: number; shared: Attributes; usageEstimated: boolean },
): void {
  const kind = error instanceof AiClientError ? error.kind : "stream_interrupted";
  chat.setAttribute(ATTR.responseFinishReasons, ["error"]);
  if (usageEstimated) chat.setAttribute(ATTR.usageEstimated, true);
  if (error instanceof AiClientError) {
    chat.setAttributes({
      [ATTR.attempt]: error.attempts,
      ...usageAttributes(error.usage),
    });
  }
  if (kind === "aborted") {
    // A cancellation is not an error, and is left off the duration histogram.
    chat.setAttribute(ATTR.cancelReason, "client_disconnect");
    loop.instruments.recordCancellation("client_disconnect", shared);
  } else {
    chat.setAttribute(ATTR.errorType, kind);
    chat.setStatus({ code: SpanStatusCode.ERROR, message: `AI Client call failed: ${kind}` });
    const seconds = (loop.clock.now().getTime() - startedAt) / 1000;
    loop.instruments.recordDuration(seconds, { ...shared, [ATTR.errorType]: kind });
  }
  chat.end();
}
