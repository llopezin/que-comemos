import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import { importX } from "eslint-plugin-import-x";
import reactHooks from "eslint-plugin-react-hooks";
import type { Linter } from "eslint";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

const testFiles = ["**/*.test.ts", "**/*.test.tsx"];

// The client/server boundary (ADR 0001) and the test/eval boundaries, as
// decided in "Repo tooling and CI". Paths resolve against this file's folder,
// so relative imports are caught too.
const zones = {
  clientToServer: {
    target: "./src/client",
    from: "./src/server",
    message: "Client code must never import server code (ADR 0001).",
  },
  sharedToClient: {
    target: "./src/shared",
    from: "./src/client",
    message: "src/shared must stay platform-neutral.",
  },
  sharedToServer: {
    target: "./src/shared",
    from: "./src/server",
    message: "src/shared must stay platform-neutral.",
  },
  srcToTest: {
    target: "./src",
    from: "./test",
    message: "Only *.test.ts(x) files may import test support.",
  },
  srcToEvals: {
    target: "./src",
    from: "./evals",
    message: "src must never import evals.",
  },
};

function restrictedPaths(zoneList: (typeof zones)[keyof typeof zones][]): Linter.RuleEntry {
  return ["error", { basePath: import.meta.dirname, zones: zoneList }] as const;
}

export default defineConfig(
  {
    ignores: ["dist/**", "node_modules/**", ".agents/**", ".claude/**", "docs/**"],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["src/client/**/*.{ts,tsx}", "test/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    plugins: { "import-x": importX },
    settings: {
      "import-x/resolver-next": [createTypeScriptImportResolver()],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: testFiles,
    rules: {
      "import-x/no-restricted-paths": restrictedPaths(Object.values(zones)),
    },
  },
  {
    // Tests may import the server app (ADR 0006) and test/support; nothing
    // in src may import evals.
    files: testFiles.map((glob) => `src/${glob}`),
    rules: {
      "import-x/no-restricted-paths": restrictedPaths([
        zones.sharedToClient,
        zones.sharedToServer,
        zones.srcToEvals,
      ]),
    },
  },
  prettier,
);
