# Orna device API

All clients use `/api/orna/v1/`. The authenticated device determines permissions. Neither a platform string nor a version header authorizes an operation. A reader grant cannot access the full sync log, settings, billing or general uploads. All shelf operations require active cloud access, consent, a verified account and a device lease. AUTH_DB migration 0055 enables delta checkpoints. Without a committed shelf revision the same API returns full pages with a null version. Replace internal app installations in the same rollout. There is no fallback endpoint.

| Method | Path | Contract |
| --- | --- | --- |
| POST | `account/token` | The installed extension presents its pinned client ID, authorization code, redirect and PKCE verifier. The native client uses `client_id=orna-ios-v1`, `grant_type=password`, email, password and platform (ios or ipados). Both issue the same device credentials. |
| POST | `account/refresh` | Persist the proposed pair before submitting client_id, refresh_token, next_access_token and next_refresh_token. Only the identical proposal is replayable. |
| POST | `account/logout` | Revoke by client_id and refresh_token, including after cloud rights expire. |
| POST | `account/heartbeat` | An empty object checks the lease. Request `{"view":"shelf"}` for access, reset and checkpoint information. |
| POST | `library/list` | Use the [sync log](orna-library.md) or request the shelf projection below. Both read the same catalog and sequence. |
| POST | `library/push` | Use full catalog changes, a reading observation or an add-only change. |
| POST | `reading-activity/sync` | Request account summaries or submit an idempotent batch of daily seconds. |
| POST | `progress/push` | Send changes keyed by progress_key. A generation-bound change also includes record_key and created_at. |
| GET | `translation/config` | Retrieve the current account’s DeepSeek configuration only for explicit translations. Reader grants require X-Orna-Reset-Version and active shelf access. Keep the key in the native client and out of web content, caches and logs. Configuration changes remain restricted to the console. |
| GET | `annotations/{key}` | Read the shared PDF highlights. Reader grants require X-Orna-Reset-Version and X-Orna-Record-Created-At, a live accessible PDF and a matching device session. Match the fingerprint before displaying marks. Reader grants cannot modify highlights. |
| GET | `pdf-metadata/{key}/cover` | Return the current cover. |
| GET, HEAD | `pdf/{key}/content` | Supports ranges. Validate X-Orna-File-Version and byte length before reusing an original. |
| PUT | `pdf/{key}` | Upload a PDF or atomically add its record and original. |

## Reading a shelf

Send `view: "shelf"` in the JSON body of library/list with either a single key or an after cursor, initially zero. The projection is available to both grants and required for reader grants. It includes web records, PDF metadata, available originals and positions without device paths or storage credentials. A web record has no progress key.

Each page has `records` and `categories`. Each category has a catalog `key`, UUID string `id` and `name`. Join records by nullable `category_id` after loading every page. A category-only page can have more pages. Records expose `reading_status` (unread, reading or finished), nullable `reading_status_at` and `last_read_at` in epoch milliseconds. The status time is the current field clock. A local PDF carries its opaque UUID `local_id` and a null URL. Other records have a null local ID.

Use the first page's shelf_version, shelf_scope and catalog_cursor as the checkpoint. For deltas supply scope, since and after from that checkpoint. A shelf revision counts committed catalog and progress changes, including category edits and per-record reading observations. Account totals and failed CAS attempts leave it unchanged. A sequence can skip numbers. Apply removed_keys to both collections and resolve progress_hints by key. Discard a partial delta and reload from zero unless the entire revision gap is accounted for. Pages contain at most 80 entries across both collections and hints at most eight positions.

Send X-Orna-Reset-Version when writing or reading media. Bind media to X-Orna-Record-Created-At. Bound progress writes carry one change with the session device_id, progress key, book record_key, original created_at, operation_at, page, mutation_id and base_revision. Read the single result from results. An old observation cannot update a re-created record. A page beyond the known count returns page_count_mismatch. Neither the archive location nor web cookies belong in an external URL request.

## Recording a reading session

