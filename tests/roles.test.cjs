// Role contracts (paper v11, Table 3) as data, checked against the guards that enforce them.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const esbuild = require('esbuild');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { ROLE_CONTRACTS, AUTHORITY, ENFORCEMENT_TIERS, roleFor } = load('../kernel/src/roles/contracts.ts');
const { preToolUseDecision } = load('../apps/shared/cli/src/hooks/ResearchLoopHooks.ts');
const { UNDERSTANDING_PATH } = load('../kernel/src/protocol/understandingLevels.ts');
const { createSeek } = load('../kernel/src/seek.ts');

const paths = { researchRoot: 'research', projectMd: 'research/project.md', assets: 'research/assets', definitions: 'research/definitions', ideas: 'research/ideas', plans: 'research/plans' };
const write = (file, content) => ({ tool_name: 'Write', tool_input: { file_path: file, content } });
const edit = (file, newString) => ({ tool_name: 'Edit', tool_input: { file_path: file, old_string: 'x', new_string: newString } });

test('the four roles of Table 3, with their contributions and boundaries', () => {
  assert.deepEqual(ROLE_CONTRACTS.map((role) => [role.id, role.contribution, role.boundary]), [
    ['searcher', 'Candidates or counterexamples', 'Finite search does not establish completeness'],
    ['prover', 'Argument or obstruction for a fixed target', 'Does not silently alter or accept the target'],
    ['verifier', 'Version-specific verdict and reasons', 'Examination is not acceptance'],
    ['teacher', 'Explanation or proposed proof rewording', 'Understanding belongs to the researcher; revisions need review'],
  ]);
  for (const role of ROLE_CONTRACTS) for (const action of ['accept', 'issue-credential', 'set-understanding']) assert.ok(role.forbids.includes(action), `${role.id} may not ${action}`);
  assert.equal(roleFor('execute').id, 'prover');
  assert.equal(roleFor('verify_proof').id, 'verifier');
  assert.equal(roleFor('search').id, 'searcher');
  assert.equal(roleFor('select'), undefined, 'selecting a task is the controller, not a contributor');
});

test('every forbidden action has a holder and a controller-side rule; hooks are one tier, not the guarantee', () => {
  for (const role of ROLE_CONTRACTS) for (const action of role.forbids) {
    assert.ok(AUTHORITY[action]?.holder, action);
    assert.ok(AUTHORITY[action]?.controller, action);
  }
  assert.deepEqual(ENFORCEMENT_TIERS.map((tier) => tier.guarantee), ['enforced', 'best-effort', 'detect-only']);
});

test('the hooks deny what the contracts say they deny', () => {
  const denied = (input) => preToolUseDecision(paths, input).deny;
  // accept
  assert.ok(denied(write('research/approvals.json', '{}')));
  assert.ok(denied(edit('research/assets/main.md', 'status: approved')));
  // issue-credential
  assert.ok(denied(edit('research/plans/attempt.md', 'verified_proof_digest: abc')));
  // set-understanding
  assert.ok(denied(write(UNDERSTANDING_PATH, '{}')));
  // write-shared-record
  assert.ok(denied(write('research/decisions/decision_1.md', '---\ntype: decision\n---\n')));
  assert.ok(denied(write('research/handoffs/handoff_1.md', '---\ntype: handoff\n---\n')));
});

test('the hooks do not block a contributor\'s own work', () => {
  const allowed = (input) => !preToolUseDecision(paths, input).deny;
  assert.ok(allowed(edit('research/plans/attempt.md', '## Verdict\n\nconfirmed: every step follows.')), 'a verifier writes its verdict');
  assert.ok(allowed(edit('research/assets/main.md', '## Proof\n\nBy induction.')), 'a prover writes a proof');
  assert.ok(allowed(write('research/ideas/idea_1.md', '---\ntype: idea\nstatus: draft\n---\n')), 'anyone records an idea');
});

test('createSeek assembles the controller, teaching, and roles for the profile\'s domain', () => {
  const files = { readFile: async () => { throw new Error('none'); }, writeFile: async () => {}, exists: async () => false, listFiles: async () => [] };
  const seek = createSeek({ files, paths });
  assert.equal(seek.domain, 'math');
  assert.equal(typeof seek.controller.next, 'function');
  assert.equal(typeof seek.teaching.overview, 'function');
  assert.deepEqual(seek.roles.map((role) => role.id), ROLE_CONTRACTS.map((role) => role.id));
});
