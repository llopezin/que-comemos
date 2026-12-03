import { loadConfig, type Config } from "./config";

/**
 * Loads `.env` into `process.env` if it exists. The server and the eval
 * commands read it; nothing in `src/shared` or the client does.
 */
export function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/**
 * Loads `.env`, then the Config from `process.env`. Used by main.ts and the
 * telemetry preload, which runs first and so can't rely on main.ts.
 */
export function loadProcessConfig(): Config {
  loadDotEnv();
  // Spelled out so the server bundle's `--define` replaces it: the bundle always
  // reads NODE_ENV as "production", so `node dist/server/main.js` serves the built client.
  return loadConfig({ ...process.env, NODE_ENV: process.env.NODE_ENV });
}
