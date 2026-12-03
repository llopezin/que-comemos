import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { PROFILE_ENTRY_LABELS } from "../shared/allergens";
import {
  injection,
  noSafeRecipes,
  someDiscarded,
  success,
  type ProposalsScenario,
} from "../../test/support/scenarios";

function renderWithAi(scripts: readonly Script[] = []) {
  const ai = createFakeAiClient(scripts);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  const posts = () => rendered.requests.filter((request) => request.method === "POST");
  return { ai, posts, ...rendered };
}

const list = () => screen.getByRole("textbox", { name: "Lo que tienes" });
const proponer = () => screen.getByRole("button", { name: "Proponer" });

describe("proposing from an Ingredient List (row 1)", () => {
  it("shows a mini-card per proposal: name, time, servings, what's missing and allergens", async () => {
    const person = userEvent.setup();
    renderWithAi(success.scripts);

    await person.type(list(), "huevos, patatas, arroz, tomate triturado");
    await person.click(proponer());

    const proposals = await screen.findByRole("list", { name: "Propuestas" });
    const items = within(proposals).getAllByRole("listitem");
    expect(items.map((item) => within(item).getByRole("heading").textContent)).toEqual([
      "Tortilla de patatas",
      "Arroz con tomate y huevo",
      "Revuelto de champiñones",
    ]);
    const tortilla = items[0];
    if (tortilla === undefined) throw new Error("no tortilla card");
    within(tortilla).getByText("35 min");
    within(tortilla).getByText("2 raciones");
    within(tortilla).getByText("Te falta: aceite de oliva, sal");
    within(tortilla).getByText("Alérgenos: Huevo");
    const revuelto = items[2];
    if (revuelto === undefined) throw new Error("no revuelto card");
    within(revuelto).getByText("Alérgenos: Huevo, Leche");
  });

  it("sends the list as typed and keeps it after the proposals arrive", async () => {
    const person = userEvent.setup();
    const { ai } = renderWithAi(success.scripts);

    await person.type(list(), "huevos, patatas");
    await person.click(proponer());
    await screen.findByRole("list", { name: "Propuestas" });

    expect(ai.calls).toMatchObject([
      { method: "proposeRecipes", input: { ingredientList: "huevos, patatas" } },
    ]);
    expect((list() as HTMLTextAreaElement).value).toBe("huevos, patatas");
  });
});

describe("the Ingredient List field", () => {
  it("counts code points live as n/1000", async () => {
    const person = userEvent.setup();
    renderWithAi();
    screen.getByText("0/1000");

    await person.type(list(), "piñón");

    screen.getByText("5/1000");
  });

  it("turns the counter red past the cap", async () => {
    const person = userEvent.setup();
    renderWithAi();

    await person.click(list());
    await person.paste("a".repeat(1000));
    expect(screen.getByText("1000/1000").className).not.toContain("over-cap");

    await person.paste("a");
    expect(screen.getByText("1001/1000").className).toContain("over-cap");
  });

  it("asks for an ingredient on an empty or blank list, and sends nothing", async () => {
    const person = userEvent.setup();
    const { posts } = renderWithAi();

    await person.click(proponer());
    screen.getByText("Escribe al menos un ingrediente.");

    await person.type(list(), "   ");
    await person.click(proponer());
    screen.getByText("Escribe al menos un ingrediente.");

    expect(posts()).toEqual([]);
  });

  it("shows the server's too-long answer in the same place", async () => {
    const person = userEvent.setup();
    const { ai, posts } = renderWithAi();

    await person.click(list());
    await person.paste("a".repeat(1001));
    await person.click(proponer());

    await screen.findByText(
      "La lista es demasiado larga (1001/1000 caracteres). Recórtala un poco.",
    );
    await waitFor(() => {
      expect(posts()).toEqual([{ method: "POST", path: "/api/proposals" }]);
    });
    expect(ai.calls).toEqual([]);
  });

  it("clears the inline message once the list is edited", async () => {
    const person = userEvent.setup();
    renderWithAi();

    await person.click(proponer());
    screen.getByText("Escribe al menos un ingrediente.");
    await person.type(list(), "huevos");
    expect(screen.queryByText("Escribe al menos un ingrediente.")).toBeNull();

    await person.clear(list());
    await person.paste("a".repeat(1001));
    await person.click(proponer());
    await screen.findByText(/^La lista es demasiado larga/);
    await person.type(list(), "{Backspace}");
    expect(screen.queryByText(/^La lista es demasiado larga/)).toBeNull();
  });
});

