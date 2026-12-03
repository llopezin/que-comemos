// Request limits. The IP floor counts requests behind `Limiter`; the
// per-Person Usage Limit beside it counts dollars (daily-budget.ts).
import type { DailyBudget } from "./daily-budget";
import type { Clock } from "./deps";

export type LimitDecision = { allowed: true } | { allowed: false; resetAt: Date };

export interface Limiter {
  /** Takes one request for `key`, or says when the next one will be allowed. */
  take(key: string): LimitDecision;
}

/** The limits a route charges. createApp builds one of each and shares it across routes. */
export interface RouteLimits {
  ipFloor: Limiter;
  /** The per-Person Usage Limit, one budget for proposals and chat. */
  usageLimit: DailyBudget;
}

export interface TokenBucketOptions {
  /** Requests allowed in a burst, and per window. */
  limit: number;
  windowMs: number;
  clock: Clock;
}

interface Bucket {
  tokens: number;
  at: number;
}

/** Buckets kept before full ones are swept, so the map can't grow forever. */
const SWEEP_AT = 10_000;

/**
 * An in-memory token bucket per key: `limit` tokens, refilled at
 * `limit / windowMs` per millisecond. Time comes only from the clock.
 */
export function createTokenBucketLimiter({ limit, windowMs, clock }: TokenBucketOptions): Limiter {
  const msPerToken = windowMs / limit;
  const buckets = new Map<string, Bucket>();

  function refilled(bucket: Bucket, now: number): number {
    return Math.min(limit, bucket.tokens + (now - bucket.at) / msPerToken);
  }

  function sweep(now: number) {
    for (const [key, bucket] of buckets) {
      if (refilled(bucket, now) >= limit) buckets.delete(key);
    }
  }

  return {
    take(key) {
      const now = clock.now().getTime();
      if (buckets.size >= SWEEP_AT) sweep(now);
      const bucket = buckets.get(key);
      const tokens = bucket === undefined ? limit : refilled(bucket, now);
      if (tokens < 1) {
        return { allowed: false, resetAt: new Date(now + Math.ceil((1 - tokens) * msPerToken)) };
      }
      buckets.set(key, { tokens: tokens - 1, at: now });
      return { allowed: true };
    },
  };
}
