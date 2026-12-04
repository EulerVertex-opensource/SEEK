import type { AgentProvider } from '../executors/AgentProviders';
import { STORED } from '../protocol/stored';

/**
 * The research loop's run state (state.json): its stages, the questions and approvals it waits on,
 * and what a stage report carries. Pure types and helpers, shared by the extension, the CLI, and
 * the hooks. State paths and the file port are in store/files, approval records in
 * protocol/records, and research-file validation in store/validation; import them from there.
 */

export type LoopStatus = 'idle' | 'running' | 'paused' | 'stopped';
/**
 * The stages of the loop, by name. The kernel declares its own here; a workflow adds the stages
 * of its workflows by augmenting this interface and registering their specs (controller/stages
 * checks that every stage has one). `select` chooses the next task; `waiting` and `ready` have no work.
 */
export interface LoopStages {
  discuss_goals: true; draft_project: true; review_project: true; scaffold: true; sources: true;
  select: true; waiting: true; ready: true; batch: true;
}
export type LoopStage = keyof LoopStages & string;
/**
 * One thing a stage works from, frozen when the stage began: the statement or the evidence of a
 * result, or a whole definition or cited result. A verdict covers exactly these versions; if one
 * changes before the report, the work covered an earlier version and is redone. The evidence part
 * is stored as `proof`, the name it had when proofs were the only evidence.
 */
export interface FrozenInput { id: string; kind: 'asset' | 'definition'; file: string; part: 'statement' | FrozenEvidencePart | 'node'; digest: string }
/** The stored name of a frozen evidence part (see FrozenInput, protocol/stored.ts). */
export type FrozenEvidencePart = typeof STORED.evidencePart;
/**
 * One item of a batch (stage `batch`): a stage for one result, run by its own worker alongside the
 * others and reported on its own (`report ... --item N`). Items have distinct targets. A
 * workflow adds the fields its batchable stages carry by augmenting this interface.
 */
export interface BatchItem {
  item: number;
  stage: LoopStage;
  assetId: string;
  planId?: string;
  statementDigest?: string;
  inputs?: FrozenInput[];
  done?: { outcome: ReportOutcome; summary: string; at: string };
}
/** The kinds of question the loop asks the researcher; a workflow adds its own by augmenting this interface. */
export interface QuestionKinds { goals: true; discussion: true; blocked: true }
export type QuestionKind = keyof QuestionKinds & string;
/**
 * What the researcher approves. `package`: one review of an imported research package (target: its
 * alias) that approves all of its results at once. A workflow adds its own kinds by augmenting
 * this interface and registering how each is approved (controller/workflows.ts).
 */
export interface ApprovalKinds { project: true; asset: true; definition: true; citation: true; package: true }
export type ApprovalKind = keyof ApprovalKinds & string;
/** How a stage's report ends; a workflow adds the outcomes its stages take by augmenting this interface. */
export interface ReportOutcomes { complete: true; none: true; question: true }
export type ReportOutcome = keyof ReportOutcomes & string;

export interface LoopQuestion {
  id: string;
  kind: QuestionKind;
  prompt: string;
  assetId?: string;
  options?: string[];
  createdAt: string;
  expiredAt?: string;
  timeoutSec?: number;
}

export interface LoopAnswer { questionId: string; decision: 'answer' | 'skip'; text: string; answeredAt: string; source: string; consumed?: boolean }
export interface ApprovalRequest { id: string; kind: ApprovalKind; target: string; digest: string; reason: string; requestedAt: string }
export interface ResearcherInput { kind: string; text: string; at: string }
/** A new goal added to an approved project; baselineRequired are the required results that must be kept, except retired ones (since deprecated or archived). */
export interface LoopExtension { goal: string; at: string; baselineRequired: string[]; retired?: string[]; projectApproved?: boolean; newResults?: string[] }
/**
 * An autonomous reassessment of the goals: what was proved and set aside (`id@parkedAt`) when it
 * began, the leading set-aside results it offered, the results the agent brought back, and the
 * agent's first `report none`, which the loop answers by asking about each leading result.
 */
export interface GoalAssessment { at: string; proved: string[]; setAside: string[]; candidates?: string[]; broughtBack?: string[]; declined?: string }
export interface LoopLock { sessionId: string; provider?: AgentProvider; acquiredAt: string; heartbeatAt: string }
export interface StageSummary { stage: LoopStage; assetId?: string; outcome: ReportOutcome; summary: string; files: string[]; at: string }
/** One reason the loop has nothing actionable (stage `waiting`); the dashboard lists each one. */
/** `study`: the researcher asked the loop not to get further ahead of them; target is the count of verified results they have not studied. */
export interface WaitingReason { kind: 'approval' | 'parked' | 'missing_definition' | 'cycle' | 'study'; target: string; detail?: string }

/**
 * What the current stage works on. The kernel's fields are here; a workflow adds the fields its
 * stages carry by augmenting this interface, and each stage declares the fields it keeps
 * (StageSpec.keeps), so a field lives only as long as the stages that use it.
 */
export interface CurrentWork {
  assetId?: string; planId?: string;
  /** The idea the stage works on, for a stage that turns an idea into a research object. */
  ideaId?: string;
  stageStartedAt: string; baseCommit?: string; statementDigest?: string;
  /** Stage `batch`: the items worked on side by side. */
  batch?: { items: BatchItem[] };
  /** Stages that execute or check work: what they work from, as it was when the stage began. */
  inputs?: FrozenInput[];
}

