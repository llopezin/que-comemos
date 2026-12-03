import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { success } from "../../test/support/scenarios";

const DISCLAIMER = "Información orientativa. Revisa siempre las etiquetas de los productos.";

async function proposeSuccess() {
  const person = userEvent.setup();
  const ai = createFakeAiClient(success.scripts);
  renderApp({ deps: { aiClientFactory: () => ai } });
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), success.ingredients);
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  const grid = await screen.findByRole("list", { name: "Propuestas" });
  return { person, grid };
}

const texts = (elements: readonly HTMLElement[]) => elements.map((el) => el.textContent);

function column(card: HTMLElement, heading: string) {
  const region = within(card).getByRole("region", { name: heading });
  return texts(within(region).getAllByRole("listitem"));
}

describe("the full Recipe Card (row 1)", () => {
  it("shows the disclaimer once, above the proposals grid", async () => {
    const { grid } = await proposeSuccess();

    const disclaimers = screen.getAllByText(DISCLAIMER);
    expect(disclaimers).toHaveLength(1);
    const [disclaimer] = disclaimers;
    if (disclaimer === undefined) throw new Error("no disclaimer");
    expect(
      disclaimer.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("opens a mini-card as the full card: Have / Missing, steps in order, allergens and disclaimer", async () => {
    const { person } = await proposeSuccess();

    await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));

    const card = screen.getByRole("tabpanel", { name: "Tortilla de patatas" });
    within(card).getByRole("heading", { name: "Tortilla de patatas" });
    within(card).getByText("35 min");
    within(card).getByText("2 raciones");
    expect(column(card, "Tienes (2)")).toEqual(["huevos — 4 unidades", "patatas — 500 g"]);
    expect(column(card, "Te falta (2)")).toEqual(["aceite de oliva — 100 ml", "sal — 1 pizca"]);
    const steps = within(card).getByRole("list", { name: "Pasos" });
    expect(steps.tagName).toBe("OL");
    expect(texts(within(steps).getAllByRole("listitem"))).toEqual([
      "Pela y corta las patatas en láminas finas.",
      "Fríelas en el aceite a fuego medio hasta que estén tiernas.",
      "Bate los huevos, mézclalos con las patatas y cuaja la tortilla por los dos lados.",
    ]);
    const allergens = within(card).getByRole("region", { name: "Alérgenos" });
    within(allergens).getByText("Huevo");
    within(allergens).getByText(DISCLAIMER);
    expect(screen.getAllByText(DISCLAIMER)).toHaveLength(1);
  });

  it("switches between the proposals with the tab row", async () => {
    const { person } = await proposeSuccess();
    await person.click(screen.getByRole("button", { name: "Arroz con tomate y huevo" }));

    const tabs = screen.getByRole("tablist", { name: "Propuestas" });
    expect(texts(within(tabs).getAllByRole("tab"))).toEqual([
      "Tortilla de patatas",
      "Arroz con tomate y huevo",
      "Revuelto de champiñones",
    ]);
    expect(within(tabs).getByRole("tab", { name: "Arroz con tomate y huevo" }).ariaSelected).toBe(
      "true",
    );

    await person.click(within(tabs).getByRole("tab", { name: "Revuelto de champiñones" }));

    expect(within(tabs).getByRole("tab", { name: "Revuelto de champiñones" }).ariaSelected).toBe(
      "true",
    );
    const card = screen.getByRole("tabpanel", { name: "Revuelto de champiñones" });
    expect(column(card, "Tienes (1)")).toEqual(["huevos — 3 unidades"]);
    expect(column(card, "Te falta (2)")).toEqual(["champiñones — 250 g", "mantequilla — 15 g"]);
    within(within(card).getByRole("region", { name: "Alérgenos" })).getByText("Huevo, Leche");
    expect(screen.queryByRole("tabpanel", { name: "Arroz con tomate y huevo" })).toBeNull();
  });

  it("goes back to the grid of proposals", async () => {
    const { person } = await proposeSuccess();
    await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));

    await person.click(screen.getByRole("button", { name: "Ver todas las propuestas" }));

    screen.getByRole("list", { name: "Propuestas" });
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });
});
