// POST /api/adaptations when the turn fails (rows 3, 4, 5 and 8, chat side):
// each AI Client failure maps to its closing event, and a cut after the first
// event closes the stream with no event at all.
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../../test/support/fake-ai-client";
import {
  chatAiClientFailure,
  chatCutAfterText,
  chatEmpty,
  chatFailsAfterText,
  chatMaxTokens,
  chatRefusal,
  type ChatScenario,
} from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { readSseEvents } from "../../../test/support/sse";
import { createApp } from "../app";

async function turn(scenario: ChatScenario, scripts: readonly Script[] = scenario.scripts) {
  const ai = createFakeAiClient(scripts);
  const app = createApp(testDeps({ aiClientFactory: () => ai }));
  const res = await app.request("/api/adaptations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      card: scenario.card,
      allergies: scenario.allergies,
      window: scenario.window,
      message: scenario.message,
    }),
  });
  expect(res.status).toBe(200);
  return { ai, events: readSseEvents(await res.text()) };
}

describe("POST /api/adaptations, AI Client failures before any event (rows 3 and 4)", () => {
  it.each([
    ["rate_limited", "overloaded"],
    ["overloaded", "overloaded"],
    ["server_error", "overloaded"],
    ["rejected_request", "overloaded"],
    ["stream_interrupted", "overloaded"],
    ["timeout", "timeout"],
    ["stalled", "timeout"],
  ] as const)("maps %s to error %s", async (failure, kind) => {
    const { events } = await turn(chatAiClientFailure(failure));

    expect(events).toEqual([{ event: "error", data: { kind } }]);
  });

  it("closes with no event when the AI Client reports an abort", async () => {
    const { events } = await turn(chatAiClientFailure("aborted"));

    expect(events).toEqual([]);
  });
});

describe("POST /api/adaptations, failures after the first event (rows 4 and 5)", () => {
  it("streams the deltas of a cut reply, then closes with no done and no error", async () => {
    const { events } = await turn(chatCutAfterText);

    expect(events).toEqual([{ event: "text", data: { delta: "Sí, pue" } }]);
  });

  it("still sends error timeout for a stall after some text", async () => {
    const { events } = await turn(chatFailsAfterText("stalled"));

    expect(events).toEqual([
      { event: "text", data: { delta: "Sí, pue" } },
      { event: "error", data: { kind: "timeout" } },
    ]);
  });

  it("still sends error overloaded for a server error after some text", async () => {
    const { events } = await turn(chatFailsAfterText("server_error"));

    expect(events).toEqual([
      { event: "text", data: { delta: "Sí, pue" } },
      { event: "error", data: { kind: "overloaded" } },
    ]);
  });
});

describe("POST /api/adaptations, refusal or empty reply (row 8)", () => {
  it("sends the refusal's text, then error refusal, with one AI call", async () => {
    const { ai, events } = await turn(chatRefusal);

    expect(events).toEqual([
      { event: "text", data: { delta: "No puedo " } },
      { event: "error", data: { kind: "refusal" } },
    ]);
    expect(ai.calls).toHaveLength(1);
  });

  it("sends error refusal for an empty reply, with one AI call", async () => {
    const { ai, events } = await turn(chatEmpty);

    expect(events).toEqual([{ event: "error", data: { kind: "refusal" } }]);
    expect(ai.calls).toHaveLength(1);
  });

  it("ends a card cut off at max_tokens in not_applied invalid_output, with no correction call", async () => {
    const { ai, events } = await turn(chatMaxTokens);

    expect(events).toEqual([
      { event: "text", data: { delta: "La paso a 4 raciones." } },
      { event: "card_pending", data: {} },
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
    ]);
    expect(ai.calls).toHaveLength(1);
  });
});
