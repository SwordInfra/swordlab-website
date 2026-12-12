# SwordLab platform architecture

## Deployment model

SwordLab Website is a modular platform deployed as a single Cloudflare Worker. Workers Static Assets serve public pages, while a Worker entry point will handle API requests when backend modules are added. A single deployment is an operational choice, not permission for products to depend on each other's business logic.

The public domain is intended to be `swordlab.dev`. An existing Cloudflare Pages integration reports previews under the legacy project name `weblibrary-server`. The target architecture is a Worker; migration and domain binding are separate deployment tasks. No Cloudflare resources or DNS are changed by this document.

## Routes

| Route | Responsibility | Status |
| --- | --- | --- |
| `/` | Studio home and product discovery | Implemented; features Orna initially |
| `/products/orna/` | Orna landing page | Implemented |
| `/privacy/` | Existing Orna privacy policy | Implemented; retain for compatibility |
| `/products/<product>/` | Future product pages and related public information | Planned |
| `/account/` | Shared account center | Implemented (requires production bindings) |
| `/api/auth/*` | Shared authentication endpoints | Implemented (requires production bindings) |
| `/api/<product>/v1/*` | Versioned product APIs | Planned |

## Repository organization

Current:
```text
public/                 Studio pages and product pages
  assets/               Shared web assets
  products/orna/   First product landing page
  privacy/              Existing product privacy policy
scripts/                Build and browser checks
test/                   Automated tests
docs/                   Platform documentation
wrangler.jsonc          Worker deployment configuration
```

As backend services are introduced, extend the repository with:
```text
src/
  index.ts              Worker entry point and route dispatch
  shared/
    auth/               Shared account and authentication services
    database/           Database access infrastructure
    middleware/         Shared request handling and security
  products/
    orna/               Orna routes, services and data models
    <future-product>/   Independent product modules
migrations/             Version-controlled database schema changes
```

The shared auth module and migrations are implemented. Orna Cloud progress is a product module in the same Worker; see [the schema and API contract](orna-cloud.md). Remaining product modules are planned. See [shared accounts](account.md) for the implemented routes, security model and deployment prerequisites.

## Boundaries

- Shared account identity can be reused across products; product-level authorization and resource ownership must be enforced separately.
- Each product owns its API contracts and data model. Avoid cross-product dependencies and unscoped queries.
- Introduce D1 and R2 only when needed; choose bindings, schema separation, object prefixes and access controls according to product requirements.
- Product clients release independently and communicate via stable, versioned APIs.
- Keep shared infrastructure small. If scale, security or release requirements change, a product service can later move into a separate Worker without changing its public API route.

## First product: Orna

The browser extension remains a separate client repository. Its current version stores reading records locally and optionally synchronizes them through Orna Cloud. Manual local backup and import are retired; the Console Data Management page provides owner-authorized export of retained cloud reading metadata, excluding PDF and cover bytes.

Future backend work may add optional account-based synchronization for records, categories, reading progress and covers. The specific data model, sync protocol, authorization and privacy changes require their own design and PRs.
