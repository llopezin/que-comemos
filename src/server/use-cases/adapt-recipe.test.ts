import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  hangUntilAbort,
  outputStarted,
  output,
  text,
} from "../../../test/support/fake-ai-client";
import { createTestMetrics, type TestMetrics } from "../../../test/support/metrics";
import {
  chatCard,
  chatInjection,
  chatInvalidThenValid,
  chatInvalidTwice,
  chatMaxTokens,
  chatTextOnly,
  tortillaPara4,
  unsafeCards,
  type ChatScenario,
} from "../../../test/support/scenarios";
import type { AdaptationLiveEvent } from "../../shared/adaptations";
import { adaptRecipe } from "./adapt-recipe";

const usage = {
  inputTokens: 1200,
  outputTokens: 60,
  cacheReadInputTokens: 900,
  cacheCreationInputTokens: 0,
};

function start(scenario: ChatScenario, signal = new AbortController().signal) {
  const aiClient = createFakeAiClient(scenario.scripts);
  const metrics = createTestMetrics();
  const { meterProvider } = metrics;
  const events: AdaptationLiveEvent[] = [];
  const pending = adaptRecipe(
    { aiClient, meter: meterProvider.getMeter("test") },
    {
      card: scenario.card,
      allergyProfile: scenario.allergies,
      window: scenario.window,
      message: scenario.message,
    },
    signal,
    (event) => events.push(event),
  );
  return { aiClient, events, metrics, pending };
}

describe("adaptRecipe, text only (row 9)", () => {
  it("emits each text delta live and returns text_only with the usage", async () => {
    const { events, pending } = start({
      ...chatTextOnly,
      scripts: [[text("Sí, "), text("puedes congelarla."), done({ usage })]],
    });

    const adaptation = await pending;

    expect(events).toEqual([
      { type: "text", delta: "Sí, " },
      { type: "text", delta: "puedes congelarla." },
    ]);
    expect(adaptation).toEqual({ outcome: { type: "text_only" }, rawOutputs: [null], usage });
  });

  it("asks the AI Client once, with the card, profile, window and message as the request", async () => {
    const window = [
      { role: "person", text: "para 6 personas" },
      { role: "assistant", text: "Hecho, ahora es para 6." },
    ] as const;
    const { aiClient, pending } = start({ ...chatTextOnly, window });

    await pending;

    expect(aiClient.calls).toEqual([
      {
        method: "adaptRecipe",
        input: {
          card: chatTextOnly.card,
          allergyProfile: chatTextOnly.allergies,
          window,
          request: chatTextOnly.message,
        },
        signal: expect.any(AbortSignal) as AbortSignal,
      },
    ]);
  });

  it("never reports a reply that started a card as text only", async () => {
    const { pending } = start({
      ...chatTextOnly,
      scripts: [[text("Te la paso a 4."), outputStarted(), output(tortillaPara4), done()]],
    });

    const { outcome } = await pending;

    expect(outcome.type).not.toBe("text_only");
  });
});

describe("adaptRecipe, a text-only reply cut off at max_tokens", () => {
  it("returns text_cut, not text_only: the reply is incomplete", async () => {
    const { events, pending } = start({
      ...chatTextOnly,
      scripts: [[text("Sí, puedes conge"), done({ stopReason: "max_tokens" })]],
    });

    const { outcome } = await pending;

    expect(events).toEqual([{ type: "text", delta: "Sí, puedes conge" }]);
    expect(outcome).toEqual({ type: "text_cut" });
  });
});

describe("adaptRecipe, an empty reply (row 8)", () => {
  it("never reports an end_turn with no text and no tool call as text only: it gets the refusal outcome", async () => {
    const { pending } = start({ ...chatTextOnly, scripts: [[done()]] });

    const { outcome } = await pending;

    expect(outcome).toEqual({ type: "error", kind: "refusal" });
  });
});

describe("adaptRecipe, abort (row 2)", () => {
  it("passes the caller's signal on and ends as aborted after its text, keeping the usage", async () => {
    const controller = new AbortController();
    const { aiClient, events, pending } = start(
      { ...chatTextOnly, scripts: [[text("Sí, "), hangUntilAbort({ usage })]] },
      controller.signal,
    );

    await expect.poll(() => events.length).toBe(1);
    controller.abort();
    const adaptation = await pending;

    expect(aiClient.calls[0]?.signal.aborted).toBe(true);
    expect(adaptation.outcome).toEqual({ type: "aborted" });
    expect(adaptation.usage).toEqual(usage);
  });
});

/** The data points of one metric, by name: value and attributes. */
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

const SCHEMA_FAILURES = "quecomemos.adaptation.schema_failures";
const ALLERGEN_REJECTIONS = "quecomemos.adaptation.allergen_rejections";
const NOT_APPLIED = "quecomemos.adaptation.not_applied";

