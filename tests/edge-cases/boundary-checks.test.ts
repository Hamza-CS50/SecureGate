import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  safeResolvePath,
  sanitizeRedirectUrl,
  hasPrototypePollutionKey,
  evaluateCanaryMetrics,
  validateRolloutConfig,
  checkWorkflowTextPolicy,
  type SloThresholds,
  type RolloutConfig,
} from '../../scripts/pipeline-guards';

const THRESHOLDS: SloThresholds = {
  maxErrorRate: 0.01,
  maxP95LatencyMs: 450,
  maxP99LatencyMs: 900,
  maxSaturation: 0.85,
  minSampleSize: 100,
};

test('edge case: safeResolvePath blocks traversal, encoded traversal, null bytes, and malformed URIs', () => {
  assert.throws(() => safeResolvePath('/srv/dist', '../../etc/passwd'));
  assert.throws(() => safeResolvePath('/srv/dist', '%2e%2e/%2e%2e/etc/passwd'));
  assert.throws(() => safeResolvePath('/srv/dist', 'index.html\0.png'));
  assert.throws(() => safeResolvePath('/srv/dist', '/%00secret'));
  assert.throws(() => safeResolvePath('/srv/dist', '/%E0%A4%A'));
  assert.throws(() => safeResolvePath('/srv/dist', ''));
});

test('edge case: sanitizeRedirectUrl blocks dangerous schemes, open redirects, and header injection', () => {
  const allowed = ['https://app.example.com'];
  assert.equal(sanitizeRedirectUrl('javascript:alert(1)', allowed), null);
  assert.equal(sanitizeRedirectUrl('data:text/html,<script>alert(1)</script>', allowed), null);
  assert.equal(sanitizeRedirectUrl('//evil.example/phish', allowed), null);
  assert.equal(sanitizeRedirectUrl('https://evil.example/login', allowed), null);
  assert.equal(sanitizeRedirectUrl('/ok\r\nSet-Cookie: evil=1', allowed), null);
  assert.equal(sanitizeRedirectUrl('/\\evil.example', allowed), null);
  assert.equal(sanitizeRedirectUrl('   ', allowed), null);
});

test('edge case: hasPrototypePollutionKey detects nested dangerous keys and handles circular objects', () => {
  const polluted = JSON.parse('{"payload":{"__proto__":{"isAdmin":true}}}');
  assert.equal(hasPrototypePollutionKey(polluted), true);
  assert.equal(hasPrototypePollutionKey([{ constructor: {} }]), true);

  const circular: Record<string, unknown> = { label: 'safe' };
  circular.self = circular;
  assert.equal(hasPrototypePollutionKey(circular), false);
});

test('edge case: evaluateCanaryMetrics holds on zero or insufficient traffic', () => {
  const zeroTraffic = evaluateCanaryMetrics(
    { sampleSize: 0, errorRate: 0, p95LatencyMs: 0, p99LatencyMs: 0, saturation: 0 },
    THRESHOLDS,
  );
  assert.equal(zeroTraffic.pass, false);
  assert.equal(zeroTraffic.action, 'hold');

  const boundaryBelow = evaluateCanaryMetrics(
    { sampleSize: 99, errorRate: 0, p95LatencyMs: 50, p99LatencyMs: 90, saturation: 0.1 },
    THRESHOLDS,
  );
  assert.equal(boundaryBelow.action, 'hold');
});

test('edge case: evaluateCanaryMetrics promotes at exact boundary and rolls back just above it', () => {
  const exactBoundary = evaluateCanaryMetrics(
    {
      sampleSize: 100,
      errorRate: 0.01,
      p95LatencyMs: 450,
      p99LatencyMs: 900,
      saturation: 0.85,
    },
    THRESHOLDS,
  );
  assert.equal(exactBoundary.pass, true);
  assert.equal(exactBoundary.action, 'promote');

  const errorBreach = evaluateCanaryMetrics(
    {
      sampleSize: 100,
      errorRate: 0.0101,
      p95LatencyMs: 200,
      p99LatencyMs: 300,
      saturation: 0.2,
    },
    THRESHOLDS,
  );
  assert.equal(errorBreach.pass, false);
  assert.equal(errorBreach.action, 'rollback');
});

