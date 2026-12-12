# NEXORA Messenger Deployment

## Current production state

The old NEXORA device-management app is still on `main` and on the Render service `nexora-backend` (`srv-dcd8q2ss728c73a63fqg`). Nothing on production changes until the cutover is approved.

The new app lives on `rebuild/nexora-messenger`. It uses the existing Render Postgres `nexora-db` (`dpg-dcd8poks728c73a62f5g-a`) and creates its tables in the `messenger` schema. Old `public` tables are untouched.

## Staging service

Create a second Render web service:

- Name: `nexora-messenger-staging`
- Repository: `https://github.com/javad2011/NEXORA-Backend`
- Branch: `rebuild/nexora-messenger`
- Runtime: Docker
- Dockerfile: `./Dockerfile`
- Health check: `/ready`
- Plan: free
- Region: Oregon

Environment variables:

| Key | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `LOG_LEVEL` | `info` |
| `TRUST_PROXY` | `true` |
| `DATABASE_URL` | Use the existing `nexora-db` connection string. Set this in the Render dashboard as a secret. |
| `DATABASE_SSL` | `true` |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | `false` |
| `DATABASE_SSL_ALLOW_UNVERIFIED` | `true` |
| `RUN_MIGRATIONS_ON_START` | `true` |
| `JWT_ACCESS_SECRET` | A new random value, at least 32 characters |
| `JWT_ISSUER` | `nexora-messenger` |
| `JWT_AUDIENCE` | `nexora-messenger-web` |
| `ALLOWED_ORIGINS` | The staging URL, for example `https://nexora-messenger-staging.onrender.com` |

Do not put the database URL or the JWT secret in Git, a chat message, or a command. Use the Render dashboard secret settings.

## Staging verification

1. Open the staging URL.
2. Create two accounts.
3. Search for the second username.
4. Open a chat and send a message.
5. Sign in as the second user on another browser and confirm the message appears.
6. Send a reply and confirm the first browser receives it without a refresh.
7. Switch to Persian or Arabic and confirm the layout switches to RTL.
8. Check `/ready` returns `{"status":"ready","checks":{"database":"ok","migrations":"ok"}}`.

## Production cutover

Only after staging passes:

1. Merge `rebuild/nexora-messenger` into `main`.
2. Render deploys the new Docker image to `nexora-backend`.
3. Run the new migration. It creates only `messenger` tables.
4. Verify registration, login, chat, and realtime delivery on production.
5. Keep the old `public` tables for a rollback window.

## Rollback

Redeploy the previous commit from `main`. The old app still uses the `public` tables. The `messenger` tables can stay in place; they do not affect the old app.

## Cleanup

After the rollback window and explicit approval:

1. Export or back up the old data.
2. Run a cleanup migration that drops the old `public` tables.
3. Remove old deployment notes and this file's rollback section.

Do not run the cleanup before the new app is verified.
