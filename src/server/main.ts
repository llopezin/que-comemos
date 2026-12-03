// The only place the app is wired with real dependencies.
// Telemetry is started earlier by the ./otel-register and ./telemetry preloads.
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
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
  logger,
  fetch: globalThis.fetch,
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
