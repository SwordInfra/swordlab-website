# Explicit Orna Cloud data clearing (Website #201 / Orna #257)

Owner-approved browser-driven design (2026-12-13). Cloud Sync Off and
entitlement loss remain nondestructive. Clearing is a separate authenticated,
password-confirmed user action, available even to Free users with retained
data. The account, subscription, device sessions, PDF preferences and
device-local records/files remain intact.

## Stage 1 — internal, not exposed

This change adds the internal clear engine and additive D1 migration
`0042_orna_cloud_reset.sql`. It does **not** register HTTP routes, invoke
the engine from scheduled maintenance, or enable production erasure. The
retirement migration `0040_orna_retire_retention_tables.sql` must have
succeeded first (it refuses to discard historical archived rows).

The only durable clear-specific owner state is
`orna_cloud_reset(user_id, reset_version, clearing)`. An absent row means
version 0, not clearing. The reset version changes only on explicitly
starting a new clear, not on ordinary Off, re-enable, or entitlement loss.
The clearing lock protects against enabling sync during partial clearing.
No stored operation ID, task queue, initial total, counter, cursor, retry
count or job status. The partial index on unclosed uploads supports bounded
work; the migration does not delete source data or modify existing settings.

The internal functions accept an authenticated verified web session.
The future API must derive the owner from that session, reject cross-origin
requests and user-supplied owner identifiers, and rate-limit and verify
the current password before calling `beginClear`. In particular, the
engine itself is not a password verifier or HTTP authentication layer.

- `clearStatus(db,session)`: returns reset_version, clearing,
  settings_updated_at and remaining {catalog,progress,uploads}. Catalog
  includes tombstones; progress includes unmatched hashes; uploads counts
  uncommitted unclosed journal entries. No PDF or cover bytes are read.
- `beginClear(db,secret,session,{reset_version,settings_updated_at},now)`:
  requires the current observed settings/reset version. Atomically sets
  sync Off, advances the reset version and settings CAS, and invalidates
  pre-clear export cursors. It does not delete reading data. Reauthorizing
  the same in-progress reset issues a fresh capability without advancing
  the version. The capability is signed, scoped to owner + current web
  session + reset version, expires after 15 minutes, and is held only in
  the page's memory.
- `clearBatch(db,secret,session,token,now)`: each transaction detaches at
  most 100 catalog rows, 100 progress rows and closes at most 100 pending
  uploads for the authorized owner/version. FK cascades detach PDF and
  cover pointers; normal usage triggers update storage accounting.
  The consent row is removed only once the catalog is empty. Clearing
  unlocks only when no catalog, consent, progress or unclosed pending
  uploads remain. Return remaining counts from the same transaction.

The browser submits batches sequentially. Closing the page stops new
requests; an already submitted batch may commit. Failed transactions
roll back; a lost response or duplicate request safely processes only
remaining rows (a retry may advance another bounded batch). A completed
token replay is a no-op, even if new records have since been created;
a newer reset rejects older tokens. After reload, read the actual
remaining counts and reauthorize to continue. Use a session-local initial
count for progress, not an invented across-session percentage.

## Object reclamation and signed capabilities

The engine preserves immutable PDF and cover object journals. Closing
pending uploads releases reserved quota; existing GC eventually removes
their journals and reservation rows, using the existing grace period and
incomplete multipart lifecycle. Existing scheduled GC may reclaim already
detached objects after the browser closes; it does not invoke the clear
engine to detach more live reading records. Failed R2 deletion retains
the journal for a later GC pass. Logical clear completion is not a claim
of verified physical deletion: previously issued direct GET URLs can last
up to two hours, PUT part URLs up to ten minutes, upload sessions up to
45 minutes. Already downloaded bytes are outside the service's control.

## Remaining release gates

Do not expose the engine until the following are implemented and tested:

1. Integrate reset-version and device-specific consent fences in all
   settings, catalog, progress, PDF, cover, upload and Worker-ticket
   paths, including in-flight DB mutations and asynchronous publication.
   Reject legacy cloud requests for previously reset accounts. Prevent
   stale enable requests after completion. Reject export while clearing;
   before-clear cursors are already invalidated by the engine.
2. Implement Orna #257: retain local records and files, clear obsolete
   cloud-only pointers, sync baselines and pending mutations without
   signing out, require explicit per-device re-consent after reset.
3. Connect password-protected web routes and the browser-driven UI,
   including remaining-count progress and retry/continue on interruption.
   Keep the destructive entrypoint disabled until client release and
   separately approved production acceptance. No background logical clear.

Tests in this stage use isolated SQLite and Miniflare D1 fixtures,
including 10k/50k catalog rows plus equal progress counts, rollback,
concurrent batches, session/owner binding, stale tokens, empty resets,
usage counters, upload closure, existing GC failure/retry, and the
absence of any reachable clear entrypoint. No production data was read
or deleted and no production migration was run.
