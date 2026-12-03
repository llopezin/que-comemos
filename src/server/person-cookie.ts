import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";

/** The anonymous Person id cookie (ADR 0003). Unsigned: it only keys usage counters. */
export const PERSON_COOKIE = "qc_pid";

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Issues `qc_pid` on every response that passes through when it is missing or invalid. */
export function personCookie(): MiddlewareHandler {
  return async (c, next) => {
    const current = getCookie(c, PERSON_COOKIE);
    if (current === undefined || !UUID.test(current)) {
      setCookie(c, PERSON_COOKIE, crypto.randomUUID(), {
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
        maxAge: ONE_YEAR_SECONDS,
      });
    }
    await next();
  };
}
