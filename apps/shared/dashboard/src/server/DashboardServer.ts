import * as fsp from 'fs/promises';
import * as crypto from 'crypto';
import * as path from 'path';
import { readLoopSettings } from '@seek/kernel/store/LoopSettingsStore';
import { DASHBOARD_LINKS_DIR, writeDashboardLinks } from '@seek/kernel/store/files';
import { FileService } from '@seek/cli/project/FileService';
import { NodeIndexService } from './NodeIndexService';
import { PaperIndexService } from './PaperIndexService';
import { WebviewMessage, ExtensionMessage } from '../messages';
import { NodeType, ResearchStatus } from '@seek/kernel/protocol/families';
import { RemarkView, ResearchNode } from '@seek/kernel/protocol/nodes';
import { UIState, DEFAULT_UI_STATE } from '@seek/kernel/protocol/dashboard';
import type { ManuscriptBuildPhase, ManuscriptStatus, ProjectPathSummary } from '../messages';
import { ResearchAssistantConfig } from '@seek/kernel/protocol/config';
import { ManuscriptProjectPaths } from '@seek/manuscript/config';
import { Remarks } from '@seek/kernel/store/Remarks';
import { generateAgentInstructions } from '@seek/cli/project/CopilotInstructionsService';
import { ProjectConfigService } from '@seek/cli/project/ProjectConfigService';
import { ProjectSetup } from '@seek/cli/project/setup';
import { EmptyManuscriptError, ManuscriptBuildService } from './ManuscriptBuildService';
import { requirePaperPdfPath } from './PaperPdfPath';
import { LoopHost } from './LoopHost';
import { SharedMemento } from './SharedMemento';
import { SettingsService } from './SettingsService';
import { DRAFT_MANUSCRIPT_PROMPT } from '@seek/manuscript/emptiness';
import { parseWritingOutline } from '@seek/manuscript/outline';
import { summarizeProject } from '@seek/kernel/protocol/project';
import type { PackageModal } from '@seek/kernel/library/types';
import { dashboardHtml } from '../page';
import type { DashboardHost, DashboardPanel, Disposable, HostLog } from './host';
import { OverlayFiles, migrateProject, migrationReasons } from '@seek/kernel/store/SchemaMigration';
import { PRODUCT_NAME } from '@seek/kernel/protocol/vocabulary';

const UI_STATE_KEY = 'researchAssistant.uiState';

/**
 * The dashboard's back end: it loads the project, answers the page's messages, keeps the page
 * current as files change, and owns the research loop's host side (LoopHost). It runs in whichever
 * product shows the dashboard, through DashboardHost.
 */
export class DashboardServer implements Disposable {
  private panel: DashboardPanel | undefined;
  private watchers: Disposable[] = [];
  private readonly subscriptions: Disposable[] = [];
  /** Index problems last shown, so a refresh only raises new ones. */
  private reportedProblems = '';
  private migrationOffered = false;
  private startup: Promise<void> | undefined;

  private readonly fileService: FileService;
  private readonly configService: ProjectConfigService;
  private nodeIndex: NodeIndexService | undefined;
  private paperIndex: PaperIndexService | undefined;
  private paths: ManuscriptProjectPaths | undefined;
  /** The project's setup: its scaffold, skills, and agent hooks (the same as `research-loop setup`). */
  private readonly setup: ProjectSetup;
  readonly loopHost: LoopHost;
  /** Show the Overview once the newly opened dashboard has loaded. */
  private pendingOverview = false;
  /** A node to show once the dashboard has loaded. */
  private pendingNode: string | undefined;
  private pendingPackageModal: PackageModal | undefined;
  private integrationEnsured = false;
  private readonly manuscriptBuildService: ManuscriptBuildService;
  private manuscriptPhase: ManuscriptBuildPhase = 'idle';
  /** The last build found nothing to typeset (sections that are all blank), until the next build. */
  private manuscriptBuiltEmpty = false;
  private manuscriptMessage: string | undefined;
  private readonly output: HostLog;
  /** The Overview tab asked for data at least once; only then are updates pushed. */
  private graphWanted = false;
  private graphTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly settingsService: SettingsService;
  /** The Settings view asked for data at least once; only then are changes pushed. */
  private settingsWanted = false;
  private syncStateTimer: ReturnType<typeof setTimeout> | undefined;
  private syncStateRunning = false;
  private syncStatePending = false;

  constructor(private readonly host: DashboardHost) {
    this.output = host.log;
    this.fileService = new FileService(host.root);
    this.setup = new ProjectSetup(this.fileService, host.extensionRoot, this.output);
    this.configService = this.setup.config;
    // Shared with every product that opens this project, so they agree on the settings set last (see SharedMemento).
    this.loopHost = new LoopHost(host, this.fileService, this.output, new SharedMemento(host.root, host.legacyState));
    this.manuscriptBuildService = new ManuscriptBuildService(host, this.fileService);
    this.settingsService = new SettingsService(host, this.configService, this.loopHost);
    this.loopHost.onDidChangeState(() => this.scheduleGraph());
    this.loopHost.setNodeSource(() => this.nodeIndex?.getAll() ?? []);
    this.loopHost.setOverviewHandler(() => this.openOverview());
    this.loopHost.setNodeHandler((id) => this.showNode(id));
    this.loopHost.onDidChangeSettings(() => { void this.sendSettings(); void this.applyUnattended(); });
    // Not onDidChangeState: computing the badge goes through the loop core, which fires it again.
    this.loopHost.onDidSync(() => this.scheduleSyncState(0));
    this.subscriptions.push(host.settings.onDidChange((affects) => { if (affects('researchAssistant')) void this.sendSettings(); }));
  }

