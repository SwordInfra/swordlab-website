# Orna PDF storage

The [shared device contract](orna-devices.md) also supports creating a local record and its original in a single add-only PUT.

The authenticated, consented catalog record and corresponding per-account storage preference authorize archive access: Store online PDFs for online sources, Sync local PDFs for local sources. Local catalog keys derive from account and stable local UUID, never the device path. Both sources use the same private storage API and usage accounting. All users share one private R2 bucket, `orna-storage` (binding `ORNA_STORAGE`). Keys use `<user-id>/<catalog-key>/<unique-generation>/<display-title>.pdf`; separators/control characters and overly long titles are sanitized. A stable catalog key prevents same-title collisions, and unique generations prevent concurrent copies from overwriting one another. D1 tracks the live object and an object journal. Rename copies bytes to the new title, commits the pointer using catalog revision and prior-pointer CAS, then deletes the superseded key. Interrupted copies and deletes are retried by the hourly garbage collector. Cloud Sync disable prevents issuing new URLs immediately but retains catalog pointers and files; pending uploads cannot commit while synchronization is disabled.

## Browser navigation

Opening `https://swordlab.dev/orna/pdf/<catalog-key>.pdf` returns the same one-page Orna notice for every canonical key. The Worker accepts only GET and HEAD without a query string. It ignores credentials and never looks up the account, catalog or object. A copied address grants no access and reveals no file status.

Orna Reader uses the address to identify a record in the signed-in user's bookshelf. The extension retrieves the actual PDF through the existing authenticated `/open-direct` flow. Credentials and storage URLs stay out of the address bar. Without the extension, a PDF viewer displays the notice.

## Provider boundary

The current PDF byte transport is implemented by `src/products/orna/r2-pdf-provider.mjs`. It owns R2 stat, ranged read, write, removal, multipart start/resume and signed part/read URLs. The service layer in `pdf-storage.mjs` continues to own account/catalog consent, plan/quota checks, upload session authorization, journal/GC, generation and settings CAS. R2 clients retain direct upload/download and existing URL/session contracts. Cover storage remains independent. No third-party backend is enabled. Existing R2 keys, object journal and quota triggers are unchanged.

### Independent provider preference and per-file location

Migration `0045_orna_pdf_provider_settings.sql` adds `orna_settings.pdf_storage_provider` (default `orna_cloud`) and the read-only `orna_pdf_locations` view. It requires no existing-file copy or pointer backfill. Apply it before deploying the new Worker, after confirming the current production schema and aggregate R2 pointer counts. Verify the preference default, location count and current R2 read/upload paths before release. Do not reset sync consent or existing preferences.

- `sync_mode` continues to govern metadata synchronization; its only implemented values are `off` and `orna_cloud`. PDF upload consent remains controlled by the independent online/local flags. The provider field is a default for future uploads, not the location of existing files.
- The settings response now exposes `pdf_storage_provider` and `pdf_storage_providers`. Only R2 is writable in this stage. An explicit provider selection uses the existing versioned settings write; unknown/unimplemented providers are rejected and omitted fields preserve the saved value. Disabling sync retains the preference. No third-party option is enabled in the UI.
- The per-file locator contract is `(user_id, record_key, provider, connection_id, object_id, filename, size_bytes)`. Existing R2 rows are projected with provider `orna_cloud`, a null connection and the unchanged object key. Future external provider tasks must bind locators to an immutable account-scoped connection identity and enforce one authoritative locator per record transactionally. Do not add external IDs to the R2 journal or quota tables. The current view contains R2 only; the external locator schema is introduced with the connection and provider implementations.
- Existing R2 files remain readable and renameable regardless of the default. New R2 uploads and completion are denied if the selected default is not R2; existing signed URLs are not a grant to publish a stale pointer. No implicit fallback, transfer or deletion. Explicit foreground migration is tracked by #281.

