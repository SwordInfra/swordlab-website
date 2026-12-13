# Orna payment provider evaluation and reconciliation (phase 3a)

Tracking: SwordInfra/swordlab-website#99, SwordInfra/Orna#198.
The provider decision and production setup are intentionally separate from the
provider-neutral reconciliation core. Do not create a live merchant account,
configure production keys, or enable checkout without the owner's approval.

## Provider decision (2026-12-03)

Orna plans are USD $5 and $10 per month, with a separate no-card Pro trial.
Published list prices are illustrative; merchant country, eligibility,
currency conversion, taxes, chargebacks and contractual rates may differ.

| Option | Pricing reference | Illustrative fee at $5 / $10 | Merchant responsibilities |
| --- | --- | --- | --- |
| Stripe Payments + Billing | US online domestic card 2.9% + $0.30; Billing 0.7% | $0.48 / $0.66 | SwordLab is the merchant; needs tax registration/remittance where applicable, invoicing, refund/dispute management. |
| Paddle | Standard 5% + $0.50 per transaction | $0.75 / $1.00 | Merchant of record handles applicable indirect tax collection/remittance and payment-related buyer support. Check eligibility and ask about low-value pricing. |

References:
- https://stripe.com/pricing
- https://stripe.com/billing/pricing
- https://www.paddle.com/pricing
- https://stripe.com/en-jp/managed-payments (additional MoR option, subject to eligibility)

Recommendation: evaluate Paddle first for an international low-maintenance
SaaS; Stripe Payments + Billing is attractive if SwordLab already has the
necessary merchant/tax operations. Confirm the legal entity's country,
payout eligibility, tax handling and invoice requirements before selecting.
Do not infer the merchant country from the customer's locale. Compare
actual merchant quotes, not only illustrative US rates.

## Implemented internal core

Migration 0014 adds immutable initial customer/subscription ownership links
and processed-event receipts. No backfill, no production migrations in this
PR, no public endpoints. The worker does not invoke this service yet.

The adapter must call bindPaymentIdentity only after establishing ownership
through a verified server-side checkout flow. Never use email matching,
client-provided provider IDs, or unsigned event metadata. An initial mapping
does not grant a subscription. A provider/account/customer/subscription
combination is unique; a second checkout or replacement subscription requires
a separately designed transition (including an active-subscription duplicate
purchase guard). Do not overwrite the mapping for a canceled subscription.
Do not delete subscription history to make trial eligibility reset.

reconcilePaymentEvent expects a *verified* provider notification identity
and an adapter callback that retrieves the current authoritative provider
subscription. It does not verify a provider signature itself. An event is
not proof of payment. The adapter must verify the event signature and timestamp,
mode, product, server-configured price, currency, customer/subscription identity,
and that the normalized active status actually represents paid access.
Use only provider API responses, never event payloads or client data, to
construct the normalized snapshot. No provider-specific SDK/keys are needed
for this PR.

A D1 generation fence prevents an older concurrent provider read from
overwriting a newer claim. Subscription state and event receipt publish in
one transaction, with receipt uniqueness across each provider. Duplicate
processed events are no-ops. Delayed events fetch fresh current state
regardless of event timestamp. If the provider read fails or a claim is
superseded, retry/reconcile (do not acknowledge it as successfully applied).
Unmapped events need retry/dead-letter investigation, not automatic linking.
Receipts contain event identifiers, not raw payloads. Define receipt retention
and account erasure before live launch, and retain deduplication evidence for
the provider replay window. D1 account deletion cascades identity/subscription,
but deleting an account must not leave a real recurring charge running;
coordinate phase 6.

Lifecycle state (pending/active/past_due/canceled) uses the existing
entitlement resolver: active paid periods take precedence over trials;
cancel-at-period-end retains access within the active paid period; canceled
or past_due do not grant paid access. Grace, data retention and proration
policy remain separate launch decisions.

## Remaining phase 3b and launch acceptance

- Owner chooses provider. Use provider sandbox only, separate test credentials
  and database/isolated billing state; sandbox events must never grant
  production entitlements. Do not put production keys in PR previews.
- Implement hosted checkout with server-owned $5/$10 price IDs, idempotency
  keys and existing subscription checks. No card data touches SwordLab.
- Create and bind provider customers/subscriptions from authenticated checkout
  state. Design verified replacement/re-subscription flow.
- Verify raw webhook signatures and timestamp/replay protection; fetch latest
  authoritative provider state, support invoice payment success/failure,
  renewal, cancellation and subscription changes. Handle asynchronous payment
  and provider outage with retry/dead-letter and periodic reconciliation.
- Implement customer billing portal, plan change and cancellation policies,
  return URLs and invoice UX; do not change entitlement from redirects.
- Test real sandbox checkout, webhook replay/out-of-order notifications,
  failed payment and recovery, cancel at period end, downgrade/upgrade,
  renewal, refund/dispute handling and no duplicate charges.
- Document secrets, webhook rotation, operational recovery and launch/rollback.
  Webhook handling for existing paid customers must continue safely after
  launch even if new checkout is disabled.
