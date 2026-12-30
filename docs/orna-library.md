# Orna Cloud — library synchronization v1 (Phase 2)

The catalog is separate from the existing [PDF progress protocol](orna-cloud.md).
It stores explicitly saved online PDFs, ordinary webpages, local PDF record
descriptors (including their source file URLs) and user categories. The catalog itself does not store PDF bytes, browser history, credentials or native database contents.
Account reading duration syncs through `reading-activity/sync`. Per-book open counts remain local. Local PDF page progress uses the existing progress API, independently of the file archive preference in commercial Plus and Pro. Local PDF bytes use the separate Sync local PDFs preference (Pro only); legacy gate-off behavior is unchanged.

## Privacy and deployment

Metadata is stored as ordinary JSON in D1; SwordLab can read it. HTTPS protects
transport. No application-layer encryption, recovery key, or new secret is
required. A SHA-256 record identifier is for stable identity, not encryption.
All routes authenticate a verified device bearer and scope every statement
to its user ID. See [device permissions, shelf projection and add-only writes](orna-devices.md). No client-provided user ID is accepted. Responses are uncached.

Existing Orna Cloud users previously opted into progress-only synchronization.
Before the first full library sync, Phase 3 must show the expanded data scope
and obtain confirmation once per account; then call the consent API. This is
not a separate sync mode. New devices of that account need only sign in. Off
blocks all operations. Confirmed disabling pauses sync and retains the account’s catalog and consent state. Account deletion cascades.
The existing progress protocol is unchanged and remains available independently.

Apply additive migration `migrations/auth/0005_orna_library.sql` to AUTH_DB
before deploying the Worker, using the existing production configuration:

```sh
npx wrangler d1 migrations apply swordlab-db-auth --remote
npx wrangler deploy
```

Do not apply to production before PR approval and required CI success. The
migration adds two tables only; existing account, settings and progress data
are untouched. A Worker rollback does not require dropping these tables.
Phase 3 client rollout is separate. Update the plugin privacy text before
shipping it; the website policy already describes the expanded consent.

## Schema

- `orna_library_state`: user ID, consent version/time, monotonically increasing
  account sequence. A missing row means full-library consent has not been given.
- `orna_library`: user ID + record key (primary key), JSON payload (NULL means
  deleted), record revision, account sequence (unique per user), mutation UUID
  and server update time. Migration 0019 adds nullable JSON `field_times` for independent UTC operation timestamps. Record and category rows share one change stream.

The sequence index makes a first-device restore and incremental pulls the same
operation. A record or category may be updated during pagination; its latest
row moves forward in the stream and is returned by a later page. Clients must
upsert by key and advance the cursor only after committing the page locally.
There is no append-only history. Tombstones are retained during active sync to prevent stale devices from silently resurrecting deleted items.
Operational limits: 20 changes/records per request, 8,192 UTF-8 bytes per payload,
192 KiB maximum push body. A new active record at quota is rejected,
but existing rows can still be modified/deleted.

The effective Plus plan
limits the account to 1,000 active record rows (all sources;
categories and tombstones are excluded). An insert or explicit resurrection
consumes a slot, while edits, idempotent retries and deletes do not. A downgrade
above quota does not delete records or block their edits or deletions. The
record count and CAS mutation execute in the same D1 transaction, so simultaneous
devices or changes within a batch cannot oversubscribe the last slot. Paid Plus
takes precedence over an overlapping trial; an active complimentary Pro grant raises Plus to Pro, and a complimentary Plus grant is subject to the same quota as paid Plus. A scheduled Pro-to-Plus downgrade
retains Pro until its effective time. Pro and active Pro trials have no
plan-specific record limit. There is no 5,000 total-row limit for paid/trial/granted accounts: tombstones and categories
never exhaust the active-record allowance, and progress has no separate lifetime
record ceiling. Request/batch/payload and revision protections remain in place.
No tombstones are deleted and no additional migration is required.

## HTTP contract

