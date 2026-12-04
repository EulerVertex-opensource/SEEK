import type { AgentProvider as AgentId } from '@seek/kernel/executors/AgentProviders';

/**
 * What the dashboard's back end needs from the product it runs in (the VS Code extension, the
 * Antigravity App plugin, ...). The back end itself reads and writes the project's files with
 * Node and runs the research loop; everything the researcher sees around the dashboard, and
 * everything that differs between products, goes through this interface. Each product implements
 * it once, in its own folder under apps/.
 */

export interface Disposable { dispose(): unknown }

/** A listener registry, as products and the back end both use it. */
export type Event<T> = (listener: (value: T) => unknown) => Disposable;

export class Emitter<T = void> implements Disposable {
  private listeners = new Set<(value: T) => unknown>();
  readonly event: Event<T> = (listener) => {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  };
  /** A listener that throws is logged and does not stop the others, as in VS Code. */
  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      try { void listener(value); } catch (error) { console.error('[event] a listener failed:', error); }
    }
  }
  dispose(): void { this.listeners.clear(); }
}

/** One choice in a picker; extra fields ride along and come back with the pick. */
export interface PickItem { label: string; description?: string; detail?: string }

export interface PickOptions { title?: string; placeHolder?: string; ignoreFocusOut?: boolean; matchOnDescription?: boolean }

export interface InputOptions {
  title?: string;
  prompt?: string;
  value?: string;
  placeHolder?: string;
  password?: boolean;
  ignoreFocusOut?: boolean;
  /** An error message for the text so far, or nothing when it is fine. */
  validateInput?: (value: string) => string | undefined | null | Promise<string | undefined | null>;
}

export interface MessageOptions { modal?: boolean; detail?: string }

/** A file to choose, by its full path; `filters` maps a label to extensions without the dot. */
export interface FileDialogOptions { title?: string; defaultPath?: string; filters?: Record<string, string[]>; saveLabel?: string; openLabel?: string; folder?: boolean }

/** The loop's item in the product's status bar. */
export interface StatusItem extends Disposable {
  text: string;
  /** Markdown. */
  tooltip: string;
  level: 'error' | 'warning' | undefined;
  /** The product command a click runs. */
  command: string | undefined;
  show(): void;
  hide(): void;
}

/** Changes to the files a pattern matches, each by its full path. */
export interface FileWatch extends Disposable {
  onDidCreate: Event<string>;
  onDidChange: Event<string>;
  onDidDelete: Event<string>;
}

/** The product's own settings (`researchAssistant.*`), each by its full key. */
export interface HostSettings {
  get<T>(key: string, fallback: T): T;
  /** What the researcher set themselves (for this project, else for the machine), ignoring the default. */
  explicit<T>(key: string): T | undefined;
  /** Save a personal setting where the product keeps it (VS Code: the project's when the project sets it, else the user's). */
  update(key: string, value: unknown): Promise<void>;
  /** Fires with a test for which settings changed. */
  onDidChange: Event<(section: string) => boolean>;
}

/** What VS Code's Memento is to an extension: a little state kept per project between sessions. */
export interface KeptState {
  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** The log a product shows when asked ("Show Output"). */
export interface HostLog {
  appendLine(line: string): void;
  show(preserveFocus?: boolean): void;
}

/** The panel the dashboard page is shown in. */
export interface DashboardPanel extends Disposable {
  /** Load the page (an HTML document, dashboardHtml). */
  setHtml(html: string): void;
  post(message: unknown): void;
  onMessage: Event<unknown>;
  onDidDispose: Event<void>;
  reveal(): void;
  /** The address the page loads a file from (the built page, the manuscript PDF), with an optional query. */
  fileUri(fullPath: string, query?: string): string;
  /** The page files' origin, for the Content-Security-Policy. */
  readonly cspSource: string;
}

/** The manuscript's build and preview, as the product offers it. */
export interface ManuscriptBuilder {
  /** Whether a build is possible here at all; `reason` says what is missing when it is not. */
  available(): { ok: boolean; reason?: string };
  /** Whether the product rebuilds the manuscript on save by itself. */
  autoBuild(): boolean;
  setAutoBuild(enabled: boolean): Promise<void>;
  /** Settings of the product that fight the project's output folder. */
  configurationConflicts(): string[];
  applyRecommendedSettings(): Promise<void>;
  /** Install what a build needs, if the product can. */
  install(): Promise<void>;
  /** Compile `mainTex` (relative to the project) into `outputPdf` (relative to the project). */
  build(mainTex: string, outputPdf: string, focusDashboard: () => void): Promise<void>;
}

export interface DashboardHost {
  /** The project folder. */
  readonly root: string;
  /** Where the product's files are: `out/` (the built page and the agent scripts) and `skills/`. */
  readonly extensionRoot: string;
  readonly log: HostLog;
  readonly settings: HostSettings;
  /** The product's own kept state, read when the shared one (SharedMemento) has nothing yet. */
  readonly legacyState?: { get<T>(key: string): T | undefined };
  /** State kept for the researcher on this machine across projects (the dashboard's layout). */
  readonly machineState: KeptState;
  readonly manuscript: ManuscriptBuilder;

  /** A message with buttons, as VS Code shows it: `rest` is the buttons, or options and then the buttons. Resolves to the button chosen. */
  showMessage(level: 'info' | 'warning' | 'error', text: string, ...rest: [MessageOptions, ...string[]] | string[]): Promise<string | undefined>;
  pick<T extends string | PickItem>(items: readonly T[], options?: PickOptions): Promise<T | undefined>;
  input(options: InputOptions): Promise<string | undefined>;
  saveDialog(options: FileDialogOptions): Promise<string | undefined>;
  openDialog(options: FileDialogOptions): Promise<string | undefined>;
  /** A short note in the status bar; `$(icon)` names may appear in it. */
  setStatusMessage(text: string, ms: number): void;
  createStatusItem(): StatusItem;
  writeClipboard(text: string): Promise<void>;

  /** Open a file (full path) in the product's editor, at a line (1-based) when given; `viewer`: in whatever viewer the product has for its type (a PDF). */
  openFile(fullPath: string, options?: { line?: number; viewer?: boolean }): Promise<void>;
  /** Open a file (full path) or link with the system's application for it. */
  openExternal(target: string): Promise<void>;
  /** The product command that runs a dashboard action (e.g. 'research-assistant.openOverview'). */
  runCommand(id: string): Promise<void>;

  /** Which agents can be opened here, each by id. */
  availableAgents(): Promise<Record<AgentId, boolean>>;
  /** Open the agent's chat; false when it is not available here. */
  openAgentChat(id: AgentId): Promise<boolean>;

  /** Watch the files a glob matches under the project. */
  watch(glob: string): FileWatch;
  /** The window came back into focus. */
  onDidFocus: Event<void>;

  createPanel(title: string): DashboardPanel;
}
