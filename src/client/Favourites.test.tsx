import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { success } from "../../test/support/scenarios";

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
});
