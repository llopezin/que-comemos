// The Adaptation Chat on Groq, end to end: the real AI Client router and the
// real Groq adapter over a fake `fetch`, at the `createApp(deps)` seam. The
// chat scenarios the fake AI Client drives elsewhere are replayed here as
// Groq chat-completion streams, so the card swap, the correction retry and
// the Allergen Check behave the same whichever provider answers.
import { describe, expect, it } from "vitest";
import type { Script } from "../../../test/support/fake-ai-client";
import {
  chunk,
  createFakeGroqFetch,
  errorChunk,
  finalChunk,
  groqSseResponse,
  streamBody,
  type CannedResponse,
  type GroqFinishReason,
} from "../../../test/support/groq-sse";
import { GROQ_ENV } from "../../../test/support/groq-adapter";
import {
  chatCard,
  chatInjection,
  chatInvalidThenValid,
  chatInvalidTwice,
  chatMaxTokens,
  chatTextOnly,
  tortillaPara4,
  unsafeCards,
  type ChatScenario,
} from "../../../test/support/scenarios";
import { captureLogs, testDeps } from "../../../test/support/server-deps";
import { readSseEvents } from "../../../test/support/sse";
import type { StopReason } from "../ai-client";
import { createAiClientFactory } from "../ai-client-factory";
import { createGroqAiClient } from "../ai/groq-client";
import { createApp } from "../app";
import { loadConfig } from "../config";

const FINISH_REASONS: Partial<Record<StopReason, GroqFinishReason>> = {
  end_turn: "stop",
  max_tokens: "length",
  tool_use: "tool_calls",
};

