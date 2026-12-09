# NEXORA Backend — Security Review

Review date: 2026-12-09. Scope: the code in this repository (Phase 1 foundation, owner authentication and the device module).

## How this review was done

- Read every source file, the SQL migrations, the Docker and Compose files and the CI workflow.
- Ran `npm audit` against the installed dependency tree.
- Ran the full test suite (113 tests) against a real PostgreSQL instance, including the cross-owner device isolation tests.
- Checked the authentication, session, TOTP, recovery-code, encryption and device-credential paths by hand.

This is a code review, not a penetration test. No external scanner, fuzzing or load test was run.

## Fixed in this review

| Issue | Severity | Fix |
| --- | --- | --- |
| `drizzle-orm` 0.38 had a SQL-injection advisory for improperly escaped SQL identifiers (GHSA-gpj5-g38j-94v9) | High | Upgraded to `drizzle-orm` 0.45.4. All queries use the query builder or bound parameters. |
| `zod` 3.x had a memory-exhaustion advisory for oversized constrained collections (GHSA-mrhx-c7xc-m3w5) | High | Upgraded to `zod` 4.6.7 and adapted the boolean env defaults. The 64 KiB body limit also bounds this input. |
| The error handler returned the raw message of any 4xx error, which could leak framework internals | Low | Non-application 4xx responses now return the generic message `Bad request`. |
| The API container had the default capability set | Low | Compose now sets `no-new-privileges:true` and `cap_drop: ALL` for the API service. The image already runs as the `node` user. |

## Controls verified

- **Passwords**: Argon2id with per-process dummy verification for unknown or locked accounts, so timing does not reveal account existence. Production enforces a minimum memory cost.
- **Lockout**: failed logins increment a counter; reaching the limit locks the account for `LOGIN_LOCKOUT_SECONDS`. Locked, unknown and wrong-password responses are identical.
- **Access tokens**: HS256 JWT with issuer, audience, algorithm and `typ` checks, short lifetime, and a session check on every request so logout is immediate.
- **Refresh tokens**: 256-bit opaque values, only SHA-256 hashes stored, rotated on every use, reuse revokes the whole session family inside a transaction.
- **TOTP**: RFC 6238 with a ±1 step window, replay blocked by a monotonic last-used step, secrets encrypted with AES-256-GCM bound to the owner id as AAD.
- **Recovery codes**: 80 bits of entropy each, stored as SHA-256 hashes, single use.
- **Bootstrap**: constant-time token comparison and a single-row table, so concurrent attempts cannot create two owners. The route disappears after the first owner.
- **Device pairing**: 80-bit one-time codes, stored as SHA-256 hashes, 10-minute expiry, claimed with a conditional update so two redemptions cannot both succeed.
- **Device credentials**: 256-bit random tokens, only the SHA-256 hash is stored, revocation clears the hash so the token stops working immediately.
- **Authorization**: every device query filters by `owner_id`. Another owner gets `404`, not `403`, so device existence is not disclosed.
- **SQL injection**: Drizzle query builder and bound parameters only. The only literal SQL is static (`select 1`, migration bookkeeping, test truncation).
- **Rate limiting**: global per-IP limit plus a stricter limit on login, refresh, logout, bootstrap, 2FA, pairing creation and pairing redemption.
- **Audit log**: records logins, failures, lockouts, refresh reuse, logouts, 2FA changes, bootstrap events and device pairing, rename and revocation. It never stores passwords, tokens, codes or secrets.
- **Secrets**: environment only. Config errors name the variable, never the value. Request logs redact `authorization`, `x-bootstrap-token` and `cookie`.
- **Transport and headers**: Helmet defaults, `Cache-Control: no-store`, CORS closed by default with explicit origins only, request body limit, strict Zod schemas that reject unknown fields.
- **Docker**: multi-stage build, production dependencies only in the runtime image, runs as `node`, health check, database bound to `127.0.0.1` in Compose, `.env` excluded from the image.

## Remaining risks

These are known and accepted for now. Each one needs a decision before production.

1. **Dev-only dependency advisories.** `npm audit` still reports advisories in `vitest`, `vite`, `esbuild` and `drizzle-kit` (including a critical `tinypool` advisory). None of these packages are in the runtime image. Fixing them needs a vitest 5 upgrade, which currently conflicts with the installed vite version.
2. **Single API instance.** Rate-limit counters are in process memory. Running more than one instance multiplies the effective limits. A shared store (Redis) is needed before scaling out.
3. **No password change or reset.** A compromised password can only be replaced by direct database work.
4. **TOTP cannot be disabled or reset**, and recovery codes cannot be regenerated, after enrollment.
5. **No session list or per-session revocation.** Only logout of the current session exists.
6. **Refresh race.** Two simultaneous refresh calls with the same token are treated as reuse and revoke the session. Clients must serialize refresh calls.
7. **Single encryption key.** No key-rotation tooling. Losing `ENCRYPTION_KEY` makes TOTP secrets unrecoverable.
8. **Pairing code is a bearer secret** for 10 minutes. Anyone who reads it can pair a device to the owner account until it is used or expires. The code is rate-limited and single-use, but it is not bound to a device identity.
9. **No device attestation.** The device UID is self-reported. A paired device is trusted until the owner revokes it.
10. **Presence is poll-based.** `online` is derived from `lastSeenAt` and can lag by up to `DEVICE_PRESENCE_TTL_SECONDS`. There is no push channel yet.
11. **Rate limiting is per IP.** Behind a proxy, `TRUST_PROXY` must be set correctly or all clients share one bucket.
12. **Audit log has no retention policy** and no tamper protection. It is append-only by convention, not by database permission.
13. **No account email verification.** The first owner is created with whatever email the bootstrap request supplies.

## Reporting a problem

Do not open a public issue for a security problem. Send the details privately to the repository owner, with the affected route or file, the impact and the steps to reproduce.
