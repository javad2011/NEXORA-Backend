# NEXORA Architecture Migration Plan

Status: audit and plan only. No code has been changed. Awaiting approval before implementation.

## 1. Current Architecture Audit

### 1.1 Components

| Component | Location | Role today |
|---|---|---|
| Render backend | `src/` (Fastify + TypeScript + PostgreSQL + Drizzle) | Authentication, device registration, command routing, event storage, telemetry storage, dashboard APIs. Does not execute shell commands. |
| Android app (NEXORA) | `android/` (Kotlin) | Runs on any paired phone. Heartbeats to backend. Receives pending commands. Executes Termux commands on the SAME phone. |
| Termux bridge | `android/.../TermuxBridge.kt` | Uses Termux RUN_COMMAND on the phone where NEXORA is installed. |
| Dashboard | `dashboard/` (vanilla JS + HTML) | Web app. Terminal view selects any device and runs commands on it. |
| Database | `src/db/schema.ts` | `devices`, `device_commands`, `terminal_runs`, `device_events`, etc. Has `role` column (`primary_host`/`managed_device`) from migration 0007. |

### 1.2 Command flow (terminal) today

1. Dashboard or API calls `POST /api/v1/devices/:id/terminal` with a command.
2. Backend queues a `terminalRuns` row and a `deviceCommands` row of type `exec_termux`.
3. The target device picks up the command on its next heartbeat (`pendingCommands`).
4. The device calls `TermuxBridge.start()` → Termux runs the command on that phone.
5. Termux returns stdout/stderr/exit code to `TermuxResultReceiver`.
6. The device reports the result to `POST /api/v1/devices/terminal/:runId/result`.
7. Backend stores the result and publishes a `command_completed`/`command_failed` event via SSE.
8. Dashboard receives the event and updates the terminal output.

### 1.3 Where shell execution happens

Shell execution happens ONLY on the phone that runs NEXORA + Termux. The backend never runs a shell. This is already correct and must be preserved.

### 1.4 Current device roles

The system now has a `role` column on the `devices` table:
- `primary_host`: the one device designated as the terminal execution host.
- `managed_device`: all other paired devices (telemetry only, cannot run terminal commands).

A partial unique index enforces exactly one `primary_host` per owner. Terminal commands are gated: only `primary_host` devices can receive `exec_termux`. Managed devices refuse `exec_termux` at the Android level (defense in depth).

### 1.5 What the user now wants

The user is changing the architecture:
- **Poco X3 Pro** = Main Controller. The user enters commands through Termux on this phone.
- **Redmi Note 10 Pro** = Execution Device. It receives authorized commands and executes them through its local Termux.
- **Render** = Relay, authentication, database, and event server only. Never execute shell commands.

Required flow: Poco X3 Pro → NEXORA Backend → Redmi Note 10 Pro → Termux execution → Results returned to Poco X3 Pro.

### 1.6 Performance requirement

NEXORA must execute commands on Redmi Note 10 Pro as quickly as Android and network conditions allow. Every component must minimize command execution latency. No artificial delays. Measure and display real latency values. Never show fabricated or estimated numbers.

## 2. Target Architecture

### 2.1 Component roles

| Component | Role in target architecture |
|---|---|
| Poco X3 Pro | **Main Controller**. Runs NEXORA app + Termux. User types commands in Termux. A Termux script sends commands to the backend using a device-scoped token. Receives results back. |
| Redmi Note 10 Pro | **Execution Device**. Runs NEXORA app + Termux. Receives `exec_termux` commands from backend. Executes via Termux. Reports results. |
| Render backend | **Relay only**. Authenticates, routes commands, stores data, publishes events. Never executes shell. |
| Dashboard (web) | **Optional monitoring**. Can view device status, command history, and results. Not the primary command entry point. |
| Database | **Storage**. Devices, commands, terminal runs, events. No execution logic. |

### 2.2 Command flow (target, optimized for minimum latency)

