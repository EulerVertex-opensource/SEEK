// The golden scenarios: fixed sequences of CLI, MCP, and hook calls on a scratch project.
// The same steps run against two builds; every output and the file tree after each step must match.
'use strict';

const CONFIG = {
  version: 1, layout: 'overleaf-shared',
  latex: { projectRoot: '.', main: 'main.tex', bibliography: 'references.bib', macros: [], notations: null, sections: 'sections' },
  research: { root: 'research', project: 'research/project.md', paperIndex: 'research/papers.md', assets: 'research/assets', definitions: 'research/definitions', ideas: 'research/ideas', plans: 'research/plans', papers: 'research/papers', localSourcePdfs: 'research-local/raw_papers' },
};

const PROJECT = '---\ntype: project\nschema_version: 3\nrequired_results:\n  - id: main_theorem\n    role: the central claim\n---\n\n# Project\n\n## Main Problem\n\nProve A.\n\n## Scope and Assumptions\n\nNatural numbers.\n\n## Intended Contribution\n\nFind a proof.\n\n## Background\n\nNone.\n';
const ASSET = (proof = '') => `---\ntype: theorem\ntitle: Main theorem\nstatus: draft\nsource:\n  kind: original\ndepends_on:\n  - helper_lemma\nuses_definitions:\n  - def_equality\ntags: []\n---\n\n## Statement\n\nFor every natural number $n$, $n = n$.\n${proof}`;
const LEMMA = (proof = '') => `---\ntype: lemma\ntitle: Helper lemma\nstatus: draft\nsource:\n  kind: original\ndepends_on: []\nuses_definitions:\n  - def_equality\ntags: []\n---\n\n## Statement\n\nEquality is reflexive.\n${proof}`;
const DEFINITION = (text = 'Two numbers are equal when they are the same number.') => `---\ntype: definition\ntitle: Definition (equality)\nstatus: draft\ndefinition_kind: definition\nsource:\n  kind: original\ndepends_on: []\ntags: []\n---\n\n## Definition\n\n${text}\n`;
const PLAN = (id, target, status = 'pending', extra = '') => `---\ntype: plan\ntitle: ${id}\nstatus: ${status}\ntarget_asset: ${target}\ninspired_by: []\ntags: []\n---\n\n## Goal\n\nTarget: [asset](../assets/${target}.md)\n\nProve it.\n\n## Plan\n\n1. [${status === 'succeeded' ? 'x' : ' '}] Apply equality reflexivity.\n\n## Verification\n\nCheck the equality.\n${extra}`;
const SETTINGS = (overrides) => JSON.stringify({ version: 1, ...overrides }, null, 2);
// Both scenarios name their involvement, so a build with a different default runs them the same way.
const MANUAL = SETTINGS({ autonomy: { enabled: false } });
const AUTO = SETTINGS({
  autonomy: { enabled: false },
  autoApprove: { enabled: true, proofs: true, supporting: true, citations: true, definitions: true, conjectures: true, conjectureIdeas: true, counterexamples: true, specifications: true, project: true },
  rigor: { refuteSearch: 'off', verifyProofs: 'off', agreeDefinitions: 'off', verifyExtracted: 'off' },
});
const MAIN_TEX = '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\nWe prove the main theorem.\n\\end{document}\n';
const PAPERS = '# Papers\n';

const hook = (event, input = {}) => ({ hook: event, input: { session_id: 'sess', ...input } });
const loop = (...args) => ({ loop: args });

/** Every step: {loop|maint|ms: args, input?} | {hook, input} | {mcp: messages} | {write: {path: content}} | {remove: [paths]} | {git: args}. */
const base = (settings) => [
  { write: { '.research-assistant.json': JSON.stringify(CONFIG, null, 2), 'research/project.md': '# Project\n\n## Required Results\n', 'research/papers.md': PAPERS, 'main.tex': MAIN_TEX, 'references.bib': '', ...(settings ? { '.research-assistant-loop/settings.json': settings } : {}) } },
  { git: ['init', '-q', '-b', 'main'] },
  { git: ['add', '-A'] },
  { git: ['commit', '-q', '-m', 'initial'] },
];

