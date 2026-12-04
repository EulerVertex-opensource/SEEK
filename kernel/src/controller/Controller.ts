import * as crypto from 'crypto';
import { LOOP_COMMAND, PROVIDER_CHOICES } from '../executors/AgentProviders';
import { ProjectPaths } from '../protocol/config';
import { PRODUCT_NAME } from '../protocol/vocabulary';
import { LoopStage, LoopState } from './state';
import { stageFields, stageSpec, stages } from './stages';
import { assembleWorkflows, workflowChoice, workflowOf, type Workflow } from './workflows';
import type { WorkflowChoice } from '../protocol/families';
import { EVENTS_PATH, LoopFiles, SNAPSHOT_PATH, STATE_PATH, sharedFolders } from '../store/files';
import { LoopSettings } from '../protocol/settings';
import { readLoopSettings } from '../store/LoopSettingsStore';
import { LoopGit } from '../host/LoopGit';
import { Provenance } from '../store/ResearchRecords';
import { type ControllerOptions } from './support';
import { RunControl } from './runControl';
import { Step } from './step';
import { TaskSelection } from './taskSelection';
import { StageReports } from './stageReports';
import { ContextPacks } from './contextPacks';
import { Nodes } from './nodes';
import { SharedRecords } from './sharedRecords';
import { StateRebuild } from './stateRebuild';
import { Questions } from './questions';
import { Approvals } from './approvals';
import { Holds } from './holds';
import { ImportedPackages } from './importedPackages';
import { FrozenInputs } from './frozenInputs';
import { Batch } from './batch';
import { Ideas } from './ideas';
import { RemarkWork } from './remarkWork';
import { LibraryWork } from './libraryWork';
import { Rewording } from '../teaching/rewording';
import { Autonomy } from './autonomy';
import { Continuation } from './continuation';
import { Status } from './status';
import { STATE_LOCK_PATH, StateLockOptions, acquireStateLock } from '../store/StateLock';
import { WORKFLOWS } from '@seek/workflows';

export { type ControllerOptions, type NextResult, type ValidationResult } from './support';


/**
 * Pure research-loop engine. Files are the state; this class only reads and
 * writes through `LoopFiles`, so the extension, the CLI, and tests share it.
 */
export class Controller {
  state: LoopState | undefined;
  readonly now: () => string;
  readonly id: () => string;
  readonly iterationCap: number | undefined;
  readonly git: LoopGit | undefined;
  readonly identity: string | undefined;
  gitIdentity: string | undefined;
  readonly extensionVersion: string | undefined;
  readonly contextBudgets: Partial<Record<LoopStage, number>> | undefined;
  /** Last loop settings read, for the synchronous status text. */
  lastSettings: LoopSettings | undefined;
  /** Wait and staleness of the cross-process state lock (see transaction). */
  readonly stateLock: StateLockOptions | undefined;
  /** The host's notes once the research is ready (ControllerOptions.atReady). */
  readonly atReady: ReadonlyArray<() => Promise<string | undefined>>;
  /** The researcher's next step at ready (ControllerOptions.readyStep). */
  readonly readyStep: ((newResults: readonly string[]) => string) | undefined;
  /** Nesting depth of `transaction` on this core: the lock is taken once, at the outermost. */
  lockDepth = 0;
  /** The revision of state.json this core loaded (or last saved); a save under the lock must find it still on disk. */
  loadedRevision = 0;
  /**
   * While one item of a batch reports: the batch's own `current`, which a save writes in place of the
   * item's view (so state.json always holds the batch), and the stage the item's report moved on to.
   */
  itemMode?: { batch: LoopState['current']; next?: LoopStage };
  /** While one item of a batch reports (or the batch closes): the changed files its validation covers. */
  itemScope?: (file: string) => boolean;

  constructor(public readonly files: LoopFiles, public paths: ProjectPaths, options: ControllerOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.id = options.id ?? (() => crypto.randomUUID());
    this.iterationCap = options.iterationCap;
    this.git = options.git;
    this.identity = options.identity;
    this.extensionVersion = options.extensionVersion;
    this.contextBudgets = options.contextBudgets;
    this.stateLock = options.stateLock;
    this.atReady = options.atReady ?? [];
    this.readyStep = options.readyStep;
  }

  setPaths(paths: ProjectPaths): void { this.paths = paths; }
  get current(): LoopState | undefined { return this.state; }
  get projectPaths(): ProjectPaths { return this.paths; }
  get shared() { return sharedFolders(this.paths.researchRoot); }

  /** The researcher's loop policy, read on every use so changes apply without restarting. */
  async loopSettings(): Promise<LoopSettings> {
    this.lastSettings = (await readLoopSettings(this.files)).settings;
    return this.lastSettings;
  }

  /** Raw .research-assistant.json; an unreadable file reads as empty. */
  async projectConfig(): Promise<{ sync?: Record<string, unknown>; contextBudgets?: unknown; workflows?: unknown }> {
    try { return JSON.parse(await this.files.readFile(this.paths.config)) as { sync?: Record<string, unknown>; contextBudgets?: unknown; workflows?: unknown }; } catch { return {}; }
  }

