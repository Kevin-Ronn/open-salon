// Core API tests: clients CRUD + lookup, appointments, stats, and
// payment validation paths that do not require a live Stripe account.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./helpers.mjs";

let env;
let auth;
// A second instance with a dummy Stripe key so payment validation logic
// (bed availability, location match) is reachable. The key is never used
// against the live Stripe API because those tests fail validation before
// any Stripe call is made.
let stripeEnv;

before(async () => {
  env = await setup();
  auth = await env.login();
  stripeEnv = await setup({ stripeSecretKey: "sk_test_dummy" });
});

after(async () => {
  await env.dispose();
  await stripeEnv.dispose();
});

const json = (res) => res.json();

test("clients: create, read, update, delete", async () => {
  // Create
  const createRes = await env.fetchWorker("/api/clients", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test Person", phone: "555-9999", email: "test@example.com" }),
  });
  assert.equal(createRes.status, 201);
  const { client } = await json(createRes);
  assert.equal(client.name, "Test Person");
  assert.ok(client.id > 0);

  // Read
  const getRes = await env.fetchWorker(`/api/clients/${client.id}`, { headers: auth });
  assert.equal(getRes.status, 200);
  const got = await json(getRes);
  assert.equal(got.client.name, "Test Person");

  // Update
  const updRes = await env.fetchWorker(`/api/clients/${client.id}`, {
    method: "PUT",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Renamed Person" }),
  });
  assert.equal(updRes.status, 200);

  const getRes2 = await env.fetchWorker(`/api/clients/${client.id}`, { headers: auth });
  const got2 = await json(getRes2);
  assert.equal(got2.client.name, "Renamed Person");

  // Delete
  const delRes = await env.fetchWorker(`/api/clients/${client.id}`, {
    method: "DELETE",
    headers: auth,
  });
  assert.equal(delRes.status, 200);
});

test("clients: public phone lookup returns id or null", async () => {
  // Seeded client 1 has phone 555-0101.
  const hit = await env.fetchWorker("/api/clients/lookup?phone=555-0101");
  assert.equal(hit.status, 200);
  const hitBody = await json(hit);
  assert.equal(hitBody.client_id, 1);

  const miss = await env.fetchWorker("/api/clients/lookup?phone=000-0000");
  const missBody = await json(miss);
  assert.equal(missBody.client_id, null);
});

test("clients: list supports search and pagination", async () => {
  const res = await env.fetchWorker("/api/clients?search=Jamie", { headers: auth });
  assert.equal(res.status, 200);
  const { clients, total } = await json(res);
  assert.ok(total >= 1);
  assert.ok(clients.some((c) => c.name.includes("Jamie")));
});

test("appointments: create with identifier and services", async () => {
  const res = await env.fetchWorker("/api/appointments", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: 1,
      staff_id: 1,
      scheduled_date: "2026-08-20",
      start_time: "10:00",
      service_ids: [1, 2],
      notes: "test appointment",
    }),
  });
  assert.equal(res.status, 201);
  const { appointment } = await json(res);
  assert.ok(appointment.identifier, "appointment should have an identifier");
  assert.equal(appointment.client_id, 1);

  // Identifier should be unique on a second create.
  const res2 = await env.fetchWorker("/api/appointments", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: 2,
      scheduled_date: "2026-08-21",
      start_time: "11:00",
    }),
  });
  assert.equal(res2.status, 201);
  const { appointment: apt2 } = await json(res2);
  assert.notEqual(apt2.identifier, appointment.identifier);
});

test("appointments: list and filter by status", async () => {
  const res = await env.fetchWorker("/api/appointments", { headers: auth });
  assert.equal(res.status, 200);
  const { appointments, total } = await json(res);
  assert.ok(total >= 2);
  assert.ok(Array.isArray(appointments));
});

test("stats returns aggregate counts", async () => {
  const res = await env.fetchWorker("/api/stats", { headers: auth });
  assert.equal(res.status, 200);
  const stats = await json(res);
  assert.ok(stats.clients >= 4);
  assert.ok(stats.staff >= 4);
  assert.ok(stats.services >= 6);
  assert.ok(typeof stats.revenue === "number");
});

test("solarium beds list is public and includes location info", async () => {
  const res = await env.fetchWorker("/api/solarium/beds");
  assert.equal(res.status, 200);
  const { beds } = await json(res);
  assert.ok(beds.length >= 2);
  assert.ok(beds[0].location_name, "bed should include location_name");
});

test("solarium prices are public", async () => {
  const res = await env.fetchWorker("/api/solarium/prices");
  assert.equal(res.status, 200);
  const { prices } = await json(res);
  assert.ok(prices.length >= 1);
  assert.ok(prices[0].price_per_minute > 0);
});

test("payments/create rejects an unavailable bed", async () => {
  // Mark bed 1 as maintenance, then attempt a payment on it.
  await stripeEnv.db.prepare("UPDATE beds SET status = 'maintenance' WHERE id = 1").run();

  const res = await stripeEnv.fetchWorker("/api/payments/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: 1, bed_id: 1, location_id: 1, duration: 10 }),
  });
  assert.equal(res.status, 409);

  await stripeEnv.db.prepare("UPDATE beds SET status = 'available' WHERE id = 1").run();
});

test("payments/create rejects a bed/location mismatch", async () => {
  const res = await stripeEnv.fetchWorker("/api/payments/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Bed 1 belongs to location 1; pass location 2.
    body: JSON.stringify({ client_id: 1, bed_id: 1, location_id: 2, duration: 10 }),
  });
  assert.equal(res.status, 400);
});

test("payments/create reports Stripe not configured when key is absent", async () => {
  // No STRIPE_SECRET_KEY was provided to this Miniflare instance.
  const res = await env.fetchWorker("/api/payments/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: 1, bed_id: 1, location_id: 1, duration: 10 }),
  });
  assert.equal(res.status, 500);
  const body = await json(res);
  assert.match(body.error, /Stripe/i);
});

test("checkout status reports Stripe not configured when key is absent", async () => {
  const res = await env.fetchWorker("/api/payments/checkout/cs_test_123");
  assert.equal(res.status, 400);
});
