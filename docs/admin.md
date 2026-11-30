# SwordLab administration

The private entry point is `/admin/`, currently redirecting to `/admin/orna/`.
The left navigation is product-scoped; additional products can add their own
routes and read-only APIs. The Orna page lists all registered SwordLab accounts
(including unverified accounts), searchable by name/email and paginated.
Selecting a user displays account metadata, effective sync mode (missing settings
means Off), settings update time, number of distinct cloud progress records,
and the most recent server-stored progress update.

Cloud counts do **not** measure the local library, third-party providers or
the number of devices. Turning sync off does not delete existing cloud records.
No reading content, record keys, passwords, session tokens, IP addresses or
device identifiers are exposed. The dashboard cannot modify or delete accounts.

## Authorization and deployment

The Worker requires a verified Better Auth web session and an exact user ID in
the comma-separated `ADMIN_USER_IDS` Worker secret, for both page routes and
every API request. A plugin bearer token cannot grant admin access. Missing
configuration denies all users; registration cannot assign admin privileges.
The Worker handles admin paths before static assets; responses are not cached.
Use only trusted, owner-confirmed account IDs. Do not add ordinary users.

No database migration is required. After the intended admin has registered and
verified their SwordLab account, an authorized operator can look up their
immutable ID in D1 (replace the example address with the confirmed address):

```sh
npx wrangler d1 execute swordlab-db-auth --remote --command "SELECT id FROM user WHERE email='owner@example.com' AND emailVerified=1"
npx wrangler secret put ADMIN_USER_IDS
```

Paste the verified ID (or comma-separated IDs for multiple approved admins).
Do not commit this allowlist or bind production account data to branch previews.
Deploy reviewed main as usual. Verify that the owner can access /admin/ and
that a regular account gets 403; an anonymous visitor is redirected to sign in.
Remove an ID from the secret to revoke its admin access.

## Read-only endpoints

- GET /api/admin/orna/users — optional q, page (default 1), limit (default 25,
  maximum 100); returns matching users and total count.
- GET /api/admin/orna/users/:id — returns one account with the same aggregate
  data, or 404. All queries are parameterized.
