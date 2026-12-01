import type { EvidenceWords } from '../../protocol/domain';
import { LoopStage } from '../state';
import { stageSpec } from '../stages';
import { projectSection, requiredAssetIds, requiredResults } from '../../protocol/project';
import { hasSection, sectionContent, statementPart, stripManagedBlocks } from '../../protocol/sections';
import { searchFields, searchScore, searchSummary, searchWords } from '../../store/registry';
import { AUXILIARY_TYPES, PROMOTED_IDEA_KIND, PROMOTION_TARGETS, REFUTING_TYPE, REUSABLE_IDEA_KINDS, WARNING_IDEA_STATUSES, WARNING_SECTION, ideaKindName, ideaKindsWith, toIdeaKind } from '../../protocol/families';
import { ideaUsage, usageLine } from '../../protocol/ideaUsage';
import { WORDS, capitalized, orList, withArticle } from '../../protocol/vocabulary';

/**
 * Deterministic context packs for the research loop. For each stage the loop
 * decides which nodes, and which sections of them, the agent needs; the agent
 * reads the rendered pack instead of browsing research folders. Pure; shared by
 * the core, the CLI, and tests. Must not import vscode.
 */

export interface ContextNode {
  id: string; file: string; raw: string; data: Record<string, any>; body: string;
  /** Set on library nodes: known results the loop approves once and never proves. */
  origin?: 'library'; collection?: string;
}

/** What of a node to show: everything, the statement (body before ## Proof), the title and first paragraph, or named sections. */
export type ContextView = 'all' | 'statement' | 'summary' | string[];
export type ContextKind = 'project' | 'asset' | 'definition' | 'plan' | 'idea' | 'check' | 'candidate' | 'index' | 'papers' | 'text';
export type ContextWorker = 'light' | 'deep';

export interface ContextItem {
  kind: ContextKind;
  id: string;
  file?: string;
  view: ContextView;
  /** 0 is always kept; higher numbers are dropped first when the pack exceeds its budget. */
  priority: number;
  reason: string;
  /** For kind `text`: content the loop compiled (the search board), rendered as is. */
  text?: string;
}

export interface ContextManifest {
  stage: LoopStage;
  assetId?: string;
  planId?: string;
  budget: number;
  worker?: ContextWorker;
  items: ContextItem[];
  /** What this stage deliberately leaves out, stated so the agent does not go looking for it. */
  excluded: string[];
  notes: string[];
}

export interface ContextSources {
  project: string;
  projectFile: string;
  paperIndex: string;
  paperIndexFile: string;
  assets: Map<string, ContextNode>;
  definitions: Map<string, ContextNode>;
  plans: Map<string, ContextNode>;
  ideas: Map<string, ContextNode>;
  checks: Map<string, ContextNode>;
  /** Object-search candidates; absent in callers that predate the search. */
  candidates?: Map<string, ContextNode>;
  /** The project's proof style (research/style.md), which a proof the loop writes follows; absent when none is recorded. */
  style?: string;
  /** Earlier stage reports, oldest first; the pack keeps those for the current asset. */
  reports: Array<{ stage?: string; outcome?: string; summary?: string; assetId?: string; at?: string }>;
}

/**
 * What a stage's pack is compiled for. The kernel's fields are here; a workflow adds what its
 * stages' packs need by augmenting this interface (the search round, say).
 */
export interface ContextFocus {
  stage: LoopStage;
  assetId?: string;
  planId?: string;
  /** The idea the stage works on. */
  ideaId?: string;
  missing?: string[];
  incomplete?: string[];
  researcherInput?: string;
  changesRequested?: string;
  direction?: string;
  /** The direction is the agent's own, given in autonomous mode with `budget allocate`. */
  ownDirection?: boolean;
}

export interface RenderedContext { text: string; tokens: number; included: ContextItem[]; omitted: ContextItem[]; files: string[] }

/** Rough token estimate; good enough to budget packs, not a tokenizer. */
export function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }

