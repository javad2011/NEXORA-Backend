# NEXORA Messenger Roadmap

## Phase 1 — Core messaging (implemented, Android and iOS not started)

- Email or phone registration, unique usernames.
- Argon2id passwords, access JWT, rotating refresh tokens.
- Multi-device login.
- Private text chats.
- Realtime WebSocket delivery and reconnect.
- Web UI with four languages and RTL support.
- Schema isolation: `messenger_staging` in staging, `messenger` for production.
- Local PGlite verification, unit tests, integration tests, lint, typecheck, build,
  and the `verify:isolation` end-to-end check.

Android and iOS clients are not built. They are not complete until each client is
built and tested on a device or emulator.

## Phase 2 — Groups, channels, media, search, push

- Group chats and membership roles.
- Public and private channels.
- Invite links and administration.
- Image, video, file, and voice messages.
- Object storage with signed upload and download URLs.
- Content validation, image re-encoding, and virus scanning.
- Full-text search for users, chats, and messages.
- FCM, APNs, and Web Push.
- Blocks, reports, privacy settings, and spam controls.

## Phase 3 — Stories, calls, bots

- Stories with expiry and viewer lists.
- WebRTC voice and video calls with managed TURN.
- Bot accounts, scoped tokens, signed webhooks, and developer API.
- OpenAPI documentation.

## Phase 4 — Clients and encryption

- Android client in Kotlin and Jetpack Compose.
- iOS client in Swift and SwiftUI.
- Signal Protocol end-to-end encryption using audited libraries.
- Shared device keys and multi-device message sync.
- Load tests, backup restore test, and production cutover.
