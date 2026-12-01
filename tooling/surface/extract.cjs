#!/usr/bin/env node
// The externally visible surface of a built extension: what a researcher, an agent, or VS Code can call.
//   node tooling/surface/extract.cjs <extension root> <surface.json>
//   node tooling/surface/extract.cjs --compare <a.json> <b.json>
// Two builds with equal surfaces offer the same commands, settings, tools, CLIs, and installed skills.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const MANIFEST_FIELDS = ['name', 'displayName', 'description', 'version', 'publisher', 'engines', 'categories', 'activationEvents', 'main', 'contributes', 'extensionKind', 'capabilities'];
const CLIS = ['research-loop.cjs', 'research-maintenance.cjs', 'manuscript-writing.cjs'];
const OUT_FILES = (name) => !name.endsWith('.map');

function sha(content) { return crypto.createHash('sha256').update(content).digest('hex'); }

function walk(root, filter = () => true) {
  const files = {};
  if (!fs.existsSync(root)) return files;
  (function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (filter(entry.name)) files[path.relative(root, full)] = full;
    }
  })(root);
  return files;
}

function extract(ext) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'package.json'), 'utf8'));
  const surface = { manifest: Object.fromEntries(MANIFEST_FIELDS.filter((key) => key in manifest).map((key) => [key, manifest[key]])) };
  // Skills are copied byte for byte into every project; their exact content is the agents' instructions.
  surface.skills = Object.fromEntries(Object.entries(walk(path.join(ext, 'skills'))).map(([file, full]) => [file, sha(fs.readFileSync(full))]));
  // Bundles change bytes with every move; their names are what the skills, hooks, and manifest reference.
  surface.outFiles = Object.keys(walk(path.join(ext, 'out'), OUT_FILES)).sort();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-surface-'));
  try {
    surface.cliUsage = {};
    for (const cli of CLIS) {
      const result = spawnSync(process.execPath, [path.join(ext, 'out', cli)], { cwd: scratch, encoding: 'utf8' });
      surface.cliUsage[cli] = { status: result.status, stdout: result.stdout, stderr: result.stderr.split(scratch).join('<CWD>').split(fs.realpathSync(scratch)).join('<CWD>') };
    }
    const mcp = spawnSync(process.execPath, [path.join(ext, 'out', 'research-loop-mcp.cjs')], {
      cwd: scratch, encoding: 'utf8', timeout: 15_000,
      input: [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }].map((m) => JSON.stringify(m)).join('\n') + '\n',
    });
    surface.mcp = mcp.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  return surface;
}

function compare(a, b) {
  const diffs = [];
  const visit = (left, right, at) => {
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) visit(left[key], right[key], `${at}.${key}`);
    } else diffs.push({ at, a: left, b: right });
  };
  visit(a, b, 'surface');
  for (const diff of diffs.slice(0, 50)) console.log(`--- ${diff.at}\n  a: ${JSON.stringify(diff.a)?.slice(0, 400)}\n  b: ${JSON.stringify(diff.b)?.slice(0, 400)}`);
  console.log(diffs.length ? `${diffs.length} surface difference(s).` : 'Surfaces match.');
  return diffs.length;
}

const args = process.argv.slice(2);
if (args[0] === '--compare') process.exit(compare(JSON.parse(fs.readFileSync(args[1], 'utf8')), JSON.parse(fs.readFileSync(args[2], 'utf8'))) ? 1 : 0);
if (args.length !== 2) { console.error('Usage: extract.cjs <extension root> <surface.json> | --compare a.json b.json'); process.exit(2); }
const surface = extract(path.resolve(args[0]));
fs.writeFileSync(args[1], JSON.stringify(surface, null, 1));
console.log(`Surface: ${surface.manifest.contributes?.commands?.length ?? 0} commands, ${Object.keys(surface.skills).length} skill files, ${surface.outFiles.length} built files, ${surface.mcp[1]?.result?.tools?.length ?? 0} MCP tools.`);
