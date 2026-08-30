import { createApp, createRoute, z } from "@clawnify/app";
import { query, get, run } from "./db.js";

import {
  getBridgeStatus,
  publishDoorCommand,
  publishMachineCommand,
  setBridgeConnection,
} from "./mqtt";
import {
  getStripeClient,
  getStripeCryptoProvider,
} from "./stripe";
import { initDB } from "@clawnify/db";
import {
  SESSION_COOKIE,
  clearSessionCookie,
  generateToken,
  hashPassword,
  hashToken,
  parseCookies,
  sessionCookie,
  sessionExpiry,
  timingSafeEqual,
  verifyPassword,
  verifyTokenHash,
} from "./auth";
import { clientIp, rateLimit } from "./rate_limit";
import { applySecurityHeaders } from "./security_headers";
type Env = {
  Bindings: {
    DB: D1Database;
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    STRIPE_PUBLISHABLE_KEY?: string;
    // Shared secret for the on-site MQTT bridge (occupancy sensor
    // events and bridge registration).
    BRIDGE_TOKEN?: string;
  };
};

const app = createApp<Env>({
  title: "Salon & Booking Manager",
  version: "1.0.0",
  description: "Appointment scheduling and business management for salons, spas, and other appointment-based businesses.",
});

// ── Shared Schemas ─────────────────────────────────────────────────

const ErrorSchema = z.object({ error: z.string() }).openapi("Error");
const OkSchema = z.object({ ok: z.boolean() }).openapi("Ok");

const ClientSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  notes: z.string(),
  appointment_count: z.number().int().optional(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("Client");

const StaffSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  title: z.string(),
  color: z.string(),
  active: z.number().int(),
  appointment_count: z.number().int().optional(),
  created_at: z.string(),
}).openapi("Staff");

const ServiceSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  description: z.string(),
  duration: z.number().int(),
  price: z.number(),
  color: z.string(),
  category: z.string(),
  active: z.number().int(),
  created_at: z.string(),
}).openapi("Service");

const AppointmentNoteSchema = z.object({
  id: z.number().int(),
  appointment_id: z.number().int(),
  content: z.string(),
  created_at: z.string(),
}).openapi("AppointmentNote");

const AppointmentServiceSchema = z.object({
  id: z.number().int(),
  appointment_id: z.number().int(),
  service_id: z.number().int(),
  service_name: z.string().optional(),
  price: z.number(),
  duration: z.number().int(),
}).openapi("AppointmentService");

