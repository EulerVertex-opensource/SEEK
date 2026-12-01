// A domain may let a type go through more than one workflow, the default first; a project chooses
// another per type (`workflows` in .research-assistant.json). The kernel resolves the choice in one
// place and refuses a choice the domain does not allow or the profile does not include.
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

test('the domain default binds a type unless the project chooses another workflow the domain allows', () => {
  const { workflowOfType, workflowsOfType, workflowChoiceProblems } = load('../kernel/src/protocol/families.ts');
  assert.deepEqual(workflowsOfType('theorem'), ['proof']);
  assert.equal(workflowOfType('theorem'), 'proof');
  assert.equal(workflowOfType('theorem', { theorem: 'proof' }), 'proof');
  assert.equal(workflowOfType('definition'), undefined, 'a type the researcher reviews alone goes through no workflow');
  assert.deepEqual(workflowChoiceProblems(undefined), []);
  assert.deepEqual(workflowChoiceProblems({ theorem: 'proof' }), []);
  assert.match(workflowChoiceProblems({ theorem: 'sketch' })[0], /workflows\.theorem: must be one of proof/);
  assert.match(workflowChoiceProblems({ definition: 'proof' })[0], /not an Asset type that goes through a workflow/);
  assert.match(workflowChoiceProblems(['proof'])[0], /must map Asset types/);
});

test('with two workflows for a type, the project choice selects one; a choice the profile does not include is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-workflow-choice-'));
  try {
    const domain = path.join(dir, 'domain.ts');
    fs.writeFileSync(domain, `export * from ${JSON.stringify(path.resolve(__dirname, '../domains/math/src/index.ts'))};\n`
      + `export const WORKFLOWS_OF_TYPE = { theorem: ['proof', 'sketch'], lemma: ['proof'], proposition: ['proof'], construction: ['proof'], conjecture: ['proof'], example: ['proof'] } as const;\n`);
    const proof = path.resolve(__dirname, '../workflows/proof/src/index.ts');
    const both = path.join(dir, 'both.ts');
    fs.writeFileSync(both, `import { proofWorkflow } from ${JSON.stringify(proof)};\n`
      + `export const WORKFLOWS = [proofWorkflow, { name: 'sketch', sections: [], stages: {}, selector: async () => ({ visit: async () => undefined }) }];\n`);
    const { workflowOf, workflowChoice } = load('../kernel/src/controller/workflows.ts', { '@seek/domain': domain, '@seek/workflows': both });
    assert.equal(workflowOf('theorem')?.name, 'proof', 'the default comes first');
    assert.equal(workflowOf('theorem', workflowChoice({ theorem: 'sketch' }))?.name, 'sketch');
    assert.equal(workflowOf('lemma', workflowChoice({ theorem: 'sketch' }))?.name, 'proof', 'a type the choice leaves out keeps its default');
    assert.throws(() => workflowChoice({ lemma: 'sketch' }), /workflows\.lemma: must be one of proof/);

    const only = path.join(dir, 'only.ts');
    fs.writeFileSync(only, `import { proofWorkflow } from ${JSON.stringify(proof)};\nexport const WORKFLOWS = [proofWorkflow];\n`);
    const narrow = load('../kernel/src/controller/workflows.ts', { '@seek/domain': domain, '@seek/workflows': only });
    assert.equal(narrow.workflowOf('theorem')?.name, 'proof', 'a profile need not include a workflow that is not a default');
    assert.throws(() => narrow.workflowChoice({ theorem: 'sketch' }), /this profile does not include the sketch workflow/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the proof workflow works only on the target types bound to it, by the project choice or the domain default', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-proof-targets-'));
  try {
    const domain = path.join(dir, 'domain.ts');
    fs.writeFileSync(domain, `export * from ${JSON.stringify(path.resolve(__dirname, '../domains/math/src/index.ts'))};\n`
      + `export const WORKFLOWS_OF_TYPE = { theorem: ['proof', 'sketch'], lemma: ['proof'], proposition: ['sketch', 'proof'], construction: ['proof'], conjecture: ['proof'], example: ['proof'] } as const;\n`);
    const { isProofTarget } = load('../workflows/proof/src/binding.ts', { '@seek/domain': domain });
    assert.equal(isProofTarget('theorem'), true, 'the default binds theorem to proof');
    assert.equal(isProofTarget('theorem', { theorem: 'sketch' }), false, 'the project chose another workflow for theorem');
    assert.equal(isProofTarget('proposition'), false, 'another workflow is the default for proposition');
    assert.equal(isProofTarget('proposition', { proposition: 'proof' }), true);
    assert.equal(isProofTarget('conjecture'), false, 'not a target type');
    assert.equal(isProofTarget(undefined), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a shared record another workflow claims is that workflow\'s to judge; one nobody claims is a malformed record of proof', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-shared-records-'));
  try {
    const protocols = path.join(dir, 'protocols.ts');
    fs.writeFileSync(protocols, `import { proofProtocol } from ${JSON.stringify(path.resolve(__dirname, '../workflows/proof/src/protocol.ts'))};\n`
      + `export const PROTOCOLS = [proofProtocol, { name: 'review', recordProblems: (_folder: string, _id: string, data: Record<string, unknown>) => (data.type === 'review_note' ? [] : undefined) }];\n`);
    const { PROTOCOLS } = load(protocols, { '@seek/protocols': protocols });
    const proof = PROTOCOLS[0];
    assert.equal(proof.recordProblems('checks', 'note_a', { type: 'review_note' }, '', {}), undefined, 'the review workflow claims it');
    assert.match(proof.recordProblems('checks', 'note_b', { type: 'unknown_note' }, '', {})[0], /note_b: invalid falsification check/, 'nobody claims it: as before');
    assert.match(proof.recordProblems('checks', 'check_c', { type: 'falsification_check' }, '', {})[0], /check_c: invalid falsification check/, 'its own type stays its own');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
