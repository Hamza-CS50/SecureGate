import { execFileSync } from 'node:child_process';

const stages = [
  { name: 'TypeScript Typecheck', cmd: 'npm', args: ['run', 'lint'] },
  { name: 'Workflow Policy & DAG Check', cmd: 'npm', args: ['run', 'verify:workflows'] },
  { name: 'Unit Tests', cmd: 'npm', args: ['run', 'test'] },
  { name: 'Edge-Case & Contract Tests', cmd: 'npm', args: ['run', 'test:edge'] },
  { name: 'Static Guards & Secret Hygiene', cmd: 'npm', args: ['run', 'verify:guards'] },
  { name: 'Rollout Config Validation', cmd: 'npm', args: ['run', 'rollout:check', '--', '--validate-config'] },
  { name: 'Production Build', cmd: 'npm', args: ['run', 'build'] },
  { name: 'Dist Bundle Guards', cmd: 'npm', args: ['run', 'verify:guards', '--', '--check-dist'] },
  { name: 'HTTP Smoke & Edge-Case Tests', cmd: 'npm', args: ['run', 'verify:smoke'] },
];

const results = [];
const totalStart = Date.now();

for (const stage of stages) {
  const start = Date.now();
  process.stdout.write(`\n==> ${stage.name}\n`);
  try {
    execFileSync(stage.cmd, stage.args, { stdio: 'inherit' });
    const ms = Date.now() - start;
    results.push({ name: stage.name, status: 'PASS', ms });
  } catch {
    const ms = Date.now() - start;
    results.push({ name: stage.name, status: 'FAIL', ms });
    console.error(`\nPipeline stopped at "${stage.name}" (${ms}ms).`);
    process.exit(1);
  }
}

console.log('\nLocal CI Pipeline Summary:');
for (const r of results) {
  console.log(`  [${r.status}] ${r.name} (${r.ms}ms)`);
}
console.log(`Total elapsed: ${Date.now() - totalStart}ms`);
