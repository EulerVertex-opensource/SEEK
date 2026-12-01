/**
 * The dashboard's views of the proof workflow (kernel protocol/views.ts holds the rest): the repair
 * of the researcher's own proofs, the routes to a result, and what was approved on an agent's
 * check alone. The kernel's view interfaces are extended here wherever the workflow is assembled.
 */

declare module '@seek/kernel/protocol/records' {
  interface ApprovalRecordKinds { specification: true; routes: true }
}

declare module '@seek/kernel/protocol/nodes' {
  interface ResearchNode {
    /** A route plan's route fields (route_lemmas, route_title, its own origin, ...); see ROUTE_FIELDS. */
    route?: Record<string, unknown>;
  }
}

declare module '@seek/kernel/protocol/views' {
  interface GraphFlags {
    /** A draft example refutes it and waits for the researcher. */
    counterexample: true;
    /** An approved example refutes it. */
    refuted: true;
    /** An object search (counterexample or construction) is running on it. */
    searching: true;
  }
  interface AttentionCategories { counterexample: true; intake: true }
  interface AttentionItem {
    /** A route map review: the detail shows the routes to `target` side by side. */
    routeMap?: boolean;
  }
  interface GraphNodeView {
    /** One of the researcher's own results taken in with an intake: where it stands in the repair (Results → Repair). */
    repair?: RepairNodeView;
  }
  interface GraphPayload {
    /** Every route to every result (parallel routes), oldest first. */
    routes?: RouteView[];
    /** The researcher's own results taken in at once (intakes), newest first. */
    intakes?: IntakeView[];
  }
}

/**
 * Where one of the researcher's own results stands in the repair. `unchecked`: has a proof, no check yet;
 * `checking`: the agent checks it as written; `gap`: the check found a gap and the researcher has not asked for a
 * repair; `needs_repair`: a gap the loop will repair; `repairing`: a repair is under way; `review`: sound as written
 * or repaired and checked, waiting for the researcher; `stuck`: set aside; `to_prove`: it came without a proof.
 */
export type RepairState = 'unchecked' | 'checking' | 'gap' | 'needs_repair' | 'repairing' | 'review' | 'stuck' | 'to_prove' | 'done' | 'retired';

export interface RepairNodeView {
  /** The intake's decision ID. */
  intake: string;
  state: RepairState;
  /** For review and done: sound as written, repaired, or proved here (it came without a proof). */
  how?: 'sound' | 'repaired' | 'proved';
  /** The gap the independent check found. */
  gap?: string;
  /** Repair attempts that failed. */
  failed: number;
  /** The repair plan under way, or the one that produced the current proof. */
  plan?: string;
  /** For a repaired proof: the researcher's proof as written, and the proof now. */
  previous?: string;
  proof?: string;
  /** The agent is working on it right now. */
  active?: boolean;
  note?: string;
}

/** The researcher's own results taken in at once (`start --intake`), and how the repair ended. */
export interface IntakeView {
  id: string;
  at: string;
  source?: string;
  ids: string[];
  main: string[];
  /** Every result settled: the summary, the goals then, and the conjectures offered as next goals (`open`: still available). */
  closed?: { at: string; summary: string; required: string[]; candidates: Array<{ id: string; title: string; kind: 'conjecture' | 'idea'; open: boolean }> };
}


/** Approved in a run on an independent agent's check alone: definitions, results taken from a source, and proofs checked as written or re-checked after something they rest on changed. */
export interface AgentCheckedView { definitions: string[]; citations: string[]; rechecked: string[]; proofs: string[] }


/**
 * One route to a result (a plan with route_lemmas), for the Routes view, the result card, and the
 * route map review. `left`: how much is still to prove through it (its proof number), null when it
 * cannot prove its target any more.
 */
export interface RouteView {
  planId: string;
  title: string;
  target: string;
  origin: 'researcher' | 'agent' | 'fork';
  forkedFrom?: string;
  state: 'live' | 'reduced' | 'suspended' | 'dead' | 'failed' | 'won' | 'superseded' | 'abandoned' | 'frozen';
  reduction: 'none' | 'written' | 'verified' | 'failed';
  lemmas: string[];
  settledLemmas: number;
  left: number | null;
  round?: number;
  death?: { kind: 'refuted' | 'inactive' | 'cycle'; lemma: string };
  suspendedBy?: string[];
  supersededBy?: string;
  /** Why it was dropped (`## Dropped`) or failed (`## Failure`): the first paragraph, cut short. */
  closedReason?: string;
}


/** What was approved on an agent's check alone, from a run's events: confirmed node checks, and proofs re-checked after a dependency changed. */
export function agentCheckedSince(events: Array<Record<string, unknown>>): AgentCheckedView {
  const view: AgentCheckedView = { definitions: [], citations: [], rechecked: [], proofs: [] };
  const add = (list: string[], id: unknown) => { if (typeof id === 'string' && id && !list.includes(id)) list.push(id); };
  for (const event of events) {
    if (event.type === 'node_checked' && event.verdict === 'confirmed') add(event.mode === 'definition' ? view.definitions : view.citations, event.assetId);
    if (event.type === 'proof_verified' && Array.isArray(event.recheck) && event.recheck.length) add(view.rechecked, event.assetId);
    if (event.type === 'proof_checked' && event.verdict === 'confirmed') add(event.from === 'recheck' ? view.rechecked : view.proofs, event.assetId);
  }
  return view;
}
