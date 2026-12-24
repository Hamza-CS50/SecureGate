import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const WORKFLOWS_DIR = path.join(ROOT, '.github', 'workflows');
const STRICT_SHA = process.argv.includes('--strict-sha');

const errors = [];
const warnings = [];

// 1. Validate JSON governance and rollout config files.
const jsonConfigs = [
  '.github/branch-protection.json',
  'deploy/rollout-config.json',
  '.devcontainer/devcontainer.json',
];

const parsedJson = {};
for (const rel of jsonConfigs) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required config file: ${rel}`);
    continue;
  }
  try {
    parsedJson[rel] = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (err) {
    errors.push(`${rel}: invalid JSON (${err.message})`);
  }
}

// 2. Run pure TypeScript policy checker via tsx so logic matches unit tests 1:1.
const workflowFiles = fs.existsSync(WORKFLOWS_DIR)
  ? fs.readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  : [];

if (workflowFiles.length === 0) {
  errors.push('No workflow YAML files found in .github/workflows/.');
}

const jobNamesAcrossWorkflows = new Set();

for (const file of workflowFiles) {
  const full = path.join(WORKFLOWS_DIR, file);
  const content = fs.readFileSync(full, 'utf8');

  // Collect declared job display names to cross-check branch-protection.json.
  for (const match of content.matchAll(/^    name:\s*(.+)$/gm)) {
    jobNamesAcrossWorkflows.add(match[1].trim().replace(/^['"]|['"]$/g, ''));
  }

  // Flag unpinned third-party action tags (warning by default, error with --strict-sha).
  for (const match of content.matchAll(/uses:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?)@([^\s#]+)/g)) {
    const [, action, ref] = match;
    if (!/^[0-9a-f]{40}$/i.test(ref)) {
      const msg = `.github/workflows/${file}: action "${action}@${ref}" uses a mutable tag (pin to a 40-char commit SHA before enforcing strict supply-chain lock).`;
      if (STRICT_SHA) {
        errors.push(msg);
      } else {
        warnings.push(msg);
      }
    }
  }
}

// Invoke checkWorkflowTextPolicy from scripts/pipeline-guards.ts using tsx.
const tsxBin = path.join(ROOT, 'node_modules', '.bin', 'tsx');
const runner = fs.existsSync(tsxBin) ? tsxBin : 'tsx';
try {
  const output = execFileSync(
    runner,
    [
      '-e',
      `
      import fs from 'node:fs';
      import path from 'node:path';
      import { checkWorkflowTextPolicy } from './scripts/pipeline-guards';
      const dir = path.join(process.cwd(), '.github', 'workflows');
      const allIssues = [];
      for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))) {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        allIssues.push(...checkWorkflowTextPolicy('.github/workflows/' + file, text));
      }
      console.log(JSON.stringify(allIssues));
      `,
    ],
    { encoding: 'utf8', cwd: ROOT },
  );
  const issues = JSON.parse(output);
  for (const issue of issues) {
    if (issue.severity === 'error') errors.push(`[${issue.rule}] ${issue.message}`);
    else warnings.push(`[${issue.rule}] ${issue.message}`);
  }
} catch (err) {
  errors.push(`Failed to run workflow policy validator: ${err.message}`);
}

// 3. Cross-check required status checks in branch-protection.json match real workflow job names.
const ruleset = parsedJson['.github/branch-protection.json'];
if (ruleset && Array.isArray(ruleset.rules)) {
  const statusRule = ruleset.rules.find((r) => r.type === 'required_status_checks');
  const checks = statusRule?.parameters?.required_status_checks ?? [];
  for (const check of checks) {
    if (!jobNamesAcrossWorkflows.has(check.context)) {
      errors.push(
        `.github/branch-protection.json: required status check "${check.context}" does not match any workflow job name.`,
      );
    }
  }
}

for (const w of warnings) {
  console.warn(`WARN: ${w}`);
}

if (errors.length > 0) {
  console.error('Workflow policy validation failed:');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(`Workflow policy validation passed (${workflowFiles.length} workflow files checked).`);
