# Orna mobile reading API

The iOS and iPadOS client uses a separate device audience at `/api/orna/v1/mobile/`. It shares the existing online device limit, effective plan, PDF storage, library and page records. The PDF-only client sends `X-Orna-Mobile-Version: 2`. Share-enabled clients send `X-Orna-Mobile-Version: 3` on SwordLab mobile API requests only. Do not change the extension callback allowlist.

- `POST session` accepts email, password and platform (`ios` or `ipados`). It verifies an existing SwordLab account through Better Auth and checks activation, Plus or Pro sync rights, cloud mode, consent and device capacity. No web session cookie goes to the client.
- `POST refresh` accepts refresh_token, next_access_token and next_refresh_token. Save both new random tokens before submitting so a lost response can be replayed exactly. `POST logout` takes refresh_token.
- With a mobile Bearer token, `GET heartbeat` renews the online lease. `GET library?after=0` begins a complete snapshot. Follow next_cursor while has_more is true. Use `GET library?key=…` to refresh a single record before reading. No desktop paths are returned.
- `GET pdf/{key}/cover` and `GET pdf/{key}/content` require X-Orna-Reset-Version and X-Orna-Record-Created-At. Original online URLs are read directly by the app without SwordLab credentials.
- For an existing cloud copy, `HEAD pdf/{key}/content` uses the same authorization, record generation and object checks as GET. It reads object metadata only. A successful full, partial or HEAD response includes `X-Orna-File-Version`, the opaque `file_version` from the mobile catalog. Reuse local bytes only after an authorized HEAD confirms the expected version and length for the same account, reset generation and record. If version information is unavailable, follow the usual authorized download path.
- `POST progress` takes X-Orna-Reset-Version plus key, created_at, page, base_revision, operation_at and mutation_id. The server resolves the progress key from the live book. On conflict preserve the newer operation, keeping cloud data on ties. A removed or recreated book invalidates outstanding writes. With version 2 or later, a page beyond a known cloud page count returns HTTP 400 `page_count_mismatch`. Earlier clients receive `invalid_request`. Recheck the book and file generation, keep any newer pending mutation and leave cloud metadata unchanged.

Mobile sharing is create-only. The client cannot edit, delete or recategorize existing records, change billing or read translation settings. A denied or revoked session must lock the library. A changed reset version invalidates the cached catalog and pending writes.

Run `node --test test/orna-mobile.test.mjs` for Better Auth, device leases, D1 and R2 integration coverage with local fixtures.

## Add from the iOS share sheet (version 3)

Only the mobile audience, with an active lease, existing cloud rights, current consent, `X-Orna-Mobile-Version: 3` and `X-Orna-Reset-Version`, can use `/api/orna/v1/mobile/share`. The timestamp is the time the user shared the item, in epoch milliseconds. Keep the same time on retry. Keep queued items bound to their originating account and reset version.

- `POST share` accepts JSON `{url, shared_at, title?, source?}`. HTTP(S) web links retain fragments. HTTPS URLs with a .pdf path default to `online_pdf`. Select that source explicitly for a PDF without an extension, or `web` for a regular link. For PDFs only, drop the fragment, including any page hint. Both keep the query. Send a public source, never an authenticated reader link. The Worker does not fetch the URL. Limits are 4,096 characters for the canonical URL, 1,024 for the title, 8 KiB for the serialized catalog record.
- `PUT share` accepts raw `application/pdf` up to 32 MiB with `X-Orna-Shared-At` and an optional percent-encoded UTF-8 `X-Orna-Title`. Requires effective Pro, local sync enabled, and Orna Cloud as the current PDF provider. The server checks PDF magic and size, derives a stable local ID from the file digest, and reserves capacity before R2. Publication checks the live device and entitlement again and commits the catalog row and storage pointer together. No local path is stored.
- HTTP 200 returns `{status, key, source}` with status `added` or `existing`. Re-sharing the same normalized URL of the same type or re-sending identical file bytes preserves the original title, progress and category. Never infer a page turn. A stale share cannot resurrect a newer tombstone. Refresh the shelf on success.
- An unsupported Worker returns 404. Treat permission and validation failures separately from transient failures. Do not retry a stale reset or a newer deletion as a fresh addition.

| HTTP | Share-specific errors |
| --- | --- |
| 400 | `invalid_request`, `invalid_pdf` |
| 403 | `pdf_storage_not_entitled` |
| 409 | `pdf_storage_inactive`, `pdf_provider_unavailable`, `record_quota_exceeded`, `storage_quota_exceeded`, `pdf_retry`, `record_unavailable` |
| 413 | `pdf_too_large` |
| 503 | `pdf_storage_unavailable` |

Normal session, consent, lease, reset and cloud access errors still apply.

V3 adds web records to full, single-book and delta responses. Scopes are `library-web` and `export-web`. On a scope change, discard a previous checkpoint and restart at zero. A web record has a public URL, no PDF data or progress, and opens outside the app. PDF content, cover and page writes remain PDF-only. Existing clients keep their current scopes and never receive web rows.

## Shelf refresh

The first full fetch reads up to 80 shelf entries per page. Keep the first page’s `shelf_scope`, `shelf_version` and `catalog_cursor` with the progress revisions from the completed snapshot. A heartbeat with the same scope and version can skip enumeration while still renewing the device lease. Reset, entitlement, file settings and source preference take precedence over this check.

For a manual refresh or changed heartbeat, request `library?after=<catalog_cursor>&since=<shelf_version>&scope=<shelf_scope>`. A response with `delta: true` contains changed PDF rows, tombstone keys, a count of catalog changes including non-PDF rows, and up to eight opaque progress hints. In the `library` scope the limits apply to 80 catalog rows and eight candidate books. One hint can account for repeated turns on a single PDF, even across more than 80 revisions. The legacy export counter keeps the original limits on version gaps.

A hint identifies a candidate, never a page or a desktop path. Resolve changed known PDFs through the authorized single-book lookup. Apply the result only if the scope matches and the catalog count and increases in distinct known progress revisions explain the entire version gap. Reload from zero on ambiguity, changes to access, or an inconsistent snapshot. A response with `delta: false` starts a full snapshot at zero.

## Rollout and compatibility

Apply additive migration `0055_orna_mobile_shelf.sql` to AUTH_DB through the usual reviewed migration process, then deploy the Worker and enable the mobile build. Existing accounts start at revision zero without a backfill. A Worker rollback can leave the column and triggers in place.

- Under `library`, D1 triggers advance the account’s `orna_library_state.shelf_revision` on committed catalog and progress changes from any client. Metadata and R2 pointer commits advance the catalog sequence atomically without changing the record’s edit revision. Opaque file and cover versions invalidate cached previews and diagnoses. Reading time continues to invalidate exports and leaves the shelf checkpoint unchanged. Heartbeats read the account row without scanning the catalog, positions or activity receipts.
- Before migration, version 2 requests use `export`. Requests without the version header keep the original export counter and omit the scope. Older Workers also omit it. Keep these legacy checkpoints separate from explicitly scoped checkpoints.
- On any scope change, fetch a fresh snapshot even if the two numbers match. For version 2 incremental requests the Worker restarts at zero when the supplied scope is missing or different. Older Workers may ignore `scope`, so a client must discard their incremental response if it belongs to another scope.
