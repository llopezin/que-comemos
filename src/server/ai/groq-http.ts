// What the Groq AI Client adapter and the Groq eval judge share about Groq's
// HTTP API: the endpoint and its bearer auth, which statuses are worth
// retrying, `retry-after`, the error body, the usage object, and lenient JSON
// reading. Each caller keeps its own retry policy on top.
import type { Usage } from "../ai-client";

export const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

/** POSTs `body` to Groq's chat completions endpoint with the key as a bearer token. */
export function postChatCompletion(
  fetch: typeof globalThis.fetch,
  apiKey: string,
  body: string,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(GROQ_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body,
    signal,
  });
}

/**
 * Whether a failed status is worth another attempt: 408 and 409 are
 * transient, 429 is the rate limit, 498 the flex tier's capacity, and 5xx
 * Groq's own. Every other 4xx is final.
 */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status === 498 || status >= 500;
}

/** Groq's `retry-after`, in ms, uncapped: Groq sends it in seconds, and no `retry-after-ms`. */
export function retryAfterMs(headers: Headers): number | undefined {
  const value = headers.get("retry-after");
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/**
 * The `type` and `code` of an error body. Never its `message` or
 * `failed_generation`: either may echo the prompt (ADR 0003).
 */
export function errorOf(text: string): { type: string | undefined; code: string | undefined } {
  const error = asObject(parseObject(text)?.error);
  return {
    type: typeof error?.type === "string" ? error.type : undefined,
    code: typeof error?.code === "string" ? error.code : undefined,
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

/** The JSON object in `text`, or `undefined` when it isn't one. */
export function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
