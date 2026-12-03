// The adapter seam (ADR 0006): the real adapter and the real SDK, fed canned
// SSE through the SDK's `fetch` option. Nothing here reaches the network.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { DataPoint, Histogram, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeAnthropicFetch,
  cutStreamBody,
  errorResponse,
  hangingResponse,
  messageStreamBody,
  sseResponse,
  stallingResponse,
  type CannedMessage,
  type CannedResponse,
} from "../../../test/support/anthropic-sse";
import { createTestMetrics } from "../../../test/support/metrics";
import {
  AiClientError,
  type AiClientEvent,
  type AiStream,
  type ProposeRecipesInput,
} from "../ai-client";
import { loadConfig } from "../config";
import { createLogger } from "../logger";
import { createAnthropicAiClient } from "./anthropic-client";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";
import { system } from "./prompts/recipes";

const VALID_OUTPUT = {
  cards: ["Tortilla de patatas", "Patatas a lo pobre"].map((name) => ({
    name,
    minutes: 30,
    servings: 2,
    ingredients: [{ name: "Patatas", quantity: "500 g", allergens: [], have: true }],
    steps: ["Pela las patatas."],
  })),
};

const INPUT: ProposeRecipesInput = {
  ingredientList: "patatas, huevos",
  allergyProfile: ["gluten"],
};

/** The real adapter over canned responses, with in-memory telemetry and a clock the fetch moves. */
function setUp(responses: CannedResponse[], env: Record<string, string> = {}) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const metrics = createTestMetrics();
  const logLines: Record<string, unknown>[] = [];
  let now = Date.parse("2026-01-01T00:00:00Z");
  // Each response takes 2 s to arrive.
  const anthropic = createFakeAnthropicFetch(responses, { beforeRespond: () => (now += 2000) });

  const client = createAnthropicAiClient("sk-test", {
    config: loadConfig(env),
    clock: { now: () => new Date(now) },
    random: () => 0.5,
    tracerProvider,
    meterProvider: metrics.meterProvider,
    logger: createLogger({
      destination: { write: (line: string) => logLines.push(JSON.parse(line) as never) },
    }),
    fetch: anthropic.fetch,
  });

  return {
    client,
    logLines,
    requests: anthropic.requests,
    collectMetrics: () => metrics.collect(),
    spans: async () => {
      // forceFlush waits on timers: under fake ones, run them.
      const flushed = tracerProvider.forceFlush();
      if (vi.isFakeTimers()) await vi.runAllTimersAsync();
      await flushed;
      return exporter.getFinishedSpans();
    },
  };
}

function cannedMessage(message: CannedMessage) {
  return () => sseResponse(messageStreamBody(message));
}

async function collect(stream: AiStream): Promise<AiClientEvent[]> {
  const events: AiClientEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function signal(): AbortSignal {
  return new AbortController().signal;
}

function metric(metrics: ResourceMetrics, name: string) {
  return metrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((m) => m.descriptor.name === name);
}

function points(metrics: ResourceMetrics, name: string): DataPoint<unknown>[] {
  return metric(metrics, name)?.dataPoints ?? [];
}

const SHARED_ATTRIBUTES = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "anthropic",
  "gen_ai.request.model": "claude-sonnet-5-5",
};

