// The Groq AI Client adapter (ADR 0006). main.ts builds it through the lazy
// AI Client factory, and nothing else constructs it.
//
// A small fetch-based client: no SDK. Each Groq call is one provider attempt
// on the shared call loop, which owns the retries, timers, the `chat {model}`
// span, one `groq.attempt` child per attempt, the GenAI metrics and the cost
// estimate. The output reaches the use case unvalidated.
//
// Recipes are one non-streamed call with a strict `json_schema` response
// format: Groq doesn't stream structured outputs. The whole response is
// bounded by `nonStreamTimeoutMs`.
//
// The Adaptation Chat is one live streamed call with the `update_recipe`
// tool: text reaches the caller as it arrives, under the first-byte and
// stall timers.
import type { MeterProvider, TracerProvider } from "@opentelemetry/api";
import {
  type AdaptRecipeInput,
  type AiCallOptions,
  type AiClient,
  type AiClientErrorKind,
  type AiClientEvent,
  type ProposeRecipesInput,
  type StopReason,
  type Usage,
} from "../ai-client";
import type { Config } from "../config";
import type { AppLogger, Clock, Random } from "../deps";
import {
  AttemptError,
  callModel,
  type AttemptContext,
  type AttemptResult,
  type CallLoopDeps,
  type LiveEvent,
  type Provider,
} from "./call-loop";
import type { Effort } from "./config";
import { ATTR, createGenAiInstruments, TELEMETRY_SCOPE } from "./genai-telemetry";
import {
  asObject,
  errorOf,
  isRetryableStatus,
  parseObject,
  postChatCompletion,
  readUsage,
  retryAfterMs,
} from "./groq-http";
import { parseOrRaw } from "./model-output";
import * as adaptation from "./prompts/adaptation";
import * as recipes from "./prompts/recipes";
import { repairOf } from "./repair";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";

export interface GroqAiClientDeps {
  config: Config;
  clock: Clock;
  random: Random;
  tracerProvider: TracerProvider;
  meterProvider: MeterProvider;
  logger: AppLogger;
  /** Required, so nothing builds it on the real network by accident: tests always pass a fake (ADR 0006). */
  fetch: typeof globalThis.fetch;
}

export function createGroqAiClient(apiKey: string, deps: GroqAiClientDeps): AiClient {
  const adapter: Adapter = {
    apiKey,
    fetch: deps.fetch,
    clock: deps.clock,
    random: deps.random,
    logger: deps.logger,
    config: deps.config,
    retry: deps.config.ai.retry,
    tracer: deps.tracerProvider.getTracer(TELEMETRY_SCOPE),
    instruments: createGenAiInstruments(deps.meterProvider),
  };

  return {
    proposeRecipes: (input, options) => proposeRecipes(adapter, input, options),
    adaptRecipe: (input, options) => adaptRecipe(adapter, input, options),
  };
}

interface Adapter extends CallLoopDeps {
  apiKey: string;
  fetch: typeof globalThis.fetch;
  config: Config;
}

/** Groq's `reasoning_effort` stops at `high`. */
function reasoningEffort(effort: Effort): "low" | "medium" | "high" {
  return effort === "low" || effort === "medium" ? effort : "high";
}

/** The name Groq's `json_schema` response format requires. */
const RECIPES_SCHEMA_NAME = "recipe_cards";

async function* proposeRecipes(
  adapter: Adapter,
  input: ProposeRecipesInput,
  { signal }: AiCallOptions,
): AsyncGenerator<AiClientEvent> {
  const { ai } = adapter.config;
  const request: GroqRequest = {
    model: ai.recipesModel,
    stream: false,
    messages: [
      { role: "system", content: recipes.system },
      { role: "user", content: recipes.render(input) },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: RECIPES_SCHEMA_NAME, schema: RECIPES_OUTPUT_SCHEMA, strict: true },
    },
    max_completion_tokens: ai.recipesMaxTokens,
    reasoning_effort: reasoningEffort(ai.recipesEffort),
  };
  // Not live: nothing reaches the caller before the whole response is read.
  const { result, usage } = yield* callModel(adapter, {
    provider: GROQ,
    model: request.model,
    maxTokens: request.max_completion_tokens,
    reasoningLevel: ai.recipesEffort,
    outputType: "json",
    prompt: {
      [ATTR.promptName]: recipes.PROMPT_NAME,
      [ATTR.promptVersion]: recipes.PROMPT_VERSION,
      [ATTR.repair]: repairOf(input),
    },
    signal,
    live: false,
    timing: { streamed: false, responseTimeoutMs: adapter.retry.nonStreamTimeoutMs },
    attempt: (context) => completionAttempt(adapter, request, context),
  });
  // Empty content is no output at all, as on Claude.
  const content = result.output;
  yield { type: "output", value: content.trim() === "" ? null : parseOrRaw(content) };
  yield { type: "done", stopReason: result.stopReason, usage };
}

