import { REFUTING_TYPE, TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import { hasSection, hasSectionContent, sectionContent } from '@seek/kernel/protocol/sections';
import { protocols, type EvidenceForm, type WorkflowProtocol } from '@seek/kernel/protocol/workflows';
import { PROOF_WORKFLOW } from './binding';
import { routePlanProblems } from './protocol/routeSchema';
import { candidateProblems, roundProblems } from './protocol/search';
import { PROOF_COPY } from './protocol/copy';
import { PROOF_SETTINGS } from './protocol/settings';
import './protocol/views';

/**
 * The proof workflow's protocol (kernel protocol/workflows.ts): the formats of the files its
 * workflow writes (routes, counterexamples, conjectures, search rounds, falsification checks, and
 * candidates) and the words the researcher sees for it. Pure, so the webview reads it too.
 */

/** A conjecture states precisely what it claims and why it is worth stating; it has no proof while it is one. */
export function conjectureProblems(id: string, data: Record<string, any>, content: string): string[] {
  const problems: string[] = [];
  if (!hasSectionContent(content, 'Motivation')) problems.push(`${id}: a conjecture needs ## Motivation: why it is believed (evidence, special cases) and what it would give (the results in serves).`);
  if (hasSection(content, 'Proof')) problems.push(`${id}: a conjecture has no ## Proof; promote it to a goal first (research-loop conjecture promote).`);
  if (data.priority !== undefined && data.priority !== 'high' && data.priority !== 'low') problems.push(`${id}: priority must be high or low.`);
  return problems;
}

/** A falsification check: what the loop recorded of a search that found no counterexample, or of one that was rejected. */
function falsificationProblems(id: string, data: Record<string, any>, content: string): string[] {
  if (data.type !== 'falsification_check' || typeof data.target_asset !== 'string' || !['no_counterexample_found', 'counterexample_rejected'].includes(data.outcome) || !sectionContent(content, 'Cases checked') || !hasSection(content, 'Limitations')) {
    return [`${id}: invalid falsification check (type falsification_check, target_asset, outcome no_counterexample_found|counterexample_rejected, ## Cases checked, ## Limitations).`];
  }
  return [];
}

/** The proof workflow's evidence: a proof under `## Proof`; a construction a search found is written under `## Construction` before it. */
export const PROOF_EVIDENCE: EvidenceForm = { headings: ['Proof', 'Construction'], words: { evidence: 'proof', establish: 'prove', establishing: 'proving', established: 'proved' } };

export const proofProtocol: WorkflowProtocol = {
  name: PROOF_WORKFLOW,
  evidence: PROOF_EVIDENCE,
  planRelations: ['route_lemmas', 'forked_from'],
  singleRelations: ['forked_from'],
  planProblems: routePlanProblems,
  assetProblems(id, data, content) {
    const problems = data.type === TENTATIVE_TYPE ? conjectureProblems(id, data, content) : [];
    if (data.type === REFUTING_TYPE && data.refutes !== undefined && (typeof data.refutes !== 'string' || !hasSection(content, 'Assumptions') || !hasSection(content, 'Calculation'))) {
      problems.push(`${id}: counterexample needs refutes, Assumptions, and Calculation.`);
    }
    return problems;
  },
  recordProblems(folder, id, data, content, options) {
    const ours = folder === 'candidates' ? data.type === 'candidate' : data.type === 'search_round' || data.type === 'falsification_check';
    // A record of another type that another workflow of the profile claims is that workflow's to judge;
    // one nobody claims is read as a malformed record of ours, so its problem names our format.
    if (!ours && protocols().some((protocol) => protocol.name !== PROOF_WORKFLOW && protocol.recordProblems?.(folder, id, data, content, options) !== undefined)) return undefined;
    if (folder === 'candidates') return candidateProblems(id, data, content, { committed: options.committed });
    return data.type === 'search_round' ? roundProblems(id, data, content) : falsificationProblems(id, data, content);
  },
  copy: PROOF_COPY,
  settings: PROOF_SETTINGS,
  // A round of routes is requested, a route dropped, a round merged; a direction or a request records the last round of routes before it, and a forked round its starting result.
  decisions: {
    titles: { route_request: 'Routes requested', route_drop: 'Route dropped', route_merge: 'Routes merged' },
    fields: [
      { field: 'routeRound', stored: 'route_round', order: 60, read: (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined) },
      { field: 'fork', stored: 'fork', order: 70, read: (value) => (typeof value === 'string' ? value : undefined) },
    ],
  },
  // A specification approval covers the statement only, so writing the construction found later keeps it; a route map's record carries its map digest.
  approvalRecords: [{ kind: 'specification', folder: 'specifications', order: 30, digest: 'statement' }, { kind: 'routes', folder: 'routes', order: 60 }],
};
