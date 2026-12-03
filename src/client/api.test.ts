import { describe, expect, it } from "vitest";
import { createApi } from "./api";

describe("checkHealth", () => {
  it("asks GET /api/health and reports ok on a 200", async () => {
    const urls: string[] = [];
    const api = createApi((input) => {
      urls.push(String(input));
      return Promise.resolve(Response.json({ status: "ok" }));
    });

    expect(await api.checkHealth()).toBe("ok");
    expect(urls).toEqual(["/api/health"]);
  });

  it("reports unreachable on a non-200", async () => {
    const api = createApi(() => Promise.resolve(new Response("down", { status: 503 })));

    expect(await api.checkHealth()).toBe("unreachable");
  });

  it("reports unreachable on a network error", async () => {
    const api = createApi(() => Promise.reject(new TypeError("fetch failed")));

    expect(await api.checkHealth()).toBe("unreachable");
  });
});
