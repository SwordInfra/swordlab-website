# Website CI

The required `test` and `browser` jobs run in parallel on GitHub-hosted Ubuntu 24.04. Open PRs run on their merge candidate, main runs on push after merge, and manual runs are supported. A new revision cancels a superseded run of the same PR or ref. No feature-branch push triggers a second copy of CI.

The test job retains npm audit, syntax and the full Node test suite. The browser job retains the entire Chromium regression suite and desktop/mobile, light/dark screenshot artifact. The suite launches only headless Chromium, so the pinned Playwright 1.56.1 headless shell is sufficient. GitHub's hosted Ubuntu image provides shared libraries; the browser launcher fails if these are missing. Do not replace pinned Chromium with the runner's rolling Chrome. A browser cache miss downloads only the headless shell (plus its runtime assets); the cache key is specific to Ubuntu, architecture and Playwright version.

The CJK script caches the exact Ubuntu Noble Noto CJK package, checks the published SHA-256 on every installation, and uses dpkg rather than apt. It verifies that simplified Chinese, traditional Chinese and Japanese Noto Sans CJK families are available. A bad cache entry is discarded and downloads from bounded HTTPS mirror attempts are verified before use. Keep the package version, checksum and cache key in sync when changing fonts. The Ubuntu package source and hash are documented in the script.

If the runner image changes and Chromium fails to launch, inspect the missing shared library diagnostics and explicitly adapt the pinned runner environment rather than routinely running apt update. If browser or font installation times out, inspect the cache and upstream availability; re-run the failed check without bypassing branch protection. Both job and setup step limits bound failures. The target is approximately five minutes on healthy runners; record cold and warm cache timings separately.

## Local validation

Run `npm ci`, `npm run check`, `npm test`. For the real browser suite, install Playwright 1.56.1, its headless Chromium and equivalent system libraries/fonts, then run `node scripts/browser-test.mjs`. The CI workflow test guards the trigger, required check names, pinned browser/cache policy, and full browser command; actual hosted CI verifies the runtime environment.
