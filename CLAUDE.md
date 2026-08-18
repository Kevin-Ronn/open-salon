# Open Salon

## Project
Salon and solarium management application.

## Stack
- Preact
- Vite
- Tailwind CSS v4
- Cloudflare Workers
- Hono
- Cloudflare D1 / SQLite
- Stripe
- MQTT

## Architecture
- Frontend entry: src/client/main.tsx
- Frontend app: src/client/app.tsx
- Backend entry: src/server/index.ts
- Database schema: src/server/schema.sql
- API routes: /api/*
- Local Worker port: 8787
- Vite dev server proxies /api to the Worker
- MQTT bridge: scripts/mqtt-bridge.mjs

## Database
The D1 database contains both salon and solarium functionality, including:
- clients
- staff
- services
- appointments
- appointment_services
- appointment_notes
- blocked_slots
- products
- locations
- rooms
- beds
- doors
- sessions
- access_logs
- smart_gates

Always inspect src/server/schema.sql before assuming a database column or table exists.

## Development Rules
- Inspect existing code before making changes.
- Do not invent API routes, database tables, columns, or components.
- Preserve the existing architecture unless there is a strong reason to change it.
- Prefer small, targeted changes.
- Do not install dependencies unless explicitly requested.
- Do not modify configuration files unless necessary.
- Run relevant tests/build checks after making changes.
- Never delete working functionality without explicit approval.
- When asked for a read-only inspection, do not modify, create, delete, or install anything.

## Working Style
- Explain what you intend to change before making substantial changes.
- Use actual repository files rather than guessing.
- When debugging, identify the root cause before applying a fix.
- When reporting results, distinguish verified facts from assumptions.
- For tool calls, verify the result rather than assuming success.

## Current Project Context
This repository is actively being developed. Treat the existing implementation as the source of truth.

The application combines:
1. Salon appointment/client/staff/service/product management.
2. Solarium bed/session management.
3. Physical hardware control through MQTT.
4. Stripe payment processing.
5. A public customer booking flow.

## Important Production Concerns
Known areas requiring attention:
- Authentication and authorization need to protect API and hardware-control endpoints.
- Database schema and server queries must remain synchronized.
- Production deployment of the local MQTT hardware bridge needs a proper architecture.
- Automated tests should eventually cover critical API, payment, session, and hardware functionality.