/** What the loop keeps per result between stages; a workflow adds its own fields by augmenting this interface. */
export interface TargetProgress {
  /** The researcher asked for changes to the result's latest work: their words. */
  changesRequested?: string;
}

/** The loop's run state; a workflow adds the state it keeps by augmenting this interface. */
/** Why an autonomous run handed the loop back. */
export type HandOverKind = 'done' | 'stuck' | 'budget' | 'time';
export const HAND_OVER_KINDS: readonly HandOverKind[] = ['done', 'stuck', 'budget', 'time'];

/** Where the main results stood when a run handed back: how many there are, and how many of them are in each state. */
export interface RunOutcome { required: number; established: number; setAside: number; refuted: number; open: number }

/**
 * An autonomous run: when it began and when its time is up (absent without a limit), the attempts
 * it spent, the asset whose allotment ran out and waits on the agent's own decision, the
 * reassessments of the goals it made, and when and why it handed the loop back, with where the
 * main results stood then.
 */
export interface AutonomousRun {
  startedAt: string;
  deadline?: string;
  spent: number;
  deciding?: string;
  revisions?: number;
  /** Times the run went on rather than stop short of its goals with budget left, bringing set-aside results back (Autonomy.goOn). */
  wentOn?: number;
  assessment?: GoalAssessment;
  handedOverAt?: string;
  /** Why it handed back (`note` says it in words), and the main results at that moment. */
  kind?: HandOverKind;
  note?: string;
  outcome?: RunOutcome;
  explored?: number;
  /** Times the agent revised each main result's definition the independent check rejected (at most DEFINITION_REVISIONS). */
  definitionRevisions?: Record<string, number>;
}

export interface LoopState {
  version: 2;
  runId: string;
  provider: AgentProvider;
  status: LoopStatus;
  stage: LoopStage;
  resumeStage?: LoopStage;
  /** Bumped on every save; a writer holding the state lock refuses to save over a revision it did not load. */
  revision?: number;
  current: CurrentWork;
  /** What the loop keeps per result between stages. */
  progress: Record<string, TargetProgress>;
  scaffoldBrief?: { missing?: string[]; incomplete?: string[]; missingDefinitions?: string[]; reviseDefinitions?: string[]; verdicts?: Record<string, string> };
  /** Definitions drafted to fill a gap while the researcher asked to be waited for (rigor.missingDefinitions: wait). */
  awaitingDefinitions?: string[];
  parked: Record<string, { reason: string; at: string; note?: string }>;
  pendingQuestion?: LoopQuestion;
  answers: LoopAnswer[];
  approvalQueue: ApprovalRequest[];
  researcherInput?: ResearcherInput;
  /**
   * The researcher's own results taken in with `start --intake` (extracted from their upload): the
   * nodes, the main results among them that become the goals, and where they came from.
   */
  intake?: { ids: string[]; main: string[]; source?: string; at: string; decision?: string };
  extension?: LoopExtension;
  lock?: LoopLock;
  autopilot: { iterationCap: number; sessions: Record<string, { blocks: number; lastSignature: string; lastBlockAt: string }> };
  lastSummary?: StageSummary;
  lastError?: string | null;
  /** Set with stage `waiting`: what the researcher must resolve; `lastError` holds the same as text for the agent. */
  waitingOn?: WaitingReason[];
  /**
   * An autonomous run, while the researcher's setting has autonomous mode on: when it began, the
   * attempts it spent (an executed plan or a search round each), the asset whose allotment ran out
   * and waits on the agent's own decision, the reassessments of the goals it made, what was proved
   * and set aside at the latest one (`id@parkedAt`) and the results it brought back there, and
   * when it handed the loop back.
   */
  autonomy?: AutonomousRun;
  /**
   * The researcher's one-time permit to open a new autonomous run after one handed back: given by
   * a button in the dashboard, or by their own new message in the chat (recorded by the hook).
   * `resume`, `extend`, and `start` consume it; without one they refuse. `hours` is the new run's
   * time limit when the researcher chose one other than the setting.
   */
  renewal?: { by: 'dashboard' | 'chat'; at: string; hours?: number };
  /** The required results the researcher wants first: selection works toward them before the rest, and an autonomous reassessment weighs them alone. */
  focus?: string[];
  startedAt: string;
  /** When status last became running (start, resume, or an extension of a stopped loop); an agent silent since then has not picked it up. */
  runningSince?: string;
  updatedAt: string;
}

/** A stage's report as the agent gives it; a workflow adds the fields its stages take by extending this interface. */
export interface StageReport {
  outcome: ReportOutcome;
  summary: string;
  assetId?: string;
  planId?: string;
  question?: string;
  assumedDefinitions?: string[];
  /** `report none --confirm`: the agent went through the leading set-aside results and still finds none to bring back. */
  confirm?: boolean;
  /** Stage `batch`: the item reported. */
  item?: number;
}


export function stageSignature(state: LoopState): string {
  return [state.stage, state.current.assetId ?? '', state.current.planId ?? '', state.current.stageStartedAt, state.lastSummary?.at ?? ''].join(':');
}

export function isWaitingForHuman(state: LoopState): boolean {
  return Boolean(state.pendingQuestion) || state.stage === 'waiting';
}

export function newState(provider: AgentProvider, runId: string, now: string, iterationCap: number): LoopState {
  return {
    version: 2, runId, provider, status: 'running', stage: 'select',
    current: { stageStartedAt: now }, progress: {}, parked: {}, answers: [], approvalQueue: [],
    autopilot: { iterationCap, sessions: {} }, lastError: null, startedAt: now, runningSince: now, updatedAt: now,
  };
}
