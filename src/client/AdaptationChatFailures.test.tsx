// The Adaptation Chat's degraded states (rows 3, 4, 5 and 8, chat side, and
// the 429 and 503): each has its own copy and place, the card is never
// touched, and the typed message is kept.
import { act, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeAiClient,
  done,
  text,
  type FakeAiCall,
  type Script,
} from "../../test/support/fake-ai-client";
import { renderApp, type RenderAppOptions } from "../../test/support/render-app";
import {
  chatAiClientFailure,
  chatCutAfterText,
  chatEmpty,
  chatFailsAfterText,
  chatRefusal,
  success,
} from "../../test/support/scenarios";
import { MissingApiKeyError } from "../server/ai-client-factory";
import { ADAPTATIONS_PATH } from "../shared/adaptations";

const OVERLOADED = "Claude está saturado ahora mismo. Tu mensaje sigue aquí: prueba otra vez.";
const TIMEOUT =
  "Claude no ha respondido a tiempo y hemos cancelado la petición. Tu mensaje sigue aquí.";
const REFUSAL = "Claude no ha respondido a esto. Prueba a pedirlo de otra forma.";
const GENERIC = "No hemos podido completar la petición. Tu mensaje sigue aquí.";
const CUT = "Se cortó la conexión. La respuesta está incompleta.";
const LIMIT = "Demasiadas peticiones seguidas; espera unos minutos.";

const MESSAGE = "¿Puedo congelarla?";

type Person = ReturnType<typeof userEvent.setup>;

/** Proposes, opens the Tortilla card, and queues the chat scripts after the proposals one. */
async function openTortilla(
  chatScripts: readonly Script[],
  options: RenderAppOptions & { person?: Person } = {},
) {
  const person = options.person ?? userEvent.setup();
  const ai = createFakeAiClient([...success.scripts, ...chatScripts]);
  const rendered = renderApp({ ...options, deps: { aiClientFactory: () => ai, ...options.deps } });
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), success.ingredients);
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  await screen.findByRole("list", { name: "Propuestas" });
  await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));
  return { person, ai, ...rendered };
}

const messageField = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Tu mensaje" });
const chat = () => screen.getByRole("log", { name: "Chat de la receta" });
const enviar = () => screen.getByRole<HTMLButtonElement>("button", { name: "Enviar" });

async function sendMessage(person: Person, message = MESSAGE) {
  await person.click(messageField());
  await person.paste(message);
  await person.click(enviar());
}

/** The AI Client's adaptRecipe calls, in order. */
function chatCalls(calls: readonly FakeAiCall[]) {
  return calls.flatMap((call) => (call.method === "adaptRecipe" ? [call] : []));
}

/** The card is still the original Tortilla. */
function expectCardUntouched() {
  const card = screen.getByRole("tabpanel", { name: "Tortilla de patatas" });
  within(card).getByRole("heading", { name: "Tortilla de patatas" });
  within(card).getByText("35 min");
}

/** The app message holding `copy`, once it shows in the chat. */
async function findAppMessage(copy: string): Promise<HTMLElement> {
  const message = await within(chat()).findByText(copy);
  const bubble = message.closest<HTMLElement>(".chat-app");
  if (bubble === null) throw new Error(`"${copy}" is not an app message`);
  return bubble;
}

