import { describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../test/support/fake-ai-client";
import { createAiClientFactory } from "./ai-client-factory";
import { createApp, type AppDeps } from "./app";
import { loadConfig } from "./config";

function testDeps(): AppDeps {
  return {
    config: loadConfig({}),
    clock: { now: () => new Date("2026-01-01T00:00:00Z") },
    random: () => 0.5,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    aiClientFactory: () => createFakeAiClient([]),
  };
}

describe("GET /api/health", () => {
  it("answers 200 ok with a keyless config", async () => {
    const app = createApp(testDeps());

    const res = await app.request("/api/health");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers with the entry point's AI Client factory and no key", async () => {
    const config = loadConfig({});
    const app = createApp({
      ...testDeps(),
      config,
      aiClientFactory: createAiClientFactory(config, () => {
        throw new Error("the adapter must not be built");
      }),
    });

    const res = await app.request("/api/health");

    expect(res.status).toBe(200);
  });
});
