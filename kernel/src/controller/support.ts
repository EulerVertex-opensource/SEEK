import * as crypto from 'crypto';
import { LOOP_COMMAND } from '../executors/AgentProviders';
import { LoopStage, LoopState, WaitingReason } from './state';
import { NodeCheckTarget } from '../protocol/records';
import { STATE_DIR } from '../store/files';
import { LoopGit } from '../host/LoopGit';
import { DecisionInfo } from '../store/ResearchRecords';
import { ContextNode } from './derive/ResearchContext';
import type { StateLockOptions } from '../store/StateLock';
import { WORDS } from '../protocol/vocabulary';

/** Types, constants, and helpers the research-loop controller's modules share. */

export interface ControllerOptions {
  now?: () => string;
  id?: () => string;
  /** Wait and staleness of the cross-process state lock (tests shorten them). */
  stateLock?: StateLockOptions;
  /** Overrides the loop settings' iteration cap for runs this core starts (CLI `--iteration-cap`). */
  iterationCap?: number;
  /** Git for base-commit tracking and provenance; without it the loop works as before. */
  git?: LoopGit;
  /** Who performs researcher actions on this machine; defaults to sync.identity, then git user.email. */
  identity?: string;
  extensionVersion?: string;
  /** Per-stage token budgets for context packs; defaults to `contextBudgets` in .research-assistant.json. */
  contextBudgets?: Partial<Record<LoopStage, number>>;
  /**
   * Notes the host adds to the instruction once the research is ready, before the workflows' own
   * (the manuscript's freshness, say): text from packages the kernel does not reach. Each returns
   * undefined when it has nothing to say.
   */
  atReady?: ReadonlyArray<() => Promise<string | undefined>>;
  /**
   * The researcher's next step once every required result is approved, said in the `ready`
   * instruction (the manuscript capability: plan the paper). `newResults` are those an extension
   * added, empty otherwise. Without it, the instruction says the project is ready.
   */
  readyStep?: (newResults: readonly string[]) => string;
}
export interface NextResult { stage: LoopStage; instruction: string; brief: Record<string, unknown>; blocked?: string }
export interface ValidationResult { problems: string[]; fixed: string[] }
export type AssetInfo = ContextNode;
/**
 * What selection may choose, by stage: the stage and what it starts from. The kernel's stages are
 * here; a workflow adds what selection may choose for its stages by augmenting this interface.
 */
export interface Selections {
  discuss_goals: { note?: string }; draft_project: { note?: string }; review_project: { note?: string }; ready: { note?: string };
  scaffold: { missing: string[]; incomplete: string[]; missingDefinitions?: string[]; reviseDefinitions?: string[]; verdicts?: Record<string, string> };
  waiting: { reason: string; waitingOn: WaitingReason[] };
}
export type Selection = { [K in keyof Selections & string]: { stage: K } & Selections[K] }[keyof Selections & string];
export type Finish = (message: string, next: LoopStage, patch?: Partial<LoopState['current']>) => Promise<{ stage: LoopStage; message: string }>;

export const LOCK_TTL_MS = 10 * 60 * 1000;
/** Parked results named in the brief status; the rest are counted. */
export const BRIEF_PARKED = 3;
/** Set-aside results a reassessment of the goals leads with; the rest are in its report file. */
export const GAP_BRIEF = 8;
/** Set-aside results few enough to be the whole frontier of a reassessment, described in full. */
export const GAP_FRONTIER = 3;
/** Required results an extension instruction names; past this it counts them. */
export const EXTENSION_LISTED = 10;
/** Selection passes after auto approvals; each pass approves at least one request, so this only guards against surprises. */
export const MAX_AUTO_PASSES = 16;
/** Times an autonomous run sends a main result's rejected definition back to the agent before it goes on with it as it stands. */
export const DEFINITION_REVISIONS = 2;
export const EMPTY_HASH = crypto.createHash('sha256').update('').digest('hex');

/** Where research-loop check writes a pack: never the loop's own pack, which a running loop reads. */
export function checkPackPath(id: string): string {
  return `${STATE_DIR}/checks/${id.replace(/[^A-Za-z0-9_-]/g, '_')}.md`;
}

export const coverageTarget = (source: string) => source.trim();
export const batchDigest = (ids: string[]) => crypto.createHash('sha256').update([...new Set(ids)].sort().join('\n')).digest('hex').slice(0, 16);

export const CONFIRMED_NOTE = " (an independent agent's check confirmed it)";
export const PROBLEM_NOTE = " (the agent's check found a problem: ";

/** The note a queued approval carries about the independent check of its version. */
export function checkNote(verdict: 'confirmed' | 'rejected', summary: string): string {
  return verdict === 'confirmed' ? CONFIRMED_NOTE : `${PROBLEM_NOTE}${summary.split('\n')[0].slice(0, 200)})`;
}

/** Replace an earlier check note on an approval reason with the current one (or none). */
export function withCheckNote(reason: string, note: string): string {
  const at = Math.max(reason.lastIndexOf(CONFIRMED_NOTE), reason.lastIndexOf(PROBLEM_NOTE));
  return (at >= 0 ? reason.slice(0, at) : reason) + note;
}


/** A direction as the plan pack shows it: the agent's own (autonomous mode) is not the researcher's. */
export function directionFocus(direction: DecisionInfo | undefined): { direction?: string; ownDirection?: boolean } {
  if (!direction) return {};
  return direction.reason === 'autonomous' ? { direction: direction.text, ownDirection: true } : { direction: direction.text };
}
