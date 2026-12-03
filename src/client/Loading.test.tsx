// Row 2, latency: the loading state, the slow message and Detener, in jsdom
// against the in-process app with the fake AI Client hanging until aborted.
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { hangs } from "../../test/support/scenarios";

function renderWithAi(scripts: readonly Script[]) {
  const ai = createFakeAiClient(scripts);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  return { ai, ...rendered };
}

const list = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Lo que tienes" });
const proponer = () => screen.getByRole("button", { name: "Proponer" });

/** The fake's call, once the request has reached it. */
async function reachedCall(ai: ReturnType<typeof createFakeAiClient>) {
  await waitFor(() => {
    expect(ai.calls).toHaveLength(1);
  });
  const call = ai.calls[0];
  if (call === undefined) throw new Error("the AI Client was not called");
  return call;
}

describe("Detener (row 2)", () => {
  it("aborts the in-flight call all the way to the AI Client and keeps the list", async () => {
    const user = userEvent.setup();
    const { ai } = renderWithAi(hangs.scripts);

    await user.type(list(), hangs.ingredients);
    await user.click(proponer());
    const call = await reachedCall(ai);
    expect(call.signal.aborted).toBe(false);

    await user.click(screen.getByRole("button", { name: "Detener" }));

    await waitFor(() => {
      expect(call.signal.aborted).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Detener" })).toBeNull();
    });
    expect(list().value).toBe(hangs.ingredients);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
