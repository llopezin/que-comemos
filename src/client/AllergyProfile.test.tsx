import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { success } from "../../test/support/scenarios";
import { PROFILE_KEY } from "./allergy-profile-storage";

function renderWithAi(scripts: readonly Script[] = []) {
  const ai = createFakeAiClient(scripts);
  return { ai, ...renderApp({ deps: { aiClientFactory: () => ai } }) };
}

const profileSection = () => screen.getByRole("region", { name: "Alergias e intolerancias" });
const chip = () => within(screen.getByRole("banner")).getByRole("button", { name: /alergias/i });
const entry = (label: string) =>
  within(profileSection()).getByRole<HTMLInputElement>("checkbox", { name: label });

describe("the Allergy Profile", () => {
  it("sends the ticked entries with every proposal, in the fixed order", async () => {
    const person = userEvent.setup();
    const { ai } = renderWithAi(success.scripts);

    await person.click(entry("Cacahuetes"));
    await person.click(entry("Gluten"));
    await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos, patatas");
    await person.click(screen.getByRole("button", { name: "Proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });

    expect(ai.calls).toMatchObject([
      { method: "proposeRecipes", input: { allergyProfile: ["gluten", "peanuts"] } },
    ]);
  });

  it("survives a re-render from localStorage", async () => {
    const person = userEvent.setup();
    const first = renderApp();
    await person.click(entry("Sésamo"));
    await person.click(entry("Intolerancia a la lactosa"));
    first.unmount();

    renderApp();

    expect(entry("Sésamo").checked).toBe(true);
    expect(entry("Intolerancia a la lactosa").checked).toBe(true);
    expect(entry("Gluten").checked).toBe(false);
  });

  it.each([
    ["not JSON", "{gluten"],
    ["an unknown entry", JSON.stringify(["gluten", "kiwi"])],
    ["not a list", JSON.stringify({ gluten: true })],
  ])("starts empty when the stored profile is %s", async (_, stored) => {
    localStorage.setItem(PROFILE_KEY, stored);
    const person = userEvent.setup();
    const { ai } = renderWithAi(success.scripts);

    expect(entry("Gluten").checked).toBe(false);
    await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos");
    await person.click(screen.getByRole("button", { name: "Proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toMatchObject([{ input: { allergyProfile: [] } }]);
  });

  it("summarises the profile in the header chip", async () => {
    const person = userEvent.setup();
    renderApp();
    expect(chip().textContent).toBe("Sin alergias");

    await person.click(entry("Cacahuetes"));
    await person.click(entry("Gluten"));
    expect(chip().textContent).toBe("Alergias: Gluten, Cacahuetes");

    await person.click(entry("Gluten"));
    await person.click(entry("Cacahuetes"));
    expect(chip().textContent).toBe("Sin alergias");
  });

  it("opens and closes the profile drawer from the chip", async () => {
    const person = userEvent.setup();
    renderApp();
    expect(chip().getAttribute("aria-controls")).toBe(profileSection().id);
    expect(chip().getAttribute("aria-expanded")).toBe("false");

    await person.click(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(profileSection().className).toContain("drawer-open");

    await person.click(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(profileSection().className).not.toContain("drawer-open");
  });
});

describe("the first-use «¿Tienes alguna alergia?» prompt", () => {
  const prompt = () => screen.queryByRole("region", { name: "¿Tienes alguna alergia?" });

  it("appears before the first proposal and, once skipped, never again", async () => {
    const person = userEvent.setup();
    const first = renderApp({ firstUse: true });
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");

    await person.click(within(shown).getByRole("button", { name: "Ahora no" }));
    expect(prompt()).toBeNull();
    first.unmount();

    renderApp({ firstUse: true });
    expect(prompt()).toBeNull();
  });

  it("answering yes opens the profile and is remembered", async () => {
    const person = userEvent.setup();
    const first = renderApp({ firstUse: true });
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");

    await person.click(within(shown).getByRole("button", { name: "Sí, marcarlas" }));
    expect(prompt()).toBeNull();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(entry("Gluten"));
    first.unmount();

    renderApp({ firstUse: true });
    expect(prompt()).toBeNull();
  });

  it("answering no is remembered", async () => {
    const person = userEvent.setup();
    const first = renderApp({ firstUse: true });
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");

    await person.click(within(shown).getByRole("button", { name: "No tengo" }));
    expect(prompt()).toBeNull();
    first.unmount();

    renderApp({ firstUse: true });
    expect(prompt()).toBeNull();
  });

  it("holds the first proposal until the Person skips it, then sends it", async () => {
    const person = userEvent.setup();
    const ai = createFakeAiClient(success.scripts);
    const { unmount } = renderApp({ firstUse: true, deps: { aiClientFactory: () => ai } });

    await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos");
    await person.click(screen.getByRole("button", { name: "Proponer" }));

    expect(ai.calls).toHaveLength(0);
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");
    expect(within(shown).getByRole("status").textContent).toMatch(/antes de proponer/i);

    await person.click(within(shown).getByRole("button", { name: "Ahora no" }));
    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toHaveLength(1);
    expect(prompt()).toBeNull();
    unmount();

    renderApp({ firstUse: true });
    expect(prompt()).toBeNull();
  });

  it("holds the first proposal while the Person ticks their profile, and sends it with the profile on «Listo, proponer»", async () => {
    const person = userEvent.setup();
    const ai = createFakeAiClient(success.scripts);
    renderApp({ firstUse: true, deps: { aiClientFactory: () => ai } });

    await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos");
    await person.click(screen.getByRole("button", { name: "Proponer" }));
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");
    await person.click(within(shown).getByRole("button", { name: "Sí, marcarlas" }));
    await person.click(entry("Gluten"));

    expect(ai.calls).toHaveLength(0);
    await person.click(within(profileSection()).getByRole("button", { name: "Listo, proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });

    expect(ai.calls).toMatchObject([{ input: { allergyProfile: ["gluten"] } }]);
  });

  it("never holds Proponer once answered", async () => {
    const person = userEvent.setup();
    const ai = createFakeAiClient(success.scripts);
    renderApp({ firstUse: true, deps: { aiClientFactory: () => ai } });
    const shown = prompt();
    if (shown === null) throw new Error("no first-use prompt");
    await person.click(within(shown).getByRole("button", { name: "No tengo" }));

    await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos");
    await person.click(screen.getByRole("button", { name: "Proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });

    expect(ai.calls).toHaveLength(1);
  });
});
