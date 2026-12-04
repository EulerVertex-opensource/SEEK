import { assetClosure, definitionClosure } from './derive/ResearchContext';
import { Selection, MAX_AUTO_PASSES, DEFINITION_REVISIONS, AssetInfo } from './support';
import { Teaching } from '../teaching/Teaching';
import { failuresSinceDirection, sortDecisions } from '../store/ResearchRecords';
import { researchDigest } from '../protocol/digests';
import { isCited } from '../protocol/schema';
import { requiredAssetIds, projectSection } from '../protocol/project';
import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { TARGET_TYPES } from '../protocol/families';
import { WORDS } from '../protocol/vocabulary';
import type { Controller } from './Controller';
import { WaitingReason } from './state';
import { isApproved } from '../protocol/records';
import { statementIncomplete } from '../store/validation';
import { workflowOf, workflows } from './workflows';
import { stageSpec } from './stages';
import type { SelectionContext, Workflow, WorkflowSelector } from './workflows';

/**
 * Choosing the next eligible task from the recorded dependencies, states, and policy (paper v11,
 * §4.2): the kernel's scheduling rules (the project contract, missing and unagreed definitions,
 * results approved, sourced, or supporting, the researcher's focus and study pace), with each
 * target's next step left to the workflow its type is bound to (controller/workflows.ts).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class TaskSelection {
  /** Select the next stage; auto approvals granted on the way are followed by a fresh selection over the updated files. */
  async computeSelection(this: Controller): Promise<Selection> {
    return this.withNodeCheck(await this.selectAndApprove());
  }

  async selectAndApprove(this: Controller): Promise<Selection> {
    let selection = await this.selectOnce();
    for (let pass = 0; pass < MAX_AUTO_PASSES; pass++) {
      if (!(await this.autoApproveQueued()).length) return selection;
      selection = await this.selectOnce();
    }
    await this.event('auto_pass_limit', { stage: selection.stage });
    return selection;
  }

  /** A check a workflow puts before the selection chosen, when the work it would start rests on what the check covers (Workflow.preempt). */
  async withNodeCheck(this: Controller, selection: Selection): Promise<Selection> {
    for (const workflow of workflows()) {
      const first = await workflow.preempt?.call(this, selection);
      if (first) return first;
    }
    return selection;
  }

  /** `skip`: results another worker of a batch already has; selection passes over them. */
  async selectOnce(this: Controller, skip: ReadonlySet<string> = new Set()): Promise<Selection> {
    const state = this.require();
    const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
    const approvals = (await this.approvals()).records;
    const required = requiredAssetIds(project);
    const projectApproved = isApproved(approvals, 'project', 'project', project);
    if (projectApproved && state.extension && !state.extension.projectApproved) {
      // The approved project still lacks the new goal: draft it first. Once it includes a new result, the extension is approved.
      if (!required.some((id) => !state.extension!.baselineRequired.includes(id))) return { stage: 'draft_project' };
      state.extension.projectApproved = true;
    }
    if (!projectApproved) {
      // The researcher's own results were just taken in: the goals are drafted from them first, whatever project.md says now.
      if (state.researcherInput?.kind === 'intake') return { stage: 'draft_project' };
      if (required.length && projectSection(project, 'Main Problem')) {
        await this.enqueueApproval('project', 'project', 'Review the goals and required results in project.md.');
        return { stage: 'review_project' };
      }
      return state.researcherInput ? { stage: 'draft_project' } : { stage: 'discuss_goals' };
    }
    const assets = await this.collectKind('asset');
    const definitions = await this.collectKind('definition');
    const inactive = required.filter((id) => ['deprecated', 'archived'].includes(assets.get(id)?.data.status));
    if (inactive.length) {
      state.researcherInput = { kind: 'project', text: `Required result(s) ${inactive.join(', ')} were deprecated or archived. Revise the goals and required results; give a revised statement a new asset ID.`, at: this.now() };
      return { stage: 'draft_project', note: state.researcherInput.text };
    }
    // The researcher's focus is visited first, so its results are selected before the rest.
    const roots = [...(state.focus ?? []).filter((id) => required.includes(id)), ...required];
    const base = assetClosure(roots, assets);
    // A workflow may widen the targets in scope (the lemmas of open routes, say); only it works on those it adds.
    let scope = base;
    for (const workflow of workflows()) if (workflow.scope) scope = await workflow.scope.call(this, roots, scope, assets);
    const { order, missing, cycle } = scope;
    if (cycle) return { stage: 'waiting', reason: `Dependency cycle at ${cycle}; fix depends_on before continuing.`, waitingOn: [{ kind: 'cycle', target: cycle }] };
    if (missing.length) return { stage: 'scaffold', missing, incomplete: [] };
    // A goal a workflow cannot pursue as it stands (one resting on a tentative claim, say) sends the goals back.
    for (const workflow of workflows()) {
      const fix = await workflow.goals?.call(this, base.order, assets);
      if (fix) return fix;
    }
    const incomplete = order.filter((id) => !assets.get(id)!.origin && assets.get(id)!.data.status === 'draft' && TARGET_TYPES.has(assets.get(id)!.data.type) && statementIncomplete(assets.get(id)!.body));
    if (incomplete.length) return { stage: 'scaffold', missing: [], incomplete };
    const rigor = (await this.loopSettings()).rigor;
    // A definition used but missing: the agent drafts it in scaffold (it never accepts it); with "wait", the results using it hold until the researcher agrees.
    const undrafted = definitionClosure(order, assets, definitions).filter((id) => !definitions.has(id));
    if (undrafted.length) {
      if (rigor.missingDefinitions === 'wait') state.awaitingDefinitions = [...new Set([...(state.awaitingDefinitions ?? []), ...undrafted])];
      return { stage: 'scaffold', missing: [], incomplete: [], missingDefinitions: undrafted };
    }
    const definitionAgreed = (id: string) => { const definition = definitions.get(id); return Boolean(definition && definition.data.status === 'approved' && isApproved(approvals, 'definition', id, definition.raw)); };
    if (rigor.agreeDefinitions === 'main') {
      // The definitions main results' statements use decide what the goals mean: agree on them before any proof work.
      const toAgree = definitionClosure(required.filter((id) => assets.has(id)), assets, definitions).filter((id) => definitions.has(id) && !definitionAgreed(id));
      for (const id of toAgree) await this.enqueueApproval('definition', id, `A main result’s statement uses it: agree on it before the ${WORDS.evidence}s start.`);
      // An autonomous run does not wait on the researcher here (autonomousDefinitions).
      const waitFor = toAgree.length && state.autonomy && !state.autonomy.handedOverAt ? await this.autonomousDefinitions(toAgree, definitions) : toAgree;
      if (!Array.isArray(waitFor)) return waitFor;
      if (waitFor.length) return { stage: 'waiting', reason: `Definitions to agree on before ${WORDS.establishing}: ${waitFor.join(', ')}`, waitingOn: waitFor.map((id): WaitingReason => ({ kind: 'approval', target: id, detail: 'definition' })) };
    }
    state.awaitingDefinitions = (state.awaitingDefinitions ?? []).filter((id) => !definitions.has(id) || (!definitionAgreed(id) && !['deprecated', 'archived'].includes(definitions.get(id)!.data.status)));
    if (!state.awaitingDefinitions.length) delete state.awaitingDefinitions;
    const awaiting = (state.awaitingDefinitions ?? []).filter((id) => definitions.has(id));
    for (const id of awaiting) await this.enqueueApproval('definition', id, 'Drafted to fill a missing definition: agree on it before the results that use it go on.');
    const waitsOnDefinition = (assetId: string) => awaiting.length > 0 && definitionClosure([assetId], assets, definitions).some((id) => awaiting.includes(id));
    const settled = new Set<string>();
    // What each result needs next, in the order met; the first in topological order is chosen below.
    const work = new Map<string, Selection>();
    const offer = (id: string, selection: Selection) => { if (!work.has(id) && !skip.has(id)) work.set(id, selection); };
    const settings = await this.loopSettings();
    const context: SelectionContext = { state, assets, definitions, approvals, required, order, base: base.order, skip, settled, work, offer, waitsOnDefinition, settings };
    // Each workflow's part of this pass, and the workflow of each target type (the project's choice or the domain's default).
    const selectors = new Map<Workflow, WorkflowSelector>();
    for (const workflow of workflows()) selectors.set(workflow, await workflow.selector.call(this, context));
    const choice = await this.workflowChoice();
    const selectorOf = (type: unknown) => { const workflow = workflowOf(type, choice); return workflow ? selectors.get(workflow) : undefined; };
    for (const id of order) {
      const asset = assets.get(id)!;
      const verified = asset.data.status === 'approved' && isApproved(approvals, 'asset', id, asset.raw);
      if (verified) {
        settled.add(id);
        await selectorOf(asset.data.type)?.settledVisit?.(id, asset);
        continue;
      }
      if (asset.data.status === 'approved') {
        // Approved without a matching record: the researcher must re-approve.
        const parsed = parseMarkdown(asset.raw); parsed.data.status = 'draft';
        await this.files.writeFile(asset.file, stringifyMarkdown(parsed.content, parsed.data));
        await this.addHold('asset', id, 'approved_without_record');
        await this.event('approval_invalidated', { id, reason: 'no_record' });
        asset.data.status = 'draft';
      }
      if (asset.origin === 'library') {
        // A known result: approved once by the researcher, never falsified or proved by the loop.
        const cited = isCited(asset.data.source);
        await this.enqueueApproval(cited ? 'citation' : 'asset', id, `Library result${asset.collection ? ` (${asset.collection})` : ''}${cited ? ` citing ${asset.data.source.kind} ${asset.data.source.paper_id} (${asset.data.source.location ?? 'location missing'})` : ''}: approve once to use it as known.`);
        settled.add(id); continue;
      }
      if (isCited(asset.data.source)) {
        await this.enqueueApproval('citation', id, `Check the cited ${asset.data.source.kind} ${asset.data.source.paper_id} (${asset.data.source.location ?? 'location missing'}) against the statement.`);
        settled.add(id); continue;
      }
      if (!TARGET_TYPES.has(asset.data.type)) {
        await this.enqueueApproval('asset', id, `Supporting ${asset.data.type} used by a required result.`);
        settled.add(id); continue;
      }
      const selector = selectorOf(asset.data.type);
      if (!selector) continue;
      // The target's workflow offers its next step, settles it, or ends the pass.
      const ended = await selector.visit(id, asset);
      if (ended) return ended;
    }
    // Each workflow chooses among its offers; of their choices, the one earliest on the way to the goals.
    let candidate: Selection | undefined;
    let at = Infinity;
    for (const selector of selectors.values()) {
      const chosen = selector.choose ? await selector.choose() : order.map((id) => work.get(id)).find(Boolean);
      if (chosen === 'reselect') return this.selectOnce(skip);
      if (!chosen) continue;
      const where = order.findIndex((id) => work.get(id) === chosen || ('assetId' in chosen && chosen.assetId === id));
      if (!candidate || (where >= 0 && where < at)) { candidate = chosen; at = where >= 0 ? where : at; }
    }
    if (candidate && stageSpec(candidate.stage)?.kind !== 'check') {
      // The researcher asked the loop not to get further ahead of them: no new work while too many verified results wait to be studied.
      const behind = await this.studyBacklog();
      if (behind) return { stage: 'waiting', reason: `${behind.count} verified result(s) wait for the researcher to study them (their limit is ${behind.limit}); the loop starts no new ${WORDS.evidence} until they catch up with the teach skill`, waitingOn: [{ kind: 'study', target: String(behind.count), detail: String(behind.limit) }] };
    }
    if (candidate) return candidate;
    const definitionIds = definitionClosure(order, assets, definitions);
    const unapproved = definitionIds.filter((id) => !(definitions.get(id)?.data.status === 'approved' && isApproved(approvals, 'definition', id, definitions.get(id)!.raw)));
    for (const id of unapproved) if (definitions.has(id)) await this.enqueueApproval('definition', id, `Definition used by an approved or ${WORDS.established} result.`);
    // Nothing on the way to the goals is actionable: work a workflow does then, when the researcher allows it.
    for (const selector of selectors.values()) {
      const idle = await selector.idle?.();
      if (idle) return idle;
    }
    const allApproved = order.every((id) => settled.has(id) && assets.get(id)!.data.status === 'approved');
    if (allApproved && !unapproved.length && !order.some((id) => state.parked[id]) && ![...selectors.values()].some((selector) => selector.holdsReady?.())) {
      if (state.extension) {
        const baseline = new Set(assetClosure(state.extension.baselineRequired, assets).order);
        state.extension.newResults = order.filter((id) => !baseline.has(id));
      }
      return { stage: 'ready' };
    }
    const reasons = [
      state.approvalQueue.length ? `${state.approvalQueue.length} approval request(s) waiting: ${state.approvalQueue.map((item) => `${item.kind} ${item.target}`).join(', ')}` : '',
      Object.keys(state.parked).length ? `parked: ${Object.entries(state.parked).map(([id, info]) => `${id} (${info.reason})`).join(', ')}` : '',
      unapproved.filter((id) => !definitions.has(id)).length ? `missing definitions: ${unapproved.filter((id) => !definitions.has(id)).join(', ')}` : '',
    ].filter(Boolean);
    const missingDefinitions = unapproved.filter((id) => !definitions.has(id));
    const waitingOn: WaitingReason[] = [
      ...state.approvalQueue.map((item): WaitingReason => ({ kind: 'approval', target: item.target, detail: item.kind })),
      ...Object.entries(state.parked).map(([id, info]): WaitingReason => ({ kind: 'parked', target: id, detail: info.reason })),
      ...missingDefinitions.map((id): WaitingReason => ({ kind: 'missing_definition', target: id, detail: order.find((asset) => (assets.get(asset)?.data.uses_definitions ?? []).includes(id)) })),
    ];
    return { stage: 'waiting', reason: reasons.join('; ') || 'nothing actionable', waitingOn };
  }

  /**
   * An autonomous run meets main results' definitions not yet agreed. One whose current version the
   * independent check rejected goes back to the agent to revise from the verdict, up to
   * DEFINITION_REVISIONS times; still rejected after that, the run waits on the researcher, which
   * hands it back: the definitions decide what the goals mean. Returns the scaffold stage for
   * revisions, that wait, or the definitions still to wait for (those not checked yet: their check
   * goes first).
   */
  async autonomousDefinitions(this: Controller, toAgree: string[], definitions: Map<string, AssetInfo>): Promise<Selection | string[]> {
    const run = this.require().autonomy!;
    const decisions = sortDecisions(await this.decisions());
    const verdicts: Record<string, string> = {};
    for (const id of toAgree) {
      const digest = researchDigest(definitions.get(id)!.raw, 'definition');
      const verdict = decisions.filter((decision) => decision.kind === 'node_check' && decision.target === id && decision.digest === digest).pop();
      if (verdict?.reason === 'rejected') verdicts[id] = verdict.text;
    }
    const rejected = Object.keys(verdicts);
    const revise = rejected.filter((id) => (run.definitionRevisions?.[id] ?? 0) < DEFINITION_REVISIONS);
    if (revise.length) return { stage: 'scaffold', missing: [], incomplete: [], reviseDefinitions: revise, verdicts: Object.fromEntries(revise.map((id) => [id, verdicts[id]])) };
    // Still rejected after the agent's revisions: what the goals mean is the researcher's call, so the run waits on them (and hands back).
    if (rejected.length) return { stage: 'waiting', reason: `the independent check still rejects ${rejected.join(', ')} after the agent revised ${rejected.length > 1 ? 'them' : 'it'} ${DEFINITION_REVISIONS} times; a main result's statement uses ${rejected.length > 1 ? 'them' : 'it'}, so only the researcher can confirm or change ${rejected.length > 1 ? 'them' : 'it'}`, waitingOn: rejected.map((id): WaitingReason => ({ kind: 'approval', target: id, detail: 'definition' })) };
    return toAgree;
  }

  /** Verified results the researcher has not studied, when that reaches their `studyAhead` limit; never while the agent works on its own. */
  async studyBacklog(this: Controller): Promise<{ count: number; limit: number } | undefined> {
    const settings = await this.loopSettings();
    if (!settings.studyAhead || settings.autonomy.enabled) return undefined;
    const { behind } = await new Teaching(this.files, this.paths).overview();
    return behind >= settings.studyAhead ? { count: behind, limit: settings.studyAhead } : undefined;
  }

  async failuresSinceDirection(this: Controller, assetId: string): Promise<number> {
    return failuresSinceDirection(await this.failedPlans(assetId), await this.decisions(), assetId).length;
  }

  /** Pending plans of a target that is no longer pursued become abandoned, with the reason as their Outcome. */
  async abandonPlans(this: Controller, target: string, reason: string): Promise<string[]> {
    const abandoned: string[] = [];
    for (const plan of await this.plans()) {
      if (plan.data.type !== 'plan' || plan.data.target_asset !== target || plan.data.status !== 'pending') continue;
      const parsed = parseMarkdown(plan.raw);
      parsed.data.status = 'abandoned';
      await this.writeOwned(plan.file, stringifyMarkdown(`${parsed.content.trimEnd()}\n\n## Outcome\n\n${reason}\n`, parsed.data));
      abandoned.push(plan.id);
    }
    if (abandoned.length) await this.event('plans_abandoned', { target, plans: abandoned });
    return abandoned;
  }
}
