// Row 2, latency: the loading state, the slow message and Detener, in jsdom
// against the in-process app with the fake AI Client hanging until aborted.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    const person = userEvent.setup();
    const { ai } = renderWithAi(hangs.scripts);

    await person.click(list());
    await person.paste(hangs.ingredients);
    await person.click(proponer());
    const call = await reachedCall(ai);
    expect(call.signal.aborted).toBe(false);

    await person.click(screen.getByRole("button", { name: "Detener" }));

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

const SLOW = /^Está tardando más de lo normal/;

/** Advances fake time and lets React and the in-process app settle. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("the loading state (row 2), on fake time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Testing Library's async helpers (userEvent, waitFor) wait on setTimeout,
  // which fake timers freeze, so these tests use the synchronous fireEvent.
  function setupAndPropose() {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    const rendered = renderWithAi(hangs.scripts);
    fireEvent.change(list(), { target: { value: hangs.ingredients } });
    fireEvent.click(proponer());
    return rendered;
  }

  it("shows skeleton mini-cards, the elapsed seconds and Detener from the first second", async () => {
    setupAndPropose();

    const loading = screen.getByRole("region", { name: "Buscando recetas" });
    expect(within(loading).getAllByRole("listitem").length).toBeGreaterThanOrEqual(2);
    within(loading).getByText("0 s");
    within(loading).getByRole("button", { name: "Detener" });

    await wait(1000);
    within(loading).getByText("1 s");
  });

  it("says it is taking longer than usual from 20 s, and Detener still stops it", async () => {
    const { ai } = setupAndPropose();

    await wait(19_000);
    screen.getByText("19 s");
    expect(screen.queryByText(SLOW)).toBeNull();

    await wait(1000);
    screen.getByText("Está tardando más de lo normal (20 s). Puedes esperar o detenerlo.");
    await wait(3000);
    screen.getByText("Está tardando más de lo normal (23 s). Puedes esperar o detenerlo.");

    const call = ai.calls[0];
    if (call === undefined) throw new Error("the AI Client was not called");
    fireEvent.click(screen.getByRole("button", { name: "Detener" }));
    await wait(0);

    expect(call.signal.aborted).toBe(true);
    expect(screen.queryByRole("region", { name: "Buscando recetas" })).toBeNull();
    expect(screen.queryByText(SLOW)).toBeNull();
    expect(list().value).toBe(hangs.ingredients);
  });

  it("restarts the count when Proponer is pressed again while loading", async () => {
    const ai = createFakeAiClient([...hangs.scripts, ...hangs.scripts]);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    renderApp({ deps: { aiClientFactory: () => ai } });
    fireEvent.change(list(), { target: { value: hangs.ingredients } });
    fireEvent.click(proponer());
    await wait(21_000);
    screen.getByText(SLOW);

    fireEvent.click(proponer());
    await wait(0);

    screen.getByText("0 s");
    expect(screen.queryByText(SLOW)).toBeNull();
    expect(ai.calls[0]?.signal.aborted).toBe(true);
  });
});