  /**
   * A dashboard link clicked in an agent chat opens its link file (see dashboardLinkPath): when
   * `fullPath` is one, `close` its editor and show the node's page instead.
   */
  async followDashboardLink(fullPath: string, close: () => Promise<unknown>): Promise<void> {
    const folder = path.join(this.fileService.root, DASHBOARD_LINKS_DIR) + path.sep;
    if (!fullPath.startsWith(folder) || !fullPath.endsWith('.md')) return;
    let id = path.basename(fullPath, '.md');
    // A remark has no page of its own: open the result it is on, where the dashboard lists it.
    if (id.startsWith('remark_') && this.paths) {
      const target = await this.fileService.readFile(`${this.paths.remarks}/${id}.md`).then((raw) => /^target:\s*['"]?([a-z][a-z0-9_]*)/m.exec(raw)?.[1]).catch(() => undefined);
      if (target) id = target;
    }
    await close().then(undefined, () => undefined);
    await this.showNode(id);
  }

  start(): Promise<void> {
    this.startup ??= this.loadProject().catch((error: unknown) => {
      this.startup = undefined;
      throw error;
    });
    return this.startup;
  }

  /** The researcher saved a file in the product's editor (see LoopHost.onEditorSave). */
  onEditorSave(fullPath: string, text: string): Promise<void> { return this.loopHost.onEditorSave(fullPath, text); }

  dispose(): void {
    this.watchers.forEach((watcher) => watcher.dispose());
    this.watchers = [];
    this.subscriptions.forEach((item) => item.dispose());
    this.loopHost.dispose();
  }

  /** Open the dashboard on its Overview (status bar clicks and loop popups land here). */
  async openOverview(): Promise<void> {
    const existing = Boolean(this.panel);
    if (!existing) this.pendingOverview = true;
    await this.open();
    if (existing) { this.send({ type: 'showView', view: 'graph' }); this.scheduleGraph(); }
  }

  /** Open the dashboard on one node's page: links in the agent chat (the URI handler) and the editor's title button land here. */
  async showNode(id: string): Promise<void> {
    const existing = Boolean(this.panel);
    if (!existing) this.pendingNode = id;
    await this.open();
    if (existing) this.send({ type: 'showNode', id });
  }

  async open(): Promise<void> {
    await this.start();
    if (this.panel) {
      this.panel.reveal();
      return;
    }

    const panel = this.host.createPanel(PRODUCT_NAME);
    this.panel = panel;

    panel.onMessage((msg) => {
      this.handleMessage(msg as WebviewMessage);
    });

    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });

    // Attach message listeners before loading HTML: the webview posts `ready`
    // as soon as React mounts, and losing it leaves all panels uninitialized.
    panel.setHtml(this.getHtml(panel));
  }

