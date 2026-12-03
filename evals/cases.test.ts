import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCases } from "./cases";

describe("the real Eval Cases", () => {
  it("all parse through the Eval Case schema", async () => {
    const cases = await loadCases(path.join(import.meta.dirname, "cases"));
    expect(cases.map((c) => c.id)).toContain("01-lista-normal");
  });
});
