// What the proposals and Adaptation use cases share about calling the AI
// Client: a call log that keeps every raw output and the summed usage, and a
// validated call with one correction call.
import type { Counter, Meter } from "@opentelemetry/api";
import type { z } from "zod";
import {
  AiClientError,
  addUsage,
  ZERO_USAGE,
  type AiCallOptions,
  type AiClientEvent,
  type AiStream,
  type StopReason,
  type Usage,
} from "../ai-client";

/** Starts one AI Client call with the given options, e.g. `(o) => aiClient.adaptRecipe(input, o)`. */
export type StartCall = (options: AiCallOptions) => AiStream;

/** What one finished AI call produced. */
export interface CallResult {
  /** The `output` event's value, or `null` when the call had none. */
  output: unknown;
  /** Whether an `output` event arrived (its value may itself be `null`). */
  hasOutput: boolean;
  /** Every text delta, joined. */
  text: string;
  /** Whether an `output_started` event arrived. */
  outputStarted: boolean;
  stopReason: StopReason;
}

/** A use case's outcome with the raw output of every AI call and the summed usage. */
export interface Logged<Outcome> {
  outcome: Outcome;
  /** The output of every AI call, before validation and the Allergen Check, in call order. */
  rawOutputs: unknown[];
  /** Usage summed over every AI call, failed and aborted ones included. */
  usage: Usage;
}

export interface CallLog<Outcome> {
  /**
   * Makes one AI call with the caller's signal. `onEvent` sees each event as
   * it arrives, e.g. to stream text live. Throws the call's `AiClientError`.
   */
  call(start: StartCall, onEvent?: (event: AiClientEvent) => void): Promise<CallResult>;
  finish(outcome: Outcome): Logged<Outcome>;
}

/** Makes AI calls with the caller's signal, keeping every raw output and the summed usage. */
export function createCallLog<Outcome>(signal: AbortSignal): CallLog<Outcome> {
  const rawOutputs: unknown[] = [];
  let usage: Usage = ZERO_USAGE;

  return {
    async call(start, onEvent) {
      const result: CallResult = {
        output: null,
        hasOutput: false,
        text: "",
        outputStarted: false,
        stopReason: "end_turn",
      };
      try {
        for await (const event of start({ signal })) {
          onEvent?.(event);
          if (event.type === "text") result.text += event.delta;
          if (event.type === "output_started") result.outputStarted = true;
          if (event.type === "output") {
            result.output = event.value;
            result.hasOutput = true;
          }
          if (event.type === "done") {
            result.stopReason = event.stopReason;
            usage = addUsage(usage, event.usage);
          }
        }
      } catch (error) {
        // A failed call still reports the usage it consumed, aborts included.
        if (error instanceof AiClientError) usage = addUsage(usage, error.usage);
        throw error;
      }
      rawOutputs.push(result.output);
      return result;
    },
    finish(outcome) {
      return { outcome, rawOutputs, usage };
    },
  };
}

/** The most validation issues a correction call carries. */
export const MAX_CORRECTION_ISSUES = 10;

/** Up to 10 issues as `path: message`. Zod's messages name types and bounds, never the values. */
export function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .slice(0, MAX_CORRECTION_ISSUES)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
}

export type ValidationFailure = { ok: false; kind: "invalid_output" | "refusal" };

export type Validated<T> = { ok: true; output: T } | ValidationFailure;

export interface ValidationOptions<T> {
  schema: z.ZodType<T>;
  /** Counts each output that fails the schema. */
  schemaFailures: Counter;
  /** Makes the correction call, carrying the described issues. */
  correct: (correction: string) => Promise<CallResult>;
}

/**
 * Validates a call's output. When it is invalid (a missing output included),
 * makes one correction call and validates that. A refusal or `max_tokens` is
 * never corrected.
 */
export async function validateWithCorrection<T>(
  first: CallResult,
  { schema, schemaFailures, correct }: ValidationOptions<T>,
): Promise<Validated<T>> {
  let result = first;
  let corrected = false;
  for (;;) {
    if (result.stopReason === "refusal") return { ok: false, kind: "refusal" };
    if (result.stopReason === "max_tokens") return { ok: false, kind: "invalid_output" };

    const parsed = schema.safeParse(result.output);
    if (parsed.success) return { ok: true, output: parsed.data };
    schemaFailures.add(1);
    if (corrected) return { ok: false, kind: "invalid_output" };
    corrected = true;
    result = await correct(describeIssues(parsed.error.issues));
  }
}

/**
 * One AI call and its validation, with one correction call when the output is
 * invalid. `call` receives the correction on the second call only.
 */
export async function validatedCall<T>(
  call: (correction?: string) => Promise<CallResult>,
  options: Omit<ValidationOptions<T>, "correct">,
): Promise<Validated<T>> {
  return validateWithCorrection(await call(), { ...options, correct: call });
}

/** The unrecognised-ingredients counter, shared by proposals and Adaptations. No attributes (ADR 0003). */
export function createUnrecognisedIngredientsCounter(meter: Meter): Counter {
  return meter.createCounter("quecomemos.recipe.unrecognised_ingredients", {
    description: "Ingredient lines the allergen dictionary did not recognise",
  });
}