- Only enable public commercial routes after phase 9, route migration #106,
  owner approval, full green CI and an approved provider/account configuration.

This PR provides the state reconciliation foundation, not a finished payment
integration or real sandbox checkout. Existing production cloud behavior
remains unchanged.


## Paddle sandbox checkout (phase 3b, initial acceptance)

The owner selected Paddle Sandbox for evaluation. Use the existing
SwordLab Worker, without enabling the production commercialization gate.
This implementation is a separate, Access-protected acceptance surface;
it deliberately does not call the production reconciliation writer from
phase 3a. Migration 0015 creates two test-only tables in AUTH_DB with
independent checkout state and event receipts. No sandbox state is read
by production entitlement or quota APIs. No account email, name, or ID
is sent to Paddle; custom data contains an opaque random attempt ID.

### Setup after PR merge

1. Deploy the merged Worker and apply migrations 0013, 0014 and 0015 in
   order (if not already applied) using the usual approved D1 process.
2. In Paddle Sandbox, set the default payment link to
   https://swordlab.dev/admin/orna/preview/paddle/ . Do not use the live account.
3. In Paddle Sandbox > Developer tools > Notifications, create a webhook
   notification destination at
   https://swordlab.dev/api/orna/sandbox/paddle/webhook .
   Subscribe to transaction.completed, subscription.created,
   subscription.activated, subscription.updated, subscription.past_due,
   subscription.canceled, subscription.paused, subscription.resumed and
   subscription.trialing. Keep the receiver outside Access so Paddle can
   reach it; the receiver validates the signature, timestamp and event
   payload, requires sandbox-only credentials, and never trusts event
   custom data as ownership proof.
4. Copy the endpoint secret to the existing Worker Secret
   PADDLE_SANDBOX_WEBHOOK_SECRET. Never paste it into a chat, PR, issue,
   or shell argument. The previously configured PADDLE_SANDBOX_API_KEY,
   PADDLE_SANDBOX_CLIENT_TOKEN, PADDLE_SANDBOX_PLUS_PRICE_ID and
   PADDLE_SANDBOX_PRO_PRICE_ID are the other required settings.
5. Visit the private acceptance page. Access and a verified SwordLab
   session are required for the checkout API. The status endpoint reports
   only configuration booleans (not secret values). Keep
   ORNA_CHECKOUT_ENABLED=false.

The checkout server verifies that the configured price is active, USD,
exactly 500/1000 cents, monthly and without a Paddle trial. It creates
one transaction using a sandbox API key and a fixed sandbox host. The
private page uses Paddle.js inline Checkout in Sandbox mode. The browser
cannot choose a price ID or provide an account ID. Its completion callback
does not grant access. Only a verified transaction.completed notification
and provider API read bind the stored transaction to its actual customer
and subscription. Subsequent subscription events read current provider
state; provider update timestamps prevent older snapshots overwriting
newer ones. Receipt and snapshot writes are transactional. Invalid
signatures, expired timestamps and malformed events fail closed.

### Limitations and follow-up

This first acceptance flow supports one checkout per test account
(resuming the same pending checkout is allowed). A failed/ambiguous
transaction creation leaves a reservation for manual investigation; do
not delete it or retry a new purchase until the Paddle transaction has
been checked. Test Plus and Pro with separate test accounts. The
Paddle sandbox is not a separate production account; use only Paddle test
payment details and synthetic customer data. A real sandbox purchase and
webhook delivery are required after configuration; local provider fixtures
are not end-to-end payment proof.

The sandbox event handler reads Paddle synchronously and returns an error
on transient failures; a durable webhook queue,
re-subscription/replacement and production lifecycle integration remain phase 3 follow-up work. A production adapter must reuse
the phase 3a production reconciliation core, not these sandbox tables.
Live credentials, webhook secret rotation, account deletion with active
billing, refund/dispute handling and launch approval are still required.


### Sandbox catalog diagnostics

The private acceptance page automatically checks both configured prices using
the Sandbox API. The Check Paddle connection button repeats the read-only
check, without creating transactions. Ensure the key has price.read and
transaction.write (subscription.read is required for reconciliation).
A missing catalog price, rejected key, permission denial, network failure
or price mismatch is shown explicitly. Only local diagnostic codes are
returned, never provider payloads or secrets. Provider calls allow up to 15
seconds, but an ambiguous transaction creation still must not be retried
automatically. Sandbox-only; production access and entitlement gates remain
unchanged.


### Recovering an interrupted Sandbox checkout

The server now inherits the configured Sandbox default payment link rather
than overriding `checkout.url` on each transaction (overrides can require an
approved checkout domain). Known definitive HTTP 400 request validation
errors release only the reservation for that exact attempt. Network errors,
unexpected responses, and other uncertain outcomes still retain it.

