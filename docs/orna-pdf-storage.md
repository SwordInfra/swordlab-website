# Orna online PDF storage

The existing authenticated, consented online PDF catalog record and the per-account Store online PDFs preference authorize archive access. All users share one private R2 bucket, `orna-storage` (binding `ORNA_STORAGE`). Keys use `<user-id>/<catalog-key>/<unique-generation>/<display-title>.pdf`; separators/control characters and overly long titles are sanitized. A stable catalog key prevents same-title collisions, and unique generations prevent concurrent copies from overwriting one another. D1 tracks the live object and an object journal. Rename copies bytes to the new title, commits the pointer using catalog revision and prior-pointer CAS, then deletes the superseded key. Interrupted copies and deletes are retried by the hourly garbage collector. Cloud Sync disable revokes access immediately, deletes catalog pointers and collects orphan objects; pending uploads cannot commit after the catalog is removed.

## API
- GET /api/orna/v1/pdf/:key: stored or missing; checks the authoritative catalog, and reconciles pending renames.
- PUT same path: raw application/pdf bytes, 32 MiB limit; validates PDF signature; never fetches source URLs on the server.
- POST /api/orna/v1/pdf/:key/open: returns a private native-reader URL with a two-hour, record-scoped ticket bound to the verified extension session. No account bearer in the URL. Revocation of the session or storage setting blocks subsequent reads.
- GET/HEAD /api/orna/v1/pdf/:key/content: PDF bytes, single byte-range support; authenticated bearer or signed read ticket; private, no-store.
- Settings API adds online_pdf_preference (source by default, cloud optional). Preference changes autosave in Console. Storage toggle off pauses uploads and access but retains archived bytes; deletion and Disable Cloud Sync remove them.

## Deployment
Before merging/deploying, create private bucket `npx wrangler r2 bucket create orna-storage` (no public access), apply D1 migrations 0007 and 0008 using `npx wrangler d1 migrations apply swordlab-db-auth --remote`, then deploy the Worker. Deploy backend before the extension release. Verify production on independent browsers, including native progress, R2 keys and account isolation. The R2 copy is not end-to-end encrypted; storage is opt-in.