describe("Claude overloaded or too slow (rows 3 and 4, chat side)", () => {
  it.each([
    ["Claude stays overloaded", "overloaded", OVERLOADED],
    ["Claude is rate limited", "rate_limited", OVERLOADED],
    ["Claude times out", "timeout", TIMEOUT],
    ["the stream stalls", "stalled", TIMEOUT],
  ] as const)(
    "shows an app message with Reintentar when %s, keeps the card and the typed message",
    async (_case, failure, copy) => {
      const { person } = await openTortilla(chatAiClientFailure(failure).scripts);

      await sendMessage(person);

      const app = await findAppMessage(copy);
      within(app).getByRole("button", { name: "Reintentar" });
      within(chat()).getByText(MESSAGE);
      expect(messageField().value).toBe(MESSAGE);
      expectCardUntouched();
      expect(enviar().disabled).toBe(false);
    },
  );

  it("re-sends the same message on Reintentar, with the same window, and empties the field", async () => {
    const { person, ai } = await openTortilla([
      [text("Para 6."), done()],
      ...chatAiClientFailure("overloaded").scripts,
      [text("Sí, puedes congelarla."), done()],
    ]);
    await sendMessage(person, "para 6 personas");
    await within(chat()).findByText("Para 6.");
    await sendMessage(person);
    const app = await findAppMessage(OVERLOADED);

    await person.click(within(app).getByRole("button", { name: "Reintentar" }));

    await within(chat()).findByText("Sí, puedes congelarla.");
    const calls = chatCalls(ai.calls);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.input).toEqual(calls[1]?.input);
    expect(calls[2]?.input).toMatchObject({
      request: MESSAGE,
      window: [
        { role: "person", text: "para 6 personas" },
        { role: "assistant", text: "Para 6." },
      ],
    });
    expect(messageField().value).toBe("");
    expect(within(chat()).queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  it("keeps the text that arrived before a stall, leaves it out of the next window, and offers one Reintentar", async () => {
    const { person, ai } = await openTortilla([
      ...chatFailsAfterText("stalled").scripts,
      [text("No lleva horno."), done()],
    ]);
    await sendMessage(person);
    await findAppMessage(TIMEOUT);
    within(chat()).getByText("Sí, pue");
    expect(within(chat()).getAllByRole("button", { name: "Reintentar" })).toHaveLength(1);
    expect(within(chat()).queryByText(CUT)).toBeNull();

    await person.clear(messageField());
    await sendMessage(person, "¿Lleva horno?");

    await within(chat()).findByText("No lleva horno.");
    expect(chatCalls(ai.calls)[1]?.input).toMatchObject({
      request: "¿Lleva horno?",
      window: [{ role: "person", text: MESSAGE }],
    });
  });

  it("doesn't overwrite a new message the Person typed while the turn was in flight", async () => {
    let answer: (response: Response) => void = () => {};
    const { person } = await openTortilla([], {
      network: (request, forward) =>
        new URL(request.url).pathname === ADAPTATIONS_PATH
          ? new Promise((resolve) => (answer = resolve))
          : forward(request),
    });
    await sendMessage(person);
    await screen.findByRole("button", { name: "■ Detener" });
    await person.type(messageField(), "otra cosa");

    answer(
      new Response('event: error\ndata: {"kind":"overloaded"}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    await findAppMessage(OVERLOADED);
    expect(messageField().value).toBe("otra cosa");
  });
});

describe("a refusal or an empty reply (row 8, chat side)", () => {
  it.each([
    ["a refusal", chatRefusal.scripts],
    ["an empty reply", chatEmpty.scripts],
  ])(
    "shows the refusal copy without Reintentar for %s, keeping the card",
    async (_case, scripts) => {
      const { person, ai } = await openTortilla(scripts);

      await sendMessage(person);

      const app = await findAppMessage(REFUSAL);
      expect(within(app).queryByRole("button", { name: "Reintentar" })).toBeNull();
      expect(within(chat()).queryByRole("button", { name: "Reintentar" })).toBeNull();
      expectCardUntouched();
      expect(chatCalls(ai.calls)).toHaveLength(1);
      expect(enviar().disabled).toBe(false);
    },
  );
});

describe("a cut stream (row 5, chat side)", () => {
  it("keeps the partial text in the dashed bubble with the cut note, and Reintentar re-sends without it in the window", async () => {
    const { person, ai } = await openTortilla([
      [text("Para 6."), done()],
      ...chatCutAfterText.scripts,
      [text("Sí, puedes congelarla."), done()],
    ]);
    await sendMessage(person, "para 6 personas");
    await within(chat()).findByText("Para 6.");
    await sendMessage(person);

    const note = await within(chat()).findByText(CUT);
    const bubble = note.closest<HTMLElement>(".chat-bubble");
    if (bubble === null) throw new Error("no cut bubble");
    expect(bubble.classList.contains("chat-incomplete")).toBe(true);
    within(bubble).getByText("Sí, pue");
    expectCardUntouched();

    await person.click(within(bubble).getByRole("button", { name: "Reintentar" }));

    await within(chat()).findByText("Sí, puedes congelarla.");
    const calls = chatCalls(ai.calls);
    expect(calls[2]?.input).toMatchObject({
      request: MESSAGE,
      window: [
        { role: "person", text: "para 6 personas" },
        { role: "assistant", text: "Para 6." },
      ],
    });
    // The cut reply stays on screen, but its Reintentar is gone: only the latest turn has one.
    within(chat()).getByText("Sí, pue");
    expect(within(chat()).queryByRole("button", { name: "Reintentar" })).toBeNull();
  });
});

describe("the server has no API key: a 503 (chat side)", () => {
  it("shows the generic app message with Reintentar, keeps the card and the message, and Reintentar sends again", async () => {
    let chatBuilds = 0;
    const ai = createFakeAiClient(success.scripts);
    const { person } = await openTortilla([], {
      deps: {
        aiClientFactory: () => {
          // The first build serves the proposals; every chat turn finds no key.
          if (ai.calls.length === 0) return ai;
          chatBuilds += 1;
          throw new MissingApiKeyError("ANTHROPIC_API_KEY");
        },
      },
    });

    await sendMessage(person);

    const app = await findAppMessage(GENERIC);
    expect(messageField().value).toBe(MESSAGE);
    expectCardUntouched();

    await person.click(within(app).getByRole("button", { name: "Reintentar" }));
    await expect.poll(() => chatBuilds).toBe(2);
    await expect.poll(() => within(chat()).getAllByText(GENERIC)).toHaveLength(2);
    expect(within(chat()).getAllByRole("button", { name: "Reintentar" })).toHaveLength(1);
  });

  it("shows the same, with no empty dashed bubble, when the server fails without SSE", async () => {
    const { person } = await openTortilla([], {
      network: (request, forward) =>
        new URL(request.url).pathname === ADAPTATIONS_PATH
          ? Promise.resolve(new Response("Bad Gateway", { status: 502 }))
          : forward(request),
    });

    await sendMessage(person);

    const app = await findAppMessage(GENERIC);
    within(app).getByRole("button", { name: "Reintentar" });
    expect(messageField().value).toBe(MESSAGE);
    expect(chat().querySelector(".chat-incomplete")).toBeNull();
    expect(within(chat()).queryByText(CUT)).toBeNull();
  });

  it("shows the same on a network error", async () => {
    const { person } = await openTortilla([], {
      network: (request, forward) =>
        new URL(request.url).pathname === ADAPTATIONS_PATH
          ? Promise.reject(new TypeError("fetch failed"))
          : forward(request),
    });

    await sendMessage(person);

    const app = await findAppMessage(GENERIC);
    within(app).getByRole("button", { name: "Reintentar" });
    expect(messageField().value).toBe(MESSAGE);
  });
});

describe("our 429 on a chat message, the IP floor", () => {
  const T0 = new Date("2026-01-01T10:00:00Z").getTime();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the amber banner, keeps the message and disables Proponer and Enviar until resetAt, sending once", async () => {
    const person = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    let chatFetches = 0;
    await openTortilla([], {
      person,
      network: (request, forward) => {
        if (new URL(request.url).pathname !== ADAPTATIONS_PATH) return forward(request);
        chatFetches++;
        const resetAt = new Date(T0 + 60_000).toISOString();
        return Promise.resolve(
          Response.json({ error: "usage_limit", scope: "ip", resetAt }, { status: 429 }),
        );
      },
    });
    const proponer = () => screen.getByRole<HTMLButtonElement>("button", { name: "Proponer" });

    await sendMessage(person);

    const banner = await screen.findByText(LIMIT);
    expect(banner.closest("[role=alert]")?.className).toContain("amber");
    expect(enviar().disabled).toBe(true);
    expect(proponer().disabled).toBe(true);
    expect(messageField().value).toBe(MESSAGE);
    expect(chat().children).toHaveLength(0);
    expectCardUntouched();
    await person.click(enviar());
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(enviar().disabled).toBe(true);
    expect(chatFetches).toBe(1);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(enviar().disabled).toBe(false);
    expect(proponer().disabled).toBe(false);
    expect(screen.queryByText(LIMIT)).toBeNull();
    expect(messageField().value).toBe(MESSAGE);
    expect(chatFetches).toBe(1);
  });
  it("disables the latest Reintentar too until resetAt", async () => {
    const person = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    let chatFetches = 0;
    await openTortilla(chatAiClientFailure("overloaded").scripts, {
      person,
      network: (request, forward) => {
        if (new URL(request.url).pathname !== ADAPTATIONS_PATH) return forward(request);
        chatFetches++;
        if (chatFetches === 1) return forward(request);
        const resetAt = new Date(T0 + 60_000).toISOString();
        return Promise.resolve(
          Response.json({ error: "usage_limit", scope: "ip", resetAt }, { status: 429 }),
        );
      },
    });
    await sendMessage(person);
    const app = await findAppMessage(OVERLOADED);
    const reintentar = () =>
      within(app).getByRole<HTMLButtonElement>("button", { name: "Reintentar" });
    expect(reintentar().disabled).toBe(false);
    await person.clear(messageField());

    await sendMessage(person, "para 6 personas");

    await screen.findByText(LIMIT);
    expect(reintentar().disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(reintentar().disabled).toBe(false);
  });
});

describe("a 400 on the card, the window or the allergies", () => {
  const REJECTED = "No hemos podido enviar tu mensaje. Prueba a elegir la receta otra vez.";

  it.each(["card", "window", "allergies"] as const)(
    "shows an app message without Reintentar when the server refuses the %s, and keeps the message in the field",
    async (field) => {
      const { person } = await openTortilla([], {
        network: (request, forward) =>
          new URL(request.url).pathname === ADAPTATIONS_PATH
            ? Promise.resolve(
                Response.json({ error: "validation", field, reason: "invalid" }, { status: 400 }),
              )
            : forward(request),
      });

      await sendMessage(person);

      const app = await findAppMessage(REJECTED);
      expect(within(app).queryByRole("button", { name: "Reintentar" })).toBeNull();
      expect(messageField().value).toBe(MESSAGE);
      expectCardUntouched();
    },
  );
});

describe("a text-only reply cut off at max_tokens", () => {
  it("shows it as incomplete, with Reintentar, and leaves it out of the next window", async () => {
    const { person, ai } = await openTortilla([
      [text("Sí, puedes conge"), done({ stopReason: "max_tokens" })],
      [text("Vale."), done()],
    ]);
    await sendMessage(person);

    const cut = await within(chat()).findByText(CUT);
    const bubble = cut.closest<HTMLElement>(".chat-bubble");
    if (bubble === null) throw new Error("no cut bubble");
    within(bubble).getByText(/Sí, puedes conge/);
    within(bubble).getByRole("button", { name: "Reintentar" });
    await person.clear(messageField());
    await sendMessage(person, "gracias");

    await within(chat()).findByText("Vale.");
    expect(chatCalls(ai.calls)[1]?.input).toMatchObject({
      window: [{ role: "person", text: MESSAGE }],
    });
  });
});
