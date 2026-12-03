# SwordLab Website

**SwordLab's official website and shared product backend platform**, intended for [swordlab.dev](https://swordlab.dev).

Our studio motto is **Software, designed with humanity.** SwordLab builds independent software products. This repository brings their public web experiences and backend services together in one modular Cloudflare Workers application. Product clients can remain in their own repositories and release independently.

## Scope

- Studio website, product discovery and product landing pages.
- Product-specific privacy policies, support information and public resources.
- Shared backend capabilities such as authentication, account management and infrastructure, as needed.
- Independent product service modules, with clear API and data ownership boundaries.

The SwordLab studio mark is a purple folded S with a luminous sword-like core, a transparent SVG shared by the website navigation, footer and favicon. Product marks remain independent.

The shared website violet palette lives in `public/assets/site.css`: the wordmark uses a theme-aware gradient, while interface accents, controls and decorative lighting use solid shades derived from the same palette. Both themes retain accessible text contrast. Product artwork and third-party marks keep their own colors.

## Website languages

The public site supports English, Simplified Chinese, Traditional Chinese and Japanese. The navigation language picker defaults to the browser preferences, falls back to English, and stores manual choices in browser local storage. Switching does not reload the page or reset forms or installation state. English source strings and translations are maintained in `public/assets/site-i18n-catalog.js`; use explicit copy bindings for dynamic application messages. The privacy policy uses English as its authoritative source and displays a complete translation in the selected locale. Documentation screenshots remain unchanged.

## Products

