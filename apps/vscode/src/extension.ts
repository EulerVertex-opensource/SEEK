import * as vscode from 'vscode';
import { commandHandlers } from '@seek/dashboard/server/commands';
import { DashboardServer } from '@seek/dashboard/server/DashboardServer';
import { PRODUCT_NAME } from '@seek/kernel/protocol/vocabulary';
import { PROJECT_CONFIG_PATH } from '@seek/kernel/store/ProjectPathsCore';
import { STATE_PATH } from '@seek/kernel/store/files';
import { VsCodeHost } from './VsCodeHost';

let provider: DashboardServer | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders?.length) {
    vscode.window.showErrorMessage(
      `${PRODUCT_NAME}: Please open a folder first.`
    );
    return;
  }

  const workspaceRoot = workspaceFolders[0].uri;
  const output = vscode.window.createOutputChannel(`${PRODUCT_NAME}`);
  output.appendLine(`[activate] Extension ${context.extension.packageJSON.version ?? 'unknown'} loaded.`);
  output.appendLine(`[activate] Workspace: ${workspaceRoot.fsPath}`);
  const host = new VsCodeHost(context, workspaceRoot, output);
  const server = new DashboardServer(host);
  provider = server;
  void server.start().catch((error: unknown) => {
    output.appendLine(`[startup] Failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  void openForNewProject(context, workspaceRoot, server);

  // The dashboard's commands, as every product has them (see commandHandlers).
  const commands = Object.entries(commandHandlers(server, host)).map(([id, handler]) => vscode.commands.registerCommand(id, handler));

  // Links in the agent chat (the teach skill names results with them) open that node's page in the dashboard.
  const uriHandler = vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      const id = new URLSearchParams(uri.query).get('id');
      if (uri.path === '/node' && id) await server.showNode(id);
    },
  });
  // From a research file open in the editor (e.g. a file link in the chat) to its page in the dashboard.
  const showNodeInDashboard = vscode.commands.registerCommand('research-assistant.showNodeInDashboard', async (resource?: vscode.Uri) => {
    const file = resource ?? vscode.window.activeTextEditor?.document.uri;
    if (!file || !file.path.endsWith('.md')) { void vscode.window.showInformationMessage('Open a research file (a result, definition, idea, or plan) first.'); return; }
    await server.showNode(file.path.slice(file.path.lastIndexOf('/') + 1, -'.md'.length));
  });

  // A dashboard link clicked in an agent chat opens its link file in an editor: show the node instead.
  const followLinks = vscode.window.onDidChangeActiveTextEditor((editor) => {
    const uri = editor?.document.uri;
    if (uri?.scheme !== 'file') return;
    void server.followDashboardLink(uri.fsPath, async () => {
      const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === uri.fsPath);
      await vscode.window.tabGroups.close(tabs);
    });
  });
  // A research file saved by hand in the editor (an approval by status edit, say), not one an agent wrote.
  const editorSaves = vscode.workspace.onDidSaveTextDocument((document) => {
    if (vscode.window.activeTextEditor?.document !== document || document.uri.scheme !== 'file') return;
    void server.onEditorSave(document.uri.fsPath, document.getText());
  });

  context.subscriptions.push(output, followLinks, editorSaves, uriHandler, showNodeInDashboard, ...commands);
}

/**
 * A project just set up (from the command line, say: research-loop setup) whose loop never ran yet
 * shows its dashboard when its window opens, once: the researcher sees it before the first run.
 */
async function openForNewProject(context: vscode.ExtensionContext, root: vscode.Uri, server: DashboardServer): Promise<void> {
  const shown = 'dashboard.shownForNewProject';
  if (context.workspaceState.get<boolean>(shown)) return;
  const exists = async (relative: string) => {
    try { await vscode.workspace.fs.stat(vscode.Uri.joinPath(root, relative)); return true; } catch { return false; }
  };
  if (!(await exists(PROJECT_CONFIG_PATH)) || await exists(STATE_PATH)) return;
  await context.workspaceState.update(shown, true);
  await server.open();
}

export function deactivate(): void {
  provider?.dispose();
  provider = undefined;
}
