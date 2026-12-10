# NEXORA Backend

> **STATUS: PHASE 1 VERIFIED. DEVICE MODULE IMPLEMENTED.**
> Verified on 2026-12-09 against PostgreSQL: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` (113 tests) pass.
> Dependency audit: no known vulnerabilities in production dependencies. Remaining advisories are in dev-only tooling (vitest, vite, esbuild, drizzle-kit); see `SECURITY.md`.

NEXORA is a web-based device management system with a lightweight Android companion app. This repository is the central backend. It contains the foundation, owner authentication and owner-scoped device management. SMS synchronization, realtime push presence and the web dashboard are **not** implemented yet; see `docs/ROADMAP.md`.

## Phase 1 scope

- Fastify 5 + TypeScript (Node.js 20), PostgreSQL, Drizzle ORM
- Validated environment configuration (fails fast, never echoes values)
- Migration runner with a PostgreSQL advisory lock, run as a separate step
- First-owner bootstrap (token-protected, disabled forever after the first owner exists)
- Owner login with Argon2id, account lockout, audit log
- Short-lived JWT access tokens, rotating opaque refresh tokens with reuse detection
- TOTP two-factor setup/verification and single-use recovery codes
- Owner-scoped device management: pairing codes, device credentials, inventory, rename, revocation, heartbeat and last-seen presence
- `/health` and `/ready`
- Unit and integration tests, Docker, docker-compose, GitHub Actions CI

## Requirements

- Node.js 20 or newer
- PostgreSQL 16 (Docker Compose provides one)
- Docker (optional, for the database and container build)

## Quick start (local development)

1. Install dependencies and commit the generated lockfile:

   ```
   npm install
   ```

2. Create your environment file and fill in the blank values (never commit `.env`):

   ```
   cp .env.example .env
   ```

   Generate secrets with:

   ```
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   Use the first command for `JWT_ACCESS_SECRET`, `BOOTSTRAP_TOKEN` and `POSTGRES_PASSWORD` (a different value for each), and the second for `ENCRYPTION_KEY`.

3. Start PostgreSQL, then set `DATABASE_URL` in `.env` to `postgres://nexora:<POSTGRES_PASSWORD>@localhost:5432/nexora`:

   ```
   docker compose up -d db
   ```

4. Apply migrations, then start the API:

   ```
   npm run db:migrate
   npm run dev
   ```

5. Create the first owner (one time only):

   ```
   curl -X POST http://localhost:3000/api/v1/bootstrap/owner \
     -H "content-type: application/json" \
     -H "x-bootstrap-token: <BOOTSTRAP_TOKEN>" \
     -d '{"email":"you@example.com","password":"at least 12 characters"}'
   ```

   After this succeeds the endpoint returns 404. You can remove `BOOTSTRAP_TOKEN` from the environment.

## Docker

```
cp .env.example .env
docker compose --profile tools run --rm migrate
docker compose up -d api
```

Compose reads `POSTGRES_PASSWORD` from `.env` and builds the database URL itself. The API container never runs migrations; it refuses to start if the schema is behind.

## Testing

Tests need a PostgreSQL database that is safe to wipe. Start the throwaway one (no password, bound to 127.0.0.1:5433, data in memory):

```
docker compose --profile test up -d db-test
npm run lint
npm run typecheck
npm test
```

`TEST_DATABASE_URL` overrides the default `postgres://nexora@127.0.0.1:5433/nexora_test`. Never point it at a real database: the integration tests truncate tables.

`npm run test:unit` runs without a database.

Docker Compose validates the whole file, so `POSTGRES_PASSWORD` must be set in `.env` even when you only start `db-test`.

## Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development`, `test` or `production`. Production enforces a minimum Argon2 memory cost. |
| `HOST` | no | `0.0.0.0` | Interface the HTTP server binds to. |
| `PORT` | no | `3000` | HTTP port. |
| `LOG_LEVEL` | no | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `TRUST_PROXY` | no | `false` | Set `true` behind exactly one reverse proxy you control (Render, nginx). Client IPs then come from the last `X-Forwarded-For` entry. |
| `TRUSTED_CLIENT_IP_HEADER` | no | unset | Header your host sets with the real client address, for example `cf-connecting-ip` on Render. Values that are not IP addresses are ignored. Rate limits and audit logs then use the real client. |
| `ALLOWED_ORIGINS` | no | empty | Comma-separated explicit CORS origins (for example `https://dashboard.example.com`). Empty disables CORS. Wildcards are rejected. |
| `BODY_LIMIT_BYTES` | no | `65536` | Maximum request body size (1 KiB to 10 MiB). |
| `RATE_LIMIT_GLOBAL_MAX` | no | `300` | Requests allowed per client IP per window on all routes except health. |
| `RATE_LIMIT_WINDOW_SECONDS` | no | `60` | Rate-limit window length. |
| `AUTH_RATE_LIMIT_MAX` | no | `10` | Requests per client IP per window on login, refresh, logout, bootstrap and 2FA routes. |
| `POSTGRES_PASSWORD` | Docker only | none | Password for the Compose database. Not read by the application. |
| `DATABASE_URL` | yes | none | PostgreSQL connection string (`postgres://` or `postgresql://`). Contains credentials: keep it secret. |
| `DATABASE_SSL` | no | `false` | Enable TLS to the database. Use `true` for managed databases. |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | no | `true` | Verify the database certificate. Keep `true` when a trusted CA is available. |
| `DATABASE_SSL_CA` | no | unset | Trusted CA certificate as PEM text or base64 of the PEM. Use it instead of turning verification off. |
| `DATABASE_SSL_ALLOW_UNVERIFIED` | no | `false` | Explicit opt-in that allows `DATABASE_SSL_REJECT_UNAUTHORIZED=false`. The app refuses to start without it, so TLS is never unverified by accident. Render internal connections need both flags set. |
| `DATABASE_POOL_MAX` | no | `10` | Maximum pooled connections. |
| `MIGRATIONS_DIR` | no | `drizzle` | Migration folder, relative to the working directory. |
| `MIGRATION_LOCK_TIMEOUT_SECONDS` | no | `60` | How long the migration runner waits for the advisory lock before failing. |
| `RUN_MIGRATIONS_ON_START` | no | `false` | Apply pending migrations before the API starts. Needed on hosts without a pre-deploy step, such as Render's free plan. Safe with many instances: migrations run under an advisory lock. |
| `JWT_ACCESS_SECRET` | yes | none | HS256 signing secret, at least 32 characters. Rotating it invalidates all access tokens. |
| `JWT_ISSUER` | no | `nexora-backend` | `iss` claim, checked on verification. |
| `JWT_AUDIENCE` | no | `nexora-dashboard` | `aud` claim, checked on verification. |
| `ACCESS_TOKEN_TTL_SECONDS` | no | `900` | Access token lifetime (60 to 3600). |
| `REFRESH_TOKEN_TTL_SECONDS` | no | `2592000` | Refresh token lifetime, 30 days by default. Each rotation extends the session by this amount. |
| `ENCRYPTION_KEY` | yes | none | Base64 encoding of exactly 32 random bytes. Encrypts TOTP secrets (AES-256-GCM). Losing it makes enrolled TOTP secrets unrecoverable. |
| `BOOTSTRAP_TOKEN` | only for first setup | unset | At least 32 characters. Authorizes creating the first owner. If unset, the bootstrap endpoint does not exist. |
| `LOGIN_MAX_FAILURES` | no | `5` | Failed attempts before the account is locked. |
| `LOGIN_LOCKOUT_SECONDS` | no | `900` | Lockout duration. |
| `TOTP_ISSUER` | no | `NEXORA` | Issuer name shown in authenticator apps. |
| `DEVICE_PRESENCE_TTL_SECONDS` | no | `120` | A device counts as online while its last heartbeat is newer than this window (30 to 3600). |
| `ARGON2_MEMORY_KIB` | no | `19456` | Argon2id memory cost. At least 19456 in production. |
| `ARGON2_TIME_COST` | no | `2` | Argon2id iterations. |
| `ARGON2_PARALLELISM` | no | `1` | Argon2id lanes. |
| `TEST_DATABASE_URL` | tests only | `postgres://nexora@127.0.0.1:5433/nexora_test` | Database used by tests. Read from the process environment, not from `.env`. |