All operations are POST JSON under `/api/orna/v1/library/`, authenticated with
`Authorization: Bearer <device token>`. The table describes full catalog sync.
Both grants can also use the [shelf view and sparse reading observations](orna-devices.md#recording-a-reading-session)
on the same list and push routes.

| Endpoint | Request | Response |
| --- | --- | --- |
| consent | `{"version":1}` | `{"version":1}` (idempotent; after explicit confirmation) |
| list | `{"after":0}` | `{"records":[row,...],"next_cursor":number,"has_more":boolean}` |
| push | `{"changes":[change,...]}` | `{"results":[{"key":key,"status":status,"record":row or null},...]}` |

`row` includes key, payload, revision, sequence, mutation_id, updated_at
(server Unix milliseconds), nullable field_times and optional PDF metadata. List starts at cursor 0 for an empty device; use
next_cursor for subsequent pages, continue while has_more, and persist the
cursor for future incremental sync. Do not advance the pull cursor based on a
push response (it could skip unseen changes from another device).

Both `change` and `row` support an optional top-level `last_read_at` for live
records. Send a positive safe-integer UTC Unix millisecond timestamp for an
actual read. Omit it when unknown. Categories and tombstones reject this field.
It stays outside the payload and the public `field_times` map, so older clients
can still read and edit records. Deploy the server before sending this field.

For the same key and `created_at`, an accepted CAS write keeps the greater of
the stored and submitted read times. An older client can omit the timestamp
without erasing it. A conflict returns the current row for normal rebasing.
The server keeps the submitted timestamp alongside the winning value in the
existing JSON column for exact retries. A replay with a different submitted
timestamp conflicts. Deletion, re-enrollment with a new `created_at`, and a
cloud reset discard the old value. Page position and editable field clocks
are independent of reading recency.

`change` contains key, payload, base_revision, mutation_id (UUID v4),
and optional field_times or deleted_at (for a tombstone only). For a record the allowed timestamp keys are title,
category_id and reading_status; for a category only name. Each timestamp is a
positive safe-integer Unix UTC millisecond value. Missing values are unknown;
never substitute server receipt time. The map is persisted with the CAS row
and returned on pulls. Legacy writes without the map retain the old CAS policy
and clear unknown timestamps. Tombstones have no public field_times. A timed delete carries a positive
UTC millisecond deleted_at, stored internally in the existing field_times JSON
column and returned separately. Its exact retry includes that timestamp.
Ordinary edits cannot recreate a timed tombstone: re-enrollment of an online
record requires a strictly later created_at and the confirmed tombstone CAS
revision. Equal times favor deletion. Categories are recreated with a new UUID.
An older delete cannot remove a genuinely later re-enrollment, and an older
or untimed delete cannot erase an existing timed tombstone's ordering fence.
Legacy untimed requests retain the existing CAS behavior for untimed rows.
No additional database migration is needed. Clients merge
individual fields before rebasing on a confirmed revision. No clock calibration
or additional generation mechanism is used.
base_revision 0 creates a new row; nonzero compares the existing revision in
SQL. A successful mutation increments revision and receives a new sequence.
The same mutation ID + revision + canonical payload and field_times retry returns applied
without modifying the row. A stale or competing mutation returns conflict and
the current row; an unknown key on update/delete returns conflict + null.
An explicit re-add can use the observed tombstone revision with a new mutation.
A quota rejection returns quota + null for a new row, or quota + the current tombstone for a blocked resurrection. Never retry a conflict blindly against
a newer revision. All batch writes, reads and mode checks are one D1 transaction.
Sequence gaps from rejected/retried writes are allowed.

HTTP 400: malformed request or invalid cursor; 401: sign in; 403:
library_consent_required; 409: sync_mode_inactive; 503: temporary failure.
Unknown paths/methods return 404/405. No raw exception or payload is logged.

## Payload and identity

Record example:

```json
{
  "kind": "record",
  "source": "online_pdf",
  "url": "https://example.com/book.pdf",
  "local_id": null,
  "content_hash": null,
  "title": "Example book",
  "category_id": null,
  "reading_status": "reading",
  "created_at": 1796000000000
}
```

All fields are required. Source is online_pdf, web or local_pdf. For online
PDFs and webpages, use canonical HTTP(S) URL (no credentials, no PDF fragment,
max 4,096 characters), local_id/content_hash null. A web URL may include a
fragment. For local_pdf, url is a canonical absolute file:// PDF source URL (or null for legacy/unlinked records), local_id is a stable UUID v4,
content_hash is a SHA-256 base64url value or null. The source path is private account-scoped catalog metadata; the server never opens it.
The client restores the original source path from the synced catalog. With
local PDF storage enabled, it prefers an available cloud copy and falls back
to the original local source; the API does not guarantee that the source
file is accessible on another device. Title is 1–1,024 trimmed characters, category_id is category UUID or
null (Uncategorized), reading_status is unread/reading/finished, created_at
is a nonnegative integer Unix milliseconds. Category payload:

```json
{"kind":"category","id":"4fe2c715-9ba0-4b26-9690-78e744a421a1","name":"Books"}
```

Name is 1–128 trimmed characters; IDs are UUID v4. Deletion payload is null.
The client computes the key as base64url SHA-256 of UTF-8
JSON.stringify(["orna-library-v1", userId, type, identity]). For a category
type is "category", identity is its UUID; for a record type is source,
identity is canonical URL for online sources or local_id for local_pdf.
The Worker independently verifies keys for nondeleted rows. This avoids
duplicates for the same online URL within an account and prevents a device
from changing a row's identity in place. The separate legacy progress key
and CAS remain unchanged.

Category deletion and record reassignment are separate mutations (not a server
cascade); clients must handle missing/deleted categories as Uncategorized,
even if changes arrive in separate pages, and reconcile dependent records.
An empty local library is not a deletion intent. Only explicit locally
recorded deletes with a known revision may create a tombstone. Phase 3 must
restore the remote catalog before uploading existing local records and retain
unsent edits on failure. Existing hash-only progress rows cannot reconstruct
URLs; re-enrolling/importing the original record restores its matching progress.

### PDF metadata and cover synchronization

Migration 0011 adds account-scoped PDF metadata (page_count and private R2 JPEG reference). Metadata updates advance the library sequence without changing the record CAS revision. Library list advertises pdf_metadata_supported and includes a pdf_metadata sidecar for known PDFs; existing payload shape is unchanged. Authenticated POST /api/orna/v1/pdf-metadata/:key fills missing page_count and/or a base64 JPEG (maximum 128 KiB). GET /api/orna/v1/pdf-metadata/:key/cover returns the private thumbnail. Both require enabled Cloud Sync, catalog consent, and a live PDF record, independently of full PDF upload preferences. Deletion or disabling sync removes the pointer and queues the immutable object for garbage collection. Account storage usage includes committed JPEG bytes.

## PDF highlights

Apply `migrations/auth/0054_orna_pdf_annotations.sql` to AUTH_DB before deploying
the Worker. This migration adds one nullable `annotations` text column to
`orna_library`. Existing rows start with NULL. No new table, index or backfill
is required. Roll back the Worker without dropping the column.

A signed-in extension with active Cloud Sync may read and write highlights on
its own live online or local PDF records. Uploading the PDF file is optional.
The API never creates a catalog record. It does not change the PDF, progress,
catalog payload, revision, sequence or metadata export cursor. The metadata
export format does not include highlights. A catalog tombstone erases the
document. Deleting the row, including through a full account clear, removes it
as well. Renaming a book preserves its highlights.

Use `GET` or `PUT /api/orna/v1/annotations/{libraryKey}` with the existing
extension bearer and `X-Orna-Reset-Version` semantics. Send
`X-Orna-Record-Created-At` with the catalog payload's original integer
`created_at` (required for PUT and checked when supplied for GET). This
distinguishes an old local cache from a freshly re-added URL. Fetch only on
document open, in parallel with page rendering. List and push do not include
annotation data.

GET returns `{"version":0,"items":[],"fingerprint":null}` for a PDF that has
never been annotated. PUT accepts the complete JSON document with the
last observed version, for example:

```json
{
  "version": 0,
  "fingerprint": "42579f870518429990ce8ddeb3cc4891",
  "items": [
    {
      "id": "abb5cae4-ea44-413a-8903-99df872190ba",
      "color": 1,
      "rects": [[4, 28, 92.5, 95, 105]]
    }
  ]
}
```

Use the PDF.js fingerprint (16–128 hexadecimal characters). A highlight uses
one unique UUID v4, a color index from 0 to 3, and 1–512 rectangles. Each
rectangle contains the one-based page (up to 10,000,000) and ordered
`x1,y1,x2,y2` in PDF coordinates, each finite within ±10,000,000. No selected
text, notes or extra fields are accepted. Both the request and the stored
document are bounded to 32,768 UTF-8 bytes, with at most 100 highlights.
Exceeding a size/count limit returns HTTP 413 `annotations_too_large`.

A successful PUT returns the committed document with its version incremented.
Use `items: []` to clear a PDF while preserving the version and fingerprint.
Stale PUTs return HTTP 409 with `error: "annotations_conflict"` and the
current `version`, `items` and `fingerprint` at the top level. Reapply pending
edits by highlight ID before retrying. Do not replay old edits on
`annotations_record_changed` or `annotations_fingerprint_mismatch` (409).
GET consumers must check the fingerprint before painting. Missing, deleted,
non-PDF and other users' records return 404 `annotations_not_found`.
Cloud Sync and reading-reset failures use the existing 409 responses.
