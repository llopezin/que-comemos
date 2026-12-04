// Canned Groq chat-completion responses for the adapter tests (ADR 0006):
// the real Groq adapter reads them through its `fetch` option, with no
// network. Shapes follow the spec's Research section (the official SDK's
// types): `x_groq.usage` and `x_groq.error` are Groq's own additions to the
// OpenAI shape.
import type { CannedRequest, CannedResponse } from "./anthropic-sse";

export type { CannedRequest, CannedResponse };

/** Groq's `CompletionUsage`. `prompt` includes `cached`; `completion` includes `reasoning`. */
export interface GroqCannedUsage {
  prompt?: number;
  completion?: number;
  cached?: number;
  reasoning?: number;
}

export type GroqFinishReason = "stop" | "length" | "tool_calls";

export interface CannedCompletion {
  /** `message.content`. `null` is sent as is. */
  content?: string | null;
  /** `message.reasoning`, which gpt-oss models return beside the content. */
  reasoning?: string;
  finishReason?: GroqFinishReason;
  usage?: GroqCannedUsage;
  /** Where the usage goes: the OpenAI-shaped top-level `usage` (default) or `x_groq.usage`. */
  usageIn?: "usage" | "x_groq";
  id?: string;
  model?: string;
}

/** The wire shape of Groq's `CompletionUsage`. */
export function usageBody(usage: GroqCannedUsage = {}) {
  const prompt = usage.prompt ?? 0;
  const completion = usage.completion ?? 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: { cached_tokens: usage.cached ?? 0 },
    completion_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
  };
}

/** A non-streamed `chat.completion` body. */
export function completionBody(completion: CannedCompletion = {}): Record<string, unknown> {
  const id = completion.id ?? "chatcmpl_test_1";
  const usage = usageBody(completion.usage);
  return {
    id,
    object: "chat.completion",
    created: 1_767_225_600,
    model: completion.model ?? "openai/gpt-oss-120b",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: completion.content === undefined ? "" : completion.content,
          ...(completion.reasoning === undefined ? {} : { reasoning: completion.reasoning }),
        },
        finish_reason: completion.finishReason ?? "stop",
        logprobs: null,
      },
    ],
    ...(completion.usageIn === "x_groq" ? { x_groq: { id, usage } } : { usage, x_groq: { id } }),
  };
}

/** A 200 JSON response, as Groq answers a non-streamed call. */
export function jsonResponse(body: unknown, requestId = "req_groq_ok"): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", "x-request-id": requestId },
  });
}

/** A canned non-streamed completion. */
export function cannedCompletion(completion: CannedCompletion = {}): CannedResponse {
  return () => jsonResponse(completionBody(completion));
}

// --- Streaming ---------------------------------------------------------------

/** One streamed tool-call fragment, as `choices[0].delta.tool_calls[]` carries it. */
export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface ChunkDelta {
  content?: string;
  reasoning?: string;
  toolCalls?: readonly ToolCallDelta[];
}

/** One `chat.completion.chunk`. `finishReason` is `null` on every chunk but the last. */
export function chunk(
  delta: ChunkDelta,
  options: { finishReason?: GroqFinishReason; id?: string; model?: string } = {},
): Record<string, unknown> {
  return {
    id: options.id ?? "chatcmpl_test_1",
    object: "chat.completion.chunk",
    created: 1_767_225_600,
    model: options.model ?? "openai/gpt-oss-120b",
    choices: [
      {
        index: 0,
        delta: {
          ...(delta.content === undefined ? {} : { content: delta.content }),
          ...(delta.reasoning === undefined ? {} : { reasoning: delta.reasoning }),
          ...(delta.toolCalls === undefined
            ? {}
            : {
                tool_calls: delta.toolCalls.map((call) => ({
                  index: call.index,
                  ...(call.id === undefined ? {} : { id: call.id, type: "function" }),
                  function: {
                    ...(call.name === undefined ? {} : { name: call.name }),
                    ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
                  },
                })),
              }),
        },
        finish_reason: options.finishReason ?? null,
        logprobs: null,
      },
    ],
  };
}

/** The final chunk: an empty delta, the finish reason, and the usage in `x_groq.usage`. */
export function finalChunk(
  finishReason: GroqFinishReason,
  usage: GroqCannedUsage = {},
  id = "chatcmpl_test_1",
): Record<string, unknown> {
  return { ...chunk({}, { finishReason, id }), x_groq: { id, usage: usageBody(usage) } };
}

/** A chunk carrying `x_groq.error`: why the stream was stopped early. */
export function errorChunk(error: string, id = "chatcmpl_test_1"): Record<string, unknown> {
  return { ...chunk({}, { id }), x_groq: { id, error } };
}

/** The SSE body of a stream: one `data:` line per chunk, then `data: [DONE]` unless `done` is false. */
export function streamBody(
  chunks: readonly Record<string, unknown>[],
  { done = true }: { done?: boolean } = {},
): string {
  const frames = chunks.map((data) => `data: ${JSON.stringify(data)}\n\n`);
  return frames.join("") + (done ? "data: [DONE]\n\n" : "");
}

export function groqSseResponse(body: string, requestId = "req_groq_stream"): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "x-request-id": requestId },
  });
}

// --- Errors ------------------------------------------------------------------

export interface CannedGroqError {
  type: string;
  code?: string;
  /** May echo the prompt: the adapter must never log it. */
  message?: string;
  /** The rejected generation, which may echo the prompt too. */
  failedGeneration?: string;
  headers?: Record<string, string>;
}

/** A Groq error response: `{ error: { message, type, code? } }`. */
export function groqErrorResponse(status: number, error: CannedGroqError): Response {
  return new Response(
    JSON.stringify({
      error: {
        message: error.message ?? "canned",
        type: error.type,
        ...(error.code === undefined ? {} : { code: error.code }),
        ...(error.failedGeneration === undefined
          ? {}
          : { failed_generation: error.failedGeneration }),
      },
    }),
    {
      status,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req_groq_err",
        ...error.headers,
      },
    },
  );
}

// --- The fake fetch ----------------------------------------------------------

export interface CapturedGroqRequest {
  method: string;
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
}

export interface FakeGroqFetch {
  fetch: typeof globalThis.fetch;
  /** Every request the adapter sent, in order. */
  readonly requests: readonly CapturedGroqRequest[];
}

/**
 * A fake `fetch` that answers each request with the next response in the
 * queue. `beforeRespond` runs before each answer, e.g. to advance a fake clock.
 */
export function createFakeGroqFetch(
  responses: readonly CannedResponse[],
  options: { beforeRespond?: () => void } = {},
): FakeGroqFetch {
  const queue = [...responses];
  const requests: CapturedGroqRequest[] = [];

  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
      string,
      unknown
    >;
    const signal = init?.signal ?? undefined;
    requests.push({
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      body,
      signal,
    });
    if (signal?.aborted === true) {
      return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
    }
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error("No canned Groq response left"));
    options.beforeRespond?.();
    return Promise.resolve(next({ signal }));
  };

  return { fetch, requests };
}
