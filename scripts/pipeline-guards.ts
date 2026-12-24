import path from 'node:path';

export interface EnvValidationResult {
  valid: boolean;
  missing: string[];
  empty: string[];
  placeholders: string[];
}

export interface SloThresholds {
  maxErrorRate: number;
  maxP95LatencyMs: number;
  maxP99LatencyMs: number;
  maxSaturation: number;
  minSampleSize: number;
}

export interface CanaryMetrics {
  sampleSize: number;
  errorRate: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  saturation: number;
}

export type RolloutAction = 'promote' | 'hold' | 'rollback';

export interface RolloutDecision {
  pass: boolean;
  action: RolloutAction;
  reasons: string[];
}

export interface RolloutStage {
  name: string;
  trafficPercent: number;
  bakeSeconds: number;
  requiresApproval: boolean;
  runSmokeTests: boolean;
  autoRollbackOnFailure: boolean;
}

export interface RolloutConfig {
  service: string;
  sloThresholds: SloThresholds;
  stages: RolloutStage[];
}

export interface PolicyIssue {
  rule: string;
  severity: 'error' | 'warning';
  message: string;
}

const PLACEHOLDER_PATTERN = /^(MY_[A-Z0-9_]+|TODO|REPLACE_ME|CHANGE_ME|<[^>]+>|xxx+)$/i;

export function validateEnvConfig(
  env: Record<string, string | undefined>,
  requiredKeys: string[],
): EnvValidationResult {
  const missing: string[] = [];
  const empty: string[] = [];
  const placeholders: string[] = [];

  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(env, key) || env[key] === undefined) {
      missing.push(key);
      continue;
    }
    const trimmed = String(env[key]).trim();
    if (trimmed.length === 0) {
      empty.push(key);
      continue;
    }
    if (PLACEHOLDER_PATTERN.test(trimmed)) {
      placeholders.push(key);
    }
  }

  return {
    valid: missing.length === 0 && empty.length === 0 && placeholders.length === 0,
    missing,
    empty,
    placeholders,
  };
}

export function safeResolvePath(baseDir: string, untrustedPath: string): string {
  if (typeof untrustedPath !== 'string' || untrustedPath.length === 0) {
    throw new Error('Path must be a non-empty string');
  }
  if (untrustedPath.includes('\0')) {
    throw new Error('Path contains null byte');
  }

  const normalizedBase = path.resolve(baseDir);
  let decoded = untrustedPath;
  try {
    decoded = decodeURIComponent(untrustedPath);
  } catch {
    throw new Error('Path contains malformed URI encoding');
  }
  if (decoded.includes('\0')) {
    throw new Error('Decoded path contains null byte');
  }

  // Strip leading slashes so requests like "/assets/app.js" resolve inside baseDir.
  const stripped = decoded.replace(/^[/\\]+/, '');
  const resolved = path.resolve(normalizedBase, stripped);

  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path escapes base directory');
  }

  return resolved;
}

export function sanitizeRedirectUrl(rawUrl: string, allowedOrigins: string[]): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || /[\r\n\t\0]/.test(trimmed)) return null;

  // Reject protocol-relative URLs (e.g. //attacker.example).
  if (trimmed.startsWith('//')) return null;

  // Allow safe root-relative paths.
  if (trimmed.startsWith('/')) {
    if (trimmed.includes('\\')) return null;
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  if (!allowedOrigins.includes(parsed.origin)) {
    return null;
  }

  return parsed.toString();
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasPrototypePollutionKey(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollutionKey(item, seen));
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      return true;
    }
    const child = (value as Record<string, unknown>)[key];
    if (hasPrototypePollutionKey(child, seen)) {
      return true;
    }
  }
  return false;
}

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

