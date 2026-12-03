import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { success } from "../../test/support/scenarios";

function renderWithAi(scripts: readonly Script[] = []) {
  const ai = createFakeAiClient(scripts);
  return { ai, ...renderApp({ deps: { aiClientFactory: () => ai } }) };
}

const profileSection = () => screen.getByRole("region", { name: "Alergias e intolerancias" });
const entry = (label: string) => within(profileSection()).getByRole("checkbox", { name: label });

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
});
