import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEnvConfig,
  safeResolvePath,
  sanitizeRedirectUrl,
  hasPrototypePollutionKey,
  evaluateCanaryMetrics,
  validateRolloutConfig,
  checkWorkflowTextPolicy,
  type SloThresholds,
  type RolloutConfig,
} from '../../scripts/pipeline-guards';

const DEFAULT_THRESHOLDS: SloThresholds = {
  maxErrorRate: 0.01,
  maxP95LatencyMs: 450,
  maxP99LatencyMs: 900,
  maxSaturation: 0.85,
  minSampleSize: 100,
};

test('validateEnvConfig accepts complete real values', () => {
  const result = validateEnvConfig(
    { APP_URL: 'https://example.com', PORT: '8080' },
    ['APP_URL', 'PORT'],
  );
  assert.equal(result.valid, true);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.empty, []);
  assert.deepEqual(result.placeholders, []);
});

test('validateEnvConfig flags missing, empty, and placeholder values', () => {
  const result = validateEnvConfig(
    { EMPTY_KEY: '   ', PLACEHOLDER_KEY: 'MY_GEMINI_API_KEY' },
    ['MISSING_KEY', 'EMPTY_KEY', 'PLACEHOLDER_KEY'],
  );
  assert.equal(result.valid, false);
  assert.deepEqual(result.missing, ['MISSING_KEY']);
  assert.deepEqual(result.empty, ['EMPTY_KEY']);
  assert.deepEqual(result.placeholders, ['PLACEHOLDER_KEY']);
});

test('safeResolvePath allows nested asset paths inside baseDir', () => {
  const resolved = safeResolvePath('/srv/dist', '/assets/app.js');
  assert.equal(resolved, '/srv/dist/assets/app.js');
});

test('sanitizeRedirectUrl allows same-origin and safe root-relative paths', () => {
  const allowed = ['https://app.example.com'];
  assert.equal(sanitizeRedirectUrl('/dashboard?tab=1', allowed), '/dashboard?tab=1');
  assert.equal(
    sanitizeRedirectUrl('https://app.example.com/settings', allowed),
    'https://app.example.com/settings',
  );
});

test('hasPrototypePollutionKey returns false for normal nested data', () => {
  assert.equal(
    hasPrototypePollutionKey({ user: { name: 'Ada', roles: ['reviewer', 'dev'] } }),
    false,
  );
});

test('evaluateCanaryMetrics promotes healthy traffic meeting SLOs', () => {
  const decision = evaluateCanaryMetrics(
    {
      sampleSize: 500,
      errorRate: 0.002,
      p95LatencyMs: 180,
      p99LatencyMs: 320,
      saturation: 0.45,
    },
    DEFAULT_THRESHOLDS,
  );
  assert.equal(decision.pass, true);
  assert.equal(decision.action, 'promote');
  assert.deepEqual(decision.reasons, []);
});

test('validateRolloutConfig accepts monotonic staged rollout config', () => {
  const config: RolloutConfig = {
    service: 'api',
    sloThresholds: DEFAULT_THRESHOLDS,
    stages: [
      {
        name: 'staging',
        trafficPercent: 100,
        bakeSeconds: 0,
        requiresApproval: false,
        runSmokeTests: true,
        autoRollbackOnFailure: false,
      },
      {
        name: 'canary-5',
        trafficPercent: 5,
        bakeSeconds: 300,
        requiresApproval: true,
        runSmokeTests: true,
        autoRollbackOnFailure: true,
      },
      {
        name: 'production-100',
        trafficPercent: 100,
        bakeSeconds: 300,
        requiresApproval: false,
        runSmokeTests: true,
        autoRollbackOnFailure: true,
      },
    ],
  };
  assert.deepEqual(validateRolloutConfig(config), []);
});

test('checkWorkflowTextPolicy passes compliant least-privilege workflow', () => {
  const yaml = `
name: Sample
permissions:
  contents: read
jobs:
  lint:
    name: Lint
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: echo "ok"
  test:
    name: Test
    needs: [lint]
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: npm test
`;
  assert.deepEqual(checkWorkflowTextPolicy('sample.yml', yaml), []);
});
