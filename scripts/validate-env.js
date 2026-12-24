#!/usr/bin/env node
// Checks that lib/envManifest.json (the single source of truth, issue #1327)
// covers every `process.env` variable read in source, and that .env.example (and
// server/.env.example) declare exactly the manifest's variables. Fails CI on
// drift.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const manifest = require('../lib/envManifest.json');

const ENV_VAR_PATTERN = /process\.env\.([A-Z0-9_]+)/g;
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts)$/;
const TEST_FILE = /\.(test|spec|stories)\.[a-z]+$/;
const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  'coverage',
  '.git',
  'out',
  'public',
  '__tests__',
  'test',
  'storybook-static',
  'playwright-report',
]);

function walkDir(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, results);
    } else if (SOURCE_EXT.test(entry.name) && !TEST_FILE.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

/** Map of env var name → source files (repo-relative) that read it. */
function findEnvUsages(dir = root) {
  const used = new Map();
  for (const file of walkDir(dir)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(ENV_VAR_PATTERN)) {
      const files = used.get(match[1]) ?? new Set();
      files.add(path.relative(dir, file));
      used.set(match[1], files);
    }
  }
  return used;
}

function declaredIn(envFile) {
  const content = fs.readFileSync(path.join(root, envFile), 'utf8');
  return new Set(content.match(/^[A-Z0-9_]+(?==)/gm) ?? []);
}

// Directory-scoped helpers (kept for programmatic use and unit tests).
const SYSTEM_VARS = new Set(['NODE_ENV']);

function parseEnvExample(exampleContent) {
  return new Set(exampleContent.match(/^[A-Z0-9_]+(?==)/gm) ?? []);
}

function extractUsedEnvVars(sourceDir) {
  const used = new Set();
  for (const name of findEnvUsages(sourceDir).keys()) {
    if (!SYSTEM_VARS.has(name)) used.add(name);
  }
  return used;
}

function validateEnvVars(sourceDir, envExamplePath) {
  const exampleContent = fs.readFileSync(envExamplePath, 'utf8');
  const declared = parseEnvExample(exampleContent);
  const used = extractUsedEnvVars(sourceDir);
  const missing = [...used].filter((v) => !declared.has(v));

  return { missing, used, declared };
}

// Secrets that must be present in production for security-sensitive routes to
// fail closed rather than silently accept anonymous traffic (issue #1285).
const REQUIRED_IN_PRODUCTION = ['MODERATION_WEBHOOK_SECRET'];

// Variables each pinning provider needs. Mirrors `missingEnvVars()` in
// lib/pinning; __tests__/lib/validate-env-pinning.test.ts keeps them in step.
const PINNING_PROVIDER_VARS = {
  pinata: ['PINATA_API_KEY', 'PINATA_SECRET'],
  kubo: ['KUBO_API_URL'],
};

/** Problems with PINNING_PROVIDERS and the providers it lists (issue #1818). */
function pinningWarnings(env = process.env) {
  const names = (env.PINNING_PROVIDERS || 'pinata')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  return names.flatMap((name) => {
    const required = PINNING_PROVIDER_VARS[name];
    if (!required) {
      const known = Object.keys(PINNING_PROVIDER_VARS).join(', ');
      return [
        `PINNING_PROVIDERS lists unknown provider "${name}" (known: ${known}); it will be ignored.`,
      ];
    }
    const missing = required.filter((v) => !env[v]);
    return missing.length
      ? [
          `Pinning provider "${name}" will be skipped: ${missing.join(', ')} not set.`,
        ]
      : [];
  });
}

/**
 * Extra source files to scan, passed as `--extra <file>` (repeatable). Used
 * by the script's own tests so they never write fixtures into the repo, where
 * a parallel test scanning the tree could pick them up.
 */
function extraSourceFiles(argv = process.argv.slice(2)) {
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--extra' && argv[i + 1]) files.push(argv[++i]);
  }
  return files;
}

