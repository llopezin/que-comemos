import { existsSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

// Lints probe files that exist only in memory, placed at real paths in the
// repo, with the real eslint.config.ts. Their imports point at real files:
// the rule only judges imports it can resolve. In-memory files belong to no
// tsconfig, so type-aware linting is off for them; the zones need no types.
const repoRoot = path.resolve(import.meta.dirname, "../..");
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: tseslint.configs.disableTypeChecked,
});

const targets = {
  server: "src/server/app.ts",
  client: "src/client/App.tsx",
  testSupport: "test/lint/fixtures/support.ts",
  evals: "evals/fixtures/lint-zones.ts",
};

async function zoneErrors(importer: string, imported: string) {
  expect(existsSync(path.join(repoRoot, imported))).toBe(true);
  const from = path.dirname(path.join(repoRoot, importer));
  let specifier = path.relative(from, path.join(repoRoot, imported)).replace(/\.tsx?$/, "");
  if (!specifier.startsWith(".")) specifier = `./${specifier}`;
  const code = `import * as probe from "${specifier}";\nexport { probe };\n`;

  const [result] = await eslint.lintText(code, { filePath: importer });
  if (!result) throw new Error(`no lint result for ${importer}`);
  const fatal = result.messages.filter((m) => m.fatal);
  expect(fatal).toEqual([]);
  return result.messages.filter((m) => m.ruleId === "import-x/no-restricted-paths");
}

describe("lint boundary zones", () => {
  it.each([
    ["client ↛ server", "src/client/probe.ts", targets.server],
    ["shared ↛ client", "src/shared/probe.ts", targets.client],
    ["shared ↛ server", "src/shared/probe.ts", targets.server],
    ["shared test ↛ client", "src/shared/probe.test.ts", targets.client],
    ["shared test ↛ server", "src/shared/probe.test.ts", targets.server],
    ["src ↛ test", "src/server/probe.ts", targets.testSupport],
    ["src ↛ evals", "src/server/probe.ts", targets.evals],
    ["src test ↛ evals", "src/server/probe.test.ts", targets.evals],
    ["client test ↛ evals", "src/client/probe.test.tsx", targets.evals],
  ])("rejects %s", async (_zone, importer, imported) => {
    const errors = await zoneErrors(importer, imported);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.severity).toBe(2);
  });

  it.each([
    ["client test → server", "src/client/probe.test.tsx", targets.server],
    ["client test → test", "src/client/probe.test.tsx", targets.testSupport],
    ["server test → test", "src/server/probe.test.ts", targets.testSupport],
    ["client → client", "src/client/probe.ts", targets.client],
    ["server → server", "src/server/probe.ts", targets.server],
    ["test → server", "test/support/probe.ts", targets.server],
  ])("allows %s", async (_zone, importer, imported) => {
    expect(await zoneErrors(importer, imported)).toEqual([]);
  });
});