export function evaluateCanaryMetrics(
  metrics: CanaryMetrics,
  thresholds: SloThresholds,
): RolloutDecision {
  const reasons: string[] = [];

  if (
    !isFiniteNonNegative(metrics.sampleSize) ||
    !isFiniteNonNegative(metrics.errorRate) ||
    !isFiniteNonNegative(metrics.p95LatencyMs) ||
    !isFiniteNonNegative(metrics.p99LatencyMs) ||
    !isFiniteNonNegative(metrics.saturation)
  ) {
    return {
      pass: false,
      action: 'rollback',
      reasons: ['Invalid or non-finite canary metrics received (NaN, Infinity, or negative value).'],
    };
  }

  if (metrics.errorRate > 1) {
    return {
      pass: false,
      action: 'rollback',
      reasons: [`Error rate ${metrics.errorRate} exceeds valid range [0, 1].`],
    };
  }

  if (metrics.saturation > 1) {
    return {
      pass: false,
      action: 'rollback',
      reasons: [`Saturation ${metrics.saturation} exceeds valid range [0, 1].`],
    };
  }

  if (metrics.p99LatencyMs < metrics.p95LatencyMs) {
    return {
      pass: false,
      action: 'rollback',
      reasons: [
        `Inconsistent latency metrics: p99 (${metrics.p99LatencyMs}ms) is lower than p95 (${metrics.p95LatencyMs}ms).`,
      ],
    };
  }

  if (metrics.sampleSize < thresholds.minSampleSize) {
    return {
      pass: false,
      action: 'hold',
      reasons: [
        `Insufficient sample size (${metrics.sampleSize} < ${thresholds.minSampleSize}); holding rollout until more traffic is observed.`,
      ],
    };
  }

  if (metrics.errorRate > thresholds.maxErrorRate) {
    reasons.push(
      `Error rate ${(metrics.errorRate * 100).toFixed(2)}% exceeds threshold ${(thresholds.maxErrorRate * 100).toFixed(2)}%.`,
    );
  }
  if (metrics.p95LatencyMs > thresholds.maxP95LatencyMs) {
    reasons.push(
      `p95 latency ${metrics.p95LatencyMs}ms exceeds threshold ${thresholds.maxP95LatencyMs}ms.`,
    );
  }
  if (metrics.p99LatencyMs > thresholds.maxP99LatencyMs) {
    reasons.push(
      `p99 latency ${metrics.p99LatencyMs}ms exceeds threshold ${thresholds.maxP99LatencyMs}ms.`,
    );
  }
  if (metrics.saturation > thresholds.maxSaturation) {
    reasons.push(
      `Saturation ${(metrics.saturation * 100).toFixed(1)}% exceeds threshold ${(thresholds.maxSaturation * 100).toFixed(1)}%.`,
    );
  }

  if (reasons.length > 0) {
    return { pass: false, action: 'rollback', reasons };
  }

  return { pass: true, action: 'promote', reasons: [] };
}

