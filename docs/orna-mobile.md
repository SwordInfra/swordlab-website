# Orna mobile reading API

The iOS and iPadOS client uses a separate device audience at `/api/orna/v1/mobile/`. It shares the existing online device limit, effective plan, PDF storage, library and page records. No database migration is required. Roll out the Worker before enabling the mobile build. Do not change the extension callback allowlist.

- `POST session` accepts email, password and platform (`ios` or `ipados`). It verifies an existing SwordLab account through Better Auth and checks activation, Plus or Pro sync rights, cloud mode, consent and device capacity. No web session cookie goes to the client.
- `POST refresh` accepts refresh_token, next_access_token and next_refresh_token. Save both new random tokens before submitting so a lost response can be replayed exactly. `POST logout` takes refresh_token.
- With a mobile Bearer token, `GET heartbeat` renews the online lease. `GET library?after=0` begins a complete snapshot. Follow next_cursor while has_more is true. Use `GET library?key=…` to refresh a single record before reading. No desktop paths are returned.
- `GET pdf/{key}/cover` and `GET pdf/{key}/content` require X-Orna-Reset-Version and X-Orna-Record-Created-At. Original online URLs are read directly by the app without SwordLab credentials.
- `POST progress` takes X-Orna-Reset-Version plus key, created_at, page, base_revision, operation_at and mutation_id. The server resolves the progress key from the live book. On conflict preserve the newer operation, keeping cloud data on ties. A removed or recreated book invalidates outstanding writes.

The mobile client cannot edit the catalog, upload, change billing or read translation settings. A denied or revoked session must lock the library. A changed reset version invalidates the cached catalog and pending writes.

Run `node --test test/orna-mobile.test.mjs` for Better Auth, device leases, D1 and R2 integration coverage with local fixtures.

## Shelf refresh

The first full fetch reads up to 80 PDFs per page. Keep the first page’s `shelf_version` and `catalog_cursor` with the progress revisions from the completed snapshot. An unchanged heartbeat can skip enumeration while still renewing the device lease. Reset, entitlement, file settings and source preference take precedence over the version.

For a manual refresh or changed heartbeat, request `library?after=<catalog_cursor>&since=<shelf_version>`. A response with `delta: true` contains changed PDF rows, tombstone keys, a count of catalog changes including non-PDF rows, and up to eight opaque progress hints. A hint identifies a candidate, never a page or a desktop path. Resolve changed known PDFs through the authorized single-book lookup. Apply the result only if the catalog count and increases in distinct known progress revisions explain the entire version gap. Reload from zero on ambiguity, changes to access, or an inconsistent snapshot. A response with `delta: false` starts a full snapshot at zero. Older clients can continue to use ordinary pagination.

This reuses the existing export revision triggers and catalog sequence. An R2 pointer commit advances enumeration atomically without changing the record’s edit revision. Opaque file and cover versions invalidate cached previews and diagnoses. No database migration or public download is involved.
