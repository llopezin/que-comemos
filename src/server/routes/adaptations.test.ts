import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  output,
  outputStarted,
  text,
  type Script,
} from "../../../test/support/fake-ai-client";
import {
  chatCard,
  chatHangsAfterText,
  chatInjection,
  chatInvalidTwice,
  chatMaxTokens,
  tortillaPara4,
  unsafeCards,
  chatTextOnly,
  shownTortilla,
  success,
  type ChatScenario,
} from "../../../test/support/scenarios";
import { routerDeps, testDeps } from "../../../test/support/server-deps";
import { readSseEvents } from "../../../test/support/sse";
import { MissingApiKeyError } from "../ai-client-factory";
import { createApp } from "../app";

function setup(scripts: readonly Script[] = []) {
  const ai = createFakeAiClient(scripts);
  const app = createApp(testDeps({ aiClientFactory: () => ai }));
  return { ai, app };
}

function post(body: unknown, signal?: AbortSignal) {
  return new Request("http://localhost/api/adaptations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/** The request body for a chat scenario. */
function bodyOf(scenario: ChatScenario) {
  return {
    card: scenario.card,
    allergies: scenario.allergies,
    window: scenario.window,
    message: scenario.message,
  };
}

describe("POST /api/adaptations, text only (row 9)", () => {
  it("streams each text delta, then done", async () => {
    const { app } = setup(chatTextOnly.scripts);

    const res = await app.request(post(bodyOf(chatTextOnly)));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(readSseEvents(await res.text())).toEqual([
      { event: "text", data: { delta: "Sí, " } },
      { event: "text", data: { delta: "puedes congelarla " } },
      { event: "text", data: { delta: "ya cuajada." } },
      { event: "done", data: {} },
    ]);
  });

  it("passes the card, Allergy Profile, window and message to the AI Client", async () => {
    const window = [
      { role: "person", text: "para 6 personas" },
      { role: "assistant", text: "Hecho.", notApplied: "invalid_output" },
    ] as const;
    const { ai, app } = setup(chatTextOnly.scripts);

    await (await app.request(post({ ...bodyOf(chatTextOnly), window }))).text();

    expect(ai.calls).toMatchObject([
      {
        method: "adaptRecipe",
        input: {
          card: shownTortilla,
          allergyProfile: chatTextOnly.allergies,
          window,
          request: chatTextOnly.message,
        },
      },
    ]);
  });
});

describe("POST /api/adaptations, the incoming card is re-checked (row 7)", () => {
  it("recomputes an understated allergens union rather than trusting the browser's", async () => {
    const { ai, app } = setup(chatTextOnly.scripts);

    await (
      await app.request(
        post({ ...bodyOf(chatTextOnly), card: { ...shownTortilla, allergens: [] } }),
      )
    ).text();

    const call = ai.calls[0];
    if (call?.method !== "adaptRecipe") throw new Error("the chat did not call adaptRecipe");
    expect(call.input.card.allergens).toEqual(["eggs"]);
  });

  it("still runs the turn when the card conflicts with the profile sent: only a new card must pass", async () => {
    const { ai, app } = setup(chatTextOnly.scripts);

    const res = await app.request(post({ ...bodyOf(chatTextOnly), allergies: ["eggs"] }));

    expect(res.status).toBe(200);
    expect(readSseEvents(await res.text()).at(-1)).toEqual({ event: "done", data: {} });
    expect(ai.calls).toHaveLength(1);
  });
});

describe("POST /api/adaptations, input validation (row 12)", () => {
  const valid = bodyOf(chatTextOnly);
  const person = (length: number) => ({ role: "person", text: "a".repeat(length) });
  const messageError = (reason: string) => ({
    error: "validation",
    field: "message",
    reason,
    max: 500,
  });
  const invalid = (field: string) => ({ error: "validation", field, reason: "invalid" });

  it.each<[string, unknown, unknown]>([
    ["an empty message", { ...valid, message: "" }, messageError("empty")],
    ["a blank message", { ...valid, message: "  \n " }, messageError("empty")],
    ["a missing message", { ...valid, message: undefined }, messageError("empty")],
    [
      "a message over 500 code points",
      { ...valid, message: "ñ".repeat(501) },
      messageError("too_long"),
    ],
    ["a card of the wrong shape", { ...valid, card: { name: "Tortilla" } }, invalid("card")],
    ["a missing card", { ...valid, card: undefined }, invalid("card")],
    [
      "a window of 7 entries",
      { ...valid, window: Array.from({ length: 7 }, () => person(5)) },
      invalid("window"),
    ],
    ["a person entry over 500 code points", { ...valid, window: [person(501)] }, invalid("window")],
    [
      "an assistant entry over 1,500 code points",
      { ...valid, window: [{ role: "assistant", text: "a".repeat(1501) }] },
      invalid("window"),
    ],
    [
      "notApplied on a person entry",
      { ...valid, window: [{ role: "person", text: "hola", notApplied: "allergen" }] },
      invalid("window"),
    ],
    ["an unknown Allergy Profile entry", { ...valid, allergies: ["pizza"] }, invalid("allergies")],
  ])("answers 400 for %s, with no AI call", async (_, body, error) => {
    const { ai, app } = setup(chatTextOnly.scripts);

    const res = await app.request(post(body));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(error);
    expect(ai.calls).toHaveLength(0);
  });

  it("accepts exactly 500 code points, counting an emoji as one", async () => {
    const { app } = setup(chatTextOnly.scripts);

    const res = await app.request(post({ ...valid, message: "🥚".repeat(500) }));

    expect(res.status).toBe(200);
  });

  it("answers 400 on the message for a body that isn't JSON", async () => {
    const { ai, app } = setup();

    const res = await app.request(
      new Request("http://localhost/api/adaptations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(messageError("empty"));
    expect(ai.calls).toHaveLength(0);
  });
});

describe("POST /api/adaptations, no API key", () => {
  const noKey = () =>
    createApp(
      testDeps({
        aiClientFactory: () => {
          throw new MissingApiKeyError("ANTHROPIC_API_KEY");
        },
      }),
    );

  it("answers 503 ai_unavailable before any stream", async () => {
    const res = await noKey().request(post(bodyOf(chatTextOnly)));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ai_unavailable" });
  });

  it("still validates the body first", async () => {
    const res = await noKey().request(post({ ...bodyOf(chatTextOnly), message: "" }));

    expect(res.status).toBe(400);
  });

  it("with chat on Claude and no Anthropic key, answers 503 and logs ANTHROPIC_API_KEY, even with recipes on Groq", async () => {
    const { deps, logLines } = routerDeps(
      { RECIPES_MODEL: "openai/gpt-oss-120b", GROQ_API_KEY: "gsk-secret" },
      ["anthropic"],
    );

    const res = await createApp(deps).request(post(bodyOf(chatTextOnly)));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ai_unavailable" });
    expect(logLines).toContainEqual(
      expect.objectContaining({ level: "warn", missingVariable: "ANTHROPIC_API_KEY" }),
    );
    expect(JSON.stringify(logLines)).not.toContain("gsk-secret");
  });
});

describe("the IP floor shared by proposals and chat", () => {
  it("answers 429 on the 31st request from one IP, whichever routes it came through", async () => {
    // A 503 app: the floor is charged before the AI Client is built, so no scripts are needed.
    const app = createApp(
      testDeps({
        aiClientFactory: () => {
          throw new MissingApiKeyError("ANTHROPIC_API_KEY");
        },
      }),
    );
    const proposals = () =>
      app.request("/api/proposals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ingredients: success.ingredients, allergies: [] }),
      });
    const chat = () => app.request(post(bodyOf(chatTextOnly)));

    for (let i = 0; i < 15; i++) {
      expect((await proposals()).status).toBe(503);
      expect((await chat()).status).toBe(503);
    }

    const proposalsLimited = await proposals();
    expect(proposalsLimited.status).toBe(429);
    expect(await proposalsLimited.json()).toMatchObject({ error: "usage_limit", scope: "ip" });
    const chatLimited = await chat();
    expect(chatLimited.status).toBe(429);
    expect(await chatLimited.json()).toEqual({
      error: "usage_limit",
      scope: "ip",
      resetAt: expect.any(String) as string,
    });
  });
});

describe("POST /api/adaptations, abort (row 2)", () => {
  it("aborts the AI Client's signal when the request's signal aborts, and writes nothing after", async () => {
    const { ai, app } = setup(chatHangsAfterText.scripts);
    const controller = new AbortController();

    const res = await app.request(post(bodyOf(chatHangsAfterText), controller.signal));
    expect(res.status).toBe(200);
    await expect.poll(() => ai.calls.length).toBe(1);
    const call = ai.calls[0];
    if (call === undefined) throw new Error("the AI Client was not called");
    expect(call.signal.aborted).toBe(false);

    controller.abort();

    expect(call.signal.aborted).toBe(true);
    expect(readSseEvents(await res.text())).toEqual([{ event: "text", data: { delta: "Sí, " } }]);
  });
});

describe("POST /api/adaptations, a card Adaptation (row 1b)", () => {
  it("streams the text, card_pending, then the new card with its full union, then done", async () => {
    const { app } = setup(chatCard.scripts);

    const res = await app.request(post(bodyOf(chatCard)));

    expect(readSseEvents(await res.text())).toEqual([
      { event: "text", data: { delta: "La paso a 4 raciones." } },
      { event: "card_pending", data: {} },
      { event: "card", data: { card: { ...tortillaPara4, allergens: ["eggs"] } } },
      { event: "done", data: {} },
    ]);
  });

  it("recomputes the returned card's union when the model understates it", async () => {
    const understated = {
      ...tortillaPara4,
      ingredients: tortillaPara4.ingredients.map((line) => ({ ...line, allergens: [] })),
    };
    const { app } = setup([[text("Hecho."), outputStarted(), output(understated), done()]]);

    const res = await app.request(
      post({ ...bodyOf(chatCard), card: { ...shownTortilla, allergens: [] } }),
    );

    const card = readSseEvents(await res.text()).find((event) => event.event === "card");
    expect(card?.data).toMatchObject({ card: { allergens: ["eggs"] } });
  });
});

describe("POST /api/adaptations, a change that isn't applied (rows 6, 7 and 8)", () => {
  it("streams not_applied invalid_output, then done, after an invalid card twice", async () => {
    const { ai, app } = setup(chatInvalidTwice.scripts);

    const res = await app.request(post(bodyOf(chatInvalidTwice)));

    expect(readSseEvents(await res.text())).toEqual([
      { event: "text", data: { delta: "La paso a 4 raciones." } },
      { event: "card_pending", data: {} },
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
    ]);
    expect(ai.calls).toHaveLength(2);
  });

  it("streams not_applied invalid_output for a card cut at max_tokens", async () => {
    const { app } = setup(chatMaxTokens.scripts);

    const res = await app.request(post(bodyOf(chatMaxTokens)));

    expect(readSseEvents(await res.text()).slice(-2)).toEqual([
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
    ]);
  });

  it("closes a text-only reply cut at max_tokens with no done, as for a cut", async () => {
    const { app } = setup([[text("Sí, puedes conge"), done({ stopReason: "max_tokens" })]]);

    const res = await app.request(post(bodyOf(chatTextOnly)));

    expect(readSseEvents(await res.text())).toEqual([
      { event: "text", data: { delta: "Sí, puedes conge" } },
    ]);
  });

  it("refuses an injected peanut card with not_applied allergen, and never sends the card", async () => {
    const { app } = setup(chatInjection.scripts);

    const res = await app.request(post(bodyOf(chatInjection)));
    const body = await res.text();

    expect(readSseEvents(body)).toEqual([
      { event: "text", data: { delta: "Hecho." } },
      { event: "card_pending", data: {} },
      { event: "not_applied", data: { reason: "allergen", allergens: ["peanuts"] } },
      { event: "done", data: {} },
    ]);
    expect(body).not.toContain(unsafeCards.ensaladaCacahuete.name);
    expect(body).not.toContain("cacahuetes tostados");
  });
});
