import { PROOF_EVIDENCE } from '../protocol';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { sectionContent, verdictOutcome } from '@seek/kernel/protocol/sections';
import { reductionDigest } from '../protocol/routes';
import { requiredAssetIds } from '@seek/kernel/protocol/project';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import * as path from 'path';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopState, LoopStage } from '@seek/kernel/controller/state';
import type { InstructionContext, StageFolders, StageReportContext, StageResult, StageSpec, StageWrites } from '@seek/kernel/controller/stages/types';
import { asList, assetClosure, libraryAnalogues, renderAnalogues, renderIdeaGuide } from '@seek/kernel/controller/derive/ResearchContext';
import type { ContextFocus, ContextPlanner } from '@seek/kernel/controller/derive/ResearchContext';
import type { AssetInfo, Selection } from '@seek/kernel/controller/support';
import type { BatchItemDraft, ChangedFile, DriftContext, StageChanges, WorkerPacks } from '@seek/kernel/controller/stages/types';
import type { ReportOutcome } from '@seek/kernel/controller/state';
import { isRoutePlan, routeLemmas } from '../protocol/routeSchema';
import { statementIncomplete } from '@seek/kernel/store/validation';
import { isConstructionSpec } from '../acceptance';
import { TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import { isProofTarget } from '../binding';
import { freezeReduction } from './freeze';
import { STATE_DIR } from '@seek/kernel/store/files';

/** Parallel routes to a result: a round of route plans, merging their lemmas, the route map under review, and each route’s reduction and its check. */
/** One worker's pack for a round of routes: the statement every route must reach, its slot's direction, and the failed attempts. */
function routePack({ focus, sources, target, excluded, notes, add, asset, deps, definitionsOf, text }: ContextPlanner): void {
  if (!target) return;
  const slot = focus.route?.slot;
  asset(target, 'statement', 0, 'the statement every route must reach (frozen)');
  if (focus.route?.fork) asset(focus.route.fork, 'statement', 0, 'the proved result every route of this round starts from');
  const idea = slot?.ideaId ? sources.ideas.get(slot.ideaId) : undefined;
  if (idea) add('idea', idea.id, idea.file, 'all', 0, 'the researcher\'s route this slot works out');
  for (const dep of deps(target)) asset(dep, 'statement', 1, 'dependency every route may use as a black box');
  definitionsOf([target], 1, 2);
  for (const plan of sources.plans.values()) {
    if (plan.data.type !== 'plan' || plan.data.target_asset !== target) continue;
    if (plan.data.status === 'failed') add('plan', plan.id, plan.file, ['Goal', 'Route', 'Failure'], 2, 'failed attempt: name it under ## Difference from failed plans');
    else if (plan.data.status === 'pending' && isRoutePlan(plan.data)) add('plan', plan.id, plan.file, ['Route'], 2, 'an open route: plan a different one');
  }
  const analogues = libraryAnalogues(target, sources);
  if (analogues.length) { text('library_analogues', 2, 'known results resembling the target', renderAnalogues(analogues, { heading: PROOF_EVIDENCE.headings[0], words: PROOF_EVIDENCE.words })); }
  const guide = renderIdeaGuide(target, sources, PROOF_EVIDENCE.words);
  if (guide) { text('idea_guide', 3, 'ideas from similar results, dead ends, and observations to promote', guide); }
  add('index', 'index', undefined, 'all', 3, 'existing IDs: reuse a result as a lemma instead of stating it again');
  if (slot) notes.push(`Your slot: ${slot.slot}, round ${focus.route?.round}, origin ${slot.origin}. Direction: ${slot.label}`);
  excluded.push('proofs of dependencies', 'the other slots of this round');
}

/** The open routes to the result and their lemmas. */
function routeMapPack({ focus, sources, target, excluded, add, asset }: ContextPlanner): void {
  if (!target) return;
  asset(target, 'statement', 0, 'the result the routes reach');
  const lemmas = new Set<string>();
  for (const plan of sources.plans.values()) {
    if (plan.data.type !== 'plan' || plan.data.target_asset !== target || plan.data.status !== 'pending' || !isRoutePlan(plan.data)) continue;
    const current = plan.data.route_round === focus.route?.round;
    add('plan', plan.id, plan.file, ['Route'], current ? 0 : 1, current ? 'a route of this round' : 'an earlier open route');
    for (const lemma of routeLemmas(plan.data)) lemmas.add(lemma);
  }
  for (const lemma of lemmas) asset(lemma, 'statement', 1, 'a lemma of an open route');
  if (focus.stage === 'route_merge') add('index', 'index', undefined, 'all', 2, 'results already in the project: a lemma that states one of them is merged into it');
  excluded.push('proofs', 'reductions');
}

/** A route's reduction: the statement it proves, the route, and the lemmas it uses as black boxes. */
function reductionPack({ focus, sources, target, excluded, add, asset, deps, definitionsOf, text }: ContextPlanner): void {
  if (!target) return;
  const current = focus.planId ? sources.plans.get(focus.planId) : undefined;
  asset(target, 'statement', 0, 'the statement the reduction proves (frozen)');
  if (current) add('plan', current.id, current.file, focus.stage === 'reduce' ? 'all' : ['Route', 'Reduction'], 0, focus.stage === 'reduce' ? 'the route to reduce' : 'the reduction to check, as written');
  for (const lemma of asList(current?.data.route_lemmas)) asset(lemma, 'statement', 0, 'route lemma, used as a black box');
  for (const dep of deps(target)) asset(dep, 'statement', 1, 'dependency, used as a black box');
  definitionsOf([target], 1, 2);
  if (focus.stage === 'reduce' && sources.style?.trim()) { text('proof_style', 1, 'how the researchers want proofs written: follow it', sources.style.trim()); }
  excluded.push('proofs of the lemmas and dependencies', focus.stage === 'reduce' ? 'other routes' : 'the plan checklist and its reasoning (check the reduction as written)');
}

/** A stage of a round of routes reads its round. */
function routeFocus(state: LoopState): Partial<ContextFocus> {
  return state.current.route ? { route: { round: state.current.route.round, ...(state.current.route.fork ? { fork: state.current.route.fork } : {}) } } : {};
}

/** A stage of a round of routes stops applying when its result is gone, approved, set aside, or a conjecture, or when the round is. */
function routeRoundGone(this: Controller, state: LoopState, target: Record<string, any> | undefined, fallback: boolean): boolean {
  return fallback || target?.type === TENTATIVE_TYPE || !state.current.route;
}

/** A reduction, or its check, stops applying with its result, or when its route was dropped, failed, or won meanwhile. */
async function reductionGone(this: Controller, state: LoopState, target: Record<string, any> | undefined, fallback: boolean): Promise<boolean> {
  if (fallback || target?.type === TENTATIVE_TYPE) return true;
  if (!state.current.planId) return false;
  const raw = await this.files.readFile(`${this.paths.plans}/${state.current.planId}.md`).catch(() => '');
  let open = false;
  try { const data = raw ? parseMarkdown(raw).data : undefined; open = Boolean(data) && isRoutePlan(data) && data!.status === 'pending'; } catch { /* unreadable: choose again */ }
  return !open;
}

/** A reduction, or its check, as a batch item. */
async function reductionItem(this: Controller, selection: Selection, item: number): Promise<BatchItemDraft | undefined> {
  return selection.stage === 'reduce' || selection.stage === 'verify_reduction' ? { item, stage: selection.stage, assetId: selection.assetId, planId: selection.planId } : undefined;
}

/** A reduction, or its check, changes only its own route, and only as the stage allows. */
function reductionFileProblems(this: Controller, { state, stage, file, raw, data, folders, isIn }: ChangedFile): string[] {
  if (!isIn(folders.plans)) return [];
  if (file !== `${folders.plans}/${state.current.planId}.md`) return [`${file}: this stage may change only the route ${state.current.planId}.`];
  if (stage === 'reduce' && !['pending', 'failed'].includes(data.status)) return [`${file}: leave the route pending (report proved), or set it failed with ## Failure (report failed).`];
  if (stage === 'verify_reduction' && (data.status !== 'pending' || reductionDigest(parseMarkdown(raw).content) !== data.reduction_digest)) return [`${file}: the check may only add ## Reduction verdict, leaving the route pending and its ## Reduction unchanged.`];
  return [];
}

export const routesStages = {
  route: {
    kind: 'work', perTarget: true, keeps: ['route'], keepsExisting: true, draftsPlans: true, context: { budget: 16000, worker: 'deep' },
    pack: routePack,
    focus: routeFocus,
    async workerPacks(this: Controller, state: LoopState, focus: ContextFocus): Promise<WorkerPacks | undefined> {
      const assetId = state.current.assetId;
      const round = state.current.route;
      if (!round?.slots.length || !assetId) return undefined;
      return {
        heading: `# Routes to ${assetId}, round ${round.round}`,
        slots: round.slots.map((slot) => ({ slot: slot.slot, direction: slot.direction, file: `${STATE_DIR}/context/route-${slot.slot}.md`, focus: { ...focus, route: { round: round.round, slot, ...(round.fork ? { fork: round.fork } : {}) } } })),
        stale: /route-(\d+)\.md$/,
      };
    },
    stale: routeRoundGone,
    async begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): Promise<void> {
      if (selection.stage !== 'route') return;
      patch.route = { target: selection.assetId, round: (await this.lastRouteRound(selection.assetId)) + 1, slots: [], ...(selection.fork ? { fork: selection.fork } : {}) };
    },
    prepare(this: Controller): Promise<string | undefined> {
      return this.prepareRouteRound();
    },
    async validateFile(this: Controller, { state, file, raw, data, folders, isIn, cache }: ChangedFile): Promise<string[]> {
      const problems: string[] = [];
      const round = state.current.route;
      if (!cache.has('assets')) cache.set('assets', await this.collectKind('asset'));
      const routeAssets = cache.get('assets') as Map<string, AssetInfo>;
      const id = path.posix.basename(file, '.md');
      if (isIn(folders.plans)) {
        const match = round ? new RegExp(`^route_${round.target}_r${round.round}_s(\\d+)_[a-z0-9_]+$`).exec(id) : null;
        const slot = match ? round!.slots.find((item) => item.slot === Number(match[1])) : undefined;
        if (!round || !match) problems.push(`${file}: a route is named route_${round?.target ?? '<result>'}_r${round?.round ?? '<round>'}_s<slot>_<slug>.`);
        else if (!slot) problems.push(`${file}: slot ${match[1]} was not assigned this round (slots ${round.slots.map((item) => item.slot).join(', ')}).`);
        if (!isRoutePlan(data)) problems.push(`${file}: a route needs route_lemmas (a list; empty for a direct route).`);
        else if (round) {
          if (data.status !== 'pending') problems.push(`${file}: a new route is pending.`);
          if (data.target_asset !== round.target) problems.push(`${file}: the route targets ${String(data.target_asset)}, not ${round.target}.`);
          if (slot && data.origin !== slot.origin) problems.push(`${file}: origin must be ${slot.origin}, as its slot says.`);
          if (round.fork && data.forked_from !== round.fork) problems.push(`${file}: this round starts from ${round.fork}: set forked_from ${round.fork} and list it in route_lemmas.`);
          for (const key of ['reduction_digest', 'reduction_verified_digest', 'reduction_inputs', 'reduction_checked', 'route_round', 'superseded_by']) if (data[key] !== undefined) problems.push(`${file}: ${key} is written by the loop; remove it.`);
          for (const lemma of routeLemmas(data)) {
            const node = routeAssets.get(lemma);
            if (!node) problems.push(`${file}: unknown lemma ${lemma}; create it as a draft lemma with a precise ## Statement, or reuse an existing ID.`);
            else if (node.data.type === TENTATIVE_TYPE || ['deprecated', 'archived'].includes(node.data.status)) problems.push(`${file}: ${lemma} is a conjecture or retired; a route cannot rest on it.`);
          }
          if (assetClosure(routeLemmas(data), routeAssets).order.includes(round.target)) problems.push(`${file}: a lemma of this route rests on ${round.target} itself.`);
        }
      }
      if (isIn(folders.assets)) {
        if (!isProofTarget(data.type, await this.workflowChoice()) || isConstructionSpec(raw)) problems.push(`${file}: a route's new lemma is a draft theorem, lemma, or proposition.`);
        else if (statementIncomplete(parseMarkdown(raw).content)) problems.push(`${file}: a route's new lemma needs a precise ## Statement.`);
      }
      return problems;
    },
    validate(this: Controller, { state, added, folders }: StageChanges): string[] {
      const round = state.current.route;
      if (!round) return [];
      const counts = new Map<string, number>();
      for (const file of added.filter((item) => path.posix.dirname(item) === folders.plans)) {
        const slot = new RegExp(`^route_${round.target}_r${round.round}_s(\\d+)_`).exec(path.posix.basename(file, '.md'))?.[1];
        if (slot) counts.set(slot, (counts.get(slot) ?? 0) + 1);
      }
      const problems: string[] = [];
      for (const [slot, count] of counts) if (count > 1) problems.push(`slot ${slot} wrote ${count} routes; one per slot. Keep the best and record the others as approach ideas.`);
      return problems;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      // A round of routes writes the routes and the new lemmas (and definitions) they need; a reduction and its check, only their route.
      return { folders: [folders.plans, folders.assets, folders.definitions] };
    },
    instruction(this: Controller, state: LoopState, { report }: InstructionContext): string {
      const round = state.current.route;
      if (!round?.slots.length) return `Run: ${LOOP_COMMAND} next`;
      const slots = round.slots.map((slot) => `slot ${slot.slot} (origin ${slot.origin}${slot.ideaId ? `, idea ${slot.ideaId}` : ''}): ${slot.label}`).join('; ');
      return `Stage route for ${round.target}, round ${round.round}${round.fork ? `; every route starts from ${round.fork}` : ''}. Use the plan-routes skill. Spawn one subagent per slot in a single message, each given only its slot number and its own pack, and require at most three lines back. Each writes at most one route, ${this.paths.plans}/route_${round.target}_r${round.round}_s<slot>_<slug>.md: type plan, status pending, target_asset ${round.target}, route_lemmas (the results the route proves first: reuse existing IDs, library ones included, and create each new one as a draft lemma in ${this.paths.assets}/ with a precise ## Statement), route_title (a short name for the researcher), origin as its slot says${round.fork ? `, forked_from ${round.fork} (also listed in route_lemmas)` : ''}, inspired_by (the slot's idea, when it has one); body ## Goal with the target link, ## Route (one line per lemma: what it gives the reduction), ## Plan (the reduction from the lemmas, as a checklist), ## Verification, and with failed plans present ## Difference from failed plans. Plan only: no proof, no counterexample search, no change to existing files. Slots: ${slots}.${report('complete|none|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      const round = state.current.route;
      if (!round) throw new Error(`No round of routes is open; run ${LOOP_COMMAND} next.`);
      const { added } = await validated();
      const written = added.filter((file) => path.posix.dirname(file) === this.paths.plans);
      state.researcherInput = undefined;
      if (report.outcome === 'none') {
        if (written.length) throw new Error(`report none writes no route; remove ${written.join(', ')} or report complete.`);
        if (!report.summary.trim()) throw new Error('Say in --summary why no route is in sight.');
        await finish(`No route to ${round.target} in sight.`, 'select', { assetId: undefined });
        await this.routesStuck(round.target, `No route to ${round.target} is in sight: ${report.summary.trim()}`);
        return { stage: this.require().stage, message: `No route to ${round.target} in sight. ${(await this.autonomy()) ? 'Decide yourself what comes next (the instruction from next says how).' : 'The researcher is asked for a direction; continue with next.'}` };
      }
      if (report.outcome !== 'complete') throw new Error('route outcome must be complete, none, or question.');
      if (!written.length) throw new Error('No route was written: write at least one, or report none --summary "<why no route is in sight>".');
      for (const file of written) {
        const parsed = parseMarkdown(await this.files.readFile(file));
        parsed.data.route_round = round.round;
        await this.writeOwned(file, stringifyMarkdown(parsed.content, parsed.data));
      }
      await this.event('routes_proposed', { target: round.target, round: round.round, routes: written.map((file) => path.posix.basename(file, '.md')) });
      return finish(`${written.length} route(s) to ${round.target} recorded. Next: merge them with the other routes and known results.`, 'route_merge', { route: round });
    },
  },
  route_merge: {
    kind: 'work', perTarget: true, keeps: ['route'], keepsExisting: true, context: { budget: 12000, worker: 'deep' },
    pack: routeMapPack,
    focus: routeFocus,
    stale: routeRoundGone,
    instruction(this: Controller, state: LoopState, { report }: InstructionContext): string {
      const round = state.current.route;
      if (!round) return `Run: ${LOOP_COMMAND} next`;
      return `Stage route_merge for ${round.target}, round ${round.round}. Use the merge-routes skill. The pack holds the open routes to ${round.target} and their lemmas. Compare this round's new lemmas with every other lemma and with results already in the project or the library (${LOOP_COMMAND} library search <words>). When two state the same, run ${LOOP_COMMAND} route merge <dup> --into <keep> (keep the one already proved or approved, else the older); when one implies another, ${LOOP_COMMAND} route imply <stronger> <weaker> [--note "..."]; when they look alike but differ, ${LOOP_COMMAND} route distinct <a> <b> --note "<how>". Change no file yourself. The summary says what was merged, or that nothing was.${report('complete')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      const round = state.current.route;
      if (!round) throw new Error(`No round of routes is open; run ${LOOP_COMMAND} next.`);
      await validated();
      if (report.outcome !== 'complete') throw new Error('route_merge outcome must be complete.');
      await this.writeDecision('route_merge', round.target, report.summary.trim() || 'Nothing to merge.', { routeRound: round.round });
      const settings = await this.loopSettings();
      const main = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => '')).includes(round.target);
      const open = (await this.routePlans()).some((plan) => plan.data.target_asset === round.target && plan.data.status === 'pending');
      if (settings.rigor.reviewRoutes === 'main' && main && open && !(await this.routeMapApproved(round.target))) {
        await this.enqueueApproval('routes', round.target, report.summary.trim() || `Review the routes to ${round.target}.`);
        if ((await this.autoApproveQueued()).includes(`routes:${round.target}`)) return finish(`Routes to ${round.target} merged; the route map was approved automatically (auto mode). Continue with next.`, 'select', { assetId: undefined });
        return finish(`Routes to ${round.target} merged. Call request_approval(kind: "routes", target: "${round.target}", summary: "<one line per route, the lemmas they share, what was merged>") and continue with next: the loop works on other results while the researcher reviews the map.`, 'review_routes', { route: round });
      }
      return finish(`Routes to ${round.target} merged. Continue with next.`, 'select', { assetId: undefined });
    },
  },
  review_routes: {
    kind: 'researcher', reselect: true, keeps: ['route'], keepsExisting: true, context: { budget: 4000 },
    pack: routeMapPack,
    focus: routeFocus,
    stale: (state: LoopState) => !state.current.route,
    instruction(this: Controller, state: LoopState, { asset }: InstructionContext): string {
      const target = state.current.route?.target ?? asset;
      return `Stage review_routes for ${target}. Call request_approval(kind: "routes", target: "${target}", summary: "<one line per route, the lemmas they share, what was merged>") so the researcher can review the route map in the dashboard. Do not edit files. Then run: ${LOOP_COMMAND} next`;
    },
    async report(this: Controller): Promise<StageResult> {
      throw new Error(`Nothing to report in review_routes: call request_approval(kind: "routes") and run ${LOOP_COMMAND} next.`);
    },
  },
  reduce: {
    kind: 'work', perTarget: true, batchable: true, context: { budget: 30000, worker: 'deep' },
    pack: reductionPack,
    charges: (outcome: ReportOutcome) => outcome === 'proved' || outcome === 'failed',
    validateFile: reductionFileProblems,
    stale: reductionGone,
    begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): void {
      if (selection.stage === 'reduce' || selection.stage === 'verify_reduction') patch.planId = selection.planId;
    },
    batchItem: reductionItem,
    // Several routes to one result are reduced side by side: each writes only its own plan.
    selectionKey: (selection: Selection) => (selection.stage === 'reduce' || selection.stage === 'verify_reduction' ? `plan:${selection.planId}` : undefined),
    freeze: freezeReduction,
    async afterDrift(this: Controller, { list, notOurs }: DriftContext): Promise<string> {
      await this.setStage('select', { assetId: undefined, planId: undefined });
      return `${list} changed while the reduction was being written, so it would rest on an earlier version. Nothing is recorded; the loop chooses again: run next. ${notOurs}`;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.plans] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      return `Stage reduce for the route ${state.current.planId} to ${asset}. Use the execute-proof skill (a route's reduction). Write under ## Reduction in ${this.paths.plans}/${state.current.planId}.md the complete argument that ${asset} follows from the route's lemmas and its dependencies, each used as a black box by its statement (the pack shows them); tick the plan's checklist as you go. Change nothing else: not ${asset}, not the lemmas. Success: the plan stays pending; report proved. Obstruction: set the plan status failed and write ## Failure (which step, why it cannot be done, what would be needed); report failed.${report('proved|failed|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const planId = state.current.planId!;
      const file = `${this.paths.plans}/${planId}.md`;
      const plan = parseMarkdown(await this.files.readFile(file));
      const title = String(plan.data.route_title ?? planId);
      if (report.outcome === 'proved') {
        if (plan.data.status !== 'pending' || !sectionContent(plan.content, 'Reduction')) throw new Error(`${planId} needs the complete argument under ## Reduction, its status still pending.`);
        const digest = reductionDigest(plan.content);
        plan.data.reduction_digest = digest;
        // The statements it was written against: a later change to one of them voids it.
        plan.data.reduction_inputs = Object.fromEntries((state.current.inputs ?? []).filter((input) => input.kind === 'asset' && input.part === 'statement').map((input) => [input.id, input.digest]));
        delete plan.data.reduction_verified_digest;
        delete plan.data.reduction_checked;
        const check = (await this.loopSettings()).rigor.verifyProofs === 'agent';
        if (!check) plan.data.reduction_verified_digest = digest;
        await this.writeOwned(file, stringifyMarkdown(plan.content, plan.data));
        await this.event('route_reduced', { target: assetId, planId });
        return finish(`The reduction of the route ${title} to ${assetId} is recorded.${check ? ' Next: an independent check of it.' : ''} Continue with next.`, 'select', { assetId: undefined, planId: undefined });
      }
      if (report.outcome !== 'failed') throw new Error('reduce outcome must be proved, failed, or question.');
      if (plan.data.status !== 'failed' || !sectionContent(plan.content, 'Failure')) throw new Error(`${planId} must have status failed and a ## Failure section.`);
      await this.event('route_failed', { target: assetId, planId, reason: 'reduction' });
      return finish(`The route ${title} to ${assetId} failed. Continue with next: the loop goes on with the other routes.`, 'select', { assetId: undefined, planId: undefined });
    },
  },
  verify_reduction: {
    kind: 'check', perTarget: true, batchable: true, context: { budget: 20000, worker: 'deep' },
    pack: reductionPack,
    validateFile: reductionFileProblems,
    stale: reductionGone,
    begin(this: Controller, selection: Selection, patch: Partial<LoopState['current']>): void {
      if (selection.stage === 'reduce' || selection.stage === 'verify_reduction') patch.planId = selection.planId;
    },
    batchItem: reductionItem,
    // Several routes to one result are reduced side by side: each writes only its own plan.
    selectionKey: (selection: Selection) => (selection.stage === 'reduce' || selection.stage === 'verify_reduction' ? `plan:${selection.planId}` : undefined),
    freeze: freezeReduction,
    async afterDrift(this: Controller, { state }: DriftContext): Promise<undefined> {
      if (state.current.planId) await this.setAsideVerdictIn(`${this.paths.plans}/${state.current.planId}.md`, 'Reduction verdict');
      return undefined;
    },
    writes(this: Controller, _state: LoopState, folders: StageFolders): StageWrites {
      return { folders: [folders.plans] };
    },
    instruction(this: Controller, state: LoopState, { asset, report }: InstructionContext): string {
      return `Stage verify_reduction for the route ${state.current.planId} to ${asset}. Use the verify-proof skill on the reduction, in a fresh subagent. Check, as written, that ## Reduction in ${state.current.planId} proves the exact statement of ${asset} from the route's lemmas and its dependencies, used only by their statements. Add ## Reduction verdict to the plan: first line confirmed or rejected, then the reasons step by step. Change nothing else.${report('confirmed|rejected|question')}`;
    },
    async report(this: Controller, { state, report, finish, validated }: StageReportContext): Promise<StageResult> {
      await validated();
      const assetId = state.current.assetId!;
      const planId = state.current.planId!;
      const file = `${this.paths.plans}/${planId}.md`;
      const plan = parseMarkdown(await this.files.readFile(file));
      const verdict = sectionContent(plan.content, 'Reduction verdict');
      if (!verdict) throw new Error(`${planId} needs a ## Reduction verdict.`);
      if (report.outcome === 'confirmed') {
        if (verdictOutcome(verdict) !== 'confirmed') throw new Error(`## Reduction verdict of ${planId} must begin with confirmed.`);
        plan.data.reduction_verified_digest = plan.data.reduction_digest;
        plan.data.reduction_checked = true;
        await this.writeOwned(file, stringifyMarkdown(plan.content, plan.data));
        await this.event('route_reduction_verified', { target: assetId, planId });
        return finish(`The reduction of ${planId} holds (independent check). Continue with next.`, 'select', { assetId: undefined, planId: undefined });
      }
      if (report.outcome !== 'rejected') throw new Error('verify_reduction outcome must be confirmed, rejected, or question.');
      if (verdictOutcome(verdict) !== 'rejected') throw new Error(`## Reduction verdict of ${planId} must begin with rejected.`);
      plan.data.status = 'failed';
      delete plan.data.reduction_digest; delete plan.data.reduction_verified_digest; delete plan.data.reduction_inputs;
      await this.writeOwned(file, stringifyMarkdown(`${plan.content.trimEnd()}\n\n## Failure\n\nThe independent check rejected the reduction:\n\n${verdict}\n`, plan.data));
      await this.event('route_failed', { target: assetId, planId, reason: 'reduction_rejected' });
      return finish(`The independent check rejected the reduction of ${planId}; the route failed. Continue with next.`, 'select', { assetId: undefined, planId: undefined });
    },
  },
} satisfies Partial<Record<LoopStage, StageSpec>>;
