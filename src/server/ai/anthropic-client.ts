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
  ZERO_USAGE,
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
import { estimateCost } from "./cost";
import {
  ATTR,
  createGenAiInstruments,
  TELEMETRY_SCOPE,
  usageAttributes,
  type GenAiInstruments,
} from "./genai-telemetry";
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
    config: deps.config,
    tracer: deps.tracerProvider.getTracer(TELEMETRY_SCOPE),
    instruments: createGenAiInstruments(deps.meterProvider),
  };

  return {
    proposeRecipes: (input, options) => proposeRecipes(adapter, input, options),
    adaptRecipe: () => {
      throw new Error("adaptRecipe is built by Build spec: Adaptation Chat.");
    },
  };
}

interface Adapter {
  anthropic: Anthropic;
  clock: Clock;
  config: Config;
  tracer: Tracer;
  instruments: GenAiInstruments;
}

type Repair = "initial" | "correction" | "regeneration";

function repairOf(input: ProposeRecipesInput): Repair {
  if (input.correction !== undefined) return "correction";
  if (input.avoidAllergens !== undefined && input.avoidAllergens.length > 0) return "regeneration";
  return "initial";
}

/** What one attempt read from the stream. */
interface AttemptResult {
  text: string;
  stopReason: StopReason;
  usage: Usage;
  responseId: string | undefined;
  responseModel: string | undefined;
  /** Epoch ms of the first text chunk, if any arrived. */
  firstChunkAt: number | undefined;
}

async function* proposeRecipes(
  adapter: Adapter,
  input: ProposeRecipesInput,
  { signal }: AiCallOptions,
): AsyncGenerator<AiClientEvent> {
  const { ai } = adapter.config;
  const model = ai.recipesModel;
  const shared: Attributes = {
    [ATTR.operationName]: "chat",
    [ATTR.providerName]: "anthropic",
    [ATTR.requestModel]: model,
  };
  const prompt: Attributes = {
    [ATTR.promptName]: recipes.PROMPT_NAME,
    [ATTR.promptVersion]: recipes.PROMPT_VERSION,
    [ATTR.repair]: repairOf(input),
  };
  const chat = adapter.tracer.startSpan(`chat ${model}`, {
    kind: SpanKind.CLIENT,
    attributes: {
      ...shared,
      [ATTR.requestMaxTokens]: ai.recipesMaxTokens,
      [ATTR.requestReasoningLevel]: ai.recipesEffort,
      [ATTR.requestStream]: true,
      [ATTR.outputType]: "json",
      ...prompt,
    },
  });
  const chatContext = trace.setSpan(context.active(), chat);
  const startedAt = adapter.clock.now().getTime();

  const request: Anthropic.MessageCreateParamsStreaming = {
    model,
    max_tokens: ai.recipesMaxTokens,
    stream: true,
    system: [{ type: "text", text: recipes.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: recipes.render(input) }],
    output_config: {
      effort: ai.recipesEffort,
      format: { type: "json_schema", schema: RECIPES_OUTPUT_SCHEMA },
    },
  };

  let result: AttemptResult;
  try {
    // One attempt for now: "Adapter retries, timeouts and the health-data
    // guarantee" wraps this call in the retry loop.
    result = await runAttempt(adapter, { request, signal, number: 1, chatContext, prompt, shared });
  } catch (error) {
    endChatWithError(adapter, chat, error, { startedAt, shared });
    throw error;
  }

  const seconds = (adapter.clock.now().getTime() - startedAt) / 1000;
  const cost = estimateCost(model, result.usage);
  chat.setAttributes({
    ...(result.responseId === undefined ? {} : { [ATTR.responseId]: result.responseId }),
    ...(result.responseModel === undefined ? {} : { [ATTR.responseModel]: result.responseModel }),
    [ATTR.responseFinishReasons]: [result.stopReason],
    ...usageAttributes(result.usage),
    [ATTR.attempt]: 1,
    ...(cost === undefined ? {} : { [ATTR.costEstimated]: cost }),
  });
  if (result.firstChunkAt !== undefined) {
    const firstChunk = (result.firstChunkAt - startedAt) / 1000;
    chat.setAttribute(ATTR.responseTimeToFirstChunk, firstChunk);
    adapter.instruments.recordTimeToFirstChunk(firstChunk, shared);
  }
  adapter.instruments.recordDuration(seconds, shared);
  chat.end();

  yield { type: "output", value: toOutput(result) };
  yield { type: "done", stopReason: result.stopReason, usage: result.usage };
}

