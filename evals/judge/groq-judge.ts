// The Groq judge: the same rubric as the Anthropic judge, on a Groq model.
// A small fetch-based, non-streamed call of its own, outside the app's AI
// Client, with the Opus judge's output budget, timeout and retries.
//
// Its retry policy follows the Anthropic SDK's, which the Opus judge uses,
// not the AI Client's (ADR 0006): it retries the statuses the SDK retries,
// plus Groq's 498, and backs off from 500 ms. Like the SDK, it waits out a `retry-after` rather than give
// up, but it clamps one above 60 s to 60 s, which is its own choice. The AI
// Client gives up on an over-cap `retry-after` instead, because a Person is
// waiting. The judge sits outside the AI Client, and an Eval Run would rather
// wait than lose a score.
import type { TracerProvider } from "@opentelemetry/api";
import { ZERO_USAGE, type Usage } from "../../src/server/ai-client";
import {
  asObject,
  errorOf,
  isRetryableStatus,
  parseObject,
  postChatCompletion,
  readUsage,
  retryAfterMs,
} from "../../src/server/ai/groq-http";
import { EVALS_SCOPE } from "../common";
import {
  inJudgeSpan,
  JUDGE_MAX_RETRIES,
  JUDGE_MAX_TOKENS,
  JUDGE_TIMEOUT_MS,
  JudgeError,
  parseScores,
  type Judge,
  type JudgeInput,
  type JudgeResult,
} from "./judge";
import { JUDGE_OUTPUT_SCHEMA, render, system } from "./rubric";

export interface GroqJudgeDeps {
  tracerProvider: TracerProvider;
  /** Tests always pass a fake; the real one is `globalThis.fetch`. */
  fetch: typeof globalThis.fetch;
  /** Waits between retries. Tests pass one that returns at once. */
  sleep?: (ms: number) => Promise<void>;
  /** Per attempt. Defaults to the Opus judge's. */
  timeoutMs?: number;
}

/**
 * The wait before the first retry when Groq sends no `retry-after`, as in the
 * Anthropic SDK. It doubles per retry: 500 ms, then 1 s. Unlike the SDK's, it
 * has no jitter.
 */
const BACKOFF_BASE_MS = 500;
/**
 * The longest wait for a `retry-after`, the judge's own cap: the SDK has none.
 * A longer one is clamped to this and waited, never given up on (see the header).
 */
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
      return inJudgeSpan(
        tracer,
        { provider: "groq", model, criteria: input.criteria },
        () => callJudge(input, signal),
        toJudgeError,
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
      const response = await postChatCompletion(
        deps.fetch,
        apiKey,
        body,
        AbortSignal.any([signal, timeout.signal]),
      );
      const text = await response.text();
      if (response.ok) return { type: "answer", text };
      const retryAfter = retryAfterMs(response.headers);
      return {
        type: "failure",
        retryable: isRetryableStatus(response.status),
        // Clamped and waited, unlike the AI Client: see the header.
        retryAfterMs:
          retryAfter === undefined ? undefined : Math.min(retryAfter, RETRY_AFTER_CAP_MS),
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
  const body = parseObject(text);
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

/** The status and Groq's error type and code. Never its message, which may echo the prompt (ADR 0003). */
function httpMessage(status: number, text: string): string {
  const error = errorOf(text);
  const parts = [error.type, error.code].filter((part) => part !== undefined);
  return `Groq answered ${String(status)}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}.`;
}

function toJudgeError(error: unknown): JudgeError {
  if (error instanceof JudgeError) return error;
  return new JudgeError("unknown", error instanceof Error ? error.message : String(error));
}
