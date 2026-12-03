import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { chatCard, success } from "../../test/support/scenarios";
import { FAVOURITES_KEY } from "./favourites-storage";

type Person = ReturnType<typeof userEvent.setup>;

async function propose(chatScripts: readonly Script[] = []) {
  const person = userEvent.setup();
  const ai = createFakeAiClient([...success.scripts, ...chatScripts]);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), success.ingredients);
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  await screen.findByRole("list", { name: "Propuestas" });
  return { person, ...rendered };
}

async function openRecipe(person: Person, name: string) {
  const tab = screen.queryByRole("tab", { name });
  await person.click(tab ?? screen.getByRole("button", { name }));
}

const SAVE = "☆ Guardar";
const SAVED = "★ Guardada";
const chip = () => within(screen.getByRole("banner")).getByRole("button", { name: /^☆ Favoritas/ });
const panel = () => screen.getByRole("region", { name: "Favoritas" });
/** Each Favourite in the panel as it reads: name and meta. */
const favourites = () =>
  within(panel())
    .queryAllByRole("listitem")
    .map((entry) => entry.querySelector(".favourite-summary")?.textContent);

async function adapt(person: Person, message: string) {
  await person.click(screen.getByRole("textbox", { name: "Tu mensaje" }));
  await person.paste(message);
  await person.click(screen.getByRole("button", { name: "Enviar" }));
}

/** The servings of each stored snapshot. */
const storedServings = () =>
  (
    JSON.parse(localStorage.getItem(FAVOURITES_KEY) ?? "[]") as { card: { servings: number } }[]
  ).map((favourite) => favourite.card.servings);

async function openPanel(person: Person) {
  if (chip().getAttribute("aria-expanded") !== "true") await person.click(chip());
}

describe("Favourites", () => {
  it("saves the card on screen, shows it as saved, and removes it from the card's button", async () => {
    const { person } = await propose();
    expect(chip().textContent).toBe("☆ Favoritas (0)");
    await openRecipe(person, "Tortilla de patatas");

    await person.click(screen.getByRole("button", { name: SAVE }));

    expect(chip().textContent).toBe("☆ Favoritas (1)");
    await openPanel(person);
    expect(favourites()).toEqual(["Tortilla de patatas · 35 min · 2 raciones"]);
    within(panel()).getByText("Tus favoritas solo se guardan en este navegador.");

    await person.click(screen.getByRole("button", { name: SAVED }));

    expect(chip().textContent).toBe("☆ Favoritas (0)");
    within(panel()).getByText("Aún no tienes favoritas");
    screen.getByRole("button", { name: SAVE });
  });

  it("saves the adapted card as a new Favourite, leaving the original", async () => {
    const { person } = await propose(chatCard.scripts);
    await openRecipe(person, "Tortilla de patatas");
    await person.click(screen.getByRole("button", { name: SAVE }));

    await adapt(person, chatCard.message);
    await screen.findByText("4 raciones");

    expect(storedServings()).toEqual([2]);
    await person.click(screen.getByRole("button", { name: SAVE }));

    screen.getByRole("button", { name: SAVED });
    expect(storedServings()).toEqual([2, 4]);
    await openPanel(person);
    expect(favourites()).toEqual([
      "Tortilla de patatas · 35 min · 2 raciones",
      "Tortilla de patatas · 35 min · 4 raciones",
    ]);
  });
});
