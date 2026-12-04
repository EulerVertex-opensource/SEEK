import type { ManuscriptProjectPaths } from '@seek/manuscript/config';
import type { ResearchAssistantConfig } from '@seek/kernel/protocol/config';
import { AgentIntegrationService } from './AgentIntegrationService';
import { generateAgentInstructions } from './CopilotInstructionsService';
import { FileService } from './FileService';
import { ProjectConfigService } from './ProjectConfigService';
import { SkillInstallerService } from './SkillInstallerService';

/** Where setup reports what it did. */
export interface SetupLog { appendLine(line: string): void }

/**
 * A project's setup, the same from every product and from the command line: its config, scaffold,
 * the bundled skills each agent loads, the agents' hooks and MCP server, and the agent guidance.
 * `productRoot` is where the product's built files are: `skills/` and `out/` (the agent scripts).
 * Existing research files are kept (see FileService.ensureProjectStructure).
 */
export class ProjectSetup {
  readonly files: FileService;
  readonly config: ProjectConfigService;
  readonly skills: SkillInstallerService;
  readonly agents: AgentIntegrationService;

  constructor(root: string | FileService, productRoot: string, private readonly log: SetupLog) {
    this.files = typeof root === 'string' ? new FileService(root) : root;
    this.config = new ProjectConfigService(this.files);
    this.skills = new SkillInstallerService(productRoot, this.files);
    this.agents = new AgentIntegrationService(this.files, productRoot, log);
  }

  /** Set the project up, or bring its setup up to date. */
  async run(): Promise<{ config: ResearchAssistantConfig; paths: ManuscriptProjectPaths }> {
    const log = this.log;
    const config = await this.config.loadOrDiscover();
    const paths = this.config.resolvePaths(config);
    const mainAlreadyExists = await this.files.exists(paths.mainTex);
    const bundledSkillNames = await this.skills.listBundledSkillNames();
    log.appendLine(`[refresh] Layout: ${config.layout}; main TeX: ${paths.mainTex}`);

    await this.config.save(config);
    log.appendLine('[refresh] Saved .research-assistant.json');

    await this.files.ensureProjectStructure(config, paths, !mainAlreadyExists, bundledSkillNames);
    log.appendLine('[refresh] Reconciled scaffold, .gitignore, .vscode settings, extension recommendations, and .latex-out');

    await this.skills.installBundledSkills(bundledSkillNames);
    log.appendLine('[refresh] Installed bundled agent skills');
    await this.agents.ensure(paths);
    log.appendLine('[refresh] Ensured Claude Code and Codex hooks and MCP configuration');

    await generateAgentInstructions([], this.files, paths);
    log.appendLine('[refresh] Regenerated agent guidance');
    return { config, paths };
  }
}
