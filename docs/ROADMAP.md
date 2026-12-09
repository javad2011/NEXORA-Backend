# NEXORA — Follow-up Roadmap

Status: proposal only. Nothing in this document is implemented. Do not start these features until this roadmap is reviewed and approved.

Current state: Phase 1 (foundation and owner authentication) is verified, and the owner-scoped device module (pairing, credentials, inventory, rename, revocation, heartbeat, last-seen presence) is implemented and tested.

## Guiding rules

- Every feature keeps the owner boundary: a device or record belongs to exactly one owner.
- No hidden monitoring. Every data collection path needs explicit, recorded user consent.
- Add features behind migrations that are backward compatible (add, then remove in a later release).
- Each feature ships with unit tests, integration tests and a security note.

## 1. SMS synchronization with explicit consent

Goal: the owner can read selected SMS messages from paired devices on the dashboard.

Proposed design:

- Consent is per device and per scope (all messages, selected conversations, or none). Store the consent record with a timestamp, the scope, and the device and owner ids.
- The Android agent asks for the `READ_SMS` permission only after the owner turns sync on, and shows what will be uploaded.
- Upload is explicit: the agent sends batches to `POST /api/v1/devices/:id/messages` with its device token. The server never pulls data from the device.
- Store the minimum: sender, timestamp, body, direction, and a hash for de-duplication. Encrypt message bodies at rest with a per-owner data key.
- Retention: default 30 days, configurable by the owner, with a delete-all endpoint.
- Audit every consent change and every bulk read.

Open questions: which message fields are truly needed, how to handle OTP and banking messages (suggest excluding them by default), and whether bodies should be encrypted with the existing single key or a per-owner key.

## 2. Offline synchronization queue

Goal: the agent keeps working without a network and syncs later without duplicates or gaps.

Proposed design:

- The agent keeps a local outbox with a monotonic client sequence number per device.
- Uploads are idempotent: the server stores `(device_id, client_sequence)` with a unique index and returns the accepted high-water mark.
- The agent retries with exponential backoff and jitter, and never drops an item before the server acknowledges it.
- The server exposes `GET /api/v1/devices/:id/sync-state` so the agent can resume.
- Conflict rule: the server is authoritative for device metadata; the agent is authoritative for message content it collected.

Open questions: maximum batch size, how long the server keeps unacknowledged items, and what the agent does when the device is revoked mid-queue.

## 3. Web dashboard

Goal: an owner-facing web app for devices, messages, activity and security settings.

Proposed design:

- Separate frontend project (for example React + TypeScript) that talks only to this API.
- Login with the existing owner credentials and TOTP. Access token in memory, refresh token in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie or a native secure store.
- Pages: device list with presence, device detail, pairing flow (show the code and a QR), message viewer, activity log, security settings.
- No new backend endpoints until the screens need them; add them with tests.

Open questions: hosting target, whether the dashboard is a separate origin (then `ALLOWED_ORIGINS` must list it), and whether to support multiple owners per account later.

## 4. Android agent

Goal: a small, auditable companion app.

Proposed design:

- Kotlin app with a foreground service for heartbeats and queued uploads.
- Pairing by entering the code or scanning a QR that contains the code.
- Store the device token in the Android Keystore, never in plain preferences.
- Request permissions one at a time, with a clear explanation screen before each.
- Show a persistent notification while sync is active, and a one-tap stop that revokes the device server-side.
- No background location, no contact access, no hidden permissions.

Open questions: minimum Android version, Play Store policy for SMS permissions (Google restricts `READ_SMS`), and whether distribution is internal only.

## 5. Real-time device status

Goal: presence updates in seconds instead of the polling window.

Proposed design:

- Add a WebSocket or Server-Sent Events channel for the dashboard, authenticated with the access token.
- Keep the connection registry in memory for one instance. Before scaling out, move fan-out to Redis pub/sub.
- The agent keeps sending heartbeats; the server pushes `device.online` and `device.offline` events when the state changes.
- Keep the REST presence fields as the source of truth so a dropped socket does not corrupt state.

Open questions: WebSocket versus SSE, and how to handle mobile networks that drop connections often.

## 6. Activity logs

Goal: the owner can see what happened, when and from where.

Proposed design:

- Expose the existing `audit_logs` table through a paginated, owner-scoped endpoint.
- Add device events (paired, renamed, revoked, heartbeat gaps) and message sync events.
- Cursor pagination on `(created_at, id)`, filters by action and device.
- Retention and export (CSV or JSON) with an audit entry for each export.

Open questions: whether owners can delete their own audit entries (recommend no), and how long to keep logs.

## 7. Security settings

Goal: let the owner manage their own account safely.

Proposed design, in order:

1. Change password (requires the current password and a fresh TOTP code).
2. Session list with per-session revocation.
3. Disable or reset TOTP with recovery codes and a fresh password check.
4. Regenerate recovery codes.
5. Optional email verification and password reset by email.

Open questions: email provider, and whether password reset should exist at all for a single-owner system.

## 8. Multi-device management

Goal: manage many devices without ambiguity.

Proposed design:

- Device groups or tags, bulk rename and bulk revoke.
- Per-device sync settings (SMS on or off, retention).
- A device detail page with last seen, paired date, platform and recent activity.
- A hard limit per owner (for example 20 devices) to bound resource use.

Open questions: whether one owner can have several accounts (family or team), which changes the authorization model.

## 9. Future scalability

Order of work when load grows:

1. Move rate limiting to Redis so several API instances share counters.
2. Move realtime fan-out to Redis pub/sub.
3. Add a queue (for example BullMQ) for message ingestion and webhook-style deliveries.
4. Partition large tables by owner or by month; add retention jobs.
5. Read replicas for reporting endpoints.
6. Object storage for large attachments, never in PostgreSQL.
7. Metrics and tracing (OpenTelemetry), plus alerting on auth failures and queue depth.

Open questions: expected device count per owner, message volume per day, and the hosting budget.

## Suggested sequence

1. Security settings (password change, session list, TOTP reset) — small, high value.
2. Android agent plus offline queue — the data source.
3. SMS sync with consent and retention.
4. Web dashboard.
5. Real-time status and activity logs.
6. Multi-device management and scalability work.

Each step needs its own design review, migration plan and test plan before implementation.
