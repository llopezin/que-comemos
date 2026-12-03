// The JSON schema sent as `output_config.format`, derived from the model
// output Zod schema. Structured outputs can't express length or numeric
// bounds, so they are stripped here; Zod still enforces them in the use case.
import { z } from "zod";
import { modelOutputSchema } from "../../shared/recipes";

type JsonSchema = Record<string, unknown>;

const STRIPPED = new Set([
  "$schema",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
]);

/** Drops unsupported constraints and closes every object, recursively. */
function toWireSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toWireSchema);
  if (typeof node !== "object" || node === null) return node;

  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (!STRIPPED.has(key)) out[key] = toWireSchema(value);
  }
  if (out.type === "object") out.additionalProperties = false;
  return out;
}

/** The recipes route's structured-output schema: cards array unbounded. */
export const RECIPES_OUTPUT_SCHEMA = toWireSchema(
  z.toJSONSchema(modelOutputSchema, { io: "input" }),
) as JsonSchema;
