import { DEFAULT_PORT } from "../shared/server";
import { USAGE_LIMIT_TIME_ZONE } from "../shared/usage-limit";
import { MODEL_PROVIDERS, PROVIDERS, type ApiKeys } from "./ai-client-factory";
import { loadAiConfig, type AiConfig } from "./ai/config";

export type Environment = "development" | "production" | "test";

const ENVIRONMENTS: readonly Environment[] = ["development", "production", "test"];

export interface Config {
  port: number;
  environment: Environment;
  /** Optional: the server starts and answers health without it. */
  anthropicApiKey: string | undefined;
  /** Optional, like the Anthropic key: needed only by a route whose model Groq serves. */
  groqApiKey: string | undefined;
  /** Optional: telemetry is dropped when no collector is configured. No trailing slash. */
  otlpEndpoint: string | undefined;
  /**
   * Whether GenAI spans may carry prompts and completions. Always false in
   * production, whatever the env says, so a misconfiguration can't leak an
   * Allergy Profile (ADR 0003).
   */
  captureContent: boolean;
  /** Models, token limits and effort for the AI Client. */
  ai: AiConfig;
  /** The IP floor on the endpoints that call Claude: requests per window, per IP. */
  ipFloor: { limit: number; windowMs: number };
  /** The per-Person Usage Limit: estimated USD per calendar day in `timeZone`. */
  usageLimit: { dailyUsd: number; timeZone: string };
}

/** 30 requests per 10 minutes. */
export const DEFAULT_IP_FLOOR = { limit: 30, windowMs: 10 * 60 * 1000 } as const;

/** $0.25 a day, the day starting at 00:00 Madrid time. */
export const DEFAULT_USAGE_LIMIT = { dailyUsd: 0.25, timeZone: USAGE_LIMIT_TIME_ZONE } as const;

export type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env): Config {
  const environment = parseEnvironment(optional(env.NODE_ENV));
  return {
    port: parsePort(optional(env.PORT)),
    environment,
    ...apiKeysFrom(env),
    otlpEndpoint: optional(env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/+$/, "")),
    captureContent:
      environment !== "production" &&
      optional(env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT)?.toLowerCase() === "true",
    ai: loadAiConfig(env),
    ipFloor: { ...DEFAULT_IP_FLOOR },
    usageLimit: { ...DEFAULT_USAGE_LIMIT },
  };
}

/** Each provider's key from its env variable; `undefined` when unset or blank. */
export function apiKeysFrom(env: Env): ApiKeys {
  const keys = MODEL_PROVIDERS.map((provider) => {
    const { configKey, keyVariable } = PROVIDERS[provider];
    return [configKey, optional(env[keyVariable])];
  });
  return Object.fromEntries(keys) as ApiKeys;
}

function optional(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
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