function main() {
  const ignore = new Set(manifest.ignore);
  const byName = new Map(manifest.vars.map((v) => [v.name, v]));
  const errors = [];

  const used = findEnvUsages();
  for (const file of extraSourceFiles()) {
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(ENV_VAR_PATTERN)) {
      const files = used.get(match[1]) ?? new Set();
      files.add(file);
      used.set(match[1], files);
    }
  }
  const unlisted = [...used.keys()].filter(
    (v) => !byName.has(v) && !ignore.has(v),
  );
  if (unlisted.length) {
    errors.push(`Missing from lib/envManifest.json: ${unlisted.join(', ')}`);
  }

  const envFiles = new Set(['.env.example', 'server/.env.example']);
  for (const envFile of envFiles) {
    const declared = declaredIn(envFile);
    const expected = manifest.vars
      .filter((v) => (v.envFile ?? '.env.example') === envFile)
      .map((v) => v.name);
    const missing = expected.filter((v) => !declared.has(v));
    if (missing.length) {
      errors.push(`Missing from ${envFile}: ${missing.join(', ')}`);
    }
    const extra = [...declared].filter((v) => !byName.has(v) && !ignore.has(v));
    if (extra.length) {
      errors.push(
        `Declared in ${envFile} but not in lib/envManifest.json: ${extra.join(', ')}`,
      );
    }
  }

  // Security-critical secrets must be documented in .env.example so operators
  // know to configure them; the routes themselves fail closed when unset.
  const exampleDeclared = declaredIn('.env.example');
  const undocumented = REQUIRED_IN_PRODUCTION.filter(
    (v) => !exampleDeclared.has(v),
  );
  if (undocumented.length) {
    errors.push(
      `Missing from .env.example (required for secure routes): ${undocumented.join(', ')}`,
    );
  }

  if (errors.length) {
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
  console.log(
    `✓ All ${manifest.vars.length} manifest env vars match source and .env.example`,
  );

  // ── Production sanity warnings ─────────────────────────────────────────────
  // Don't process.exit — this is a deploy-time misconfig, not an env-shape
  // mismatch; ops should see it without a roll-back.
  if (process.env.NODE_ENV === 'production') {
    const missingInProd = manifest.vars.filter(
      (v) => v.requiredIn.includes('production') && !process.env[v.name],
    );
    for (const v of missingInProd) {
      console.error(`\n⚠ ${v.name} is unset in production. ${v.description}`);
    }

    // Routes that authenticate with these secrets fail closed when unset, so
    // surface the misconfig loudly at deploy time (issue #1285).
    for (const name of REQUIRED_IN_PRODUCTION) {
      if (!process.env[name]) {
        console.error(
          `\n⚠ ${name} is unset in production. Service-to-service routes will reject all requests (fail closed).`,
        );
      }
    }
  }

  // Local dev runs without pinning credentials, so only warn there when a
  // provider list was set on purpose.
  if (process.env.NODE_ENV === 'production' || process.env.PINNING_PROVIDERS) {
    pinningWarnings().forEach((w) => console.error(`\n⚠ ${w}`));
  }

  // Anything but mainnet/testnet silently targets testnet (lib/network.ts).
  const network = process.env.NEXT_PUBLIC_NETWORK;
  if (network && network !== 'mainnet' && network !== 'testnet') {
    console.error(
      `\n⚠ NEXT_PUBLIC_NETWORK="${network}" is not 'mainnet' or 'testnet'; testnet will be used.`,
    );
  }

  // Print empty declared variables in dev so contributors can spot them.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.NODE_ENV !== 'test'
  ) {
    for (const v of manifest.vars) {
      if (!process.env[v.name] && v.name !== 'PORT') {
        console.log(`  dev hint: ${v.name} is currently empty`);
      }
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  findEnvUsages,
  validateEnvVars,
  parseEnvExample,
  extractUsedEnvVars,
  walkDir,
  pinningWarnings,
  PINNING_PROVIDER_VARS,
  REQUIRED_IN_PRODUCTION,
};
