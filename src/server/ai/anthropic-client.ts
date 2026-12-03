// The Anthropic AI Client adapter (ADR 0006). main.ts builds it through the
// lazy AI Client factory, and nothing else constructs it.
//
// The SDK runs with `maxRetries: 0` and its own tracing off: this adapter owns
// the `chat {model}` span, one `claude.attempt` child per attempt, the GenAI
// metrics and the cost estimate. It never uses the SDK's parse helpers, so
// invalid output reaches the use case untouched.
import Anthropic from "@anthropic-ai/sdk";
import {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type MeterProvider,
  type Span,
  type Tracer,
  type TracerProvider,
} from "@opentelemetry/api";
import {
  AiClientError,
  addUsage,
  ZERO_USAGE,
  type AiCallOptions,
  type AiClient,
  type AiClientErrorKind,
  type AdaptRecipeInput,
  type AiClientEvent,
  type ProposeRecipesInput,
  type StopReason,
  type Usage,
} from "../ai-client";
import type { Config } from "../config";
import type { RetryConfig } from "./config";
import type { AppLogger, Clock, Random } from "../deps";
import { estimateCost } from "./cost";
import {
  ATTR,
  createGenAiInstruments,
  TELEMETRY_SCOPE,
  usageAttributes,
  type GenAiInstruments,
} from "./genai-telemetry";
import * as adaptation from "./prompts/adaptation";
import * as recipes from "./prompts/recipes";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";

export interface AnthropicAiClientDeps {
  config: Config;
  clock: Clock;
  random: Random;
  tracerProvider: TracerProvider;
  meterProvider: MeterProvider;
  logger: AppLogger;
  /** The SDK's `fetch` option. Tests always pass a fake. */
  fetch?: typeof globalThis.fetch;
}

export function createAnthropicAiClient(apiKey: string, deps: AnthropicAiClientDeps): AiClient {
  const anthropic = new Anthropic({
    apiKey,
    maxRetries: 0,
    openTelemetry: false,
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  });
  const adapter: Adapter = {
    anthropic,
    clock: deps.clock,
    random: deps.random,
    logger: deps.logger,
    config: deps.config,
    tracer: deps.tracerProvider.getTracer(TELEMETRY_SCOPE),
    instruments: createGenAiInstruments(deps.meterProvider),
  };

  return {
    proposeRecipes: (input, options) => proposeRecipes(adapter, input, options),
    adaptRecipe: (input, options) => adaptRecipe(adapter, input, options),
  };
}

interface Adapter {
  anthropic: Anthropic;
  clock: Clock;
  random: Random;
  logger: AppLogger;
  config: Config;
  tracer: Tracer;
  instruments: GenAiInstruments;
}

/** The attempt kind, derived from the input. A regeneration's correction call keeps its own label. */
type Repair = "initial" | "correction" | "regeneration" | "regeneration_correction";

function repairOf(input: ProposeRecipesInput): Repair {
  const regeneration = input.avoidAllergens !== undefined && input.avoidAllergens.length > 0;
  if (input.correction !== undefined)
    return regeneration ? "regeneration_correction" : "correction";
  return regeneration ? "regeneration" : "initial";
}

async function* proposeRecipes(
  adapter: Adapter,
  input: ProposeRecipesInput,
  { signal }: AiCallOptions,
): AsyncGenerator<AiClientEvent> {
  const { ai } = adapter.config;
  // Not live: the whole stream is read before anything reaches the caller, so
  // every retryable failure is still "before the first event".
  const { result, usage } = yield* callClaude(adapter, {
    signal,
    live: false,
    outputType: "json",
    reasoningLevel: ai.recipesEffort,
    prompt: {
      [ATTR.promptName]: recipes.PROMPT_NAME,
      [ATTR.promptVersion]: recipes.PROMPT_VERSION,
      [ATTR.repair]: repairOf(input),
    },
    request: {
      model: ai.recipesModel,
      max_tokens: ai.recipesMaxTokens,
      stream: true,
      system: [{ type: "text", text: recipes.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: recipes.render(input) }],
      output_config: {
        effort: ai.recipesEffort,
        format: { type: "json_schema", schema: RECIPES_OUTPUT_SCHEMA },
      },
    },
  });
  yield { type: "output", value: toOutput(result) };
  yield { type: "done", stopReason: result.stopReason, usage };
}

