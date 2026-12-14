# Mylar Ledger

Personal comic collection catalog and price tracker. A Flutter mobile app (iOS and Android) keeps a
local-first SQLite copy (drift) and syncs to a Hono + `node:sqlite` server. The deploy target is
Fly.io (single machine + volume). Each install belongs to one collector, on one device. The server
is multi-tenant with open sign-up, via Sign in with Apple and Google sign-in.

## Transition (in progress)

- The server predates the mobile design. The password login, the `__Host-session` cookie and
  `SINGLE_USER_ID` are being replaced. Do not extend them; remove them once their replacements
  land.
- The Flutter app is not scaffolded yet. The removed Preact PWA (`packages/web` at `eceff86`) is
  the reference for porting the outbox and sync client.

## Commands

- `npm run lint | typecheck | test | build` (root, all workspaces). All must pass clean.
- Dev: `npm run dev -w @mylar/api` (127.0.0.1:8787).

## Style

- TypeScript: ESNext syntax. No semicolons, 120-column lines, no parentheses around a single
  arrow-function argument (Prettier enforces: `npm run format`).
- Dart: `dart format` and `flutter analyze` with strict analysis options; both must be clean.

## Task hand-offs (Linear)

- When I assign a code task to the user (a piece reserved for them under the global Hands-On
  Learning rule, or anything I say is "yours"), create a Linear issue for it in the same turn:
  team `BRE`, project `Mylar`, assignee `me`. Put the issue identifier in my reply.
- Search `list_issues` (project `Mylar`) first; update a matching issue instead of creating a
  duplicate.
- Title is imperative and specific. The description is for a human reader, in short sentences:
  goal, why it is theirs, the files involved, the approach and pitfalls (the hints I gave), and a
  "Done when" checklist. Branch name and file list go in a collapsible "Agent notes" section.
- Only for code tasks handed to the user. No issues for my own work, questions or explanations.
- Linear closes an issue when its linked PR merges (team workflow automation), so merging is the
  user's confirmation. Put `Closes <ID>` in the PR description to close on merge; `Refs <ID>` only
  links. Do not set Done by hand for work that has a PR. An issue with several linked PRs closes
  when all have merged.
- Check `list_issue_statuses` before setting a status. For work with no PR, mark an issue done
  only after the user confirms the work is complete.

## Invariants

- Server is authoritative; each client holds a full local copy. Client writes go through one
  mutation path that validates, writes locally and queues the outbox in one transaction. Never
  write synced tables directly.
- Outbox rows are deleted only after the server acks. A failed sync must never drop queued writes.
- One device per collector, but keep the full sync protocol: it covers restore on a new phone
  (pull from `seq` 0) and the overlap while a collector moves between phones.
- Conflicts: last-write-wins per row on `updatedAt`. Timestamps are fixed-width UTC strings
  (`YYYY-MM-DDTHH:mm:ss.sssZ`) so string comparison is chronological; do not loosen the format.
  Known, accepted: an exact `updatedAt` tie with different content on two devices leaves them
  diverged (the server keeps the first push, a client keeps its local row). Not worth fixing while
  each collection has one writer; revisit if a collection is ever shared between users.
- LWW replaces the whole row, by design: concurrent edits to different fields on two devices lose
  one side, and a later edit from a stale device (no `deletedAt`) resurrects a deleted row. A test
  pins the resurrection. Per-field merge would be a protocol change; not worth it without shared
  collections.
- Deletes are tombstones (`deletedAt`), never row removal. Price snapshots are append-only. The one
  exception is account deletion, which removes all of that user's rows.
- Tenancy: each user has a separate collection and nothing is shared between users. Every synced
  table has `user_id` and its primary key is `(user_id, id)`, so one user's row id can never
  overwrite another's. Every sync query filters by `user_id`; `applyMutations`, `pullChanges` and
  `currentSeq` all take `userId` as the second argument. `userId` comes from the server (the
  session), never from the request body or a synced record. Keep isolation tests in
  `tenancy.test.ts` passing and extend them when adding a synced table.
