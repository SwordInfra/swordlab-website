# SwordLab / WebLibrary Server

The public website for SwordLab, intended for **swordlab.dev**, and the future home of WebLibrary backend services. The first version is a dependency-free static site for Cloudflare Workers Static Assets.

## Site structure

- `/` — SwordLab home; features WebLibrary while it is the only product.
- `/products/weblibrary/` — permanent product landing route.
- `/privacy/` — bilingual WebLibrary privacy policy from the browser extension (main, ab65601).
- `/assets/` — shared styling, navigation and brand assets.

The WebLibrary product page and home share a single initial layout. Run `npm run build` after editing the home page to refresh the product page. When SwordLab gains more products, the home can become a studio overview while retaining the product URL. Extend the Products menu at that time.

## Development

Node.js 22+ and Python 3:

```sh
npm test
npm run preview
```

Open http://localhost:8080. For Cloudflare preview, run `npx wrangler dev`; deployment uses `npx wrangler deploy` after the Cloudflare account is configured. Bind `swordlab.dev` as a Worker custom domain in Cloudflare after DNS/account ownership is verified. No deployment, DNS changes, authentication, sync API or storage is included in this initial milestone.

The browser extension remains local-first; store links are intentionally not shown until actual store listing URLs are available. Keep the privacy page in sync with the extension's shipped policy whenever data handling changes.

GitHub Actions also runs the landing page in Chromium at desktop and mobile viewport widths. Desktop/mobile screenshots and the Products dropdown preview are attached to the CI run as the `swordlab-page-preview` artifact.
