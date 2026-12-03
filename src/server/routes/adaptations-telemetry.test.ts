// Row 13, chat side, no health data in telemetry (ADR 0003): the real adapter
// over a fake `fetch`, behind `aiClientFactory`, at the route seam. Every
// exported span, metric and log line is searched for the Person's Allergy
// Profile, message and card.
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import {
  createFakeAnthropicFetch,
  cutStreamBody,
  errorResponse,
  messageStreamBody,
  sseResponse,
  type CannedResponse,
} from "../../../test/support/anthropic-sse";
import { createTestMetrics } from "../../../test/support/metrics";
import { testDeps } from "../../../test/support/server-deps";
import { readSseEvents } from "../../../test/support/sse";
import { PROFILE_ENTRY_LABELS, type ProfileEntryId } from "../../shared/allergens";
import type { ShownRecipeCard } from "../../shared/recipes";
import { createAnthropicAiClient } from "../ai/anthropic-client";
import { createApp } from "../app";
import { loadConfig } from "../config";
import { createLogger } from "../logger";

// Strings that can only reach telemetry from the request.
const ALLERGIES: ProfileEntryId[] = ["lupin", "mustard"];
const MESSAGE = "hazla con tupinambo para la cena de mi hermana";
const CARD: ShownRecipeCard = {
  name: "Crema de chirivía asada",
  minutes: 40,
  servings: 2,
  ingredients: [
    { name: "chirivías", quantity: "500 g", allergens: [], have: true },
    { name: "puerro", quantity: "1 unidad", allergens: [], have: false },
  ],
  steps: ["Asa las chirivías con el puerro.", "Tritúralo todo con caldo caliente."],
  allergens: [],
};
const SECRETS = [
  MESSAGE,
  "tupinambo",
  "hermana",
  CARD.name,
  "chirivía",
  "puerro",
  ...ALLERGIES,
  ...ALLERGIES.map((id) => PROFILE_ENTRY_LABELS[id]),
];
/** The model's reply, which echoes the request: it must not be exported either. */
const REPLY = "Te la hago con tupinambo en lugar de chirivía.";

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
    send: async () => {
      const res = await app.request("/api/adaptations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          card: CARD,
          allergies: ALLERGIES,
          window: [
            { role: "person", text: "¿Lleva tupinambo?" },
            { role: "assistant", text: "No, lleva chirivía." },
          ],
          message: MESSAGE,
        }),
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
      return { spans, metrics: JSON.stringify(await metrics.collect()), logs: logLines };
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

const textReply: CannedResponse = () =>
  sseResponse(messageStreamBody({ text: [REPLY], usage: { input: 900, output: 30 } }));

const cardReply: CannedResponse = () =>
  sseResponse(
    messageStreamBody({
      text: [REPLY],
      content: [
        {
          type: "tool_use",
          name: "update_recipe",
          partialJson: [
            JSON.stringify({ ...CARD, allergens: undefined, name: "Crema de tupinambo" }),
          ],
        },
      ],
      stopReason: "tool_use",
      usage: { input: 900, output: 300 },
    }),
  );

describe("POST /api/adaptations keeps health data out of telemetry (row 13)", () => {
  it("on a text-only reply", async () => {
    const { send, requests, telemetry } = setUp([textReply]);

    const events = await send();

    expect(events.at(-1)).toEqual({ event: "done", data: {} });
    // The data did reach the model: the absence below is not for want of it.
    const sent = JSON.stringify(requests[0]?.body);
    for (const secret of [MESSAGE, CARD.name, PROFILE_ENTRY_LABELS.lupin]) {
      expect(sent).toContain(secret);
    }
    const exported = await telemetry();
    expect(exported.spans.some((span) => span.includes('"claude.attempt"'))).toBe(true);
    expect(exported.logs.length).toBeGreaterThan(0);
    expectNoHealthData(exported);
  });

  it("on a reply with a card", async () => {
    const { send, telemetry } = setUp([cardReply, cardReply]);

    const events = await send();

    expect(events.map((event) => event.event)).toContain("card_pending");
    expectNoHealthData(await telemetry());
  });

  it("on a retried 529", async () => {
    const { send, requests, telemetry } = setUp([
      () => errorResponse(529, "overloaded_error"),
      textReply,
    ]);

    const events = await send();

    expect(requests).toHaveLength(2);
    expect(events.at(-1)).toEqual({ event: "done", data: {} });
    expectNoHealthData(await telemetry());
  });

  it("on a rejected request whose error message echoes the prompt", async () => {
    const { send, telemetry } = setUp([
      () => errorResponse(400, "invalid_request_error", {}, `Invalid: ${MESSAGE}, ${CARD.name}`),
    ]);

    const events = await send();

    expect(events).toEqual([{ event: "error", data: { kind: "overloaded" } }]);
    const exported = await telemetry();
    expect(exported.logs.some((line) => line.includes("Anthropic rejected the request"))).toBe(
      true,
    );
    expectNoHealthData(exported);
  });

  it("on a stream cut after the first text", async () => {
    const { send, telemetry } = setUp([
      () => sseResponse(cutStreamBody({ text: [REPLY, " Y más."] }, 3)),
    ]);

    const events = await send();

    expect(events).toEqual([{ event: "text", data: { delta: REPLY } }]);
    expectNoHealthData(await telemetry());
  });
});
