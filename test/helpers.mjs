// Shared test harness: bundles the Worker with esbuild, boots it in
// Miniflare against a real D1 database seeded from schema.sql, and
// exposes small helpers for the test files.
//
// No new dependencies are required — esbuild, miniflare and wrangler
// already ship as devDependencies of this project.

import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { webcrypto } from "node:crypto";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const buildDir = resolve(here, ".build");

// Node builtins that workerd provides via the nodejs_compat flag. They
// must stay external so esbuild leaves the imports for the runtime.
const NODE_BUILTINS = [
  "node:*", "http", "https", "crypto", "stream", "url", "buffer",
  "events", "util", "net", "tls", "zlib", "os", "path", "fs",
  "child_process", "assert", "tty", "string_decoder", "querystring",
];

export const BRIDGE_TOKEN = "test-bridge-token";
export const ADMIN_EMAIL = "admin@test.local";
export const ADMIN_PASSWORD = "test-password-123";

// Bundle the Worker entrypoint into a single ESM file that Miniflare
// can load. Mirrors the wrangler build (browser platform, nodejs_compat
// externals) so the bundle matches production. Cached so multiple
// Miniflare instances in one run only pay the build cost once.
let bundledPath = null;
export async function bundleWorker() {
  if (bundledPath) return bundledPath;
  mkdirSync(buildDir, { recursive: true });
  const outfile = resolve(buildDir, "worker.mjs");
  await build({
    entryPoints: [resolve(root, "src/server/index.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "esnext",
    outfile,
    external: NODE_BUILTINS,
    mainFields: ["browser", "module", "main"],
    conditions: ["worker", "browser", "import", "module"],
    logLevel: "silent",
  });
  bundledPath = outfile;
  return outfile;
}

// schema.sql is a sequence of `;`-terminated statements with no
// semicolons inside string literals, so a plain split is safe. D1's
// exec() trips over comment-only fragments, so run each statement
// individually through batch().
export function schemaStatements() {
  const schema = readFileSync(resolve(root, "src/server/schema.sql"), "utf8");
  return schema
    .split(";")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !s.split("\n").every((l) => l.trim().startsWith("--")),
    );
}

// PBKDF2 hash in the exact format src/server/auth.ts expects:
// pbkdf2$<iterations>$<saltB64>$<hashB64>
async function hashPassword(password) {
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
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}

// Boot Miniflare with the bundled Worker + a seeded D1 database.
// Returns the instance, the D1 handle, and convenience helpers.
export async function setup({ stripeSecretKey } = {}) {
  const scriptPath = await bundleWorker();

  const bindings = { BRIDGE_TOKEN };
  if (stripeSecretKey) bindings.STRIPE_SECRET_KEY = stripeSecretKey;

  const mf = new Miniflare({
    modules: true,
    scriptPath,
    compatibilityDate: "2025-04-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: "test-db" },
    bindings,
  });

  const db = await mf.getD1Database("DB");
  await db.batch(schemaStatements().map((sql) => db.prepare(sql)));

  // Seed an admin user so auth flows can be exercised.
  const passwordHash = await hashPassword(ADMIN_PASSWORD);
  await db
    .prepare(
      "INSERT INTO admin_users (email, password_hash) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash, active = 1",
    )
    .bind(ADMIN_EMAIL, passwordHash)
    .run();

  // fetch() against the Worker. `init` supplies headers/cookies.
  const fetchWorker = (path, init = {}) =>
    mf.dispatchFetch(`http://localhost${path}`, init);

  // Log in as the seeded admin and return the session cookie header.
  const login = async () => {
    const res = await fetchWorker("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    if (res.status !== 200) {
      throw new Error(`login failed: ${res.status} ${await res.text()}`);
    }
    const setCookie = res.headers.get("Set-Cookie") || "";
    const cookie = setCookie.split(";")[0];
    return { Cookie: cookie };
  };

  return { mf, db, fetchWorker, login, dispose: () => mf.dispose() };
}