1. User opens Termux on Poco X3 Pro and types a command.
2. The Termux script sends the command over the **persistent WebSocket connection** to the backend, authenticated with Poco's device token.
3. Backend validates the device token (cached lookup), checks roles, queues the command in the database, and **immediately pushes** the command to Redmi over Redmi's persistent WebSocket connection.
4. Redmi's NEXORA app receives the command instantly (no polling delay) and calls `TermuxBridge.start()`.
5. Termux runs the command on Redmi. As output arrives, Redmi **streams** stdout/stderr chunks back to the backend over the WebSocket.
6. Backend relays each chunk to Poco over Poco's WebSocket connection in real time.
7. When Termux finishes, Redmi sends the final result (exit code, complete stdout/stderr, timing) to the backend.
8. Backend stores the final result and relays it to Poco.
9. Poco's Termux script prints the output as it arrives and shows the final exit code and timing.

### 2.3 Why device-scoped authentication (not owner JWT)

- The Termux script must not contain the owner's password or long-lived JWT.
- Instead, Poco X3 Pro is paired as a device and receives a 256-bit device token.
- The device token is stored in a file on Poco's Termux filesystem (e.g., `~/.nexora/device_token`).
- The script reads the token from this file and sends it in the `Authorization: Bearer <token>` header (during WebSocket handshake) or as the first WebSocket message.
- The backend validates the token by hashing it (SHA-256) and looking up the device record.
- If the token is compromised, the owner revokes the device instantly from the dashboard.
- The token grants only device-scoped permissions (send commands to the executor, receive results). It does not grant full owner access.

## 3. Authentication Design

### 3.1 Device token provisioning

1. Owner pairs Poco X3 Pro as a new device using the existing pairing flow (pairing code → device token).
2. The NEXORA app on Poco receives and stores the device token in Android's secure storage.
3. The app exports the token to a file readable by Termux: `/sdcard/NEXORA/device_token` (or a shared path).
   - Alternatively, the owner copies the token from the app's status screen into a file manually.
4. The Termux script reads the token from `~/.nexora/device_token` (symlinked or copied from shared storage).
5. The backend stores only the SHA-256 hash of the token (existing behavior).

### 3.2 Device roles (updated)

| Role | Who | Permissions |
|---|---|---|
| `controller` | Poco X3 Pro | Send terminal commands to the executor. Receive results. Heartbeat and telemetry. |
| `primary_host` (executor) | Redmi Note 10 Pro | Receive and execute `exec_termux` commands. Heartbeat and telemetry. |
| `managed_device` | Other paired phones | Heartbeat and telemetry only. Cannot send or receive terminal commands. |

### 3.3 Backend authentication flow for terminal endpoints

When Poco's Termux script opens a WebSocket connection:

1. Script sends device token during the WebSocket handshake (as query param or first message).
2. Backend extracts the token.
3. Backend hashes the token (SHA-256) and looks up the `devices` table (cached in memory).
4. If no matching device: close WebSocket with 401.
5. If device is revoked (`status !== 'active'`): close WebSocket with 401.
6. Backend checks the device's role: must be `controller` or `primary_host`. If not: close with 403.
7. Backend checks the target device (Redmi) is owned by the same owner and has role `primary_host` or `executor`. If not: close with 409.
8. Backend accepts the WebSocket connection and registers it in the connection pool.

### 3.4 Endpoints modified for device-scoped auth

| Endpoint | Current auth | Target auth |
|---|---|---|
| `WS /api/v1/devices/:id/terminal/stream` | New | Device token (controller role) |
| `POST /api/v1/devices/:id/terminal` | Owner JWT only | Owner JWT OR device token (controller role) |
| `GET /api/v1/devices/:id/terminal/:runId` | Owner JWT only | Owner JWT OR device token (controller role) |
| `GET /api/v1/devices/:id/terminal` | Owner JWT only | Owner JWT OR device token (controller role) |
| `DELETE /api/v1/devices/:id/terminal/:runId` | Owner JWT only | Owner JWT OR device token (controller role) |

The backend auth guard needs to support both JWT and device-token authentication on these endpoints. The existing device-token auth (used by heartbeat) can be reused.

