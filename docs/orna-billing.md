# Orna billing foundation (phase 1)

Master: SwordInfra/Orna#198. Implementation: #97. The domain is Orna-specific;
SwordLab account identity and Orna cloud settings remain independent.

## Commercialization release gate

The rollout uses independent, fail-closed deployment flags:

- `ORNA_COMMERCIALIZATION_ENABLED=true`: canonical customer entitlement and
  subscription UI, usage, and automatic no-card trials.
- `ORNA_CHECKOUT_ENABLED=true`: paid subscription purchase and interactive
  provider management. Requires commercialization and valid live credentials.

Concurrent online device enforcement and device management are permanent,
independent of either release flag.

The owner-approved closed-beta release enables both commercialization and
paid checkout after invitation-only signup is deployed and verified.
Existing accounts are grandfathered; newly registered accounts need an
invitation. Pricing renders the normal Get Plus / Get Pro links without
Coming soon. See [closed-beta signup](account.md#closed-beta-invitation-only-registration).
The real Console shows Free/Plus/Pro, complimentary grants, trial status and
usage even without Paddle credentials. New verified registrations receive an automatic trial with no
automatic charge. Admin grants remain available through the existing protected
user management interface; the obsolete preview navigation is removed.

Checkout and interactive payment management routes return 404 before accessing
D1 or Paddle when the purchase gate is off. Direct service calls are gated
too. Previously issued provider links are not invalidated by these flags;
signed webhooks and scheduled reconciliation remain independent. Closed-beta paid activation is explicitly approved, but requires #179 deployed
and verified and #148 least-privilege Live runtime credential confirmed.
#200 remains the general-availability acceptance milestone. Rollback sets
ORNA_CHECKOUT_ENABLED=false; signup remains invitation-only.

When commercialization is off, billing APIs and non-allowlisted commercial
routes return 404. Exact static informational Pricing, Subscription and Devices
HTML remains available. Cloud entitlement enforcement also has its independent
flag `ORNA_CLOUD_ENTITLEMENTS_ENABLED`. Disabling checkout does not disable
cloud access checks or erase existing records. Roll back the application if an admission regression occurs; disabling either
commercial switch does not bypass device limits.

Paddle domain review can use these public legal pages:
[Terms and Conditions](https://swordlab.dev/terms/),
[Privacy Policy (English)](https://swordlab.dev/privacy/en/), and
[Refund Policy](https://swordlab.dev/refund-policy/). Terms and refund
policy use English; privacy is available in all site locales. The operator
brand is SwordLab. Confirm the seller identity and applicable consumer
requirements before live checkout. See Paddle's
[domain review](https://www.paddle.com/help/start/account-verification/what-is-domain-verification)
and [refund policy](https://www.paddle.com/legal/refund-policy).

## Plan catalog (server owned)

Monthly USD price in integer cents; decimal GB = 1,000,000,000 bytes. This
does not change the existing single-file upload limit (1 GiB). A null limit
means no plan-defined limit, not unlimited infrastructure resources.

| Plan | Price cents | Active synced records | PDF storage bytes | Concurrent online devices |
|---|---:|---:|---:|---:|
| free | 0 | 0 | 0 | 1 |
| plus | 500 | 1000 | 20000000000 | 3 |
| pro | 1000 | null | 100000000000 | 10 |

All plans have unrestricted local record counts. Plus and Pro include
cloud library sync, online and local PDF progress sync, and online PDF storage.
Only Pro includes local PDF file storage and opening the cloud copy. Plus
can synchronize page progress and metadata but requires the original file
on the current device. Active records
exclude categories and tombstones. Phase 4 implements the gated, atomic
Plus active-record quota in the [library protocol](orna-library.md).
Storage quota enforcement counts original PDF bytes only, as described below. A device
is an authenticated extension session with an unexpired online lease, not a physical
machine, fingerprint or permanent installation ID. Device admission is always enforced after #195 acceptance.

The additive capability fields `local_pdf_progress_sync` and
`local_pdf_storage` distinguish page synchronization from archive access.
`local_pdf_sync` remains a legacy alias for file storage. Commercial settings
responses expose `local_pdf_progress_sync` independently from the opt-in
`sync_local_pdfs` archive flag. Older servers omit the new field and retain
legacy behavior; current clients must support this contract before rollout.
Downgrading to Plus retains existing local PDF archives but blocks new archive
access; reading records, covers and page progress remain accessible. Previously
issued direct R2 read URLs can remain usable until their signed expiry.

### Concurrent online session quotas (phase 5)

Admission is always enforced independently of billing and Cloud Sync.
Additive migration `0029_orna_online_leases.sql` has already been applied. No existing session is deleted by the migration. Existing extension sessions acquire a lease on their next online request.
Offline and unauthenticated local reading remains unlimited; website/Console
sessions are not counted.

- Free/Plus/Pro admit at most 1/3/10 new concurrent sessions respectively.
  Token exchange and credential rotation acquire a slot atomically in D1.
  Lease expiration is server time plus 180 seconds; authenticated API calls
  and the extension heartbeat renew it. Proposed heartbeat interval: 60 seconds.
- At capacity, new login or an expired session attempting to reacquire a slot
  receives HTTP 409 `device_limit_reached`; no other session is evicted.
  Legacy credentials must upgrade to a persistent session; an old client that
  cannot upgrade receives `device_session_required`.
- Logout or removal revokes the session; browser shutdown or network loss
  releases its slot at expiry without deleting local or cloud reading data.
  Existing active sessions may renew after a downgrade, but new leases are
  denied until usage falls below the effective plan limit. This avoids silent
  eviction. Final downgrade UX and timing require cross-repository acceptance.
- `POST /api/orna/v1/account/heartbeat` accepts an authenticated bearer
  and returns `{enabled:boolean}`; a 409 indicates admission failure.
- `GET /api/products/orna/devices` returns the authenticated web account's
  online sessions, limit, count and over-limit state. The device list includes
  browser, platform, sign-in and last-active times, and the most recent validated
  IPv4/IPv6 address from Cloudflare CF-Connecting-IP. IP changes do not affect
  admission; the account-scoped list stores no IP history.
  `POST /api/products/orna/devices` with `{device_id}` removes a session,
  checks same-origin and account ownership, and revokes access/refresh tokens.
  Session-scoped PDF tickets also require a current lease; direct signed R2
  URLs already issued remain valid until their expiry.

The extension heartbeat/error handling and Console management page were
accepted in #195 (Website #167, Orna #227/#228). The Console
page uses existing secondary buttons and a confirmation dialog with an
explicit destructive action; it refreshes the current list every 15 seconds. No historical
device registration or fingerprint is retained.

### Free cloud access enforcement (phase 4)

When either cloud entitlement enforcement or commercialization is enabled, an account without an active paid
period, trial or complimentary grant cannot enable or use Orna Cloud.
Both web and extension settings endpoints expose effective Off and false
storage/progress flags for Free, with only Off available, without rewriting stored preferences.
Attempts to enable Cloud Sync return 403 `cloud_sync_not_entitled`;
an explicit, confirmed switch Off remains allowed. Attempts to use cloud
library consent/list/push, progress pull/push, PDF metadata/cover and PDF
storage APIs return 409 `sync_mode_inactive` (the existing client-compatible
inactive-mode response). This includes previously issued Worker read tickets;
already issued direct R2 signatures remain usable until their expiry.
Current cloud entitlement is checked in the D1 read/write
transaction as well as at the API boundary. A denied write cannot advance the
library cursor, commit a PDF or cover, or modify cloud settings.

A missing retention journal does not grant cloud access. A previously
unclassified Free account's existing cloud data and settings remain intact;
this phase does not invent a retroactive 60-day retention deadline. Historical
data correction is owner-managed, not an automated migration. Accounts with a
recorded entitlement loss retain the previously approved 60-day policy.
Re-entitlement restores access to remaining live records with the same saved settings, even after 60 days. No physical deletion, historical backfill or checkout release is introduced here. With both flags off, existing behavior is unchanged.


### PDF storage quota (phase 4)

Plus includes 20,000,000,000 bytes; Pro (including an active Pro trial
or complimentary Pro grant) includes 100,000,000,000 bytes. The same
published PDF-original size sum is used for the customer subscription
usage meter and enforcement. Covers, page counts, catalog metadata and
reading progress do **not** consume the storage allowance. Admin's
operational aggregate remains PDFs plus covers.

New PDF bytes and signed multipart reservations cannot exceed the
account's effective plan limit. A downgrade may leave an account above
its allowance: retain existing data and permit reads, metadata changes,
deletions and size-neutral PDF renames, but reject positive growth.
The server rechecks the limit at final publication, including concurrent
reservations and changes in entitlement. An unknown historical PDF size
blocks additional PDF storage until corrected; no automatic historical
backfill is performed. See [PDF storage protocol](orna-pdf-storage.md)
for reservation and error details.

Apply additive schema migration 0028 before deploying the Worker. This
does not alter existing catalog data or usage counters. With both cloud
enforcement and commercialization disabled, legacy upload behavior is
unchanged.

## D1 migration 0013

Two Orna-owned tables reference the authenticated SwordLab user with cascading
account deletion. The migration is additive and creates no rows:

- orna_subscriptions: one current paid subscription snapshot per account.
  plan is plus/pro; status pending/active/past_due/canceled;
  period_start_at, period_end_at, updated_at are UTC epoch milliseconds;
  cancel_at_period_end is an integer boolean. Payment provider/customer/event
  identity and reconciliation history are future additive migrations.
- orna_trials: one trial per user, started_at and ends_at in UTC epoch
  milliseconds; duration exactly 604800000 ms. A row records that an account
  has consumed its trial. Automatic activation is a transactional registration
  operation; reading entitlements never creates rows.

Subscription, trial and complimentary grant snapshots are read together in a D1 batch. A valid active paid period
takes precedence; an active trial grants Pro only if there is no active paid
period. Intervals are half-open (start inclusive, end exclusive). Cancellation
scheduled at period end keeps the subscription active through the paid period.
Pending, canceled or past_due snapshots do not independently grant paid access.
An active administrator grant can raise the resulting plan; it cannot reduce paid or trial access. Absent/expired state resolves Free. Malformed state returns an error, never a
paid grant. The approved retention policy is 60 days after continuous loss
of Cloud Sync entitlement. Historical data correction is owner-managed. Keep checkout/trial disabled
until final launch acceptance.

## Read-only API v1

- GET /api/products/orna/billing/v1/entitlements (verified web session)
- GET /api/orna/v1/billing/entitlements (existing extension bearer token)

Both derive the user from authentication, not the request query or body. Return
schema_version (1), server_time_ms, effective_plan (free/plus/pro), source
(free/subscription/trial/admin_grant), entitlements (id, monthly_price_usd_cents, limits,
capabilities), trial (status, started_at, ends_at), and subscription
(null or a provider-neutral snapshot with active boolean), and admin_grant
(null or plan, started_at, ends_at and active). Responses are
no-store. 404 when disabled, 401 unauthenticated, 405 wrong method, 403 wrong
origin, 503 entitlements_unavailable when the database/state cannot be read.

## Automatic Pro trial

New accounts created after migration 0031 receive one seven-day Pro trial
when their email is first verified. Registration and email verification are
atomic with trial eligibility and entitlement creation. No card, Paddle
transaction, or automatic subscription is required. Existing accounts are not
backfilled. Any existing subscription snapshot prevents a new trial, and
reverification never restarts a trial. Existing trials, paid entitlements and
administrator grants retain their precedence.

- GET /api/products/orna/billing/v1/trial (verified web session)
- GET /api/orna/v1/billing/trial (existing extension bearer token)
- Legacy POST requests on either route accept the existing confirmation body
  but never create or extend a trial. A missing trial returns 409; a present
  trial returns its original snapshot. Status includes `eligible: false` and
  an explanatory reason (automatic_trial_only, trial_used, subscription_exists,
  or account_ineligible). Routes remain unavailable while commercialization is off.

Expiry uses the server clock and the exact end timestamp. With no other active
entitlement the account returns to Free; retained cloud data follows the
60-day retention policy. The 0031 migration must be applied before release;
it marks only new accounts and seeds the retention journal when verified.
The verification trigger clears the scheduled cleanup deadline when it creates a valid trial (migration 0036).

## Console usage

Subscription shows the current plan, renewal or entitlement expiry, pending
checkout, and payment controls only. The Cloud Sync page displays its own
storage and synchronized record usage above a separate settings section.
Free accounts show actual cloud amounts alongside neutral, unavailable
tracks (no percentage or zero denominator). Retained data uses the real
retention deadline, and unlimited records show a count without a progress
bar. Both PDF storage settings remain visible for every plan; unavailable
controls are disabled with the corresponding entitlement badge. The device page owns its online-device meter and management list.
GET /api/products/orna/billing/v1/cloud-usage returns account-scoped usage,
effective plan, limits, capabilities and retention status; the older combined
usage endpoint remains compatible.

## Deployment / rollback

Merge only after tests and CI succeed. The feature rollout is approved, but
keep the production checkout gate false until phase 9 paid-launch acceptance
and explicit authorization. Confirm the schema is present and the release
client is available before enabling feature enforcement. Before paid launch,
verify provider credentials and all downstream checks. Roll back application
code or disable gate without dropping tables or deleting existing cloud data.
After launch, disable behavior must be reviewed against paid-customer and
webhook obligations in phases 3/6/9; switching off this gate alone must not
discard payment events. No production migration or deployment is performed by
this PR.

## Paid subscription reconciliation (phase 3a)

See [payment provider evaluation and reconciliation](orna-payment-provider.md)
for the provider decision, migration 0014, trusted adapter contract and
remaining sandbox acceptance. No public payment route is registered yet.


## Cloud retention deadline (#198, phase 1)

A valid paid Plus/Pro period, trial, or complimentary grant protects the
library regardless of Sync Off. The nullable account-level
`records_delete_at` is only a scheduled cleanup date, never an access gate.

* Grant, renewal and extension leave the deletion date NULL. The observed
  grant end (`eligible_until`) and ordering timestamp (`checked_at`) support
  natural expiry reconciliation; neither authorizes deletion.
* Confirmed continuous entitlement loss sets the actual loss time plus 60
  UTC days. Repeated inactive observations preserve the date; uncertainty
  during a still-valid pending/past-due paid period delays scheduling.
* Restoration clears the date regardless of how many days elapsed. Current
  grants authorize access to all surviving live records even if clearing a
  stale date fails. No new dataset epoch, archive or fresh-library prompt
  is generated.
* The scheduled worker only reconciles retention state in this phase. No
  additional physical data deletion is enabled. A missing or late
  scheduling event can retain data longer, never authorize destruction.

Apply migrations 0035 and 0036 before deploying the new Worker. 0035 is
additive; legacy columns and existing epoch tokens remain for compatibility
with deployed Workers/clients. The new runtime does not use lost_at or
expired_at to make retention/access decisions. The legacy CHECK requires a
derived loss timestamp until a subsequent contract migration. Existing
historical archives are unchanged, not automatically restored or deleted.
Do not remove legacy tokens until client compatibility is verified.
Do not roll back across this change without reviewing retention state;
old Workers implement irreversible expiry.

## Bounded retention cleanup (#198, phase 2)

The internal cleanup module processes at most eight accounts per default
invocation and at most 80 library rows and 80 progress rows per account.
It uses the existing indexed deadline, with no cleanup-job table, lease,
persistent cursor, dataset rotation or new per-record flag. Every bounded
D1 batch rechecks the exact deadline and current entitlement evidence in
the same transaction as deletion. Recent grants, uncertain paid state,
unprocessed provider observations and in-flight checkout/management
operations defer deletion. An expired local active subscription is not
sufficient evidence that payment failed. Nonterminal past-due snapshots
require recent successful provider reconciliation. An unresolved account
does not authorize deletion merely because the deadline has passed.

Deleting a bounded set of catalog rows detaches their PDF and cover
pointers through existing foreign keys and usage triggers. The immutable
object journals remain intact until existing PDF/cover GC completes R2
deletion. An interrupted R2 operation is retryable; a failed D1 batch rolls
back the pointer detachment. The same deadline remains scheduled until the
active records/progress are detached (and no legacy archive remains).
Restoring an entitlement stops further batches even if clearing the
deadline fails. Already detached data is not recoverable.

Migration 0037 adds a partial index for unresolved payment event lookups.
The Worker can optionally emit a bounded aggregate read-only sample
with the deployment variable `ORNA_RETENTION_GC_DRY_RUN=true` (default
unset). This runs after ordinary retention reconciliation in the existing
hourly Cron. It reports sampled eligible accounts, library rows, progress
rows and referenced bytes, not total production data or physical bytes
deleted. Archive-only accounts are reported separately. There are no user
IDs, record keys, PDF names or URLs in the report. The flag does not
enable destructive cleanup. Existing unrelated object GC is unchanged.

The destructive function is available only as an internal implementation
and exercised by isolated tests; no production request or scheduled entry
point invokes it. Before connecting it to Cron, verify provider-state
freshness and client reconciliation (an ordinary sync tombstone would
delete a device-local record, so retention must not emit such tombstones).
Review migration of existing archives independently. No production
destruction without separately approved dry-run evidence and compatibility
acceptance.

### Extension billing discovery

`GET /api/products/orna/billing/v1/config` returns `{enabled:true}` only when the commercial release gate and account service are available. It is anonymous, read-only, no-store and never exposes provider configuration, account data or credentials. Before launch it returns 404. The extension must fail closed on unavailable or unexpected responses and preserve its local reading flow.

## Canonical Subscription Console acceptance

The browser CI exercises the actual canonical Subscription page and client
module with isolated HTTP responses from the production entitlement resolver
(`scripts/orna-billing-state-browser-test.mjs`). The read-only matrix covers
Free, active and expired trial, complimentary grants, Plus, Pro,
scheduled downgrade, scheduled cancellation, canceled and past-due states.
It checks four locales, desktop/mobile light/dark layouts, automatic trial
indicators, status retry and the sign-in redirect. The dedicated Cloud Sync
and Devices browser suite (`scripts/orna-console-layout-browser-test.mjs`)
checks exact and above-quota meters, retained data and unavailable usage. Both
suites capture representative screenshots in the existing CI artifact. Checkout is disabled in this matrix;
the separate checkout browser suite and server integration tests cover payment
actions. No real customer, provider charge or production mutation is involved.

### Extension settings entitlement limits

With commercial cloud entitlement enforcement enabled, authenticated `GET /api/orna/v1/settings` includes additive `entitlement_limits` containing `synced_records` (null means unlimited) and `storage_bytes` (nonnegative integer). Values come from the effective entitlement resolver, including trials and admin grants, independent of the preferences CAS timestamp. The extension can detect upgrades on its existing settings poll; cached limits are not authorization. The existing opt-in and consent gates remain authoritative, and the legacy gate-off response is unchanged.