Blank values are treated as unset. Secrets must exist only in your environment, a secret manager or your host's secret settings, never in Git.

## API (Phase 1)

All JSON. Errors use `{ "error": { "code": "...", "message": "..." } }`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | none | Liveness. |
| GET | `/ready` | none | Database reachable and all migrations applied (503 otherwise). |
| POST | `/api/v1/bootstrap/owner` | `x-bootstrap-token` header | Create the first owner. 404 once an owner exists or no token is configured. |
| POST | `/api/v1/auth/login` | none | Body: `email`, `password`, optional `totpCode` or `recoveryCode`. Returns `accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `refreshExpiresAt`. Responds `401 totp_required` when a second factor is needed. |
| POST | `/api/v1/auth/refresh` | none | Body: `refreshToken`. Rotates the refresh token. |
| POST | `/api/v1/auth/logout` | none | Body: `refreshToken`. Revokes the session. Always 204. |
| GET | `/api/v1/auth/me` | Bearer | Current owner. |
| POST | `/api/v1/auth/password` | Bearer | Body: `currentPassword`, `newPassword` (12+ chars). Revokes every session. |
| POST | `/api/v1/auth/2fa/setup` | Bearer | Returns a new pending TOTP `secret` and `otpauthUri`. |
| POST | `/api/v1/auth/2fa/verify` | Bearer | Body: `code`. Enables TOTP and returns ten one-time `recoveryCodes` (shown once). |

There is no public registration endpoint.

## Device API

Owner routes use the `Authorization: Bearer <accessToken>` header. Device routes use `x-device-token` with the credential returned once by pairing.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/v1/devices/pairings` | Bearer | Create a one-time pairing code (valid 10 minutes, stored as a hash). |
| POST | `/api/v1/devices/pair` | pairing code | Body: `pairingCode`, `deviceUid`, `name`, optional `platform`. Returns the device and its `deviceToken` once. |
| POST | `/api/v1/devices/heartbeat` | `x-device-token` | Updates `lastSeenAt` and returns the device with its presence. |
| GET | `/api/v1/devices` | Bearer | Device inventory for the owner, with `online` and `lastSeenAt`. |
| GET | `/api/v1/devices/:id` | Bearer | One device. 404 for another owner's device. |
| PATCH | `/api/v1/devices/:id` | Bearer | Body: `name`. Renames an active device. |
| DELETE | `/api/v1/devices/:id` | Bearer | Revokes the device and deletes its credential hash. |

Pairing flow: the owner creates a pairing code, the Android agent sends it with its stable device UID, and receives a 256-bit device token. Only the SHA-256 hash of the token is stored. Revocation clears the hash, so the old token stops working immediately. A revoked device can be paired again with a new code and gets a new token. Presence is computed from the last heartbeat; there is no push channel yet.

## Migrations and deployment

