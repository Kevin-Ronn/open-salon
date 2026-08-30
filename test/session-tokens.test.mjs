// Session capability-token tests: customer endpoints must require
// either an admin session or a valid X-Session-Token whose SHA-256
// hash matches the session's stored hash. Sequential session ids
// alone are not sufficient.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup, BRIDGE_TOKEN } from "./helpers.mjs";

let env;
let auth;
let nextBedId = 100; // beds we create ourselves, separate from seed

before(async () => {
  env = await setup();
  auth = await env.login();
});

after(async () => {
  await env.dispose();
});

const json = (res) => res.json();

// Create a fresh bed + smart gate and return its id. Each test gets its
// own bed so order does not matter.
async function freshBed() {
  const id = nextBedId++;
  await env.db
    .prepare("INSERT INTO beds (id, room_id, name) VALUES (?, ?, ?)")
    .bind(id, 1, `TestBed-${id}`)
    .run();
  await env.db
    .prepare("INSERT INTO smart_gates (bed_id) VALUES (?)")
    .bind(id)
    .run();
  return id;
}

async function createSession(clientId, bedId, duration = 10) {
  return env.fetchWorker("/api/solarium/sessions", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, bed_id: bedId, duration }),
  });
}

async function sendOccupancy(bedId, occupied) {
  return env.fetchWorker(`/api/solarium/beds/${bedId}/occupancy`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
    },
    body: JSON.stringify({ occupied }),
  });
}

async function activateAsCustomer(sessionId, token) {
  return env.fetchWorker(`/api/solarium/sessions/${sessionId}/activate`, {
    method: "PUT",
    headers: token ? { "X-Session-Token": token } : {},
  });
}

async function getAsCustomer(sessionId, token) {
  return env.fetchWorker(`/api/solarium/sessions/${sessionId}`, {
    headers: token ? { "X-Session-Token": token } : {},
  });
}

async function finishAsCustomer(sessionId, token) {
  return env.fetchWorker(`/api/solarium/sessions/${sessionId}/finish`, {
    method: "PUT",
    headers: token ? { "X-Session-Token": token } : {},
  });
}

async function cancelAsCustomer(sessionId, token) {
  return env.fetchWorker(`/api/solarium/sessions/${sessionId}/cancel`, {
    method: "PUT",
    headers: token ? { "X-Session-Token": token } : {},
  });
}

async function finishAsAdmin(sessionId) {
  return env.fetchWorker(`/api/solarium/sessions/${sessionId}/finish`, {
    method: "PUT",
    headers: auth,
  });
}

test("session creation returns a fresh capability token", async () => {
  const bed = await freshBed();
  const res = await createSession(1, bed, 10);
  assert.equal(res.status, 201);
  const body = await json(res);
  assert.equal(body.session.status, "waiting");
  assert.match(body.session_token, /^[0-9a-f]{64}$/);

  // Persist for the next several tests.
  globalThis.__tokenSessionId = body.session.id;
  globalThis.__sessionToken = body.session_token;

  // Server stores only the hash, not the plaintext.
  const row = await env.db
    .prepare("SELECT session_token_hash AS h FROM sessions WHERE id = ?")
    .bind(body.session.id)
    .first();
  assert.ok(row && row.h);
  assert.notEqual(row.h, body.session_token);
});

test("GET /api/solarium/sessions/:id with valid token returns 200", async () => {
  const res = await getAsCustomer(
    globalThis.__tokenSessionId,
    globalThis.__sessionToken,
  );
  assert.equal(res.status, 200);
});

test("GET /api/solarium/sessions/:id without token returns 401", async () => {
  const res = await getAsCustomer(globalThis.__tokenSessionId, null);
  assert.equal(res.status, 401);
});

test("GET /api/solarium/sessions/:id with invalid token returns 401", async () => {
  const res = await getAsCustomer(
    globalThis.__tokenSessionId,
    "0".repeat(64),
  );
  assert.equal(res.status, 401);
});

test("GET /api/solarium/sessions/:id with another session's token returns 401", async () => {
  const bed = await freshBed();
  const create = await createSession(2, bed, 10);
  assert.equal(create.status, 201);
  const second = await json(create);

  // Use second session's token against first session's id.
  const res = await getAsCustomer(
    globalThis.__tokenSessionId,
    second.session_token,
  );
  assert.equal(res.status, 401);
});

test("admin cookie works without a token", async () => {
  const res = await env.fetchWorker(
    `/api/solarium/sessions/${globalThis.__tokenSessionId}`,
    { headers: auth },
  );
  assert.equal(res.status, 200);
});

test("GET against a nonexistent session id returns 401 (no enumeration)", async () => {
  const res = await getAsCustomer(99999, "a".repeat(64));
  assert.equal(res.status, 401);
});

test("session enumeration with sequential ids returns 401 each time", async () => {
  // Attempt to read sessions 1..5 without a token. Every response is
  // 401, not 404, so the attacker cannot distinguish "exists but not
  // yours" from "doesn't exist."
  for (const id of [1, 2, 3, 4, 5]) {
    const res = await getAsCustomer(id, null);
    assert.equal(res.status, 401, `id=${id} should be unauthorized`);
  }
});

test("PUT finish with valid token returns 200 (after activation)", async () => {
  const bed = await freshBed();
  const create = await createSession(1, bed, 10);
  assert.equal(create.status, 201);
  const { session, session_token } = await json(create);

  await sendOccupancy(bed, true);

  const res = await finishAsCustomer(session.id, session_token);
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
});

test("PUT finish without token returns 401", async () => {
  const bed = await freshBed();
  const create = await createSession(3, bed, 5);
  assert.equal(create.status, 201);
  const { session } = await json(create);

  await sendOccupancy(bed, true);

  const res = await finishAsCustomer(session.id, null);
  assert.equal(res.status, 401);

  // Cleanup: admin-finish so subsequent tests start clean.
  await finishAsAdmin(session.id);
});

test("PUT cancel with valid token returns 200", async () => {
  const bed = await freshBed();
  const create = await createSession(1, bed, 10);
  assert.equal(create.status, 201);
  const { session, session_token } = await json(create);

  const res = await cancelAsCustomer(session.id, session_token);
  if (res.status !== 200) {
    const body = await res.text();
    assert.fail(`expected 200, got ${res.status}: ${body}`);
  }
  assert.equal(res.status, 200);
});

test("PUT cancel without token returns 401", async () => {
  const bed = await freshBed();
  const create = await createSession(4, bed, 10);
  assert.equal(create.status, 201);
  const { session } = await json(create);

  const res = await cancelAsCustomer(session.id, null);
  assert.equal(res.status, 401);

  // Cleanup.
  await env.fetchWorker(`/api/solarium/sessions/${session.id}/cancel`, {
    method: "PUT",
    headers: auth,
  });
});

test("PUT activate without token returns 401", async () => {
  const bed = await freshBed();
  const create = await createSession(2, bed, 10);
  assert.equal(create.status, 201);
  const { session } = await json(create);

  const res = await activateAsCustomer(session.id, null);
  assert.equal(res.status, 401);

  await env.fetchWorker(`/api/solarium/sessions/${session.id}/cancel`, {
    method: "PUT",
    headers: auth,
  });
});