const strip = (text: string) => stripManagedBlocks(text).replace(/\n{3,}/g, '\n\n').trim();
/** The strings of a frontmatter list; anything else is no list. */
export const asList = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Required results plus their transitive dependencies in dependency order; missing IDs are reported, not thrown. */
export function assetClosure(required: string[], assets: Map<string, { data: Record<string, any> }>): { order: string[]; missing: string[]; cycle?: string } {
  const order: string[] = []; const missing: string[] = []; const visiting = new Set<string>(); const visited = new Set<string>(); let cycle: string | undefined;
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) { cycle = id; return; }
    const asset = assets.get(id);
    if (!asset) { if (!missing.includes(id)) missing.push(id); return; }
    visiting.add(id);
    for (const dep of asList(asset.data.depends_on)) visit(dep);
    visiting.delete(id); visited.add(id); order.push(id);
  };
  required.forEach(visit);
  return { order, missing, cycle };
}

/** Definitions the given assets use, plus the definitions those depend on. */
export function definitionClosure(order: string[], assets: Map<string, { data: Record<string, any> }>, definitions: Map<string, { data: Record<string, any> }>): string[] {
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const dep of asList(definitions.get(id)?.data.depends_on)) visit(dep);
  };
  for (const id of order) for (const definition of asList(assets.get(id)?.data.uses_definitions)) visit(definition);
  return [...seen];
}

/** What a stage's pack declaration (StageSpec.pack) builds its pack with. */
export interface ContextPlanner {
  focus: ContextFocus;
  sources: ContextSources;
  /** The stage's target, `focus.assetId`. */
  target?: string;
  items: ContextItem[];
  excluded: string[];
  notes: string[];
  add(kind: ContextKind, id: string, file: string | undefined, view: ContextView, priority: number, reason: string): void;
  asset(id: string, view: ContextView, priority: number, reason: string): void;
  definition(id: string, priority: number, reason: string): void;
  /** A result's direct dependencies. */
  deps(id: string): string[];
  /** The definitions the results use, directly or through another definition, at their priorities. */
  definitionsOf(ids: string[], direct: number, indirect: number): void;
  /** A text the loop compiled (a guide, the project's style), once. */
  text(id: string, priority: number, reason: string, text: string): void;
}

/** The stage contract: which nodes and sections each stage reads, and what it must not read (StageSpec.pack). */
export function planContext(focus: ContextFocus, sources: ContextSources, budget = stageSpec(focus.stage)?.context?.budget ?? 8000): ContextManifest {
  const items: ContextItem[] = [];
  const excluded: string[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const add = (kind: ContextKind, id: string, file: string | undefined, view: ContextView, priority: number, reason: string) => {
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ kind, id, file, view, priority, reason });
  };
  const asset = (id: string, view: ContextView, priority: number, reason: string) => { const node = sources.assets.get(id); if (node) add('asset', id, node.file, view, priority, reason); };
  const definition = (id: string, priority: number, reason: string) => { const node = sources.definitions.get(id); if (node) add('definition', id, node.file, 'all', priority, reason); };
  const deps = (id: string) => asList(sources.assets.get(id)?.data.depends_on);
  const definitionsOf = (ids: string[], direct: number, indirect: number) => {
    const directIds = new Set(ids.flatMap((id) => asList(sources.assets.get(id)?.data.uses_definitions)));
    for (const id of definitionClosure(ids, sources.assets, sources.definitions)) definition(id, directIds.has(id) ? direct : indirect, directIds.has(id) ? 'used definition' : 'definition a used definition depends on');
  };
  const text = (id: string, priority: number, reason: string, content: string) => { seen.add(`text:${id}`); items.push({ kind: 'text', id, view: 'all', priority, reason, text: content }); };
  const target = focus.assetId;
  const spec = stageSpec(focus.stage);
  if (focus.researcherInput) notes.push(`Researcher input: ${focus.researcherInput}`);
  if (focus.changesRequested) notes.push(`The researcher requested changes: ${focus.changesRequested}`);
  if (spec?.packNotes) notes.push(...spec.packNotes(focus));
  if (focus.direction) notes.push(`${focus.ownDirection ? 'Your own latest direction (autonomous mode), which this plan must follow' : 'Latest researcher direction'}: ${focus.direction}`);
  spec?.pack?.({ focus, sources, target, items, excluded, notes, add, asset, definition, deps, definitionsOf, text });
  return { stage: focus.stage, assetId: target, planId: focus.planId, budget, worker: spec?.context?.worker, items, excluded, notes };
}

export interface LibraryAnalogue { id: string; collection?: string; status: string; title: string; summary: string; score: number }