### 3.5 Security properties

- No password stored in the script.
- No long-lived owner JWT stored in the script.
- Device token is 256-bit (high entropy).
- Token is stored in a file with restricted permissions (`chmod 600`).
- Token can be revoked instantly from the dashboard.
- Token grants only command-sending permission, not full owner access.
- All traffic over HTTPS/WSS (TLS).
- Commands are validated (Zod, 2000 char limit).
- Terminal output capped at 20 KB per stream.

## 4. Persistent Connection Design (Performance)

### 4.1 Connection types

| Connection | Protocol | Purpose | Who connects |
|---|---|---|---|
| Controller → Backend | WebSocket (WSS) | Send commands, receive results in real time | Poco X3 Pro (Termux script or NEXORA app) |
| Executor → Backend | WebSocket (WSS) | Receive commands, stream results | Redmi Note 10 Pro (NEXORA app) |
| Dashboard → Backend | SSE (existing) | Monitor commands and results | Web browser |

### 4.2 Why persistent connections

- **No polling delay**: Commands are pushed instantly instead of waiting up to 2 seconds for the next poll.
- **No repeated auth**: The device token is sent once during the WebSocket handshake. Subsequent messages do not re-authenticate.
- **No repeated DB queries**: The device record is cached in memory after the first lookup. Role checks use the cached record.
- **Single network round trip**: A command goes Poco → Backend → Redmi in one pass. No poll-queue-poll cycle.
- **Incremental output**: stdout/stderr chunks are streamed as they arrive, not batched at completion.

### 4.3 WebSocket message types

**Poco → Backend:**
```json
{ "type": "command", "command": "ls -la", "targetDeviceId": "redmi-uuid", "requestId": "req-123" }
{ "type": "ping" }
```

**Backend → Redmi:**
```json
{ "type": "exec_termux", "runId": "run-uuid", "command": "ls -la", "action": "command" }
{ "type": "ping" }
```

**Redmi → Backend:**
```json
{ "type": "stdout", "runId": "run-uuid", "chunk": "total 48\n" }
{ "type": "stderr", "runId": "run-uuid", "chunk": "warning: ...\n" }
{ "type": "result", "runId": "run-uuid", "exitCode": 0, "status": "completed", "startedAt": "...", "completedAt": "..." }
{ "type": "pong" }
```

**Backend → Poco:**
```json
{ "type": "queued", "runId": "run-uuid", "requestId": "req-123", "timestamp": "..." }
{ "type": "stdout", "runId": "run-uuid", "chunk": "total 48\n" }
{ "type": "stderr", "runId": "run-uuid", "chunk": "warning: ...\n" }
{ "type": "result", "runId": "run-uuid", "exitCode": 0, "status": "completed", "startedAt": "...", "completedAt": "...", "timings": { ... } }
{ "type": "pong" }
```

### 4.4 Connection lifecycle

1. **Connect**: Device opens WSS connection to backend. Sends device token during handshake.
2. **Authenticate**: Backend validates token, caches device record, registers connection in pool.
3. **Heartbeat**: Backend sends `ping` every 30 seconds. Device responds with `pong`. If no pong within 10 seconds, backend closes the connection.
4. **Reconnect**: On disconnect, device reconnects with exponential backoff: 1s, 2s, 4s, 8s, 16s, 30s (max). Faster than the current 2s/5s/10s/20s/30s.
5. **Fallback**: If WebSocket is unavailable (e.g., network blocks WSS), fall back to HTTP polling (2-second interval). The script detects this and switches automatically.

### 4.5 Backend connection pool

- The backend maintains an in-memory map: `deviceId → WebSocket connection`.
- When a command is queued, the backend looks up the executor's connection in the pool and pushes the command immediately.
- If the executor is not connected, the command stays in the database with status `pending`. When the executor reconnects, the backend pushes all pending commands.
- The connection pool is per-process. For multi-instance deployments, use Redis pub/sub or a shared message broker (future enhancement).

### 4.6 Avoiding unnecessary work