const AppointmentSchema = z.object({
  id: z.number().int(),
  identifier: z.string(),
  client_id: z.number().int(),
  staff_id: z.number().int().nullable(),
  status: z.string(),
  scheduled_date: z.string(),
  start_time: z.string(),
  end_time: z.string(),
  total_price: z.number(),
  notes: z.string(),
  is_recurring: z.number().int(),
  recurrence_interval: z.string(),
  client_name: z.string().optional(),
  client_phone: z.string().optional(),
  staff_name: z.string().nullable().optional(),
  staff_color: z.string().nullable().optional(),
  appointment_services: z.array(AppointmentServiceSchema).optional(),
  appointment_notes: z.array(AppointmentNoteSchema).optional(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("Appointment");

const BlockedSlotSchema = z.object({
  id: z.number().int(),
  staff_id: z.number().int(),
  staff_name: z.string().optional(),
  blocked_date: z.string(),
  start_time: z.string(),
  end_time: z.string(),
  reason: z.string(),
  created_at: z.string(),
}).openapi("BlockedSlot");

const ProductSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  brand: z.string(),
  category: z.string(),
  sku: z.string(),
  price: z.number(),
  cost: z.number(),
  stock: z.number().int(),
  low_stock_alert: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("Product");

const IdParam = z.object({ id: z.string().openapi({ description: "Resource ID" }) });

// Row types inferred from the response schemas so DB reads are typed
// against what the OpenAPI routes actually return.
type ClientRow = z.infer<typeof ClientSchema>;
type StaffRow = z.infer<typeof StaffSchema>;
type ServiceRow = z.infer<typeof ServiceSchema>;
type AppointmentRow = z.infer<typeof AppointmentSchema>;
type BlockedSlotRow = z.infer<typeof BlockedSlotSchema>;
type ProductRow = z.infer<typeof ProductSchema>;

// ── Authentication ─────────────────────────────────────────────────
//
// Everything under /api requires an admin session EXCEPT the narrow
// public allowlist used by the customer booking flow. Hardware sensor
// input (occupancy) requires the shared bridge token.

const PUBLIC_API_PATTERNS: Array<[string, RegExp]> = [
  ["GET", /^\/api\/solarium\/beds$/],
  ["GET", /^\/api\/solarium\/prices$/],
  ["GET", /^\/api\/solarium\/sessions\/\d+$/],
  ["PUT", /^\/api\/solarium\/sessions\/\d+\/finish$/],
  ["PUT", /^\/api\/solarium\/sessions\/\d+\/cancel$/],
  ["PUT", /^\/api\/solarium\/sessions\/\d+\/activate$/],
  ["POST", /^\/api\/clients$/],
  ["GET", /^\/api\/clients\/lookup$/],
  ["GET", /^\/api\/payments\/checkout\/[^/]+$/],
  ["POST", /^\/api\/solarium\/sessions$/],
  ["POST", /^\/api\/payments\/create$/],
  ["POST", /^\/api\/stripe\/webhook$/],
  ["POST", /^\/api\/auth\/login$/],
  ["POST", /^\/api\/auth\/logout$/],
  // Returns { authenticated: false } for anonymous callers.
  ["GET", /^\/api\/auth\/me$/],
  // Self-authenticated with the shared BRIDGE_TOKEN inside the handler.
  ["POST", /^\/api\/bridge\/register$/],
];

const OCCUPANCY_PATTERN = /^\/api\/solarium\/beds\/\d+\/occupancy$/;

function isPublicRoute(method: string, path: string): boolean {
  return PUBLIC_API_PATTERNS.some(
    ([m, re]) => m === method && re.test(path),
  );
}

function utcNowString(): string {
  return new Date().toISOString().replace("T", " ").substring(0, 19);
}

async function isAdminSession(
  cookieHeader: string | undefined,
): Promise<boolean> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return false;

  const session = await get<{ expires_at: string }>(
    `SELECT expires_at
     FROM admin_sessions
     WHERE token_hash = ?`,
    [await hashToken(token)],
  );

  if (!session) return false;
  return session.expires_at > utcNowString();
}

// Authorize a request to act on a single session.
//
// Accepts either:
//   - an admin session cookie, OR
//   - an `X-Session-Token` header whose SHA-256 hash matches the
//     stored `session_token_hash` for the requested session id.
//
// Returns true when authorized. Returns false for unknown sessions so
// callers can respond 401 without leaking whether a particular id
// exists.
async function isAuthorizedForSession(
  c: { req: { header: (name: string) => string | undefined } },
  sessionId: number,
): Promise<boolean> {
  if (await isAdminSession(c.req.header("Cookie"))) {
    return true;
  }

  const provided = c.req.header("X-Session-Token");
  if (!provided) return false;

  const row = await get<{ session_token_hash: string }>(
    `SELECT session_token_hash
     FROM sessions
     WHERE id = ?`,
    [sessionId],
  );
  if (!row || !row.session_token_hash) return false;

  return verifyTokenHash(row.session_token_hash, provided);
}

app.use("/api/*", async (c, next) => {
  const method = c.req.method;
  const path = new URL(c.req.url).pathname;

  // Occupancy events come from the on-site sensor bridge and are
  // authenticated with the shared bridge token instead of a session.
  if (OCCUPANCY_PATTERN.test(path)) {
    const provided = c.req
      .header("Authorization")
      ?.replace(/^Bearer\s+/i, "");
    if (
      !c.env.BRIDGE_TOKEN ||
      !provided ||
      !timingSafeEqual(provided, c.env.BRIDGE_TOKEN)
    ) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return next();
  }

  if (isPublicRoute(method, path)) {
    return next();
  }

  if (!(await isAdminSession(c.req.header("Cookie")))) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  return next();
});

const loginRoute = createRoute({
  method: "post",
  path: "/api/auth/login",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            email: z.string(),
            password: z.string(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Logged in",
      content: { "application/json": { schema: OkSchema } },
    },
    401: {
      description: "Invalid credentials",
      content: { "application/json": { schema: ErrorSchema } },
    },
    429: {
      description: "Too many login attempts",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

app.openapi(loginRoute, async (c) => {
  const { email, password } = c.req.valid("json");

  // Brute-force guard: cap attempts per IP within a 10-minute window.
  // 30 attempts is generous for an admin typing their password but
  // well below what a real brute-force needs.
  const rl = await rateLimit({
    action: "login_ip",
    identifier: clientIp(c.req),
    max: 30,
    windowSeconds: 600,
    db: c.env.DB,
  });
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return c.json({ error: "Too many attempts. Try again later." }, 429);
  }

  const user = await get<{
    id: number;
    password_hash: string;
  }>(
    `SELECT id, password_hash
     FROM admin_users
     WHERE email = ? AND active = 1`,
    [email.trim().toLowerCase()],
  );

  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const token = generateToken();
  await run(
    `INSERT INTO admin_sessions (token_hash, admin_user_id, expires_at)
     VALUES (?, ?, ?)`,
    [await hashToken(token), user.id, sessionExpiry()],
  );

  // Housekeeping: drop expired sessions.
  await run(
    `DELETE FROM admin_sessions
     WHERE expires_at <= datetime('now')`,
  );

  c.header("Set-Cookie", sessionCookie(token, new URL(c.req.url).protocol === "https:"));
  return c.json({ ok: true }, 200);
});

const logoutRoute = createRoute({
  method: "post",
  path: "/api/auth/logout",
  responses: {
    200: {
      description: "Logged out",
      content: { "application/json": { schema: OkSchema } },
    },
  },
});

app.openapi(logoutRoute, async (c) => {
  const token = parseCookies(c.req.header("Cookie"))[SESSION_COOKIE];
  if (token) {
    await run(
      `DELETE FROM admin_sessions WHERE token_hash = ?`,
      [await hashToken(token)],
    );
  }
  c.header("Set-Cookie", clearSessionCookie(new URL(c.req.url).protocol === "https:"));
  return c.json({ ok: true }, 200);
});

const meRoute = createRoute({
  method: "get",
  path: "/api/auth/me",
  responses: {
    200: {
      description: "Current admin user",
      content: {
        "application/json": {
          schema: z.object({
            authenticated: z.boolean(),
            email: z.string().optional(),
          }),
        },
      },
    },
  },
});

app.openapi(meRoute, async (c) => {
  const token = parseCookies(c.req.header("Cookie"))[SESSION_COOKIE];
  if (!token) return c.json({ authenticated: false }, 200);

  const session = await get<{ email: string; expires_at: string }>(
    `SELECT u.email, s.expires_at
     FROM admin_sessions s
     JOIN admin_users u ON u.id = s.admin_user_id
     WHERE s.token_hash = ? AND u.active = 1`,
    [await hashToken(token)],
  );

  if (!session || session.expires_at <= utcNowString()) {
    return c.json({ authenticated: false }, 200);
  }

  return c.json({ authenticated: true, email: session.email }, 200);
});

// ── Bridge registration (dial-out) ─────────────────────────────────
// The on-site MQTT bridge registers its reachable URL with the Worker
// so hardware commands can flow back to it. Authenticated with the
// shared BRIDGE_TOKEN.

// The Worker later fetch()s whatever URL is registered here to deliver
// hardware commands, so it must not accept arbitrary values. Restrict to
// http/https and reject obvious internal/metadata targets to avoid
// turning the Worker into an SSRF proxy.
function isAllowedBridgeUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host === "metadata.google.internal") return false;

  // IPv4 loopback / link-local / private ranges.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0) return false;
    if (a === 127) return false; // loopback
    if (a === 169 && b === 254) return false; // link-local / metadata
    if (a === 10) return false; // private
    if (a === 172 && b >= 16 && b <= 31) return false; // private
    if (a === 192 && b === 168) return false; // private
  }

  // IPv6 loopback / link-local / unique-local.
  if (host === "::1" || host === "::") return false;
  if (host.startsWith("fe80:")) return false;
  if (host.startsWith("fc") || host.startsWith("fd")) return false;

  return true;
}

const registerBridgeRoute = createRoute({
  method: "post",
  path: "/api/bridge/register",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ url: z.string().url() }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Bridge registered",
      content: { "application/json": { schema: OkSchema } },
    },
    400: {
      description: "Bridge URL rejected",
      content: { "application/json": { schema: ErrorSchema } },
    },
    401: {
      description: "Invalid bridge token",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

app.openapi(registerBridgeRoute, async (c) => {
  const provided = c.req
    .header("Authorization")
    ?.replace(/^Bearer\s+/i, "");

  if (
    !c.env.BRIDGE_TOKEN ||
    !provided ||
    !timingSafeEqual(provided, c.env.BRIDGE_TOKEN)
  ) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const { url } = c.req.valid("json");

  if (!isAllowedBridgeUrl(url)) {
    return c.json({ error: "Invalid bridge URL" }, 400);
  }

  setBridgeConnection(url, c.env.BRIDGE_TOKEN);
  console.log(`[MQTT] Bridge registered: ${url}`);

  return c.json({ ok: true }, 200);
});

// Admin visibility into whether the on-site bridge is reachable.
const bridgeStatusRoute = createRoute({
  method: "get",
  path: "/api/bridge/status",
  responses: {
    200: {
      description: "Bridge connection status",
      content: {
        "application/json": {
          schema: z.object({
            connected: z.boolean(),
            url: z.string().nullable(),
            age_seconds: z.number().int().nullable(),
          }),
        },
      },
    },
  },
});

app.openapi(bridgeStatusRoute, async (c) => {
  return c.json(getBridgeStatus(), 200);
});


async function nextIdentifier(): Promise<string> {
  const prefix = await get<{ value: string }>("SELECT value FROM _meta WHERE key = 'appointment_prefix'");
  // Atomic increment-and-read in a single statement so concurrent
  // appointment creates can never hand out the same identifier.
  const row = await get<{ value: string }>(
    `UPDATE _meta
     SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
     WHERE key = 'appointment_counter'
     RETURNING value`,
  );
  const next = row?.value ?? "1";
  return `${prefix?.value || "APT"}-${next}`;
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const hh = Math.floor(total / 60) % 24;
  const mm = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

// ── Solarium session internals ─────────────────────────────────────
//
// Session lifecycle:
//   payment_pending → waiting → active → finished
//   (payment_pending | waiting) → cancelled
//
// Every transition is claimed with a status-guarded UPDATE so that
// concurrent callers (occupancy sensor, manual activation, cron
// cleanup, webhooks) can never double-transition a session.

function utcNow(): string {
  return new Date().toISOString().replace("T", " ").substring(0, 19);
}

// How long a session may sit in a pre-active state before it is
// automatically cancelled. Waiting sessions hold a bed (and keep the
// entrance door unlocked), so they must not linger indefinitely.
const WAITING_SESSION_TTL_MINUTES = 15;
const PAYMENT_PENDING_TTL_MINUTES = 30;

// Resolve the entrance door for a bed's location. Entrance doors are
// location-level rows (room_id IS NULL).
async function getEntranceDoorForBed(
  bedId: number,
): Promise<{ mqtt_topic: string } | undefined> {
  return get<{ mqtt_topic: string }>(
    `SELECT d.mqtt_topic
     FROM doors d
     WHERE d.room_id IS NULL
       AND d.location_id = (
         SELECT r.location_id
         FROM beds b
         JOIN rooms r ON r.id = b.room_id
         WHERE b.id = ?
       )
     ORDER BY d.id
     LIMIT 1`,
    [bedId],
  );
}

// Resolve the machine (bed controller) topic for a bed. Machine topics
// are derived from the door topic of the room the bed lives in.
async function getMachineTopicForBed(
  bedId: number,
): Promise<string | undefined> {
  const door = await get<{ mqtt_topic: string }>(
    `SELECT d.mqtt_topic
     FROM doors d
     JOIN beds b ON b.room_id = d.room_id
     WHERE b.id = ? AND d.mqtt_topic != ''
     ORDER BY d.id
     LIMIT 1`,
    [bedId],
  );
  if (!door?.mqtt_topic) return undefined;
  // "solarium/frontdoor" → "solarium/frontmachine"
  return door.mqtt_topic.replace(/door$/, "machine");
}

async function publishDoorCommandSafe(
  topic: string,
  command: "lock" | "unlock",
  label: string,
) {
  try {
    await publishDoorCommand(topic, command);
  } catch (error) {
    console.error(
      `[SOLARIUM] Failed to publish door ${command} (${label}):`,
      error,
    );
  }
}

async function publishMachineCommandSafe(
  topic: string,
  command: "start" | "stop",
  label: string,
) {
  try {
    await publishMachineCommand(topic, command);
  } catch (error) {
    console.error(
      `[SOLARIUM] Failed to publish machine ${command} (${label}):`,
      error,
    );
  }
}

// Release a bed back to available and re-lock its gate.
async function releaseBed(bedId: number) {
  await run(
    `UPDATE beds
     SET status = 'available',
         machine_state = 'idle',
         occupancy = 0,
         fault = '',
         last_seen = datetime('now')
     WHERE id = ?`,
    [bedId],
  );

  await run(
    `UPDATE smart_gates
     SET lock_status = 'locked',
         updated_at = datetime('now')
     WHERE bed_id = ?`,
    [bedId],
  );

  const door = await getEntranceDoorForBed(bedId);
  if (door?.mqtt_topic) {
    await publishDoorCommandSafe(door.mqtt_topic, "lock", `bed ${bedId}`);
  }
}

// Atomically transition a waiting session to active. The status guard
// makes concurrent activation attempts safe: exactly one caller wins.
async function activateWaitingSession(sessionId: number): Promise<boolean> {
  const result = await run(
    `UPDATE sessions
     SET status = 'active',
         started_at = ?,
         remaining_seconds = duration * 60
     WHERE id = ?
       AND status = 'waiting'`,
    [utcNow(), sessionId],
  );
  return result.changes > 0;
}

async function getSessionWithJoins(sessionId: number) {
  return get<SessionRow>(
    `SELECT
       s.*,
       c.name as client_name,
       b.name as bed_name
     FROM sessions s
     LEFT JOIN clients c ON c.id = s.client_id
     LEFT JOIN beds b ON b.id = s.bed_id
     WHERE s.id = ?`,
    [sessionId],
  );
}

async function finishSolariumSessionInternal(session: {
  id: number;
  bed_id: number;
  appointment_id: number | null;
}) {
  // Claim the finish atomically — only one caller can finish a
  // session, and the bed is only released by the winner. This stops
  // expiry cleanup from clobbering a newer session on the same bed.
  const claimed = await run(
    `UPDATE sessions
     SET status = 'finished',
         finished_at = ?,
         remaining_seconds = 0
     WHERE id = ?
       AND status = 'active'`,
    [utcNow(), session.id],
  );

  if (claimed.changes === 0) {
    return;
  }

  await releaseBed(session.bed_id);

  const machineTopic = await getMachineTopicForBed(session.bed_id);
  if (machineTopic) {
    await publishMachineCommandSafe(
      machineTopic,
      "stop",
      `session ${session.id}`,
    );
  }

  if (session.appointment_id !== null) {
    await run(
      `UPDATE appointments
       SET status = 'completed',
           updated_at = datetime('now')
       WHERE id = ?`,
      [session.appointment_id],
    );
  }
}

// Cancel a session that has not started (payment_pending or waiting).
// Releases the bed and re-locks the gate. Returns true if this call
// performed the cancellation.
async function cancelSolariumSessionInternal(
  session: {
    id: number;
    bed_id: number;
    status: string;
    payment_id: string;
  },
  env?: Env["Bindings"],
): Promise<boolean> {
  const claimed = await run(
    `UPDATE sessions
     SET status = 'cancelled',
         payment_status = CASE
           WHEN status = 'payment_pending' THEN 'cancelled'
           ELSE payment_status
         END
     WHERE id = ?
       AND status IN ('payment_pending', 'waiting')`,
    [session.id],
  );

  if (claimed.changes === 0) {
    return false;
  }

  await releaseBed(session.bed_id);

  // Best effort: void the abandoned Stripe PaymentIntent so the
  // customer cannot complete payment for a cancelled session.
  if (session.status === "payment_pending" && session.payment_id) {
    const secretKey = env?.STRIPE_SECRET_KEY;
    if (secretKey) {
      try {
        await getStripeClient(secretKey).paymentIntents.cancel(
          session.payment_id,
        );
      } catch (error) {
        console.error(
          `[STRIPE] Failed to cancel PaymentIntent ${session.payment_id}:`,
          error,
        );
      }
    }
  }

  return true;
}

async function cleanupExpiredSolariumSessions(env?: Env["Bindings"]) {
  // 1. Finish active sessions whose purchased time has run out.
  const expiredSessions = await query<{
    id: number;
    bed_id: number;
    appointment_id: number | null;
  }>(
    `SELECT
       id,
       bed_id,
       appointment_id
     FROM sessions
     WHERE status = 'active'
       AND started_at != ''
       AND datetime(started_at, '+' || duration || ' minutes') <= datetime('now')`,
  );

  for (const session of expiredSessions) {
    await finishSolariumSessionInternal(session);

    console.log(
      `[SOLARIUM] Session ${session.id} expired — Bed ${session.bed_id} released`,
    );
  }

  // 2. Cancel waiting sessions abandoned past their TTL.
  const staleWaiting = await query<{
    id: number;
    bed_id: number;
    payment_id: string;
  }>(
    `SELECT id, bed_id, payment_id
     FROM sessions
     WHERE status = 'waiting'
       AND datetime(created_at, '+' || ? || ' minutes') <= datetime('now')`,
    [WAITING_SESSION_TTL_MINUTES],
  );

  for (const session of staleWaiting) {
    const cancelled = await cancelSolariumSessionInternal(
      { ...session, status: "waiting" },
      env,
    );
    if (cancelled) {
      console.log(
        `[SOLARIUM] Waiting session ${session.id} timed out — Bed ${session.bed_id} released`,
      );
    }
  }

  // 3. Cancel payment_pending sessions abandoned past their TTL.
  const stalePending = await query<{
    id: number;
    bed_id: number;
    payment_id: string;
  }>(
    `SELECT id, bed_id, payment_id
     FROM sessions
     WHERE status = 'payment_pending'
       AND datetime(created_at, '+' || ? || ' minutes') <= datetime('now')`,
    [PAYMENT_PENDING_TTL_MINUTES],
  );

  for (const session of stalePending) {
    const cancelled = await cancelSolariumSessionInternal(
      { ...session, status: "payment_pending" },
      env,
    );
    if (cancelled) {
      console.log(
        `[SOLARIUM] Payment-pending session ${session.id} timed out — Bed ${session.bed_id} released`,
      );
    }
  }
}

const getStats = createRoute({
  method: "get",
  path: "/api/stats",
  responses: {
    200: {
      description: "Dashboard stats",
      content: { "application/json": { schema: z.object({
        appointments: z.number().int(),
        clients: z.number().int(),
        staff: z.number().int(),
        services: z.number().int(),
        products: z.number().int(),
        today_appointments: z.number().int(),
        upcoming_appointments: z.number().int(),
        completed_appointments: z.number().int(),
        revenue: z.number(),
        low_stock_products: z.number().int(),
      }) } },
    },
  },
});

app.openapi(getStats, async (c) => {
  const today = new Date().toISOString().split("T")[0];
  const appointments = await get<{ count: number }>("SELECT COUNT(*) as count FROM appointments");
  const clients = await get<{ count: number }>("SELECT COUNT(*) as count FROM clients");
  const staff = await get<{ count: number }>("SELECT COUNT(*) as count FROM staff WHERE active = 1");
  const services = await get<{ count: number }>("SELECT COUNT(*) as count FROM services WHERE active = 1");
  const products = await get<{ count: number }>("SELECT COUNT(*) as count FROM products");
  const todayAppointments = await get<{ count: number }>("SELECT COUNT(*) as count FROM appointments WHERE scheduled_date = ?", [today]);
  const upcomingAppointments = await get<{ count: number }>("SELECT COUNT(*) as count FROM appointments WHERE status IN ('booked', 'confirmed') AND scheduled_date >= ?", [today]);
  const completedAppointments = await get<{ count: number }>("SELECT COUNT(*) as count FROM appointments WHERE status = 'completed'");
  const revenue = await get<{ total: number }>("SELECT COALESCE(SUM(total_price), 0) as total FROM appointments WHERE status = 'completed'");
  const lowStock = await get<{ count: number }>("SELECT COUNT(*) as count FROM products WHERE stock <= low_stock_alert");
  return c.json({
    appointments: appointments?.count || 0,
    clients: clients?.count || 0,
    staff: staff?.count || 0,
    services: services?.count || 0,
    products: products?.count || 0,
    today_appointments: todayAppointments?.count || 0,
    upcoming_appointments: upcomingAppointments?.count || 0,
    completed_appointments: completedAppointments?.count || 0,
    revenue: revenue?.total || 0,
    low_stock_products: lowStock?.count || 0,
  }, 200);
});

// ── Appointments ───────────────────────────────────────────────────

const listAppointments = createRoute({
  method: "get",
  path: "/api/appointments",
  request: {
    query: z.object({
      page: z.string().optional(),
      limit: z.string().optional(),
      search: z.string().optional(),
      status: z.string().optional(),
      date: z.string().optional(),
      staff_id: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Paginated appointment list",
      content: { "application/json": { schema: z.object({ appointments: z.array(AppointmentSchema), total: z.number().int() }) } },
    },
  },
});

app.openapi(listAppointments, async (c) => {
  const q = c.req.valid("query");
  const page = parseInt(q.page || "1", 10);
  const limit = parseInt(q.limit || "50", 10);
  const offset = (page - 1) * limit;

  let where = "WHERE 1=1";
  const params: unknown[] = [];

  if (q.search) {
    where += " AND (a.identifier LIKE ? OR cl.name LIKE ?)";
    const s = `%${q.search}%`;
    params.push(s, s);
  }
  if (q.status) { where += " AND a.status = ?"; params.push(q.status); }
  if (q.date) { where += " AND a.scheduled_date = ?"; params.push(q.date); }
  if (q.staff_id) { where += " AND a.staff_id = ?"; params.push(q.staff_id); }

  const total = await get<{ count: number }>(
    `SELECT COUNT(*) as count FROM appointments a LEFT JOIN clients cl ON cl.id = a.client_id ${where}`,
    params,
  );

  const appointments = await query<AppointmentRow>(
    `SELECT a.*, cl.name as client_name, cl.phone as client_phone,
            s.name as staff_name, s.color as staff_color
     FROM appointments a
     LEFT JOIN clients cl ON cl.id = a.client_id
     LEFT JOIN staff s ON s.id = a.staff_id
     ${where}
     ORDER BY a.scheduled_date DESC, a.start_time ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return c.json({ appointments, total: total?.count || 0 }, 200);
});

// Calendar view - appointments for a date range
const getCalendar = createRoute({
  method: "get",
  path: "/api/calendar",
  request: {
    query: z.object({ start: z.string(), end: z.string() }),
  },
  responses: {
    200: {
      description: "Calendar appointments and blocked slots",
      content: { "application/json": { schema: z.object({
        appointments: z.array(AppointmentSchema),
        blocked_slots: z.array(BlockedSlotSchema),
      }) } },
    },
  },
});

app.openapi(getCalendar, async (c) => {
  const { start, end } = c.req.valid("query");
  const appointments = await query<AppointmentRow>(
    `SELECT a.*, cl.name as client_name, cl.phone as client_phone,
            s.name as staff_name, s.color as staff_color
     FROM appointments a
     LEFT JOIN clients cl ON cl.id = a.client_id
     LEFT JOIN staff s ON s.id = a.staff_id
     WHERE a.scheduled_date >= ? AND a.scheduled_date <= ? AND a.status != 'cancelled'
     ORDER BY a.start_time ASC`,
    [start, end],
  );

  // Attach services to each appointment
  for (const apt of appointments) {
    const svcs = await query<z.infer<typeof AppointmentServiceSchema>>(
      `SELECT aps.*, sv.name as service_name FROM appointment_services aps
       LEFT JOIN services sv ON sv.id = aps.service_id
       WHERE aps.appointment_id = ?`,
      [apt.id],
    );
    apt.appointment_services = svcs;
  }

  const blocked = await query<BlockedSlotRow>(
    `SELECT b.*, s.name as staff_name FROM blocked_slots b
     LEFT JOIN staff s ON s.id = b.staff_id
     WHERE b.blocked_date >= ? AND b.blocked_date <= ?
     ORDER BY b.start_time ASC`,
    [start, end],
  );

  return c.json({ appointments, blocked_slots: blocked }, 200);
});

// Get single appointment
const getAppointment = createRoute({
  method: "get",
  path: "/api/appointments/{id}",
  request: { params: IdParam },
  responses: {
    200: {
      description: "Appointment detail",
      content: { "application/json": { schema: z.object({ appointment: AppointmentSchema }) } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(getAppointment, async (c) => {
  const { id } = c.req.valid("param");
  const apt = await get<AppointmentRow>(
    `SELECT a.*, cl.name as client_name, cl.phone as client_phone,
            s.name as staff_name, s.color as staff_color
     FROM appointments a
     LEFT JOIN clients cl ON cl.id = a.client_id
     LEFT JOIN staff s ON s.id = a.staff_id
     WHERE a.id = ?`,
    [id],
  );
  if (!apt) return c.json({ error: "Not found" }, 404);

  const svcs = await query<z.infer<typeof AppointmentServiceSchema>>(
    `SELECT aps.*, sv.name as service_name FROM appointment_services aps
     LEFT JOIN services sv ON sv.id = aps.service_id
     WHERE aps.appointment_id = ?`,
    [id],
  );
  apt.appointment_services = svcs;

  const notes = await query<z.infer<typeof AppointmentNoteSchema>>(
    "SELECT * FROM appointment_notes WHERE appointment_id = ? ORDER BY created_at DESC",
    [id],
  );
  apt.appointment_notes = notes;

  return c.json({ appointment: apt }, 200);
});

// Create appointment
const createAppointment = createRoute({
  method: "post",
  path: "/api/appointments",
  request: {
    body: { content: { "application/json": { schema: z.object({
      client_id: z.number().int(),
      staff_id: z.number().int().nullable().optional(),
      scheduled_date: z.string(),
      start_time: z.string().optional(),
      notes: z.string().optional(),
      is_recurring: z.number().int().optional(),
      recurrence_interval: z.string().optional(),
      service_ids: z.array(z.number().int()).optional(),
    }) } } },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: z.object({ appointment: AppointmentSchema }) } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createAppointment, async (c) => {
  const body = c.req.valid("json");
  const identifier = await nextIdentifier();
  const startTime = body.start_time || "09:00";

  // Calculate total duration and price from services
  let totalDuration = 60;
  let totalPrice = 0;
  const serviceIds = body.service_ids || [];

  if (serviceIds.length > 0) {
    const svcs = await query<{ duration: number; price: number }>(
      `SELECT duration, price FROM services WHERE id IN (${serviceIds.map(() => "?").join(",")})`,
      serviceIds,
    );
    totalDuration = svcs.reduce((sum, s) => sum + s.duration, 0);
    totalPrice = svcs.reduce((sum, s) => sum + s.price, 0);
  }

  const endTime = addMinutes(startTime, totalDuration);

  const result = await run(
    `INSERT INTO appointments (identifier, client_id, staff_id, scheduled_date, start_time, end_time, total_price, notes, is_recurring, recurrence_interval)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [identifier, body.client_id, body.staff_id ?? null, body.scheduled_date,
    startTime, endTime, totalPrice,
    body.notes || "", body.is_recurring || 0, body.recurrence_interval || ""],
  );

  const aptId = result.lastInsertRowid;

  // Insert appointment services
  for (const svcId of serviceIds) {
    const svc = await get<{ duration: number; price: number }>("SELECT duration, price FROM services WHERE id = ?", [svcId]);
    if (svc) {
      await run(
        "INSERT INTO appointment_services (appointment_id, service_id, price, duration) VALUES (?, ?, ?, ?)",
        [aptId, svcId, svc.price, svc.duration],
      );
    }
  }

  const apt = await get<AppointmentRow>(
    `SELECT a.*, cl.name as client_name, cl.phone as client_phone,
            s.name as staff_name, s.color as staff_color
     FROM appointments a
     LEFT JOIN clients cl ON cl.id = a.client_id
     LEFT JOIN staff s ON s.id = a.staff_id
     WHERE a.id = ?`,
    [aptId],
  );
  if (!apt) return c.json({ error: "Not found" }, 404);

  return c.json({ appointment: apt }, 201);
});

// Update appointment
const updateAppointment = createRoute({
  method: "put",
  path: "/api/appointments/{id}",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({
      client_id: z.number().int().optional(),
      staff_id: z.number().int().nullable().optional(),
      status: z.string().optional(),
      scheduled_date: z.string().optional(),
      start_time: z.string().optional(),
      end_time: z.string().optional(),
      total_price: z.number().optional(),
      notes: z.string().optional(),
    }) } } },
  },
  responses: {
    200: { description: "Updated", content: { "application/json": { schema: OkSchema } } },
  },
});

