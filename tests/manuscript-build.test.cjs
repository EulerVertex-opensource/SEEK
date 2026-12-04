// The manuscript's build from the dashboard, the same in every product: a manuscript with nothing
// in it yet (a new project's skeleton) is not compiled, and says what to do, instead of LaTeX's
// "failed to create output file".
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { manuscriptIsEmpty, DRAFT_MANUSCRIPT_PROMPT } = load('../capabilities/manuscript/src/emptiness.ts');
const { ManuscriptBuildService, EmptyManuscriptError } = load('../apps/shared/dashboard/src/server/ManuscriptBuildService.ts');
const { FileService } = load('../apps/shared/cli/src/project/FileService.ts');
const { WRITE_PROMPT_PATTERN } = load('../capabilities/manuscript/src/chatRoles.ts');

// A new project's main document, as project setup writes it.
const SKELETON = '\\documentclass{amsart}\n\\input{macros}\n\\input{notations}\n\n\\begin{document}\n\n% research-assistant:sections:start\n% research-assistant:sections:end\n\n\\end{document}\n';
const none = () => undefined;

test('a main document with no body, or only comments, is empty', () => {
  assert.equal(manuscriptIsEmpty(SKELETON, none), true);
  assert.equal(manuscriptIsEmpty('\\begin{document}\n   \n\\end{document}', none), true);
});

test('a main document with text, or a command, is not empty', () => {
  assert.equal(manuscriptIsEmpty('\\begin{document}\nHello.\n\\end{document}', none), false);
  assert.equal(manuscriptIsEmpty('\\begin{document}\n\\maketitle\n\\end{document}', none), false);
  // An escaped percent sign is text, not a comment.
  assert.equal(manuscriptIsEmpty('\\begin{document}\n50\\% done\n\\end{document}', none), false);
});

test('inputs count by what they hold; a missing one is LaTeX\'s to report', () => {
  const main = '\\begin{document}\n\\input{sections/intro}\n\\end{document}';
  assert.equal(manuscriptIsEmpty(main, () => '% nothing yet\n'), true);
  assert.equal(manuscriptIsEmpty(main, () => '\\section{Introduction}\nText.'), false);
  assert.equal(manuscriptIsEmpty(main, none), false);
});

test('a file without a document body is not called empty', () => {
  assert.equal(manuscriptIsEmpty('\\section{A}', none), false);
});

test('the draft instruction opens a writing chat beside the loop\'s', () => {
  assert.match(DRAFT_MANUSCRIPT_PROMPT, WRITE_PROMPT_PATTERN);
});

function project(mainText, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seek-manuscript-'));
  fs.writeFileSync(path.join(root, 'main.tex'), mainText);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

function service(root, build) {
  const calls = [];
  const host = { manuscript: { available: () => ({ ok: true }), build: async (...args) => { calls.push(args); await build(root); } } };
  return { svc: new ManuscriptBuildService(host, new FileService(root)), calls };
}

const paths = { mainTex: 'main.tex' };

test('an empty manuscript is not compiled: the build says what to do', async () => {
  const root = project(SKELETON);
  const { svc, calls } = service(root, async () => {});
  assert.equal(svc.isEmpty(paths), true);
  await assert.rejects(svc.build(paths, () => {}), (error) => error instanceof EmptyManuscriptError && /plan and draft it/.test(error.message));
  assert.equal(calls.length, 0, 'LaTeX is not run');
});

test('sections that typeset nothing: LaTeX\'s "No pages of output" reads as an empty manuscript', async () => {
  const root = project('\\begin{document}\n\\input{sections/a}\n\\end{document}', { 'sections/a.tex': '\\relax\n' });
  const { svc } = service(root, async (dir) => {
    fs.mkdirSync(path.join(dir, '.latex-out'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.latex-out/main.log'), 'No pages of output.\n');
    throw new Error('The LaTeX build failed: failed to create output file');
  });
  assert.equal(svc.isEmpty(paths), false);
  await assert.rejects(svc.build(paths, () => {}), EmptyManuscriptError);
});

test('any other LaTeX failure is reported as it is', async () => {
  const root = project('\\begin{document}\nText \\undefinedcommand.\n\\end{document}');
  const { svc } = service(root, async (dir) => {
    fs.mkdirSync(path.join(dir, '.latex-out'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.latex-out/main.log'), '! Undefined control sequence.\n');
    throw new Error('The LaTeX build failed: Undefined control sequence');
  });
  await assert.rejects(svc.build(paths, () => {}), (error) => !(error instanceof EmptyManuscriptError) && /Undefined control sequence/.test(error.message));
});
