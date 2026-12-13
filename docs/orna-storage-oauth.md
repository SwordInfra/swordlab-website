# Third-party PDF storage authorization

Tracked by [Epic #272](https://github.com/SwordInfra/swordlab-website/issues/272) and [OAuth #275](https://github.com/SwordInfra/swordlab-website/issues/275). Reading metadata stays in Orna Cloud. External authorization never changes the selected PDF provider by itself.

## Server-side security foundation

`src/products/orna/storage-oauth.mjs` generates independent 256-bit random OAuth state and PKCE verifier, derives the state digest and S256 challenge, and builds authorization URLs with fixed callbacks. The connection service now persists only the state hash and keeps the PKCE verifier server-side, bound to the initiating authenticated web session, user and provider. The callback orchestration enforces ten-minute expiry, atomic single-use consumption, and a second session/attempt fence after the external exchange. The authenticated website HTTP routes described below now expose these operations.

Refresh credentials use AES-256-GCM with a fresh random 96-bit nonce, authenticated 128-bit tag and associated data binding purpose, key version, Orna user, provider, connection ID and immutable external account ID. Store only the versioned ciphertext; no token in browser, extension, URL or logs. Keys must be independently generated 32-byte values encoded as unpadded base64url, stored in a dedicated Worker secret keyring (not D1 or Better Auth's secret). Keep old key versions until every ciphertext has been re-encrypted with a new key. Test account identity before publishing a credential. Refresh and remote revocation are implemented as described below. Production app registration and key provisioning remain pending.

## Persistent connection lifecycle

Apply D1 migration `0046_orna_storage_connections.sql` before exposing the connection API. It adds two empty tables and one partial unique index; existing reading data, PDF locators and R2 quota are unchanged.

- `orna_storage_oauth_attempts`: one current attempt per owner/provider, with a session FK, state hash, PKCE verifier, expiry and consumed marker. A new start supersedes an older attempt; session deletion cascades. A consumed attempt cannot exchange another authorization code, even if the first exchange fails.
- `orna_storage_connections`: one active account per owner/provider. A stable opaque ID derived from the immutable provider account ID, provider and owner permits a same-account reconnect. A different external account cannot overwrite the active account; explicit disconnect is required. Disconnected identities retain their stable IDs for historical locators, but their refresh ciphertext is removed.
- Token exchange and identity lookup use fixed HTTPS endpoints, required scope checks, bounded responses, timeouts, no redirects and sanitized errors. Google account identity is the Drive permission ID; Dropbox identity is the verified account ID, not the callback query or email.
- Connection publication and attempt removal occur in one D1 batch; old callbacks, logout, expiry and local disconnect fence publication. A status query returns no tokens, raw external IDs or PKCE verifier. Local disconnect does not delete third-party files or modify storage selection. Remote revocation and version-fenced refresh now use the request-scoped lease described below.

## Refresh and remote revocation

Migration `0047_orna_storage_operation_lease.sql` adds two nullable request lease columns and a unique active external identity index. Verify that existing active connections do not conflict before applying. No PDF data or existing locator is rewritten. One external provider account may be actively linked to only one Orna account at a time: Google revocation is project-wide and must not invalidate another owner's active authorization.

- `refreshStorageAccess` obtains a 60-second D1 lease atomically, decrypts the current refresh credential, requests a short-lived access token, and publishes only while the connection version and lease still match. A rotating refresh token is encrypted before publication. No refresh token or access token is exposed through the HTTP API. Access tokens are not durably cached; provider adapters may reuse an unexpired server-only token within a bounded operation after checking `storageAccessCurrent`. Do not use a stale version or publish a file mutation after revocation. There is no background refresh task.
- Parallel refresh/revoke requests fail with `storage_connection_busy` and are retryable. Reconnect publication is fenced during the lease. Provider requests use fixed HTTPS endpoints and 15-second timeouts. An expired lease cannot publish. Already-issued provider requests may finish; adapters must fence publication rather than assume network cancellation.
- Definitive OAuth `invalid_grant` or inadequate granted scopes invalidate local authorization; retain historical connection identity and PDF references. Transient failures, invalid client configuration and rate limiting must not erase the credential or falsely report revocation.
- Google revokes the refresh token via `https://oauth2.googleapis.com/revoke`. Dropbox first refreshes an access token and uses `https://api.dropboxapi.com/2/auth/token/revoke`, which revokes the associated refresh grant. A successful revoke or confirmed invalid grant clears the local encrypted credential atomically and invalidates pending attempts. An uncertain remote failure is retryable, not reported as successful. Neither operation deletes files nor changes default storage settings.
- Access tokens and external credentials remain server-side. Real provider account acceptance is still required; tests use mocked endpoints and local D1.

See [Google refresh and revocation](https://developers.google.com/identity/protocols/oauth2/web-server) and [Dropbox OAuth API](https://www.dropbox.com/developers/documentation/http/documentation#auth-token-revoke).

## Console HTTP contract

Base: `/api/products/orna/storage-auth/v1`. Requests use the verified website cookie session, not extension bearer credentials. Membership is required. The authorization start and callback also require an effective Pro entitlement (including active trials and grants). No authorization request changes the default PDF storage provider.

- `GET /connections`: returns `providers` with provider/configured fields and the owner's public connection records. No OAuth tokens, key material or raw external account IDs.
- `POST /authorize`: accepts only `{"provider":"google_drive"}` or `{"provider":"dropbox"}` with an exact same-origin header; returns the provider authorization URL.
- `GET /callback/{provider}`: consumes the session-bound one-use state and exchanges the code, then redirects with HTTP 303 to the fixed Console URL `/console/orna/authorizations/?storage_auth=connected&provider=google_drive` (or `cancelled`, `failed`, `sign_in_required`). Never redirects to a caller-supplied destination or propagates the code, state or raw provider errors. All responses are no-store and no-referrer.
- `POST /revoke`: accepts only provider, connection_id, expected_version and confirm=true. Same-origin and authenticated owner required; available after a plan downgrade. Performs remote revocation and returns status disconnected only on success/confirmed invalid grant. Stale, busy or unknown connections return HTTP 409. Transient failures return 503 and may be retried. No file deletion.


The dedicated Worker secret `ORNA_STORAGE_KEYRING` is a JSON mapping of version to unpadded base64url 32-byte AES keys; `ORNA_STORAGE_KEY_VERSION` identifies the current write key. Missing/invalid keys or provider client configuration fail closed. Keep provider credentials unconfigured in production until Console UI, adapters and real-account acceptance are ready. The configured field is configuration readiness, not storage availability or proof of a valid grant.

Tests cover mock provider exchange, SQLite/Miniflare D1 concurrency, request validation, and real Worker browser-session routing. No real third-party authorization has been performed by this implementation.

## Provider application preparation

- Google Cloud: enable Drive API, register a confidential Web OAuth client, configure the exact callback `https://swordlab.dev/api/products/orna/storage-auth/v1/callback/google_drive`. Use the non-sensitive `drive.file` scope and request offline consent. Use Drive account identity rather than email as the immutable account binding. See [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive about.get](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get) and [OAuth security best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices).
- Dropbox: register a scoped App Folder application, configure exact callback `https://swordlab.dev/api/products/orna/storage-auth/v1/callback/dropbox`; request `account_info.read`, `files.content.read`, `files.content.write`, `files.metadata.read` and offline access. See [Dropbox authorization](https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization) and [current account](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/users/get-current-account).

The URL builder expects `ORNA_GOOGLE_DRIVE_CLIENT_ID`, `ORNA_GOOGLE_DRIVE_CLIENT_SECRET`, `ORNA_DROPBOX_CLIENT_ID`, `ORNA_DROPBOX_CLIENT_SECRET` in Worker configuration; secrets must be provisioned separately, never committed. Do not enable a provider until callback lifecycle, authorization gate, adapter and real-account verification are ready. App Folder access is enforced by the Dropbox application registration, not by the requested scope string alone. No actual developer applications, secrets or redirect registrations were created by this slice.

## Console Authorization Management

The Console page at `/console/orna/authorizations/` lists Google Drive and Dropbox independently. Each row shows the saved connection state and account identity, with one shared solid brand-purple action (connect, reconnect or revoke). Only the explicit destructive confirmation uses the shared red confirmation style. A disconnected connection retains its identity for historical file references; it is not reported as usable authorization. Provider availability is derived from server configuration, and authorization starts require Pro entitlement. Existing authorized accounts can still revoke after a downgrade.

The connection-list API includes `can_authorize` (effective Pro entitlement); it is a UI hint, not authorization to bypass backend checks. A successful OAuth callback returns directly to Authorization Management with a sanitized result. Failed or cancelled actions are retryable and never select a PDF storage backend automatically. Unconfigured providers stay disabled. The PDF storage selection and grant probing contract is described below; live providers and real-account acceptance remain under #277/#278/#279. The page introduces no database migration.

Browser regression scenarios cover all four locales and both themes, matching action dimensions, cancellation, revoke failure/retry, downgrade and missing configuration. Third-party redirects are intercepted by the test browser; no live provider consent occurs.


## PDF storage selection

The Cloud Sync page separates reading synchronization (Off / Orna Cloud) from the default PDF upload location. The default is Orna Cloud. Google Drive and Dropbox stay unavailable until their I/O adapters are implemented and registered; this is a code-level implementation registry, not a runtime rollout flag. Existing files retain their original locator, and switching does not move or delete them. The local/online PDF upload controls remain independent.

An explicit provider change uses the versioned settings API and current Pro entitlement for third-party storage. The server rejects unknown, unimplemented, unconfigured or unentitled targets. For an implemented external backend, it verifies an active owner-bound connection and refreshes the grant before accepting the new default. A SQL predicate in the same settings compare-and-swap checks owner, provider, connection ID, connection version, connected status, and absence of an in-flight authorization operation. A failed check leaves the old default unchanged; a missing or invalid authorization prompts the user to open Authorization Management. Authorizing does not automatically switch the default. This guard applies to both website and extension settings writes. Later adapter work must also fence every actual file operation.

No new schema is required. Tests exercise unavailable providers, the future enabled-provider contract with mocked refresh, stale/revoked grant fences and the UI rejection/authorization prompt.
