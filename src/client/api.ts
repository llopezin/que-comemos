// The one module every server call goes through. It takes `fetch` so tests
// can route calls into the in-process server (see test/support/render-app).
import { SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import {
  aiUnavailableErrorSchema,
  PROPOSALS_PATH,
  proposalsEventSchema,
  usageLimitErrorSchema,
  validationErrorSchema,
  type ProposalsErrorKind,
  type ProposalsEvent,
  type ProposalsRequest,
  type ResultEventData,
  type ValidationError,
} from "../shared/proposals";
import {
  ADAPTATIONS_PATH,
  adaptationsEventSchema,
  adaptationsValidationErrorSchema,
  type AdaptationsErrorKind,
  type AdaptationsRequest,
  type AdaptationsValidationError,
  type NotAppliedEventData,
} from "../shared/adaptations";
import type { ShownRecipeCard } from "../shared/recipes";
import { WEB_SERVICE_NAME } from "../shared/telemetry";
import { readSseFrames } from "./sse";

export type Fetch = typeof globalThis.fetch;

export type HealthStatus = "ok" | "unreachable";

/** Everything a proposals call can end in. Never thrown: every case is a value. */
export type ProposalsOutcome =
  /** The terminal `result` event. */
  | ({ type: "result" } & ResultEventData)
  /** The terminal `no_safe_recipes` event. */
  | { type: "no_safe_recipes" }
  /** The terminal `error` event. */
  | { type: "error"; kind: ProposalsErrorKind }
  /** Our 400. */
  | { type: "validation"; error: ValidationError }
  /** Our 429: Proponer waits until `resetAt`. */
  | { type: "usage_limit"; resetAt: string }
  /** 503: the server can't reach Claude at all. */
  | { type: "unavailable" }
  /** The stream closed with no terminal event, or the server failed without SSE. */
  | { type: "cut" }
  /** The request never reached the server. */
  | { type: "network" }
  /** The caller's signal aborted it (Detener). */
  | { type: "aborted" };

/** What an Adaptation Chat turn passes on while it streams. */
export type AdaptationLiveEvent = { type: "text"; delta: string } | { type: "card_pending" };

/** Everything a chat turn can end in. Never thrown: every case is a value. */
export type AdaptationsOutcome =
  /** A new card came before `done`. */
  | { type: "card"; card: ShownRecipeCard }
  /** The Adaptation was refused before `done`; the card stays. */
  | ({ type: "not_applied" } & NotAppliedEventData)
  /** `done` with text only: the card doesn't change. */
  | { type: "done_text" }
  /** The terminal `error` event. */
  | { type: "error"; kind: AdaptationsErrorKind }
  /** Our 400. */
  | { type: "validation"; error: AdaptationsValidationError }
  /** Our 429: Enviar waits until `resetAt`. */
  | { type: "usage_limit"; resetAt: string }
  /** 503: the server can't reach Claude at all. */
  | { type: "unavailable" }
  /** The stream closed with no terminal event, or the server failed without SSE. */
  | { type: "cut" }
  /** The request never reached the server. */
  | { type: "network" }
  /** The caller's signal aborted it (Detener). */
  | { type: "aborted" };

export interface Api {
  /** GET /api/health. Never throws: a network error or a non-200 is "unreachable". */
  checkHealth(): Promise<HealthStatus>;
  /** POST /api/proposals, read as SSE. Never throws. */
  proposeRecipes(input: ProposalsRequest, signal: AbortSignal): Promise<ProposalsOutcome>;
  /** POST /api/adaptations, read as SSE: `onEvent` sees the live events. Never throws. */
  adaptRecipe(
    input: AdaptationsRequest,
    signal: AbortSignal,
    onEvent: (event: AdaptationLiveEvent) => void,
  ): Promise<AdaptationsOutcome>;
}

/** The browser's tracer. A no-op until `initTelemetry()` registers a provider. */
export const webTracer = (): Tracer => trace.getTracer(WEB_SERVICE_NAME);

/**
 * Each call reads `globalThis.fetch` at call time, so the fetch instrumentation
 * applies even if it is registered after the Api is built.
 */
const browserFetch: Fetch = (input, init) => globalThis.fetch(input, init);

export function createApi(fetch: Fetch = browserFetch, tracer: Tracer = webTracer()): Api {
  return {
    checkHealth() {
      // The fetch must start synchronously inside the span: StackContextManager
      // only carries context synchronously, and the fetch instrumentation reads
      // the active context to parent its span and build `traceparent`.
      return tracer.startActiveSpan("ui.health", async (span) => {
        let status: HealthStatus;
        try {
          const res = await fetch("/api/health");
          status = res.status === 200 ? "ok" : "unreachable";
        } catch {
          status = "unreachable";
        }
        if (status === "unreachable") span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
        return status;
      });
    },

    proposeRecipes(input, signal) {
      return tracer.startActiveSpan("ui.proposals", async (span) => {
        // Started synchronously inside the span, as in checkHealth.
        const response = fetch(PROPOSALS_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
          signal,
        });
        const outcome = await readProposals(response, signal);
        if (outcome.type !== "result" && outcome.type !== "aborted") {
          span.setStatus({ code: SpanStatusCode.ERROR });
        }
        span.end();
        return outcome;
      });
    },

    adaptRecipe(input, signal, onEvent) {
      return tracer.startActiveSpan("ui.adaptation", async (span) => {
        // Started synchronously inside the span, as in checkHealth.
        const response = fetch(ADAPTATIONS_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
          signal,
        });
        const outcome = await readAdaptation(response, signal, onEvent);
        if (!SETTLED_ADAPTATIONS.has(outcome.type)) span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
        return outcome;
      });
    },
  };
}

