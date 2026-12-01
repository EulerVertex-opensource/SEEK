#!/usr/bin/env node
// The behavior-preserving phases may move code, never change what the tests assert.
// Compares every test file with its copy in a baseline checkout: after replacing module and
// build-output paths with a placeholder, the files must be identical line for line.
//   node tooling/check/tests-unchanged.cjs <baseline checkout>
'use strict';
const fs = require('fs');
const path = require('path');

const baseline = process.argv[2];
if (!baseline) { console.error('Usage: tests-unchanged.cjs <baseline checkout with tests/>'); process.exit(2); }
const ROOT = path.resolve(__dirname, '../..');
const PATH_LITERAL = /(['"])(?:\.\.\/)?(?:src|webview-src|out|skills|kernel|workflows|capabilities|domains|apps)(?:\/[^'"]*)?\1/g;
const normalize = (text) => text.replace(PATH_LITERAL, '<PATH>');

let problems = 0;
const baseFiles = fs.readdirSync(path.join(baseline, 'tests')).filter((f) => f.endsWith('.cjs'));
const currentFiles = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.cjs'));
for (const file of baseFiles) {
  if (!currentFiles.includes(file)) { console.log(`REMOVED ${file} (needs a recorded hand-over)`); problems++; continue; }
  const a = normalize(fs.readFileSync(path.join(baseline, 'tests', file), 'utf8')).split('\n');
  const b = normalize(fs.readFileSync(path.join(ROOT, 'tests', file), 'utf8')).split('\n');
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) { console.log(`CHANGED ${file}:${i + 1}\n  was: ${a[i]}\n  now: ${b[i]}`); problems++; break; }
  }
}
const added = currentFiles.filter((f) => !baseFiles.includes(f));
console.log(`${baseFiles.length} baseline test files checked; ${added.length} added (${added.join(', ') || 'none'}); ${problems} changed beyond module paths.`);
process.exit(problems ? 1 : 0);
