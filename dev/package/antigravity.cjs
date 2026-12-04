#!/usr/bin/env node
// Package the Antigravity App plugin: SEEK-MATH's dashboard in the App's side pane (a sidecar that
// runs the dashboard's back end, apps/shared/dashboard, on AntigravityHost; see apps/antigravity).
//   node dev/package/antigravity.cjs             a development build in apps/antigravity/dist/seek-math
//   node dev/package/antigravity.cjs --install   the same, then copied to ~/.gemini/config/plugins/seek-math
//   node dev/package/antigravity.cjs --release   from a clean working tree only
// The App finds a plugin folder by itself; restart its sidecar (or the App) to load a new build.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const VSCODE = path.join(ROOT, 'apps/vscode');
const PLUGIN = path.join(ROOT, 'apps/antigravity');
const NAME = 'seek-math';
const SIDECAR = 'dashboard';
const release = process.argv.includes('--release');
const install = process.argv.includes('--install');

function git(args) { try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return undefined; } }
const commit = git(['rev-parse', '--short', 'HEAD']) ?? 'unknown';
const status = git(['status', '--porcelain']);
const dirty = status === undefined || status.length > 0;
if (release && dirty) { console.error('A release is packaged from a clean working tree; commit or stash your changes first.'); process.exit(1); }

const build = spawnSync(process.execPath, [path.join(ROOT, 'dev/build/build.cjs'), '--profile', path.join(ROOT, 'profiles/seek-math.json')], { cwd: ROOT, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const manifest = JSON.parse(fs.readFileSync(path.join(VSCODE, 'package.json'), 'utf8'));
const dist = path.join(PLUGIN, 'dist', NAME);
fs.rmSync(dist, { recursive: true, force: true });
const sidecar = path.join(dist, 'sidecars', SIDECAR);
const ext = path.join(sidecar, 'ext');
fs.mkdirSync(ext, { recursive: true });

const copy = (from, to, filter) => fs.cpSync(from, to, { recursive: true, filter: filter ?? (() => true) });
// The built files the dashboard uses, as the VSIX has them: the page and the agent scripts (out/), the
// skills, the icon. The build puts them in apps/vscode/out; VS Code's own entry point stays out.
copy(path.join(VSCODE, 'out'), path.join(ext, 'out'), (file) => !/\.map$/.test(file) && !/[/\\]extension\.js$/.test(file));
copy(path.join(VSCODE, 'skills'), path.join(ext, 'skills'));
copy(path.join(VSCODE, 'media'), path.join(ext, 'media'));
for (const file of ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md']) if (fs.existsSync(path.join(VSCODE, file))) fs.copyFileSync(path.join(VSCODE, file), path.join(ext, file));
for (const file of ['sidecar.cjs', 'host.cjs', 'bridge.js']) fs.copyFileSync(path.join(PLUGIN, 'out', file), path.join(sidecar, file));
copy(path.join(PLUGIN, 'plugin'), dist);
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
fs.copyFileSync(path.join(VSCODE, 'media/icon.png'), path.join(dist, 'assets/logo.png'));

const display = release ? manifest.displayName : `${manifest.displayName} (Dev ${commit}${dirty ? '+' : ''})`;
const plugin = {
  name: NAME,
  displayName: display,
  description: 'Mathematical research with AI agents, run as an engineering project: claims, proofs, and reviews as versioned files in Git. The SEEK-MATH dashboard opens in the side pane.',
  version: manifest.version,
  logo: 'assets/logo.png',
  author: { name: manifest.author?.name ?? manifest.publisher },
  homepage: manifest.homepage,
  repository: manifest.repository?.url,
  suggestedPrompts: [
    'Open the SEEK-MATH dashboard for this project',
    '/research-loop prove the main result in main.tex',
    'Explain the verified results of this project to me',
  ],
};
fs.writeFileSync(path.join(dist, 'plugin.json'), JSON.stringify(plugin, null, 2) + '\n');
fs.writeFileSync(path.join(sidecar, 'sidecar.json'), JSON.stringify({
  command: 'node',
  args: ['sidecar.cjs'],
  restart_policy: 'always',
  display_name: manifest.displayName,
  description: 'The SEEK-MATH dashboard for this conversation\'s project: the research loop, results, approvals, the manuscript, and settings.',
  has_web_ui: true,
  ui_config: { display_name: manifest.displayName, views: [{ path: '/ui.html', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', title: manifest.displayName }] },
}, null, 2) + '\n');

// What went in (as the VSIX's seek-build.json records it).
const files = [];
(function walk(folder) { for (const entry of fs.readdirSync(folder, { withFileTypes: true })) { const full = path.join(folder, entry.name); if (entry.isDirectory()) walk(full); else files.push(full); } })(dist);
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
fs.writeFileSync(path.join(dist, 'seek-build.json'), JSON.stringify({ product: 'antigravity-plugin', version: manifest.version, sourceCommit: git(['rev-parse', 'HEAD']) ?? 'unknown', dirty, files: files.filter((file) => /\.(cjs|js)$/.test(file)).map((file) => ({ file: path.relative(dist, file), sha256: sha(file) })).sort((a, b) => a.file.localeCompare(b.file)) }, null, 2) + '\n');

console.log(`\nAntigravity plugin ${display} ${manifest.version}: ${path.relative(process.cwd(), dist)}`);
if (install) {
  const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', NAME);
  fs.rmSync(target, { recursive: true, force: true });
  copy(dist, target);
  console.log(`Installed: ${target}\nIn the Antigravity App, open Customizations > Plugins > ${manifest.displayName}, turn its sidecar on if asked, then open SEEK-MATH from the side pane's + menu.`);
} else {
  console.log(`Install: node dev/package/antigravity.cjs --install   (or copy the folder to ~/.gemini/config/plugins/${NAME})`);
}
