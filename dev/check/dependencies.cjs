#!/usr/bin/env node
// Dependency rules of the SEEK workspace (design review §7.2 and §4.3.3):
//  - the kernel imports no host (vscode), no app, no workflow, no capability, and no concrete domain;
//    a domain reaches the kernel only through the `@seek/domain` slot a profile fills, and the
//    workflows only through the `@seek/workflows` and `@seek/protocols` slots;
//  - workflows, capabilities, and domains build on the kernel only;
//  - shared packages (apps/shared/: the dashboard, the agent tools) build on those and on each other, never on an app;
//  - an app (apps/<name>: one product's entry, such as the VS Code extension) builds on everything below it and on no other app,
//    so each product stays independent; a domain is reached only through its slot;
//  - every package the workspace lists is checked, by its `seek.kind`;
//  - every `@seek/*` import is declared in the importing package's dependencies;
//  - inside the kernel, lower modules never import higher ones (LAYERS below).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const SOURCE = /\.(ts|tsx)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g;

/** Kernel modules from lowest to highest. A module may import its own layer and those below it. */
const LAYERS = [
  ['protocol'],
  ['host', 'store', 'executors'],
  ['contracts', 'library'],
  ['roles', 'teaching', 'controller'],
  ['operations', 'seek'],
];
/** Imports the layer rule still tolerates, each with the reason; empty once the kernel is layered. */
const KNOWN = new Map(Object.entries(JSON.parse(process.env.SEEK_KNOWN_LAYER_EXCEPTIONS || '{}')));

/**
 * What a package may import, by its kind (`seek.kind` in its package.json): the kernel only the
 * slots; a workflow, a capability, or a domain only the kernel; a shared package the kernel, the
 * workflows, the capabilities, and the other shared packages; an app the same, but no other app.
 * Both reach the domain only through its slot, never a concrete domain. Only a VS Code host
 * (`seek.host`) may import `vscode`. Every package of the workspace is found and checked, so a new
 * one needs no entry here.
 */
const KINDS = ['kernel', 'workflow', 'capability', 'domain', 'shared', 'app'];
const SLOTS = ['@seek/domain', '@seek/workflows', '@seek/protocols'];

function workspacePackages() {
  const patterns = fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8').split('\n')
    .map((line) => /^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/.exec(line)?.[1]).filter(Boolean);
  const dirs = patterns.flatMap((pattern) => pattern.endsWith('/*')
    ? (fs.existsSync(path.join(ROOT, pattern.slice(0, -2))) ? fs.readdirSync(path.join(ROOT, pattern.slice(0, -2)), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => `${pattern.slice(0, -2)}/${entry.name}`) : [])
    : [pattern]);
  return dirs.filter((dir) => fs.existsSync(path.join(ROOT, dir, 'package.json')))
    .map((dir) => ({ dir, manifest: JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')) }));
}

const found = workspacePackages();
const kindOf = new Map(found.map(({ manifest }) => [manifest.name, manifest.seek?.kind]));
const named = (kinds) => found.filter(({ manifest }) => kinds.includes(manifest.seek?.kind)).map(({ manifest }) => manifest.name);
const PACKAGES = Object.fromEntries(found.map(({ dir, manifest }) => {
  const kind = manifest.seek?.kind;
  const may = kind === 'kernel' ? SLOTS
    : kind === 'shared' ? [...named(['kernel', 'workflow', 'capability', 'shared']).filter((name) => name !== manifest.name), '@seek/domain']
    : kind === 'app' ? [...named(['kernel', 'workflow', 'capability', 'shared']), '@seek/domain']
    : ['@seek/kernel'];
  return [dir, { name: manifest.name, kind, may, forbid: kind === 'app' && manifest.seek?.host === 'vscode' ? [] : ['vscode'] }];
}));

function files(dir) {
  const list = [];
  if (!fs.existsSync(dir)) return list;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'out' || entry.name === 'skills') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) list.push(...files(full)); else if (SOURCE.test(entry.name)) list.push(full);
  }
  return list;
}

const layerOf = (module) => LAYERS.findIndex((layer) => layer.includes(module));
const kernelModule = (file) => path.relative(path.join(ROOT, 'kernel/src'), file).split(path.sep)[0].replace(SOURCE, '');

const problems = [];
let checked = 0;
for (const [dir, rule] of Object.entries(PACKAGES)) {
  if (!KINDS.includes(rule.kind)) { problems.push(`${dir}/package.json: seek.kind must be one of ${KINDS.join(', ')}`); continue; }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8'));
  const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }));
  for (const file of files(path.join(ROOT, dir))) {
    checked++;
    const text = fs.readFileSync(file, 'utf8');
    const where = path.relative(ROOT, file);
    for (const match of text.matchAll(IMPORT)) {
      const spec = match[2];
      const bare = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (rule.forbid.includes(bare)) problems.push(`${where}: ${rule.name} must not import ${bare}`);
      // Any package of the workspace, whatever its name (the VS Code extension's is `seek-math`).
      if (bare.startsWith('@seek/') || kindOf.has(bare)) {
        if (!rule.may.includes(bare)) problems.push(`${where}: ${rule.name} must not import ${bare}`);
        else if (bare !== '@seek/domain' && bare !== '@seek/workflows' && bare !== '@seek/protocols' && !declared.has(bare)) problems.push(`${where}: imports ${bare}, which ${dir}/package.json does not declare`);
      }
      if (dir === 'kernel' && spec.startsWith('.')) {
        const from = kernelModule(file);
        const to = kernelModule(path.resolve(path.dirname(file), spec));
        const a = layerOf(from); const b = layerOf(to);
        if (a < 0) problems.push(`${where}: kernel module ${from} has no layer`);
        else if (b > a) {
          const key = `${where} -> ${spec}`;
          if (!KNOWN.has(key)) problems.push(`${where}: kernel ${from} (layer ${a}) imports ${to} (layer ${b}) through ${spec}`);
        }
      }
    }
  }
}
for (const problem of problems) console.log(`DEPENDENCY ${problem}`);
console.log(`${checked} source files checked; ${problems.length} dependency problem(s).`);
process.exit(problems.length ? 1 : 0);
