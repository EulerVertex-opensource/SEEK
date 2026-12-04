import type { DashboardHost } from './host';
import { ProjectConfigService } from '@seek/cli/project/ProjectConfigService';
import { LoopHost } from './LoopHost';
import { AGENT_PROVIDERS } from '@seek/kernel/executors/AgentProviders';
import { defaultContextBudgets } from '@seek/kernel/controller/stages';
import { defaultLatexCommand, normalizeManuscriptConfig } from '@seek/manuscript/config';
import { AutoPullMode, SyncConfig, validateSyncPatch } from '@seek/sync/settings';
import { normalizeSyncConfig } from '@seek/sync/config';
import { applyLoopPatch, validateSettingsPatch } from '@seek/kernel/protocol/loopSettings';
import { ProviderSetting, SettingsErrors } from '@seek/kernel/protocol/settings';
import type { DashboardSettings, DashboardSettingsPatch } from '../messages';
import { LOOP_SETTINGS_PATH } from '@seek/kernel/store/files';

const budgetStages = () => Object.keys(defaultContextBudgets());
/** Sync fields stored in the shared .research-assistant.json; the others are the product's settings on this machine. */
const SHARED_SYNC_KEYS = ['remote', 'branch', 'overleafRemote', 'overleafBranch', 'strategy', 'signCommits', 'identity', 'latexCommand'] as const;

/**
 * The dashboard's Settings view: gathers settings from their three homes (the
 * product's settings, the shared project config, the local loop policy) and writes a patch back.
 */
export class SettingsService {
  constructor(private readonly host: DashboardHost, private readonly config: ProjectConfigService, private readonly loopHost: LoopHost) {}

  async payload(): Promise<DashboardSettings> {
    const vs = this.host.settings;
    const project = await this.config.loadOrDiscover();
    const sync = normalizeSyncConfig(project.sync as Partial<SyncConfig> | undefined);
    const { settings, problems } = await this.loopHost.loopSettings();
    const { queued, recentAuto } = await this.loopHost.approvalSummary();
    const installed = await this.host.availableAgents();
    return {
      agent: { provider: vs.get<ProviderSetting>('researchAssistant.loop.provider', 'auto'), useDefaultOnStart: vs.get<boolean>('researchAssistant.loop.useDefaultAgentOnStart', false), installed },
      loop: { ...settings, file: LOOP_SETTINGS_PATH, problems, queued },
      sync: {
        autoPull: vs.get<AutoPullMode>('researchAssistant.sync.autoPull', 'pull'),
        autoPullIntervalMinutes: vs.get<number>('researchAssistant.sync.autoPullIntervalMinutes', 5),
        remote: sync.remote, branch: sync.branch, overleafRemote: sync.overleafRemote, overleafBranch: sync.overleafBranch,
        strategy: sync.strategy, signCommits: sync.signCommits, identity: sync.identity, latexCommand: sync.latexCommand,
        defaults: { latexCommand: defaultLatexCommand(normalizeManuscriptConfig(project)), identity: await this.loopHost.gitIdentity() },
      },
      contextBudgets: { values: project.contextBudgets ?? {}, defaults: { ...defaultContextBudgets() } },
      recentAutoApprovals: recentAuto,
    };
  }

  /** Validate the whole patch first; write nothing when any field is invalid. Returns the errors (empty on success). */
  async update(patch: DashboardSettingsPatch): Promise<SettingsErrors> {
    const errors = { ...validateSettingsPatch(patch, budgetStages()), ...validateSyncPatch(patch.sync) };
    if (Object.keys(errors).length) return errors;

    const shared = SHARED_SYNC_KEYS.filter((key) => patch.sync?.[key] !== undefined);
    if (shared.length || patch.contextBudgets) {
      if (!(await this.config.hasSavedConfig())) return { '': 'Initialize the project first: shared settings live in .research-assistant.json.' };
      const project = await this.config.loadOrDiscover();
      if (shared.length) {
        const next: Record<string, unknown> = { ...(project.sync as Record<string, unknown> | undefined) };
        for (const key of shared) {
          const value = patch.sync![key];
          next[key] = typeof value === 'string' ? value.trim() || undefined : value ?? undefined;
        }
        project.sync = normalizeSyncConfig(next);
      }
      if (patch.contextBudgets) {
        const budgets: Record<string, number> = { ...project.contextBudgets };
        for (const [stage, value] of Object.entries(patch.contextBudgets)) {
          if (value === null) delete budgets[stage];
          else budgets[stage] = value;
        }
        project.contextBudgets = Object.keys(budgets).length ? budgets : undefined;
      }
      await this.config.save(project);
    }

    if (patch.loop) await this.loopHost.saveLoopSettings(applyLoopPatch((await this.loopHost.loopSettings()).settings, patch.loop));

    const updates: Array<[string, unknown]> = [
      ['loop.provider', patch.agent?.provider], ['loop.useDefaultAgentOnStart', patch.agent?.useDefaultOnStart],
      ['sync.autoPull', patch.sync?.autoPull], ['sync.autoPullIntervalMinutes', patch.sync?.autoPullIntervalMinutes],
    ];
    for (const [key, value] of updates) {
      if (value === undefined) continue;
      await this.host.settings.update(`researchAssistant.${key}`, value);
    }
    return {};
  }
}