- `seq` is per user: it orders changes across that user's tables, `seq_counter` has one row per
  user (created on first applied push), and each table has a unique `(user_id, seq)` index.
  `instance_id` stays global (it identifies the server). Cross-table references are deliberately
  not foreign keys (offline clients can push children before parents).
- `COLUMNS` in `packages/api/src/sync.ts` must match the real SQLite schema (a test enforces it).
- The zod schemas in `packages/shared` are the sync contract. The Dart client shares no code with
  the server; its tests check it against JSON Schema generated from those zod schemas.

## Schema changes

- Server: before first deploy, migration 0 may be edited in place. After first deploy: append-only
  migrations, never edit an applied one.
- Client (drift): after the first store release, append-only schema versions with tested
  migrations; never change a released one.

## Auth

- Sign in with Apple (iOS only for now; the Android web flow is deferred) and Google sign-in (iOS
  and Android). No passwords, no usernames.
- The app sends the provider's ID token once. The server verifies it, then finds or creates the
  user by `(provider, sub)`. Never key users by email, and do not store email.
- Verification: RS256 only (never trust the token's `alg`), provider public keys cached and
  refetched on an unknown `kid`, and checks on `iss`, `aud` (an allow-list of client ids per
  provider), `exp` with small clock skew, and `nonce` (Apple carries the SHA-256 of the nonce).
- The server then issues its own opaque bearer token; a provider token is never a session. Only a
  SHA-256 of the bearer token is stored (sessions table). The app keeps the token in the Keychain
  (iOS) or Keystore (Android). 90-day sliding lifetime with a 1-year absolute cap.
- Open sign-up: account creation and sign-in are rate limited per IP (IPv6 per /64) and globally,
  checked before any verification work. Each user has storage caps (row counts, request size) so
  one account cannot fill the volume.
- Account deletion is available in the app (App Store requirement). It removes the user's rows and
  revokes Apple tokens through Apple's revoke endpoint, using the refresh token from exchanging
  the authorization code at sign-in and a client secret signed with the Apple `.p8` key (a Fly
  secret).
- The Apple refresh token is encrypted at rest (Litestream copies the database to backups):
  AES-256-GCM via `node:crypto`, a fresh random IV per encryption, and a 32-byte key held as a Fly
  secret. The key never touches the database or logs. The server refuses to start without it.
  Each ciphertext carries a key-version prefix so the key can be rotated without re-encrypting
  every token at once.
- `/sync/*` requires a session. `/healthz` is public. The `auth` option of `createApp` is required
  with no default; do not make it optional.
- Fail closed: the server refuses to start without provider configuration (accepted client ids).
  `AUTH_DISABLED=true` is honored only when `HOST` is loopback and is for local development only.
- Offline: a 401 never drops queued writes; the app opens offline without signing in, so local
  data is protected by the device lock, not by sign-in.

## Hard stops

- The server defaults to loopback and the image sets no `HOST`; only compose sets it (with a
  loopback-only published port). Do not weaken that or the auth fail-closed checks.
- Requests are rejected unless the Host is in `ALLOWED_HOSTS` (default: loopback names). Unsafe
  methods are refused when a browser marks them cross-site (`Sec-Fetch-Site`/`Origin`; native
  clients send neither). `/sync/push` and the sign-in endpoint require `application/json`. Keep
  these when changing auth (CSRF, DNS rebinding).
- Set `TRUST_PROXY_HEADER` (e.g. `Fly-Client-IP`) only behind a proxy that sets it; otherwise
  clients could pick their own rate-limit bucket.
- Never log ID tokens, bearer tokens, Apple refresh tokens or the `.p8` key.
- Never touch Fly.io or any cloud resource without explicit approval.

## Toolchain

- Node 26 runs the API's `.ts` directly (no build); keep `.ts` extensions in relative imports.

## Known gaps (fix later)

- Comic barcodes carry a 5-digit add-on (the issue number). ML Kit and Apple Vision may not decode
  it; verify before building scanning on `mobile_scanner`.
