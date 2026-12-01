import { ASSET_TYPE_LIST, AUXILIARY_TYPES, COMMITTED_TYPES, DECLARATION_KINDS, DEFAULT_IDEA_KIND, DOUBT_IDEA_KIND, IDEA_KINDS, PROMOTED_IDEA_KIND, QUESTION_IDEA_KIND, REFUTING_TYPE, TARGET_TYPE_LIST, TENTATIVE_IDEA_KIND, TENTATIVE_TYPE, WORKFLOWS_OF_TYPE, WORKFLOW_OPTIONS } from '@seek/domain';

/**
 * The four research-object families (paper v11, §3.1): Asset, Declaration, Idea, Plan, with
 * their states. Pure: shared by the extension, the bundled CLIs, and the webview, so every list
 * below exists exactly once. The types and kinds within the families come from the active domain
 * (protocol/domain.ts). A Declaration is stored as `type: definition`; `definition_kind` tells
 * its kind (App. A). Storage folders keep main's names (NodeKind), the conceptual family names
 * are FAMILY_OF_KIND.
 */

/** Current on-disk schema; `research-maintenance migrate` upgrades older projects. */
export const SCHEMA_VERSION = 3;

export { ASSET_TYPE_LIST, AUXILIARY_TYPES, COMMITTED_TYPES, REFUTING_TYPE, TARGET_TYPE_LIST, TENTATIVE_TYPE };
export type AssetType = (typeof ASSET_TYPE_LIST)[number];
export const ASSET_TYPES: ReadonlySet<string> = new Set(ASSET_TYPE_LIST);
/** Asset types the loop works on as targets (protocol/domain.ts). */
export const TARGET_TYPES: ReadonlySet<string> = new Set(TARGET_TYPE_LIST);
/** The workflows an Asset type may go through, by name, the domain's default first (domain WORKFLOWS_OF_TYPE); none for a type the researcher reviews alone. */
export function workflowsOfType(type: unknown): readonly string[] {
  return typeof type === 'string' ? (WORKFLOWS_OF_TYPE as Readonly<Record<string, readonly string[]>>)[type] ?? [] : [];
}

/** A project's choice of workflow per Asset type (`workflows` in .research-assistant.json); a type it leaves out takes the domain's default. */
export type WorkflowChoice = Readonly<Record<string, string>>;

/**
 * The workflow an Asset type goes through, by name: the project's choice when the domain allows it,
 * else the domain's default; undefined for a type the researcher reviews alone.
 */
export function workflowOfType(type: unknown, choice?: WorkflowChoice): string | undefined {
  const allowed = workflowsOfType(type);
  const chosen = typeof type === 'string' ? choice?.[type] : undefined;
  return chosen && allowed.includes(chosen) ? chosen : allowed[0];
}

/** Problems with a project's workflow choice as written: a type the domain does not know, or a workflow the domain does not allow for it. */
export function workflowChoiceProblems(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['workflows must map Asset types to workflow names.'];
  return Object.entries(raw as Record<string, unknown>).flatMap(([type, name]) => {
    const allowed = workflowsOfType(type);
    if (!allowed.length) return [`workflows.${type}: ${type} is not an Asset type that goes through a workflow.`];
    return typeof name === 'string' && allowed.includes(name) ? [] : [`workflows.${type}: must be one of ${allowed.join(', ')}.`];
  });
}

/** What a workflow needs to know of the domain (domain WORKFLOW_OPTIONS), e.g. `workflowOption('proof', 'constructionType')`. */
export function workflowOption(workflow: string, key: string): string | undefined {
  return (WORKFLOW_OPTIONS as Readonly<Record<string, Readonly<Record<string, string>>>>)[workflow]?.[key];
}

export const NODE_TYPE_LIST = [...ASSET_TYPE_LIST, 'definition', 'idea', 'plan'] as const;

/**
 * What a definition node fixes (the domain's Declaration kinds). Each is agreed on, never
 * established, and the results that rely on one list it in `uses_definitions`, so a change makes
 * them stale. `definition` is the default kind.
 */
