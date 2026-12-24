#!/usr/bin/env node
/**
 * OpenAPI coverage check (issue #1849).
 *
 * Maps every `app/api/**\/route.ts` file (including dynamic `[param]` and
 * catch-all `[...path]` segments) to an OpenAPI path + method, and compares
 * the result against `openapi/scout-off-api.yaml`.
 *
 * Reports:
 *   - routes that have no OpenAPI path entry at all
 *   - methods exported by a route that are missing on a documented path
 *
 * Usage: node scripts/check-openapi-coverage.js [--strict]
 *   --strict  exit 1 when anything is missing (default: warn, exit 0)
 *
 * Exclusions live in EXCLUSIONS below — each entry needs a short reason.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const API_DIR = path.join(ROOT, 'app', 'api');
const SPEC_PATH = path.join(ROOT, 'openapi', 'scout-off-api.yaml');

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

/**
 * Routes intentionally not documented in the OpenAPI spec.
 * Key: OpenAPI-style path (e.g. `/api/healthz`), value: reason.
 */
const EXCLUSIONS = {
  '/api/healthz': 'Infrastructure liveness probe, not part of the public API.',
  '/api/csp-report': 'Browser CSP report sink, not a client-facing API.',
  '/api/indexer/stream': 'Server-sent event stream, not representable as a JSON operation.',
  '/api/me/stream': 'Server-sent event stream, not representable as a JSON operation.',
  '/api/internal/user-events': 'Service-to-service endpoint, documented in server/README.md.',
};

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = path.join(dir, entry);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (entry === 'route.ts') out.push(full);
  }
  return out;
}

/** `app/api/admin/academies/[id]/members/route.ts` -> `/api/admin/academies/{id}/members` */
function routeFileToPath(file) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const withoutFile = rel.replace(/\/route\.ts$/, '');
  return (
    '/' +
    withoutFile
      .split('/')
      .map((seg) => {
        const catchAll = seg.match(/^\[\.\.\.(.+)\]$/);
        if (catchAll) return `{${catchAll[1]}}`;
        const dynamic = seg.match(/^\[(.+)\]$/);
        if (dynamic) return `{${dynamic[1]}}`;
        return seg;
      })
      .join('/')
  );
}

/** Methods exported by a Next.js route handler file. */
function exportedMethods(file) {
  const src = fs.readFileSync(file, 'utf8');
  const found = new Set();
  for (const method of HTTP_METHODS) {
    const re = new RegExp(
      `export\\s+(?:async\\s+)?(?:function\\s+${method}\\b|const\\s+${method}\\s*=)`,
      'i',
    );
    if (re.test(src)) found.add(method);
  }
  return found;
}

/** Parse `paths:` from the OpenAPI YAML into { path: Set<method> }. */
function parseSpecPaths(yaml) {
  const paths = {};
  const lines = yaml.split(/\r?\n/);
  let inPaths = false;
  let current = null;
  for (const line of lines) {
    if (/^paths:\s*$/.test(line)) {
      inPaths = true;
      continue;
    }
    if (!inPaths) continue;
    if (/^\S/.test(line)) {
      inPaths = false;
      current = null;
      continue;
    }
    const pathMatch = line.match(/^  (\/[^\s:]*):\s*$/);
    if (pathMatch) {
      current = pathMatch[1];
      paths[current] = new Set();
      continue;
    }
    if (!current) continue;
    const methodMatch = line.match(/^    (get|post|put|patch|delete|head|options):\s*$/);
    if (methodMatch) paths[current].add(methodMatch[1]);
  }
  return paths;
}

/** Compare route files against the parsed spec. */
function findCoverageGaps(files, spec, exclusions = EXCLUSIONS) {
  const missingPaths = [];
  const missingMethods = [];

  for (const file of files) {
    const routePath = routeFileToPath(file);
    if (Object.prototype.hasOwnProperty.call(exclusions, routePath)) continue;
    const methods = exportedMethods(file);
    const documented = spec[routePath];
    if (!documented) {
      missingPaths.push(routePath);
      continue;
    }
    for (const method of methods) {
      if (!documented.has(method)) missingMethods.push(`${method.toUpperCase()} ${routePath}`);
    }
  }

  return { missingPaths, missingMethods };
}

function main() {
  const strict = process.argv.includes('--strict');
  const spec = parseSpecPaths(fs.readFileSync(SPEC_PATH, 'utf8'));
  const files = walk(API_DIR, []).sort();
  const { missingPaths, missingMethods } = findCoverageGaps(files, spec);

  const total = missingPaths.length + missingMethods.length;
  if (total === 0) {
    console.log('OpenAPI coverage: all API routes are documented.');
    return;
  }

  console.log(`OpenAPI coverage: ${missingPaths.length} undocumented path(s), ${missingMethods.length} missing method(s).`);
  for (const p of missingPaths) console.log(`  missing path:   ${p}`);
  for (const m of missingMethods) console.log(`  missing method: ${m}`);

  if (strict) process.exit(1);
}

if (require.main === module) main();

module.exports = {
  routeFileToPath,
  exportedMethods,
  parseSpecPaths,
  findCoverageGaps,
  EXCLUSIONS,
};