/** One scripted AI Client call as the Groq stream that would produce it. */
function asStream(script: Script): CannedResponse {
  const chunks: Record<string, unknown>[] = [];
  let finishReason: GroqFinishReason | undefined;
  for (const step of script) {
    if (step.type === "text") chunks.push(chunk({ content: step.delta }));
    else if (step.type === "output_started") {
      chunks.push(chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe" }] }));
    } else if (step.type === "output") {
      const json = typeof step.value === "string" ? step.value : JSON.stringify(step.value);
      // Two fragments, as Groq streams the arguments.
      const middle = Math.floor(json.length / 2);
      for (const part of [json.slice(0, middle), json.slice(middle)]) {
        chunks.push(chunk({ toolCalls: [{ index: 0, arguments: part }] }));
      }
    } else if (step.type === "done") {
      // The fake's plain `done()` is an `end_turn`; Groq ends a tool call with `tool_calls`.
      const hasTool = script.some((s) => s.type === "output_started");
      const stopReason = hasTool && step.stopReason === "end_turn" ? "tool_use" : step.stopReason;
      finishReason = FINISH_REASONS[stopReason];
      if (finishReason === undefined)
        throw new Error(`Groq has no finish reason for ${stopReason}`);
    } else {
      throw new Error(`No Groq stream for a ${step.type} step`);
    }
  }
  if (finishReason === undefined) throw new Error("A replayed script must end with done");
  chunks.push(finalChunk(finishReason, { prompt: 1400, cached: 1200, completion: 300 }));
  return () => groqSseResponse(streamBody(chunks));
}

function setUp(responses: CannedResponse[]) {
  const base = loadConfig({ ...GROQ_ENV, GROQ_API_KEY: "gsk-test" });
  // No backoff, so a retry needs no timers here; the adapter tests own the delays.
  const config = {
    ...base,
    ai: { ...base.ai, retry: { ...base.ai.retry, backoffBaseMs: 0, backoffMaxMs: 0 } },
  };
  const groq = createFakeGroqFetch(responses);
  const logs = captureLogs();
  const deps = testDeps({ config, logger: logs.logger });
  const app = createApp({
    ...deps,
    aiClientFactory: createAiClientFactory(config, {
      anthropic: () => {
        throw new Error("anthropic must not be built");
      },
      groq: (apiKey) =>
        createGroqAiClient(apiKey, {
          config,
          clock: deps.clock,
          random: deps.random,
          tracerProvider: deps.tracerProvider,
          meterProvider: deps.meterProvider,
          logger: logs.logger,
          fetch: groq.fetch,
        }),
    }),
  });

  return {
    requests: groq.requests,
    turn: async (scenario: Omit<ChatScenario, "scripts">) => {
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
      const body = await res.text();
      return { body, events: readSseEvents(body) };
    },
  };
}

/** The user message of the n-th request Groq received. */
function userMessage(requests: ReturnType<typeof setUp>["requests"], index: number): string {
  const messages = requests[index]?.body.messages as { role: string; content: string }[];
  return messages.find((message) => message.role === "user")?.content ?? "";
}

describe("POST /api/adaptations on Groq", () => {
  it("streams a text-only reply from one streamed Groq call", async () => {
    const { turn, requests } = setUp(chatTextOnly.scripts.map(asStream));

    const { events } = await turn(chatTextOnly);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toMatchObject({ model: "openai/gpt-oss-120b", stream: true });
    expect(events).toEqual([
      { event: "text", data: { delta: "Sí, " } },
      { event: "text", data: { delta: "puedes congelarla " } },
      { event: "text", data: { delta: "ya cuajada." } },
      { event: "done", data: {} },
    ]);
  });

  it("turns an Adaptation into the highlighted card swap", async () => {
    const { turn } = setUp(chatCard.scripts.map(asStream));

    const { events } = await turn(chatCard);

    expect(events).toEqual([
      { event: "text", data: { delta: "La paso a 4 raciones." } },
      { event: "card_pending", data: {} },
      { event: "card", data: { card: { ...tortillaPara4, allergens: ["eggs"] } } },
      { event: "done", data: {} },
    ]);
  });

  it("corrects an invalid card with a second Groq call that carries the validation error", async () => {
    const { turn, requests } = setUp(chatInvalidThenValid.scripts.map(asStream));

    const { events } = await turn(chatInvalidThenValid);

    expect(requests).toHaveLength(2);
    expect(userMessage(requests, 1)).not.toBe(userMessage(requests, 0));
    expect(requests[1]?.body.tool_choice).toBe("auto");
    expect(events.find((event) => event.event === "card")).toEqual({
      event: "card",
      data: { card: { ...tortillaPara4, allergens: ["eggs"] } },
    });
  });

  it("ends an invalid card twice as not_applied invalid_output", async () => {
    const { turn, requests } = setUp(chatInvalidTwice.scripts.map(asStream));

    const { events } = await turn(chatInvalidTwice);

    expect(requests).toHaveLength(2);
    expect(events.slice(-2)).toEqual([
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
    ]);
  });

  it("makes no correction call after a length finish", async () => {
    const { turn, requests } = setUp(chatMaxTokens.scripts.map(asStream));

    const { events } = await turn(chatMaxTokens);

    expect(requests).toHaveLength(1);
    expect(events.slice(-2)).toEqual([
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
    ]);
  });

  it("refuses an injected peanut card, and never sends it", async () => {
    const { turn } = setUp(chatInjection.scripts.map(asStream));

    const { events, body } = await turn(chatInjection);

    expect(events.slice(-2)).toEqual([
      { event: "not_applied", data: { reason: "allergen", allergens: ["peanuts"] } },
      { event: "done", data: {} },
    ]);
    expect(body).not.toContain(unsafeCards.ensaladaCacahuete.name);
  });

  it("closes the turn with no done when x_groq.error cuts it after some text", async () => {
    const cut = streamBody([chunk({ content: "Sí, pue" }), errorChunk("over capacity")]);
    const { turn, requests } = setUp([() => groqSseResponse(cut)]);

    const { events } = await turn(chatTextOnly);

    expect(requests).toHaveLength(1);
    expect(events).toEqual([{ event: "text", data: { delta: "Sí, pue" } }]);
  });
});
