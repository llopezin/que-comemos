import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeAiClient, done, output, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { cards, chatCard } from "../../test/support/scenarios";
import type { ModelOutput, ModelRecipeCard } from "../shared/recipes";
import { SHOPPING_LIST_KEY } from "./shopping-list-storage";

type Person = ReturnType<typeof userEvent.setup>;

/** Shares «champiñones» and «sal» with the other cards, spelt differently. */
const pisto = {
  name: "Pisto con champiñones",
  minutes: 40,
  servings: 2,
  ingredients: [
    { name: "tomate triturado", quantity: "200 g", allergens: [], have: true },
    { name: "CHAMPINONES ", quantity: "100 g", allergens: [], have: false },
    { name: " Sal", quantity: "2 pizcas", allergens: [], have: false },
  ],
  steps: ["Sofríe los champiñones.", "Añade el tomate y sala."],
} satisfies ModelRecipeCard;

/** Nothing missing. */
const huevosFritos = {
  name: "Huevos fritos",
  minutes: 5,
  servings: 1,
  ingredients: [{ name: "huevos", quantity: "2 unidades", allergens: [], have: true }],
  steps: ["Fríe los huevos."],
} satisfies ModelRecipeCard;

const proposals: Script = [
  output({
    cards: [cards.tortilla, cards.revuelto, pisto, huevosFritos],
  } satisfies ModelOutput),
  done(),
];

async function propose(chatScripts: readonly Script[] = []) {
  const person = userEvent.setup();
  const ai = createFakeAiClient([proposals, ...chatScripts]);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos, tomate");
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  await screen.findByRole("list", { name: "Propuestas" });
  return { person, ...rendered };
}

async function openRecipe(person: Person, name: string) {
  const tab = screen.queryByRole("tab", { name });
  await person.click(tab ?? screen.getByRole("button", { name }));
}

const ADD = "🛒 Añadir lo que falta a la lista";
const addButton = () => screen.getByRole("button", { name: ADD });
const chip = () => within(screen.getByRole("banner")).getByRole("button", { name: /^🛒 Lista/ });
const panel = () => screen.getByRole("region", { name: "Lista de la compra" });
const items = () =>
  within(panel())
    .queryAllByRole("checkbox")
    .map((box) => box.closest("li")?.querySelector("label")?.textContent);
const item = (text: string) =>
  within(panel()).getByRole<HTMLInputElement>("checkbox", { name: text });

async function addFrom(person: Person, name: string) {
  await openRecipe(person, name);
  await person.click(addButton());
}

async function openList(person: Person) {
  if (chip().getAttribute("aria-expanded") !== "true") await person.click(chip());
}

