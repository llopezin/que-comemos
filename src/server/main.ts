// The only place the app is wired with real dependencies.
// Telemetry is started earlier by the ./otel-register and ./telemetry preloads.
import { fileURLToPath } from "node:url";
import { trace } from "@opentelemetry/api";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createAiClientFactory } from "./ai-client-factory";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { loadDotEnv } from "./env";
import { createLogger } from "./logger";

loadDotEnv();

// The server bundle defines NODE_ENV as "production" at build time, so
// `node dist/server/main.js` always serves the built client.
const config = loadConfig({ ...process.env, NODE_ENV: process.env.NODE_ENV });
const logger = createLogger();

const app = createApp({
  config,
  clock: { now: () => new Date() },
  random: Math.random,
  // The provider the telemetry preload registered, or a no-op without a collector.
  tracerProvider: trace.getTracerProvider(),
  logger,
  fetch: globalThis.fetch,
  // The only place the real AI Client is constructed. Tests never reach it.
  aiClientFactory: createAiClientFactory(config, () => {
    // The SDK-backed adapter (maxRetries: 0, openTelemetry: false) lands in
    // Build spec: Recipe proposals.
    throw new Error("The Anthropic AI Client adapter is not built yet.");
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