/** Chat outcomes that aren't failures of the call. */
const SETTLED_ADAPTATIONS: ReadonlySet<AdaptationsOutcome["type"]> = new Set([
  "card",
  "not_applied",
  "done_text",
  "aborted",
]);

async function readAdaptation(
  pending: Promise<Response>,
  signal: AbortSignal,
  onEvent: (event: AdaptationLiveEvent) => void,
): Promise<AdaptationsOutcome> {
  let response: Response;
  try {
    response = await pending;
  } catch {
    return signal.aborted ? { type: "aborted" } : { type: "network" };
  }

  if (response.status === 400) {
    const error = adaptationsValidationErrorSchema.safeParse(await readJson(response));
    if (error.success) return { type: "validation", error: error.data };
  }
  if (response.status === 503) {
    const error = aiUnavailableErrorSchema.safeParse(await readJson(response));
    if (error.success) return { type: "unavailable" };
  }
  if (response.status === 429) {
    const limit = usageLimitErrorSchema.safeParse(await readJson(response));
    if (limit.success) return { type: "usage_limit", resetAt: limit.data.resetAt };
  }
  if (response.status !== 200 || response.body === null) return { type: "cut" };

  /** A `card` or `not_applied` event, which `done` then settles. */
  let result: AdaptationsOutcome = { type: "done_text" };
  try {
    for await (const frame of readSseFrames(response.body)) {
      if (signal.aborted) break;
      const parsed = adaptationsEventSchema.safeParse({
        event: frame.event,
        data: parseJson(frame.data),
      });
      if (!parsed.success) continue;
      const event = parsed.data;
      switch (event.event) {
        case "text":
          onEvent({ type: "text", delta: event.data.delta });
          break;
        case "card_pending":
          onEvent({ type: "card_pending" });
          break;
        case "card":
          result = { type: "card", card: event.data.card };
          break;
        case "not_applied":
          result = { type: "not_applied", ...event.data };
          break;
        case "done":
          return result;
        case "error":
          return { type: "error", kind: event.data.kind };
      }
    }
  } catch {
    if (signal.aborted) return { type: "aborted" };
  }
  return signal.aborted ? { type: "aborted" } : { type: "cut" };
}

async function readProposals(
  pending: Promise<Response>,
  signal: AbortSignal,
): Promise<ProposalsOutcome> {
  let response: Response;
  try {
    response = await pending;
  } catch {
    return signal.aborted ? { type: "aborted" } : { type: "network" };
  }

  if (response.status === 400) {
    const error = validationErrorSchema.safeParse(await readJson(response));
    if (error.success) return { type: "validation", error: error.data };
  }
  if (response.status === 503) {
    const error = aiUnavailableErrorSchema.safeParse(await readJson(response));
    if (error.success) return { type: "unavailable" };
  }
  if (response.status === 429) {
    // Our own limit: the caller waits until resetAt. Never retried here.
    const limit = usageLimitErrorSchema.safeParse(await readJson(response));
    if (limit.success) return { type: "usage_limit", resetAt: limit.data.resetAt };
  }
  if (response.status !== 200 || response.body === null) return { type: "cut" };

  try {
    for await (const frame of readSseFrames(response.body)) {
      const event = proposalsEventSchema.safeParse({
        event: frame.event,
        data: parseJson(frame.data),
      });
      if (event.success) return toOutcome(event.data);
    }
  } catch {
    if (signal.aborted) return { type: "aborted" };
  }
  return signal.aborted ? { type: "aborted" } : { type: "cut" };
}

function toOutcome(event: ProposalsEvent): ProposalsOutcome {
  switch (event.event) {
    case "result":
      return { type: "result", ...event.data };
    case "no_safe_recipes":
      return { type: "no_safe_recipes" };
    case "error":
      return { type: "error", kind: event.data.kind };
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
