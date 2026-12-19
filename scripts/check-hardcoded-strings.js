#!/usr/bin/env node
/**
 * Flags hard-coded user-facing English in TSX (issue #1697):
 *  - literal JSX text, e.g. `<h1>Scout Dashboard</h1>`
 *  - literal `placeholder`, `aria-label`, `title` and `alt` attributes
 *
 * Scope: app/ and components/, excluding stories, tests and app/api/.
 * Runs in warning mode by default (exit 0) and prints a violation count,
 * which is also appended to $GITHUB_STEP_SUMMARY in CI. Pass `--strict` to
 * exit 1 once the per-component i18n issues are done.
 *
 * Ratchet (issue #1840): pass `--max <n>` (or `--baseline <file>`) to fail
 * when the total count exceeds the budget, or when any file's count grows or
 * a new offending file appears. `--update-baseline` rewrites the baseline.
 *
 * Usage: node scripts/check-hardcoded-strings.js [--strict] [--max N]
 *          [--baseline FILE] [--update-baseline] [paths...]
 * To allow a legitimate literal, add `// i18n-ignore` on the same line, or
 * list it in scripts/i18n-hardcoded-allowlist.json.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_BASELINE = path.join(__dirname, 'i18n-hardcoded-baseline.json');
const ALLOWLIST_FILE = path.join(__dirname, 'i18n-hardcoded-allowlist.json');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const updateBaseline = args.includes('--update-baseline');
const flagValue = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const maxArg = flagValue('--max');
const baselineArg = flagValue('--baseline');
const targets = args.filter(
  (a, i) =>
    !a.startsWith('--') &&
    args[i - 1] !== '--max' &&
    args[i - 1] !== '--baseline',
);
const roots = targets.length ? targets : ['app', 'components'];

const EXCLUDE = [
  /\.stories\.tsx$/,
  /\.test\.tsx$/,
  /(^|\/)__tests__\//,
  /^app\/api\//,
];
const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
const ATTR_RE = new RegExp(
  `\\b(${ATTRS.join('|')})="([^"{}]*[A-Za-z][^"{}]*)"`,
  'g',
);
// Text between a JSX tag close `>` and the next `<` or `{` that contains a
// word of at least two letters.
// The `>` must not be part of an arrow function (`=>`).
const TEXT_RE = /(?<![=-])>([^<>{}`]*[A-Za-z]{2,}[^<>{}`]*)[<{]/g;

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out;
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    if (dir.endsWith('.tsx')) out.push(dir);
    return out;
  }
  for (const entry of fs.readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    walk(path.join(dir, entry), out);
  }
  return out;
}

function lineOf(src, index) {
  return src.slice(0, index).split('\n').length;
}

function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isAllowlisted(allowlist, text) {
  return allowlist.some((entry) => {
    const pattern = typeof entry === 'string' ? entry : entry && entry.text;
    if (!pattern) return false;
    return new RegExp(pattern).test(text);
  });
}

function scanFile(abs, allowlist = []) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (EXCLUDE.some((re) => re.test(rel))) return [];
  const src = fs.readFileSync(abs, 'utf8');
  const lines = src.split('\n');
  const found = [];
  const push = (index, kind, text) => {
    const line = lineOf(src, index);
    if (/i18n-ignore/.test(lines[line - 1] || '')) return;
    const clean = text.trim().replace(/\s+/g, ' ');
    if (isAllowlisted(allowlist, clean)) return;
    found.push({ file: rel, line, kind, text: clean });
  };

  for (const m of src.matchAll(ATTR_RE)) push(m.index, m[1], m[2]);
  for (const m of src.matchAll(TEXT_RE)) {
    const text = m[1];
    // Skip code that looks like text: comparisons (`a > b < c`), function
    // calls, ternaries continuing after a closing tag, and comments.
    if (
      /[;=&|]|=>|\)\s*$/.test(text) ||
      /^\s*\/\//.test(text) ||
      /\w\(/.test(text) ||
      /^\s*[)\]]/.test(text) ||
      /\?\s*\(?\s*$/.test(text)
    ) {
      continue;
    }
    if (!text.trim()) continue;
    push(m.index + 1, 'text', text);
  }
  return found;
}

function countByFile(violations) {
  const byFile = {};
  for (const v of violations) byFile[v.file] = (byFile[v.file] || 0) + 1;
  return byFile;
}

/**
 * Compares the current per-file counts against a baseline map and returns a
 * list of human-readable regressions: new offending files and files whose
 * count grew. Shrinking counts are always allowed (the ratchet only tightens).
 */
function compareToBaseline(byFile, baseline) {
  const regressions = [];
  for (const [file, count] of Object.entries(byFile)) {
    const allowed = baseline[file] || 0;
    if (count > allowed) {
      regressions.push(
        allowed === 0
          ? `new offending file: ${file} (${count})`
          : `${file}: ${allowed} -> ${count}`,
      );
    }
  }
  return regressions;
}

function main() {
  const allowlist = loadAllowlist();
  const files = roots.flatMap((r) => walk(path.join(ROOT, r), []));
  const violations = files.flatMap((f) => scanFile(f, allowlist));

  for (const v of violations) {
    console.warn(`⚠ ${v.file}:${v.line} [${v.kind}] ${JSON.stringify(v.text)}`);
  }

  const byFile = countByFile(violations);
  const summary =
    `Hard-coded user-facing strings: ${violations.length} in ` +
    `${Object.keys(byFile).length} file(s)` +
    (strict ? '' : ' (warning mode)');
  console.log(`\n${summary}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = Object.entries(byFile)
      .sort((a, b) => b[1] - a[1])
      .map(([f, n]) => `| \`${f}\` | ${n} |`)
      .join('\n');
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### i18n\n\n${summary}\n\n| File | Count |\n| --- | --- |\n${rows}\n`,
    );
  }

  if (updateBaseline) {
    fs.writeFileSync(
      DEFAULT_BASELINE,
      `${JSON.stringify(byFile, null, 2)}\n`,
    );
    console.log(`Baseline written to ${path.relative(ROOT, DEFAULT_BASELINE)}`);
    return 0;
  }

  let failed = false;

  if (maxArg !== null) {
    const max = Number(maxArg);
    if (!Number.isFinite(max)) {
      console.error(`Invalid --max value: ${maxArg}`);
      return 1;
    }
    if (violations.length > max) {
      console.error(
        `Hard-coded string count ${violations.length} exceeds --max ${max}.`,
      );
      failed = true;
    }
  }

  const baselinePath = baselineArg || DEFAULT_BASELINE;
  if (fs.existsSync(baselinePath)) {
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const regressions = compareToBaseline(byFile, baseline);
    if (regressions.length) {
      console.error('Hard-coded string ratchet regressions:');
      for (const r of regressions) console.error(`  - ${r}`);
      failed = true;
    }
  }

  if (strict && violations.length > 0) failed = true;
  return failed ? 1 : 0;
}

module.exports = {
  scanFile,
  countByFile,
  compareToBaseline,
  isAllowlisted,
  loadAllowlist,
};

if (require.main === module) {
  process.exit(main());
}
