import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { defaultLatexCommand, normalizeManuscriptConfig } from '@seek/manuscript/config';
import { LATEX_WORKSHOP_SETTINGS } from '@seek/cli/project/FileService';
import type { ManuscriptBuilder } from '@seek/dashboard/server/host';
import type { FileSettings } from './settings';

/**
 * The manuscript's build in the Antigravity App: the project's LaTeX command (as `sync prepare`
 * runs it), with LaTeX Workshop's settings, kept in the project's `.vscode/settings.json`, for what
 * VS Code would do with them (a project opened in both keeps one set).
 */

/** PATH with the usual TeX and package-manager folders, which an app started from the Dock may lack. */
function toolPath(): string {
  const extra = ['/Library/TeX/texbin', '/usr/local/texlive/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  return [...(process.env.PATH ?? '').split(path.delimiter), ...extra].filter((dir, index, all) => dir && all.indexOf(dir) === index).join(path.delimiter);
}

function latexCommand(root: string): string {
  let project: Record<string, any> = {};
  try { project = JSON.parse(fs.readFileSync(path.join(root, '.research-assistant.json'), 'utf8')); } catch { project = {}; }
  const configured = typeof project.sync?.latexCommand === 'string' && project.sync.latexCommand.trim() ? project.sync.latexCommand.trim() : undefined;
  return configured ?? defaultLatexCommand(normalizeManuscriptConfig(project));
}

/** Compile the manuscript with the project's LaTeX command; a failure carries the end of the log. */
export function buildLatex(root: string): Promise<void> {
  const command = latexCommand(root);
  return new Promise((resolve, reject) => {
    execFile('/bin/sh', ['-c', command], { cwd: root, env: { ...process.env, PATH: toolPath() }, timeout: 5 * 60_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
      if (!error) { resolve(); return; }
      const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-12).join('\n');
      reject(new Error(`The LaTeX build failed (${command}).\n${tail}`));
    });
  });
}

const AUTO_BUILD = 'latex-workshop.latex.autoBuild.run';

export class LatexCommandBuilder implements ManuscriptBuilder {
  constructor(private readonly root: string, private readonly settings: FileSettings) {}

  available(): { ok: boolean; reason?: string } { return { ok: true }; }

  autoBuild(): boolean { return this.settings.get<string>(AUTO_BUILD, 'never') !== 'never'; }

  async setAutoBuild(enabled: boolean): Promise<void> { await this.settings.write(AUTO_BUILD, enabled ? 'onSave' : 'never', 'project'); }

  configurationConflicts(): string[] {
    return Object.entries(LATEX_WORKSHOP_SETTINGS)
      .filter(([key]) => key !== AUTO_BUILD)
      .filter(([key, expected]) => { const configured = this.settings.inspect(key).workspaceValue; return configured !== undefined && configured !== expected; })
      .map(([key]) => key);
  }

  async applyRecommendedSettings(): Promise<void> {
    for (const key of ['latex-workshop.latex.outDir', 'latex-workshop.latex.auxDir'] as const) await this.settings.write(key, LATEX_WORKSHOP_SETTINGS[key], 'project');
  }

  /** Nothing to install: the build uses the TeX on this machine. */
  async install(): Promise<void> { /* nothing */ }

  async build(_mainTex: string, _outputPdf: string, focusDashboard: () => void): Promise<void> {
    await buildLatex(this.root);
    focusDashboard();
  }
}
