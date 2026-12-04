import { applyEdits, modify, parse, ParseError } from 'jsonc-parser';

/**
 * What the loop writes into each agent's project configuration so an autonomous run never stops to
 * ask for a permission (nobody is there to answer), and takes out again when autonomous mode is off.
 * Project files only, never the user's own settings. Pure builders: each keeps the rest of the file
 * as it was and is idempotent.
 */

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
const withNewline = (text: string) => (text.endsWith('\n') ? text : `${text}\n`);

/** Claude Code's tools an autonomous run uses without a prompt: shell, files, and the web. */
export const CLAUDE_UNATTENDED_ALLOW = ['Bash', 'Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch'];

function parseObject(text: string, name: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} is not a JSON object; fix it or remove it before refreshing.`);
  return value as Record<string, unknown>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((rule): rule is string => typeof rule === 'string') : []);

/**
 * Claude Code's project settings file (the one the loop already manages for its hooks), with allow
 * rules for the tools an autonomous run uses (`on`), or without them. A rule the researcher wrote
 * the same way is taken out with them when autonomous mode is turned off.
 */
export function buildClaudeUnattended(existingText: string, on: boolean, name = '.claude/settings.local.json'): string {
  const existing = parseObject(existingText, name);
  if (!existingText.trim() && !on) return existingText;
  let text = existingText.trim() ? existingText : '{}\n';
  const set = (keys: string[], value: unknown) => { text = applyEdits(text, modify(text, keys, value, FORMAT)); };
  const permissions = (existing.permissions && typeof existing.permissions === 'object' ? existing.permissions : {}) as Record<string, unknown>;
  const allow = strings(permissions.allow);
  const others = allow.filter((rule) => !CLAUDE_UNATTENDED_ALLOW.includes(rule));
  const wanted = on ? [...others, ...CLAUDE_UNATTENDED_ALLOW] : others;
  if (!same(allow, wanted)) set(['permissions', 'allow'], wanted.length ? wanted : undefined);
  return withNewline(text);
}

const CODEX_START = '# >>> SEEK autonomous mode (managed; removed when autonomous mode is off)';
const CODEX_END = '# <<< SEEK autonomous mode';

function withoutBlock(lines: string[], start: string, end: string): string[] {
  const from = lines.indexOf(start);
  const to = lines.indexOf(end);
  if (from < 0 || to < from) return lines;
  const rest = [...lines.slice(0, from), ...lines.slice(to + 1)];
  // The blank line the block was set off with goes with it.
  if (from > 0 && rest[from - 1] === '' && (rest[from] === undefined || rest[from] === '')) rest.splice(from - 1, 1);
  return rest;
}

/**
 * Codex's project config (`.codex/config.toml`) for an autonomous run (`on`), or without it: commands
 * run in Codex's workspace sandbox (the project writable) and Codex never asks for approval, so a
 * command that needs more fails instead of waiting. Codex reads this only in a trusted project, and
 * the VS Code panel only with its permissions set to Custom (config.toml). Top-level keys must come
 * before any table, so the block goes first in the file.
 */
export function buildCodexUnattended(existingToml: string, on: boolean): string {
  let lines = existingToml.replace(/\s*$/, '').split('\n');
  if (lines.length === 1 && lines[0] === '') lines = [];
  lines = withoutBlock(lines, CODEX_START, CODEX_END);
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!on) return lines.length ? `${lines.join('\n')}\n` : '';
  // A key the researcher already set at the top level stays theirs (TOML refuses a key set twice).
  const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
  const theirs = new Set(lines.slice(0, firstTable < 0 ? lines.length : firstTable).map((line) => /^\s*([A-Za-z_][\w-]*)\s*=/.exec(line)?.[1]).filter(Boolean));
  const keys = [['approval_policy', '"never"'], ['sandbox_mode', '"workspace-write"']].filter(([key]) => !theirs.has(key));
  if (!keys.length) return `${lines.join('\n')}\n`;
  const top = [CODEX_START, ...keys.map(([key, value]) => `${key} = ${value}`), CODEX_END];
  return [...top, ...(lines.length ? ['', ...lines] : []), ''].join('\n');
}
