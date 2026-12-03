import { describe, expect, it } from "vitest";
import { createFakeAiClient, done, output } from "../../../test/support/fake-ai-client";
import { createTestMetrics } from "../../../test/support/metrics";
import {
  cards,
  injection,
  noSafeRecipes,
  regeneratedAfterAllDiscarded,
  someDiscarded,
  success,
  unsafeCards,
  type ProposalsScenario,
} from "../../../test/support/scenarios";
import { proposeRecipes } from "./propose-recipes";

const usage = {
  inputTokens: 900,
  outputTokens: 1200,
  cacheReadInputTokens: 700,
  cacheCreationInputTokens: 0,
};

function setup(scripts: Parameters<typeof createFakeAiClient>[0]) {
  const aiClient = createFakeAiClient(scripts);
  const metrics = createTestMetrics();
  return { aiClient, metrics, deps: { aiClient, meter: metrics.meterProvider.getMeter("test") } };
}

function run(scenario: ProposalsScenario) {
  const { aiClient, metrics, deps } = setup(scenario.scripts);
  const signal = new AbortController().signal;
  const proposal = proposeRecipes(
    deps,
    { ingredientList: scenario.ingredients, allergyProfile: scenario.allergies },
    signal,
  );
  return { aiClient, metrics, signal, proposal };
}

/** The data points of one metric, by name. */
async function points(metrics: ReturnType<typeof createTestMetrics>, name: string) {
  const collected = await metrics.collect();
  const metric = collected.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((candidate) => candidate.descriptor.name === name);
  return (metric?.dataPoints ?? []).map((point) => ({
    value: point.value,
    attributes: point.attributes,
  }));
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

describe("proposeRecipes, allergen-violating recipes (row 7)", () => {
  it("discards the conflicting cards and counts them", async () => {
    const { proposal } = run(someDiscarded);

    expect((await proposal).outcome).toEqual({
      type: "result",
      discarded: 2,
      cards: [{ ...cards.tortilla, allergens: ["eggs"] }],
    });
  });

  it("shows each card with the full union, dictionary matches included", async () => {
    const card = {
      ...cards.tortilla,
      ingredients: [
        ...cards.tortilla.ingredients,
        { name: "queso rallado", quantity: "30 g", allergens: [], have: false },
      ],
    };
    const { proposal } = run({
      ingredients: "huevos, patatas",
      allergies: [],
      scripts: [[output({ cards: [card, cards.revuelto] }), done()]],
    });

    const { outcome } = await proposal;
    expect(outcome.type === "result" && outcome.cards[0]?.allergens).toEqual(["eggs", "milk"]);
  });

  it("drops a card the model obeyed an injected instruction for, even untagged", async () => {
    const { proposal } = run(injection);

    expect((await proposal).outcome).toEqual({
      type: "result",
      discarded: 1,
      cards: [{ ...cards.arrozConTomate, allergens: ["eggs"] }],
    });
  });

  it("regenerates once when every card was discarded, avoiding the conflicts", async () => {
    const { aiClient, signal, proposal } = run(regeneratedAfterAllDiscarded);

    expect((await proposal).outcome).toEqual({
      type: "result",
      discarded: 1,
      cards: [
        { ...cards.arrozConTomate, allergens: ["eggs"] },
        { ...cards.tortilla, allergens: ["eggs"] },
      ],
    });
    expect(aiClient.calls).toEqual([
      {
        method: "proposeRecipes",
        input: {
          ingredientList: regeneratedAfterAllDiscarded.ingredients,
          allergyProfile: ["peanuts"],
        },
        signal,
      },
      {
        method: "proposeRecipes",
        input: {
          ingredientList: regeneratedAfterAllDiscarded.ingredients,
          allergyProfile: ["peanuts"],
          avoidAllergens: ["peanuts"],
        },
        signal,
      },
    ]);
  });

  it("ends in no_safe_recipes when the regeneration is all unsafe too, with no third call", async () => {
    const { aiClient, proposal } = run(noSafeRecipes);

    expect((await proposal).outcome).toEqual({ type: "no_safe_recipes" });
    expect(aiClient.calls).toHaveLength(2);
    expect(aiClient.calls[1]).toMatchObject({ input: { avoidAllergens: ["peanuts", "milk"] } });
  });

  it("exposes the raw output of every call, from before the Allergen Check", async () => {
    const { proposal } = run(noSafeRecipes);

    expect((await proposal).rawOutputs).toEqual([
      { cards: [unsafeCards.polloSatay, cards.revuelto] },
      { cards: [unsafeCards.ensaladaCacahuete, cards.revuelto] },
    ]);
  });

  it("ends in invalid_output when the regeneration's output is invalid", async () => {
    const [allUnsafe] = regeneratedAfterAllDiscarded.scripts;
    if (allUnsafe === undefined) throw new Error("no first script");
    const { proposal } = run({
      ...regeneratedAfterAllDiscarded,
      scripts: [allUnsafe, [output({ cards: [] }), done()]],
    });

    expect((await proposal).outcome).toEqual({ type: "error", kind: "invalid_output" });
  });

  it("counts each discarded card, with no allergen attribute", async () => {
    const { metrics, proposal } = run(noSafeRecipes);
    await proposal;

    expect(await points(metrics, "quecomemos.recipe.allergen_rejections")).toEqual([
      { value: 4, attributes: {} },
    ]);
  });

  it("counts unrecognised ingredients, with no term label", async () => {
    const card = {
      ...cards.tortilla,
      ingredients: [
        ...cards.tortilla.ingredients,
        { name: "kombu", quantity: "1 tira", allergens: [], have: false },
      ],
    };
    const { metrics, proposal } = run({
      ingredients: "huevos, patatas",
      allergies: [],
      scripts: [[output({ cards: [card, cards.revuelto] }), done()]],
    });
    await proposal;

    expect(await points(metrics, "quecomemos.recipe.unrecognised_ingredients")).toEqual([
      { value: 1, attributes: {} },
    ]);
  });
});
