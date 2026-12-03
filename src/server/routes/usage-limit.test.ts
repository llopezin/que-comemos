// The per-Person Usage Limit check on both AI routes (matrix row 10, server
// side), through createApp. A Person's day is spent by a real request that
// charges it: 30,000 output tokens on claude-sonnet-5-5 at $10 per million is
// $0.30, over the $0.25 cap.
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  output,
  type Script,
} from "../../../test/support/fake-ai-client";
import { cards, chatTextOnly, success } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { ADAPTATIONS_PATH } from "../../shared/adaptations";
import { PROPOSALS_PATH } from "../../shared/proposals";
import type { Usage } from "../ai-client";
import { createApp } from "../app";
import { loadConfig } from "../config";

const ANA = "4f6c1a52-3b9e-4d1a-9c7e-2b8f0e5d6a31";
const BEA = "9a1d7e40-6c2b-4f8e-8d3a-5e7b1c0f2a64";
/** Midday in Madrid (UTC+1 in January). */
const T0 = "2026-01-15T11:00:00Z";
/** 00:00 on 16 January in Madrid. */
const NEXT_MIDNIGHT = "2026-01-15T23:00:00.000Z";

const proposalsBody = { ingredients: success.ingredients, allergies: [] };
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

/** A valid proposal whose one call used `usage`. */
function proposal(usage: Usage = outputTokens(0)): Script {
  return [output({ cards: [cards.tortilla, cards.revuelto] }), done({ usage })];
}

/** A proposal that spends the day: $0.30 on sonnet. */
const spendsTheDay = proposal(outputTokens(30_000));

/**
 * Both AI routes as createApp mounts them, on a clock the test moves. The
 * fake AI Client plays `scripts` in order across both routes.
 */
function setup(scripts: readonly Script[] = [], options: { ipFloorLimit?: number } = {}) {
  let now = new Date(T0);
  const ai = createFakeAiClient(scripts);
  const built = { count: 0 };
  const base = loadConfig({});
  const app = createApp(
    testDeps({
      config: {
        ...base,
        ipFloor: { ...base.ipFloor, limit: options.ipFloorLimit ?? base.ipFloor.limit },
      },
      clock: { now: () => now },
      aiClientFactory: () => {
        built.count++;
        return ai;
      },
    }),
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
  const propose = (personId?: string) => send(PROPOSALS_PATH, proposalsBody, personId);
  return {
    ai,
    built,
    send,
    propose,
    chat: (personId?: string) => send(ADAPTATIONS_PATH, chatBody, personId),
    /** Spends `personId`'s day with the next script, which must be `spendsTheDay`. */
    spend: async (personId: string) => {
      expect((await propose(personId)).status).toBe(200);
    },
    moveTo: (instant: string) => {
      now = new Date(instant);
    },
  };
}

const personLimit = { error: "usage_limit", scope: "person", resetAt: NEXT_MIDNIGHT };

describe("the per-Person Usage Limit check (row 10)", () => {
  it("answers an over-budget Person's proposals with our 429 and never builds or calls the AI Client", async () => {
    const { ai, built, propose, spend } = setup([spendsTheDay]);
    await spend(ANA);

    const res = await propose(ANA);

    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual(personLimit);
    expect(built.count).toBe(1);
    expect(ai.calls).toHaveLength(1);
  });

  it("answers an over-budget Person's chat turn with our 429 and never builds or calls the AI Client", async () => {
    const { ai, built, chat, spend } = setup([spendsTheDay]);
    await spend(ANA);

    const res = await chat(ANA);

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(personLimit);
    expect(built.count).toBe(1);
    expect(ai.calls).toHaveLength(1);
  });

  it("refuses both routes from one budget", async () => {
    const { propose, chat, spend } = setup([spendsTheDay]);
    await spend(ANA);

    expect((await propose(ANA)).status).toBe(429);
    expect((await chat(ANA)).status).toBe(429);
  });

  it("lets a Person under the cap through", async () => {
    // $0.20 on sonnet, under the cap.
    const { ai, propose } = setup([proposal(outputTokens(20_000)), proposal()]);
    expect((await propose(ANA)).status).toBe(200);

    expect((await propose(ANA)).status).toBe(200);
    expect(ai.calls).toHaveLength(2);
  });

  it("leaves a different Person unaffected", async () => {
    const { ai, propose, spend } = setup([spendsTheDay, proposal()]);
    await spend(ANA);

    expect((await propose(BEA)).status).toBe(200);
    expect(ai.calls).toHaveLength(2);
  });

  it("gives the budget back at 00:00 Madrid", async () => {
    const { ai, propose, spend, moveTo } = setup([spendsTheDay, proposal()]);
    await spend(ANA);

    moveTo("2026-01-15T22:59:59.999Z");
    expect((await propose(ANA)).status).toBe(429);
    moveTo(NEXT_MIDNIGHT);
    expect((await propose(ANA)).status).toBe(200);

    expect(ai.calls).toHaveLength(2);
  });

  it("answers validation first: an invalid body is a 400 even for an over-budget Person", async () => {
    const { built, send, spend } = setup([spendsTheDay]);
    await spend(ANA);

    const res = await send(PROPOSALS_PATH, { ingredients: "  ", allergies: [] }, ANA);

    expect(res.status).toBe(400);
    expect(built.count).toBe(1);
  });

  it("checks the IP floor first: a Person over both limits gets the ip 429", async () => {
    // One request per IP: spending the day also takes the IP's only token.
    const { propose, spend } = setup([spendsTheDay], { ipFloorLimit: 1 });
    await spend(ANA);

    const res = await propose(ANA);

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "usage_limit", scope: "ip" });
  });
});

describe("createApp's Usage Limit", () => {
  it("builds the budget from config.usageLimit and charges it on both routes", async () => {
    const ai = createFakeAiClient([]);
    const app = createApp(
      testDeps({
        config: { ...loadConfig({}), usageLimit: { dailyUsd: 0, timeZone: "Europe/Madrid" } },
        clock: { now: () => new Date(T0) },
        aiClientFactory: () => ai,
      }),
    );
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `qc_pid=${ANA}` },
        body: JSON.stringify(body),
      });

    for (const res of [
      await post(PROPOSALS_PATH, proposalsBody),
      await post(ADAPTATIONS_PATH, chatBody),
    ]) {
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual(personLimit);
    }
    expect(ai.calls).toHaveLength(0);
  });
});
