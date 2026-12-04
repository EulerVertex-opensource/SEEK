import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs/promises';
import { FileService } from './FileService';
import type { SetupLog } from './setup';
import { ProjectPaths } from '@seek/kernel/protocol/config';
import { WORKER_TIERS, buildHooksFile, buildPreCommitHook, buildProjectMcpJson, buildWorkerAgent, upsertCodexMcpTable, workerAgentName } from './AgentIntegrationCore';
import { AGENT_PROVIDERS, LOOP_COMMAND, LOOP_SCRIPT, LOOP_SKILL, MCP_SCRIPT, MCP_SERVER_NAME, PROVIDER_IDS, loopScriptPath } from '@seek/kernel/executors/AgentProviders';
import { NodeGitRunner } from '@seek/kernel/host/gitRunner';
import { readLoopSettings } from '@seek/kernel/store/LoopSettingsStore';
import { buildClaudeUnattended, buildCodexUnattended } from './UnattendedConfig';

/**
 * Writes each agent's hook and MCP configuration for the research loop, driven
 * by `AGENT_PROVIDERS`. Codex reads MCP servers only from its user config, so
 * its bridge is registered in `~/.codex/config.toml` and finds the open project
 * through the bridge registry. Idempotent.
 */
export class AgentIntegrationService {
  /** The autonomous-mode value the agents' files were last written for. */
  unattendedApplied: boolean | undefined;

  constructor(private readonly fileService: FileService, private readonly extensionRoot: string, private readonly output: SetupLog) {}

  async ensure(_paths: ProjectPaths): Promise<string[]> {
    const root = this.fileService.root;
    const written: string[] = [];
    const upsert = async (file: string, build: (existing: string) => string) => {
      const existing = await this.fileService.readFile(file).catch(() => '');
      try {
        const content = build(existing);
        if (content !== existing) { await this.fileService.writeFile(file, content); written.push(file); }
      } catch (error: unknown) {
        this.output.appendLine(`[agents] Skipped ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    const autonomous = (await readLoopSettings(this.fileService)).settings.autonomy.enabled;
    this.unattendedApplied = autonomous;
    for (const id of PROVIDER_IDS) {
      const spec = AGENT_PROVIDERS[id];
      await upsert(spec.hooksFile, (existing) => buildHooksFile(id, existing, loopScriptPath(root, id)));
      const mcp = spec.mcp;
      if (mcp.kind === 'project-json') await upsert(mcp.file, (existing) => buildProjectMcpJson(existing, loopScriptPath(root, id, MCP_SCRIPT), root, mcp.file));
      else await this.registerCodexServer();
      if (spec.agentsDir) {
        for (const tier of WORKER_TIERS) {
          const file = `${spec.agentsDir}/${workerAgentName(tier)}.md`;
          const existing = await this.fileService.readFile(file).catch(() => '');
          const content = buildWorkerAgent(tier, existing, spec.skillsDir, LOOP_COMMAND, undefined, spec.workerFormat);
          if (content !== undefined && content !== existing) { await this.fileService.writeFile(file, content); written.push(file); }
        }
      }
    }
    written.push(...await this.ensureUnattended(autonomous));
    await this.ensurePreCommitHook(root).catch((error: unknown) => this.output.appendLine(`[agents] Skipped the git pre-commit check: ${error instanceof Error ? error.message : String(error)}`));
    if (written.length) this.output.appendLine(`[agents] Wrote ${written.join(', ')}`);
    return written;
  }

  /**
   * Each agent's project configuration for an autonomous run, so it never stops to ask: written while
   * autonomous mode is on, taken out when it is off. Claude Code's allow rules go into the settings
   * file that also holds the loop's hooks; Codex's approval and sandbox into the project's
   * `.codex/config.toml`. Antigravity has no such file: its agent preset is the researcher's.
   */
  async ensureUnattended(on: boolean): Promise<string[]> {
    const written: string[] = [];
    const upsert = async (file: string, build: (existing: string) => string) => {
      const existing = await this.fileService.readFile(file).catch(() => '');
      if (!existing && !on) return;
      try {
        const content = build(existing);
        if (content === existing) return;
        if (content.trim()) await this.fileService.writeFile(file, content);
        else await this.fileService.deleteFile(file);
        written.push(file);
      } catch (error: unknown) {
        this.output.appendLine(`[agents] Skipped ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    await upsert(AGENT_PROVIDERS.claude.hooksFile, (existing) => buildClaudeUnattended(existing, on, AGENT_PROVIDERS.claude.hooksFile));
    await upsert('.codex/config.toml', (existing) => buildCodexUnattended(existing, on));
    return written;
  }

  /** Install the research pre-commit check in the workspace's git repository, unless the repository manages its own hooks. */
  private async ensurePreCommitHook(root: string): Promise<void> {
    const git = new NodeGitRunner(root);
    const top = await git.run(['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return; // not a git repository
    const custom = await git.run(['config', '--get', 'core.hooksPath']);
    if (custom.code === 0 && custom.stdout.trim()) { this.output.appendLine(`[agents] core.hooksPath is set (${custom.stdout.trim()}); the research pre-commit check is not installed.`); return; }
    const hooks = await git.run(['rev-parse', '--git-path', 'hooks']);
    if (hooks.code !== 0) return;
    const project = path.relative(await fs.realpath(top.stdout.trim()), await fs.realpath(root)).split(path.sep).join('/') || '.';
    const script = path.posix.join(project, AGENT_PROVIDERS.codex.skillsDir, LOOP_SKILL, 'scripts', LOOP_SCRIPT);
    const file = path.join(path.resolve(root, hooks.stdout.trim()), 'pre-commit');
    const existing = await fs.readFile(file, 'utf8').catch(() => '');
    const content = buildPreCommitHook(existing, script, project);
    if (content === undefined) { this.output.appendLine(`[agents] ${file} is the repository's own hook; the research pre-commit check is not installed.`); return; }
    if (content === existing) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, { encoding: 'utf8', mode: 0o755 });
    await fs.chmod(file, 0o755);
    this.output.appendLine(`[agents] Installed the research pre-commit check in ${file}`);
  }

  /** Idempotently register the bundled MCP bridge in Codex's user config (only when Codex is installed). */
  private async registerCodexServer(): Promise<void> {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    try { await fs.access(codexHome); } catch { return; } // Codex is not installed on this machine
    const file = path.join(codexHome, 'config.toml');
    const script = path.join(this.extensionRoot, 'out', MCP_SCRIPT);
    try {
      const existing = await fs.readFile(file, 'utf8').catch(() => '');
      const updated = upsertCodexMcpTable(existing, script);
      if (updated === existing) return;
      await fs.writeFile(file, updated, 'utf8');
      this.output.appendLine(`[agents] Registered the ${MCP_SERVER_NAME} MCP server in ${file} (${script})`);
    } catch (error: unknown) {
      this.output.appendLine(`[agents] Could not register the MCP server with Codex: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
