import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { DEFAULT_PORT } from "./src/shared/server";
import { OTEL_PROXY_PREFIX } from "./src/shared/telemetry";

export default defineConfig(({ mode }) => {
  // Read PORT the same way the server does (shell env, then .env), so the proxy follows it.
  const env = loadEnv(mode, process.cwd(), "");
  const apiPort = env.PORT ?? String(DEFAULT_PORT);

  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": `http://localhost:${apiPort}`,
        // Browser spans go to the server, which forwards them to the collector.
        [OTEL_PROXY_PREFIX]: `http://localhost:${apiPort}`,
      },
    },
    build: {
      outDir: "dist/client",
      emptyOutDir: true,
    },
  };
});
