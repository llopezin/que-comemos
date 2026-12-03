import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // Read PORT the same way the server does (shell env, then .env), so the proxy follows it.
  const env = loadEnv(mode, process.cwd(), "");
  const apiPort = env.PORT ?? "8787";

  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": `http://localhost:${apiPort}`,
        // Browser spans go to the server, which forwards them to the collector.
        "/otel": `http://localhost:${apiPort}`,
      },
    },
    build: {
      outDir: "dist/client",
      emptyOutDir: true,
    },
  };
});
