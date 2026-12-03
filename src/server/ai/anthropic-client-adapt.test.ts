// The adapter seam for the Adaptation Chat (ADR 0006): the real adapter's
// adaptRecipe and the real SDK, fed canned SSE through the SDK's `fetch`
// option. Nothing here reaches the network.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cannedMessage,
  collect,
  points,
  setUpAdapter,
  signal,
} from "../../../test/support/anthropic-adapter";
import {
  cutStreamBody,
  errorResponse,
  hangingResponse,
  messageStreamBody,
  pacedResponse,
  sseResponse,
  stallingResponse,
} from "../../../test/support/anthropic-sse";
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

/** The `update_recipe` input split into JSON chunks at the given offsets. */
function chunks(value: unknown, ...cuts: number[]): string[] {
  const json = JSON.stringify(value);
  const bounds = [0, ...cuts, json.length];
  return bounds.slice(1).map((end, i) => json.slice(bounds[i], end));
}

const USAGE = { input: 80, cacheRead: 1200, cacheWrite: 0, output: 300 };

/** One sentence of text, then the `update_recipe` call. */
const ADAPTED = {
  text: ["La he ajustado ", "para 6 personas."],
  content: [
    { type: "tool_use" as const, name: "update_recipe", partialJson: chunks(UPDATED, 10, 60) },
  ],
  stopReason: "tool_use" as const,
  usage: USAGE,
  model: "claude-haiku-5-5",
};

