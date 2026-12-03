// The pieces the AI routes share: the body, the IP floor and the Usage Limit
// (429), the AI Client (503), and what the Person is told about each AI Client failure.
import { trace } from "@opentelemetry/api";
import type { Context } from "hono";
import type { AiUnavailableError, UsageLimitError } from "../../shared/proposals";
import type { AiClient, AiClientErrorKind, Usage } from "../ai-client";
import { MissingApiKeyError } from "../ai-client-factory";
import { estimateCost } from "../ai/cost";
import type { AppDeps } from "../deps";
import type { RouteLimits } from "../limiter";
import { personIdOf } from "../person-cookie";

export const METER_NAME = "quecomemos-api";

/** On the request span: `allowed`, `ip` or `person`. Never the Person id (ADR 0003). */
const USAGE_LIMIT_RESULT = "app.usage_limit.result";
/** On the request span, once charged: the estimated USD charged to the Person. */
const USAGE_LIMIT_COST_USD = "app.usage_limit.cost_usd";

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

export interface OpenedAiCall {
  ok: true;
  aiClient: AiClient;
  /**
   * Charges the Person's Usage Limit with the estimated cost of `usage` on
   * the route's model. Call it as soon as the use case returns, on every
   * outcome: it needs nothing from the request, so it still works after the
   * client has gone.
   */
  charge: (usage: Usage) => void;
}

/**
 * After validation, before any stream: takes from the IP floor (429 `ip`),
 * checks the Person's Usage Limit (429 `person`), then builds the AI Client
 * for the route's model (503 on MissingApiKeyError, logging the missing variable). Either the client, or the response to send
 * instead. A refused request never builds the AI Client.
 */
export function openAiCall(
  c: Context,
  deps: AppDeps,
  { ipFloor, usageLimit }: RouteLimits,
  model: string,
): OpenedAiCall | { ok: false; response: Response } {
  // The request span, held here: the charge may run after the client has gone.
  const span = trace.getActiveSpan();
  const floor = ipFloor.take(deps.clientIp(c));
  if (!floor.allowed) {
    span?.setAttribute(USAGE_LIMIT_RESULT, "ip");
    return { ok: false, response: limited(c, "ip", floor.resetAt) };
  }
  const personId = personIdOf(c);
  const budget = usageLimit.check(personId);
  if (!budget.allowed) {
    span?.setAttribute(USAGE_LIMIT_RESULT, "person");
    return { ok: false, response: limited(c, "person", budget.resetAt) };
  }
  span?.setAttribute(USAGE_LIMIT_RESULT, "allowed");
  const charge = (usage: Usage) => {
    const costUsd = costOf(deps, model, usage);
    usageLimit.charge(personId, costUsd);
    span?.setAttribute(USAGE_LIMIT_COST_USD, costUsd);
  };
  try {
    return { ok: true, aiClient: deps.aiClientFactory(model), charge };
  } catch (error) {
    if (!(error instanceof MissingApiKeyError)) throw error;
    // The variable's name only: never the error, whose stack and message add nothing.
    deps.logger.warn({ missingVariable: error.variable }, "AI Client unavailable: API key not set");
    return {
      ok: false,
      response: c.json({ error: "ai_unavailable" } satisfies AiUnavailableError, 503),
    };
  }
}

/**
 * The estimated cost of `usage` on `model`. Config refuses an unpriced model
 * at startup, so $0 with a warning is only a defensive fallback.
 */
function costOf(deps: AppDeps, model: string, usage: Usage): number {
  const cost = estimateCost(model, usage);
  if (cost !== undefined) return cost;
  deps.logger.warn({ model }, "No price for the model: charged $0 to the Usage Limit");
  return 0;
}

function limited(c: Context, scope: UsageLimitError["scope"], resetAt: Date): Response {
  const body: UsageLimitError = { error: "usage_limit", scope, resetAt: resetAt.toISOString() };
  return c.json(body, 429);
}