  /**
   * Recreate missing project scaffolding, reinstall bundled skills for every
   * supported agent, and regenerate the agent instruction and workflow files.
   * Existing research files are preserved by ensureProjectStructure().
   */
  async refreshProject(showConfirmation = false): Promise<void> {
    const startedAt = Date.now();
    this.output.appendLine(`[refresh] Starting for ${this.fileService.root}`);
    try {
      const { config, paths } = await this.setup.run();
      this.integrationEnsured = true;

      this.configureServices(paths, true);
      const [nodes, papers] = await Promise.all([
        this.refreshIndex(),
        this.paperIndex!.getPapers(),
      ]);
      this.setupFileWatchers();
      this.output.appendLine('[refresh] Restarted project and manuscript PDF watchers');

      const projectRoot = this.fileService.root;
      const uiState = this.getSavedUIState();
      this.send({ type: 'init', nodes, projectRoot, uiState, initialized: true, paths: await this.pathSummary(config, paths) });
      this.send({ type: 'papersData', papers });
      await this.sendManuscriptStatus();
      await this.sendProjectMd();

      this.output.appendLine(`[refresh] Completed in ${Date.now() - startedAt} ms`);
      if (showConfirmation) this.host.setStatusMessage(`$(check) ${PRODUCT_NAME}: project setup refreshed`, 6000);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`[refresh] FAILED after ${Date.now() - startedAt} ms: ${message}`);
      if (error instanceof Error && error.stack) this.output.appendLine(error.stack);
      this.output.show(true);
      throw error;
    }
  }

  /** When autonomous mode is switched on or off, rewrite the agents' permission settings to match (an autonomous run never stops to ask). */
  private async applyUnattended(): Promise<void> {
    if (!this.integrationEnsured) return;
    const on = (await readLoopSettings(this.fileService).catch(() => undefined))?.settings.autonomy.enabled;
    if (on === undefined || on === this.setup.agents.unattendedApplied) return;
    const config = await this.configService.loadOrDiscover();
    await this.setup.agents.ensure(this.configService.resolvePaths(config)).catch((error: unknown) => this.output.appendLine(`[agents] ${String(error)}`));
  }

  private async loadProject(): Promise<void> {
    const initialized = await this.configService.hasSavedConfig();
    const config = await this.configService.loadOrDiscover();
    const paths = this.configService.resolvePaths(config);
    // The loop host writes `.research-assistant-loop/`, opens the bridge, and auto-pulls; only in a set-up project.
    this.configureServices(paths, initialized);
    if (initialized) {
      const reinstalled = await this.setup.skills.ensureCurrentDrivers().catch((error: unknown) => { this.output.appendLine(`[skills] Could not check the loop driver: ${String(error)}`); return false; });
      if (reinstalled) this.output.appendLine('[skills] Project skills and loop driver were older than this extension; reinstalled them.');
      // Skills added in a newer extension version are installed above; keep them out of git too.
      await this.setup.skills.listBundledSkillNames()
        .then((names) => this.fileService.upsertGitignore(paths, names))
        .catch((error: unknown) => this.output.appendLine(`[skills] Could not update .gitignore: ${String(error)}`));
    }
    if (initialized && !this.integrationEnsured) {
      this.integrationEnsured = true;
      await this.setup.agents.ensure(paths).catch((error: unknown) => this.output.appendLine(`[agents] ${String(error)}`));
    }
    const [nodes, papers] = await Promise.all([
      this.refreshIndex(),
      this.paperIndex!.getPapers(),
    ]);
    // The running extension's guidance wins: an older build (another window, or before a reload) may have written AGENTS.md.
    if (initialized) await generateAgentInstructions(nodes, this.fileService, paths).catch((error: unknown) => this.output.appendLine(`[agents] Could not update the agent guidance: ${String(error)}`));
    this.setupFileWatchers();
    this.send({
      type: 'init',
      nodes,
      projectRoot: this.fileService.root,
      uiState: this.getSavedUIState(),
      initialized,
      paths: await this.pathSummary(config, paths),
    });
    this.send({ type: 'papersData', papers });
    if (this.pendingOverview && initialized) { this.pendingOverview = false; this.send({ type: 'showView', view: 'graph' }); this.scheduleGraph(); }
    if (this.pendingNode && initialized) { this.send({ type: 'showNode', id: this.pendingNode }); this.pendingNode = undefined; }
    if (this.pendingPackageModal && initialized) { this.send({ type: 'showPackageModal', modal: this.pendingPackageModal }); this.pendingPackageModal = undefined; }
    await this.sendManuscriptStatus();
    this.scheduleSyncState(0);
    if (initialized) {
      await this.sendProjectMd();
      void this.offerSchemaMigration(paths).catch((error: unknown) => this.output.appendLine(`[migrate] ${String(error)}`));
    }
  }

  /** Once per session, offer to upgrade a project written in an older research schema; previews before writing. */
  private async offerSchemaMigration(paths: ManuscriptProjectPaths): Promise<void> {
    // Not in the middle of an autonomous run: offered when the researcher is back.
    if (this.migrationOffered || this.loopHost.autonomousRunActive()) return;
    const reasons = await migrationReasons(this.fileService, paths);
    if (!reasons.length) return;
    this.migrationOffered = true;
    const choice = await this.host.showMessage('info', 
      `${PRODUCT_NAME}: this project uses an older research file format (${reasons.join('; ')}). Migrate it now? You will see the changes first.`,
      'Preview Migration', 'Later'
    );
    if (choice !== 'Preview Migration') return;
    const overlay = new OverlayFiles(this.fileService);
    const report = await migrateProject(overlay, paths);
    const changes = await overlay.changes();
    this.output.appendLine(`[migrate] ${changes.length} file change(s):`);
    for (const change of changes) this.output.appendLine(`  ${change.after === null ? 'DELETE' : change.before === undefined ? 'CREATE' : 'UPDATE'} ${change.file}`);
    for (const note of report.notes) this.output.appendLine(`  NOTE ${note}`);
    for (const item of report.review) this.output.appendLine(`  REVIEW ${item}`);
    this.output.show(true);
    const apply = await this.host.showMessage('warning', 
      `Apply the migration to ${changes.length} file(s)?`,
      { modal: true, detail: `${[...report.notes, ...report.review.map((item) => `Review: ${item}`)].slice(0, 12).join('\n')}\n\nThe full list is in the ${PRODUCT_NAME} output. Commit your work first so you can review the migration with git diff.` },
      'Apply'
    );
    if (apply !== 'Apply') return;
    await overlay.flush();
    this.output.appendLine('[migrate] Applied. Review with git diff before committing.');
    await this.refreshNodes();
    await this.sendProjectMd();
  }

  private configureServices(paths: ManuscriptProjectPaths, startLoop: boolean): void {
    this.paths = paths;
    this.nodeIndex = new NodeIndexService(this.fileService, paths);
    this.paperIndex = new PaperIndexService(this.fileService, paths);
    if (startLoop) this.loopHost.configure(paths);
  }

  /** Refresh the node index; duplicate IDs or dependency errors go to the output once per change and to the sidebar's file-problems note on every refresh. */
  private async refreshIndex(): Promise<ResearchNode[]> {
    const nodes = await this.nodeIndex!.refresh();
    // Every node gets the file its chat links point at; only new or renamed ones are written.
    void writeDashboardLinks(this.fileService, nodes.map((node) => ({ id: node.id, title: node.title || node.id, file: node.filePath }))).catch((error: unknown) => this.output.appendLine(`[links] ${String(error)}`));
    const problems = this.nodeIndex!.getProblems();
    const signature = problems.join('\n');
    if (signature !== this.reportedProblems) {
      this.reportedProblems = signature;
      for (const problem of problems) this.output.appendLine(`[nodes] ${problem}`);
    }
    this.send({ type: 'problems', problems });
    return nodes;
  }

  private async pathSummary(config: ResearchAssistantConfig, paths: ManuscriptProjectPaths): Promise<ProjectPathSummary> {
    return {
      layout: config.layout,
      mainTex: paths.mainTex,
      mainTexExists: await this.fileService.exists(paths.mainTex),
      bibliography: paths.bibliography,
      macroFiles: paths.macroFiles,
      notations: paths.notations,
      sections: paths.sections,
      projectMd: paths.projectMd,
      paperIndex: paths.paperIndex,
      assets: paths.assets,
      definitions: paths.definitions,
      ideas: paths.ideas,
      plans: paths.plans,
      papers: paths.papers,
      localSourcePdfs: paths.localSourcePdfs,
    };
  }

  private setupFileWatchers(): void {
    if (!this.paths || !this.nodeIndex || !this.paperIndex) return;
    this.watchers.forEach((watcher) => watcher.dispose());
    this.watchers = [];
    const paths = this.paths;
    const posix = (file: string) => file.split(path.sep).join('/');

    // Watch shared asset and idea node files.
    const nodeWatchers = [`${paths.assets}/*.md`, `${paths.definitions}/*.md`, `${paths.ideas}/*.md`, `${paths.plans}/*.md`, `${paths.library}/*/*/*.md`].map((pattern) =>
      this.host.watch(pattern)
    );

    const onNodeFileChange = async (file: string) => {
      try {
        const changed = posix(file);
        const changedId = changed.split('/').pop()?.replace(/\.md$/, '');
        if (changedId && (changed.includes(`/${paths.assets}/`) || changed.includes(`/${paths.definitions}/`) || changed.includes(`/${paths.library}/`))) await this.loopHost.reconcile(changedId);
        const nodes = await this.refreshIndex();
        this.send({ type: 'nodesUpdated', nodes });
        this.scheduleGraph();
        this.scheduleSyncState();
        generateAgentInstructions(nodes, this.fileService, paths).catch(() => {});

        const filename = changed.split('/').pop();
        if (filename?.endsWith('.md')) {
          const id = filename.slice(0, -3);
          if (this.nodeIndex!.getById(id)) {
            const detail = await this.nodeIndex!.getNodeDetail(id);
            this.send({ type: 'nodeDetail', id, ...detail });
          }
        }
      } catch { /* non-fatal */ }
    };

    const onNodeFileDelete = async () => {
      try {
        const nodes = await this.refreshIndex();
        this.send({ type: 'nodesUpdated', nodes });
        this.scheduleGraph();
        this.scheduleSyncState();
        generateAgentInstructions(nodes, this.fileService, paths).catch(() => {});
      } catch { /* non-fatal */ }
    };

    for (const watcher of nodeWatchers) {
      watcher.onDidChange((file) => { void onNodeFileChange(file); });
      watcher.onDidCreate((file) => { void onNodeFileChange(file); });
      watcher.onDidDelete(() => { void onNodeFileDelete(); });
    }

    // A remark shows under its result: refresh that result's detail. Remarks are not nodes, so the index stays as it is.
    const remarkWatcher = this.host.watch(`${paths.remarks}/*.md`);
    const onRemarkChange = async (file: string) => {
      this.scheduleGraph();
      void this.sendRemarks();
      try {
        const raw = await this.fileService.readFile(`${paths.remarks}/${path.basename(file)}`);
        const target = /^target:\s*['"]?([a-z][a-z0-9_]*)/m.exec(raw)?.[1];
        if (target && this.nodeIndex?.getById(target)) this.send({ type: 'nodeDetail', id: target, ...await this.nodeIndex.getNodeDetail(target) });
      } catch { /* non-fatal */ }
    };
    remarkWatcher.onDidChange((file) => { void onRemarkChange(file); });
    remarkWatcher.onDidCreate((file) => { void onRemarkChange(file); });
    remarkWatcher.onDidDelete(() => { this.scheduleGraph(); void this.sendRemarks(); });

    // Watch the configured project description.
    const projectWatcher = this.host.watch(paths.projectMd);
    projectWatcher.onDidChange(async () => {
      try { await this.sendProjectMd(); } catch { /* non-fatal */ }
      this.scheduleGraph();
      this.scheduleSyncState();
    });

    // Manuscript plans, locks, section TeX, and shared approvals feed the Overview tab.
    const graphWatchers = [`${paths.writingRoot}/**`, `${paths.sections}/*.tex`, `${paths.researchRoot === '.' ? '' : `${paths.researchRoot}/`}approvals/**`].map((pattern) => {
      const watcher = this.host.watch(pattern);
      const refresh = () => { this.scheduleGraph(); this.scheduleSyncState(); };
      watcher.onDidChange(refresh); watcher.onDidCreate(refresh); watcher.onDidDelete(refresh);
      return watcher;
    });

    // Watch the configured paper index and bibliography.
    const refreshPapers = async () => {
      try {
        const papers = await this.paperIndex!.getPapers();
        this.send({ type: 'papersData', papers });
      } catch { /* non-fatal */ }
      this.scheduleSyncState();
    };

    const papersWatcher = this.host.watch(paths.paperIndex);
    papersWatcher.onDidChange(refreshPapers);
    papersWatcher.onDidCreate(refreshPapers);

    const bibWatcher = this.host.watch(paths.bibliography);
    bibWatcher.onDidChange(refreshPapers);

    const pdfWatcher = this.host.watch(this.manuscriptBuildService.outputPdfPath(paths));
    const refreshPdf = async () => {
      this.manuscriptPhase = 'succeeded';
      this.manuscriptMessage = undefined;
      this.manuscriptBuiltEmpty = false;
      await this.sendManuscriptStatus();
    };
    pdfWatcher.onDidChange(refreshPdf);
    pdfWatcher.onDidCreate(refreshPdf);
    pdfWatcher.onDidDelete(async () => {
      this.manuscriptPhase = 'idle';
      this.manuscriptMessage = undefined;
      await this.sendManuscriptStatus();
    });

    this.watchers = [...nodeWatchers, remarkWatcher, projectWatcher, ...graphWatchers, papersWatcher, bibWatcher, pdfWatcher];
  }

  private async sendManuscriptStatus(forceReload = false): Promise<void> {
    if (!this.paths || !this.panel) return;
    const outputPdf = this.manuscriptBuildService.outputPdfPath(this.paths);
    const outputFile = this.fileService.fullPath(outputPdf);
    const installed = this.manuscriptBuildService.isAvailable();
    const status: ManuscriptStatus = {
      phase: installed ? this.manuscriptPhase : 'unavailable',
      mainTex: this.paths.mainTex,
      outputPdf,
      latexWorkshopInstalled: installed,
      autoBuild: this.manuscriptBuildService.isAutoBuildEnabled(),
      configurationConflicts: this.manuscriptBuildService.configurationConflicts(),
      message: installed ? this.manuscriptMessage : this.manuscriptBuildService.unavailableReason(),
      ...(this.manuscriptBuiltEmpty || this.manuscriptBuildService.isEmpty(this.paths) ? { empty: { draftPrompt: DRAFT_MANUSCRIPT_PROMPT } } : {}),
    };
    try {
      const stat = await fsp.stat(outputFile);
      const version = forceReload ? Date.now() : Math.floor(stat.mtimeMs);
      status.pdfUri = this.panel.fileUri(outputFile, `v=${version}`);
      status.pdfVersion = version;
    } catch {
      // The empty state explains that the manuscript has not been built yet.
    }
    this.output.appendLine(
      `[manuscript] Main: ${status.mainTex}; PDF: ${status.pdfUri ? 'found' : 'missing'} (${status.outputPdf}); phase: ${status.phase}`
    );
    this.send({ type: 'manuscriptStatus', status });
  }

  /** Coalesce bursts of file events (an agent writing several files) into one Overview refresh. */
  private scheduleGraph(): void {
    if (!this.graphWanted || !this.panel) return;
    if (this.graphTimer) clearTimeout(this.graphTimer);
    this.graphTimer = setTimeout(() => { this.graphTimer = undefined; void this.sendGraph(); }, 300);
  }

  private async sendGraph(): Promise<void> {
    if (!this.nodeIndex || !this.panel) return;
    try {
      this.send({ type: 'graphData', payload: await this.loopHost.graphPayload(this.nodeIndex.getAll()) });
    } catch (error: unknown) {
      this.output.appendLine(`[graph] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async sendSettings(requestId?: string, errors?: Record<string, string>): Promise<void> {
    if (!this.settingsWanted || !this.panel) return;
    try {
      this.send({ type: 'settingsData', settings: await this.settingsService.payload(), requestId, errors });
    } catch (error: unknown) {
      this.output.appendLine(`[settings] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Coalesce file bursts into one Sync-button update. */
  private scheduleSyncState(delayMs = 1000): void {
    if (!this.panel) return;
    if (this.syncStateTimer) clearTimeout(this.syncStateTimer);
    this.syncStateTimer = setTimeout(() => { this.syncStateTimer = undefined; void this.sendSyncState(); }, delayMs);
  }

  /** Never computes two badges at once, and reruns after a request that arrived mid-run, so the latest state is sent last. */
  private async sendSyncState(): Promise<void> {
    if (!this.panel) return;
    if (this.syncStateRunning) { this.syncStatePending = true; return; }
    this.syncStateRunning = true;
    try {
      do {
        this.syncStatePending = false;
        this.send({ type: 'syncState', state: await this.loopHost.syncBadge() });
      } while (this.syncStatePending);
    } finally {
      this.syncStateRunning = false;
    }
  }

  /** Re-read config and research files from disk and re-send every panel: the manual fallback for edits the watchers missed. */
  private async refreshDashboard(): Promise<void> {
    try {
      await this.loadProject();
      if (this.graphWanted) await this.sendGraph();
      await this.sendSettings();
      await this.sendSyncState();
      this.output.appendLine('[webview] Dashboard refreshed from disk');
    } finally {
      this.send({ type: 'refreshDone' });
    }
  }

  private async syncNow(): Promise<void> {
    const pending = this.loopHost.syncNowCommand();
    this.scheduleSyncState(0);
    const notice = await pending;
    if (notice) this.send({ type: 'notice', notice });
    await this.sendSyncState();
  }

  private send(message: ExtensionMessage): void {
    this.panel?.post(message);
  }

  private getSavedUIState(): UIState {
    const saved = this.host.machineState.get<Partial<UIState>>(UI_STATE_KEY);
    if (!saved) return DEFAULT_UI_STATE;
    return { ...DEFAULT_UI_STATE, ...saved };
  }

  /** project.md plus what the dashboard derives for it (progress, open questions, writing order). */
  private async sendProjectMd(): Promise<void> {
    if (!this.paths) return;
    const content = await this.fileService.readFile(this.paths.projectMd).catch(() => '');
    const outline = await this.fileService.readFile(this.paths.writingOutline).catch(() => '');
    let writingSections: string[] = [];
    try { writingSections = outline ? parseWritingOutline(outline).map((section) => section.title) : []; } catch { /* no sections yet */ }
    const summary = summarizeProject(content, this.nodeIndex?.getAll() ?? [], writingSections);
    this.send({ type: 'projectMd', content, summary });
  }

  /** Every remark, active and archived, with the title of the result each is on, for the Remarks view. */
  private async sendRemarks(): Promise<RemarkView[]> {
    if (!this.paths || !this.nodeIndex) return [];
    const index = this.nodeIndex;
    const remarks = (await new Remarks(this.fileService, this.paths).list({ includeArchived: true }).catch(() => [])).map((remark): RemarkView => ({
      id: remark.id, title: remark.title, target: remark.target, targetTitle: index.getById(remark.target)?.title, status: remark.status, body: remark.body,
      ...(remark.anchor ? { anchor: remark.anchor } : {}), origin: remark.origin, from: remark.from, stale: remark.stale, approved: remark.approved, checked: remark.checked, file: remark.file, at: String(remark.at),
    }));
    this.send({ type: 'remarksData', remarks });
    return remarks;
  }

  private async refreshNodes(): Promise<void> {
    if (!this.nodeIndex || !this.paths) return;
    const nodes = await this.refreshIndex();
    this.send({ type: 'nodesUpdated', nodes });
    this.scheduleGraph();
    this.scheduleSyncState();
    void this.sendRemarks();
    generateAgentInstructions(nodes, this.fileService, this.paths).catch(() => { /* non-fatal */ });
  }

  private async handleMessage(msg: WebviewMessage): Promise<void> {
    try {
      switch (msg.type) {
        case 'ready': {
          this.output.appendLine('[webview] Dashboard ready; loading project and manuscript preview');
          await this.loadProject();
          break;
        }

        case 'initProject': {
          await this.refreshProject(true);
          break;
        }

        case 'refreshProject': {
          await this.refreshProject(true);
          break;
        }

        case 'refreshDashboard': {
          await this.refreshDashboard();
          break;
        }

        case 'syncNow': {
          await this.syncNow();
          break;
        }

        case 'getPackages':
        case 'packagePreviewExport':
        case 'packageExport':
        case 'packagePickSource':
        case 'packagePreviewImport':
        case 'packageImport':
        case 'packageApprove':
        case 'packageRemove':
        case 'collectionRemove':
        case 'getCitation':
        case 'saveCitation': {
          await this.handlePackage(msg);
          break;
        }

        case 'getSettings': {
          this.settingsWanted = true;
          await this.sendSettings();
          break;
        }

        case 'updateSettings': {
          this.settingsWanted = true;
          let errors: Record<string, string>;
          try { errors = await this.settingsService.update(msg.patch); } catch (error: unknown) { errors = { '': error instanceof Error ? error.message : String(error) }; }
          await this.sendSettings(msg.requestId, errors);
          break;
        }

        case 'getManuscriptStatus': {
          await this.sendManuscriptStatus();
          break;
        }

        case 'reloadManuscript': {
          await this.sendManuscriptStatus(true);
          break;
        }

        case 'buildManuscript': {
          if (!this.paths) throw new Error('Project paths are not configured.');
          this.manuscriptPhase = 'compiling';
          this.manuscriptMessage = undefined;
          this.manuscriptBuiltEmpty = false;
          await this.sendManuscriptStatus();
          try {
            await this.manuscriptBuildService.build(this.paths, () => this.panel?.reveal());
            this.manuscriptPhase = 'succeeded';
            this.manuscriptMessage = undefined;
          } catch (error: unknown) {
            // Nothing to compile yet is not a failed build: the empty manuscript's notice says what to do.
            const empty = error instanceof EmptyManuscriptError;
            this.manuscriptPhase = empty ? 'idle' : this.manuscriptBuildService.isAvailable() ? 'failed' : 'unavailable';
            this.manuscriptMessage = empty ? undefined : error instanceof Error ? error.message : String(error);
            this.manuscriptBuiltEmpty = empty;
            if (empty) this.output.appendLine(`[manuscript] ${(error as Error).message}`);
          }
          await this.sendManuscriptStatus(true);
          break;
        }

        case 'openManuscriptPdf': {
          if (!this.paths) throw new Error('Project paths are not configured.');
          const outputPdf = this.manuscriptBuildService.outputPdfPath(this.paths);
          if (!(await this.fileService.exists(outputPdf))) throw new Error('Compile the manuscript before opening its PDF.');
          await this.host.openExternal(this.fileService.fullPath(outputPdf));
          break;
        }

        case 'setManuscriptAutoBuild': {
          await this.manuscriptBuildService.setAutoBuild(msg.enabled);
          await this.sendManuscriptStatus();
          break;
        }

        case 'applyLatexBuildSettings': {
          await this.manuscriptBuildService.applyRecommendedSettings();
          this.manuscriptPhase = 'idle';
          this.manuscriptMessage = undefined;
          await this.sendManuscriptStatus();
          break;
        }

        case 'installLatexWorkshop': {
          await this.manuscriptBuildService.install();
          await this.sendManuscriptStatus();
          break;
        }

        case 'getNodeContent': {
          if (!this.nodeIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          const detail = await this.nodeIndex.getNodeDetail(msg.id);
          this.send({ type: 'nodeDetail', id: msg.id, ...detail });
          break;
        }

        case 'saveNode': {
          if (!this.nodeIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          await this.nodeIndex.saveNode(msg.id, msg.frontmatter, msg.body);
          if (msg.frontmatter.status === 'approved') await this.loopHost.recordApprovalIfHuman(msg.id, 'dashboard');
          await this.refreshNodes();
          const updated = await this.nodeIndex.getNodeDetail(msg.id);
          this.send({ type: 'nodeDetail', id: msg.id, ...updated });
          break;
        }

        case 'getProjectMd': {
          if (!this.paths) throw new Error('Project paths are not configured.');
          await this.sendProjectMd();
          break;
        }

        case 'saveProjectMd': {
          if (!this.paths) throw new Error('Project paths are not configured.');
          await this.fileService.writeFile(this.paths.projectMd, msg.content);
          break;
        }

        case 'getPapers': {
          if (!this.paperIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          const papers = await this.paperIndex.getPapers();
          this.send({ type: 'papersData', papers });
          break;
        }

        case 'savePaper': {
          if (!this.paperIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          await this.paperIndex.savePaper(msg.originalSlug, msg.slug, msg.mdSection, msg.bibEntry);
          // File watchers will fire and push papersData automatically
          break;
        }

        case 'saveUIState': {
          await this.host.machineState.update(UI_STATE_KEY, msg.uiState);
          break;
        }

        case 'approveRemark':
        case 'checkRemark':
        case 'editRemark':
        case 'archiveRemark':
        case 'addRemark': {
          if (!this.nodeIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          let target: string | undefined;
          if (msg.type === 'approveRemark') await this.loopHost.approveRemark(msg.id);
          else if (msg.type === 'checkRemark') await this.loopHost.checkRemark(msg.id);
          else if (msg.type === 'editRemark') await this.loopHost.editRemark(msg.id, { title: msg.title, body: msg.body, anchor: msg.anchor });
          else if (msg.type === 'archiveRemark') await this.loopHost.archiveRemark(msg.id, msg.archived);
          else { await this.loopHost.addRemark({ target: msg.target, title: msg.title, body: msg.body, anchor: msg.anchor }); target = msg.target; }
          const remarks = await this.sendRemarks();
          target ??= remarks.find((remark) => remark.id === (msg as { id?: string }).id)?.target;
          if (target && this.nodeIndex.getById(target)) this.send({ type: 'nodeDetail', id: target, ...await this.nodeIndex.getNodeDetail(target) });
          this.scheduleGraph();
          break;
        }

        case 'getRemarks': {
          await this.sendRemarks();
          break;
        }

        case 'createNode': {
          if (!this.nodeIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          await this.nodeIndex.createNode(msg.nodeType as NodeType, msg.title, msg.targetAsset, msg.definitionKind);
          await this.refreshNodes();
          break;
        }

        case 'updateStatus': {
          if (!this.nodeIndex) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          await this.nodeIndex.updateStatus(msg.id, msg.status as ResearchStatus);
          if (msg.status === 'approved') await this.loopHost.recordApprovalIfHuman(msg.id, 'dashboard');
          await this.refreshNodes();
          break;
        }

        case 'openInEditor': {
          await this.host.openFile(this.fileService.fullPath(msg.filePath));
          break;
        }

        case 'openFile': {
          if (!this.paths) throw new Error('Project paths are not configured.');
          const paperPdf = await requirePaperPdfPath(msg.filePath, this.paths.localSourcePdfs, async (filePath) => {
            const stat = await fsp.lstat(this.fileService.fullPath(filePath));
            return stat.isFile();
          });
          // The product's own viewer for the file, as for the dashboard's Open PDF button.
          await this.host.openFile(this.fileService.fullPath(paperPdf), { viewer: true });
          break;
        }

        case 'getGraph': {
          this.graphWanted = true;
          await this.sendGraph();
          break;
        }

        case 'getUsage': {
          const index = this.nodeIndex;
          try {
            this.send({ type: 'usageData', view: await this.loopHost.usageView(msg.span, (id) => index?.getById(id)?.title ?? id) });
          } catch (error: unknown) {
            this.send({ type: 'usageData', error: error instanceof Error ? error.message : String(error) });
          }
          break;
        }

        case 'graphAction': {
          await this.loopHost.graphAction(msg.request);
          if (msg.request.action === 'agent' || msg.request.action === 'teach') this.send({ type: 'copied', prompt: msg.request.action === 'teach' ? 'teaching' : 'instruction' });
          if (msg.request.action !== 'agent' && msg.request.action !== 'openNode' && msg.request.action !== 'openSection') await this.sendGraph();
          break;
        }

        case 'addPaper': {
          if (!this.paths) throw new Error(`Initialize the ${PRODUCT_NAME} project first.`);
          const pdfBytes = Buffer.from(msg.fileData, 'base64');
          const sourceSha256 = crypto.createHash('sha256').update(pdfBytes).digest('hex');
          await this.fileService.writeBinary(`${this.paths.localSourcePdfs}/${msg.slug}.pdf`, pdfBytes);

          const currentBib = await this.fileService.readFile(this.paths.bibliography).catch(() => '');
          const newBib = currentBib.trimEnd() + '\n\n' + msg.bibEntry.trim() + '\n';
          await this.fileService.writeFile(this.paths.bibliography, newBib);

          const currentPapers = await this.fileService.readFile(this.paths.paperIndex).catch(() => '');
          const lines = [`## ${msg.slug}`, '', `- Local file: \`${this.paths.localSourcePdfs}/${msg.slug}.pdf\``];
          if (msg.sourceUrl) lines.push(`- Source URL: ${msg.sourceUrl}`);
          lines.push(`- SHA-256: \`${sourceSha256}\``);
          if (msg.description) lines.push(`- Description: ${msg.description}`);
          const newPapers = currentPapers.trimEnd() + '\n\n' + lines.join('\n') + '\n';
          await this.fileService.writeFile(this.paths.paperIndex, newPapers);
          // File watchers will fire and push papersData
          break;
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`[webview:${msg.type}] ${message}`);
      if (err instanceof Error && err.stack) this.output.appendLine(err.stack);
      this.send({ type: 'error', message });
    }
  }

  // ---------- research packages ----------

  /** Open the dashboard's Library with a package dialog (the package commands land here). */
  async openPackageModal(modal: PackageModal): Promise<void> {
    const existing = Boolean(this.panel);
    if (!existing) this.pendingPackageModal = modal;
    await this.open();
    if (existing) this.send({ type: 'showPackageModal', modal });
  }

  /** Commands that pick an imported package first: update opens its dialog, accept asks to confirm. */
  async packageCommand(action: 'update' | 'approve'): Promise<void> {
    await this.start();
    const installed = (await this.loopHost.packageActions().overview()).installed.filter((item) => action === 'update' || !item.accepted);
    if (!installed.length) { void this.host.showMessage('info', action === 'update' ? 'No research packages are imported.' : 'Every imported research package is accepted.'); return; }
    const pick = installed.length === 1 ? installed[0] : (await this.host.pick(installed.map((item) => ({
      label: item.alias, description: `${item.package} ${item.version}`, detail: item.accepted ? 'accepted' : `${item.pending} to review`, item,
    })), { title: action === 'update' ? 'Update which research package?' : 'Accept which research package?' }))?.item;
    if (!pick) return;
    if (action === 'update') await this.openPackageModal({ kind: 'update', alias: pick.alias });
    else {
      try { await this.handlePackage({ type: 'packageApprove', alias: pick.alias }); } catch (error) { void this.host.showMessage('error', error instanceof Error ? error.message : String(error)); }
    }
  }

  private async handlePackage(msg: Extract<WebviewMessage, { type: 'getPackages' | 'packagePreviewExport' | 'packageExport' | 'packagePickSource' | 'packagePreviewImport' | 'packageImport' | 'packageApprove' | 'packageRemove' | 'collectionRemove' | 'getCitation' | 'saveCitation' }>): Promise<void> {
    const actions = this.loopHost.packageActions();
    switch (msg.type) {
      case 'getCitation':
        this.send({ type: 'citationData', data: await actions.citationView() });
        return;
      case 'saveCitation': {
        const data = await actions.saveCitation(msg.text);
        const saved = !data.problems.length;
        if (saved) this.output.appendLine(`[package] Saved this project's citation (${data.key}) to ${data.path}`);
        this.send({ type: 'citationData', data, saved });
        return;
      }
      case 'getPackages':
        this.send({ type: 'packagesData', data: await actions.overview() });
        return;
      case 'packagePreviewExport':
        this.send({ type: 'packageExportPreview', preview: await actions.previewExport(msg.request) });
        return;
      case 'packageExport': {
        const name = await actions.exportFileName(msg.request);
        if (!name) { this.send({ type: 'packageExportPreview', preview: await actions.previewExport(msg.request) }); return; }
        const target = await this.host.saveDialog({
          title: 'Export research package', saveLabel: 'Export',
          defaultPath: this.fileService.fullPath('research-local', 'packages', name),
          filters: { 'Research package': ['json'] },
        });
        if (!target) return;
        const result = await actions.export(msg.request);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.writeFile(target, result.text, 'utf8');
        this.output.appendLine(`[package] Exported ${result.fileName} to ${target}`);
        await this.afterPackageChange(`Exported version ${result.version} to ${target}.${result.recorded ? ' The release is recorded in research/package/; share it with your next sync.' : ''}`);
        return;
      }
      case 'packagePickSource': {
        const folder = msg.kind === 'folder';
        const picked = await this.host.openDialog({
          title: folder ? `Choose a ${PRODUCT_NAME} project folder` : 'Choose a research package (.rpkg.json)',
          openLabel: msg.update ? 'Update from here' : 'Preview import',
          folder,
          ...(folder ? {} : { filters: { 'Research package': ['json'] } }),
        });
        if (!picked) return;
        this.send({ type: 'packageImportPreview', preview: await actions.previewImport(picked, undefined, msg.update) });
        return;
      }
      case 'packagePreviewImport': {
        const source = msg.source?.trim() || (msg.update ? await actions.updateSource(msg.update) : undefined);
        if (!source) throw new Error('Choose a package file, a project folder, or a git URL first.');
        this.send({ type: 'packageImportPreview', preview: await actions.previewImport(source, msg.alias, msg.update) });
        return;
      }
      case 'packageImport': {
        const result = await actions.import(msg.source, msg.alias, msg.update);
        this.output.appendLine(`[package] ${result.message}`);
        await this.afterPackageChange(result.message);
        return;
      }
      case 'packageApprove': {
        const item = (await actions.overview()).installed.find((entry) => entry.alias === msg.alias);
        if (!item) throw new Error(`No imported package named ${msg.alias}.`);
        const accept = 'Accept package';
        const pick = await this.host.showMessage('warning', 
          `Accept ${item.package} ${item.version} as known results?`,
          { modal: true, detail: `${item.pending} of ${item.results} results and definitions in ${this.paths?.library ?? 'the library'}/${item.alias} wait for review. They were approved in the project they come from; accepting the package lets the research loop use them without re-proving them. A new version that changes a result asks again.` },
          accept);
        if (pick !== accept) return;
        const ids = await this.loopHost.approvePackage(msg.alias, 'dashboard');
        await this.afterPackageChange(`Accepted ${item.package} ${item.version}: ${ids.length} results count as known.`);
        return;
      }
      case 'packageRemove': {
        const plan = await actions.previewRemove(msg.alias);
        if (!plan.ok) {
          void this.host.showMessage('warning', `${msg.alias} is still in use, so it was not removed.`, { modal: true, detail: `${plan.conflicts.join('\n')}\n\nRepoint those results first.` });
          return;
        }
        const remove = 'Remove package';
        const detail = [
          `Deletes ${plan.deletes.length} file(s) under ${this.paths?.library ?? 'the library'}/${msg.alias} and its approval records.`,
          plan.removedBibKeys.length ? `Removes the BibTeX entries only it used: ${plan.removedBibKeys.join(', ')}.` : '',
          ...plan.warnings,
          'Git keeps the history.',
        ].filter(Boolean).join('\n');
        if (await this.host.showMessage('warning', `Remove the imported package ${msg.alias}?`, { modal: true, detail }, remove) !== remove) return;
        await actions.remove(msg.alias);
        await this.afterPackageChange(`Removed ${msg.alias}.`);
        return;
      }
      case 'collectionRemove': {
        const plan = await actions.previewRemoveCollection(msg.name);
        if (!plan.ok) {
          void this.host.showMessage('warning', `${msg.name} is still in use, so it was not removed.`, { modal: true, detail: `${plan.conflicts.join('\n')}\n\nRepoint those results first.` });
          return;
        }
        const results = plan.deletes.filter((file) => file.endsWith('.md') && !file.endsWith('/collection.md')).length;
        const remove = 'Remove collection';
        const detail = [
          `Deletes the ${results} known result(s) in ${this.paths?.library ?? 'the library'}/${msg.name}, its collection.md, and their approval records (${plan.deletes.length} file(s)).`,
          ...plan.warnings,
          'Git keeps the history.',
        ].join('\n');
        if (await this.host.showMessage('warning', `Remove the collection ${msg.name}?`, { modal: true, detail }, remove) !== remove) return;
        await actions.removeCollection(msg.name);
        await this.afterPackageChange(`Removed the collection ${msg.name}.`);
        return;
      }
    }
  }

  private async afterPackageChange(message: string): Promise<void> {
    await this.refreshNodes();
    this.scheduleGraph();
    this.send({ type: 'packageDone', message });
    this.send({ type: 'packagesData', data: await this.loopHost.packageActions().overview() });
  }

  private getHtml(panel: DashboardPanel): string {
    const file = (name: string) => panel.fileUri(path.join(this.host.extensionRoot, 'out', 'webview', name));
    return dashboardHtml({
      scriptUri: file('main.js'),
      cssUri: file('main.css'),
      pdfWorkerUri: file('pdf.worker.min.mjs'),
      cspSource: panel.cspSource,
      nonce: crypto.randomBytes(16).toString('hex'),
      title: PRODUCT_NAME,
    });
  }
}
