import * as fs from 'fs';
import * as path from 'path';
import type {
  DashboardHost, DashboardPanel, FileDialogOptions, FileWatch, HostLog, InputOptions, KeptState, MessageOptions, PickItem, PickOptions, StatusItem,
} from '@seek/dashboard/server/host';
import { Emitter } from '@seek/dashboard/server/host';
import { PROVIDER_IDS, type AgentProvider } from '@seek/kernel/executors/AgentProviders';
import { LatexCommandBuilder } from './latex';
import type { PageChannel } from './protocol';
import { fileSettings, type FileSettings } from './settings';
import { watchFiles } from './watch';

/**
 * The dashboard's back end as the Antigravity App runs it, in a sidecar's host process: what VS
 * Code shows around its editors (popups, input boxes, pickers, the status bar, editors) the
 * dashboard's page in the side pane shows, and answers; the dashboard itself is the one panel.
 */

/** Kept state in a JSON file (what VS Code keeps for an extension). */
export class FileState implements KeptState {
  constructor(private readonly file: string) {}
  private read(): Record<string, unknown> {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return {}; }
  }
  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
  get<T>(key: string, fallback?: T): T | undefined { const values = this.read(); return key in values ? values[key] as T : fallback; }
  async update(key: string, value: unknown): Promise<void> {
    const values = this.read();
    if (value === undefined) delete values[key]; else values[key] = value;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(values, null, 2) + '\n');
  }
}

export interface AntigravityHostOptions {
  /** The project folder. */
  root: string;
  /** The built files the dashboard uses: out/ (the page, the agent scripts) and skills/. */
  extensionRoot: string;
  /** Where this host keeps its settings, state and logs (per machine). */
  dataDir: string;
  /** Appended to the file links the page loads, which the sidecar checks. */
  token?: string;
  /** Settings this host fixes, by full key. */
  overrides?: Record<string, unknown>;
  /** The project's own state from before the shared memory (SharedMemento) existed. */
  legacyState?: KeptState;
  /** Runs a dashboard command (the status item's click, the page's command menu). */
  runCommand: (id: string) => Promise<void>;
}

export class AntigravityHost implements DashboardHost {
  readonly root: string;
  readonly extensionRoot: string;
  readonly log: HostLog;
  readonly settings: FileSettings;
  readonly legacyState?: KeptState;
  readonly machineState: KeptState;
  readonly manuscript: LatexCommandBuilder;
  private readonly focused = new Emitter<void>();
  readonly onDidFocus = this.focused.event;
  private nextItem = 1;

  constructor(private readonly page: PageChannel, private readonly options: AntigravityHostOptions) {
    this.root = options.root;
    this.extensionRoot = options.extensionRoot;
    this.log = fileLog(options.dataDir);
    this.settings = fileSettings({ root: options.root, dataDir: options.dataDir, overrides: options.overrides });
    this.legacyState = options.legacyState;
    this.machineState = new FileState(path.join(options.dataDir, 'global-state.json'));
    this.manuscript = new LatexCommandBuilder(options.root, this.settings);
    let focused = false;
    page.onIncoming((message) => {
      if (message.type !== 'focus' || focused === message.focused) return;
      focused = message.focused;
      if (focused) this.focused.fire();
    });
  }

  async showMessage(level: 'info' | 'warning' | 'error', text: string, ...rest: [MessageOptions, ...string[]] | string[]): Promise<string | undefined> {
    const options: MessageOptions = typeof rest[0] === 'object' ? rest[0] : {};
    const items = (rest as unknown[]).filter((item): item is string => typeof item === 'string');
    const request = { kind: 'message' as const, severity: level, message: text, detail: options.detail, modal: options.modal, items };
    if (!items.length && !options.modal) { this.page.notify(request); return undefined; }
    const picked = await this.page.ask<number>(request);
    return typeof picked === 'number' ? items[picked] : undefined;
  }

  async pick<T extends string | PickItem>(items: readonly T[], options: PickOptions = {}): Promise<T | undefined> {
    const shown = items.map((item) => (typeof item === 'string' ? { label: item } : { label: item.label, description: item.description, detail: item.detail }));
    const answer = await this.page.ask<number>({ kind: 'quickPick', title: options.title, placeHolder: options.placeHolder, items: shown });
    return typeof answer === 'number' ? items[answer] : undefined;
  }

  async input(options: InputOptions): Promise<string | undefined> {
    let value = options.value;
    let error: string | undefined;
    for (;;) {
      const answer = await this.page.ask<string>({ kind: 'input', title: options.title, prompt: options.prompt, value, placeHolder: options.placeHolder, password: options.password, error });
      if (typeof answer !== 'string') return undefined;
      const problem = options.validateInput ? await options.validateInput(answer) : undefined;
      if (!problem) return answer;
      value = answer;
      error = problem;
    }
  }

