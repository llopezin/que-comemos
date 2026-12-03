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
const chip = () =>
  within(screen.getByRole("banner")).getByRole("button", { name: /alergias/i });
const entry = (label: string) =>
  within(profileSection()).getByRole<HTMLInputElement>("checkbox", { name: label });

describe("the Allergy Profile", () => {
  it("sends the ticked entries with every proposal, in the fixed order", async () => {
    const user = userEvent.setup();
    const { ai } = renderWithAi(success.scripts);

    await user.click(entry("Cacahuetes"));
    await user.click(entry("Gluten"));
    await user.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos, patatas");
    await user.click(screen.getByRole("button", { name: "Proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });

    expect(ai.calls).toMatchObject([
      { method: "proposeRecipes", input: { allergyProfile: ["gluten", "peanuts"] } },
    ]);
  });

  it("survives a re-render from localStorage", async () => {
    const user = userEvent.setup();
    const first = renderApp();
    await user.click(entry("Sésamo"));
    await user.click(entry("Intolerancia a la lactosa"));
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
    const user = userEvent.setup();
    const { ai } = renderWithAi(success.scripts);

    expect(entry("Gluten").checked).toBe(false);
    await user.type(screen.getByRole("textbox", { name: "Lo que tienes" }), "huevos");
    await user.click(screen.getByRole("button", { name: "Proponer" }));
    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toMatchObject([{ input: { allergyProfile: [] } }]);
  });

  it("summarises the profile in the header chip", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(chip().textContent).toBe("Sin alergias");

    await user.click(entry("Cacahuetes"));
    await user.click(entry("Gluten"));
    expect(chip().textContent).toBe("Alergias: Gluten, Cacahuetes");

    await user.click(entry("Gluten"));
    await user.click(entry("Cacahuetes"));
    expect(chip().textContent).toBe("Sin alergias");
  });

  it("opens and closes the profile drawer from the chip", async () => {
    const user = userEvent.setup();
    renderApp();
    expect(chip().getAttribute("aria-controls")).toBe(profileSection().id);
    expect(chip().getAttribute("aria-expanded")).toBe("false");

    await user.click(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(profileSection().className).toContain("drawer-open");

    await user.click(chip());
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(profileSection().className).not.toContain("drawer-open");
  });
});
