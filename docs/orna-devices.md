# Orna device API

All clients use `/api/orna/v1/`. The authenticated device determines permissions. Neither a platform string nor a version header authorizes an operation. A reader grant cannot access the full sync log, settings, billing or general uploads. All shelf operations require active cloud access, consent, a verified account and a device lease. AUTH_DB migration 0055 enables delta checkpoints. Without a committed shelf revision the same API returns full pages with a null version. Replace internal app installations in the same rollout. There is no fallback endpoint.

| Method | Path | Contract |
| --- | --- | --- |
| POST | `account/token` | The installed extension presents its pinned client ID, authorization code, redirect and PKCE verifier. The native client uses `client_id=orna-ios-v1`, `grant_type=password`, email, password and platform (ios or ipados). Both issue the same device credentials. |
| POST | `account/refresh` | Persist the proposed pair before submitting client_id, refresh_token, next_access_token and next_refresh_token. Only the identical proposal is replayable. |
| POST | `account/logout` | Revoke by client_id and refresh_token, including after cloud rights expire. |
| POST | `account/heartbeat` | An empty object checks the lease. Request `{"view":"shelf"}` for access, reset and checkpoint information. |
| POST | `library/list` | Use the [sync log](orna-library.md) or request the shelf projection below. Both read the same catalog and sequence. |
| POST | `library/push` | Use catalog changes. The add-only option is described below. |
| POST | `progress/push` | Send changes keyed by progress_key. A generation-bound change also includes record_key and created_at. |
| GET | `pdf-metadata/{key}/cover` | Return the current cover. |
| GET, HEAD | `pdf/{key}/content` | Supports ranges. Validate X-Orna-File-Version and byte length before reusing an original. |
| PUT | `pdf/{key}` | Upload a PDF or atomically add its record and original. |

## Reading a shelf

Send `view: "shelf"` in the JSON body of library/list with either a single key or an after cursor, initially zero. The projection is available to both grants and required for reader grants. It includes web records, PDF metadata, available originals and positions without device paths or storage credentials. A web record has no progress key.

Use the first page's shelf_version, shelf_scope and catalog_cursor as the checkpoint. For deltas supply scope, since and after from that checkpoint. A shelf revision counts committed catalog and progress changes. It ignores reading-time updates and failed CAS attempts. A sequence can skip numbers. Apply removals and resolve progress_hints by key. Discard a partial delta and reload from zero unless the entire revision gap is accounted for. Pages contain at most 80 entries and hints at most eight positions.

Send X-Orna-Reset-Version when writing or reading media. Bind media to X-Orna-Record-Created-At. Bound progress writes carry one change with the session device_id, progress key, book record_key, original created_at, operation_at, page, mutation_id and base_revision. Read the single result from results. An old observation cannot update a re-created record. A page beyond the known count returns page_count_mismatch. Neither the archive location nor web cookies belong in an external URL request.

## Add-only writes

Both grants can set `X-Orna-Create-Only: 1`. This is mandatory for reader additions. Keep a pending operation bound to its account, device, reset generation and original time.

- For a link use the ordinary changes envelope with one unread record, base_revision zero and a UUID mutation_id. Omit key to let the server compute it from the canonical URL. Web URLs keep fragments. Online PDFs require HTTPS and drop fragments. Send no local path or signed URL. The result includes key and status (applied, conflict for a duplicate, or quota). A stale deletion returns record_unavailable.
- For a new local original use the single-request PUT with application/pdf, X-Orna-Record-Created-At and percent-encoded X-Orna-Title. Limit 32 MiB. Derive local_id from the first 16 SHA-256 bytes of the file with UUID v4 and variant bits set. Use the standard account-scoped library key. The server verifies the bytes and key. Pro, local sync, Orna Cloud and capacity are required. The Worker stages the file, rechecks authorization and commits the pointer with the record in the same D1 transaction. The response includes status stored, key and a created boolean.
- Duplicate adds preserve the title, category, archive and progress. Do not turn a conflict into a general update. The user can retry transient failures after checking the shelf. Never replay a stale operation with a new timestamp.
