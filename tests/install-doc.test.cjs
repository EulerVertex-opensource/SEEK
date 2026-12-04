// INSTALL.md, the instructions an agent follows to install SEEK-MATH: the message it gives the user to
// start the first run must make that chat the loop's driver, with either agent's prefix. A message
// that names a manuscript skill would make it a manuscript chat, which may not drive the loop.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [path.join(ROOT, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { roleSignal } = load('apps/shared/cli/src/hooks/ResearchLoopHooks.ts');
const { TEACH_PROMPT_PATTERN } = load('kernel/src/protocol/understandingLevels.ts');
const doc = fs.readFileSync(path.join(ROOT, 'INSTALL.md'), 'utf8');

function startMessage() {
  const section = doc.slice(doc.indexOf('### The message that starts the run'));
  const block = /```text\n([\s\S]*?)```/.exec(section);
  assert.ok(block, 'INSTALL.md gives the start message in a text block');
  return block[1];
}

test('the start message makes its chat the driver of the research loop', () => {
  const message = startMessage();
  assert.match(message, /^\/research-loop /);
  for (const prompt of [message, message.replace(/^\/research-loop/, '$research-loop')]) {
    assert.equal(roleSignal('UserPromptSubmit', { prompt }, TEACH_PROMPT_PATTERN), 'drive');
  }
});

test('the example INSTALL.md downloads is in the repository, and only its problem', () => {
  const url = /raw\.githubusercontent\.com\/EulerVertex-opensource\/SEEK\/main\/(examples\/[^\s)]+)/.exec(doc);
  assert.ok(url, 'INSTALL.md downloads the example from the repository');
  assert.ok(fs.existsSync(path.join(ROOT, url[1])), url[1]);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'examples/L01')).filter((name) => !name.startsWith('.')).filter((name) => /\.tex$|\.md$|\.bib$/.test(name)), ['goal.tex']);
});
