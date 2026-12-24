# Secure CI/CD Pipeline Blueprint

A ready-to-use GitHub CI/CD pipeline for reviewing developer code changes before they merge to `main`, running automated unit and edge-case tests in consistent environments, hardening supply-chain security, and delivering releases through gradual canary rollouts with automatic rollback.

> **Note:** This repository provides the CI/CD workflows, governance configs, scripts, tests, and container setup—not a web application dashboard.

## What It Includes

| Pillar | Implementation |
| --- | --- |
| **Code Review Before Merge** | Protected `main` ruleset (`.github/branch-protection.json`), mandatory `CODEOWNERS` reviews, PR checklist, signed commits, squash-only merges |
| **Fast Feedback** | Concurrency cancellation on stale PR runs, early typecheck and workflow-policy gate, parallelized test/build jobs, PR job summary table |
| **Automated Testing & Edge Cases** | Unit tests, boundary/contract edge-case tests, secret & unsafe-pattern guards, bundle size budgets, and HTTP smoke tests (traversal, dotfiles, malformed URIs) |
| **Consistent Environments** | Pinned Node.js `22.24.0` (`.nvmrc`, `.node-version`), lockfile-enforced installs, shared composite action, devcontainer, and multi-stage non-root Docker image |
| **Pipeline Security** | Least-privilege `permissions:`, non-persisted checkout credentials, env-bound inputs (no shell expression interpolation), Gitleaks, dependency audit, `actionlint`, CodeQL, Trivy, CycloneDX SBOM, and keyless SLSA provenance |
| **Gradual Rollouts & Rollback** | Build-once immutable digest promotion through `staging -> 5% -> 25% -> 50% -> 100%`, automated SLO gating (error rate, p95/p99 latency, saturation, min sample size), and automatic rollback |

## How It Works

```text
Feature Branch ──► Pull Request
                       │
                       ▼
           Fast Feedback (typecheck + workflow policy)
                       │
     ┌─────────────────┼─────────────────┬─────────────────┐
     ▼                 ▼                 ▼                 ▼
 Unit Tests     Edge-Case Tests    Static Guards    Build & Smoke
     └─────────────────┼─────────────────┴─────────────────┘
                       ▼
      Security Scan (Gitleaks, Audit, Trivy, SBOM) + CodeQL
                       │
                       ▼  (2 approvals + CODEOWNERS + signed commits)
               Squash Merge to main
                       │
                       ▼
          Build Once, Scan & Attest (immutable digest)
                       │
                       ▼
  Staging (100%) ──► 5% ──► 25% ──► 50% ──► Production (100%)
                      │      │       │             │
                      └──────┴───────┴─────────────┘
                       SLO breach ──► Auto-Rollback
```

## Quick Start

Run the full local CI pipeline before opening a pull request:

```bash
npm run pipeline:local
```

Run the same checks inside the exact CI container environment:

```bash
docker compose --profile ci run --rm ci
```

### Common Commands

```bash
npm run lint                                      # TypeScript typecheck
npm run verify:workflows                          # Workflow security, DAG & ruleset check
npm run test                                      # Unit tests (tests/unit/)
npm run test:edge                                 # Edge-case & contract tests (tests/edge-cases/)
npm run verify:guards                             # Secrets, unsafe patterns, lockfile & .env.example
npm run verify:guards -- --check-dist             # Also enforce dist/ bundle budgets & leak checks
npm run verify:smoke                              # HTTP smoke & adversarial-path checks on dist/
npm run rollout:check -- --validate-config        # Validate gradual rollout config & SLO policy
node scripts/validate-workflows.mjs --strict-sha  # Fail if any Action tag is not SHA-pinned
```

## Repository Structure

```text
.
├── .devcontainer/devcontainer.json    # Consistent developer container (Node 22)
├── .github/
│   ├── actions/setup-env/action.yml   # Shared Node + frozen-lockfile install action
│   ├── workflows/
│   │   ├── ci.yml                     # Fast-feedback PR CI pipeline
│   │   ├── security.yml               # Gitleaks, dependency audit, actionlint, Trivy, SBOM
│   │   ├── codeql.yml                 # CodeQL SAST (JS/TS and Actions)
│   │   ├── cd.yml                     # Build-once gradual rollout & auto-rollback
│   │   └── nightly.yml                # Nightly regression & Docker build check
│   ├── branch-protection.json         # Ruleset template protecting main
│   ├── CODEOWNERS                     # Required reviewers by path
│   ├── dependabot.yml                 # Grouped weekly updates with cooldowns
│   └── PULL_REQUEST_TEMPLATE.md       # Review, edge-case, security & rollout checklist
├── deploy/
│   ├── kubernetes/rollout.yaml        # Argo Rollouts canary + Prometheus AnalysisTemplate
│   ├── nginx.conf                     # Hardened non-root nginx config with /healthz
│   └── rollout-config.json            # Declarative stages, bake windows & SLO thresholds
├── scripts/
│   ├── pipeline-guards.ts             # Reusable validation, security & SLO gate logic
│   ├── rollout-gate.mjs               # CLI evaluator for canary promotion / hold / rollback
│   ├── run-local-ci.mjs               # Local fail-fast pipeline runner
│   ├── smoke-test.mjs                 # Ephemeral HTTP smoke & edge-case test runner
│   ├── validate-workflows.mjs         # Workflow security, DAG & ruleset validator
│   └── verify-edge-cases.mjs          # Repo hygiene, secret & bundle budget scanner
├── tests/
│   ├── unit/pipeline-guards.test.ts
│   └── edge-cases/boundary-checks.test.ts
├── Dockerfile                         # Multi-stage hardened non-root container build
├── docker-compose.yml                 # Local runtime parity & CI runner profiles
├── .gitleaks.toml                     # Secret scanning rules & allowlist
├── .nvmrc / .node-version             # Exact Node.js LTS pin (22.24.0)
├── PIPELINE.md                        # Detailed pipeline architecture & GitHub setup
├── CONTRIBUTING.md                    # Developer PR & review workflow guide
├── SECURITY.md                        # Pipeline security posture & disclosure policy
└── ROLLOUT.md                         # Gradual rollout & emergency rollback guide
```

## Setup After Pushing to GitHub

1. Replace the placeholder `@org/*` teams in `.github/CODEOWNERS` with your real GitHub teams or usernames.
2. Import `.github/branch-protection.json` under **Settings → Rules → Rulesets** (or via CLI: `gh api repos/OWNER/REPO/rulesets --input .github/branch-protection.json`).
3. Create three GitHub Environments under **Settings → Environments**:
   - `staging`
   - `production-canary` (add required reviewers to approve the 5% shift)
   - `production` (restrict deployment branch to `main`)
4. Set repository variables (`LAST_GOOD_IMAGE_DIGEST`, `STAGING_URL`, `PRODUCTION_URL`) and replace the placeholder deploy comments in `.github/workflows/cd.yml` with your platform's OIDC-authenticated deploy command.
5. Pin third-party GitHub Action tags to full 40-character commit SHAs and enforce with `node scripts/validate-workflows.mjs --strict-sha`.

## Documentation

- [Pipeline Architecture & Setup](PIPELINE.md)
- [Contributing & Code Review Guide](CONTRIBUTING.md)
- [Security Policy & Pipeline Hardening](SECURITY.md)
- [Gradual Rollouts & Rollback Guide](ROLLOUT.md)