describe("the shopping list", () => {
  it("adds exactly the card's «Te falta» lines, confirms, and counts them on the chip", async () => {
    const { person } = await propose();
    expect(chip().textContent).toBe("🛒 Lista (0)");

    await addFrom(person, "Tortilla de patatas");

    expect(screen.getByText("Añadido a la lista").getAttribute("role")).toBe("status");
    expect(chip().textContent).toBe("🛒 Lista (2)");
    await openList(person);
    expect(items()).toEqual([
      "aceite de oliva: 100 ml (Tortilla de patatas)",
      "sal: 1 pizca (Tortilla de patatas)",
    ]);
  });

  it("disables the button on a card with nothing missing", async () => {
    const { person } = await propose();

    await openRecipe(person, "Huevos fritos");

    expect(addButton()).toHaveProperty("disabled", true);
  });

  it("merges names that differ in case, accents or spacing across recipes, keeping each recipe's quantity", async () => {
    const { person } = await propose();

    await addFrom(person, "Tortilla de patatas");
    await addFrom(person, "Revuelto de champiñones");
    await addFrom(person, "Pisto con champiñones");

    await openList(person);
    expect(items()).toEqual([
      "aceite de oliva: 100 ml (Tortilla de patatas)",
      "sal: 1 pizca (Tortilla de patatas) · 2 pizcas (Pisto con champiñones)",
      "champiñones: 250 g (Revuelto de champiñones) · 100 g (Pisto con champiñones)",
      "mantequilla: 15 g (Revuelto de champiñones)",
    ]);
    expect(chip().textContent).toBe("🛒 Lista (4)");
  });

  it("adds the same recipe twice without duplicating its quantity", async () => {
    const { person } = await propose();

    await addFrom(person, "Tortilla de patatas");
    await person.click(addButton());

    await openList(person);
    expect(items()).toEqual([
      "aceite de oliva: 100 ml (Tortilla de patatas)",
      "sal: 1 pizca (Tortilla de patatas)",
    ]);
  });

  it("adds from the card on screen after an Adaptation", async () => {
    const { person } = await propose(chatCard.scripts);
    await addFrom(person, "Tortilla de patatas");

    await person.click(screen.getByRole("textbox", { name: "Tu mensaje" }));
    await person.paste(chatCard.message);
    await person.click(screen.getByRole("button", { name: "Enviar" }));
    await screen.findByText("4 raciones");
    expect(screen.queryByText("Añadido a la lista")).toBeNull();
    await person.click(addButton());

    await openList(person);
    expect(items()).toEqual([
      "aceite de oliva: 100 ml (Tortilla de patatas)",
      "sal: 1 pizca (Tortilla de patatas)",
      "cebolla: 1 unidad (Tortilla de patatas)",
    ]);
  });

  it("ticks, unticks, removes one item and empties the list", async () => {
    const { person } = await propose();
    await addFrom(person, "Tortilla de patatas");
    await addFrom(person, "Revuelto de champiñones");
    await openList(person);
    within(panel()).getByText("Tu lista solo se guarda en este navegador.");

    await person.click(item("sal: 1 pizca (Tortilla de patatas)"));
    expect(item("sal: 1 pizca (Tortilla de patatas)").checked).toBe(true);
    expect(chip().textContent).toBe("🛒 Lista (3)");

    await person.click(item("sal: 1 pizca (Tortilla de patatas)"));
    expect(item("sal: 1 pizca (Tortilla de patatas)").checked).toBe(false);
    expect(chip().textContent).toBe("🛒 Lista (4)");

    await person.click(within(panel()).getByRole("button", { name: "Quitar champiñones" }));
    expect(items()).toEqual([
      "aceite de oliva: 100 ml (Tortilla de patatas)",
      "sal: 1 pizca (Tortilla de patatas)",
      "mantequilla: 15 g (Revuelto de champiñones)",
    ]);

    await person.click(within(panel()).getByRole("button", { name: "Vaciar lista" }));
    expect(items()).toEqual([]);
    within(panel()).getByText("Tu lista está vacía");
    expect(chip().textContent).toBe("🛒 Lista (0)");
  });

  it("keeps ticked items ticked when another recipe adds new ones, unticking one that gains a quantity", async () => {
    const { person } = await propose();
    await addFrom(person, "Tortilla de patatas");
    await openList(person);
    await person.click(item("aceite de oliva: 100 ml (Tortilla de patatas)"));
    await person.click(item("sal: 1 pizca (Tortilla de patatas)"));

    await addFrom(person, "Pisto con champiñones");

    expect(item("aceite de oliva: 100 ml (Tortilla de patatas)").checked).toBe(true);
    expect(
      item("sal: 1 pizca (Tortilla de patatas) · 2 pizcas (Pisto con champiñones)").checked,
    ).toBe(false);
  });

  it("opens and closes the panel from the header chip", async () => {
    const person = userEvent.setup();
    renderApp();
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Lista de la compra" })).toBeNull();

    await person.click(chip());

    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(chip().getAttribute("aria-controls")).toBe(panel().id);
    within(panel()).getByText("Tu lista está vacía");

    await person.click(chip());

    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Lista de la compra" })).toBeNull();
  });

  it("is kept across a re-render from storage", async () => {
    const first = await propose();
    await addFrom(first.person, "Tortilla de patatas");
    await openList(first.person);
    await first.person.click(item("sal: 1 pizca (Tortilla de patatas)"));
    first.unmount();

    const person = userEvent.setup();
    renderApp();

    expect(chip().textContent).toBe("🛒 Lista (1)");
    await openList(person);
    expect(item("sal: 1 pizca (Tortilla de patatas)").checked).toBe(true);
    expect(item("aceite de oliva: 100 ml (Tortilla de patatas)").checked).toBe(false);
  });

  it.each([
    ["not JSON", "[{key"],
    ["not a list", JSON.stringify({ sal: true })],
  ])("starts empty when the stored list is %s", async (_, stored) => {
    localStorage.setItem(SHOPPING_LIST_KEY, stored);
    const person = userEvent.setup();
    renderApp();

    expect(chip().textContent).toBe("🛒 Lista (0)");
    await openList(person);
    within(panel()).getByText("Tu lista está vacía");
  });

  it("drops a stored item that fails validation and keeps the rest", async () => {
    localStorage.setItem(
      SHOPPING_LIST_KEY,
      JSON.stringify([
        {
          key: "sal",
          name: "sal",
          checked: false,
          sources: [{ recipe: "Tortilla", quantity: "1 pizca" }],
        },
        { key: "ajo", name: "ajo", checked: "no", sources: [] },
      ]),
    );
    const person = userEvent.setup();
    renderApp();

    await openList(person);
    expect(items()).toEqual(["sal: 1 pizca (Tortilla)"]);
  });

  describe("when the browser blocks site storage", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("still works for the visit", async () => {
      const { person } = await propose();
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("blocked");
      });

      await addFrom(person, "Tortilla de patatas");

      expect(chip().textContent).toBe("🛒 Lista (2)");
    });
  });
});