| Product | Client | Product page | Backend |
| --- | --- | --- | --- |
| Orna | [Browser extension](https://github.com/SwordInfra/Orna) | `/products/orna/` | Shared account API |

Orna is the first product on the platform, not the platform itself. Its slogan is **A simple yet powerful browser-native reader.** Its name is inspired by the legendary sword Orna in [The Second Battle of Mag Tuired](https://celt.ucc.ie/published/T300010.html), a symbol of remembering past experiences. The landing hero presents the name and its reading-memory philosophy before the feature sections. Its landing page highlights native browser reading, privacy by design and cross-device continuity with optional Orna Cloud; third-party synchronization is identified as planned. While it is the only product, the home page features it; additional products can be introduced without changing existing product URLs.

## Architecture

One Cloudflare Workers deployment serves static assets and, as product services are introduced, backend API requests. Shared infrastructure is reusable across products, while product-specific code and data remain logically isolated.

See [platform architecture](docs/architecture.md) for the intended module boundaries, routes and deployment model.

The current implementation contains the public website, product navigation, Orna landing page and its localized privacy policy. Shared account authentication is implemented with Better Auth and a dedicated D1 schema. Production account bindings are declared in Wrangler; independent Worker secrets must be configured before account services are available. Orna Cloud record and progress sync and optional online PDF storage are available. See [shared account setup](docs/account.md).

The Evernote mark used to illustrate the planned integration is the unmodified icon from the [official Evernote website](https://evernote.com/images/evernote-logo-icon.svg).

The public [Orna Documentation](https://swordlab.dev/products/orna/documentation/) is a task-based user guide. Its illustrative UI figures use example records and the current extension interface; keep them and the capability descriptions aligned with released features.

## Development

Requires Node.js 22+ and Python 3.

```sh
npm run build
npm test
npm run preview
```

Open http://localhost:8080. The build currently refreshes the permanent Orna product page from the home page. Once the home becomes a studio overview, maintain product pages independently using shared components.

GitHub Actions runs static tests and Chromium checks at desktop and mobile widths. Dark and light theme screenshots are available as the `swordlab-page-preview` CI artifact.

## Deployment

The target is one Cloudflare Worker named `swordlab-website` with the custom domain `swordlab.dev`.

Run `npm ci` before deployment. Wrangler is pinned in the development dependencies and lockfile, so the build and preview commands use the locally installed CLI instead of fetching an unpinned release during deployment.

Non-production branches use Cloudflare Worker Previews (`npx wrangler preview`). The empty `previews` block in `wrangler.jsonc` is required even for an assets-only Worker. Keep production bindings out of Preview-specific configuration.

```sh
npx wrangler dev
npx wrangler deploy
```

Production deploys use the default Wrangler file, including the dedicated SwordLab account database and Email Sending binding. Configure the Worker secrets and apply database migrations before deployment; see [shared account setup](docs/account.md).

## Contribution workflow

All changes must use a dedicated branch and a pull request targeting `main`. Never push directly to `main`; merge only after all required CI checks pass. See [AGENTS.md](AGENTS.md).

- [Orna Cloud progress sync protocol and D1 schema](docs/orna-cloud.md)
- [Orna Cloud library synchronization API and D1 schema](docs/orna-library.md)
- [Orna online PDF storage API, private R2 and deployment](docs/orna-pdf-storage.md)

## Orna installation (CRX3)

The dedicated [Install page](https://swordlab.dev/products/orna/download/) is a
single browser-native wizard. It detects Microsoft Edge and the desktop OS.
macOS downloads the existing removable profile; Windows downloads a one-time
authorization command file that users open explicitly. The Windows file checks
for conflicting policy values, writes only the exact current-user policy keys,
does not request elevation or install a companion app, and offers a removal
file. A webpage cannot execute local commands or modify the registry itself.
Windows may show download or execution warnings; do not bypass device policy.
Other platforms show an unsupported state, without installation instructions.
On Windows the authorization file opens a temporary Edge policy window using
Windows UI Automation, invokes Edge’s own Reload Policies control, verifies
the expected policy values, and closes only its own unmodified window. It then
rechecks the exact current-user registry values. No browser restart, debugging
interface, companion app, or extra download is required. Group Policy refresh
alone proved unreliable in real Edge CI, despite the earlier Orna #174 result.
Windows users go directly to Install after authorization or skipping existing
authorization. Manual `edge://policy` refresh remains available after failure.
On macOS, authorization still requires manual policy refresh and confirmation.
Browser restarts are only a failure fallback; normal installation does not
require a restart. The website cannot inspect privileged browser pages.
The Windows authorization CI also checks the effective policies in the same
running Edge instance after executing the actual downloaded command.
When an installed CRX is older than the published release, the Install page
opens Orna directly at Settings → Software Update starting with 0.0.63, rather than
repeating installation or refreshing the page. Versions without that feature
continue to receive browser-managed updates.
Both supported platforms share the same immutable CRX and exact runtime
verification. No account, developer mode, legacy installer or folder picker
is required. The Windows Server 2025 native Edge acceptance passed
[run 46902998618](https://github.com/SwordInfra/Orna/actions/runs/46902998618);
consumer Windows 11 acceptance remains outstanding.

The same-origin GET `/api/products/orna/install/crx` reads the R2 update XML
and validates the pinned ID and published CRX and macOS profile.
`/profile/edge` returns a short-lived R2 GET URL for the existing profile.
`/api/products/orna/install/crx/windows` checks the CRX independently of the
macOS profile. The `/windows/authorize.cmd` and `/windows/remove.cmd` routes
return small generated attachments using only the validated production ID and
R2 account. They do not proxy CRX bytes. All routes fail closed if installation
is disabled or the relevant release artifacts are invalid or missing.

**Pre-release owner acceptance:** The repository owner has authorized enabling
the official Edge install page to verify the real installation flow before
the independent macOS CI is stabilized. Only a complete, signed release with
the pinned production identity may be exposed. This page is publicly
reachable; it is not a private preview. Do not announce public release until
native acceptance passes. Record these two non-secret
variables in the production Worker configuration via PR so that future
deployments do not overwrite dashboard-only settings. Do not substitute a test ID
or publish unsigned test artifacts. The UI browser tests use mocked release
responses and extension handshakes, not OS installation acceptance.

The unified `swordlab-website` Worker serves allowlisted
`/orna/crx/update.xml`, immutable
`/orna/crx/releases/<sha256>/Orna-<version>.crx`, and the Edge
`/orna/crx/profiles/Orna-edge.mobileconfig` path on
`assets.swordlab.dev`. Update XML is small control-plane metadata; CRX artifacts and profiles
are private R2 objects accessed by 600-second S3 presigned URLs. Stable
asset URLs return 307 with no-store after a metadata-only existence check.
The immutable object key identifies the version; signed download responses
use no-store. Public access to the bucket must remain disabled. Create a
bucket-scoped Object Read Only R2 S3 token for swordlab-downloads, configure
Worker secrets ORNA_DOWNLOADS_R2_ACCESS_KEY_ID and
ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY, and pin the public
ORNA_DOWNLOADS_R2_ACCOUNT_ID variable. Never reuse the private reading-data
credentials. No general-purpose object-signing endpoint is exposed.
There is no legacy installer or ZIP update endpoint. The CRX publisher,
profile source allowlist and actual Edge install/update acceptance
must pass for the R2 redirect transport before formal public release. Both domains deploy together with the default Wrangler configuration.
The assets hostname is routed exclusively to the public allowlist before any
static-page, account or administration handling. All requests enter the Worker
first; the asset binding serves the static files only after host dispatch.

**One-time domain migration:** transfer the existing `assets.swordlab.dev` custom
domain from `swordlab-brand-assets` to `swordlab-website` during the reviewed
production deployment. Do not delete the old Worker before confirming the
new binding and checking the existing email logo, CRX route
method guard and blocked website/account/admin paths. Keep the old Worker
for rollback until those checks pass, then remove it. Do not change public
update URLs. The CRX install endpoint fails closed until publication is complete. The
owner acceptance exception does not waive native validation before launch.

Production signing and publication are owned by Orna's
Linux release workflow. Preserve the official installation page referrer for
the CRX link; query strings are removed before navigation.

- [SwordLab administration and administrator setup](docs/admin.md)


### CRX native transport acceptance

The existing Worker also serves a fixed, non-indexed CI install page at
`/products/orna/download/ci/<128-bit-random-id>/` on swordlab.dev.
The page reads only its bounded install descriptor. The companion
`assets.swordlab.dev/orna/crx-ci/<id>/` namespace exposes only the update
XML and signed CRX/profile downloads from the same private downloads bucket.
No public mutation endpoint, arbitrary file signer, or additional Worker is
introduced. Orna CI uses disposable identities, exact fixture names and
per-run cleanup. Keep this prefix separate from production releases and
configure an R2 lifecycle expiration for orphaned CI objects.
