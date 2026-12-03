// Canned Messages API responses for the adapter tests (ADR 0006): the real
// Anthropic SDK reads them through its `fetch` option, with no network.

export interface CannedUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface CannedMessage {
  /** The streamed text, split into deltas. One delta per string. */
  text?: string | readonly string[];
  stopReason?: "end_turn" | "max_tokens" | "refusal";
  usage?: CannedUsage;
  id?: string;
  model?: string;
}

/** The SSE body of one streamed message, framed as the Messages API sends it. */
export function messageStreamBody(message: CannedMessage = {}): string {
  const usage = message.usage ?? {};
  const deltas = typeof message.text === "string" ? [message.text] : (message.text ?? []);
  const events: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: message.id ?? "msg_test_1",
          type: "message",
          role: "assistant",
          model: message.model ?? "claude-sonnet-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: usage.input ?? 0,
            output_tokens: 1,
            cache_read_input_tokens: usage.cacheRead ?? 0,
            cache_creation_input_tokens: usage.cacheWrite ?? 0,
          },
        },
      },
    ],
  ];
  if (deltas.length > 0) {
    events.push([
      "content_block_start",
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ]);
    for (const text of deltas) {
      events.push([
        "content_block_delta",
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      ]);
    }
    events.push(["content_block_stop", { type: "content_block_stop", index: 0 }]);
  }
  events.push(
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: message.stopReason ?? "end_turn", stop_sequence: null },
        usage: { output_tokens: usage.output ?? 0 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  );
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
}

export function sseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "request-id": "req_test_1" },
  });
}

/** An Anthropic error response, e.g. 529 `overloaded_error`. */
export function errorResponse(status: number, type: string): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message: "canned" } }), {
    status,
    headers: { "content-type": "application/json", "request-id": "req_test_err" },
  });
}

export interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
}

export interface FakeAnthropicFetch {
  fetch: typeof globalThis.fetch;
  /** Every request the SDK sent, in order. */
  readonly requests: readonly CapturedRequest[];
}

/**
 * A fake `fetch` that answers each request with the next response in the
 * queue. `beforeRespond` runs before each answer, e.g. to advance a fake clock.
 */
export function createFakeAnthropicFetch(
  responses: readonly (() => Response)[],
  options: { beforeRespond?: () => void } = {},
): FakeAnthropicFetch {
  const queue = [...responses];
  const requests: CapturedRequest[] = [];

  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
      string,
      unknown
    >;
    requests.push({ url, body, signal: init?.signal ?? undefined });
    if (init?.signal?.aborted === true) {
      return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
    }
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error("No canned Anthropic response left"));
    options.beforeRespond?.();
    return Promise.resolve(next());
  };

  return { fetch: fetch as typeof globalThis.fetch, requests };
}