For a checkout stuck in `creating`, use **Recover checkout** on the private
acceptance page. After a two-minute safety window, the server searches the
Sandbox transaction list by creation time and matches the exact opaque
attempt ID. It requires transaction.read permission. A matching, unpaid
draft/ready transaction is resumed. An empty, complete scan releases the
old test reservation, allowing the operator to explicitly retry. It never
creates a transaction itself. Multiple matches, already-paid transactions,
incomplete pagination, permissions or provider errors remain blocked for
manual investigation. This is Sandbox-only recovery; not a production
payment idempotency guarantee.


### Sandbox subscription management and plan changes

After applying migrations 0016 and 0018, the private checkout page shows **Manage
billing**, **Sync from Paddle**, and the appropriate plan change button for
a linked active subscription. The management endpoints use the existing
verified account plus Access and same-origin POST restrictions. All
subscription/customer IDs are taken from the bound Sandbox record.

- Manage billing creates a temporary authenticated Paddle Sandbox Customer
  Portal URL. Use it for invoices, updating payment methods, and cancellation.
  Do not store the URL or expose its token. The API key must have
  `customer_portal_session.write` and `subscription.read`.
- Plus ↔ Pro uses the stable subscription preview/update API, not Paddle's
  early-access portal plan-switch feature. Sandbox uses the intended
  production policy: Plus to Pro upgrades immediately, with
  `prorated_immediately` and Paddle-calculated charges. The confirmation
  displays the estimated amount; the server rechecks the quote and
  subscription version. The API key needs `subscription.write`;
  `on_payment_failure: prevent_change` preserves the old plan if payment
  fails. No new subscription is created.
- Pro to Plus changes Paddle's recurring items with `do_not_bill` and
  preserves the already-paid Pro entitlement through the original period
  end, using a persisted entitlement boundary. No immediate charge, credit
  or refund is created. A new period confirmed by Paddle grants Plus at
  its normal recurring price. If renewal has not been confirmed at expiry,
  the expired entitlement is not extended. **Keep Pro** reverses the
  scheduled downgrade with `do_not_bill` while the original paid period
  remains active. Both operations require explicit confirmation. The
  mutation fence and persisted boundary protect against webhook races;
  ambiguous failures require reconciliation, not blind retry.
- Active subscriptions with a scheduled change, an expired period, or
  less than 30 minutes before renewal are not eligible to switch.
  Past-due users can manage payment details through the portal.
- The Sandbox-only mutation fence prevents concurrent application of a
  plan change. A timeout or ambiguous response keeps that fence;
  do not retry blindly. Sync from Paddle after two minutes to reconcile
  the result. Only a newer authoritative snapshot of the requested plan
  releases a lost-response fence automatically. If the target plan is not
  found, inspect the provider's history before manual resolution.
- Sync from Paddle reads the actual subscription and updates the isolated
  snapshot using the provider timestamp guard. Normal webhook processing
  continues to reconcile cancellation, payment failure, recovery, renewal,
  and changes. No production subscriptions, trials or quotas are modified.

Sandbox acceptance: use the already-active Plus subscription; preview
upgrade to Pro, cancel the preview once, then confirm, verify Pro;
preview/confirm downgrade to Plus, verify Pro remains active, the next
renewal is Plus and no charge or credit appears; test Keep Pro, then
reschedule the downgrade; visit
Manage billing and inspect invoices/payment methods; cancel renewal last
and confirm the existing entitlement remains active until expiration.
Test payment failure and renewal separately. This is not authorization
to launch: production quota enforcement, excess-storage retention and live
provider integration must still be approved and implemented.


### Periodic Sandbox reconciliation and lifecycle acceptance

Migration 0020 adds a due-time index and a per-subscription scheduling
lease. The existing hourly Worker cron checks up to twelve eligible
Sandbox subscriptions, three in parallel, oldest due first. It fetches
the authoritative subscription using the Sandbox API only, never
creates a transaction or mutates a subscription at Paddle. Bound active,
past-due, paused and trialing subscriptions are eligible; canceled and
unbound checkouts are excluded. A ten-minute lease avoids overlapping
runs; each checked account becomes eligible again at the next hourly
run (55-minute interval to allow cron jitter). Provider failures leave
the last verified snapshot unchanged and retry on the next run. Expired
entitlements still fail closed. Logs contain aggregate checked, succeeded
and failed counts only. No production billing or entitlement tables
are touched.

CI exercises missed renewal, a scheduled downgrade crossing the original
period boundary, past-due and recovered payments, actual and scheduled
cancellation, duplicate and stale webhook delivery, partial provider
failure, overlapping runs, bounded batches, and isolation from production.
The tests use an isolated D1 database and authoritative provider fixtures;
they do not change real Paddle Sandbox subscriptions.

