// Charging the per-Person Usage Limit (matrix row 11): after each AI route's
// use case resolves, the route charges the Person the estimated cost of the
// usage summed over every call. Driven through createApp, with the budget set
// in config. Expected costs are worked by hand from the price table:
// claude-sonnet-5-5 (proposals) output is $10 per million tokens, and
// claude-haiku-5-5 (chat) output is $0.50 per million.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  fail,
  hangUntilAbort,
  output,
  text,
  type Script,
} from "../../../test/support/fake-ai-client";
import { cards, chatInvalidThenValid, chatTextOnly } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { enableAsyncContext, inRequestSpan } from "../../../test/support/request-span";
import { readSseEvents } from "../../../test/support/sse";
import type { Usage } from "../ai-client";
import { createApp } from "../app";
import { loadConfig } from "../config";
import { createLogger } from "../logger";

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

function setup(
  scripts: readonly Script[],
  options: { recipesModel?: string; adaptationModel?: string; ipFloorLimit?: number } = {},
) {
  const ai = createFakeAiClient(scripts);
  const base = loadConfig({});
  // Spread past loadConfig, which refuses an unpriced model.
  const config = {
    ...base,
    ai: {
      ...base.ai,
      recipesModel: options.recipesModel ?? base.ai.recipesModel,
      adaptationModel: options.adaptationModel ?? base.ai.adaptationModel,
    },
    ipFloor: { ...base.ipFloor, limit: options.ipFloorLimit ?? base.ipFloor.limit },
  };
  const logLines: string[] = [];
  const logger = createLogger({ destination: { write: (line: string) => logLines.push(line) } });
  const app = createApp(
    testDeps({ config, logger, clock: { now: () => new Date(T0) }, aiClientFactory: () => ai }),
  );
  /** Sends the request and returns as soon as the headers are in. */
  const open = (path: string, body: unknown, personId?: string, signal?: AbortSignal) =>
    app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(personId === undefined ? {} : { cookie: `qc_pid=${personId}` }),
      },
      body: JSON.stringify(body),
      signal,
    });
  /** Sends the request and reads the whole body, so the route has charged. */
  const send = async (path: string, body: unknown, personId?: string) => {
    const res = await open(path, body, personId);
    await res.clone().text();
    return res;
  };
  return {
    ai,
    logLines,
    propose: (personId?: string) => send("/api/proposals", proposalsBody, personId),
    chat: (personId?: string) => send("/api/adaptations", chatBody, personId),
    openProposal: (personId: string, signal: AbortSignal) =>
      open("/api/proposals", proposalsBody, personId, signal),
    openChat: (personId: string, signal: AbortSignal) =>
      open("/api/adaptations", chatBody, personId, signal),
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

  it("charges the correction call too", async () => {
    // Two calls of $0.15 on sonnet: $0.30. The first alone would leave the Person under the cap.
    const { ai, propose } = setup([
      [output({ cards: [cards.tortilla] }), done({ usage: outputTokens(15_000) })],
      proposal(outputTokens(15_000)),
    ]);

    const first = await propose(ANA);
    expect(readSseEvents(await first.text()).map((event) => event.event)).toEqual(["result"]);

    expect((await propose(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(2);
  });

  it("charges a chat turn's correction call too", async () => {
    // An invalid card, then the corrected one: 300,000 output tokens on haiku each, $0.30 in all.
    const { ai, chat } = setup(
      chatInvalidThenValid.scripts.map((script) =>
        script.map((step) =>
          step.type === "done" ? done({ usage: outputTokens(300_000) }) : step,
        ),
      ),
    );

    const first = await chat(ANA);
    expect(readSseEvents(await first.text()).map((event) => event.event)).toContain("card");

    expect((await chat(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(2);
  });

  // Retries happen inside the AI Client, which sums every attempt's usage into
  // the one call's: the three-attempt failure below is the retries case.
  it("charges a failed proposal for the usage its attempts reported", async () => {
    // Three attempts that reported $0.30 on sonnet between them, then the call failed.
    const { ai, propose } = setup([
      [fail("overloaded", { attempts: 3, usage: outputTokens(30_000) })],
    ]);

    const first = await propose(ANA);
    expect(readSseEvents(await first.text())).toEqual([
      { event: "error", data: { kind: "overloaded" } },
    ]);

    expect((await propose(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a chat turn cut mid-stream for what it used", async () => {
    // $0.30 on haiku before the stream was cut.
    const { ai, chat } = setup([
      [text("Sí, pue"), fail("stream_interrupted", { usage: outputTokens(600_000) })],
    ]);

    expect((await chat(ANA)).status).toBe(200);

    expect((await chat(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a cancelled proposal after the client has disconnected", async () => {
    const { ai, openProposal, propose } = setup([
      [hangUntilAbort({ usage: outputTokens(30_000) })],
    ]);
    const controller = new AbortController();

    const res = await openProposal(ANA, controller.signal);
    await expect.poll(() => ai.calls.length).toBe(1);
    controller.abort();
    expect(await res.text()).toBe("");

    expect((await propose(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a partly streamed chat turn after the client has disconnected", async () => {
    const { ai, openChat, chat } = setup([
      [text("Sí, "), hangUntilAbort({ usage: outputTokens(600_000) })],
    ]);
    const controller = new AbortController();

    const res = await openChat(ANA, controller.signal);
    if (res.body === null) throw new Error("no body");
    const reader = res.body.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain("event: text");
    controller.abort();
    await reader.cancel();

    expect((await chat(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a first request without a cookie to the id issued in its Set-Cookie", async () => {
    const { ai, propose } = setup([proposal(outputTokens(30_000)), proposal(outputTokens(0))]);

    const first = await propose();
    const issued = /qc_pid=([0-9a-f-]{36})/.exec(first.headers.get("set-cookie") ?? "")?.[1];
    if (issued === undefined) throw new Error("no qc_pid issued");

    expect((await propose(issued)).status).toBe(429);
    expect((await propose(ANA)).status).toBe(200);
    expect(ai.calls).toHaveLength(2);
  });

  it("charges $0 for a model with no price, and warns with the model id only", async () => {
    const { ai, logLines, propose } = setup(
      [proposal(outputTokens(1_000_000)), proposal(outputTokens(0))],
      { recipesModel: "claude-unpriced-0" },
    );

    expect((await propose(ANA)).status).toBe(200);

    expect((await propose(ANA)).status).toBe(200);
    expect(ai.calls).toHaveLength(2);
    const warnings = logLines.filter((line) => line.includes("claude-unpriced-0"));
    expect(warnings).toHaveLength(2);
    for (const line of warnings) {
      expect(JSON.parse(line)).toMatchObject({ level: "warn", model: "claude-unpriced-0" });
      expect(line).not.toContain(ANA);
      expect(line).not.toContain("huevos");
    }
  });
});

// Groq reports usage only at the end, so the Groq adapter estimates the usage
// of a call aborted before it (adapter seam: groq-usage-estimate.test.ts).
// The route charges that estimate like any reported usage.
describe("charging an aborted Groq call its estimated usage", () => {
  const GROQ = "openai/gpt-oss-120b";

  function inputTokens(count: number): Usage {
    return { ...outputTokens(0), inputTokens: count };
  }

  it("charges a proposal aborted before the response the estimate's cost", async () => {
    // 800,000 estimated input tokens on gpt-oss-120b at $0.33 per million: $0.264.
    const { ai, openProposal, propose } = setup(
      [[hangUntilAbort({ usage: inputTokens(800_000) })]],
      { recipesModel: GROQ },
    );
    const controller = new AbortController();

    const res = await openProposal(ANA, controller.signal);
    await expect.poll(() => ai.calls.length).toBe(1);
    controller.abort();
    expect(await res.text()).toBe("");

    expect((await propose(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("charges a chat turn stopped mid-stream the estimate's cost", async () => {
    // 400,000 estimated output tokens at $0.71 per million: $0.284.
    const { ai, openChat, chat } = setup(
      [[text("Sí, "), hangUntilAbort({ usage: outputTokens(400_000) })]],
      { adaptationModel: GROQ },
    );
    const controller = new AbortController();

    const res = await openChat(ANA, controller.signal);
    if (res.body === null) throw new Error("no body");
    const reader = res.body.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel();

    expect((await chat(ANA)).status).toBe(429);
    expect(ai.calls).toHaveLength(1);
  });

  it("leaves a Person under the cap when the estimate costs less", async () => {
    // 300,000 estimated output tokens: $0.213, under the $0.25 cap.
    const { ai, openChat, chat } = setup(
      [[text("Sí, "), hangUntilAbort({ usage: outputTokens(300_000) })], reply(outputTokens(0))],
      { adaptationModel: GROQ },
    );
    const controller = new AbortController();

    const res = await openChat(ANA, controller.signal);
    if (res.body === null) throw new Error("no body");
    const reader = res.body.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel();

    expect((await chat(ANA)).status).toBe(200);
    expect(ai.calls).toHaveLength(2);
  });
});

describe("the Usage Limit on the request span", () => {
  let disable: () => void = () => {};
  beforeEach(() => {
    disable = enableAsyncContext();
  });
  afterEach(() => {
    disable();
  });

  it("records an allowed proposal and the cost it was charged", async () => {
    const { propose } = setup([proposal(outputTokens(30_000))]);

    const span = await inRequestSpan(() => propose(ANA));

    expect(span.attributes["app.usage_limit.result"]).toBe("allowed");
    expect(span.attributes["app.usage_limit.cost_usd"]).toBeCloseTo(0.3, 10);
  });

  it("records an allowed chat turn and the cost it was charged", async () => {
    // 100,000 output tokens on haiku: $0.05.
    const { chat } = setup([reply(outputTokens(100_000))]);

    const span = await inRequestSpan(() => chat(ANA));

    expect(span.attributes["app.usage_limit.result"]).toBe("allowed");
    expect(span.attributes["app.usage_limit.cost_usd"]).toBeCloseTo(0.05, 10);
  });

  it("records a Person refused by the Usage Limit, with no cost", async () => {
    const { propose } = setup([proposal(outputTokens(30_000))]);
    await propose(ANA);

    const span = await inRequestSpan(() => propose(ANA));

    expect(span.attributes["app.usage_limit.result"]).toBe("person");
    expect(span.attributes).not.toHaveProperty("app.usage_limit.cost_usd");
  });

  it("records a request refused by the IP floor", async () => {
    const { propose } = setup([proposal(outputTokens(0))], { ipFloorLimit: 1 });
    await propose(ANA);

    const span = await inRequestSpan(() => propose(ANA));

    expect(span.attributes["app.usage_limit.result"]).toBe("ip");
  });

  it("never puts the Person id on the span", async () => {
    const { propose } = setup([proposal(outputTokens(30_000))]);

    const span = await inRequestSpan(() => propose(ANA));

    expect(JSON.stringify(span.attributes)).not.toContain(ANA);
  });
});
