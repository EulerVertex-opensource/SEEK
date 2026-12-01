import type { SearchMode, SearchSlot } from './protocol/search';
import type { RouteRound, RouteSlot } from './protocol/routeSchema';
import type { NodeCheckTarget } from '@seek/kernel/protocol/records';
import type { LoopState, WaitingReason } from '@seek/kernel/controller/state';

/**
 * What the proof workflow adds to the loop's vocabulary and state: the stages of its workflow,
 * the questions and approvals they raise, the outcomes they report, and the fields they keep. The
 * kernel declares these interfaces open (controller/state.ts, controller/support.ts); this module
 * extends them wherever the workflow is assembled, and the files on disk stay as they were.
 */
declare module '@seek/kernel/controller/state' {
  interface LoopStages {
    search: true; search_summary: true; verify_counterexample: true; verify_construction: true;
    plan: true; execute: true; verify_proof: true; verify_node: true; conjecture: true;
    route: true; route_merge: true; review_routes: true; reduce: true; verify_reduction: true;
  }
  /** `routes`: before a round of routes, the researcher's own routes to the result, if they have any. */
  interface QuestionKinds { counterexample_review: true; routes: true }
  /**
   * `specification`: the required properties of a construction, approved before any search spends
   * tokens on them. `routes`: a result's route map (its open routes and their lemmas, after merging),
   * target the result. `counterexample`: a candidate counterexample, target the example.
   */
  interface ApprovalKinds { counterexample: true; specification: true; routes: true }
  interface ReportOutcomes { candidate: true; confirmed: true; rejected: true; proved: true; failed: true; searched: true; summarized: true }
  interface CurrentWork {
    counterexampleId?: string;
    /** The object-search round in progress: its mode, number, and the direction each worker slot was given. */
    search?: { mode: SearchMode; round: number; slots: SearchSlot[]; candidateId?: string; properties?: string[]; requested?: boolean };
    /** Stage `verify_proof` as a re-check: the dependencies and definitions that changed since the proof was written or last checked. */
    recheck?: string[];
    /** A round of routes to a result (stages route, route_merge, review_routes). */
    route?: RouteRound;
    /** Stage `verify_node`: the definition, or the cited or library result, checked before auto mode approves it. */
    node?: NodeCheckTarget;
    /** Stages plan, execute, and verify_proof of a repair: the gap the independent check found in the researcher's proof. */
    repair?: string;
  }
  interface TargetProgress {
    /** Legacy local state; falsification now lives in shared check records. */
    falsifiedAt?: string;
    /** Digest of the proof a verified search construction wrote into the asset; it vouches for that proof as a verified plan would. */
    constructionProof?: string;
  }
  interface BatchItem {
    node?: NodeCheckTarget;
    recheck?: string[];
    /** Stages plan and execute of a repair: the gap the independent check found in the researcher's proof. */
    repair?: string;
  }
  interface StageReport {
    /** `report confirmed|rejected --counterexample ID`: the candidate counterexample the report is about. */
    counterexampleId?: string;
  }
  interface LoopState {
    /** Nodes the scaffold or sources stage just extracted, to be checked independently before anything else (rigor verifyExtracted). */
    extractedChecks?: string[];
    /** Conjecture ideas the agent already tried to make precise (stage `conjecture`), so none is tried twice. */
    conjectureTried?: string[];
    /** Conjecture ideas the researcher asked the agent to make precise, whatever the settings allow. */
    conjectureRequests?: string[];
  }
}

declare module '@seek/kernel/controller/derive/ResearchContext' {
  interface ContextFocus {
    counterexampleId?: string;
    /** Object search: the round, this worker's slot (search) or the round's results (search_summary), and the board. */
    search?: { mode: SearchMode; round: number; slot?: SearchSlot; board: string; roundDigest?: string; requested?: boolean };
    /** Stage `verify_proof` as a re-check: what changed since the proof was written or last checked. */
    recheck?: string[];
    /** Stage `verify_node`: the definition, or the cited or library result, to check. */
    node?: { id: string; mode: 'definition' | 'citation' | 'proof'; changed?: string[] };
    /** A round of routes: its number, this worker's slot (stage route), and the result every route of a fork starts from. */
    route?: { round: number; slot?: RouteSlot; fork?: string };
  }
}

declare module '@seek/kernel/store/ResearchRecords' {
  /**
   * `route_request`: the researcher asked for a round of routes to a result (a fork names the settled result to start from);
   * `route_drop`: the researcher dropped a route (target: its plan); `route_merge`: what merging a round of routes decided.
   */
  interface DecisionKinds { route_request: true; route_drop: true; route_merge: true }
  interface DecisionInfo {
    /** direction and route_request: the last round of routes to the result before it, so later limits count only the rounds after. */
    routeRound?: number;
    /** route_request: the settled result a forked round starts from. */
    fork?: string;
  }
  interface DecisionExtra { routeRound?: number; fork?: string }
}

declare module '@seek/kernel/controller/support' {
  interface Selections {
    plan: { assetId: string; repair?: string };
    verify_proof: { assetId: string; planId: string; recheck?: string[] };
    search: { assetId: string; mode: SearchMode };
    conjecture: { ideaId: string };
    verify_node: { node: NodeCheckTarget };
    route: { assetId: string; fork?: string };
    reduce: { assetId: string; planId: string };
    verify_reduction: { assetId: string; planId: string };
  }
}

export type { WaitingReason };

/** The object-search round in progress (`current.search`). */
export type SearchRound = NonNullable<LoopState['current']['search']>;
