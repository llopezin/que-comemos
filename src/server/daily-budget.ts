// The per-Person Usage Limit: estimated spend per calendar day, in memory.
// It sits beside the token bucket but has its own interface, because it is
// checked before a call and charged a dollar amount after it. Redis could
// replace it behind the same interface (ADR 0003).
import type { Clock } from "./deps";
import type { LimitDecision } from "./limiter";

export interface DailyBudget {
  /** Whether `personId` may make another call today, or when they may. */
  check(personId: string): LimitDecision;
  /** Adds `costUsd` to what `personId` has spent today. */
  charge(personId: string, costUsd: number): void;
  /** How many Persons have a counter: today's only, once earlier days are swept. */
  size(): number;
}

export interface DailyBudgetOptions {
  /** The most a Person may spend per calendar day, in USD. */
  dailyUsd: number;
  /** The IANA time zone whose midnight starts the day. */
  timeZone: string;
  clock: Clock;
}

interface Spend {
  day: string;
  usd: number;
}

export function createDailyBudget({ dailyUsd, timeZone, clock }: DailyBudgetOptions): DailyBudget {
  const calendar = zonedCalendar(timeZone);
  const spends = new Map<string, Spend>();
  let sweptDay = "";

  /** Today's date in the time zone, after dropping every earlier day's counter. */
  function today(): { day: string; now: Date } {
    const now = clock.now();
    const day = calendar.dayOf(now);
    if (day !== sweptDay) {
      for (const [personId, spend] of spends) {
        if (spend.day !== day) spends.delete(personId);
      }
      sweptDay = day;
    }
    return { day, now };
  }

  function spentToday(personId: string, day: string): number {
    const spend = spends.get(personId);
    return spend?.day === day ? spend.usd : 0;
  }

  return {
    check(personId) {
      const { day, now } = today();
      if (spentToday(personId, day) < dailyUsd) return { allowed: true };
      return { allowed: false, resetAt: calendar.nextMidnight(now) };
    },
    charge(personId, costUsd) {
      const { day } = today();
      spends.set(personId, { day, usd: spentToday(personId, day) + costUsd });
    },
    size() {
      today();
      return spends.size;
    },
  };
}

/** Dates and midnights in one time zone, from `Intl` time-zone data rather than a fixed offset. */
function zonedCalendar(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  /** The wall-clock fields in the time zone at `instant`. */
  function wallClock(instant: Date) {
    const parts: Record<string, number> = {};
    for (const part of format.formatToParts(instant)) {
      if (part.type !== "literal") parts[part.type] = Number(part.value);
    }
    return parts as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
  }

  /** How far the zone's wall clock is ahead of UTC at `instant`, in ms (whole seconds). */
  function offsetMs(instant: Date): number {
    const w = wallClock(instant);
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
    return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
  }

  return {
    /** The calendar date in the time zone, as YYYY-MM-DD. */
    dayOf(instant: Date): string {
      const w = wallClock(instant);
      return `${String(w.year)}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
    },
    /** The first 00:00 in the time zone after `instant`. */
    nextMidnight(instant: Date): Date {
      const w = wallClock(instant);
      const midnightAsUtc = Date.UTC(w.year, w.month - 1, w.day + 1);
      // Midnight's offset may differ from now's on a clock-change day: take the
      // offset at a first guess, then once more at the corrected instant.
      let guess = midnightAsUtc - offsetMs(new Date(midnightAsUtc));
      guess = midnightAsUtc - offsetMs(new Date(guess));
      return new Date(guess);
    },
  };
}
