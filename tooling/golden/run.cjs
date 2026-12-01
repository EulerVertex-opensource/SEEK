#!/usr/bin/env node
// Run the golden scenarios against one built extension and record every output and file tree.
//   node tooling/golden/run.cjs <extension root with out/ and skills/> <record.json>
//   node tooling/golden/run.cjs --compare <a.json> <b.json>
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { scenarios } = require('./scenario.cjs');

const PRELOAD = path.join(__dirname, 'deterministic.cjs');
const START = Date.parse('2026-01-01T00:00:00Z');
const GIT_ENV = { GIT_AUTHOR_NAME: 'Golden', GIT_AUTHOR_EMAIL: 'golden@example.invalid', GIT_COMMITTER_NAME: 'Golden', GIT_COMMITTER_EMAIL: 'golden@example.invalid', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function normalizer(roots) {
  const pairs = roots.flatMap(([from, to]) => { const real = fs.existsSync(from) ? fs.realpathSync(from) : from; return real === from ? [[from, to]] : [[real, to], [from, to]]; })
    .sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let value = String(text ?? '');
    for (const [from, to] of pairs) value = value.split(from).join(to);
    // Stack frames name bundle lines, which move whenever code moves.
    return value.replace(/^\s+at .*$/gm, '    at <frame>');
  };
}

function tree(root, normalize) {
  const files = {};
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const raw = fs.readFileSync(full);
        const text = normalize(raw.toString('utf8'));
        files[path.relative(root, full)] = raw.length <= 64 * 1024 ? text : `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
      }
    }
  })(root);
  return files;
}

function runScenario(name, steps, ext, work) {
  const root = path.join(work, 'project');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const normalize = normalizer([[root, '<ROOT>'], [ext, '<EXT>'], [path.dirname(PRELOAD), '<TOOL>']]);
  const sub = (value) => JSON.parse(JSON.stringify(value).split('<ROOT>').join(root));
  const records = [];
  steps.forEach((step, index) => {
    const env = { ...process.env, ...GIT_ENV, SEEK_GOLDEN_NOW: String(START + (index + 1) * 60_000), SEEK_GOLDEN_SEED: String(index + 1), NO_COLOR: '1', FORCE_COLOR: '0' };
    delete env.CLAUDE_PROJECT_DIR; delete env.CODEX_HOME;
    const node = (script, args, input) => spawnSync(process.execPath, ['--require', PRELOAD, path.join(ext, 'out', script), ...args], { cwd: root, env, input, encoding: 'utf8', timeout: 30_000 });
    let result; let label;
    if (step.write) {
      for (const [file, content] of Object.entries(step.write)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), content); }
      label = `write ${Object.keys(step.write).join(' ')}`;
    } else if (step.remove) {
      for (const file of step.remove) fs.rmSync(path.join(root, file), { force: true });
      label = `remove ${step.remove.join(' ')}`;
    } else if (step.git) {
      result = spawnSync('git', step.git, { cwd: root, env, encoding: 'utf8' }); label = `git ${step.git.join(' ')}`;
    } else if (step.loop) {
      result = node('research-loop.cjs', [...step.loop, '--project', root], step.input); label = `research-loop ${step.loop.join(' ')}`;
    } else if (step.maint) {
      result = node('research-maintenance.cjs', [...step.maint, '--project', root], step.input); label = `research-maintenance ${step.maint.join(' ')}`;
    } else if (step.ms) {
      result = node('manuscript-writing.cjs', [...step.ms, '--project', root], step.input); label = `manuscript-writing ${step.ms.join(' ')}`;
    } else if (step.hook) {
      result = node('research-loop.cjs', ['hook', step.hook], JSON.stringify(sub({ cwd: root, ...step.input }))); label = `hook ${step.hook}`;
    } else if (step.mcp) {
      // The server answers concurrent requests in any order; one request per process keeps the run deterministic.
      const [init, ...calls] = sub(step.mcp);
      const parts = calls.map((call) => node('research-loop-mcp.cjs', [], `${JSON.stringify(init)}\n${JSON.stringify(call)}\n`));
      result = { status: parts.find((part) => part.status !== 0)?.status ?? 0, signal: null, stdout: parts.map((part) => part.stdout).join(''), stderr: parts.map((part) => part.stderr).join(''), error: parts.find((part) => part.error)?.error };
      label = `mcp ${step.mcp.map((m) => m.params?.name ?? m.method).join(' ')}`;
    } else throw new Error(`Unknown step ${JSON.stringify(step)}`);
    if (result && /<TOOL>\/deterministic\.cjs|deterministic\.cjs:\d+/.test(normalize(result.stderr))) throw new Error(`The deterministic preload failed at ${label}:\n${result.stderr}`);
    const record = { index, label };
    if (result) Object.assign(record, { status: result.status, signal: result.signal, stdout: normalize(result.stdout), stderr: normalize(result.stderr), error: result.error ? String(result.error.code ?? result.error.message) : undefined });
    record.tree = tree(root, normalize);
    records.push(record);
  });
  return { name, records };
}

function compare(a, b, limit = 40) {
  const diffs = [];
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const left = a[name]?.records ?? []; const right = b[name]?.records ?? [];
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const l = left[i] ?? {}; const r = right[i] ?? {};
      for (const key of ['label', 'status', 'signal', 'stdout', 'stderr', 'error']) if (JSON.stringify(l[key]) !== JSON.stringify(r[key])) diffs.push({ scenario: name, step: i, label: l.label ?? r.label, field: key, a: l[key], b: r[key] });
      const files = new Set([...Object.keys(l.tree ?? {}), ...Object.keys(r.tree ?? {})]);
      for (const file of files) if ((l.tree ?? {})[file] !== (r.tree ?? {})[file]) diffs.push({ scenario: name, step: i, label: l.label ?? r.label, field: `file ${file}`, a: (l.tree ?? {})[file], b: (r.tree ?? {})[file] });
    }
  }
  for (const diff of diffs.slice(0, limit)) {
    console.log(`--- ${diff.scenario} step ${diff.step} (${diff.label}) ${diff.field}`);
    console.log(`  a: ${String(diff.a).slice(0, 600)}`);
    console.log(`  b: ${String(diff.b).slice(0, 600)}`);
  }
  console.log(diffs.length ? `${diffs.length} difference(s).` : 'No differences.');
  return diffs.length;
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--compare') {
    process.exit(compare(JSON.parse(fs.readFileSync(args[1], 'utf8')), JSON.parse(fs.readFileSync(args[2], 'utf8'))) ? 1 : 0);
  }
  const [extArg, outFile] = args;
  if (!extArg || !outFile) { console.error('Usage: run.cjs <extension root> <record.json> | --compare a.json b.json'); process.exit(2); }
  const ext = path.resolve(extArg);
  const work = process.env.SEEK_GOLDEN_WORK || path.join(os.tmpdir(), 'seek-golden');
  const result = {};
  for (const [name, steps] of Object.entries(scenarios)) result[name] = runScenario(name, steps, ext, work);
  fs.writeFileSync(outFile, JSON.stringify(result, null, 1));
  const total = Object.values(result).reduce((sum, s) => sum + s.records.length, 0);
  console.log(`Recorded ${total} steps from ${ext} into ${outFile}.`);
}

main();