/** The `update_recipe` tool, best effort: Groq doesn't document `strict` on functions. */
const UPDATE_RECIPE_TOOL = {
  type: "function",
  function: {
    name: adaptation.UPDATE_RECIPE_TOOL_NAME,
    description: adaptation.UPDATE_RECIPE_TOOL_DESCRIPTION,
    parameters: adaptation.UPDATE_RECIPE_INPUT_SCHEMA,
  },
};

async function* adaptRecipe(
  adapter: Adapter,
  input: AdaptRecipeInput,
  { signal }: AiCallOptions,
): AsyncGenerator<AiClientEvent> {
  const { ai } = adapter.config;
  const request: GroqRequest = {
    model: ai.adaptationModel,
    stream: true,
    messages: [
      { role: "system", content: adaptation.system },
      { role: "user", content: adaptation.render(input) },
    ],
    tools: [UPDATE_RECIPE_TOOL],
    // Never forced, the correction call included, as on Claude. The prompt asks.
    tool_choice: "auto",
    // gpt-oss makes no parallel calls; the adapter reads one tool call only.
    parallel_tool_calls: false,
    max_completion_tokens: ai.adaptationMaxTokens,
    reasoning_effort: reasoningEffort(ai.adaptationEffort),
  };
  // Live: text and `output_started` reach the caller as they arrive.
  const { result, usage } = yield* callModel(adapter, {
    provider: GROQ,
    model: request.model,
    maxTokens: request.max_completion_tokens,
    reasoningLevel: ai.adaptationEffort,
    outputType: "text",
    prompt: {
      [ATTR.promptName]: adaptation.PROMPT_NAME,
      [ATTR.promptVersion]: adaptation.PROMPT_VERSION,
      [ATTR.repair]: input.correction === undefined ? "initial" : "correction",
    },
    signal,
    live: true,
    timing: { streamed: true },
    attempt: (context) => streamAttempt(adapter, request, context),
  });
  // A text-only reply has no output at all. A tool call cut by `length`
  // still passes up what arrived, for the use case to reject.
  if (result.output.toolArguments !== undefined) {
    yield { type: "output", value: parseOrRaw(result.output.toolArguments) };
  }
  yield { type: "done", stopReason: result.stopReason, usage };
}

/** The provider descriptor the shared call loop reports Groq calls under. */
const GROQ: Provider = {
  name: "groq",
  attemptSpanName: "groq.attempt",
  logRejected(logger, failure) {
    // Never `message` or `failed_generation`: either may echo the prompt (ADR 0003).
    logger.error(
      {
        groqRequestId: failure.details.requestId ?? null,
        errorType: failure.details.errorType,
        errorCode: failure.details.errorCode ?? null,
      },
      "Groq rejected the request",
    );
  },
};

/** A chat completions request body. */
interface GroqRequest extends Record<string, unknown> {
  model: string;
  messages: { role: string; content: string }[];
  max_completion_tokens: number;
}

/**
 * Sends one request, then reads what `read` asks of the response under the
 * same signal, so the attempt's timers cover it. Throws an `AttemptError`
 * when no response arrives: a connection error, or an abort, which the loop
 * tells apart. An abort is charged the request's input as an estimate: Groq
 * may have worked on it all the same, and reports nothing.
 */
async function exchange<Body>(
  adapter: Adapter,
  request: GroqRequest,
  context: AttemptContext,
  read: (response: Response) => Promise<Body>,
): Promise<{ response: Response; body: Body }> {
  try {
    const body = JSON.stringify(request);
    const response = await postChatCompletion(adapter.fetch, adapter.apiKey, body, context.signal);
    context.responded(response.status);
    return { response, body: await read(response) };
  } catch (error) {
    if (context.signal.aborted) {
      context.usage(estimateUsage(messageChars(request), 0), { estimated: true });
    }
    throw streamFailure(errorName(error));
  }
}

/**
 * One non-streamed request, read to the end of its body. Yields nothing:
 * the response arrives whole. Throws an `AttemptError`.
 */
