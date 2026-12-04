// The dashboard every product shows (apps/shared/dashboard): its commands and settings, which each
// product offers the same, and the rule that its back end reaches the product only through
// DashboardHost.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'apps/shared/dashboard/src/server');

function load(file) {
  const built = esbuild.buildSync({ entryPoints: [file], bundle: true, write: false, platform: 'node', format: 'cjs', mainFields: ['module', 'main'] });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { DASHBOARD_COMMANDS, SETTING_DEFAULTS } = load(path.join(SERVER, 'commands.ts'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/vscode/package.json'), 'utf8'));

test('VS Code\'s manifest lists the dashboard\'s commands, with the same titles', () => {
  const declared = Object.fromEntries(manifest.contributes.commands.map((item) => [item.command, item.title]));
  for (const { id, title } of DASHBOARD_COMMANDS) assert.equal(declared[id], title, id);
  // Only an editor's own commands come on top (a file open in the editor).
  const extra = Object.keys(declared).filter((id) => !DASHBOARD_COMMANDS.some((item) => item.id === id));
  assert.deepEqual(extra, ['research-assistant.showNodeInDashboard']);
});

test('VS Code\'s manifest declares the dashboard\'s settings, with the same defaults', () => {
  const properties = Object.assign({}, ...[manifest.contributes.configuration].flat().map((section) => section.properties));
  assert.deepEqual(Object.keys(properties).sort(), Object.keys(SETTING_DEFAULTS).sort());
  for (const [key, value] of Object.entries(SETTING_DEFAULTS)) assert.deepEqual(properties[key].default, value, key);
});

test('the dashboard\'s back end uses no product\'s API', () => {
  const files = fs.readdirSync(SERVER).filter((name) => name.endsWith('.ts'));
  for (const name of files) {
    const text = fs.readFileSync(path.join(SERVER, name), 'utf8');
    assert.doesNotMatch(text, /from ['"]vscode['"]|require\(['"]vscode['"]\)/, `${name} imports vscode`);
  }
});
