// The Antigravity App plugin (apps/antigravity): its host's settings and file watches, the loop
// memory VS Code and the App share, and the sidecar with a real host process behind it, driven the
// way the side pane's page drives it.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_SRC = path.join(ROOT, 'apps/antigravity/src');

function loadSource(contents, resolveDir) {
  const built = esbuild.buildSync({ stdin: { contents, resolveDir, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const plugin = loadSource(`
  export { fileSettings } from './settings';
  export { globToRegExp } from './glob';
  export { watchFiles, closeWatches } from './watch';
`, PLUGIN_SRC);
const { SharedMemento } = loadSource(`export { SharedMemento } from './SharedMemento';`, path.join(ROOT, 'apps/shared/dashboard/src/server'));

const temp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `seek-agy-${name}-`)));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('globs match as VS Code\'s file watcher matches them', () => {
  const cases = [
    ['**/*.md', 'a.md', true], ['**/*.md', 'research/nodes/a.md', true], ['**/*.md', 'a.mdx', false],
    ['research/*.json', 'research/state.json', true], ['research/*.json', 'research/x/state.json', false],
    ['**/{state,settings}.json', '.research-assistant-loop/settings.json', true], ['**/{state,settings}.json', 'other.json', false],
    ['file?.tex', 'file1.tex', true], ['file?.tex', 'file12.tex', false],
    ['[ab].txt', 'a.txt', true], ['[!ab].txt', 'a.txt', false], ['[!ab].txt', 'c.txt', true],
    ['research/**', 'research/a/b/c.md', true], ['a.b', 'axb', false],
  ];
  for (const [glob, file, expected] of cases) assert.equal(plugin.globToRegExp(glob).test(file), expected, `${glob} on ${file}`);
});

test('settings come from the host\'s overrides, then the project, then the machine, then the defaults', async () => {
  const root = temp('cfg-root');
  const data = temp('cfg-data');
  const defaults = { 'researchAssistant.a': 'default', 'researchAssistant.b': 'default', 'researchAssistant.c': 'default', 'researchAssistant.d': 'default' };
  fs.mkdirSync(path.join(root, '.vscode'));
  // JSONC, as VS Code writes it: comments and trailing commas.
  fs.writeFileSync(path.join(root, '.vscode/settings.json'), '{\n  // the project\'s\n  "researchAssistant.b": "project",\n  "researchAssistant.d": "project",\n}\n');
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'researchAssistant.b': 'machine', 'researchAssistant.c': 'machine' }));
  const settings = plugin.fileSettings({ root, dataDir: data, defaults, overrides: { 'researchAssistant.d': 'override' } });
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((key) => settings.get(`researchAssistant.${key}`, 'fallback')), ['default', 'project', 'machine', 'override', 'fallback']);
  assert.equal(settings.inspect('researchAssistant.b').globalValue, 'machine');
  assert.equal(settings.explicit('researchAssistant.b'), 'project');
  assert.equal(settings.explicit('researchAssistant.a'), undefined, 'a default is not set by anyone');

  const changes = [];
  const listener = settings.onDidChange((affects) => changes.push(affects('researchAssistant.loop')));
  // As in VS Code: a personal setting goes to the machine, unless the project sets it.
  await settings.update('researchAssistant.b', 'project-2');
  await settings.update('researchAssistant.c', 'machine-2');
  await settings.write('researchAssistant.loop.provider', 'antigravity', 'project');
  listener.dispose();
  assert.deepEqual(changes, [false, false, true]);
  const written = fs.readFileSync(path.join(root, '.vscode/settings.json'), 'utf8');
  assert.match(written, /the project's/, 'the project\'s comments are kept');
  assert.match(written, /"researchAssistant\.loop\.provider": "antigravity"/);
  assert.match(written, /"researchAssistant\.b": "project-2"/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'))['researchAssistant.c'], 'machine-2');
  assert.equal(settings.get('researchAssistant.loop.provider', 'auto'), 'antigravity');
});