export const DEFINITION_KIND_LIST = DECLARATION_KINDS.map((spec) => spec.kind) as ReadonlyArray<(typeof DECLARATION_KINDS)[number]['kind']>;
export type DefinitionKind = (typeof DECLARATION_KINDS)[number]['kind'];
/** A definition node's kind; absent means `definition`. */
export function definitionKindOf(data: { definition_kind?: unknown } | undefined): DefinitionKind {
  const value = data?.definition_kind;
  return (DEFINITION_KIND_LIST as readonly unknown[]).includes(value) ? value as DefinitionKind : 'definition';
}
/** Title prefix per kind: `Definition (concept)`, `Assumption (bounded domain)`, `Convention (constants)`. */
export const DEFINITION_TITLE_PREFIX: Readonly<Record<DefinitionKind, string>> = Object.fromEntries(DECLARATION_KINDS.map((spec) => [spec.kind, spec.title])) as Record<DefinitionKind, string>;
/** What each kind fixes, in one line for the researcher. */
export const DEFINITION_KIND_HINT: Readonly<Record<DefinitionKind, string>> = Object.fromEntries(DECLARATION_KINDS.map((spec) => [spec.kind, spec.hint])) as Record<DefinitionKind, string>;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TITLE_PATTERN = new RegExp(`^(?:${DECLARATION_KINDS.map((spec) => escapeRegExp(spec.title)).join('|')}) \\((.*)\\)$`);
/** A definition node's title from its concept, and the concept back from a title of any kind. */
export const definitionTitle = (kind: DefinitionKind, concept: string) => `${DEFINITION_TITLE_PREFIX[kind]} (${concept})`;
export const definitionConcept = (title: string) => title.replace(TITLE_PATTERN, '$1');
export type NodeType = (typeof NODE_TYPE_LIST)[number];

/** Review and lifecycle status of assets and definitions. */
export const NODE_STATUS_LIST = ['draft', 'approved', 'deprecated', 'archived'] as const;
export type NodeStatus = (typeof NODE_STATUS_LIST)[number];
export const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['draft', 'approved']);
export const INACTIVE_STATUSES: ReadonlySet<string> = new Set(['deprecated', 'archived']);

/**
 * Every idea status; which ones an idea may take depends on its kind (IDEA_STATUSES_BY_KIND).
 * `resolved`: answered, or turned into an asset (see `resolved_by`). A plan that uses an idea
 * never resolves it: the plan lists it in `inspired_by`, and the idea stays usable elsewhere.
 * `refuted` (an observation found false, ## Refutation) and `obstructed` (an approach shown not to
 * work in general, ## Obstruction) are kept as warnings for similar results; `archived`: dropped.
 */
export const IDEA_STATUS_LIST = ['draft', 'resolved', 'refuted', 'obstructed', 'archived'] as const;
export type IdeaStatus = (typeof IDEA_STATUS_LIST)[number];
/** What an idea is for (the domain's Idea kinds), so context retrieval can tell a question from an approach. */
export const IDEA_KIND_LIST = IDEA_KINDS.map((spec) => spec.kind) as ReadonlyArray<(typeof IDEA_KINDS)[number]['kind']>;
export type IdeaKind = (typeof IDEA_KINDS)[number]['kind'];
/**
 * The idea kinds the loop gives a role, as the domain names them (protocol/domain.ts): the one that
 * may become an Asset of the tentative type, the default, an open question, a doubt, and the one
 * promoted to an intermediate result.
 */
export { TENTATIVE_IDEA_KIND, DEFAULT_IDEA_KIND, QUESTION_IDEA_KIND, DOUBT_IDEA_KIND, PROMOTED_IDEA_KIND };