// eslint-disable-next-line require-yield -- a non-streamed attempt has no live events
async function* completionAttempt(
  adapter: Adapter,
  request: GroqRequest,
  context: AttemptContext,
): AsyncGenerator<LiveEvent, AttemptResult<string>> {
  const { response, body: text } = await exchange(adapter, request, context, (r) => r.text());
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok) throw httpFailure(response, text, requestId);

  const completion = readCompletion(text);
  if (completion === undefined) throw streamFailure("malformed_response");
  // A response with no usage is still charged, as an estimate.
  if (completion.usage === undefined) {
    const outputChars = completion.content.length + completion.reasoningChars;
    context.usage(estimateUsage(messageChars(request), outputChars), { estimated: true });
  } else {
    context.usage(completion.usage);
  }
  return {
    output: completion.content,
    stopReason: completion.stopReason,
    responseId: completion.id,
    responseModel: completion.model,
  };
}

/**
 * A usage Groq didn't report, for an attempt that ended without it: input is
 * the request's message characters ÷ 4, output the characters received
 * (text, tool arguments and reasoning) ÷ 4, both rounded up. All input counts
 * as uncached.
 */
function estimateUsage(inputChars: number, outputChars: number): Usage {
  return {
    inputTokens: Math.ceil(inputChars / 4),
    outputTokens: Math.ceil(outputChars / 4),
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
}

/** Characters of a request's message contents. */
function messageChars(request: GroqRequest): number {
  return request.messages.reduce((chars, message) => chars + message.content.length, 0);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "stream_interrupted";
}

/** What the adapter reads of a `chat.completion` body. */
interface Completion {
  content: string;
  /** Characters of `message.reasoning`, for the estimate. */
  reasoningChars: number;
  stopReason: StopReason;
  /** `undefined` when the body reports none. */
  usage: Usage | undefined;
  id: string | undefined;
  model: string | undefined;
}

const STOP_REASONS: Readonly<Record<string, StopReason>> = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
};

/** The completion, or `undefined` when the body isn't one. Reasoning is only counted. */
function readCompletion(text: string): Completion | undefined {
  const body = parseObject(text);
  const choices = body?.choices;
  const choice = Array.isArray(choices) ? asObject(choices[0]) : undefined;
  const finishReason = choice?.finish_reason;
  const stopReason = typeof finishReason === "string" ? STOP_REASONS[finishReason] : undefined;
  const message = asObject(choice?.message);
  if (body === undefined || message === undefined || stopReason === undefined) return undefined;
  const content = message.content;
  if (content !== null && content !== undefined && typeof content !== "string") return undefined;
  return {
    content: content ?? "",
    reasoningChars: typeof message.reasoning === "string" ? message.reasoning.length : 0,
    stopReason,
    usage: readUsage(body.usage ?? asObject(body.x_groq)?.usage),
    id: typeof body.id === "string" ? body.id : undefined,
    model: typeof body.model === "string" ? body.model : undefined,
  };
}

/**
 * A non-2xx response as an `AttemptError`. Keeps the error's type and
 * code, never its message or `failed_generation`.
 */
function httpFailure(
  response: Response,
  text: string,
  requestId: string | undefined,
): AttemptError {
  const { status } = response;
  const error = errorOf(text);
  return new AttemptError(errorKind(status), {
    errorType: error.type ?? "http_error",
    errorCode: error.code,
    status,
    retryAfterMs: retryAfterMs(response.headers),
    requestId,
  });
}

/** A retryable status by its cause; every other one is final. */
function errorKind(status: number): AiClientErrorKind {
  if (!isRetryableStatus(status)) return "rejected_request";
  if (status === 429) return "rate_limited";
  // 498: flex tier capacity exceeded, try later.
  if (status === 498 || status === 503) return "overloaded";
  return "server_error";
}

/** What one streamed attempt read. */
interface StreamOutput {
  text: string;
  /** The `update_recipe` arguments as streamed, if the tool was called. */
  toolArguments: string | undefined;
}

/** A cut or malformed response: a fixed type, never Groq's own text (ADR 0003). */
function streamFailure(errorType: string): AttemptError {
  return new AttemptError("stream_interrupted", { errorType });
}

/**
 * One streamed request, read to `[DONE]`. Yields text deltas and
 * `output_started` as they arrive, never reasoning, and returns what it
 * read. Throws an `AttemptError`.
 */
