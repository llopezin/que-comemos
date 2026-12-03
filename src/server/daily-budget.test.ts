import { describe, expect, it } from "vitest";
import { createDailyBudget } from "./daily-budget";

const ANA = "4f6c1a52-3b9e-4d1a-9c7e-2b8f0e5d6a31";
const BEA = "9a1d7e40-6c2b-4f8e-8d3a-5e7b1c0f2a64";

/** A budget of $0.25 a day in Madrid, on a clock the test moves. */
function setup(start: string) {
  let now = new Date(start);
  const budget = createDailyBudget({
    dailyUsd: 0.25,
    timeZone: "Europe/Madrid",
    clock: { now: () => now },
  });
  const moveTo = (instant: string) => {
    now = new Date(instant);
  };
  return { budget, moveTo };
}

/** When a Person who has spent the whole budget at `now` may spend again. */
function resetAtFrom(now: string): string {
  const { budget } = setup(now);
  budget.charge(ANA, 0.25);
  const decision = budget.check(ANA);
  if (decision.allowed) throw new Error("expected a refusal");
  return decision.resetAt.toISOString();
}

describe("the daily budget", () => {
  it("allows a Person who has spent nothing today", () => {
    const { budget } = setup("2026-01-15T12:00:00Z");

    expect(budget.check(ANA)).toEqual({ allowed: true });
  });

  it("allows a Person under the cap, and refuses once they are at it or over it", () => {
    const { budget } = setup("2026-01-15T12:00:00Z");

    budget.charge(ANA, 0.1);
    budget.charge(ANA, 0.1);
    expect(budget.check(ANA).allowed).toBe(true);

    budget.charge(ANA, 0.05);
    expect(budget.check(ANA).allowed).toBe(false);

    budget.charge(ANA, 0.3);
    expect(budget.check(ANA).allowed).toBe(false);
  });

  it("counts each Person separately", () => {
    const { budget } = setup("2026-01-15T12:00:00Z");

    budget.charge(ANA, 0.25);

    expect(budget.check(ANA).allowed).toBe(false);
    expect(budget.check(BEA)).toEqual({ allowed: true });
  });

  describe("resetAt is the next 00:00 in Europe/Madrid", () => {
    it("in winter (UTC+1)", () => {
      expect(resetAtFrom("2026-01-15T12:00:00Z")).toBe("2026-01-15T23:00:00.000Z");
    });

    it("in summer (UTC+2)", () => {
      expect(resetAtFrom("2026-07-15T12:00:00Z")).toBe("2026-07-15T22:00:00.000Z");
    });

    it("on the last Sunday of March, when the clocks go forward", () => {
      expect(resetAtFrom("2026-03-28T12:00:00Z")).toBe("2026-03-28T23:00:00.000Z");
      expect(resetAtFrom("2026-03-29T12:00:00Z")).toBe("2026-03-29T22:00:00.000Z");
    });

    it("on the last Sunday of October, when the clocks go back", () => {
      expect(resetAtFrom("2026-10-24T12:00:00Z")).toBe("2026-10-24T22:00:00.000Z");
      expect(resetAtFrom("2026-10-25T12:00:00Z")).toBe("2026-10-25T23:00:00.000Z");
    });

    it("just before and just after midnight", () => {
      expect(resetAtFrom("2026-01-15T22:59:59.999Z")).toBe("2026-01-15T23:00:00.000Z");
      expect(resetAtFrom("2026-01-15T23:00:00.000Z")).toBe("2026-01-16T23:00:00.000Z");
    });
  });

  it("gives a Person the whole budget again from 00:00 Madrid", () => {
    const { budget, moveTo } = setup("2026-01-15T12:00:00Z");
    budget.charge(ANA, 0.25);

    moveTo("2026-01-15T22:59:59.999Z");
    expect(budget.check(ANA).allowed).toBe(false);

    moveTo("2026-01-15T23:00:00.000Z");
    expect(budget.check(ANA)).toEqual({ allowed: true });
    budget.charge(ANA, 0.2);
    expect(budget.check(ANA)).toEqual({ allowed: true });
  });

  it("sweeps the counters of earlier days", () => {
    const { budget, moveTo } = setup("2026-01-15T12:00:00Z");
    budget.charge(ANA, 0.1);
    budget.charge(BEA, 0.1);
    expect(budget.size()).toBe(2);

    moveTo("2026-01-16T12:00:00Z");
    budget.charge(BEA, 0.05);

    expect(budget.size()).toBe(1);
  });
});
