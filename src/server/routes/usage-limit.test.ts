// The per-Person Usage Limit check on both AI routes (matrix row 10, server
// side). Charging after the call is the next ticket: here a Person's budget is
// spent up front, through the budget the routes are given.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../../test/support/fake-ai-client";
import { chatTextOnly, success } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { ADAPTATIONS_PATH } from "../../shared/adaptations";
import { PROPOSALS_PATH } from "../../shared/proposals";
import { createApp } from "../app";
import { loadConfig } from "../config";
import { createDailyBudget } from "../daily-budget";
import { createTokenBucketLimiter } from "../limiter";
import { personCookie } from "../person-cookie";
import { adaptationsRoute } from "./adaptations";
import { proposalsRoute } from "./proposals";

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

/**
 * Both AI routes on one IP floor and one daily budget, as createApp mounts
 * them, on a clock the test moves. The test holds the budget so it can spend
 * a Person's day up front.
 */
function setup(scripts: readonly Script[] = []) {
  let now = new Date(T0);
  const ai = createFakeAiClient(scripts);
  const built = { count: 0 };
  const deps = testDeps({
    clock: { now: () => now },
    aiClientFactory: () => {
      built.count++;
      return ai;
    },
  });
  const limits = {
    ipFloor: createTokenBucketLimiter({ ...deps.config.ipFloor, clock: deps.clock }),
    usageLimit: createDailyBudget({ ...deps.config.usageLimit, clock: deps.clock }),
  };
  const app = new Hono()
    .use(personCookie())
    .route(PROPOSALS_PATH, proposalsRoute(deps, limits))
    .route(ADAPTATIONS_PATH, adaptationsRoute(deps, limits));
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
    built,
    limits,
    send,
    propose: (personId?: string) => send(PROPOSALS_PATH, proposalsBody, personId),
    chat: (personId?: string) => send(ADAPTATIONS_PATH, chatBody, personId),
    moveTo: (instant: string) => {
      now = new Date(instant);
    },
  };
}

const personLimit = { error: "usage_limit", scope: "person", resetAt: NEXT_MIDNIGHT };

describe("the per-Person Usage Limit check (row 10)", () => {
  it("answers an over-budget Person's proposals with our 429 and never builds or calls the AI Client", async () => {
    const { ai, built, limits, propose } = setup(success.scripts);
    limits.usageLimit.charge(ANA, 0.25);

    const res = await propose(ANA);

    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual(personLimit);
    expect(built.count).toBe(0);
    expect(ai.calls).toHaveLength(0);
  });

  it("answers an over-budget Person's chat turn with our 429 and never builds or calls the AI Client", async () => {
    const { ai, built, limits, chat } = setup(chatTextOnly.scripts);
    limits.usageLimit.charge(ANA, 0.25);

    const res = await chat(ANA);

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(personLimit);
    expect(built.count).toBe(0);
    expect(ai.calls).toHaveLength(0);
  });

  it("refuses both routes from one budget", async () => {
    const { limits, propose, chat } = setup();
    limits.usageLimit.charge(ANA, 0.25);

    expect((await propose(ANA)).status).toBe(429);
    expect((await chat(ANA)).status).toBe(429);
  });

  it("lets a Person under the cap through", async () => {
    const { ai, limits, propose } = setup(success.scripts);
    limits.usageLimit.charge(ANA, 0.24);

    expect((await propose(ANA)).status).toBe(200);
    expect(ai.calls).toHaveLength(1);
  });

  it("leaves a different Person unaffected", async () => {
    const { ai, limits, propose } = setup(success.scripts);
    limits.usageLimit.charge(ANA, 0.25);

    expect((await propose(BEA)).status).toBe(200);
    expect(ai.calls).toHaveLength(1);
  });

  it("gives the budget back at 00:00 Madrid", async () => {
    const { ai, limits, propose, moveTo } = setup(success.scripts);
    limits.usageLimit.charge(ANA, 0.25);

    moveTo("2026-01-15T22:59:59.999Z");
    expect((await propose(ANA)).status).toBe(429);
    moveTo(NEXT_MIDNIGHT);
    expect((await propose(ANA)).status).toBe(200);

    expect(ai.calls).toHaveLength(1);
  });

  it("keys a first request without a cookie by the id issued in its own response", async () => {
    const { limits, propose } = setup(success.scripts);
    const check = limits.usageLimit.check.bind(limits.usageLimit);
    const checked: string[] = [];
    limits.usageLimit.check = (personId) => {
      checked.push(personId);
      return check(personId);
    };

    const res = await propose();

    const issued = /qc_pid=([0-9a-f-]{36})/.exec(res.headers.get("set-cookie") ?? "")?.[1];
    expect(issued).toBeDefined();
    expect(checked).toEqual([issued]);
  });

  it("answers validation first: an invalid body is a 400 even for an over-budget Person", async () => {
    const { built, limits, send } = setup();
    limits.usageLimit.charge(ANA, 0.25);

    const res = await send(PROPOSALS_PATH, { ingredients: "  ", allergies: [] }, ANA);

    expect(res.status).toBe(400);
    expect(built.count).toBe(0);
  });

  it("checks the IP floor first: a Person over both limits gets the ip 429", async () => {
    const { limits, propose } = setup(Array.from({ length: 30 }, () => success.scripts).flat());
    for (let i = 0; i < 30; i++) expect((await propose(BEA)).status).toBe(200);
    limits.usageLimit.charge(ANA, 0.25);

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
