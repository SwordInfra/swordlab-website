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

## Closed beta: invitation-only registration

`ACCOUNT_INVITE_ONLY=true` requires a valid invitation on every new public
email signup, including registration initiated by the browser extension.
Existing accounts, login, password reset, verification and resending email are
unchanged. The Worker validates Turnstile before atomically claiming an
invitation; frontend validation is only a convenience. Codes contain 120 bits
of randomness, are stored only as SHA-256 digests, and expire after 7 days by
default (administrator may choose 1–30 days). Each code binds to one normalized
email; retries for that same address are allowed before expiry/revocation so a
failed registration or email delivery does not consume another invitation.
Normal codes cannot be reused by different addresses. Administrators may also
create a test invitation (`{"test":true}`) for CI: it has no expiry or usage
limit and does not bind to an email. Test codes still require the normal
Turnstile challenge, registration, and email verification. Store the code in
a protected GitHub Actions secret such as `SWORDLAB_TEST_INVITE_CODE`; revoke
it if exposed. Never distribute test codes to ordinary invitees. The admin
page displays each code only at issuance; subsequent listing shows its type,
status and (for ordinary codes) claim email, not the code.

Use the existing Cloudflare Access-protected
`/admin/account/invitations/` page to generate, copy and revoke codes. The
admin API requires a verified Access JWT and same-origin POST for writes.
Revoking an invitation does not revoke an existing account. The schema is
additive; apply `0030_account_invitations.sql` and
`0032_account_test_invitations.sql` to AUTH_DB before deploying the Worker.
The latter adds only a test-type flag and preserves all existing invitations.
During the approved closed beta, existing and newly invited verified users
may use the normal production billing flow, not a separate testing checkout. Setting `ACCOUNT_INVITE_ONLY=false`
restores open registration; this is an explicit release decision.

## Early Access waitlist (superseded staged backend)

