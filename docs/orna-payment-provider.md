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
