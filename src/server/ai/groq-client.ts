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
import type { Attributes, MeterProvider, TracerProvider } from "@opentelemetry/api";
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
  AttemptFailure,
  callModel,
  type AttemptContext,
  type AttemptResult,
  type CallLoop,
  type LiveEvent,
  type Provider,
} from "./call-loop";
import type { Effort } from "./config";
import { ATTR, createGenAiInstruments, TELEMETRY_SCOPE } from "./genai-telemetry";
import * as adaptation from "./prompts/adaptation";
import * as recipes from "./prompts/recipes";
import { repairOf } from "./repair";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";

export const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

export interface GroqAiClientDeps {
  config: Config;
  clock: Clock;
  random: Random;
  tracerProvider: TracerProvider;
  meterProvider: MeterProvider;
  logger: AppLogger;
  /** Defaults to the global `fetch`. Tests always pass a fake. */
  fetch?: typeof globalThis.fetch;
}

export function createGroqAiClient(apiKey: string, deps: GroqAiClientDeps): AiClient {
  const adapter: Adapter = {
    apiKey,
    fetch: deps.fetch ?? globalThis.fetch,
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

interface Adapter extends CallLoop {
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
  const request = {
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
  const { result, usage } = yield* callGroq(adapter, {
    request,
    signal,
    outputType: "json",
    reasoningLevel: ai.recipesEffort,
    prompt: {
      [ATTR.promptName]: recipes.PROMPT_NAME,
      [ATTR.promptVersion]: recipes.PROMPT_VERSION,
      [ATTR.repair]: repairOf(input),
    },
  });
  yield { type: "output", value: toOutput(result.output) };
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
  const request = {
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

interface GroqRequest {
  model: string;
  max_completion_tokens: number;
}

interface GroqPlan {
  request: GroqRequest & Record<string, unknown>;
  signal: AbortSignal;
  outputType: "json" | "text";
  reasoningLevel: string;
  prompt: Attributes;
}

/** One non-streamed Groq call on the shared loop. */
function callGroq(adapter: Adapter, plan: GroqPlan) {
  return callModel(adapter, {
    provider: GROQ,
    model: plan.request.model,
    maxTokens: plan.request.max_completion_tokens,
    reasoningLevel: plan.reasoningLevel,
    outputType: plan.outputType,
    prompt: plan.prompt,
    signal: plan.signal,
    live: false,
    timing: { streamed: false, responseTimeoutMs: adapter.retry.nonStreamTimeoutMs },
    attempt: (context) => completionAttempt(adapter, plan.request, context),
  });
}

/** The parsed JSON if the content parses, otherwise the raw text; null when empty. */
function toOutput(content: string): unknown {
  if (content.trim() === "") return null;
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return content;
  }
}

/**
 * One non-streamed request, read to the end of its body. Yields nothing:
 * the response arrives whole. Throws an `AttemptFailure`.
 */
// eslint-disable-next-line require-yield -- a non-streamed attempt has no live events
async function* completionAttempt(
  adapter: Adapter,
  request: Record<string, unknown>,
  context: AttemptContext,
): AsyncGenerator<LiveEvent, AttemptResult<string>> {
  let response: Response;
  let text: string;
  try {
    response = await adapter.fetch(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adapter.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
      signal: context.signal,
    });
    context.responded(response.status);
    // The body is read under the same signal, so the whole-response timer covers it.
    text = await response.text();
  } catch (error) {
    // Aborted by the caller or the timer before the response: Groq may have
    // worked on it all the same, and reports nothing.
    if (context.signal.aborted) {
      context.usage(estimateUsage(messageChars(request), 0), { estimated: true });
    }
    // A connection error, or an abort: the loop tells the caller's abort and its timer apart.
    throw new AttemptFailure("stream_interrupted", { errorType: errorName(error) });
  }
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok) throw httpFailure(response, text, requestId);

  const completion = readCompletion(text);
  if (completion === undefined) {
    throw new AttemptFailure("stream_interrupted", { errorType: "malformed_response" });
  }
  // A response with no usage is still charged, as an estimate.
  const usage =
    completion.usage ??
    estimateUsage(messageChars(request), completion.content.length + completion.reasoningChars);
  const usageEstimated = completion.usage === undefined;
  context.usage(usage, { estimated: usageEstimated });
  return {
    output: completion.content,
    stopReason: completion.stopReason,
    usage,
    usageEstimated,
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
function messageChars(request: Record<string, unknown>): number {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  let chars = 0;
  for (const message of messages) {
    const content = asObject(message)?.content;
    if (typeof content === "string") chars += content.length;
  }
  return chars;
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
 * Groq's `CompletionUsage` in the AI Client's terms. `prompt_tokens` includes
 * the cached tokens, so they are taken out of the input: otherwise the cost
 * and the GenAI input-token count would see them twice. Reasoning tokens are
 * output tokens. `undefined` when there is no usage object.
 */
export function readUsage(value: unknown): Usage | undefined {
  const usage = asObject(value);
  if (usage === undefined) return undefined;
  const prompt = count(usage.prompt_tokens);
  const cached = Math.min(prompt, count(asObject(usage.prompt_tokens_details)?.cached_tokens));
  return {
    inputTokens: prompt - cached,
    outputTokens: count(usage.completion_tokens),
    cacheReadInputTokens: cached,
    cacheCreationInputTokens: 0,
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * A non-2xx response as an `AttemptFailure`. Keeps the error's type and
 * code, never its message or `failed_generation`.
 */
function httpFailure(
  response: Response,
  text: string,
  requestId: string | undefined,
): AttemptFailure {
  const { status } = response;
  const error = asObject(parseObject(text)?.error);
  const errorType = typeof error?.type === "string" ? error.type : "http_error";
  const errorCode = typeof error?.code === "string" ? error.code : undefined;
  return new AttemptFailure(errorKind(status), {
    errorType,
    errorCode,
    status,
    retryAfterMs: retryAfterMs(response.headers),
    requestId,
  });
}

function errorKind(status: number): AiClientErrorKind {
  if (status === 429) return "rate_limited";
  // 498: flex tier capacity exceeded, try later.
  if (status === 498 || status === 503) return "overloaded";
  // 408 and 409 are transient: retried like a 5xx. Every other 4xx is final.
  if (status === 408 || status === 409 || status >= 500) return "server_error";
  return "rejected_request";
}

/** Groq's `retry-after` is in seconds; it sends no `retry-after-ms`. */
function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get("retry-after");
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/** The parsed JSON, or the raw string when it doesn't parse. Never throws. */
function parseOrRaw(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return json;
  }
}

/** What one streamed attempt read. */
interface StreamOutput {
  text: string;
  /** The `update_recipe` arguments as streamed, if the tool was called. */
  toolArguments: string | undefined;
}

/** A failure inside a 200 stream: a fixed type, never Groq's own text (ADR 0003). */
function streamFailure(errorType: string): AttemptFailure {
  return new AttemptFailure("stream_interrupted", { errorType });
}

/**
 * One streamed request, read to `[DONE]`. Yields text deltas and
 * `output_started` as they arrive, never reasoning, and returns what it
 * read. Throws an `AttemptFailure`.
 */
async function* streamAttempt(
  adapter: Adapter,
  request: Record<string, unknown>,
  context: AttemptContext,
): AsyncGenerator<LiveEvent, AttemptResult<StreamOutput>> {
  let response: Response;
  try {
    response = await adapter.fetch(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adapter.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
      signal: context.signal,
    });
    context.responded(response.status);
  } catch (error) {
    // Aborted by the caller or the first-byte timer before the headers: Groq
    // may have worked on it all the same, and reports nothing.
    if (context.signal.aborted) {
      context.usage(estimateUsage(messageChars(request), 0), { estimated: true });
    }
    // A connection error, or an abort: the loop tells the caller's abort and its timers apart.
    throw streamFailure(errorName(error));
  }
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
  const usage = (): Usage => reported ?? estimateUsage(inputChars, receivedChars);
  const report = () => {
    context.usage(usage(), { estimated: reported === undefined });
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
    if (error instanceof AttemptFailure) throw error;
    throw streamFailure(errorName(error));
  } finally {
    // Ends the connection when the caller stops reading mid-stream (Detener).
    reader.cancel().catch(() => undefined);
  }
  // A stream that ended with no finish reason was cut, whatever its end looked like.
  if (stopReason === undefined) throw streamFailure("stream_interrupted");
  return {
    output: { text, toolArguments },
    stopReason,
    usage: usage(),
    usageEstimated: reported === undefined,
    responseId,
    responseModel,
  };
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