/** Statuses per idea kind, as the domain gives them. */
export const IDEA_STATUSES_BY_KIND: Readonly<Record<IdeaKind, readonly IdeaStatus[]>> = Object.fromEntries(IDEA_KINDS.map((spec) => [spec.kind, spec.statuses as readonly IdeaStatus[]])) as Record<IdeaKind, readonly IdeaStatus[]>;
/** Kinds a plan uses without using them up: they stay open for other results. */
export const REUSABLE_IDEA_KINDS: ReadonlySet<string> = new Set(IDEA_KINDS.filter((spec) => 'reusable' in spec && spec.reusable).map((spec) => spec.kind));
/** Statuses that warn similar results off a route: shown with the reason, never hidden like `archived`. */
export const WARNING_IDEA_STATUSES: ReadonlySet<string> = new Set(['refuted', 'obstructed']);
/** The section a warning status needs. */
export const WARNING_SECTION: Readonly<Record<string, string>> = { refuted: 'Refutation', obstructed: 'Obstruction' };
/** Distinct results whose plans used one open observation before the loop suggests promoting it to a lemma. */
export const PROMOTION_TARGETS = 2;

/** An idea kind from loose input: a valid kind as given, the question kind for open-question tags, else the default kind. */
export function toIdeaKind(value: unknown, tags: readonly string[] = []): IdeaKind {
  if ((IDEA_KIND_LIST as readonly unknown[]).includes(value)) return value as IdeaKind;
  return tags.includes('open-question') ? QUESTION_IDEA_KIND : DEFAULT_IDEA_KIND;
}

/** An idea kind as words in a sentence: `test_case` → test case. */
export function ideaKindName(kind: string): string { return kind.replace(/_/g, ' '); }

/** The kinds whose ideas may take this status, e.g. those that may be `refuted`. */
export function ideaKindsWith(status: IdeaStatus): IdeaKind[] {
  return IDEA_KIND_LIST.filter((kind) => IDEA_STATUSES_BY_KIND[kind].includes(status));
}

/** The statuses an idea of this kind may take; a missing kind reads as the default kind, as everywhere else. */
export function ideaStatusesFor(kind: unknown): readonly IdeaStatus[] {
  return IDEA_STATUSES_BY_KIND[toIdeaKind(kind)];
}

/**
 * A plan is one proof attempt for one target asset; `succeeded` replaces the legacy proof_record type.
 * `superseded`: a route (a plan with route_lemmas) another route to the same result won over.
 */
export const PLAN_STATUS_LIST = ['pending', 'failed', 'succeeded', 'abandoned', 'superseded'] as const;
export type PlanStatus = (typeof PLAN_STATUS_LIST)[number];

export type ResearchStatus = NodeStatus | IdeaStatus | PlanStatus;

/**
 * Where a node's content comes from. `paper` and `textbook` are citations: the
 * loop checks the citation instead of proving. `original` was produced in this
 * project; `note` is an informal source (talk, notes, folklore) and is still
 * proved here.
 */
export const SOURCE_KIND_LIST = ['paper', 'textbook', 'original', 'note'] as const;
export type SourceKind = (typeof SOURCE_KIND_LIST)[number];
export const CITED_SOURCE_KINDS: ReadonlySet<string> = new Set(['paper', 'textbook']);
/** Schema-2 name of `original`; still read, rewritten by `research-maintenance migrate`. */
export const LEGACY_SOURCE_KINDS: Readonly<Record<string, SourceKind>> = { self_proved: 'original' };

/** Failed plans since the researcher's last direction before the loop asks for help. */
export const MAX_FAILED_PLANS = 3;

/** The folder a node type lives in. */
export type NodeKind = 'asset' | 'definition' | 'idea' | 'plan';
/** The paper's family names for the storage kinds: a `definition` node is a Declaration. */
export type Family = 'asset' | 'declaration' | 'idea' | 'plan';
export const FAMILY_OF_KIND: Readonly<Record<NodeKind, Family>> = { asset: 'asset', definition: 'declaration', idea: 'idea', plan: 'plan' };
export function nodeKindOf(type: unknown): NodeKind | undefined {
  if (typeof type !== 'string') return undefined;
  if (ASSET_TYPES.has(type)) return 'asset';
  if (type === 'definition' || type === 'idea' || type === 'plan') return type;
  return undefined;
}

export function statusesFor(type: string, ideaKind?: unknown): readonly string[] {
  if (type === 'idea') return ideaStatusesFor(ideaKind);
  if (type === 'plan') return PLAN_STATUS_LIST;
  return NODE_STATUS_LIST;
}
