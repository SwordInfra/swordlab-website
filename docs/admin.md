# SwordLab administration

The private entry point is `/admin/`, currently redirecting to `/admin/orna/`.
The left navigation is product-scoped; additional products can add their own
routes and administrative APIs. The Orna page lists all registered SwordLab accounts
(including unverified accounts), searchable by name/email and paginated.
Selecting a user displays account metadata, effective sync mode (missing settings
means Off), number of active cloud library records (webpages, online PDFs, and
local PDF descriptors), separate PDF progress-entry count, cumulative Cloud storage, and the most recent
server-stored library or progress update.

Library counts exclude categories and deletion tombstones. A PDF progress
entry may exist without a corresponding active library record and is never
added to the library total. The last cloud update includes catalog mutations
(including deletion and category changes) as well as progress changes; it does
not represent a device heartbeat.

Cloud counts do **not** measure the local library, third-party providers or
the number of devices. Turning Cloud Sync off pauses synchronization; retained records and storage still count in the dashboard.
No reading content, record keys, passwords, session tokens, IP addresses or
device identifiers are exposed. The dashboard cannot modify identity data or delete accounts. It can manage complimentary Orna access.

## Authorization and deployment

Administration uses Cloudflare Zero Trust Access exclusively. It does not
require a SwordLab account, a separate login, or an application-managed
administrator allowlist.

Before deploying, create one self-hosted Access application protecting both
`swordlab.dev/admin` and `swordlab.dev/admin/*` with the same audience tag.
Configure its Allow policy for administrators only; do not use Bypass or
Everyone. All management APIs are under the protected path. The old
`/api/admin/*` prefix always returns 404.

The Worker independently validates the Access-issued JWT (RS256 signature,
issuer, audience and expiry) on every page and API request. Static Assets
Workers do not receive the native Access context. Configure the application
identifiers using Worker secrets (not a list of administrator identities):

```sh
npx wrangler secret put ADMIN_ACCESS_TEAM_DOMAIN
# Enter https://<team>.cloudflareaccess.com
npx wrangler secret put ADMIN_ACCESS_AUD
# Enter the Application Audience (AUD) tag of the /admin Access application.
```

The identifiers are available in the Zero Trust dashboard. If either is missing,
admin access fails closed. Requests to alternate hostnames are rejected, and
ordinary SwordLab cookies, extension tokens and unsigned identity headers do
not authorize admin access. Admin responses are not cached. Apply migration 0010 before deploying the storage metric and run the release-only backfill documented below. Keep production bindings out of previews.

After deployment, verify the Access login opens for an anonymous browser, an
allowed identity can open the dashboard without a SwordLab account, and an
unauthorized identity cannot access either pages or APIs. Revoke admin access
by editing the Cloudflare Access policy, not the Worker.

See [Cloudflare JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

## User management endpoints

- GET /admin/api/orna/users — optional q, page (default 1), limit (default 25,
  maximum 100); returns matching users and total count.
- GET /admin/api/orna/users/:id — returns one account with the same aggregate
  data, or 404. Both reads include effective plan, source, subscription, trial
  and complimentary grant. All queries are parameterized.
- PUT /admin/api/orna/users/:id/entitlement — same-origin JSON only, authorized
  by a verified Access JWT. Body: `{"plan":"pro","ends_at":1800000000000,"reason":"Early access"}`.
  The timestamp is UTC epoch milliseconds and must be in the future.
  The reason is optional (maximum 500 characters); an omitted or empty reason
  is recorded as an empty string. The actor, change and timestamps are always audited.
  Use `{"plan":"free","ends_at":null,"reason":"Revoke gift"}` to revoke only
  the complimentary grant. No payment, renewal, invoice or Paddle mutation
  is created. Every change records the verified Access subject, previous and
  new grant, expiry, timestamp and reason in the audit table.

## Complimentary account access

The user management page defaults to Simplified Chinese. Select a user, then use 套餐与权益 (Plan & access) to create, extend, change or revoke a
complimentary Plus or Pro grant. Select a calendar date; a new expiry is the next local midnight (valid throughout the selected date). An unchanged existing date preserves its exact expiry timestamp. Existing paid subscription and trial precedence
is unchanged; a complimentary grant can only raise the resulting effective
plan, never reduce an existing entitlement. Expiry is evaluated against
server time and automatically falls back to any active subscription/trial or
Free. Cloud retention includes the grant and preserves the existing 60-day
policy. The commercialization release gate remains unchanged; Admin grant
management is accessible while public billing is disabled.

Apply `0025_orna_admin_grants.sql` before deploying the Worker. The migration
is additive and creates no grants or payments. The shared billing service
(`getEntitlements`, `setAccountGrant`) is the authoritative source for
plan resolution and internal grant mutations; payment reconciliation retains
ownership of real provider subscription snapshots.



## Cloud storage usage

Cloud storage is the logical size of committed, catalog-referenced R2 PDFs and PDF thumbnails,
not physical bucket billing usage. It excludes incomplete multipart uploads,
orphan/superseded objects, metadata, and files on local devices or third-party
providers. Turning Store online PDFs off retains the archived bytes; deleting
a PDF or disabling Cloud Sync removes its contribution.

The aggregate is persisted as `user.orna_storage_bytes` (integer bytes).
Each live PDF and thumbnail pointer retains its last confirmed size; R2 completion supplies
the authoritative length. D1 triggers maintain the counter in the same
transaction as journal publication, replacement, deletion or cascade. Admin
reads the user column directly and does not scan PDF objects or aggregate sizes.

Release order: apply `0010_orna_pdf_storage_usage.sql` before deploying the
new Worker, then run the one-time backfill after the new Worker is active
and old in-flight writes have finished. No recurring backfill runs in production.
From the repository root, install dependencies and supply
`CLOUDFLARE_API_TOKEN` (D1 write), `ORNA_R2_ACCOUNT_ID`,
`ORNA_R2_ACCESS_KEY_ID` and `ORNA_R2_SECRET_ACCESS_KEY` (R2 object read)
through the environment, not the command line:

```sh
node scripts/backfill-orna-storage-usage.mjs          # dry run
node scripts/backfill-orna-storage-usage.mjs --apply  # backfill and verify
```

The script reads only unmeasured catalog pointers, issues R2 HEAD requests
(no PDF downloads or bucket listing), and conditionally updates the same
pointer if it still exists. Repeated runs are safe. The script exits nonzero
on a missing object, unresolved sizes or a counter mismatch (apply mode).
After migration 0011, the verification also includes committed cover bytes. Do not consider storage usage complete until the apply result reports
`unknown: 0` and `mismatched: 0`.

## Commercialization routes

The design-only Pricing, Install and Subscription previews have been retired.
Their old `/admin/orna/preview/` routes return 404 after Access verification,
including for signed-in administrators. Use the canonical customer pages:

- [Pricing](https://swordlab.dev/products/orna/pricing/)
- [Install](https://swordlab.dev/products/orna/download/)
- [Subscription](https://swordlab.dev/console/orna/subscription/)
- [Devices](https://swordlab.dev/console/orna/devices/)

The canonical subscription and usage APIs require the customer's verified
SwordLab session; administrator Access does not grant access to another
customer's subscription. Commercialization and checkout have independent
deployment-controlled gates. Invitation-only registration is enforced by
the account service during closed beta.

The separate [Paddle Sandbox](https://swordlab.dev/admin/orna/preview/paddle/)
remains Access-protected and is not part of the retired design preview.
It also requires a verified SwordLab session for account-specific operations.
See [payment acceptance](orna-payment-provider.md).
