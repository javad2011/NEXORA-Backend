# NEXORA Architecture Audit and Migration Plan

Status: audit and plan only. No code has been changed. Awaiting approval before implementation.

## 1. Current Architecture Audit

### 1.1 Components

| Component | Location | Role today |
|---|---|---|
| Render backend | `src/` (Fastify + TypeScript + PostgreSQL + Drizzle) | Authentication, device registration, command routing, event storage, telemetry storage, dashboard APIs. Does not execute shell commands. |
| Android app (NEXORA) | `android/` (Kotlin) | Runs on any paired phone. Heartbeats to backend. Receives pending commands. Executes Termux commands on the SAME phone. |
| Termux bridge | `android/.../TermuxBridge.kt` | Uses Termux RUN_COMMAND on the phone where NEXORA is installed. |
| Dashboard | `dashboard/` (vanilla JS + HTML) | Web app. Terminal view selects any device and runs commands on it. |
| Database | `src/db/schema.ts` | `devices`, `device_commands`, `terminal_runs`, `device_events`, etc. No role concept. |

### 1.2 Command flow (terminal)

1. Dashboard calls `POST /api/v1/devices/:id/terminal` with a command.
2. Backend queues a `terminalRuns` row and a `deviceCommands` row of type `exec_termux`.
3. The target device picks up the command on its next heartbeat (`pendingCommands`).
4. The device calls `TermuxBridge.start()` → Termux runs the command on that phone.
5. Termux returns stdout/stderr/exit code to `TermuxResultReceiver`.
6. The device reports the result to `POST /api/v1/devices/terminal/:runId/result`.
7. Backend stores the result and publishes a `command_completed`/`command_failed` event via SSE.
8. Dashboard receives the event and updates the terminal output.

### 1.3 Where shell execution happens

Shell execution happens ONLY on the phone that runs NEXORA + Termux. The backend never runs a shell. This is already correct and must be preserved.

### 1.4 What is missing

There is no concept of device roles. Every paired device is treated the same:
- Any device can be a terminal execution host if it has Termux installed.
- The dashboard terminal view lists all devices in a selector.
- There is no "primary execution host" designation.
- There is no "managed device" designation.
- The dashboard does not clearly label which device executes each command beyond showing the selected device.

## 2. Components That Assume Phone 2 Is the Terminal Host

In the current code, no component hard-codes "Phone 2" as the terminal host. The system is device-agnostic. However, the following components create the *implicit* assumption that any device (including a second phone) can be the terminal host:

| Component | File | Issue |
|---|---|---|
| Terminal device selector | `dashboard/index.html` (line ~265) | Lists all paired devices. No role filtering. A user can run terminal commands on Phone 2. |
| `queueTerminalCommand` | `src/modules/devices/device.service.ts` | Accepts any `deviceId`. No check that the device is the primary execution host. |
| `queueTerminalAction` | `src/modules/devices/device.service.ts` | Same as above. |
| Android `exec_termux` handler | `android/.../NexoraService.kt` (`handleCommands`) | Any phone running NEXORA can receive and execute `exec_termux`. No role gate. |
| Device schema | `src/db/schema.ts` (`devices` table) | No `role` or `isPrimaryExecutionHost` column. |
| Public device payload | `src/modules/devices/device.service.ts` (`PublicDevice`) | No role field returned to dashboard. |
| Dashboard device list | `dashboard/app.js` | No role badge or primary-host indicator. |

## 3. Migration Plan

Goal: Introduce device roles without breaking existing authentication, pairing, command history, or device records.

### 3.1 Database migration (backward compatible)

Add to the `devices` table:
- `role` text column, default `'managed_device'`. Allowed values: `'primary_host'`, `'managed_device'`.
- Keep all existing columns. No data loss.

Migration SQL:
```sql
ALTER TABLE devices ADD COLUMN role text NOT NULL DEFAULT 'managed_device';
```

Existing devices get `managed_device` by default. The owner designates the primary host via the dashboard or a new API endpoint.

### 3.2 Backend API changes

1. **New endpoint**: `PATCH /api/v1/devices/:id/role` (owner-authenticated). Body: `{ "role": "primary_host" | "managed_device" }`.
   - When setting a device to `primary_host`, unset any other device for the same owner that was `primary_host` (only one primary host per owner).
   - Record an audit log entry and a device event.

2. **Terminal command gating**: `queueTerminalCommand` and `queueTerminalAction` should check the device role. If the target device is not `primary_host`, return a 409 with a clear message: "Terminal commands run only on the primary execution host." (Or allow it but warn. Recommend: hard gate to prevent accidental use.)

3. **Device listing**: Include `role` in `PublicDevice` and in the API response.

4. **Overview**: Include which device is the primary host.

### 3.3 Android app changes

1. **Managed devices**: When a managed device receives an `exec_termux` command, it should refuse it and report failure with message "This device is not the primary execution host." (Defense in depth, in case the backend gate is bypassed.)

2. **Primary host**: The NEXORA app on Phone 1 continues to work as today. No change to TermuxBridge. The app should display its role ("Primary execution host" or "Managed device") in the status screen.

3. **Heartbeat**: Include `role` in the heartbeat payload so the backend can verify consistency.

### 3.4 Dashboard changes

1. **Devices view**: Show a role badge next to each device name ("Primary execution host" / "Managed device").
2. **Terminal view**: Only list devices with role `primary_host` in the terminal device selector. Show "No primary execution host configured" if none exists. Add a button/link to designate the primary host from the Devices view.
3. **Overview**: Show the primary execution host name and status prominently.
4. **Command history**: Each terminal run already links to a `deviceId`. The dashboard should display the device name/role next to each run in the history list.

