import { LEGACY } from './stored';
import {
  ASSET_TYPES, AssetType, CITED_SOURCE_KINDS, DEFAULT_IDEA_KIND, REFUTING_TYPE, TENTATIVE_TYPE, DEFINITION_KIND_LIST, DefinitionKind, IDEA_KIND_LIST, IDEA_STATUS_LIST, IdeaKind, IdeaStatus, LEGACY_SOURCE_KINDS, NODE_STATUS_LIST, NodeKind, NodeStatus,
  PLAN_STATUS_LIST, PlanStatus, SOURCE_KIND_LIST, SourceKind, WARNING_SECTION, ideaStatusesFor,
} from './families';
import { CHECKLIST_STEP, hasSection, hasSectionContent } from './sections';
import { protocols } from './workflows';
import { PRODUCT_NAME, WORDS } from './vocabulary';
import type { EvidenceWords } from './domain';

/**
 * What a valid research node holds, per kind. Files are loose YAML, so these
 * types describe the contract and `nodeProblems` enforces it; the loop
 * validator, the dashboard, and the maintenance CLI all call it.
 */
export interface NodeSource { kind: SourceKind; paper_id?: string; location?: string }
interface NodeBase { title: string; tags?: string[] }
export interface ResultNodeData extends NodeBase {
  type: AssetType; status: NodeStatus; source?: NodeSource; depends_on?: string[]; uses_definitions?: string[];
  /** The library result this project node was promoted from. */
  derived_from?: string;
  /** Only on a counterexample (`type: example`). */
  refutes?: string;
  /** Only on a conjecture: the results it would unblock or strengthen, which rank it. */
  serves?: string[];
  /** Only on a conjecture: `high` or `low` moves it within its rank; set by the researcher. */
  priority?: 'high' | 'low';
}
export interface DefinitionNodeData extends NodeBase {
  type: 'definition'; status: NodeStatus; source?: NodeSource; depends_on?: string[]; derived_from?: string;
  /** definition (the default), assumption, or convention; see DEFINITION_KIND_LIST. */
  definition_kind?: DefinitionKind;
}
export interface IdeaNodeData extends NodeBase {
  type: 'idea'; status: IdeaStatus; idea_kind?: IdeaKind; related_assets?: string[]; origin?: string;
  /** The decision or asset that resolved it (an observation: the lemma it was promoted to). */
  resolved_by?: string;
  /** Only on a test case: the search rounds that tried it, one record per result. */
  tried_in?: Array<{ target: string; round?: number; slot?: number; statement_digest?: string; outcome?: string }>;
}
export interface PlanNodeData extends NodeBase {
  type: 'plan'; status: PlanStatus; target_asset: string; inspired_by?: string[];
  /** Results (often library ones) whose proof the plan follows with changes; not dependencies, since their statements are not used. */
  adapts?: string[];
  /** Stamped by the loop on success: digest of the target's `## Proof` this plan produced. */
  proof_digest?: string;
}
export type NodeData = ResultNodeData | DefinitionNodeData | IdeaNodeData | PlanNodeData;

/**
 * Relation fields each kind may carry. Only forward relations are stored;
 * reverse ones (used in, plans of, refuted by) are derived by `reverseRelations`.
 */
export const KERNEL_RELATION_FIELDS = ['depends_on', 'uses_definitions', 'related_assets', 'target_asset', 'inspired_by', 'adapts', 'refutes', 'derived_from', 'serves'] as const;
/** Every relation field: the kernel's, then those the workflows' plans carry (WorkflowProtocol.planRelations). */
export function relationFields(): readonly string[] {
  return [...KERNEL_RELATION_FIELDS, ...protocols().flatMap((protocol) => protocol.planRelations ?? [])];
}
/** Relations that hold one node ID rather than a list. */
function singleRelations(): ReadonlySet<string> {
  return new Set(['target_asset', 'refutes', 'derived_from', ...protocols().flatMap((protocol) => protocol.singleRelations ?? [])]);
}
/** The relation fields each kind may carry; a plan also those the workflows add. */
export function nodeRelations(kind: NodeKind): readonly string[] {
  if (kind === 'asset') return ['depends_on', 'uses_definitions', 'refutes', 'derived_from', 'serves'];
  if (kind === 'definition') return ['depends_on', 'derived_from'];
  if (kind === 'idea') return ['related_assets'];
  return ['target_asset', 'inspired_by', 'adapts', ...protocols().flatMap((protocol) => protocol.planRelations ?? [])];
}
/** Fields older schemas stored that v2 derives or dropped. */
export const RETIRED_FIELDS = ['used_in', 'kind'] as const;

