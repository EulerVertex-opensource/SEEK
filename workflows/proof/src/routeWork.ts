import { assetClosure } from '@seek/kernel/controller/derive/ResearchContext';
import { type AssetInfo, type Selection } from '@seek/kernel/controller/support';
import { DecisionInfo, sortDecisions, latestDirection } from '@seek/kernel/store/ResearchRecords';
import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { LoopSettings } from '@seek/kernel/protocol/settings';
import { sectionContent } from '@seek/kernel/protocol/sections';
import { isRoutePlan, routeLemmas, RouteRound, RouteSlot, RouteOrigin } from './protocol/routeSchema';
import { RouteInfo, ProofGraph, routeInfo, ProofNumbers, applyBeam, isActiveRoute, mostProvingStep, ROUTE_DIRECTIONS, routeMapDigest, routeMapCovered, routeMapEntries, isOpenRoute } from './protocol/routes';
import { withEvidence } from '@seek/kernel/protocol/revisions';
import { requiredAssetIds } from '@seek/kernel/protocol/project';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import { DEFAULT_IDEA_KIND, PROMOTED_IDEA_KIND, toIdeaKind, TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import { isProofTarget } from './binding';
import { isConstructionSpec } from './acceptance';
import type { Controller } from '@seek/kernel/controller/Controller';
import { LoopStage, LoopState } from '@seek/kernel/controller/state';
import { statementDigest, evidenceDigest } from '@seek/kernel/protocol/digests';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { isApproved } from '@seek/kernel/protocol/records';

/**
 * Parallel routes to a result: rounds of route plans (lemmas plus a reduction), merging lemmas across
 * routes, the route map the researcher reviews, choosing the most promising step, and committing
 * the first complete route as the proof.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class RouteWork {

  // ---------- parallel routes ----------

  async routePlans(this: Controller): Promise<AssetInfo[]> { return (await this.plans()).filter((plan) => isRoutePlan(plan.data)); }

  /**
   * The goals' closure widened by the lemmas of open routes to results not yet approved (and what
   * those rest on), so they get their statements, definitions, and counterexample search like any
   * result. Only the goals' own closure can be missing a node or close a dependency cycle: a route
   * whose lemma is gone is dead, not a reason to scaffold.
   */
  async routeClosure(this: Controller, roots: string[], base: ReturnType<typeof assetClosure>, assets: Map<string, AssetInfo>): Promise<ReturnType<typeof assetClosure>> {
    const open = (await this.routePlans()).filter((plan) => plan.data.status === 'pending');
    if (!open.length) return base;
    const extra: string[] = [];
    let closure = base;
    for (;;) {
      const inScope = new Set(closure.order);
      const lemmas = [...new Set(open.filter((plan) => inScope.has(String(plan.data.target_asset)) && assets.get(String(plan.data.target_asset))?.data.status !== 'approved').flatMap((plan) => routeLemmas(plan.data)))]
        .filter((id) => !inScope.has(id) && !extra.includes(id) && assets.has(id));
      if (!lemmas.length) return { order: closure.order, missing: base.missing, ...(base.cycle ? { cycle: base.cycle } : {}) };
      extra.push(...lemmas);
      closure = assetClosure([...roots, ...extra], assets);
    }
  }

  /**
   * The lemmas each result not yet approved rests on through its open routes. A route's lemmas are
   * not in the result's depends_on until a route proves it, but a set-aside lemma blocks the result
   * all the same: an autonomous reassessment must see it on the way to the goal.
   */
  async routeDependencies(this: Controller, assets: Map<string, AssetInfo>): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    for (const plan of await this.routePlans()) {
      const target = String(plan.data.target_asset);
      if (plan.data.status !== 'pending' || !assets.has(target) || assets.get(target)!.data.status === 'approved') continue;
      found.set(target, [...new Set([...(found.get(target) ?? []), ...routeLemmas(plan.data).filter((id) => assets.has(id))])]);
    }
    return found;
  }

  /**
   * Whether a result is worked on through routes rather than by one plan after another (the same
   * rule as selection): it has an open route; or routes are on and it has routes, a pending request
   * for a round, or it is a main result not yet attempted.
   */
  async willRoute(this: Controller, id: string): Promise<boolean> {
    const plans = (await this.plans()).filter((plan) => plan.data.target_asset === id);
    const mine = plans.filter((plan) => isRoutePlan(plan.data));
    if (mine.some((plan) => plan.data.status === 'pending')) return true;
    if ((await this.loopSettings()).routeWidth === 0) return false;
    if (mine.length || this.routeRequest(id, await this.lastRouteRound(id, mine), await this.decisions())) return true;
    return requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => '')).includes(id) && !plans.length;
  }

  /** The stage after a result survived its counterexample search: its routes (through selection), or a plan. */
  async afterSurvived(this: Controller, assetId: string): Promise<[LoopStage, Partial<LoopState['current']>]> {
    return await this.willRoute(assetId) ? ['select', { assetId: undefined, counterexampleId: undefined, planId: undefined }] : ['plan', { counterexampleId: undefined, planId: await this.pendingPlan(assetId) }];
  }

  /** Whether a result has routes, whatever their state. */
  async isRouted(this: Controller, assetId: string): Promise<boolean> { return (await this.routePlans()).some((plan) => plan.data.target_asset === assetId); }

  /** The latest round of routes to a result; 0 before the first. */
  async lastRouteRound(this: Controller, target: string, plans?: AssetInfo[]): Promise<number> {
    const rounds = (plans ?? await this.routePlans()).filter((plan) => plan.data.target_asset === target && Number.isInteger(plan.data.route_round)).map((plan) => Number(plan.data.route_round));
    return rounds.length ? Math.max(...rounds) : 0;
  }

  /** The researcher's request for a round of routes that has not run yet (a fork names where it starts). */
  routeRequest(this: Controller, target: string, last: number, decisions: DecisionInfo[]): DecisionInfo | undefined {
    const request = sortDecisions(decisions).filter((item) => item.kind === 'route_request' && item.target === target).pop();
    return request && (request.routeRound ?? 0) >= last ? request : undefined;
  }

  /** A reduction counts only for the statements it was written against: a changed lemma or target statement voids it. */
  currentReductionPlan(this: Controller, plan: AssetInfo, assets: Map<string, AssetInfo>): { id: string; data: Record<string, any>; content: string } {
    const inputs = plan.data.reduction_inputs;
    const stale = Boolean(inputs) && typeof inputs === 'object' && Object.entries(inputs as Record<string, unknown>).some(([id, digest]) => { const node = assets.get(id); return !node || statementDigest(node.raw) !== digest; });
    return { id: plan.id, data: stale ? { ...plan.data, reduction_digest: undefined, reduction_verified_digest: undefined } : plan.data, content: plan.body };
  }

  /**
   * Every route with its state (its lemmas as settled as the selection found them, refuted by a
   * confirmed counterexample, retired, or set aside), at most `maxLive` active per result, the
   * cheapest first, and the AND-OR graph the scheduler reads.
   */
  async routeGraph(this: Controller, input: { assets: Map<string, AssetInfo>; settled: Set<string>; examples: AssetInfo[]; maxLive: number }): Promise<{ routes: RouteInfo[]; graph: ProofGraph }> {
    const state = this.require();
    const { assets, settled, examples } = input;
    const refuted = (id: string) => examples.some((example) => example.data.refutes === id && example.data.status === 'approved');
    const retired = (id: string) => !assets.has(id) || ['deprecated', 'archived'].includes(assets.get(id)!.data.status);
    const plans = await this.plans();
    const failed = (id: string) => plans.filter((plan) => plan.data.target_asset === id && plan.data.status === 'failed').length;
    const raw = plans.filter((plan) => isRoutePlan(plan.data))
      .map((plan) => routeInfo(this.currentReductionPlan(plan, assets), (id) => ({ settled: settled.has(id), refuted: refuted(id), inactive: retired(id), parked: Boolean(state.parked[id]) })));
    const graphOf = (routes: RouteInfo[]): ProofGraph => ({
      settled: (id) => settled.has(id),
      dead: (id) => retired(id) || refuted(id),
      deps: (id) => (Array.isArray(assets.get(id)?.data.depends_on) ? (assets.get(id)!.data.depends_on as unknown[]).map(String) : []).filter((dep) => !settled.has(dep)),
      routes: (id) => routes.filter((route) => route.target === id),
      leafCost: (id) => 1 + 0.5 * failed(id),
    });
    const numbers = new ProofNumbers(graphOf(raw));
    const routes = applyBeam(raw, input.maxLive, (route) => numbers.ofRoute(route));
    return { routes, graph: graphOf(routes) };
  }

  /**
   * The next step for a result worked on through routes: the most-proving step of its route tree.
   * `reselect`: a complete route was committed (or a reduction stamped) on the way, so the caller
   * selects again over the changed files. A main result's routes wait while the researcher reviews
   * its route map; a result with no route left gets a new round, or, past the round limit, a
   * direction from the researcher (in autonomous mode, the agent's own decision).
   */
  async routeSelection(this: Controller, id: string, ctx: {
    routes: RouteInfo[]; graph: ProofGraph; work: Map<string, Selection>; routed: Set<string>; required: string[]; decisions: DecisionInfo[]; settings: LoopSettings; skip?: ReadonlySet<string>;
  }): Promise<Selection | 'reselect' | undefined> {
    const skip = ctx.skip ?? new Set<string>();
    const { settings } = ctx;
    if (settings.rigor.reviewRoutes === 'main' && ctx.required.includes(id) && ctx.routes.some((route) => route.target === id && isActiveRoute(route)) && !(await this.routeMapApproved(id))) {
      await this.enqueueApproval('routes', id, `Review the routes to ${id} before they are worked on: drop a route, add one of your own, or approve the map.`);
      return undefined;
    }
    const plans = await this.routePlans();
    const rounds = new Map<string, 'round' | 'stuck' | 'waiting'>();
    for (const node of ctx.routed) {
      const mine = ctx.routes.filter((route) => route.target === node);
      if (mine.some(isActiveRoute)) continue;
      if (mine.some((route) => route.state === 'suspended')) { rounds.set(node, 'waiting'); continue; }
      const last = await this.lastRouteRound(node, plans);
      const used = Math.max(0, last - (latestDirection(ctx.decisions, node)?.routeRound ?? 0));
      rounds.set(node, this.routeRequest(node, last, ctx.decisions) || used < settings.routeRounds ? 'round' : 'stuck');
    }
    const actionable = (node: string) => !skip.has(node) && (ctx.work.has(node) || (ctx.routed.has(node) && rounds.has(node) && rounds.get(node) !== 'waiting'));
    const step = mostProvingStep(id, ctx.graph, actionable, (candidate) => (candidate.kind === 'reduce' || candidate.kind === 'verify_reduction') && skip.has(`plan:${candidate.planId}`));
    if (!step) return undefined;
    switch (step.kind) {
      case 'asset': {
        if (!ctx.routed.has(step.id)) return ctx.work.get(step.id);
        if (rounds.get(step.id) === 'round') {
          const last = await this.lastRouteRound(step.id, plans);
          const fork = this.routeRequest(step.id, last, ctx.decisions)?.fork;
          return { stage: 'route', assetId: step.id, ...(fork ? { fork } : {}) };
        }
        await this.routesStuck(step.id, `Every route to ${step.id} so far failed or was ruled out, and its rounds of routes are used up.`);
        return undefined;
      }
      case 'reduce': return { stage: 'reduce', assetId: step.target, planId: step.planId };
      case 'verify_reduction': {
        if (settings.rigor.verifyProofs === 'agent') return { stage: 'verify_reduction', assetId: step.target, planId: step.planId };
        // The researcher turned the independent check off since the reduction was written: it stands as written.
        const file = `${this.paths.plans}/${step.planId}.md`;
        const plan = parseMarkdown(await this.files.readFile(file));
        plan.data.reduction_verified_digest = plan.data.reduction_digest;
        await this.writeOwned(file, stringifyMarkdown(plan.content, plan.data));
        return 'reselect';
      }
      case 'commit':
        await this.commitRoute(step.planId);
        return 'reselect';
    }
  }

  /** No route to a result is left and its rounds are used up: the researcher gives a direction (in autonomous mode, the agent decides). */
  async routesStuck(this: Controller, assetId: string, what: string): Promise<void> {
    const state = this.require();
    const run = await this.autonomy();
    if (run) { if (!run.deciding) await this.decideStuck(assetId, what); return; }
    if (state.pendingQuestion) return;
    await this.event('routes_exhausted', { assetId });
    await this.askQuestion('blocked', `${what} Give a new direction for new routes, or skip to set it aside.`, { assetId, timeoutSec: (await this.loopSettings()).questionTimeoutSeconds });
  }

  /**
   * Commit a complete route: its reduction becomes the result's proof and its lemmas join the
   * result's depends_on; the plan succeeds (stamped as a proof the loop wrote, verified when the
   * reduction was checked independently) and the result's other open routes are superseded. A route
   * whose lemmas already rest on the result would close a cycle: it is abandoned instead.
   */
  async commitRoute(this: Controller, planId: string): Promise<string | undefined> {
    const planFile = `${this.paths.plans}/${planId}.md`;
    const plan = parseMarkdown(await this.files.readFile(planFile));
    const target = String(plan.data.target_asset);
    const assetFile = `${this.paths.assets}/${target}.md`;
    const asset = parseMarkdown(await this.files.readFile(assetFile));
    if (evidenceText(asset.content)) return undefined;
    const lemmas = routeLemmas(plan.data);
    if (assetClosure(lemmas, await this.collectKind('asset')).order.includes(target)) {
      plan.data.status = 'abandoned';
      await this.writeOwned(planFile, stringifyMarkdown(`${plan.content.trimEnd()}\n\n## Abandoned\n\nCommitting this route would make ${target} rest on itself: one of its lemmas already depends on it.\n`, plan.data));
      await this.event('route_abandoned', { target, planId, reason: 'cycle' });
      return undefined;
    }
    const deps = Array.isArray(asset.data.depends_on) ? asset.data.depends_on.map(String) : [];
    asset.data.depends_on = [...new Set([...deps, ...lemmas])];
    const committed = stringifyMarkdown(withEvidence(asset.content, sectionContent(plan.content, 'Reduction'), 'Proof'), asset.data);
    await this.writeOwned(assetFile, committed);
    plan.data.status = 'succeeded';
    plan.data.proof_digest = evidenceDigest(committed);
    plan.data.statement_digest = statementDigest(committed);
    plan.data.dependency_digests = await this.dependencyDigests(asset.data) ?? {};
    if (plan.data.reduction_checked === true) plan.data.verified_proof_digest = plan.data.proof_digest;
    else delete plan.data.verified_proof_digest;
    const outcome = `The reduction is now the proof of ${target} (under ## Proof)${lemmas.length ? `; it rests on ${lemmas.join(', ')}, now in its depends_on` : ''}.`;
    await this.writeOwned(planFile, stringifyMarkdown(`${plan.content.trimEnd()}\n\n## Outcome\n\n${outcome}\n`, plan.data));
    const superseded: string[] = [];
    for (const other of await this.routePlans()) {
      if (other.id === planId || other.data.target_asset !== target || other.data.status !== 'pending') continue;
      const parsed = parseMarkdown(other.raw);
      parsed.data.status = 'superseded';
      parsed.data.superseded_by = planId;
      await this.writeOwned(other.file, stringifyMarkdown(parsed.content, parsed.data));
      superseded.push(other.id);
    }
    // The route map is settled with the route chosen: nothing of it waits for review any more.
    const state = this.require();
    state.approvalQueue = state.approvalQueue.filter((item) => !(item.kind === 'routes' && item.target === target));
    await this.save();
    await this.event('route_won', { target, planId, superseded });
    return target;
  }

  /** The researcher's routes, the latest direction, and directions of the agent's own, up to the researcher's number of routes per round. */
  async routeSlots(this: Controller, round: RouteRound): Promise<RouteSlot[]> {
    const settings = await this.loopSettings();
    const width = Math.max(1, settings.routeWidth);
    const slots: RouteSlot[] = [];
    const push = (direction: string, label: string, origin: RouteOrigin, ideaId?: string) => slots.push({ slot: slots.length + 1, direction, label, origin, ...(ideaId ? { ideaId } : {}) });
    const agentDirection = (index: number) => ROUTE_DIRECTIONS[((round.round - 1) * width + index) % ROUTE_DIRECTIONS.length];
    if (round.fork) {
      for (let index = 0; index < width; index++) { const direction = agentDirection(index); push(`fork_${direction.id}`, `Start from ${round.fork}: ${direction.label.charAt(0).toLowerCase()}${direction.label.slice(1)}`, 'fork'); }
      return slots;
    }
    const used = new Set((await this.routePlans()).flatMap((plan) => Array.isArray(plan.data.inspired_by) ? plan.data.inspired_by.map(String) : []));
    for (const idea of (await this.collect(this.paths.ideas)).values()) {
      const related = Array.isArray(idea.data.related_assets) ? idea.data.related_assets.map(String) : [];
      if (idea.data.status !== 'draft' || toIdeaKind(idea.data.idea_kind) !== DEFAULT_IDEA_KIND || idea.data.origin !== 'researcher' || !related.includes(round.target) || used.has(idea.id)) continue;
      push(idea.id, String(idea.data.title ?? idea.id), 'researcher', idea.id);
    }
    const direction = latestDirection(await this.decisions(), round.target);
    if (direction?.text && (direction.routeRound ?? 0) >= round.round - 1) push('direction', direction.text.split('\n')[0], direction.reason === 'autonomous' || direction.reason === 'agent_retry' ? 'agent' : 'researcher');
    for (let index = 0; slots.length < width; index++) { const next = agentDirection(index); push(next.id, next.label, 'agent'); }
    return slots;
  }

  /**
   * Before a round of routes: ask the researcher for routes of their own (not in autonomous mode or
   * for a fork), then assign the round's slots. Returns a message when the stage waits on that.
   */
  async prepareRouteRound(this: Controller): Promise<string | undefined> {
    const state = this.require();
    const round = state.current.route;
    if (!round) { await this.setStage('select', { assetId: undefined }); return `Run: ${LOOP_COMMAND} next`; }
    if (round.slots.length) return undefined;
    if (!round.asked) {
      round.asked = true;
      if (!(await this.autonomy()) && !round.fork) {
        const width = (await this.loopSettings()).routeWidth;
        await this.askQuestion('routes', `Before routes to ${round.target} are planned: do you have routes in mind? Write each as a line or separate them with ";" (for example "first prove the energy bound, then the decay; via compactness"). Let the agent decide, and it plans ${width} route(s) of its own; your routes come first, and the agent adds its own up to ${width}.`, { assetId: round.target, timeoutSec: (await this.loopSettings()).questionTimeoutSeconds });
        return `The researcher is asked for routes of their own to ${round.target} (a popup in VS Code). Wait for the answer, then run ${LOOP_COMMAND} next. Without the extension, ask in chat and record the answer with ${LOOP_COMMAND} question answer --text "...", or ${LOOP_COMMAND} question skip.`;
      }
    }
    round.slots = await this.routeSlots(round);
    await this.save();
    await this.event('route_round', { target: round.target, round: round.round, slots: round.slots.map((slot) => `${slot.slot}:${slot.origin}:${slot.direction}`) });
    return undefined;
  }

  async routeMapInputs(this: Controller, target: string): Promise<{ goal: string; routes: Array<{ id: string; data: Record<string, any>; content: string }>; lemmaRaw: (id: string) => string | undefined }> {
    const goal = await this.files.readFile(`${this.paths.assets}/${target}.md`).catch(() => '');
    const routes = (await this.routePlans()).filter((plan) => plan.data.target_asset === target).map((plan) => ({ id: plan.id, data: plan.data, content: plan.body }));
    const assets = await this.collectKind('asset');
    return { goal, routes, lemmaRaw: (id) => assets.get(id)?.raw };
  }

  async routeMapDigestFor(this: Controller, target: string): Promise<string> {
    const { goal, routes, lemmaRaw } = await this.routeMapInputs(target);
    return routeMapDigest(goal, routes, lemmaRaw);
  }

  /** An approved route map still covers the result's open routes (see routeMapCovered). */
  async routeMapApproved(this: Controller, target: string): Promise<boolean> {
    const record = (await this.approvals()).records.find((item) => item.kind === 'routes' && item.target === target);
    if (!record?.nodes) return false;
    const { goal, routes, lemmaRaw } = await this.routeMapInputs(target);
    return routeMapCovered({ statement: record.statement, routes: Object.fromEntries(Object.entries(record.nodes).map(([id, node]) => [id, node.digest])) }, goal, routes, lemmaRaw);
  }

  /** The researcher (or auto mode they turned on) approves a result's route map: each open route is recorded with its digest. */
  async approveRouteMap(this: Controller, target: string, source: string): Promise<void> {
    const { goal, routes, lemmaRaw } = await this.routeMapInputs(target);
    if (!goal) throw new Error(`Unknown result ${target}.`);
    const statement = statementDigest(goal);
    const file = await this.approvals();
    file.records = file.records.filter((entry) => !(entry.kind === 'routes' && entry.target === target));
    const provenance = await this.provenance();
    const nodes = Object.fromEntries(Object.entries(routeMapEntries(routes, lemmaRaw)).map(([id, digest]) => [id, { digest, statement }]));
    file.records.push({ kind: 'routes', target, digest: routeMapDigest(goal, routes, lemmaRaw), statement, approvedAt: provenance.created_at, source, performed_by: provenance.performed_by, nodes, ...(provenance.base_commit ? { base_commit: provenance.base_commit } : {}) });
    await this.writeApprovals(file);
    if (this.state) {
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => !(item.kind === 'routes' && item.target === target));
      await this.save();
    }
    await this.event('approved', { kind: 'routes', target, source });
  }

  /** The researcher asked for other routes: the open ones are dropped, and their words become the direction of the next round. */
  async rejectRouteMap(this: Controller, target: string, text: string): Promise<void> {
    for (const plan of (await this.routePlans()).filter((item) => item.data.target_asset === target && item.data.status === 'pending')) {
      await this.dropRouteFile(plan, `The researcher asked for other routes${text.trim() ? `: ${text.trim()}` : '.'}`);
    }
    await this.writeDecision('direction', target, text.trim() || 'Plan other routes than the ones dropped.', { failedPlansAtDirection: await this.failedPlans(target) });
    await this.setStage('select', { assetId: undefined, planId: undefined });
  }

  async dropRouteFile(this: Controller, plan: AssetInfo, reason: string): Promise<void> {
    const parsed = parseMarkdown(plan.raw);
    parsed.data.status = 'abandoned';
    await this.writeOwned(plan.file, stringifyMarkdown(`${parsed.content.trimEnd()}\n\n## Dropped\n\n${reason}\n`, parsed.data));
    await this.writeDecision('route_drop', plan.id, reason);
    await this.event('route_dropped', { planId: plan.id, target: plan.data.target_asset });
  }

  /**
   * The researcher asks for a round of routes to a result; with `fork`, every route of the round
   * starts from that settled result. Never automatic: the agent runs this only when the researcher asks.
   */
  async requestRoutes(this: Controller, target: string, fork?: string, note?: string): Promise<string> {
    const raw = await this.files.readFile(`${this.paths.assets}/${target}.md`).catch(() => '');
    if (!raw) throw new Error(`Unknown result ${target}.`);
    const data = parseMarkdown(raw).data;
    if (data.status !== 'draft' || !isProofTarget(data.type, await this.workflowChoice()) || isConstructionSpec(raw)) throw new Error(`${target} is not a draft theorem, lemma, or proposition still to prove.`);
    if (evidenceText(parseMarkdown(raw).content)) throw new Error(`${target} already has a proof; review it instead.`);
    if ((await this.loopSettings()).routeWidth === 0) throw new Error('Routes are off: Settings → Parallel routes → Routes per round is 0.');
    if (fork) {
      const assets = await this.collectKind('asset');
      const from = assets.get(fork);
      if (!from) throw new Error(`Unknown result ${fork}.`);
      if (from.data.status !== 'approved') throw new Error(`${fork} is not approved yet: a fork starts from a settled result.`);
      if (fork === target || assetClosure([fork], assets).order.includes(target)) throw new Error(`${fork} rests on ${target}: a route from it would be circular.`);
    }
    const last = await this.lastRouteRound(target);
    await this.writeDecision('route_request', target, note?.trim() || (fork ? `Plan routes to ${target} that start from ${fork}.` : `Plan a round of routes to ${target}.`), { routeRound: last, ...(fork ? { fork } : {}) });
    if (this.state) {
      if (this.state.parked[target]) await this.clearPark(target, 'routes requested');
      if (this.state.current.assetId === target && this.state.stage === 'plan') await this.setStage('select', { assetId: undefined });
      await this.save();
    }
    return `Routes requested for ${target}${fork ? `, starting from ${fork}` : ''}. The loop plans them when it next reaches ${target}; continue with ${LOOP_COMMAND} next.`;
  }

  /** The researcher drops one route. */
  async dropRoute(this: Controller, planId: string, reason: string): Promise<string> {
    const plan = (await this.routePlans()).find((item) => item.id === planId);
    if (!plan) throw new Error(`${planId} is not a route.`);
    if (plan.data.status !== 'pending') throw new Error(`${planId} is ${plan.data.status}, not open.`);
    if (!reason.trim()) throw new Error('Say why with --reason.');
    await this.dropRouteFile(plan, reason.trim());
    if (this.state?.current.planId === planId) await this.setStage('select', { assetId: undefined, planId: undefined });
    return `Route ${planId} dropped. Continue with ${LOOP_COMMAND} next.`;
  }

  requireMergeStage(this: Controller): RouteRound {
    const state = this.require();
    if (state.stage !== 'route_merge' || !state.current.route) throw new Error('Routes are merged only during stage route_merge.');
    return state.current.route;
  }

  /**
   * Stage route_merge: `dup` states the same as `keep`; every open route that uses `dup` uses `keep`
   * instead, and `dup` is archived with `merged_into`. Only a draft lemma that nothing but routes
   * uses can be merged away.
   */
  async mergeRouteLemma(this: Controller, dup: string, keep: string): Promise<string> {
    this.requireMergeStage();
    if (dup === keep) throw new Error('Name two different results.');
    const assets = await this.collectKind('asset');
    const from = assets.get(dup); const into = assets.get(keep);
    if (!from || from.origin) throw new Error(`${dup} is not a result of this project.`);
    if (!into) throw new Error(`Unknown result ${keep}.`);
    if (into.data.type === TENTATIVE_TYPE || ['deprecated', 'archived'].includes(into.data.status)) throw new Error(`${keep} is a conjecture or retired; a route cannot rest on it.`);
    if (from.data.status !== 'draft' || evidenceText(from.body)) throw new Error(`${dup} is approved or proved; merge the other way round.`);
    const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
    if (requiredAssetIds(project).includes(dup)) throw new Error(`${dup} is a required result; it cannot be merged away.`);
    const users = [...assets.values()].filter((node) => Array.isArray(node.data.depends_on) && node.data.depends_on.includes(dup)).map((node) => node.id);
    if (users.length) throw new Error(`${dup} is in the depends_on of ${users.join(', ')}; only a lemma that routes alone use can be merged away.`);
    const changed: string[] = []; const abandoned: string[] = [];
    for (const plan of (await this.routePlans()).filter((item) => item.data.status === 'pending' && routeLemmas(item.data).includes(dup))) {
      const parsed = parseMarkdown(plan.raw);
      if (parsed.data.target_asset === keep || assetClosure([keep], assets).order.includes(String(parsed.data.target_asset))) {
        parsed.data.status = 'abandoned';
        await this.writeOwned(plan.file, stringifyMarkdown(`${parsed.content.trimEnd()}\n\n## Abandoned\n\n${dup} is the same as ${keep}, on which ${parsed.data.target_asset} cannot rest.\n`, parsed.data));
        abandoned.push(plan.id);
        continue;
      }
      parsed.data.route_lemmas = [...new Set(routeLemmas(parsed.data).map((id) => id === dup ? keep : id))];
      await this.writeOwned(plan.file, stringifyMarkdown(parsed.content.replace(new RegExp(`\\b${dup}\\b`, 'g'), keep), parsed.data));
      changed.push(plan.id);
    }
    if (!changed.length && !abandoned.length) throw new Error(`No open route uses ${dup}.`);
    const parsed = parseMarkdown(from.raw);
    parsed.data.status = 'archived';
    parsed.data.merged_into = keep;
    await this.writeOwned(from.file, stringifyMarkdown(parsed.content, parsed.data));
    await this.event('route_lemmas_merged', { dup, keep, routes: changed, abandoned });
    return `${dup} merged into ${keep}: ${changed.length ? `the route(s) ${changed.join(', ')} now use ${keep}` : 'no route still uses it'}${abandoned.length ? `; ${abandoned.join(', ')} abandoned (they would rest on their own target)` : ''}.`;
  }

  /** Stage route_merge: `strong` implies `weak`. `weak` gets a route of its own from `strong`, so proving either serves the routes that need `weak`. */
  async implyRouteLemma(this: Controller, strong: string, weak: string, note?: string): Promise<string> {
    this.requireMergeStage();
    if (strong === weak) throw new Error('Name two different results.');
    const assets = await this.collectKind('asset');
    const from = assets.get(strong); const to = assets.get(weak);
    if (!from || !to) throw new Error(`Unknown result ${!from ? strong : weak}.`);
    if (from.data.type === TENTATIVE_TYPE || ['deprecated', 'archived'].includes(from.data.status)) throw new Error(`${strong} is a conjecture or retired; a route cannot rest on it.`);
    if (to.origin || to.data.status !== 'draft' || evidenceText(to.body)) throw new Error(`${weak} is not a draft result still to prove.`);
    if (assetClosure([strong], assets).order.includes(weak)) throw new Error(`${strong} already rests on ${weak}.`);
    const converse = (await this.routePlans()).find((plan) => plan.data.status === 'pending' && plan.data.target_asset === strong && routeLemmas(plan.data).includes(weak));
    if (converse) throw new Error(`${weak} already implies ${strong} (${converse.id}): they are equivalent, so merge them instead (${LOOP_COMMAND} route merge <dup> --into <keep>).`);
    const id = `route_${weak}_from_${strong}`.slice(0, 120);
    const file = `${this.paths.plans}/${id}.md`;
    if (await this.files.exists(file)) throw new Error(`${id} exists already.`);
    const title = String(from.data.title ?? strong);
    const body = `\n## Goal\n\nTarget: [${weak}](../assets/${weak}.md)\n\n## Route\n\n- ${strong}: ${note?.trim() || `it implies ${weak} directly.`}\n\n## Plan\n\n1. [ ] Derive ${weak} from ${strong}.\n\n## Verification\n\nThe derivation gives the exact statement of ${weak}.\n`;
    await this.writeOwned(file, stringifyMarkdown(body, { type: 'plan', title: `Route to ${weak} from ${title}`, status: 'pending', target_asset: weak, route_lemmas: [strong], route_title: `from ${title}`, origin: 'agent', route_round: (await this.lastRouteRound(weak)) + 1, inspired_by: [], tags: ['route'] }));
    await this.event('route_implied', { strong, weak, planId: id });
    return `${weak} gets the route ${id} from ${strong}: proving ${strong} now serves every route that needs ${weak}.`;
  }

  /** Stage route_merge: two lemmas look alike but differ; the difference is kept as an observation. */
  async distinctRouteLemmas(this: Controller, a: string, b: string, note: string): Promise<string> {
    this.requireMergeStage();
    if (!note.trim()) throw new Error('Say how they differ with --note.');
    const idea = await this.saveIdea(`${a} and ${b} differ`, note.trim(), [a, b], 'agent', ['route'], PROMOTED_IDEA_KIND);
    return `Recorded how ${a} and ${b} differ (${idea}).`;
  }

  /** The routes to a result, for the researcher and the CLI: state, reduction, lemmas settled, and the work left. */
  async routeStatus(this: Controller, target: string): Promise<{ target: string; routes: RouteInfo[]; text: string }> {
    const assets = await this.collectKind('asset');
    if (!assets.has(target)) throw new Error(`Unknown result ${target}.`);
    const approvals = (await this.approvals()).records;
    const settled = new Set([...assets.values()].filter((node) => node.data.status === 'approved' && (node.origin === 'library' || isApproved(approvals, 'asset', node.id, node.raw))).map((node) => node.id));
    const examples = [...assets.values()].filter((node) => node.data.type === 'example' && typeof node.data.refutes === 'string');
    const settings = await this.loopSettings();
    const { routes, graph } = await this.routeGraph({ assets, settled, examples, maxLive: settings.maxLiveRoutes });
    const mine = routes.filter((route) => route.target === target);
    const numbers = new ProofNumbers(graph);
    const lines = mine.map((route) => {
      const left = numbers.ofRoute(route);
      return `- ${route.title} (${route.planId}, ${route.origin}${route.forkedFrom ? ` from ${route.forkedFrom}` : ''}): ${route.state}; reduction ${route.reduction}; lemmas ${route.settledLemmas}/${route.lemmas.length}${route.lemmas.length ? ` (${route.lemmas.join(', ')})` : ''}${Number.isFinite(left) && isActiveRoute(route) ? `; ${left} step(s) left` : ''}${route.death ? `; ${route.death.lemma} ${route.death.kind}` : ''}${route.suspendedBy?.length ? `; waits on ${route.suspendedBy.join(', ')}` : ''}`;
    });
    const open = mine.filter(isOpenRoute).length;
    const text = mine.length ? [`Routes to ${target}: ${open} open of ${mine.length}`, ...lines].join('\n') : `No routes to ${target} yet.`;
    return { target, routes: mine, text };
  }
}
