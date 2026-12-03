// POST /api/proposals: validates the body, then streams the proposals use
// case's outcome as exactly one terminal SSE event.
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { allergyProfileSchema } from "../../shared/allergens";
import { codePointLength, INGREDIENT_LIST_MAX, isBlank } from "../../shared/ingredient-list";
import type { ProposalsEvent, UsageLimitError, ValidationError } from "../../shared/proposals";
import type { AppDeps } from "../deps";
import { createTokenBucketLimiter } from "../limiter";
import {
  proposeRecipes,
  type ProposalOutcome,
  type ProposeRecipesRequest,
} from "../use-cases/propose-recipes";

const METER_NAME = "quecomemos-api";

export function proposalsRoute(deps: AppDeps) {
  const route = new Hono();
  const ipFloor = createTokenBucketLimiter({ ...deps.config.ipFloor, clock: deps.clock });

  route.post("/", async (c) => {
    // 1. Validation (400).
    const validated = validate(await readJson(c));
    if (!validated.ok) return c.json(validated.error, 400);

    // 2. The IP floor (429).
    const floor = ipFloor.take(deps.clientIp(c));
    if (!floor.allowed) {
      const body: UsageLimitError = {
        error: "usage_limit",
        scope: "ip",
        resetAt: floor.resetAt.toISOString(),
      };
      return c.json(body, 429);
    }

    // 3. Build the AI Client (503 on MissingApiKeyError), before any stream.
    const aiClient = deps.aiClientFactory();

    // 4. Stream. The request's signal aborts the use case and the AI call.
    const signal = c.req.raw.signal;
    const meter = deps.meterProvider.getMeter(METER_NAME);
    return streamSSE(c, async (stream) => {
      const { outcome } = await proposeRecipes({ aiClient, meter }, validated.request, signal);
      const { event, data } = toEvent(outcome);
      await stream.writeSSE({ event, data: JSON.stringify(data) });
    });
  });

  return route;
}

function toEvent(outcome: ProposalOutcome): ProposalsEvent {
  switch (outcome.type) {
    case "result":
      return { event: "result", data: { cards: outcome.cards, discarded: outcome.discarded } };
    case "no_safe_recipes":
      return { event: "no_safe_recipes", data: {} };
    case "error":
      return { event: "error", data: { kind: outcome.kind } };
  }
}

/** The parsed JSON body, or `undefined` when it isn't JSON. */
async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

type Validated =
  { ok: true; request: ProposeRecipesRequest } | { ok: false; error: ValidationError };

function validate(body: unknown): Validated {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};

  const ingredients = typeof fields.ingredients === "string" ? fields.ingredients : "";
  if (isBlank(ingredients)) return ingredientsError("empty");
  if (codePointLength(ingredients) > INGREDIENT_LIST_MAX) return ingredientsError("too_long");

  const allergies = allergyProfileSchema.safeParse(fields.allergies);
  if (!allergies.success) {
    return { ok: false, error: { error: "validation", field: "allergies", reason: "invalid" } };
  }

  return { ok: true, request: { ingredientList: ingredients, allergyProfile: allergies.data } };
}

function ingredientsError(reason: "empty" | "too_long"): Validated {
  return {
    ok: false,
    error: { error: "validation", field: "ingredients", reason, max: INGREDIENT_LIST_MAX },
  };
}
