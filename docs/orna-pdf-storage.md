# Orna PDF storage

The authenticated, consented catalog record and corresponding per-account storage preference authorize archive access: Store online PDFs for online sources, Sync local PDFs for local sources. Local catalog keys derive from account and stable local UUID, never the device path. Both sources use the same private storage API and usage accounting. All users share one private R2 bucket, `orna-storage` (binding `ORNA_STORAGE`). Keys use `<user-id>/<catalog-key>/<unique-generation>/<display-title>.pdf`; separators/control characters and overly long titles are sanitized. A stable catalog key prevents same-title collisions, and unique generations prevent concurrent copies from overwriting one another. D1 tracks the live object and an object journal. Rename copies bytes to the new title, commits the pointer using catalog revision and prior-pointer CAS, then deletes the superseded key. Interrupted copies and deletes are retried by the hourly garbage collector. Cloud Sync disable prevents issuing new URLs immediately but retains catalog pointers and files; pending uploads cannot commit while synchronization is disabled.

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
- Legacy Orna 0.0.16 compatibility only: PUT same path (32 MiB), POST .../open and GET/HEAD .../content. New clients never use those data paths.
- POST /api/orna/v1/pdf/:key/open: returns a private native-reader URL with a two-hour, record-scoped ticket bound to the verified extension session. No account bearer in the URL. Revocation of the session or storage setting blocks subsequent legacy Worker reads.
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
