// Our usage limit, shared by proposals and the Adaptation Chat: one amber
// banner, and Proponer and Enviar both disabled until `resetAt`.
import { createContext, useEffect, useState } from "react";

export interface UsageLimit {
  /** Our usage limit was hit and `resetAt` hasn't passed yet. */
  limited: boolean;
  /** A chat turn hit our usage limit: limit everything until `resetAt`. */
  reportChatLimit: (resetAt: string) => void;
}

/** Provided by App. The default never limits, for a chat rendered on its own. */
export const UsageLimitContext = createContext<UsageLimit>({
  limited: false,
  reportChatLimit: () => {},
});

/** The later of two ISO times, either of which may be missing. */
export function later(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** Whether the clock is still before `until` (an ISO time). Re-renders when it passes. */
export function useUntil(until: string | undefined): boolean {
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

  return until !== undefined && passed !== until;
}
