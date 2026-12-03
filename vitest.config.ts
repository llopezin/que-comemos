import { defineConfig } from "vitest/config";

const setupFiles = ["test/setup/offline.ts"];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          setupFiles,
          include: [
            "src/server/**/*.test.ts",
            "src/shared/**/*.test.ts",
            "test/**/*.test.ts",
            "evals/**/*.test.ts",
          ],
        },
      },
      {
        test: {
          name: "jsdom",
          environment: "jsdom",
          setupFiles,
          include: ["src/client/**/*.test.{ts,tsx}"],
        },
      },
    ],
  },
});
