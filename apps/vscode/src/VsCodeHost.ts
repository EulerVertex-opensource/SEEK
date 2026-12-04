import * as path from 'path';
import * as vscode from 'vscode';
import { LATEX_OUTPUT_DIRECTORY } from '@seek/cli/project/FileService';
import type {
  DashboardHost, DashboardPanel, FileDialogOptions, FileWatch, HostSettings, InputOptions, MessageOptions, PickItem, PickOptions, StatusItem,
} from '@seek/dashboard/server/host';
import { AGENT_PROVIDERS, type AgentProvider } from '@seek/kernel/executors/AgentProviders';
import { agentAvailable, availableAgents } from './agentAvailability';
import { LatexWorkshopBuilder } from './LatexWorkshopBuilder';

/** The dashboard's back end, as VS Code (and editors built on it) runs it. */
export class VsCodeHost implements DashboardHost {
  readonly root: string;
  readonly extensionRoot: string;
  readonly log: vscode.OutputChannel;
  readonly settings: HostSettings;
  readonly legacyState: vscode.Memento;
  readonly machineState: vscode.Memento;
  readonly manuscript: LatexWorkshopBuilder;
  readonly onDidFocus: DashboardHost['onDidFocus'] = (listener) => vscode.window.onDidChangeWindowState((state) => { if (state.focused) listener(); });
  /** The dashboard's webview, while it is open. */
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly context: vscode.ExtensionContext, private readonly workspaceRoot: vscode.Uri, output: vscode.OutputChannel) {
    this.root = workspaceRoot.fsPath;
    this.extensionRoot = context.extensionUri.fsPath;
    this.log = output;
    this.legacyState = context.workspaceState;
    this.machineState = context.globalState;
    this.settings = vsCodeSettings();
    this.manuscript = new LatexWorkshopBuilder(workspaceRoot, () => this.panel?.viewColumn);
  }

  async showMessage(level: 'info' | 'warning' | 'error', text: string, ...rest: [MessageOptions, ...string[]] | string[]): Promise<string | undefined> {
    const show = level === 'error' ? vscode.window.showErrorMessage : level === 'warning' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    return show(text, ...(rest as string[]));
  }

  async pick<T extends string | PickItem>(items: readonly T[], options?: PickOptions): Promise<T | undefined> {
    return vscode.window.showQuickPick(items as unknown as T[] & vscode.QuickPickItem[], options) as Promise<T | undefined>;
  }

  async input(options: InputOptions): Promise<string | undefined> {
    return vscode.window.showInputBox(options);
  }

  async saveDialog(options: FileDialogOptions): Promise<string | undefined> {
    const picked = await vscode.window.showSaveDialog({
      title: options.title, saveLabel: options.saveLabel, filters: options.filters,
      defaultUri: options.defaultPath ? vscode.Uri.file(options.defaultPath) : undefined,
    });
    return picked?.fsPath;
  }

  async openDialog(options: FileDialogOptions): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      title: options.title, openLabel: options.openLabel, filters: options.filters,
      defaultUri: options.defaultPath ? vscode.Uri.file(options.defaultPath) : undefined,
      canSelectFiles: !options.folder, canSelectFolders: Boolean(options.folder), canSelectMany: false,
    });
    return picked?.[0]?.fsPath;
  }

  setStatusMessage(text: string, ms: number): void { vscode.window.setStatusBarMessage(text, ms); }

  createStatusItem(): StatusItem {
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    let level: StatusItem['level'];
    let tooltip = '';
    return {
      get text() { return item.text; },
      set text(value: string) { item.text = value; },
      get tooltip() { return tooltip; },
      set tooltip(value: string) { tooltip = value; item.tooltip = new vscode.MarkdownString(value); },
      get level() { return level; },
      set level(value: StatusItem['level']) {
        level = value;
        item.backgroundColor = value === 'error' ? new vscode.ThemeColor('statusBarItem.errorBackground')
          : value === 'warning' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      },
      get command() { return typeof item.command === 'string' ? item.command : undefined; },
      set command(value: string | undefined) { item.command = value; },
      show: () => item.show(),
      hide: () => item.hide(),
      dispose: () => item.dispose(),
    };
  }

  async writeClipboard(text: string): Promise<void> { await vscode.env.clipboard.writeText(text); }

  async openFile(fullPath: string, options?: { line?: number; viewer?: boolean }): Promise<void> {
    const uri = vscode.Uri.file(fullPath);
    if (options?.viewer) { await vscode.commands.executeCommand('vscode.open', uri); return; }
    if (options?.line === undefined) { await vscode.window.showTextDocument(uri); return; }
    const document = await vscode.workspace.openTextDocument(uri);
    const line = Math.max(0, options.line - 1);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(line, 0, line, 0) });
  }

  async openExternal(target: string): Promise<void> {
    await vscode.env.openExternal(/^[a-z][a-z0-9+.-]*:/i.test(target) && !path.isAbsolute(target) ? vscode.Uri.parse(target) : vscode.Uri.file(target));
  }

  async runCommand(id: string): Promise<void> { await vscode.commands.executeCommand(id); }

  availableAgents(): Promise<Record<AgentProvider, boolean>> { return availableAgents(); }

  async openAgentChat(id: AgentProvider): Promise<boolean> {
    if (!(await agentAvailable(id))) return false;
    await vscode.commands.executeCommand(AGENT_PROVIDERS[id].openChatCommand);
    return true;
  }

  watch(glob: string): FileWatch {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.workspaceRoot, glob));
    const event = (source: vscode.Event<vscode.Uri>): FileWatch['onDidChange'] => (listener) => source((uri) => listener(uri.fsPath));
    return {
      onDidCreate: event(watcher.onDidCreate),
      onDidChange: event(watcher.onDidChange),
      onDidDelete: event(watcher.onDidDelete),
      dispose: () => watcher.dispose(),
    };
  }

  createPanel(title: string): DashboardPanel {
    const panel = vscode.window.createWebviewPanel('researchDashboard', title, vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'out', 'webview'),
        vscode.Uri.joinPath(this.workspaceRoot, LATEX_OUTPUT_DIRECTORY),
      ],
    });
    this.panel = panel;
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
    return {
      setHtml: (html) => { panel.webview.html = html; },
      post: (message) => { void panel.webview.postMessage(message); },
      onMessage: (listener) => panel.webview.onDidReceiveMessage(listener),
      onDidDispose: (listener) => panel.onDidDispose(() => listener()),
      // Where it is, and take focus: after a build opened the main file over it, the dashboard comes back.
      reveal: () => panel.reveal(panel.viewColumn, false),
      fileUri: (fullPath, query) => {
        const uri = vscode.Uri.file(fullPath);
        return panel.webview.asWebviewUri(query ? uri.with({ query }) : uri).toString();
      },
      cspSource: panel.webview.cspSource,
      dispose: () => panel.dispose(),
    };
  }
}

/** `researchAssistant.*` in VS Code's settings; a personal setting goes to the user's, unless the project overrides it. */
function vsCodeSettings(): HostSettings {
  const split = (key: string) => { const dot = key.indexOf('.'); return [key.slice(0, dot), key.slice(dot + 1)] as const; };
  return {
    get: <T>(key: string, fallback: T) => { const [section, rest] = split(key); return vscode.workspace.getConfiguration(section).get<T>(rest, fallback); },
    explicit: <T>(key: string) => {
      const [section, rest] = split(key);
      const value = vscode.workspace.getConfiguration(section).inspect<T>(rest);
      return value?.workspaceValue ?? value?.globalValue;
    },
    update: async (key, value) => {
      const [section, rest] = split(key);
      const config = vscode.workspace.getConfiguration(section);
      const target = config.inspect(rest)?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await config.update(rest, value, target);
    },
    onDidChange: (listener) => vscode.workspace.onDidChangeConfiguration((event) => listener((section) => event.affectsConfiguration(section))),
  };
}
