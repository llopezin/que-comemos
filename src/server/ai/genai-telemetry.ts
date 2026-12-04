// GenAI semantic-convention names (semantic-conventions-genai v0.1.0, all
// Development status) as local constants, and the AI Client's instruments.
// No attribute or metric label here may carry the Ingredient List or the
// Allergy Profile (ADR 0003): metric attributes come from a fixed allowlist.
import type { Attributes, MeterProvider } from "@opentelemetry/api";
import type { Usage } from "../ai-client";

export const TELEMETRY_SCOPE = "quecomemos-api";

export const ATTR = {
  operationName: "gen_ai.operation.name",
  providerName: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  requestMaxTokens: "gen_ai.request.max_tokens",
  requestReasoningLevel: "gen_ai.request.reasoning.level",
  requestStream: "gen_ai.request.stream",
  outputType: "gen_ai.output.type",
  promptName: "gen_ai.prompt.name",
  promptVersion: "gen_ai.prompt.version",
  responseId: "gen_ai.response.id",
  responseModel: "gen_ai.response.model",
  responseFinishReasons: "gen_ai.response.finish_reasons",
  responseTimeToFirstChunk: "gen_ai.response.time_to_first_chunk",
  usageInputTokens: "gen_ai.usage.input_tokens",
  usageOutputTokens: "gen_ai.usage.output_tokens",
  usageCacheReadInputTokens: "gen_ai.usage.cache_read.input_tokens",
  usageCacheWriteInputTokens: "gen_ai.usage.cache_write.input_tokens",
  attempt: "quecomemos.attempt",
  costEstimated: "quecomemos.cost.estimated",
  /** Set to true when the usage is an estimate, not what the provider reported. */
  usageEstimated: "quecomemos.usage.estimated",
  repair: "quecomemos.repair",
  errorType: "error.type",
  httpStatusCode: "http.response.status_code",
  retryDelay: "quecomemos.retry.delay",
  streamPhase: "quecomemos.stream.phase",
  cancelReason: "quecomemos.cancel.reason",
} as const;

/** semconv's advisory buckets for GenAI durations, in seconds. */
const DURATION_BUCKETS = [
  0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92,
];

/** Anthropic's `input_tokens` excludes cached tokens; the GenAI input count includes them. */
export function genAiInputTokens(usage: Usage): number {
  return usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
}

/** The GenAI usage attributes for a span. */
export function usageAttributes(usage: Usage): Attributes {
  return {
    [ATTR.usageInputTokens]: genAiInputTokens(usage),
    [ATTR.usageOutputTokens]: usage.outputTokens,
    [ATTR.usageCacheReadInputTokens]: usage.cacheReadInputTokens,
    [ATTR.usageCacheWriteInputTokens]: usage.cacheCreationInputTokens,
  };
}

export type GenAiInstruments = ReturnType<typeof createGenAiInstruments>;

/** The instruments, from the injected meter provider. `shared` is the allowlisted attribute set. */
export function createGenAiInstruments(meterProvider: MeterProvider) {
  const meter = meterProvider.getMeter(TELEMETRY_SCOPE);
  const duration = meter.createHistogram("gen_ai.client.inference.duration", {
    unit: "s",
    description: "Duration of a GenAI inference call, every attempt included.",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const timeToFirstChunk = meter.createHistogram("gen_ai.client.inference.time_to_first_chunk", {
    unit: "s",
    description: "Time from the start of a GenAI call to its first streamed chunk.",
    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
  });
  const inputTokens = meter.createCounter("gen_ai.client.inference.usage.input_tokens", {
    unit: "{token}",
  });
  const outputTokens = meter.createCounter("gen_ai.client.inference.usage.output_tokens", {
    unit: "{token}",
  });
  const cacheReadTokens = meter.createCounter(
    "gen_ai.client.inference.usage.cache_read.input_tokens",
    { unit: "{token}" },
  );
  const cacheWriteTokens = meter.createCounter(
    "gen_ai.client.inference.usage.cache_write.input_tokens",
    { unit: "{token}" },
  );
  const cost = meter.createCounter("quecomemos.gen_ai.cost", {
    unit: "{USD}",
    description: "Estimated cost of GenAI calls, from the per-model price table.",
  });

  const attemptErrors = meter.createCounter("quecomemos.gen_ai.attempt.errors", {
    unit: "{attempt}",
    description: "Failed attempts of GenAI calls, by error.type. Cancellations excluded.",
  });
  const retries = meter.createCounter("quecomemos.gen_ai.retries", {
    unit: "{retry}",
    description: "Attempts the AI Client retried.",
  });
  const cancellations = meter.createCounter("quecomemos.gen_ai.cancellations", {
    unit: "{call}",
    description: "GenAI calls cancelled by the caller, by cancel.reason.",
  });

  return {
    recordAttemptError(errorType: string, shared: Attributes): void {
      attemptErrors.add(1, { ...shared, [ATTR.errorType]: errorType });
    },
    recordRetry(shared: Attributes): void {
      retries.add(1, shared);
    },
    recordCancellation(reason: string, shared: Attributes): void {
      cancellations.add(1, { ...shared, [ATTR.cancelReason]: reason });
    },
    /** Per attempt: only known, positive counts, failed attempts included. */
    recordUsage(usage: Usage, estimatedCost: number | undefined, shared: Attributes): void {
      const counts: [typeof inputTokens, number][] = [
        [inputTokens, genAiInputTokens(usage)],
        [outputTokens, usage.outputTokens],
        [cacheReadTokens, usage.cacheReadInputTokens],
        [cacheWriteTokens, usage.cacheCreationInputTokens],
      ];
      for (const [counter, count] of counts) if (count > 0) counter.add(count, shared);
      if (estimatedCost !== undefined && estimatedCost > 0) cost.add(estimatedCost, shared);
    },
    recordDuration(seconds: number, shared: Attributes): void {
      duration.record(seconds, shared);
    },
    recordTimeToFirstChunk(seconds: number, shared: Attributes): void {
      timeToFirstChunk.record(seconds, shared);
    },
  };
}
