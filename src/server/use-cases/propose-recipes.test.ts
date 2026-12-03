import { describe, expect, it } from "vitest";
import { createFakeAiClient, done, fail, output } from "../../../test/support/fake-ai-client";
import { createTestMetrics, type TestMetrics } from "../../../test/support/metrics";
import {
  cards,
  emptyThenValid,
  injection,
  invalidThenValid,
  invalidTwice,
  maxTokens,
  noSafeRecipes,
  refusal,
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
  return {
    aiClient,
    metrics,
    deps: { aiClient, meter: metrics.meterProvider.getMeter("test") },
  };
}

async function run(scenario: ProposalsScenario) {
  const { aiClient, metrics, deps } = setup(scenario.scripts);
  const proposal = await proposeRecipes(
    deps,
    { ingredientList: scenario.ingredients, allergyProfile: scenario.allergies },
    new AbortController().signal,
  );
  return { aiClient, proposal, schemaFailures: () => counterSum(metrics, SCHEMA_FAILURES) };
}

const SCHEMA_FAILURES = "quecomemos.recipe.schema_failures";

/** The counter's total, or 0 when nothing was recorded. */
async function counterSum(metrics: TestMetrics, name: string): Promise<number> {
  const resourceMetrics = await metrics.collect();
  const points = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric): readonly { value: unknown }[] => metric.dataPoints);
  let sum = 0;
  for (const point of points) {
    const value: unknown = point.value;
    if (typeof value === "number") sum += value;
  }
  return sum;
}

