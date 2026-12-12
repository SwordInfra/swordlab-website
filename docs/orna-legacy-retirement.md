# Orna legacy retention retirement (#211)

Subscription loss no longer creates retention deadlines or new dataset epochs
(Website #198). Existing archives, tokens and old retention fields remain
inert. Do not drop them without proving that no user data or supported client
depends on them.

## Read-only preflight

After #213 is deployed and migration 0037 is applied, run from this repository
with Wrangler authorized for the production AUTH_DB (D1 read permission):

```sh
node scripts/orna-legacy-preflight.mjs --remote
```

The script submits three fixed aggregate SELECT queries to D1. It never issues
DDL, DML, R2 requests or prints account IDs, file names, object keys or JSON
snapshots. Each query examines at most 501 source rows (500 reported; the extra
row indicates truncation). The relevant lookups use the existing primary keys.
There is no apply option.

- `retention`: legacy journal rows and counts of non-null epoch, scheduled,
  loss and expiry timestamps.
- `datasets`: archived dataset count and recorded storage bytes (not an R2
  inventory or a verified physical byte count).
- `archive`: snapshot row counts by known kind, unknown kinds, same-account
  record-key overlaps with live library/progress/PDF tables (including
  tombstones), and archived object-key overlaps with live object journals
  (including keys belonging to another account).

Exit 0 means all three bounded scans completed without truncation; exit 2
means the counts are lower bounds and more inspection is necessary; exit 1
means the preflight failed. The queries are separate observations, not a
transactional cross-table snapshot. Establish that the current Worker is
deployed and that no old archive writer is active before interpreting results.
Do not treat an empty sample, a failed query, or exit 0 alone as approval for
dropping schema. Record only aggregate results in #211. If authorization fails,
renew authorized read access; do not bypass authentication.

## Retirement decision

1. If any archive dataset or row exists, retain it. Review actual historical
   references, R2 object existence, byte accounting, and ownership. A shared
   logical key, including a live tombstone, is not safe to overwrite. Do not
   infer that an absent live key means a record was never deliberately deleted.
   Agree on recovery rules before restoring any rows. Keep immutable object
   keys protected until reference reconciliation is verified.
2. If there are no archive datasets or rows, verify this again immediately
   before schema contraction, with a reviewed backup and rollback plan.
3. Existing non-null epochs are compatibility tokens for shipped clients and
   Worker read tickets. Coordinate the client contract and old-version
   acceptance with Orna #248 before removing them, even if archives are empty.
   Preserve current entitlement checks, record revisions, cursors, consent
   and upload fencing. A subscription change must not erase device-local data.
4. Retire legacy fields/tables in a separately reviewed migration only after
   the preceding checks pass. Do not execute production migration or archive
   recovery as part of this preflight. Explicit user-authorized cloud erasure
   is a separate workflow (#201).

The preflight is tested on isolated SQLite fixtures for empty and populated
tables, live-key overlap, unknown kinds, incomplete scans and failures.
It does not prove R2 existence or cross-version protocol compatibility.
