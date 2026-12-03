# Orna billing foundation (phase 1)

Master: SwordInfra/Orna#198. Implementation: #97. The domain is Orna-specific;
SwordLab account identity and Orna cloud settings remain independent.

## Commercialization release gate

The single authoritative server configuration is
`ORNA_COMMERCIALIZATION_ENABLED`. Only the exact string `true` enables
commercialization. Missing or malformed values are disabled. The committed
production configuration in wrangler.jsonc is explicitly `false`.

While disabled, the Worker returns 404 with no-store for all reserved routes,
including direct HTML/index paths, before touching auth, D1 or website assets:

- `/products/orna/pricing[/...]`
- `/console/orna/subscription[/...]` and `/console/orna/devices[/...]`
- `/api/products/orna/billing[/...]` (web)
- `/api/orna/v1/billing[/...]` (extension)

Existing install, account, settings, library, progress and PDF storage endpoints
are unchanged. A disabled gate is **legacy mode**, not Free entitlement
enforcement. No migration, trial or payment activation is required for users to
continue reading. The preview PRs remain isolated from production assets/CRX.

Future phases must share this single server gate: UI defaults hidden until an
authoritative enabled response; cached, unavailable or invalid state must not
surface purchase actions. Trial, checkout, webhook and enforcement entry points
must validate their own auth/authorization in addition to the appropriate gate.
Do not enable the gate just to preview the UI; use isolated local or sandbox
configuration. Add direct-route, old-client and disabled legacy regressions
for every new commercial surface. No provider-specific behavior exists yet.

## Plan catalog (server owned)

Monthly USD price in integer cents; decimal GB = 1,000,000,000 bytes. This
does not change the existing single-file upload limit (1 GiB). A null limit
means no plan-defined limit, not unlimited infrastructure resources.

| Plan | Price cents | Active synced records | PDF storage bytes | Devices |
|---|---:|---:|---:|---:|
| free | 0 | 0 | 0 | 0 |
| plus | 500 | 1000 | 20000000000 | 3 |
| pro | 1000 | null | 100000000000 | 10 |

All plans have unrestricted local record counts. Plus and Pro include
cloud library sync, online PDF progress sync and online PDF storage. Only
Pro includes local PDF file and page-progress synchronization. Active records
exclude tombstones; category and exact storage accounting/enforcement are
defined in phase 4. A device is a registered browser-profile installation;
phase 5 implements counting. This catalog expresses proposed entitlements, but
does not impose new quotas in this phase.

## D1 migration 0012

Two Orna-owned tables reference the authenticated SwordLab user with cascading
account deletion. The migration is additive and creates no rows:

- orna_subscriptions: one current paid subscription snapshot per account.
  plan is plus/pro; status pending/active/past_due/canceled;
  period_start_at, period_end_at, updated_at are UTC epoch milliseconds;
  cancel_at_period_end is an integer boolean. Payment provider/customer/event
  identity and reconciliation history are future additive migrations.
- orna_trials: one trial per user, started_at and ends_at in UTC epoch
  milliseconds; duration exactly 604800000 ms. A row records that an account
  has consumed its trial. Activation is a later authenticated idempotent
  operation; reading entitlements never creates rows.

Both snapshots are read together in a D1 batch. A valid active paid period
takes precedence; an active trial grants Pro only if there is no active paid
period. Intervals are half-open (start inclusive, end exclusive). Cancellation
scheduled at period end keeps the subscription active through the paid period.
Pending, canceled or past_due snapshots do not independently grant paid access.
Absent/expired state resolves Free. Malformed state returns an error, never a
paid grant. Grace periods, existing-user transition and retention are unresolved
policy in phase 6; do not apply this resolver to existing production cloud
enforcement before the complete release.

## Read-only API v1

- GET /api/products/orna/billing/v1/entitlements (verified web session)
- GET /api/orna/v1/billing/entitlements (existing extension bearer token)

Both derive the user from authentication, not the request query or body. Return
schema_version (1), server_time_ms, effective_plan (free/plus/pro), source
(free/subscription/trial), entitlements (id, monthly_price_usd_cents, limits,
capabilities), trial (status, started_at, ends_at), and subscription
(null or a provider-neutral snapshot with active boolean). Responses are
no-store. 404 when disabled, 401 unauthenticated, 405 wrong method, 403 wrong
origin, 503 entitlements_unavailable when the database/state cannot be read.

No mutation API, public plan page, trial eligibility decision, provider, or
entitlement enforcement in phase 1.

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
