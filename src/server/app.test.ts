import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import { loadConfig } from "./config";

function testDeps() {
  return {
    config: loadConfig({}),
    clock: { now: () => new Date("2026-01-01T00:00:00Z") },
    random: () => 0.5,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
}

describe("GET /api/health", () => {
  it("answers 200 ok with a keyless config", async () => {
    const app = createApp(testDeps());

    const res = await app.request("/api/health");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});
