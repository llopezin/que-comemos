// Row 2, latency, at the route seam: the request's abort signal reaches the
// AI Client, and an aborted call emits no SSE event.
import { describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../../test/support/fake-ai-client";
import { hangs } from "../../../test/support/scenarios";
import { testDeps } from "../../../test/support/server-deps";
import { createApp } from "../app";

function proposalsRequest(signal: AbortSignal) {
  return new Request("http://localhost/api/proposals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ingredients: hangs.ingredients, allergies: hangs.allergies }),
    signal,
  });
}

async function untilCalled(ai: ReturnType<typeof createFakeAiClient>) {
  await expect.poll(() => ai.calls.length).toBe(1);
  const call = ai.calls[0];
  if (call === undefined) throw new Error("the AI Client was not called");
  return call;
}

describe("POST /api/proposals, abort (row 2)", () => {
  it("aborts the AI Client's signal when the request's signal aborts", async () => {
    const ai = createFakeAiClient(hangs.scripts);
    const app = createApp(testDeps({ aiClientFactory: () => ai }));
    const controller = new AbortController();

    const res = await app.request(proposalsRequest(controller.signal));
    expect(res.status).toBe(200);
    const call = await untilCalled(ai);
    expect(call.signal.aborted).toBe(false);

    controller.abort();

    expect(call.signal.aborted).toBe(true);
  });

  it("emits no SSE event for an aborted call", async () => {
    const ai = createFakeAiClient(hangs.scripts);
    const app = createApp(testDeps({ aiClientFactory: () => ai }));
    const controller = new AbortController();

    const res = await app.request(proposalsRequest(controller.signal));
    await untilCalled(ai);
    controller.abort();

    expect(await res.text()).toBe("");
  });
});
