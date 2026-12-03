// The one module every server call goes through. It takes `fetch` so tests
// can route calls into the in-process server (see test/support/render-app).

export type Fetch = typeof globalThis.fetch;

export type HealthStatus = "ok" | "unreachable";

export interface Api {
  /** GET /api/health. Never throws: a network error or a non-200 is "unreachable". */
  checkHealth(): Promise<HealthStatus>;
}

export function createApi(fetch: Fetch = globalThis.fetch.bind(globalThis)): Api {
  return {
    async checkHealth() {
      try {
        const res = await fetch("/api/health");
        return res.status === 200 ? "ok" : "unreachable";
      } catch {
        return "unreachable";
      }
    },
  };
}
