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

// Person data (ADR 0003): the request bodies' field names. Bodies are never
// logged at all; these are defence in depth.
const PERSON_DATA_KEYS = ["allergies", "ingredients", "messages", "card", "window"];

// The chat request's `message`, by narrow paths only: a `*.message` wildcard
// would also censor every logged error's `err.message`.
const PERSON_MESSAGE_PATHS = ["message", "body.message", "req.body.message"];

// Paths pino censors before a line is written.
const REDACT_PATHS = [
  ...SECRET_HEADERS.flatMap((header) => [
    `req.headers["${header}"]`,
    `res.headers["${header}"]`,
    `headers["${header}"]`,
  ]),
  "anthropicApiKey",
  "*.anthropicApiKey",
  "groqApiKey",
  "*.groqApiKey",
  "apiKey",
  "*.apiKey",
  ...PERSON_DATA_KEYS.flatMap((key) => [key, `*.${key}`]),
  ...PERSON_MESSAGE_PATHS,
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
