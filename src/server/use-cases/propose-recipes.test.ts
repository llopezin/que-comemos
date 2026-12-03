import { describe, expect, it } from "vitest";
import { createFakeAiClient, done, fail, output } from "../../../test/support/fake-ai-client";
import { createTestMetrics, type TestMetrics } from "../../../test/support/metrics";
import {
  cards,
  emptyThenValid,
  invalidThenValid,
  invalidTwice,
  maxTokens,
  refusal,
  success,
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
