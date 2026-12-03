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

Email logos use `https://assets.swordlab.dev/swordlab-email.png`. The public
assets hostname is bound to the same `swordlab-website` Worker as the website,
but routed to an exclusive public allowlist before any account, administration
or general static handling. The private R2 download binding is restricted to
the CRX3 update feed, configuration profiles and immutable signed CRX packages.
The main website may be protected by Cloudflare Access, so email clients must
not fetch images from that origin. Keep the assets hostname publicly accessible.
Update the approved PNG at `public/assets/swordlab-email.png` through the
normal website PR and deployment. Verify that the public logo returns HTTP
200 and `image/png` without cookies before sending account mail.

## Profile settings

Verified users open `/account/?view=profile` to edit their display name (the
Username row), upload or remove a profile photo, and change their password.
The email is read-only. Name and photo changes save independently with no
page-level Save changes button. Images are cropped and encoded in the browser
as 256px JPEG thumbnails (maximum 64 KiB of encoded data), stored in the
existing D1 user image field; original files and metadata are not uploaded.
The API accepts only the authenticated user's name/image patch, rejects
remote image URLs and oversized images, and validates the same-origin session.
Password changes require the current password and revoke other sessions,
including extension credentials tied to revoked sessions. No schema migration
is necessary. Product settings remain in the Console.

## Browser extension authorization

The Orna client (Microsoft Edge MV3) opens the hosted account page with
`client_id`, the exact `https://<extension-id>.chromiumapp.org/swordlab`
redirect, random state, and an S256 PKCE challenge. The user signs in and
explicitly approves the connection. The server checks the official production
CRX ID (`ORNA_CRX_EXTENSION_ID`), exact callback, session, verified email and
same-origin POST, then returns a two-minute code. Unapproved IDs are rejected at
authorization, exchange and every session lookup (including PDF reader tickets).
Previously issued credentials for other IDs are invalid immediately; their
stored hashes expire normally. The allowlist is not cryptographic attestation of
client code and does not replace PKCE or account authorization. Existing direct
R2 signed URLs remain subject to their original short expiry. No D1 migration is
required. Local tests may configure their own ID against isolated test bindings;
production never allows arbitrary development IDs.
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

If the email provider rejects a verification request, the API reports
`email_unavailable` rather than claiming delivery. The unverified account
can request another link using Resend. Worker logs record the email kind and
provider error code only, never the recipient or verification URL.

Production activation checklist:

1. Ensure the `swordlab-website` Worker serves `swordlab.dev` and apply D1
   migrations using `npx wrangler d1 migrations apply swordlab-db-auth --remote`.
2. Enable Cloudflare Email Sending for `swordlab.dev` and confirm sender DNS
   configuration for `accounts@swordlab.dev`. Use the managed Turnstile widget
   restricted to `swordlab.dev`.
3. Configure independent `BETTER_AUTH_SECRET` (at least 32 characters) and
   `TURNSTILE_SECRET_KEY` with `npx wrangler secret put <name>`.
   Never log or commit their values.
4. Verify `ORNA_CRX_EXTENSION_ID` matches the Orna production signing public
   key and release identity. Missing or malformed configuration fails closed.
   Before deployment, coordinate protected production acceptance to use the
   approved ID, not the retired upgrade fixture ID.
5. Deploy the reviewed main branch with `npm run build && npx wrangler deploy`.
   Confirm `/api/account/config` reports account and registration availability
   and `/api/auth/get-session` returns an unauthenticated session response.
6. Register using an owner-designated mailbox and verify actual delivery,
   resend, welcome email and password recovery. Test browser-extension
   authorization with the official signed CRX ID. Preview tests simulate email delivery
   and Turnstile; they do not establish live delivery.

For alternate deployments, `npm run configure:auth -- <database-uuid> <site-key>` generates an ignored configuration file containing
non-secret values. Keep the default production configuration authoritative.

The user can still read and manage the local library with no account, while
offline, or if account infrastructure is unavailable.

## Public navigation

The studio landing, Orna product and download pages share a session-aware
header. A same-origin, uncached `GET /api/auth/get-session` checks the existing
browser cookie. Verified sessions replace Sign in / Sign up with Console
and the user's display name linking to their account profile. No identity
or session credential is persisted by the navigation itself. Restoring a
page from browser history or revisiting its tab refreshes the session.
Anonymous or unavailable sessions retain public sign-in and sign-up links.

### Orna normal-tab authorization

New Orna clients add `transport=tab` to the hosted account page request.
After the same authenticated authorization API issues the PKCE-bound code,
the account page replaces its own URL fragment with the validated callback.
The initiating extension tab observes the fragment and performs the existing
code exchange. The code is not sent in a new web request. Clients without
this transport flag retain their existing browser identity redirect. Deploy
this website support before publishing the matching extension release.