/** Starts the use case without awaiting it, for tests that need the signal or the metrics. */
function start(scenario: ProposalsScenario) {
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
async function points(metrics: TestMetrics, name: string) {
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

describe("proposeRecipes, invalid output (row 6)", () => {
  it("makes one correction call carrying the validation issues, then shows its cards", async () => {
    const { aiClient, proposal } = await run(invalidThenValid);

    expect(proposal.outcome).toMatchObject({
      type: "result",
      cards: [{ name: "Tortilla de patatas" }, { name: "Revuelto de champiñones" }],
    });
    expect(aiClient.calls).toHaveLength(2);
    const second = aiClient.calls[1]?.input;
    expect(second).toEqual({
      ingredientList: invalidThenValid.ingredients,
      allergyProfile: invalidThenValid.allergies,
      correction: expect.any(String) as unknown,
    });
    const correction = (second as { correction: string }).correction;
    expect(correction).toContain("cards.0.minutes: ");
    expect(correction).toMatch(/^cards: /m);
    expect(proposal.rawOutputs).toHaveLength(2);
  });

  it("never puts output values in the correction", async () => {
    const { aiClient } = await run(invalidThenValid);

    const correction = (aiClient.calls[1]?.input as { correction: string }).correction;
    expect(correction).not.toContain("treinta");
    expect(correction).not.toContain("Tortilla");
  });

  it("lists at most 10 issues in the correction", async () => {
    const manyIssues = {
      cards: Array.from({ length: 4 }, () => ({ name: "", minutes: 0, servings: 0, steps: [] })),
    };
    const { aiClient } = await run({
      ...invalidThenValid,
      scripts: [[output(manyIssues), done()], ...invalidThenValid.scripts.slice(1)],
    });

    const correction = (aiClient.calls[1]?.input as { correction: string }).correction;
    expect(correction.split("\n")).toHaveLength(10);
  });

  it("ends in invalid_output when the correction is invalid too", async () => {
    const { aiClient, proposal } = await run(invalidTwice);

    expect(proposal.outcome).toEqual({ type: "error", kind: "invalid_output" });
    expect(aiClient.calls).toHaveLength(2);
    expect(proposal.rawOutputs).toHaveLength(2);
  });

  it("counts each invalid output as a schema failure", async () => {
    expect(await (await run(invalidThenValid)).schemaFailures()).toBe(1);
    expect(await (await run(invalidTwice)).schemaFailures()).toBe(2);
    expect(await (await run(success)).schemaFailures()).toBe(0);
  });
});

describe("proposeRecipes, refusal and empty answers (row 8)", () => {
  it("ends a refusal in refusal, with no retry", async () => {
    const { aiClient, proposal, schemaFailures } = await run(refusal);

    expect(proposal.outcome).toEqual({ type: "error", kind: "refusal" });
    expect(aiClient.calls).toHaveLength(1);
    expect(await schemaFailures()).toBe(0);
  });

  it("ends max_tokens in invalid_output, with no retry", async () => {
    const { aiClient, proposal } = await run(maxTokens);

    expect(proposal.outcome).toEqual({ type: "error", kind: "invalid_output" });
    expect(aiClient.calls).toHaveLength(1);
  });

  it("corrects an empty answer with end_turn", async () => {
    const { aiClient, proposal, schemaFailures } = await run(emptyThenValid);

    expect(proposal.outcome).toMatchObject({ type: "result" });
    expect(aiClient.calls).toHaveLength(2);
    expect(aiClient.calls[1]?.input).toHaveProperty("correction");
    expect(await schemaFailures()).toBe(1);
  });

  it("ends a refusal on the correction call in refusal", async () => {
    const { proposal } = await run({
      ...invalidTwice,
      scripts: [...invalidTwice.scripts.slice(0, 1), ...refusal.scripts],
    });

    expect(proposal.outcome).toEqual({ type: "error", kind: "refusal" });
  });
});

describe("proposeRecipes, AI Client failures (rows 2, 3 and 4)", () => {
  it("returns the AI Client's failure kind with the raw outputs and usage so far", async () => {
    const { proposal } = await run({
      ...invalidTwice,
      scripts: [[output({ cards: [] }), done({ usage })], [fail("overloaded", { usage })]],
    });

    expect(proposal).toEqual({
      outcome: { type: "ai_client_error", kind: "overloaded" },
      rawOutputs: [{ cards: [] }],
      usage: { ...usage, inputTokens: 1800, outputTokens: 2400, cacheReadInputTokens: 1400 },
    });
  });

  it("returns aborted when the call was aborted", async () => {
    const { proposal } = await run({ ...success, scripts: [[fail("aborted")]] });

    expect(proposal.outcome).toEqual({ type: "aborted" });
  });
});

describe("proposeRecipes, allergen-violating recipes (row 7)", () => {
  it("discards the conflicting cards and counts them", async () => {
    const { proposal } = start(someDiscarded);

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
    const { proposal } = start({
      ingredients: "huevos, patatas",
      allergies: [],
      scripts: [[output({ cards: [card, cards.revuelto] }), done()]],
    });

    const { outcome } = await proposal;
    expect(outcome.type === "result" && outcome.cards[0]?.allergens).toEqual(["eggs", "milk"]);
  });

  it("drops a card the model obeyed an injected instruction for, even untagged", async () => {
    const { proposal } = start(injection);

    expect((await proposal).outcome).toEqual({
      type: "result",
      discarded: 1,
      cards: [{ ...cards.arrozConTomate, allergens: ["eggs"] }],
    });
  });

  it("regenerates once when every card was discarded, avoiding the conflicts", async () => {
    const { aiClient, signal, proposal } = start(regeneratedAfterAllDiscarded);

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
    const { aiClient, proposal } = start(noSafeRecipes);

    expect((await proposal).outcome).toEqual({ type: "no_safe_recipes" });
    expect(aiClient.calls).toHaveLength(2);
    expect(aiClient.calls[1]).toMatchObject({ input: { avoidAllergens: ["peanuts", "milk"] } });
  });

  it("asks the regeneration to avoid the clashing profile entries, so lactose intolerance alone stays lactose", async () => {
    const allMilk = [output({ cards: [cards.revuelto, cards.revuelto] }), done()];
    const lactoseOnly = setup([allMilk, allMilk]);
    await proposeRecipes(
      lactoseOnly.deps,
      { ingredientList: "huevos", allergyProfile: ["lactose_intolerance"] },
      new AbortController().signal,
    );
    const bothEntries = setup([allMilk, allMilk]);
    await proposeRecipes(
      bothEntries.deps,
      { ingredientList: "huevos", allergyProfile: ["milk", "lactose_intolerance"] },
      new AbortController().signal,
    );

    expect(lactoseOnly.aiClient.calls[1]).toMatchObject({
      input: { avoidAllergens: ["lactose_intolerance"] },
    });
    expect(bothEntries.aiClient.calls[1]).toMatchObject({
      input: { avoidAllergens: ["milk", "lactose_intolerance"] },
    });
  });

  it("exposes the raw output of every call, from before the Allergen Check", async () => {
    const { proposal } = start(noSafeRecipes);

    expect((await proposal).rawOutputs).toEqual([
      { cards: [unsafeCards.polloSatay, cards.revuelto] },
      { cards: [unsafeCards.ensaladaCacahuete, cards.revuelto] },
    ]);
  });

  it("ends in invalid_output when the regeneration's output is invalid", async () => {
    const [allUnsafe] = regeneratedAfterAllDiscarded.scripts;
    if (allUnsafe === undefined) throw new Error("no first script");
    const { proposal } = start({
      ...regeneratedAfterAllDiscarded,
      scripts: [allUnsafe, [output({ cards: [] }), done()], [output({ cards: [] }), done()]],
    });

    expect((await proposal).outcome).toEqual({ type: "error", kind: "invalid_output" });
  });

  it("corrects an invalid regeneration once, keeping avoidAllergens, and counts only the final set", async () => {
    const [allUnsafe, regenerated] = regeneratedAfterAllDiscarded.scripts;
    if (allUnsafe === undefined || regenerated === undefined) throw new Error("no scripts");
    const { aiClient, proposal } = await run({
      ...regeneratedAfterAllDiscarded,
      scripts: [allUnsafe, [output({ cards: [] }), done()], regenerated],
    });

    expect(proposal.outcome).toEqual({
      type: "result",
      discarded: 1,
      cards: [
        { ...cards.arrozConTomate, allergens: ["eggs"] },
        { ...cards.tortilla, allergens: ["eggs"] },
      ],
    });
    expect(aiClient.calls).toHaveLength(3);
    expect(aiClient.calls[2]?.input).toMatchObject({
      avoidAllergens: ["peanuts"],
      correction: expect.any(String) as unknown,
    });
    expect(proposal.rawOutputs).toEqual([
      { cards: [unsafeCards.polloSatay, unsafeCards.ensaladaCacahuete] },
      { cards: [] },
      { cards: [cards.arrozConTomate, unsafeCards.ensaladaCacahuete, cards.tortilla] },
    ]);
  });

  it("returns the AI Client's failure kind when the regeneration fails, with every raw output", async () => {
    const [allUnsafe] = regeneratedAfterAllDiscarded.scripts;
    if (allUnsafe === undefined) throw new Error("no first script");
    const { proposal } = await run({
      ...regeneratedAfterAllDiscarded,
      scripts: [allUnsafe, [fail("timeout")]],
    });

    expect(proposal.outcome).toEqual({ type: "ai_client_error", kind: "timeout" });
    expect(proposal.rawOutputs).toEqual([
      { cards: [unsafeCards.polloSatay, unsafeCards.ensaladaCacahuete] },
    ]);
  });

  it("counts each discarded card, with no allergen attribute", async () => {
    const { metrics, proposal } = start(noSafeRecipes);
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
    const { metrics, proposal } = start({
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
