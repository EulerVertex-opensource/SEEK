import * as path from 'path';
import type matter from 'gray-matter';
import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { WORDS, capitalized, orList, withArticle } from '../protocol/vocabulary';
import { AUXILIARY_TYPES, DEFAULT_IDEA_KIND, INACTIVE_STATUSES, IdeaKind, PROMOTED_IDEA_KIND, REUSABLE_IDEA_KINDS, WARNING_SECTION, ideaKindName, ideaKindsWith, ideaStatusesFor, toIdeaKind } from '../protocol/families';
import { ideaUsage, promotionCandidates, usageLine } from '../protocol/ideaUsage';
import { appendToSection } from '../protocol/sections';
import { LIBRARY_PREFIX, findNodeFile, isLibraryId, locateNodeFile } from '../store/registry';
import type { Controller } from './Controller';

/** A save of an idea identical to one saved this recently is taken as a retry of that save. */
const IDEA_RETRY_WINDOW_MS = 10 * 60 * 1000;

/**
 * Ideas: possible approaches, questions, and observations, and their outcomes.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Ideas {

  // ---------- ideas ----------

  async saveIdea(this: Controller, title: string, body: string, relatedAssets: string[], origin: 'researcher' | 'agent' = 'agent', tags: string[] = [], ideaKind: IdeaKind = DEFAULT_IDEA_KIND, extra: Record<string, string> = {}): Promise<string> {
    if (!body.trim()) throw new Error('Idea text is required.');
    const assetIds = new Set((await this.files.listFiles(this.paths.assets)).map((file) => path.posix.basename(file, '.md')));
    for (const asset of relatedAssets) if (!assetIds.has(asset)) throw new Error(`Unknown related asset: ${asset}`);
    const raw = stringifyMarkdown(`\n${body.trim()}\n`, { type: 'idea', title: title.trim() || 'Untitled idea', status: 'draft', idea_kind: ideaKind, origin, related_assets: relatedAssets, tags, ...extra });
    // A retried call (a client timeout, a transport resend) must not save the idea twice: the same idea saved moments ago is that save.
    const since = new Date(Date.parse(this.now()) - IDEA_RETRY_WINDOW_MS).toISOString();
    for (const event of (await this.recentEvents(50, (item) => item.type === 'idea_saved' && String(item.at ?? '') >= since)).reverse()) {
      const earlier = `${this.paths.ideas}/${String(event.ideaId)}.md`;
      if (await this.files.readFile(earlier).catch(() => '') === raw) { await this.event('idea_repeated', { ideaId: event.ideaId }); return String(event.ideaId); }
    }
    const ideaId = `idea_${this.id().replace(/-/g, '').slice(0, 12)}`;
    await this.files.writeFile(`${this.paths.ideas}/${ideaId}.md`, raw);
    await this.event('idea_saved', { ideaId, relatedAssets, origin });
    return ideaId;
  }

  /**
   * Write a pending plan from an idea. The plan lists the idea in `inspired_by`; the idea itself is
   * not changed, so it stays open for other results (where it was used is derived from the plans).
   */
  async convertIdea(this: Controller, ideaId: string, assetId: string, goal: string, steps: string, verification: string): Promise<string> {
    const ideaRaw = await this.files.readFile(`${this.paths.ideas}/${ideaId}.md`);
    const idea = parseMarkdown(ideaRaw).data;
    if (idea.type !== 'idea') throw new Error('Source must be an idea.');
    if (idea.status === 'refuted') throw new Error(`${ideaId} was refuted (see its ## Refutation); a plan cannot rest on it.`);
    if (!(await this.files.exists(`${this.paths.assets}/${assetId}.md`))) throw new Error(`Unknown asset: ${assetId}`);
    const checklist = steps.split(/\r?\n/).map((step) => step.trim()).filter(Boolean).map((step, index) => `${index + 1}. [ ] ${step.replace(/^\d+\.\s*(?:\[[ xX]\])?\s*/, '')}`).join('\n');
    if (!goal.trim() || !checklist || !verification.trim()) throw new Error('Goal, steps, and verification are required.');
    const planId = `plan_${this.id().replace(/-/g, '').slice(0, 12)}`;
    const failed = await this.failedPlans(assetId);
    const difference = failed.length ? `\n## Difference from failed plans\n\n${failed.map((id) => `- ${id}: new approach from idea ${ideaId}`).join('\n')}\n` : '';
    const raw = stringifyMarkdown(`\n## Goal\n\nTarget: [asset](../assets/${assetId}.md)\n\n${goal.trim()}\n\n## Plan\n\n${checklist}\n\n## Verification\n\n${verification.trim()}\n${difference}`, { type: 'plan', title: goal.trim().slice(0, 80), status: 'pending', target_asset: assetId, inspired_by: [ideaId], tags: [] });
    await this.files.writeFile(`${this.paths.plans}/${planId}.md`, raw);
    if (this.state?.parked[assetId]) { await this.clearPark(assetId, `new plan ${planId} from idea ${ideaId}`); await this.save(); }
    await this.event('idea_converted', { ideaId, planId, assetId });
    return planId;
  }

  /**
   * Mark an idea resolved by a decision or an asset; the idea itself is kept. A plan never resolves
   * a reusable idea (it uses it, and other results may too); the promoted kind is resolved only by
   * the result it became; a kind the domain gives no `resolved` status is never resolved. (In
   * SEEK-MATH: approaches and observations are reusable, observations are promoted, and a test case
   * records per result where it was tried.)
   */
  async resolveIdea(this: Controller, ideaId: string, resolvedBy: string, note?: string): Promise<void> {
    const file = `${this.paths.ideas}/${ideaId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    if (parsed.data.type !== 'idea') throw new Error(`${ideaId} is not an idea.`);
    if (parsed.data.status === 'resolved' && parsed.data.resolved_by === resolvedBy) return;
    const kind = toIdeaKind(parsed.data.idea_kind);
    const statuses = ideaStatusesFor(kind);
    if (!statuses.includes('resolved')) throw new Error(`${ideaId} is ${withArticle(ideaKindName(kind))}, which is never resolved: it stays open for the other results it relates to. Archive it to drop it.`);
    if (REUSABLE_IDEA_KINDS.has(kind) && await this.files.exists(`${this.paths.plans}/${resolvedBy}.md`)) {
      const settle = kind === PROMOTED_IDEA_KIND ? `To settle it, promote it to a ${AUXILIARY_TYPES[0]} (idea promote)${statuses.includes('refuted') ? ' or refute it (idea refute)' : ''}.`
        : statuses.includes('obstructed') ? 'If it cannot work in general, mark it obstructed (idea obstruct).' : 'Archive it when it no longer matters.';
      throw new Error(`A plan uses the ${ideaKindName(kind)} ${ideaId} without using it up: list it in the plan's inspired_by, and it stays open for other results. ${settle}`);
    }
    if (kind === PROMOTED_IDEA_KIND && !(await findNodeFile(this.files, this.paths, 'asset', resolvedBy))) throw new Error(`${capitalized(withArticle(ideaKindName(kind)))} is resolved only by the ${AUXILIARY_TYPES[0]} it became: use idea promote${statuses.includes('refuted') ? ', or idea refute when it is false' : ''}.`);
    parsed.data.status = 'resolved';
    parsed.data.resolved_by = resolvedBy;
    const content = note ? `${parsed.content.trimEnd()}\n\n## Resolution\n\n${note}\n` : parsed.content;
    await this.files.writeFile(file, stringifyMarkdown(content, parsed.data));
    await this.event('idea_resolved', { ideaId, resolvedBy });
  }

  /**
   * Turn an open observation (or the recurring step of an approach) into a draft lemma, so proofs
   * rely on it through depends_on rather than on an unproved idea. `into` names the results that
   * should depend on it; an approved one is refused, since a new dependency re-opens its approval,
   * which is the researcher's call. The loop proves the lemma like any other draft result.
   */
  async promoteIdea(this: Controller, ideaId: string, options: { id: string; statement: string; title?: string; type?: string; into?: string[]; usesDefinitions?: string[] }): Promise<{ assetId: string; into: string[] }> {
    const file = `${this.paths.ideas}/${ideaId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    if (parsed.data.type !== 'idea') throw new Error(`${ideaId} is not an idea.`);
    const kind = toIdeaKind(parsed.data.idea_kind);
    if (!REUSABLE_IDEA_KINDS.has(kind)) throw new Error(`Only ${orList([...REUSABLE_IDEA_KINDS].reverse().map((item) => withArticle(ideaKindName(item))))} is promoted to a ${AUXILIARY_TYPES[0]}; ${ideaId} is a ${kind}.`);
    if (parsed.data.status !== 'draft') throw new Error(`${ideaId} is ${parsed.data.status}; only an open idea is promoted.`);
    const type = options.type ?? AUXILIARY_TYPES[0];
    if (!(AUXILIARY_TYPES as readonly string[]).includes(type)) throw new Error(`--type is ${AUXILIARY_TYPES.join(' or ')}.`);
    const id = options.id.trim();
    if (!/^[a-z][a-z0-9_]*$/.test(id) || isLibraryId(id)) throw new Error(`Invalid asset ID ${id}: use lowercase letters, digits, and underscores, without the ${LIBRARY_PREFIX} prefix.`);
    if (await findNodeFile(this.files, this.paths, 'asset', id) || await findNodeFile(this.files, this.paths, 'definition', id)) throw new Error(`Node ID already exists: ${id}`);
    const statement = options.statement.trim();
    if (!statement) throw new Error(`--statement is required: state precisely what the ${AUXILIARY_TYPES[0]} claims, with its hypotheses.`);
    const into = [...new Set(options.into ?? [])];
    const targets: Array<{ file: string; parsed: matter.GrayMatterFile<string> }> = [];
    for (const target of into) {
      const targetFile = await findNodeFile(this.files, this.paths, 'asset', target);
      if (!targetFile || locateNodeFile(targetFile, this.paths)?.origin === 'library') throw new Error(`Unknown project asset: ${target}`);
      const data = parseMarkdown(await this.files.readFile(targetFile));
      if (data.data.status === 'approved') throw new Error(`${target} is approved: making it depend on ${id} re-opens its approval, which is the researcher's call. Promote without --into ${target}, then ask the researcher to add the dependency.`);
      if (INACTIVE_STATUSES.has(String(data.data.status))) throw new Error(`${target} is ${String(data.data.status)}; it takes no new dependency.`);
      targets.push({ file: targetFile, parsed: data });
    }
    const uses = [...new Set(options.usesDefinitions ?? [])];
    for (const definition of uses) if (!(await findNodeFile(this.files, this.paths, 'definition', definition))) throw new Error(`Unknown definition: ${definition}`);
    const title = options.title?.trim() || String(parsed.data.title ?? id);
    await this.writeOwned(`${this.paths.assets}/${id}.md`, stringifyMarkdown(`\n## Statement\n\n${statement}\n`, { type, title, status: 'draft', source: { kind: 'original' }, depends_on: [], uses_definitions: uses, tags: [] }));
    for (const target of targets) {
      const deps = Array.isArray(target.parsed.data.depends_on) ? target.parsed.data.depends_on.map(String) : [];
      if (deps.includes(id)) continue;
      target.parsed.data.depends_on = [...deps, id];
      await this.writeOwned(target.file, stringifyMarkdown(target.parsed.content, target.parsed.data));
    }
    await this.resolveIdea(ideaId, id, `Promoted to the ${type} ${id}${into.length ? `, a dependency of ${into.join(', ')}` : ''}.`);
    await this.event('idea_promoted', { ideaId, assetId: id, into });
    return { assetId: id, into };
  }

  /**
   * Settle an idea as a warning: found false (`refuted`) or shown not to work in general
   * (`obstructed`; a failure on one result is a failed plan, not this), for the kinds the domain
   * allows that status (SEEK-MATH: an observation is refuted, an approach obstructed). The reason
   * is kept, and similar results see it so they do not try the same thing.
   */
  async markIdea(this: Controller, ideaId: string, status: 'refuted' | 'obstructed', reason: string): Promise<void> {
    const file = `${this.paths.ideas}/${ideaId}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    if (parsed.data.type !== 'idea') throw new Error(`${ideaId} is not an idea.`);
    const kind = toIdeaKind(parsed.data.idea_kind);
    const allowed = ideaKindsWith(status);
    if (!allowed.includes(kind)) throw new Error(`Only ${orList(allowed.map((item) => withArticle(ideaKindName(item))))} is ${status}; ${ideaId} is a ${kind}.`);
    if (parsed.data.status !== 'draft') throw new Error(`${ideaId} is ${parsed.data.status}; only an open idea is ${status}.`);
    if (!reason.trim()) throw new Error(`--reason is required: ${status === 'refuted' ? `the ${WORDS.refutation} or the argument that it is false` : `why the ${ideaKindName(kind)} cannot work in general`}.`);
    parsed.data.status = status;
    await this.files.writeFile(file, stringifyMarkdown(appendToSection(parsed.content, WARNING_SECTION[status], reason.trim()), parsed.data));
    await this.event(`idea_${status}`, { ideaId });
  }

  /** Where each idea was used and which open observations should become results; derived from the plans. */
  async ideaUsageReport(this: Controller): Promise<string> {
    const plans = (await this.plans()).map((plan) => ({ id: plan.id, target_asset: typeof plan.data.target_asset === 'string' ? plan.data.target_asset : undefined, status: String(plan.data.status ?? 'pending'), inspired_by: Array.isArray(plan.data.inspired_by) ? plan.data.inspired_by.map(String) : [] }));
    const ideas = [...(await this.collect(this.paths.ideas)).values()].map((idea) => ({ id: idea.id, title: String(idea.data.title ?? idea.id), status: String(idea.data.status ?? 'draft'), idea_kind: toIdeaKind(idea.data.idea_kind) }));
    const usage = ideaUsage(plans);
    const lines = ideas.filter((idea) => usage.has(idea.id)).map((idea) => `- ${idea.id} (${idea.idea_kind}, ${idea.status}): ${usageLine(usage.get(idea.id))}`);
    const promote = promotionCandidates(ideas, usage).map((item) => `- ${item.id} (${item.title}): used for ${item.targets.join(', ')}. Promote it: idea promote ${item.id} --id <${AUXILIARY_TYPES[0]}_id> --statement "..." ${item.targets.map((target) => `--into ${target}`).join(' ')}`);
    return [`### Ideas used by plans`, lines.length ? lines.join('\n') : 'None yet.', ...(promote.length ? ['', `### ${capitalized(ideaKindName(PROMOTED_IDEA_KIND))}s to promote to ${AUXILIARY_TYPES[0]}s`, promote.join('\n')] : [])].join('\n');
  }

  /** Question ideas left by an unanswered question, resolved once the researcher answers it. */
  async resolveQuestionIdeas(this: Controller, questionId: string, lateAnswer?: string, decisionId?: string): Promise<void> {
    for (const file of await this.files.listFiles(this.paths.ideas)) {
      let data: Record<string, any>;
      try { data = parseMarkdown(await this.files.readFile(file)).data; } catch { continue; }
      if (data.question_id !== questionId || data.status !== 'draft') continue;
      const id = path.posix.basename(file, '.md');
      const by = decisionId ?? await this.writeDecision('answer', Array.isArray(data.related_assets) && data.related_assets[0] ? String(data.related_assets[0]) : 'project', `${String(data.title ?? '')}\n\n${lateAnswer ?? ''}`);
      await this.resolveIdea(id, by, lateAnswer ? `Answered by the researcher: ${lateAnswer}` : undefined);
    }
  }
}
