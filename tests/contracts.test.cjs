// The operational contracts of paper v11, Table 2, against the pure contract modules in kernel/src/contracts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const esbuild = require('esbuild');
const matter = require('gray-matter');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { planReconcile, downstreamOf } = load('../kernel/src/contracts/changeImpact.ts');
const { autoAcceptanceRule, proofVouched } = load('../workflows/proof/src/acceptance.ts');
const { sameDigests, changedDigests, isLiftableHold } = load('../kernel/src/contracts/versionBinding.ts');
const { researchDigest, statementDigest, evidenceDigest } = load('../kernel/src/protocol/digests.ts');
const { isApproved } = load('../kernel/src/protocol/records.ts');

const node = (type, status, body, extra = {}) => matter.stringify(`\n## Statement\n\n${body.statement}\n${body.proof ? `\n## Proof\n\n${body.proof}\n` : ''}`, { type, title: type, status, source: { kind: 'original' }, depends_on: [], uses_definitions: [], tags: [], ...extra });
const definition = (status, text) => matter.stringify(`\n## Definition\n\n${text}\n`, { type: 'definition', title: 'Definition (d)', status, depends_on: [], tags: [] });
const entry = (kind, id, raw) => [id, { kind, file: `research/${kind === 'asset' ? 'assets' : 'definitions'}/${id}.md`, raw, data: matter(raw).data }];
const record = (kind, id, raw) => ({ kind, target: id, digest: researchDigest(raw, kind), statement: statementDigest(raw), approvedAt: 'then' });

function project(changes = {}) {
  const ls = { statement: 'L_s holds.', proof: 'Original argument.' };
  const t = { statement: 'T holds.', proof: 'Apply L_s.' };
  const approved = { ls: node('lemma', 'approved', ls), t: node('theorem', 'approved', t, { depends_on: ['ls'] }), d: definition('approved', 'A thing is good.') };
  const records = [record('asset', 'ls', approved.ls), record('asset', 't', approved.t), record('definition', 'd', approved.d)];
  const current = { ...approved, ...changes };
  const nodes = new Map([entry('asset', 'ls', current.ls), entry('asset', 't', current.t), entry('definition', 'd', current.d)]);
  return { nodes, records };
}

test('Table 2: a proof change under a fixed statement returns only that result for examination; its uses keep the interface', () => {
  const { nodes, records } = project({ ls: node('lemma', 'approved', { statement: 'L_s holds.', proof: 'A simpler argument.' }) });
  const plan = planReconcile({ nodes, records }, 'revert');
  assert.deepEqual(plan.reverted, ['ls']);
  assert.deepEqual(plan.details, [{ id: 'ls', reason: 'content_changed' }]);
  assert.equal(plan.effects[0].type, 'revert');
  assert.match(plan.effects[0].raw, /status: draft/);
  assert.equal(plan.records.some((r) => r.target === 'ls'), false, 'acceptance of the old version is withdrawn');
  assert.equal(plan.records.some((r) => r.target === 't'), true, 'the downstream theorem keeps its acceptance');
});

test('Table 2: a statement change returns declared uses to draft under Careful (revert)', () => {
  const { nodes, records } = project({ ls: node('lemma', 'approved', { statement: 'L_s holds under a stronger assumption.', proof: 'Original argument.' }) });
  const plan = planReconcile({ nodes, records }, 'revert');
  assert.deepEqual(plan.reverted, ['ls', 't']);
  assert.deepEqual(plan.details.map((d) => d.reason), ['content_changed', 'dependency_changed:ls']);
});

test('Table 2: a statement change flags declared uses for re-check under Fast (flag) and keeps their approval', () => {
  const { nodes, records } = project({ ls: node('lemma', 'approved', { statement: 'L_s holds under a stronger assumption.', proof: 'Original argument.' }) });
  const plan = planReconcile({ nodes, records }, 'flag');
  assert.deepEqual(plan.reverted, ['ls']);
  assert.deepEqual(plan.effects.map((e) => [e.type, e.id]), [['revert', 'ls'], ['flag', 't']]);
  assert.equal(plan.records.some((r) => r.target === 't'), true);
});

test('the policy is asked for only when a statement changed, and traversal follows declared links only', () => {
  const unchanged = project();
  assert.deepEqual(planReconcile(unchanged).effects, []);
  const changed = project({ ls: node('lemma', 'approved', { statement: 'Changed.', proof: 'Original argument.' }) });
  assert.deepEqual(planReconcile(changed), { needsPolicy: true });
  assert.deepEqual(downstreamOf(changed.nodes, 'ls'), ['t']);
  assert.deepEqual(downstreamOf(changed.nodes, 'd'), [], 'nothing declared uses_definitions: d, so nothing is reached');
});

test('Table 2: acceptance binds to the content approved', () => {
  const raw = node('lemma', 'approved', { statement: 'S.', proof: 'P.' });
  const records = [record('asset', 'x', raw)];
  assert.equal(isApproved(records, 'asset', 'x', raw), true);
  assert.equal(isApproved(records, 'asset', 'x', raw.replace('P.', 'Q.')), false);
});

test('Table 2: a verifier confirms a version; the plan must carry the confirmed proof digest under agent checking', async () => {
  const raw = node('lemma', 'draft', { statement: 'S.', proof: 'P.' });
  const parsed = matter(raw);
  const plans = (verified) => [{ data: { dependency_digests: {}, ...(verified ? { verified_proof_digest: evidenceDigest(raw) } : {}) } }];
  const facts = (verifyProofs, verified) => ({
    verifyProofs: async () => verifyProofs, dependencyDigests: async () => ({}), vouchingPlans: async () => plans(verified),
    nodeChecked: async () => false, dependenciesApproved: async () => true,
  });
  const input = { assetId: 'x', raw, parsed, changesRequested: false };
  assert.equal(await proofVouched(input, facts('agent', false)), false);
  assert.equal(await proofVouched(input, facts('agent', true)), true);
  assert.equal(await proofVouched(input, facts('off', false)), true);
  assert.equal(await proofVouched(input, facts('researcher', true)), false, 'researcher proof checking disables automatic proof acceptance');
});

test('acceptance by rule: holds leave a result to the researcher unless a change underneath was re-checked', async () => {
  const raw = node('lemma', 'draft', { statement: 'S.', proof: 'P.' });
  const policy = { enabled: true, proofs: true, supporting: true, citations: true, definitions: true, conjectures: true, conjectureIdeas: true, counterexamples: false, specifications: false, project: false };
  const facts = (hold, lifted) => ({
    nodeFile: async () => 'research/assets/x.md', readFile: async () => raw, isLibraryFile: () => false,
    hold: async () => hold, holdLifted: async () => lifted, nodeChecked: async () => false, paperIndexed: async () => false,
    falsified: async () => false, refuteSearch: async () => 'all', proofVouched: async () => true,
  });
  const request = { kind: 'asset', target: 'x', digest: researchDigest(raw, 'asset') };
  assert.deepEqual(await autoAcceptanceRule(request, policy, facts(undefined, false)), { rule: 'proofs' });
  assert.deepEqual(await autoAcceptanceRule(request, policy, facts({ reason: 'content_changed', at: 't' }, true)), { heldBy: 'content_changed' });
  assert.deepEqual(await autoAcceptanceRule(request, policy, facts({ reason: 'recheck:ls', at: 't' }, false)), { heldBy: 'recheck:ls' });
  assert.deepEqual(await autoAcceptanceRule(request, policy, facts({ reason: 'recheck:ls', at: 't' }, true)), { rule: 'proofs' });
  assert.deepEqual(await autoAcceptanceRule({ ...request, kind: 'counterexample' }, policy, facts(undefined, false)), {}, 'counterexamples need explicit opt-in');
  assert.deepEqual(await autoAcceptanceRule({ ...request, digest: 'stale' }, policy, facts(undefined, false)), {}, 'only the version requested');
});

test('version binding compares the digests a record was stamped with', () => {
  assert.equal(sameDigests({ a: '1' }, { a: '1' }), true);
  assert.equal(sameDigests({ a: '1' }, { a: '2' }), false);
  assert.equal(sameDigests(undefined, {}), false);
  assert.deepEqual(changedDigests({ a: '1', b: '2' }, { b: '3', c: '4' }), ['a', 'b', 'c']);
  assert.equal(isLiftableHold('dependency_changed'), true);
  assert.equal(isLiftableHold('recheck:ls'), true);
  assert.equal(isLiftableHold('content_changed'), false);
});