test('the file watcher tells a new file from a changed one and a deleted one', async (t) => {
  const root = temp('watch');
  fs.mkdirSync(path.join(root, 'research'));
  fs.writeFileSync(path.join(root, 'research/old.md'), 'old');
  fs.mkdirSync(path.join(root, 'node_modules'));
  const events = [];
  const watcher = plugin.watchFiles(root, 'research/**/*.md');
  t.after(() => { watcher.dispose(); plugin.closeWatches(); });
  watcher.onDidCreate((file) => events.push(['create', path.basename(file)]));
  watcher.onDidChange((file) => events.push(['change', path.basename(file)]));
  watcher.onDidDelete((file) => events.push(['delete', path.basename(file)]));
  await wait(100);
  fs.writeFileSync(path.join(root, 'research/new.md'), 'new');
  fs.writeFileSync(path.join(root, 'research/old.md'), 'old, changed');
  fs.writeFileSync(path.join(root, 'research/skip.txt'), 'not a match');
  fs.writeFileSync(path.join(root, 'node_modules/x.md'), 'skipped');
  await wait(400);
  fs.rmSync(path.join(root, 'research/new.md'));
  await wait(400);
  // macOS may report one write twice, as VS Code's own watcher may: what matters is which kinds arrive, and for which files.
  const kinds = [...new Set(events.map((event) => event.join(' ')))].sort();
  assert.deepEqual(kinds, ['change old.md', 'create new.md', 'delete new.md']);
});

test('VS Code and the App keep one loop memory per project, read from VS Code\'s own where it has none', async () => {
  const home = temp('memento');
  const legacy = new Map([['researchAssistant.loopSettingsWritten', 'from VS Code'], ['other', 1]]);
  const vscodeSide = new SharedMemento('/projects/a', { get: (key) => legacy.get(key) }, home);
  const appSide = new SharedMemento('/projects/a/', undefined, home);
  assert.equal(vscodeSide.get('researchAssistant.loopSettingsWritten'), 'from VS Code');
  assert.equal(appSide.get('researchAssistant.loopSettingsWritten'), undefined);
  assert.equal(appSide.get('missing', 'fallback'), 'fallback');

  await appSide.update('researchAssistant.loopSettingsWritten', 'from the App');
  assert.equal(vscodeSide.get('researchAssistant.loopSettingsWritten'), 'from the App', 'one project, one memory');
  await vscodeSide.update('researchAssistant.handbackAnnounced', { at: 1 });
  assert.deepEqual(appSide.get('researchAssistant.handbackAnnounced'), { at: 1 });
  await appSide.update('researchAssistant.handbackAnnounced', undefined);
  assert.equal(vscodeSide.get('researchAssistant.handbackAnnounced'), undefined);

  assert.equal(new SharedMemento('/projects/b', undefined, home).get('researchAssistant.loopSettingsWritten'), undefined, 'another project has its own');
  const files = fs.readdirSync(path.join(home, '.research-assistant/projects'));
  assert.equal(files.length, 1);
  assert.equal(fs.statSync(path.join(home, '.research-assistant/projects', files[0])).mode & 0o777, 0o600);
});

const SIDECAR = path.join(ROOT, 'apps/antigravity/out/sidecar.cjs');
const EXTENSION = path.join(ROOT, 'apps/vscode');
const built = fs.existsSync(SIDECAR) && fs.existsSync(path.join(EXTENSION, 'out/webview/main.js'));

