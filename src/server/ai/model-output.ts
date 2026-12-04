// How every adapter hands the model's JSON to the use case: parsed when it
// parses, raw otherwise, so invalid output reaches validation untouched (ADR 0006).

/** The parsed JSON, or the raw string when it doesn't parse. Never throws. */
export function parseOrRaw(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return json;
  }
}
