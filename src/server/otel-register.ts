// First preload: installs the OpenTelemetry ESM hook so instrumentations can
// patch ES modules (pino) imported after it. Must load before ./telemetry.
import { register } from "node:module";

// `@opentelemetry/instrumentation/hook.mjs` is an async loader (import-in-the-middle),
// which only `module.register` accepts; `module.registerHooks` takes synchronous hooks.
// eslint-disable-next-line @typescript-eslint/no-deprecated
register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
