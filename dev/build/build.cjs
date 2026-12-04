#!/usr/bin/env node
// The one product builder: a profile names the kernel, one domain, the workflows, the capabilities,
// and the apps; this assembles their bundles, skills, and assets into the host app and records what went in.
//   node dev/build/build.cjs --profile profiles/seek-math.json [--watch]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const esbuild = require(require.resolve('esbuild', { paths: [ROOT] }));

function option(name) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }
const isWatch = process.argv.includes('--watch');
const profileFile = path.resolve(option('profile') ?? path.join(ROOT, 'profiles/seek-math.json'));
const profile = JSON.parse(fs.readFileSync(profileFile, 'utf8'));

/** Every workspace package by name, with its directory and `seek` manifest. */
function workspacePackages() {
  const globs = fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8').split('\n').map((line) => line.match(/^\s*-\s*(.+?)\s*$/)?.[1]).filter(Boolean);
  const dirs = globs.flatMap((glob) => glob.endsWith('/*')
    ? fs.readdirSync(path.join(ROOT, glob.slice(0, -2)), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(glob.slice(0, -2), e.name))
    : [glob]);
  const packages = new Map();
  for (const dir of dirs) {
    const file = path.join(ROOT, dir, 'package.json');
    if (!fs.existsSync(file)) continue;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    packages.set(manifest.name, { name: manifest.name, version: manifest.version, dir: path.join(ROOT, dir), seek: manifest.seek ?? {} });
  }
  return packages;
}

const packages = workspacePackages();
/** The workflows (research processes the controller runs), then the capabilities (libraries the apps build on). */
const selected = [profile.kernel, profile.domain, ...(profile.workflows ?? []), ...(profile.capabilities ?? []), ...(profile.shared ?? []), ...(profile.apps ?? [])];
const problems = [];
for (const name of selected) if (!packages.has(name)) problems.push(`profile ${profile.id} names ${name}, which is not a workspace package`);
for (const name of selected) for (const need of packages.get(name)?.seek.requires ?? []) if (!selected.includes(need)) problems.push(`${name} requires ${need}, which profile ${profile.id} does not include`);
const listed = { domain: [profile.domain], workflow: profile.workflows ?? [], capability: profile.capabilities ?? [], shared: profile.shared ?? [], app: profile.apps ?? [] };
for (const [kind, names] of Object.entries(listed)) for (const name of names) {
  const pkg = packages.get(name);
  if (pkg && pkg.seek.kind !== kind) problems.push(`profile ${profile.id} lists ${name} as a ${kind}, but it is a ${pkg.seek.kind ?? 'kind-less'} package`);
}
for (const pkg of packages.values()) for (const field of ['controller', 'protocol']) {
  if (pkg.seek[field] && pkg.seek.kind !== 'workflow') problems.push(`${pkg.name} declares seek.${field}, which only a workflow package may`);
}
const host = path.join(ROOT, profile.host);
const hostPackage = [...packages.values()].find((p) => p.dir === host);
if (!hostPackage) problems.push(`host ${profile.host} is not a workspace package`);
if (problems.length) { console.error(problems.map((p) => `PROFILE ${p}`).join('\n')); process.exit(1); }

const out = path.join(host, 'out');
const included = selected.map((name) => packages.get(name));
const version = hostPackage.version;

/** Skills come from the kernel, the domain, the workflows, and the capabilities; each name is installed once. */
function assembleSkills() {
  const target = path.join(host, 'skills');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  const owner = new Map();
  for (const pkg of included) {
    if (!pkg.seek.skills) continue;
    const source = path.join(pkg.dir, pkg.seek.skills);
    for (const skill of fs.readdirSync(source, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
      if (owner.has(skill)) throw new Error(`Skill ${skill} is provided by both ${owner.get(skill)} and ${pkg.name}.`);
      owner.set(skill, pkg.name);
      fs.cpSync(path.join(source, skill), path.join(target, skill), { recursive: true });
    }
  }
  for (const skill of owner.keys()) fillSkill(path.join(target, skill), skill);
  return Object.fromEntries([...owner.entries()].sort());
}

/**
 * A skill's text may name what the profile decides: `{{word}}` takes the domain's word
 * (domain WORDS, e.g. `{{evidence}}` → proof; `{{product}}` its product name), and
 * `{{fragment:name}}` takes the fragments the profile's packages give for this skill
 * (`seek.skillFragments/<skill>/<name>.md`), in profile order. A fragment on a line of its own
 * replaces the line (no fragment: the line goes); one inside a line is inserted without the final
 * newline of each package's text.
 */
function fillSkill(dir, skill) {
  const words = domainWords();
  const fragments = (name) => included.map((pkg) => pkg.seek.skillFragments && path.join(pkg.dir, pkg.seek.skillFragments, skill, `${name}.md`))
    .filter((file) => file && fs.existsSync(file)).map((file) => fs.readFileSync(file, 'utf8'));
  // Inside a line, each package's text loses its final newline before they are joined, so two packages never break the line.
  const fill = (text) => text
    .replace(/^\{\{fragment:([a-z0-9-]+)\}\}\n/gm, (_match, name) => fragments(name).join(''))
    .replace(/\{\{fragment:([a-z0-9-]+)\}\}/g, (_match, name) => fragments(name).map((part) => part.replace(/\n$/, '')).join(''))
    .replace(/\{\{([a-zA-Z]+)\}\}/g, (match, name) => (name in words ? String(words[name]) : match));
  (function visit(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.(md|ya?ml)$/.test(entry.name)) { const text = fs.readFileSync(full, 'utf8'); const filled = fill(text); if (filled !== text) fs.writeFileSync(full, filled); }
    }
  })(dir);
}

