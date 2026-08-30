// Security-headers tests. The Worker is wrapped with a post-processing
// pass that applies a fixed set of headers to every response. JSON
// responses get the baseline; HTML responses additionally get CSP and
// HSTS.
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

test("JSON responses carry the baseline security headers", async () => {
  // /api/clients/lookup is public and returns JSON.
  const res = await env.fetchWorker("/api/clients/lookup?phone=000");
  assert.equal(res.status, 200);

  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  assert.equal(res.headers.get("Cross-Origin-Opener-Policy"), "same-origin");

  const permissions = res.headers.get("Permissions-Policy");
  assert.ok(permissions);
  assert.match(permissions, /camera=\(\)/);
  assert.match(permissions, /geolocation=\(\)/);
  assert.match(permissions, /payment=\(\)/);
});

test("JSON responses do NOT carry CSP or HSTS", async () => {
  // CSP and HSTS only matter for HTML, so we leave them off JSON to
  // avoid confusion in debugging.
  const res = await env.fetchWorker("/api/clients/lookup?phone=000");
  assert.equal(res.headers.get("Content-Security-Policy"), null);
  assert.equal(res.headers.get("Strict-Transport-Security"), null);
});

test("auth-protected JSON responses also carry the headers", async () => {
  const auth = await env.login();
  const res = await env.fetchWorker("/api/auth/me", { headers: auth });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
});

test("error JSON responses also carry the headers", async () => {
  // 401 from a protected endpoint without auth.
  const res = await env.fetchWorker("/api/clients");
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
});

test("rate-limited responses carry the headers and Retry-After", async () => {
  const ip = "203.0.113.99";
  // Force the bucket over the limit.
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % 600);
  await env.db
    .prepare(
      `INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
       VALUES (?, ?, 100)
       ON CONFLICT (bucket_key) DO UPDATE SET
         count = 100, window_start = excluded.window_start`,
    )
    .bind(`login_ip:${ip}`, windowStart)
    .run();

  const res = await env.fetchWorker("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({ email: "x", password: "y" }),
  });
  assert.equal(res.status, 429);
  assert.ok(res.headers.get("Retry-After"));
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
});