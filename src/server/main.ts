// The only place the app is wired with real dependencies.
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createAiClientFactory } from "./ai-client-factory";
import { createApp, type Logger } from "./app";
import { loadConfig } from "./config";

loadDotEnv();

// The server bundle defines NODE_ENV as "production" at build time, so
// `node dist/server/main.js` always serves the built client.
const config = loadConfig({ ...process.env, NODE_ENV: process.env.NODE_ENV });
const logger = createConsoleLogger();

const app = createApp({
  config,
  clock: { now: () => new Date() },
  random: Math.random,
  logger,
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

function loadDotEnv() {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Placeholder JSON-lines logger until pino lands. */
function createConsoleLogger(): Logger {
  const write = (level: string) => (obj: object, msg?: string) => {
    process.stdout.write(`${JSON.stringify({ level, time: Date.now(), ...obj, msg })}\n`);
  };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}
