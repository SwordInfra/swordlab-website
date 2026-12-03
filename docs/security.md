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
