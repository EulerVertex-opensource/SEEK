import { loadProjectConfig } from '@seek/kernel/host/fsFiles';
import { normalizeRelative } from '@seek/kernel/store/ProjectPathsCore';
import type { SyncConfig } from './settings';

/** The `sync` block of .research-assistant.json: normalized, and read from a project on disk. */

const optionalText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

export function normalizeSyncConfig(raw: Partial<SyncConfig> | undefined): SyncConfig {
  const sync = raw ?? {};
  return {
    remote: optionalText(sync.remote) ?? 'origin',
    branch: optionalText(sync.branch),
    overleafRemote: optionalText(sync.overleafRemote),
    overleafBranch: optionalText(sync.overleafBranch) ?? 'master',
    strategy: sync.strategy === 'merge' ? 'merge' : 'rebase',
    include: Array.isArray(sync.include) ? sync.include.map((item) => normalizeRelative(item, '.')).filter((item) => item !== '.') : [],
    latexCommand: optionalText(sync.latexCommand),
    signCommits: sync.signCommits === true,
    identity: optionalText(sync.identity),
  };
}

/** The project's `sync` block, normalized; `latexCommand` stays unset unless the project sets it (the hosts default it from the manuscript capability). */
export async function loadSyncConfig(root: string): Promise<SyncConfig> {
  return normalizeSyncConfig((await loadProjectConfig(root)).sync as Partial<SyncConfig> | undefined);
}
