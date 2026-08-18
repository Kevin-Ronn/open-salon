#!/usr/bin/env node
// Applies pending SQL migrations to the D1 database, in filename order.
//
// Usage:
//   node scripts/migrate.mjs            # local dev database
//   node scripts/migrate.mjs --remote   # production database
//
// Each migration is a .sql file in src/server/migrations/. Applied
// migrations are recorded in the _migrations table so they run exactly
// once. Migration files must be idempotent (CREATE ... IF NOT EXISTS,
// INSERT OR IGNORE) since schema.sql is re-applied on every dev start.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DB_NAME = "open-salon-db";
const remote = process.argv.includes("--remote");
const scope = remote ? "--remote" : "--local";
const migrationsDir = path.resolve("src/server/migrations");

function d1(args) {
  return execFileSync(
    "npx",
    ["wrangler", "d1", "execute", DB_NAME, scope, "--json", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function d1Command(sql) {
  const out = d1(["--command", sql]);
  // wrangler --json prints a JSON array of statement results, sometimes
  // preceded by log lines — take the last parseable JSON array.
  const start = out.indexOf("[");
  if (start === -1) throw new Error(`No JSON in wrangler output:\n${out}`);
  return JSON.parse(out.slice(start));
}

// Ensure the tracking table exists.
d1Command(
  "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT DEFAULT (datetime('now')))",
);

const applied = new Set(
  d1Command("SELECT name FROM _migrations")
    .flatMap((r) => r.results || [])
    .map((row) => row.name),
);

const files = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

let count = 0;
for (const file of files) {
  if (applied.has(file)) continue;

  // Write to a temp file so migration content is passed via --file
  // (avoids shell/CLI quoting issues with multi-statement SQL).
  const tmp = mkdtempSync(path.join(tmpdir(), "open-salon-migrate-"));
  const sql = readFileSync(path.join(migrationsDir, file), "utf8");
  const combined = path.join(tmp, file);
  writeFileSync(
    combined,
    `${sql}\nINSERT OR IGNORE INTO _migrations (name) VALUES ('${file}');\n`,
  );

  console.log(`[migrate] applying ${file} (${remote ? "remote" : "local"})`);
  d1(["--file", combined]);
  count++;
}

if (count === 0) {
  console.log("[migrate] database is up to date");
} else {
  console.log(`[migrate] applied ${count} migration(s)`);
}
