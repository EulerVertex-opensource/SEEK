import * as crypto from 'crypto';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { FileService } from './FileService';
import { AGENT_PROVIDERS, LOOP_SCRIPT, LOOP_SKILL, MCP_SCRIPT, PROVIDER_IDS, RETIRED_SKILLS } from '@seek/kernel/executors/AgentProviders';
import { DRIVER_PATH } from '@seek/kernel/store/files';

// Codex and Antigravity share `.agents/skills`.
const SKILL_DESTINATIONS = [...new Set(PROVIDER_IDS.map((id) => AGENT_PROVIDERS[id].skillsDir))];
/** Built CLIs (under out/) copied into each skill's scripts folder. */
export const SKILL_SCRIPTS: Record<string, string[]> = {
  'research-loop': [LOOP_SCRIPT, MCP_SCRIPT],
  'research-maintenance': ['research-maintenance.cjs'],
  'draft-latex': ['manuscript-writing.cjs'],
};

/**
 * Installs the extension's bundled, agent-neutral skills into each supported
 * coding agent's repository-local discovery directory.
 *
 * The bundled `skills/` directory is the single source of truth. Keeping the
 * generated copies byte-for-byte identical prevents the Claude Code and Codex
 * variants from drifting apart.
 */
export class SkillInstallerService {
  constructor(
    /** Where the product keeps `skills/` and the built scripts in `out/`. */
    private readonly extensionRoot: string,
    private readonly fileService: FileService
  ) {}

  async listBundledSkillNames(): Promise<string[]> {
    const sourceRoot = path.join(this.extensionRoot, 'skills');
    const entries = await fsp.readdir(sourceRoot, { withFileTypes: true });
    const skillNames: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!(await this.hasSkillManifest(path.join(sourceRoot, entry.name)))) continue;
      skillNames.push(entry.name);
    }
    return skillNames;
  }

  /**
   * Hooks and the Claude MCP server run the project's copy of the loop driver,
   * while the extension runs its own engine. Reinstall the bundled skills when
   * the copy differs from this extension's build, so two engine versions never
   * write the same loop state. Returns true when it reinstalled.
   */
  async ensureCurrentDrivers(): Promise<boolean> {
    const bundled = await fsp.readFile(path.join(this.extensionRoot, 'out', LOOP_SCRIPT));
    let stale = false;
    for (const destinationRoot of SKILL_DESTINATIONS) {
      const installed = await fsp.readFile(this.fileService.fullPath(destinationRoot, LOOP_SKILL, 'scripts', LOOP_SCRIPT)).catch(() => undefined);
      if (!installed || Buffer.compare(installed, bundled) !== 0) stale = true;
    }
    if (stale) await this.installBundledSkills(await this.listBundledSkillNames());
    else await this.writeDriverStamp(bundled);
    return stale;
  }

  private async writeDriverStamp(driver: Uint8Array): Promise<void> {
    const sha256 = crypto.createHash('sha256').update(driver).digest('hex');
    await this.fileService.writeFile(DRIVER_PATH, JSON.stringify({ sha256, writtenAt: new Date().toISOString() }, null, 2) + '\n');
  }

  async installBundledSkills(skillNames: string[]): Promise<void> {
    const sourceRoot = path.join(this.extensionRoot, 'skills');
    for (const retired of RETIRED_SKILLS) {
      for (const destinationRoot of SKILL_DESTINATIONS) await this.removeRetiredSkill(destinationRoot, retired);
    }

    for (const skillName of skillNames) {
      const sourceSkill = path.join(sourceRoot, skillName);
      await Promise.all(SKILL_DESTINATIONS.map((destinationRoot) => this.copyDirectory(sourceSkill, this.fileService.fullPath(destinationRoot, skillName))));
      for (const script of SKILL_SCRIPTS[skillName] ?? []) {
        const content = await fsp.readFile(path.join(this.extensionRoot, 'out', script));
        await Promise.all(SKILL_DESTINATIONS.map(async (destinationRoot) => {
          const destination = this.fileService.fullPath(destinationRoot, skillName, 'scripts');
          await fsp.mkdir(destination, { recursive: true });
          await fsp.writeFile(path.join(destination, script), content);
        }));
        if (script === LOOP_SCRIPT) await this.writeDriverStamp(content);
      }
    }
  }

  /**
   * Remove an installed copy of a retired bundled skill. A folder is only
   * deleted when its SKILL.md names that skill and describes research work, so
   * a researcher's own skill that happens to share the name is left alone.
   */
  private async removeRetiredSkill(destinationRoot: string, name: string): Promise<void> {
    const folder = this.fileService.fullPath(destinationRoot, name);
    const manifest = await fsp.readFile(path.join(folder, 'SKILL.md'), 'utf8').catch(() => undefined);
    if (manifest === undefined || !isBundledSkillManifest(manifest, name)) return;
    await fsp.rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }

  private async hasSkillManifest(skillDirectory: string): Promise<boolean> {
    try { return (await fsp.stat(path.join(skillDirectory, 'SKILL.md'))).isFile(); } catch { return false; }
  }

  private async copyDirectory(source: string, destination: string): Promise<void> {
    await fsp.mkdir(destination, { recursive: true });
    const entries = await fsp.readdir(source, { withFileTypes: true });
    await Promise.all(entries.map(async (entry) => {
      const sourceEntry = path.join(source, entry.name);
      const destinationEntry = path.join(destination, entry.name);
      if (entry.isDirectory()) await this.copyDirectory(sourceEntry, destinationEntry);
      else if (entry.isFile()) await fsp.writeFile(destinationEntry, await fsp.readFile(sourceEntry));
    }));
  }
}

/** True for a SKILL.md this extension shipped under `name`: its frontmatter names the skill and it describes research nodes. */
export function isBundledSkillManifest(manifest: string, name: string): boolean {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(manifest)?.[1] ?? '';
  return new RegExp(`^name:\\s*${name}\\s*$`, 'm').test(frontmatter) && /research|\.research-assistant\.json|asset/i.test(manifest);
}
