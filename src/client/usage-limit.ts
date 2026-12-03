// Our usage limit, shared by proposals and the Adaptation Chat: one amber
// banner, and Proponer, Enviar and Reintentar all disabled until `resetAt`.
import { createContext, useEffect, useState } from "react";
import type { UsageLimitError } from "../shared/proposals";
import { USAGE_LIMIT_TIME_ZONE } from "../shared/usage-limit";

/** A 429 of ours: which limit was hit, and when it lets the Person send again. */
export type ActiveUsageLimit = Pick<UsageLimitError, "scope" | "resetAt">;

export interface UsageLimit {
  /** A limit holds now, until its `resetAt`: Proponer, Enviar and Reintentar are disabled. */
  limited: boolean;
  /** A chat turn hit our usage limit: limit everything until its `resetAt`. */
  reportChatLimit: (limit: ActiveUsageLimit) => void;
}

/** Provided by App. The default never limits, for a chat rendered on its own. */
export const UsageLimitContext = createContext<UsageLimit>({
  limited: false,
  reportChatLimit: () => {},
});

/** The limit a `usage_limit` outcome, or our 429's body, carries. */
export function limitOf({ scope, resetAt }: ActiveUsageLimit): ActiveUsageLimit {
  return { scope, resetAt };
}

/** Of two limits, either of which may be missing, the one with the later `resetAt`. */
export function later(
  a: ActiveUsageLimit | undefined,
  b: ActiveUsageLimit | undefined,
): ActiveUsageLimit | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a.resetAt) >= Date.parse(b.resetAt) ? a : b;
}

/** `limit` while the clock is still before its `resetAt`. Re-renders when it passes. */
export function useUntil(limit: ActiveUsageLimit | undefined): ActiveUsageLimit | undefined {
  const until = limit?.resetAt;
  /** The last `until` the clock has passed. */
  const [passed, setPassed] = useState<string>();

  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(
      () => {
        setPassed(until);
      },
      Math.max(0, Date.parse(until) - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [until]);

  return until !== undefined && passed !== until ? limit : undefined;
}

/** `resetAt` as the Person reads it: HH:MM in the zone where the day's budget resets. */
export function resetClockTime(resetAt: string): string {
  return new Intl.DateTimeFormat("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: USAGE_LIMIT_TIME_ZONE,
  }).format(new Date(resetAt));
}

/** The amber banner's copy for the limit that holds. */
export function usageLimitCopy(limit: ActiveUsageLimit): string {
  switch (limit.scope) {
    case "ip":
      return "Demasiadas peticiones seguidas; espera unos minutos.";
    case "person":
      return `Has llegado al límite de uso de hoy. Vuelve a partir de las ${resetClockTime(limit.resetAt)}.`;
  }
}
