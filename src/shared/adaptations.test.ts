import { describe, expect, it } from "vitest";
import {
  adaptationsEventSchema,
  adaptationsRequestSchema,
  adaptationsValidationErrorSchema,
} from "./adaptations";

const card = {
  name: "Tortilla de patatas",
  minutes: 35,
  servings: 2,
  ingredients: [{ name: "huevos", quantity: "4 unidades", allergens: ["eggs"], have: true }],
  steps: ["Bate los huevos y cuaja la tortilla."],
  allergens: ["eggs"],
};

const request = {
  card,
  allergies: ["peanuts", "peanuts"],
  window: [
    { role: "person", text: "sin horno" },
    { role: "assistant", text: "Hecha en sartén." },
  ],
  message: "para 6 personas",
};

describe("adaptationsRequestSchema", () => {
  it("accepts { card, allergies, window, message }, deduplicating the Allergy Profile", () => {
    expect(adaptationsRequestSchema.parse(request)).toEqual({
      ...request,
      allergies: ["peanuts"],
    });
  });

  it("rejects a card that isn't a shown Recipe Card", () => {
    const { allergens: _, ...modelCard } = card;

    expect(adaptationsRequestSchema.safeParse({ ...request, card: modelCard }).success).toBe(false);
  });

  it("rejects a window over its caps", () => {
    const window = Array.from({ length: 7 }, () => ({ role: "person", text: "hola" }));

    expect(adaptationsRequestSchema.safeParse({ ...request, window }).success).toBe(false);
  });
});

describe("adaptationsValidationErrorSchema", () => {
  it("has a message variant with empty or too_long and max 500", () => {
    const tooLong = { error: "validation", field: "message", reason: "too_long", max: 500 };

    expect(adaptationsValidationErrorSchema.parse(tooLong)).toEqual(tooLong);
    expect(adaptationsValidationErrorSchema.safeParse({ ...tooLong, max: 1000 }).success).toBe(
      false,
    );
  });

  it("has an invalid variant for card, window and allergies", () => {
    for (const field of ["card", "window", "allergies"]) {
      const error = { error: "validation", field, reason: "invalid" };
      expect(adaptationsValidationErrorSchema.parse(error)).toEqual(error);
    }
  });
});

describe("adaptationsEventSchema", () => {
  it("covers text, card_pending, card, not_applied, done and error", () => {
    const events = [
      { event: "text", data: { delta: "Hecha " } },
      { event: "card_pending", data: {} },
      { event: "card", data: { card } },
      { event: "not_applied", data: { reason: "allergen", allergens: ["peanuts"] } },
      { event: "not_applied", data: { reason: "invalid_output" } },
      { event: "done", data: {} },
      { event: "error", data: { kind: "overloaded" } },
      { event: "error", data: { kind: "timeout" } },
      { event: "error", data: { kind: "refusal" } },
    ];

    for (const event of events) expect(adaptationsEventSchema.parse(event)).toEqual(event);
  });

  it("requires the allergens on an allergen not_applied", () => {
    const missing = { event: "not_applied", data: { reason: "allergen" } };
    const empty = { event: "not_applied", data: { reason: "allergen", allergens: [] } };

    expect(adaptationsEventSchema.safeParse(missing).success).toBe(false);
    expect(adaptationsEventSchema.safeParse(empty).success).toBe(false);
  });

  it("has no invalid_output error kind and no retrying event", () => {
    expect(
      adaptationsEventSchema.safeParse({ event: "error", data: { kind: "invalid_output" } })
        .success,
    ).toBe(false);
    expect(adaptationsEventSchema.safeParse({ event: "retrying", data: {} }).success).toBe(false);
  });
});
