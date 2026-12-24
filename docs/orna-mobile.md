# Orna mobile reading API

The iOS and iPadOS client uses a separate device audience at `/api/orna/v1/mobile/`. It shares the existing online device limit, effective plan, PDF storage, library and page records. No database migration is required. Roll out the Worker before enabling the mobile build. Do not change the extension callback allowlist.

- `POST session` accepts email, password and platform (`ios` or `ipados`). It verifies an existing SwordLab account through Better Auth and checks activation, Plus or Pro sync rights, cloud mode, consent and device capacity. No web session cookie goes to the client.
- `POST refresh` accepts refresh_token, next_access_token and next_refresh_token. Save both new random tokens before submitting so a lost response can be replayed exactly. `POST logout` takes refresh_token.
- With a mobile Bearer token, `GET heartbeat` renews the online lease. `GET library?after=0` begins a complete snapshot. Follow next_cursor while has_more is true. Use `GET library?key=…` to refresh a single record before reading. No desktop paths are returned.
- `GET pdf/{key}/cover` and `GET pdf/{key}/content` require X-Orna-Reset-Version and X-Orna-Record-Created-At. Original online URLs are read directly by the app without SwordLab credentials.
- `POST progress` takes X-Orna-Reset-Version plus key, created_at, page, base_revision, operation_at and mutation_id. The server resolves the progress key from the live book. On conflict preserve the newer operation, keeping cloud data on ties. A removed or recreated book invalidates outstanding writes.

The mobile client cannot edit the catalog, upload, change billing or read translation settings. A denied or revoked session must lock the library. A changed reset version invalidates the cached catalog and pending writes.

Run `node --test test/orna-mobile.test.mjs` for Better Auth, device leases, D1 and R2 integration coverage with local fixtures.