describe("the Anthropic AI Client: proposeRecipes", () => {
  describe("on success", () => {
    const success = cannedMessage({
      text: [JSON.stringify(VALID_OUTPUT).slice(0, 40), JSON.stringify(VALID_OUTPUT).slice(40)],
      usage: { input: 100, cacheRead: 2000, cacheWrite: 500, output: 700 },
      id: "msg_ok",
    });

    it("yields the parsed output, then done with the raw usage, and no text events", async () => {
      const { client } = setUp([success]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "output", value: VALID_OUTPUT },
        {
          type: "done",
          stopReason: "end_turn",
          usage: {
            inputTokens: 100,
            outputTokens: 700,
            cacheReadInputTokens: 2000,
            cacheCreationInputTokens: 500,
          },
        },
      ]);
    });

    it("sends one cached system block, the rendered message and the structured-output format", async () => {
      const { client, requests } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toMatch(/\/v1\/messages$/);
      expect(requests[0]?.body).toEqual({
        model: "claude-sonnet-5-5",
        max_tokens: 6000,
        stream: true,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [
          {
            role: "user",
            content:
              "<allergy_profile>\nGluten\n</allergy_profile>\n\n<ingredient_list>\npatatas, huevos\n</ingredient_list>",
          },
        ],
        output_config: {
          effort: "low",
          format: { type: "json_schema", schema: RECIPES_OUTPUT_SCHEMA },
        },
      });
    });

    it("sends the recipes model from the env", async () => {
      const { client, requests } = setUp([success], { RECIPES_MODEL: "claude-haiku-5-5" });

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(requests[0]?.body.model).toBe("claude-haiku-5-5");
    });

    it("ends as aborted when the caller's signal aborts, with no error status", async () => {
      const { client, spans } = setUp([success]);
      const controller = new AbortController();
      controller.abort();

      const failure = await collect(
        client.proposeRecipes(INPUT, { signal: controller.signal }),
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(AiClientError);
      expect(failure).toMatchObject({ kind: "aborted", attempts: 1 });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.UNSET);
      expect(chat?.attributes).toMatchObject({
        "quecomemos.cancel.reason": "client_disconnect",
        "gen_ai.response.finish_reasons": ["error"],
      });
    });

    it("records one chat CLIENT span with one claude.attempt child", async () => {
      const { client, spans } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      const finished = await spans();
      expect(finished.map((span) => span.name).sort()).toEqual([
        "chat claude-sonnet-5-5",
        "claude.attempt",
      ]);
      const chat = finished.find((span) => span.name === "chat claude-sonnet-5-5");
      const attempt = finished.find((span) => span.name === "claude.attempt");
      expect(chat?.kind).toBe(SpanKind.CLIENT);
      expect(attempt?.parentSpanContext?.spanId).toBe(chat?.spanContext().spanId);

      expect(chat?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "gen_ai.request.max_tokens": 6000,
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.request.stream": true,
        "gen_ai.output.type": "json",
        "gen_ai.prompt.name": "recipes",
        "gen_ai.prompt.version": "recipes@1",
        "quecomemos.repair": "initial",
        "gen_ai.response.id": "msg_ok",
        "gen_ai.response.model": "claude-sonnet-5-5",
        "gen_ai.response.finish_reasons": ["end_turn"],
        "gen_ai.response.time_to_first_chunk": 2,
        "gen_ai.usage.input_tokens": 2600,
        "gen_ai.usage.output_tokens": 700,
        "gen_ai.usage.cache_read.input_tokens": 2000,
        "gen_ai.usage.cache_write.input_tokens": 500,
        "quecomemos.attempt": 1,
        // (100 × 2 + 500 × 2.5 + 2,000 × 0.1 + 700 × 10) / 1e6
        "quecomemos.cost.estimated": expect.closeTo(0.00865, 10) as unknown,
      });
      expect(attempt?.attributes).toEqual({
        "quecomemos.attempt": 1,
        "gen_ai.prompt.name": "recipes",
        "gen_ai.prompt.version": "recipes@1",
        "quecomemos.repair": "initial",
        "quecomemos.retry.delay": 0,
        "http.response.status_code": 200,
        "quecomemos.stream.phase": "done",
        "quecomemos.cost.estimated": expect.closeTo(0.00865, 10) as unknown,
      });
    });

    it("records duration, time to first chunk, tokens and cost with the shared attributes only", async () => {
      const { client, collectMetrics } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      const metrics = await collectMetrics();
      for (const name of [
        "gen_ai.client.inference.duration",
        "gen_ai.client.inference.time_to_first_chunk",
      ]) {
        const [point] = points(metrics, name) as DataPoint<Histogram>[];
        expect({ name, count: point?.value.count, sum: point?.value.sum }).toEqual({
          name,
          count: 1,
          sum: 2,
        });
        expect(point?.attributes).toEqual(SHARED_ATTRIBUTES);
      }
      const counters = Object.fromEntries(
        [
          "gen_ai.client.inference.usage.input_tokens",
          "gen_ai.client.inference.usage.output_tokens",
          "gen_ai.client.inference.usage.cache_read.input_tokens",
          "gen_ai.client.inference.usage.cache_write.input_tokens",
          "quecomemos.gen_ai.cost",
        ].map((name) => {
          const [point] = points(metrics, name);
          expect(point?.attributes).toEqual(SHARED_ATTRIBUTES);
          return [name, point?.value];
        }),
      );
      expect(counters).toEqual({
        "gen_ai.client.inference.usage.input_tokens": 2600,
        "gen_ai.client.inference.usage.output_tokens": 700,
        "gen_ai.client.inference.usage.cache_read.input_tokens": 2000,
        "gen_ai.client.inference.usage.cache_write.input_tokens": 500,
        "quecomemos.gen_ai.cost": expect.closeTo(0.00865, 10) as unknown,
      });
    });

    it("marks a correction, a regeneration and a regeneration's correction as repairs", async () => {
      const { client, spans } = setUp([success, success, success]);

      await collect(
        client.proposeRecipes({ ...INPUT, correction: "cards: Required" }, { signal: signal() }),
      );
      await collect(
        client.proposeRecipes({ ...INPUT, avoidAllergens: ["milk"] }, { signal: signal() }),
      );
      await collect(
        client.proposeRecipes(
          { ...INPUT, avoidAllergens: ["milk"], correction: "cards: Required" },
          { signal: signal() },
        ),
      );

      const repairs = (await spans())
        .filter((span) => span.name.startsWith("chat "))
        .map((span) => span.attributes["quecomemos.repair"]);
      expect(repairs).toEqual(["correction", "regeneration", "regeneration_correction"]);
    });
  });
  describe("on output the use case must reject", () => {
    it("passes non-JSON text up raw, without throwing", async () => {
      const { client } = setUp([cannedMessage({ text: "Lo siento, no sé cocinar eso." })]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events[0]).toEqual({ type: "output", value: "Lo siento, no sé cocinar eso." });
      expect(events[1]).toMatchObject({ type: "done", stopReason: "end_turn" });
    });

    it("passes schema-invalid JSON up parsed, without throwing", async () => {
      const invalid = { cards: [{ name: "Solo una", minutes: "mucho" }] };
      const { client } = setUp([cannedMessage({ text: JSON.stringify(invalid) })]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events[0]).toEqual({ type: "output", value: invalid });
    });

    it("passes a truncated answer up with max_tokens as its stop reason", async () => {
      const { client } = setUp([
        cannedMessage({ text: '{"cards":[{"name":"Tort', stopReason: "max_tokens" }),
      ]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output", value: '{"cards":[{"name":"Tort' },
        { type: "done", stopReason: "max_tokens" },
      ]);
    });
  });

  describe("on a refusal", () => {
    it("ends with done and a null output, not an error", async () => {
      const { client, spans } = setUp([
        cannedMessage({ text: "{", stopReason: "refusal", usage: { input: 50, output: 3 } }),
      ]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "output", value: null },
        {
          type: "done",
          stopReason: "refusal",
          usage: {
            inputTokens: 50,
            outputTokens: 3,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.UNSET);
      expect(chat?.attributes["gen_ai.response.finish_reasons"]).toEqual(["refusal"]);
    });

    it("ends with a null output when the answer is empty", async () => {
      const { client } = setUp([cannedMessage({})]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events[0]).toEqual({ type: "output", value: null });
    });
  });

  describe("the retry loop (row 3)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const OK_USAGE = { input: 100, output: 700 };
    const ok = cannedMessage({ text: JSON.stringify(VALID_OUTPUT), usage: OK_USAGE });
    const overloaded = () => errorResponse(529, "overloaded_error");

    /** Starts a call and settles it with its events or its error, never rejecting. */
    function start(stream: AiStream) {
      return collect(stream).then(
        (events) => ({ events, error: undefined }),
        (error: unknown) => ({ events: undefined, error }),
      );
    }

    function attemptSpans(finished: Awaited<ReturnType<ReturnType<typeof setUp>["spans"]>>) {
      return finished
        .filter((span) => span.name === "claude.attempt")
        .sort(
          (a, b) =>
            Number(a.attributes["quecomemos.attempt"]) - Number(b.attributes["quecomemos.attempt"]),
        );
    }

    it("retries a 529 after a jittered backoff, invisibly to the caller", async () => {
      const { client, requests, spans } = setUp([overloaded, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      // Base 1 s; jitter keeps 50–100 % of it, so random 0.5 waits 750 ms.
      await vi.advanceTimersByTimeAsync(749);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.map((event) => event.type)).toEqual(["output", "done"]);
      const [first, second] = attemptSpans(await spans());
      expect(first?.attributes).toMatchObject({
        "quecomemos.attempt": 1,
        "http.response.status_code": 529,
        "error.type": "overloaded_error",
        "quecomemos.retry.delay": 0,
        "quecomemos.stream.phase": "request",
      });
      expect(first?.status.code).toBe(SpanStatusCode.ERROR);
      expect(second?.attributes).toMatchObject({
        "quecomemos.attempt": 2,
        "http.response.status_code": 200,
        "quecomemos.retry.delay": 0.75,
        "quecomemos.stream.phase": "done",
      });
      expect(second?.attributes["error.type"]).toBeUndefined();
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes["quecomemos.attempt"]).toBe(2);
    });

    it("doubles the backoff per retry, capped at the max", async () => {
      const { client, requests } = setUp([overloaded, overloaded, ok], {});

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      expect(requests).toHaveLength(2);
      // The second backoff is 2 s, so 1.5 s with jitter.
      await vi.advanceTimersByTimeAsync(1499);
      expect(requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      await call;

      expect(requests).toHaveLength(3);
    });

    it.each([
      [500, "api_error"],
      [502, "api_error"],
      [503, "api_error"],
    ])("retries a %i", async (status, type) => {
      const { client, requests } = setUp([() => errorResponse(status, type), ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[0]).toEqual({ type: "output", value: VALID_OUTPUT });
    });

    it.each([
      [408, "timeout_error"],
      [409, "conflict_error"],
    ])("retries a transient %i like a 5xx", async (status, type) => {
      const { client, requests } = setUp([() => errorResponse(status, type), ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[0]).toEqual({ type: "output", value: VALID_OUTPUT });
    });

    it("ends a 408 that never clears as server_error after every attempt", async () => {
      const timedOut = () => errorResponse(408, "timeout_error");
      const { client, requests } = setUp([timedOut, timedOut, timedOut, timedOut, timedOut]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({ kind: "server_error", attempts: requests.length });
      expect(requests.length).toBeGreaterThan(1);
    });

    it("makes one attempt on a 413, as rejected_request", async () => {
      const tooLarge = () => errorResponse(413, "request_too_large");
      const { client, requests } = setUp([tooLarge, ok]);

      const { error } = await start(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      expect(error).toMatchObject({ kind: "rejected_request", attempts: 1 });
    });

    it("retries a connection error", async () => {
      const { client, requests } = setUp([() => Promise.reject(new TypeError("fetch failed")), ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[0]).toEqual({ type: "output", value: VALID_OUTPUT });
    });

    it("retries a stream cut before the output, and sums the usage of both attempts", async () => {
      const cut = () => sseResponse(cutStreamBody({ usage: { input: 40 } }, 1));
      const { client, requests } = setUp([cut, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[1]).toEqual({
        type: "done",
        stopReason: "end_turn",
        usage: {
          inputTokens: 140,
          outputTokens: 701,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
    });

    it.each([
      [529, "overloaded_error", "overloaded"],
      [429, "rate_limit_error", "rate_limited"],
      [500, "api_error", "server_error"],
    ])(
      "gives up after max attempts of %i, with attempts = N and N attempt spans",
      async (status, type, kind) => {
        const failing = () => errorResponse(status, type);
        const { client, requests, spans } = setUp([failing, failing, failing]);

        const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
        await vi.advanceTimersByTimeAsync(750 + 1500);
        const { error } = await call;

        expect(requests).toHaveLength(3);
        expect(error).toBeInstanceOf(AiClientError);
        expect(error).toMatchObject({ kind, attempts: 3 });
        const attempts = attemptSpans(await spans());
        expect(attempts.map((span) => span.attributes["quecomemos.attempt"])).toEqual([1, 2, 3]);
        expect(attempts.map((span) => span.attributes["error.type"])).toEqual([type, type, type]);
        const chat = (await spans()).find((span) => span.name.startsWith("chat "));
        expect(chat?.status).toEqual({
          code: SpanStatusCode.ERROR,
          message: `AI Client call failed: ${kind}`,
        });
      },
    );

    it("honours a 429's retry-after instead of the backoff", async () => {
      const limited = () => errorResponse(429, "rate_limit_error", { "retry-after": "5" });
      const { client, requests, spans } = setUp([limited, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(4999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[0]).toEqual({ type: "output", value: VALID_OUTPUT });
      const [, second] = attemptSpans(await spans());
      expect(second?.attributes["quecomemos.retry.delay"]).toBe(5);
    });

    it("reads retry-after as an HTTP date against the injected clock", async () => {
      // The fake fetch moves the clock 2 s per response: the 429 arrives at 00:00:02.
      const limited = () =>
        errorResponse(429, "rate_limit_error", { "retry-after": "Thu, 01 Jan 2026 00:00:08 GMT" });
      const { client, requests } = setUp([limited, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(5999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await call;

      expect(requests).toHaveLength(2);
    });

    it.each([
      [429, "rate_limit_error"],
      [529, "overloaded_error"],
    ])(
      "gives up at once with rate_limited when a %i's retry-after is above the cap",
      async (status, type) => {
        const limited = () => errorResponse(status, type, { "retry-after": "11" });
        const { client, requests, collectMetrics } = setUp([limited, ok]);

        const { error } = await start(client.proposeRecipes(INPUT, { signal: signal() }));

        expect(requests).toHaveLength(1);
        expect(error).toMatchObject({ kind: "rate_limited", attempts: 1 });
        expect(points(await collectMetrics(), "quecomemos.gen_ai.retries")).toEqual([]);
      },
    );

    it.each([
      [400, "invalid_request_error"],
      [401, "authentication_error"],
      [403, "permission_error"],
      [404, "not_found_error"],
    ])(
      "makes one attempt on a %i, and logs only the request id and error type",
      async (status, type) => {
        const rejected = () =>
          errorResponse(status, type, {}, `Bad prompt: ${INPUT.ingredientList}, Gluten`);
        const { client, requests, logLines, spans } = setUp([rejected, ok]);

        const { error } = await start(client.proposeRecipes(INPUT, { signal: signal() }));

        expect(requests).toHaveLength(1);
        expect(error).toMatchObject({ kind: "rejected_request", attempts: 1 });
        const errors = logLines.filter((line) => line.level === "error");
        expect(errors).toHaveLength(1);
        const { level, time, pid, hostname, msg, ...fields } = errors[0] ?? {};
        expect({ level, msg }).toEqual({ level: "error", msg: "Anthropic rejected the request" });
        expect([time, pid, hostname].every((value) => value !== undefined)).toBe(true);
        expect(fields).toEqual({ anthropicRequestId: "req_test_err", errorType: type });
        const [attempt] = attemptSpans(await spans());
        expect(attempt?.attributes).toMatchObject({
          "http.response.status_code": status,
          "error.type": type,
        });
      },
    );

    it("counts attempt errors by error.type and the retries", async () => {
      const { client, collectMetrics } = setUp([
        overloaded,
        () => errorResponse(500, "api_error"),
        ok,
      ]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750 + 1500);
      await call;

      const metrics = await collectMetrics();
      const errors = points(metrics, "quecomemos.gen_ai.attempt.errors").map((point) => [
        point.attributes,
        point.value,
      ]);
      expect(errors).toEqual(
        expect.arrayContaining([
          [{ ...SHARED_ATTRIBUTES, "error.type": "overloaded_error" }, 1],
          [{ ...SHARED_ATTRIBUTES, "error.type": "api_error" }, 1],
        ]),
      );
      expect(errors).toHaveLength(2);
      const [retries] = points(metrics, "quecomemos.gen_ai.retries");
      expect(retries?.attributes).toEqual(SHARED_ATTRIBUTES);
      expect(retries?.value).toBe(2);
    });

    it("counts tokens and cost per attempt, failed attempts included", async () => {
      const cut = () => sseResponse(cutStreamBody({ usage: { input: 40 } }, 1));
      const { client, collectMetrics } = setUp([cut, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      await call;

      const metrics = await collectMetrics();
      expect(points(metrics, "gen_ai.client.inference.usage.input_tokens")[0]?.value).toBe(140);
      expect(points(metrics, "gen_ai.client.inference.usage.output_tokens")[0]?.value).toBe(701);
      // (140 × 2 + 701 × 10) / 1e6
      expect(points(metrics, "quecomemos.gen_ai.cost")[0]?.value).toBeCloseTo(0.00729, 10);
    });

    it("carries the usage summed over every failed attempt", async () => {
      const cut = () => sseResponse(cutStreamBody({ usage: { input: 40, cacheRead: 5 } }, 1));
      const { client } = setUp([cut, cut, cut]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750 + 1500);
      const { error } = await call;

      expect(error).toMatchObject({
        kind: "stream_interrupted",
        attempts: 3,
        usage: {
          inputTokens: 120,
          outputTokens: 3,
          cacheReadInputTokens: 15,
          cacheCreationInputTokens: 0,
        },
      });
    });
  });

  describe("the timers (row 4)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function settle(stream: AiStream, advanceMs: number) {
      const call = collect(stream).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(advanceMs);
      return call;
    }

    it("ends as timeout when no byte arrives within the first-byte timeout, not retried", async () => {
      const { client, requests, spans } = setUp([hangingResponse, hangingResponse]);

      const failure = await settle(client.proposeRecipes(INPUT, { signal: signal() }), 60_000);

      expect(failure).toMatchObject({ kind: "timeout", attempts: 1 });
      expect(requests).toHaveLength(1);
      const attempt = (await spans()).find((span) => span.name === "claude.attempt");
      expect(attempt?.attributes).toMatchObject({
        "error.type": "timeout",
        "quecomemos.stream.phase": "request",
      });
      expect(attempt?.status).toEqual({
        code: SpanStatusCode.ERROR,
        message: "attempt failed: timeout",
      });
    });

    it("does not time out a slow first byte inside the timeout", async () => {
      const { client } = setUp([
        ({ signal: requestSignal }) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve(sseResponse(messageStreamBody({ text: JSON.stringify(VALID_OUTPUT) })));
            }, 59_000);
            requestSignal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("The operation was aborted.", "AbortError"));
            });
          }),
      ]);

      const events = await settle(client.proposeRecipes(INPUT, { signal: signal() }), 59_000);

      expect(events).toMatchObject([{ type: "output" }, { type: "done" }]);
    });

    it("ends as stalled when upstream events stop, not retried", async () => {
      const started = cutStreamBody({ usage: { input: 30 } }, 1);
      const { client, requests, spans } = setUp([
        stallingResponse(started),
        stallingResponse(started),
      ]);

      const failure = await settle(client.proposeRecipes(INPUT, { signal: signal() }), 30_000);

      expect(failure).toMatchObject({
        kind: "stalled",
        attempts: 1,
        usage: { inputTokens: 30, outputTokens: 1 },
      });
      expect(requests).toHaveLength(1);
      const attempt = (await spans()).find((span) => span.name === "claude.attempt");
      expect(attempt?.attributes).toMatchObject({
        "http.response.status_code": 200,
        "error.type": "stalled",
        "quecomemos.stream.phase": "streaming",
      });
      expect(attempt?.status.code).toBe(SpanStatusCode.ERROR);
    });
  });

  describe("a caller abort", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("during the backoff ends as aborted with the usage so far, off the duration histogram", async () => {
      const cut = () => sseResponse(cutStreamBody({ usage: { input: 40 } }, 1));
      const { client, requests, spans, collectMetrics } = setUp([cut, cut]);
      const controller = new AbortController();

      const call = collect(client.proposeRecipes(INPUT, { signal: controller.signal })).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      const failure = await call;

      expect(requests).toHaveLength(1);
      expect(failure).toMatchObject({
        kind: "aborted",
        attempts: 1,
        usage: { inputTokens: 40, outputTokens: 1 },
      });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.UNSET);
      expect(chat?.attributes["quecomemos.cancel.reason"]).toBe("client_disconnect");
      const metrics = await collectMetrics();
      expect(points(metrics, "gen_ai.client.inference.duration")).toEqual([]);
      // The retry never ran.
      expect(points(metrics, "quecomemos.gen_ai.retries")).toEqual([]);
      const [cancellation] = points(metrics, "quecomemos.gen_ai.cancellations");
      expect(cancellation?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "quecomemos.cancel.reason": "client_disconnect",
      });
      expect(cancellation?.value).toBe(1);
    });

    it("mid-stream ends as aborted, not retried, with the attempt span unset", async () => {
      const started = cutStreamBody({ usage: { input: 30 } }, 1);
      const { client, requests, spans, collectMetrics } = setUp([
        stallingResponse(started),
        stallingResponse(started),
      ]);
      const controller = new AbortController();

      const call = collect(client.proposeRecipes(INPUT, { signal: controller.signal })).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const failure = await call;

      expect(requests).toHaveLength(1);
      expect(failure).toMatchObject({ kind: "aborted", usage: { inputTokens: 30 } });
      const attempt = (await spans()).find((span) => span.name === "claude.attempt");
      expect(attempt?.status.code).toBe(SpanStatusCode.UNSET);
      expect(attempt?.attributes).toMatchObject({
        "quecomemos.cancel.reason": "client_disconnect",
        "gen_ai.response.finish_reasons": ["error"],
      });
      expect(points(await collectMetrics(), "quecomemos.gen_ai.attempt.errors")).toEqual([]);
      // The aborted attempt's usage is still counted.
      expect(
        points(await collectMetrics(), "gen_ai.client.inference.usage.input_tokens")[0]?.value,
      ).toBe(30);
    });
  });
});
