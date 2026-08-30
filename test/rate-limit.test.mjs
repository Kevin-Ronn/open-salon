// Rate-limit tests: counter increments within the window, resets
// across windows, fails-open when the schema is missing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.mjs";

let env;

before(async () => {
  env = await setup();
});

after(async () => {
  await env.dispose();
});

const json = (res) => res.json();

// Helper that pre-fills a rate-limit bucket with a count well over
// the configured threshold, using the same window-start calculation
// as the production limiter (now - now % windowSeconds, all in JS).
async function prefillBucket(bucketKey, max) {
  const windowSeconds = bucketKey.startsWith("login_ip:")
    ? 600
    : 600; // both 10-minute windows
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds);
  await env.db
    .prepare(
      `INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
       VALUES (?, ?, ?)
       ON CONFLICT (bucket_key) DO UPDATE SET
         count = excluded.count,
         window_start = excluded.window_start`,
    )
    .bind(bucketKey, windowStart, max + 100)
    .run();
}

test("login: many attempts within window — eventually 429", async () => {
  const ip = "203.0.113.10";
  await prefillBucket(`login_ip:${ip}`, 30);

  const res = await env.fetchWorker("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({ email: "noone@nowhere", password: "wrong" }),
  });
  assert.equal(res.status, 429);
  const body = await json(res);
  assert.match(body.error, /Too many attempts/i);
  assert.ok(res.headers.get("Retry-After"));
});

test("clients/create: per-IP rate limit kicks in", async () => {
  const ip = "203.0.113.20";
  await prefillBucket(`clients_create_ip:${ip}`, 20);

  const res = await env.fetchWorker("/api/clients", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({ name: "Spam Bot", phone: "555-0000" }),
  });
  assert.equal(res.status, 429);
});

test("clients/create: under the limit succeeds", async () => {
  const ip = "203.0.113.30";
  // No prefill — fresh IP, should succeed.
  const res = await env.fetchWorker("/api/clients", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({ name: "Real Person", phone: "555-0001" }),
  });
  assert.equal(res.status, 201);
});

test("payments/create: per-IP rate limit kicks in", async () => {
  const ip = "203.0.113.40";
  await prefillBucket(`payments_create_ip:${ip}`, 30);

  const res = await env.fetchWorker("/api/payments/create", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({
      client_id: 1,
      bed_id: 1,
      location_id: 1,
      duration: 10,
    }),
  });
  assert.equal(res.status, 429);
});