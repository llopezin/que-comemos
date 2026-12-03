// The pieces the AI routes share: the body, the IP floor and the Usage Limit
// (429), the AI Client (503), and what the Person is told about each AI Client failure.
import type { Context } from "hono";
import type { AiUnavailableError, UsageLimitError } from "../../shared/proposals";
import type { AiClient, AiClientErrorKind } from "../ai-client";
import { MissingApiKeyError } from "../ai-client-factory";
import type { AppDeps } from "../deps";
import type { RouteLimits } from "../limiter";
import { personIdOf } from "../person-cookie";

export const METER_NAME = "quecomemos-api";

/** The parsed JSON body, or `undefined` when it isn't JSON. */
export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

/** What the Person is told about each AI Client failure. Aborts have no event. */
export const AI_ERROR_KINDS: Record<
  Exclude<AiClientErrorKind, "aborted">,
  "overloaded" | "timeout"
> = {
  rate_limited: "overloaded",
  overloaded: "overloaded",
  server_error: "overloaded",
  rejected_request: "overloaded",
  stream_interrupted: "overloaded",
  timeout: "timeout",
  stalled: "timeout",
};

/**
 * After validation, before any stream: takes from the IP floor (429 `ip`),
 * checks the Person's Usage Limit (429 `person`), then builds the AI Client
 * (503 on MissingApiKeyError). Either the client, or the response to send
 * instead. A refused request never builds the AI Client.
 */
export function openAiCall(
  c: Context,
  deps: AppDeps,
  { ipFloor, usageLimit }: RouteLimits,
): { ok: true; aiClient: AiClient } | { ok: false; response: Response } {
  const floor = ipFloor.take(deps.clientIp(c));
  if (!floor.allowed) return { ok: false, response: limited(c, "ip", floor.resetAt) };
  const budget = usageLimit.check(personIdOf(c));
  if (!budget.allowed) return { ok: false, response: limited(c, "person", budget.resetAt) };
  try {
    return { ok: true, aiClient: deps.aiClientFactory() };
  } catch (error) {
    if (!(error instanceof MissingApiKeyError)) throw error;
    return {
      ok: false,
      response: c.json({ error: "ai_unavailable" } satisfies AiUnavailableError, 503),
    };
  }
}

function limited(c: Context, scope: UsageLimitError["scope"], resetAt: Date): Response {
  const body: UsageLimitError = { error: "usage_limit", scope, resetAt: resetAt.toISOString() };
  return c.json(body, 429);
}
