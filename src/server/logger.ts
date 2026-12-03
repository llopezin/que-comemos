import { pino, type DestinationStream, type Logger as PinoLogger } from "pino";

export type Logger = PinoLogger;

export interface LoggerOptions {
  /** Where JSON lines go. Defaults to stdout; tests pass a capturing stream. */
  destination?: DestinationStream;
  level?: string;
}

const SECRET_HEADERS = [
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "cookie",
  "set-cookie",
];

// Paths pino censors before a line is written. Request and response bodies are
// never logged at all (ADR 0003), so they need no entry here.
const REDACT_PATHS = [
  ...SECRET_HEADERS.flatMap((header) => [
    `req.headers["${header}"]`,
    `res.headers["${header}"]`,
    `headers["${header}"]`,
  ]),
  "anthropicApiKey",
  "*.anthropicApiKey",
  "apiKey",
  "*.apiKey",
];

/** pino 10 JSON lines. Under the telemetry preload, PinoInstrumentation adds `trace_id` and `span_id`. */
export function createLogger(options: LoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? "info",
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: REDACT_PATHS, censor: "[Redacted]" },
    },
    options.destination ?? pino.destination({ dest: 1, sync: false }),
  );
}