- Migrations are plain SQL in `drizzle/`, applied by `npm run db:migrate` (development) or `node dist/db/migrate.js` (production image).
- The runner takes a session-level PostgreSQL advisory lock, so concurrent runners queue instead of racing. If the lock is not obtained within `MIGRATION_LOCK_TIMEOUT_SECONDS` it fails.
- The API process never migrates. On startup it compares the number of applied migrations with the journal and exits if they differ. `/ready` reports the same condition.
- Run migrations exactly once per deploy, before the new API instance starts: a pre-deploy or release command on your host (for example Render's pre-deploy command), or `docker compose --profile tools run --rm migrate`.
- Use backward-compatible migrations only (add, then remove in a later release) and take a database backup before releases that include migrations.

### Single-instance limitation

Phase 1 is designed to run as **one** API instance. Rate-limit counters are in process memory, so running several instances multiplies the effective limits. Realtime presence (Phase 3) will also keep its connection registry in memory. Scaling out will require a shared store such as Redis for rate limiting and WebSocket fan-out. Do not run more than one instance until that exists.

## Security-sensitive decisions

1. **Passwords**: Argon2id, with a dummy verification for unknown or locked accounts so response time does not reveal which accounts exist.
2. **Lockout**: failures lock the account for `LOGIN_LOCKOUT_SECONDS`; locked, unknown and wrong-password responses are identical (`invalid_credentials`).
3. **Access tokens**: HS256 JWT with issuer and audience checks, 15 minutes by default. Every request also checks that its session has not been revoked, so logout is immediate.
4. **Refresh tokens**: 256-bit random opaque values, only a SHA-256 hash is stored. Rotated on every use. Presenting an already-used token revokes the whole session family.
5. **Bootstrap**: needs `BOOTSTRAP_TOKEN` (constant-time comparison) and is enforced by a single-row table, so concurrent attempts cannot create two owners. Once an owner exists it returns 404 forever.
6. **TOTP**: RFC 6238 (SHA-1, 6 digits, 30 s, plus or minus one step). A code cannot be reused: the last accepted time step is stored and must increase.
7. **TOTP secrets** are encrypted with AES-256-GCM, bound to the owner ID as additional authenticated data, with a version prefix to support key rotation later.
8. **Recovery codes**: ten codes with 80 bits of entropy each, stored as SHA-256 hashes, each usable once. Regenerated only by completing 2FA setup again.
9. **Secrets** only come from the environment. Configuration errors name the variable, never the value. Request logs redact authorization and bootstrap headers.
10. **Transport and headers**: Helmet defaults, `Cache-Control: no-store`, CORS closed by default, global and per-route rate limits, request body size limit, strict Zod validation that rejects unknown fields.
11. **Audit log** records logins, failures, lockouts, refresh reuse, logouts, 2FA changes and bootstrap events. It never stores passwords, tokens, codes or secrets.

## Known limitations

- `drizzle/0000_init.sql`, `drizzle/0001_devices.sql` and the migration journal were written by hand. There is no drizzle-kit snapshot for them. Before generating future migrations, either run `npm run db:generate` on a scratch database and compare, or replace the hand-written baseline with a generated one while no database depends on it.
- Device presence is poll-based (`lastSeenAt` plus `DEVICE_PRESENCE_TTL_SECONDS`). There is no WebSocket or push channel, so `online` can lag by up to the TTL.
- Pairing codes are bearer secrets for 10 minutes. Anyone who reads a code can pair a device to the owner account until it is used or expires.
- TOTP cannot be disabled or reset, and recovery codes cannot be regenerated, after enrollment. There is also no password change or password reset yet.
- No session list or per-session revocation endpoint yet; only logout of the current session.
- Two simultaneous refresh requests with the same token are treated as token reuse and revoke the session. A client must serialize its refresh calls.
- Refresh sessions slide: every rotation grants a new full lifetime.
- Cross-owner isolation is tested for devices (read, rename, revoke and inventory). Other owner-scoped resources do not exist yet.
- Configurable SMS import limits and storage quotas belong to the SMS phase and do not exist yet. Phase 1 has payload-size and rate limits only.
- Rate limiting is per IP and in memory (see the single-instance limitation).
- Single encryption key; key-rotation tooling is not implemented.
- The Argon2 `argon2` package uses prebuilt native binaries; on unusual platforms it compiles from source and needs a C++ toolchain.

## Project layout

```
src/
  main.ts                    entrypoint, graceful shutdown, schema check
  app.ts                     Fastify construction and wiring
  config/env.ts              environment schema and validation
  db/                        Drizzle schema, client, migration runner, schema check
  security/                  Argon2id, JWT, AES-GCM, TOTP, recovery codes, token helpers
  plugins/                   authentication guard, error handler
  modules/                   audit, auth, bootstrap, devices, health
  shared/                    errors, request metadata, route registry type
  types/fastify.d.ts         Fastify type augmentation
drizzle/                     SQL migrations and journal
tests/                       unit, integration and helpers
```
