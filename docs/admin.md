# SwordLab administration

The private entry point is `/admin/`, currently redirecting to `/admin/orna/`.
The left navigation is product-scoped; additional products can add their own
routes and read-only APIs. The Orna page lists all registered SwordLab accounts
(including unverified accounts), searchable by name/email and paginated.
Selecting a user displays account metadata, effective sync mode (missing settings
means Off), number of active cloud library records (webpages, online PDFs, and
local PDF descriptors), separate PDF progress-entry count, and the most recent
server-stored library or progress update.

Library counts exclude categories and deletion tombstones. A PDF progress
entry may exist without a corresponding active library record and is never
added to the library total. The last cloud update includes catalog mutations
(including deletion and category changes) as well as progress changes; it does
not represent a device heartbeat.

Cloud counts do **not** measure the local library, third-party providers or
the number of devices. Confirmed Cloud Sync disable permanently deletes that account’s cloud records.
No reading content, record keys, passwords, session tokens, IP addresses or
device identifiers are exposed. The dashboard cannot modify or delete accounts.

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
not authorize admin access. Admin responses are not cached. No database
migration is required. Keep production bindings out of previews.

After deployment, verify the Access login opens for an anonymous browser, an
allowed identity can open the dashboard without a SwordLab account, and an
unauthorized identity cannot access either pages or APIs. Revoke admin access
by editing the Cloudflare Access policy, not the Worker.

See [Cloudflare JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

## Read-only endpoints

- GET /admin/api/orna/users — optional q, page (default 1), limit (default 25,
  maximum 100); returns matching users and total count.
- GET /admin/api/orna/users/:id — returns one account with the same aggregate
  data, or 404. All queries are parameterized.
