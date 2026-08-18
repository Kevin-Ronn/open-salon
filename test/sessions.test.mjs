// Solarium session lifecycle tests: create → occupancy activation →
// finish, plus double-booking guards and cancellation.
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

const json = (res) => res.json();

async function createSession(clientId, bedId, duration = 10) {
  return env.fetchWorker("/api/solarium/sessions", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, bed_id: bedId, duration }),
  });
}

async function getBed(bedId) {
  const res = await env.fetchWorker(`/api/solarium/beds/${bedId}`, { headers: auth });
  assert.equal(res.status, 200);
  return (await json(res)).bed;
}

async function getSession(sessionId) {
  const res = await env.fetchWorker(`/api/solarium/sessions/${sessionId}`, { headers: auth });
  assert.equal(res.status, 200);
  return (await json(res)).session;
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

test("creating a session reserves the bed and unlocks the gate", async () => {
  const res = await createSession(1, 1, 15);
  assert.equal(res.status, 201);
  const { session } = await json(res);
  assert.equal(session.status, "waiting");
  assert.equal(session.duration, 15);

  const bed = await getBed(1);
  assert.equal(bed.status, "reserved");

  const gateRes = await env.fetchWorker("/api/solarium/beds/1/gate", { headers: auth });
  const gate = (await json(gateRes)).gate;
  assert.equal(gate.lock_status, "unlocked");
});

test("a second session on the same bed is rejected", async () => {
  const res = await createSession(2, 1, 10);
  assert.equal(res.status, 409);
});

test("occupancy activates the waiting session and starts the bed", async () => {
  const occ = await sendOccupancy(1, true);
  assert.equal(occ.status, 200);

  const bed = await getBed(1);
  assert.equal(bed.status, "in_use");
  assert.equal(bed.occupancy, 1);

  // Find the active session on bed 1.
  const listRes = await env.fetchWorker("/api/solarium/sessions", { headers: auth });
  const { sessions } = await json(listRes);
  const active = sessions.find((s) => s.bed_id === 1 && s.status === "active");
  assert.ok(active, "expected an active session on bed 1");
  assert.ok(active.started_at, "active session should have started_at");
});

test("finishing the active session releases the bed and re-locks the gate", async () => {
  const listRes = await env.fetchWorker("/api/solarium/sessions", { headers: auth });
  const { sessions } = await json(listRes);
  const active = sessions.find((s) => s.bed_id === 1 && s.status === "active");
  assert.ok(active);

  const res = await env.fetchWorker(`/api/solarium/sessions/${active.id}/finish`, {
    method: "PUT",
    headers: auth,
  });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.minutes, active.duration);
  assert.ok(body.total_price > 0);

  const bed = await getBed(1);
  assert.equal(bed.status, "available");

  const gateRes = await env.fetchWorker("/api/solarium/beds/1/gate", { headers: auth });
  const gate = (await json(gateRes)).gate;
  assert.equal(gate.lock_status, "locked");
});

test("finishing an already-finished session is idempotent", async () => {
  const listRes = await env.fetchWorker("/api/solarium/sessions", { headers: auth });
  const { sessions } = await json(listRes);
  const finished = sessions.find((s) => s.bed_id === 1 && (s.status === "finished" || s.status === "completed"));
  assert.ok(finished);

  const res = await env.fetchWorker(`/api/solarium/sessions/${finished.id}/finish`, {
    method: "PUT",
    headers: auth,
  });
  assert.equal(res.status, 200);
});

test("a waiting session can be cancelled and frees the bed", async () => {
  const res = await createSession(3, 2, 10);
  assert.equal(res.status, 201);
  const { session } = await json(res);

  const cancelRes = await env.fetchWorker(`/api/solarium/sessions/${session.id}/cancel`, {
    method: "PUT",
    headers: auth,
  });
  assert.equal(cancelRes.status, 200);

  const bed = await getBed(2);
  assert.equal(bed.status, "available");

  const after = await getSession(session.id);
  assert.equal(after.status, "cancelled");
});

test("session creation fails for an unknown bed", async () => {
  const res = await createSession(1, 999, 10);
  assert.equal(res.status, 400);
});

test("session creation fails for an unknown client", async () => {
  const res = await createSession(999, 2, 10);
  assert.equal(res.status, 400);
});

test("session creation fails when the bed has no smart gate", async () => {
  // Remove the gate for bed 2, then try to create a session on it.
  await env.db.prepare("DELETE FROM smart_gates WHERE bed_id = 2").run();
  const res = await createSession(1, 2, 10);
  assert.equal(res.status, 409);
  // Restore the gate for later tests.
  await env.db.prepare("INSERT INTO smart_gates (bed_id) VALUES (2)").run();
});

test("occupancy endpoint rejects missing bridge token", async () => {
  const res = await env.fetchWorker("/api/solarium/beds/1/occupancy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ occupied: true }),
  });
  assert.equal(res.status, 401);
});

test("occupancy endpoint rejects a wrong bridge token", async () => {
  const res = await env.fetchWorker("/api/solarium/beds/1/occupancy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer wrong-token",
    },
    body: JSON.stringify({ occupied: true }),
  });
  assert.equal(res.status, 401);
});
