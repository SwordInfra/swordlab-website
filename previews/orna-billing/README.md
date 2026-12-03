# Orna billing UI — internal design review

## Private website preview

After merging and deploying this change, open the **Commercialization preview**
link from https://swordlab.dev/admin/orna/ or visit
https://swordlab.dev/admin/orna/preview/ directly. All three review pages and
their preview stylesheet are served by the Worker only after its existing
admin Cloudflare Access JWT validation. No public pricing/subscription routes
or links are installed; the content source is bundled with the Worker and is
not part of public static assets. Other hostnames and unverified Access requests
are rejected, and responses are private/no-store/noindex.

Pricing and installation show the proposed UI without invoking checkout,
installation, or trial activation. Subscription shows an explicitly illustrative
Plus plan and reads **only** the current verified SwordLab session's actual
production storage/active-record counters, with no billing writes or device
estimates. Access authentication alone does not grant personal account data;
sign into SwordLab separately to view usage. No new Cloudflare database, R2
bucket, or Worker deployment is necessary. Production gate stays false.
Existing Access policy must remain restricted to authorized administrators;
never allow Everyone or Bypass.

## Local preview

From the repository root:

```sh
node previews/orna-billing/build.mjs
```

The command prints a disposable temporary directory and a localhost-only HTTP
server command. Open /products/orna/pricing/, /products/orna/download/, or
/console/orna/subscription/ in that local server. Local examples are
illustrative and have no billing backend.

## Release guard

The approved draft is USD $0/$5/$10 monthly, Plus 20 GB / 1,000 synced records /
3 devices; Pro 100 GB / unlimited synced records / 10 devices plus local PDF
cloud sync and progress. Free is local-only and never requires an account.
A new eligible account may explicitly start a seven-day Pro trial, without a
card or automatic billing; on expiration without a paid plan return to Free,
with a planned 30-day cloud retention window.

Before public launch, connect authoritative subscription, trial, quota,
downgrade, retention and device APIs, localize the strings, enforce entitlements
on the backend, and enable commercialization only after explicit approval and
full regression verification. Future internal mutations require a separately
reviewed test-account and sandbox billing policy; this preview must never
change production users' subscription or trial state. Device management:
SwordInfra/Orna#195. Master: SwordInfra/Orna#198.
