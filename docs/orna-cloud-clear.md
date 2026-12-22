# Clear all Orna reading data

In Console → Orna → Data Management, a verified owner can confirm this
irreversible operation with their account password. This includes Free
accounts with retained data, regardless of product admission. Turning
Cloud Sync off and losing an entitlement leave data intact.

The operation covers this account’s library, categories, tombstones,
progress, Reading Activity, PDF and cover references in Orna Cloud and
pending uploads. It also clears activity summaries and retry receipts.
Devices apply the reset on the next successful connection to that account.
Progress on the web page counts cloud work only. Completing it does not
mean every device has connected or that all storage copies are gone.

The account, subscription, sessions, sync mode, preferences, consent and
monotonic catalog sequence survive. So do original PDF files on the
computer and new reading data added after the reset. Clearing detaches
external provider pointers without deleting third-party files. PDFs kept
only in Orna Cloud become unavailable. When clearing finishes, ordinary
sync follows the existing settings. Signed-in Reading Activity resumes
even when Cloud Sync is off.

## Migration and compatibility

Apply the additive migration `0052_orna_account_reading_reset.sql` after
`0042_orna_cloud_reset.sql` and the activity schema, before updating the
Worker. It adds nullable `cleared_at` to `orna_cloud_reset` and a
transactional write guard. A new clear increments the account version
and sets the timestamp in server milliseconds in the same transaction,
even for an empty library. Reauthorization preserves both values.

Roll out the client before offering the new Console operation. Apply
the migration, then serve the version-aware Worker on all write paths.
Avoid mixed Worker versions during the rollout. After an account clear,
keep the write checks in place when rolling back unrelated features.
An older Worker could accept stale uploads or reuse a timestamp on an
operation that was confirmed with cloud-only wording.

A null timestamp marks an earlier cloud-only operation. Never use its
version alone to erase device data. An interrupted legacy operation can
only resume under its original scope. Its final batch still reports
`cloud_only`. A fresh status request then offers `all_reading_data`.
Missing or unknown scopes prevent submission. A client that predates
account resets needs updating to resume writes after an account reset.

## Browser-driven API

A verified owner session is required. POST also requires same origin,
bounded JSON and no request-controlled owner ID. The operation has no
deployment feature switch. Keep previews resource-free.

| Route | Request | Result |
| --- | --- | --- |
| GET /api/products/orna/data/v1/clear | No body | Current user_id, scope, reset_version, clearing, settings_updated_at and remaining counts |
| POST /api/products/orna/data/v1/clear | password, confirm:true, expected_user_id, scope, expected_clearing, reset_version, settings_updated_at | Start or resume the confirmed operation. Return user_id, scope, counts, version and short-lived signed token |
| POST /api/products/orna/data/v1/clear/batch | token | One bounded transaction and the operation’s user_id, scope, version, clearing status and remaining counts |

The page keeps the original `user_id` in memory and echoes it as
`expected_user_id`. Only the verified session selects the owner. A mismatch
requires a reload and a new confirmation, even if the accounts share
the same settings and reset versions.

Submit the exact observed scope and set `expected_clearing` to the observed
`clearing` boolean. A stale resume prompt must fail if another tab completed
the operation, even when the version and settings still match. On a
conflict the page closes the password dialog and requests fresh status.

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
During clearing, sync and export are blocked. Old export cursors are
invalidated.

The page submits requests sequentially. Closing it stops new requests;
an already submitted batch may commit. Transactions roll back on failure;
a lost response may safely advance another batch on retry. If the page
reloads, it queries the actual remaining counts and requires password
verification to continue. Progress uses a page-local initial count;
retries keep that baseline and reopening uses a fresh baseline. No
invented persisted progress percentage. A clear cannot be cancelled or
rolled back after it starts.

## Extension synchronization

After an account clear starts, authenticated `GET /api/orna/v1/settings`
includes `reading_reset: {version, cleared_at, clearing}` even for Free
accounts and accounts with Cloud Sync off. On a new reset, apply the
cutoff to this account’s local data before resuming uploads. Preserve
data added later. A client returning from offline use must also check
the reset before replaying pending work.

Use `X-Orna-Reset-Version` for reading sync requests. After an account
reset, writes require the current version. Before the first account
reset the header can be absent or zero. Reading Activity retains its
separate `reset_version` body field, which also counts legacy clears.
HTTP 409 `clear_in_progress` pauses sync. On `reading_reset_required`,
refresh settings and reconcile local data before retrying. A transactional
guard checks for resets that race with writes.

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
password verification, scope checks, export invalidation, preserved
consent and cursor, normal post-clear client upload, and safe replay.
Browser-loop unit tests cover sequential batching, progress, error,
retry and cancellation. The mocked Chromium flow covers all four locales,
both themes, a paused cloud-only operation and concurrent completion.
No production deletion is executed by tests.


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
