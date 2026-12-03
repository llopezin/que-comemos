// The Usage Limit in the UI (matrix row 10): our 429 keeps its scope all the
// way to the amber banner. Each test runs the real in-process app, whose
// daily budget is spent or set to nothing.
import { act, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakeAiClient,
  done,
  fail,
  output,
  text,
  type Script,
} from "../../test/support/fake-ai-client";
import { cards, success } from "../../test/support/scenarios";
import type { Usage } from "../server/ai-client";
import { renderApp, type RenderAppOptions } from "../../test/support/render-app";
import { loadConfig } from "../server/config";
import type { AppDeps } from "../server/deps";
import { ADAPTATIONS_PATH } from "../shared/adaptations";
import { PROPOSALS_PATH } from "../shared/proposals";
import { FAVOURITES_KEY } from "./favourites-storage";

const PERSON_COPY = "Has llegado al límite de uso de hoy. Vuelve a partir de las 00:00.";
const IP_COPY = "Demasiadas peticiones seguidas; espera unos minutos.";

/** Midday in Madrid (UTC+1 in January), on both the server's and the browser's clock. */
const T0 = new Date("2026-01-15T11:00:00Z");
/** 00:00 on 16 January in Madrid: when the day's budget resets. */
const NEXT_MIDNIGHT = new Date("2026-01-15T23:00:00Z");

type Person = ReturnType<typeof userEvent.setup>;

/**
 * A chat call that spends the day: 500,000 output tokens on claude-haiku-5-5
 * at $0.50 per million is $0.25, the default cap.
 */
const SPENDS_THE_DAY: Usage = {
  inputTokens: 0,
  outputTokens: 500_000,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/** The in-process app on the test's clock, with a daily budget of `dailyUsd`. */
function renderWithBudget(
  dailyUsd: number,
  scripts: readonly Script[] = [],
  options: RenderAppOptions = {},
) {
  const base = loadConfig({ NODE_ENV: "test" });
  const ai = createFakeAiClient(scripts);
  const deps: Partial<AppDeps> = {
    config: { ...base, usageLimit: { ...base.usageLimit, dailyUsd } },
    clock: { now: () => new Date(Date.now()) },
    aiClientFactory: () => ai,
  };
  return renderApp({ ...options, deps: { ...deps, ...options.deps } });
}

const list = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Lo que tienes" });
const proponer = () => screen.getByRole<HTMLButtonElement>("button", { name: "Proponer" });
const messageField = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Tu mensaje" });
const enviar = () => screen.getByRole<HTMLButtonElement>("button", { name: "Enviar" });
const chat = () => screen.getByRole("log", { name: "Chat de la receta" });
const header = () => within(screen.getByRole("banner"));
const favouritesChip = () => header().getByRole("button", { name: /^☆ Favoritas/ });
const shoppingListChip = () => header().getByRole("button", { name: /^🛒 Lista/ });
const panel = (name: string) => screen.getByRole("region", { name });

/** Proposes from the success scenario's list and opens the Tortilla card. */
async function openTortilla() {
  await person.type(list(), success.ingredients);
  await person.click(proponer());
  await screen.findByRole("list", { name: "Propuestas" });
  await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));
}

async function sendMessage(message: string) {
  await person.click(messageField());
  await person.paste(message);
  await person.click(enviar());
}

let person: Person;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(T0);
  person = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Moves both clocks to just before, then to, the budget's reset. */
function advanceTo(time: Date) {
  act(() => {
    vi.advanceTimersByTime(time.getTime() - Date.now());
  });
}