- **Cached device records**: After the first auth lookup, the device record (including role) is cached in memory for the duration of the WebSocket connection. No repeated DB queries per message.
- **Cached owner verification**: The owner ID is stored in the cached device record. No repeated ownership checks.
- **Single DB write per command**: The command is inserted into `terminalRuns` and `deviceCommands` once. No update until the result arrives.
- **No poll-queue-poll cycle**: The backend pushes commands directly to the executor's WebSocket. No polling by the executor.
- **Batch pending on reconnect**: When the executor reconnects, the backend queries all pending commands in one DB query and pushes them all.

## 5. Incremental Output Streaming

### 5.1 How Termux produces output

Termux's `RUN_COMMAND` API returns the complete stdout/stderr after the command finishes. It does NOT stream output incrementally.

### 5.2 Options for incremental streaming

**Option A: Termux RUN_COMMAND (current)**
- Termux runs the command and returns stdout/stderr as a single string after completion.
- The NEXORA app receives the full output at once.
- The app then sends the complete output to the backend in one message.
- Latency: output is available only after the command finishes. No incremental streaming.

**Option B: Termux with output redirection**
- The NEXORA app writes the command to a shell script that redirects stdout/stderr to a file or named pipe.
- The app polls the file for new content while the command runs.
- This adds complexity and may not work reliably with all commands.

**Option C: Use Termux's built-in terminal session**
- Termux supports creating terminal sessions via the `TerminalSession` API.
- The app can read output incrementally from the session's output buffer.
- This is more complex but supports true incremental streaming.

### 5.3 Recommendation

- **Short-term (Phase 1)**: Use Option A (Termux RUN_COMMAND). The output is returned as a single chunk after completion. This is simple and reliable. The backend relays it to Poco immediately. No artificial delay.
- **Long-term (Phase 2)**: Investigate Option C (Termux terminal sessions) for true incremental streaming. This is a larger change and should be evaluated separately.

For Phase 1, "streaming" means: the moment Termux returns the result, Redmi sends it to the backend, and the backend relays it to Poco. There is no batching or delay. The output appears on Poco's terminal as soon as the command finishes on Redmi.

### 5.4 What "immediate" means

- Termux finishes → `TermuxResultReceiver` is called → Redmi sends result via WebSocket → Backend relays to Poco → Poco script prints output.
- This chain should complete in under 100ms (network latency permitting).
- No polling, no DB round trip for the result relay (the DB write happens in parallel).

## 6. Latency Measurement

### 6.1 Measurement points

| Metric | Definition | Measured by |
|---|---|---|
| **Submission latency** | Time from user typing command to Poco script sending the WebSocket message | Poco (client timestamp) |
| **Backend queue latency** | Time from backend receiving the command to inserting into DB and pushing to Redmi | Backend (server timestamp) |
| **Delivery latency** | Time from backend pushing to Redmi receiving the command | Redmi (client timestamp) |
| **Termux execution time** | Time from Redmi calling TermuxBridge.start() to TermuxResultReceiver being called | Redmi (client timestamp) |
| **Result delivery latency** | Time from Redmi sending the result to Poco receiving it | Poco (client timestamp) |
| **Total round-trip time** | Time from user typing command to Poco displaying the result | Poco (client timestamp) |

### 6.2 How timestamps are captured

1. **Poco (controller)** records `t0` when the user submits the command (before sending the WebSocket message).
2. **Backend** records `t1` when it receives the command and `t2` when it pushes to Redmi.
3. **Redmi (executor)** records `t3` when it receives the command and `t4` when Termux finishes.
4. **Backend** records `t5` when it receives the result from Redmi.
5. **Poco** records `t6` when it receives the result.

All timestamps use `System.currentTimeMillis()` (Android) or `Date.now()` (Node.js). They are millisecond-precision. Clock skew between devices is acceptable because each metric is measured on a single device or uses relative deltas.

### 6.3 Latency calculation