async function* streamAttempt(
  adapter: Adapter,
  request: GroqRequest,
  context: AttemptContext,
): AsyncGenerator<LiveEvent, AttemptResult<StreamOutput>> {
  // Only the headers: the body is the stream below.
  const { response } = await exchange(adapter, request, context, () => Promise.resolve());
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok) {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw streamFailure(errorName(error));
    }
    throw httpFailure(response, text, requestId);
  }
  if (response.body === null) throw streamFailure("malformed_response");

  // Until the final chunk reports usage, the attempt's usage is an estimate
  // from what was sent and received, so a stream that ends early is charged.
  const inputChars = messageChars(request);
  let reported: Usage | undefined;
  let receivedChars = 0;
  const report = () => {
    if (reported === undefined) {
      context.usage(estimateUsage(inputChars, receivedChars), { estimated: true });
    } else {
      context.usage(reported);
    }
  };
  report();

  let text = "";
  let toolIndex: number | undefined;
  let toolArguments: string | undefined;
  let stopReason: StopReason | undefined;
  let responseId: string | undefined;
  let responseModel: string | undefined;

  const reader = response.body.getReader();
  try {
    for await (const data of sseData(reader)) {
      context.eventStarted();
      if (data === "[DONE]") break;
      const body = parseObject(data);
      if (body === undefined) throw streamFailure("malformed_chunk");
      const groq = asObject(body.x_groq);
      if (groq?.error !== undefined && groq.error !== null)
        throw streamFailure("groq_stream_error");
      if (typeof body.id === "string") responseId ??= body.id;
      if (typeof body.model === "string") responseModel ??= body.model;
      // Usage arrives on the final chunk only; `usage: null` elsewhere changes nothing.
      reported = readUsage(groq?.usage ?? body.usage) ?? reported;
      // A usage-only chunk may carry no choices at all.
      const choices = Array.isArray(body.choices) ? body.choices : [];
      const choice = asObject(choices[0]);
      const delta = asObject(choice?.delta);
      // `delta.reasoning` is only counted: the Person never sees it.
      if (typeof delta?.reasoning === "string") receivedChars += delta.reasoning.length;
      const content = delta?.content;
      if (typeof content === "string" && content !== "") {
        receivedChars += content.length;
        text += content;
        // Text after the tool call would break the event order, so it is not streamed.
        if (toolIndex === undefined) {
          context.firstChunk();
          yield { type: "text", delta: content };
        }
      }
      const toolCalls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [];
      for (const entry of toolCalls) {
        const call = asObject(entry);
        const fn = asObject(call?.function);
        if (typeof fn?.arguments === "string") receivedChars += fn.arguments.length;
        if (call === undefined || typeof call.index !== "number") continue;
        if (toolIndex === undefined && fn?.name === adaptation.UPDATE_RECIPE_TOOL_NAME) {
          toolIndex = call.index;
          toolArguments = "";
          context.firstChunk();
          yield { type: "output_started" };
        }
        if (call.index === toolIndex && typeof fn?.arguments === "string") {
          toolArguments = (toolArguments ?? "") + fn.arguments;
        }
      }
      const finishReason = choice?.finish_reason;
      if (typeof finishReason === "string") stopReason = STOP_REASONS[finishReason] ?? stopReason;
      report();
      context.eventHandled();
    }
  } catch (error) {
    if (error instanceof AttemptError) throw error;
    throw streamFailure(errorName(error));
  } finally {
    // Ends the connection when the caller stops reading mid-stream (Detener).
    reader.cancel().catch(() => undefined);
  }
  // A stream that ended with no finish reason was cut, whatever its end looked like.
  if (stopReason === undefined) throw streamFailure("stream_interrupted");
  return { output: { text, toolArguments }, stopReason, responseId, responseModel };
}

/**
 * The `data:` payloads of an SSE body, one per event. Bytes are decoded as
 * a stream, so a character split across two reads stays whole.
 */
async function* sseData(reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer = done ? buffer + decoder.decode() : buffer + decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n?/g, "\n");
    let end = buffer.indexOf("\n\n");
    while (end !== -1) {
      const data = eventData(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (data !== undefined) yield data;
      end = buffer.indexOf("\n\n");
    }
    if (done) {
      const data = eventData(buffer);
      if (data !== undefined) yield data;
      return;
    }
  }
}

/** One SSE event's `data`, its lines joined; `undefined` for a comment or an empty event. */
function eventData(event: string): string | undefined {
  const lines = event
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""));
  return lines.length === 0 ? undefined : lines.join("\n");
}