const UPDATE_RECIPE_TOOL: Anthropic.Tool = {
  name: adaptation.UPDATE_RECIPE_TOOL_NAME,
  description: adaptation.UPDATE_RECIPE_TOOL_DESCRIPTION,
  input_schema: adaptation.UPDATE_RECIPE_INPUT_SCHEMA as Anthropic.Tool.InputSchema,
  strict: true,
};

async function* adaptRecipe(
  adapter: Adapter,
  input: AdaptRecipeInput,
  { signal }: AiCallOptions,
): AsyncGenerator<AiClientEvent> {
  const { ai } = adapter.config;
  // Live: text and `output_started` reach the caller as they arrive.
  const { result, usage } = yield* callClaude(adapter, {
    signal,
    live: true,
    outputType: "text",
    reasoningLevel: ai.adaptationEffort,
    prompt: {
      [ATTR.promptName]: adaptation.PROMPT_NAME,
      [ATTR.promptVersion]: adaptation.PROMPT_VERSION,
      [ATTR.repair]: input.correction === undefined ? "initial" : "correction",
    },
    request: {
      model: ai.adaptationModel,
      max_tokens: ai.adaptationMaxTokens,
      stream: true,
      system: [{ type: "text", text: adaptation.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: adaptation.render(input) }],
      tools: [UPDATE_RECIPE_TOOL],
      // Never forced, the correction call included: a forced tool call is a
      // 400 on Sonnet and Opus, which may serve this route. The prompt asks.
      tool_choice: { type: "auto" },
      output_config: { effort: ai.adaptationEffort },
    },
  });
  // A text-only reply has no output at all. A tool call cut by `max_tokens`
  // still passes up what arrived, for the use case to reject.
  if (result.toolJson !== undefined) yield { type: "output", value: parseOrRaw(result.toolJson) };
  yield { type: "done", stopReason: result.stopReason, usage };
}

/** What a call sends, and how it streams. */
interface CallPlan {
  request: Anthropic.MessageCreateParamsStreaming;
  signal: AbortSignal;
  /**
   * Whether live events reach the caller as they arrive. Once one has, no
   * failure is retried: the Person has already seen part of the reply.
   */
  live: boolean;
  outputType: "json" | "text";
  reasoningLevel: string;
  /** Prompt name, version and repair kind, on the chat span and every attempt span. */
  prompt: Attributes;
}

/** The events an attempt streams as they arrive, before its output. */
type LiveEvent = Extract<AiClientEvent, { type: "text" | "output_started" }>;

