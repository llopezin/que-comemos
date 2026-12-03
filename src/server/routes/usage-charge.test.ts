// Charging the per-Person Usage Limit (matrix row 11): after each AI route's
// use case resolves, the route charges the Person the estimated cost of the
// usage summed over every call. Driven through createApp, with the budget set
// in config. Expected costs are worked by hand from the price table:
// claude-sonnet-5-5 (proposals) output is $10 per million tokens, and
// claude-haiku-5-5 (chat) output is $0.50 per million.
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  output,
  text,
  type Script,
} from "../../../test/support/fake-ai-client";
import { cards, chatTextOnly } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import type { Usage } from "../ai-client";
import { createApp } from "../app";
import { loadConfig } from "../config";

const ANA = "4f6c1a52-3b9e-4d1a-9c7e-2b8f0e5d6a31";
/** Midday in Madrid (UTC+1 in January). */
const T0 = "2026-01-15T11:00:00Z";

const proposalsBody = { ingredients: "huevos, patatas, arroz", allergies: [] };
const chatBody = {
  card: chatTextOnly.card,
  allergies: chatTextOnly.allergies,
  window: chatTextOnly.window,
  message: chatTextOnly.message,
};

function outputTokens(count: number): Usage {
  return {
    inputTokens: 0,
    outputTokens: count,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
}

/** A text-only chat reply whose one call used `usage`. */
function reply(usage: Usage): Script {
  return [text("Sí, puedes congelarla."), done({ usage })];
}

/** A valid proposal whose one call used `usage`. */
function proposal(usage: Usage): Script {
  return [output({ cards: [cards.tortilla, cards.revuelto] }), done({ usage })];
}

function setup(scripts: readonly Script[], options: { dailyUsd?: number } = {}) {
  const ai = createFakeAiClient(scripts);
  const base = loadConfig({});
  const config = {
    ...base,
    usageLimit: { ...base.usageLimit, dailyUsd: options.dailyUsd ?? base.usageLimit.dailyUsd },
  };
  const app = createApp(
    testDeps({ config, clock: { now: () => new Date(T0) }, aiClientFactory: () => ai }),
  );
  const send = async (path: string, body: unknown, personId?: string) => {
    const res = await app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(personId === undefined ? {} : { cookie: `qc_pid=${personId}` }),
      },
      body: JSON.stringify(body),
    });
    await res.clone().text();
    return res;
  };
  return {
    ai,
    propose: (personId?: string) => send("/api/proposals", proposalsBody, personId),
    chat: (personId?: string) => send("/api/adaptations", chatBody, personId),
  };
}

describe("charging the Usage Limit (row 11)", () => {
  it("charges a proposal's usage, so a Person who spent the day is refused next", async () => {
    // 30,000 output tokens on sonnet: $0.30, over the $0.25 cap.
    const { ai, propose } = setup([proposal(outputTokens(30_000)), proposal(outputTokens(0))]);

    expect((await propose(ANA)).status).toBe(200);
    const res = await propose(ANA);

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "usage_limit", scope: "person" });
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a chat turn to the same budget, so proposals are refused after it", async () => {
    // 600,000 output tokens on haiku: $0.30.
    const { ai, chat, propose } = setup([reply(outputTokens(600_000))]);

    expect((await chat(ANA)).status).toBe(200);

    expect((await propose(ANA)).status).toBe(429);
    expect((await chat(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("adds proposals and chat turns up in one budget until the next request is refused", async () => {
    // $0.15 on sonnet, then $0.05 on haiku: $0.20, under the cap; then $0.06 more: $0.26.
    const { ai, chat, propose } = setup([
      proposal(outputTokens(15_000)),
      reply(outputTokens(100_000)),
      reply(outputTokens(120_000)),
    ]);

    expect((await propose(ANA)).status).toBe(200);
    expect((await chat(ANA)).status).toBe(200);
    expect((await chat(ANA)).status).toBe(200);

    expect((await propose(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(3);
  });
});
