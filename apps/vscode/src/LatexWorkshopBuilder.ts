import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { LATEX_WORKSHOP_SETTINGS } from '@seek/cli/project/FileService';
import type { ManuscriptBuilder } from '@seek/dashboard/server/host';

const LATEX_WORKSHOP_ID = 'james-yu.latex-workshop';

/** The manuscript's build in VS Code: the LaTeX Workshop extension compiles it. */
export class LatexWorkshopBuilder implements ManuscriptBuilder {
  /** `panelColumn`: where the dashboard is, so the main file opens there and the dashboard comes back over it. */
  constructor(private readonly workspaceRoot: vscode.Uri, private readonly panelColumn: () => vscode.ViewColumn | undefined) {}

  available(): { ok: boolean; reason?: string } {
    return vscode.extensions.getExtension(LATEX_WORKSHOP_ID)
      ? { ok: true }
      : { ok: false, reason: 'LaTeX Workshop is not installed.' };
  }

  configurationConflicts(): string[] {
    return Object.entries(LATEX_WORKSHOP_SETTINGS)
      .filter(([key]) => key !== 'latex-workshop.latex.autoBuild.run')
      .filter(([key, expected]) => {
        const inspected = vscode.workspace.getConfiguration(undefined, this.workspaceRoot).inspect<unknown>(key);
        const configured = inspected?.workspaceFolderValue ?? inspected?.workspaceValue;
        return configured !== undefined && configured !== expected;
      })
      .map(([key]) => key);
  }

  autoBuild(): boolean {
    return vscode.workspace
      .getConfiguration('latex-workshop', this.workspaceRoot)
      .get<string>('latex.autoBuild.run', 'never') !== 'never';
  }

  async applyRecommendedSettings(): Promise<void> {
    const config = vscode.workspace.getConfiguration('latex-workshop', this.workspaceRoot);
    await config.update('latex.outDir', LATEX_WORKSHOP_SETTINGS['latex-workshop.latex.outDir'], vscode.ConfigurationTarget.Workspace);
    await config.update('latex.auxDir', LATEX_WORKSHOP_SETTINGS['latex-workshop.latex.auxDir'], vscode.ConfigurationTarget.Workspace);
  }

  async setAutoBuild(enabled: boolean): Promise<void> {
    await vscode.workspace
      .getConfiguration('latex-workshop', this.workspaceRoot)
      .update('latex.autoBuild.run', enabled ? 'onSave' : 'never', vscode.ConfigurationTarget.Workspace);
  }

  async install(): Promise<void> {
    await vscode.commands.executeCommand('workbench.extensions.installExtension', LATEX_WORKSHOP_ID);
  }

  async build(mainTex: string, outputPdf: string, focusDashboard: () => void): Promise<void> {
    const extension = vscode.extensions.getExtension(LATEX_WORKSHOP_ID);
    if (!extension) {
      throw new Error('LaTeX Workshop is not installed. Install the recommended extension to compile locally.');
    }
    await extension.activate();
    await vscode.window.showTextDocument(vscode.Uri.joinPath(this.workspaceRoot, mainTex), {
      viewColumn: this.panelColumn(),
      preserveFocus: false,
      preview: true,
    });
    const build = vscode.commands.executeCommand('latex-workshop.build');
    // LaTeX Workshop captures the active root when its command starts. Restore
    // the dashboard immediately while the compiler continues in the background.
    focusDashboard();
    await build;

    if (!(await waitForFile(path.join(this.workspaceRoot.fsPath, outputPdf), 60_000))) {
      throw new Error(
        `The build command did not produce ${outputPdf}. Check the LaTeX Workshop output and confirm that latexmk is installed.`
      );
    }
  }
}

async function waitForFile(file: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    if (fs.existsSync(file)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  return false;
}
