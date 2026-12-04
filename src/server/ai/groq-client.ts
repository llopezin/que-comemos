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
import type { Attributes, MeterProvider, TracerProvider } from "@opentelemetry/api";
import {
  ZERO_USAGE,
  type AiCallOptions,
  type AiClient,
  type AiClientErrorKind,
  type AiClientEvent,
  type AiStream,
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
    adaptRecipe: () => chatNotBuilt(),
  };
}

interface Adapter extends CallLoop {
  apiKey: string;
  fetch: typeof globalThis.fetch;
  config: Config;
}

/** The Adaptation Chat on Groq is its own ticket: until then the route fails loudly. */
function chatNotBuilt(): AiStream {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.reject(new Error("The Adaptation Chat on Groq is not built yet")),
    }),
  };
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
    // A connection error, or an abort: the loop tells the caller's abort and its timer apart.
    throw new AttemptFailure("stream_interrupted", { errorType: errorName(error) });
  }
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok) throw httpFailure(response, text, requestId);

  const completion = readCompletion(text);
  if (completion === undefined) {
    throw new AttemptFailure("stream_interrupted", { errorType: "malformed_response" });
  }
  context.usage(completion.usage);
  return {
    output: completion.content,
    stopReason: completion.stopReason,
    usage: completion.usage,
    responseId: completion.id,
    responseModel: completion.model,
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "stream_interrupted";
}

/** What the adapter reads of a `chat.completion` body. */
interface Completion {
  content: string;
  stopReason: StopReason;
  usage: Usage;
  id: string | undefined;
  model: string | undefined;
}

const STOP_REASONS: Readonly<Record<string, StopReason>> = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
};

/** The completion, or `undefined` when the body isn't one. Reasoning is ignored. */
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
 * output tokens. A body with no usage reports none.
 */
export function readUsage(value: unknown): Usage {
  const usage = asObject(value);
  if (usage === undefined) return ZERO_USAGE;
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
