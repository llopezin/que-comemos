// The recipes route on Groq, end to end: the real AI Client router and the
// real Groq adapter over a fake `fetch`, at the `createApp(deps)` seam. The
// scenarios the fake AI Client drives elsewhere are replayed here as Groq
// chat completions, so validation, the correction retry and the Allergen
// Check behave the same whichever provider answers.
import { describe, expect, it } from "vitest";
import type { Script } from "../../../test/support/fake-ai-client";
import {
  cannedCompletion,
  createFakeGroqFetch,
  groqErrorResponse,
  type CannedResponse,
  type GroqFinishReason,
} from "../../../test/support/groq-sse";
import { GROQ_ENV } from "../../../test/support/groq-adapter";
import {
  cards,
  invalidThenValid,
  invalidTwice,
  maxTokens,
  regeneratedAfterAllDiscarded,
  someDiscarded,
  success,
  unsafeCards,
  type ProposalsScenario,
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
};

/** One scripted AI Client call as the Groq completion that would produce it. */
function asCompletion(script: Script): CannedResponse {
  const output = script.find((step) => step.type === "output");
  const done = script.find((step) => step.type === "done");
  const value = output?.type === "output" ? output.value : null;
  const stopReason = done?.type === "done" ? done.stopReason : "end_turn";
  const finishReason = FINISH_REASONS[stopReason];
  if (finishReason === undefined) throw new Error(`Groq has no finish reason for ${stopReason}`);
  return cannedCompletion({
    content: value === null ? "" : typeof value === "string" ? value : JSON.stringify(value),
    finishReason,
    usage: { prompt: 1200, cached: 1000, completion: 800 },
  });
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
    logLines: logs.lines,
    propose: async (scenario: Pick<ProposalsScenario, "ingredients" | "allergies">) => {
      const res = await app.request("/api/proposals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ingredients: scenario.ingredients, allergies: scenario.allergies }),
      });
      return readSseEvents(await res.text());
    },
  };
}

/** The user message of the n-th request Groq received. */
function userMessage(requests: ReturnType<typeof setUp>["requests"], index: number): string {
  const messages = requests[index]?.body.messages as { role: string; content: string }[];
  return messages.find((message) => message.role === "user")?.content ?? "";
}

describe("POST /api/proposals on Groq", () => {
  it("streams the shown cards from one Groq call", async () => {
    const { propose, requests } = setUp(success.scripts.map(asCompletion));

    const events = await propose(success);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.body.model).toBe("openai/gpt-oss-120b");
    expect(events).toEqual([
      {
        event: "result",
        data: {
          discarded: 0,
          cards: [
            { ...cards.tortilla, allergens: ["eggs"] },
            { ...cards.arrozConTomate, allergens: ["eggs"] },
            { ...cards.revuelto, allergens: ["eggs", "milk"] },
          ],
        },
      },
    ]);
  });

  it("corrects invalid output with a second Groq call that carries the validation error", async () => {
    const { propose, requests } = setUp(invalidThenValid.scripts.map(asCompletion));

    const events = await propose(invalidThenValid);

    expect(requests).toHaveLength(2);
    expect(userMessage(requests, 0)).not.toContain("treinta");
    expect(userMessage(requests, 1)).not.toBe(userMessage(requests, 0));
    expect(userMessage(requests, 1)).toContain(userMessage(requests, 0));
    expect(events).toEqual([
      {
        event: "result",
        data: {
          discarded: 0,
          cards: [
            { ...cards.tortilla, allergens: ["eggs"] },
            { ...cards.revuelto, allergens: ["eggs", "milk"] },
          ],
        },
      },
    ]);
  });

  it("ends invalid output twice as invalid_output", async () => {
    const { propose, requests } = setUp(invalidTwice.scripts.map(asCompletion));

    const events = await propose(invalidTwice);

    expect(requests).toHaveLength(2);
    expect(events).toEqual([{ event: "error", data: { kind: "invalid_output" } }]);
  });

  it("makes no correction call after a length finish", async () => {
    const { propose, requests } = setUp([...maxTokens.scripts.map(asCompletion)]);

    const events = await propose(maxTokens);

    expect(requests).toHaveLength(1);
    expect(events).toEqual([{ event: "error", data: { kind: "invalid_output" } }]);
  });

  it("discards the cards the Allergen Check catches, and never sends them", async () => {
    const { propose } = setUp(someDiscarded.scripts.map(asCompletion));

    const events = await propose(someDiscarded);

    expect(JSON.stringify(events)).not.toContain(unsafeCards.polloSatay.name);
    expect(JSON.stringify(events)).not.toContain(unsafeCards.ensaladaCacahuete.name);
    expect(events).toEqual([
      {
        event: "result",
        data: { discarded: 2, cards: [{ ...cards.tortilla, allergens: ["eggs"] }] },
      },
    ]);
  });

  it("regenerates once on Groq when every card is discarded", async () => {
    const { propose, requests } = setUp(regeneratedAfterAllDiscarded.scripts.map(asCompletion));

    const events = await propose(regeneratedAfterAllDiscarded);

    expect(requests).toHaveLength(2);
    expect(events).toMatchObject([{ event: "result", data: { discarded: 1 } }]);
  });

  it("answers overloaded on a rejected request, and logs none of the echoed prompt", async () => {
    const { propose, logLines } = setUp([
      () =>
        groqErrorResponse(400, {
          type: "invalid_request_error",
          code: "json_validate_failed",
          message: `Invalid: ${success.ingredients}`,
          failedGeneration: `{"cards":[{"name":"${cards.tortilla.name}"`,
        }),
    ]);

    const events = await propose(success);

    expect(events).toEqual([{ event: "error", data: { kind: "overloaded" } }]);
    const logged = JSON.stringify(logLines);
    expect(logged).toContain("Groq rejected the request");
    expect(logged).not.toContain(success.ingredients);
    expect(logged).not.toContain(cards.tortilla.name);
  });
});