export function validateRolloutConfig(config: RolloutConfig): string[] {
  const errors: string[] = [];

  if (!config || typeof config !== 'object') {
    return ['Rollout config must be an object.'];
  }
  if (!config.service || config.service.trim().length === 0) {
    errors.push('service name must be non-empty.');
  }

  const t = config.sloThresholds;
  if (!t) {
    errors.push('sloThresholds is required.');
  } else {
    if (!isFiniteNonNegative(t.maxErrorRate) || t.maxErrorRate > 1) {
      errors.push('maxErrorRate must be between 0 and 1.');
    }
    if (!isFiniteNonNegative(t.maxSaturation) || t.maxSaturation > 1) {
      errors.push('maxSaturation must be between 0 and 1.');
    }
    if (!isFiniteNonNegative(t.maxP95LatencyMs) || t.maxP95LatencyMs <= 0) {
      errors.push('maxP95LatencyMs must be greater than 0.');
    }
    if (!isFiniteNonNegative(t.maxP99LatencyMs) || t.maxP99LatencyMs < t.maxP95LatencyMs) {
      errors.push('maxP99LatencyMs must be >= maxP95LatencyMs.');
    }
    if (!Number.isInteger(t.minSampleSize) || t.minSampleSize < 1) {
      errors.push('minSampleSize must be a positive integer.');
    }
  }

  if (!Array.isArray(config.stages) || config.stages.length === 0) {
    errors.push('stages must be a non-empty array.');
    return errors;
  }

  const seenNames = new Set<string>();
  let previousProductionPercent = -1;

  for (const stage of config.stages) {
    if (!stage.name || stage.name.trim().length === 0) {
      errors.push('Each stage must have a non-empty name.');
    } else if (seenNames.has(stage.name)) {
      errors.push(`Duplicate stage name "${stage.name}".`);
    }
    seenNames.add(stage.name);

    if (
      !Number.isFinite(stage.trafficPercent) ||
      stage.trafficPercent < 1 ||
      stage.trafficPercent > 100
    ) {
      errors.push(`Stage "${stage.name}" trafficPercent must be between 1 and 100.`);
    }

    if (!isFiniteNonNegative(stage.bakeSeconds)) {
      errors.push(`Stage "${stage.name}" bakeSeconds must be non-negative.`);
    }

    if (stage.name !== 'staging') {
      if (stage.trafficPercent <= previousProductionPercent) {
        errors.push(
          `Production stage "${stage.name}" trafficPercent (${stage.trafficPercent}%) must strictly increase over previous stage (${previousProductionPercent}%).`,
        );
      }
      previousProductionPercent = stage.trafficPercent;
    }
  }

  const lastStage = config.stages[config.stages.length - 1];
  if (lastStage.trafficPercent !== 100) {
    errors.push(`Final stage "${lastStage.name}" must reach 100% traffic.`);
  }

  return errors;
}