  saveDialog(options: FileDialogOptions): Promise<string | undefined> { return this.pathDialog('save', options); }

  openDialog(options: FileDialogOptions): Promise<string | undefined> { return this.pathDialog('open', options); }

  /** The page asks for a path (it has no file dialog of its own); a relative one is under the project. */
  private async pathDialog(mode: 'save' | 'open', options: FileDialogOptions): Promise<string | undefined> {
    const answer = await this.page.ask<string>({ kind: 'path', mode, title: options.title, label: options.saveLabel ?? options.openLabel, value: options.defaultPath ?? this.root, folders: Boolean(options.folder) });
    const line = typeof answer === 'string' ? answer.split('\n').map((item) => item.trim()).find(Boolean) : undefined;
    if (!line) return undefined;
    return path.isAbsolute(line) ? line : path.join(this.root, line);
  }

  setStatusMessage(text: string, ms: number): void { this.page.notify({ kind: 'status', text, timeout: ms }); }

  createStatusItem(): StatusItem {
    const id = this.nextItem++;
    const page = this.page;
    let visible = false;
    let scheduled = false;
    const fields: Pick<StatusItem, 'text' | 'tooltip' | 'level' | 'command'> = { text: '', tooltip: '', level: undefined, command: undefined };
    // Several fields change at once: tell the page once, as they end up.
    const push = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        page.notify({ kind: 'statusItem', id, text: fields.text, tooltip: fields.tooltip || undefined, command: fields.command, level: fields.level, visible });
      });
    };
    const item = {
      show() { visible = true; push(); },
      hide() { visible = false; push(); },
      dispose() { visible = false; push(); },
    } as StatusItem;
    for (const key of ['text', 'tooltip', 'level', 'command'] as const) {
      Object.defineProperty(item, key, { enumerable: true, get: () => fields[key], set: (value) => { (fields as Record<string, unknown>)[key] = value; push(); } });
    }
    return item;
  }

  /** The page offers the text: copy it, or send it to the conversation (what VS Code's user pastes into the chat). */
  async writeClipboard(text: string): Promise<void> { this.page.notify({ kind: 'clipboard', text }); }

  /** The page opens it in the App (a PDF in its viewer, any file in its editor). */
  async openFile(fullPath: string, options?: { line?: number }): Promise<void> {
    this.page.notify({ kind: 'openFile', path: fullPath, line: options?.line === undefined ? undefined : Math.max(0, options.line - 1) });
  }

  async openExternal(target: string): Promise<void> {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !path.isAbsolute(target)) this.page.notify({ kind: 'openLink', url: target });
    else this.page.notify({ kind: 'openFile', path: target });
  }

  runCommand(id: string): Promise<void> { return this.options.runCommand(id); }

  /** Antigravity's agent is the App's own, and the only one here. */
  async availableAgents(): Promise<Record<AgentProvider, boolean>> {
    return Object.fromEntries(PROVIDER_IDS.map((id) => [id, id === 'antigravity'])) as Record<AgentProvider, boolean>;
  }

  /** Its chat is the conversation beside the side pane: nothing to open. */
  async openAgentChat(id: AgentProvider): Promise<boolean> { return id === 'antigravity'; }

  watch(glob: string): FileWatch { return watchFiles(this.root, glob); }

  /** The side pane shows one dashboard, under its own title. */
  createPanel(_title: string): DashboardPanel {
    const page = this.page;
    const received = new Emitter<unknown>();
    const disposed = new Emitter<void>();
    const listening = page.onIncoming((message) => { if (message.type === 'ui') received.fire(message.msg); });
    const token = this.options.token;
    return {
      setHtml: (html) => page.post({ type: 'html', html }),
      post: (msg) => page.post({ type: 'post', msg }),
      onMessage: received.event,
      onDidDispose: disposed.event,
      reveal: () => undefined,
      // A link relative to the page, which the sidecar serves from the extension's or the project's folder.
      fileUri: (fullPath, query) => `/file?p=${encodeURIComponent(fullPath)}${query ? `&${query}` : ''}${token ? `&token=${encodeURIComponent(token)}` : ''}`,
      cspSource: "'self'",
      dispose: () => { listening.dispose(); disposed.fire(); },
    };
  }
}

/** The log: a file per day in the host's data folder, and the sidecar's stderr. */
function fileLog(dataDir: string): HostLog {
  const file = path.join(dataDir, 'logs', `${new Date().toISOString().slice(0, 10)}.log`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* logging only */ }
  return {
    appendLine(line: string) {
      const text = `${line}\n`;
      try { fs.appendFileSync(file, text); } catch { /* logging only */ }
      process.stderr.write(text);
    },
    show() { /* the App has no output view */ },
  };
}