```
Submission latency     = t1 - t0  (measured by backend, using Poco's t0 sent in the message)
Backend queue latency  = t2 - t1
Delivery latency       = t3 - t2  (Redmi records t3, backend records t2)
Termux execution time  = t4 - t3
Result delivery latency = t6 - t5  (Poco records t6, backend records t5)
Total round-trip time  = t6 - t0
```

### 6.4 Latency data in messages

**Poco → Backend (command):**
```json
{ "type": "command", "command": "ls -la", "targetDeviceId": "redmi-uuid", "requestId": "req-123", "clientTimestamp": 1702300000000 }
```

**Backend → Redmi (exec_termux):**
```json
{ "type": "exec_termux", "runId": "run-uuid", "command": "ls -la", "backendTimestamp": 1702300000050 }
```

**Redmi → Backend (result):**
```json
{ "type": "result", "runId": "run-uuid", "exitCode": 0, "status": "completed", "startedAt": 1702300001000, "completedAt": 1702300001500, "backendTimestamp": 1702300000050 }
```

**Backend → Poco (result):**
```json
{ "type": "result", "runId": "run-uuid", "exitCode": 0, "status": "completed", "stdout": "...", "stderr": "", "timings": {
  "submissionMs": 50,
  "queueMs": 5,
  "deliveryMs": 10,
  "executionMs": 500,
  "resultDeliveryMs": 15,
  "totalMs": 580
}}
```

### 6.5 Displaying latency (Poco Termux)

```
$ nexora-cmd "ls -la"
Queued: abc-123 (status: pending)
[completed] exit code 0
--- stdout ---
total 48
...
--- stderr ---
(empty)
--- timings ---
  Submission:      50 ms
  Backend queue:    5 ms
  Delivery:        10 ms
  Termux exec:    500 ms
  Result delivery: 15 ms
  Total RTT:      580 ms
```

### 6.6 Displaying latency (Dashboard)

The dashboard's terminal view shows a timing breakdown for each run:
- A small table or inline text below each command result.
- Columns: Submission, Queue, Delivery, Execution, Result delivery, Total.
- Only real measured values are shown. If a timestamp is missing, that metric shows "—" (not estimated).

### 6.7 Rules for latency display

- **Never fabricate values**: If a timestamp is missing or invalid, show "—" (em dash), not 0 or an estimate.
- **Never average or smooth**: Show the raw measured value for each command.
- **Label the source**: Each metric shows which device measured it (Poco, Backend, Redmi).
- **Clock skew caveat**: If the total RTT is negative or implausibly large (> 60s), flag it as "clock skew suspected" instead of showing the value.

## 7. Result Delivery to Poco

### 7.1 WebSocket approach (primary)

Results are delivered over the persistent WebSocket connection:

1. Redmi sends the result to the backend via WebSocket.
2. Backend stores the result in the database (async, non-blocking).
3. Backend immediately relays the result to Poco via WebSocket.
4. Poco's script receives the result and prints it.

No polling. No HTTP round trip. The result arrives as soon as the WebSocket message is delivered.

### 7.2 Fallback (HTTP polling)

If the WebSocket connection is not available:
1. Poco falls back to HTTP polling: `GET /api/v1/devices/:redmiDeviceId/terminal/:runId` every 2 seconds.
2. The polling endpoint returns the same data as the WebSocket message.
3. When the result is available, the script prints it and stops polling.

### 7.3 Script output format (WebSocket)

```
$ nexora-cmd "ls -la"
[queued] runId=abc-123
[completed] exit code 0
--- stdout ---
total 48
drwxr-xr-x ...
--- stderr ---
(empty)
--- timings ---
  Submission:      50 ms
  Backend queue:    5 ms
  Delivery:        10 ms
  Termux exec:    500 ms
  Result delivery: 15 ms
  Total RTT:      580 ms
```

### 7.4 Script output format (HTTP fallback)

Same as above, but with a note: `[fallback: HTTP polling]`.

## 8. Offline Queuing, Reconnection, and Duplicate Prevention

### 8.1 Offline queuing

