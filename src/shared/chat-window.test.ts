import { describe, expect, it } from "vitest";
import { chatWindowSchema } from "./chat-window";

const person = (text: string) => ({ role: "person", text });
const assistant = (text: string, notApplied?: string) =>
  notApplied === undefined ? { role: "assistant", text } : { role: "assistant", text, notApplied };

describe("chatWindowSchema", () => {
  it("accepts an empty window and up to 6 entries, keeping notApplied on assistant entries", () => {
    const window = [
      person("sin horno"),
      assistant("Hecha en sartén."),
      person("añade cacahuete"),
      assistant("La he cambiado.", "allergen"),
      person("para 6"),
      assistant("No pude.", "invalid_output"),
    ];

    expect(chatWindowSchema.parse([])).toEqual([]);
    expect(chatWindowSchema.parse(window)).toEqual(window);
  });

  it("rejects a 7th entry rather than trimming", () => {
    const seven = [...Array.from({ length: 6 }, () => person("hola")), person("hola")];

    expect(chatWindowSchema.safeParse(seven).success).toBe(false);
  });

  it("rejects notApplied on a person entry rather than dropping it", () => {
    const result = chatWindowSchema.safeParse([
      { role: "person", text: "hola", notApplied: "allergen" },
    ]);

    expect(result.success).toBe(false);
  });

  it("rejects an unknown role or notApplied reason", () => {
    expect(chatWindowSchema.safeParse([{ role: "system", text: "hola" }]).success).toBe(false);
    expect(chatWindowSchema.safeParse([assistant("hola", "other")]).success).toBe(false);
  });

  it("caps a person entry at 500 code points and an assistant entry at 1,500", () => {
    // "🥚" is one code point but two UTF-16 units: the cap counts code points.
    expect(chatWindowSchema.safeParse([person("🥚".repeat(500))]).success).toBe(true);
    expect(chatWindowSchema.safeParse([person("a".repeat(501))]).success).toBe(false);
    expect(chatWindowSchema.safeParse([assistant("🥚".repeat(1500))]).success).toBe(true);
    expect(chatWindowSchema.safeParse([assistant("a".repeat(1501))]).success).toBe(false);
  });
});
