#!/usr/bin/env node
// Package the VS Code extension as a .vsix.
//   node tooling/package/vsix.cjs             a development build: <publisher>.seek-math-dev, "SEEK-MATH (Dev)"
//   node tooling/package/vsix.cjs --release   the release: <publisher>.seek-math, from a clean working tree only
// A development build has its own extension ID, so it never replaces or passes for a release.
// Uninstall one before installing the other: both contribute the same commands.
// The manifest is changed only while vsce runs and is restored afterwards.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const HOST = path.join(ROOT, 'apps/vscode');
const MANIFEST = path.join(HOST, 'package.json');
const release = process.argv.includes('--release');

function git(args) {
  try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return undefined; }
}
const commit = git(['rev-parse', '--short', 'HEAD']) ?? 'unknown';
const status = git(['status', '--porcelain']);
const dirty = status === undefined || status.length > 0;

if (release && dirty) {
  console.error('A release is packaged from a clean working tree; commit or stash your changes first.');
  process.exit(1);
}

// Build first, from the real manifest: the profile names the host by its package name, which a development build changes.
const build = spawnSync(process.execPath, [path.join(ROOT, 'tooling/build/build.cjs'), '--profile', path.join(ROOT, 'profiles/seek-math.json')], { cwd: ROOT, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const original = fs.readFileSync(MANIFEST, 'utf8');
const manifest = JSON.parse(original);
// vsce would rebuild through this script, and that build would read the changed manifest.
delete manifest.scripts['vscode:prepublish'];
if (!release) {
  manifest.name = `${manifest.name}-dev`;
  manifest.displayName = `${manifest.displayName} (Dev)`;
  manifest.description = `Development build ${commit}${dirty ? ' with uncommitted changes' : ''}. ${manifest.description}`;
  manifest.preview = true;
}
const file = path.join(HOST, `${manifest.name}-${manifest.version}.vsix`);

let restored = false;
function restore() { if (!restored) { fs.writeFileSync(MANIFEST, original); restored = true; } }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { restore(); process.exit(130); });

let code = 1;
try {
  fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  const vsce = path.join(path.dirname(require.resolve('@vscode/vsce/package.json', { paths: [ROOT] })), 'vsce');
  // esbuild already bundles every dependency into out/, and vsce cannot follow pnpm's symlinked node_modules.
  const run = spawnSync(process.execPath, [vsce, 'package', '--no-dependencies', '--out', file], { cwd: HOST, stdio: 'inherit' });
  code = run.status ?? 1;
} finally {
  restore();
}
if (code === 0) {
  console.log(`\n${release ? 'Release' : 'Development build'}: ${manifest.publisher}.${manifest.name} ${manifest.version} (${commit}${dirty ? ', uncommitted changes' : ''})`);
  console.log(`Install: code --install-extension ${path.relative(process.cwd(), file)}`);
}
process.exit(code);