- Commands are queued in the database (`terminalRuns` + `deviceCommands`) with status `pending`.
- If Redmi is offline (no WebSocket connection), the command stays in `pending` status.
- When Redmi reconnects, the backend pushes all `pending` commands over the WebSocket.
- Poco's script receives a `queued` acknowledgment immediately (even if Redmi is offline).
- The script waits for the result (via WebSocket or polling fallback).

### 8.2 Reconnection

- **Redmi**: On disconnect, reconnect with exponential backoff: 1s, 2s, 4s, 8s, 16s, 30s (max). On reconnect, backend pushes all pending commands.
- **Poco**: On disconnect, reconnect with same backoff. On reconnect, backend sends any missed results.
- **Missed messages**: If a message was sent while a device was disconnected, it is stored in the database. On reconnect, the device receives all pending commands and any unacknowledged results.

### 8.3 Duplicate execution prevention

1. **Unique command IDs**: Each command gets a unique `terminalRuns.id` and `deviceCommands.id` (UUIDs).
2. **Status transitions**: `pending` → `dispatched` → `completed`/`failed`. A command is only dispatched once.
3. **Atomic dispatch**: Backend uses `UPDATE deviceCommands SET status = 'dispatched' WHERE id = ? AND status = 'pending'`. Only one dispatch succeeds.
4. **Idempotent result reporting**: If Redmi reports a result for a command that already has a result, the backend acknowledges but does not overwrite.
5. **Android-side tracking**: Redmi tracks in-flight command IDs in memory. If it receives a duplicate, it skips it.
6. **WebSocket deduplication**: If the same WebSocket message is delivered twice (e.g., due to reconnect), the backend deduplicates by `runId`.

## 9. Device Role Changes

### 9.1 Current roles

- `primary_host`: the one device that can execute terminal commands.
- `managed_device`: all other devices (telemetry only).

### 9.2 Target roles

| Role | Who | Can send commands | Can receive commands |
|---|---|---|---|
| `controller` | Poco X3 Pro | Yes | No |
| `primary_host` (executor) | Redmi Note 10 Pro | No | Yes |
| `managed_device` | Other phones | No | No |

### 9.3 Database changes

- Add `controller` to allowed role values (update Zod schema `deviceRoleBodySchema`).
- No DB migration needed if `role` is a text column (already exists from migration 0007).
- The partial unique index on `primary_host` stays (one executor per owner).
- New partial unique index on `controller` (one controller per owner) — optional, recommended.

### 9.4 Backend terminal gating

Currently: `queueTerminalCommand` checks `device.role !== 'primary_host'` and throws 409.

Target: `queueTerminalCommand` checks:
1. Caller is authenticated (JWT or device token).
2. If device token: caller's role must be `controller` or `primary_host`.
3. Target device's role must be `primary_host` (executor).
4. Both devices share the same owner.

### 9.5 Android app changes

**Poco X3 Pro (controller):**
- The NEXORA app on Poco pairs as a `controller` device.
- The app displays its role as "Controller" in the status screen.
- The app exports the device token to a file accessible by Termux.
- The app maintains a persistent WebSocket connection to the backend.
- The app does NOT execute Termux commands (it is a controller, not an executor).
- The app can optionally show command history and results (read-only).

**Redmi Note 10 Pro (executor):**
- Already handles `exec_termux` commands. No change to TermuxBridge.
- The app maintains a persistent WebSocket connection to the backend.
- The app refuses `exec_termux` if its role is not `primary_host` (already implemented).
- The app displays its role as "Execution device" in the status screen.
- The app tracks in-flight command IDs for duplicate prevention.

**Managed devices:**
- No change. They heartbeat and report telemetry. They refuse `exec_termux`.

## 10. Termux Script Design (`nexora-cmd`)

### 10.1 Script location

`~/nexora-cmd` (or `~/.local/bin/nexora-cmd`) on Poco X3 Pro's Termux.

### 10.2 Script usage

```sh
nexora-cmd "ls -la /sdcard"
nexora-cmd "cat /proc/cpuinfo | head -5"
nexora-cmd --device <redmi-device-id> "uptime"
```

### 10.3 Script flow (WebSocket mode)

