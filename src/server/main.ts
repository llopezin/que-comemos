// The only place the app is wired with real dependencies.
// Telemetry is started earlier by the ./otel-register and ./telemetry preloads.
import { fileURLToPath } from "node:url";
import { metrics, trace } from "@opentelemetry/api";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createAnthropicAiClient } from "./ai/anthropic-client";
import { createGroqAiClient } from "./ai/groq-client";
import { createAiClientFactory } from "./ai-client-factory";
import { createApp } from "./app";
import { loadProcessConfig } from "./env";
import { createLogger } from "./logger";

const config = loadProcessConfig();
const logger = createLogger();

const clock = { now: () => new Date() };
const random = Math.random;
// The providers the telemetry preload registered, or no-ops without a collector.
const tracerProvider = trace.getTracerProvider();
const meterProvider = metrics.getMeterProvider();

// What both real AI Client adapters are built with.
const adapterDeps = { config, clock, random, tracerProvider, meterProvider, logger };

const app = createApp({
  config,
  clock,
  random,
  tracerProvider,
  meterProvider,
  // The socket's remote address. The app is served directly, with no proxy in front.
  clientIp: (c) => getConnInfo(c).remote.address ?? "unknown",
  logger,
  fetch: globalThis.fetch,
  // The only place the real AI Clients are constructed. Tests never reach it.
  aiClientFactory: createAiClientFactory(config, {
    anthropic: (apiKey) => createAnthropicAiClient(apiKey, adapterDeps),
    groq: (apiKey) => createGroqAiClient(apiKey, { ...adapterDeps, fetch: globalThis.fetch }),
  }),
});

const server = new Hono();
server.route("/", app);

if (config.environment === "production") {
  // dist/server/main.js → dist/client
  const clientRoot = fileURLToPath(new URL("../client", import.meta.url));
  server.use("*", serveStatic({ root: clientRoot }));
  server.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api/")) return next();
    return serveStatic({ root: clientRoot, path: "index.html" })(c, next);
  });
}

serve({ fetch: server.fetch, port: config.port }, (info) => {
  logger.info({ port: info.port, environment: config.environment }, "server listening");
});
