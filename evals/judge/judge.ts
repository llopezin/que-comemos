// The model judge: scores one Recipe Card 1–5 on each criterion its case
// applies. This is the Anthropic one, a small SDK client of its own, never the
// app's AI Client, which stays the app's only Claude path. The Groq one is in
// `groq-judge.ts`.
import Anthropic from "@anthropic-ai/sdk";
import { SpanStatusCode, type Tracer, type TracerProvider } from "@opentelemetry/api";
import type { Usage } from "../../src/server/ai-client";
import type { ModelRecipeCard } from "../../src/shared/recipes";
import { EVALS_SCOPE } from "../common";
import {
  JUDGE_OUTPUT_SCHEMA,
  judgeOutputSchema,
  render,
  RUBRIC_VERSION,
  system,
  type JudgeContext,
  type JudgeCriterion,
} from "./rubric";

export interface JudgeInput {
  criteria: readonly JudgeCriterion[];
  card: ModelRecipeCard;
  context: JudgeContext;
}

export interface CriterionScore {
  criterion: JudgeCriterion;
  justification: string;
  /** 1–5. */
  score: number;
}

export interface JudgeResult {
  /** One per criterion asked, in the judge's order. */
  scores: CriterionScore[];
  usage: Usage;
}

export interface Judge {
  /** The judge model, for the report's tags. */
  readonly model: string;
  /** Throws a `JudgeError` when the judge gives no usable scores. */
  judge(input: JudgeInput, signal: AbortSignal): Promise<JudgeResult>;
}

export type JudgeErrorKind =
  "invalid_output" | "refusal" | "max_tokens" | "api_error" | "aborted" | "unknown";

/** Why a judge call gave no scores. A run records it; it never crashes the Eval Run. */
export class JudgeError extends Error {
  override readonly name = "JudgeError";
  constructor(
    readonly kind: JudgeErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export const JUDGE_MODEL = "claude-opus-5-5";
/** Covers medium-effort thinking plus three short justifications. Every judge shares it. */
export const JUDGE_MAX_TOKENS = 8000;
/** Retries after the first attempt, on any judge. */
export const JUDGE_MAX_RETRIES = 2;
/** Per attempt, on any judge. */
export const JUDGE_TIMEOUT_MS = 120_000;

export interface AnthropicJudgeDeps {
  tracerProvider: TracerProvider;
  /** The SDK's `fetch` option. Tests always pass a fake. */
  fetch?: typeof globalThis.fetch;
}

/** A judge on a Claude model. `--judge` accepts only the calibrated Opus judge, `JUDGE_MODEL`. */
export function createAnthropicJudge(
  apiKey: string,
  model: string,
  deps: AnthropicJudgeDeps,
): Judge {
  // Built on the first call, so a missing key is reported by the command, not the SDK.
  let anthropic: Anthropic | undefined;
  const tracer = deps.tracerProvider.getTracer(EVALS_SCOPE);

  return {
    model,
    async judge(input, signal) {
      anthropic ??= new Anthropic({
        apiKey,
        maxRetries: JUDGE_MAX_RETRIES,
        timeout: JUDGE_TIMEOUT_MS,
        // Our own span only: the SDK's would sit beside it and could carry content.
        openTelemetry: false,
        ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      });
      const client = anthropic;
      return inJudgeSpan(
        tracer,
        { provider: "anthropic", model, criteria: input.criteria },
        () => callJudge(client, model, input, signal),
        toJudgeError,
      );
    },
  };
}

/**
 * Runs one judge call inside its `eval.judge` span, the same on every judge:
 * the request's ids and the reply's token counts, never content (ADR 0003).
 * Any failure leaves as a `JudgeError`, through the judge's own `toJudgeError`.
 */
export function inJudgeSpan(
  tracer: Tracer,
  call: { provider: string; model: string; criteria: readonly JudgeCriterion[] },
  judge: () => Promise<JudgeResult>,
  toJudgeError: (error: unknown) => JudgeError,
): Promise<JudgeResult> {
  return tracer.startActiveSpan(
    "eval.judge",
    {
      attributes: {
        "gen_ai.operation.name": "chat",
        "gen_ai.provider.name": call.provider,
        "gen_ai.request.model": call.model,
        "gen_ai.request.max_tokens": JUDGE_MAX_TOKENS,
        "quecomemos.eval.rubric_version": RUBRIC_VERSION,
        "quecomemos.eval.judge.criteria": [...call.criteria],
      },
    },
    async (span) => {
      try {
        const result = await judge();
        span.setAttributes({
          "gen_ai.usage.input_tokens": result.usage.inputTokens,
          "gen_ai.usage.output_tokens": result.usage.outputTokens,
        });
        return result;
      } catch (error) {
        const judgeError = toJudgeError(error);
        span.setAttribute("error.type", judgeError.kind);
        span.setStatus({ code: SpanStatusCode.ERROR, message: judgeError.kind });
        throw judgeError;
      } finally {
        span.end();
      }
    },
  );
}

async function callJudge(
  anthropic: Anthropic,
  model: string,
  input: JudgeInput,
  signal: AbortSignal,
): Promise<JudgeResult> {
  const message = await anthropic.messages
    .stream(
      {
        model,
        max_tokens: JUDGE_MAX_TOKENS,
        system,
        messages: [{ role: "user", content: render(input) }],
        output_config: {
          effort: "medium",
          format: { type: "json_schema", schema: JUDGE_OUTPUT_SCHEMA },
        },
      },
      { signal },
    )
    .finalMessage();

  if (message.stop_reason === "refusal") throw new JudgeError("refusal", "The judge refused.");
  if (message.stop_reason === "max_tokens") {
    throw new JudgeError("max_tokens", "The judge's reply was cut at max_tokens.");
  }
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
  const scores = parseScores(text.join(""), input.criteria);
  return {
    scores,
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheCreationInputTokens: message.usage.cache_creation_input_tokens ?? 0,
    },
  };
}

/** The scores, exactly one per criterion asked; anything else is `invalid_output`. */
export function parseScores(text: string, criteria: readonly JudgeCriterion[]): CriterionScore[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new JudgeError("invalid_output", "The judge's reply is not JSON.");
  }
  const parsed = judgeOutputSchema.safeParse(data);
  if (!parsed.success) {
    throw new JudgeError(
      "invalid_output",
      `The judge's reply fails the schema: ${parsed.error.message}`,
    );
  }
  const { scores } = parsed.data;
  const given = scores.map((s) => s.criterion);
  const exact =
    given.length === criteria.length &&
    new Set(given).size === given.length &&
    criteria.every((criterion) => given.includes(criterion));
  if (!exact) {
    throw new JudgeError(
      "invalid_output",
      `The judge scored [${given.join(", ")}], not [${criteria.join(", ")}].`,
    );
  }
  return scores;
}

function toJudgeError(error: unknown): JudgeError {
  if (error instanceof JudgeError) return error;
  if (error instanceof Anthropic.APIUserAbortError) return new JudgeError("aborted", error.message);
  if (error instanceof Anthropic.APIError) return new JudgeError("api_error", error.message);
  return new JudgeError("unknown", error instanceof Error ? error.message : String(error));
}