Follow [multi-provider PDF storage Epic #272](https://github.com/SwordInfra/swordlab-website/issues/272) and [architecture refactor #274](https://github.com/SwordInfra/swordlab-website/issues/274). External object IDs must not enter the R2 garbage collector.

## API
- GET /api/orna/v1/pdf/:key: stored or missing; checks the authoritative catalog, and reconciles pending renames.
- POST /api/orna/v1/pdf/:key/upload-start: authenticate, check catalog consent, create an R2 multipart session; return a 45-minute session, 8 MiB part size, and 1 GiB limit.
- POST .../upload-part: authenticate the same session and return a ten-minute signed S3 UploadPart PUT URL bound to one object, part number and content length. The browser sends the part directly to R2, not to the Worker. At most 128 parts.
- POST .../upload-complete: verify the ordered R2 part ETags, completed object size and PDF signature, then atomically publish the D1 pointer using a stable PDF generation (ordinary category/reading-status edits do not invalidate it; rename, deletion and recreation do); .../upload-abort aborts an incomplete transfer.
- POST .../open-direct: authenticate and return a two-hour signed R2 S3 GET URL. Browser GET/range requests go straight to R2. No SwordLab bearer goes to R2; the signature is a temporary bearer capability. Already-issued URLs cannot be individually revoked by signing out or toggling storage off; object deletion or expiry ends access.
- A successful `open-direct` response may include `cache_version` alongside `url`.
  This opaque, unpadded base64url SHA-256 digest identifies the R2 object generation
  or the verified external locator and revision. Each open still requires authorization.
  Reuse local bytes only for the same account, record and matching version returned by
  that request. A missing version requires a normal download. Never persist reader URLs
  or treat the version as an access token. The existing object check supplies the version.
- Legacy Orna 0.0.16 compatibility only: PUT same path (32 MiB), POST .../open and GET/HEAD .../content. New clients never use those data paths.
- POST /api/orna/v1/pdf/:key/open: returns a private PDF URL with a two-hour, record-scoped ticket bound to the verified extension session. No account bearer in the URL. Revocation of the session or storage setting blocks subsequent legacy Worker reads.
- GET/HEAD /api/orna/v1/pdf/:key/content: PDF bytes, single byte-range support; authenticated bearer or signed read ticket; private, no-store.
- Settings API adds online_pdf_preference (source by default, cloud optional). Preference changes autosave in Console. Each storage toggle independently pauses uploads and access for its source but retains archived bytes; deletion removes them; Disable Cloud Sync retains them.

## Deployment
Before merging/deploying, create private bucket `npx wrangler r2 bucket create orna-storage` (no public access), apply D1 migrations 0007 and 0008 using `npx wrangler d1 migrations apply swordlab-db-auth --remote`, then deploy the Worker. For direct R2 I/O, create an R2 S3 API token restricted to Object Read & Write on `orna-storage` only. Configure Worker secrets `ORNA_R2_ACCESS_KEY_ID` and `ORNA_R2_SECRET_ACCESS_KEY` plus `ORNA_R2_ACCOUNT_ID` (account ID, not the database ID) using Wrangler secret put or Dashboard. Do not put credentials in source code, frontend or extension. Apply the bucket CORS policy in `config/orna-storage-cors.json` (PUT/GET/HEAD and ETag exposure); the bucket remains private and presigned URLs enforce access. Keep the incomplete multipart abort lifecycle enabled (R2 defaults to seven days). Apply migration 0009_orna_pdf_generation before deploying the conflict fix. Deploy backend and verify real signed PUT/GET before the extension release. Verify production on independent browsers, including native progress, R2 keys and account isolation. The R2 copy is not end-to-end encrypted; storage is opt-in.


For the Admin storage usage metric, apply migration 0010 before Worker deployment and complete the one-time [release backfill](admin.md#cloud-storage-usage) afterward. No scheduled usage reconciliation is required.

PDF thumbnails are independent of original PDF archives. Deploy migration 0011_orna_pdf_metadata before the metadata Worker. The existing private R2 bucket stores thumbnails under covers/ with account-scoped authenticated access, deletion cleanup and logical usage accounting.

## Commercial capacity and multipart reservations

With cloud entitlement enforcement enabled, only the published original
PDF file sizes count toward the plan's 20 GB (Plus) or 100 GB (Pro) limit,
using decimal GB. Covers and other reading metadata are excluded. The
customer usage meter uses the same PDF-only total; the Admin operational
storage counter continues to include thumbnails.

Migration 0028 adds a per-candidate, per-part reservation journal. Apply
it before deploying this Worker. Each signed part reserves its declared
byte length transactionally before issuing the R2 URL. Retries of the
same part and length reuse the reservation; a changed length requires
a new session. An older client can still start an upload without a size
declaration; capacity is checked before each part is signed. The bounded
legacy PUT reserves the entire file before writing it. Final publication
validates the signed part manifest and actual R2 object size, and checks
capacity again in the same D1 transaction as the pointer CAS, excluding
the committing candidate's own reservations. Neutral renames are allowed
at or above the limit. A missing old R2 file may require conservative
temporary capacity for a replacement upload.

Committed candidates no longer reserve space. Successful abort fences
the candidate and releases reservations; an uncertain abort retains
reservations until expiration. Abandoned reservations stop counting at
the one-hour candidate fence; expired candidates cannot be published,
and the existing garbage collector and R2 incomplete-multipart lifecycle
clean up physical data. Record deletion releases published usage immediately.
Downgrades and quota exhaustion never delete existing data. Existing
size-unknown pointers block positive growth pending owner-managed correction.

HTTP 409 errors: `storage_quota_exceeded` (insufficient PDF capacity or
unknown historical size), `part_size_changed` (restart with a new upload
session), `upload_reservation_required` (restart/re-sign missing parts),
`upload_expired` (closed or expired candidate). Reading and metadata
synchronization remain available within the account's plan.

## Google Drive transport (first implementation slice, #277)

The server-only `google-drive-pdf-provider.mjs` adapter implements the Drive v3 byte transfer primitives. It uses the existing `drive.file` OAuth grant, an owner-scoped connection marker, and a caller-supplied access-token/version fence. No new public HTTP route or provider selection is enabled by this slice.

- Allocate stable Drive IDs using `files.generateIds` and persist the intended ID before creating a visible Orna folder or PDF. Folder create conflicts are resolved by fetching the same ID and verifying its application-private connection/kind markers. Do not select arbitrary same-name folders or allocate a replacement ID following an ambiguous response.
- Initiate a resumable upload with the intended file ID, folder ID and PDF size. The caller must persist the returned session URL privately (never pass it through the client API or logs). Only the fixed Google HTTPS upload endpoint is accepted; no redirect is followed. Each request transfers at most 8 MiB, with nonfinal chunks in 256 KiB multiples. The maximum file size remains 1 GiB.
- Resume by querying the actual acknowledged offset with an empty PUT. HTTP 308 is incomplete; use its Range header rather than assuming the previous chunk was fully written. An expired session is distinct from a missing file. After ambiguous completion or expiry, inspect the original pre-generated ID before attempting another upload. A 409 create conflict is surfaced for reconciliation rather than creating a duplicate.
- Validate the returned object's ID, connection marker, PDF MIME, size and version. Publication requires comparing the actual Drive SHA-256 with an independently verified source hash. If the checksum is absent, publication fails closed until the service implements a bounded verification fallback.
- The adapter reads validated byte ranges using immutable Drive revisions as described below, with a metadata/revision preflight, strict range/length checks, no content encoding, bounded streaming and actual byte-count validation.
- OAuth invalidity, quota exhaustion, permission denial, missing files, invalid ranges, rate limits and transient failures are separate sanitized errors. Access tokens are checked against the connection version immediately before and after each request. The service must independently fence the final D1 publication, entitlement, record generation and selected provider. A request already accepted may finish; no background transfer is started.
- Explicit deletion is intentionally not implemented in this slice: third-party source-disposal policy remains subject to owner approval. Ordinary Orna record deletion, cloud clearing or account deletion must never invoke external deletion by default.

Remaining #277 work: durable external locator and folder/session checkpoints; account-scoped adapter wiring; authenticated upload and streaming endpoints; independently computed source digest; retry and atomic publication; R2 quota isolation; real dedicated Google account acceptance and app registration. The provider remains disabled in the implementation registry.

Official references: [Drive upload and resumable sessions](https://developers.google.com/workspace/drive/api/guides/manage-uploads), [Drive partial downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads), [Drive file metadata](https://developers.google.com/workspace/drive/api/reference/rest/v3/files).

## External PDF persistence (#277, shared with #278)

Migration `0048_orna_external_pdf_locators.sql` extends the existing locator view and adds three metadata tables. Apply after the PR has merged and production migration preflight succeeds. It does not copy, delete or rewrite existing R2 objects or charge third-party bytes to R2 quota.

- `orna_external_pdf_folders` reserves one durable visible Orna folder ID per Google Drive connection before remote creation. A retry reuses the stored ID. Dropbox uses its scoped app folder instead.
- `orna_external_pdf_uploads` reserves one intended target per record, scoped to its owner/provider/connection, catalog PDF generation and settings version. Drive target is a pre-generated file ID; Dropbox target is an intended app-relative path. The upload ID identifies the attempt. The checkpoint records acknowledged offset and monotonically increasing CAS version. The private session capability uses the versioned AES-GCM upload-session envelope bound to owner/provider/connection/record/upload ID, with a distinct AAD purpose from refresh credentials. No plaintext session URLs or tokens may enter responses/logs. A checkpoint records progress only; it is not a scheduler or authorization to issue another remote request.
- `orna_external_pdf_locations` holds the single authoritative external file ID, version/revision, connection identity, filename, bytes and verified provider-specific digest. Google uses SHA-256; Dropbox uses its content hash (not ordinary SHA-256). The final publication is an atomic D1 batch: require matching upload ID and completed checkpoint, verified digest/size, correct owner/provider/connection version, active Pro, current generation/settings/consent and no clear in progress; insert the locator only if no existing pointer, then remove the checkpoint. An exact retry after a lost commit response is idempotent while eligibility still holds. Both R2 and external tables reject a conflicting live pointer even from an older Worker.
- Existing pointers remain authoritative regardless of default provider. This slice only publishes a new absent locator; replacement/migration requires a separate explicit atomic swap. Disconnect retains the historical locator and folder identity. Record tombstone or deletion, cloud clear and account deletion detach metadata/checkpoints via triggers/FKs; no third-party file deletion is invoked. R2 journal and logical usage remain unchanged.
- The service integration must still serialize concurrent remote chunks before transfer, reconcile ambiguous outcomes and stale/expired checkpoints before allocating another target, verify source content independently, use the actual provider revision for reads, and recheck entitlements and connection state at use time. The persistence API accepts trusted server-side snapshots, not client input. No external provider is enabled by this migration; no public HTTP route or background work is introduced.

Migration and concurrency tests execute the full schema on SQLite and Miniflare D1, cover both external provider types, ownership, stale/revoked authorization, entitlement loss, clear/delete and unchanged R2 usage. Real provider I/O and release acceptance are still pending.

## Foreground Drive upload orchestration (#277)

Migration `0049_orna_external_upload_lease.sql` adds nullable request lease fields to the external upload checkpoint; apply only after merge. No bytes or existing locators change. The server-only `createDriveUploadService` now joins the Drive transport and persistence primitives:

- Before remote folder/file creation, check the trusted owner/record/settings/entitlement/connection snapshot. Persist folder and intended file ID before creating the respective objects. A new request for the same upload attempt reuses its reservation; it cannot replace an existing live locator.
- A bounded foreground step obtains a five-minute D1 lease on the upload. Every remote step is fenced before and after; checkpoint and publish SQL also compare lease ID and expiry. Parallel requests cannot send concurrent chunks. The existing transport applies its shorter per-request timeouts. An already-issued request may finish; no background task is started. An expired lease cannot advance the checkpoint or publish.
- Decrypt the private resumable session server-side, query the actual acknowledged offset, and return the current offset rather than re-send acknowledged bytes. If the session expires, inspect the preallocated file ID before restarting; an existing file must match the expected size and checksum. A missing target permits resetting the checkpoint and starting a new session with the same ID. First bytes must have the PDF signature. Final metadata must pass the transport digest check and the atomic publication fence. Exact retry after a lost publication response is idempotent.
- The service accepts trusted snapshots and an account-bound adapter, not raw client input. Its digest argument is an expected source digest, not an independently calculated server-side digest. Before public API activation, wire authenticated snapshot construction, bound the HTTP input, calculate/verify source content, handle stale reservations explicitly, and enforce revision-pinned download. Actual OAuth access-token acquisition and provider access fences must be bound to the authenticated connection in that API layer. Provider remains disabled; real-account acceptance pending.

Tests cover acknowledged offsets, lost publication response, lease contention/expiry, revoke during remote transfer, expired session reconciliation and mismatched checksum. No external file deletion is introduced.

## Authenticated external upload HTTP contract (#277)

The new extension routes are gated by the existing admission/device authentication and code-level provider implementation registry. Google Drive remains unavailable in the registry. The existing R2 endpoints and ticket semantics are unchanged.

- `POST /api/orna/v1/pdf/{record_key}/external-upload-start`: JSON containing exactly `upload_id` (UUID), `size_bytes` (5 bytes to 1 GiB) and `sha256` (64 lowercase hexadecimal characters). The owner, record, filename, generation, settings version, active connection and entitlement are resolved on the server. An identical pending upload can be resumed using its original returned upload ID, even if the caller generates a new ID. A mismatched reservation returns a restart-required error containing only the authenticated owner’s old attempt ID; use explicit abandonment as described below.
- `POST /api/orna/v1/pdf/{record_key}/external-upload-step`: binary `application/octet-stream` body of at most 8 MiB; `X-Orna-Upload-Id`, `X-Orna-Upload-Offset` and `X-Orna-Chunk-SHA256` headers. Empty bodies query/reconcile progress, with SHA-256 of the empty body. Nonfinal chunks must be multiples of 256 KiB. Each chunk is independently hashed by the Worker before any provider request. The complete Drive-reported SHA-256 must match the declared expected full-file digest before publication. The Worker also accumulates an independent full-source SHA-256, as described below, and publication requires all three digests to match.
- Return only `{status:"uploading"|"stored",uploadId,offset}`. Never return provider IDs, OAuth credentials or resumable session URLs. Retries use the returned offset. Errors are sanitized; authorization, changed/busy state, integrity, quota, rate limits and transient failures remain distinguishable. The HTTP layer acquires fresh server-side access and binds it to the owner connection/version and active device. The D1 gate checks device owner, official client, lease, verified email and product membership atomically with checkpoint/publication. No migration is needed for this slice.
- Revision-safe reading is now implemented as described below. Before enabling Google Drive, finish extension transport integration, parallel-reader access-token contention and real provider acceptance. No background transfer or deletion is started.

## Revision-pinned external Reader service (#277)

The Drive upload creation explicitly sets `keepRevisionForever=true` and requests `headRevisionId` in the returned metadata. Publication records this immutable content revision in the existing `object_version` column, not the monotonically increasing file metadata version. No schema change is required: no external locators have been created in production. Only Orna-created PDF revisions are pinned; retained revisions count toward the user's own Drive quota. No old revisions are deleted by Orna. Missing revision IDs fail closed.

For every read, the server resolves the actual stored locator and owner connection independently of the default upload provider. It checks Pro entitlement, consent, relevant sync settings, product membership and active device. The Drive adapter verifies the current head revision, SHA-256 and size, then reads the **specific** revision via `files/{fileId}/revisions/{revisionId}?alt=media`. Metadata-only rename does not invalidate the content revision; a changed head, missing object or checksum mismatch does. A concurrent external modification between metadata preflight and the Range request cannot silently substitute another revision. Drive requires retained revisions for revision downloads; see [files.create](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create) and [download revisions](https://developers.google.com/workspace/drive/api/guides/manage-downloads).

- Reuse the existing PDF status, open, open-direct and content endpoints. For external locations, both open endpoints return a private SwordLab reader ticket URL, not a third-party URL. The ticket includes a digest of the locator (not a raw provider ID), in addition to owner, record, device and existing expiry. Old R2 tickets cannot open a new external location, and external tickets cannot follow a moved or replaced locator. R2 direct signing is unchanged.
- Support GET, HEAD, single byte ranges, suffix ranges, correct 200/206/416 semantics and private no-store streaming. Validate provider status, Content-Range, declared and actual byte lengths. Full-file requests may accept an upstream 200 only when the whole revision was requested. Existing metadata/connection/entitlement fences are rechecked before and after upstream operations; an already-started response stream may finish.
- Never fall back to R2 if an external locator is unavailable. Provider changes, revocation, device removal and entitlement loss block subsequent reads. Reader errors contain no provider credentials, raw IDs or session URLs.
- The implementation registry still disables Google Drive. Tests use local D1 and mocked provider responses. Actual provider credentials, client upload/reader integration, independent source digest and stale-reservation recovery remain outstanding; parallel Reader ranges and OAuth refresh contention must be included in live acceptance/performance testing.

## Independent source verification and abandoned uploads (#277)

Migration `0053_orna_external_source_hash.sql` adds source hashed bytes, an encrypted incremental hash state, and the verified complete source checksum. No historical external uploads exist in production. Existing R2 locators/usage and external file bytes are unchanged.

- The Worker independently computes the SHA-256 of the contiguous source bytes it receives, before each newly observed byte is sent to Drive. It persists the encrypted source hash state in the same versioned foreground upload lease; the acknowledged provider offset is a separate checkpoint. The state is encrypted with AES-GCM and its own AAD purpose, bound to the owner, provider, immutable connection, record and attempt. The implementation explicitly pins the already-resolved noble hashes 2.4.0 dependency and uses a versioned serialization of the SHA-256 state (eight words, byte count, partial block); upgrade tests must validate restoration against native SHA-256. No plaintext source block is stored in D1.
- If a provider response is lost, reconcile the provider offset first. A retry overlapping previously hashed bytes does not hash them twice. The first not-yet-hashed suffix is added to the digest, independently of acknowledgement; an offset beyond the hashed prefix fails closed. A restarted remote session can reuse the digest for the same immutable attempt. Any changed replay data must still match the independently computed full digest at Drive completion. A wrong newly received final suffix is rejected before sending. A complete Drive file is never published unless the client's expected digest, independently accumulated source digest, provider-reported digest, size and revision all match, with the atomic D1 source verification guard for Google Drive. The digest attests to bytes received by the service, not to an inaccessible original device file.
- `POST /api/orna/v1/pdf/{record_key}/external-upload-abandon` accepts exactly `{upload_id,confirm:true}`. The authenticated owner may explicitly detach the exact pending attempt if no valid operation lease or live locator exists, even after downgrade or provider revocation. This only deletes the private D1 reservation and encrypted checkpoint. It never calls a provider or deletes files; an ambiguous previously accepted remote copy may remain in the user's account. A new attempt is allowed after abandonment. A conflicting start returns `409 pdf_upload_restart_required` and the owner-bound `uploadId` to enable recovery on another device. The client must not silently abandon an attempt. No scheduled cleanup or background transfer is added.
- Independent digest tests cover overlapping retries, invalid state, lost provider response, bad final suffix, and SQL refusal to publish unverified content. Abandonment tests cover owner/device checks, explicit confirmation, active leases, live locators and downgrade. The registry remains disabled pending extension integration, parallel read performance, and real account tests.
