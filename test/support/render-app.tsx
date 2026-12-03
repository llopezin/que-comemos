// Renders the real React app in jsdom against the in-process server
// (`createApp(deps)` wired with the fake AI Client). The client API's `fetch`
// is routed straight into the Hono app, so there is no network.
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { cleanup, render, type RenderResult } from "@testing-library/react";
import { Hono } from "hono";
import { StrictMode } from "react";
import { afterEach } from "vitest";
import { createApi } from "../../src/client/api";
import { App } from "../../src/client/App";
import { PROMPT_DONE_KEY } from "../../src/client/allergy-profile-storage";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import type { AppDeps } from "../../src/server/deps";
import { createLogger } from "../../src/server/logger";
import { createFakeAiClient } from "./fake-ai-client";
import { createTestMetrics } from "./metrics";
import { TEST_CLIENT_IP } from "./server-deps";

// Vitest runs without globals, so Testing Library can't register this itself.
afterEach(cleanup);
// Person data lives in localStorage (ADR 0003); each test starts a new browser.
afterEach(() => {
  localStorage.clear();
});

/** A request that reached the in-process app. */
export interface ReachedRequest {
  method: string;
  path: string;
}

/** Passes a request on to the in-process app. */
export type Forward = (request: Request) => Promise<Response>;

export interface RenderAppOptions {
  /** Overrides for the in-process app's dependencies. */
  deps?: Partial<AppDeps>;
  /**
   * Sits between the browser and the app, to make the wiring fail: reject to
   * simulate a network error, or answer without calling `forward`.
   */
  network?: (request: Request, forward: Forward) => Promise<Response>;
  /**
   * Leave the browser's storage as it is, so a Person who never answered
   * «¿Tienes alguna alergia?» meets it. Otherwise it counts as answered, and
   * Proponer sends at once.
   */
  firstUse?: boolean;
}

export interface RenderedApp extends RenderResult {
  /** Every request that reached the in-process app, in order. */
  requests: ReachedRequest[];
}

const ORIGIN = "http://localhost";

export function testDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: loadConfig({ NODE_ENV: "test" }),
    clock: { now: () => new Date("2026-01-01T00:00:00Z") },
    random: () => 0.5,
    tracerProvider: new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    }),
    meterProvider: createTestMetrics().meterProvider,
    clientIp: () => TEST_CLIENT_IP,
    logger: createLogger({ destination: { write: () => {} } }),
    fetch: () => Promise.reject(new Error("unexpected outbound fetch from the app")),
    aiClientFactory: () => createFakeAiClient([]),
    ...overrides,
  };
}

export function renderApp(options: RenderAppOptions = {}): RenderedApp {
  const requests: ReachedRequest[] = [];
  const server = new Hono();
  server.use(async (c, next) => {
    requests.push({ method: c.req.method, path: c.req.path });
    await next();
  });
  server.route("/", createApp(testDeps(options.deps)));

  const forward: Forward = async (request) => server.fetch(request);
  // The browser's cookie jar, so the `qc_pid` Person cookie comes back on every request.
  const cookies = new Map<string, string>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const request = new Request(new URL(url, ORIGIN), init);
    if (cookies.size > 0) {
      request.headers.set(
        "Cookie",
        [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }
    const response = await (options.network ? options.network(request, forward) : forward(request));
    for (const header of response.headers.getSetCookie()) {
      const [pair = ""] = header.split(";");
      const at = pair.indexOf("=");
      if (at > 0) cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    return response;
  };

  if (options.firstUse !== true) localStorage.setItem(PROMPT_DONE_KEY, "true");

  const result = render(
    <StrictMode>
      <App api={createApi(fetch)} />
    </StrictMode>,
  );
  return { ...result, requests };
}