describe("a Person at their Usage Limit", () => {
  it("on Proponer: the person copy with 00:00, Proponer disabled until the reset, the list kept, sent once", async () => {
    const { requests } = renderWithBudget(0);
    const proposalPosts = () =>
      requests.filter((r) => r.method === "POST" && r.path === PROPOSALS_PATH);

    await person.type(list(), "huevos");
    await person.click(proponer());

    const banner = await screen.findByText(PERSON_COPY);
    expect(banner.closest("[role=alert]")?.className).toContain("amber");
    expect(screen.queryByText(IP_COPY)).toBeNull();
    expect(proponer().disabled).toBe(true);
    expect(list().value).toBe("huevos");
    await person.click(proponer());
    advanceTo(new Date(NEXT_MIDNIGHT.getTime() - 1000));
    expect(proponer().disabled).toBe(true);
    expect(proposalPosts()).toHaveLength(1);

    advanceTo(NEXT_MIDNIGHT);

    expect(proponer().disabled).toBe(false);
    expect(screen.queryByText(PERSON_COPY)).toBeNull();
    expect(proposalPosts()).toHaveLength(1);
  });

  it("on a chat turn: the banner, Enviar and Reintentar disabled, the draft kept", async () => {
    // The first turn is cut after some text and spends the day; the second is refused.
    const { requests } = renderWithBudget(0.25, [
      ...success.scripts,
      [text("Sí, pue"), fail("stream_interrupted", { usage: SPENDS_THE_DAY })],
    ]);
    const chatPosts = () => requests.filter((r) => r.path === ADAPTATIONS_PATH);
    await openTortilla();
    await sendMessage("¿Puedo congelarla?");
    await within(chat()).findByText("Sí, pue");

    await person.clear(messageField());
    await sendMessage("¿Lleva horno?");

    await screen.findByText(PERSON_COPY);
    expect(enviar().disabled).toBe(true);
    expect(proponer().disabled).toBe(true);
    const reintentar = within(chat()).getByRole<HTMLButtonElement>("button", {
      name: "Reintentar",
    });
    expect(reintentar.disabled).toBe(true);
    expect(messageField().value).toBe("¿Lleva horno?");
    expect(chatPosts()).toHaveLength(2);

    advanceTo(NEXT_MIDNIGHT);

    expect(enviar().disabled).toBe(false);
    expect(reintentar.disabled).toBe(false);
    expect(screen.queryByText(PERSON_COPY)).toBeNull();
    expect(chatPosts()).toHaveLength(2);
  });

  it("keeps the shopping list and Favourites fully usable", async () => {
    // The first proposal spends the day: 30,000 output tokens on claude-sonnet-5-5 is $0.30.
    renderWithBudget(0.25, [
      [
        output({ cards: [cards.tortilla, cards.revuelto] }),
        done({ usage: { ...SPENDS_THE_DAY, outputTokens: 30_000 } }),
      ],
    ]);
    await openTortilla();
    await person.click(screen.getByRole("button", { name: "☆ Guardar" }));
    await person.click(proponer());
    await screen.findByText(PERSON_COPY);

    // The opened Favourite: its 🛒 button adds, while Enviar waits for the reset.
    await person.click(favouritesChip());
    await person.click(
      within(panel("Favoritas")).getByRole("button", { name: "Abrir Tortilla de patatas" }),
    );
    expect(enviar().disabled).toBe(true);
    await person.click(screen.getByRole("button", { name: "🛒 Añadir lo que falta a la lista" }));

    await person.click(shoppingListChip());
    const [firstItem] = within(panel("Lista de la compra")).getAllByRole<HTMLInputElement>(
      "checkbox",
    );
    if (firstItem === undefined) throw new Error("the shopping list is empty");
    await person.click(firstItem);
    expect(firstItem.checked).toBe(true);

    await person.click(favouritesChip());
    await person.click(
      within(panel("Favoritas")).getByRole("button", { name: "Quitar Tortilla de patatas" }),
    );
    expect(favouritesChip().textContent).toBe("☆ Favoritas (0)");
    screen.getByText(PERSON_COPY);
  });

  it("after an earlier IP limit, takes the later reset and its copy from a chat turn", async () => {
    let proposalPosts = 0;
    const inAMinute = new Date(T0.getTime() + 60_000);
    renderWithBudget(
      0.25,
      [
        [
          output({ cards: [cards.tortilla, cards.revuelto] }),
          done({ usage: { ...SPENDS_THE_DAY, outputTokens: 30_000 } }),
        ],
      ],
      {
        // The second proposal meets the IP floor, for a minute.
        network: (request, forward) => {
          if (new URL(request.url).pathname !== PROPOSALS_PATH) return forward(request);
          if (++proposalPosts === 1) return forward(request);
          const body = { error: "usage_limit", scope: "ip", resetAt: inAMinute.toISOString() };
          return Promise.resolve(Response.json(body, { status: 429 }));
        },
      },
    );
    await openTortilla();
    await person.click(screen.getByRole("button", { name: "☆ Guardar" }));
    await person.click(proponer());
    await screen.findByText(IP_COPY);
    advanceTo(inAMinute);
    expect(screen.queryByText(IP_COPY)).toBeNull();

    await person.click(favouritesChip());
    await person.click(
      within(panel("Favoritas")).getByRole("button", { name: "Abrir Tortilla de patatas" }),
    );
    await sendMessage("¿Puedo congelarla?");

    await screen.findByText(PERSON_COPY);
    expect(screen.queryByText(IP_COPY)).toBeNull();
    advanceTo(new Date(NEXT_MIDNIGHT.getTime() - 1000));
    screen.getByText(PERSON_COPY);
    expect(enviar().disabled).toBe(true);
    expect(proponer().disabled).toBe(true);
  });

  it("with a chat limit and a proposals limit both active, the later reset picks the copy", async () => {
    let proposalPosts = 0;
    let answerProposals: (response: Response) => void = () => {};
    renderWithBudget(
      0.25,
      [
        [
          output({ cards: [cards.tortilla, cards.revuelto] }),
          done({ usage: { ...SPENDS_THE_DAY, outputTokens: 30_000 } }),
        ],
      ],
      {
        // The second proposal is held, to be answered by the IP floor later.
        network: (request, forward) => {
          if (new URL(request.url).pathname !== PROPOSALS_PATH) return forward(request);
          if (++proposalPosts === 1) return forward(request);
          return new Promise((resolve) => (answerProposals = resolve));
        },
      },
    );
    await openTortilla();
    await person.click(screen.getByRole("button", { name: "☆ Guardar" }));
    await person.click(proponer());

    await person.click(favouritesChip());
    await person.click(
      within(panel("Favoritas")).getByRole("button", { name: "Abrir Tortilla de patatas" }),
    );
    await sendMessage("¿Puedo congelarla?");
    await screen.findByText(PERSON_COPY);

    const inAMinute = new Date(Date.now() + 60_000);
    const body = { error: "usage_limit", scope: "ip", resetAt: inAMinute.toISOString() };
    await act(async () => {
      answerProposals(Response.json(body, { status: 429 }));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    screen.getByText(PERSON_COPY);
    expect(screen.queryByText(IP_COPY)).toBeNull();
    advanceTo(new Date(inAMinute.getTime() + 1000));
    screen.getByText(PERSON_COPY);
    expect(enviar().disabled).toBe(true);
  });

  it("disables the failed proposals' Reintentar too, and never sends it", async () => {
    // A stored Favourite to chat on, and a proposal that fails having spent the day.
    const tortilla = { ...cards.tortilla, allergens: ["eggs"] };
    localStorage.setItem(
      FAVOURITES_KEY,
      JSON.stringify([{ id: "fav-1", savedAt: "2026-01-14T10:00:00.000Z", card: tortilla }]),
    );
    const { requests } = renderWithBudget(0.25, [
      [fail("overloaded", { usage: { ...SPENDS_THE_DAY, outputTokens: 30_000 }, attempts: 3 })],
    ]);
    const proposalPosts = () =>
      requests.filter((r) => r.method === "POST" && r.path === PROPOSALS_PATH);
    await person.type(list(), "huevos");
    await person.click(proponer());
    await screen.findByRole("button", { name: "Reintentar" });

    await person.click(favouritesChip());
    await person.click(
      within(panel("Favoritas")).getByRole("button", { name: "Abrir Tortilla de patatas" }),
    );
    await sendMessage("¿Puedo congelarla?");
    await screen.findByText(PERSON_COPY);
    await person.click(screen.getByRole("button", { name: "Volver" }));

    const reintentar = screen.getByRole<HTMLButtonElement>("button", { name: "Reintentar" });
    expect(reintentar.disabled).toBe(true);
    await person.click(reintentar);
    expect(proposalPosts()).toHaveLength(1);

    advanceTo(NEXT_MIDNIGHT);

    expect(reintentar.disabled).toBe(false);
    expect(proposalPosts()).toHaveLength(1);
  });
});

describe("a Person at the IP floor", () => {
  it("reads the IP copy, not the person copy", async () => {
    const base = loadConfig({ NODE_ENV: "test" });
    renderWithBudget(0.25, [...success.scripts], {
      deps: { config: { ...base, ipFloor: { ...base.ipFloor, limit: 1 } } },
    });
    await openTortilla();

    await person.click(proponer());

    const banner = await screen.findByText(IP_COPY);
    expect(banner.closest("[role=alert]")?.className).toContain("amber");
    expect(screen.queryByText(PERSON_COPY)).toBeNull();
    expect(proponer().disabled).toBe(true);
  });
});
