import type { Controller } from '../Controller';
import type { BatchItem, FrozenInput, LoopStage, LoopState, QuestionKind, ReportOutcome, StageReport } from '../state';
import type { Finish, Selection } from '../support';
import type { ContextFocus, ContextPlanner, ContextWorker } from '../derive/ResearchContext';

/**
 * What a stage is, in the paper's terms: `work` an agent produces, an independent `check` of
 * work, a step that waits on the `researcher`, or the loop between tasks (`idle`). The kernel
 * reads the kind where its rules differ (no new work while the researcher is behind on study, a
 * check never counts as an attempt), never the stage's name.
 */
export type StageKind = 'work' | 'check' | 'researcher' | 'idle';

/**
 * Everything one stage of the research loop declares, in one place: what it is, what it may
 * write, what the agent is told, what it reads and freezes, and how its report advances the loop.
 * The controller only dispatches to these (step.ts, stageReports.ts, contextPacks.ts,
 * frozenInputs.ts, batch.ts). Every member runs on the controller (`this`), so a stage reaches
 * the same state and methods the controller's modules do. The kernel declares its own stages; a
 * workflow declares its own (controller/workflows.ts).
 */
export interface StageSpec {
  readonly kind: StageKind;
  /** The stage works on one target (`current.assetId`): it stops applying when the target is gone, no longer a draft, or set aside. */
  readonly perTarget?: boolean;
  /** The loop chooses afresh whenever `next` finds it at this stage. */
  readonly reselect?: boolean;
  /** A batch may hold the stage: it writes only its own target's files (batch.ts). */
  readonly batchable?: boolean;
  /** Fields of `current` the stage keeps from the stage before; setStage drops every other stage's fields. */
  readonly keeps?: readonly string[];
  /** Fields of `current` a fresh selection clears, beside the target, plan, and idea. */
  readonly clears?: readonly string[];
  /** Existing research files may not change during the stage (ideas and the library aside). */
  readonly keepsExisting?: boolean;
  /** The check examines a result's written evidence (its proof, in SEEK-MATH): teaching counts a confirmed report as a verification. */
  readonly checksEvidence?: boolean;
  /** A plan written in this stage answers every failed plan of its target (## Difference from failed plans). */
  readonly draftsPlans?: boolean;
  /** The stage's context pack: its token budget (configurable per project) and the subagent tier that runs it. Absent: no pack. */
  readonly context?: { budget: number; worker?: ContextWorker; formerly?: string };

  /** Folders and project files the stage may write, beside the ideas folder every stage may. */
  writes?(this: Controller, state: LoopState, folders: StageFolders): StageWrites;
  /** The instruction `research-loop next` returns for this stage. */
  instruction?(this: Controller, state: LoopState, context: InstructionContext): string;
  /** Validate the stage's work and move the loop on; absent when the stage takes no report. */
  report?(this: Controller, context: StageReportContext): Promise<StageResult>;

  /**
   * Whether the stage in progress no longer applies, so `next` chooses again. For a stage on a
   * target, `target` is its frontmatter (undefined when the file is gone) and `fallback` is the
   * kernel's verdict (gone, not a draft, or set aside); without this hook the fallback stands.
   */
  stale?(this: Controller, state: LoopState, target: Record<string, any> | undefined, fallback: boolean): Promise<boolean> | boolean;
  /** Fill in what the stage starts from when selection chose it; a message instead means the stage cannot begin, and `next` returns it. */
  begin?(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): Promise<string | 'again' | void> | void;
  /** Before the instruction, each time `next` returns it: a message when the stage waits on something first. */
  prepare?(this: Controller): Promise<string | undefined>;
  /** What the stage works from, frozen as it begins (frozenInputs.ts); absent for a stage whose outcome rests on nothing frozen. */
  freeze?(this: Controller, current: LoopState['current'], inputs: FreezeInputs): Promise<FrozenInput[] | undefined>;
  /** The target whose own frozen parts are not compared at the report; default `current.assetId`. */
  frozenTarget?(current: LoopState['current']): string | undefined;
  /** Something the stage froze changed before the report: undo what the stage started and say what follows; undefined to redo the stage, its verdict set aside. */
  afterDrift?(this: Controller, context: DriftContext): Promise<string | undefined>;
  /** A changed file's problems under this stage's rules, beside the kernel's (stageReports.ts). */
  validateFile?(this: Controller, file: ChangedFile): Promise<string[]> | string[];
  /** Problems with the stage's changes as a whole, after each file was checked. */
  validate?(this: Controller, changes: StageChanges): Promise<string[]> | string[];
  /** Whether a report with this outcome spends an attempt of an autonomous run. */
  charges?(outcome: ReportOutcome): boolean;
  /** The kind of question a `report question` raises in this stage; default `discussion`. */
  questionKind?(question: string): QuestionKind;
  /** The stage's context pack (derive/ResearchContext.ts): the nodes and sections it reads, and what it must not read. */
  pack?(planner: ContextPlanner): void;
  /** Notes the pack states first, after the researcher's input and requested changes. */
  packNotes?(focus: ContextFocus): string[];
  /** What the stage's pack is compiled for, beside the kernel's focus (contextPacks.ts). */
  focus?(this: Controller, state: LoopState): Promise<Partial<ContextFocus>> | Partial<ContextFocus>;
  /** One pack per worker instead of one for the stage: each worker's focus and file, and the index the stage pack shows. */
  workerPacks?(this: Controller, state: LoopState, focus: ContextFocus): Promise<WorkerPacks | undefined>;
  /** The batch item a selection of this stage becomes (batch.ts); only for a batchable stage. */
  batchItem?(this: Controller, selection: Selection, item: number): Promise<BatchItemDraft | undefined>;
  /** What a selection of this stage takes, so the next worker of a batch passes over it; default its target. */
  selectionKey?(selection: Selection): string | undefined;
  /** Whether a batch item of this stage owns a changed file beyond its own plan (its target's proof, a plan it writes). */
  itemOwns?(this: Controller, item: BatchItem, file: string): Promise<boolean>;
}