Either grant can submit a sparse PDF observation to `library/push` even when the page has not changed. Include `X-Orna-Reset-Version` and `X-Orna-Record-Created-At` for the observed edition. Omit `X-Orna-Create-Only`. Send exactly one change containing `key`, a lowercase UUID v4 `mutation_id`, `last_read_at` and `reading_started_at`. Times are positive integer epoch milliseconds. Keep the mutation and event times stable on retries.

Always send `reading_started_at`. Use explicit null until the first qualifying forward page turn or 30 seconds of active reading. Then keep that first event time for the rest of the session, including later samples and coalesced offline uploads. A non-null start must be at or after the edition's creation and at or before `last_read_at`.

The shared catalog CAS preserves the latest read time. It promotes unread to reading only if `reading_started_at` is strictly newer than the status clock, using that first event as the new clock. A manual reset at second 35 therefore wins over a start at second 30 even when the latest sample is at second 45. A finished record stays finished. Each applied result includes `key`, `status`, `last_read_at`, `reading_status` and `reading_status_at` after merging. A stale edition returns `record_unavailable`. This operation leaves the page and its revision untouched.

Both grants use `reading-activity/sync` with the account reset header. Send `date` (YYYY-MM-DD) to read summaries and the activity `reset_version`. To submit measured seconds include that version, a fresh `mutation_id` and `deltas` with up to 31 distinct date/seconds pairs. Retry the identical batch until the response acknowledges its mutation ID in `ack`. Discard pending seconds on an activity reset and reload the totals.

## Add-only writes

Both grants can set `X-Orna-Create-Only: 1`. This is mandatory for reader additions. Keep a pending operation bound to its account, device, reset generation and original time.

- For a link use the ordinary changes envelope with one unread record, base_revision zero and a UUID mutation_id. Omit key to let the server compute it from the canonical URL. Web URLs keep fragments. Online PDFs require HTTPS and drop fragments. Send no local path or signed URL. The result includes key and status (applied, conflict for a duplicate, or quota). A stale deletion returns record_unavailable.
- For a new local original use the single-request PUT with application/pdf, X-Orna-Record-Created-At and percent-encoded X-Orna-Title. Limit 32 MiB. Derive local_id from the first 16 SHA-256 bytes of the file with UUID v4 and variant bits set. Use the standard account-scoped library key. The server verifies the bytes and key. Pro, local sync, Orna Cloud and capacity are required. The Worker stages the file, rechecks authorization and commits the pointer with the record in the same D1 transaction. The response includes status stored, key and a created boolean.
- Duplicate adds preserve the title, category, archive and progress. Do not turn a conflict into a general update. The user can retry transient failures after checking the shelf. Never replay a stale operation with a new timestamp.

## Share destinations

Use the same `library/list` endpoint with `view:"share"` and either `web_key` plus `pdf_key`, or `local_key`. These are account-scoped library keys. The response contains `reset_version`, `shelves` (ID, name and count, with null for uncategorized) and a nullable `existing` entry (key, title, created_at and category_id). The exact webpage takes precedence over the PDF without its fragment. No URL, progress or file bytes travel in this lookup.

For an add-only link, set `payload.category_id`. For a local upload, set `X-Orna-Category-ID`. A null ID or absent upload header means uncategorized. Choose an active category owned by the user or supply a fresh lowercase UUID v4 with its UTF-8 percent-encoded `X-Orna-Category-Name`. Names must be unique ignoring case and have 1–40 UTF-16 units after trimming. The default name 未分类 is reserved. The category and record commit together. A duplicate, quota failure or stale write cannot leave an empty category.

Moving an existing record requires an explicit selection. Send `library/push` with the reset and creation headers, **without** the add-only header. Send one change containing only `key`, `mutation_id`, `from_category_id` and `category_id`. Use null for uncategorized. The new-category header works here too. The response includes only key and status. A stale source category returns `conflict`. A retry at the destination returns `applied`. A stale edition returns `record_unavailable`. A deleted or unavailable destination returns `category_unavailable` and a duplicate name returns `category_name_taken`. The move preserves the book title, reading status, progress and archive.
