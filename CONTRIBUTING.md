# Contributing Guide

All changes enter `main` through a reviewed pull request backed by automated CI, edge-case, and security checks. Direct pushes to `main` are blocked.

## Workflow

1. **Create a branch** from the latest `main`:
   ```bash
   git checkout -b feat/short-description
   ```
   Use clear prefixes: `feat/`, `fix/`, `security/`, `ci/`, `refactor/`, or `docs/`.

2. **Use a consistent environment**:
   - Node.js version is pinned in `.nvmrc` and `.node-version` (`22.24.0`).
   - Use the committed lockfile (`bun.lock`, `package-lock.json`, or `pnpm-lock.yaml`) without leaving multiple lockfiles behind.
   - Optionally open the repo in the included `.devcontainer/devcontainer.json`.

3. **Write tests and cover edge cases**:
   - Add happy-path unit tests under `tests/unit/`.
   - Add boundary, malformed-input, concurrency, error-path, and contract checks under `tests/edge-cases/`.
   - Keep pure logic decoupled from I/O so it can run quickly in `npm run test` and `npm run test:edge`.

4. **Run the full local pipeline before pushing**:
   ```bash
   npm run pipeline:local
   ```
   Or inside Docker for exact CI parity:
   ```bash
   docker compose --profile ci run --rm ci
   ```

5. **Open a pull request**:
   - Fill out every section of `.github/PULL_REQUEST_TEMPLATE.md` (tests, edge cases, security, rollout & rollback plan).
   - Confirm commits are signed.
   - Ensure all required status checks pass (see `.github/branch-protection.json`).

6. **Review and merge**:
   - Every PR requires **2 approving reviews**, including approval from the relevant `CODEOWNERS` teams.
   - All review conversations must be resolved before merging.
   - Pushing new commits dismisses stale approvals to keep reviews accurate.
   - Merges use **squash merge** with linear history on `main`.

## Modifying CI/CD Workflows

Changes to `.github/`, `Dockerfile`, `deploy/`, or policy scripts require Platform and Security team review via `CODEOWNERS`. Always run:

```bash
npm run verify:workflows
npm run rollout:check -- --validate-config
```

Keep workflows least-privilege, include `timeout-minutes` on every job, set `persist-credentials: false` on `actions/checkout`, and pass untrusted expressions through `env:` variables rather than interpolating them directly inside `run:` shell commands.
