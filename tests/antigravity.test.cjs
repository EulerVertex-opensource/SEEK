const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const esbuild = require('esbuild');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { fromAntigravity, toAntigravity, ANTIGRAVITY_EVENTS } = load('../apps/shared/cli/src/hooks/HookProtocol.ts');
const { AGENT_PROVIDERS, PROVIDER_IDS, parseProvider } = load('../kernel/src/executors/AgentProviders.ts');
const { buildHooksFile, buildWorkerAgent, generatedAgentIgnores, ANTIGRAVITY_HOOK_GROUP } = load('../apps/shared/cli/src/project/AgentIntegrationCore.ts');

const call = (name, args, extra = {}) => ({ conversationId: 'conv', cwd: '/p', workspacePaths: ['/p'], transcriptPath: '/t.jsonl', hookEventName: 'PreToolUse', toolCall: { name, args }, ...extra });

test('Antigravity tool calls are read in the loop\'s shape, field by field', () => {
  const cases = [
    ['run_command', { CommandLine: 'ls', Cwd: '/p/research', BypassSandbox: true, WaitMsBeforeAsync: 5000 }, 'Bash', { command: 'ls', path: '/p/research', BypassSandbox: true }],
    ['read_file', { Path: '/p/a.md', StartLine: 1 }, 'Read', { file_path: '/p/a.md' }],
    ['view_file', { AbsolutePath: '/p/a.md' }, 'Read', { file_path: '/p/a.md' }],
    ['write_file', { Path: '/p/a.md', Content: 'x', Overwrite: true }, 'Write', { file_path: '/p/a.md', content: 'x' }],
    ['write_to_file', { TargetFile: '/p/a.md', CodeContent: 'x' }, 'Write', { file_path: '/p/a.md', content: 'x' }],
    ['edit_file', { Path: '/p/a.md', Target: 'beta', Replacement: 'status: approved' }, 'Edit', { file_path: '/p/a.md', old_string: 'beta', new_string: 'status: approved' }],
    ['replace_file_content', { TargetFile: '/p/a.md', TargetContent: 'a', ReplacementContent: 'b' }, 'Edit', { file_path: '/p/a.md', old_string: 'a', new_string: 'b' }],
    ['multi_replace_file_content', { TargetFile: '/p/a.md', ReplacementChunks: [{ TargetContent: 'a', ReplacementContent: 'b' }] }, 'MultiEdit', { file_path: '/p/a.md', edits: [{ old_string: 'a', new_string: 'b' }] }],
    ['grep_search', { SearchPath: '/p', Query: 'x' }, 'Grep', { path: '/p', pattern: 'x' }],
    ['list_dir', { DirectoryPath: '/p' }, 'LS', { path: '/p' }],
    ['find_by_name', { SearchDirectory: '/p', Pattern: '*.md' }, 'Glob', { path: '/p', pattern: '*.md' }],
    ['invoke_subagent', { TypeName: 'research-worker-standard', Prompt: 'go', Role: 'worker' }, 'Agent', { subagent_type: 'research-worker-standard', prompt: 'go', description: 'worker' }],
    ['call_mcp_tool', { ServerName: 'seek:research-assistant', ToolName: 'loop_status', Arguments: { brief: true } }, 'mcp__research-assistant__loop_status', { brief: true }],
    ['search_web', { query: 'x' }, 'search_web', { query: 'x' }],
  ];
  for (const [name, args, tool, input] of cases) {
    const translated = fromAntigravity(call(name, args));
    assert.equal(translated.tool_name, tool, name);
    assert.deepEqual(translated.tool_input, input, name);
  }
  const prompt = fromAntigravity({ conversationId: 'c', workspacePaths: ['/w'], lastUserInput: 'go on', continuationActive: true });
  assert.deepEqual(prompt, { session_id: 'c', cwd: '/w', prompt: 'go on', stop_hook_active: true });
  assert.equal(ANTIGRAVITY_EVENTS.PreInvocation, 'UserPromptSubmit');
});

test('the loop\'s answers are written in Antigravity\'s JSON', () => {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } });
  assert.deepEqual(JSON.parse(toAntigravity('PreToolUse', deny + '\n')), { decision: 'deny', reason: 'no' });
  assert.deepEqual(JSON.parse(toAntigravity('PreToolUse', '')), { decision: 'allow' }, 'a PreToolUse hook always decides');
  const context = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'hello' } });
  assert.deepEqual(JSON.parse(toAntigravity('SessionStart', context)), { injectSteps: [{ systemMessage: { systemMessage: 'hello' } }] });
  // Antigravity refuses an answer with a field its event does not document (a Stop with injectSteps was dropped).
  assert.deepEqual(JSON.parse(toAntigravity('Stop', JSON.stringify({ decision: 'block', reason: 'next' }))), { decision: 'continue', reason: 'next' });
  assert.deepEqual(JSON.parse(toAntigravity('PreToolUse', '', { unattended: true })), { decision: 'auto_approve' }, 'an autonomous run answers the preset\'s confirmations');
  assert.deepEqual(JSON.parse(toAntigravity('PreToolUse', deny, { unattended: true })), { decision: 'deny', reason: 'no' }, 'a refusal stays a refusal');
  const note = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'mind the layout' } });
  assert.deepEqual(JSON.parse(toAntigravity('PreToolUse', note)), { decision: 'allow', reason: 'mind the layout' });
  assert.equal(toAntigravity('PostToolUse', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'x' } })), '', 'PostToolUse answers nothing');
  assert.equal(toAntigravity('Stop', ''), '');
  assert.equal(toAntigravity('UserPromptSubmit', JSON.stringify({ systemMessage: 'for the researcher' })), '');
});