  /** The project's choice of workflow per Asset type, read on every use like the settings (controller/workflows.ts). */
  async workflowChoice(): Promise<WorkflowChoice> {
    return workflowChoice((await this.projectConfig()).workflows);
  }

  /** The workflow an Asset type goes through in this project. */
  async workflowFor(type: unknown): Promise<Workflow | undefined> {
    return workflowOf(type, await this.workflowChoice());
  }

  /** Who did it, when, and on which commit; stamped on approvals and shared records. */
  async provenance(): Promise<Provenance> {
    const configured = (await this.projectConfig()).sync?.identity;
    const identity = this.identity ?? (typeof configured === 'string' && configured.trim() ? configured.trim() : undefined) ?? (this.gitIdentity ??= (await this.git?.userEmail()) ?? 'unknown');
    const head = await this.git?.head();
    const result: Provenance = { performed_by: identity, created_at: this.now() };
    if (head) result.base_commit = head;
    if (this.extensionVersion) result.extension_version = this.extensionVersion;
    return result;
  }

  shortId(): string { return this.id().replace(/-/g, '').slice(0, 6).toLowerCase(); }

  /**
   * Files the loop itself writes (approvals, decisions, handoffs, checks it
   * stamps) must not count as the agent's edits in the current stage.
   */
  async refreshSnapshot(files: string[]): Promise<void> {
    if (!files.length) return;
    const raw = await this.files.readFile(SNAPSHOT_PATH).catch(() => '');
    if (!raw.trim()) return;
    const snapshot = JSON.parse(raw) as Record<string, string>;
    for (const file of files) {
      const content = await this.files.readFile(file).catch(() => undefined);
      if (content === undefined || !content.trim()) delete snapshot[file];
      else snapshot[file] = crypto.createHash('sha256').update(content).digest('hex');
    }
    await this.files.writeFile(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 0) + '\n');
  }

  /** Write a loop-owned file and keep it out of the current stage's change set. */
  async writeOwned(file: string, content: string): Promise<void> {
    await this.files.writeFile(file, content);
    await this.refreshSnapshot([file]);
  }

  // ---------- state persistence ----------

  async load(): Promise<LoopState | undefined> {
    this.state = await this.peek();
    this.loadedRevision = this.state?.revision ?? 0;
    // Status lines (the autonomous budget among them) are synchronous: give them the researcher's settings, not the defaults.
    await this.loopSettings().catch(() => undefined);
    return this.state;
  }

  /**
   * Read state.json without adopting it. Callers outside the host's serialized
   * queue (status bar, dashboard) use this: replacing `this.state` mid-operation
   * would leave a running action holding a stale copy.
   */
  async peek(): Promise<LoopState | undefined> {
    const raw = await this.files.readFile(STATE_PATH).catch(() => '');
    if (!raw.trim()) return undefined;
    // Unreadable is not the same as absent: reporting "no loop" here would let a start overwrite the run.
    let parsed: Partial<LoopState> & { version?: number };
    try { parsed = JSON.parse(raw) as Partial<LoopState> & { version?: number }; } catch (error) {
      throw new Error(`${STATE_PATH} is not valid JSON (${error instanceof Error ? error.message : String(error)}). Restore it or move it aside; nothing was overwritten.`);
    }
    if (typeof parsed.version === 'number' && parsed.version > 2) throw new Error(`${STATE_PATH} was written by a newer ${PRODUCT_NAME} (state version ${parsed.version}); update the extension. Nothing was overwritten.`);
    return parsed.version === 2 ? parsed as LoopState : undefined;
  }

  async save(): Promise<void> {
    if (!this.state) return;
    if (this.itemMode) {
      const mode = this.itemMode;
      const item = this.state;
      this.itemMode = undefined;
      this.state = { ...item, stage: 'batch', current: mode.batch };
      try { await this.save(); } finally { item.revision = this.state.revision; item.updatedAt = this.state.updatedAt; this.state = item; this.itemMode = mode; }
      return;
    }
    if (this.lockDepth > 0) {
      // Under the lock nobody else may have saved since this core loaded: a different revision means a writer that skips the lock.
      let onDisk = 0;
      try { onDisk = (JSON.parse(await this.files.readFile(STATE_PATH)) as { revision?: number }).revision ?? 0; } catch { onDisk = 0; }
      if (onDisk !== this.loadedRevision) throw new Error(`${STATE_PATH} was changed by another writer while this operation held ${STATE_LOCK_PATH} (revision ${onDisk}, expected ${this.loadedRevision}); perhaps an older build that does not take the lock. Nothing was saved; run the command again.`);
    }
    this.state.revision = this.loadedRevision + 1;
    this.state.updatedAt = this.now();
    await this.files.writeFile(STATE_PATH, JSON.stringify(this.state, null, 2) + '\n');
    this.loadedRevision = this.state.revision;
  }

  require(): LoopState {
    if (!this.state) throw new Error(`No research loop has been started. Run: ${LOOP_COMMAND} start --provider ${PROVIDER_CHOICES}`);
    return this.state;
  }

  /**
   * Several processes log here at once (the extension, each chat's MCP bridge,
   * the CLI), so a line is appended, never written back with the file: a
   * read-and-rewrite that read an empty or half-written file erased the history.
   */
  async event(type: string, data: object = {}): Promise<void> {
    const line = JSON.stringify({ at: this.now(), runId: this.state?.runId, type, ...data }) + '\n';
    if (this.files.appendFile) { await this.files.appendFile(EVENTS_PATH, line); return; }
    const old = await this.files.readFile(EVENTS_PATH).catch(() => '');
    await this.files.writeFile(EVENTS_PATH, old + line);
  }

  /** The last `limit` events, counting only those `keep` accepts, so bookkeeping bursts never crowd out the rest. */
  async recentEvents(limit = 30, keep?: (event: Record<string, unknown>) => boolean): Promise<Array<Record<string, unknown>>> {
    const raw = await this.files.readFile(EVENTS_PATH).catch(() => '');
    const events = raw.trim().split('\n').filter(Boolean).map((line): Record<string, unknown> => { try { return JSON.parse(line); } catch { return { raw: line }; } });
    return (keep ? events.filter(keep) : events).slice(-limit);
  }

  async setStage(stage: LoopStage, patch: Partial<LoopState['current']> = {}): Promise<void> {
    const state = this.require();
    // An item of a batch moves on only in its own view: the batch stays the stage, and its snapshot stays put.
    if (this.itemMode) { this.itemMode.next = stage; state.current = { ...state.current, ...patch }; await this.save(); return; }
    state.stage = stage;
    state.current = { ...state.current, ...patch, stageStartedAt: this.now(), baseCommit: await this.git?.head() };
    // A field of `current` lives only through the stages that keep it (StageSpec.keeps).
    const keeps = stageSpec(stage)?.keeps ?? [];
    for (const field of stageFields()) if (!keeps.includes(field)) delete (state.current as unknown as Record<string, unknown>)[field];
    if (stage !== 'waiting') delete state.waitingOn;
    const inputs = await this.freezeInputs(stage, state.current);
    if (inputs) state.current.inputs = inputs; else delete state.current.inputs;
    await this.takeSnapshot();
    // The log line goes first and state.json last, so state.json is the commit point: when this throws, the
    // stage on disk has not moved and the caller may retry (at worst the log shows the stage line twice).
    await this.event('stage', { stage, assetId: state.current.assetId, planId: state.current.planId });
    await this.save();
  }

  /**
   * Run `action` as the only writer of the loop state: take the cross-process state lock, load the
   * state afresh, act, and release. Every entry point that changes state (the extension's queue, CLI
   * commands and hooks, the MCP server) goes through here. Nested calls on one core reuse the lock.
   */
  async transaction<T>(op: string, action: () => Promise<T>): Promise<T> {
    if (this.lockDepth > 0) return action();
    const release = await acquireStateLock(this.files, op, this.stateLock);
    this.lockDepth++;
    try {
      await this.load();
      return await action();
    } finally {
      this.lockDepth--;
      await release();
    }
  }
}

