// Workflows (design review §7.2): the profile fills the `@seek/workflows` slot; the Controller
// installs each workflow's sections and stages, and refuses a profile that lacks what the kernel needs.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

function load(file, alias = {}) {
  const built = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'], alias, logLevel: 'silent' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

test('the seek-math profile assembles the proof workflow: its sections on the Controller, its stages and decisions in the registries', () => {
  const { Controller } = load('../kernel/src/controller/Controller.ts');
  const { stages, loopStages } = load('../kernel/src/controller/stages/index.ts');
  const STAGES = stages();
  const LOOP_STAGES = loopStages();
  const { workflows, approvalKind, questionKind, workflowOf } = load('../kernel/src/controller/workflows.ts');
  const { WORKFLOWS } = load('../profiles/seek-math.workflows.ts');
  assert.deepEqual(WORKFLOWS.map((workflow) => workflow.name), ['proof']);
  assert.deepEqual(workflows().map((workflow) => workflow.name), ['proof']);
  for (const type of ['theorem', 'lemma', 'proposition', 'construction', 'conjecture', 'example']) assert.equal(workflowOf(type)?.name, 'proof', `${type} goes through the proof workflow`);
  for (const kind of ['counterexample', 'specification', 'routes']) assert.equal(typeof approvalKind(kind)?.approve, 'function', `approval kind ${kind} is registered`);
  for (const kind of ['routes', 'counterexample_review']) assert.equal(typeof questionKind(kind)?.answer, 'function', `question kind ${kind} is registered`);
  assert.equal(approvalKind('asset'), undefined, 'the kernel handles its own approval kinds');
  for (const name of ['routeStatus', 'requestRepair', 'intake', 'extractionChecks', 'pendingPlan', 'conjectureWork']) assert.equal(typeof Controller.prototype[name], 'function', `${name} comes from @seek/proof`);
  for (const stage of ['search', 'search_summary', 'verify_counterexample', 'verify_construction', 'plan', 'execute', 'verify_proof', 'verify_node', 'conjecture', 'route', 'route_merge', 'review_routes', 'reduce', 'verify_reduction']) {
    assert.ok(STAGES[stage] && (STAGES[stage].report || STAGES[stage].instruction), `${stage} is declared`);
  }
  // The kernel's own stages come first and last; every stage says what it is.
  assert.deepEqual(LOOP_STAGES.slice(0, 5), ['discuss_goals', 'draft_project', 'review_project', 'scaffold', 'sources']);
  assert.deepEqual(LOOP_STAGES.slice(-4), ['batch', 'select', 'waiting', 'ready']);
  for (const stage of LOOP_STAGES) assert.ok(['work', 'check', 'researcher', 'idle'].includes(STAGES[stage].kind), `${stage} has a kind`);
});

test('a profile whose domain binds a type to a workflow it does not include is refused when the Controller is assembled', () => {
  const none = { '@seek/workflows': path.resolve(__dirname, '../tooling/check/no-workflows.ts') };
  assert.throws(() => load('../kernel/src/controller/Controller.ts', none), /This profile does not include the proof workflow \(for theorem\)/);
  // A workflow that declares the proof stages under another name.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-workflow-'));
  try {
    const src = path.resolve(__dirname, '../workflows/proof/src/stages');
    const slot = path.join(dir, 'slot.ts');
    fs.writeFileSync(slot, ['search', 'proof', 'checks', 'conjecture', 'routes'].map((family) => `import { ${family}Stages } from ${JSON.stringify(path.join(src, family))};`).join('\n')
      + `\nexport const WORKFLOWS = [{ name: 'stages-only', sections: [], stages: { ...searchStages, ...proofStages, ...checksStages, ...conjectureStages, ...routesStages } }];\n`);
    assert.throws(() => load('../kernel/src/controller/Controller.ts', { '@seek/workflows': slot }), /does not include the proof workflow/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
