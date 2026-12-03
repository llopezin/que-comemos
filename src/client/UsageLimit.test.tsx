// The Usage Limit in the UI (matrix row 10): our 429 keeps its scope all the
// way to the amber banner. Each test runs the real in-process app, whose
// daily budget is spent or set to nothing.
import { act, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp, type RenderAppOptions } from "../../test/support/render-app";
import { loadConfig } from "../server/config";
import type { AppDeps } from "../server/deps";
import { PROPOSALS_PATH } from "../shared/proposals";

const PERSON_COPY = "Has llegado al límite de uso de hoy. Vuelve a partir de las 00:00.";
const IP_COPY = "Demasiadas peticiones seguidas; espera unos minutos.";

/** Midday in Madrid (UTC+1 in January), on both the server's and the browser's clock. */
const T0 = new Date("2026-01-15T11:00:00Z");
/** 00:00 on 16 January in Madrid: when the day's budget resets. */
const NEXT_MIDNIGHT = new Date("2026-01-15T23:00:00Z");

type Person = ReturnType<typeof userEvent.setup>;

/** The in-process app on the test's clock, with a daily budget of `dailyUsd`. */
function renderWithBudget(
  dailyUsd: number,
  scripts: readonly Script[] = [],
  options: RenderAppOptions = {},
) {
  const base = loadConfig({ NODE_ENV: "test" });
  const ai = createFakeAiClient(scripts);
  const deps: Partial<AppDeps> = {
    config: { ...base, usageLimit: { ...base.usageLimit, dailyUsd } },
    clock: { now: () => new Date(Date.now()) },
    aiClientFactory: () => ai,
  };
  return renderApp({ ...options, deps: { ...deps, ...options.deps } });
}

const list = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Lo que tienes" });
const proponer = () => screen.getByRole<HTMLButtonElement>("button", { name: "Proponer" });

let person: Person;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(T0);
  person = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Moves both clocks to just before, then to, the budget's reset. */
function advanceTo(time: Date) {
  act(() => {
    vi.advanceTimersByTime(time.getTime() - Date.now());
  });
}

describe("a Person at their Usage Limit", () => {
  it("on Proponer: the person copy with 00:00, Proponer disabled until the reset, the list kept, sent once", async () => {
    const { requests } = renderWithBudget(0);
    const proposalPosts = () =>
      requests.filter((r) => r.method === "POST" && r.path === PROPOSALS_PATH);

    await person.type(list(), "huevos");
    await person.click(proponer());

    const banner = await screen.findByText(PERSON_COPY);
    expect(banner.closest("[role=alert]")?.className).toContain("amber");
    expect(screen.queryByText(IP_COPY)).toBeNull();
    expect(proponer().disabled).toBe(true);
    expect(list().value).toBe("huevos");
    await person.click(proponer());
    advanceTo(new Date(NEXT_MIDNIGHT.getTime() - 1000));
    expect(proponer().disabled).toBe(true);
    expect(proposalPosts()).toHaveLength(1);

    advanceTo(NEXT_MIDNIGHT);

    expect(proponer().disabled).toBe(false);
    expect(screen.queryByText(PERSON_COPY)).toBeNull();
    expect(proposalPosts()).toHaveLength(1);
  });
});
