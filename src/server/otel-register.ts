// First preload: installs the OpenTelemetry ESM hook so instrumentations can
// patch ES modules (pino) imported after it. Must load before ./telemetry.
import { register } from "node:module";

register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
