// A result's evidence takes the form of the workflow it goes through (WorkflowProtocol.evidence):
// the heading it sits under and the words it goes by. The kernel finds the evidence by heading,
// whichever workflow wrote it, and names it in the words of the result's workflow.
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

test('SEEK-MATH: the proof workflow gives the evidence its heading and its words', () => {
  const { evidenceText, evidenceHeading, evidenceWords, evidenceOf } = load('../kernel/src/protocol/evidence.ts');
  const { statementPart } = load('../kernel/src/protocol/sections.ts');
  const body = '\n## Statement\n\nFor every n, n = n.\n\n## Proof\n\nBy reflexivity.\n';
  assert.equal(evidenceHeading(body), 'Proof');
  assert.equal(evidenceText(body), 'By reflexivity.');
  assert.equal(statementPart(body).trim(), '## Statement\n\nFor every n, n = n.');
  assert.equal(evidenceText('\n## Statement\n\nOnly a claim.\n'), '');
  assert.equal(evidenceWords('theorem').evidence, 'proof');
  assert.deepEqual(evidenceOf('', 'lemma'), { heading: 'Proof', words: { evidence: 'proof', establish: 'prove', establishing: 'proving', established: 'proved' } });
});

test('a second workflow brings its own evidence form; a result takes the form of the workflow the project chose', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-evidence-form-'));
  try {
    const domain = path.join(dir, 'domain.ts');
    fs.writeFileSync(domain, `export * from ${JSON.stringify(path.resolve(__dirname, '../domains/math/src/index.ts'))};\n`
      + `export const WORKFLOWS_OF_TYPE = { theorem: ['proof', 'sketch'], lemma: ['proof'], proposition: ['proof'], construction: ['proof'], conjecture: ['proof'], example: ['proof'] } as const;\n`);
    const protocols = path.join(dir, 'protocols.ts');
    fs.writeFileSync(protocols, `import { proofProtocol } from ${JSON.stringify(path.resolve(__dirname, '../workflows/proof/src/protocol.ts'))};\n`
      + `export const PROTOCOLS = [proofProtocol, { name: 'sketch', evidence: { headings: ['Sketch'], words: { evidence: 'sketch', establish: 'sketch', establishing: 'sketching', established: 'sketched' } } }];\n`);
    const alias = { '@seek/domain': domain, '@seek/protocols': protocols };
    const { evidenceText, evidenceWords, evidenceOf, evidenceHeadings } = load('../kernel/src/protocol/evidence.ts', alias);
    const { statementPart } = load('../kernel/src/protocol/sections.ts', alias);
    const { approvalTitle, acceptLabel } = load('../kernel/src/protocol/copy.ts', alias);
    const sketched = '\n## Statement\n\nEvery bounded sequence has a convergent subsequence.\n\n## Sketch\n\nTake a monotone subsequence.\n';
    assert.deepEqual(evidenceHeadings(), ['Proof', 'Construction', 'Sketch']);
    assert.equal(statementPart(sketched).trim(), '## Statement\n\nEvery bounded sequence has a convergent subsequence.', 'every workflow\'s heading ends the statement');
    assert.equal(evidenceText(sketched), 'Take a monotone subsequence.', 'the evidence is found by its heading, whichever workflow wrote it');
    const choice = { theorem: 'sketch' };
    assert.equal(evidenceWords('theorem').evidence, 'proof', 'the domain default');
    assert.equal(evidenceWords('theorem', choice).evidence, 'sketch', 'the project chose the sketch workflow');
    assert.equal(evidenceWords('lemma', choice).evidence, 'proof');
    assert.deepEqual(evidenceOf('\n## Statement\n\nA claim.\n', 'theorem', choice).heading, 'Sketch', 'a result with no evidence yet takes its workflow\'s heading');
    assert.equal(approvalTitle('asset', 'Compactness', 'theorem', false, choice), 'Review the sketch of Compactness');
    assert.equal(acceptLabel('asset', 'theorem', choice), 'Accept sketch');
    assert.equal(approvalTitle('asset', 'Compactness', 'theorem'), 'Review the proof of Compactness');
    const { planProblems } = load('../kernel/src/protocol/schema.ts', alias);
    const succeeded = { type: 'plan', status: 'succeeded', target_asset: 'compactness' };
    assert.match(planProblems('pl_a', succeeded, '', evidenceWords('theorem', choice))[0], /where the sketch lives/, 'a plan is worded by its target\'s workflow');
    assert.match(planProblems('pl_a', succeeded, '')[0], /where the proof lives/, 'the domain\'s words when the target is not known');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
