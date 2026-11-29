# SwordLab shared accounts

## Scope

The studio owns one account namespace, independently of Orna. The
website implements the account center at `/account/`: email/password
registration, verification (one-hour link), welcome message after verification,
resending verification, sign-in, sign-out and password recovery. Accounts do not
require or upload reading records. No xReader identities, secrets or database
are shared. Google Drive authorization is separate work. Optional Orna Cloud progress uses the same verified extension principal, with its own [schema and protocol](orna-cloud.md).

Better Auth 1.7.12 uses the dedicated `AUTH_DB` Cloudflare D1 binding, persistent
rate limiting and Secure/HttpOnly/SameSite=Lax cookies. Registration requires
Cloudflare Turnstile with hostname verification and working email configuration.
Verification, welcome and reset messages use the Cloudflare Email Service
binding `EMAIL`, restricted to `verify@swordlab.dev`. The welcome email is
best-effort after verification, and does not block account activation.

## Browser extension authorization

The Orna client (Chrome/Edge MV3) opens the hosted account page with
`client_id`, the exact `https://<extension-id>.chromiumapp.org/swordlab`
redirect, random state, and an S256 PKCE challenge. The user signs in and
explicitly approves the connection. The server checks its client allowlist,
session, verified email and same-origin POST, then returns a two-minute code.
Codes are hashed in D1 and consumed atomically, only with the matching client,
redirect and verifier.

`POST /api/orna/v1/account/token` returns an opaque, scoped token
after successful exchange. `GET /api/orna/v1/account/me` returns identity
only; `POST /api/orna/v1/account/logout` revokes the extension token.
The token is hashed at rest on the server, expires at most seven days after
exchange (and no later than the backing web session), and is invalidated by
web-session deletion, including password reset. No refresh token is issued;
the user can sign in again. The browser extension stores the credential
separately from reading records and never includes it in backup files.

## Production activation

The base Wrangler configuration deliberately has no production bindings, so
static pages and branch previews remain usable without access to production
account data; auth API operations return 503 until configured. Do not deploy
the unbound configuration over an active production account service.

1. Ensure the `swordlab-website` Worker serves `swordlab.dev`; review existing
   Pages/domain bindings before changing them.
2. Create a dedicated D1 database: `npx wrangler d1 create swordlab-db-auth`.
   Do not reuse xReader's database. Record its UUID.
3. Enable Cloudflare Email Sending for `swordlab.dev` and verify DNS/sender
   configuration for `verify@swordlab.dev`. Create a Turnstile managed widget
   restricted to `swordlab.dev` and save its public site key and private secret.
4. Obtain the actual Chrome/Edge extension IDs from their store listings or
   browser extension-management pages. Do not add arbitrary redirect domains.
   Test/unpacked IDs can be explicitly allowlisted; preserve the existing
   extension ID and installation when upgrading.
5. Generate the binding configuration (contains no secrets):
   `npm run configure:auth -- <database-uuid> <site-key> <edge-id>,<chrome-id>`.
   This creates ignored `wrangler.auth.jsonc`. Preserve a copy of this config
   in the deployment environment; the values are not passwords. The extension
   allowlist uses `ORNA_EXTENSION_IDS`. Regenerate the configuration before deployment.
6. Store independent random `BETTER_AUTH_SECRET` (at least 32 characters)
   and `TURNSTILE_SECRET_KEY` through
   `npx wrangler secret put <name> --config wrangler.auth.jsonc`.
   Never log or commit their values.
7. Review and apply `npx wrangler d1 migrations apply swordlab-db-auth --remote --config wrangler.auth.jsonc`.
   Deploy with `npm run build && npx wrangler deploy --config wrangler.auth.jsonc`
   after both PRs are reviewed. Production deployment automation must use the
   generated configuration, not the unbound preview file.
8. Confirm account configuration, register with an owner-designated mailbox,
   verify actual delivery and welcome email, exercise password recovery, and
   test sign-in/out from both real browser extensions. Preview tests simulate
   email delivery and Turnstile; they do not establish live delivery.

The user can still read and manage the local library with no account, while
offline, or if account infrastructure is unavailable.
