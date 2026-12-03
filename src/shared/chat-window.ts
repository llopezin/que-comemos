// The Adaptation Chat window (ADR 0004): the last few messages the browser
// sends with each turn. The browser trims before sending; the server rejects
// a window over these caps rather than trimming it.
import { z } from "zod";
import { codePointLength } from "./ingredient-list";

/** The most entries a window may hold. */
export const CHAT_WINDOW_MAX_ENTRIES = 6;
/** The most code points in a Person's message. The client counter and the server both use it. */
export const PERSON_MESSAGE_MAX = 500;
/** The most code points of an assistant reply kept in the window. */
export const ASSISTANT_TEXT_MAX = 1500;

/** Why an Adaptation was not applied. An assistant entry carries it into later turns. */
export const NOT_APPLIED_REASONS = ["allergen", "invalid_output"] as const;

export type NotAppliedReason = (typeof NOT_APPLIED_REASONS)[number];

function textUpTo(max: number) {
  return z.string().refine((text) => codePointLength(text) <= max, {
    message: `Too long: at most ${String(max)} characters`,
  });
}

// Strict, so `notApplied` on a person entry is rejected rather than dropped.
export const personEntrySchema = z.strictObject({
  role: z.literal("person"),
  text: textUpTo(PERSON_MESSAGE_MAX),
});

export const assistantEntrySchema = z.strictObject({
  role: z.literal("assistant"),
  text: textUpTo(ASSISTANT_TEXT_MAX),
  notApplied: z.enum(NOT_APPLIED_REASONS).optional(),
});

export const chatWindowEntrySchema = z.discriminatedUnion("role", [
  personEntrySchema,
  assistantEntrySchema,
]);

export type ChatWindowEntry = z.infer<typeof chatWindowEntrySchema>;

export const chatWindowSchema = z
  .array(chatWindowEntrySchema)
  .max(CHAT_WINDOW_MAX_ENTRIES)
  .readonly();

export type ChatWindow = z.infer<typeof chatWindowSchema>;
