// Authentication and authorization tests.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup, ADMIN_EMAIL, ADMIN_PASSWORD } from "./helpers.mjs";

let env;

before(async () => {
  env = await setup();
});

after(async () => {
  await env.dispose();
});

test("login with valid credentials sets a session cookie", async () => {
  const res = await env.fetchWorker("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const setCookie = res.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /open_salon_session=/);
  assert.match(setCookie, /HttpOnly/);
});

test("login with wrong password is rejected", async () => {
  const res = await env.fetchWorker("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: "wrong-password" }),
  });
  assert.equal(res.status, 401);
});

test("login with unknown email is rejected", async () => {
  const res = await env.fetchWorker("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "nobody@test.local", password: "whatever123" }),
  });
  assert.equal(res.status, 401);
});

test("auth/me reports anonymous for missing cookie", async () => {
  const res = await env.fetchWorker("/api/auth/me");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.authenticated, false);
});

test("auth/me reports authenticated with a valid session", async () => {
  const auth = await env.login();
  const res = await env.fetchWorker("/api/auth/me", { headers: auth });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.email, ADMIN_EMAIL);
});

test("logout invalidates the session", async () => {
  const auth = await env.login();

  const out = await env.fetchWorker("/api/auth/logout", {
    method: "POST",
    headers: auth,
  });
  assert.equal(out.status, 200);

  const me = await env.fetchWorker("/api/auth/me", { headers: auth });
  const body = await me.json();
  assert.equal(body.authenticated, false);
});

test("protected admin routes reject anonymous callers", async () => {
  for (const path of ["/api/stats", "/api/appointments", "/api/clients", "/api/staff", "/api/services", "/api/products", "/api/bridge/status"]) {
    const res = await env.fetchWorker(path);
    assert.equal(res.status, 401, `${path} should require auth`);
  }
});

test("public booking endpoints are reachable without auth", async () => {
  for (const path of ["/api/solarium/beds", "/api/solarium/prices"]) {
    const res = await env.fetchWorker(path);
    assert.equal(res.status, 200, `${path} should be public`);
  }
});