describe("the Anthropic AI Client: adaptRecipe", () => {
  describe("on an Adaptation (row 1b)", () => {
    it("yields each text delta, then output_started, the assembled output and done with usage", async () => {
      const { client } = setUpAdapter([cannedMessage(ADAPTED)]);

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
            inputTokens: 80,
            outputTokens: 300,
            cacheReadInputTokens: 1200,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
    });

    it("sends the cached adaptation system, the rendered message and the strict update_recipe tool", async () => {
      const { client, requests } = setUpAdapter([cannedMessage(ADAPTED)]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toMatch(/\/v1\/messages$/);
      expect(requests[0]?.body).toEqual({
        model: "claude-haiku-5-5",
        max_tokens: 3000,
        stream: true,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: render(INPUT) }],
        tools: [
          {
            name: "update_recipe",
            description: UPDATE_RECIPE_TOOL_DESCRIPTION,
            input_schema: UPDATE_RECIPE_INPUT_SCHEMA,
            strict: true,
          },
        ],
        tool_choice: { type: "auto" },
        output_config: { effort: "low" },
      });
      expect(render(INPUT)).toContain("<request>\nPara 6 personas\n</request>");
    });

    it("never forces the tool, not even on a correction", async () => {
      const { client, requests } = setUpAdapter([cannedMessage(ADAPTED)]);

      await collect(
        client.adaptRecipe({ ...INPUT, correction: "servings: Required" }, { signal: signal() }),
      );

      expect(requests[0]?.body.tool_choice).toEqual({ type: "auto" });
      expect(requests[0]?.body.messages).toEqual([
        { role: "user", content: render({ ...INPUT, correction: "servings: Required" }) },
      ]);
    });

    it("sends the adaptation model from the env", async () => {
      const { client, requests } = setUpAdapter([cannedMessage(ADAPTED)], {
        ADAPTATION_MODEL: "claude-sonnet-5-5",
      });

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(requests[0]?.body.model).toBe("claude-sonnet-5-5");
    });
  });

  describe("streaming live (row 1b)", () => {
    it("yields the first text delta while the upstream stream is still open", async () => {
      // Message start, text block start, first delta; then silence.
      const { client } = setUpAdapter([stallingResponse(cutStreamBody(ADAPTED, 3))]);
      const controller = new AbortController();
      const events = client
        .adaptRecipe(INPUT, { signal: controller.signal })
        [Symbol.asyncIterator]();

      await expect(events.next()).resolves.toEqual({
        done: false,
        value: { type: "text", delta: "La he ajustado " },
      });

      controller.abort();
      await expect(events.next()).rejects.toMatchObject({ kind: "aborted" });
    });

    it("yields output_started at the tool block's start, before any of its JSON", async () => {
      // Through the tool block's content_block_start, with none of its deltas.
      const { client } = setUpAdapter([stallingResponse(cutStreamBody(ADAPTED, 6))]);
      const controller = new AbortController();
      const events = client
        .adaptRecipe(INPUT, { signal: controller.signal })
        [Symbol.asyncIterator]();

      const seen = [await events.next(), await events.next(), await events.next()];

      expect(seen.map((step) => step.value as AiClientEvent)).toEqual([
        { type: "text", delta: "La he ajustado " },
        { type: "text", delta: "para 6 personas." },
        { type: "output_started" },
      ]);
      controller.abort();
      await expect(events.next()).rejects.toMatchObject({ kind: "aborted" });
    });

    it("passes unparseable tool JSON up raw, without throwing", async () => {
      const { client } = setUpAdapter([
        cannedMessage({
          content: [
            { type: "tool_use", name: "update_recipe", partialJson: ['{"name": "Tort', "illa"] },
          ],
          stopReason: "tool_use",
        }),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output_started" },
        { type: "output", value: '{"name": "Tortilla' },
        { type: "done", stopReason: "tool_use" },
      ]);
    });

    it("passes a tool call cut by max_tokens up raw, with max_tokens as its stop reason", async () => {
      const { client } = setUpAdapter([
        cannedMessage({
          text: "Vale.",
          content: [{ type: "tool_use", name: "update_recipe", partialJson: ['{"name":"Tor'] }],
          stopReason: "max_tokens",
        }),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "text", delta: "Vale." },
        { type: "output_started" },
        { type: "output", value: '{"name":"Tor' },
        { type: "done", stopReason: "max_tokens" },
      ]);
    });

    it("ends a text-only reply with done, and no output_started or output", async () => {
      const { client } = setUpAdapter([
        cannedMessage({ text: ["Unos 40 ", "minutos."], usage: { input: 10, output: 8 } }),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "text", delta: "Unos 40 " },
        { type: "text", delta: "minutos." },
        {
          type: "done",
          stopReason: "end_turn",
          usage: {
            inputTokens: 10,
            outputTokens: 8,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
    });

    it("ends a refusal with done and its stop reason, not an error", async () => {
      const { client } = setUpAdapter([cannedMessage({ stopReason: "refusal" })]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([{ type: "done", stopReason: "refusal" }]);
    });

    it("ignores a tool other than update_recipe", async () => {
      const { client } = setUpAdapter([
        cannedMessage({
          text: "Hecho.",
          content: [{ type: "tool_use", name: "other_tool", partialJson: ["{}"] }],
          stopReason: "tool_use",
        }),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.map((event) => event.type)).toEqual(["text", "done"]);
    });
  });

  describe("telemetry", () => {
    it("records a chat span for the adaptation prompt with one claude.attempt child", async () => {
      const { client, spans } = setUpAdapter([cannedMessage({ ...ADAPTED, id: "msg_adapt" })]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const finished = await spans();
      const chat = finished.find((span) => span.name === "chat claude-haiku-5-5");
      const attempts = finished.filter((span) => span.name === "claude.attempt");
      expect(chat?.kind).toBe(SpanKind.CLIENT);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.parentSpanContext?.spanId).toBe(chat?.spanContext().spanId);
      expect(chat?.attributes).toMatchObject({
        ...SHARED_ATTRIBUTES,
        "gen_ai.request.max_tokens": 3000,
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.request.stream": true,
        "gen_ai.output.type": "text",
        "gen_ai.prompt.name": "adaptation",
        "gen_ai.prompt.version": "adaptation@1",
        "quecomemos.repair": "initial",
        "gen_ai.response.id": "msg_adapt",
        "gen_ai.response.finish_reasons": ["tool_use"],
        // The fake fetch takes 2 s; the first text arrives with the response.
        "gen_ai.response.time_to_first_chunk": 2,
        "quecomemos.attempt": 1,
      });
      expect(attempts[0]?.attributes).toMatchObject({
        "gen_ai.prompt.name": "adaptation",
        "gen_ai.prompt.version": "adaptation@1",
        "quecomemos.repair": "initial",
        "quecomemos.stream.phase": "done",
      });
    });

    it("marks a correction call as a correction", async () => {
      const { client, spans } = setUpAdapter([cannedMessage(ADAPTED)]);

      await collect(
        client.adaptRecipe({ ...INPUT, correction: "servings: Required" }, { signal: signal() }),
      );

      const repairs = (await spans()).map((span) => span.attributes["quecomemos.repair"]);
      expect(repairs).toEqual(["correction", "correction"]);
    });

    it("never puts the request, the window, the card or the Allergy Profile in spans or metrics", async () => {
      const { client, spans, collectMetrics } = setUpAdapter([cannedMessage(ADAPTED)]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const exported = JSON.stringify({
        spans: (await spans()).map((span) => [span.name, span.attributes, span.events]),
        metrics: await collectMetrics(),
      });
      for (const content of [
        "Para 6 personas",
        "¿Cuánto tarda?",
        "Tortilla",
        "Huevos",
        "Pela las patatas",
        "milk",
        "Leche",
        "La he ajustado",
      ]) {
        expect({ content, found: exported.includes(content) }).toEqual({ content, found: false });
      }
    });
  });

  describe("the retry boundary (row 3)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const ok = cannedMessage(ADAPTED);

    it("retries a 529 before the first event, invisibly to the caller", async () => {
      const { client, requests } = setUpAdapter([() => errorResponse(529, "overloaded_error"), ok]);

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

    it.each([
      [500, "api_error"],
      [503, "api_error"],
    ])("retries a %i before the first event", async (status, type) => {
      const { client, requests } = setUpAdapter([() => errorResponse(status, type), ok]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
    });

    it("retries a connection error before the first event", async () => {
      const { client, requests } = setUpAdapter([
        () => Promise.reject(new TypeError("fetch failed")),
        ok,
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
    });

    it("honours a 429's retry-after up to the cap", async () => {
      const limited = () => errorResponse(429, "rate_limit_error", { "retry-after": "5" });
      const { client, requests } = setUpAdapter([limited, ok]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(4999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
    });

    it("gives up at once on a 429 whose retry-after is above the cap", async () => {
      const limited = () => errorResponse(429, "rate_limit_error", { "retry-after": "11" });
      const { client, requests } = setUpAdapter([limited, ok]);

      const { error } = await settle(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      expect(error).toMatchObject({ kind: "rate_limited", attempts: 1 });
    });

    it("retries a cut that came before any event reached the caller", async () => {
      // Only message_start arrived: nothing was yielded.
      const cut = () => sseResponse(cutStreamBody({ ...ADAPTED, usage: { input: 40 } }, 1));
      const { client, requests } = setUpAdapter([cut, ok]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events, error } = await call;

      expect(error).toBeUndefined();
      expect(requests).toHaveLength(2);
      expect(events.at(-1)).toMatchObject({ type: "done", usage: { inputTokens: 120 } });
    });
  });

  describe("a cut after the first event (row 5)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("ends as stream_interrupted with the usage so far, after the text it streamed, not retried", async () => {
      // Message start, text block start and the first delta, then the connection drops.
      const cut = () =>
        sseResponse(cutStreamBody({ ...ADAPTED, usage: { input: 40, cacheRead: 900 } }, 3));
      const { client, requests, spans, collectMetrics } = setUpAdapter([
        cut,
        cannedMessage(ADAPTED),
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { events, error } = await call;

      expect(events).toEqual([{ type: "text", delta: "La he ajustado " }]);
      expect(error).toBeInstanceOf(AiClientError);
      expect(error).toMatchObject({
        kind: "stream_interrupted",
        attempts: 1,
        usage: { inputTokens: 40, outputTokens: 1, cacheReadInputTokens: 900 },
      });
      expect(requests).toHaveLength(1);
      const finished = await spans();
      const attempt = finished.find((span) => span.name === "claude.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "stream_interrupted",
        "quecomemos.stream.phase": "streaming",
      });
      const chat = finished.find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.ERROR);
      expect(chat?.attributes["error.type"]).toBe("stream_interrupted");
      const metrics = await collectMetrics();
      expect(points(metrics, "quecomemos.gen_ai.retries")).toEqual([]);
      expect(
        points(metrics, "quecomemos.gen_ai.attempt.errors").map((point) => [
          point.attributes,
          point.value,
        ]),
      ).toEqual([[{ ...SHARED_ATTRIBUTES, "error.type": "stream_interrupted" }, 1]]);
    });

    it("ends an overload event inside the stream after text as stream_interrupted, not retried", async () => {
      const textThenError =
        cutStreamBody(ADAPTED, 3) +
        `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "canned" } })}\n\n`;
      const { client, requests } = setUpAdapter([
        () => sseResponse(textThenError),
        cannedMessage(ADAPTED),
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { events, error } = await call;

      expect(events).toHaveLength(1);
      expect(error).toMatchObject({ kind: "stream_interrupted", attempts: 1 });
      expect(requests).toHaveLength(1);
    });

    it("ends a cut in the middle of the tool JSON with no output, not retried", async () => {
      // Through the tool block's first JSON delta.
      const cut = () => sseResponse(cutStreamBody(ADAPTED, 7));
      const { client, requests } = setUpAdapter([cut, cannedMessage(ADAPTED)]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { events, error } = await call;

      expect(events.map((event) => event.type)).toEqual(["text", "text", "output_started"]);
      expect(error).toMatchObject({ kind: "stream_interrupted" });
      expect(requests).toHaveLength(1);
    });
  });

  describe("the timers (row 4)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("ends as timeout when no byte arrives within the first-byte timeout, not retried", async () => {
      const { client, requests, spans } = setUpAdapter([hangingResponse, hangingResponse]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
      expect(requests).toHaveLength(1);
      const attempt = (await spans()).find((span) => span.name === "claude.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "timeout",
        "quecomemos.stream.phase": "request",
      });
    });

    it("ends as stalled when upstream goes silent between tool JSON deltas, not retried", async () => {
      // Through the tool block's first JSON delta, then silence.
      const started = cutStreamBody({ ...ADAPTED, usage: { input: 30 } }, 7);
      const { client, requests, spans, collectMetrics } = setUpAdapter([
        stallingResponse(started),
        stallingResponse(started),
      ]);

      const call = settle(client.adaptRecipe(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { events, error } = await call;

      expect(events.map((event) => event.type)).toEqual(["text", "text", "output_started"]);
      expect(error).toMatchObject({ kind: "stalled", attempts: 1, usage: { inputTokens: 30 } });
      expect(requests).toHaveLength(1);
      const finished = await spans();
      const attempt = finished.find((span) => span.name === "claude.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "stalled",
        "quecomemos.stream.phase": "streaming",
      });
      expect(attempt?.status.code).toBe(SpanStatusCode.ERROR);
      const chat = finished.find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes["error.type"]).toBe("stalled");
      expect(
        points(await collectMetrics(), "quecomemos.gen_ai.attempt.errors").map(
          (point) => point.attributes["error.type"],
        ),
      ).toEqual(["stalled"]);
    });

    it("does not count the time the caller holds an event against the stall timer", async () => {
      const { client } = setUpAdapter([pacedResponse(messageStreamBody(ADAPTED))]);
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
      const { client, requests } = setUpAdapter([cannedMessage(ADAPTED)]);
      const controller = new AbortController();
      controller.abort();

      const { error } = await settle(client.adaptRecipe(INPUT, { signal: controller.signal }));

      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      expect(requests).toHaveLength(0);
    });

    it("during the backoff ends as aborted, with no second request", async () => {
      const { client, requests } = setUpAdapter([
        () => errorResponse(529, "overloaded_error"),
        cannedMessage(ADAPTED),
      ]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await vi.advanceTimersByTimeAsync(10_000);
      const { error } = await call;

      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      expect(requests).toHaveLength(1);
    });

    it("mid-stream after text ends as aborted, marked and counted as a cancellation", async () => {
      const started = cutStreamBody({ ...ADAPTED, usage: { input: 30 } }, 3);
      const { client, requests, spans, collectMetrics } = setUpAdapter([
        stallingResponse(started),
        stallingResponse(started),
      ]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const { events, error } = await call;

      expect(events).toEqual([{ type: "text", delta: "La he ajustado " }]);
      expect(error).toMatchObject({ kind: "aborted", attempts: 1, usage: { inputTokens: 30 } });
      expect(requests).toHaveLength(1);
      const finished = await spans();
      for (const span of finished) {
        expect(span.status.code).toBe(SpanStatusCode.UNSET);
        expect(span.attributes["quecomemos.cancel.reason"]).toBe("client_disconnect");
      }
      const metrics = await collectMetrics();
      expect(points(metrics, "quecomemos.gen_ai.attempt.errors")).toEqual([]);
      const [cancellation] = points(metrics, "quecomemos.gen_ai.cancellations");
      expect(cancellation?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "quecomemos.cancel.reason": "client_disconnect",
      });
      expect(cancellation?.value).toBe(1);
    });
  });
});

const SHARED_ATTRIBUTES = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "anthropic",
  "gen_ai.request.model": "claude-haiku-5-5",
};

/** Reads a call to its end, keeping the events that arrived before any error. */
async function settle(stream: AiStream): Promise<{ events: AiClientEvent[]; error: unknown }> {
  const events: AiClientEvent[] = [];
  try {
    for await (const event of stream) events.push(event);
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}
