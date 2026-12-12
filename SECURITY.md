# NEXORA Messenger Security

## Implemented controls

- Argon2id password hashing with a dummy verification for unknown accounts.
- Short-lived access JWTs (HS256, issuer and audience checked).
- Rotating opaque refresh tokens. Only SHA-256 hashes are stored.
- Per-login sessions, so one user can sign in on several devices.
- Logout revokes the session immediately.
- Refresh cookie is `HttpOnly`, `SameSite=Strict`, and `Secure` in production.
- Global and auth-specific rate limits.
- Strict Zod validation and request body size limits.
- Helmet security headers and a restrictive Content Security Policy.
- CORS is closed unless `ALLOWED_ORIGINS` is set.
- Errors do not include secrets or stack traces in production.
- Logs redact `authorization` and `cookie` headers.

## Not implemented yet

- End-to-end encryption. Messages are plaintext in PostgreSQL in this phase.
- Email or phone verification.
- Password reset.
- Media scanning and upload validation.
- Push notification token management.
- Bot token scopes and webhook signing.
- Shared rate limiting across several API instances.
- Device key management and Signal Protocol.

Do not claim that this build is end-to-end encrypted. Do not use it for high-risk conversations until the encryption phase is complete.

## Reporting

Report security issues privately to the repository owner. Do not open a public issue with exploit details.
