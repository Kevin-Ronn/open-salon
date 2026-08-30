// Lightweight D1-backed rate limiter.
//
// Cloudflare Workers run across many POPs and isolates, so a
// process-local counter would be trivially bypassable. D1 is the
// existing durable store and is global enough for this workload.
//
// Storage layout:
//
//   rate_limit_buckets(
//     bucket_key TEXT PRIMARY KEY,   -- e.g. "login:ip:1.2.3.4"
//     window_start INTEGER NOT NULL, -- epoch seconds
//     count INTEGER NOT NULL
//   )
//
// On each request we:
//   1. Look up the bucket. If `window_start` is older than the window,
//      reset it to "now" and count to 1.
//   2. Otherwise increment the counter atomically.
//   3. Return current count + windowStart so the caller can decide.
//
// The schema lives in src/server/schema.sql so fresh installs get it.
// The migration 005_rate_limit.sql applies it on existing databases.

interface BucketRow {
  bucket_key: string;
  window_start: number;
  count: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimitConfig {
  /** Identifier the caller chose for this bucket (e.g. ip, email). */
  identifier: string;
  /** Action name; concatenated with the identifier to form the key. */
  action: string;
  /** Maximum requests permitted within `windowSeconds`. */
  max: number;
  /** Window length, in seconds. */
  windowSeconds: number;
  /** D1 binding. */
  db: D1Database;
  /** Override "now" for testing. */
  now?: number;
}

const DEFAULT_NOW = (): number => Math.floor(Date.now() / 1000);

export async function rateLimit(
  config: RateLimitConfig,
): Promise<RateLimitResult> {
  const now = config.now ?? DEFAULT_NOW();
  const key = `${config.action}:${config.identifier}`;
  const windowStart = now - (now % config.windowSeconds);
  const expiresAt = windowStart + config.windowSeconds;

  // Single round-trip: try to reset+insert the bucket. If the row
  // already exists and is still in the current window, increment it.
  try {
    await config.db
      .prepare(
        `INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT (bucket_key)
         DO UPDATE SET
           count = CASE
             WHEN rate_limit_buckets.window_start = excluded.window_start
               THEN rate_limit_buckets.count + 1
             ELSE 1
           END,
           window_start = excluded.window_start`,
      )
      .bind(key, windowStart)
      .run();
  } catch {
    // Schema not yet migrated. Fail-open so the app keeps working.
    return {
      allowed: true,
      remaining: config.max,
      retryAfterSeconds: 0,
    };
  }

  const row = (await config.db
    .prepare(
      `SELECT bucket_key AS bucket_key,
              window_start AS window_start,
              count AS count
       FROM rate_limit_buckets
       WHERE bucket_key = ?`,
    )
    .bind(key)
    .first()) as BucketRow | null;

  const count = row?.count ?? 0;

  if (count > config.max) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(0, expiresAt - now),
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, config.max - count),
    retryAfterSeconds: 0,
  };
}

/**
 * Returns the requester's IP address using the standard Cloudflare
 * header. `c.req.header("cf-connecting-ip")` is the right one in
 * production; fall back to the standard `x-forwarded-for` chain if
 * missing.
 */
export function clientIp(headers: {
  header: (name: string) => string | undefined;
}): string {
  const cf = headers.header("cf-connecting-ip");
  if (cf) return cf.trim();
  const fwd = headers.header("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return "unknown";
}