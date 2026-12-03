// Canned Messages API responses for the adapter tests (ADR 0006): the real
// Anthropic SDK reads them through its `fetch` option, with no network.

export interface CannedUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** A streamed text block, split into deltas: one delta per string. */
export interface CannedTextBlock {
  type: "text";
  text: string | readonly string[];
}

/**
 * A streamed `tool_use` block. Its input arrives as `input_json_delta`
 * chunks, one per string, joined as given: they need not parse.
 */
export interface CannedToolUseBlock {
  type: "tool_use";
  name: string;
  id?: string;
  partialJson: readonly string[];
}

export type CannedBlock = CannedTextBlock | CannedToolUseBlock;

export interface CannedMessage {
  /** The streamed text, split into deltas. One delta per string. Shorthand for one text block. */
  text?: string | readonly string[];
  /** The content blocks, in order. Comes after `text`'s block when both are given. */
  content?: readonly CannedBlock[];
  stopReason?: "end_turn" | "max_tokens" | "refusal" | "tool_use";
  usage?: CannedUsage;
  id?: string;
  model?: string;
}

/** The SSE body of one streamed message, framed as the Messages API sends it. */
export function messageStreamBody(message: CannedMessage = {}): string {
  const usage = message.usage ?? {};
  const deltas = textDeltas(message.text ?? []);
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
  const blocks: CannedBlock[] = [
    ...(deltas.length > 0 ? [{ type: "text" as const, text: deltas }] : []),
    ...(message.content ?? []),
  ];
  blocks.forEach((block, index) => {
    events.push(...blockEvents(block, index));
  });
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

function textDeltas(text: string | readonly string[]): readonly string[] {
  return typeof text === "string" ? [text] : text;
}

/** One content block's start, delta and stop events, at `index`. */
function blockEvents(block: CannedBlock, index: number): [string, unknown][] {
  const start =
    block.type === "text"
      ? { type: "text", text: "" }
      : {
          type: "tool_use",
          id: block.id ?? `toolu_test_${String(index)}`,
          name: block.name,
          input: {},
        };
  const deltas =
    block.type === "text"
      ? textDeltas(block.text).map((text) => ({ type: "text_delta", text }))
      : block.partialJson.map((partial_json) => ({ type: "input_json_delta", partial_json }));
  return [
    ["content_block_start", { type: "content_block_start", index, content_block: start }],
    ...deltas.map((delta): [string, unknown] => [
      "content_block_delta",
      { type: "content_block_delta", index, delta },
    ]),
    ["content_block_stop", { type: "content_block_stop", index }],
  ];
}

export function sseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "request-id": "req_test_1" },
  });
}

/** An Anthropic error response, e.g. 529 `overloaded_error`. `headers` adds e.g. `retry-after`. */
export function errorResponse(
  status: number,
  type: string,
  headers: Record<string, string> = {},
  message = "canned",
): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status,
    headers: { "content-type": "application/json", "request-id": "req_test_err", ...headers },
  });
}

/** The SSE events of a message, cut off after its first `keep` events, as when a connection drops. */
export function cutStreamBody(message: CannedMessage = {}, keep = 1): string {
  return messageStreamBody(message)
    .split("\n\n")
    .filter((frame) => frame !== "")
    .slice(0, keep)
    .map((frame) => `${frame}\n\n`)
    .join("");
}

/** A response that never arrives: it rejects only when the request is aborted. */
export function hangingResponse({ signal }: CannedRequest): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
  });
}

/**
 * A 200 stream that sends `body` and then goes silent until the request is
 * aborted. The fake fetch cannot cancel a body by itself, so this one listens.
 */
export function stallingResponse(body: string) {
  return ({ signal }: CannedRequest): Response => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        signal?.addEventListener("abort", () => {
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream", "request-id": "req_test_stall" },
    });
  };
}

/**
 * A 200 stream that sends one SSE frame each time the reader asks for more,
 * then closes. An abort errors it, as a real connection would, so a timer
 * that fires while the reader holds a frame shows.
 */
export function pacedResponse(body: string) {
  return ({ signal }: CannedRequest): Response => {
    const frames = body
      .split("\n\n")
      .filter((frame) => frame !== "")
      .map((frame) => new TextEncoder().encode(`${frame}\n\n`));
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          signal?.addEventListener("abort", () => {
            controller.error(new DOMException("The operation was aborted.", "AbortError"));
          });
        },
        pull(controller) {
          const frame = frames.shift();
          if (frame === undefined) controller.close();
          else controller.enqueue(frame);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream", "request-id": "req_test_paced" },
    });
  };
}

export interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
}

/** What a canned response sees of its request. */
export interface CannedRequest {
  signal: AbortSignal | undefined;
}

export type CannedResponse = (request: CannedRequest) => Response | Promise<Response>;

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
  responses: readonly CannedResponse[],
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
    return Promise.resolve(next({ signal: init?.signal ?? undefined }));
  };

  return { fetch, requests };
}
