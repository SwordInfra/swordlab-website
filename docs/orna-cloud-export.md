# Orna Cloud data portability

Orna Console → Data Management → Download cloud data provides a self-service
copy of the authenticated owner's cloud reading metadata. It works for Free,
Plus and Pro, including retained data after entitlement loss and Cloud Sync Off.
It is not Cloud Sync, a backup/restore system, or an entitlement upgrade. The
ordinary sync and PDF APIs keep their existing authorization checks.

The JSON file contains active cloud records, categories, reading status and
synchronized page progress and global daily reading activity. It does **not** include PDF originals, cover images,
unsynced device-local data, local reading-duration/open-count statistics, deleted
catalog rows, credentials, device identifiers or billing data. It may include
private URLs and local PDF source paths previously synced to Cloud, so handle the
file as personal data. There is no import/restore action. Existing privacy contact
channels remain available for broader data requests. Orna #263 removes manual
local backup/import now that this export is available and verified in production; Cloud Sync remains optional.
Local-only data cannot be recovered after browser storage loss once that change
is released.

## Portable JSON v1

```json
{
  "format": "orna-cloud-metadata",
  "schema_version": 1,
  "exported_at": "2026-12-12T00:00:00.000Z",
  "catalog": [],
  "progress": [],
  "reading_activity": []
}
```

`catalog` contains `{key, payload, updated_at, progress_key?}`. Payloads use the
record/category fields documented in [library synchronization](orna-library.md).
`progress_key` is the matching account-scoped progress hash for PDF records, when
an identity is available (online canonical URL or `local:` + stable local UUID).
It is omitted for webpages. `progress` contains `{key,page,updated_at,operation_at}`;
`operation_at` may be null when unknown. Unmatched progress remains present with
its hash and page; no title or URL is inferred. All timestamps other than
`exported_at` are Unix milliseconds. Keys are pseudonymous identifiers, not
secrets. The three arrays can be empty; no arbitrary record/category count limit or
old extension backup format limit is imposed. Unknown fields are not exported. `reading_activity` contains only `{date, read_seconds}` materialized daily summaries; no document, device, receipt, or per-session detail.

## Security, consistency and limits

- The web session must be valid and email verified. Same-origin POST only; the
  owner is derived from the session, not request data. Starting a download
  explicitly verifies the current password using Better Auth. Five attempts
  per account per ten-minute window; no raw password or export content is logged.
- `POST /api/products/orna/data/v1/export` with `{password}` returns format,
  version, export time and an opaque signed `next` cursor. Subsequent POSTs to
  `/page` with `{cursor}` return `{section,items,next}`. Every page checks the
  current web session, owner/session binding, signature, original 15-minute
  expiration and snapshot revision. No R2 access, public URLs or temporary
  server-side export files. All API responses are `no-store`.
- Additive migration `0041_orna_cloud_export.sql` introduces an account-scoped
  revision and rate limit table. Triggers advance the revision on catalog and
  progress inserts, updates and deletes. Reading activity batches advance the revision in the same transaction. Each keyset page (50 items) reads the
  revision and metadata in one D1 batch transaction. A changed revision rejects
  the export, rather than mixing snapshots or silently skipping rows; retry
  after sync settles. Changes after the last successful page do not change the
  completed snapshot. Other accounts' mutations do not invalidate it.
- Browser accumulates bounded JSON chunks and creates a download only after all
  sections have completed. Cancel, logout, expiry, network failure or concurrent
  edits produce no partial file. Worker memory is bounded by one page; total
  browser memory and elapsed time still scale with metadata size. An exceptionally
  large/continuously changing library may require retry; no unlimited-size
  guarantee. Tokens remain in memory only and are not written to browser storage.

## Deployment and verification

After approval and green CI, apply the additive migration to AUTH_DB before the
new Worker (`npx wrangler d1 migrations apply swordlab-db-auth --remote` using
the approved deployment configuration). Existing rows need no backfill and
no source data is deleted. A Worker rollback can leave the additive table and
triggers in place. Verify on isolated accounts: Free with retained data, active
paid user, Off, empty library, password failure and two-account isolation. Do
not use real customer data for acceptance. No new secrets are required.

## Explicit clearing

Export is temporarily unavailable while the owner is clearing reading data.
Pre-clear cursors are invalidated. See [clearing reading data across devices](orna-cloud-clear.md).
