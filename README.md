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

## Products

| Product | Client | Product page | Backend |
| --- | --- | --- | --- |
| Orna | [Browser extension](https://github.com/SwordInfra/Orna) | `/products/orna/` | Shared account API |

Orna is the first product on the platform, not the platform itself. Its slogan is **A simple yet powerful browser-native reader.** Its name is inspired by the legendary sword Orna in [The Second Battle of Mag Tuired](https://celt.ucc.ie/published/T300010.html), a symbol of remembering past experiences. The landing hero presents the name and its reading-memory philosophy before the feature sections. Its landing page highlights native browser reading, privacy by design and cross-device continuity with optional Orna Cloud; third-party synchronization is identified as planned. While it is the only product, the home page features it; additional products can be introduced without changing existing product URLs.

## Architecture

One Cloudflare Workers deployment serves static assets and, as product services are introduced, backend API requests. Shared infrastructure is reusable across products, while product-specific code and data remain logically isolated.

See [platform architecture](docs/architecture.md) for the intended module boundaries, routes and deployment model.

The current implementation contains the public website, product navigation, Orna landing page and its bilingual privacy policy. Shared account authentication is implemented with Better Auth and a dedicated D1 schema. Production account bindings are declared in Wrangler; independent Worker secrets must be configured before account services are available. Orna Cloud record and progress sync and optional online PDF storage are available. See [shared account setup](docs/account.md).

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

## Orna macOS downloads

The private R2 bucket `swordlab-downloads` contains independent installer and extension releases. The normal release pipeline signs and notarizes installers; the initial 0.0.1 installer was published manually before notarization. The public GET/HEAD route `/api/products/orna/download/macos` streams the fixed `orna/macos/latest.dmg` object without requiring an account. The SwordLab home hero links directly to the Orna download page; only Orna product pages have a Download navigation item. The dedicated /products/orna/download/ page displays the current extension version from the uncached public GET endpoint /api/products/orna/download/version (R2 signed extension feed pointer metadata, never the native DMG filename) and enables the installer download only when the route confirms availability. Release publishing is managed by the Orna repository; do not put unsigned test builds in this bucket.

The separate public brand-assets Worker serves the signed native update feed at `https://assets.swordlab.dev/orna/macos/update.json` and strictly matched immutable DMGs under `/orna/macos/releases/`, as well as the independent signed extension feed at `/orna/extension/update.json` and immutable extension ZIPs under `/orna/extension/releases/`. It never exposes the rest of the private R2 bucket or the account API. Deploy changes to this Worker with `node scripts/build-brand-assets.mjs && npx wrangler deploy --config wrangler.brand-assets.jsonc` after CI succeeds. The native app verifies the feed signature and artifact hash independently of Cloudflare Access.

- [SwordLab administration and administrator setup](docs/admin.md)

Windows installers use independent `orna/windows/update.json` and immutable `orna/windows/releases/<sha256>/Orna-Installer-<version>.exe` assets, with the website download route reading the private `orna/windows/latest.exe` pointer. The Windows and macOS download cards both display the shared extension release version; each checks its installer availability independently.

Website downloads always use platform-qualified native installer filenames (`Orna-Installer-macOS-<native-version>.dmg`, `Orna-Installer-Windows-<native-version>.exe`), including older R2 objects with legacy filename metadata. Signed updater paths remain stable; the download button still shows the shared extension version.

### Orna macOS web installation

The Install page at `/products/orna/download/` detects macOS Edge and offers browser-only installation for signed extension releases 0.0.55 or later. The same-origin public endpoints `/api/products/orna/install/update.json` and `/api/products/orna/install/releases/<sha256>/Orna-Extension-<version>.zip` serve the existing R2 release objects, without a second signing or publishing pipeline. The page verifies the pinned Ed25519 signature, archive size and SHA-256, extension identity and safe ZIP paths before writing to a user-selected empty folder via File System Access API. The user loads the same folder in Edge; the page confirms the expected running version via the restricted browser-native verification protocol. There is no native installer fallback on this path. If preparation fails, use a new empty folder rather than overwriting existing files. Browser-native upgrades are not implemented in this phase.

Chrome on macOS retains its installer-backed setup path and Windows is unchanged until the subsequent phases of [Orna #157](https://github.com/SwordInfra/Orna/issues/157).

The staged CRX3 distribution (#164 in Orna) exposes only the allowlisted
`/orna/crx/update.xml`, immutable
`/orna/crx/releases/<sha256>/Orna-<version>.crx`, and the two browser-specific
`/orna/crx/profiles/Orna-{edge,chrome}.mobileconfig` paths on
`assets.swordlab.dev`. XML and profiles use no-store; content-addressed CRX
artifacts are immutable. Production signing and publication are owned by
Orna's Linux release workflow; the installation UI is tracked separately in #67.
