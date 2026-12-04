// The Groq judge: the same rubric as the Anthropic judge, on a Groq model.
// A small fetch-based, non-streamed call of its own, outside the app's AI
// Client, with the Opus judge's output budget, timeout and retries.
import { SpanStatusCode, type TracerProvider } from "@opentelemetry/api";
import { ZERO_USAGE, type Usage } from "../../src/server/ai-client";
import { GROQ_CHAT_COMPLETIONS_URL, readUsage } from "../../src/server/ai/groq-client";
import { EVALS_SCOPE } from "../common";
import {
  JUDGE_MAX_RETRIES,
  JUDGE_MAX_TOKENS,
  JUDGE_TIMEOUT_MS,
  JudgeError,
  parseScores,
  type Judge,
  type JudgeInput,
  type JudgeResult,
} from "./judge";
import { JUDGE_OUTPUT_SCHEMA, render, RUBRIC_VERSION, system } from "./rubric";

export interface GroqJudgeDeps {
  tracerProvider: TracerProvider;
  /** Tests always pass a fake; the real one is `globalThis.fetch`. */
  fetch: typeof globalThis.fetch;
  /** Waits between retries. Tests pass one that returns at once. */
  sleep?: (ms: number) => Promise<void>;
  /** Per attempt. Defaults to the Opus judge's. */
  timeoutMs?: number;
}

/** Backoff before the first retry when Groq sends no `retry-after`; it doubles per retry. */
const BACKOFF_BASE_MS = 500;
/** A longer `retry-after` is waited only this long. */
const RETRY_AFTER_CAP_MS = 60_000;

/**
 * The rubric's output schema as Groq's strict mode takes it: the score is a
 * plain integer, because numeric enums aren't documented in strict mode. Zod
 * still enforces 1–5 on the reply. The Anthropic judge's schema is unchanged.
 */
export const GROQ_JUDGE_OUTPUT_SCHEMA: Record<string, unknown> = (() => {
  const schema = structuredClone(JUDGE_OUTPUT_SCHEMA) as {
    properties: { scores: { items: { properties: Record<string, unknown> } } };
  };
  schema.properties.scores.items.properties.score = { type: "integer" };
  return schema;
})();

export function createGroqJudge(apiKey: string, model: string, deps: GroqJudgeDeps): Judge {
  const tracer = deps.tracerProvider.getTracer(EVALS_SCOPE);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs ?? JUDGE_TIMEOUT_MS;

  return {
    model,
    judge(input, signal) {
      return tracer.startActiveSpan(
        "eval.judge",
        {
          attributes: {
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": "groq",
            "gen_ai.request.model": model,
            "gen_ai.request.max_tokens": JUDGE_MAX_TOKENS,
            "quecomemos.eval.rubric_version": RUBRIC_VERSION,
            "quecomemos.eval.judge.criteria": [...input.criteria],
          },
        },
        async (span) => {
          try {
            const result = await callJudge(input, signal);
            span.setAttributes({
              "gen_ai.usage.input_tokens": result.usage.inputTokens,
              "gen_ai.usage.output_tokens": result.usage.outputTokens,
            });
            return result;
          } catch (error) {
            const judgeError = toJudgeError(error);
            span.setAttribute("error.type", judgeError.kind);
            span.setStatus({ code: SpanStatusCode.ERROR, message: judgeError.kind });
            throw judgeError;
          } finally {
            span.end();
          }
        },
      );
    },
  };

  async function callJudge(input: JudgeInput, signal: AbortSignal): Promise<JudgeResult> {
    const body = JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: "system", content: system },
        { role: "user", content: render(input) },
      ],
      max_completion_tokens: JUDGE_MAX_TOKENS,
      reasoning_effort: "medium",
      response_format: {
        type: "json_schema",
        json_schema: { name: "judge_scores", schema: GROQ_JUDGE_OUTPUT_SCHEMA, strict: true },
      },
    });

    for (let attempt = 0; ; attempt++) {
      const outcome = await send(body, signal);
      if (outcome.type === "answer") return readAnswer(outcome.text, input);
      if (!outcome.retryable || attempt >= JUDGE_MAX_RETRIES) throw outcome.error;
      await sleep(outcome.retryAfterMs ?? BACKOFF_BASE_MS * 2 ** attempt);
      if (signal.aborted) throw new JudgeError("aborted", "The judge call was aborted.");
    }
  }

  /** One request under its own timeout. Never throws but for the caller's abort. */
  async function send(body: string, signal: AbortSignal): Promise<SendOutcome> {
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort();
    }, timeoutMs);
    try {
      const response = await deps.fetch(GROQ_CHAT_COMPLETIONS_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      const text = await response.text();
      if (response.ok) return { type: "answer", text };
      return {
        type: "failure",
        retryable: retryable(response.status),
        retryAfterMs: retryAfterMs(response.headers),
        error: new JudgeError("api_error", httpMessage(response.status, text)),
      };
    } catch (error) {
      if (signal.aborted) throw new JudgeError("aborted", "The judge call was aborted.");
      const message = timeout.signal.aborted
        ? `Groq did not answer within ${String(timeoutMs)} ms.`
        : `Groq could not be reached (${error instanceof Error ? error.name : "error"}).`;
      return {
        type: "failure",
        retryable: true,
        retryAfterMs: undefined,
        error: new JudgeError("api_error", message),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

type SendOutcome =
  | { type: "answer"; text: string }
  | { type: "failure"; retryable: boolean; retryAfterMs: number | undefined; error: JudgeError };

/** The scores and usage of a 200 `chat.completion`. Reasoning is ignored. */
function readAnswer(text: string, input: JudgeInput): JudgeResult {
  const body = asObject(parseJson(text));
  const choice = asObject(Array.isArray(body?.choices) ? body.choices[0] : undefined);
  const message = asObject(choice?.message);
  if (body === undefined || message === undefined) {
    throw new JudgeError("invalid_output", "Groq's reply is not a chat completion.");
  }
  if (choice?.finish_reason === "length") {
    throw new JudgeError("max_tokens", "The judge's reply was cut at max_completion_tokens.");
  }
  const content = typeof message.content === "string" ? message.content : "";
  // The judge reports what Groq reported; it never estimates.
  const usage: Usage = readUsage(body.usage ?? asObject(body.x_groq)?.usage) ?? ZERO_USAGE;
  return { scores: parseScores(content, input.criteria), usage };
}

/** Retried like the Anthropic SDK retries: timeouts, conflicts, rate limits and 5xx. 498 is Groq's capacity. */
function retryable(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status === 498 || status >= 500;
}

/** The status and Groq's error type and code. Never its message, which may echo the prompt (ADR 0003). */
function httpMessage(status: number, text: string): string {
  const error = asObject(asObject(parseJson(text))?.error);
  const parts = [
    typeof error?.type === "string" ? error.type : undefined,
    typeof error?.code === "string" ? error.code : undefined,
  ].filter((part) => part !== undefined);
  return `Groq answered ${String(status)}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}.`;
}

/** Groq's `retry-after` is in seconds. */
function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get("retry-after");
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, RETRY_AFTER_CAP_MS)
    : undefined;
}

function toJudgeError(error: unknown): JudgeError {
  if (error instanceof JudgeError) return error;
  return new JudgeError("unknown", error instanceof Error ? error.message : String(error));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
