#!/usr/bin/env node
/**
 * Scans the codebase for hard-coded user-facing strings that should be
 * localized. Uses the TypeScript compiler API to visit JSX text nodes and
 * string literals in known user-facing attributes.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'components');
const APP_DIR = path.join(ROOT, 'app');

const TEXT_ATTRIBUTES = new Set(['aria-label', 'title', 'placeholder', 'alt']);

function isImageComponent(tagName) {
  if (!tagName) return false;
  const name = tagName.getText ? tagName.getText() : String(tagName);
  return name === 'Image' || name.endsWith('.Image');
}

function isInsideComment(node) {
  const text = node.getSourceFile().text;
  const start = node.getStart();
  const before = text.slice(Math.max(0, start - 2), start);
  return before === '//' || before === '/*';
}

function collectStrings(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const results = [];

  function visit(node) {
    // JSX text nodes are user-facing text.
    if (ts.isJsxText(node)) {
      const text = node.getText(sourceFile).trim();
      if (text && !isInsideComment(node)) {
        results.push({ line: getLine(node), text });
      }
    }

    // String literals in known user-facing attributes.
    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sourceFile);
      if (TEXT_ATTRIBUTES.has(attrName)) {
        const parentTag = node.parent && node.parent.parent;
        const tagName = parentTag && parentTag.tagName;
        const isImage = isImageComponent(tagName);
        if (!(attrName === 'placeholder' && isImage)) {
          const init = node.initializer;
          if (init && ts.isStringLiteral(init)) {
            results.push({ line: getLine(init), text: init.text });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  function getLine(node) {
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  }

  visit(sourceFile);
  return results;
}

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, files);
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function main() {
  const files = [...walk(SRC_DIR), ...walk(APP_DIR)];
  let count = 0;
  for (const file of files) {
    const strings = collectStrings(file);
    for (const { line, text } of strings) {
      count++;
      console.log(`${path.relative(ROOT, file)}:${line} → "${text}"`);
    }
  }
  console.log(`\nFound ${count} hard-coded string(s).`);
}

if (require.main === module) {
  main();
}

module.exports = { collectStrings };
