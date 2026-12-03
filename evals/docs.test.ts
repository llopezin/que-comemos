// The README documents the eval commands: every command and flag it names must
// be a real script and a flag the command accepts, so the docs can't drift.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CALIBRATE_OPTIONS } from "./calibrate-command";
import { EVAL_OPTIONS } from "./eval-command";

const root = join(import.meta.dirname, "..");
const readme = readFileSync(join(root, "README.md"), "utf8");
const scripts = Object.keys(
  (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: object }).scripts,
);

// The flags the commands parse, read from their `parseArgs` options.
const EVAL_FLAGS = Object.keys(EVAL_OPTIONS).map((name) => `--${name}`);
const CALIBRATE_FLAGS = Object.keys(CALIBRATE_OPTIONS).map((name) => `--${name}`);

describe("README", () => {
  it("names only pnpm scripts that exist", () => {
    // Commands in code: a line of a code block, or a `code span`.
    const named = [...readme.matchAll(/(?:^\s*|`)pnpm (?:-s )?([a-z][a-z:-]*)/gm)].map(
      (m) => m[1] ?? "",
    );
    const builtins = ["install"];
    const unknown = named.filter((name) => !scripts.includes(name) && !builtins.includes(name));
    expect(unknown).toEqual([]);
  });

  it("documents the three eval commands and every flag they accept", () => {
    for (const command of ["pnpm eval", "pnpm eval:calibrate", "pnpm eval:compare"]) {
      expect(readme).toContain(command);
    }
    for (const flag of [...EVAL_FLAGS, ...CALIBRATE_FLAGS]) expect(readme).toContain(flag);
  });

  it("names no eval flag the commands don't accept", () => {
    const named = new Set(
      [...readme.matchAll(/(?<![\w-])--([a-z][a-z-]+)/g)].map((m) => `--${m[1] ?? ""}`),
    );
    const known = [...EVAL_FLAGS, ...CALIBRATE_FLAGS];
    const unknown = [...named].filter((flag) => !known.includes(flag));
    expect(unknown).toEqual([]);
  });
});
