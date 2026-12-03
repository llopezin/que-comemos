// adaptRecipe when the turn fails (rows 5 and 8, chat side): a refusal or an
// empty reply is error refusal with no retry, a card cut at max_tokens is not
// applied with no correction, and a cut never applies a card.
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  fail,
  outputStarted,
  text,
} from "../../../test/support/fake-ai-client";
import { createTestMetrics } from "../../../test/support/metrics";
import {
  chatCutAfterText,
  chatEmpty,
  chatMaxTokens,
  chatRefusal,
  chatTextOnly,
  type ChatScenario,
} from "../../../test/support/scenarios";
import type { AdaptationLiveEvent } from "../../shared/adaptations";
import { adaptRecipe } from "./adapt-recipe";

async function run(scenario: ChatScenario) {
  const aiClient = createFakeAiClient(scenario.scripts);
  const events: AdaptationLiveEvent[] = [];
  const adaptation = await adaptRecipe(
    { aiClient, meter: createTestMetrics().meterProvider.getMeter("test") },
    {
      card: scenario.card,
      allergyProfile: scenario.allergies,
      window: scenario.window,
      message: scenario.message,
    },
    new AbortController().signal,
    (event) => events.push(event),
  );
  return { aiClient, events, ...adaptation };
}

describe("adaptRecipe, refusal or empty reply (row 8)", () => {
  it("returns error refusal for a refusal after some text, with no retry", async () => {
    const { aiClient, events, outcome } = await run(chatRefusal);

    expect(events).toEqual([{ type: "text", delta: "No puedo " }]);
    expect(outcome).toEqual({ type: "error", kind: "refusal" });
    expect(aiClient.calls).toHaveLength(1);
  });

  it("returns error refusal for an end_turn with no text and no tool call, with no retry", async () => {
    const { aiClient, outcome } = await run(chatEmpty);

    expect(outcome).toEqual({ type: "error", kind: "refusal" });
    expect(aiClient.calls).toHaveLength(1);
  });

  it("returns not_applied invalid_output for a card cut at max_tokens, with no correction call", async () => {
    const { aiClient, outcome, rawOutputs } = await run(chatMaxTokens);

    expect(outcome).toEqual({ type: "not_applied", reason: "invalid_output" });
    expect(aiClient.calls).toHaveLength(1);
    expect(rawOutputs).toEqual(['{"name": "Tortilla de pat']);
  });
});

describe("adaptRecipe, a cut stream (row 5)", () => {
  it("returns the cut as an AI Client error after the first event, applying no card", async () => {
    const { aiClient, outcome } = await run(chatCutAfterText);

    expect(outcome).toEqual({
      type: "ai_client_error",
      kind: "stream_interrupted",
      afterFirstEvent: true,
    });
    expect(aiClient.calls).toHaveLength(1);
  });

  it("applies no card when the cut comes after the card started", async () => {
    const { outcome } = await run({
      ...chatTextOnly,
      scripts: [[text("Te la paso a 6."), outputStarted(), fail("stream_interrupted")]],
    });

    expect(outcome).toEqual({
      type: "ai_client_error",
      kind: "stream_interrupted",
      afterFirstEvent: true,
    });
  });

  it("reports a failure before any event as not after the first event", async () => {
    const { outcome } = await run({ ...chatTextOnly, scripts: [[fail("stream_interrupted")]] });

    expect(outcome).toEqual({
      type: "ai_client_error",
      kind: "stream_interrupted",
      afterFirstEvent: false,
    });
  });
});
