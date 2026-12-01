import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { WORDS } from '../protocol/vocabulary';
import { STORED } from '../protocol/stored';
import { protocols, type DecisionField } from '../protocol/workflows';

/**
 * Git-tracked research records that replace meaning which used to live only in
 * the local `state.json`: researcher decisions and handoffs (a workflow keeps
 * its own records, such as the proof workflow's falsification checks). Pure
 * helpers; the core writes the files.
 */

export interface Provenance { performed_by: string; created_at: string; base_commit?: string; extension_version?: string }

/** search_request: the researcher asked for more counterexample search on an asset, `rounds` of it. */
/** `node_check`: an agent's independent check of a definition or citation before auto mode approves it; `reason` is the verdict, `digest` the node version checked. */
/**
 * `repair_request`: the researcher asked the loop to fill the gaps an independent check finds in their own proof of a result.
 * `intake`: the researcher's own results taken into the loop (`ids`, the `main` results among them, their `source`);
 * `intake_closed` (target: the intake's decision ID): every one of them is settled; `ids` are the goals then, `candidates` the suggested next goals.
 */
/** The kinds of shared decision record: the kernel's here; a workflow adds its own by extending this interface and naming them (WorkflowProtocol.decisions). */
export interface DecisionKinds { direction: true; answer: true; changes_requested: true; parked: true; unparked: true; search_request: true; node_check: true; extraction_check: true; repair_request: true; intake: true; intake_closed: true; [STORED.evidenceCheck]: true }
export type DecisionKind = keyof DecisionKinds & string;

/** A shared decision record as read; a workflow adds the fields its kinds carry by extending this interface (and DecisionExtra). */
export interface DecisionInfo {
  id: string;
  kind: DecisionKind;
  target: string;
  text: string;
  createdAt: string;
  performedBy?: string;
  reason?: string;
  /** direction: failed plans that the new direction supersedes. */
  failedPlansAtDirection?: string[];
  /** changes_requested: digest of the asset when the change was requested. */
  digest?: string;
  /** search_request: how many rounds were asked for. */
  rounds?: number;
  /** direction and search_request: the last object-search round before it, so later limits count only the rounds after. */
  searchRound?: number;
  /** proof_check: the statement it was checked against, and the statements of the dependencies and definitions it read. */
  statementDigest?: string;
  dependencyDigests?: Record<string, string>;
  /** intake: the nodes taken in; intake_closed: the required results when it closed. */
  ids?: string[];
  /** intake: the main results among them. */
  main?: string[];
  /** intake: the file or paper they came from. */
  source?: string;
  /** intake_closed: conjectures or conjecture ideas offered as the next goal. */
  candidates?: string[];
}


/** `2026-09-28T12:34:56.789Z` → `20260928_123456`, a valid part of a snake_case node ID. */
export function stamp(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d+Z?$|Z$/, '').replace('T', '_').toLowerCase();
}

export function safeIdPart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'project';
}

function clean<T extends Record<string, unknown>>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T;
}

export function decisionId(kind: DecisionKind, target: string, provenance: Provenance, suffix: string): string {
  return `decision_${stamp(provenance.created_at)}_${kind}_${safeIdPart(target)}_${suffix}`;
}

export interface DecisionExtra { reason?: string; failedPlansAtDirection?: string[]; digest?: string; rounds?: number; searchRound?: number; statementDigest?: string; dependencyDigests?: Record<string, string>; ids?: string[]; main?: string[]; source?: string; candidates?: string[] }

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);
const asList = (value: unknown) => (Array.isArray(value) ? value.map(String) : undefined);
const KERNEL_FIELDS: DecisionField[] = [
  { field: 'reason', stored: 'reason', order: 10, read: asString },
  { field: 'failedPlansAtDirection', stored: 'failed_plans_at_direction', order: 20, read: asList },
  { field: 'digest', stored: 'digest', order: 30, read: asString },
  { field: 'rounds', stored: 'rounds', order: 40, read: (value) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined) },
  { field: 'searchRound', stored: 'search_round', order: 50, read: (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined) },
  { field: 'statementDigest', stored: 'statement_digest', order: 80, read: asString },
  { field: 'dependencyDigests', stored: 'dependency_digests', order: 90, read: (value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, String(entry)])) : undefined) },
  { field: 'ids', stored: 'ids', order: 100, read: asList },
  { field: 'main', stored: 'main', order: 110, read: asList },
  { field: 'source', stored: 'source', order: 120, read: asString },
  { field: 'candidates', stored: 'candidates', order: 130, read: asList },
];
/** The kernel's decision fields and those the workflows add, in file order. */
function decisionFields(): DecisionField[] {
  return [...KERNEL_FIELDS, ...protocols().flatMap((protocol) => protocol.decisions?.fields ?? [])].sort((a, b) => a.order - b.order);
}

const KERNEL_TITLES: Record<string, string> = { direction: 'New direction', answer: 'Researcher answer', changes_requested: 'Changes requested', parked: 'Parked', unparked: 'Unparked', search_request: 'Search requested', node_check: 'Independent check', [STORED.evidenceCheck]: `Independent ${WORDS.evidence} check`, extraction_check: 'Extraction coverage check', repair_request: 'Repair requested', intake: 'Researcher results taken in', intake_closed: 'Researcher results settled' };

