import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  hangUntilAbort,
  outputStarted,
  output,
  text,
} from "../../../test/support/fake-ai-client";
import { createTestMetrics } from "../../../test/support/metrics";
import { chatTextOnly, type ChatScenario } from "../../../test/support/scenarios";
import { adaptRecipe, type AdaptationEvent } from "./adapt-recipe";

const usage = {
  inputTokens: 1200,
  outputTokens: 60,
  cacheReadInputTokens: 900,
  cacheCreationInputTokens: 0,
};

function start(scenario: ChatScenario, signal = new AbortController().signal) {
  const aiClient = createFakeAiClient(scenario.scripts);
  const { meterProvider } = createTestMetrics();
  const events: AdaptationEvent[] = [];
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
  return { aiClient, events, pending };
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
      scripts: [[text("Te la paso a 6."), outputStarted(), output({ name: "x" }), done()]],
    });

    const { outcome } = await pending;

    expect(outcome.type).not.toBe("text_only");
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
