// MQTT bridge dial-out registration tests, including the SSRF
// validation added in Phase 5.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup, BRIDGE_TOKEN } from "./helpers.mjs";

let env;
let auth;

before(async () => {
  env = await setup();
  auth = await env.login();
});

after(async () => {
  await env.dispose();
});

const register = (url, token = BRIDGE_TOKEN) =>
  env.fetchWorker("/api/bridge/register", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ url }),
  });

test("register accepts a valid public URL with the bridge token", async () => {
  const res = await register("https://bridge.example.com");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("registered bridge shows up in bridge status", async () => {
  await register("https://bridge.example.com");
  const res = await env.fetchWorker("/api/bridge/status", { headers: auth });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.connected, true);
  assert.equal(body.url, "https://bridge.example.com");
});

test("register rejects a missing bridge token", async () => {
  const res = await register("https://bridge.example.com", null);
  assert.equal(res.status, 401);
});

test("register rejects a wrong bridge token", async () => {
  const res = await register("https://bridge.example.com", "wrong-token");
  assert.equal(res.status, 401);
});

test("register rejects non-http(s) schemes", async () => {
  for (const url of ["ftp://bridge.example.com", "file:///etc/passwd"]) {
    const res = await register(url);
    assert.equal(res.status, 400, `${url} should be rejected`);
  }
});

test("register rejects loopback and internal addresses (SSRF)", async () => {
  const blocked = [
    "http://127.0.0.1:8790",
    "http://localhost:8790",
    "http://[::1]:8790",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.5:8790",
    "http://192.168.1.50:8790",
    "http://172.20.0.5:8790",
    "http://[fd00::5]:8790",
  ];
  for (const url of blocked) {
    const res = await register(url);
    assert.equal(res.status, 400, `${url} should be rejected`);
  }
});

test("register rejects a malformed URL", async () => {
  const res = await register("not a url");
  // zod's .url() rejects it before the handler runs → 400 from validation.
  assert.equal(res.status, 400);
});