/** Remove relation fields that do not apply to the node's kind, and retired fields, keeping everything else. */
export function stripForeignFields(kind: NodeKind, data: Record<string, unknown>, type?: string): Record<string, unknown> {
  const allowed = new Set(nodeRelations(kind));
  if (kind === 'asset' && type !== REFUTING_TYPE) allowed.delete('refutes');
  if (kind === 'asset' && type !== TENTATIVE_TYPE) allowed.delete('serves');
  for (const field of [...relationFields(), ...RETIRED_FIELDS]) if (!allowed.has(field)) delete data[field];
  return data;
}

const isStringList = (value: unknown) => value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'));

export interface NodeCheckOptions {
  /** Accept `approved`: false for files an agent wrote, true for committed files the researcher approved. */
  allowApproved?: boolean;
  /** Indexed paper IDs; when given, paper sources must name one and a location. */
  paperIds?: Set<string>;
  /** The words of the evidence a plan's target takes (its workflow's, protocol/evidence.ts); the domain's when not given. */
  planEvidence?: EvidenceWords;
}

/** Problems with one node's frontmatter and required sections, each prefixed with its ID. Empty when valid. */
export function nodeProblems(kind: NodeKind, id: string, data: Record<string, any>, content: string, options: NodeCheckOptions = {}): string[] {
  if (data.type === undefined && data.title === undefined && data.status === undefined) {
    return [`${id}: not a research node (no frontmatter). Node folders hold one node per file; index, README, overview, and other folder notes are not allowed.`];
  }
  const problems: string[] = [];
  const statuses: readonly string[] = options.allowApproved ? NODE_STATUS_LIST : NODE_STATUS_LIST.filter((status) => status !== 'approved');
  if (typeof data.title !== 'string' || !data.title.trim()) problems.push(`${id}: title is required.`);
  const single = singleRelations();
  for (const field of relationFields()) if (!single.has(field) && !isStringList(data[field])) problems.push(`${id}: ${field} must be a list of node IDs.`);
  if (data.derived_from !== undefined && typeof data.derived_from !== 'string') problems.push(`${id}: derived_from must be one node ID.`);
  switch (kind) {
    case 'asset': {
      // Name the known types: a collaborator on a newer extension may use one this version does not know yet.
      if (!ASSET_TYPES.has(data.type)) problems.push(`${id}: invalid asset type ${String(data.type)} (one of ${[...ASSET_TYPES].join(', ')}; if a collaborator uses a newer ${PRODUCT_NAME}, update the extension).`);
      if (!statuses.includes(data.status)) problems.push(`${id}: agent-written assets must stay draft; approval is a researcher action.`);
      problems.push(...sourceProblems(id, data.source, options.paperIds));
      if (data.type !== TENTATIVE_TYPE && (data.serves !== undefined || data.priority !== undefined)) problems.push(`${id}: serves and priority belong to ${TENTATIVE_TYPE}s only.`);
      // The formats a workflow gives its types (a tentative claim, a refuting object) come from its protocol.
      for (const protocol of protocols()) problems.push(...(protocol.assetProblems?.(id, data, content) ?? []));
      break;
    }
    case 'definition':
      if (data.type !== 'definition' || !statuses.includes(data.status) || !content.trim()) problems.push(`${id}: invalid draft definition.`);
      if (data.definition_kind !== undefined && !(DEFINITION_KIND_LIST as readonly string[]).includes(data.definition_kind)) problems.push(`${id}: definition_kind must be one of ${DEFINITION_KIND_LIST.join(', ')}.`);
      problems.push(...sourceProblems(id, data.source, options.paperIds));
      break;
    case 'idea': {
      if (data.type !== 'idea' || !(IDEA_STATUS_LIST as readonly string[]).includes(data.status) || !content.trim()) { problems.push(`${id}: invalid idea (type idea, status ${IDEA_STATUS_LIST.join(', ')}, non-empty body).`); break; }
      if (data.idea_kind !== undefined && !(IDEA_KIND_LIST as readonly string[]).includes(data.idea_kind)) { problems.push(`${id}: idea_kind must be one of ${IDEA_KIND_LIST.join(', ')}.`); break; }
      const allowed = ideaStatusesFor(data.idea_kind);
      if (!allowed.includes(data.status)) problems.push(`${id}: a ${data.idea_kind ?? DEFAULT_IDEA_KIND} idea has status ${allowed.join(', ')}, not ${data.status}${data.status === 'resolved' ? ' (a search round that tries it does not use it up; run `research-maintenance migrate`)' : ''}.`);
      const section = WARNING_SECTION[data.status];
      if (section && !hasSectionContent(content, section)) problems.push(`${id}: a ${data.status} idea needs ## ${section}: why, so similar results are warned off it.`);
      if (data.tried_in !== undefined && !(Array.isArray(data.tried_in) && data.tried_in.every((item: unknown) => item && typeof item === 'object' && typeof (item as Record<string, unknown>).target === 'string'))) problems.push(`${id}: tried_in must be a list of {target, round, outcome} records${data.tried_in && typeof data.tried_in === 'object' && !Array.isArray(data.tried_in) ? ' (older versions wrote one record; run `research-maintenance migrate`)' : ''}.`);
      break;
    }
    case 'plan':
      problems.push(...planProblems(id, data, content, options.planEvidence));
      break;
  }
  return problems;
}

