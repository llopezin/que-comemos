// Row 13, no health data in telemetry (ADR 0003): the real adapter over a fake
// `fetch`, behind `aiClientFactory`, at the route seam. Every exported span,
// metric and log line is searched for the Person's Ingredient List and
// Allergy Profile.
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
  type CannedResponse,
} from "../../../test/support/anthropic-sse";
import { createTestMetrics } from "../../../test/support/metrics";
import { cards } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { readSseEvents } from "../../../test/support/sse";
import { PROFILE_ENTRY_LABELS, type ProfileEntryId } from "../../shared/allergens";
import type { ModelRecipeCard } from "../../shared/recipes";
import { createAnthropicAiClient } from "../ai/anthropic-client";
import { createApp } from "../app";
import { loadConfig } from "../config";
import { createLogger } from "../logger";

// Strings that can only reach telemetry from the request.
const INGREDIENTS = "boniato morado, quinoa roja, kale rizado";
const ALLERGIES: ProfileEntryId[] = ["lupin", "mustard"];
const SECRETS = [
  INGREDIENTS,
  "boniato",
  "quinoa",
  "kale",
  ...ALLERGIES,
  ...ALLERGIES.map((id) => PROFILE_ENTRY_LABELS[id]),
];

/** A card with a mustard line, which the Allergen Check discards for this profile. */
const withMustard: ModelRecipeCard = {
  ...cards.arrozConTomate,
  name: "Arroz con vinagreta",
  ingredients: [
    ...cards.arrozConTomate.ingredients,
    { name: "vinagreta de mostaza", quantity: "2 cucharadas", allergens: ["mustard"], have: false },
  ],
};

function message(modelCards: readonly ModelRecipeCard[]): CannedResponse {
  return () =>
    sseResponse(
      messageStreamBody({
        text: JSON.stringify({ cards: modelCards }),
        usage: { input: 120, cacheRead: 2000, output: 900 },
      }),
    );
}

function setUp(responses: CannedResponse[]) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const metrics = createTestMetrics();
  const logLines: string[] = [];
  const logger = createLogger({ destination: { write: (line: string) => logLines.push(line) } });
  const base = loadConfig({});
  // No backoff, so a retry needs no timers here; the adapter tests own the delays.
  const config = {
    ...base,
    ai: { ...base.ai, retry: { ...base.ai.retry, backoffBaseMs: 0, backoffMaxMs: 0 } },
  };
  const anthropic = createFakeAnthropicFetch(responses);
  const deps = testDeps({ config, tracerProvider, meterProvider: metrics.meterProvider, logger });
  const app = createApp({
    ...deps,
    aiClientFactory: () =>
      createAnthropicAiClient("sk-test", {
        config,
        clock: deps.clock,
        random: deps.random,
        tracerProvider,
        meterProvider: metrics.meterProvider,
        logger,
        fetch: anthropic.fetch,
      }),
  });

  return {
    requests: anthropic.requests,
    propose: async () => {
      const res = await app.request("/api/proposals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ingredients: INGREDIENTS, allergies: ALLERGIES }),
      });
      return readSseEvents(await res.text());
    },
    /** Every exported span, metric and log line, as text. */
    telemetry: async () => {
      await tracerProvider.forceFlush();
      const spans = exporter.getFinishedSpans().map((span) =>
        JSON.stringify({
          name: span.name,
          attributes: span.attributes,
          events: span.events,
          status: span.status,
          links: span.links,
        }),
      );
      return {
        spans,
        metrics: JSON.stringify(await metrics.collect()),
        logs: logLines,
      };
    },
  };
}

type Exported = Awaited<ReturnType<ReturnType<typeof setUp>["telemetry"]>>;

function expectNoHealthData(telemetry: Exported): void {
  const exported = [...telemetry.spans, telemetry.metrics, ...telemetry.logs];
  for (const secret of SECRETS) {
    const leaks = exported.filter((text) => text.toLowerCase().includes(secret.toLowerCase()));
    expect({ secret, leaks }).toEqual({ secret, leaks: [] });
  }
}

describe("POST /api/proposals keeps health data out of telemetry (row 13)", () => {
  it("on a success", async () => {
    const { propose, requests, telemetry } = setUp([message([cards.tortilla, cards.revuelto])]);

    const events = await propose();

    expect(events.map((event) => event.event)).toEqual(["result"]);
    // The data did reach the model: the absence below is not for want of it.
    expect(JSON.stringify(requests[0]?.body)).toContain(INGREDIENTS);
    const exported = await telemetry();
    expect(exported.spans.length).toBeGreaterThan(0);
    expect(exported.logs.length).toBeGreaterThan(0);
    expectNoHealthData(exported);
  });

  it("on a discarded card", async () => {
    const { propose, telemetry } = setUp([message([cards.tortilla, cards.revuelto, withMustard])]);

    const events = await propose();

    expect(events).toMatchObject([{ event: "result", data: { discarded: 1 } }]);
    expectNoHealthData(await telemetry());
  });

  it("on a retried 529", async () => {
    const { propose, requests, telemetry } = setUp([
      () => errorResponse(529, "overloaded_error"),
      message([cards.tortilla, cards.revuelto]),
    ]);

    const events = await propose();

    expect(requests).toHaveLength(2);
    expect(events.map((event) => event.event)).toEqual(["result"]);
    const exported = await telemetry();
    expect(exported.spans.filter((span) => span.includes('"claude.attempt"'))).toHaveLength(2);
    expectNoHealthData(exported);
  });

  it("on a rejected request whose error message echoes the prompt", async () => {
    const { propose, telemetry } = setUp([
      () => errorResponse(400, "invalid_request_error", {}, `Invalid: ${INGREDIENTS}, Altramuces`),
    ]);

    const events = await propose();

    expect(events).toEqual([{ event: "error", data: { kind: "overloaded" } }]);
    const exported = await telemetry();
    expect(exported.logs.some((line) => line.includes("Anthropic rejected the request"))).toBe(
      true,
    );
    expectNoHealthData(exported);
  });
});
