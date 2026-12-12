# NEXORA Messenger Deployment

## Current production state

The old NEXORA device-management app is still on `main` and on the Render service `nexora-backend` (`srv-dcd8q2ss728c73a63fqg`). Nothing on production changes until the cutover is approved.

The new app lives on `rebuild/nexora-messenger`. It uses the existing Render Postgres `nexora-db` (`dpg-dcd8poks728c73a62f5g-a`) and writes only to the schema named by `DATABASE_SCHEMA`:

| Environment | `DATABASE_SCHEMA` | Database role |
| --- | --- | --- |
| Staging | `messenger_staging` | `nexora_staging` (no rights on `public`) |
| Future production | `messenger` | Database owner |

Old `public` tables are untouched by both. The app never writes to `public`.

## How isolation works

1. `DATABASE_SCHEMA` selects the schema. Table definitions are schema-qualified, so a wrong `search_path` cannot redirect a query.
2. The connection sets `search_path` to the app schema only. Unqualified names cannot reach `public`.
3. Migration files in `drizzle/messenger/` do **not** name a schema. They run with `search_path` set to the app schema, so the same file creates `messenger_staging` tables in staging and `messenger` tables in production.
4. Each schema holds its own `__drizzle_migrations` table, so staging and production keep separate migration history.
5. Migrations run under an advisory lock, so two instances cannot migrate at the same time.
6. The old migrations in `drizzle/*.sql` belong to the old app. The new app does not read that folder (`MIGRATIONS_DIR=drizzle/messenger`). They stay in the repo, unused, until the cutover is approved.

Do not add a schema name to a new file in `drizzle/messenger/`. Generate with `npm run db:generate` and delete any `"messenger".` qualifier that drizzle-kit adds.

## One-time staging database setup

Render allows one active free database, and `nexora-db` uses that slot. Staging therefore shares the database instance but not the tables: it uses its own role `nexora_staging` and its own schema `messenger_staging`. The role has no rights on `public`.

Run the setup once, as the database owner. The script needs `ADMIN_DATABASE_URL` (owner connection string) and `STAGING_DB_PASSWORD` (at least 16 characters) in the environment. It never prints the password.

```bash
npm run setup:staging-db
```

The script:

- creates the login role `nexora_staging` (or resets its password),
- creates the schema `messenger_staging` owned by `nexora_staging`,
- revokes every right on `public`, `messenger` and `drizzle` from that role,
- switches to the staging role and proves that it can read `0` public tables and that a read of `public.users` is denied,
- prints the staging connection string with a `<password>` placeholder.

If the owner role cannot create roles, the script stops and says so. In that case staging cannot be isolated in a shared database and needs a paid database.

`scripts/staging-db-setup.sql` does the same steps with `psql` if you prefer a shell script.

Then set `DATABASE_URL` on the staging service to that connection string with the real password, and `DATABASE_SCHEMA=messenger_staging`.

## Staging service

- Name: `nexora-messenger-staging`
- Service id: `srv-dcefemugekts73bn2bu0`
- URL: `https://nexora-messenger-staging.onrender.com`
- Repository: `https://github.com/javad2011/NEXORA-Backend`
- Branch: `rebuild/nexora-messenger`
- Runtime: Docker, Dockerfile `./Dockerfile`
- Health check path: `/ready`
- Plan: free, region Oregon

Environment variables:

| Key | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `LOG_LEVEL` | `info` |
| `TRUST_PROXY` | `true` |
| `DATABASE_URL` | Connection string of `nexora_staging`. Set it in the Render dashboard as a secret. |
| `DATABASE_SCHEMA` | `messenger_staging` |
| `DATABASE_SSL` | `true` |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | `false` |
| `DATABASE_SSL_ALLOW_UNVERIFIED` | `true` |
| `RUN_MIGRATIONS_ON_START` | `true` |
| `DATABASE_POOL_MAX` | `5` |
| `JWT_ACCESS_SECRET` | A new random value, at least 32 characters |
| `JWT_ISSUER` | `nexora-messenger` |
| `JWT_AUDIENCE` | `nexora-messenger-web` |
| `ALLOWED_ORIGINS` | `https://nexora-messenger-staging.onrender.com` |

Do not put the database URL or the JWT secret in Git, a chat message, or a command. Use the Render dashboard secret settings.

## Staging verification

Local, before any deploy:

```bash
npm run verify:isolation
```

This runs the real app against an in-process PostgreSQL with a simulated legacy `public` table and the `nexora_staging` role. It checks 25 points: blocked read/write/delete/drop on legacy tables, migrations in `messenger_staging` only, `messenger` never created, `/health`, `/ready`, registration, login, refresh rotation, search, private chat, message history, WebSocket auth, WebSocket delivery and WebSocket reconnect.

Against the deployed staging URL:

1. `GET /ready` must return `200` with `{"status":"ready","schema":"messenger_staging","checks":{"database":"ok","migrations":"ok","tables":"ok"}}`.
2. Create two accounts.
3. Search for the second username.
4. Open a chat and send a message.
5. Sign in as the second user in a second browser and confirm the message appears.
6. Send a reply and confirm the first browser receives it without a refresh.
7. Reload the first browser and confirm history is still there.
8. Switch to Persian or Arabic and confirm RTL layout.
9. In the Render database console, confirm the new rows are in `messenger_staging` and that `public` rows did not change.

## Production cutover (needs explicit approval)

Only after staging passes and the user approves:

1. Merge `rebuild/nexora-messenger` into `main`.
2. Set `DATABASE_SCHEMA=messenger` on the production service.
3. Render deploys the new Docker image to `nexora-backend`.
4. Start the app. It creates the `messenger` schema and its tables; `public` is not touched.
5. Verify registration, login, chat and realtime delivery on production.
6. Keep the old `public` tables for a rollback window.

## Rollback

Redeploy the previous commit from `main`. The old app still uses the `public` tables. The `messenger` tables can stay in place; they do not affect the old app.

## Cleanup (needs explicit approval)

After the rollback window:

1. Export or back up the old data.
2. Drop the old `public` tables and the old migration folder in a separate, approved change.
3. Delete the staging service.
