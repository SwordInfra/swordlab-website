# Repository workflow

- Never push directly to main (including initial setup, small fixes, documentation, and CI changes).
- Start each change on a dedicated branch; use an isolated worktree for concurrent work.
- Open a GitHub pull request targeting main for every change.
- Run relevant tests and checks before requesting review.
- Do not merge a PR until all required CI checks are successful.
- Do not bypass branch protection, force-push main, or merge failing checks.
- Report PR links and verification status to the user.