app.openapi(updateAppointment, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const sets: string[] = [];
  const params: unknown[] = [];

  for (const [key, val] of Object.entries(body)) {
    if (val !== undefined) { sets.push(`${key} = ?`); params.push(val); }
  }
  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");
    await run(`UPDATE appointments SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }
  return c.json({ ok: true }, 200);
});

// Delete appointment
const deleteAppointment = createRoute({
  method: "delete",
  path: "/api/appointments/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteAppointment, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM appointments WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});

// Appointment notes
const addAppointmentNote = createRoute({
  method: "post",
  path: "/api/appointments/{id}/notes",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({ content: z.string() }) } } },
  },
  responses: { 201: { description: "Note added", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(addAppointmentNote, async (c) => {
  const { id } = c.req.valid("param");
  const { content } = c.req.valid("json");
  await run("INSERT INTO appointment_notes (appointment_id, content) VALUES (?, ?)", [id, content]);
  return c.json({ ok: true }, 201);
});

const deleteNote = createRoute({
  method: "delete",
  path: "/api/notes/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteNote, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM appointment_notes WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});


const listClients = createRoute({
  method: "get",
  path: "/api/clients",
  request: {
    query: z.object({
      page: z.string().optional(),
      limit: z.string().optional(),
      search: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Paginated client list",
      content: { "application/json": { schema: z.object({ clients: z.array(ClientSchema), total: z.number().int() }) } },
    },
  },
});

app.openapi(listClients, async (c) => {
  const q = c.req.valid("query");
  const page = parseInt(q.page || "1", 10);
  const limit = parseInt(q.limit || "50", 10);
  const offset = (page - 1) * limit;

  let where = "WHERE 1=1";
  const params: unknown[] = [];
  if (q.search) {
    where += " AND (c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)";
    const s = `%${q.search}%`;
    params.push(s, s, s);
  }

  const total = await get<{ count: number }>(`SELECT COUNT(*) as count FROM clients c ${where}`, params);
  const clients = await query<ClientRow>(
    `SELECT c.*, (SELECT COUNT(*) FROM appointments WHERE client_id = c.id) as appointment_count
     FROM clients c ${where} ORDER BY c.name ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return c.json({ clients, total: total?.count || 0 }, 200);
});

