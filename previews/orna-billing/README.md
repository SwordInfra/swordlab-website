# Orna billing UI — local design preview only

From the repository root:

```sh
node previews/orna-billing/build.mjs
```

The command prints a disposable temporary directory and a localhost-only HTTP server command. Open the following URLs on that server:

- /products/orna/pricing/
- /products/orna/download/
- /console/orna/subscription/

The preview copies the current public site and uses the existing design tokens, brand assets, navigation and settings layout. The installer preview shows a nonfunctional sample of the final installation step; the production installer is not changed. Usage numbers are illustrative, paid plan buttons are disabled, and no purchase, trial activation or device registration is implemented.

## Release guard

Everything added here is outside public/. The normal build and Wrangler deployment continue to publish only public/; they never invoke this preview builder. Even if this PR is merged, Pricing, trial marketing and Subscription are not accessible from the production website. Do not deploy the temporary preview directory.

The approved draft is USD $0/$5/$10 monthly, Plus 20 GB / 1,000 synced records / 3 devices; Pro 100 GB / unlimited synced records / 10 devices plus local PDF cloud sync and progress. Free is local-only and never requires an account. A new eligible account may explicitly start a seven-day Pro trial, without a card or automatic billing; on expiration without a paid plan return to Free, with a planned 30-day cloud retention window. No changes to existing installation, settings, account or cloud APIs.

Before launch, connect authoritative subscription, trial, quota, downgrade, retention and device management APIs; localize the new strings into all supported languages; enforce entitlements on the backend; enable commercial UI only after an explicit release approval and regression verification. Device management is tracked in SwordInfra/Orna#195.
