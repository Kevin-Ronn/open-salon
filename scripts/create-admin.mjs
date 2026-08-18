#!/usr/bin/env node
// Creates (or resets the password of) an admin user.
//
// Usage:
//   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=secret node scripts/create-admin.mjs
//   node scripts/create-admin.mjs --remote   # target the production DB
//
// The password is hashed with PBKDF2 (100k iterations, SHA-256) before
// it is stored; only the hash ever reaches the database.

import { execFileSync } from "node:child_process";
import { webcrypto } from "node:crypto";

const DB_NAME = "open-salon-db";
const remote = process.argv.includes("--remote");
const scope = remote ? "--remote" : "--local";

const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || "";

if (!email || !password) {
  console.error(
    "Set ADMIN_EMAIL and ADMIN_PASSWORD environment variables.\n" +
      "Example: ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=... node scripts/create-admin.mjs",
  );
  process.exit(1);
}

if (password.length < 8) {
  console.error("ADMIN_PASSWORD must be at least 8 characters.");
  process.exit(1);
}

// PBKDF2 — must match src/server/auth.ts exactly.
const ITERATIONS = 100_000;
const salt = webcrypto.getRandomValues(new Uint8Array(16));
const key = await webcrypto.subtle.importKey(
  "raw",
  new TextEncoder().encode(password),
  "PBKDF2",
  false,
  ["deriveBits"],
);
const bits = await webcrypto.subtle.deriveBits(
  { name: "PBKDF2", salt: salt.buffer, iterations: ITERATIONS, hash: "SHA-256" },
  key,
  256,
);
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const passwordHash = `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`;

function d1(sql) {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", DB_NAME, scope, "--json", "--command", sql],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const start = out.indexOf("[");
  if (start === -1) throw new Error(`No JSON in wrangler output:\n${out}`);
  return JSON.parse(out.slice(start));
}

const escapedEmail = email.replace(/'/g, "''");
const escapedHash = passwordHash.replace(/'/g, "''");

d1(
  `INSERT INTO admin_users (email, password_hash)
   VALUES ('${escapedEmail}', '${escapedHash}')
   ON CONFLICT(email) DO UPDATE SET
     password_hash = excluded.password_hash,
     active = 1`,
);

console.log(`Admin user ${email} created/updated (${remote ? "remote" : "local"}).`);