test('edge case: evaluateCanaryMetrics rolls back on NaN, Infinity, negative, out-of-range, or inverted latencies', () => {
  const cases = [
    { sampleSize: Number.NaN, errorRate: 0, p95LatencyMs: 100, p99LatencyMs: 200, saturation: 0.2 },
    { sampleSize: 200, errorRate: Number.POSITIVE_INFINITY, p95LatencyMs: 100, p99LatencyMs: 200, saturation: 0.2 },
    { sampleSize: 200, errorRate: -0.01, p95LatencyMs: 100, p99LatencyMs: 200, saturation: 0.2 },
    { sampleSize: 200, errorRate: 1.5, p95LatencyMs: 100, p99LatencyMs: 200, saturation: 0.2 },
    { sampleSize: 200, errorRate: 0.001, p95LatencyMs: 400, p99LatencyMs: 200, saturation: 0.2 },
    { sampleSize: 200, errorRate: 0.001, p95LatencyMs: 200, p99LatencyMs: 300, saturation: 1.2 },
  ];

  for (const metrics of cases) {
    const decision = evaluateCanaryMetrics(metrics, THRESHOLDS);
    assert.equal(decision.pass, false);
    assert.equal(decision.action, 'rollback');
  }
});

test('edge case: validateRolloutConfig rejects non-monotonic traffic, duplicates, and incomplete rollouts', () => {
  const badConfig: RolloutConfig = {
    service: 'api',
    sloThresholds: { ...THRESHOLDS, maxP99LatencyMs: 100 },
    stages: [
      {
        name: 'canary-50',
        trafficPercent: 50,
        bakeSeconds: 60,
        requiresApproval: false,
        runSmokeTests: true,
        autoRollbackOnFailure: true,
      },
      {
        name: 'canary-50',
        trafficPercent: 25,
        bakeSeconds: -5,
        requiresApproval: false,
        runSmokeTests: true,
        autoRollbackOnFailure: true,
      },
    ],
  };

  const errors = validateRolloutConfig(badConfig);
  assert.ok(errors.some((e) => e.includes('maxP99LatencyMs')));
  assert.ok(errors.some((e) => e.includes('Duplicate stage name')));
  assert.ok(errors.some((e) => e.includes('strictly increase')));
  assert.ok(errors.some((e) => e.includes('bakeSeconds')));
  assert.ok(errors.some((e) => e.includes('must reach 100%')));
});

test('edge case: checkWorkflowTextPolicy catches pwn-request, shell injection, missing permissions/timeouts, and cycles', () => {
  const vulnerable = `
name: Unsafe
on:
  pull_request_target:
jobs:
  a:
    needs: [b]
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - run: echo "\${{ github.event.pull_request.title }}"
  b:
    needs: [a]
    steps:
      - run: echo "loop"
`;

  const issues = checkWorkflowTextPolicy('unsafe.yml', vulnerable);
  const rules = new Set(issues.map((i) => i.rule));
  assert.ok(rules.has('least-privilege-permissions'));
  assert.ok(rules.has('no-pwn-request'));
  assert.ok(rules.has('no-shell-expression-injection'));
  assert.ok(rules.has('job-timeout'));
  assert.ok(rules.has('acyclic-dag'));
  assert.ok(rules.has('checkout-no-persist-credentials'));
});

test('contract check: real deploy/rollout-config.json satisfies all rollout invariants', () => {
  const configPath = path.resolve(process.cwd(), 'deploy/rollout-config.json');
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as RolloutConfig;
  assert.deepEqual(validateRolloutConfig(raw), []);
  assert.equal(raw.stages[raw.stages.length - 1].trafficPercent, 100);
});
