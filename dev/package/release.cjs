#!/usr/bin/env node
// The product's release files, under fixed names, so that
// https://github.com/EulerVertex-opensource/SEEK/releases/latest/download/<name> always finds them:
//   seek-math-vscode.vsix       SEEK-MATH for VS Code: the extension
//   seek-math-antigravity.zip   SEEK-MATH for the Antigravity App: the plugin (its plugin folder's contents)
//   SHA256SUMS
// Nothing else: how to install them is INSTALL.md, and the examples stay in the repository.
// Both products carry one version, the one every package.json, CITATION.cff, the README's citation and
// the changelog's newest section give; the release's tag is v<version>.
//
//   node dev/package/release.cjs             development builds, in dist/release
//   node dev/package/release.cjs --release   the release builds, from a clean working tree only
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'dist/release');
const release = process.argv.includes('--release');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...options });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const stated = [
  ...spawnSync('git', ['ls-files', 'package.json', '*/package.json'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    .map((file) => [file, JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')).version]),
  ['CITATION.cff', /^version:\s*(\S+)/m.exec(fs.readFileSync(path.join(ROOT, 'CITATION.cff'), 'utf8'))?.[1]],
  ['README.md (citation)', /version\s*=\s*\{([^}]+)\}/.exec(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'))?.[1]],
  ['apps/vscode/CHANGELOG.md (newest section)', /^## (\S+)/m.exec(fs.readFileSync(path.join(ROOT, 'apps/vscode/CHANGELOG.md'), 'utf8'))?.[1]],
];
const wrong = stated.filter(([, value]) => value !== version);
if (wrong.length) {
  console.error(`The root package.json says ${version}; these do not:`);
  for (const [where, value] of wrong) console.error(`  ${where}: ${value}`);
  process.exit(1);
}

run(process.execPath, [path.join(ROOT, 'dev/package/vsix.cjs'), ...(release ? ['--release'] : [])]);
run(process.execPath, [path.join(ROOT, 'dev/package/antigravity.cjs'), ...(release ? ['--release'] : [])]);

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/vscode/package.json'), 'utf8'));
const vsix = path.join(ROOT, 'apps/vscode', `${manifest.name}${release ? '' : '-dev'}-${manifest.version}.vsix`);
if (!fs.existsSync(vsix)) { console.error(`The VSIX is missing: ${vsix}`); process.exit(1); }

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(vsix, path.join(OUT, 'seek-math-vscode.vsix'));
// A zip opens everywhere, Windows included. -X: no macOS extra attributes.
run('zip', ['-qrX', path.join(OUT, 'seek-math-antigravity.zip'), '.'], { cwd: path.join(ROOT, 'apps/antigravity/dist/seek-math') });

const names = fs.readdirSync(OUT).sort();
const sums = names.map((name) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(OUT, name))).digest('hex')}  ${name}`);
fs.writeFileSync(path.join(OUT, 'SHA256SUMS'), `${sums.join('\n')}\n`);

console.log(`\n${release ? 'Release' : 'Development'} files of SEEK-MATH ${manifest.version} in ${path.relative(process.cwd(), OUT) || '.'}:`);
for (const name of [...names, 'SHA256SUMS']) console.log(`  ${name}`);
console.log(`Upload them to the GitHub release v${manifest.version} and publish it (not as a draft), so that`);
console.log('releases/latest/download/<name> finds them. INSTALL.md says how an agent installs them.');
