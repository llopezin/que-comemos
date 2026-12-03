// The Anthropic AI Client adapter (ADR 0006). main.ts builds it through the
// lazy AI Client factory, and nothing else constructs it.
//
// The SDK runs with `maxRetries: 0` and its own tracing off. Each Claude call
// is one provider attempt on the shared call loop, which owns the retries,
// timers, the `chat {model}` span, one `claude.attempt` child per attempt, the
// GenAI metrics and the cost estimate. It never uses the SDK's parse helpers,
// so invalid output reaches the use case untouched.
import Anthropic from "@anthropic-ai/sdk";
import type { Attributes, MeterProvider, TracerProvider } from "@opentelemetry/api";
import {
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
import { ATTR, createGenAiInstruments, TELEMETRY_SCOPE } from "./genai-telemetry";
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
  anthropic: Anthropic;
  config: Config;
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
  if (result.output.toolJson !== undefined) {
    yield { type: "output", value: parseOrRaw(result.output.toolJson) };
  }
  yield { type: "done", stopReason: result.stopReason, usage };
}

/** The provider descriptor the shared call loop reports Claude calls under. */
const ANTHROPIC: Provider = {
  name: "anthropic",
  attemptSpanName: "claude.attempt",
  logRejected(logger, failure) {
    logger.error(
      {
        anthropicRequestId: failure.details.requestId ?? null,
        errorType: failure.details.errorType,
      },
      "Anthropic rejected the request",
    );
  },
};

/** What a Claude call sends, and how the loop runs it. */
interface ClaudePlan {
  request: Anthropic.MessageCreateParamsStreaming;
  signal: AbortSignal;
  live: boolean;
  outputType: "json" | "text";
  reasoningLevel: string;
  prompt: Attributes;
}

/** One Claude call on the shared loop. */
function callClaude(adapter: Adapter, plan: ClaudePlan) {
  return callModel(adapter, {
    provider: ANTHROPIC,
    model: String(plan.request.model),
    maxTokens: plan.request.max_tokens,
    reasoningLevel: plan.reasoningLevel,
    outputType: plan.outputType,
    prompt: plan.prompt,
    signal: plan.signal,
    live: plan.live,
    timing: { streamed: true },
    attempt: (context) => claudeAttempt(adapter, plan.request, context),
  });
}

/** The parsed JSON if the text parses, otherwise the raw text; null when empty or refused. */
function toOutput(result: AttemptResult<ClaudeOutput>): unknown {
  if (result.stopReason === "refusal" || result.output.text.trim() === "") return null;
  return parseOrRaw(result.output.text);
}

/** The parsed JSON, or the raw string when it doesn't parse. Never throws. */
function parseOrRaw(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return json;
  }
}

/** What one Claude attempt read from the stream. */
interface ClaudeOutput {
  text: string;
  /** The `update_recipe` input JSON as streamed, if the tool was called. */
  toolJson: string | undefined;
}

/**
 * One request, read to the end. Yields text deltas and `output_started` as
 * they arrive, and returns what it read. Throws an `AttemptFailure`.
 */
async function* claudeAttempt(
  adapter: Adapter,
  request: Anthropic.MessageCreateParamsStreaming,
  context: AttemptContext,
): AsyncGenerator<LiveEvent, AttemptResult<ClaudeOutput>> {
  let usage: Usage = ZERO_USAGE;
  let text = "";
  let toolIndex: number | undefined;
  let toolJson: string | undefined;
  let stopReason: StopReason | undefined;
  let responseId: string | undefined;
  let responseModel: string | undefined;

  try {
    const { data: stream, response } = await adapter.anthropic.messages
      .create(request, { signal: context.signal })
      .withResponse();
    context.responded(response.status);
    for await (const event of stream) {
      context.eventStarted();
      if (event.type === "message_start") {
        responseId = event.message.id;
        responseModel = event.message.model;
        usage = {
          inputTokens: event.message.usage.input_tokens,
          outputTokens: event.message.usage.output_tokens,
          cacheReadInputTokens: event.message.usage.cache_read_input_tokens ?? 0,
          cacheCreationInputTokens: event.message.usage.cache_creation_input_tokens ?? 0,
        };
        context.usage(usage);
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        text += event.delta.text;
        // Text after the tool call would break the event order, so it is not streamed.
        if (event.delta.text !== "" && toolIndex === undefined) {
          context.firstChunk();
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
        context.firstChunk();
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
        context.usage(usage);
      }
      context.eventHandled();
    }
  } catch (error) {
    throw classify(error, adapter.clock);
  }
  // The SDK ends an aborted stream quietly, so a missing stop reason may be
  // an abort, one of the loop's timers, or a cut: the loop tells which.
  if (stopReason === undefined) {
    throw new AttemptFailure("stream_interrupted", { errorType: "stream_interrupted" });
  }
  return { output: { text, toolJson }, stopReason, usage, responseId, responseModel };
}

/**
 * Maps an SDK failure to the contract's error kinds. Never keeps the SDK's
 * message. The loop checks the caller's abort and its own timers first.
 */
function classify(error: unknown, clock: Clock): AttemptFailure {
  if (error instanceof Anthropic.APIUserAbortError) {
    return new AttemptFailure("aborted", { errorType: "aborted" });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new AttemptFailure("stream_interrupted", { errorType: error.name });
  }
  if (!(error instanceof Anthropic.APIError)) {
    return new AttemptFailure("stream_interrupted", { errorType: "stream_interrupted" });
  }
  const status = typeof error.status === "number" ? error.status : undefined;
  const errorType = typeof error.type === "string" ? error.type : error.name;
  return new AttemptFailure(errorKind(status, errorType), {
    errorType,
    status,
    retryAfterMs: retryAfterMs(error.headers as Headers | undefined, clock),
    requestId: error.requestID ?? undefined,
  });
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
