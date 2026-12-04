// The adapter seam for the Adaptation Chat on Groq (ADR 0006): the real Groq
// adapter's adaptRecipe, fed canned chat-completion chunks through its
// `fetch` option. Nothing here reaches the network.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hangingResponse,
  pacedResponse,
  stallingResponse,
} from "../../../test/support/anthropic-sse";
import { collect, points, setUpGroqAdapter, signal } from "../../../test/support/groq-adapter";
import {
  chunk,
  errorChunk,
  finalChunk,
  groqErrorResponse,
  groqSseResponse,
  streamBody,
  usageBody,
  type CannedResponse,
} from "../../../test/support/groq-sse";
import {
  AiClientError,
  type AdaptRecipeInput,
  type AiClientEvent,
  type AiStream,
  type RecipeCard,
} from "../ai-client";
import {
  render,
  system,
  UPDATE_RECIPE_INPUT_SCHEMA,
  UPDATE_RECIPE_TOOL_DESCRIPTION,
} from "./prompts/adaptation";

const CARD: RecipeCard = {
  name: "Tortilla de patatas",
  minutes: 40,
  servings: 4,
  ingredients: [
    { name: "Huevos", quantity: "6 unidades", allergens: ["eggs"], have: true },
    { name: "Patatas", quantity: "600 g", allergens: [], have: true },
  ],
  steps: ["Pela las patatas.", "Cuaja la tortilla."],
  allergens: ["eggs"],
};

const UPDATED = {
  name: "Tortilla de patatas para 6",
  minutes: 45,
  servings: 6,
  ingredients: [
    { name: "Huevos", quantity: "9 unidades", allergens: ["eggs"], have: true },
    { name: "Patatas", quantity: "900 g", allergens: [], have: true },
  ],
  steps: ["Pela las patatas.", "Cuaja la tortilla."],
};

const INPUT: AdaptRecipeInput = {
  card: CARD,
  allergyProfile: ["milk"],
  window: [{ role: "person", text: "¿Cuánto tarda?" }],
  request: "Para 6 personas",
};

/** A JSON value split into fragments at the given offsets. */
function fragments(value: unknown, ...cuts: number[]): string[] {
  const json = JSON.stringify(value);
  const bounds = [0, ...cuts, json.length];
  return bounds.slice(1).map((end, i) => json.slice(bounds[i], end));
}

/** Two text deltas, then the `update_recipe` call in three argument fragments. */
const ADAPTED_CHUNKS = [
  chunk({ content: "La he ajustado " }),
  chunk({ content: "para 6 personas." }),
  chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: "" }] }),
  ...fragments(UPDATED, 10, 60).map((part) =>
    chunk({ toolCalls: [{ index: 0, arguments: part }] }),
  ),
];

const USAGE = { prompt: 1400, cached: 1200, completion: 300, reasoning: 40 };

function stream(chunks: Record<string, unknown>[], options?: { done?: boolean }): CannedResponse {
  return () => groqSseResponse(streamBody(chunks, options));
}

const adapted = stream([...ADAPTED_CHUNKS, finalChunk("tool_calls", USAGE)]);

