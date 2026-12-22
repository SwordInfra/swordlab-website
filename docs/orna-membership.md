# Orna product membership and activation

Status: staged foundation for [#215](https://github.com/SwordInfra/swordlab-website/issues/215)
and [#221](https://github.com/SwordInfra/swordlab-website/issues/221).
The staged admission API and product authorization checks become active only
after the durable cutover. Account signup and the production cutover are
still unchanged.

## Independent lifecycles

- SwordLab identity: account, verified email, sessions and profile. After
  cutover, account registration will be open independently of Orna.
- Orna admission: a product-specific waitlist or open admission policy.
  Approval is eligibility, not activation, and grants no trial.
- Orna membership: one immutable first-activation record per account.
- Orna entitlements: existing trial, subscription and complimentary grants.
  Membership is not itself a paid entitlement.

## Storage and transaction contract

Migration `0039_orna_memberships.sql` adds two tables:

| Table | Meaning |
| --- | --- |
| orna_membership_cutover | Immutable singleton and database-clock boundary in epoch milliseconds; absent during staging. |
| orna_memberships | User ID (primary key and account FK), activation timestamp, source (`grandfathered` or `activation`). |

An account deletion cascades to its membership. Membership has no separate
expiry or subscription-derived state. Grandfathered timestamps record the
migration boundary, not an invented historical first-use timestamp.

The internal `prepareOrnaActivation` statement inserts a membership only
for an existing verified account after the cutover marker. A database
trigger atomically inserts one seven-day Pro trial with the same timestamp
unless a trial or any subscription snapshot already exists. Existing
subscriptions, trials (including expired ones), complimentary grants,
retention state and reading data are untouched. A retry or concurrent
activation cannot change the first timestamp or extend the trial.
If the trial write fails, the membership insert and the enclosing D1 batch
roll back. `activateOrnaMembership` is an internal/test convenience, not a
public admission API.

The admission implementation in #222 must condition membership insertion
on valid authorization and consume the waitlist eligibility in the **same**
D1 transaction. Never implement this as an independent eligibility read
followed by an unguarded activation call. Admission policy must be
independent of identity and billing. #223 enforces membership across
all relevant routes after the durable cutover; verified identity alone does not imply product access.

## Staging and atomic cutover

Applying 0039 alone is safe before the coordinated release: membership is
empty, no activation is possible, and the current registration/verification
trial mechanism remains unchanged.

The separate `scripts/sql/orna-membership-cutover.sql` is a release-only
single SQL statement. It is deliberately outside the automatic migrations
directory. **Do not execute it before #225's coordinated production release.**

The singleton insert and its backfill trigger are one SQLite statement,
serialized against account inserts. All accounts present at that instant
(including Free, local-only, paid, granted and unverified accounts) receive
a grandfathered membership. This never starts a new trial. A simultaneous
registration either precedes the marker (and is grandfathered) or follows
it (and is not). The legacy registration trigger, replaced by 0039, stops
creating eligibility rows as soon as the marker exists. Failure rolls back
both marker and backfill. Repeating the statement is a no-op.

The legacy verification trigger from 0037 still completes pending
pre-cutover trial registrations once, preserving the promise originally
made to those users. Older accounts without such an eligibility row get
no new trial. New accounts created after cutover have no legacy eligibility
row and receive no trial on verification.

Before the cutover, verify backups, database migration state, account
volume/transaction limits and deployment sequencing. Product API gates
and account signup must use the same durable boundary; no transient
permission bypass or unintended trial window is acceptable. The marker is
not a reversible feature flag. After cutover, rollback must keep the
boundary and authorization enforced; never revert to an old Worker that
does not understand product membership. Recovery after cutover is a
forward fix or a separately designed compatible rollback. #225 owns
actual execution and acceptance. No live change is made by this PR.

## Verification

`node --test test/orna-membership.test.mjs` exercises real Miniflare D1
migrations, staged behavior, failed and repeated cutover, concurrent account
creation, grandfathering, pending verification, approval without activation,
activation races, existing commercial rights and atomic failure rollback.
Existing account and billing tests continue covering the pre-cutover contract.

## Product admission API (staged #222)

Migration `0040_orna_product_waitlist.sql` adds the Orna-scoped waitlist and
consumption trigger. It copies legacy application IDs, email and request time
without deleting the old rows. Revocations are preserved. Old account-signup
approvals must be reissued as product invitations; old link digests are not
copied. The cutover runbook must verify that legacy staging did not receive
additional applications after this migration. Do not enable the superseded
account-level waitlist in production.

The API is unavailable until the durable membership cutover exists.
`ORNA_ADMISSION_MODE` must then be explicitly `waitlist` or `open`;
missing/invalid values fail closed. No production variable is set by #222.

The following endpoints are under `/api/products/orna/admission/v1/`.
All responses are no-store; mutations require the first-party Origin.

| Method / path | Request and behavior |
| --- | --- |
| GET config | Public, returns admission mode only. |
| GET status | Verified web session; own status (`not_applied`, `pending`, `approved`, `expired`, `revoked`, `activated`), membership and invitation expiry if approved. Open mode reports approved for an unactivated verified user. |
| POST waitlist | Waitlist mode only. Guest sends email and turnstileToken; verified session sends an empty object and uses its account email. Deduplicated, rate-limited, generic success without account enumeration. |
| POST invitation | Waitlist mode only; body token. Returns valid:true or invitation_invalid without disclosing applicant identity or consuming the token. |
| POST activate | Verified session; empty object for Console or token for invitation flow. Returns own activated membership; unauthorized admission returns 403 orna_activation_required. |

A valid waitlist approval is bound to the verified email, unexpired,
unrevoked, sent, and not consumed. A signed-in verified user can therefore
activate from Console without copying the email link; the link is not a
second authentication factor. If a token is supplied it must match the
current approval digest. No trial starts merely from applying, approval,
email inspection or account verification. Activation in open mode does
not require an application. Successful retries return the original
membership, without extending trials.

The insertion selects a verified account and checks admission in the same
SQL statement. The membership trigger consumes its matching application,
clears its digest and writes the first trial atomically. Concurrent
resend, revoke or activation is serialized by D1. Trial failure rolls back
both membership and consumption. A consumed application stays consumed
even if the account is subsequently deleted. No customer may activate
another account by submitting a different email or user ID.

The existing Access-protected admin contract is reused at
`/admin/api/orna/waitlist`: GET page/limit/search/status; POST add,
add_and_approve, approve/resend/revoke. The admin status is now activated,
not registered. An existing SwordLab account without membership is
eligible to apply. Batch results and delivery failures remain explicit.
The prior page will be switched to this contract in #224. The legacy
runtime remains unchanged until coordinated retirement in #225.

Product invitations reuse the exact approved v4 email layout. Only the
description and CTA change from account creation to Activate Orna.
New links use `/products/orna/activate/#waitlist=...`; the fragment is
never sent in the initial HTTP request. #224 owns the destination UI:
remove the fragment from history, do not persist the secret, use a fixed
first-party return destination through sign-in/signup/verification, then
retrieve the verified account's admission status. Since approval is
email-bound, the authenticated Console can resume without retaining the
secret across page loads. No product invitation should be sent in
production until that destination and enforcement are deployed.

## Product authorization contract (#223)

Verified identity and paid entitlements alone do not grant product access.
After the durable cutover marker, each authenticated product operation
requires a membership. The same versioned error is returned across web and
extension APIs, including the activation endpoint when eligibility is denied:

```http
HTTP/1.1 403 Forbidden
Cache-Control: no-store
Content-Type: application/json

{"error":"orna_activation_required","schema_version":1,"activation_url":"https://swordlab.dev/products/orna/activate/"}
```

Admission policy (waitlist/open) governs *obtaining* membership; it cannot
disable membership enforcement. Removing or invalidating the admission mode
does not reopen product routes. A missing/invalid credential still yields
the preexisting authentication error, not an activation error. Device limit
and legacy device-session errors retain their existing HTTP 409 contract.
Server/database failures fail closed (503). During staging only, before
0039 is applied, both membership tables may be absent if admission mode is
unconfigured; partial schema or a configured admission mode with missing
schema fails closed. Once 0039 is applied its durable singleton is the sole
cutover boundary. Never restore a pre-0039 database or an old Worker as a
post-cutover rollback.

| Surface | Membership policy |
| --- | --- |
| SwordLab account signup, profile, verification, login, recovery, logout | Independent of Orna membership. |
| Orna public pages, native update assets, billing config | Public as before. |
| Initial installation authorization and package download | Membership required after cutover (#235). |
| Product admission status/application/invitation/activate | Admission-specific checks; no prior membership required. |
| Web authorization code issuance and extension code exchange | Required before issuing code or creating device; a previously issued valid but denied code is consumed, so start a fresh authorization after activation. |
| Legacy upgrade, refresh, exact replay, previous access token, heartbeat | Required before session creation, rotation or lease renewal. |
| Extension account/me, settings, library, progress, metadata, PDF upload/open/content | Common bearer admission gate before product work and lease renewal. |
| Signed PDF content tickets (GET/HEAD, including Range) | Verify ticket/session and require membership before R2 access. |
| Console devices, settings, entitlements, trial, usage, checkout, transaction recovery, payment management and Retain | Required before user-scoped product reads/writes/provider calls. |
| Access-protected Paddle sandbox user operations | Required; operator-only static preview and admin tools remain accessible. |
| Paddle webhooks, reconciliation, background cleanup, operator grants | Independent of interactive membership gate. Grants/paid state cannot bypass it. |
| Extension logout | Always permitted to revoke valid credentials. |

Direct R2 presigned URLs are capabilities with their existing expiration;
the Worker cannot retroactively revoke a signature already issued to R2.
Issuing new read/upload capabilities requires product membership. All
existing pre-cutover accounts, including those with active credentials,
are grandfathered; the gate does not invalidate their issued URLs or
change subscriptions. The membership record is immutable in normal product
operation and no membership revocation API is introduced.

The extension must handle the 403 code explicitly in SwordInfra/Orna#262:
keep the existing account error surface without a new activation entry,
do not retry denied requests automatically, and resume authorization on
explicit retry after website activation. Older clients
may display a generic authorization error until upgraded. A product denial
must never trigger record deletion, local PDF deletion, Cloud Sync data
erasure, or an automatic account sign-out by new clients. Offline/local
reading does not contact the Worker; it is not a remotely enforceable
admission surface. Keep user-owned local data readable. Console UI and
activation destination integration are tracked in #224; this PR does not
change UI or enable production cutover.

`test/orna-membership-enforcement.test.mjs` exercises real D1 migrations
in lexical order, the durable boundary, the web/extension/ticket route
matrix, old and new credentials, side-effect-free denial, paid and granted
but unactivated identities, grandfathered paid accounts, activation and
logout. The final release must confirm both 0040 migrations by their
full filenames (they were merged concurrently), not numeric prefix alone.

## Public admission and Console (#224)

The studio homepage, Orna marketing/product page, navigation and installation
CTA remain unchanged. SwordLab account signup retains the existing form,
email verification and Turnstile; its duplicate signup eyebrow is removed.
Legacy account-invitation gating is deliberately retained until #225
coordinates the production cutover and sets open SwordLab registration.

The dedicated Orna pages are:

- `/products/orna/early-access/` — guest email + Turnstile or verified account
  application; no account creation or activation is implicit.
- `/products/orna/activate/` — invitation or open-mode product activation,
  explicit confirmation, pending/expired/revoked/wrong-account recovery.
- `/console/` — independent account console with state-aware Orna card and
  management link only for activated members.
- `/admin/account/waitlist/` — existing protected UI now calls
  `/admin/api/orna/waitlist` and uses the product activation status.

The email invitation template is unchanged. The invitation fragment is
removed from the URL immediately; its token lives only in page memory.
Account signup/login and verification use a fixed first-party product
return path. An optional non-secret invitation hint provides wrong-account
recovery; it never grants permission or identifies an applicant. Once
verified, the account's email-bound eligibility is loaded from the API.
Neither signup nor login auto-activates Orna. The server remains authoritative
and the UI never assumes that a trial was granted simply because activation
succeeded (historical subscription/trial records may suppress a new trial).

Direct product settings, devices and subscription requests denied with
`orna_activation_required` redirect to the first-party activation page.
Recognized subscription and device intents resume through fixed allowlisted
destinations. Extension authorization retains its original consent tab,
offering activation in a separate tab before retrying consent. No token or
arbitrary redirect is stored or passed through account signup.

The UI stays staged: admission config/status are unavailable before the
durable cutover, and the existing Console remains usable in that state.
No migration, environment flag change, marketing copy or invitation email
change is part of this PR. #225 owns opening registration, retiring the
obsolete account-level invitation runtime/navigation and final rollout.

Browser acceptance exercises all four locales at desktop/mobile widths,
both themes, guest and verified applications, Console states, explicit
activation, invalid/wrong-account invitations, verification return,
open mode and product admin approval. Real email delivery and live
production activation are intentionally reserved for #225.

## Initial web installation gate (#235)

Product activation is a prerequisite for the official initial installation
flow, not an extra activation screen inside the extension. The existing
marketing page, approved invitation email and install wizard are unchanged.
After the membership cutover:

- The release metadata, Windows authorization download and macOS profile
  signing routes require a verified SwordLab session and membership.
- The official install button points to the fixed first-party
  `/products/orna/download/package.crx` route. GET and HEAD recheck the
  session and membership before issuing a method-bound ten-minute R2 URL
  for the current signed release. Old anonymous public profile aliases
  are denied; the signed profile URL is issued only by the gated API.
- A guest is sent to ordinary account sign-in/registration, with the fixed
  install return path preserved through email verification. An unactivated
  account is sent to the existing Orna activation flow. Its success page
  already provides the installation link. Free membership is sufficient.
- Already installed extensions may still open from the wizard, including
  when account discovery fails; uninstall/removal remains independent.

**Distribution boundary:** browser-managed automatic updates use a public
update XML and shared CRX payload without the user's website session.
Those stable asset URLs remain public, as do isolated native CI fixture
paths. They cannot distinguish a manually downloaded copy from a native
update. A user who obtains the CRX or a still-valid shared signed URL by
another means may possess the package; this is not an absolute prohibition
on downloading extension bytes. The official initial installation route
and service-side product authorization are enforced; no UA/Referer-only
security check is used. Short-lived R2 URLs are bearer capabilities until
expiry. The private R2 bucket and signing credentials remain unchanged.

Before #225, validate the same-origin 307-to-R2 install path on actual
macOS and Windows Edge with the existing allowlists and signed CRX.
The local browser/unit tests do not establish native installation success.
Existing native update/fixture release gates remain mandatory. Adapt
production acceptance to use an isolated activated test identity rather
than an anonymous initial install endpoint after cutover. Obtain owner
acceptance of the residual public-update-package limitation before switching.

### Software update version discovery and release notes (#312)

The plugin's read-only version check uses
`GET /api/products/orna/update/version?from=<installed-version>` independently
of authentication and initial-install availability. It returns
`{id, version, notes}`, with no package URL, credentials or authorization.
The installed version is required, strictly validated and used only to stop
reading history. It is never used as an R2 key.

The Worker first validates the current signed CRX pointer and package metadata,
then follows private `orna/crx/notes/<version>.json` predecessor links starting
at the published version. It returns at most ten localized notes newer than the
installed version in descending order. Each note has version, previousVersion,
publishedAt (UTC date), and locales (en, zh-CN, zh-TW, ja), with features,
improvements and fixes arrays of plain-text strings. It stops if a note is
missing, malformed or unavailable. Staged candidates and arbitrary historic
keys are not discoverable. Notes do not affect valid version discovery.

Deploy this endpoint before releasing the new plugin. The native CRX update
XML and browser update mechanism are unchanged; no new permissions, auth or
database schema.

## Coordinated cutover preparation (#225)

The production account-invitation configuration remains unchanged until the
owner authorizes the cutover. The reviewed Worker now checks the same durable
membership marker for registration policy: before it, legacy signup stays
gated; after it, SwordLab registration no longer requires a code even if the
old configuration remains present. Both legacy approval APIs and the old
invitation page stop serving after cutover. Normal account verification and
Turnstile checks remain mandatory. Registration alone cannot grant a product
membership or a trial after the marker. The old invitation code paths and
historical tables are retained during this reversible deployment stage; the
final removal PR follows successful cutover.

### Release checklist

1. Confirm the reviewed Worker and extension 1.0.90 (or later) have shipped.
   Check the public version endpoint, then test macOS and Windows Edge initial
   installation and native updates using approved test accounts. The native
   update payload is still a shared artifact; owner must accept this limitation.
2. Confirm Cloudflare account authorization permits read-only D1 inspection.
   Record a database recovery bookmark and verify its recovery window; never
   restore a pre-cutover database into a running post-cutover Worker.
3. List production migrations by complete filename, including both 0040
   migrations and 0041. Apply reviewed outstanding migrations in order.
   Do not apply the separate cutover SQL automatically. Run
   `scripts/sql/orna-cutover-preflight.sql` against the migrated database.
   Expect zero markers, zero memberships and zero uncopied legacy applications,
   and all nine named triggers. Record aggregate counts of accounts, trials,
   registrations, and subscriptions. A mismatch or missing table blocks rollout.
4. Deploy the reviewed release with `ORNA_ADMISSION_MODE=waitlist` after the
   foundation schema is present, retaining the legacy invite configuration
   until cutover. Verify existing access, old signup behavior, and the
   still-inactive admission API. Do not deploy an older Worker afterwards.
5. With explicit owner authorization, execute the separate, irreversible
   `scripts/sql/orna-membership-cutover.sql` once. Its single statement
   grandfathers existing users and switches the trial trigger and product
   boundary atomically. Never delete the marker or reset trials on rollback.
6. Verify anonymous account config, product admission config, install denial,
   version discovery, and genuine signup/email verification with a dedicated
   operator-controlled mailbox. Confirm no new trial before activation,
   pending/approved separation, exactly-once trial on activation and repeat
   activation, and existing account access. Use real Turnstile; never add a
   production bypass or send mail to a customer as an acceptance test.
7. After acceptance, remove obsolete invitation runtime/UI/configuration and
   the old reusable test-invitation workflow dependency in a separate PR.
   Preserve historical database rows. Close #225 and #215 only after
   production acceptance and final cleanup are complete.

### Native initial-download transport qualification

The isolated native CI install page now uses the same first-party 307-to-R2
transport as the member-only initial download. Its link resolves only the
initial artifact recorded in that run's `orna/crx-ci/<nonce>/install.json`;
it cannot sign a production release or caller-supplied key. The asset-origin
fixture update feed and profile paths are unchanged. The existing production
membership integration test separately proves the real install route requires
membership; the native test does not bypass that route or authenticate a real
customer.

After this reviewed Worker change is deployed, dispatch the existing Orna
release workflow in native-gate-only mode:

```sh
gh workflow run extension-release.yml --repo SwordInfra/Orna --ref main -f native_gate_only=true
```

Require both macOS Edge and Windows Edge gates to actually run and pass (not
skip), including the native install, restart and five consecutive upgrades.
This workflow does not publish a release or create any production accounts.
Retain the run URL as release evidence. Positive production account signup,
activation and install using a verified operator-controlled account remain
part of the separate authorized cutover smoke test.


### Production configuration and acceptance

The production cutover completed on 2026-12-13. The reviewed Worker
configuration sets `ORNA_ADMISSION_MODE=waitlist`. Account registration
does not use invitation codes or an account-level waitlist. A configured
deployment with no durable cutover marker refuses new registration until
the database boundary is ready. The secretless production probe checks the
post-cutover mode and retired routes. Historical tables and migrations
remain intact; the obsolete test-invitation repository secret is no longer
used and can be removed. Native transport qualification:
https://github.com/SwordInfra/Orna/actions/runs/49059030417 (both Edge
platform gates passed, no publication).


### Post-cutover operator verification

The existing Admin Orna user entitlement form continues to grant or revoke
Plus/Pro with an expiration date. Grants are independent of product membership:
granting a higher plan to an existing member changes effective entitlements,
and removing the grant preserves any paid subscription. A gift to an account
without membership does not bypass admission. The protected Orna waitlist
screen remains responsible for approval and invitation delivery. Production
admission mode is managed by the Worker configuration, not an Admin toggle.

The post-cutover integration regression exercises the real protected Admin
entitlement API and subsequent user entitlement checks against an isolated
D1 database. The retired invitation-code screen and runtime have been removed.

Installation is a permanent product capability with no deployment toggle.
Initial installation remains subject to the membership boundary and
artifact/signing validation; removal remains available without membership.