const auto = [
  ...base(AUTO),
  loop('status'), loop('status', '--json'), loop('next'),
  { maint: ['validate'] },
  loop('start', '--provider', 'claude', '--goal', 'Prove the main theorem.', '--session', 's1'),
  loop('status', '--brief'), loop('next', '--json'), loop('context', '--json'),
  hook('SessionStart'), hook('UserPromptSubmit', { prompt: '/research-loop' }), hook('Stop'),
  { write: { 'research/project.md': PROJECT } },
  loop('report', 'complete', '--summary', 'Drafted the project'),
  loop('status', '--json'), loop('next'),
  { write: { 'research/assets/main_theorem.md': ASSET(), 'research/assets/helper_lemma.md': LEMMA(), 'research/definitions/def_equality.md': DEFINITION() } },
  loop('report', 'complete', '--summary', 'Scaffolded the results'),
  loop('next'),
  loop('report', 'none', '--summary', 'No sources to import'),
  loop('next', '--json'),
  loop('show', 'main_theorem'), loop('show', 'project'), loop('show', 'helper_lemma', '--section', 'Statement'),
  loop('idea', 'add', '--title', 'Hunch', '--body', 'Try induction on n.', '--asset', 'main_theorem', '--json'),
  loop('idea', 'add', '--title', 'Their hunch', '--body', 'In their own words.', '--origin', 'researcher', '--kind', 'observation', '--json'),
  loop('idea', 'add', '--title', 'x', '--body', 'y', '--origin', 'me'),
  loop('idea', 'usage'),
  loop('remark', 'add', '--target', 'main_theorem', '--title', 'Why', '--body', 'Equality is the identity relation.', '--origin', 'agent', '--from', 'loop'),
  loop('remark', 'list', '--json'), loop('remark', 'list', '--target', 'main_theorem'),
  loop('conjecture', 'list', '--json'),
  loop('question', 'pending'),
  loop('search', 'status', 'main_theorem'),
  loop('budget', 'status'),
  loop('focus', 'main_theorem'), loop('focus'), loop('focus', 'clear'),
  loop('library', 'list'), loop('library', 'search', 'equality'),
  loop('package', 'list'), loop('package', 'verify'),
  loop('teach', 'list', '--json'), loop('teach', 'style'),
  loop('validate'),
  hook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '<ROOT>/research/approvals.json', content: '{}' } }),
  hook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '<ROOT>/research/assets/main_theorem.md', content: 'status: approved' } }),
  hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'echo x > research/assets/forged.md' } }),
  hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '<ROOT>/research/assets/main_theorem.md' } }),
  hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }),
  hook('UserPromptSubmit', {}),
  loop('remark', 'add', '--target', 'helper_lemma', '--title', 'Why', '--body', 'Equality is the identity relation.', '--origin', 'agent', '--from', 'loop', '--json'),
  loop('remark', 'list', '--json'),
  { write: { 'research/plans/attempt_lemma.md': PLAN('attempt_lemma', 'helper_lemma') } },
  loop('report', 'complete', '--summary', 'Planned the lemma', '--plan', 'attempt_lemma'),
  loop('next'),
  { write: { 'research/assets/helper_lemma.md': LEMMA('\n## Proof\n\nBy definition of equality.\n'), 'research/plans/attempt_lemma.md': PLAN('attempt_lemma', 'helper_lemma', 'succeeded', '\n## Outcome\n\nProof incorporated.\n') } },
  loop('report', 'proved', '--summary', 'Proved the lemma'),
  loop('status', '--json'), loop('next'),
  { write: { 'research/plans/attempt_main_1.md': PLAN('attempt_main_1', 'main_theorem') } },
  loop('report', 'complete', '--summary', 'Planned the theorem', '--plan', 'attempt_main_1'),
  loop('next'),
  { write: { 'research/plans/attempt_main_1.md': PLAN('attempt_main_1', 'main_theorem', 'failed', '\n## Failure\n\nThe direct route needs an unavailable inequality.\n') } },
  loop('report', 'failed', '--summary', 'Obstructed'),
  loop('next'),
  { write: { 'research/plans/attempt_main_2.md': PLAN('attempt_main_2', 'main_theorem', 'pending', '\n## Difference from failed plans\n\n- attempt_main_1: uses the lemma instead.\n') } },
  loop('report', 'complete', '--summary', 'Planned again', '--plan', 'attempt_main_2'),
  loop('next'),
  { write: { 'research/assets/main_theorem.md': ASSET('\n## Proof\n\nApply [the lemma](helper_lemma.md).\n'), 'research/plans/attempt_main_2.md': PLAN('attempt_main_2', 'main_theorem', 'succeeded', '\n## Difference from failed plans\n\n- attempt_main_1: uses the lemma instead.\n\n## Outcome\n\nProof incorporated.\n') } },
  loop('report', 'proved', '--summary', 'Proved the theorem'),
  loop('status', '--json'), loop('next'), loop('status', '--brief'),
  loop('teach', 'list', '--json'), loop('teach', 'pack', 'main_theorem'),
  loop('check', 'next', '--ids', 'helper_lemma'),
  loop('park', 'main_theorem', '--reason', 'testing'), loop('unpark', 'main_theorem'),
  loop('handoff', '--note', 'Stopping for today.'),
  loop('sync', 'status', '--no-fetch'),
  loop('migrate-approvals'), loop('restore-approvals'),
  loop('precommit'),
  { mcp: [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'loop_status', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'record_idea', arguments: { title: 'MCP idea', body: 'Via the bridge.', kind: 'question' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'add_remark', arguments: { target: 'helper_lemma', title: 'Note', body: 'Short.', origin: 'agent', from: 'loop' } } },
  ] },
  { write: { 'research/definitions/def_equality.md': DEFINITION('Two numbers are equal when their difference is zero.') } },
  loop('next'), loop('status', '--json'),
  { maint: ['validate'] }, { maint: ['validate', '--assets'] }, { maint: ['links'] }, { maint: ['migrate'] },
  { ms: ['adopt'] }, { ms: ['impact', '--json'] }, { ms: ['sync'] },
  { ms: ['adopt', '--apply'] }, { ms: ['impact', '--json'] }, { ms: ['impact'] }, { ms: ['prepare', 'introduction'] }, { ms: ['sync'] }, { ms: ['lock', 'introduction'] },
  { maint: ['links', '--apply'] },
  loop('sync', 'prepare', '--no-fetch', '--note', 'Ready to share'),
  loop('pause'), loop('next'), loop('resume', '--session', 's1'), loop('stop'),
  loop('extend', '--goal', 'A second goal', '--provider', 'codex'),
  loop('status', '--json'),
  hook('Stop'), hook('SessionEnd'),
  loop('rebaseline'),
];

const careful = [
  ...base(MANUAL),
  loop('start', '--provider', 'codex', '--goal', 'Prove it carefully.', '--session', 'c1'),
  { write: { 'research/project.md': PROJECT } },
  loop('report', 'complete', '--summary', 'Drafted'),
  loop('status', '--brief'), loop('status', '--json'),
  loop('report', 'complete', '--summary', 'again'),
  loop('next', '--session', 'c2'), loop('next', '--session', 'c2', '--force'),
  { write: { 'research/assets/forged.md': ASSET().replace('status: draft', 'status: approved') } },
  loop('validate'), loop('validate', '--fix'),
  hook('SessionStart'), hook('UserPromptSubmit', { prompt: '/research-loop' }), hook('Stop'), hook('Stop', { stop_hook_active: true }),
  hook('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '<ROOT>/research/project.md', old_string: 'Prove A.', new_string: 'Prove B.' } }),
  loop('search', 'request', 'forged'),
  loop('stop'),
];

module.exports = { scenarios: { auto, careful } };
