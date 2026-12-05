# Orna billing foundation (phase 1)

Master: SwordInfra/Orna#198. Implementation: #97. The domain is Orna-specific;
SwordLab account identity and Orna cloud settings remain independent.

## Commercialization release gate

The payment/checkout/trial release configuration is
`ORNA_COMMERCIALIZATION_ENABLED`. Only the exact string `true` enables
commercialization. Missing or malformed values are disabled. The committed
production configuration in wrangler.jsonc is explicitly `false`.

While disabled, commercial APIs and non-allowlisted commercial routes return
404 with no-store before accessing auth, D1 or website assets:

- `/api/products/orna/billing[/...]` (web)
- `/api/orna/v1/billing[/...]` (extension)
- any non-allowlisted subroute or mutation under the pricing, subscription
  and device namespaces.

The owner-approved prelaunch UI is public at
[Pricing](https://swordlab.dev/products/orna/pricing/).
Only exact GET/HEAD HTML entries are allowed for pricing,
`/console/orna/subscription/` and `/console/orna/devices/`. Console pages
retain the verified-session check and expose no personal billing data.
Paid plan buttons are disabled and marked Coming soon; the 7-day Pro
trial offer is informational only. No checkout or activation code is
shipped in these public pages. The independent server flag
`ORNA_CLOUD_ENTITLEMENTS_ENABLED=true` enforces plan capabilities and cloud
record limits before checkout launch. Either flag enables cloud enforcement;
only the commercialization flag enables billing and trials. With both flags
off, legacy cloud behavior remains unchanged. No trial or payment is activated. The private preview remains
Access-protected and can show future illustrative designs separately.

Future phases must keep activation and purchase controls disabled until
an authoritative enabled response. UI visibility alone never enables
commercialization. Trial, checkout, webhook and enforcement entry points
must validate authorization and the server gate. Full live billing UI,
device controls, retention and quota enforcement require separate release
approval.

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
machine, fingerprint or permanent installation ID. The independent device-enforcement
gate remains off pending extension and Console integration.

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

`ORNA_DEVICE_LEASES_ENABLED=true` enables admission independently of billing and
Cloud Sync. Apply additive migration `0029_orna_online_leases.sql` first.
The production flag is initially false. No existing session is deleted by the
migration. Existing extension sessions acquire a lease on their next online request.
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

Do not enable enforcement until extension heartbeat/error handling and the
Console management page have been integrated and accepted. The Console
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
The cloud entitlement and retention lock are checked in the D1 read/write
transaction as well as at the API boundary. A denied write cannot advance the
library cursor, commit a PDF or cover, or modify cloud settings.

A missing retention journal does not grant cloud access. A previously
unclassified Free account's existing cloud data and settings remain intact;
this phase does not invent a retroactive 60-day retention deadline. Historical
data correction is owner-managed, not an automated migration. Accounts with a
recorded entitlement loss retain the previously approved 60-day policy.
Re-entitlement before expiry restores access with the same saved settings;
logical expiry remains locked. No physical deletion, historical backfill or
checkout release is introduced here. With both flags off, existing behavior is unchanged.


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
  has consumed its trial. Activation is an authenticated idempotent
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

## Explicit Pro trial (phase 2)

- GET /api/products/orna/billing/v1/trial (verified web session)
- POST /api/products/orna/billing/v1/trial (same session and same-origin check)
- GET /api/orna/v1/billing/trial (existing extension bearer token)
- POST /api/orna/v1/billing/trial (same bearer token)

All four endpoints are unavailable (404) while the commercialization gate
is off. Status reads, login, registration and installation never start a trial.
Activation requires an explicit JSON body `{"confirm":true}`; account ID and
timestamps are never supplied by the client. GET returns the same entitlement
snapshot plus `eligible` and `reason` (null, trial_used, subscription_exists).
A verified account with no trial and no subscription snapshot is eligible;
existing and newly registered accounts follow the same rule. This is the
proposed launch policy, subject to owner approval before the gate is enabled.
Any subscription snapshot, including canceled/pending, blocks first-time
activation (409); payment integration must preserve subscription history for
eligibility. The account must still be verified when activation executes.

The server clock starts a seven-day interval (604800000 ms). The D1 transaction
conditionally inserts one row with the account primary key, then reads its
entitlements. Concurrent requests or retries return the original interval,
including after expiry, and cannot extend it. Active paid subscriptions take
precedence. Expiry is evaluated at read time: absent active paid entitlement,
the account resolves Free at the exact end timestamp. No payment method,
checkout, automatic billing, cloud deletion or quota enforcement occurs here.
The entitlement journal requires migrations 0021 and 0025 in addition to 0013. See [complimentary access](admin.md#complimentary-account-access).
The existing-account transition belongs to phase 6. Physical expiry cleanup is deferred; this release must only enforce logical inaccessibility.

HTTP errors: 400 invalid consent/body, 401 unauthenticated, 403 invalid
origin/ineligible account, 405 unsupported method, 409 existing subscription,
503 unavailable. All responses are no-store.

Production stays disabled until final launch acceptance; these API contracts
can be exercised with an isolated test D1 and enabled local configuration.
Do not activate a production trial merely to review the private UI. See #106
for the final route and consumer inventory.

## Deployment / rollback

Merge only after tests and CI succeed. Keep the production gate false. The
additive migration can be applied while disabled through the normal controlled
D1 migration process, after approval. Do not enable until phase 9 acceptance
and explicit release authorization. Before enabling, ensure schema present,
provider credentials and all downstream checks are ready. Roll back application
code or disable gate without dropping tables or deleting existing cloud data.
After launch, disable behavior must be reviewed against paid-customer and
webhook obligations in phases 3/6/9; switching off this gate alone must not
discard payment events. No production migration or deployment is performed by
this PR.

## Paid subscription reconciliation (phase 3a)

See [payment provider evaluation and reconciliation](orna-payment-provider.md)
for the provider decision, migration 0014, trusted adapter contract and
remaining sandbox acceptance. No public payment route is registered yet.


## Cloud retention journal (phase 6)

Turning Cloud Sync Off never starts a retention deadline. An effective paid
Plus/Pro period or active trial retains cloud data regardless of settings.
Migration 0021 adds an account-scoped journal of the last known eligible
interval or its continuous loss time. Production trial activation and payment
reconciliation update it atomically with entitlement state; the hourly
commercialization-gated cron reconciles natural expiries and seeds currently
eligible accounts. A scheduled cancellation retains the active paid interval.
An overlapping trial delays loss until the last grant ends. Repeated inactive
snapshots preserve the original loss timestamp; renewal before the deadline clears it.
The deadline is lost_at + 60 UTC days (5,184,000,000 ms). Delayed expiry scans
use the recorded grant end, not the scan time.

The journal is non-destructive. It never infers a downgrade from absent
billing history, a Cloud Sync toggle or sandbox payments. The migration
does not backfill pre-commercial accounts. With commercialization enabled,
a previously eligible account that loses its entitlement cannot access
cloud synchronization, catalog, progress, archived PDFs or covers. All
devices are subject to the same server-side check, including existing
Worker PDF tickets. Previously issued direct R2 URLs have a finite
lifetime (at most two hours) and are not remotely revocable; no new
URLs are issued after loss of entitlement. Local copies remain readable.

Renewal before the 60-day deadline restores access without deleting data
or changing the saved Cloud Sync setting. At the deadline, the retained
dataset is logically expired; the request-time check does not rely on
cron. The journal preserves expiry even if a later paid grant arrives.
A fresh cloud dataset after expiry requires a separate lifecycle decision.
Physical D1/R2 deletion is deferred. Existing-user rollout and user-facing
retention notifications remain separate work.

### Extension billing discovery

`GET /api/products/orna/billing/v1/config` returns `{enabled:true}` only when the commercial release gate and account service are available. It is anonymous, read-only, no-store and never exposes provider configuration, account data or credentials. Before launch it returns 404. The extension must fail closed on unavailable or unexpected responses and preserve its local reading flow.