const UNSAFE_RUN_EXPRESSION =
  /\$\{\{\s*(?:github\.event\.(?:pull_request|issue|comment|review|head_commit)\.|github\.head_ref|inputs\.)/;

export function checkWorkflowTextPolicy(filename: string, content: string): PolicyIssue[] {
  const issues: PolicyIssue[] = [];

  if (!content.trim()) {
    return [{ rule: 'non-empty', severity: 'error', message: `${filename} is empty.` }];
  }

  // Require explicit top-level permissions.
  if (!/^permissions:/m.test(content)) {
    issues.push({
      rule: 'least-privilege-permissions',
      severity: 'error',
      message: `${filename} is missing top-level "permissions:" block.`,
    });
  }

  // Forbid dangerous pull_request_target paired with PR head checkout.
  if (
    /^\s*pull_request_target\s*:/m.test(content) &&
    /github\.event\.pull_request\.head\.(?:sha|ref)/.test(content)
  ) {
    issues.push({
      rule: 'no-pwn-request',
      severity: 'error',
      message: `${filename} uses pull_request_target while checking out untrusted PR code.`,
    });
  }

  // Parse jobs, timeout-minutes, needs graph, and run blocks.
  const lines = content.split(/\r?\n/);
  let inJobs = false;
  let currentJob: string | null = null;
  let inRunBlock = false;
  let runIndent = 0;

  const jobs = new Map<string, { hasTimeout: boolean; needs: string[]; line: number }>();
  const jobNames: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.length - line.trimStart().length;

    // Detect untrusted ${{ ... }} expression interpolation inside run: commands.
    if (inRunBlock) {
      if (indent > runIndent) {
        if (UNSAFE_RUN_EXPRESSION.test(line)) {
          issues.push({
            rule: 'no-shell-expression-injection',
            severity: 'error',
            message: `${filename}:${i + 1} interpolates untrusted expression directly inside a run block.`,
          });
        }
        continue;
      }
      inRunBlock = false;
    }

    if (/^(?:-\s+)?run:\s*(?:\||>)/.test(trimmed)) {
      inRunBlock = true;
      runIndent = indent;
      continue;
    }

    if (/^(?:-\s+)?run:\s+/.test(trimmed) && UNSAFE_RUN_EXPRESSION.test(trimmed)) {
      issues.push({
        rule: 'no-shell-expression-injection',
        severity: 'error',
        message: `${filename}:${i + 1} interpolates untrusted expression directly inside run command.`,
      });
    }

    if (indent === 0) {
      inJobs = trimmed === 'jobs:';
      currentJob = null;
      continue;
    }

    if (!inJobs) continue;

    if (indent === 2 && /^[a-zA-Z0-9_-]+:$/.test(trimmed)) {
      const jobId = trimmed.slice(0, -1);
      if (jobs.has(jobId)) {
        issues.push({
          rule: 'unique-job-ids',
          severity: 'error',
          message: `${filename}:${i + 1} defines duplicate job id "${jobId}".`,
        });
      } else {
        jobs.set(jobId, { hasTimeout: false, needs: [], line: i + 1 });
      }
      currentJob = jobId;
      continue;
    }

    if (!currentJob) continue;
    const job = jobs.get(currentJob)!;

    if (indent === 4 && /^name:\s*/.test(trimmed)) {
      jobNames.push(trimmed.replace(/^name:\s*/, '').replace(/^['"]|['"]$/g, ''));
    }

    if (indent === 4 && /^timeout-minutes:\s*\d+/.test(trimmed)) {
      job.hasTimeout = true;
    }

    if (indent === 4 && /^needs:\s*/.test(trimmed)) {
      const inline = trimmed.replace(/^needs:\s*/, '');
      if (inline.startsWith('[') && inline.endsWith(']')) {
        const refs = inline
          .slice(1, -1)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        job.needs.push(...refs);
      } else if (inline.length > 0) {
        job.needs.push(inline);
      } else {
        // Multi-line YAML list.
        let j = i + 1;
        while (j < lines.length) {
          const next = lines[j];
          const nextTrim = next.trim();
          const nextIndent = next.length - next.trimStart().length;
          if (!nextTrim || nextTrim.startsWith('#')) {
            j++;
            continue;
          }
          if (nextIndent > indent && nextTrim.startsWith('- ')) {
            job.needs.push(nextTrim.slice(2).trim());
            j++;
          } else {
            break;
          }
        }
      }
    }
  }

  for (const [jobId, info] of jobs.entries()) {
    if (!info.hasTimeout) {
      issues.push({
        rule: 'job-timeout',
        severity: 'error',
        message: `${filename}: job "${jobId}" is missing timeout-minutes.`,
      });
    }
    for (const dep of info.needs) {
      if (!jobs.has(dep)) {
        issues.push({
          rule: 'valid-job-needs',
          severity: 'error',
          message: `${filename}: job "${jobId}" depends on unknown job "${dep}".`,
        });
      }
    }
  }

  // Detect cycles in job dependency graph (DFS).
  const state = new Map<string, 0 | 1 | 2>();
  function visit(id: string): boolean {
    const s = state.get(id) ?? 0;
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(id, 1);
    const deps = jobs.get(id)?.needs ?? [];
    for (const dep of deps) {
      if (jobs.has(dep) && visit(dep)) return true;
    }
    state.set(id, 2);
    return false;
  }
  for (const jobId of jobs.keys()) {
    if (visit(jobId)) {
      issues.push({
        rule: 'acyclic-dag',
        severity: 'error',
        message: `${filename}: circular dependency detected involving job "${jobId}".`,
      });
      break;
    }
  }

  // Verify actions/checkout disables persisted credentials.
  const checkoutMatches = content.match(/uses:\s*actions\/checkout@[^\s]+[\s\S]{0,180}/g) ?? [];
  for (const block of checkoutMatches) {
    if (!/persist-credentials:\s*false/.test(block)) {
      issues.push({
        rule: 'checkout-no-persist-credentials',
        severity: 'error',
        message: `${filename}: actions/checkout must set "persist-credentials: false".`,
      });
      break;
    }
  }

  void jobNames;
  return issues;
}
