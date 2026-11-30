# Repository workflow

- Never push directly to main (including initial setup, small fixes, documentation, and CI changes).
- Start each change on a dedicated branch; use an isolated worktree for concurrent work.
- Open a GitHub pull request targeting main for every change.
- Run relevant tests and checks before requesting review.
- Do not merge a PR until all required CI checks are successful.
- Do not bypass branch protection, force-push main, or merge failing checks.
- Report PR links and verification status to the user.

## CI runner selection

- Prefer Linux runners for CI. Run platform-independent checks, unit tests, browser tests, linting, and builds on Linux by default.
- Avoid macOS-hosted runners whenever an equivalent Linux workflow is possible. Use macOS only when native macOS-specific validation, installer packaging, signing, notarization, or a release genuinely requires it.
- Scope necessary macOS jobs to relevant changes, explicit dispatches, or releases where practical. Do not run macOS jobs on every push or pull request by default, and do not skip required platform-specific validation solely to reduce cost.
- Explain any new or expanded macOS CI usage in the pull request, including why Linux is insufficient.
