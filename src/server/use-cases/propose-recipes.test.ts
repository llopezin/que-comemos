import { describe, expect, it } from "vitest";
import { createFakeAiClient, done, output } from "../../../test/support/fake-ai-client";
import { createTestMetrics } from "../../../test/support/metrics";
import { cards, success } from "../../../test/support/scenarios";
import { proposeRecipes } from "./propose-recipes";

const usage = {
  inputTokens: 900,
  outputTokens: 1200,
  cacheReadInputTokens: 700,
  cacheCreationInputTokens: 0,
};

function setup(scripts: Parameters<typeof createFakeAiClient>[0]) {
  const aiClient = createFakeAiClient(scripts);
  const { meterProvider } = createTestMetrics();
  return { aiClient, deps: { aiClient, meter: meterProvider.getMeter("test") } };
}

describe("proposeRecipes, success (row 1)", () => {
  it("shows the valid cards with their allergens and exposes the raw output", async () => {
    const raw = { cards: [cards.tortilla, cards.revuelto] };
    const { deps } = setup([[output(raw), done({ usage })]]);
    const signal = new AbortController().signal;

    const proposal = await proposeRecipes(
      deps,
      { ingredientList: success.ingredients, allergyProfile: success.allergies },
      signal,
    );

    expect(proposal.outcome).toEqual({
      type: "result",
      discarded: 0,
      cards: [
        { ...cards.tortilla, allergens: ["eggs"] },
        { ...cards.revuelto, allergens: ["eggs", "milk"] },
      ],
    });
    expect(proposal.rawOutputs).toEqual([raw]);
    expect(proposal.usage).toEqual(usage);
  });

  it("calls the AI Client once with the Ingredient List, the Allergy Profile and the caller's signal", async () => {
    const { aiClient, deps } = setup(success.scripts);
    const signal = new AbortController().signal;

    await proposeRecipes(
      deps,
      { ingredientList: success.ingredients, allergyProfile: success.allergies },
      signal,
    );

    expect(aiClient.calls).toEqual([
      {
        method: "proposeRecipes",
        input: { ingredientList: success.ingredients, allergyProfile: success.allergies },
        signal,
      },
    ]);
  });
});
