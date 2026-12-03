import { describe, expect, it } from "vitest";
import { z } from "zod";
import { modelOutputSchema } from "./recipes";

const line = (name: string, allergens: string[] = [], have = true) => ({
  name,
  quantity: "100 g",
  allergens,
  have,
});

const card = (name: string, ingredients = [line("huevos", ["eggs"])]) => ({
  name,
  minutes: 20,
  servings: 2,
  ingredients,
  steps: ["Bate los huevos.", "Cuájalos en la sartén."],
});

describe("modelOutputSchema", () => {
  it("accepts 2–4 cards and normalises allergen casing", () => {
    const parsed = modelOutputSchema.parse({
      cards: [card("Tortilla", [line("leche", ["Milk"])]), card("Revuelto")],
    });

    expect(parsed.cards[0]?.ingredients[0]?.allergens).toEqual(["milk"]);
  });

  it("rejects one card or five cards", () => {
    expect(modelOutputSchema.safeParse({ cards: [card("A")] }).success).toBe(false);
    const five = ["A", "B", "C", "D", "E"].map((name) => card(name));
    expect(modelOutputSchema.safeParse({ cards: five }).success).toBe(false);
  });

  it("rejects an allergen outside the 14", () => {
    const result = modelOutputSchema.safeParse({
      cards: [card("A", [line("kiwi", ["kiwi"])]), card("B")],
    });

    expect(result.success).toBe(false);
  });

  it("converts to a JSON schema that keeps the allergen enum", () => {
    const schema = JSON.stringify(z.toJSONSchema(modelOutputSchema, { io: "input" }));

    expect(schema).toContain('"tree_nuts"');
  });
});