1. Read device token from `~/.nexora/device_token`.
2. Read backend URL from `~/.nexora/backend_url` (default: `wss://nexora-backend-gc8v.onrender.com`).
3. Read executor device ID from `~/.nexora/executor_device_id` (or accept via `--device` flag).
4. Open a WebSocket connection to `wss://<backend>/api/v1/devices/:executorDeviceId/terminal/stream?token=<device_token>`.
5. Send `{ "type": "command", "command": "...", "requestId": "req-<uuid>", "clientTimestamp": <now> }`.
6. Receive `{ "type": "queued", "runId": "...", "requestId": "...", "timestamp": "..." }`.
7. Print `[queued] runId=...`.
8. Receive and print stdout/stderr chunks as they arrive.
9. Receive `{ "type": "result", ... }` with exit code, status, and timings.
10. Print results and timings.
11. Close the WebSocket (or keep it open for the next command).

### 10.4 Script flow (HTTP fallback mode)

1. Same setup as WebSocket mode.
2. Send `POST /api/v1/devices/:executorDeviceId/terminal` with `Authorization: Bearer <token>`.
3. Poll `GET /api/v1/devices/:executorDeviceId/terminal/:runId` every 2 seconds.
4. When status is `completed` or `failed`, print results and exit.

### 10.5 Script dependencies

- `websocat` (for WebSocket support; install via `pkg install websocat`) OR `curl` (for HTTP fallback).
- `jq` (for JSON parsing; install via `pkg install jq`).
- No other dependencies.

### 10.6 Token provisioning for the script

The NEXORA app on Poco exports the device token to a shared location:
- Path: `/sdcard/NEXORA/device_token` (Android shared storage)
- The user creates a symlink: `ln -s /sdcard/NEXORA/device_token ~/.nexora/device_token`
- Or the app writes directly to `~/.nexora/device_token` if it has storage permission.

Alternative: The user copies the token from the app's status screen into the file manually.

## 11. Dashboard Changes

### 11.1 Current dashboard behavior

- Terminal view filters devices to `primary_host` only.
- Shows role badges on device cards.
- Promote button on managed devices.

### 11.2 Target dashboard behavior

- Terminal view should show the executor device (Redmi Note 10 Pro) and allow running commands on it (monitoring/manual override).
- Device list should show roles: Controller, Execution device, Managed device.
- Overview should show both controller (Poco) and executor (Redmi) status.
- Command history should show which device initiated each command and latency timings.
- Latency timings displayed per run (real measured values only).

## 12. Data Preservation

### 12.1 Existing data

- All existing devices keep their IDs, tokens, names, history.
- All existing terminal runs keep their `deviceId` and `commandId` links.
- All existing command history is preserved.
- Authentication (owners, sessions, tokens) is untouched.
- Pairing flow is unchanged.

### 12.2 Migration strategy

- The migration is additive (new role value, not a new column).
- Existing `primary_host` devices stay `primary_host` (executor).
- Existing `managed_device` devices stay `managed_device`.
- Poco X3 Pro is paired as a new device with role `controller`.
- Redmi Note 10 Pro keeps its existing `primary_host` role.

### 12.3 Backward compatibility

- Old Android apps (without controller role) still work as managed devices.
- Old dashboard still works (filters to `primary_host`, which is the executor).
- API responses include the new `controller` role value.
- Owner JWT auth still works on all terminal endpoints (backward compatible).
- HTTP polling fallback works for clients that do not support WebSocket.

## 13. Security

### 13.1 Authentication

- Device token (256-bit, SHA-256 hashed in DB).
- No password or JWT in the Termux script.
- Token stored in file with `chmod 600`.
- Token revocable instantly from dashboard.

### 13.2 Authorization

- Controller devices can only send commands to execution devices owned by the same owner.
- Execution devices can only receive commands from the same owner's controller devices or the owner (JWT).
- Backend verifies ownership on every command queue request.
- Managed devices cannot send or receive terminal commands.

### 13.3 Command integrity

- Same as today: Zod validation, 2000 char limit, 20 KB output cap.
- Commands are queued, not executed immediately.
- No shell on backend.