// Public, privacy-safe lookup for the customer booking flow: given a
// phone number, return the matching client id (or null). Never
// exposes the client list.
const lookupClientByPhone = createRoute({
  method: "get",
  path: "/api/clients/lookup",
  request: {
    query: z.object({ phone: z.string() }),
  },
  responses: {
    200: {
      description: "Client id for the phone number, if any",
      content: {
        "application/json": {
          schema: z.object({
            client_id: z.number().int().nullable(),
          }),
        },
      },
    },
  },
});

app.openapi(lookupClientByPhone, async (c) => {
  const { phone } = c.req.valid("query");
  const normalized = phone.trim();

  if (!normalized) {
    return c.json({ client_id: null }, 200);
  }

  const client = await get<{ id: number }>(
    `SELECT id
     FROM clients
     WHERE phone = ?
     ORDER BY id ASC
     LIMIT 1`,
    [normalized],
  );

  return c.json({ client_id: client?.id ?? null }, 200);
});

const getAllClients = createRoute({
  method: "get",
  path: "/api/clients/all",
  responses: {
    200: {
      description: "All clients for lookup",
      content: { "application/json": { schema: z.object({ clients: z.array(z.object({ id: z.number().int(), name: z.string() })) }) } },
    },
  },
});

app.openapi(getAllClients, async (c) => {
  const clients = await query<{ id: number; name: string }>("SELECT id, name FROM clients ORDER BY name ASC");
  return c.json({ clients }, 200);
});

