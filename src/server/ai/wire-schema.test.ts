import { describe, expect, it } from "vitest";
import { RECIPES_OUTPUT_SCHEMA } from "./wire-schema";

type Json = Record<string, unknown>;

/** Every object node in a JSON schema, depth first. */
function nodes(schema: unknown): Json[] {
  if (Array.isArray(schema)) return schema.flatMap(nodes);
  if (typeof schema !== "object" || schema === null) return [];
  return [schema as Json, ...Object.values(schema).flatMap(nodes)];
}

const UNSUPPORTED = ["$schema", "minItems", "maxItems", "minLength", "exclusiveMinimum", "maximum"];

describe("the recipes output schema sent to the API", () => {
  it("carries none of the constraints structured outputs can't express", () => {
    for (const node of nodes(RECIPES_OUTPUT_SCHEMA)) {
      for (const key of UNSUPPORTED) expect(node).not.toHaveProperty(key);
    }
  });

  it("closes every object and requires every property", () => {
    const objects = nodes(RECIPES_OUTPUT_SCHEMA).filter((node) => node.type === "object");

    expect(objects.length).toBe(3); // output, card, ingredient line
    for (const object of objects) {
      expect(object.additionalProperties).toBe(false);
      expect(object.required).toEqual(Object.keys(object.properties as Json));
    }
  });

  it("leaves the cards array unbounded and keeps the allergen enum", () => {
    const cards = (RECIPES_OUTPUT_SCHEMA.properties as Json).cards as Json;

    expect(cards).toEqual({ type: "array", items: expect.any(Object) as unknown });
    expect(JSON.stringify(RECIPES_OUTPUT_SCHEMA)).toContain(
      '"enum":["gluten","crustaceans","eggs","fish","peanuts","soy","milk","tree_nuts","celery","mustard","sesame","sulphites","lupin","molluscs"]',
    );
  });
});
