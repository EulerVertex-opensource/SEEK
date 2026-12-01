import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import { LoopState } from '@seek/kernel/controller/state';
import { ApprovalRecord, isApproved } from '@seek/kernel/protocol/records';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { statementIncomplete } from '@seek/kernel/store/validation';
import { statementDigest } from '@seek/kernel/protocol/digests';
import { REFUTING_TYPE, TENTATIVE_IDEA_KIND, TENTATIVE_TYPE, COMMITTED_TYPES } from '@seek/kernel/protocol/families';
import { CONJECTURES_LISTED, RankedConjecture, describeConjectures, rankConjectures } from './conjectures';
import { requiredAssetIds } from '@seek/kernel/protocol/project';
import { sectionContent } from '@seek/kernel/protocol/sections';
import { CheckInfo } from './protocol/checks';
import { assetClosure } from '@seek/kernel/controller/derive/ResearchContext';
import { type AssetInfo, type Selection } from '@seek/kernel/controller/support';
import type { Controller } from '@seek/kernel/controller/Controller';

/**
 * Conjectures: believed statements outside the goals, made precise, searched, promoted, or demoted.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class ConjectureWork {

  // ---------- conjectures ----------

  /** The agent may make conjecture ideas precise and search conjectures on its own: in autonomous mode, or in auto mode with the researcher's rule. */
  async conjectureWorkAllowed(this: Controller): Promise<boolean> {
    const settings = await this.loopSettings();
    return settings.autonomy.enabled || (settings.autoApprove.enabled && settings.autoApprove.conjectureIdeas);
  }

  /**
   * Work on conjectures once nothing on the way to the goals is actionable. A conjecture whose
   * statement no search has checked is searched for a counterexample (never planned or proved);
   * a checked one goes to the researcher to agree on its statement; then a conjecture idea is made
   * precise. Searching and making ideas precise need the researcher's permission (or their request
   * for that idea or conjecture); asking them to agree on a statement does not.
   */
  async conjectureWork(this: Controller, input: { assets: Map<string, AssetInfo>; approvals: ApprovalRecord[]; checks: CheckInfo[]; examples: AssetInfo[]; refuteSearch: string }): Promise<Selection | undefined> {
    const state = this.require();
    const allowed = await this.conjectureWorkAllowed();
    const requests = state.conjectureRequests ?? [];
    let search: Selection | undefined;
    for (const [id, asset] of input.assets) {
      if (asset.origin || asset.data.type !== TENTATIVE_TYPE || !['draft', 'approved'].includes(asset.data.status)) continue;
      if (input.examples.some((example) => example.data.refutes === id && example.data.status === 'approved')) continue;
      const pending = input.examples.find((example) => example.data.refutes === id && example.data.status === 'draft');
      if (pending) {
        await this.enqueueApproval('counterexample', pending.id, `Candidate counterexample to the conjecture ${id}: confirm or reject.`);
        if (!state.parked[id]) state.parked[id] = { reason: 'counterexample_pending', at: this.now() };
        continue;
      }
      if (state.parked[id] || statementIncomplete(asset.body)) continue;
      if (asset.data.status === 'approved' && isApproved(input.approvals, 'asset', id, asset.raw)) continue;
      const falsified = this.isFalsified(id, asset.raw, input.checks);
      // A deeper search the researcher asked for (search request) runs even on a checked statement, like a goal's.
      const deeper = Boolean(await this.searchRequest(id));
      const requested = requests.includes(id);
      if (deeper || (!falsified && (input.refuteSearch === 'all' || requested) && (allowed || requested))) { search ??= { stage: 'search', assetId: id, mode: 'refute' }; continue; }
      await this.enqueueApproval('asset', id, falsified
        ? 'Conjecture: a counterexample search found nothing; agree on the statement so the paper may state it.'
        : 'Conjecture: agree on the statement so the paper may state it (no counterexample search has checked it).');
    }
    if (search) return search;
    const ideas = await this.conjectureIdeas();
    const next = ideas.find((idea) => requests.includes(idea.id)) ?? (allowed ? ideas[0] : undefined);
    return next ? { stage: 'conjecture', ideaId: next.id } : undefined;
  }

  /** Draft conjecture ideas not yet tried, the researcher's first. */
  async conjectureIdeas(this: Controller): Promise<AssetInfo[]> {
    const tried = new Set(this.require().conjectureTried ?? []);
    return [...(await this.collect(this.paths.ideas)).values()]
      .filter((idea) => idea.data.type === 'idea' && idea.data.status === 'draft' && idea.data.idea_kind === TENTATIVE_IDEA_KIND && !tried.has(idea.id))
      .sort((a, b) => Number(b.data.origin === 'researcher') - Number(a.data.origin === 'researcher') || a.id.localeCompare(b.id));
  }

  /** The researcher asks for a conjecture idea to be made precise, or a conjecture to be searched, whatever the settings allow. */
  async requestConjecture(this: Controller, id: string): Promise<string> {
    const state = this.require();
    const idea = await this.files.readFile(`${this.paths.ideas}/${id}.md`).catch(() => '');
    const asset = idea ? '' : await this.files.readFile(`${this.paths.assets}/${id}.md`).catch(() => '');
    const data = idea ? parseMarkdown(idea).data : asset ? parseMarkdown(asset).data : undefined;
    if (!data) throw new Error(`Unknown idea or conjecture ${id}.`);
    if (idea && (data.idea_kind !== TENTATIVE_IDEA_KIND || data.status !== 'draft')) throw new Error(`${id} is not a draft ${TENTATIVE_IDEA_KIND} idea (idea_kind: ${TENTATIVE_IDEA_KIND}).`);
    if (asset && data.type !== TENTATIVE_TYPE) throw new Error(`${id} is not a conjecture.`);
    state.conjectureRequests = [...new Set([...(state.conjectureRequests ?? []), id])];
    if (idea) state.conjectureTried = (state.conjectureTried ?? []).filter((item) => item !== id);
    await this.save();
    await this.event('conjecture_requested', { id });
    return idea
      ? `The agent makes ${id} precise once nothing on the way to the goals is actionable.`
      : `The agent searches ${id} for a counterexample once nothing on the way to the goals is actionable.`;
  }

  /** A conjecture is settled for now: take it off the researcher's requests. */
  dropConjectureRequest(this: Controller, id: string): void {
    const state = this.require();
    if (!state.conjectureRequests?.includes(id)) return;
    state.conjectureRequests = state.conjectureRequests.filter((item) => item !== id);
    if (!state.conjectureRequests.length) delete state.conjectureRequests;
  }

  /** A retyped node keeps its falsification: the check is carried over to the new statement digest when only the type or the motivation changed. */
  async carryChecks(this: Controller, id: string, before: string, after: string, change: string): Promise<void> {
    const checks = await this.checks();
    if (this.isFalsified(id, after, checks)) return;
    const digest = statementDigest(before);
    const old = checks.filter((check) => check.target === id && check.statementDigest === digest).pop();
    if (!old) return;
    const outcome = old.outcome === 'counterexample_rejected' ? 'counterexample_rejected' : 'no_counterexample_found';
    await this.writeCheck(id, outcome, `- Carried over from ${old.id}: only ${change} changed, not the mathematical statement.`, `See ${old.id} for the cases searched and the limitations of that search.`);
  }

  /**
   * Make a conjecture a goal. Only while the goals are drafted (an extension the researcher asked
   * for, or an autonomous reassessment or exploration), because project.md must list it next. The
   * status returns to draft, so an agreed statement is never taken for a proof.
   */
  async promoteConjecture(this: Controller, id: string, as: string): Promise<string> {
    const state = this.require();
    if (state.stage !== 'draft_project') throw new Error(`A conjecture becomes a goal while the goals are drafted: run ${LOOP_COMMAND} extend --goal "Take up the conjecture ${id}" (at the researcher's request), then promote it in that stage.`);
    if (!(COMMITTED_TYPES as readonly string[]).includes(as)) throw new Error(`--as must be one of ${COMMITTED_TYPES.join(', ')}.`);
    const file = `${this.paths.assets}/${id}.md`;
    const raw = await this.files.readFile(file).catch(() => '');
    if (!raw) throw new Error(`Unknown asset ${id}.`);
    const parsed = parseMarkdown(raw);
    if (parsed.data.type !== TENTATIVE_TYPE) throw new Error(`${id} is a ${String(parsed.data.type)}, not a conjecture.`);
    if (!['draft', 'approved'].includes(parsed.data.status)) throw new Error(`${id} is ${String(parsed.data.status)}; only an active conjecture becomes a goal.`);
    const examples = [...(await this.collectKind('asset')).values()].filter((asset) => asset.data.type === REFUTING_TYPE && asset.data.refutes === id && ['draft', 'approved'].includes(asset.data.status));
    if (examples.length) throw new Error(`${id} has a counterexample (${examples.map((item) => item.id).join(', ')}); it cannot become a goal.`);
    parsed.data.type = as;
    parsed.data.status = 'draft';
    delete parsed.data.serves;
    delete parsed.data.priority;
    const promoted = stringifyMarkdown(parsed.content, parsed.data);
    await this.writeOwned(file, promoted);
    await this.carryChecks(id, raw, promoted, 'the type');
    this.dropConjectureRequest(id);
    await this.save();
    await this.event('conjecture_promoted', { id, as });
    return `${id} is now a draft ${as}. List it under required_results in ${this.paths.projectMd} and say in ## Intended Contribution what it adds; then report as the stage asks.`;
  }

  /**
   * Turn a draft result that no goal needs any more (a new route got past it) into a conjecture,
   * instead of leaving it set aside: its failed plans and search records stay with it. Its pending
   * plans are abandoned and the park is lifted. Between stages only, never for the current asset.
   */
  async demoteToConjecture(this: Controller, id: string, note: string, serves: string[] = []): Promise<string> {
    const state = this.require();
    if (state.current.assetId === id && !['select', 'waiting', 'ready', 'draft_project'].includes(state.stage)) throw new Error(`${id} is the asset of the current stage ${state.stage}; finish the stage first.`);
    const file = `${this.paths.assets}/${id}.md`;
    const raw = await this.files.readFile(file).catch(() => '');
    if (!raw) throw new Error(`Unknown asset ${id}.`);
    const parsed = parseMarkdown(raw);
    if (!(COMMITTED_TYPES as readonly string[]).includes(parsed.data.type)) throw new Error(`Only a theorem, lemma, or proposition becomes a conjecture; ${id} is a ${String(parsed.data.type)}.`);
    if (parsed.data.status !== 'draft') throw new Error(`${id} is ${String(parsed.data.status)}; only a draft result becomes a conjecture.`);
    if (evidenceText(parsed.content)) throw new Error(`${id} has a proof waiting for review; review it instead.`);
    const assets = await this.collectKind('asset');
    const required = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => ''));
    const { order } = assetClosure(required, assets);
    if (order.includes(id)) throw new Error(`${id} is still on the way to the goals${required.includes(id) ? ' (it is a required result)' : ''}; change the goals first so that none depends on it.`);
    for (const target of serves) if (!assets.has(target)) throw new Error(`serves names an unknown result: ${target}.`);
    const motivation = sectionContent(parsed.content, 'Motivation');
    if (!note.trim() && !motivation) throw new Error('Say in --note why it is still believed and what it would give; it becomes the ## Motivation.');
    const content = note.trim()
      ? motivation ? parsed.content.replace(/^## Motivation[ \t]*$/m, `## Motivation\n\n${note.trim()}\n`) : `${parsed.content.trimEnd()}\n\n## Motivation\n\n${note.trim()}\n`
      : parsed.content;
    parsed.data.type = TENTATIVE_TYPE;
    if (serves.length) parsed.data.serves = serves;
    const demoted = stringifyMarkdown(content, parsed.data);
    await this.writeOwned(file, demoted);
    await this.carryChecks(id, raw, demoted, 'the type and the motivation');
    const abandoned = await this.abandonPlans(id, 'Abandoned: the result became a conjecture, since no goal needs it any more.');
    await this.clearPark(id, 'It became a conjecture: no goal needs it any more.');
    await this.save();
    await this.event('conjecture_demoted', { id, abandoned });
    return `${id} is now a conjecture${abandoned.length ? `; its pending plan(s) ${abandoned.join(', ')} were abandoned` : ''}. Its failed plans and search records stay with it.`;
  }

  /** Conjectures ranked against the goals (see rankConjectures). */
  async rankedConjectures(this: Controller): Promise<RankedConjecture[]> {
    const state = this.require();
    const { assets, proved } = await this.progress();
    const required = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => ''));
    const open = new Set<string>(assetClosure(required.filter((id) => !proved.has(id)), assets).order.filter((id) => !proved.has(id)));
    for (const id of Object.keys(state.parked)) open.add(id);
    const checks = await this.checks();
    const approvals = (await this.approvals()).records;
    const examples = [...assets.values()].filter((asset) => asset.data.type === REFUTING_TYPE && typeof asset.data.refutes === 'string');
    const raisedBy = new Set([...(await this.collect(this.paths.ideas)).values()].filter((idea) => idea.data.origin === 'researcher' && idea.data.idea_kind === TENTATIVE_IDEA_KIND && typeof idea.data.resolved_by === 'string').map((idea) => String(idea.data.resolved_by)));
    const conjectures = [...assets.values()].filter((asset) => !asset.origin && asset.data.type === TENTATIVE_TYPE).map((asset) => ({
      id: asset.id,
      status: asset.data.status === 'approved' && !isApproved(approvals, 'asset', asset.id, asset.raw) ? 'draft' : String(asset.data.status),
      serves: Array.isArray(asset.data.serves) ? asset.data.serves.map(String) : [],
      priority: asset.data.priority === 'high' || asset.data.priority === 'low' ? asset.data.priority : undefined,
      researcher: raisedBy.has(asset.id),
      falsified: this.isFalsified(asset.id, asset.raw, checks),
      refuted: examples.some((example) => example.data.refutes === asset.id && example.data.status === 'approved'),
    }));
    return rankConjectures(conjectures, { open, proved: new Set(proved.keys()) });
  }

  /** Every active conjecture, ranked; for `conjecture list`. */
  async conjectureList(this: Controller): Promise<RankedConjecture[]> { return this.rankedConjectures(); }

  /** The conjectures worth taking up next, for the researcher: at the end of the goals and at hand-back. */
  async conjectureRecommendation(this: Controller): Promise<string | undefined> {
    const ranked = (await this.rankedConjectures()).filter((item) => item.agreed || item.falsified);
    if (!ranked.length) return undefined;
    return `Conjectures worth taking up next, best first:\n${describeConjectures(ranked, CONJECTURES_LISTED)}\nRecommend them to the researcher. If they want one as a goal, run ${LOOP_COMMAND} extend --goal "Take up the conjecture <id>" and promote it there (${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition).`;
  }

  /**
   * Autonomous mode, with the researcher's permission (autonomyConjectures): the goals are proved,
   * or nothing else is left that the agent can do, so it takes up a conjecture as a goal of its
   * own, best first. An extension like a reassessment's: it never drops the researcher's goals.
   * Returns whether an exploration started.
   */
  async exploreConjecture(this: Controller, run: NonNullable<LoopState['autonomy']>, why: string): Promise<boolean> {
    const state = this.require();
    const settings = await this.loopSettings();
    if ((run.explored ?? 0) >= settings.autonomyConjectures || !(await this.isProjectApproved())) return false;
    const ranked = (await this.rankedConjectures()).filter((item) => item.agreed || item.falsified);
    if (!ranked.length) return false;
    run.explored = (run.explored ?? 0) + 1;
    const left = Math.max(0, settings.autonomyBudget - run.spent);
    const goal = [
      `Autonomous exploration ${run.explored} of ${settings.autonomyConjectures} (the researcher is away and allowed it): ${why}. Take up one conjecture as a goal of your own; the leading ones, best first:`,
      describeConjectures(ranked, CONJECTURES_LISTED),
      `Read the leading ones (show <id>) and judge which is worth the budget (${left} attempt(s) left). To take one up: ${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition, list it under required_results, and say in ## Intended Contribution what it adds. Then run: ${LOOP_COMMAND} report complete --summary "<what you took up and why>". If none is worth it now, run: ${LOOP_COMMAND} report none --summary "<why>"; the loop then hands back.`,
    ].join('\n');
    await this.markExtension(goal);
    state.researcherInput = { kind: 'autonomous_conjecture', text: goal, at: this.now() };
    state.lastError = null;
    await this.event('autonomy_exploration', { explored: run.explored, candidates: ranked.slice(0, CONJECTURES_LISTED).map((item) => item.id) });
    await this.setStage('draft_project', { assetId: undefined, planId: undefined, counterexampleId: undefined, ideaId: undefined });
    return true;
  }
}