/** The parsed JSON if the text parses, otherwise the raw text; null when empty or refused. */
function toOutput(result: AttemptResult): unknown {
  if (result.stopReason === "refusal" || result.text.trim() === "") return null;
  try {
    return JSON.parse(result.text) as unknown;
  } catch {
    return result.text;
  }
}

interface AttemptOptions {
  request: Anthropic.MessageCreateParamsStreaming;
  signal: AbortSignal;
  number: number;
  chatContext: Context;
  prompt: Attributes;
  shared: Attributes;
}

/** One request, read to the end. Throws an `AiClientError` carrying the usage seen so far. */
async function runAttempt(adapter: Adapter, options: AttemptOptions): Promise<AttemptResult> {
  const span = adapter.tracer.startSpan(
    "claude.attempt",
    { attributes: { [ATTR.attempt]: options.number, ...options.prompt } },
    options.chatContext,
  );
  let usage: Usage = ZERO_USAGE;
  let text = "";
  let stopReason: StopReason | undefined;
  let responseId: string | undefined;
  let responseModel: string | undefined;
  let firstChunkAt: number | undefined;

  try {
    const stream = await adapter.anthropic.messages.create(options.request, {
      signal: options.signal,
    });
    for await (const event of stream) {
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
        if (firstChunkAt === undefined && event.delta.text !== "") {
          firstChunkAt = adapter.clock.now().getTime();
        }
        text += event.delta.text;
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
    }
    if (stopReason === undefined) {
      throw new AiClientError("stream_interrupted", { attempts: options.number, usage });
    }
    return { text, stopReason, usage, responseId, responseModel, firstChunkAt };
  } catch (error) {
    const failure = toAiClientError(error, options.signal, usage, options.number);
    if (failure.kind !== "aborted") {
      span.setAttribute(ATTR.errorType, failure.kind);
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: `attempt failed: ${failure.kind}`,
      });
    }
    throw failure;
  } finally {
    const cost = estimateCost(String(options.request.model), usage);
    if (cost !== undefined) span.setAttribute(ATTR.costEstimated, cost);
    adapter.instruments.recordUsage(usage, cost, options.shared);
    span.end();
  }
}

function endChatWithError(
  adapter: Adapter,
  chat: Span,
  error: unknown,
  { startedAt, shared }: { startedAt: number; shared: Attributes },
): void {
  const kind = error instanceof AiClientError ? error.kind : "stream_interrupted";
  chat.setAttribute(ATTR.responseFinishReasons, ["error"]);
  if (kind === "aborted") {
    // A cancellation is not an error, and is left off the duration histogram.
    chat.setAttribute("quecomemos.cancel.reason", "client_disconnect");
  } else {
    chat.setAttribute(ATTR.errorType, kind);
    chat.setStatus({ code: SpanStatusCode.ERROR, message: `AI Client call failed: ${kind}` });
    const seconds = (adapter.clock.now().getTime() - startedAt) / 1000;
    adapter.instruments.recordDuration(seconds, { ...shared, [ATTR.errorType]: kind });
  }
  chat.end();
}

/** Maps any failure to the contract's error kinds. Never keeps the SDK's message. */
function toAiClientError(
  error: unknown,
  signal: AbortSignal,
  usage: Usage,
  attempts: number,
): AiClientError {
  if (error instanceof AiClientError) return error;
  const details = { attempts, usage };
  if (signal.aborted || error instanceof Anthropic.APIUserAbortError) {
    return new AiClientError("aborted", details);
  }
  return new AiClientError(errorKind(error), details);
}

function errorKind(error: unknown): AiClientErrorKind {
  if (error instanceof Anthropic.APIConnectionError) return "stream_interrupted";
  if (!(error instanceof Anthropic.APIError)) return "stream_interrupted";
  const status = typeof error.status === "number" ? error.status : undefined;
  if (status === 429) return "rate_limited";
  if (status === 529) return "overloaded";
  if (status !== undefined && status >= 500) return "server_error";
  if (status !== undefined && status >= 400) return "rejected_request";
  // An error event inside the stream, after the 200.
  return error.type === "overloaded_error" ? "overloaded" : "stream_interrupted";
}
