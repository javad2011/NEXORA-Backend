# NEXORA Messenger

A new messaging application. The old device-management product is removed from this branch. The old `public` database tables are kept only for rollback until the cutover is approved.

## Current status

Phase 1 web and backend are implemented and verified locally:

- Registration with email or phone, unique usernames, Argon2id passwords.
- Short access tokens and rotating refresh tokens. Refresh tokens are stored as hashes.
- Multi-device login: every login creates its own session.
- Private chats by username.
- Text messages with client UUID idempotency.
- Message history and realtime delivery over WebSocket.
- Web UI with English, Persian, Arabic, and Spanish. Persian and Arabic switch to RTL.
- Health and readiness checks.
- Unit and in-process PostgreSQL integration tests.

Not built yet: groups, channels, media, voice messages, stories, calls, bots, push notifications, Android client, iOS client, end-to-end encryption. See `docs/ROADMAP.md`.

## Architecture

```text
src/                 Fastify 5 + TypeScript API and WebSocket
web/                 React + TypeScript + Vite client
drizzle/messenger/   SQL migrations for the new app (no schema name inside)
drizzle/*.sql        Old app migrations, unused by this branch
tests/               Unit and PGlite integration tests
scripts/dev-local.ts Local PGlite-backed runner
scripts/verify-staging-isolation.ts  Isolation and end-to-end checks
```

The new tables live in the schema named by `DATABASE_SCHEMA`: `messenger_staging` in staging, `messenger` for the future production cutover. Every query is schema-qualified, and the database role used by staging has no rights on `public`. The old `public` tables are not modified by this branch.

## Local development

Requirements: Node.js 20 or newer. Docker is optional.

```bash
npm install
npm --prefix web install
cp .env.example .env
```

Set `JWT_ACCESS_SECRET` in `.env` to at least 32 random characters.

With a local PostgreSQL database:

```bash
docker compose up -d db
npm run db:migrate
npm run dev
```

Without Docker, the local runner starts an in-process PostgreSQL (PGlite), applies the messenger schema, and serves the built web app:

```bash
npm run build
npm run dev:local
```

Open `http://127.0.0.1:3000`.

## Tests and checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

The integration test uses PGlite, so it does not need an external database.

To check schema isolation and the whole Phase 1 flow (health, readiness, registration, login, chat, message history, WebSocket delivery, WebSocket reconnect) against a simulated legacy database:

```bash
npm run verify:isolation
```

## API

All JSON. Protected routes use `Authorization: Bearer <accessToken>`. The refresh token is also set as an `HttpOnly`, `SameSite=Strict` cookie on web.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/v1/auth/register` | Create an account. Body: `username`, `displayName`, `password`, and `email` or `phone`. |
| POST | `/api/v1/auth/login` | Sign in with `identifier` and `password`. |
| POST | `/api/v1/auth/refresh` | Rotate the refresh token. Accepts the cookie or `refreshToken` in the body. |
| POST | `/api/v1/auth/logout` | Revoke the current session. |
| GET | `/api/v1/auth/me` | Current user. |
| GET | `/api/v1/users/search?q=` | Find users by username or display name. |
| GET | `/api/v1/chats` | List private chats. |
| POST | `/api/v1/chats` | Open a private chat. Body: `username`. |
| GET | `/api/v1/chats/:chatId/messages` | Message history. |
| POST | `/api/v1/chats/:chatId/messages` | Send a message. Body: `clientMessageId` UUID and `body`. |
| GET | `/api/v1/ws` | WebSocket. Send `{ "type": "auth", "token": "<accessToken>" }` first. |
| GET | `/health` | Liveness. |
| GET | `/ready` | Status of the database, the migrations and the app schema, with the schema name in the reply. |

## Security notes

- Passwords use Argon2id. Unknown accounts still run a dummy verification.
- Refresh tokens are opaque, hashed in the database, and rotated on use.
- Access tokens are short-lived HS256 JWTs with issuer and audience checks.
- Every protected request also checks that its session is still active.
- Rate limits are applied globally and to auth routes.
- Request bodies are size-limited and validated with strict Zod schemas.
- The old owner bootstrap, device tokens, TOTP, SMS, terminal, and command relay code is gone.
- End-to-end encryption is not implemented yet. Do not describe this build as E2E encrypted.

## Deployment

Production stays on the old app until the new app is verified in staging. See `docs/DEPLOYMENT.md`.

## Limitations

- Email and phone are identifiers, not verified addresses yet.
- No password reset, email verification, or phone verification yet.
- No groups, channels, media, calls, stories, bots, or push notifications yet.
- No Android or iOS client yet.
- Realtime connections are in process memory. Run one instance until Redis fan-out is added.
- Messages are stored in plaintext at rest in this phase. E2E encryption is a later phase.
