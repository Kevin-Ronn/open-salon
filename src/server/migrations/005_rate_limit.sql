-- 005: rate limit buckets
-- A single counter row per (action, identifier). The row's
-- window_start tells the limiter which rolling window the count
-- applies to; rows are not garbage-collected (D1 has no TTL) but
-- they are tiny and idempotent.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);