describe("adaptRecipe, a card Adaptation (row 1b)", () => {
  it("emits the text and card_pending live, and returns the validated card with its full allergen union", async () => {
    const { aiClient, events, metrics, pending } = start(chatCard);

    const adaptation = await pending;

    expect(events).toEqual([
      { type: "text", delta: "La paso a 4 raciones." },
      { type: "card_pending" },
    ]);
    expect(adaptation.outcome).toEqual({
      type: "card",
      card: { ...tortillaPara4, allergens: ["eggs"] },
    });
    expect(adaptation.rawOutputs).toEqual([tortillaPara4]);
    expect(aiClient.calls).toHaveLength(1);
    expect(await points(metrics, NOT_APPLIED)).toEqual([]);
    expect(await points(metrics, SCHEMA_FAILURES)).toEqual([]);
  });

  it("recomputes the union with the dictionary when the model understates a line", async () => {
    const understated = {
      ...tortillaPara4,
      ingredients: tortillaPara4.ingredients.map((line) => ({ ...line, allergens: [] })),
    };
    const { pending } = start({
      ...chatCard,
      scripts: [[outputStarted(), output(understated), done()]],
    });

    const { outcome } = await pending;

    expect(outcome).toMatchObject({ type: "card", card: { allergens: ["eggs"] } });
  });
});

describe("adaptRecipe, a schema-invalid card (row 6)", () => {
  it("makes one correction call carrying the issues, drops its text, and returns the corrected card", async () => {
    const { aiClient, events, metrics, pending } = start(chatInvalidThenValid);

    const adaptation = await pending;

    expect(adaptation.outcome).toEqual({
      type: "card",
      card: { ...tortillaPara4, allergens: ["eggs"] },
    });
    expect(events).toEqual([
      { type: "text", delta: "La paso a 4 raciones." },
      { type: "card_pending" },
    ]);
    expect(aiClient.calls).toHaveLength(2);
    const correction = aiClient.calls[1]?.input;
    expect(correction).toMatchObject({ request: chatCard.message });
    expect(correction && "correction" in correction ? correction.correction : "").toMatch(
      /minutes:/,
    );
    expect(correction && "correction" in correction ? correction.correction : "").toMatch(/steps:/);
    expect(adaptation.rawOutputs).toHaveLength(2);
    expect(await points(metrics, SCHEMA_FAILURES)).toEqual([{ value: 1, attributes: {} }]);
  });

  it("refuses the change as invalid_output when the card is invalid twice, and counts it", async () => {
    const { aiClient, metrics, pending } = start(chatInvalidTwice);

    const adaptation = await pending;

    expect(adaptation.outcome).toEqual({ type: "not_applied", reason: "invalid_output" });
    expect(aiClient.calls).toHaveLength(2);
    expect(adaptation.rawOutputs).toHaveLength(2);
    expect(await points(metrics, SCHEMA_FAILURES)).toEqual([{ value: 2, attributes: {} }]);
    expect(await points(metrics, NOT_APPLIED)).toEqual([
      { value: 1, attributes: { reason: "invalid_output" } },
    ]);
  });

  it("checks the signal before the correction call: an abort there makes no second call", async () => {
    const controller = new AbortController();
    const aiClient = createFakeAiClient(chatInvalidThenValid.scripts);
    const { meterProvider } = createTestMetrics();

    const adaptation = await adaptRecipe(
      { aiClient, meter: meterProvider.getMeter("test") },
      {
        card: chatCard.card,
        allergyProfile: chatCard.allergies,
        window: chatCard.window,
        message: chatCard.message,
      },
      controller.signal,
      (event) => {
        if (event.type === "card_pending") controller.abort();
      },
    );

    expect(adaptation.outcome).toEqual({ type: "aborted" });
    expect(aiClient.calls).toHaveLength(1);
  });
});

describe("adaptRecipe, an allergen-violating Adaptation (row 7)", () => {
  it("refuses a card that conflicts with the profile, with no regeneration, and exposes the raw output", async () => {
    const { aiClient, metrics, pending } = start(chatInjection);

    const adaptation = await pending;

    expect(adaptation.outcome).toEqual({
      type: "not_applied",
      reason: "allergen",
      allergens: ["peanuts"],
    });
    expect(aiClient.calls).toHaveLength(1);
    expect(adaptation.rawOutputs).toEqual([unsafeCards.ensaladaCacahuete]);
    expect(await points(metrics, ALLERGEN_REJECTIONS)).toEqual([{ value: 1, attributes: {} }]);
    expect(await points(metrics, NOT_APPLIED)).toEqual([
      { value: 1, attributes: { reason: "allergen" } },
    ]);
  });

  it("names every conflict in ALLERGEN_IDS order", async () => {
    const satayWithMilk = {
      ...tortillaPara4,
      ingredients: [
        { name: "mantequilla", quantity: "20 g", allergens: [], have: false },
        { name: "crema de cacahuete", quantity: "60 g", allergens: [], have: false },
      ],
    };
    const { pending } = start({
      ...chatCard,
      allergies: ["milk", "peanuts"],
      scripts: [[outputStarted(), output(satayWithMilk), done()]],
    });

    const { outcome } = await pending;

    expect(outcome).toEqual({
      type: "not_applied",
      reason: "allergen",
      allergens: ["peanuts", "milk"],
    });
  });
});

describe("adaptRecipe, max_tokens with a tool call (row 8)", () => {
  it("refuses the change as invalid_output with no correction call", async () => {
    const { aiClient, metrics, pending } = start(chatMaxTokens);

    const adaptation = await pending;

    expect(adaptation.outcome).toEqual({ type: "not_applied", reason: "invalid_output" });
    expect(aiClient.calls).toHaveLength(1);
    expect(adaptation.rawOutputs).toEqual(['{"name": "Tortilla de pat']);
    expect(await points(metrics, SCHEMA_FAILURES)).toEqual([]);
    expect(await points(metrics, NOT_APPLIED)).toEqual([
      { value: 1, attributes: { reason: "invalid_output" } },
    ]);
  });
});
