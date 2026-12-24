# CI/CD Pipeline Blueprint

Production-ready CI/CD pipeline for pull-request review before merging to `main`, built around five pillars: **fast feedback**, **automated testing & edge-case checks**, **consistent environments**, **pipeline security**, and **gradual rollouts with automatic rollback**.

## Flow

```text
Developer Branch
  │
  ▼  (Open / Update PR)
Fast Feedback (~seconds, cancels stale runs)
  ├─ TypeScript typecheck (npm run lint)
  └─ Workflow security & DAG policy (npm run verify:workflows)
  │
  ├──► Unit Tests (npm run test)
  ├──► Edge-Case & Contract Checks (npm run test:edge)
  ├──► Static Guards & Secret Hygiene (npm run verify:guards)
  ├──► Build & HTTP Smoke Test (npm run build + verify:smoke)
  ├──► Security Scan (Gitleaks + dependency audit + actionlint + Trivy + SBOM)
  └──► CodeQL SAST (javascript-typescript + actions)
  │
  ▼  (2 approvals + CODEOWNERS + signed commits + all checks green)
Squash Merge to main
  │
  ▼
Build Once, Scan & Attest (immutable image digest + SBOM + SLSA provenance)
  │
  ▼
Staging (100%) ──► Canary 5% ──► Canary 25% ──► Canary 50% ──► Production (100%)
                      │             │              │              │
                      └─────────────┴──────────────┴──────────────┘
                         SLO gate fails -> Automatic Rollback
```

## Run Locally Before Opening a PR

```bash
npm run pipeline:local
```

Individual commands:

| Command | Purpose |
| --- | --- |
| `npm run lint` | Fast TypeScript typecheck |
| `npm run verify:workflows` | Validates workflow security, timeouts, DAG cycles, JSON configs, and required status checks |
| `npm run test` | Unit tests (`tests/unit/*.test.ts`) |
| `npm run test:edge` | Edge-case & contract tests (`tests/edge-cases/*.test.ts`) |
| `npm run verify:guards` | Secret hygiene, unsafe patterns, lockfile, `.env.example`, and bundle budgets (`--check-dist`) |
| `npm run verify:smoke` | Spins up built `dist/` and checks `/`, `/healthz`, security headers, path traversal, dotfiles, and malformed URIs |
| `npm run rollout:check -- --validate-config` | Verifies gradual rollout stages and SLO thresholds |

Run inside the exact CI container environment:

```bash
docker compose --profile ci run --rm ci
```

## Key Files

- `.github/workflows/ci.yml` — Fast-feedback PR CI pipeline with parallel stages and job summary
- `.github/workflows/security.yml` — Gitleaks secret scanning, lockfile-aware dependency audit, `actionlint`, Trivy container scan, and CycloneDX SBOM
- `.github/workflows/codeql.yml` — CodeQL static analysis for JS/TS and GitHub Actions
- `.github/workflows/cd.yml` — Build-once gradual rollout (`staging -> 5% -> 25% -> 50% -> 100%`) with SLO gating, SLSA provenance attestation, and automatic rollback
- `.github/workflows/nightly.yml` — Nightly regression and container reproducibility check
- `.github/actions/setup-env/action.yml` — Shared composite action pinning Node 22 and frozen lockfile installs
- `.github/CODEOWNERS` — Mandatory reviewers for code, pipelines, security, and deployments
- `.github/PULL_REQUEST_TEMPLATE.md` — PR checklist for tests, edge cases, security, and rollout/rollback
- `.github/branch-protection.json` — Repository ruleset blocking merges until reviews, signatures, and required CI checks pass
- `.github/dependabot.yml` — Grouped weekly updates with cooldowns for dependencies, actions, and Docker base images
- `.gitleaks.toml` — Secret scanning policy and placeholder allowlist
- `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf`, `.devcontainer/devcontainer.json`, `.nvmrc`, `.node-version` — Consistent, hardened, non-root environments
- `deploy/rollout-config.json` & `deploy/kubernetes/rollout.yaml` — Declarative rollout policy and Argo Rollouts canary manifest with Prometheus SLO analysis
- `scripts/` & `tests/` — Reusable guard logic, workflow validator, smoke tests, rollout gate evaluator, and local CI runner

## GitHub Repository Setup Checklist

1. Replace `@org/*` teams in `.github/CODEOWNERS` with your real GitHub teams or usernames.
2. Import `.github/branch-protection.json` under **Settings → Rules → Rulesets** (or apply with `gh api repos/OWNER/REPO/rulesets --input .github/branch-protection.json`).
3. Create GitHub Environments under **Settings → Environments**:
   - `staging`
   - `production-canary` (add required reviewers for approval before 5% traffic shift)
   - `production` (restrict deployment branch to `main`)
4. Configure repository variables (`LAST_GOOD_IMAGE_DIGEST`, `STAGING_URL`, `PRODUCTION_URL`) and hook the deploy lines in `.github/workflows/cd.yml` to your target cluster or cloud platform using OIDC keyless auth.
5. Run `node scripts/validate-workflows.mjs --strict-sha` when you are ready to pin every third-party GitHub Action tag to a 40-character commit SHA.
