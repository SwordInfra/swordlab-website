# Third-party PDF storage authorization

Tracked by [Epic #272](https://github.com/SwordInfra/swordlab-website/issues/272) and [OAuth #275](https://github.com/SwordInfra/swordlab-website/issues/275). Reading metadata stays in Orna Cloud. External authorization never changes the selected PDF provider by itself.

## Server-side security foundation

`src/products/orna/storage-oauth.mjs` generates independent 256-bit random OAuth state and PKCE verifier, derives the state digest and S256 challenge, and builds authorization URLs with fixed callbacks. The connection service now persists only the state hash and keeps the PKCE verifier server-side, bound to the initiating authenticated web session, user and provider. The callback orchestration enforces ten-minute expiry, atomic single-use consumption, and a second session/attempt fence after the external exchange. HTTP routes are not exposed yet.

Refresh credentials use AES-256-GCM with a fresh random 96-bit nonce, authenticated 128-bit tag and associated data binding purpose, key version, Orna user, provider, connection ID and immutable external account ID. Store only the versioned ciphertext; no token in browser, extension, URL or logs. Keys must be independently generated 32-byte values encoded as unpadded base64url, stored in a dedicated Worker secret keyring (not D1 or Better Auth's secret). Keep old key versions until every ciphertext has been re-encrypted with a new key. Test account identity before publishing a credential. Refresh, remote revocation, key provisioning and HTTP API wiring are subsequent #275 work.

## Persistent connection lifecycle

Apply D1 migration `0046_orna_storage_connections.sql` before exposing the connection API. It adds two empty tables and one partial unique index; existing reading data, PDF locators and R2 quota are unchanged.

- `orna_storage_oauth_attempts`: one current attempt per owner/provider, with a session FK, state hash, PKCE verifier, expiry and consumed marker. A new start supersedes an older attempt; session deletion cascades. A consumed attempt cannot exchange another authorization code, even if the first exchange fails.
- `orna_storage_connections`: one active account per owner/provider. A stable opaque ID derived from the immutable provider account ID, provider and owner permits a same-account reconnect. A different external account cannot overwrite the active account; explicit disconnect is required. Disconnected identities retain their stable IDs for historical locators, but their refresh ciphertext is removed.
- Token exchange and identity lookup use fixed HTTPS endpoints, required scope checks, bounded responses, timeouts, no redirects and sanitized errors. Google account identity is the Drive permission ID; Dropbox identity is the verified account ID, not the callback query or email.
- Connection publication and attempt removal occur in one D1 batch; old callbacks, logout, expiry and local disconnect fence publication. A status query returns no tokens, raw external IDs or PKCE verifier. Local disconnect does not delete third-party files or modify storage selection. Remote provider revocation and version-fenced refresh/HTTP mutations still need implementation before activation.

The current module is server-only; no public HTTP authorization route, real provider account or credential is enabled by this change. Tests cover mock provider exchange and SQLite/Miniflare D1 concurrency.

## Provider application preparation

- Google Cloud: enable Drive API, register a confidential Web OAuth client, configure the exact callback `https://swordlab.dev/api/products/orna/storage-auth/v1/callback/google_drive`. Use the non-sensitive `drive.file` scope and request offline consent. Use Drive account identity rather than email as the immutable account binding. See [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive about.get](https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get) and [OAuth security best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices).
- Dropbox: register a scoped App Folder application, configure exact callback `https://swordlab.dev/api/products/orna/storage-auth/v1/callback/dropbox`; request `account_info.read`, `files.content.read`, `files.content.write`, `files.metadata.read` and offline access. See [Dropbox authorization](https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization) and [current account](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/users/get-current-account).

The URL builder expects `ORNA_GOOGLE_DRIVE_CLIENT_ID`, `ORNA_GOOGLE_DRIVE_CLIENT_SECRET`, `ORNA_DROPBOX_CLIENT_ID`, `ORNA_DROPBOX_CLIENT_SECRET` in Worker configuration; secrets must be provisioned separately, never committed. Do not enable a provider until callback lifecycle, authorization gate, adapter and real-account verification are ready. App Folder access is enforced by the Dropbox application registration, not by the requested scope string alone. No actual developer applications, secrets or redirect registrations were created by this slice.
