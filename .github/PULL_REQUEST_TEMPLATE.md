## Summary
<!-- What changed and why? Keep it concise for reviewers. -->

## Type of Change
- [ ] Feature
- [ ] Bug fix
- [ ] Security / dependency update
- [ ] CI/CD or infrastructure change
- [ ] Refactor / docs

## Automated Checks & Edge Cases
- [ ] Unit tests added or updated (`npm run test`)
- [ ] Edge-case checks considered (`npm run test:edge`): empty/null inputs, boundary numbers, malformed payloads, unicode/whitespace, error paths, timeouts
- [ ] Local pipeline passes (`npm run pipeline:local`)
- [ ] Workflow changes validated (`npm run verify:workflows`) *(if `.github/workflows/` changed)*

## Security & Environments
- [ ] No hardcoded secrets, tokens, or credentials (new env vars added to `.env.example`)
- [ ] Untrusted input is validated and safely rendered/escaped
- [ ] Dependencies and lockfile changes are minimal and reviewed
- [ ] Environment/container behavior matches CI (`Dockerfile` / `.nvmrc` if runtime changed)

## Gradual Rollout & Rollback Plan
- **Risk level:** Low / Medium / High
- **Canary watch signals:** error rate, p95 latency, healthcheck failures
- **Rollback plan:** Automatic rollback triggers if canary SLO gate fails; manual rollback command/revision verified.
- **Backward compatibility:** <!-- Are API/schema/config changes backward compatible across canary and stable versions? -->
