# Orna Cloud — PDF progress sync v1

## Scope and consent

Reuse the SwordLab Worker and verified extension bearer credentials.
Local-first, explicit opt-in through the Orna product-specific Cloud Sync setting. Only
explicitly saved online PDFs with identical normalized URLs can be matched. With catalog consent, the client also matches local PDF progress through the stable account-scoped local UUID. For commercial Plus and Pro, the local_pdf_progress_sync settings flag enables progress independently of the local file archive opt-in. Gate-off legacy settings still couple local progress to Sync local PDFs.
Do not upload URLs (including file paths), titles, covers, content, categories,
browser history, credentials or reading duration. Webpages have no PDF progress. The server stores the last page, not the furthest page.
An account-scoped SHA-256 key is a pseudonym, not encryption or anonymity:
the service could guess known URLs. Do not describe this as end-to-end encrypted.

## D1 schema

Migration `migrations/auth/0003_orna_progress.sql` adds a product-scoped
`orna_progress` table in the existing AUTH_DB. This allows an atomic foreign
key cascade on account deletion without duplicating users or coordinating two
databases. No new D1 binding, R2, KV or Durable Object is necessary. If product
load later warrants a dedicated D1 database, migrate with explicit deletion
and account lifecycle coordination.

| Field | Meaning |
| --- | --- |
| user_id | Verified SwordLab user ID, FK to user.id, cascade on delete |
| record_key | Base64url SHA-256 of UTF-8 JSON.stringify(["orna-progress-v1", userId, normalizedPdfUrl]); 43 characters |
| page | One-based PDF page (1..10,000,000) |
| revision | Server-assigned monotonically increasing per-record revision |
| device_id | Random installation UUID v4 (not a hardware fingerprint) |
| mutation_id | UUID v4 for the last accepted change, retry detection |
| updated_at | Server Unix milliseconds, receipt time |
| operation_at | UTC Unix milliseconds of the actual reading action, nullable for old rows |

Composite primary key (user_id, record_key), WITHOUT ROWID. One current row
per PDF per user, no append-only history. There is no separate lifetime progress-row ceiling for entitled users.
The Plus active library quota is enforced independently. Maximum 20 distinct
records per request. No cross-user lookups. Account deletion
removes rows; local record removal does not erase cloud copies. Turning Cloud Sync off pauses synchronization; existing account catalog, progress, consent, PDF archives and thumbnails remain stored.

## Wire protocol

POST /api/orna/v1/progress/pull with {keys:[key,...]} returns
{records:[{key,page,revision,device_id,mutation_id,updated_at,operation_at},...]}.
Missing keys are omitted; no enumeration of another device's library.
POST /api/orna/v1/progress/push with
{changes:[{key,page,base_revision,device_id,mutation_id,operation_at},...]} returns
{results:[{key,status,record},...]}. status: applied, conflict, quota.
base_revision=0 creates only if absent. Updates compare the last known
revision in SQL; a successful write advances it by one. Identical retry of the
last mutation returns applied without advancing; a later intervening write
returns conflict. Each bounded batch is atomic. A smaller page is valid.
Resolve by actual reading-operation UTC milliseconds, not max(page) or
server arrival time. When both operations have timestamps, CAS writes must
also be strictly newer; the already committed operation wins equal-time ties.
The client can rebase a genuinely newer local action on a confirmed revision.
Assume device clocks are accurate enough; no calibration or timezone adjustment.
Migration 0017 leaves older rows with unknown operation time. Older clients
may omit operation_at during rollout; those writes use the prior CAS policy. Client must apply downloaded pages with the native
restore guard, so a stale Edge snapshot does not overwrite them.
A stable local ID or filename is not sufficient to match local files across
devices; content hashing with explicit file access is a separate feature.

All calls require Authorization: Bearer <extension token>. Identity is
derived from the token, not request data. JSON only, bounded bodies, strict
field validation, no caching. 401 means sign in, 400 invalid payload, 503
temporary failure. Worker uses D1 primary by default; no stale read replica.
Production: apply the additive migration to the configured AUTH_DB, then
deploy the Worker using the existing generated auth config. Do not overwrite
production bindings with preview config. Confirm real extension sign-in and
two-device sync before enabling for users. Roll back code without dropping
progress rows. Existing auth migration/configuration remains unchanged.

## Orna product settings and sync mode

