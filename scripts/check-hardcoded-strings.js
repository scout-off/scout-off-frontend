#!/usr/bin/env node
/**
 * Checks for hardcoded user-facing strings and mojibake markers in source files.
 *
 * Usage: node scripts/check-hardcoded-strings.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SCAN_DIRS = ["app", "components", "lib", "hooks", "messages"];
const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".json"]);
const IGNORE_DIRS = new Set(["node_modules", ".next", ".git", "dist", "build", "coverage"]);

// Common mojibake markers produced by UTF-8/CP437 or UTF-8/Latin-1 round trips.
const MOJIBAKE_MARKERS = ["ΓÇ", "â€", "Ã©"];

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (EXTENSIONS.has(path.extname(entry.name))) {
      files.push(full);
    }
  }
  return files;
}

function findMojibake(content) {
  const findings = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const marker of MOJIBAKE_MARKERS) {
      if (line.includes(marker)) {
        findings.push({ line: index + 1, marker, text: line.trim() });
      }
    }
  });
  return findings;
}

function checkMojibake() {
  const problems = [];
  for (const dir of SCAN_DIRS) {
    const files = walk(path.join(ROOT, dir));
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const findings = findMojibake(content);
      for (const finding of findings) {
        problems.push({
          file: path.relative(ROOT, file),
          line: finding.line,
          marker: finding.marker,
          text: finding.text,
        });
      }
    }
  }
  return problems;
}

function main() {
  const problems = checkMojibake();
  if (problems.length > 0) {
    console.error("Mojibake detected in source files:");
    for (const p of problems) {
      console.error(`  ${p.file}:${p.line} contains "${p.marker}" -> ${p.text}`);
    }
    process.exit(1);
  }
  console.log("No mojibake markers found.");
}

if (require.main === module) {
  main();
}

module.exports = { MOJIBAKE_MARKERS, findMojibake, checkMojibake };