/** At most this many analogues, and at most this many from one collection, so one source does not crowd out the rest. */
export const ANALOGUE_LIMIT = 10;
const ANALOGUE_PER_COLLECTION = 3;

/**
 * Library results that resemble the target but that it does not depend on:
 * the same kind of theorem proved in another setting, whose argument a plan
 * may adapt. Ranked by the words of the target's title, tags, and the titles
 * of its definitions, plus the definitions both use (or that the target's
 * definitions were derived from).
 */
/** What a result is about, for finding similar ones: its own words (title, tags), its definitions' words, and its definitions with what they derive from. */
function targetTerms(target: ContextNode, sources: ContextSources): { own: Set<string>; terms: string[]; shared: Set<string> } {
  const definitionIds = asList(target.data.uses_definitions);
  const definitionTitles = definitionIds.map((id) => String(sources.definitions.get(id)?.data.title ?? id.replace(/_/g, ' ')).replace(/^Definition\s*\((.*)\)\s*$/i, '$1'));
  // The target's own title and tags say what it is; its definitions only say where it lives, so they count half.
  const own = new Set(searchWords([String(target.data.title ?? ''), ...asList(target.data.tags)].join(' ')));
  const terms = [...new Set([...own, ...searchWords(definitionTitles.join(' '))])];
  const shared = new Set(definitionIds.flatMap((id) => { const from = sources.definitions.get(id)?.data.derived_from; return typeof from === 'string' ? [id, from] : [id]; }));
  return { own, terms, shared };
}

