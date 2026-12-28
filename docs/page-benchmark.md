# Website page performance benchmark

Part of [#263](https://github.com/SwordInfra/swordlab-website/issues/263), baseline for [#262](https://github.com/SwordInfra/swordlab-website/issues/262). This is an opt-in measurement tool, not a timing CI gate.

## Run

Use Node 22+, the repository's CI Playwright version, and a quiet reference runner. Record runner and region; avoid concurrent browser workloads.

```sh
npm ci
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install --with-deps chromium
# Fast smoke: every HTML route, one sample, no statistical claim.
BENCH_SAMPLES=1 BENCH_WIDTHS=1440 BENCH_PLANS=pro BENCH_DELAYS=0 BENCH_CACHE=cold npm run benchmark:pages
# Focused 30-sample reference baseline.
BENCH_ROUTES=/console/,/console/orna/ BENCH_PLANS=pro BENCH_WIDTHS=1440 BENCH_RECORDS=128 BENCH_DELAYS=0,200,500 BENCH_REGION=reference-runner npm run benchmark:pages
```

Defaults: discovered index.html routes plus the account profile query, 30 samples, widths 1440/375, cold/warm, Free/Plus/Pro for dynamic pages, 128 synthetic records and API delays 0/200/500ms. Narrow the matrix via these variables; BENCH_TIMEOUT_MS defaults to 15000, BENCH_OUTPUT to artifacts/page-benchmark.json. BENCH_CHROMIUM can select an executable; BENCH_CHANNEL selects an installed browser (e.g. msedge).

The fixture serves the actual static frontend, synthetic read-only APIs and no external services on 127.0.0.1. It never logs in to production, changes accounts or calls Paddle. Free may have retained cloud data; Plus record count is capped. Cold = new browser context; warm = same context after unmeasured priming. Fixture asset caching is explicit, not a claim about production CDN headers.

## Metrics

- Critical content ready: visible enabled non-inert target; account login/profile, Console product list, cloud usage and settings separately, subscription, devices, Reader form, storage authorization list, clear-data control, admission and Admin tables. Static pages use a heading milestone, not full interaction readiness.
- Navigation TTFB, FCP, last observed LCP candidate, DOMContentLoaded, load event, resource count, transferred bytes, optional JS heap bytes, API count/status and Resource Timing waterfall (no query strings). Fixture Server-Timing is injected delay, not Worker/D1 cost. LCP is not field Core Web Vitals.
- JSON includes raw samples, P50/P95/max (nearest rank), attempts, errors, commit, host and browser. Missing values stay null; failed measured samples are counted and make the command exit nonzero. One sample is a smoke, not P95 evidence.
- BENCH_LIVE=1 enables a separate unauthenticated public diagnostic, limited to same-origin GET/HEAD. It excludes Console/Admin, blocks third parties, disables HTTP cache via interception, and measures heading readiness. Do not compare it directly with fixture results or infer authenticated latency.

## Initial diagnostic evidence

2026-12-13, main 3bd6f0a, Aliyun development host, Chromium 1194 / Playwright 1.56.1. Single successful fixture measurement per condition (desktop, Pro, 128 records); **not a calibrated baseline**.

| API delay | Cache | Console ready | Cloud usage ready |
| --- | --- | ---: | ---: |
| 0 ms | cold | 198 ms | 255 ms |
| 0 ms | warm | 112 ms | 125 ms |
| 500 ms | cold | 1677 ms | 1226 ms |
| 500 ms | warm | 1591 ms | 1089 ms |

These support prioritizing #264/#265. Original unauthenticated production and simulated measurements are in #262.

## Remaining acceptance

Run the >=30-sample matrix on a stable reference runner; retain raw reports. Verify branded Edge, authorized real authenticated read-only staging/production, Worker/D1 timing/rows and external provider costs separately. Establish calibrated budgets and advisory/regression CI under Orna #254. Do not use preliminary smoke values as merge-blocking thresholds.

## Console critical path optimization (#264, #265)

On 2026-12-13, compare the merged benchmark base 5ec053f with the optimized frontend on the same Aliyun runner, Chromium, desktop 1440px, Pro fixture (128 records), warm context, 500ms simulated delay per API and five measured navigations per page.

| Critical content | Before P50 / P95 | After P50 / P95 | P50 reduction |
| --- | ---: | ---: | ---: |
| Console product list | 1591 / 1607 ms | 575 / 593 ms | 63.9% |
| Cloud usage | 1087 / 1093 ms | 589 / 592 ms | 45.8% |

All measured navigations completed. These small fixture samples demonstrate request-chain sensitivity, not production SLO attainment.

- Console uses the existing authenticated admission status endpoint as the sole critical request in configured deployments. The public navigation session lookup remains independent; legacy 404 falls back to a verified session lookup. Retain never blocks rendering.
- Cloud settings and cloud usage GETs start concurrently. Usage is buffered until settings confirms capabilities, with an independent loading/error state; superseded usage results cannot replace a newer refresh. Existing settings-write serialization and server authorization are unchanged.

Reproduce using:

```sh
BENCH_SAMPLES=5 BENCH_DELAYS=500 BENCH_WIDTHS=1440 BENCH_PLANS=pro BENCH_RECORDS=128 BENCH_CACHE=warm BENCH_ROUTES=/console/,/console/orna/ npm run benchmark:pages
```

Real authenticated production timing, D1 profiling and larger reference-runner samples remain outstanding. No schema migration, entitlement change, or public caching of authenticated responses.

## Cloud usage D1 query optimization (#267)

The authenticated cloud-usage endpoint previously read cloud metrics plus devices, loaded three entitlement rows, and separately evaluated cloud access. It now reads cloud metrics and the three entitlement rows in one D1 batch snapshot; the validated entitlement view supplies active rights and historical grant boundaries. The combined billing usage endpoint and its device count are unchanged.

| Cloud usage data path (after authorization) | Before | After |
| --- | ---: | ---: |
| D1 binding invocations | 3 | 1 |
| SQL statements | 5 | 4 |
| Device count | 1 | 0 |
| Redundant grant lookup | 1 | 0 |

Run `node --test test/orna-cloud-usage-query.test.mjs` for SQLite-backed query-count and semantic regression tests, including grant precedence, expired/future grants, canceled/past-due subscriptions, and account isolation. Existing authenticated billing and membership tests cover server authorization.

The Admin account-level `user.orna_storage_bytes` counter includes covers; the user cloud-usage metric excludes them and counts only published PDF originals. Do not substitute the Admin counter. Existing user-keyed indexes remain in use for the PDF sum and catalog record count. No migration is introduced. Actual production D1 rows-read, remote latency, and larger-volume measurements remain follow-up work; binding invocation counts are not a measured speedup in milliseconds.

## Catalog record-count index (#267, follow-up)

Migration `0044_orna_library_record_index.sql` adds a partial expression index for live records only, keyed by user ID, record kind and source. It excludes categories and tombstones, and SQLite maintains it in the same transaction as catalog changes. It benefits billing/cloud usage counts, the synchronized-record quota check and Admin source counts without introducing a second counter that could drift.

Reproduce the isolated SQLite query-plan and timing measurements:

```sh
node --test test/orna-library-record-index.test.mjs test/orna-cloud-usage-query.test.mjs
node scripts/benchmark-library-count.mjs
```

2026-12-13, Aliyun development host, Node 22, in-memory SQLite, 100 repetitions per query/condition; each target account has N live records and N tombstones plus a category, another account has N records. Live payloads include 512 bytes of extra text.

| Live records | Total count P50 before / after (ms) | Source count P50 before / after (ms) |
| ---: | ---: | ---: |
| 0 | 0.004 / 0.004 | 0.004 / 0.003 |
| 1000 | 1.137 / 0.535 | 1.382 / 0.263 |
| 10000 | 13.179 / 9.719 | 15.249 / 5.046 |
| 50000 | 63.882 / 57.628 | 74.598 / 30.356 |

EXPLAIN QUERY PLAN selects the index in these fixtures; actual optimizer choices depend on statistics and data distribution. The count still scans matching index entries, so this is not O(1) and does not establish production D1 latency or billing rows-read. Index maintenance adds write/storage overhead; measure production read/write cost after deployment. No Worker/API changes, no PDF-size counter change. Apply the migration only after PR approval and required CI success; existing queries remain valid without the index.


## Orna management pages (#266, #268, #269)

Run the same benchmark script and report helper against both checkouts.
The fixture uses exact public asset rules from `public/_headers`, conditional
GETs for other assets and a fixed response delay for each static asset request.
It serves a synthetic verified Pro account with checkout disabled. No payment,
external authorization or key reveal is performed.

```sh
BENCH_ROUTES=/console/orna/,/console/orna/reading/,/console/orna/subscription/,/console/orna/devices/,/console/orna/data/,/console/orna/authorizations/ \
BENCH_PLANS=pro BENCH_WIDTHS=1440 BENCH_DELAYS=200 BENCH_ASSET_DELAY=120 \
BENCH_SAMPLES=5 BENCH_TIMEOUT_MS=4500 npm run benchmark:pages
```

Shared CSS, theme, language resources and the copy helper have a five-minute
browser lifetime. A deployment can therefore take up to five minutes to refresh
those presentation files for a returning visitor. Page controllers, HTML,
sessions, authorization results and product APIs are outside these rules.
Module preloads start the dependencies of each page controller from its HTML.
The initial subscription and data views may join the navigation's pending
session check once. Visibility changes and restored tabs make a new request.
Billing operations still validate the current account and wait for authorization.

The table reports Chromium 141, Playwright 1.56.1 on Linux, with 128 synthetic
records. Times are navigation to usable content in milliseconds, P50 / P95.
Each cell has five samples, so P95 is the maximum. These are controlled local
comparisons against 6d6b878. Real network, Worker and D1 latency vary.

| Page | Cold before → after | Warm before → after | Warm P50 reduction |
| --- | ---: | ---: | ---: |
| Cloud Sync | 865/943 → 712/727 | 897/916 → 490/501 | 45.4% |
| Authorizations | 842/869 → 628/664 | 840/888 → 395/408 | 53.0% |
| Data | 829/845 → 644/661 | 816/871 → 489/535 | 40.1% |
| Devices | 846/932 → 654/671 | 797/888 → 398/399 | 50.1% |
| Reader | 783/796 → 655/661 | 741/774 → 403/411 | 45.6% |
| Subscription | 1046/1126 → 875/891 | 993/994 → 610/624 | 38.6% |

All 120 measured visits reached their page-specific ready condition. Both
Data and Subscription made one initial session request instead of two in
every sample. This comparison precedes relocating the opt-in attribute from
the shared navigation to the page body. The PR includes the verification run.

## Console Worker reads

Run `BENCH_SAMPLES=15 node scripts/benchmark-console.mjs` after `npm ci`.
For a baseline, copy the same script and test/console-{fixture,worker}.mjs into
the base checkout. Use the same dependency versions. Run the two builds
sequentially. Only the local Miniflare D1 instance is used.

The harness applies all auth migrations, signs in a synthetic verified user,
performs membership cutover and invokes the bundled Worker. It records JSON
lines with binding calls, SQL statement counts (including batches), schema
probes, one priming call and all measured samples. It never sends mail,
contacts providers or returns credentials in its log. The data benchmark
uses the read-only status GET. Both trials and grants follow server time.

Baseline 190ddd8 compared with this branch on Apple M3, macOS arm64,
Node 24.13.0. Each latency cell shows before → after P50/P95 in ms, 15
measured requests after priming for each endpoint per setting. P95 is the
slowest sample. The second setting adds 20 ms to each D1 binding invocation.
The full two-build run completed all 480 measured requests.

| GET | D1 calls | Statements | Local ms | +20 ms per D1 call |
| --- | ---: | ---: | ---: | ---: |
| Session | 7 → 3 | 61 → 3 | 5.64/7.06 → 3.37/4.72 | 177.96/243.87 → 85.08/102.36 |
| Cloud settings | 9 → 3 | 65 → 6 | 6.27/8.54 → 2.05/8.01 | 225.51/294.66 → 81.38/92.73 |
| Cloud usage | 7 → 3 | 64 → 6 | 6.14/9.63 → 1.74/2.18 | 172.74/216.2 → 82.35/111.66 |
| Subscription trial | 7 → 3 | 64 → 6 | 5.22/8.17 → 1.82/2.43 | 170.39/193.88 → 79.43/118.91 |
| Devices | 7 → 3 | 62 → 4 | 6.91/10.35 → 2.74/5.87 | 172.94/275.01 → 75.81/86.12 |
| Reader config | 7 → 3 | 61 → 3 | 7.11/199.41 → 1.89/4.46 | 176.28/294.8 → 80.04/88.97 |
| Storage connections | 8 → 4 | 64 → 6 | 6.44/10.92 → 2/3.57 | 205.68/248.7 → 104.05/137.12 |
| Data clear status | 6 → 2 | 61 → 3 | 7.07/14.53 → 1.47/3.32 | 150.84/250.69 → 55.96/76.71 |

The first read in a new isolate still validates the schema. The warmed
session reader reuses the adapter with the same D1 binding, origin and
secret. Session and user data are looked up on every request. There is no
cache of memberships, grants or page responses. A different binding or
configuration initializes another adapter. Requests that send mail and
mutation handlers retain their request-specific context.

These figures cover local dispatch through response parsing. They exclude
production traffic, browser rendering and network routes. In particular the
single large Reader config outlier affects its local baseline P95. Do not
sum parallel API timings to forecast page latency.

## Orna sidebar navigation

The six standalone URLs and their HTML remain the source of the panels.
Plain sidebar clicks reuse the document. Hover or focus prepares only the
same-origin markup and module files. Back and forward select the same views.
Modified clicks, deep links, callbacks and a failed panel load retain full
navigation. Only allowlisted modules are imported. Keep IDs unique across
panels and their dialogs.

The same tab may display an existing view for 30 seconds from its previous
visit while refreshing it. No page response is written to local storage.
Leaving the tab invalidates this reuse window. A changed verified account
discards the document. Reader secrets are cleared when leaving the view,
hidden devices stop polling and leaving Data aborts a running clear.
Subscription starts the session, trial and checkout reads together. Billing
mutations retain a fresh identity check. One Paddle instance is shared across
Retain and checkout.

Run the browser suite for authenticated navigation, blocked refresh, history,
localization and account changes. The Orna repository's main-only Production
console timings job compares fresh direct visits, first switches and returns.
For each pair compare the same destination and phase. Time to visible data
on a return excludes background validation. The refresh must also succeed.

## Console first load and server timings

On a direct visit the early script requests that page's data before the
translation catalog. First sidebar clicks start the same reads alongside
the panel load. These requests are consumed once, expire after five seconds
and are discarded on a superseding navigation or a visibility change.
After load and the initial responses, an idle callback prepares the remaining
public markup and modules. It skips hidden documents, Save-Data and 2G links.
Only the requested panel starts a private read.

With admission configured, a verified member's settings, usage, devices,
Reader configuration, storage connections and trial reads each use one
session lookup and one D1 batch on a warm reader. The first batch result gates
the remaining rows. The clear-status read remains independent of membership.
No session result is cached. Mutations retain their own authorization paths.

The listed successful GETs and checkout status return Server-Timing in ms.
The auth metric includes Better Auth and its database work. The d1 metric
measures the subsequent snapshot round trip, including membership if needed.
The app metric is remaining Worker wall time and total covers the complete
handler. Worker clocks may report zero between I/O operations. These are
neither CPU times nor separate measurements of SQL execution. Browser
durations also include network, asset loading and rendering. Compare
individual observations before computing medians, never sum the medians.

Run the main-only Production console timings job in SwordInfra/Orna with
the deployed baseline and candidate. Compare direct, first sidebar, and
immediate return separately. The marker is the early script, and the
harness exports only numeric durations for known metrics.

## Single authenticated page reads

Normal foreground entries and sidebar navigation use one same-origin GET
to /api/products/orna/console/v1/open/{view}. The six fixed view names are
cloud, reading, subscription, devices, authorizations and data. No client
supplies a user ID or list of queries. The public shell starts the GET before
presentation scripts. Only a verified display name and ID, the verification
flag and the current panel's public response fields are returned. No session
object, password, Reader secret or provider authorization credential is
embedded in HTML or persisted in browser storage.

Each visit verifies the signed session against D1 and reads one owner-scoped
snapshot. Its first result gates access where membership is required. Data
management stays available to verified owners independently of membership.
The dedicated read-only adapter skips schema introspection across unrelated
tables. Test the migrations with normal Better Auth schema validation before
deploying. Sign-in, the normal session reader and writes keep validation.
Checkout actions use a new session check. Query callbacks retain standalone
requests, including the transaction and OAuth return flows.

In addition to the existing timing fields, cold is 1 on a new page adapter
and 0 on a reuse. It does not identify a cold Worker. Init measures setup
through the Better Auth context. Lookup measures the session call, including
its database work. Both are part of auth. Compare browser request duration
against total for remaining transport and scheduling time. Do not interpret
that difference as a pure network round trip.

Wrangler runs scripts/build-console.mjs to concatenate the original classic
scripts and stylesheets in order. npm run build creates the same public assets.
Check the two presentation files and all six HTML entries after deploying.
The production harness requires one page read per candidate visit and rejects
an extra get-session request. A cached panel may still be visible first.
