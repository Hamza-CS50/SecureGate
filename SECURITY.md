# Security Policy

## Reporting a Vulnerability

Do **not** open a public GitHub issue for security vulnerabilities. Report them privately through GitHub's **Security → Report a vulnerability** advisory flow (or contact the repository security team directly) with:

- A brief description and impact summary
- Steps or a minimal payload to reproduce
- Any affected workflow, script, or container image digest

## Pipeline Security Controls

| Area | Control |
| --- | --- |
| **Workflow Permissions** | Top-level `permissions: contents: read` on every workflow; write permissions granted only to the specific job that needs them. |
| **Injection Prevention** | Untrusted `${{ github.event.* }}` and `${{ inputs.* }}` values are passed via `env:` instead of inline `run:` interpolation; `pull_request_target` with PR head checkout is forbidden. |
| **Credential Hygiene** | `actions/checkout` always uses `persist-credentials: false`; Gitleaks scans full history using `.gitleaks.toml`; local `.env` files are excluded from Git and Docker contexts. |
| **Supply Chain** | Frozen lockfile installs with `--ignore-scripts`; Dependabot grouped updates with cooldown periods; Trivy container scanning (`CRITICAL,HIGH`); CycloneDX SBOM generation; keyless OIDC SLSA build provenance attestation. |
| **Static Analysis** | CodeQL (`security-extended`) runs for both JavaScript/TypeScript and GitHub Actions; `actionlint` and `scripts/validate-workflows.mjs` validate workflow policy and DAG integrity. |
| **Runtime Hardening** | Multi-stage non-root Docker runtime (`USER nginx`), read-only root filesystem, `cap_drop: [ALL]`, `no-new-privileges:true`, strict CSP and security headers, and dotfile blocking. |
| **Immutable Promotion** | Images are built once, scanned, attested, and promoted by immutable SHA256 digest across staging, canary stages, and production. |

## Supply-Chain Action Pinning

Workflows currently use major/release version tags so they are easy to read and adopt. Before locking down production repositories, pin every third-party Action in `.github/workflows/` to a full 40-character commit SHA and run:

```bash
node scripts/validate-workflows.mjs --strict-sha
```

Keep pinned SHAs updated via `.github/dependabot.yml`.