/** One call: the `chat {model}` span around the retry loop. Returns the successful attempt. */
async function* callClaude(
  adapter: Adapter,
  plan: CallPlan,
): AsyncGenerator<LiveEvent, { result: AttemptResult; usage: Usage }> {
  const { request, signal } = plan;
  const model = String(request.model);
  const shared: Attributes = {
    [ATTR.operationName]: "chat",
    [ATTR.providerName]: "anthropic",
    [ATTR.requestModel]: model,
  };
  const chat = adapter.tracer.startSpan(`chat ${model}`, {
    kind: SpanKind.CLIENT,
    attributes: {
      ...shared,
      [ATTR.requestMaxTokens]: request.max_tokens,
      [ATTR.requestReasoningLevel]: plan.reasoningLevel,
      [ATTR.requestStream]: true,
      [ATTR.outputType]: plan.outputType,
      ...plan.prompt,
    },
  });
  const chatContext = trace.setSpan(context.active(), chat);
  const startedAt = adapter.clock.now().getTime();

  let usage: Usage = ZERO_USAGE;
  let attempts = 0;
  let delayMs = 0;
  let yielded = false;
  let result: AttemptResult | undefined;
  let chatEnded = false;
  try {
    for (;;) {
      attempts += 1;
      const attempt = runAttempt(adapter, {
        request,
        signal,
        number: attempts,
        retryDelayMs: delayMs,
        chatContext,
        prompt: plan.prompt,
        shared,
      });
      try {
        for (;;) {
          const step = await attempt.next();
          if (step.done === true) {
            result = step.value;
            break;
          }
          if (plan.live) {
            yielded = true;
            yield step.value;
          }
        }
        usage = addUsage(usage, result.usage);
        break;
      } catch (error) {
        const failure =
          error instanceof AttemptFailure
            ? error
            : new AttemptFailure("stream_interrupted", ZERO_USAGE, undefined);
        usage = addUsage(usage, failure.usage);
        // After the first event, the reply is cut, never retried.
        if (yielded) throw new AiClientError(afterFirstEvent(failure.kind), { attempts, usage });
        const next = nextStep(adapter, failure, attempts);
        if (next.type === "give_up") throw new AiClientError(next.kind, { attempts, usage });
        delayMs = next.delayMs;
        if (!(await sleep(delayMs, signal))) {
          throw new AiClientError("aborted", { attempts, usage });
        }
        adapter.instruments.recordRetry(shared);
      } finally {
        // Ends the attempt when the caller stops reading mid-stream.
        await attempt.return(undefined as never);
      }
    }
  } catch (error) {
    endChatWithError(adapter, chat, error, { startedAt, shared });
    chatEnded = true;
    throw error;
  } finally {
    // The caller stopped reading mid-stream: count it as a cancellation.
    if (!chatEnded && result === undefined) {
      endChatWithError(adapter, chat, new AiClientError("aborted", { attempts, usage }), {
        startedAt,
        shared,
      });
    }
  }

  const seconds = (adapter.clock.now().getTime() - startedAt) / 1000;
  const cost = estimateCost(model, usage);
  chat.setAttributes({
    ...(result.responseId === undefined ? {} : { [ATTR.responseId]: result.responseId }),
    ...(result.responseModel === undefined ? {} : { [ATTR.responseModel]: result.responseModel }),
    [ATTR.responseFinishReasons]: [result.stopReason],
    ...usageAttributes(usage),
    [ATTR.attempt]: attempts,
    ...(cost === undefined ? {} : { [ATTR.costEstimated]: cost }),
  });
  if (result.firstChunkAt !== undefined) {
    const firstChunk = (result.firstChunkAt - startedAt) / 1000;
    chat.setAttribute(ATTR.responseTimeToFirstChunk, firstChunk);
    adapter.instruments.recordTimeToFirstChunk(firstChunk, shared);
  }
  adapter.instruments.recordDuration(seconds, shared);
  chat.end();
  return { result, usage };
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

/** What one attempt read from the stream. */
interface AttemptResult {
  text: string;
  /** The `update_recipe` input JSON as streamed, if the tool was called. */
  toolJson: string | undefined;
  stopReason: StopReason;
  usage: Usage;
  responseId: string | undefined;
  responseModel: string | undefined;
  /** Epoch ms of the first text chunk or tool call, if any arrived. */
  firstChunkAt: number | undefined;
}

/** Why one attempt failed, with what the retry loop needs to decide what comes next. */
class AttemptFailure extends Error {
  constructor(
    readonly kind: AiClientErrorKind,
    /** This attempt's usage only. */
    readonly usage: Usage,
    /** A `retry-after` the response asked for, in ms. */
    readonly retryAfterMs: number | undefined,
  ) {
    super(`attempt failed: ${kind}`);
  }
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
function nextStep(adapter: Adapter, failure: AttemptFailure, attempts: number): NextStep {
  const retry: RetryConfig = adapter.config.ai.retry;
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
  return { type: "retry", delayMs: Math.round(backoff * (0.5 + adapter.random() * 0.5)) };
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

/** The parsed JSON if the text parses, otherwise the raw text; null when empty or refused. */
function toOutput(result: AttemptResult): unknown {
  if (result.stopReason === "refusal" || result.text.trim() === "") return null;
  return parseOrRaw(result.text);
}

/** The parsed JSON, or the raw string when it doesn't parse. Never throws. */
function parseOrRaw(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return json;
  }
}

interface AttemptOptions {
  request: Anthropic.MessageCreateParamsStreaming;
  signal: AbortSignal;
  number: number;
  /** The wait before this attempt, in ms. */
  retryDelayMs: number;
  chatContext: Context;
  prompt: Attributes;
  shared: Attributes;
}

/** Where an attempt was when it ended. */
type StreamPhase = "request" | "response" | "streaming" | "done";

/**
 * One request, read to the end. Yields text deltas and `output_started` as
 * they arrive, and returns what it read. Throws an `AttemptFailure` carrying
 * this attempt's usage.
 */
async function* runAttempt(
  adapter: Adapter,
  options: AttemptOptions,
): AsyncGenerator<LiveEvent, AttemptResult> {
  const { retry } = adapter.config.ai;
  const span = adapter.tracer.startSpan(
    "claude.attempt",
    {
      attributes: {
        [ATTR.attempt]: options.number,
        ...options.prompt,
        [ATTR.retryDelay]: options.retryDelayMs / 1000,
      },
    },
    options.chatContext,
  );
  let usage: Usage = ZERO_USAGE;
  let text = "";
  let toolIndex: number | undefined;
  let toolJson: string | undefined;
  let stopReason: StopReason | undefined;
  let responseId: string | undefined;
  let responseModel: string | undefined;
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
  const firstChunk = () => {
    firstChunkAt ??= adapter.clock.now().getTime();
  };

  try {
    // The SDK links the signal only while a request is in flight.
    if (options.signal.aborted) throw new Anthropic.APIUserAbortError();
    arm(retry.firstByteTimeoutMs, "timeout");
    const { data: stream, response } = await adapter.anthropic.messages
      .create(options.request, {
        signal: AbortSignal.any([options.signal, attemptController.signal]),
      })
      .withResponse();
    span.setAttribute(ATTR.httpStatusCode, response.status);
    phase = "response";
    for await (const event of stream) {
      phase = "streaming";
      // The stall timer measures upstream gaps, not the time the caller holds an event.
      clearTimeout(timer);
      if (event.type === "message_start") {
        responseId = event.message.id;
        responseModel = event.message.model;
        usage = {
          inputTokens: event.message.usage.input_tokens,
          outputTokens: event.message.usage.output_tokens,
          cacheReadInputTokens: event.message.usage.cache_read_input_tokens ?? 0,
          cacheCreationInputTokens: event.message.usage.cache_creation_input_tokens ?? 0,
        };
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        text += event.delta.text;
        // Text after the tool call would break the event order, so it is not streamed.
        if (event.delta.text !== "" && toolIndex === undefined) {
          firstChunk();
          yield { type: "text", delta: event.delta.text };
        }
      } else if (
        event.type === "content_block_start" &&
        event.content_block.type === "tool_use" &&
        event.content_block.name === adaptation.UPDATE_RECIPE_TOOL_NAME &&
        toolIndex === undefined
      ) {
        toolIndex = event.index;
        toolJson = "";
        firstChunk();
        yield { type: "output_started" };
      } else if (
        event.type === "content_block_delta" &&
        event.delta.type === "input_json_delta" &&
        event.index === toolIndex
      ) {
        toolJson = (toolJson ?? "") + event.delta.partial_json;
      } else if (event.type === "message_delta") {
        // Delta usage is cumulative: keep the latest values.
        stopReason = (event.delta.stop_reason ?? stopReason) as StopReason | undefined;
        usage = {
          inputTokens: event.usage.input_tokens ?? usage.inputTokens,
          outputTokens: event.usage.output_tokens,
          cacheReadInputTokens: event.usage.cache_read_input_tokens ?? usage.cacheReadInputTokens,
          cacheCreationInputTokens:
            event.usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens,
        };
      }
      arm(retry.stallTimeoutMs, "stalled");
    }
    // The SDK ends an aborted stream quietly, so a missing stop reason may be
    // an abort, one of our timers, or a cut.
    if (stopReason === undefined) throw new StreamEndedEarly();
    phase = "done";
    return { text, toolJson, stopReason, usage, responseId, responseModel, firstChunkAt };
  } catch (error) {
    const failure = classify(error, { signal: options.signal, expired, clock: adapter.clock });
    if (failure.status !== undefined) span.setAttribute(ATTR.httpStatusCode, failure.status);
    if (failure.kind === "aborted") {
      // A cancellation is not an error.
      span.setAttributes({
        [ATTR.cancelReason]: "client_disconnect",
        [ATTR.responseFinishReasons]: ["error"],
      });
    } else {
      span.setAttribute(ATTR.errorType, failure.errorType);
      span.setStatus({ code: SpanStatusCode.ERROR, message: `attempt failed: ${failure.kind}` });
      adapter.instruments.recordAttemptError(failure.errorType, options.shared);
    }
    if (failure.kind === "rejected_request") {
      // Only the request id and the error type: never the prompt, the
      // Person's data or the raw message (ADR 0003).
      adapter.logger.error(
        { anthropicRequestId: failure.requestId ?? null, errorType: failure.errorType },
        "Anthropic rejected the request",
      );
    }
    throw new AttemptFailure(failure.kind, usage, failure.retryAfterMs);
  } finally {
    clearTimeout(timer);
    span.setAttribute(ATTR.streamPhase, phase);
    const cost = estimateCost(String(options.request.model), usage);
    if (cost !== undefined) span.setAttribute(ATTR.costEstimated, cost);
    adapter.instruments.recordUsage(usage, cost, options.shared);
    span.end();
  }
}

/** A stream that closed before `message_delta`. */
class StreamEndedEarly extends Error {}

interface Classified {
  kind: AiClientErrorKind;
  /** `error.type` in the SDK's vocabulary: the API error type, else the SDK error class. */
  errorType: string;
  status: number | undefined;
  retryAfterMs: number | undefined;
  requestId: string | undefined;
}

/** Maps any attempt failure to the contract's error kinds. Never keeps the SDK's message. */
function classify(
  error: unknown,
  {
    signal,
    expired,
    clock,
  }: { signal: AbortSignal; expired: "timeout" | "stalled" | undefined; clock: Clock },
): Classified {
  const none = { status: undefined, retryAfterMs: undefined, requestId: undefined };
  // The caller first, then our timers: both surface as an abort, or as a quiet end.
  if (signal.aborted) return { kind: "aborted", errorType: "aborted", ...none };
  if (expired !== undefined) return { kind: expired, errorType: expired, ...none };
  if (error instanceof Anthropic.APIUserAbortError) {
    return { kind: "aborted", errorType: "aborted", ...none };
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return { kind: "stream_interrupted", errorType: error.name, ...none };
  }
  if (!(error instanceof Anthropic.APIError)) {
    return { kind: "stream_interrupted", errorType: "stream_interrupted", ...none };
  }
  const status = typeof error.status === "number" ? error.status : undefined;
  const errorType = typeof error.type === "string" ? error.type : error.name;
  return {
    kind: errorKind(status, errorType),
    errorType,
    status,
    retryAfterMs: retryAfterMs(error.headers as Headers | undefined, clock),
    requestId: error.requestID ?? undefined,
  };
}

function errorKind(status: number | undefined, errorType: string): AiClientErrorKind {
  if (status === 429) return "rate_limited";
  if (status === 529) return "overloaded";
  // 408 and 409 are transient: retried like a 5xx. Every other 4xx is final.
  if (status === 408 || status === 409) return "server_error";
  if (status !== undefined && status >= 500) return "server_error";
  if (status !== undefined && status >= 400) return "rejected_request";
  // An error event inside the stream, after the 200.
  return errorType === "overloaded_error" ? "overloaded" : "stream_interrupted";
}

/** `retry-after-ms`, else `retry-after` in seconds or as an HTTP date. */
function retryAfterMs(headers: Headers | undefined, clock: Clock): number | undefined {
  const millis = Number.parseFloat(headers?.get("retry-after-ms") ?? "");
  if (Number.isFinite(millis) && millis >= 0) return millis;
  const value = headers?.get("retry-after");
  if (value === null || value === undefined || value.trim() === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - clock.now().getTime());
}

function endChatWithError(
  adapter: Adapter,
  chat: Span,
  error: unknown,
  { startedAt, shared }: { startedAt: number; shared: Attributes },
): void {
  const kind = error instanceof AiClientError ? error.kind : "stream_interrupted";
  chat.setAttribute(ATTR.responseFinishReasons, ["error"]);
  if (error instanceof AiClientError) {
    chat.setAttributes({
      [ATTR.attempt]: error.attempts,
      ...usageAttributes(error.usage),
    });
  }
  if (kind === "aborted") {
    // A cancellation is not an error, and is left off the duration histogram.
    chat.setAttribute(ATTR.cancelReason, "client_disconnect");
    adapter.instruments.recordCancellation("client_disconnect", shared);
  } else {
    chat.setAttribute(ATTR.errorType, kind);
    chat.setStatus({ code: SpanStatusCode.ERROR, message: `AI Client call failed: ${kind}` });
    const seconds = (adapter.clock.now().getTime() - startedAt) / 1000;
    adapter.instruments.recordDuration(seconds, { ...shared, [ATTR.errorType]: kind });
  }
  chat.end();
}