test('the side pane opens a project\'s dashboard, sets the project up, and starts the loop with Antigravity', { skip: !built && 'run pnpm run build first', timeout: 90_000 }, async (t) => {
  const home = temp('home');
  const project = temp('project');
  const token = crypto.randomBytes(8).toString('hex');
  const side = spawn(process.execPath, [SIDECAR], {
    env: { ...process.env, HOME: home, ANTIGRAVITY_EXECUTABLE_DATA_DIR: path.join(home, 'agy-data'), ANTIGRAVITY_SIDECAR_UI_TOKEN: token, SEEK_EXTENSION_ROOT: EXTENSION },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  side.stderr.on('data', (chunk) => { log += chunk; });
  let stopped = false;
  t.after(() => { stopped = true; side.kill(); });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the sidecar did not start:\n${log}`)), 20_000);
    side.stdout.on('data', (chunk) => {
      log += chunk;
      const match = /listening on 127\.0\.0\.1:(\d+)/.exec(log);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };
  const post = async (route, payload, extra = headers) => {
    const response = await fetch(base + route, { method: 'POST', headers: extra, body: JSON.stringify(payload) });
    return { status: response.status, data: await response.json() };
  };

  // Only the pane, which has the token, opens projects and reaches hosts; and only with JSON.
  assert.equal((await fetch(`${base}/dashboard.html?root=${encodeURIComponent(project)}`)).status, 401);
  assert.equal((await post('/api/projects', {}, { 'Content-Type': 'application/json' })).status, 401);
  assert.equal((await post('/api/projects', {}, { 'Content-Type': 'text/plain', 'X-Sidecar-Token': token })).status, 415);
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
  assert.equal((await fetch(`${base}/ui.html`)).status, 200, 'the pane\'s first page needs no token');

  // The pane's first page: which project does this conversation work in?
  const chosen = await post('/api/projects', { workspaceUris: [`file://${project.split('/').map(encodeURIComponent).join('/')}`] });
  assert.deepEqual([chosen.data.root, chosen.data.initialized], [project, false]);

  const page = await fetch(`${base}/dashboard.html?root=${encodeURIComponent(project)}&token=${token}`);
  assert.equal(page.status, 200, log);
  const html = await page.text();
  assert.match(html, /<script nonce="[^"]+" src="\/bridge\.js">|bridge\.js/);
  assert.match(html, /\/file\?p=[^"]*main\.js[^"]*token=/, 'the dashboard\'s own files are served to the pane, with the token');
  const outside = await fetch(`${base}/file?p=${encodeURIComponent(path.join(home, 'agy-data'))}&token=${token}`);
  assert.notEqual(outside.status, 200, 'no file outside the extension and the open projects');

  let since = Number(/"since":(\d+)/.exec(html)[1]);
  const seen = [];
  (async () => {
    let first = true;
    while (!stopped) {
      const result = await post('/api/poll', { root: project, since, first }).catch(() => undefined);
      if (!result) break;
      first = false;
      for (const item of result.data.items ?? []) { since = Math.max(since, item.seq); seen.push(item); }
    }
  })();
  const waitFor = async (predicate, what, ms = 30_000) => {
    const start = Date.now();
    while (Date.now() - start < ms) { const hit = seen.find(predicate); if (hit) return hit; await wait(50); }
    throw new Error(`no ${what} within ${ms} ms; saw ${JSON.stringify(seen.map((item) => [item.seq, item.kind, item.msg?.type ?? item.request?.kind]))}\n${log.split('\n').slice(-20).join('\n')}`);
  };
  const send = (msg) => post('/api/post', { root: project, msg });

  await send({ type: 'ready' });
  await waitFor((item) => item.msg?.type === 'init', 'init');
  await waitFor((item) => item.kind === 'notify' && item.request?.kind === 'commands' && item.request.items.some((command) => command.id === 'research-assistant.loop.start'), 'the command list');

  await send({ type: 'initProject' });
  await waitFor((item) => item.msg?.type === 'init' && item.msg.initialized, 'the set-up project');
  for (const file of ['.research-assistant.json', '.agents/hooks.json', '.agents/mcp_config.json', '.agents/skills/research-loop/scripts/research-loop.cjs']) {
    assert.ok(fs.existsSync(path.join(project, file)), `${file} is written`);
  }

  await send({ type: 'getSettings' });
  const settings = (await waitFor((item) => item.msg?.type === 'settingsData', 'the settings')).msg.settings;
  assert.equal(settings.agent.provider, 'antigravity', 'the App\'s agent is Antigravity');

  await send({ type: 'graphAction', request: { action: 'loop', op: 'start' } });
  const asked = await waitFor((item) => item.kind === 'request' && item.request?.kind === 'input', 'the goal question');
  await post('/api/reply', { root: project, id: asked.id, value: 'Prove that 1 + 1 = 2.' });
  await waitFor((item) => item.kind === 'settle' && item.id === asked.id, 'the settled question');
  const handed = await waitFor((item) => item.request?.kind === 'clipboard', 'the message for the chat');
  assert.match(handed.request.text, /\/research-loop/);
  const state = JSON.parse(fs.readFileSync(path.join(project, '.research-assistant-loop/state.json'), 'utf8'));
  assert.equal(state.status, 'running');
  assert.equal(state.provider, 'antigravity');
  assert.ok(state.autonomy, 'the run works on its own');

  // The loop memory lives where VS Code finds it too.
  assert.equal(fs.readdirSync(path.join(home, '.research-assistant/projects')).length, 1);
});
