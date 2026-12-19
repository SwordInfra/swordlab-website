# Explicit Orna Cloud data clearing (Website #201)

Cloud Sync Off and entitlement loss are nondestructive. Clear cloud data
is a separate password-confirmed action, available to verified owners
including Free users with retained data, regardless of product admission.
It clears the currently stored cloud library (including categories and
tombstones), progress, PDF and cover references, and pending uploads. It also clears global reading activity aggregates and idempotency receipts. Reading Activity (available to all signed-in accounts independently of Cloud Sync) pauses during clearing and automatically resumes after completion.
Account, subscription, device sessions, preferences and device-local
records/files are preserved. Cloud-only PDFs may become unavailable.

**Future normal synchronization is allowed.** Clear turns Cloud Sync Off.
After logical completion, enabling it again uses the ordinary settings
and sync APIs. Existing consent and the monotonic catalog cursor are
preserved. There is no per-device re-consent, client reset epoch, new
device field, or special legacy-client restriction. Local data may be
uploaded again. Website #246 and Orna #257 are superseded.

## Minimal state and browser-driven API

Apply additive migration `0042_orna_cloud_reset.sql` before deploying
the Worker. Do not apply the abandoned 0043 device-consent migration.
The earlier archive retirement migration must already have succeeded.

The existing `orna_cloud_reset(user_id, reset_version, clearing)` table
has only two owner-specific safety fields. The version protects against replay of an obsolete destructive authorization and fences uncertain reading-activity batches after clear; ordinary catalog/progress sync is unchanged. The
lock prevents re-enable until the remaining cloud rows have been detached.
No task queue, persistent progress/counters, cursor or background logical
deletion. The partial index supports bounded pending-upload closure.

The following routes require the verified owner web session; POST also
requires same origin, bounded JSON, and no request-controlled owner ID.
Cloud clearing is a permanent account capability, with no deployment
feature switch. Production migration 0042 was applied and verified on
2026-12-13. Keep previews resource-free.

| Route | Request | Result |
| --- | --- | --- |
| GET /api/products/orna/data/v1/clear | no body | Current reset_version, clearing, settings_updated_at and remaining counts |
| POST /api/products/orna/data/v1/clear | password, confirm:true, reset_version, settings_updated_at | Atomically turn sync Off, start/resume clearing, return current counts and a short-lived signed token |
| POST /api/products/orna/data/v1/clear/batch | token | One bounded transaction and remaining counts |

Start verifies the current password using Better Auth and shares the
existing per-account export password attempt limiter (5 attempts per
10 minutes across both actions). It compares the observed settings and
clear version. A token is bound to the current verified web session,
owner and clear version, expires after 15 minutes and lives only in
page memory. Reauthorization resumes the same incomplete clear. A
completed token replay is a no-op even if data has been uploaded again;
a token for an older operation cannot affect a newer one.

Each batch detaches up to 100 reading-activity summary rows and 100 reading-activity receipts, up to 100 catalog rows and 100 progress rows and
closes up to 100 uncommitted uploads. FK cascades detach PDF/cover
pointers, normal usage triggers update storage accounting. The
existing consent/sequence row is deliberately retained. Once no
catalog, progress, reading activity or unclosed uploads remain, release the clearing lock.
All batches return authoritative counts from the same transaction.
Normal sync writes are gated by sync mode; no special client protocol.
Export is rejected while clearing and old export cursors are invalidated.

The page submits requests sequentially. Closing it stops new requests;
an already submitted batch may commit. Transactions roll back on failure;
a lost response may safely advance another batch on retry. If the page
reloads, it queries the actual remaining counts and requires password
verification to continue. Progress uses a page-local initial count;
retries keep that baseline and reopening uses a fresh baseline. No
invented persisted progress percentage. A clear cannot be cancelled or
rolled back after it starts.

## Object reclamation

Keep immutable PDF/cover object journals. Existing GC can reclaim
already-detached objects after the browser closes, but cannot invoke
the clear engine to detach additional live records. A failed R2 delete
retains its journal for the next GC pass. Pending multipart uploads are
closed and reservation quota released; existing lifecycle and GC handle
abandoned objects. Direct GET URLs can last up to two hours, PUT part
URLs up to ten minutes, and upload sessions up to 45 minutes. Logical
completion is not a promise of instantaneous physical removal. Already
downloaded bytes are outside the service's control.

## Verification

Isolated SQLite and Miniflare D1 fixtures cover large libraries (10k
and 50k plus progress), rollback, interruption, concurrency, replay,
owner/session binding, expired tokens, usage counters, pending uploads,
existing GC failure and retry. Verified web API tests exercise actual
password verification, feature gating, export invalidation, preserved
consent and cursor, normal post-clear client upload, and safe replay.
Browser-loop unit tests cover sequential batching, progress, error,
retry and cancellation. No production deletion is executed by tests.


## Production release verification

The deployment smoke checks are read-only or intentionally rejected
requests. Run after the production Worker is updated:

```sh
node scripts/production-cloud-clear-smoke.mjs
```

The smoke check confirms the Console page, unauthenticated status denial
and origin validation. It does not send a password or an authorized
clear request. Full functional acceptance must use an explicitly
designated disposable account with synthetic records only; do not clear
an existing reader account as a release test.
