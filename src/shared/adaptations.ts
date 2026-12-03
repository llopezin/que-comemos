// The Adaptation Chat HTTP contract (POST /api/adaptations), used by the route
// and the client API. The 429 `usage_limit` and 503 `ai_unavailable` answers
// are the proposals ones, from ./proposals.
import { z } from "zod";
import { allergenIdSchema, allergyProfileSchema } from "./allergens";
import { chatWindowSchema, PERSON_MESSAGE_MAX } from "./chat-window";
import { allergiesValidationErrorSchema } from "./proposals";
import { shownRecipeCardSchema } from "./recipes";

export const ADAPTATIONS_PATH = "/api/adaptations";

/**
 * The request body. Field names match the logger's redaction keys. The
 * message's blank and length checks come after this shape check. The card's
 * `allergens` unions are recomputed by the server, never trusted.
 */
export const adaptationsRequestSchema = z.object({
  card: shownRecipeCardSchema,
  allergies: allergyProfileSchema.readonly(),
  window: chatWindowSchema,
  message: z.string(),
});

export type AdaptationsRequest = z.infer<typeof adaptationsRequestSchema>;

// --- Answers before any stream ---------------------------------------------

export const messageValidationErrorSchema = z.object({
  error: z.literal("validation"),
  field: z.literal("message"),
  reason: z.enum(["empty", "too_long"]),
  max: z.literal(PERSON_MESSAGE_MAX),
});

export const cardValidationErrorSchema = z.object({
  error: z.literal("validation"),
  field: z.literal("card"),
  reason: z.literal("invalid"),
});

/** A window over its caps is rejected, not trimmed: the client trims before sending. */
export const windowValidationErrorSchema = z.object({
  error: z.literal("validation"),
  field: z.literal("window"),
  reason: z.literal("invalid"),
});

/** 400 */
export const adaptationsValidationErrorSchema = z.discriminatedUnion("field", [
  messageValidationErrorSchema,
  cardValidationErrorSchema,
  windowValidationErrorSchema,
  allergiesValidationErrorSchema,
]);

export type AdaptationsValidationError = z.infer<typeof adaptationsValidationErrorSchema>;

/**
 * What an Adaptation Chat turn passes on live, before its outcome: the use
 * case emits these, and the client sees them as the SSE events arrive.
 */
export type AdaptationLiveEvent = { type: "text"; delta: string } | { type: "card_pending" };

// --- The stream --------------------------------------------------------------
// Every turn ends with exactly one `done` or one `error`, except a cut, a
// text-only reply cut off at `max_tokens`, or an abort, which closes with
// nothing: the client shows the first two as cut. `card` and `not_applied`
// come before `done`. There is no `retrying` event.

export const ADAPTATIONS_ERROR_KINDS = ["overloaded", "timeout", "refusal"] as const;

export type AdaptationsErrorKind = (typeof ADAPTATIONS_ERROR_KINDS)[number];

export const textEventDataSchema = z.object({ delta: z.string() });

export const cardEventDataSchema = z.object({ card: shownRecipeCardSchema });

export const notAppliedEventDataSchema = z.discriminatedUnion("reason", [
  /** The conflicting Allergens, in `ALLERGEN_IDS` order. */
  z.object({ reason: z.literal("allergen"), allergens: z.array(allergenIdSchema).min(1) }),
  z.object({ reason: z.literal("invalid_output") }),
]);

export type NotAppliedEventData = z.infer<typeof notAppliedEventDataSchema>;

export const adaptationsErrorEventDataSchema = z.object({
  kind: z.enum(ADAPTATIONS_ERROR_KINDS),
});

/** An event as the route sends it and the client reads it: SSE `event` name plus data. */
export const adaptationsEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("text"), data: textEventDataSchema }),
  z.object({ event: z.literal("card_pending"), data: z.object({}) }),
  z.object({ event: z.literal("card"), data: cardEventDataSchema }),
  z.object({ event: z.literal("not_applied"), data: notAppliedEventDataSchema }),
  z.object({ event: z.literal("done"), data: z.object({}) }),
  z.object({ event: z.literal("error"), data: adaptationsErrorEventDataSchema }),
]);

export type AdaptationsEvent = z.infer<typeof adaptationsEventSchema>;