SwordLab sign-in lands at `/console/` (product catalog). Select Orna to enter
`/console/orna/`. Shared account identity is managed separately at
`/account/?view=profile`. The product console is intentionally extensible. A verified web session
can read/update `GET/POST /api/products/orna/settings` (POST requires same
Origin). POST accepts a supported `sync_mode` plus both boolean fields
`sync_local_pdfs` and `store_online_pdfs`. Legacy mode-only enable requests preserve
existing PDF preferences. Disabling requires `confirm_disable: true` and the
last observed `expected_updated_at`. A stale or unconfirmed disable returns 409;
the settings CAS changes the mode without deleting account data. The current web UI also
includes the last observed version on other writes to reject stale tabs. An authenticated extension bearer token can read and update
`GET/POST /api/orna/v1/settings`. Both return authenticated user ID, sync mode,
PDF storage preferences, update time and provider availability. Responses are not cached.

For extension writes, first read the settings and submit the complete desired
settings with the observed `expected_updated_at` (null for an absent row).
For example, to enable online PDF storage:

```json
{
  "sync_mode": "orna_cloud",
  "sync_local_pdfs": false,
  "store_online_pdfs": true,
  "online_pdf_preference": "cloud",
  "expected_updated_at": 123456
}
```

The bearer token determines the owner; supplying a user ID or unknown fields
is rejected. Invalid settings return 400, unauthenticated requests 401, and
a stale version 409. Read again after a conflict before retrying. A confirmed
disable still requires `confirm_disable: true` and the observed version;
no D1 or R2 data is removed as a result of disabling. Test clients should preserve
unrelated settings and never disable sync merely to configure PDF storage.


Migration `0004_orna_settings.sql` adds one Orna settings row per user with user_id (PK/FK,
cascade delete), sync_mode (CHECK constraint), and updated_at (Unix ms).
Missing rows mean off. Existing local opt-ins do not silently enable the new
product-specific setting. Reading records always sync through Orna Cloud when enabled.
Google Drive and Dropbox are planned only for PDF file storage, not reading-data
synchronization, and are unavailable until authorization and adapters ship.

The native progress endpoints reject inactive Orna Cloud with HTTP 409.
Mode check and progress operations share the same D1 transaction. The plugin
reads the mode each cycle; unavailable/unknown settings never fall back to
the native provider. Mode changes reset the local revision baseline; changing
accounts on an associated installation requires explicit device attachment.
Confirmed disabling deletes cloud progress and library data, not local data. Apply migration 0004 before Worker
deployment, then release the updated extension. Existing Orna users must select
Orna Cloud in the management page to resume synchronization.

The authenticated SwordLab user ID identifies the owner of the Orna product
settings; it does not make Cloud Sync a shared SwordLab account preference.
Other products own their separate settings modules, routes and tables.

### PDF storage preferences

The Cloud Sync sidebar page contains separate Cloud usage, Sync mode and PDF settings cards.
The product management pages retain the website navigation, with Console marked active.
Features unavailable on the current plan show a lock hint beneath their description;
eligible features do not show entitlement hints. Preferred PDF URL is nested under
Store online PDFs and is shown when online PDF storage is enabled.
Migration `0006_orna_pdf_storage.sql` adds two independent boolean preferences
(default false for existing and new accounts). Off disables the controls but
preserves their values; clients must require an active provider before acting
on either preference. Turning either PDF switch off is not a deletion request. Apply migration
0006 to AUTH_DB before deploying this Worker.

These fields express consent only. The extension and authenticated private
object storage upload/read pipeline must be implemented before PDF file sync
can take effect. No PDF bytes are uploaded by this settings endpoint.

## Full library synchronization

The separate [library sync v1 API](orna-library.md) extends the progress-only
scope with explicit expanded consent and recoverable metadata. It leaves all
existing progress operations and keys unchanged.

## Orna Reader account preference

Apply additive migration `0043_orna_reader_preference.sql` before deploying this API.
The Console Reader page reads and updates the account preference independently
of Cloud Sync. The existing authenticated settings GET also returns
`reader_enabled` and `reader_preference_updated_at`. A missing preference is false (Edge default).
Chrome always uses Reader for enrolled PDFs, regardless of plan. The legacy
`reader_entitled_until` field is returned as an unrestricted safe integer for
already deployed clients; new clients do not use it.
The Console POST accepts only `reader_enabled` (boolean) and
`expected_reader_updated_at` (null or the last reader preference version).
All activated accounts may write. The database checks the preference version
atomically. Plan changes preserve the saved preference. No Cloud Sync state
or reset/version is modified.
The extension must separately verify its runtime browser and capability; the
Console browser is irrelevant. Chrome release remains gated by Orna #267.