/** A batch item without its frozen inputs, which the batch freezes once it starts. */
export type BatchItemDraft = Omit<BatchItem, 'inputs' | 'done'>;

/** The research folders a stage may write to (see StageReports.folders). */
export type StageFolders = ReturnType<Controller['folders']>;
export interface StageWrites { folders?: string[]; files?: string[] }

export interface InstructionContext {
  /** The current asset, or "(none)". */
  asset: string;
  /** The researcher's latest input as a line to append, or ''. */
  input: string;
  /** The closing "When done run: research-loop report <outcomes> ..." line. */
  report: (outcomes: string) => string;
}

export interface StageReportContext {
  state: LoopState;
  report: StageReport;
  stage: LoopStage;
  /** The autonomous run in progress, if any. */
  run: Awaited<ReturnType<Controller['autonomy']>>;
  /** Record the report and move to the next stage. */
  finish: Finish;
  /** Validate the stage's changed files; throws with the problems. */
  validated: () => Promise<{ added: string[]; modified: string[] }>;
}

export interface StageResult { stage: LoopStage; message: string }

/** Helpers a stage freezes its inputs with (frozenInputs.ts). */
export interface FreezeInputs {
  /** One part of one node. */
  add(kind: FrozenInput['kind'], id: string, part: FrozenInput['part']): Promise<void>;
  /** A result's own parts, and the statements of the results and definitions it rests on. */
  result(id: string, parts: Array<Exclude<FrozenInput['part'], 'node'>>): Promise<void>;
  /** Everything frozen so far. */
  readonly inputs: FrozenInput[];
}

export interface DriftContext {
  state: LoopState;
  /** The IDs that changed, and the same as a list for messages. */
  names: string[];
  list: string;
  /** "This is someone else's change: do not revert it." */
  notOurs: string;
}

/** One file the stage added or changed, as the stage rules see it. */
export interface ChangedFile {
  state: LoopState;
  stage: LoopStage;
  file: string;
  raw: string;
  data: Record<string, any>;
  /** The file existed when the stage began. */
  modified: boolean;
  /** The file is in the library, which is curated alongside the research at any stage. */
  inLibrary: boolean;
  folders: StageFolders;
  /** Whether the file lies directly in the folder. */
  isIn: (folder: string) => boolean;
  /** Shared by the files of one validation, for what a rule reads once (the assets, say). */
  cache: Map<string, unknown>;
}

/** A rule a workflow applies to every changed file, whatever the stage (its shared records, say). */
export type FileRule = (this: Controller, file: ChangedFile) => Promise<string[]> | string[];

export interface StageChanges {
  state: LoopState;
  stage: LoopStage;
  added: string[];
  modified: string[];
  folders: StageFolders;
}

/** The worker packs of one stage (StageSpec.workerPacks): one per slot, and the index the stage pack shows. */
export interface WorkerPacks {
  /** The index's heading, e.g. `# Search round 2 (refute) for main`. */
  heading: string;
  slots: Array<{ slot: number; direction: string; file: string; focus: ContextFocus }>;
  /** Earlier worker packs of this kind that are no longer used: their file name pattern, with the slot number as group 1. */
  stale: RegExp;
  /** Pack-specific fields for the manifest's first pack, if any. */
}
