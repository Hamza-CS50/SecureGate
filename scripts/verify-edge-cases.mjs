import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CHECK_DIST = process.argv.includes('--check-dist');

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.playwright-cli']);
const SCANNABLE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.html', '.css']);

// Never include real secret values here; patterns only detect accidentally committed credentials.
const SECRET_PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z\-_]{35}/ },
  { name: 'OpenAI-style secret key', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub PAT', regex: /\bghp_[A-Za-z0-9]{36}\b/ },
  { name: 'PEM private key block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'Hardcoded Bearer JWT', regex: /Bearer\s+eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/ },
];

const UNSAFE_CODE_PATTERNS = [
  { name: 'eval()', regex: /\beval\s*\(/ },
  { name: 'new Function()', regex: /\bnew\s+Function\s*\(/ },
  { name: 'dangerouslySetInnerHTML', regex: /\bdangerouslySetInnerHTML\b/ },
  { name: 'document.write()', regex: /\bdocument\.write\s*\(/ },
  { name: 'shell: true in child_process', regex: /\bshell\s*:\s*true\b/ },
];

const MAX_JS_BUNDLE_BYTES = 500 * 1024;
const MAX_CSS_BUNDLE_BYTES = 150 * 1024;

function walk(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, results);
    } else {
      results.push(full);
    }
  }
  return results;
}

const errors = [];
const warnings = [];

// 1. Lockfile consistency check.
const lockfiles = ['package-lock.json', 'bun.lock', 'bun.lockb', 'pnpm-lock.yaml'].filter((f) =>
  fs.existsSync(path.join(ROOT, f)),
);
if (lockfiles.length === 0) {
  errors.push('No dependency lockfile found. Commit a lockfile for reproducible installs.');
} else if (lockfiles.length > 1) {
  warnings.push(`Multiple lockfiles found (${lockfiles.join(', ')}). Keep only one to avoid drift.`);
}

// 2. .env.example hygiene check.
const envExamplePath = path.join(ROOT, '.env.example');
if (!fs.existsSync(envExamplePath)) {
  errors.push('Missing .env.example file.');
} else {
  const seenKeys = new Set();
  const lines = fs.readFileSync(envExamplePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!match) {
      errors.push(`.env.example:${i + 1} invalid entry format "${trimmed}".`);
      continue;
    }
    const [, key, val] = match;
    if (seenKeys.has(key)) {
      errors.push(`.env.example:${i + 1} duplicate key "${key}".`);
    }
    seenKeys.add(key);
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.regex.test(val)) {
        errors.push(`.env.example:${i + 1} contains possible ${pattern.name}.`);
      }
    }
  }
}

// 3. Scan source files for secrets and unsafe patterns.
const allFiles = walk(ROOT);
for (const file of allFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const ext = path.extname(file);
  if (!SCANNABLE_EXTS.has(ext)) continue;

  // Skip test fixtures & this scanner definition itself.
  if (rel.startsWith('tests/') || rel === 'scripts/verify-edge-cases.mjs' || rel === '.gitleaks.toml') {
    continue;
  }

  const content = fs.readFileSync(file, 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      errors.push(`${rel}: detected possible ${pattern.name}.`);
    }
  }

  if (rel.startsWith('src/')) {
    for (const pattern of UNSAFE_CODE_PATTERNS) {
      if (pattern.regex.test(content)) {
        errors.push(`${rel}: forbidden unsafe pattern "${pattern.name}".`);
      }
    }
  }
}

// 4. Optional dist/ artifact verification (bundle size, secrets, sourcemaps, structure).
if (CHECK_DIST) {
  const distDir = path.join(ROOT, 'dist');
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(distDir) || !fs.existsSync(indexHtml)) {
    errors.push('dist/index.html is missing. Run "npm run build" first.');
  } else {
    const html = fs.readFileSync(indexHtml, 'utf8');
    if (!html.includes('<title>')) {
      errors.push('dist/index.html is missing a <title> tag.');
    }
    if (!html.includes('id="root"')) {
      errors.push('dist/index.html is missing #root mount element.');
    }

    const distFiles = walk(distDir);
    let totalJs = 0;
    let totalCss = 0;

    for (const file of distFiles) {
      const rel = path.relative(distDir, file).replace(/\\/g, '/');
      const stat = fs.statSync(file);

      if (path.basename(file).startsWith('.env')) {
        errors.push(`dist/${rel}: environment file leaked into build output.`);
      }
      if (file.endsWith('.map')) {
        warnings.push(`dist/${rel}: source map present in production build.`);
      }
      if (file.endsWith('.js')) totalJs += stat.size;
      if (file.endsWith('.css')) totalCss += stat.size;
    }

    if (totalJs > MAX_JS_BUNDLE_BYTES) {
      errors.push(
        `Total JS bundle size (${(totalJs / 1024).toFixed(1)} KB) exceeds budget (${MAX_JS_BUNDLE_BYTES / 1024} KB).`,
      );
    }
    if (totalCss > MAX_CSS_BUNDLE_BYTES) {
      errors.push(
        `Total CSS bundle size (${(totalCss / 1024).toFixed(1)} KB) exceeds budget (${MAX_CSS_BUNDLE_BYTES / 1024} KB).`,
      );
    }

    console.log(
      `Bundle budgets OK: JS ${(totalJs / 1024).toFixed(1)} KB / ${MAX_JS_BUNDLE_BYTES / 1024} KB, CSS ${(totalCss / 1024).toFixed(1)} KB / ${MAX_CSS_BUNDLE_BYTES / 1024} KB`,
    );
  }
}

for (const w of warnings) {
  console.warn(`WARN: ${w}`);
}

if (errors.length > 0) {
  console.error('Static guard checks failed:');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(`Static guard checks passed (${CHECK_DIST ? 'source + dist' : 'source'}).`);
