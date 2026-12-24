import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const CONFIG_PATH = path.join(ROOT, 'deploy', 'rollout-config.json');
const args = process.argv.slice(2);

const validateOnly = args.includes('--validate-config');
const simulateHealthy = args.includes('--simulate-healthy');
const readStdin = args.includes('--stdin');
const stageIdx = args.indexOf('--stage');
const stageName = stageIdx >= 0 ? args[stageIdx + 1] : null;

if (!fs.existsSync(CONFIG_PATH)) {
  console.error('ERROR: Missing deploy/rollout-config.json');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const tsxBin = path.join(ROOT, 'node_modules', '.bin', 'tsx');
const runner = fs.existsSync(tsxBin) ? tsxBin : 'tsx';

// Validate rollout configuration schema and progression invariants.
const configErrors = JSON.parse(
  execFileSync(
    runner,
    [
      '-e',
      `
      import fs from 'node:fs';
      import { validateRolloutConfig } from './scripts/pipeline-guards';
      const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(CONFIG_PATH)}, 'utf8'));
      console.log(JSON.stringify(validateRolloutConfig(cfg)));
      `,
    ],
    { encoding: 'utf8', cwd: ROOT },
  ),
);

if (configErrors.length > 0) {
  console.error('Rollout config validation failed:');
  for (const err of configErrors) console.error(`  - ${err}`);
  process.exit(1);
}

if (validateOnly) {
  console.log(`Rollout config valid (${config.stages.length} stages).`);
  process.exit(0);
}

if (!stageName) {
  console.error('Usage: node scripts/rollout-gate.mjs --validate-config | --stage <name> (--stdin | --simulate-healthy)');
  process.exit(1);
}

const stage = config.stages.find((s) => s.name === stageName);
if (!stage) {
  console.error(`ERROR: Unknown rollout stage "${stageName}".`);
  process.exit(1);
}

let metrics;
if (readStdin) {
  const raw = fs.readFileSync(0, 'utf8').trim();
  if (!raw) {
    console.error('ERROR: --stdin specified but no metrics JSON was provided.');
    process.exit(1);
  }
  try {
    metrics = JSON.parse(raw);
  } catch (err) {
    console.error(`ERROR: Invalid metrics JSON (${err.message}).`);
    process.exit(1);
  }
} else if (simulateHealthy) {
  metrics = {
    sampleSize: Math.max(config.sloThresholds.minSampleSize * 5, 500),
    errorRate: 0.001,
    p95LatencyMs: Math.round(config.sloThresholds.maxP95LatencyMs * 0.4),
    p99LatencyMs: Math.round(config.sloThresholds.maxP99LatencyMs * 0.45),
    saturation: 0.32,
  };
} else {
  console.error('ERROR: Provide either --stdin or --simulate-healthy.');
  process.exit(1);
}

const decision = JSON.parse(
  execFileSync(
    runner,
    [
      '-e',
      `
      import { evaluateCanaryMetrics } from './scripts/pipeline-guards';
      const decision = evaluateCanaryMetrics(${JSON.stringify(metrics)}, ${JSON.stringify(config.sloThresholds)});
      console.log(JSON.stringify(decision));
      `,
    ],
    { encoding: 'utf8', cwd: ROOT },
  ),
);

console.log(`Stage "${stage.name}" (${stage.trafficPercent}%): action=${decision.action}`);
for (const reason of decision.reasons) {
  console.log(`  - ${reason}`);
}

if (!decision.pass) {
  process.exit(1);
}