Paddle's Webhook Simulator sends hypothetical event payloads, not a real
subscription state change. Do not treat those payloads as authority or
extend access when the provider's actual billing period has not changed.
For provider-level testing, use a dedicated test subscription (not the
owner's completed acceptance subscription). See
https://developer.paddle.com/webhooks/simulator/subscription-renewed/
and https://developer.paddle.com/webhooks/simulator/test-webhooks/.

### Live migration: isolated provider foundation

The live account is separate from Sandbox. The first production adapter
(`src/products/orna/paddle-live.mjs`) only implements configuration validation,
read-only catalog verification, Paddle.js initialization options, and webhook
ingress authentication. It creates no transactions, opens no checkout, and
registers no webhook route. Keep `ORNA_CHECKOUT_ENABLED=false` until
owner-approved launch acceptance. All existing sandbox routes, credentials,
and state remain separate and unchanged.

Use `.env.example` as a list of configuration names, not as a source of
secrets. For deployment configure `PADDLE_LIVE_API_KEY` (a dedicated runtime key
with least privilege, not a broad migration/audit key), `PADDLE_LIVE_CLIENT_TOKEN`,
`PADDLE_LIVE_PLUS_PRICE_ID`, `PADDLE_LIVE_PRO_PRICE_ID` and
`PADDLE_LIVE_WEBHOOK_SECRET` through Wrangler secrets. Never print or commit
secret values. Live accepts `pdl_live_apikey_` / `live_` credentials only;
configured price IDs must differ from the configured sandbox IDs. The adapter
reads prices from `https://api.paddle.com` and verifies active USD monthly
500/1000 cent prices with no Paddle trial. Orna's no-card trial is separate.

The webhook ingress helper reads `https://api.paddle.com/ips` dynamically,
accepts only valid IPv4 /32 entries, caches for five minutes per isolate,
and refuses requests if refresh fails or if the connecting address is not
allowed. It uses the Cloudflare ingress `CF-Connecting-IP` (not forwarded
headers), bounded raw request bytes and Paddle's HMAC signature. Deploy only
on the trusted Cloudflare ingress; ensure the edge preserves the actual source
address and does not admit spoofed internal Worker subrequests. Signature and
source checks are prerequisites, not evidence of a paid subscription. The
subsequent event handler must durably record accepted events before acknowledging
and independently fetch current provider state. See [IP addresses](https://developer.paddle.com/api-reference/ip-addresses/)
and [webhook delivery](https://developer.paddle.com/webhooks/about/respond-to-webhooks/).

Live Paddle.js options omit the sandbox environment and include `pwCustomer`
only for a trusted, server-bound Paddle customer ID. On actual integration,
update Retain when an authenticated customer becomes bound, not by passing
an email or internal user ID. See [Paddle.Initialize](https://developer.paddle.com/paddle-js/methods/paddle-initialize/).

Next steps: implement the production checkout reservation and identity binding,
verified event ingestion/reconciliation, lifecycle mutations and authenticated
checkout UI; deploy the receiver before configuring the notification destination
and its existing or newly created signing secret. Set the live default payment
link only once the real checkout page is ready. Preserve the launch gate; test
locally/staging using provider fixtures without a real charge. Do not migrate
sandbox test customers, subscriptions or transactions to production.

### Live checkout reservation and event inbox

The next additive migration, `0022_orna_paddle_live_checkout`, creates only
production checkout reservations and the durable event inbox. Apply it after
merge and before configuring live secrets or connecting notifications. It
contains no backfill or updates to existing accounts, subscriptions or sandbox
state. Production Worker configuration still keeps commercialization off.

- `GET /api/products/orna/billing/v1/checkout` returns the signed-in verified
  account's checkout status and Paddle.js initialization options; POST accepts
  only a server-defined `plus` or `pro` plan with a same-origin verified web
  session. Both endpoints require the commercialization gate. New transactions
  are reserved before contacting Paddle and use a server-owned price, quantity
  one, USD and an opaque attempt ID. Existing subscriptions are not replaced.
- An ambiguous creation failure leaves the reservation unresolved rather than
  risking a duplicate charge. Operator recovery and subsequent purchases after
  cancellation require a separate reviewed flow; do not manually clear a
  reservation without reconciling the actual provider transaction.
- `POST /api/orna/live/paddle/webhook` verifies origin, dynamic source IP and
  signature before durably inserting only event ID, type and resource ID.
  No raw webhook payload or customer details are stored in the inbox. It can
  accept events independently of the new-purchase release gate when the live
  runtime configuration is complete. Failed writes are not acknowledged.
- The immediate background handler and hourly cron process due inbox entries
  with leases, bounded batches and exponential retry backoff. Initial identity
  binding requires the stored transaction, authoritative completed transaction
  and matching live subscription. Subscription events cannot create new
  identities; the existing payment reconciliation service fetches fresh state,
  atomically updates the snapshot and records a receipt. Paused/trialing states
  do not grant paid access. Unknown transactions/subscriptions cannot grant
  entitlements. Keep the inbox and receipts until a reviewed retention policy.
- This stage is backend-only: the real checkout page, plan-change quote/apply
  flow (including the scheduled Pro-to-Plus entitlement boundary), customer
  portal, periodic subscription resync, operator recovery and end-to-end
  staging validation are still required before launch. Do not enable payment
  entry points or set the default payment link prematurely. No actual live
  transaction or notification destination is created during local testing.

### Live subscription management

Migration `0023_orna_paddle_live_management.sql` adds a per-account mutation
reservation, provider reconciliation schedule, and durable deferred-downgrade
boundary. It is additive and must be applied after merge, before enabling
live runtime configuration. Commercialization remains disabled in production.

The authenticated, same-origin POST endpoints under
`/api/products/orna/billing/v1/subscription/` accept:

- `portal`, `sync`: `{}`. Portal sessions are freshly minted for the bound
  customer and subscription; only the HTTPS live Paddle portal origin is
  accepted. Links are not persisted. Sync fetches authoritative live state.
- `cancel`: `{ "confirm": true }`. Active subscriptions are canceled at the
  next billing boundary, not immediately. Existing scheduled cancellation is
  idempotent; the paid period is retained.
- `preview`: `{ "to": "pro" }` (or `plus`). Returns a provider-backed quote
  including source version, amount in USD cents and effective boundary.
- `change`: `{ "quote": <returned quote>, "confirm": true }`. Revalidates
  the complete quote and subscription identity while holding a mutation lock.
  Upgrades prorate immediately with `prevent_change` on payment failure;
  downgrades switch the recurring item with `do_not_bill`, preserve paid Pro
  access until the current period expires, then use Plus after verified renewal.
  Undoing a pending downgrade within that paid period is also `do_not_bill`.

Cancellation and plan changes share the same per-account lock. Explicit
provider rejection releases the reservation; a timeout, unknown response or
failure after an accepted write keeps it. Only subsequent authoritative
provider state confirming the intended result may recover a pending mutation
(after a safety interval). No automatic second provider write is attempted.
The hourly cron repairs missed subscription events using bounded batches and
leases even while new purchases are disabled. All snapshots use the existing
generation-fenced reconciliation and entitlement/retention transaction. At
expiry, a stale paid period does not grant access without a verified renewal.

Portal is for payments, invoices and cancellation. Do not enable provider-side
product collections or independent plan switching before confirming they
preserve Orna's deferred-downgrade policy. See Paddle's [portal integration
reference](https://developer.paddle.com/build/customers/integrate-customer-portal/).
Recovery of unresolved initial checkout reservations and resubscription after
terminal cancellation are implemented in the subsequent recovery phase below. No live charge
or actual provider mutation was performed by this change's tests.

### Live checkout recovery and resubscription

Migration `0024_orna_paddle_live_recovery.sql` adds two nullable columns to
the checkout reservation, recording the exact previous terminal subscription
and its already-bound customer for replacement purchases. Apply after merge,
before enabling live runtime configuration. No backfill or deletion.

- POST `/api/products/orna/billing/v1/checkout/recover` accepts `{}` for the
  verified signed-in owner. An unresolved creation is searched after two
  minutes using a bounded, paginated transaction list; only a unique matching
  opaque attempt from the API origin is eligible. Independently GET the
  transaction and verify its identity, items and currency. Incomplete searches,
  duplicates and absence of a match retain the reservation for support review;
  absence is not proof that the original write never happened.
- A completed payment queues reconciliation even if the original creation
  response was lost, including when the signed webhook arrives before the
  transaction ID was persisted. Paid or completed transactions are never
  reopened as new checkout or canceled by the recovery endpoint.
- POST `/api/products/orna/billing/v1/checkout/abandon` accepts
  `{"confirm":true}`. A verified, unbound draft/ready transaction may be
  canceled at Paddle, then independently confirmed terminal before removing
  the reservation. Paid/completed transactions cannot be abandoned. Explicit
  creation rejection releases a reservation; network or ambiguous results
  never trigger automatic duplicate creation.
- Resubscription reuses the existing customer only after the old subscription
  is locally and authoritatively canceled (not merely expired or scheduled to
  cancel). A new checkout reserves a single attempt; the terminal identity
  remains mapped until the new transaction is verified completed and the new
  subscription belongs to the same customer. The atomic identity replacement
  increments the reconciliation generation so late old events cannot overwrite
  the new subscription. Prior trial and cloud-retention history are preserved.
  Old terminal mutations are cleared only after verified cancellation and a
  safety interval. Recovery never creates a new payment.
- All purchase/recovery/abandon actions remain gated and same-origin. The UI
  must use the returned transaction ID (not client-created line items), handle
  `processing` / `canceled` outcomes, use the bound customer for Retain, and
  prevent account switching in a replacement checkout. An unresolved search
  must show a support path, never offer blind retry. End-to-end live-mode
  staging acceptance and operational support tooling remain required.

Paddle API references: [create transaction](https://developer.paddle.com/api-reference/transactions/create-transaction/),
[list transactions](https://developer.paddle.com/api-reference/transactions/list-transactions/),
[update transaction](https://developer.paddle.com/api-reference/transactions/update-transaction/).

### Live purchase and subscription UI

Closed-beta release (owner decision 2026-12-06): all existing verified users
and newly invited verified users use the canonical Live flow. There is no
test-only Checkout route or alternate identity model. Require deployed
invitation enforcement (#179), least-privilege runtime key (#148), and green
CI before enabling paid checkout; do not conflate this with general availability
or completed Retain acceptance. #177 records the owner-operated zero-cost
Live checkout and #178 records immediate cancellation and discount cleanup.
The owner must review the actual final amount and submit any Live checkout
personally. No automatic test charge or renewal is authorized.


The canonical Install and Console Subscription pages expose real entitlement
and no-card trial UI when `ORNA_COMMERCIALIZATION_ENABLED=true`, independently
of Paddle readiness. Paid Pricing buttons and interactive checkout require
`ORNA_CHECKOUT_ENABLED=true` plus complete live configuration. The Worker
alone selects enabled markup; query parameters cannot override the flags.
While purchases are disabled, the Console reads the trial/entitlement and usage
contracts without calling Paddle or initializing Checkout. Verified webhooks
and scheduled reconciliation continue regardless of the purchase flag.

- Pricing links to the verified-account Subscription page with an optional
  fixed Plus/Pro intent. Account sign-in returns there through a fixed
  first-party route. No transaction is created on page load or from a URL
  parameter; the customer explicitly selects a plan.
- The Subscription page separates the current effective plan and billing period
  from the billing portal. Cloud and device usage remain on their dedicated
  pages. Free uses neutral styling; paid and trial/granted Plus or Pro access
  uses the gold membership icon. A single status describes the effective access; historical canceled subscriptions do not appear as current access warnings. Complimentary grants are administered separately and cannot be canceled through the paid-plan chooser. Paid charges are shown separately from
  complimentary access when both exist.
- Checkout passes only a server-owned transaction ID to Paddle.js in Live
  mode. An untrusted `_ptxn` query is removed before loading Paddle.js.
  A bound customer is passed as `pwCustomer` for Retain; the Checkout
  settings disable account logout. A client completion event only starts
  server-side verification; paid access comes from verified reconciliation.
- Recovery and cancellation of unpaid checkout attempts use the owner-bound
  API. Plan changes display the current provider quote and require explicit
  confirmation. The Change plan selector offers Free, Plus and Pro where
  available; switching to Free uses the existing period-end cancellation,
  switching from Pro to Plus retains Pro through the paid period, and Undo
  change uses the existing resume or Keep Pro flow. No mutation happens on
  selection alone. The normal payment card has no refresh button: webhooks
  and scheduled reconciliation keep the status current, a same-tab return
  from the validated billing portal triggers one reconciliation, and a
  recheck action is available for ambiguous or failed subscription updates.
  The Customer Portal URL is used only after validating the Live portal
  origin. New verified accounts automatically receive a seven-day Pro trial;
  it does not collect a card or automatically start a paid subscription.
- The proposed default payment link is
  `https://swordlab.dev/console/orna/subscription/`. Do not configure it
  until this PR is deployed and the live-mode flow is verified; an incoming
  transaction query must never bypass the account/transaction binding.
  Operational support for external payment links, live provider configuration,
  final staging acceptance, device management and quota enforcement remain
  separate release checks.

Browser regression uses a stub of the Paddle.js boundary and fixture
responses. It does not contact the actual payment provider or charge a card.

### Default payment link ownership checks

Paddle's `_ptxn` URL parameter is an untrusted transaction hint. The
Subscription page removes it from the URL before initializing Paddle.js.
A fixed first-party sign-in return preserves a syntactically valid hint;
the authenticated, same-origin POST `checkout/link` resolves it against
the owner's existing checkout reservation, or verifies a provider-issued
payment-method update / past-due renewal against both the currently
bound Paddle customer and subscription. Only a verified transaction ID
can be opened. No new transaction or identity is created from the link.
Unknown, mismatched, canceled or otherwise ineligible links fail closed.
A lost initial transaction ID must still be recovered through the existing
owner-bound recovery flow.

Completion of a subscription payment-method/renewal checkout triggers
authoritative subscription sync, not initial purchase recovery. Client
callbacks never grant entitlements. No schema migration is required.
See [Paddle default payment links](https://developer.paddle.com/build/transactions/default-payment-link/)
and [updating payment details](https://developer.paddle.com/build/subscriptions/update-payment-details/).
Do not enable the public commerce gate until final acceptance, including
least-privilege runtime credentials (#148).

### Resume scheduled cancellation

Migration `0026_orna_paddle_live_resume.sql` preserves existing mutation
reservations and extends their operation constraint with `resume`.
Apply after merge; no user or subscription data is deleted.

The owner-bound, same-origin POST
`/api/products/orna/billing/v1/subscription/resume` accepts only
`{"confirm":true}`. It clears an active subscription's scheduled
cancellation by PATCHing `scheduled_change:null`; no items, billing
date or proration settings are changed, and no new payment is created.
The current paid period must still be active and the requested mutation
must be outside Paddle's 30-minute renewal lock. Terminal subscriptions
continue to use the separate resubscription flow. A confirmed already
renewing subscription returns its current state without another write.
The mutation reservation is shared with cancellation and plan changes.
An ambiguous result retains the lock; authoritative newer state with
no scheduled change or terminal cancellation can recover it after the
safety interval. The Console requires confirmation and exposes Undo change
only for a currently active scheduled cancellation (or the separate Keep Pro
quote flow for a pending downgrade).

### Live financial adjustments (refund, credit, chargeback)

Migration `0027_orna_paddle_live_adjustments.sql` adds a Live-only
adjustment ledger, transaction-level review view and durable scan cursor.
The signed webhook receiver now accepts `adjustment.created` and
`adjustment.updated`. The existing queue deduplicates event IDs; its
processor reads the actual adjustment and transaction using the Live
API key, checks configured Orna price IDs, USD, customer/subscription
ownership and exact integer cents, and persists only financial
identifiers, amounts and status (no email, reason text, card details or
raw payload). The initial purchase reservation may have to bind before
an adjustment can be attributed. Historical transactions remain
attributed to their owner but cannot replace the current subscription.

The provider's version and valid status transitions protect against
stale events and a reversal arriving before an older approved event.
Signed amounts are preserved, including negative reversal amounts.
Only approved full refunds/credits and approved chargebacks/warnings
are direct review flags; cumulative positive approved refund/credit
amounts covering the transaction total are also flagged. Pending,
rejected and reversed adjustments are not counted as approved amounts.
Normal partial adjustments and credits do not by themselves change
access. A reversal is recorded separately; the original adjustment
must also be reread, which the periodic sweep repairs if its own
notification was missed.

**Financial policy and manual review:** an adjustment is not a
subscription cancellation. Do not infer a new entitlement or revoke a
current paid period from it. Always reconcile the currently mapped
subscription using Paddle's authoritative state and the existing
generation fence. Full refunds, cumulative full refunds/credits and
chargeback cases require operator review of the related transaction
and billing period in Paddle. If cancellation is appropriate, the
operator handles it in Paddle under the approved refund policy; a
provider subscription update then changes access and the existing
retention policy applies. No automatic refund, cancellation, pause,
or irreversible deletion is triggered by this module. An old refund
must not cancel a newer paid subscription. This is a deliberate
manual-review policy pending final payment acceptance (#153).

Hourly, a bounded, read-only `GET /adjustments` sweep pages by ascending
ID (10 per run), with a durable cursor and lease. It enqueues unique
adjustment/version/status keys into the same event inbox, rereads each
record individually and refuses to acknowledge a scan result if the
individual GET has not caught up to the list version. The sweep cycles
back to the start to detect missed updates; neither query parameters
nor event data authorize account binding. Monitor scan errors and
queue age; capacity and alerting must be validated before public
commercialization (#153).

Operators can read the internal review view and backlog in the
protected D1 console (no public route; do not export financial IDs
into logs or public issues):

```sql
SELECT * FROM orna_paddle_live_adjustment_reviews
ORDER BY observed_at DESC LIMIT 100;
SELECT event_id,event_type,resource_id,attempts,received_at,retry_at
FROM orna_paddle_live_events
WHERE processed_at IS NULL AND event_type IN ('adjustment.created','adjustment.updated')
ORDER BY received_at LIMIT 100;
```

The view is a current financial review signal, not a record of operator
resolution. Verify transaction amounts and original/reversed adjustment
status in Paddle before acting. An operator resolution/audit workflow and
alerts belong to the independent operational acceptance (#153).

Deployment sequence: merge, apply 0027, verify D1 schema and gate off,
then add the two event types to the **existing** Platform notification
destination with owner approval; do not recreate it or rotate its
secret. Runtime needs `adjustment.read` in addition to existing
permissions (#148), not `adjustment.write`. No live financial changes
are needed for this migration or webhook subscription. Validate
authentic signed delivery and real Sandbox refund approval/reversal
behavior in #153.
See [Paddle adjustments](https://developer.paddle.com/api-reference/adjustments/)
and [adjustment.updated](https://developer.paddle.com/webhooks/adjustments/adjustment-updated/).

### Retain installation verification

Use the canonical public Orna marketing page in Paddle Retain's
installation checker:

```
https://swordlab.dev/products/orna/
```

Paddle's dashboard requires a marketing page other than checkout or
pricing, with no redirects, query parameters or authentication. The
Worker emits the exact standard script tag and initialization from
Paddle's public-facing page instructions, replacing only the example
token with the existing Live client-side token. There are no deferred
scripts, custom callbacks, conditional JavaScript wrappers or customer
parameters in this snippet. Both script tags appear in the HTML head.

The response remains no-store and no-referrer. The canonical verification
URL is query-free. Ordinary query parameters, including unknown
provider-defined parameters, must not remove the standard snippet:
Retain email actions return customers to this page. The application
excludes only the documented automatic Checkout parameter `_ptxn`
(including encoded or case variants), which must instead use the
authenticated default payment link. URL fragments do
not reach the Worker; the official snippet itself is unchanged. Genuine
Retain email action links and authenticated in-app installation remain
separate end-to-end acceptance cases in #153. Do not treat the demo as
proof that dashboard validation or the full recovery lifecycle passed.

Initialization is independent of the commercialization gate. No
Checkout.open call, price IDs, customer IDs, API key or webhook signing
secret are exposed by this integration. Pricing buttons and server
purchase APIs remain gated. A Paddle client-side token is designed for
public use and can authorize browser checkout outside the normal
application flow; the application gate is not a provider-wide payment
lock. The published Pricing page also initializes the standard public snippet after the
Worker applies the normal purchase gate. Query-bearing transaction URLs remain
excluded. The authenticated subscription console retains owner-bound
customer initialization and payment-link validation. No real payment
is needed for the installation checker.

References: https://developer.paddle.com/paddle-js/about/include-paddlejs/#public-facing-pages and https://developer.paddle.com/build/transactions/default-payment-link/


### Authenticated Retain initialization

For logged-in application pages, Paddle's official integration additionally
requires the bound Live customer ID in `pwCustomer.id` (prefix `ctm_`).
The signed-in product Console landing page and Orna Cloud Sync, Subscription,
and Devices pages obtain the
configuration through the read-only endpoint:

```http
GET /api/products/orna/retain/v1/initialize
```

The verified web session is the sole identity source. No query parameters,
client-selected user/customer IDs, extension bearer credentials, or cross-origin
requests are accepted. The endpoint looks up the caller's existing
`paddle_live` identity in `orna_payment_identities` and returns a no-store
JSON response: `{"initialize":null}` if there is no Live binding, otherwise
`{"initialize":{"token":"live_...","pwCustomer":{"id":"ctm_..."}}}`.
Invalid configuration or identity fails closed. No Paddle API call, account
creation, transaction, additional permission, or migration is required.
A complimentary grant, free trial, or sandbox customer is not a Live identity.

The four Console pages use the same Paddle CDN SDK and documented
`Paddle.Initialize({token,pwCustomer:{id}})` configuration. On Subscription,
the existing billing SDK coordinator retains its checkout callback and
identity-transition protections. Other pages initialize at most once per
document after a successful authenticated API read. Retain is optional to
rendering: missing or failing SDK/identity lookup must not interrupt settings.
Transaction-bearing URLs are not allowed to bypass the authenticated
payment-link route. The read-only Retain API is independent of both
commercialization and the paid checkout gate; this does not enable purchases,
provider mutations, or the Sandbox Retain features.

Acceptance: unit/authentication tests and a browser fixture cover all four
pages, gate off, ownership and Sandbox exclusion, unbound/free accounts,
malformed identity, transaction URL exclusion, and optional CDN failure.
Real Live installation still needs a legitimate bound Paddle customer and
confirmation in the Retain dashboard; the demo and mocked test identities
cannot establish that status. Do not create artificial customers or real
payments to bypass it. Track dashboard configuration under #152 and
end-to-end recovery acceptance under #153.

The public studio homepage is not the configured Retain marketing destination.
Authentication, password reset and OAuth consent pages intentionally remain
outside the product notification surface. The verified account identity API is
not exposed to anonymous pages. Browser-local A/B diagnostics with the real
authorized test customer confirmed that the existing no-referrer policy still
sends the approved origin on the Retain customer query; both it and an
origin-only referrer policy returned HTTP 204. Do not relax privacy headers
without evidence that a provider requirement warrants a change.

References:
- https://developer.paddle.com/paddle-js/about/include-paddlejs/#manual-initialize-paddlejs-retain
- https://developer.paddle.com/paddle-js/methods/paddle-initialize/
- https://developer.paddle.com/paddle-js/methods/paddle-update/
- https://www.paddle.com/help/profitwell-metrics/retain/get-started/setting-up-retain-for-paddle-billing (documents Retain specialist QA after installation)

### Live operational alerts

The hourly cron runs the existing inbox, adjustment sweep and subscription
reconciliation before evaluating the Live alert monitor. It sends a single
aggregate operations email to ORNA_PAYMENT_ALERT_EMAIL (the official
contact@swordlab.dev mailbox in production), using the existing EMAIL
binding. It does not send customer dunning emails; Paddle Retain handles
those. No new public API or provider scope is needed.

Alert conditions: an unprocessed event at least two hours old or with
three or more attempts; a due subscription at least two hours overdue;
two consecutive observed hourly checks with a reconciliation/scan failure
or invalid Live configuration; any financial review signal. Newly
appearing conditions alert immediately. Persistent conditions are reminded
at most daily, and recovery rearms a condition. A durable singleton lease
prevents concurrent sends. Failed mail does not advance the sent marker;
the next hourly check retries if the issue persists. Delivery is
at-least-once if a send succeeds but its acknowledgement fails. Mail
contains aggregate counts only, never payment or customer identifiers.

Apply additive migration 0033 before deploying the monitor; it stores
only operational lease/streak/cooldown state, not financial or user data.
A missing binding, D1 failure or mail failure logs
live_payment_monitor_failed without provider response bodies. Monitor
this warning in Cloudflare independently; the email monitor cannot
guarantee notification when D1 or the email service itself is down.
Production mail receipt must be independently verified after deployment;
local tests use a mail fixture and real isolated D1 schema. No test
payment, fabricated production event, or new provider permission is needed.
