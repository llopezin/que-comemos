// The pieces the AI routes share: the body, the IP floor (429), the AI Client
// (503), and what the Person is told about each AI Client failure.
import type { Context } from "hono";
import type { AiUnavailableError, UsageLimitError } from "../../shared/proposals";
import type { AiClient, AiClientErrorKind } from "../ai-client";
import { MissingApiKeyError } from "../ai-client-factory";
import type { AppDeps } from "../deps";
import type { RouteLimits } from "../limiter";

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
 * After validation, before any stream: takes from the IP floor (429), then
 * builds the AI Client (503 on MissingApiKeyError). Either the client, or the
 * response to send instead.
 */
export function openAiCall(
  c: Context,
  deps: AppDeps,
  { ipFloor }: RouteLimits,
): { ok: true; aiClient: AiClient } | { ok: false; response: Response } {
  const floor = ipFloor.take(deps.clientIp(c));
  if (!floor.allowed) {
    const body: UsageLimitError = {
      error: "usage_limit",
      scope: "ip",
      resetAt: floor.resetAt.toISOString(),
    };
    return { ok: false, response: c.json(body, 429) };
  }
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