### 13.4 Audit

- All command queuing is audited (already done).
- New audit action: `device.terminal_command_sent_by_controller` (if tracking controller-initiated commands).
- Device events for command dispatch/completion (already done).

## 14. What Is NOT in Scope

- No change to authentication or pairing flow.
- No change to command history storage.
- No change to device records (only additive role value).
- No new network paths or local servers.
- No change to Android permissions.
- No change to background execution model.
- No shell execution on the backend.
- No change to SMS sync, flashlight, or other device commands.
- No incremental stdout/stderr streaming in Phase 1 (Termux RUN_COMMAND returns complete output). Phase 2 may investigate terminal sessions.

## 15. Implementation Sequence (pending approval)

1. **Backend WebSocket infrastructure**: Add WSS endpoint for device connections. Add connection pool. Add message types. Add heartbeat/ping-pong.
2. **Backend auth**: Add device-token auth to WebSocket handshake. Cache device records in memory.
3. **Backend command routing**: On command receive, validate, queue in DB, push to executor via WebSocket. On result receive, store in DB, relay to controller via WebSocket.
4. **Database**: Add `controller` to allowed role values (update Zod schema). Add partial unique index on `controller`. No data migration needed.
5. **Backend HTTP fallback**: Keep existing HTTP endpoints for polling. Ensure they work with device-token auth.
6. **Android (Redmi)**: Add WebSocket client. Maintain persistent connection. Handle incoming commands. Track in-flight IDs. Stream results back.
7. **Android (Poco)**: Pair as `controller`. Export device token. Maintain WebSocket connection. Display role.
8. **Termux script**: Create `nexora-cmd` with WebSocket support and HTTP fallback.
9. **Dashboard**: Update role badges. Add latency display. Update terminal view.
10. **Latency instrumentation**: Add timestamps at all measurement points. Calculate and relay timings.
11. **Tests**: Unit + integration for WebSocket auth, command routing, duplicate prevention, latency calculation.
12. **Documentation**: Update README, termux-integration.md.

## 16. Open Questions (with recommended answers)

1. **Should Poco X3 Pro also be able to execute Termux commands itself?**
   - Recommended: No. Poco is strictly a controller. This keeps the architecture clean: one executor (Redmi), one controller (Poco).

2. **Should the dashboard still allow running commands on the executor?**
   - Recommended: Yes. Keep dashboard access for monitoring and manual override.

3. **Should we rename `primary_host` to `executor`?**
   - Recommended: No. Keep `primary_host`. Add `controller` alongside it.

4. **How should the device token be provisioned to Termux?**
   - Recommended: The NEXORA app exports the token to `/sdcard/NEXORA/device_token`. The user symlinks it into Termux.

5. **Should incremental stdout/stderr streaming be in Phase 1?**
   - Recommended: No. Phase 1 uses Termux RUN_COMMAND (complete output after finish). Phase 2 investigates Termux terminal sessions for true streaming. The key is that results are relayed immediately after Termux finishes, with no artificial delay.

## 17. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| WebSocket connection drops frequently on mobile networks | Exponential backoff reconnection. HTTP polling fallback. |
| Clock skew between devices makes latency values inaccurate | Flag implausible values (> 60s or negative) as "clock skew suspected". Show "—" for missing values. |
| Termux RUN_COMMAND does not stream incrementally | Phase 1 relays complete output immediately after finish. Phase 2 investigates terminal sessions. |
| Device token file accessible to other apps | `chmod 600`. Store in app-private storage if possible. Token is revocable. |
| Two phones need to be online for commands to flow | Commands are queued; executor picks them up when online. Results are stored; controller can poll later. |
| Backend connection pool is per-process (no multi-instance support) | Acceptable for single-instance Render deployment. Future: Redis pub/sub. |
| Breaking existing primary_host devices | Keep `primary_host` as valid role. Add `controller` alongside it. Backward compatible. |

## 18. Approval Required

This document is a plan only. No code has been changed. Please review and approve before implementation begins.