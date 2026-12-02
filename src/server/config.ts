export type Environment = "development" | "production" | "test";

const ENVIRONMENTS: readonly Environment[] = ["development", "production", "test"];

export interface Config {
  port: number;
  environment: Environment;
  /** Optional: the server starts and answers health without it. */
  anthropicApiKey: string | undefined;
  /** Optional: telemetry is dropped when no collector is configured. */
  otlpEndpoint: string | undefined;
}

export type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env): Config {
  return {
    port: parsePort(optional(env.PORT)),
    environment: parseEnvironment(optional(env.NODE_ENV)),
    anthropicApiKey: optional(env.ANTHROPIC_API_KEY),
    otlpEndpoint: optional(env.OTEL_EXPORTER_OTLP_ENDPOINT),
  };
}

function optional(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return 8787;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be an integer between 0 and 65535, got "${value}"`);
  }
  return port;
}

function parseEnvironment(value: string | undefined): Environment {
  if (value === undefined) return "development";
  const match = ENVIRONMENTS.find((environment) => environment === value);
  if (match === undefined) {
    throw new Error(`NODE_ENV must be one of ${ENVIRONMENTS.join(", ")}, got "${value}"`);
  }
  return match;
}
