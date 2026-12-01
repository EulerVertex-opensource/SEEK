import type { NodeProgress } from '@seek/kernel/protocol/copy';
import type { WorkflowCopy } from '@seek/kernel/protocol/workflows';

/**
 * The words the researcher sees for the proof workflow (kernel protocol/copy.ts reads them
 * through the protocols slot): its stages, why it sets a result aside, its approval requests,
 * and the repair view of the researcher's own proofs.
 */
export const PROOF_COPY: WorkflowCopy = {
  stages: {
    search: 'looking for a counterexample to {result}',
    search_construct: 'searching for {result}',
    search_summary: 'summing up the search for {result}',
    verify_counterexample: 'checking a possible counterexample to {result}',
    verify_construction: 'checking a candidate for {result}',
    plan: 'planning a proof of {result}',
    execute: 'proving {result}',
    verify_proof: 'checking the proof of {result}',
    verify_node: 'checking {result} before it is approved',
    conjecture: 'making a conjecture precise',
    route: 'planning routes to {result}',
    route_merge: 'merging the routes to {result}',
    review_routes: 'waiting for you to review the routes to {result}',
    reduce: 'writing how a route reaches {result}',
    verify_reduction: 'checking how a route reaches {result}',
  },
  parkLabels: { search_exhausted: 'Search ran out', counterexample_pending: 'On hold' },
  parkClauses: { search_exhausted: 'because its search ran out without a match', counterexample_pending: 'while a possible counterexample waits for you' },
  parkActions: { search_exhausted: { newIdea: 'Discuss a new direction', keepTrying: 'Let the agent keep searching' } },
  approvals: {
    specification: { title: (title) => `Accept the required properties of ${title}`, accept: 'Accept the properties', label: 'Accept properties' },
    routes: { title: (title) => `Review the routes to ${title}`, accept: 'Work on these routes', label: 'Review routes' },
    counterexample: { title: (title) => `Check a possible counterexample: ${title}`, accept: 'Yes, it is a counterexample', label: 'Check counterexample' },
  },
};

/** Where one of the researcher's own results stands in the repair (Results → Repair): the label, and the color group on the graph. */
export const REPAIR_LABEL: Record<string, string> = {
  unchecked: 'Not checked yet', checking: 'Agent checking', gap: 'Gap: your call', needs_repair: 'Gap: to repair',
  repairing: 'Agent repairing', review: 'Waits for your review', stuck: 'Repair stuck', to_prove: 'To prove', done: 'Done', retired: 'Retired',
};

const REPAIR_PROGRESS: Record<string, NodeProgress> = {
  unchecked: 'waiting', checking: 'working', gap: 'needs_you', needs_repair: 'waiting', repairing: 'working',
  review: 'needs_you', stuck: 'stuck', done: 'done', retired: 'inactive',
};

/** The graph color group of a repair state; a result to prove keeps its own. `active`: an agent works on it now. */
export function repairProgress(state: string, own: NodeProgress, active?: boolean): NodeProgress {
  if (state === 'to_prove') return own;
  if (state === 'repairing' && !active) return 'waiting';
  return REPAIR_PROGRESS[state] ?? own;
}

/** One line under the title in the repair view. */
export function repairDetail(repair: { state: string; how?: string; gap?: string; failed: number; active?: boolean; note?: string }): string {
  const firstLine = (text?: string) => (text ?? '').split('\n')[0].replace(/\s+/g, ' ').trim();
  const clipped = (text: string) => (text.length > 90 ? `${text.slice(0, 87)}…` : text);
  const attempts = repair.failed ? ` (${repair.failed} failed attempt${repair.failed > 1 ? 's' : ''})` : '';
  switch (repair.state) {
    case 'gap': return clipped(`Gap: ${firstLine(repair.gap)}. Ask the loop to repair it, or fix it yourself`);
    case 'needs_repair': return clipped(`Gap: ${firstLine(repair.gap)}${attempts}`);
    case 'repairing': return repair.note ? `${repair.note}${attempts}` : `${repair.active ? 'Being repaired now' : 'Repair under way, paused'}${attempts}`;
    case 'review': return repair.how === 'repaired' ? 'Repaired and checked: compare it with your version' : 'Your proof passed the check as written';
    case 'done': return repair.how === 'repaired' ? 'Repaired, approved' : repair.how === 'proved' ? 'Proved here, approved' : 'Sound as written, approved';
    case 'stuck': return clipped(repair.note ? `Set aside: ${firstLine(repair.note)}` : `Set aside${attempts}`);
    case 'unchecked': return 'Your proof waits for its independent check';
    case 'checking': return 'The agent checks your proof as written';
    case 'to_prove': return 'Came without a proof; the loop proves it';
    default: return '';
  }
}

/** Legend of the repair view. */
export const REPAIR_LEGEND: Array<{ state: NodeProgress; label: string }> = [
  { state: 'done', label: 'Done' },
  { state: 'working', label: 'Agent checking or repairing' },
  { state: 'needs_you', label: 'Waits for you (review, or a gap to decide on)' },
  { state: 'stuck', label: 'Repair stuck' },
  { state: 'waiting', label: 'Not checked yet, or a gap waiting its turn' },
];