test('Antigravity is the third agent: its hooks group, workers, and settings', () => {
  assert.deepEqual(PROVIDER_IDS, ['claude', 'codex', 'antigravity']);
  assert.equal(parseProvider('antigravity'), 'antigravity');
  assert.equal(parseProvider('gemini'), undefined);
  const mine = JSON.stringify({ 'my-hooks': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo' }] }] } });
  const built = buildHooksFile('antigravity', mine, '/p/.agents/skills/research-loop/scripts/research-loop.cjs');
  const file = JSON.parse(built);
  assert.ok(file['my-hooks'], 'the researcher\'s own group stays');
  const group = file[ANTIGRAVITY_HOOK_GROUP];
  assert.match(group.PreToolUse[0].hooks[0].command, /hook PreToolUse --agent antigravity$/);
  assert.equal(group.PreToolUse[0].matcher, '*');
  assert.match(group.PreInvocation[0].command, /hook PreInvocation --agent antigravity$/);
  assert.equal(group.PermissionRequest, undefined);
  assert.equal(buildHooksFile('antigravity', built, '/p/.agents/skills/research-loop/scripts/research-loop.cjs'), built, 'idempotent');
  const worker = buildWorkerAgent('standard', '', '.agents/skills', 'node loop.cjs', undefined, 'antigravity');
  assert.match(worker, /^---\nname: research-worker-standard\ndescription: .*\nmainAgent: false\n---/);
  assert.doesNotMatch(worker, /^tools:/m);
  const ignores = generatedAgentIgnores(['research-loop']);
  assert.equal(ignores.length, new Set(ignores).size, 'the shared skills folder is listed once');
  assert.ok(ignores.includes('/.agents/hooks.json') && ignores.includes('/.agents/mcp_config.json'));
});

const cli = path.resolve(__dirname, '../apps/vscode/out/research-loop.cjs');

test('an Antigravity chat drives the loop through its own hooks', { skip: !fs.existsSync(cli) }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-loop-'));
  try {
    const write = (relative, content) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), content); };
    write('.research-assistant.json', JSON.stringify({ version: 1, layout: 'overleaf-shared', latex: { projectRoot: '.', main: 'main.tex', bibliography: 'references.bib', macros: [], notations: null, sections: 'sections' }, research: { root: 'research', project: 'research/project.md', paperIndex: 'research/papers.md', assets: 'research/assets', definitions: 'research/definitions', ideas: 'research/ideas', plans: 'research/plans', papers: 'research/papers', localSourcePdfs: 'research-local/raw_papers' } }));
    write('research/project.md', '# Project\n');
    // The hook runs from the hooks file's folder; the project comes from the input.
    const hook = (event, input) => spawnSync(process.execPath, [cli, 'hook', event, '--agent', 'antigravity'], { cwd: os.tmpdir(), encoding: 'utf8', input: JSON.stringify({ conversationId: 'conv', cwd: root, workspacePaths: [root], ...input }) });
    const loop = (...args) => spawnSync(process.execPath, [cli, ...args, '--project', root], { encoding: 'utf8' });
    const state = () => JSON.parse(fs.readFileSync(path.join(root, '.research-assistant-loop/state.json'), 'utf8'));
    assert.equal(loop('start', '--provider', 'antigravity', '--goal', 'Prove', '--session', 'conv').status, 0);
    assert.equal(state().provider, 'antigravity');
    // The run is autonomous (the default): what the loop does not refuse is approved, so the preset never stops to ask.
    assert.deepEqual(JSON.parse(hook('PreToolUse', { toolCall: { name: 'read_file', args: { Path: path.join(root, 'research/project.md') } } }).stdout), { decision: 'auto_approve' });
    const forged = JSON.parse(hook('PreToolUse', { toolCall: { name: 'edit_file', args: { Path: path.join(root, 'research/assets/x.md'), Target: 'status: draft', Replacement: 'status: approved' } } }).stdout);
    assert.equal(forged.decision, 'deny', 'the approval rule reads the edit\'s replacement');
    const asked = JSON.parse(hook('PreToolUse', { toolCall: { name: 'ask_question', args: { Question: 'Which?' } } }).stdout);
    assert.equal(asked.decision, 'deny', 'nobody answers during an autonomous run');
    // PreInvocation: only the first model call after the researcher wrote is their message.
    assert.equal(hook('PreInvocation', { invocationNum: 3, lastUserInput: 'go' }).stdout, '');
    fs.writeFileSync(path.join(root, '.research-assistant-loop/state.json'), JSON.stringify({ ...state(), autonomy: { ...state().autonomy, deadline: '2020-01-01T00:00:00.000Z' } }));
    assert.equal(JSON.parse(hook('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: 'python3 long.py' } } }).stdout).decision, 'deny', 'the run reached its time limit');
    assert.equal(state().autonomy.kind, 'time');
    assert.equal(JSON.parse(hook('PreToolUse', { toolCall: { name: 'read_file', args: { Path: path.join(root, 'research/project.md') } } }).stdout).decision, 'allow', 'after the run handed back, the preset decides again');
    assert.equal(hook('PreInvocation', { lastUserInput: 'Keep going.' }).stdout.length > 0, true, 'a new message from the researcher');
    assert.equal(state().renewal.by, 'chat');
    assert.equal(hook('PreInvocation', { lastUserInput: 'Keep going.' }).stdout, '', 'the same message, a later model call');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
