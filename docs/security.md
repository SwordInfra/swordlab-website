# Security development and release checklist

Report vulnerabilities privately as described in [SECURITY.md](../SECURITY.md).

## Pull requests and dependencies

- Use pull requests for changes to `main`; all applicable CI checks must pass before merging.
- Pin third-party GitHub Actions to full commit SHAs and review updates. Keep default workflow permissions read-only, disable checkout credential persistence, and never execute untrusted code in privileged workflows.
- Do not supply production credentials, service bindings or deployment permissions to untrusted pull-request jobs. Use synthetic fixtures in tests, screenshots and uploaded artifacts; use short artifact retention.
- Run `npm ci`, `npm audit --audit-level=moderate --registry=https://registry.npmjs.org`, `npm run check`, and `npm test`. Review dependency updates and remove temporary overrides when upstream dependencies include the patched version.

## Deployment review

- Verify that only trusted, reviewed commits can deploy production. Isolate or disable previews from untrusted branches and forks; never share production secrets, data bindings or deployment credentials with them.
- Verify server-side authentication and authorization for every protected route, cross-account isolation, origin/CSRF enforcement, signed URL scope and expiration, and admin access enforcement on every reachable hostname.
- Review branch protection, required checks, external workflow approval, secret scanning and push protection. Do not bypass required checks or force-push `main`.
- Scan the complete reachable Git history and review published collaboration records and build artifacts for sensitive material. Keep findings private and redacted; revoke or rotate exposed credentials promptly. A clean scan does not prove absence of secrets.
- Public repository history and forks may persist indefinitely. Do not commit confidential material, production credentials, user data or unreleased confidential plans.

### Cloudflare Worker previews

The production Worker explicitly disables `workers.dev` and version/preview URLs and has only the approved custom domains. Keep the `previews` block empty unless isolated non-production resources have been provisioned and reviewed. The deployment-security tests enforce this repository baseline; they do not validate account-side overrides.

In Workers & Pages → swordlab-website → Settings → Builds, verify that the production branch is `main`, and disable automatic builds from non-production branches unless the build credentials and all resource bindings are demonstrably isolated from production. Audit existing previews and the preview base configuration separately, including build-time variables, deployment permissions, D1, R2, secrets, service bindings and custom preview domains. Do not use production data or tokens in untrusted builds. Cloudflare Access on the website does not replace build isolation. Recheck the live Worker subdomain settings after deployment.

See [Cloudflare build branches](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/) and [Preview configuration](https://developers.cloudflare.com/workers/previews/configuration/).

### API authorization regression checks

Run the API security, auth flow, device session, library, progress and PDF storage tests when changing protected routes. Keep routing and static asset path handling consistent; reject ambiguous protected-route aliases, require an authenticated principal before touching private resources, and derive ownership from the verified session rather than request input. Verify cross-account writes, signed upload operations and read tickets, explicit device revocation, password-change revocation and alternate-origin rejection.

Direct R2 read URLs intentionally use temporary bearer capabilities rather than proxying PDF reads through the Worker. They are not individually revocable after issuance; avoid logging or sharing them and review expiry and bucket-scoped signing credentials independently of application session authorization. See [PDF storage security and deployment](orna-pdf-storage.md).

### Public CI evidence

Public Actions logs and uploaded artifacts are treated as publication, not private storage. Generate evidence only from synthetic accounts and local or mocked resources. Upload explicit screenshot and diagnostic file patterns rather than whole directories; exclude hidden files and keep artifact retention at seven days. Maintain seven-day repository log and artifact retention in Settings → Actions → General. Changes to the default retention do not shorten previously uploaded artifacts automatically; review and remove obsolete evidence separately when appropriate. Do not upload raw browser profiles, credentials, environment dumps, database exports or live account data.