describe("the Groq AI Client: adaptRecipe", () => {
  describe("on an Adaptation", () => {
    it("yields each text delta, then output_started, the assembled output and done with usage", async () => {
      const { client } = setUpGroqAdapter([adapted]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "text", delta: "La he ajustado " },
        { type: "text", delta: "para 6 personas." },
        { type: "output_started" },
        { type: "output", value: UPDATED },
        {
          type: "done",
          stopReason: "tool_use",
          usage: {
            inputTokens: 200,
            outputTokens: 300,
            cacheReadInputTokens: 1200,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
    });

    it("posts one streamed request with the update_recipe tool, never forced nor strict", async () => {
      const { client, requests } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(request?.headers.get("authorization")).toBe("Bearer gsk-test");
      expect(request?.body).toEqual({
        model: "openai/gpt-oss-120b",
        stream: true,
        messages: [
          { role: "system", content: system },
          { role: "user", content: render(INPUT) },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "update_recipe",
              description: UPDATE_RECIPE_TOOL_DESCRIPTION,
              parameters: UPDATE_RECIPE_INPUT_SCHEMA,
            },
          },
        ],
        tool_choice: "auto",
        parallel_tool_calls: false,
        max_completion_tokens: 3000,
        reasoning_effort: "low",
      });
    });

    it("never forces the tool, not even on a correction, and marks the correction", async () => {
      const { client, requests, spans } = setUpGroqAdapter([adapted]);

      await collect(
        client.adaptRecipe({ ...INPUT, correction: "servings: Required" }, { signal: signal() }),
      );

      expect(requests[0]?.body.tool_choice).toBe("auto");
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes["quecomemos.repair"]).toBe("correction");
    });
  });

  describe("streaming live", () => {
    it("yields the first text delta while the upstream stream is still open", async () => {
      const { client } = setUpGroqAdapter([
        stallingResponse(streamBody([chunk({ content: "Hola" })], { done: false })),
      ]);
      const events = client.adaptRecipe(INPUT, { signal: signal() })[Symbol.asyncIterator]();

      const first = await events.next();

      expect(first.value).toEqual({ type: "text", delta: "Hola" });
      await events.return?.(undefined);
    });

    it("assembles a tool call whose first entry carries its name and arguments together", async () => {
      const [head, tail] = fragments(UPDATED, 25);
      const { client } = setUpGroqAdapter([
        stream([
          chunk({
            toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: head }],
          }),
          chunk({ toolCalls: [{ index: 0, arguments: tail }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 2)).toEqual([
        { type: "output_started" },
        { type: "output", value: UPDATED },
      ]);
    });

    it("streams no text once the tool call has started", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ content: "Hecho." }),
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe" }] }),
          chunk({ content: " Y algo más." }),
          chunk({ toolCalls: [{ index: 0, arguments: JSON.stringify(UPDATED) }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.map((event) => event.type)).toEqual([
        "text",
        "output_started",
        "output",
        "done",
      ]);
    });

    it("ignores a tool other than update_recipe and its arguments", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ content: "Vale." }),
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "other_tool", arguments: "{}" }] }),
          chunk({ toolCalls: [{ index: 1, id: "call_2", name: "update_recipe" }] }),
          chunk({ toolCalls: [{ index: 0, arguments: '{"x":1}' }] }),
          chunk({ toolCalls: [{ index: 1, arguments: JSON.stringify(UPDATED) }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 3)).toEqual([
        { type: "text", delta: "Vale." },
        { type: "output_started" },
        { type: "output", value: UPDATED },
      ]);
    });

    it("ends a text-only reply with done, and no output_started or output", async () => {
      const { client } = setUpGroqAdapter([
        stream([chunk({ content: "Sí, se puede congelar." }), finalChunk("stop", USAGE)]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "text", delta: "Sí, se puede congelar." },
        { type: "done", stopReason: "end_turn" },
      ]);
    });

    it("never yields the reasoning", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ reasoning: "The person wants 6 servings." }),
          chunk({ reasoning: " Scale by 1.5." }),
          ...ADAPTED_CHUNKS,
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 3)).toEqual([
        { type: "text", delta: "La he ajustado " },
        { type: "text", delta: "para 6 personas." },
        { type: "output_started" },
      ]);
      expect(JSON.stringify(events)).not.toContain("Scale");
    });

    it("passes a tool call cut by length up raw, with max_tokens as its stop reason", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe" }] }),
          chunk({ toolCalls: [{ index: 0, arguments: '{"name":"Tort' }] }),
          finalChunk("length", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output_started" },
        { type: "output", value: '{"name":"Tort' },
        { type: "done", stopReason: "max_tokens" },
      ]);
    });

    it("reads a top-level usage on a final chunk with no choices", async () => {
      const usageOnly = {
        id: "chatcmpl_test_1",
        object: "chat.completion.chunk",
        model: "openai/gpt-oss-120b",
        choices: [],
        usage: usageBody({ prompt: 500, cached: 100, completion: 70 }),
      };
      const { client } = setUpGroqAdapter([
        stream([
          { ...chunk({ content: "Sí." }), usage: null },
          chunk({}, { finishReason: "stop" }),
          usageOnly,
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.at(-1)).toEqual({
        type: "done",
        stopReason: "end_turn",
        usage: {
          inputTokens: 400,
          outputTokens: 70,
          cacheReadInputTokens: 100,
          cacheCreationInputTokens: 0,
        },
      });
    });
  });

  describe("telemetry", () => {
    it("records a streamed chat span on groq for the adaptation prompt, with one groq.attempt child", async () => {
      const { client, spans, collectMetrics } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const finished = await spans();
      expect(finished.map((span) => span.name).sort()).toEqual([
        "chat openai/gpt-oss-120b",
        "groq.attempt",
      ]);
      const chat = finished.find((span) => span.name === "chat openai/gpt-oss-120b");
      const attempt = finished.find((span) => span.name === "groq.attempt");
      expect(chat?.kind).toBe(SpanKind.CLIENT);
      expect(attempt?.parentSpanContext?.spanId).toBe(chat?.spanContext().spanId);
      // (200 × 0.33 + 1200 × 0.165 + 300 × 0.71) / 1e6, at the catalog's gpt-oss-120b prices.
      const cost = expect.closeTo(0.000477, 10) as unknown;
      expect(chat?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "gen_ai.request.max_tokens": 3000,
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.request.stream": true,
        "gen_ai.output.type": "text",
        "gen_ai.prompt.name": "adaptation",
        "gen_ai.prompt.version": "adaptation@1",
        "quecomemos.repair": "initial",
        "gen_ai.response.id": "chatcmpl_test_1",
        "gen_ai.response.model": "openai/gpt-oss-120b",
        "gen_ai.response.finish_reasons": ["tool_use"],
        "gen_ai.usage.input_tokens": 1400,
        "gen_ai.usage.output_tokens": 300,
        "gen_ai.usage.cache_read.input_tokens": 1200,
        "gen_ai.usage.cache_write.input_tokens": 0,
        "quecomemos.attempt": 1,
        "quecomemos.cost.estimated": cost,
        // The fake fetch answers 2 s after the call starts.
        "gen_ai.response.time_to_first_chunk": 2,
      });
      expect(attempt?.attributes).toMatchObject({
        "http.response.status_code": 200,
        "quecomemos.stream.phase": "done",
        "quecomemos.cost.estimated": cost,
      });
      const metrics = await collectMetrics();
      expect(points(metrics, "quecomemos.gen_ai.cost")[0]?.value).toBeCloseTo(0.000477, 10);
      expect(points(metrics, "gen_ai.client.inference.time_to_first_chunk")[0]?.attributes).toEqual(
        SHARED_ATTRIBUTES,
      );
    });

    it("never puts the request, the card or the Allergy Profile in spans", async () => {
      const { client, spans } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const recorded = JSON.stringify((await spans()).map((span) => span.attributes));
      for (const secret of ["Para 6 personas", "Tortilla", "milk", "Cuánto"]) {
        expect(recorded).not.toContain(secret);
      }
    });
  });

  describe("the retry boundary", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      [503, "service_unavailable"],
      [498, "capacity_exceeded"],
      [500, "internal_server_error"],
    ])("retries a %i before the first event, invisibly to the caller", async (status, type) => {
      const { client, requests } = setUpGroqAdapter([
        () => groqErrorResponse(status, { type }),
        adapted,
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events, error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
      expect(events.map((event) => event.type)).toEqual([
        "text",
        "text",
        "output_started",
        "output",
        "done",
      ]);
    });

    it("honours a 429's retry-after in seconds", async () => {
      const limited = () =>
        groqErrorResponse(429, { type: "rate_limit_exceeded", headers: { "retry-after": "5" } });
      const { client, requests } = setUpGroqAdapter([limited, adapted]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(4999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
    });

    it("ends a 400 as rejected_request, not retried, logging only id, type and code", async () => {
      const rejected = () =>
        groqErrorResponse(400, {
          type: "invalid_request_error",
          code: "tool_use_failed",
          message: "Failed to call a function: Para 6 personas",
          failedGeneration: "Tortilla de patatas para 6",
        });
      const { client, requests, logLines } = setUpGroqAdapter([rejected, adapted]);

      const { error } = await settle(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(error).toMatchObject({ kind: "rejected_request", attempts: 1 });
      expect(requests).toHaveLength(1);
      const logged = JSON.stringify(logLines);
      expect(logged).toContain("tool_use_failed");
      expect(logged).not.toContain("Para 6 personas");
      expect(logged).not.toContain("Tortilla");
    });

    it("retries a stream cut before any event reached the caller, reasoning included", async () => {
      const reasoningOnly = stream([chunk({ reasoning: "The person wants 6 servings." })], {
        done: false,
      });
      const { client, requests } = setUpGroqAdapter([reasoningOnly, adapted]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events, error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "tool_use" });
    });
  });

  describe("a failure after the first event", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const firstText = chunk({ content: "La he ajustado " });

    it.each([
      ["x_groq.error", streamBody([firstText, errorChunk("Para 6 personas: over capacity")])],
      ["a malformed chunk", streamBody([firstText]).replace("data: [DONE]", "data: {not json")],
      ["a cut", streamBody([firstText], { done: false })],
      ["[DONE] with no finish_reason", streamBody([firstText, ...ADAPTED_CHUNKS.slice(2)])],
    ])("ends %s as stream_interrupted after the text it streamed, not retried", async (_, body) => {
      const { client, requests, spans } = setUpGroqAdapter([() => groqSseResponse(body), adapted]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { events, error } = await call;

      expect(events[0]).toEqual({ type: "text", delta: "La he ajustado " });
      expect(error).toBeInstanceOf(AiClientError);
      expect(error).toMatchObject({ kind: "stream_interrupted", attempts: 1 });
      expect(requests).toHaveLength(1);
      const finished = await spans();
      const chat = finished.find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.ERROR);
      expect(chat?.attributes["error.type"]).toBe("stream_interrupted");
      // Groq's error text may echo the prompt: it never reaches a span.
      expect(JSON.stringify(finished.map((span) => span.attributes))).not.toContain("Para 6");
    });

    it("marks x_groq.error on the attempt span with a fixed error type", async () => {
      const body = streamBody([firstText, errorChunk("over capacity")]);
      const { client, spans } = setUpGroqAdapter([() => groqSseResponse(body)]);

      await settle(client.adaptRecipe(INPUT, { signal: signal() }));

      const attempt = (await spans()).find((span) => span.name === "groq.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "groq_stream_error",
        "quecomemos.stream.phase": "streaming",
      });
    });
  });

  describe("the timers", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("ends as timeout when no byte arrives within the first-byte timeout, not retried", async () => {
      const { client, requests, spans } = setUpGroqAdapter([hangingResponse, hangingResponse]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
      expect(requests).toHaveLength(1);
      const attempt = (await spans()).find((span) => span.name === "groq.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "timeout",
        "quecomemos.stream.phase": "request",
      });
    });

    it("ends as stalled when upstream goes silent mid tool call, not retried", async () => {
      const started = streamBody(ADAPTED_CHUNKS.slice(0, 4), { done: false });
      const { client, requests, spans } = setUpGroqAdapter([
        stallingResponse(started),
        stallingResponse(started),
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { events, error } = await call;

      expect(events.map((event) => event.type)).toEqual(["text", "text", "output_started"]);
      expect(error).toMatchObject({ kind: "stalled", attempts: 1 });
      expect(requests).toHaveLength(1);
      const attempt = (await spans()).find((span) => span.name === "groq.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "stalled",
        "quecomemos.stream.phase": "streaming",
      });
    });

    it("does not count the time the caller holds an event against the stall timer", async () => {
      const { client } = setUpGroqAdapter([
        pacedResponse(streamBody([...ADAPTED_CHUNKS, finalChunk("tool_calls", USAGE)])),
      ]);
      const events = client.adaptRecipe(INPUT, { signal: signal() })[Symbol.asyncIterator]();

      await events.next();
      await vi.advanceTimersByTimeAsync(45_000);
      const rest: AiClientEvent[] = [];
      for (let step = await events.next(); step.done !== true; step = await events.next()) {
        rest.push(step.value);
      }

      expect(rest.map((event) => event.type)).toEqual(["text", "output_started", "output", "done"]);
    });
  });

  describe("a caller abort", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("before the call sends no request", async () => {
      const { client, requests } = setUpGroqAdapter([adapted]);
      const controller = new AbortController();
      controller.abort();

      const { error } = await settle(client.adaptRecipe(INPUT, { signal: controller.signal }));

      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      expect(requests).toHaveLength(0);
    });

    it("mid-request ends as aborted, before any timer", async () => {
      const { client, requests } = setUpGroqAdapter([hangingResponse, adapted]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const { error } = await call;

      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      expect(requests).toHaveLength(1);
    });

    it("mid-stream after text ends as aborted, marked and counted as a cancellation", async () => {
      const started = streamBody([chunk({ content: "La he ajustado " })], { done: false });
      const { client, requests, spans, collectMetrics } = setUpGroqAdapter([
        stallingResponse(started),
        stallingResponse(started),
      ]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const { events, error } = await call;

      expect(events).toEqual([{ type: "text", delta: "La he ajustado " }]);
      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      expect(requests).toHaveLength(1);
      const finished = await spans();
      for (const span of finished) {
        expect(span.status.code).toBe(SpanStatusCode.UNSET);
        expect(span.attributes["quecomemos.cancel.reason"]).toBe("client_disconnect");
      }
      const metrics = await collectMetrics();
      expect(points(metrics, "quecomemos.gen_ai.attempt.errors")).toEqual([]);
      expect(points(metrics, "quecomemos.gen_ai.cancellations")[0]?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "quecomemos.cancel.reason": "client_disconnect",
      });
    });

    it("cancels the upstream body when the caller stops reading mid-stream", async () => {
      let cancelled = false;
      const open = (): Response =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(streamBody([chunk({ content: "Hola" })], { done: false })),
              );
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      const { client } = setUpGroqAdapter([open]);
      const events = client.adaptRecipe(INPUT, { signal: signal() })[Symbol.asyncIterator]();

      await events.next();
      await events.return?.(undefined);

      expect(cancelled).toBe(true);
    });
  });
});

const SHARED_ATTRIBUTES = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "groq",
  "gen_ai.request.model": "openai/gpt-oss-120b",
};

/** Reads a call to its end, keeping the events that arrived before any error. */
async function settle(call: AiStream): Promise<{ events: AiClientEvent[]; error: unknown }> {
  const events: AiClientEvent[] = [];
  try {
    for await (const event of call) events.push(event);
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}