async function proposeScenario(scenario: ProposalsScenario) {
  const person = userEvent.setup();
  const rendered = renderWithAi(scenario.scripts);
  const profile = screen.getByRole("region", { name: "Alergias e intolerancias" });
  for (const id of scenario.allergies) {
    await person.click(within(profile).getByRole("checkbox", { name: PROFILE_ENTRY_LABELS[id] }));
  }
  await person.type(list(), scenario.ingredients);
  await person.click(proponer());
  return { person, ...rendered };
}

const shownNames = (proposals: HTMLElement) =>
  within(proposals)
    .getAllByRole("listitem")
    .map((item) => within(item).getByRole("heading").textContent);

describe("allergen-violating recipes (row 7)", () => {
  it("says how many recipes were discarded, in the plural, above the safe cards", async () => {
    await proposeScenario(someDiscarded);

    const proposals = await screen.findByRole("list", { name: "Propuestas" });
    expect(shownNames(proposals)).toEqual(["Tortilla de patatas"]);
    const notice = screen.getByText(
      "Hemos descartado 2 recetas que no encajaban con tu perfil de alergias.",
    );
    expect(
      notice.compareDocumentPosition(proposals) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says it in the singular for one", async () => {
    await proposeScenario(injection);

    const proposals = await screen.findByRole("list", { name: "Propuestas" });
    expect(shownNames(proposals)).toEqual(["Arroz con tomate y huevo"]);
    screen.getByText("Hemos descartado 1 receta que no encajaba con tu perfil de alergias.");
  });

  it("shows no notice when nothing was discarded", async () => {
    const person = userEvent.setup();
    renderWithAi(success.scripts);

    await person.type(list(), success.ingredients);
    await person.click(proponer());
    await screen.findByRole("list", { name: "Propuestas" });

    expect(screen.queryByText(/^Hemos descartado/)).toBeNull();
  });

  it("shows the empty state when nothing safe is left, and its action focuses the list", async () => {
    const { person } = await proposeScenario(noSafeRecipes);

    await screen.findByText(
      "No hemos encontrado recetas seguras con estos ingredientes para tu perfil.",
    );
    expect(screen.queryByRole("list", { name: "Propuestas" })).toBeNull();
    expect(screen.queryByText(/^Hemos descartado/)).toBeNull();

    await person.click(screen.getByRole("button", { name: "Editar la lista" }));

    expect(document.activeElement).toBe(list());
    expect((list() as HTMLTextAreaElement).value).toBe(noSafeRecipes.ingredients);
  });
});

describe("our 429, the IP floor", () => {
  const T0 = new Date("2026-01-01T10:00:00Z").getTime();
  const BANNER = "Demasiadas peticiones seguidas; espera unos minutos.";

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the amber banner, keeps the list and disables Proponer until resetAt, sending once", async () => {
    const person = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    let proposalFetches = 0;
    renderApp({
      network: (request, forward) => {
        if (request.method !== "POST") return forward(request);
        proposalFetches++;
        const resetAt = new Date(T0 + 60_000).toISOString();
        return Promise.resolve(
          Response.json({ error: "usage_limit", scope: "ip", resetAt }, { status: 429 }),
        );
      },
    });

    await person.type(list(), "huevos");
    await person.click(proponer());

    const banner = await screen.findByText(BANNER);
    expect(banner.closest("[role=alert]")?.className).toContain("amber");
    expect((proponer() as HTMLButtonElement).disabled).toBe(true);
    expect((list() as HTMLTextAreaElement).value).toBe("huevos");
    await person.click(proponer());
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect((proponer() as HTMLButtonElement).disabled).toBe(true);
    expect(proposalFetches).toBe(1);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect((proponer() as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(proposalFetches).toBe(1);
  });
});
