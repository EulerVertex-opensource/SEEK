#!/usr/bin/env node
// The kernel is domain-general: its code names no domain's objects and no workflow's steps.
// This scans the kernel's identifiers and string literals (comments are free prose) for the words
// of SEEK-MATH, of the proof workflow, and of the manuscript's format, and reports each use.
//   node tooling/check/vocabulary.cjs [--list]
// Words a domain or workflow owns reach the kernel only through the `@seek/domain` slot and the
// workflows' registrations (README.md, Architecture).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const ts = require(require.resolve('typescript', { paths: [ROOT] }));

/**
 * Domain words (SEEK-MATH's object types and subject) and the proof workflow's words,
 * matched against whole words: identifiers split at case changes and underscores, text at
 * non-letters. A word ending in `*` matches as a prefix (`falsif*`: falsify, falsified, ...).
 */
const WORDS = [
  'theorem*', 'lemma*', 'proposition*', 'corollar*', 'conjecture*', 'counterexample*', 'construction*',
  'proof*', 'prove', 'proves', 'prover*', 'proving', 'proved', 'proven', 'provable', 'mathemat*', 'math',
  'falsif*', 'route*', 'routing', 'reduction*', 'seek-math',
  // The manuscript's format and its host: the manuscript and sync capabilities own them.
  'latex*', 'overleaf*', 'tex',
];
/**
 * Where a word may stay, and why. Each entry is a path (prefix) and the words it may use.
 * Kept short on purpose: an entry here is a debt the design note names.
 */
const ALLOWED = [
  // Migrations read and rewrite projects written by earlier versions; their words are those versions'.
  { path: 'kernel/src/store/SchemaMigration.ts', words: WORDS },
  { path: 'kernel/src/store/DefinitionMigration.ts', words: WORDS },
  // The names files on disk keep (protocol/stored.ts), read and written through this table only.
  { path: 'kernel/src/protocol/stored.ts', words: WORDS },
  // remark-math parses `$...$` notation, which every domain's Markdown may use.
  { path: 'kernel/src/store/ResearchInterlinks.ts', words: ['math'] },
];

/** The words of an identifier or a text, lower case: `proofDigest` → proof, digest; `SEEK-MATH` → seek-math, seek, math. */
function tokens(text) {
  const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  const out = split.toLowerCase().split(/[^a-z-]+/).filter(Boolean);
  return out.flatMap((word) => word.includes('-') ? [word, ...word.split('-').filter(Boolean)] : [word]);
}

function words(text) {
  const found = new Set();
  for (const token of tokens(text)) {
    for (const word of WORDS) {
      if (word.endsWith('*') ? token.startsWith(word.slice(0, -1)) : token === word) found.add(word);
    }
  }
  return [...found];
}

/**
 * The words of a result's evidence as SEEK-MATH stores it (`proof`, `proof_digest`): a data field of
 * a file on disk keeps its stored name (protocol/stored.ts), so a field may use these; a function,
 * a variable, a type, and every text say evidence or take the domain's words.
 */
const STORED_WORDS = new Set(['proof*', 'prove', 'proves', 'proving', 'proved', 'proven', 'provable']);

/** An identifier that names a data field: a property read or written, a property of a type, or a key of an object literal. */
function isField(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodSignature(parent)) && parent.name === node) return !ts.isMethodSignature(parent);
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  return false;
}

function scan(file) {
  const rel = path.relative(ROOT, file);
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const allowed = new Set(ALLOWED.filter((entry) => rel.startsWith(entry.path)).flatMap((entry) => entry.words));
  const hits = [];
  const reportField = (node, text) => {
    for (const word of words(text)) {
      if (allowed.has(word) || STORED_WORDS.has(word)) continue;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      hits.push({ file: rel, line: line + 1, kind: 'field', word, text });
    }
  };
  const report = (node, text, kind) => {
    for (const word of words(text)) {
      if (allowed.has(word)) continue;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      hits.push({ file: rel, line: line + 1, kind, word, text: text.length > 90 ? `${text.slice(0, 87)}...` : text });
    }
  };
  (function visit(node) {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      // `Math.min` and friends are JavaScript's, not the domain's.
      const parent = node.parent;
      if (node.text === 'Math' && parent && ts.isPropertyAccessExpression(parent) && parent.expression === node) { /* JavaScript's */ }
      else if (isField(node)) reportField(node, node.text);
      else report(node, node.text, 'name');
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) report(node, node.text, 'text');
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) report(node, node.text, 'text');
    ts.forEachChild(node, visit);
  })(source);
  return hits;
}

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/**
 * The kernel's skills: their prose takes the domain's words through `{{word}}` placeholders, which
 * the build fills (tooling/build/build.cjs). Code spans are commands and stored values, not prose.
 */
function scanSkill(file) {
  const rel = path.relative(ROOT, file);
  const hits = [];
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    const prose = line.replace(/`[^`]*`/g, ' ').replace(/\{\{[a-zA-Z:-]+\}\}/g, ' ');
    for (const word of words(prose)) hits.push({ file: rel, line: index + 1, kind: 'skill', word, text: line.trim().slice(0, 90) });
  });
  return hits;
}
const skillFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? skillFiles(full) : /\.(md|ya?ml)$/.test(entry.name) ? [full] : [];
});

const hits = [...files(path.join(ROOT, 'kernel/src')).flatMap(scan), ...skillFiles(path.join(ROOT, 'kernel/skills')).flatMap(scanSkill)];
if (process.argv.includes('--list')) for (const hit of hits) console.log(`${hit.file}:${hit.line} ${hit.kind} [${hit.word}] ${hit.text}`);
const byFile = new Map();
for (const hit of hits) byFile.set(hit.file, (byFile.get(hit.file) ?? 0) + 1);
if (process.argv.includes('--files')) for (const [file, count] of [...byFile].sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(5)} ${file}`);
console.log(`${hits.length} domain or workflow word(s) in kernel code.`);
process.exit(hits.length ? 1 : 0);
