# Gradual Rollout & Rollback Guide

Production releases follow a **build-once, promote-everywhere** model defined in `deploy/rollout-config.json` and executed by `.github/workflows/cd.yml` (with an optional Kubernetes manifest in `deploy/kubernetes/rollout.yaml`).

## Rollout Progression

| Stage | Traffic | Bake Window | Approval | Auto-Rollback |
| --- | --- | --- | --- | --- |
| `staging` | 100% | 0s | No | No (blocks promotion on smoke failure) |
| `canary-5` | 5% | 300s (5m) | Yes (`production-canary`) | Yes |
| `canary-25` | 25% | 600s (10m) | No | Yes |
| `canary-50` | 50% | 600s (10m) | No | Yes |
| `production-100` | 100% | 300s (5m) | No | Yes |

## SLO Gate Thresholds

Each canary stage is evaluated by `scripts/rollout-gate.mjs` against the thresholds in `deploy/rollout-config.json`:

- **Max error rate:** `1.0%` (`0.01`)
- **Max p95 latency:** `450ms`
- **Max p99 latency:** `900ms`
- **Max saturation:** `85%` (`0.85`)
- **Minimum sample size:** `100` requests

### Gate Decisions

| Action | Trigger | Exit Code |
| --- | --- | --- |
| `promote` | Sample size meets minimum and all metrics are within SLO thresholds | `0` |
| `hold` | Valid metrics, but sample size is below `minSampleSize` (zero or low traffic) | `1` |
| `rollback` | Any SLO breach, negative value, `NaN`/`Infinity`, out-of-range rate, or `p99 < p95` | `1` |

When any canary or production stage fails, the `auto-rollback` job in `.github/workflows/cd.yml` triggers automatically and restores `LAST_GOOD_IMAGE_DIGEST`.

## Testing the Rollout Gate Locally

```bash
# Validate deploy/rollout-config.json invariants
npm run rollout:check -- --validate-config

# Healthy sample -> promote (exit 0)
node scripts/rollout-gate.mjs --stage canary-5 --simulate-healthy

# Error-rate breach -> rollback (exit 1)
printf '{"sampleSize":500,"errorRate":0.05,"p95LatencyMs":200,"p99LatencyMs":350,"saturation":0.4}' \
  | node scripts/rollout-gate.mjs --stage canary-5 --stdin

# Insufficient traffic -> hold (exit 1)
printf '{"sampleSize":10,"errorRate":0,"p95LatencyMs":50,"p99LatencyMs":80,"saturation":0.1}' \
  | node scripts/rollout-gate.mjs --stage canary-5 --stdin
```

## Manual Rollback

Trigger `.github/workflows/cd.yml` via **Actions → CD Gradual Rollout → Run workflow**:

1. Set `rollback_digest` to the previous known-good immutable image digest (`sha256:...`).
2. Leave `dry_run` set to `true` to validate the path, or `false` to execute live traffic restoration.

For Kubernetes teams using Argo Rollouts (`deploy/kubernetes/rollout.yaml`):

```bash
kubectl argo rollouts abort app-rollout
kubectl argo rollouts undo app-rollout
```