/**
 * The controller's responsibilities live in their own modules (listed above); their methods are
 * installed here with the descriptors class methods have, so Controller keeps one shared
 * state and every method name the entry points, hooks, and tests call.
 */
/** The kernel's own sections. The workflows the profile assembles add theirs (the `@seek/workflows` slot). */
const SECTIONS = [
  // the run
  RunControl, Step, TaskSelection, StageReports, ContextPacks,
  // records
  Nodes, SharedRecords, StateRebuild,
  // acceptance
  Questions, Approvals, Holds, ImportedPackages,
  // examination
  FrozenInputs, Batch,
  // research objects
  Ideas, RemarkWork, LibraryWork, Rewording,
  // delegation and reporting
  Autonomy, Continuation, Status,
];
/**
 * The kernel's sections. A workflow's own methods join this interface through its declaration
 * (see @seek/proof's index.ts); the kernel reaches a workflow only through what it gives
 * (controller/workflows.ts).
 */
export interface Controller extends RunControl, Step, TaskSelection, StageReports, ContextPacks, Nodes, SharedRecords, StateRebuild, Questions, Approvals, Holds, ImportedPackages, FrozenInputs, Batch, Ideas, RemarkWork, LibraryWork, Rewording, Autonomy, Continuation, Status {}
function install(section: { prototype: object; name: string }, from: string): void {
  for (const name of Object.getOwnPropertyNames(section.prototype)) {
    if (name === 'constructor') continue;
    if (Object.prototype.hasOwnProperty.call(Controller.prototype, name)) throw new Error(`Controller.${name} is defined twice (${from}, ${section.name}).`);
    Object.defineProperty(Controller.prototype, name, Object.getOwnPropertyDescriptor(section.prototype, name)!);
  }
}
for (const section of SECTIONS) install(section, 'kernel');
for (const workflow of WORKFLOWS) for (const section of workflow.sections) install(section, workflow.name);
// The registries are assembled now, so a profile that cannot run is refused here: a stage declared twice, or a domain type bound to a workflow the profile does not include.
stages();
assembleWorkflows();