### 3.5 Preserving existing data

- All existing devices keep their IDs, tokens, names, history.
- All existing terminal runs keep their `deviceId` and `commandId` links.
- All existing command history is preserved.
- Authentication (owners, sessions, tokens) is untouched.
- Pairing flow is unchanged.
- The migration is additive (new column with default). No destructive changes.

## 4. Local Dashboard-to-Termux Communication on Phone 1

### 4.1 Current flow (preserved)

Even when the user opens the dashboard on Phone 1's browser, communication still goes through Render:

1. Phone 1 browser → HTTPS → Render backend (JWT auth).
2. Render backend → (SSE + heartbeat polling) → Phone 1 NEXORA app (device token auth).
3. Phone 1 NEXORA app → Termux RUN_COMMAND → Termux executes on Phone 1.
4. Result flows back: Termux → NEXORA app → Render backend → SSE → Phone 1 browser.

### 4.2 Why not a direct local channel

A direct local channel (Phone 1 browser → Phone 1 NEXORA app over localhost) would be faster but introduces significant complexity and risk:
- Android apps cannot easily serve HTTPS with a valid certificate on localhost.
- CORS and authentication would need to be handled locally.
- The app would need to run a local HTTP server, increasing attack surface.
- Offline/remote access would behave differently, creating two code paths.

Recommendation: Keep all communication through Render. The latency is acceptable (heartbeat every 30 seconds, SSE for real-time updates). This keeps one code path and one security model.

### 4.3 What "local" means in this architecture

"Local" means the terminal execution happens on the same physical device the user is holding. The dashboard can be opened on any device (Phone 1, Phone 2, or a laptop). The execution always happens on Phone 1's Termux. The backend is the router, not the executor.

## 5. Remote Access Security

### 5.1 Authentication

- Dashboard access: JWT access token (15 min) + rotating refresh token (30 days). TOTP 2FA supported.
- Device access: Device token (256-bit, SHA-256 hash stored). Revocable instantly.
- All traffic over HTTPS (TLS). Render provides TLS termination.

### 5.2 Authorization

- Owner can only see and control their own devices (owner-scoped queries).
- Device token grants access only to that device's endpoints.
- Terminal commands require owner authentication (not device token) to queue.
- Device token is required to report results (prevents spoofing).

### 5.3 Command integrity

- Command payloads are strictly validated (Zod schemas, no unknown fields).
- Terminal commands are limited to 2000 characters.
- Terminal output is capped at 20 KB per stream (stdout/stderr).
- Commands are queued, not executed immediately. The device must be online and report results.
- No shell is executed on the backend.

### 5.4 Audit and monitoring

- All terminal command queuing is audited (`device.terminal_command_queued`).
- Command completion/failure is audited and recorded as device events.
- SSE stream delivers real-time events to the dashboard.
- Device events (connected, disconnected, command states) are stored in PostgreSQL.

### 5.5 What does NOT change

- No new authentication mechanism.
- No direct network path between remote dashboard and Phone 1.
- No change to JWT/device token lifecycle.
- No change to CORS or rate limiting.

## 6. Android Permissions and Background Execution

### 6.1 Existing permissions (preserved)

The app already requests and handles:
- `com.termux.permission.RUN_COMMAND` (Termux bridge)
- Notifications (foreground service)
- Camera (flashlight)
- Phone state (SIM info)
- SMS read/receive (consent-gated)
- Bluetooth connect, location (optional)

### 6.2 Background execution

- Foreground service with persistent notification (required by Android).
- WorkManager job every 15 minutes for recovery after reboot/kill.
- Battery optimization: user must set to "Unrestricted" (documented).
- Force Stop cannot be bypassed (documented limitation).

### 6.3 New requirements for this migration

1. **Managed devices**: Should still heartbeat and report telemetry. Terminal commands are refused at the app level (defense in depth) but the device remains fully functional for other commands (flashlight, SMS, etc.).

2. **Primary host**: Must keep Termux installed and the RUN_COMMAND permission granted. The app should clearly show its role and Termux status.

3. **No new permissions needed**: The role designation is a backend concept. No new Android permissions required.

4. **Background restrictions respected**: The heartbeat interval (30s) and WorkManager recovery (15min) remain unchanged. No increase in background activity.

## 7. Implementation Sequence (pending approval)

1. Database migration: add `role` column.
2. Backend: add role field to schema, service, routes, and terminal gating.
3. Android: add role awareness to app (display + refuse terminal on managed devices).
4. Dashboard: add role badges, filter terminal selector, show primary host in overview.
5. Tests: unit + integration for new endpoints and gating logic.
6. Documentation: update README, termux-integration.md.

## 8. What Is NOT in Scope

- No change to authentication or pairing flow.
- No change to command history storage.
- No change to device records (only additive column).
- No new network paths or local servers.
- No change to Android permissions.
- No change to background execution model.
- No shell execution on the backend.

## 9. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Existing devices default to `managed_device`, so terminal stops working until owner designates primary host | Show clear prompt in dashboard: "No primary execution host. Designate one in Devices." |
| User runs terminal on Phone 2 before migration | After migration, backend returns 409. Dashboard filters to primary host only. |
| Managed device still receives `exec_termux` via heartbeat (race) | Android app refuses and reports failure. |
| Migration breaks existing tests | Additive column with default. Existing tests should pass. New tests added for gating. |

## 10. Approval Required

This document is a plan only. No code has been changed. Please review and approve before implementation begins.