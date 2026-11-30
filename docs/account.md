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
binding `EMAIL`, restricted to `accounts@swordlab.dev`. All account messages use the SwordLab display name and `contact@swordlab.dev` as Reply-To. The welcome email is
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

Production bindings (D1, public Turnstile site key and sender restriction) are
declared in `wrangler.jsonc`, so future production builds retain them. Branch
Previews use the separate empty `previews` block and must not bind production
account resources. Do not copy production secrets into Preview configuration.

The account page exposes separate Sign in and Sign up links. Registration
requires the managed Turnstile widget. After registration, the Check your inbox
screen retains the submitted address for resending without asking for it again;
the verification link expires after one hour. A valid sign-in attempt for an
unverified account also opens this screen.

Production activation checklist:

1. Ensure the `swordlab-website` Worker serves `swordlab.dev` and apply D1
   migrations using `npx wrangler d1 migrations apply swordlab-db-auth --remote`.
2. Enable Cloudflare Email Sending for `swordlab.dev` and confirm sender DNS
   configuration for `accounts@swordlab.dev`. Use the managed Turnstile widget
   restricted to `swordlab.dev`.
3. Configure independent `BETTER_AUTH_SECRET` (at least 32 characters) and
   `TURNSTILE_SECRET_KEY` with `npx wrangler secret put <name>`.
   Never log or commit their values.
4. Set `ORNA_EXTENSION_IDS` to verified Chrome/Edge extension IDs when
   available; until then extension authorization fails closed with
   `extension_unconfigured`. Obtain the ID from the installed Orna entry in
   `edge://extensions` or `chrome://extensions` (Developer mode), or the
   official store listing. Store the verified comma-separated IDs in the
   production Wrangler vars so subsequent builds preserve them. Unrecognized
   IDs return `invalid_client`. Do not add arbitrary redirect domains or
   automatically trust IDs supplied by a sign-in request. Preserve the
   extension ID when upgrading.
5. Deploy the reviewed main branch with `npm run build && npx wrangler deploy`.
   Confirm `/api/account/config` reports account and registration availability
   and `/api/auth/get-session` returns an unauthenticated session response.
6. Register using an owner-designated mailbox and verify actual delivery,
   resend, welcome email and password recovery. Test browser-extension
   authorization with real store IDs. Preview tests simulate email delivery
   and Turnstile; they do not establish live delivery.

For alternate deployments, `npm run configure:auth -- <database-uuid> <site-key>
<edge-id>,<chrome-id>` generates an ignored configuration file containing
non-secret values. Keep the default production configuration authoritative.

The user can still read and manage the local library with no account, while
offline, or if account infrastructure is unavailable.
