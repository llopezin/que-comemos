// Row 2, latency, at the use-case seam: the caller's signal reaches the AI
// Client, and an abort ends quietly with the usage reported so far.
import { describe, expect, it } from "vitest";
import { createFakeAiClient, hangUntilAbort } from "../../../test/support/fake-ai-client";
import { createTestMetrics } from "../../../test/support/metrics";
import { hangs } from "../../../test/support/scenarios";
import { proposeRecipes } from "./propose-recipes";

const usage = {
  inputTokens: 900,
  outputTokens: 40,
  cacheReadInputTokens: 700,
  cacheCreationInputTokens: 0,
};

describe("proposeRecipes, abort (row 2)", () => {
  it("passes the caller's signal to the AI Client and ends as aborted, keeping the usage", async () => {
    const aiClient = createFakeAiClient([[hangUntilAbort({ usage })]]);
    const { meterProvider } = createTestMetrics();
    const controller = new AbortController();

    const pending = proposeRecipes(
      { aiClient, meter: meterProvider.getMeter("test") },
      { ingredientList: hangs.ingredients, allergyProfile: hangs.allergies },
      controller.signal,
    );
    await expect.poll(() => aiClient.calls.length).toBe(1);
    controller.abort();
    const proposal = await pending;

    expect(aiClient.calls[0]?.signal.aborted).toBe(true);
    expect(proposal.outcome).toEqual({ type: "aborted" });
    expect(proposal.usage).toEqual(usage);
  });
});
