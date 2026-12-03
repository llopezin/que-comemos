# Vite + React SPA with a separate Hono server, not Next.js

The app is a Vite + React single-page app and a Hono server on Node, in one pnpm package (`src/client`, `src/server`, `src/shared`). In production, one Node process serves both the built SPA and `/api`. We chose this so the AI Client and the API key can only ever live in a separate server build. A lint rule stops `src/client` from importing `src/server`. One exception: colocated `*.test.ts(x)` files may import the server, because the jsdom UI tests run against the in-process app (ADR 0006), and Vite never reaches test files. Hono's streaming exposes the request's abort signal directly, so a browser disconnect becomes an abort of the Claude request with no extra wiring.

## Considered Options

- **Next.js:** one framework, and route handlers get `request.signal`. We rejected it because the client/server boundary is a per-file directive that is easy to get wrong, so a `"use client"` import could pull the AI Client into the bundle. Its caching and response buffering defaults also add streaming quirks we would have to fight.
- **Express or Fastify instead of Hono:** both work, but they need manual wiring for streaming and abort handling, and they don't speak Web `Request`/`Response`. That makes the server harder to test in-process.
- **pnpm workspace with separate packages:** stricter boundaries, but build orchestration and project references are overhead for an app this size. The lint rule gives us the boundary we need.