export function libraryAnalogues(targetId: string, sources: ContextSources, limit = ANALOGUE_LIMIT): LibraryAnalogue[] {
  const target = sources.assets.get(targetId);
  if (!target) return [];
  const { own, terms, shared } = targetTerms(target, sources);
  const skip = new Set([targetId, ...asList(target.data.depends_on)]);
  const library = [...sources.assets.values()].filter((node) => node.origin === 'library');
  // Inverse document frequency over the library: a word every result shares ranks nothing.
  const frequency = new Map<string, number>();
  for (const node of library) {
    const fields = searchFields(node);
    for (const term of new Set([...fields.title, ...fields.tags, ...fields.statement])) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  const weight = (term: string) => (own.has(term) ? 2 : 1) * Math.log((library.length + 1) / ((frequency.get(term) ?? 0) + 1));
  const ranked = library
    .filter((node) => !skip.has(node.id))
    .map((node) => ({ node, score: searchScore(node, terms, weight) + 3 * asList(node.data.uses_definitions).filter((id) => shared.has(id)).length }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  const perCollection = new Map<string, number>();
  const picked: LibraryAnalogue[] = [];
  for (const { node, score } of ranked) {
    if (picked.length >= limit) break;
    const collection = node.collection ?? '';
    if ((perCollection.get(collection) ?? 0) >= ANALOGUE_PER_COLLECTION) continue;
    perCollection.set(collection, (perCollection.get(collection) ?? 0) + 1);
    picked.push({ id: node.id, collection: node.collection, status: String(node.data.status ?? '-'), title: String(node.data.title ?? node.id).replace(/\s+/g, ' '), summary: searchSummary(statementOf(node.body)), score });
  }
  return picked;
}

/** At most this many open ideas from similar results, and this many dead ends, in a plan pack. */
export const IDEA_SUGGESTION_LIMIT = 3;
export const DEAD_END_LIMIT = 4;
/** Minimum match for a project result to count as similar, and for an idea's own words to match the target. */
const SIMILAR_RESULT_MIN = 4;
const SIMILAR_IDEA_MIN = 4;
/** A plan that used the idea established a similar result: the strongest reason to try it again. */
const ESTABLISHED_SIMILAR_BONUS = 5;

export interface IdeaSuggestion { id: string; score: number; reason: string; warning: boolean }
/** Words most result titles share ("Main theorem", "Key lemma"); the project is too small for word frequencies to discount them. */
const GENERIC_RESULT_WORDS = new Set(searchWords(`main key ${WORDS.resultNouns.join(' ')} result claim statement definition every all any some exist exists there holds true`));

/**
 * Ideas recorded elsewhere that may serve this result, found without any link to it: ideas worded
 * like it, ideas about similar project results, and ideas that inspired the plans that proved them.
 * Open approaches and observations are offered for reuse; refuted and obstructed ones as dead
 * ends. Ideas already linked to the target (related_assets) are left to the caller.
 */
export function similarIdeas(targetId: string, sources: ContextSources): IdeaSuggestion[] {
  const target = sources.assets.get(targetId);
  if (!target) return [];
  const found = targetTerms(target, sources);
  const own = new Set([...found.own].filter((term) => !GENERIC_RESULT_WORDS.has(term)));
  const terms = found.terms.filter((term) => !GENERIC_RESULT_WORDS.has(term));
  const shared = found.shared;
  if (!terms.length && !shared.size) return [];
  const weight = (term: string) => (own.has(term) ? 2 : 1);
  const best = new Map<string, IdeaSuggestion>();
  const offer = (id: string, score: number, reason: string) => {
    const idea = sources.ideas.get(id);
    if (!idea || asList(idea.data.related_assets).includes(targetId)) return;
    const status = String(idea.data.status ?? 'draft');
    const warning = WARNING_IDEA_STATUSES.has(status);
    if (!warning && !(status === 'draft' && REUSABLE_IDEA_KINDS.has(toIdeaKind(idea.data.idea_kind)))) return;
    const previous = best.get(id);
    if (!previous || previous.score < score) best.set(id, { id, score, reason, warning });
  };
  for (const idea of sources.ideas.values()) {
    const score = searchScore(idea, terms, weight);
    if (score >= SIMILAR_IDEA_MIN) offer(idea.id, score, 'worded like this result');
  }
  const similar = [...sources.assets.values()]
    .filter((node) => !node.origin && node.id !== targetId && node.data.type !== REFUTING_TYPE)
    .map((node) => ({ id: node.id, score: searchScore(node, terms, weight) + 3 * asList(node.data.uses_definitions).filter((id) => shared.has(id)).length + (node.data.type === target.data.type ? 1 : 0) }))
    .filter((entry) => entry.score >= SIMILAR_RESULT_MIN)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 5);
  for (const { id: assetId, score } of similar) {
    for (const idea of sources.ideas.values()) if (asList(idea.data.related_assets).includes(assetId)) offer(idea.id, score, `recorded for the similar result ${assetId}`);
    for (const plan of sources.plans.values()) {
      if (plan.data.target_asset !== assetId || plan.data.status !== 'succeeded') continue;
      for (const id of asList(plan.data.inspired_by)) offer(id, score + ESTABLISHED_SIMILAR_BONUS, `used by ${plan.id}, which ${WORDS.established} the similar result ${assetId}`);
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Plan-pack block: where linked ideas were used, ideas from similar results, dead ends, and observations to promote first. */
/** `words`: what the target's evidence is called, in its workflow's words. */
export function renderIdeaGuide(targetId: string, sources: ContextSources, words: EvidenceWords): string {
  const usage = ideaUsage([...sources.plans.values()].map((plan) => ({ id: plan.id, target_asset: typeof plan.data.target_asset === 'string' ? plan.data.target_asset : undefined, status: String(plan.data.status ?? 'pending'), inspired_by: asList(plan.data.inspired_by) })));
  const depends = new Set(asList(sources.assets.get(targetId)?.data.depends_on));
  const linked = [...sources.ideas.values()].filter((idea) => asList(idea.data.related_assets).includes(targetId));
  const suggestions = similarIdeas(targetId, sources);
  const open = suggestions.filter((item) => !item.warning).slice(0, IDEA_SUGGESTION_LIMIT);
  const deadEnds = [
    ...linked.filter((idea) => WARNING_IDEA_STATUSES.has(String(idea.data.status))).map((idea) => ({ id: idea.id, reason: 'linked to this result' })),
    ...suggestions.filter((item) => item.warning),
  ].slice(0, DEAD_END_LIMIT);
  const kind = (idea: ContextNode) => toIdeaKind(idea.data.idea_kind);
  const title = (idea: ContextNode) => String(idea.data.title ?? idea.id).replace(/\s+/g, ' ');
  const firstParagraph = (text: string) => (strip(text).split(/\n\s*\n/)[0] ?? '').replace(/\s+/g, ' ').slice(0, 300);
  const usedElsewhere = (id: string) => (usage.get(id)?.targets ?? []).filter((target) => target !== targetId);
  const lines: string[] = [];
  const usedLinked = linked.filter((idea) => String(idea.data.status) === 'draft' && usage.has(idea.id));
  if (usedLinked.length) lines.push('### Linked ideas plans already used', '', ...usedLinked.map((idea) => `- ${idea.id} (${kind(idea)}): ${title(idea)}; ${usageLine(usage.get(idea.id))}`), '');
  const became = linked.filter((idea) => String(idea.data.status) === 'resolved' && typeof idea.data.resolved_by === 'string' && sources.assets.has(String(idea.data.resolved_by)) && !depends.has(String(idea.data.resolved_by)));
  if (became.length) lines.push('### Linked ideas that became results', '', ...became.map((idea) => `- ${idea.id} became ${String(idea.data.resolved_by)}, which is not in depends_on; a plan that needs it cites it once the researcher adds the dependency (report question).`), '');
  if (open.length) {
    lines.push('### Ideas from similar results (not linked to this one)', '', `${capitalized(withArticle([...REUSABLE_IDEA_KINDS].map(ideaKindName).join(' or ')))} used for another result is not used up: reuse it when it fits, and list it in inspired_by. ${capitalized(withArticle(ideaKindName(PROMOTED_IDEA_KIND)))} is not a ${WORDS.established} fact: a step that needs it ${WORDS.establish}s it in the plan, or it is promoted to a ${AUXILIARY_TYPES[0]} first.`, '');
    for (const item of open) {
      const idea = sources.ideas.get(item.id)!;
      const used = usageLine(usage.get(item.id));
      lines.push(`- ${idea.id} (${kind(idea)}): ${title(idea)}. Why: ${item.reason}${used ? `; ${used}` : ''}. ${firstParagraph(idea.body)}`);
    }
    lines.push('');
  }
  if (deadEnds.length) {
    lines.push('### Dead ends near this result', '', `Do not assume a refuted ${orList(ideaKindsWith('refuted').map(ideaKindName))}, and do not retry an obstructed ${orList(ideaKindsWith('obstructed').map(ideaKindName))} unless the plan says how it gets past the obstruction.`, '');
    for (const item of deadEnds) {
      const idea = sources.ideas.get(item.id)!;
      const section = WARNING_SECTION[String(idea.data.status)];
      lines.push(`- ${idea.id} (${kind(idea)}, ${String(idea.data.status)}): ${title(idea)}. Why shown: ${item.reason}. ${section}: ${firstParagraph(sectionContent(idea.body, section) || idea.body)}`);
    }
    lines.push('');
  }
  const promote = [...linked, ...open.map((item) => sources.ideas.get(item.id)!)]
    .filter((idea) => kind(idea) === PROMOTED_IDEA_KIND && String(idea.data.status) === 'draft' && usedElsewhere(idea.id).length >= PROMOTION_TARGETS - 1);
  if (promote.length) lines.push(`### ${capitalized(ideaKindName(PROMOTED_IDEA_KIND))}s to promote before relying on them`, '', ...promote.map((idea) => `- ${idea.id}: plans for ${usedElsewhere(idea.id).join(', ')} already rely on it. If this plan needs it too, promote it to a ${AUXILIARY_TYPES[0]} first (idea promote ${idea.id} --id <${AUXILIARY_TYPES[0]}_id> --statement "..." --into ${targetId}), so the ${words.evidence} cites it through depends_on.`), '');
  return lines.join('\n').trim();
}

/** `form`: the evidence the analogues are read for, in the calling workflow's heading and words. */
export function renderAnalogues(analogues: LibraryAnalogue[], form: { heading: string; words: EvidenceWords }): string {
  return [
    '### Library analogues (not in depends_on)',
    '',
    `Known results that resemble the target, ranked by shared words and definitions. A draft one is not yet checked. Read its ${form.words.evidence} with \`show <id> --section ${form.heading}\` before deciding.`,
    '',
    ...analogues.map((item) => `- ${item.id} (${item.collection ?? 'library'}, ${item.status}): ${item.title} — ${item.summary}`),
  ].join('\n');
}

/** A project section, or the required results from frontmatter (or the legacy section) under that heading. */
export function projectPart(project: string, heading: string): string {
  if (heading !== 'Required Results') return projectSection(project, heading);
  return requiredResults(project).map((item) => `- ${item.id}${item.role ? `: ${item.role}` : ''}`).join('\n');
}

function frontmatterLine(data: Record<string, any>): string {
  const parts: string[] = [];
  for (const key of ['type', 'status', 'idea_kind', 'target_asset', 'refutes', 'outcome']) if (data[key] !== undefined) parts.push(`${key}: ${String(data[key])}`);
  for (const key of ['depends_on', 'uses_definitions', 'inspired_by', 'adapts']) if (asList(data[key]).length) parts.push(`${key}: [${asList(data[key]).join(', ')}]`);
  if (data.source?.kind) parts.push(`source: ${data.source.kind}${data.source.paper_id ? ` ${data.source.paper_id}` : ''}${data.source.location ? ` (${data.source.location})` : ''}`);
  return parts.join('; ');
}

/** Body before `## Proof`, without managed link blocks. */
export function statementOf(body: string): string { return strip(statementPart(body)); }

/** Named `## ` sections, in the given order; missing ones are skipped. */
export function sectionsOf(body: string, headings: string[]): string {
  return headings.map((heading) => {
    const content = heading === 'Statement' && !hasSection(body, 'Statement') ? statementOf(body) : strip(sectionContent(body, heading));
    return content ? `## ${heading}\n\n${content}` : '';
  }).filter(Boolean).join('\n\n');
}

/**
 * Project nodes, plus the library nodes they reference. The library can be
 * large, so the rest of it is only counted and found on demand by search.
 */
function nodeIndex(sources: ContextSources): string {
  const line = (node: ContextNode) => `${node.id} | ${node.data.type ?? '?'} | ${node.data.status ?? '-'} | deps=[${asList(node.data.depends_on).join(',')}] | ${String(node.data.title ?? '').replace(/\s+/g, ' ')}${node.origin === 'library' ? ` | library:${node.collection ?? ''}` : ''}`;
  const all = [...sources.assets.values(), ...sources.definitions.values()];
  const project = all.filter((node) => node.origin !== 'library');
  const referenced = new Set(project.flatMap((node) => [...asList(node.data.depends_on), ...asList(node.data.uses_definitions)]));
  const library = all.filter((node) => node.origin === 'library');
  const shown = library.filter((node) => referenced.has(node.id));
  const hidden = library.length - shown.length;
  const more = hidden ? [`(${hidden} more library result(s) not referenced yet: ${LIBRARY_SEARCH_HINT})`] : [];
  return [...project, ...shown].map(line).concat(more).join('\n');
}

export const LIBRARY_SEARCH_HINT = 'research-loop library search <words>';

function paperIndexOutline(text: string): string {
  return text.split('\n').filter((line) => /^#{1,3} /.test(line) || /https?:\/\//.test(line)).join('\n').trim();
}

function renderItem(item: ContextItem, sources: ContextSources): string {
  if (item.kind === 'text') return item.text?.trim() ?? '';
  if (item.kind === 'index') return `### Node index (id | type | status | deps | title)\n\n${nodeIndex(sources) || '(no nodes yet)'}`;
  if (item.kind === 'papers') return `### Paper index — ${item.file}\n\n${paperIndexOutline(sources.paperIndex) || '(no indexed papers)'}`;
  if (item.kind === 'project') {
    const body = item.view === 'all' ? strip(sources.project) : (item.view as string[]).map((heading) => { const content = projectPart(sources.project, heading); return content ? `## ${heading}\n\n${content}` : ''; }).filter(Boolean).join('\n\n');
    return `### Project — ${item.file}\n\n${body || '(empty)'}`;
  }
  const map = { asset: sources.assets, definition: sources.definitions, plan: sources.plans, idea: sources.ideas, check: sources.checks, candidate: sources.candidates ?? new Map<string, ContextNode>() }[item.kind];
  const node = map.get(item.id);
  if (!node) return '';
  let body: string;
  if (item.view === 'all') body = strip(node.body);
  else if (item.view === 'statement') body = statementOf(node.body);
  else if (item.view === 'summary') body = strip(node.body).split(/\n\s*\n/)[0] ?? '';
  else body = sectionsOf(node.body, item.view);
  const scope = item.view === 'all' ? '' : ` [${Array.isArray(item.view) ? item.view.join(', ') : item.view}]`;
  return `### ${item.kind} ${item.id}${scope} — ${node.file}\n${String(node.data.title ?? '')}${frontmatterLine(node.data) ? `\n(${frontmatterLine(node.data)})` : ''}\n\n${body}`.trim();
}

/**
 * Render a manifest within its budget. Items are kept in priority order;
 * whole items are dropped (never cut mid-section), priority 0 always stays.
 */
export function renderContext(manifest: ContextManifest, sources: ContextSources, showCommand: string): RenderedContext {
  const reports = sources.reports.filter((report) => report.stage && (manifest.assetId ? report.assetId === manifest.assetId : true)).slice(-4);
  const header = [
    `# Context pack: stage ${manifest.stage}${manifest.assetId ? `, asset ${manifest.assetId}` : ''}${manifest.planId ? `, plan ${manifest.planId}` : ''}`,
    '',
    `Read only this pack for this stage. Anything else: \`${showCommand} <id> [--section Heading]\`, and say why you need it. Do not browse research folders.`,
    ...(manifest.excluded.length ? ['', `Not included on purpose: ${manifest.excluded.join('; ')}.`] : []),
    ...(manifest.notes.length ? ['', ...manifest.notes] : []),
    ...(reports.length ? ['', '## Earlier reports', '', ...reports.map((report) => `- ${report.stage} → ${report.outcome}: ${String(report.summary ?? '').replace(/\s+/g, ' ').trim()}`)] : []),
  ].join('\n');
  const rendered = manifest.items.map((item, index) => ({ item, index, text: renderItem(item, sources) })).filter((entry) => entry.text);
  let used = estimateTokens(header);
  const keep = new Set<number>();
  const omitted: ContextItem[] = [];
  for (const entry of [...rendered].sort((a, b) => a.item.priority - b.item.priority || a.index - b.index)) {
    const cost = estimateTokens(entry.text) + 2;
    if (entry.item.priority === 0 || used + cost <= manifest.budget) { keep.add(entry.index); used += cost; } else omitted.push(entry.item);
  }
  const included = rendered.filter((entry) => keep.has(entry.index));
  const parts = [header, ...included.map((entry) => `---\n\n${entry.text}`)];
  if (omitted.length) parts.push(`---\n\n## Available on request (left out to stay within ~${manifest.budget} tokens)\n\n${omitted.map((item) => `- ${item.id}${Array.isArray(item.view) ? ` --section ${item.view.join(' --section ')}` : ''} (${item.reason})`).join('\n')}`);
  const text = parts.join('\n\n') + '\n';
  const files = [...new Set([sources.projectFile, ...included.map((entry) => entry.item.file).filter((file): file is string => Boolean(file))])];
  return { text, tokens: estimateTokens(text), included: included.map((entry) => entry.item), omitted, files };
}

/** One node for `show`: named sections, or the whole body. A paper transcription without sections shows only its outline. */
export function renderShow(node: ContextNode, sections: string[], kind: string): string {
  const head = `### ${kind} ${node.id} — ${node.file}${node.data.title ? `\n${String(node.data.title)}` : ''}${frontmatterLine(node.data) ? `\n(${frontmatterLine(node.data)})` : ''}`;
  if (sections.length) {
    const body = kind === 'paper' ? sections.map((heading) => anyLevelSection(node.body, heading)).filter(Boolean).join('\n\n') : sectionsOf(node.body, sections);
    return `${head}\n\n${body || `(no section ${sections.join(', ')})`}`;
  }
  if (kind === 'paper') {
    const outline = node.body.split('\n').filter((line) => /^#{1,4} /.test(line)).join('\n');
    return `${head}\n\nOutline (${estimateTokens(node.body)} tokens in full; add --section "<heading>" to read one part, or --full):\n\n${outline}`;
  }
  return `${head}\n\n${strip(node.body)}`;
}

/** A heading at any level, up to the next heading of the same or a higher level. */
function anyLevelSection(body: string, heading: string): string {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => { const match = /^(#{1,6})\s+(.*)$/.exec(line); return Boolean(match && match[2].trim().toLowerCase().includes(heading.toLowerCase())); });
  if (start < 0) return '';
  const level = /^(#+)/.exec(lines[start])![1].length;
  let end = start + 1;
  while (end < lines.length && !(/^(#{1,6})\s/.test(lines[end]) && /^(#+)/.exec(lines[end])![1].length <= level)) end++;
  return lines.slice(start, end).join('\n').trim();
}
