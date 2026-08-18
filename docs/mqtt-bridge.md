# MQTT Bridge Architecture

Open Salon controls physical hardware (tanning beds, smart gates, doors)
over MQTT. The Cloudflare Worker cannot speak MQTT directly, so an
on-site **bridge** process relays commands and sensor events between the
Worker and the local MQTT broker.

```
┌────────────────────┐        HTTPS         ┌──────────────────────┐
│  Cloudflare Worker │ ◄──────────────────► │  On-site bridge      │
│  (src/server)      │                      │  scripts/mqtt-bridge │
│                    │                      │                      │
│  /api/bridge/*     │                      │  HTTP :8790          │
│  /api/solarium/*   │                      │  MQTT client         │
└────────────────────┘                      └──────────┬───────────┘
                                                       │ MQTT
                                              ┌────────▼────────┐
                                              │  Local broker   │
                                              │  (beds, gates,  │
                                              │   doors, sensors)│
                                              └─────────────────┘
```

## Why dial-out?

The salon is behind NAT/firewall, so the Worker cannot initiate a
connection to the bridge. Instead the bridge **dials out** to the Worker
and tells it where to call back. This keeps the salon network closed to
inbound traffic.

## Message flow

### Worker → hardware (commands)

Door locks and machine start/stop commands flow from the Worker to the
bridge over HTTP:

1. The Worker calls `POST {bridgeUrl}/door` or `POST {bridgeUrl}/machine`
   with `{ topic, command }` and a `Bearer BRIDGE_TOKEN`.
2. The bridge validates the topic and command against an allowlist and
   publishes to the MQTT broker.

The bridge URL is resolved in this order:

1. **Registered dial-out URL** — set when the bridge calls
   `POST /api/bridge/register`. Valid for 3 minutes (the bridge
   re-registers every 60s).
2. **`MQTT_BRIDGE_URL`** env var, if set.
3. **`http://127.0.0.1:8790`** — the local-dev default.

### Hardware → Worker (sensor events)

Occupancy sensor events flow from the bridge to the Worker:

1. The bridge subscribes to `solarium/*/occupancy` topics.
2. On a message it calls `POST /api/solarium/beds/:id/occupancy` with
   `{ occupied }` and a `Bearer BRIDGE_TOKEN`.

## Authentication

Both directions use the shared `BRIDGE_TOKEN` secret:

- The Worker requires it on `/api/bridge/register` and the occupancy
  endpoint (compared with a timing-safe comparison).
- The bridge requires it on its `/door` and `/machine` endpoints and
  sends it when registering and reporting occupancy.

Set `BRIDGE_TOKEN` in the Worker (wrangler secret) and in the bridge
environment. If the bridge has no token configured it skips auth, which
is only acceptable for local development.

## Registration security

`/api/bridge/register` accepts a URL that the Worker will later fetch,
so it is validated to prevent abuse:

- Only `http:` / `https:` schemes are accepted.
- Loopback, link-local, and private IP ranges (and their IPv6
  equivalents) are rejected so the Worker cannot be used as an SSRF
  proxy against internal services.

## Failure handling

- If a command to a **registered** bridge URL fails at the network level,
  the Worker clears the registration so subsequent commands fall back to
  the local bridge URL instead of retrying a dead bridge until the TTL
  expires.
- Command publishing is wrapped in `*Safe` helpers on the Worker so a
  bridge outage logs an error but never blocks the API response.
- The bridge reconnects to the MQTT broker automatically.

## Observability

`GET /api/bridge/status` (admin session required) reports whether a
bridge is currently registered, its URL, and how long ago it registered.
The admin Solarium page shows a live "Bridge online/offline" indicator
driven by this endpoint.

## Local development

1. Start a local MQTT broker on `mqtt://127.0.0.1:1883`.
2. Set `BRIDGE_TOKEN` in `.dev.vars` (Worker) and the bridge env.
3. Run `npm run mqtt-bridge`. It listens on `127.0.0.1:8790` and the
   Worker uses that URL by default.

`BRIDGE_PUBLIC_URL` is only needed when the Worker is not on the same
host as the bridge (e.g. a tunnel); leave it unset for local dev.

## Production deployment

The bridge must run on-site where it can reach the MQTT broker, and it
must be reachable from the Worker. Options:

- **Cloudflare Tunnel** — expose the bridge HTTP port through a tunnel
  and set `BRIDGE_PUBLIC_URL` to the tunnel hostname. Recommended: no
  inbound firewall rules needed.
- **Tailscale / private network** — run the Worker's egress on the same
  tailnet and point `BRIDGE_PUBLIC_URL` at the bridge's tailnet address.

In both cases set `BRIDGE_PUBLIC_URL` and `BRIDGE_TOKEN` in the bridge
environment and `BRIDGE_TOKEN` as a Worker secret. The bridge registers
itself on startup and every 60s thereafter.
