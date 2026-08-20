# Production Deployment

Open Salon runs as a single Cloudflare Worker with Workers Assets
(frontend), D1 (database) and a cron trigger (session expiry). The
on-site MQTT bridge is deployed separately — see
[mqtt-bridge.md](./mqtt-bridge.md).

## Prerequisites

- A Cloudflare account with Workers and D1 enabled.
- `wrangler` (already a devDependency) and `wrangler login`.

## 1. Create the D1 database

```sh
npx wrangler d1 create open-salon-db
```

Copy the printed `database_id` into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "open-salon-db"
database_id = "<the id wrangler printed>"
```

## 2. Apply the schema

The full schema (tables, seed data, indexes) lives in
`src/server/schema.sql`. Incremental changes live in
`src/server/migrations/` and are tracked in a `_migrations` table.

For a fresh database, apply the schema first, then the migrations:

```sh
npx wrangler d1 execute open-salon-db --remote --file=src/server/schema.sql
npm run migrate:remote
```

For later deploys, `npm run migrate:remote` alone is enough — it only
applies migrations that have not run yet.

## 3. Set secrets

```sh
npx wrangler secret put STRIPE_SECRET_KEY       # sk_live_... in production
npx wrangler secret put STRIPE_WEBHOOK_SECRET   # from the Stripe webhook config
npx wrangler secret put BRIDGE_TOKEN            # shared with the on-site bridge
```

Generate a strong bridge token:

```sh
openssl rand -hex 24
```

`BRIDGE_TOKEN` must be identical on the Worker and the bridge
(`scripts/mqtt-bridge.mjs` environment). Both directions of the dial-out
connection authenticate with it.

Optional vars (plain vars, not secrets):

- `STRIPE_PUBLISHABLE_KEY` — only needed if you later add client-side
  Stripe elements; the current flow uses hosted Checkout.
- `MQTT_BRIDGE_URL` — fallback bridge URL when no bridge has registered
  via dial-out. Defaults to `http://127.0.0.1:8790` (local dev).

## 4. Create the admin user

```sh
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='...' node scripts/create-admin.mjs --remote
```

The password is PBKDF2-hashed before it is stored; only the hash reaches
the database.

## 5. Configure the Stripe webhook

In the Stripe dashboard, create a webhook for the production URL:

- Endpoint: `https://<your-worker-domain>/api/stripe/webhook`
- Events (all four are handled by the Worker):
  - `checkout.session.completed`
  - `payment_intent.succeeded`
  - `payment_intent.payment_failed`
  - `payment_intent.canceled`

Copy the signing secret into `STRIPE_WEBHOOK_SECRET` (step 3). The
webhook is the authoritative payment confirmation; the booking page also
polls `/api/payments/checkout/{id}` to cover webhook lag.

## 6. Deploy

```sh
npm run deploy
```

This builds the frontend (`vite build` → `dist/`) and deploys the Worker
with the assets. The cron trigger (`* * * * *`) expires overdue sessions
and reconciles stuck bed/gate state.

## 7. Deploy the on-site MQTT bridge

The bridge runs on-site (it must reach the local MQTT broker) and dials
out to the Worker. See [mqtt-bridge.md](./mqtt-bridge.md) for the full
architecture. In short:

```sh
MQTT_URL=mqtt://127.0.0.1:1883 \
OPEN_SALON_API=https://<your-worker-domain> \
BRIDGE_TOKEN=<same token as the Worker> \
BRIDGE_PUBLIC_URL=https://<tunnel-or-tailnet-url> \
node scripts/mqtt-bridge.mjs
```

`BRIDGE_PUBLIC_URL` is how the Worker reaches the bridge — a Cloudflare
Tunnel hostname is the recommended option since it needs no inbound
firewall rules. The bridge registers this URL with the Worker on startup
and every 60s.

## 8. Verify

After deploying:

1. `GET /api/solarium/beds` returns the bed list (public).
2. Log in at `/` with the admin user from step 4.
3. The Solarium page shows **Bridge online** once the bridge registers
   (or **Bridge offline** until it does).
4. `GET /api/bridge/status` (authenticated) reports the registered URL.
5. Create a test booking via `/book` with a Stripe test card if you
   configured test-mode keys.

## Rollback

`npx wrangler rollback` reverts to the previous Worker version. Database
migrations are additive and idempotent, so they do not need to be rolled
back.