/** Problems with a plan; `words` name the evidence its target takes (the domain's by default). */
export function planProblems(id: string, data: Record<string, any>, content: string, words: EvidenceWords = WORDS): string[] {
  const base = basePlanProblems(id, data, content, words);
  return data.type === 'plan' && (PLAN_STATUS_LIST as readonly string[]).includes(data.status) ? [...base, ...protocols().flatMap((protocol) => protocol.planProblems?.(id, data, content) ?? [])] : base;
}

function basePlanProblems(id: string, data: Record<string, any>, content: string, words: EvidenceWords): string[] {
  if (data.type === LEGACY.planType) return [`${id}: ${LEGACY.planType} is a legacy type; run \`research-maintenance migrate\` to turn it into a plan with status succeeded.`];
  if (data.type !== 'plan') return [`${id}: plan folder files must have type plan.`];
  if (!(PLAN_STATUS_LIST as readonly string[]).includes(data.status) || typeof data.target_asset !== 'string') {
    return [`${id}: invalid ${words.evidence} plan (needs status ${PLAN_STATUS_LIST.join('|')} and target_asset).`];
  }
  if (data.status === 'succeeded') return hasSectionContent(content, 'Outcome') ? [] : [`${id}: a succeeded plan needs ## Outcome naming where the ${words.evidence} lives.`];
  if (data.status === 'abandoned' || data.status === 'superseded') return [];
  if (!hasSection(content, 'Goal') || !hasSection(content, 'Plan') || !hasSection(content, 'Verification') || !CHECKLIST_STEP.test(content)) {
    return [`${id}: invalid ${words.evidence} plan (needs Goal, Plan checklist, Verification).`];
  }
  if (data.status === 'failed' && !hasSectionContent(content, 'Failure')) return [`${id}: failed plan needs an obstruction under ## Failure.`];
  return [];
}

function sourceProblems(id: string, source: any, paperIds: Set<string> | undefined): string[] {
  if (source === undefined || source === null) return [];
  const kind = sourceKind(source);
  if (!kind) return [`${id}: source.kind must be one of ${SOURCE_KIND_LIST.join(', ')}.`];
  if (CITED_SOURCE_KINDS.has(kind) && paperIds && (!paperIds.has(source.paper_id) || !source.location)) return [`${id}: ${kind} source needs an indexed paper_id and precise location.`];
  return [];
}

/** The source kind with legacy names mapped (`self_proved` → `original`), or undefined when unknown. */
export function sourceKind(source: unknown): SourceKind | undefined {
  const raw = (source as { kind?: unknown } | null | undefined)?.kind;
  if (typeof raw !== 'string') return undefined;
  const kind = LEGACY_SOURCE_KINDS[raw] ?? raw;
  return (SOURCE_KIND_LIST as readonly string[]).includes(kind) ? kind as SourceKind : undefined;
}

/** True when the node is established by citing a paper or textbook rather than proved in this project. */
export function isCited(source: unknown): boolean {
  const kind = sourceKind(source);
  return kind !== undefined && CITED_SOURCE_KINDS.has(kind);
}

/** First-duplicate report for filename IDs, which are global across every research folder. */
export function duplicateIds(files: string[]): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const file of files) {
    const id = file.slice(file.lastIndexOf('/') + 1).replace(/\.md$/, '');
    const earlier = seen.get(id);
    if (earlier) problems.push(`${file}: node ID ${id} is already used by ${earlier}; IDs are global across research folders.`);
    else seen.set(id, file);
  }
  return problems;
}
