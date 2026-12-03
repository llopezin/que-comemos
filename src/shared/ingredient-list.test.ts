import { describe, expect, it } from "vitest";
import { codePointLength, isBlank } from "./ingredient-list";

describe("codePointLength", () => {
  it("counts code points, so an emoji or an accented letter is one", () => {
    expect(codePointLength("huevo")).toBe(5);
    expect(codePointLength("piñón 🥚")).toBe(7);
  });
});

describe("isBlank", () => {
  it("treats whitespace-only lists as empty", () => {
    expect(isBlank(" \n\t ")).toBe(true);
    expect(isBlank(" huevo ")).toBe(false);
  });
});