The account-level waitlist design below is superseded by [#215](https://github.com/SwordInfra/swordlab-website/issues/215).
Do not enable it in production. See the [Orna product membership architecture](orna-membership.md) for the replacement.


Apply additive AUTH_DB migration `0038_account_waitlist.sql` before enabling
the new mode. The existing production invitation-only configuration remains
unchanged in this phase. **Do not set `ACCOUNT_REGISTRATION_MODE=waitlist`
until the public and admin UI cutover is deployed and tested.** Unsetting this
new variable restores the previous registration configuration without deleting
waitlist records or existing accounts.

In waitlist mode:

- `POST /api/account/waitlist` accepts `{email,turnstileToken}` from the same
  origin. Turnstile is verified server-side; 10 successful challenge attempts
  per client IP per hour are allowed. Rate keys are derived using the auth
  secret and expired counters are pruned hourly. Duplicate submissions and
  existing accounts receive the same success response, without creating users
  or starting trials.
- `GET /admin/api/account/waitlist` supports `page`, `limit`, `search` and
  `status`. The same Access JWT and origin protections as existing admin
  APIs apply. `POST` accepts `{action:"add",email}` or
  `{action:"add_and_approve",email}` (add and immediately invite), or
  `{action:"approve"|"resend"|"revoke",ids:[...]}` (up to 20 IDs).
  Results are per entry; failed deliveries can be retried. Resending rotates
  the old link; links expire after seven days. The admin list never exposes
  plaintext tokens. Revocation and resend reject in-flight signup claims.
- Signup requires `waitlistToken` plus the matching normalized email; the
  old invitation code is not accepted in this mode. A short atomic claim
  prevents concurrent redemption. The claim is released after the auth
  request; existing accounts cannot redeem again and may use the standard
  verification resend or recovery flow. Email verification and the automatic
  trial remain unchanged.
- The approved invitation uses the shared account email template. The link
  carries a secret token; the cutover UI must remove it from the address bar
  and prevent referrer leakage, preserve it only for the current signup flow,
  and never include it in telemetry or logs.

The protected `/admin/account/waitlist/` page supports search, status filters,
pagination, bulk approval, individual resend/revoke and direct email invitation.
It remains inactive until the new mode is enabled.

The remaining public UI, public launch/open mode configuration, old-code removal
and CI workflow cutover are tracked in
[#215](https://github.com/SwordInfra/swordlab-website/issues/215).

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
including persistent Orna device sessions. Password resets also revoke device
sessions. Product settings remain in the Console.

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
Legacy clients omit `session_version`: their token expires within seven days
or at web-session expiry, whichever comes first. They remain supported during
rollout. A new client sends `session_version: 2` with the existing PKCE exchange
and receives `access_token`, `refresh_token`, `token_type`, `expires_at` (epoch
milliseconds), `device_id` and `user` (id/name/email). The access credential
expires in one hour; the independent device session has no routine idle or
absolute expiry. Website sign-out/expiry does not sign out Orna. Password
changes/resets, email verification removal, account deletion and explicit
device revocation invalidate the device.

- `POST /api/orna/v1/account/upgrade`: authenticate with the still-valid
  legacy bearer. JSON: `client_id`, `next_access_token`, `next_refresh_token`.
  Consumes the legacy grant and returns persistent credentials. An already
  expired legacy grant requires interactive authorization once.
- `POST /api/orna/v1/account/refresh`: JSON: `client_id`, current
  `refresh_token`, `next_access_token`, `next_refresh_token`. All token strings
  are independently generated 32-byte cryptographic random values encoded as
  unpadded base64url. Persist the complete proposal before making either request.
  A successful rotation replaces the refresh hash atomically; retrying exactly
  the same proposal (including after a lost response or restart) returns the
  same credential pair and original expiry. A different replay fails. If an
  exact retry returns an already expired access credential, persist the result
  and rotate again. Use single-flight renewal; do not infer account switches
  from token changes. A previous access token remains valid only until its
  original expiry or the following rotation, whichever is sooner.
- `POST /api/orna/v1/account/logout`: accepts the access bearer or JSON
  `client_id` and current `refresh_token`. A refresh in flight at sign-out
  requires revocation of both possible current refresh tokens (including the
  persisted proposal); no credential may restore the local session afterward.
  `invalid_grant` from upgrade/refresh indicates the proposal was rejected;
  network, 429 and 5xx failures are retryable and must retain local identity.

D1 stores only token hashes. Device session IDs and signed PDF reader/upload
tickets remain stable across ordinary rotations; tokens and proposals must
never be logged, exported, or made accessible to content scripts. Access to
existing cloud APIs still requires a valid access credential and all normal
account, mode, consent and entitlement checks. Trial/subscription expiration
is independent of authentication.

Apply migration `0012_orna_device_sessions` before deploying this Worker.
Deploy the compatible backend before releasing the v2 extension. Test against
an isolated database first; never trust an expired legacy grant to upgrade.
Existing legacy clients can continue until their original expiry; no mass
migration creates indefinite sessions without possession of a live grant.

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

### API-driven registration acceptance

Normal CI runs `node --test test/account-invitations.test.mjs` against the
real Worker and a disposable D1 database. It issues ordinary and reusable
test invitations through the protected admin API, checks rejection and
revocation, registers two independent accounts with the same test invitation,
consumes the generated email verification links, signs in and checks the
entitlement API for independent seven-day Pro trials. Replaying verification
must neither extend the trial nor send another welcome email. Email delivery
and Turnstile transport are simulated in this isolated test; no production
account or secret is required.

After deployment, manually dispatch the **Production registration API
acceptance** workflow from main:

```sh
gh workflow run production-registration.yml --ref main
```

It uses the existing `SWORDLAB_TEST_INVITE_CODE` secret only for a negative
production registration probe, with a dummy Turnstile token and a reserved
`.invalid` recipient. The production service must reject the challenge
before registration. The workflow also checks anonymous session and
entitlement isolation, invitation-only configuration, and the real
Cloudflare Siteverify success, invalid and spent-token responses using
Cloudflare's published test credentials. It does not change production
keys, accept a dummy token on production, create a paid account, use a
browser or persist artifacts. No additional secret is needed.

This production probe does not prove that the configured invitation matches
a database record, that a real challenge can be completed, or that a real
email arrives. Positive production registration/delivery requires a genuine
Turnstile challenge and an owner-designated test mailbox; retain that as a
separate integration check, not a gate on every code commit. Never introduce
a production bypass to automate it. See
[Cloudflare's test-key documentation](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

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
