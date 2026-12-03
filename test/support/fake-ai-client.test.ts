import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiClientError,
  type AiClientEvent,
  type AiStream,
  type ProposeRecipesInput,
} from "../../src/server/ai-client";
import {
  createFakeAiClient,
  delay,
  done,
  fail,
  hangUntilAbort,
  output,
  outputStarted,
  text,
} from "./fake-ai-client";
import { cards } from "./scenarios";

const proposeInput: ProposeRecipesInput = {
  ingredientList: "arroz, huevos, tomate",
  allergyProfile: ["peanuts"],
};

const usage = {
  inputTokens: 120,
  outputTokens: 45,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

async function collect(stream: AiStream): Promise<AiClientEvent[]> {
  const events: AiClientEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected the stream to fail");
    },
    (error: unknown) => error,
  );
}

describe("createFakeAiClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays a script's steps in order", async () => {
    const ai = createFakeAiClient([
      [text("Hola, "), text("aquí va."), output({ recipes: [] }), done({ usage })],
    ]);

    const events = await collect(
      ai.proposeRecipes(proposeInput, { signal: new AbortController().signal }),
    );

    expect(events).toEqual([
      { type: "text", delta: "Hola, " },
      { type: "text", delta: "aquí va." },
      { type: "output", value: { recipes: [] } },
      { type: "done", stopReason: "end_turn", usage },
    ]);
  });

  it("uses one script per call and records each call's input and signal", async () => {
    const ai = createFakeAiClient([
      [done({ stopReason: "refusal" })],
      [text("Sin horno."), done()],
    ]);
    const first = new AbortController().signal;
    const second = new AbortController().signal;
    const adaptInput = {
      card: { ...cards.tortilla, allergens: ["eggs" as const] },
      allergyProfile: [],
      window: [],
      request: "sin horno",
    };

    const firstEvents = await collect(ai.proposeRecipes(proposeInput, { signal: first }));
    const secondEvents = await collect(ai.adaptRecipe(adaptInput, { signal: second }));

    expect(firstEvents).toEqual([
      {
        type: "done",
        stopReason: "refusal",
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    ]);
    expect(secondEvents.map((event) => event.type)).toEqual(["text", "done"]);
    expect(ai.calls).toEqual([
      { method: "proposeRecipes", input: proposeInput, signal: first },
      { method: "adaptRecipe", input: adaptInput, signal: second },
    ]);
  });

  it("plays an Adaptation's output_started between its text and its output", async () => {
    const card = { ...cards.tortilla, allergens: ["eggs" as const] };
    const ai = createFakeAiClient([
      [text("Hecha en sartén."), outputStarted(), output(card), done({ stopReason: "tool_use" })],
    ]);

    const events = await collect(
      ai.adaptRecipe(
        { card, allergyProfile: [], window: [], request: "sin horno" },
        { signal: new AbortController().signal },
      ),
    );

    expect(events.map((event) => event.type)).toEqual([
      "text",
      "output_started",
      "output",
      "done",
    ]);
    expect(events[1]).toEqual({ type: "output_started" });
  });

  it("throws on a call past the end of the queue", async () => {
    const ai = createFakeAiClient([[done()]]);
    const signal = new AbortController().signal;
    await collect(ai.proposeRecipes(proposeInput, { signal }));

    expect(() => ai.proposeRecipes(proposeInput, { signal })).toThrow(
      /unexpected AI Client call #2.*1 script/,
    );
  });

  it("fails with an AiClientError carrying the kind, attempts and usage", async () => {
    const ai = createFakeAiClient([
      [text("Empiezo"), fail("stream_interrupted", { usage, attempts: 2 })],
    ]);
    const events: AiClientEvent[] = [];

    const error = await rejection(
      (async () => {
        for await (const event of ai.proposeRecipes(proposeInput, {
          signal: new AbortController().signal,
        })) {
          events.push(event);
        }
      })(),
    );

    expect(events).toEqual([{ type: "text", delta: "Empiezo" }]);
    expect(error).toBeInstanceOf(AiClientError);
    expect(error).toMatchObject({ kind: "stream_interrupted", usage, attempts: 2 });
  });

  it("defaults a failure to one attempt", async () => {
    const ai = createFakeAiClient([[fail("rate_limited")]]);

    const error = await rejection(
      collect(ai.proposeRecipes(proposeInput, { signal: new AbortController().signal })),
    );

    expect(error).toMatchObject({ kind: "rate_limited", attempts: 1 });
  });

  it("hangs until the call's signal aborts, then fails as aborted", async () => {
    const ai = createFakeAiClient([[text("Pensando…"), hangUntilAbort({ usage })]]);
    const controller = new AbortController();
    const stream = ai.proposeRecipes(proposeInput, { signal: controller.signal });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();

    const pending = rejection(iterator.next());
    let settled = false;
    void pending.then(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    controller.abort();
    const error = await pending;

    expect(error).toBeInstanceOf(AiClientError);
    expect(error).toMatchObject({ kind: "aborted", usage });
  });

  it("fails as aborted at once when the signal is already aborted", async () => {
    const ai = createFakeAiClient([[hangUntilAbort()]]);

    const error = await rejection(
      collect(ai.proposeRecipes(proposeInput, { signal: AbortSignal.abort() })),
    );

    expect(error).toMatchObject({ kind: "aborted" });
  });

  it("waits on delay in fake time", async () => {
    vi.useFakeTimers();
    const ai = createFakeAiClient([[delay(25_000), text("Por fin"), done()]]);
    const events: AiClientEvent[] = [];
    const consumed = (async () => {
      for await (const event of ai.proposeRecipes(proposeInput, {
        signal: new AbortController().signal,
      })) {
        events.push(event);
      }
    })();

    await vi.advanceTimersByTimeAsync(24_999);
    expect(events).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await consumed;
    expect(events.map((event) => event.type)).toEqual(["text", "done"]);
  });
});
