import type { SettingsErrors } from '@seek/kernel/protocol/settings';

/**
 * The sync capability's settings: the `sync` block of .research-assistant.json, and the Sync group
 * of the dashboard's Settings view. Pure data, so the webview checks a patch as the extension does;
 * config.ts normalizes the block and reads it from disk.
 */

/** Git collaboration settings for `research-loop sync`. */
export interface SyncConfig {
  /** Main collaboration remote (GitHub or Overleaf). */
  remote: string;
  /** Branch on `remote`; defaults to the current branch. */
  branch?: string;
  /** Optional Overleaf remote that receives a fast-forward push after publishing to `remote`. */
  overleafRemote?: string;
  overleafBranch: string;
  strategy: 'rebase' | 'merge';
  /** Extra paths committed on publish, besides the research folders and the manuscript. */
  include: string[];
  /** Command that compiles the manuscript for `sync prepare --latex`, e.g. "latexmk -pdf -interaction=nonstopmode main.tex". */
  latexCommand?: string;
  signCommits: boolean;
  /** Overrides git user.email as the collaborator identity in records. */
  identity?: string;
}

export type AutoPullMode = 'pull' | 'notify' | 'off';

/** The Sync group of the Settings view. */
export interface SyncSettings {
  autoPull: AutoPullMode;
  autoPullIntervalMinutes: number;
  remote: string;
  branch?: string;
  overleafRemote?: string;
  overleafBranch: string;
  strategy: 'rebase' | 'merge';
  signCommits: boolean;
  identity?: string;
  latexCommand?: string;
  /** Shown as placeholders: what applies when a field is left empty. */
  defaults: { latexCommand: string; identity?: string };
}

/** A partial update of the Sync group; `null` clears an optional field. */
export interface SyncSettingsPatch {
  autoPull?: AutoPullMode;
  autoPullIntervalMinutes?: number;
  remote?: string;
  branch?: string | null;
  overleafRemote?: string | null;
  overleafBranch?: string;
  strategy?: 'rebase' | 'merge';
  signCommits?: boolean;
  identity?: string | null;
  latexCommand?: string | null;
}

export const AUTO_PULL_INTERVAL_MINUTES = [0, 1440] as const;

/** Git remote and branch names go into git arguments: no options, no ranges, no shell characters. */
const GIT_NAME = /^[A-Za-z0-9._/-]+$/;
function gitNameProblem(value: string): string | undefined {
  if (!GIT_NAME.test(value)) return 'Use letters, digits, ".", "_", "/", and "-" only.';
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/') || value.includes('..') || value.endsWith('.lock')) return 'Not a valid git name.';
  return undefined;
}

/** Check the Sync part of a settings patch before anything is written; errors are keyed `sync.<field>`. */
export function validateSyncPatch(sync: SyncSettingsPatch | undefined): SettingsErrors {
  const errors: SettingsErrors = {};
  if (!sync) return errors;
  const [min, max] = AUTO_PULL_INTERVAL_MINUTES;
  const interval = sync.autoPullIntervalMinutes;
  if (sync.autoPull !== undefined && !['pull', 'notify', 'off'].includes(sync.autoPull)) errors['sync.autoPull'] = 'Choose one of: pull, notify, off.';
  if (interval !== undefined && (typeof interval !== 'number' || !Number.isInteger(interval) || interval < min || interval > max)) errors['sync.autoPullIntervalMinutes'] = `Enter a whole number from ${min} to ${max}.`;
  if (sync.strategy !== undefined && !['rebase', 'merge'].includes(sync.strategy)) errors['sync.strategy'] = 'Choose one of: rebase, merge.';
  if (sync.signCommits !== undefined && typeof sync.signCommits !== 'boolean') errors['sync.signCommits'] = 'Expected on or off.';
  for (const key of ['remote', 'overleafBranch'] as const) {
    const value = sync[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value.trim()) { errors[`sync.${key}`] = 'Required.'; continue; }
    const problem = gitNameProblem(value.trim());
    if (problem) errors[`sync.${key}`] = problem;
  }
  for (const key of ['branch', 'overleafRemote'] as const) {
    const value = sync[key];
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) continue;
    const problem = typeof value === 'string' ? gitNameProblem(value.trim()) : 'Expected text.';
    if (problem) errors[`sync.${key}`] = problem;
  }
  for (const key of ['identity', 'latexCommand'] as const) {
    const value = sync[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) errors[`sync.${key}`] = 'Use a single line.';
  }
  return errors;
}
