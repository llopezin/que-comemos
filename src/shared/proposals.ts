// The proposals HTTP contract (POST /api/proposals), used by the route and the client API.
import { z } from "zod";
import { allergyProfileSchema } from "./allergens";
import { INGREDIENT_LIST_MAX, ingredientListSchema } from "./ingredient-list";
import { shownRecipeCardSchema } from "./recipes";

export const PROPOSALS_PATH = "/api/proposals";

/**
 * The request body. Field names match the logger's redaction keys. The
 * Ingredient List's blank and length checks come after this shape check.
 */
export const proposalsRequestSchema = z.object({
  ingredients: ingredientListSchema,
  allergies: allergyProfileSchema.readonly(),
});

export type ProposalsRequest = z.infer<typeof proposalsRequestSchema>;

// --- Answers before any stream ---------------------------------------------

export const ingredientsValidationErrorSchema = z.object({
  error: z.literal("validation"),
  field: z.literal("ingredients"),
  reason: z.enum(["empty", "too_long"]),
  max: z.literal(INGREDIENT_LIST_MAX),
});

export const allergiesValidationErrorSchema = z.object({
  error: z.literal("validation"),
  field: z.literal("allergies"),
  reason: z.literal("invalid"),
});

/** 400 */
export const validationErrorSchema = z.discriminatedUnion("field", [
  ingredientsValidationErrorSchema,
  allergiesValidationErrorSchema,
]);

export type ValidationError = z.infer<typeof validationErrorSchema>;

/** 429: our own limit, never Claude's: the IP floor, or the Person's daily Usage Limit. */
export const usageLimitErrorSchema = z.object({
  error: z.literal("usage_limit"),
  scope: z.enum(["ip", "person"]),
  resetAt: z.iso.datetime(),
});

export type UsageLimitError = z.infer<typeof usageLimitErrorSchema>;

/** 503: the AI Client can't be built (no API key). */
export const aiUnavailableErrorSchema = z.object({ error: z.literal("ai_unavailable") });

export type AiUnavailableError = z.infer<typeof aiUnavailableErrorSchema>;

// --- The stream: exactly one terminal event ---------------------------------

export const PROPOSALS_ERROR_KINDS = [
  "overloaded",
  "timeout",
  "invalid_output",
  "refusal",
] as const;

export type ProposalsErrorKind = (typeof PROPOSALS_ERROR_KINDS)[number];

export const resultEventDataSchema = z.object({
  cards: z.array(shownRecipeCardSchema),
  /** Cards the Allergen Check dropped from the set shown. */
  discarded: z.number().int().nonnegative(),
});

export type ResultEventData = z.infer<typeof resultEventDataSchema>;

export const errorEventDataSchema = z.object({ kind: z.enum(PROPOSALS_ERROR_KINDS) });

/** A terminal event as the route sends it and the client reads it: SSE `event` name plus data. */
export const proposalsEventSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("result"), data: resultEventDataSchema }),
  z.object({ event: z.literal("no_safe_recipes"), data: z.object({}) }),
  z.object({ event: z.literal("error"), data: errorEventDataSchema }),
]);

export type ProposalsEvent = z.infer<typeof proposalsEventSchema>;
