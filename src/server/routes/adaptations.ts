// POST /api/adaptations: one Adaptation Chat turn. Validates the body,
// re-checks the incoming card, then streams the use case's live events and
// its closing events as SSE.
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import {
  adaptationsRequestSchema,
  type AdaptationLiveEvent,
  type AdaptationsErrorKind,
  type AdaptationsEvent,
  type AdaptationsValidationError,
} from "../../shared/adaptations";
import { checkAllergens } from "../../shared/allergen-check";
import { PERSON_MESSAGE_MAX } from "../../shared/chat-window";
import { codePointLength, isBlank } from "../../shared/ingredient-list";
import type { AiUnavailableError, UsageLimitError } from "../../shared/proposals";
import type { AiClient, AiClientErrorKind } from "../ai-client";
import { MissingApiKeyError } from "../ai-client-factory";
import type { AppDeps } from "../deps";
import type { RouteLimits } from "../limiter";
import {
  adaptRecipe,
  type AdaptationOutcome,
  type AdaptRecipeRequest,
} from "../use-cases/adapt-recipe";

const METER_NAME = "quecomemos-api";

export function adaptationsRoute(deps: AppDeps, { ipFloor }: RouteLimits) {
  const route = new Hono();

  route.post("/", async (c) => {
    // 1. Validation (400).
    const validated = validate(await readJson(c));
    if (!validated.ok) return c.json(validated.error, 400);

    // 2. The IP floor shared with proposals (429).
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
    let aiClient: AiClient;
    try {
      aiClient = deps.aiClientFactory();
    } catch (error) {
      if (!(error instanceof MissingApiKeyError)) throw error;
      return c.json({ error: "ai_unavailable" } satisfies AiUnavailableError, 503);
    }

    // 4. Stream. The request's signal aborts the use case and the AI call;
    // once it has, nothing more is written: the client is gone.
    const signal = c.req.raw.signal;
    const meter = deps.meterProvider.getMeter(METER_NAME);
    return streamSSE(c, async (stream) => {
      let writes = Promise.resolve();
      const write = (event: AdaptationsEvent) => {
        writes = writes.then(async () => {
          if (signal.aborted) return;
          await stream.writeSSE({ event: event.event, data: JSON.stringify(event.data) });
        });
      };

      const { outcome } = await adaptRecipe(
        { aiClient, meter },
        validated.request,
        signal,
        (event) => {
          write(liveEvent(event));
        },
      );
      for (const event of closingEvents(outcome)) write(event);
      await writes;
    });
  });

  return route;
}

function liveEvent(event: AdaptationLiveEvent): AdaptationsEvent {
  switch (event.type) {
    case "text":
      return { event: "text", data: { delta: event.delta } };
    case "card_pending":
      return { event: "card_pending", data: {} };
  }
}

/** What the Person is told about each AI Client failure. Aborts have no event. */
const ERROR_KINDS: Record<Exclude<AiClientErrorKind, "aborted">, AdaptationsErrorKind> = {
  rate_limited: "overloaded",
  overloaded: "overloaded",
  server_error: "overloaded",
  rejected_request: "overloaded",
  stream_interrupted: "overloaded",
  timeout: "timeout",
  stalled: "timeout",
};

/**
 * The events that close the turn: exactly one `done` or `error`, after any
 * `card` or `not_applied`. A cut after the first event, a text-only reply
 * cut off at `max_tokens`, or an abort, closes with nothing.
 */
function closingEvents(outcome: AdaptationOutcome): AdaptationsEvent[] {
  const done: AdaptationsEvent = { event: "done", data: {} };
  switch (outcome.type) {
    case "card":
      return [{ event: "card", data: { card: outcome.card } }, done];
    case "not_applied": {
      const { type: _, ...data } = outcome;
      return [{ event: "not_applied", data }, done];
    }
    case "text_only":
      return [done];
    case "error":
      return [{ event: "error", data: { kind: outcome.kind } }];
    case "ai_client_error":
      if (outcome.kind === "stream_interrupted" && outcome.afterFirstEvent) return [];
      return [{ event: "error", data: { kind: ERROR_KINDS[outcome.kind] } }];
    case "text_cut":
    case "aborted":
      return [];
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
  { ok: true; request: AdaptRecipeRequest } | { ok: false; error: AdaptationsValidationError };

/** Field by field against the shared request schema, message first. */
function validate(body: unknown): Validated {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const schema = adaptationsRequestSchema.shape;

  // A missing or non-string message counts as empty.
  const parsed = schema.message.safeParse(fields.message);
  const message = parsed.success ? parsed.data : "";
  if (isBlank(message)) return messageError("empty");
  if (codePointLength(message) > PERSON_MESSAGE_MAX) return messageError("too_long");

  const card = schema.card.safeParse(fields.card);
  if (!card.success) return invalid("card");
  const window = schema.window.safeParse(fields.window);
  if (!window.success) return invalid("window");
  const allergies = schema.allergies.safeParse(fields.allergies);
  if (!allergies.success) return invalid("allergies");

  // The browser's union is never trusted. A conflict with the profile doesn't
  // refuse the turn: only a new card must pass the Allergen Check.
  const { allergens } = checkAllergens(card.data, allergies.data);
  return {
    ok: true,
    request: {
      card: { ...card.data, allergens },
      allergyProfile: allergies.data,
      window: window.data,
      message,
    },
  };
}

function messageError(reason: "empty" | "too_long"): Validated {
  return {
    ok: false,
    error: { error: "validation", field: "message", reason, max: PERSON_MESSAGE_MAX },
  };
}

function invalid(field: "card" | "window" | "allergies"): Validated {
  return { ok: false, error: { error: "validation", field, reason: "invalid" } };
}
