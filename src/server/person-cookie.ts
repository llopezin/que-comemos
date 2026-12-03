import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";

/** The anonymous Person id cookie (ADR 0003). Unsigned: it only keys usage counters. */
export const PERSON_COOKIE = "qc_pid";

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

declare module "hono" {
  interface ContextVariableMap {
    personId: string;
  }
}

/**
 * Issues `qc_pid` on every response that passes through when it is missing or
 * invalid, and puts the Person id on the context: the valid incoming cookie,
 * or the id just issued, so a first request is keyed by its own new id.
 */
export function personCookie(): MiddlewareHandler {
  return async (c, next) => {
    let personId = getCookie(c, PERSON_COOKIE);
    if (personId === undefined || !UUID.test(personId)) {
      personId = crypto.randomUUID();
      setCookie(c, PERSON_COOKIE, personId, {
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
        maxAge: ONE_YEAR_SECONDS,
      });
    }
    c.set("personId", personId);
    await next();
  };
}

/** The Person id `personCookie` put on the context. Throws if it isn't mounted. */
export function personIdOf(c: Context): string {
  const personId = c.get("personId");
  // Typed as always set; at runtime it is missing when the middleware isn't mounted.
  if (!personId) throw new Error("personCookie() must run before this route");
  return personId;
}
