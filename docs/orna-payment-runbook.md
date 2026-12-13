# Orna payment operations and acceptance

Tracks [#153](https://github.com/SwordInfra/swordlab-website/issues/153).
Use the protected operator console and provider dashboard. Never copy customer,
transaction or subscription identifiers, receipt payloads, card information,
signed portal links or secrets to public tickets or logs.

## Environment and release boundaries

- Live uses api.paddle.com; Sandbox uses sandbox-api.paddle.com. Never use a
  Live customer, price, token or secret for a Sandbox test.
- SwordLab account registration is open; Orna access is controlled by the
  product admission policy. Do not change admission mode or authorize new
  real charges for payment acceptance.
- ORNA_CHECKOUT_ENABLED=false is the purchase rollback; use a reviewed PR and
  verify the deployed flag, not an unreviewed main push. It blocks new
  checkout, not provider-wide payments or existing renewals. Leave webhook,
  reconciliation, and authenticated Retain operational. Do not disable all
  commercial features as a substitute for a purchase rollback.
- Keep the dedicated runtime scopes limited to price.read, transaction.read
  and .write, subscription.read and .write, customer_portal_session.write,
  adjustment.read. Administrative and refund/discount writes stay outside
  the runtime.

## Triage and recovery

1. Check the Paddle Live status/dashboard and Cloudflare Worker logs for the
   relevant time window. Confirm the environment and the provider's actual
   transaction/subscription status using the canonical account binding.
2. Review the aggregate backlog using the read-only SQL below. A successful
   HTTP webhook acknowledgement means durable acceptance, not necessarily
   successful application. The receipt is the authoritative application
   marker; pending_event_id is a generation fence, not a backlog counter.
3. The hourly cron retries due events (up to 12 per run, in addition to
   immediate webhook processing), reconciles up to 12 due subscriptions
   and scans up to 10 adjustments per run. Retries use bounded backoff.
   Never create a duplicate transaction, clear an unresolved reservation,
   manually grant paid access, or delete event receipts to force progress.
4. For an unresolved purchase, use the existing owner-authenticated recovery
   endpoint/UI. A completed transaction must not be abandoned. If payment
   was received, verify the current subscription and reconciliation receipt;
   a previously linked completed reservation is historical, not outstanding
   checkout. For a bound subscription, the owner can use Sync from Paddle
   to refresh state without a charge. If a genuine delivery was lost,
   inspect and replay it through Paddle's authorized notification dashboard,
   not by fabricating a webhook signature.
5. If a mutation is ambiguous, retain the fence, inspect authoritative
   provider state and use reconciliation. Never blindly repeat a charge,
   plan change, refund or cancellation. On an ongoing billing incident,
   disable new checkout if necessary through the reviewed release process;
   keep signed webhook ingestion and recovery available.

### Monitoring checklist

Run the following read-only queries in the protected D1 console. Output
only aggregates to shared issue comments.

```sql
SELECT event_type, COUNT(*) AS pending,
       MAX(attempts) AS max_attempts,
       CAST((unixepoch()*1000-MIN(received_at))/60000 AS INTEGER) AS oldest_minutes
FROM orna_paddle_live_events
WHERE processed_at IS NULL
GROUP BY event_type;

SELECT COUNT(*) AS due_subscriptions
FROM orna_payment_identities i
LEFT JOIN orna_subscriptions s ON s.user_id=i.user_id
WHERE i.provider='paddle_live'
  AND i.reconcile_after_at <= unixepoch()*1000
  AND (s.status IS NULL OR s.status<>'canceled'
       OR EXISTS (SELECT 1 FROM orna_paddle_live_mutations m WHERE m.user_id=i.user_id));

SELECT COUNT(*) AS financial_review_signals
FROM orna_paddle_live_adjustment_reviews;
```

Watch existing Worker warnings: live_event_retry_pending,
live_event_processing_failed, live_subscription_reconciliation_failed and
live_adjustment_scan_failed, and live_payment_monitor_failed. #191 adds
the deployed hourly aggregate mail monitor, with 0033 applied. It alerts on
events at least two hours old or with at least three attempts, subscription
reconciliation overdue by two hours, two consecutive scheduled failures,
and financial review signals. Persistent conditions are reminded daily.
See [monitor details](orna-payment-provider.md#live-operational-alerts).
Actual alert delivery was verified on 2026-12-09 (see acceptance below).
Capacity under sustained load still requires independent verification; D1
or email service failure can prevent delivery, so inspect Worker logs.
At 10 adjustments/hour a full scan needs at least ceil(N/10) hourly
runs for N records; account for the additional wraparound run and retries.
Do not assume a one-hour full reconciliation at higher volume.

## Financial reviews

A refund/credit or chargeback is not itself cancellation. Inspect the
original and any reversed adjustment and associated billing period in Paddle.
Use the published refund policy and mandatory consumer rights. A partial
refund does not automatically change access. For a full/cumulative refund
or chargeback, decide whether operator action is appropriate based on the
current subscription, not an old transaction. Record the decision and
provider reference privately in the operator's incident log. Reconcile
the authoritative subscription after any authorized provider action; do
not directly modify D1 entitlement, retention or historical receipts.
The review view represents current signals, not a resolved-case ledger;
persistent operator resolution tracking remains a separate task. The
deployed monitor reports aggregate financial review signals.

## Acceptance evidence (2026-12-11)

The owner approved independent Paddle integration acceptance after confirming
all three stages of Paddle's Live checklist (account setup, verification,
test and go live) show Complete in the dashboard. This is not approval to
change the independently managed Orna admission policy.

- Live zero-total real-card checkout (#177): completed USD 0 transaction,
  owner-bound customer/subscription, genuine signed transaction.completed,
  subscription.created and subscription.activated, Plus entitlement.
- Live cleanup (#178): authoritative cancellation, null next billing date,
  processed subscription.canceled event and receipt, D1 canceled snapshot,
  Free entitlement and retention loss recorded. Owner confirmed discount
  archival. Historical receipts and bindings retained.
- Retain and payout (#152): dashboard activation and four recovery controls
  verified; the owner confirmed remaining sender, recovery and payout
  settings. Actual Live failed-renewal Retain notification delivery was not
  independently induced; do not create a real failed payment for this test.
- Sandbox: initial purchase (USD 5), upgrade, scheduled cancellation,
  portal session and cancellation reversal verified. Genuine recurring
  USD 10 payment renewed the period on December 7; on December 8 a second
  renewal failed, resulting in past_due and Free, then recovered on the
  same transaction to active Pro with matching D1 state and 18 receipts.
  Test subscription left with scheduled cancellation and no next billing.
- Refunds: genuine Sandbox partial USD 2 and full USD 10 refunds approved
  December 8. Production adjustment logic checked against real Sandbox
  read responses in isolated D1: correct ledger, partial review absent,
  full review present, unchanged subscription and deduplication. Issuer
  chargeback and reversal covered by automated tests; no genuine issuer
  dispute was induced. No production financial mutation in this test.
- Alerts: actual production monitor module deployed to an isolated temporary
  Cloudflare Worker with synthetic incident state and real restricted EMAIL
  binding. Send returned a message ID, repeated condition suppressed, owner
  confirmed receipt December 9. Temporary Worker and domain deleted.
  Production hourly monitoring and D1 queue read on December 11 at
  14:00:49 UTC showed zero consecutive failures, zero pending Live events
  and zero financial review signals.
- Least privilege (#148): operator Live key authenticated with exactly the
  seven required scopes, and Worker secret update reported success. The
  encrypted deployed value was not independently matched. Owner explicitly
  accepted that limitation and closed #148; successful payment operations
  alone cannot establish absence of excess permissions.
- Official onboarding audit: December 11 authenticated Live API root,
  active USD 5/10 monthly prices and transaction/subscription/adjustment
  reads passed. Ten administrative reads returned expected 403 responses
  under the least-privilege key, not configuration failures. Owner's
  dashboard confirmation and existing acceptance evidence were accepted
  instead of granting broader permissions or adding an OAuth audit login.
- Main CI for b77c5e8 completed successfully. Operator resolution tracking
  and high-volume reconciliation capacity remain separate operational
  improvements, not claimed as implemented or load-tested here.

Evidence is retained in [#153](https://github.com/SwordInfra/swordlab-website/issues/153),
[#148](https://github.com/SwordInfra/swordlab-website/issues/148),
[#152](https://github.com/SwordInfra/swordlab-website/issues/152),
[#177](https://github.com/SwordInfra/swordlab-website/issues/177)
and [#178](https://github.com/SwordInfra/swordlab-website/issues/178).
The temporary Paddle agent skills installed by #140 are no longer required;
use the official checklist and provider documentation for future audits.

See [provider integration](orna-payment-provider.md), [billing
contract](orna-billing.md), [Paddle webhook delivery](https://developer.paddle.com/webhooks/about/respond-to-webhooks/),
and [go-live checklist](https://developer.paddle.com/build/go-live-checklist/).