export function decisionMarkdown(kind: DecisionKind, target: string, text: string, provenance: Provenance, extra: DecisionExtra = {}): string {
  const titles: Record<string, string> = Object.assign({}, KERNEL_TITLES, ...protocols().map((protocol) => protocol.decisions?.titles ?? {}));
  const fields = Object.fromEntries(decisionFields().map((entry) => [entry.stored, (extra as Record<string, unknown>)[entry.field]]));
  return stringifyMarkdown(`\n${text.trim() || '(no text)'}\n`, clean({
    type: 'decision', title: `${titles[kind]}: ${target}`, kind, target, ...fields, ...provenance,
  }));
}

export function parseDecision(id: string, raw: string): DecisionInfo | undefined {
  let data: Record<string, any>; let content: string;
  try { ({ data, content } = parseMarkdown(raw)); } catch { return undefined; }
  if (data.type !== 'decision' || typeof data.kind !== 'string' || typeof data.target !== 'string') return undefined;
  return {
    id, kind: data.kind as DecisionKind, target: data.target, text: content.trim(), createdAt: String(data.created_at ?? ''), performedBy: data.performed_by,
    ...Object.fromEntries(decisionFields().map((entry) => [entry.field, entry.read(data[entry.stored])])),
  } as DecisionInfo;
}

export function sortDecisions(decisions: DecisionInfo[]): DecisionInfo[] {
  return [...decisions].sort((a, b) => a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt));
}

/** Assets parked by an explicit decision that no later unpark or direction lifted. */
export function deriveParked(decisions: DecisionInfo[]): Record<string, { reason: string; at: string; note?: string }> {
  const parked: Record<string, { reason: string; at: string; note?: string }> = {};
  for (const decision of sortDecisions(decisions)) {
    if (decision.kind === 'parked') parked[decision.target] = { reason: decision.reason ?? 'parked', at: decision.createdAt, note: decision.text && decision.text !== '(no text)' ? decision.text : undefined };
    else if (decision.kind === 'unparked' || decision.kind === 'direction') delete parked[decision.target];
  }
  return parked;
}

/** The latest change request per asset that still applies: the asset has not changed since it was requested. */
export function deriveChangesRequested(decisions: DecisionInfo[], currentDigest: (target: string) => string | undefined): Record<string, string> {
  const latest = new Map<string, DecisionInfo>();
  for (const decision of sortDecisions(decisions)) if (decision.kind === 'changes_requested') latest.set(decision.target, decision);
  const result: Record<string, string> = {};
  for (const [target, decision] of latest) if (!decision.digest || decision.digest === currentDigest(target)) result[target] = decision.text;
  return result;
}

export function latestDirection(decisions: DecisionInfo[], target: string): DecisionInfo | undefined {
  return sortDecisions(decisions).filter((decision) => decision.kind === 'direction' && decision.target === target).pop();
}

/** Failed plans for an asset that the latest researcher direction has not already answered. */
export function failuresSinceDirection(failedPlans: string[], decisions: DecisionInfo[], target: string): string[] {
  const seen = new Set(latestDirection(decisions, target)?.failedPlansAtDirection ?? []);
  return failedPlans.filter((id) => !seen.has(id));
}

/** Add loop-owned fields to an agent-written search record (candidate or round): where it sits in the search, which statement, by whom. */
export function stampSearchRecord(raw: string, fields: Record<string, unknown>, statement: string, provenance: Provenance): string {
  const parsed = parseMarkdown(raw);
  return stringifyMarkdown(parsed.content, clean({ ...parsed.data, ...fields, statement_digest: statement, ...provenance }));
}

export interface HandoffInput {
  provenance: Provenance;
  stage?: string;
  workingOn: string[];
  completed: string[];
  pending: string[];
  next: string;
  note?: string;
}

export function handoffMarkdown(input: HandoffInput): string {
  const list = (items: string[], empty: string) => items.length ? items.map((item) => `- ${item}`).join('\n') : `- ${empty}`;
  const body = [
    '', '## Completed', '', list(input.completed, 'Nothing new since the last handoff.'),
    '', '## Pending', '', list(input.pending, 'Nothing is waiting.'),
    '', '## Suggested next action', '', input.next.trim() || 'Run the research loop: next.',
    ...(input.note?.trim() ? ['', '## Note', '', input.note.trim()] : []), '',
  ].join('\n');
  return stringifyMarkdown(body, clean({ type: 'handoff', title: `Research handoff from ${input.provenance.performed_by}`, loop_stage: input.stage, working_on: input.workingOn, ...input.provenance }));
}

export function parseHandoff(raw: string): { performedBy?: string; createdAt?: string; workingOn: string[] } | undefined {
  let data: Record<string, any>;
  try { data = parseMarkdown(raw).data; } catch { return undefined; }
  if (data.type !== 'handoff') return undefined;
  return { performedBy: data.performed_by, createdAt: data.created_at, workingOn: Array.isArray(data.working_on) ? data.working_on.map(String) : [] };
}