const getClient = createRoute({
  method: "get",
  path: "/api/clients/{id}",
  request: { params: IdParam },
  responses: {
    200: {
      description: "Client detail with appointments",
      content: { "application/json": { schema: z.object({ client: ClientSchema, appointments: z.array(AppointmentSchema) }) } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(getClient, async (c) => {
  const { id } = c.req.valid("param");
  const client = await get<ClientRow>("SELECT * FROM clients WHERE id = ?", [id]);
  if (!client) return c.json({ error: "Not found" }, 404);
  const appointments = await query<AppointmentRow>(
    `SELECT a.*, s.name as staff_name, s.color as staff_color
     FROM appointments a LEFT JOIN staff s ON s.id = a.staff_id
     WHERE a.client_id = ? ORDER BY a.scheduled_date DESC LIMIT 50`,
    [id],
  );
  return c.json({ client, appointments }, 200);
});

const createClient = createRoute({
  method: "post",
  path: "/api/clients",
  request: {
    body: { content: { "application/json": { schema: z.object({
      name: z.string(),
      email: z.string().optional(),
      phone: z.string().optional(),
      notes: z.string().optional(),
    }) } } },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: z.object({ client: ClientSchema }) } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    429: { description: "Too many requests", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createClient, async (c) => {
  const body = c.req.valid("json");

  // Anti-spam: limit anonymous client creation per IP. Legitimate
  // bookings repeat this at most a handful of times per session.
  const rl = await rateLimit({
    action: "clients_create_ip",
    identifier: clientIp(c.req),
    max: 20,
    windowSeconds: 600,
    db: c.env.DB,
  });
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return c.json({ error: "Too many requests. Try again later." }, 429);
  }

  const result = await run(
    "INSERT INTO clients (name, email, phone, notes) VALUES (?, ?, ?, ?)",
    [body.name, body.email || "", body.phone || "", body.notes || ""],
  );
  const client = await get<ClientRow>("SELECT * FROM clients WHERE id = ?", [result.lastInsertRowid]);
  if (!client) return c.json({ error: "Not found" }, 404);
  return c.json({ client }, 201);
});

const updateClient = createRoute({
  method: "put",
  path: "/api/clients/{id}",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({
      name: z.string().optional(),
      email: z.string().optional(),
      phone: z.string().optional(),
      notes: z.string().optional(),
    }) } } },
  },
  responses: { 200: { description: "Updated", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(updateClient, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, val] of Object.entries(body)) {
    if (val !== undefined) { sets.push(`${key} = ?`); params.push(val); }
  }
  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");
    await run(`UPDATE clients SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }
  return c.json({ ok: true }, 200);
});

const deleteClient = createRoute({
  method: "delete",
  path: "/api/clients/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteClient, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM clients WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});


const listStaff = createRoute({
  method: "get",
  path: "/api/staff",
  responses: {
    200: {
      description: "All staff members",
      content: { "application/json": { schema: z.object({ staff: z.array(StaffSchema) }) } },
    },
  },
});

app.openapi(listStaff, async (c) => {
  const staff = await query<StaffRow>(
    `SELECT s.*, (SELECT COUNT(*) FROM appointments WHERE staff_id = s.id) as appointment_count
     FROM staff s ORDER BY s.name ASC`,
  );
  return c.json({ staff }, 200);
});

const getAllStaff = createRoute({
  method: "get",
  path: "/api/staff/all",
  responses: {
    200: {
      description: "All staff for lookup",
      content: { "application/json": { schema: z.object({ staff: z.array(z.object({ id: z.number().int(), name: z.string(), color: z.string() })) }) } },
    },
  },
});

app.openapi(getAllStaff, async (c) => {
  const staff = await query<{ id: number; name: string; color: string }>("SELECT id, name, color FROM staff WHERE active = 1 ORDER BY name ASC");
  return c.json({ staff }, 200);
});

const createStaff = createRoute({
  method: "post",
  path: "/api/staff",
  request: {
    body: { content: { "application/json": { schema: z.object({
      name: z.string(),
      email: z.string().optional(),
      phone: z.string().optional(),
      title: z.string().optional(),
      color: z.string().optional(),
    }) } } },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: z.object({ staff: StaffSchema }) } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createStaff, async (c) => {
  const body = c.req.valid("json");
  const result = await run(
    "INSERT INTO staff (name, email, phone, title, color) VALUES (?, ?, ?, ?, ?)",
    [body.name, body.email || "", body.phone || "", body.title || "", body.color || "#7c3aed"],
  );
  const staff = await get<StaffRow>("SELECT * FROM staff WHERE id = ?", [result.lastInsertRowid]);
  if (!staff) return c.json({ error: "Not found" }, 404);
  return c.json({ staff }, 201);
});

const updateStaff = createRoute({
  method: "put",
  path: "/api/staff/{id}",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({
      name: z.string().optional(),
      email: z.string().optional(),
      phone: z.string().optional(),
      title: z.string().optional(),
      color: z.string().optional(),
      active: z.number().int().optional(),
    }) } } },
  },
  responses: { 200: { description: "Updated", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(updateStaff, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, val] of Object.entries(body)) {
    if (val !== undefined) { sets.push(`${key} = ?`); params.push(val); }
  }
  if (sets.length > 0) {
    await run(`UPDATE staff SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }
  return c.json({ ok: true }, 200);
});

const deleteStaff = createRoute({
  method: "delete",
  path: "/api/staff/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteStaff, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM staff WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});


const listServices = createRoute({
  method: "get",
  path: "/api/services",
  responses: {
    200: {
      description: "All services",
      content: { "application/json": { schema: z.object({ services: z.array(ServiceSchema) }) } },
    },
  },
});

app.openapi(listServices, async (c) => {
  const services = await query<ServiceRow>("SELECT * FROM services ORDER BY category ASC, name ASC");
  return c.json({ services }, 200);
});

const createService = createRoute({
  method: "post",
  path: "/api/services",
  request: {
    body: { content: { "application/json": { schema: z.object({
      name: z.string(),
      description: z.string().optional(),
      duration: z.number().int().optional(),
      price: z.number().optional(),
      color: z.string().optional(),
      category: z.string().optional(),
    }) } } },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: z.object({ service: ServiceSchema }) } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createService, async (c) => {
  const body = c.req.valid("json");
  const result = await run(
    "INSERT INTO services (name, description, duration, price, color, category) VALUES (?, ?, ?, ?, ?, ?)",
    [body.name, body.description || "", body.duration || 60, body.price || 0, body.color || "#6b7280", body.category || ""],
  );
  const service = await get<ServiceRow>("SELECT * FROM services WHERE id = ?", [result.lastInsertRowid]);
  if (!service) return c.json({ error: "Not found" }, 404);
  return c.json({ service }, 201);
});

const updateService = createRoute({
  method: "put",
  path: "/api/services/{id}",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({
      name: z.string().optional(),
      description: z.string().optional(),
      duration: z.number().int().optional(),
      price: z.number().optional(),
      color: z.string().optional(),
      category: z.string().optional(),
      active: z.number().int().optional(),
    }) } } },
  },
  responses: { 200: { description: "Updated", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(updateService, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, val] of Object.entries(body)) {
    if (val !== undefined) { sets.push(`${key} = ?`); params.push(val); }
  }
  if (sets.length > 0) {
    await run(`UPDATE services SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }
  return c.json({ ok: true }, 200);
});

const deleteService = createRoute({
  method: "delete",
  path: "/api/services/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteService, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM services WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});

// ── Blocked Slots ─────────────────────────────────────────────────

const createBlockedSlot = createRoute({
  method: "post",
  path: "/api/blocked-slots",
  request: {
    body: { content: { "application/json": { schema: z.object({
      staff_id: z.number().int(),
      blocked_date: z.string(),
      start_time: z.string(),
      end_time: z.string(),
      reason: z.string().optional(),
    }) } } },
  },
  responses: { 201: { description: "Created", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(createBlockedSlot, async (c) => {
  const body = c.req.valid("json");
  await run(
    "INSERT INTO blocked_slots (staff_id, blocked_date, start_time, end_time, reason) VALUES (?, ?, ?, ?, ?)",
    [body.staff_id, body.blocked_date, body.start_time, body.end_time, body.reason || ""],
  );
  return c.json({ ok: true }, 201);
});

const deleteBlockedSlot = createRoute({
  method: "delete",
  path: "/api/blocked-slots/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteBlockedSlot, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM blocked_slots WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});


const listProducts = createRoute({
  method: "get",
  path: "/api/products",
  request: {
    query: z.object({
      page: z.string().optional(),
      limit: z.string().optional(),
      search: z.string().optional(),
      category: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Paginated product list",
      content: { "application/json": { schema: z.object({ products: z.array(ProductSchema), total: z.number().int() }) } },
    },
  },
});

app.openapi(listProducts, async (c) => {
  const q = c.req.valid("query");
  const page = parseInt(q.page || "1", 10);
  const limit = parseInt(q.limit || "50", 10);
  const offset = (page - 1) * limit;

  let where = "WHERE 1=1";
  const params: unknown[] = [];
  if (q.search) {
    where += " AND (p.name LIKE ? OR p.brand LIKE ? OR p.sku LIKE ?)";
    const s = `%${q.search}%`;
    params.push(s, s, s);
  }
  if (q.category) { where += " AND p.category = ?"; params.push(q.category); }

  const total = await get<{ count: number }>(`SELECT COUNT(*) as count FROM products p ${where}`, params);
  const products = await query<ProductRow>(
    `SELECT * FROM products p ${where} ORDER BY p.name ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return c.json({ products, total: total?.count || 0 }, 200);
});

const createProduct = createRoute({
  method: "post",
  path: "/api/products",
  request: {
    body: { content: { "application/json": { schema: z.object({
      name: z.string(),
      brand: z.string().optional(),
      category: z.string().optional(),
      sku: z.string().optional(),
      price: z.number().optional(),
      cost: z.number().optional(),
      stock: z.number().int().optional(),
      low_stock_alert: z.number().int().optional(),
    }) } } },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: z.object({ product: ProductSchema }) } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

app.openapi(createProduct, async (c) => {
  const body = c.req.valid("json");
  const result = await run(
    "INSERT INTO products (name, brand, category, sku, price, cost, stock, low_stock_alert) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [body.name, body.brand || "", body.category || "", body.sku || "",
    body.price || 0, body.cost || 0, body.stock || 0, body.low_stock_alert || 5],
  );
  const product = await get<ProductRow>("SELECT * FROM products WHERE id = ?", [result.lastInsertRowid]);
  if (!product) return c.json({ error: "Not found" }, 404);
  return c.json({ product }, 201);
});

const updateProduct = createRoute({
  method: "put",
  path: "/api/products/{id}",
  request: {
    params: IdParam,
    body: { content: { "application/json": { schema: z.object({
      name: z.string().optional(),
      brand: z.string().optional(),
      category: z.string().optional(),
      sku: z.string().optional(),
      price: z.number().optional(),
      cost: z.number().optional(),
      stock: z.number().int().optional(),
      low_stock_alert: z.number().int().optional(),
    }) } } },
  },
  responses: { 200: { description: "Updated", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(updateProduct, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, val] of Object.entries(body)) {
    if (val !== undefined) { sets.push(`${key} = ?`); params.push(val); }
  }
  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");
    await run(`UPDATE products SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
  }
  return c.json({ ok: true }, 200);
});

const deleteProduct = createRoute({
  method: "delete",
  path: "/api/products/{id}",
  request: { params: IdParam },
  responses: { 200: { description: "Deleted", content: { "application/json": { schema: OkSchema } } } },
});

app.openapi(deleteProduct, async (c) => {
  const { id } = c.req.valid("param");
  await run("DELETE FROM products WHERE id = ?", [id]);
  return c.json({ ok: true }, 200);
});

const BedSchema = z.object({
  id: z.number().int(),
  room_id: z.number().int(),
  location_id: z.number().int(),
  location_name: z.string(),
  room_name: z.string(),
  name: z.string(),
  status: z.string(),
  lamp_hours: z.number(),
  last_service: z.string().nullable().optional(),
  created_at: z.string(),
}).openapi("Bed");

type BedRow = z.infer<typeof BedSchema>;

const listBeds = createRoute({
  method: "get",
  path: "/api/solarium/beds",
  responses: {
    200: {
      description: "All solarium beds",
      content: {
        "application/json": {
          schema: z.object({
            beds: z.array(BedSchema),
          }),
        },
      },
    },
  },
});

app.openapi(listBeds, async (c) => {
  await cleanupExpiredSolariumSessions(c.env);

  const beds = await query<BedRow>(
    `SELECT
       b.*,
       r.name AS room_name,
       r.location_id,
       l.name AS location_name
     FROM beds b
     JOIN rooms r ON r.id = b.room_id
     JOIN locations l ON l.id = r.location_id
     ORDER BY l.id ASC, b.id ASC`,
  );

  return c.json({ beds }, 200);
});

// Public pricing so the booking UI shows the server's price, not a
// hardcoded client constant.
const getSolariumPrices = createRoute({
  method: "get",
  path: "/api/solarium/prices",
  responses: {
    200: {
      description: "Solarium prices per location",
      content: {
        "application/json": {
          schema: z.object({
            prices: z.array(
              z.object({
                location_id: z.number().int().nullable(),
                price_per_minute: z.number().int(),
              }),
            ),
            currency: z.string(),
          }),
        },
      },
    },
  },
});

app.openapi(getSolariumPrices, async (c) => {
  const prices = await query<{
    location_id: number | null;
    price_per_minute: number;
  }>(
    `SELECT location_id, price_per_minute
     FROM solarium_prices
     WHERE active = 1
     ORDER BY location_id ASC`,
  );

  return c.json({ prices, currency: "sek" }, 200);
});

const getBed = createRoute({
  method: "get",
  path: "/api/solarium/beds/{id}",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Solarium bed",
      content: {
        "application/json": {
          schema: z.object({
            bed: BedSchema,
          }),
        },
      },
    },
    404: {
      description: "Bed not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(getBed, async (c) => {
  const { id } = c.req.valid("param");

  const bed = await get<BedRow>(
    `SELECT
       b.*,
       r.name AS room_name,
       r.location_id,
       l.name AS location_name
     FROM beds b
     JOIN rooms r ON r.id = b.room_id
     JOIN locations l ON l.id = r.location_id
     WHERE b.id = ?`,
    [id],
  );

  if (!bed) {
    return c.json({ error: "Bed not found" }, 404);
  }

  return c.json({ bed }, 200);
});

const updateBed = createRoute({
  method: "put",
  path: "/api/solarium/beds/{id}",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            name: z.string().optional(),
            status: z.string().optional(),
            lamp_hours: z.number().optional(),
            last_service: z.string().nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Bed updated",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
  },
});

app.openapi(updateBed, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");

  const sets: string[] = [];
  const params: unknown[] = [];

  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined) {
      sets.push(`${key} = ?`);
      params.push(value);
    }
  }

  if (sets.length > 0) {
    await run(
      `UPDATE beds SET ${sets.join(", ")} WHERE id = ?`,
      [...params, id],
    );
  }

  return c.json({ ok: true }, 200);
});

const updateBedStatus = createRoute({
  method: "put",
  path: "/api/solarium/beds/{id}/status",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            status: z.string(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Bed status updated",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
  },
});

app.openapi(updateBedStatus, async (c) => {
  const { id } = c.req.valid("param");
  const { status } = c.req.valid("json");

  if (status === "available") {
    await run(
      `UPDATE beds
       SET status = 'available',
           machine_state = 'idle',
           occupancy = 0,
           fault = '',
           last_seen = datetime('now')
       WHERE id = ?`,
      [id],
    );
  } else if (status === "in_use") {
    await run(
      `UPDATE beds
       SET status = 'in_use',
           machine_state = 'running',
           occupancy = 1,
           last_seen = datetime('now')
       WHERE id = ?`,
      [id],
    );
  } else if (status === "maintenance") {
    await run(
      `UPDATE beds
       SET status = 'maintenance',
           machine_state = 'idle',
           occupancy = 0,
           fault = '',
           last_seen = datetime('now')
       WHERE id = ?`,
      [id],
    );
  } else {
    await run(
      "UPDATE beds SET status = ? WHERE id = ?",
      [status, id],
    );
  }

  return c.json({ ok: true }, 200);
});

// ── Smart Gates


const SmartGateSchema = z.object({
  id: z.number().int(),
  bed_id: z.number().int(),
  door_status: z.string(),
  lock_status: z.string(),
  last_opened_at: z.string().nullable(),
  last_closed_at: z.string().nullable(),
  updated_at: z.string(),
  created_at: z.string(),
  bed_name: z.string().optional(),
}).openapi("SmartGate");

type SmartGateRow = z.infer<typeof SmartGateSchema>;

// Get all smart gates
const listSmartGates = createRoute({
  method: "get",
  path: "/api/solarium/gates",
  responses: {
    200: {
      description: "All smart gates",
      content: {
        "application/json": {
          schema: z.object({
            gates: z.array(SmartGateSchema),
          }),
        },
      },
    },
  },
});

app.openapi(listSmartGates, async (c) => {
  const gates = await query<SmartGateRow>(
    `SELECT
      sg.*,
      b.name as bed_name
     FROM smart_gates sg
     LEFT JOIN beds b ON b.id = sg.bed_id
     ORDER BY sg.bed_id ASC`,
  );

  return c.json({ gates }, 200);
});

// Get gate for a specific bed
const getSmartGate = createRoute({
  method: "get",
  path: "/api/solarium/beds/{id}/gate",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Smart gate",
      content: {
        "application/json": {
          schema: z.object({
            gate: SmartGateSchema,
          }),
        },
      },
    },
    404: {
      description: "Gate not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(getSmartGate, async (c) => {
  const { id } = c.req.valid("param");

  const gate = await get<SmartGateRow>(
    `SELECT *
     FROM smart_gates
     WHERE bed_id = ?`,
    [id],
  );

  if (!gate) {
    return c.json(
      { error: "Smart gate not found" },
      404,
    );
  }

  return c.json({ gate }, 200);
});

// Update gate state
const updateSmartGate = createRoute({
  method: "put",
  path: "/api/solarium/beds/{id}/gate",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            door_status: z.string().optional(),
            lock_status: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Smart gate updated",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
  },
});

app.openapi(updateSmartGate, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.door_status !== undefined) {
    sets.push("door_status = ?");
    params.push(body.door_status);
  }

  if (body.lock_status !== undefined) {
    sets.push("lock_status = ?");
    params.push(body.lock_status);
  }

  if (body.door_status === "open") {
    sets.push("last_opened_at = datetime('now')");
  }

  if (body.door_status === "closed") {
    sets.push("last_closed_at = datetime('now')");
  }

  if (sets.length > 0) {
    sets.push("updated_at = datetime('now')");

    await run(
      `UPDATE smart_gates
       SET ${sets.join(", ")}
       WHERE bed_id = ?`,
      [...params, id],
    );
  }

  return c.json({ ok: true }, 200);
});

// Lock / unlock gate
const updateSmartGateLock = createRoute({
  method: "put",
  path: "/api/solarium/beds/{id}/gate/lock",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            lock_status: z.string(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Gate lock updated",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
  },
});

app.openapi(updateSmartGateLock, async (c) => {
  const { id } = c.req.valid("param");
  const { lock_status } = c.req.valid("json");

  await run(
    `UPDATE smart_gates
     SET lock_status = ?,
         updated_at = datetime('now')
     WHERE bed_id = ?`,
    [lock_status, id],
  );

  return c.json({ ok: true }, 200);
});

// ── Solarium Sessions ─────────────────────────────────────────────

const SessionSchema = z.object({
  id: z.number().int(),
  client_id: z.number().int(),
  bed_id: z.number().int(),
  appointment_id: z.number().int().nullable(),
  duration: z.number().int(),
  status: z.string(),
  started_at: z.string(),
  finished_at: z.string(),
  payment_status: z.string(),
  payment_provider: z.string(),
  payment_id: z.string(),
  remaining_seconds: z.number().int(),
  created_at: z.string(),
  client_name: z.string().optional(),
  bed_name: z.string().optional(),
  location_name: z.string().optional(),
}).openapi("SolariumSession");

type SessionRow = z.infer<typeof SessionSchema>;

// List sessions
const listSessions = createRoute({
  method: "get",
  path: "/api/solarium/sessions",
  request: {
    query: z.object({
      status: z.string().optional(),
      bed_id: z.string().optional(),
      client_id: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Solarium sessions",
      content: {
        "application/json": {
          schema: z.object({
            sessions: z.array(SessionSchema),
          }),
        },
      },
    },
  },
});

app.openapi(listSessions, async (c) => {
  await cleanupExpiredSolariumSessions(c.env);

  const q = c.req.valid("query");

  let where = "WHERE 1=1";
  const params: unknown[] = [];

  if (q.status) {
    where += " AND s.status = ?";
    params.push(q.status);
  }

  if (q.bed_id) {
    where += " AND s.bed_id = ?";
    params.push(q.bed_id);
  }

  if (q.client_id) {
    where += " AND s.client_id = ?";
    params.push(q.client_id);
  }

  const sessions = await query<SessionRow>(
    `SELECT
       s.*,
       c.name as client_name,
       b.name as bed_name,
       l.name as location_name
     FROM sessions s
     LEFT JOIN clients c ON c.id = s.client_id
     LEFT JOIN beds b ON b.id = s.bed_id
     LEFT JOIN rooms r ON r.id = b.room_id
     LEFT JOIN locations l ON l.id = r.location_id
     ${where}
     ORDER BY s.created_at DESC`,
    params,
  );

  return c.json({ sessions }, 200);
});

// Get single session
const getSession = createRoute({
  method: "get",
  path: "/api/solarium/sessions/{id}",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Solarium session",
      content: {
        "application/json": {
          schema: z.object({
            session: SessionSchema,
          }),
        },
      },
    },
    401: {
      description: "Unauthorized — admin cookie or valid X-Session-Token required",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: "Session not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(getSession, async (c) => {
  await cleanupExpiredSolariumSessions(c.env);

  const { id } = c.req.valid("param");
  const sessionId = Number(id);

  if (!(await isAuthorizedForSession(c, sessionId))) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await get<SessionRow>(
    `SELECT
       s.*,
       c.name as client_name,
       b.name as bed_name
     FROM sessions s
     LEFT JOIN clients c ON c.id = s.client_id
     LEFT JOIN beds b ON b.id = s.bed_id
     WHERE s.id = ?`,
    [sessionId],
  );

  if (!session) {
    return c.json(
      { error: "Session not found" },
      404,
    );
  }

  return c.json({ session }, 200);
});

// Cancel session
const cancelSession = createRoute({
  method: "put",
  path: "/api/solarium/sessions/{id}/cancel",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Session cancelled",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
    401: {
      description: "Unauthorized — admin cookie or valid X-Session-Token required",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: "Session not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: "Session cannot be cancelled",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(cancelSession, async (c) => {
  const { id } = c.req.valid("param");
  const sessionId = Number(id);

  if (!(await isAuthorizedForSession(c, sessionId))) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await get<{
    id: number;
    bed_id: number;
    status: string;
    payment_id: string;
  }>(
    `SELECT id, bed_id, status, payment_id
     FROM sessions
     WHERE id = ?`,
    [sessionId],
  );

  if (!session) {
    return c.json(
      { error: "Session not found" },
      404,
    );
  }

  // Active sessions must be finished, not cancelled — cancelling one
  // mid-tan would release the bed while the customer is still inside.
  if (session.status === "active") {
    return c.json(
      { error: "Active sessions must be finished, not cancelled" },
      409,
    );
  }

  if (session.status === "finished" || session.status === "cancelled") {
    return c.json({ ok: true }, 200);
  }

  const cancelled = await cancelSolariumSessionInternal(session, c.env);
  if (!cancelled) {
    return c.json(
      { error: "Session could not be cancelled" },
      409,
    );
  }

  return c.json({ ok: true }, 200);
});

const createSolariumSession = createRoute({
  method: "post",
  path: "/api/solarium/sessions",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            client_id: z.number().int(),
            bed_id: z.number().int(),
            location_id: z.number().int().optional(),
            appointment_id: z.number().int().nullable().optional(),
            duration: z.number().int().min(1).max(60).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Solarium session created and waiting for customer",
      content: {
        "application/json": {
          schema: z.object({
            session: z.any(),
          }),
        },
      },
    },
    400: {
      description: "Invalid request",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: "Bed unavailable or session already active",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(createSolariumSession, async (c) => {
  const body = c.req.valid("json");

  // Check bed.
  const bed = await get<{
  id: number;
  status: string;
  location_id: number;
  location_name: string;
}>(
  `SELECT
     b.id,
     b.status,
     r.location_id,
     l.name AS location_name
   FROM beds b
   JOIN rooms r ON r.id = b.room_id
   JOIN locations l ON l.id = r.location_id
   WHERE b.id = ?`,
  [body.bed_id],
);

if (!bed) {
    return c.json({ error: "Bed not found" }, 400);
  }

  if (
  body.location_id !== undefined &&
  body.location_id !== bed.location_id
) {
  return c.json(
    {
      error: `Bed does not belong to the selected location (${bed.location_name})`,
    },
    400,
  );
}

if (bed.status !== "available") {
    return c.json(
      { error: `Bed is not available (${bed.status})` },
      409,
    );
  }

  // Check client.
  const client = await get<{
    id: number;
    name: string;
  }>(
    "SELECT id, name FROM clients WHERE id = ?",
    [body.client_id],
  );

  if (!client) {
    return c.json({ error: "Client not found" }, 400);
  }

  let appointmentId = body.appointment_id ?? null;
  let duration = body.duration || 10;

  // Validate appointment if supplied.
  if (appointmentId !== null) {
    const appointment = await get<{
      id: number;
      client_id: number;
      status: string;
    }>(
      `SELECT
        id,
        client_id,
        status
       FROM appointments
       WHERE id = ?`,
      [appointmentId],
    );

    if (!appointment) {
      return c.json(
        { error: "Appointment not found" },
        400,
      );
    }

    if (appointment.client_id !== body.client_id) {
      return c.json(
        { error: "Appointment does not belong to this client" },
        400,
      );
    }

    if (
      appointment.status === "cancelled" ||
      appointment.status === "completed"
    ) {
      return c.json(
        { error: "Appointment cannot start a session" },
        400,
      );
    }

    // If no duration was explicitly supplied, use the
    // total duration of the services in the appointment.
    if (!body.duration) {
      const appointmentService = await get<{
        duration: number;
      }>(
        `SELECT COALESCE(SUM(duration), 0) as duration
         FROM appointment_services
         WHERE appointment_id = ?`,
        [appointmentId],
      );

      if (appointmentService?.duration) {
        duration = appointmentService.duration;
      }
    }

    // Prevent duplicate session for this appointment.
    const existingSession = await get<{
      id: number;
    }>(
      `SELECT id
       FROM sessions
       WHERE appointment_id = ?
       AND status IN ('waiting', 'active')
       LIMIT 1`,
      [appointmentId],
    );

    if (existingSession) {
      return c.json(
        {
          error: "This appointment already has an active session",
        },
        409,
      );
    }
  }

  // Prevent another waiting/active session on this bed.
  const existingBedSession = await get<{
    id: number;
  }>(
    `SELECT id
     FROM sessions
     WHERE bed_id = ?
     AND status IN ('waiting', 'active')
     LIMIT 1`,
    [body.bed_id],
  );

  if (existingBedSession) {
    return c.json(
      { error: "This bed already has a waiting or active session" },
      409,
    );
  }

  // Verify that the Smart Gate exists.
  const gate = await get<{
    id: number;
    lock_status: string;
  }>(
    `SELECT id, lock_status
     FROM smart_gates
     WHERE bed_id = ?`,
    [body.bed_id],
  );

  if (!gate) {
    return c.json(
      { error: "Smart Gate not configured for this bed" },
      409,
    );
  }

  // Create the session in WAITING state.
  // The customer's time does NOT start yet.
  const remainingSeconds = duration * 60;

  // Capability token: random hex, stored hashed. Returned once to the
  // caller so the legitimate customer can poll/finish the session.
  const sessionToken = generateToken();
  const sessionTokenHash = await hashToken(sessionToken);

  let sessionId: number;
  try {
    const result = await run(
      `INSERT INTO sessions (
        client_id,
        bed_id,
        appointment_id,
        duration,
        remaining_seconds,
        status,
        started_at,
        session_token_hash
      )
      VALUES (?, ?, ?, ?, ?, 'waiting', '', ?)`,
      [
        body.client_id,
        body.bed_id,
        appointmentId,
        duration,
        remainingSeconds,
        sessionTokenHash,
      ],
    );
    sessionId = result.lastInsertRowid;
  } catch (error) {
    // The partial unique index on sessions(bed_id) for live statuses
    // is the race-safe backstop: a concurrent booking that slipped
    // past the check above fails here.
    if (String(error).includes("UNIQUE")) {
      return c.json(
        { error: "This bed already has a waiting or active session" },
        409,
      );
    }
    throw error;
  }

  // Mark bed as reserved/waiting, but NOT yet in use.
  await run(
    `UPDATE beds
     SET status = 'reserved',
         machine_state = 'waiting',
         occupancy = 0,
         fault = ''
     WHERE id = ?`,
    [body.bed_id],
  );

  // Unlock the Smart Gate so the customer can enter.
  await run(
    `UPDATE smart_gates
     SET lock_status = 'unlocked',
         updated_at = datetime('now')
     WHERE bed_id = ?`,
    [body.bed_id],
  );

  // Send MQTT unlock command to the physical entrance door of the
  // bed's location.
  const gateTopic = await getEntranceDoorForBed(body.bed_id);
  if (gateTopic?.mqtt_topic) {
    await publishDoorCommandSafe(
      gateTopic.mqtt_topic,
      "unlock",
      `session ${sessionId}`,
    );
  }

  // Appointment is confirmed/reserved, but the tanning
  // session itself has NOT started yet.
  if (appointmentId !== null) {
    await run(
      `UPDATE appointments
       SET status = 'confirmed',
           updated_at = datetime('now')
       WHERE id = ?`,
      [appointmentId],
    );
  }

  const session = await getSessionWithJoins(sessionId);

  return c.json({ session, session_token: sessionToken }, 201);
});

// ── Activate session when occupancy is detected ────────────────

const activateSolariumSession = createRoute({
  method: "put",
  path: "/api/solarium/sessions/{id}/activate",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Solarium session activated",
      content: {
        "application/json": {
          schema: z.object({
            session: z.any(),
          }),
        },
      },
    },
    401: {
      description: "Unauthorized — admin cookie or valid X-Session-Token required",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: "Session not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: "Session cannot be activated",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(activateSolariumSession, async (c) => {
  const { id } = c.req.valid("param");
  const sessionId = Number(id);

  if (!(await isAuthorizedForSession(c, sessionId))) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await get<{
    id: number;
    bed_id: number;
    status: string;
    duration: number;
    remaining_seconds: number;
  }>(
    `SELECT
      id,
      bed_id,
      status,
      duration,
      remaining_seconds
     FROM sessions
     WHERE id = ?`,
    [sessionId],
  );

  if (!session) {
    return c.json(
      { error: "Session not found" },
      404,
    );
  }

  if (session.status === "active") {
    const existing = await get<Record<string, unknown>>(
      `SELECT
        s.*,
        c.name as client_name,
        b.name as bed_name
       FROM sessions s
       LEFT JOIN clients c ON c.id = s.client_id
       LEFT JOIN beds b ON b.id = s.bed_id
       WHERE s.id = ?`,
      [id],
    );

    return c.json({ session: existing }, 200);
  }

  if (session.status !== "waiting") {
    return c.json(
      {
        error: `Session cannot be activated from status: ${session.status}`,
      },
      409,
    );
  }

  // The customer is now inside. This is the exact point where their
  // purchased minutes begin. The claim is status-guarded so a racing
  // occupancy event cannot double-activate.
  const claimed = await activateWaitingSession(session.id);
  if (!claimed) {
    return c.json(
      { error: "Session could not be activated" },
      409,
    );
  }

  await run(
    `UPDATE beds
     SET status = 'in_use',
         machine_state = 'running',
         occupancy = 1,
         last_seen = datetime('now')
     WHERE id = ?`,
    [session.bed_id],
  );

  // The physical machine controller should start the tanning
  // equipment after this activation event.
  const machineTopic = await getMachineTopicForBed(session.bed_id);
  if (machineTopic) {
    await publishMachineCommandSafe(
      machineTopic,
      "start",
      `session ${session.id}`,
    );
  }

  console.log(
    `[SOLARIUM] Session ${id} activated on bed ${session.bed_id}`,
  );

  const activatedSession = await getSessionWithJoins(session.id);

  return c.json(
    { session: activatedSession },
    200,
  );
});


// ── Occupancy sensor input ─────────────────────────────────────

const updateSolariumOccupancy = createRoute({
  method: "post",
  path: "/api/solarium/beds/{id}/occupancy",
  request: {
    params: IdParam,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            occupied: z.boolean(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Occupancy updated",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
    404: {
      description: "Bed not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(updateSolariumOccupancy, async (c) => {
  const { id } = c.req.valid("param");
  const { occupied } = c.req.valid("json");

  const bed = await get<{
    id: number;
    status: string;
  }>(
    `SELECT id, status
     FROM beds
     WHERE id = ?`,
    [id],
  );

  if (!bed) {
    return c.json(
      { error: "Bed not found" },
      404,
    );
  }

  await run(
    `UPDATE beds
     SET occupancy = ?,
         last_seen = datetime('now')
     WHERE id = ?`,
    [occupied ? 1 : 0, id],
  );

  if (occupied && bed.status === "reserved") {
    const waitingSession = await get<{ id: number }>(
      `SELECT id
       FROM sessions
       WHERE bed_id = ?
         AND status = 'waiting'
       ORDER BY id DESC
       LIMIT 1`,
      [id],
    );

    if (waitingSession) {
      const claimed = await activateWaitingSession(waitingSession.id);

      if (claimed) {
        await run(
          `UPDATE beds
           SET status = 'in_use',
               machine_state = 'running',
               occupancy = 1,
               last_seen = datetime('now')
           WHERE id = ?`,
          [id],
        );

        const machineTopic = await getMachineTopicForBed(Number(id));
        if (machineTopic) {
          await publishMachineCommandSafe(
            machineTopic,
            "start",
            `session ${waitingSession.id}`,
          );
        }

        console.log(
          `[SOLARIUM] Occupancy detected — Session ${waitingSession.id} activated on bed ${id}`,
        );
      }
    }
  }

  return c.json({ ok: true }, 200);
});

const finishSolariumSession = createRoute({
  method: "put",
  path: "/api/solarium/sessions/{id}/finish",
  request: {
    params: IdParam,
  },
  responses: {
    200: {
      description: "Session finished",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.boolean(),
            duration: z.number().int(),
            minutes: z.number().int(),
            total_price: z.number(),
            currency: z.string(),
          }),
        },
      },
    },
    400: {
      description: "Cannot finish session",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    401: {
      description: "Unauthorized — admin cookie or valid X-Session-Token required",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: "Session not found",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: "Smart Gate not configured",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(finishSolariumSession, async (c) => {
  const { id } = c.req.valid("param");
  const sessionId = Number(id);

  if (!(await isAuthorizedForSession(c, sessionId))) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await get<{
    id: number;
    bed_id: number;
    appointment_id: number | null;
    status: string;
    duration: number;
  }>(
    `SELECT
       id,
       bed_id,
       appointment_id,
       status,
       duration
     FROM sessions
     WHERE id = ?`,
    [sessionId],
  );

  if (!session) {
    return c.json(
      { error: "Session not found" },
      404,
    );
  }

  // Server-authoritative total for the receipt screen.
  const location = await get<{ location_id: number }>(
    `SELECT r.location_id
     FROM beds b
     JOIN rooms r ON r.id = b.room_id
     WHERE b.id = ?`,
    [session.bed_id],
  );
  const priceRow = await get<{ price_per_minute: number }>(
    `SELECT price_per_minute
     FROM solarium_prices
     WHERE active = 1
       AND (location_id = ? OR location_id IS NULL)
     ORDER BY CASE WHEN location_id IS NULL THEN 1 ELSE 0 END
     LIMIT 1`,
    [location?.location_id ?? 0],
  );
  const pricePerMinute = priceRow?.price_per_minute ?? 600;
  const totalPrice = session.duration * pricePerMinute / 100;

  // Finishing an already-finished session is safe/idempotent.
  if (
    session.status === "finished" ||
    session.status === "completed"
  ) {
    return c.json(
      {
        ok: true,
        duration: session.duration,
        minutes: session.duration,
        total_price: totalPrice,
        currency: "sek",
      },
      200,
    );
  }

  if (session.status !== "active") {
    return c.json(
      {
        error: `Session cannot be finished from status: ${session.status}`,
      },
      400,
    );
  }

  // Verify Smart Gate exists before completing the session.
  const gate = await get<{
    id: number;
    lock_status: string;
  }>(
    `SELECT id, lock_status
     FROM smart_gates
     WHERE bed_id = ?`,
    [session.bed_id],
  );

  if (!gate) {
    return c.json(
      { error: "Smart Gate not configured for this bed" },
      409,
    );
  }

  await finishSolariumSessionInternal({
    id: session.id,
    bed_id: session.bed_id,
    appointment_id: session.appointment_id,
  });

  return c.json(
    {
      ok: true,
      duration: session.duration,
      minutes: session.duration,
      total_price: totalPrice,
      currency: "sek",
    },
    200,
  );
});



// ── Stripe payments ──────────────────────────────────────────────

// Shared transition for a successful payment (used by both the
// payment_intent.succeeded and checkout.session.completed webhooks).
// Guarded so duplicate webhooks cannot double-transition.
async function markSessionPaid(
  sessionId: number,
  paymentId: string,
): Promise<void> {
  const session = await get<{
    id: number;
    bed_id: number;
    status: string;
  }>(
    `SELECT id, bed_id, status
     FROM sessions
     WHERE id = ?`,
    [sessionId],
  );

  if (!session || session.status !== "payment_pending") {
    return;
  }

  const claimed = await run(
    `UPDATE sessions
     SET status = 'waiting',
         payment_status = 'paid',
         payment_provider = 'stripe',
         payment_id = ?,
         started_at = '',
         remaining_seconds = duration * 60
     WHERE id = ?
       AND status = 'payment_pending'`,
    [paymentId, session.id],
  );

  if (claimed.changes === 0) {
    return;
  }

  await run(
    `UPDATE beds
     SET status = 'reserved',
         machine_state = 'waiting',
         occupancy = 0,
         last_seen = datetime('now')
     WHERE id = ?`,
    [session.bed_id],
  );

  // Unlock the bed's smart gate so the paid customer can enter
  // (matches the non-payment flow).
  await run(
    `UPDATE smart_gates
     SET lock_status = 'unlocked',
         updated_at = datetime('now')
     WHERE bed_id = ?`,
    [session.bed_id],
  );

  const gateTopic = await getEntranceDoorForBed(session.bed_id);
  if (gateTopic?.mqtt_topic) {
    await publishDoorCommandSafe(
      gateTopic.mqtt_topic,
      "unlock",
      `paid session ${session.id}`,
    );
  }
}

const createSolariumPayment = createRoute({
  method: "post",
  path: "/api/payments/create",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            client_id: z.number().int(),
            bed_id: z.number().int(),
            location_id: z.number().int(),
            duration: z.number().int().min(1).max(60),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Stripe Checkout session created",
      content: {
        "application/json": {
          schema: z.object({
            session_id: z.number().int(),
            checkout_url: z.string(),
            amount: z.number().int(),
            currency: z.string(),
            price_per_minute: z.number().int(),
          }),
        },
      },
    },
    400: {
      description: "Invalid payment request",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: "Bed unavailable",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    429: {
      description: "Too many requests",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
    500: {
      description: "Payment provider error",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(createSolariumPayment, async (c) => {
  const body = c.req.valid("json");

  // Anti-abuse: cap Stripe Checkout creations per IP. Each call costs
  // us a Stripe API hit and creates a session row; a misbehaving
  // client could otherwise drive up costs and pollute the DB.
  const rl = await rateLimit({
    action: "payments_create_ip",
    identifier: clientIp(c.req),
    max: 30,
    windowSeconds: 600,
    db: c.env.DB,
  });
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfterSeconds));
    return c.json({ error: "Too many requests. Try again later." }, 429);
  }

  if (!c.env.STRIPE_SECRET_KEY) {
    return c.json(
      { error: "Stripe is not configured." },
      500,
    );
  }

  const bed = await get<{
    id: number;
    status: string;
    location_id: number;
    location_name: string;
  }>(
    `SELECT
       b.id,
       b.status,
       r.location_id,
       l.name AS location_name
     FROM beds b
     JOIN rooms r ON r.id = b.room_id
     JOIN locations l ON l.id = r.location_id
     WHERE b.id = ?`,
    [body.bed_id],
  );

  if (!bed) {
    return c.json(
      { error: "Bed not found" },
      400,
    );
  }

  if (bed.location_id !== body.location_id) {
    return c.json(
      {
        error: `Bed does not belong to ${bed.location_name}.`,
      },
      400,
    );
  }

  if (bed.status !== "available") {
    return c.json(
      {
        error: `Bed is not available (${bed.status}).`,
      },
      409,
    );
  }

  const client = await get<{
    id: number;
    name: string;
  }>(
    `SELECT id, name
     FROM clients
     WHERE id = ?`,
    [body.client_id],
  );

  if (!client) {
    return c.json(
      { error: "Client not found" },
      400,
    );
  }

  // Server-authoritative price: look up the per-minute rate for this
  // location (falls back to the global default row).
  const priceRow = await get<{ price_per_minute: number }>(
    `SELECT price_per_minute
     FROM solarium_prices
     WHERE active = 1
       AND (location_id = ? OR location_id IS NULL)
     ORDER BY CASE WHEN location_id IS NULL THEN 1 ELSE 0 END
     LIMIT 1`,
    [body.location_id],
  );
  const pricePerMinute = priceRow?.price_per_minute ?? 600;
  const amount = body.duration * pricePerMinute;

  // Capability token, same scheme as the admin session-creation flow.
  const sessionToken = generateToken();
  const sessionTokenHash = await hashToken(sessionToken);

  let sessionId: number;
  try {
    const result = await run(
      `INSERT INTO sessions (
         client_id,
         bed_id,
         appointment_id,
         duration,
         remaining_seconds,
         status,
         started_at,
         payment_status,
         payment_provider,
         payment_id,
         session_token_hash
       )
       VALUES (?, ?, NULL, ?, ?, 'payment_pending', '', 'pending', 'stripe', '', ?)`,
      [
        body.client_id,
        body.bed_id,
        body.duration,
        body.duration * 60,
        sessionTokenHash,
      ],
    );
    sessionId = Number(result.lastInsertRowid);
  } catch (error) {
    // The partial unique index on sessions(bed_id) for live statuses
    // prevents two concurrent payments from reserving the same bed.
    if (String(error).includes("UNIQUE")) {
      return c.json(
        { error: "Bed is no longer available." },
        409,
      );
    }
    throw error;
  }

  await run(
    `UPDATE beds
     SET status = 'reserved',
         machine_state = 'waiting',
         occupancy = 0,
         fault = '',
         last_seen = datetime('now')
     WHERE id = ?`,
    [body.bed_id],
  );

  try {
    const stripe = getStripeClient(
      c.env.STRIPE_SECRET_KEY,
    );

    const origin = new URL(c.req.url).origin;

    // Hosted Stripe Checkout: the customer pays on Stripe's page
    // and is redirected back to the booking flow. No client-side
    // Stripe SDK needed.
    const checkout = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        customer_email: undefined,
        line_items: [
          {
            price_data: {
              currency: "sek",
              unit_amount: pricePerMinute,
              product_data: {
                name: `Solarium ${body.duration} min — ${bed.location_name}`,
                description: `${client.name}, bed ${body.bed_id}`,
              },
            },
            quantity: body.duration,
          },
        ],
        metadata: {
          session_id: String(sessionId),
          client_id: String(body.client_id),
          bed_id: String(body.bed_id),
          location_id: String(body.location_id),
          duration: String(body.duration),
        },
        success_url: `${origin}/book?paid=1&session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/book?cancelled=1`,
      },
      {
        idempotencyKey: `solarium-session-${sessionId}`,
      },
    );

    if (!checkout.url) {
      throw new Error(
        "Stripe did not return a checkout URL.",
      );
    }

    await run(
      `UPDATE sessions
       SET payment_id = ?
       WHERE id = ?`,
      [checkout.id, sessionId],
    );

    return c.json(
      {
        session_id: sessionId,
        checkout_url: checkout.url,
        amount,
        currency: "sek",
        price_per_minute: pricePerMinute,
        session_token: sessionToken,
      },
      201,
    );
  } catch (error) {
    console.error(
      "[STRIPE] Failed to create payment:",
      error,
    );

    await run(
      `UPDATE beds
       SET status = 'available',
           machine_state = 'idle',
           occupancy = 0,
           last_seen = datetime('now')
       WHERE id = ?`,
      [body.bed_id],
    );

    await run(
      `UPDATE sessions
       SET status = 'cancelled',
           payment_status = 'failed',
           finished_at = datetime('now'),
           remaining_seconds = 0
       WHERE id = ?`,
      [sessionId],
    );

    return c.json(
      {
        error: "Could not create Stripe payment.",
      },
      500,
    );
  }
});

// Polling endpoint for the booking flow after the Stripe redirect.
// The webhook is authoritative; this just reports the resulting state.
const getCheckoutStatus = createRoute({
  method: "get",
  path: "/api/payments/checkout/{checkoutId}",
  request: {
    params: z.object({
      checkoutId: z.string(),
    }),
  },
  responses: {
    200: {
      description: "Checkout status",
      content: {
        "application/json": {
          schema: z.object({
            status: z.string(),
            session_id: z.number().int().nullable(),
          }),
        },
      },
    },
    400: {
      description: "Stripe not configured",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

app.openapi(getCheckoutStatus, async (c) => {
  const { checkoutId } = c.req.valid("param");

  if (!c.env.STRIPE_SECRET_KEY) {
    return c.json(
      { error: "Stripe is not configured." },
      400,
    );
  }

  try {
    const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY);
    const checkout = await stripe.checkout.sessions.retrieve(checkoutId);

    const sessionId = Number(checkout.metadata?.session_id || 0);

    return c.json(
      {
        status: checkout.status || "unknown",
        session_id: sessionId > 0 ? sessionId : null,
      },
      200,
    );
  } catch (error) {
    console.error("[STRIPE] Failed to retrieve checkout:", error);
    return c.json(
      { status: "unknown", session_id: null },
      200,
    );
  }
});

const stripeWebhook = createRoute({
  method: "post",
  path: "/api/stripe/webhook",
  responses: {
    200: {
      description: "Webhook received",
      content: {
        "application/json": {
          schema: OkSchema,
        },
      },
    },
    400: {
      description: "Invalid webhook",
      content: {
        "application/json": {
          schema: ErrorSchema,
        },
      },
    },
  },
});

app.openapi(stripeWebhook, async (c) => {
  if (!c.env.STRIPE_SECRET_KEY) {
    return c.json(
      { error: "Stripe is not configured." },
      400,
    );
  }

  if (!c.env.STRIPE_WEBHOOK_SECRET) {
    return c.json(
      { error: "Stripe webhook is not configured." },
      400,
    );
  }

  const signature =
    c.req.header("Stripe-Signature");

  if (!signature) {
    return c.json(
      { error: "Missing Stripe-Signature header." },
      400,
    );
  }

  const rawBody = await c.req.text();

  try {
    const stripe = getStripeClient(
      c.env.STRIPE_SECRET_KEY,
    );

    const event =
      await stripe.webhooks.constructEventAsync(
        rawBody,
        signature,
        c.env.STRIPE_WEBHOOK_SECRET,
        undefined,
        getStripeCryptoProvider(),
      );

    if (event.type === "payment_intent.succeeded") {
      const paymentIntent = event.data.object;
      const sessionId = Number(
        paymentIntent.metadata?.session_id || 0,
      );
      if (sessionId > 0) {
        await markSessionPaid(sessionId, paymentIntent.id);
      }
    }

    if (event.type === "checkout.session.completed") {
      const checkout = event.data.object;
      const sessionId = Number(checkout.metadata?.session_id || 0);
      const paymentId =
        (typeof checkout.payment_intent === "string"
          ? checkout.payment_intent
          : checkout.id);
      if (sessionId > 0) {
        await markSessionPaid(sessionId, paymentId);
      }
    }

    if (
      event.type ===
        "payment_intent.payment_failed" ||
      event.type ===
        "payment_intent.canceled"
    ) {
      const paymentIntent =
        event.data.object;

      const sessionId = Number(
        paymentIntent.metadata?.session_id || 0,
      );

      if (sessionId > 0) {
        const session =
          await get<{
            id: number;
            bed_id: number;
          }>(
            `SELECT id, bed_id
             FROM sessions
             WHERE id = ?
               AND status = 'payment_pending'`,
            [sessionId],
          );

        if (session) {
          // Guarded claim so a racing success webhook cannot be
          // overwritten by a failed/canceled event.
          const claimed = await run(
            `UPDATE sessions
             SET status = 'cancelled',
                 payment_status = 'failed',
                 finished_at = datetime('now'),
                 remaining_seconds = 0
             WHERE id = ?
               AND status = 'payment_pending'`,
            [session.id],
          );

          if (claimed.changes > 0) {
            await releaseBed(session.bed_id);
          }
        }
      }
    }

    return c.json({ ok: true }, 200);
  } catch (error) {
    console.error(
      "[STRIPE] Webhook verification failed:",
      error,
    );

    return c.json(
      { error: "Invalid Stripe webhook." },
      400,
    );
  }
});

// Wrap the underlying fetch with security headers. We do this as a
// post-processing step instead of a middleware because every response
// — API JSON and asset HTML alike — needs the same hardening, and
// asset responses are served by the framework outside its middleware
// chain.
async function fetchWithSecurity(
  request: Request,
  env: Env["Bindings"],
  ctx: ExecutionContext,
): Promise<Response> {
  const response = await app.fetch(request, env, ctx);
  const contentType = response.headers.get("Content-Type");
  return applySecurityHeaders(response, contentType ?? undefined);
}

const worker = {
  fetch: fetchWithSecurity,

  async scheduled(_controller: ScheduledController, env: Env["Bindings"], _ctx: ExecutionContext) {
    initDB(env);
    await cleanupExpiredSolariumSessions(env);

  // Reconcile stale bed state.
  // A waiting session must never leave its bed marked in_use/running.
  await run(
    `UPDATE beds
     SET status = 'reserved',
         machine_state = 'waiting',
         occupancy = 0,
         last_seen = datetime('now')
     WHERE status = 'in_use'
       AND id IN (
         SELECT bed_id
         FROM sessions
         WHERE status = 'waiting'
       )
       AND id NOT IN (
         SELECT bed_id
         FROM sessions
         WHERE status = 'active'
       )`,
  );

  // Release beds that no longer have any live session. Covers both
  // in_use and reserved beds so a stuck reservation can never brick
  // a bed permanently.
  await run(
    `UPDATE beds
     SET status = 'available',
         machine_state = 'idle',
         occupancy = 0,
         fault = '',
         last_seen = datetime('now')
     WHERE status IN ('in_use', 'reserved')
       AND id NOT IN (
         SELECT bed_id
         FROM sessions
         WHERE status IN ('payment_pending', 'waiting', 'active')
       )`,
  );

  // Re-lock gates whose bed has no live session.
  await run(
    `UPDATE smart_gates
     SET lock_status = 'locked',
         updated_at = datetime('now')
     WHERE lock_status != 'locked'
       AND bed_id NOT IN (
         SELECT bed_id
         FROM sessions
         WHERE status IN ('payment_pending', 'waiting', 'active')
       )`,
  );

  console.log("[SOLARIUM] Scheduled expiry check completed");
  },
};

export default worker;
