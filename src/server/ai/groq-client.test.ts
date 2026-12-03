// The adapter seam (ADR 0006): the real Groq adapter fed canned chat
// completions through its `fetch` option. Nothing here reaches the network.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hangingResponse, stallingResponse } from "../../../test/support/anthropic-sse";
import { collect, points, setUpGroqAdapter, signal } from "../../../test/support/groq-adapter";
import {
  cannedCompletion,
  completionBody,
  groqErrorResponse,
  jsonResponse,
  type CannedGroqError,
} from "../../../test/support/groq-sse";
import { AiClientError, type AiStream, type ProposeRecipesInput } from "../ai-client";
import { system } from "./prompts/recipes";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";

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

const setUp = setUpGroqAdapter;

const SHARED_ATTRIBUTES = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "groq",
  "gen_ai.request.model": "openai/gpt-oss-120b",
};

describe("the Groq AI Client: proposeRecipes", () => {
  describe("on success", () => {
    const success = cannedCompletion({
      content: JSON.stringify(VALID_OUTPUT),
      reasoning: "The person has potatoes and eggs.",
      usage: { prompt: 1000, cached: 400, completion: 500, reasoning: 120 },
      id: "chatcmpl_ok",
    });

    it("yields the parsed output, then done with cached tokens counted once", async () => {
      const { client } = setUp([success]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "output", value: VALID_OUTPUT },
        {
          type: "done",
          stopReason: "end_turn",
          usage: {
            inputTokens: 600,
            outputTokens: 500,
            cacheReadInputTokens: 400,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
    });

    it("posts one non-streamed strict json_schema request with a Bearer key, and nothing else", async () => {
      const { client, requests } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(request?.headers.get("authorization")).toBe("Bearer gsk-test");
      expect(request?.headers.get("content-type")).toBe("application/json");
      expect(request?.body).toEqual({
        model: "openai/gpt-oss-120b",
        stream: false,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content:
              "<allergy_profile>\nGluten\n</allergy_profile>\n\n<ingredient_list>\npatatas, huevos\n</ingredient_list>",
          },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "recipe_cards", schema: RECIPES_OUTPUT_SCHEMA, strict: true },
        },
        max_completion_tokens: 6000,
        reasoning_effort: "low",
      });
    });

    it("reads the usage from x_groq.usage when the body has no top-level usage", async () => {
      const { client } = setUp([
        cannedCompletion({
          content: JSON.stringify(VALID_OUTPUT),
          usage: { prompt: 300, cached: 100, completion: 50 },
          usageIn: "x_groq",
        }),
      ]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events[1]).toMatchObject({
        usage: { inputTokens: 200, cacheReadInputTokens: 100, outputTokens: 50 },
      });
    });

    it("records one non-streamed chat CLIENT span on groq with one groq.attempt child", async () => {
      const { client, spans } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      const finished = await spans();
      expect(finished.map((span) => span.name).sort()).toEqual([
        "chat openai/gpt-oss-120b",
        "groq.attempt",
      ]);
      const chat = finished.find((span) => span.name === "chat openai/gpt-oss-120b");
      const attempt = finished.find((span) => span.name === "groq.attempt");
      expect(chat?.kind).toBe(SpanKind.CLIENT);
      expect(attempt?.parentSpanContext?.spanId).toBe(chat?.spanContext().spanId);
      // (600 × 0.33 + 400 × 0.165 + 500 × 0.71) / 1e6, at the catalog's gpt-oss-120b prices.
      const cost = expect.closeTo(0.000619, 10) as unknown;
      expect(chat?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "gen_ai.request.max_tokens": 6000,
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.request.stream": false,
        "gen_ai.output.type": "json",
        "gen_ai.prompt.name": "recipes",
        "gen_ai.prompt.version": "recipes@1",
        "quecomemos.repair": "initial",
        "gen_ai.response.id": "chatcmpl_ok",
        "gen_ai.response.model": "openai/gpt-oss-120b",
        "gen_ai.response.finish_reasons": ["end_turn"],
        // The prompt tokens as Groq reported them: cached ones counted once.
        "gen_ai.usage.input_tokens": 1000,
        "gen_ai.usage.output_tokens": 500,
        "gen_ai.usage.cache_read.input_tokens": 400,
        "gen_ai.usage.cache_write.input_tokens": 0,
        "quecomemos.attempt": 1,
        "quecomemos.cost.estimated": cost,
      });
      expect(attempt?.attributes).toEqual({
        "quecomemos.attempt": 1,
        "gen_ai.prompt.name": "recipes",
        "gen_ai.prompt.version": "recipes@1",
        "quecomemos.repair": "initial",
        "quecomemos.retry.delay": 0,
        "http.response.status_code": 200,
        "quecomemos.stream.phase": "done",
        "quecomemos.cost.estimated": cost,
      });
    });

    it("counts tokens and cost under gen_ai.provider.name groq", async () => {
      const { client, collectMetrics } = setUp([success]);

      await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      const metrics = await collectMetrics();
      const [input] = points(metrics, "gen_ai.client.inference.usage.input_tokens");
      expect(input?.attributes).toEqual(SHARED_ATTRIBUTES);
      expect(input?.value).toBe(1000);
      expect(points(metrics, "quecomemos.gen_ai.cost")[0]?.value).toBeCloseTo(0.000619, 10);
      expect(points(metrics, "gen_ai.client.inference.time_to_first_chunk")).toEqual([]);
    });

    it("maps reasoning effort above high to high", async () => {
      const { requests } = await proposeWithEffort("max");

      expect(requests[0]?.body.reasoning_effort).toBe("high");
    });
  });

  describe("on output the use case must reject", () => {
    it("passes non-JSON content up raw, without throwing", async () => {
      const { client } = setUp([cannedCompletion({ content: "Lo siento." })]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output", value: "Lo siento." },
        { type: "done", stopReason: "end_turn" },
      ]);
    });

    it("passes a truncated answer up with max_tokens as its stop reason", async () => {
      const { client } = setUp([
        cannedCompletion({ content: '{"cards":[{"name":"Tort', finishReason: "length" }),
      ]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output", value: '{"cards":[{"name":"Tort' },
        { type: "done", stopReason: "max_tokens" },
      ]);
    });

    it("passes a null output up when the content is null or empty", async () => {
      const { client } = setUp([cannedCompletion({ content: null }), cannedCompletion({})]);

      const first = await collect(client.proposeRecipes(INPUT, { signal: signal() }));
      const second = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect([first[0], second[0]]).toEqual([
        { type: "output", value: null },
        { type: "output", value: null },
      ]);
    });

    it("never passes the reasoning up as output", async () => {
      const { client } = setUp([
        cannedCompletion({ content: "", reasoning: JSON.stringify(VALID_OUTPUT) }),
      ]);

      const events = await collect(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(events[0]).toEqual({ type: "output", value: null });
    });
  });

  describe("the retry loop", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const ok = cannedCompletion({
      content: JSON.stringify(VALID_OUTPUT),
      usage: { prompt: 100, completion: 700 },
    });
    const failing = (status: number, error: CannedGroqError) => () =>
      groqErrorResponse(status, error);

    /** Starts a call and settles it with its events or its error, never rejecting. */
    function start(stream: AiStream) {
      return collect(stream).then(
        (events) => ({ events, error: undefined }),
        (error: unknown) => ({ events: undefined, error }),
      );
    }

    function attemptSpans(finished: Awaited<ReturnType<ReturnType<typeof setUp>["spans"]>>) {
      return finished
        .filter((span) => span.name === "groq.attempt")
        .sort(
          (a, b) =>
            Number(a.attributes["quecomemos.attempt"]) - Number(b.attributes["quecomemos.attempt"]),
        );
    }

    it.each([
      [429, "rate_limit_exceeded", "rate_limited"],
      [498, "capacity_exceeded", "overloaded"],
      [503, "service_unavailable", "overloaded"],
      [500, "internal_server_error", "server_error"],
      [502, "bad_gateway", "server_error"],
      [408, "timeout", "server_error"],
      [409, "conflict", "server_error"],
    ])(
      "retries a %i after the jittered backoff, and gives up after every attempt as its kind",
      async (status, type, kind) => {
        const { client, requests, spans } = setUp([
          failing(status, { type }),
          failing(status, { type }),
          failing(status, { type }),
        ]);

        const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
        // Base 1 s; jitter keeps 50–100 % of it, so random 0.5 waits 750 ms.
        await vi.advanceTimersByTimeAsync(749);
        expect(requests).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1 + 1500);
        const { error } = await call;

        expect(requests).toHaveLength(3);
        expect(error).toBeInstanceOf(AiClientError);
        expect(error).toMatchObject({ kind, attempts: 3 });
        const attempts = attemptSpans(await spans());
        expect(attempts.map((span) => span.attributes["error.type"])).toEqual([type, type, type]);
        expect(attempts[0]?.attributes["http.response.status_code"]).toBe(status);
      },
    );

    it("retries invisibly to the caller, and sums the attempts' usage", async () => {
      const { client, requests } = setUp([failing(503, { type: "service_unavailable" }), ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events).toMatchObject([
        { type: "output", value: VALID_OUTPUT },
        { type: "done", usage: { inputTokens: 100, outputTokens: 700 } },
      ]);
    });

    it("honours a 429's retry-after in seconds instead of the backoff", async () => {
      const limited = failing(429, { type: "tokens", headers: { "retry-after": "5" } });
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

    it("gives up at once with rate_limited when retry-after is above the cap", async () => {
      const limited = failing(429, { type: "tokens", headers: { "retry-after": "11" } });
      const { client, requests } = setUp([limited, ok]);

      const { error } = await start(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      expect(error).toMatchObject({ kind: "rate_limited", attempts: 1 });
    });

    it.each([400, 401, 403, 404, 413, 422, 424])(
      "makes one attempt on a %i, as rejected_request",
      async (status) => {
        const { client, requests, spans } = setUp([
          failing(status, { type: "invalid_request_error" }),
          ok,
        ]);

        const { error } = await start(client.proposeRecipes(INPUT, { signal: signal() }));

        expect(requests).toHaveLength(1);
        expect(error).toMatchObject({ kind: "rejected_request", attempts: 1 });
        const [attempt] = attemptSpans(await spans());
        expect(attempt?.status.code).toBe(SpanStatusCode.ERROR);
      },
    );

    it("logs a rejected request's id, error type and code only, never its message or generation", async () => {
      const rejected = failing(400, {
        type: "invalid_request_error",
        code: "json_validate_failed",
        message: `Bad prompt: ${INPUT.ingredientList}, Gluten`,
        failedGeneration: '{"cards":[{"name":"Tortilla de patatas"',
      });
      const { client, logLines } = setUp([rejected]);

      await start(client.proposeRecipes(INPUT, { signal: signal() }));

      const errors = logLines.filter((line) => line.level === "error");
      expect(errors).toHaveLength(1);
      const { level, time, pid, hostname, msg, ...fields } = errors[0] ?? {};
      expect({ level, msg }).toEqual({ level: "error", msg: "Groq rejected the request" });
      expect([time, pid, hostname].every((value) => value !== undefined)).toBe(true);
      expect(fields).toEqual({
        groqRequestId: "req_groq_err",
        errorType: "invalid_request_error",
        errorCode: "json_validate_failed",
      });
    });

    it("logs a null code when the rejection has none", async () => {
      const { client, logLines } = setUp([failing(401, { type: "invalid_api_key" })]);

      await start(client.proposeRecipes(INPUT, { signal: signal() }));

      expect(logLines.find((line) => line.level === "error")).toMatchObject({
        groqRequestId: "req_groq_err",
        errorType: "invalid_api_key",
        errorCode: null,
      });
    });

    it("retries a connection error as stream_interrupted", async () => {
      const { client, requests } = setUp([() => Promise.reject(new TypeError("fetch failed")), ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750);
      const { events } = await call;

      expect(requests).toHaveLength(2);
      expect(events?.[0]).toEqual({ type: "output", value: VALID_OUTPUT });
    });

    it.each([
      ["a body that isn't JSON", () => jsonResponse('{"choices": [')],
      ["a body with no choices", () => jsonResponse({ id: "x" })],
      [
        "an unknown finish reason",
        () =>
          jsonResponse({
            ...completionBody({}),
            choices: [{ index: 0, message: { content: "{}" }, finish_reason: "weird" }],
          }),
      ],
    ])("retries %s as stream_interrupted, then gives up as it", async (_name, malformed) => {
      const { client, requests } = setUp([malformed, malformed, malformed]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(750 + 1500);
      const { error } = await call;

      expect(requests).toHaveLength(3);
      expect(error).toMatchObject({ kind: "stream_interrupted", attempts: 3 });
    });

    it("ends as timeout when no response arrives within nonStreamTimeoutMs, without retrying", async () => {
      const { client, requests, spans } = setUp([hangingResponse, ok]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(59_999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await call;

      expect(requests).toHaveLength(1);
      expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
      const [attempt] = attemptSpans(await spans());
      expect(attempt?.attributes).toMatchObject({
        "error.type": "timeout",
        "quecomemos.stream.phase": "request",
      });
    });

    it("bounds the body read too: headers that arrive then a silent body end as timeout", async () => {
      const { client } = setUp([stallingResponse('{"choices":')]);

      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({ kind: "timeout", attempts: 1 });
    });

    it.each([
      ["no response", hangingResponse],
      ["headers then a silent body", stallingResponse('{"choices":')],
    ])(
      "takes the bound from nonStreamTimeoutMs, not the first-byte timer: %s",
      async (_case, response) => {
        const { client } = setUp([response], {}, (config) => ({
          ...config,
          ai: { ...config.ai, retry: { ...config.ai.retry, nonStreamTimeoutMs: 5000 } },
        }));

        const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
        let settled = false;
        void call.then(() => (settled = true));
        await vi.advanceTimersByTimeAsync(4999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect((await call).error).toMatchObject({ kind: "timeout", attempts: 1 });
      },
    );

    it("runs no stall timer on a non-streamed call", async () => {
      const { client } = setUp([hangingResponse]);
      // 30 s of stall timer would not end a non-streamed call: only the 60 s bound does.
      const call = start(client.proposeRecipes(INPUT, { signal: signal() }));
      await vi.advanceTimersByTimeAsync(30_001);
      let settled = false;
      void call.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await call).error).toMatchObject({ kind: "timeout" });
    });

    it("ends as aborted when the caller aborts mid-request, before the timer", async () => {
      const { client, requests, spans } = setUp([hangingResponse, ok]);
      const controller = new AbortController();

      const call = start(client.proposeRecipes(INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(5000);
      controller.abort();
      const { error } = await call;

      expect(requests).toHaveLength(1);
      expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.status.code).toBe(SpanStatusCode.UNSET);
      expect(chat?.attributes["quecomemos.cancel.reason"]).toBe("client_disconnect");
    });
  });
});

async function proposeWithEffort(effort: "max") {
  const adapter = setUp([cannedCompletion({ content: "{}" })], {}, (config) => ({
    ...config,
    ai: { ...config.ai, recipesEffort: effort },
  }));
  await collect(adapter.client.proposeRecipes(INPUT, { signal: signal() }));
  return adapter;
}
