// The adapter seam (ADR 0006): the real adapter and the real SDK, fed canned
// SSE through the SDK's `fetch` option. Nothing here reaches the network.
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { DataPoint, Histogram, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import {
  createFakeAnthropicFetch,
  errorResponse,
  messageStreamBody,
  sseResponse,
  type CannedMessage,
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
function setUp(responses: (() => Response)[], env: Record<string, string> = {}) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const metrics = createTestMetrics();
  let now = Date.parse("2026-01-01T00:00:00Z");
  // Each response takes 2 s to arrive.
  const anthropic = createFakeAnthropicFetch(responses, { beforeRespond: () => (now += 2000) });

  const client = createAnthropicAiClient("sk-test", {
    config: loadConfig(env),
    clock: { now: () => new Date(now) },
    random: () => 0.5,
    tracerProvider,
    meterProvider: metrics.meterProvider,
    logger: createLogger({ destination: { write: () => {} } }),
    fetch: anthropic.fetch,
  });

  return {
    client,
    requests: anthropic.requests,
    collectMetrics: () => metrics.collect(),
    spans: async () => {
      await tracerProvider.forceFlush();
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

    it("marks a correction and a regeneration as repairs", async () => {
      const { client, spans } = setUp([success, success]);

      await collect(
        client.proposeRecipes({ ...INPUT, correction: "cards: Required" }, { signal: signal() }),
      );
      await collect(
        client.proposeRecipes({ ...INPUT, avoidAllergens: ["milk"] }, { signal: signal() }),
      );

      const repairs = (await spans())
        .filter((span) => span.name.startsWith("chat "))
        .map((span) => span.attributes["quecomemos.repair"]);
      expect(repairs).toEqual(["correction", "regeneration"]);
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

  describe("on an HTTP error (one attempt until the retry loop lands)", () => {
    it("throws an AiClientError of the mapped kind, with a fixed span description", async () => {
      const { client, spans } = setUp([() => errorResponse(529, "overloaded_error")]);

      const failure = await collect(client.proposeRecipes(INPUT, { signal: signal() })).catch(
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(AiClientError);
      expect(failure).toMatchObject({ kind: "overloaded", attempts: 1 });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.status).toEqual({
        code: SpanStatusCode.ERROR,
        message: "AI Client call failed: overloaded",
      });
    });
  });
});