/** The domain's words, from its module: WORDS, the product name, and the first names of its roles. */
let words;
function domainWords() {
  if (words) return words;
  const built = esbuild.buildSync({ entryPoints: [domainEntry], bundle: true, write: false, platform: 'node', format: 'cjs', absWorkingDir: ROOT, logLevel: 'silent' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  const domain = module.exports;
  const base = {
    ...domain.WORDS, product: domain.PRODUCT_NAME, auxiliary: domain.AUXILIARY_TYPES[0], tentative: domain.TENTATIVE_TYPE, committed: domain.COMMITTED_TYPES[0],
    // The idea kinds the loop gives a role (protocol/domain.ts), e.g. `{{doubtIdea}}` → risk.
    defaultIdea: domain.DEFAULT_IDEA_KIND, questionIdea: domain.QUESTION_IDEA_KIND, doubtIdea: domain.DOUBT_IDEA_KIND, tentativeIdea: domain.TENTATIVE_IDEA_KIND, promotedIdea: domain.PROMOTED_IDEA_KIND,
  };
  // `{{Evidence}}` is the word capitalized, to start a sentence.
  const capital = Object.fromEntries(Object.entries(base).filter(([, value]) => typeof value === 'string').map(([key, value]) => [key[0].toUpperCase() + key.slice(1), value[0].toUpperCase() + value.slice(1)]));
  words = { ...base, ...capital };
  return words;
}

/** The domain slot: kernel code imports `@seek/domain`, and the profile decides which domain fills it. */
const domainEntry = path.join(packages.get(profile.domain).dir, 'src/index.ts');
const alias = fs.existsSync(domainEntry) ? { '@seek/domain': domainEntry } : {};

/**
 * The two slots the profile's workflows fill, in profile order: kernel code imports
 * `@seek/workflows` (each package's `seek.controller` export, a Workflow), and kernel protocol code
 * `@seek/protocols` (each `seek.protocol` export, a WorkflowProtocol: pure, so the webview reads it
 * as the controller does). The slot modules are written beside the profile, so typecheck and tests
 * read the same ones. Only workflow packages fill them: a capability is a library the kernel never reaches.
 */
const workflowPackages = (profile.workflows ?? []).map((name) => packages.get(name));
function writeSlot(slot, field, constant, type, from) {
  const filled = workflowPackages.filter((pkg) => pkg.seek[field]);
  const lines = [
    `// The \`${slot}\` slot of the ${profile.id} profile, in profile order.`,
    `// Generated from profiles/${profile.id}.json by dev/build/build.cjs; do not edit.`,
    ...filled.map((pkg) => `import { ${pkg.seek[field].export} } from '${pkg.name}${field === 'controller' ? '' : `/${pkg.seek[field].entry.replace(/^src\//, '').replace(/\.ts$/, '')}`}';`),
    `import type { ${type} } from '${from}';`,
    '',
    `export const ${constant}: readonly ${type}[] = [${filled.map((pkg) => pkg.seek[field].export).join(', ')}];`,
    '',
  ];
  const file = path.join(ROOT, 'profiles', `${profile.id}.${slot.replace('@seek/', '')}.ts`);
  const text = lines.join('\n');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  return file;
}
alias['@seek/workflows'] = writeSlot('@seek/workflows', 'controller', 'WORKFLOWS', 'Workflow', '@seek/kernel/controller/workflows');
alias['@seek/protocols'] = writeSlot('@seek/protocols', 'protocol', 'PROTOCOLS', 'WorkflowProtocol', '@seek/kernel/protocol/workflows');

function bundleConfigs() {
  const configs = [];
  for (const pkg of included) {
    for (const [name, spec] of Object.entries(pkg.seek.bundles ?? {})) {
      const options = typeof spec === 'string' ? { entry: spec } : spec;
      // `own`: into the package's own out/ (a product of its own, such as the Antigravity plugin), not the host's.
      const target = options.own ? path.join(pkg.dir, 'out') : out;
      // `alias`: modules this bundle takes from the package instead (a module path to a file of the package).
      const own = Object.fromEntries(Object.entries(options.alias ?? {}).map(([name, file]) => [name, path.join(pkg.dir, file)]));
      const base = {
        entryPoints: [path.join(pkg.dir, options.entry)], bundle: true, format: 'cjs', platform: 'node', mainFields: ['module', 'main'],
        absWorkingDir: ROOT, alias: { ...alias, ...own }, metafile: true, logLevel: 'warning',
        // Stamped on approvals and shared research records as extension_version.
        define: { __EXTENSION_VERSION__: JSON.stringify(version) },
      };
      if (options.platform === 'browser') {
        configs.push({ ...base, entryPoints: [path.join(pkg.dir, options.entry)], outdir: path.join(target, path.dirname(name)), entryNames: path.basename(name), format: 'iife', platform: 'browser', mainFields: undefined, sourcemap: true, minify: !isWatch,
          define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.eot': 'file' } });
      } else {
        configs.push({ ...base, outfile: path.join(target, name), external: options.external, sourcemap: options.sourcemap ?? false });
      }
    }
  }
  return configs;
}

/** Every bundled source file must belong to a package this profile selected (third-party code and the generated slot are fine). */
function checkInputs(metafiles) {
  const dirs = included.map((pkg) => pkg.dir + path.sep);
  const strays = new Set();
  for (const meta of metafiles) for (const input of Object.keys(meta.inputs)) {
    const full = path.resolve(ROOT, input);
    if (full.includes(`${path.sep}node_modules${path.sep}`)) continue;
    if (full === alias['@seek/workflows'] || full === alias['@seek/protocols']) continue; // the slot modules this build generated from the profile
    if (!dirs.some((dir) => full.startsWith(dir))) strays.add(path.relative(ROOT, full));
  }
  if (strays.size) throw new Error(`Bundles of profile ${profile.id} include code from outside it:\n${[...strays].map((s) => `  ${s}`).join('\n')}`);
}

function copyAssets() {
  for (const pkg of included) for (const asset of pkg.seek.assets ?? []) {
    const from = asset.package ? path.join(path.dirname(require.resolve(`${asset.package}/package.json`, { paths: [pkg.dir] })), asset.from) : path.join(pkg.dir, asset.from);
    const to = path.join(host, asset.to);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

function git(args) { try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return undefined; } }
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Build provenance (ARCH-013): which source, profile, packages, and payload a build carries. */
function writeProvenance(skills, metafiles) {
  const status = git(['status', '--porcelain']);
  const files = [];
  // The host's own payload; a package's own product (the Antigravity plugin) records its build where it is packaged.
  for (const meta of metafiles) for (const output of Object.keys(meta.outputs)) if (!output.endsWith('.map') && path.resolve(ROOT, output).startsWith(host + path.sep)) files.push(path.resolve(ROOT, output));
  const record = {
    profile: profile.id, sourceCommit: git(['rev-parse', 'HEAD']) ?? 'unknown', dirty: status === undefined ? 'unknown' : status.length > 0,
    packages: included.map((pkg) => ({ name: pkg.name, version: pkg.version, kind: pkg.seek.kind })),
    skills,
    bundles: files.sort().map((file) => ({ file: path.relative(host, file), sha256: sha(file) })),
  };
  fs.writeFileSync(path.join(host, 'seek-build.json'), JSON.stringify(record, null, 2) + '\n');
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  copyAssets();
  const skills = assembleSkills();
  const configs = bundleConfigs();
  if (isWatch) {
    const contexts = await Promise.all(configs.map((config) => esbuild.context(config)));
    await Promise.all(contexts.map((context) => context.watch()));
    console.log('Watching for changes...');
    return;
  }
  const results = await Promise.all(configs.map((config) => esbuild.build(config)));
  const metafiles = results.map((result) => result.metafile);
  checkInputs(metafiles);
  writeProvenance(skills, metafiles);
  console.log(`Build complete (${profile.id}: ${included.length} packages, ${configs.length} bundles, ${Object.keys(skills).length} skills).`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
