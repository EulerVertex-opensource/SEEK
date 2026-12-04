import { LOOP_COMMAND } from '@seek/kernel/executors/AgentProviders';
import { COMMITTED_TYPES, DEFAULT_IDEA_KIND, PROMOTED_IDEA_KIND, TENTATIVE_TYPE } from '@seek/kernel/protocol/families';
import { approvalDigest, isApproved } from '@seek/kernel/protocol/records';
import type { Controller } from '@seek/kernel/controller/Controller';
import type { ApprovalKindSpec, AutonomousRun, Closure, QuestionKindSpec, Workflow } from '@seek/kernel/controller/workflows';
import type { ApprovalKind, LoopQuestion, LoopState } from '@seek/kernel/controller/state';
import type { AssetInfo, Selection } from '@seek/kernel/controller/support';
import type { AutoApprovePolicy } from '@seek/kernel/protocol/settings';
import type { NodeCheckTarget } from '@seek/kernel/protocol/records';
import type { DecisionExtra } from '@seek/kernel/store/ResearchRecords';
import { splitRoutes } from './protocol/routes';
import { proofSelector } from './selection';
import { isConstructionSpec, proofAcceptanceRules } from './acceptance';
import { CONJECTURES_LISTED, describeConjectures } from './conjectures';
import { ObjectSearch } from './objectSearch';
import { Verification } from './verification';
import { RouteWork } from './routeWork';
import { Repair } from './repair';
import { Intake } from './intake';
import { ConjectureWork } from './conjectureWork';
import { Planning } from './planning';
import { PROOF_ROLES } from './roles';
import { searchRecordProblems, searchStages } from './stages/search';
import { proofStages } from './stages/proof';
import { checksStages } from './stages/checks';
import { conjectureStages } from './stages/conjecture';
import { routesStages } from './stages/routes';
import { agentCheckedSince } from './protocol/views';

/**
 * The proof workflow (paper v11, §4.2): a result is challenged by a bounded counterexample search
 * (or, for a construction, searched for against its specification), then planned, executed, and
 * checked, one plan after another or through parallel routes; a conjecture is only searched. The
 * domain binds its types to this workflow by the name `proof` (domain WORKFLOW_OF_TYPE). Each hook
 * below is a decision the kernel's loop leaves to the workflow (kernel controller/workflows.ts).
 */

/** Selections a check of a definition or a cited result goes before: the work they start may rest on it. */
const CHECK_FIRST: ReadonlySet<string> = new Set(['plan', 'search', 'conjecture', 'waiting', 'route', 'reduce']);

async function asset(this: Controller, id: string): Promise<string> {
  return this.files.readFile(`${this.paths.assets}/${id}.md`).catch(() => '');
}

/** The approval kinds the proof workflow adds. */
const proofApprovals: Partial<Record<ApprovalKind, ApprovalKindSpec>> = {
  /** A candidate counterexample, target the example: confirming it approves the example and retires what it refutes. */
  counterexample: {
    ofAsset: true,
    async approve(this: Controller, target: string, source: string) { await this.confirmCounterexample(target, source); },
    reject(this: Controller, target: string, text: string, source: string) { return this.rejectCounterexample(target, text, source); },
  },
  /** The required properties of a construction, approved before any search spends tokens on them. */
  specification: {
    async digest(this: Controller, target: string) { const raw = await asset.call(this, target); return raw ? approvalDigest(raw, 'specification') : ''; },
    async approve(this: Controller, target: string, source: string) {
      // Approves what to search for; the asset stays draft until its construction and proof are approved.
      const raw = await this.files.readFile(`${this.paths.assets}/${target}.md`);
      if (!isConstructionSpec(raw)) throw new Error(`${target} is not a construction with a specification (- P1: ... in its statement).`);
      await this.approve('specification', target, source);
    },
    async isApproved(this: Controller, target: string) {
      const raw = await asset.call(this, target);
      return Boolean(raw) && isApproved((await this.approvals()).records, 'specification', target, raw);
    },
  },
  /** A result's route map: its open routes and their lemmas, after merging. */
  routes: {
    digest(this: Controller, target: string) { return this.routeMapDigestFor(target); },
    approve(this: Controller, target: string, source: string) { return this.approveRouteMap(target, source); },
    async reject(this: Controller, target: string, text: string) {
      const state = this.require();
      if (state.researcherInput?.kind === `changes:routes:${target}`) state.researcherInput = undefined;
      await this.rejectRouteMap(target, text);
    },
    isApproved(this: Controller, target: string) { return this.routeMapApproved(target); },
  },
};

/** The question kinds the proof workflow adds. */
const proofQuestions: Partial<Record<string, QuestionKindSpec>> = {
  /** Before a round of routes, the researcher's own routes to the result: each becomes one of their approach ideas, and a round gives each its own slot. */
  routes: {
    async answer(this: Controller, question: LoopQuestion, decision: 'answer' | 'skip', text: string) {
      const assetId = question.assetId;
      if (!assetId) return false;
      const state = this.require();
      if (decision === 'answer') for (const part of splitRoutes(text)) await this.saveIdea(`Route to ${assetId}: ${part.length > 60 ? `${part.slice(0, 57)}...` : part}`, part, [assetId], 'researcher', ['route'], DEFAULT_IDEA_KIND);
      if (state.researcherInput?.kind === 'routes') state.researcherInput = undefined;
      await this.save();
      return true;
    },
  },
  counterexample_review: {
    async answer(this: Controller, question: LoopQuestion, decision: 'answer' | 'skip', text: string) {
      const assetId = question.assetId;
      if (decision === 'answer' && text.trim()) await this.saveIdea(`Counterexample review for ${assetId ?? 'project'}`, text, assetId ? [assetId] : [], 'researcher', [], PROMOTED_IDEA_KIND);
      await this.save();
      return true;
    },
    decideAlone: async () => `Autonomous mode: nobody reviews it now; it stays recorded. Continue with ${LOOP_COMMAND} next.`,
  },
};

export const proofWorkflow: Workflow = {
  name: 'proof',
  sections: [ObjectSearch, Verification, RouteWork, Repair, Intake, ConjectureWork, Planning],
  stages: { ...searchStages, ...proofStages, ...checksStages, ...conjectureStages, ...routesStages },
  // In the order the CLI lists them; `question` is the kernel's, placed where researchers know it.
  outcomes: ['candidate', 'confirmed', 'rejected', 'proved', 'failed', 'question', 'searched', 'summarized'],
  fileRules: [searchRecordProblems],
  roles: PROOF_ROLES,
  approvals: proofApprovals,
  questions: proofQuestions,
  establishedOutcome: 'proved',
  scaffoldNote: 'A construction the loop should search for lists its required properties in the statement, one per line as `- P1: ...`, `- P2: ...` (the researcher approves them before the search); a construction of a given object states the object.',
  attempt: 'an executed plan or a search round is one',
  scope(this: Controller, roots: string[], base: Closure, assets: Map<string, AssetInfo>) {
    return this.routeClosure(roots, base, assets);
  },
  restsOn(this: Controller, assets: Map<string, AssetInfo>) {
    return this.routeDependencies(assets);
  },
  // A goal never rests on a conjecture: the loop does not prove conjectures, so it must be promoted first.
  async goals(this: Controller, base: string[], assets: Map<string, AssetInfo>): Promise<Selection | undefined> {
    const state = this.require();
    const conjecturesInGoals = base.filter((id) => assets.get(id)!.data.type === TENTATIVE_TYPE);
    if (!conjecturesInGoals.length) return undefined;
    state.researcherInput = { kind: 'project', text: `The goals rest on the conjecture(s) ${conjecturesInGoals.join(', ')}, which the loop does not prove. For each, either make it a goal (${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition, and list it under required_results) or change the goals so that they do not depend on it (a new asset ID for a revised statement).`, at: this.now() };
    return { stage: 'draft_project', note: state.researcherInput.text };
  },
  selector: proofSelector,
  // An autonomous run may take up a conjecture as a goal of its own (ConjectureWork.exploreConjecture).
  exploration: {
    inputKind: 'autonomous_conjecture',
    edits: 'the promote command retypes the conjecture',
    nothing: 'no conjecture worth taking up',
    unchanged: `take up a conjecture (${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition, and list it under required_results)`,
  },
  goalsProblem(order: string[], assets: Map<string, AssetInfo>): string | undefined {
    const resting = order.filter((id) => assets.get(id)?.data.type === TENTATIVE_TYPE);
    return resting.length ? `The goals rest on the conjecture(s) ${resting.join(', ')}, which the loop does not prove: promote each (${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition) or change the goals so that none depends on it.` : undefined;
  },
  // A queued definition or citation that auto mode would approve once checked goes first: proof work may rest on it.
  async preempt(this: Controller, selection: Selection): Promise<Selection | undefined> {
    if (!CHECK_FIRST.has(selection.stage)) return undefined;
    const node = await this.nodeToCheck();
    return node ? { stage: 'verify_node', node } : undefined;
  },
  notes(this: Controller) { return this.closeIntakes(); },
  atReady(this: Controller) { return this.conjectureRecommendation(); },
  whenIdle(this: Controller, run: AutonomousRun, waiting?: string) {
    return this.exploreConjecture(run, waiting === undefined ? 'every goal is proved' : `nothing else is left that it can do on its own (${waiting})`);
  },
  brief: (state: LoopState, where: 'next' | 'status') => (where === 'next' ? { counterexampleId: state.current.counterexampleId, search: state.current.search } : { counterexampleId: state.current.counterexampleId }),
  // A reworded proof goes through the independent check like any proof.
  async checkRevision(this: Controller, assetId: string, planId: string) {
    await this.setStage('verify_proof', { assetId, planId, counterexampleId: undefined });
  },
  // A candidate counterexample sets its target aside only while the researcher reviews it.
  localParkReasons: ['counterexample_pending'],
  // Older versions kept a falsification only in state.json: it becomes a shared check record.
  async migrate(this: Controller) {
    const state = this.require();
    const migrated: string[] = [];
    const checks = await this.checks();
    for (const [assetId, progress] of Object.entries(state.progress)) {
      if (!progress.falsifiedAt) continue;
      const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
      if (raw && !this.isFalsified(assetId, raw, checks)) {
        await this.writeCheck(assetId, 'no_counterexample_found', `Recorded by an earlier loop version on ${progress.falsifiedAt}; the cases were not written down.`, 'Unknown: migrated from local loop state. Re-run falsification if in doubt.');
        migrated.push(`check:${assetId}`);
      }
      state.progress[assetId] = { ...progress, falsifiedAt: undefined };
    }
    return migrated;
  },
  // A direction also restarts the count of rounds of routes, as it does for failed plans and search rounds.
  async direction(this: Controller, target: string, extra: DecisionExtra): Promise<DecisionExtra> {
    if (extra.routeRound !== undefined) return extra;
    const last = await this.lastRouteRound(target);
    return last ? { ...extra, routeRound: last } : extra;
  },
  extracted(this: Controller, added: string[]) { return this.noteExtracted(added); },
  nodeChecks: {
    checked(this: Controller, node: NodeCheckTarget, raw: string, after?: string) { return this.nodeChecked(node, raw, after); },
    holdLifted(this: Controller, kind: 'asset' | 'definition', id: string, raw: string, data: Record<string, any>, file: string, policy: AutoApprovePolicy, heldAt: string) {
      return this.holdLifted(kind, id, raw, data, file, policy, heldAt);
    },
  },
  acceptance(this: Controller, policy: AutoApprovePolicy) {
    return proofAcceptanceRules(policy, {
      routeMapDigest: (target) => this.routeMapDigestFor(target),
      assetRaw: (id) => asset.call(this, id),
      falsified: async (id, raw) => this.isFalsified(id, raw, await this.checks()),
      refuteSearch: async () => (await this.loopSettings()).rigor.refuteSearch,
      proofVouched: async (id, raw, parsed) => (await this.proofIsVouched(id, raw, parsed)) || (await this.constructionIsVouched(id, raw, parsed)),
      workflowChoice: () => this.workflowChoice(),
    });
  },
  approvalNote(this: Controller, kind: ApprovalKind, target: string) { return this.verdictNote(kind, target); },
  afterAutoApproval(this: Controller, kind: 'asset' | 'definition', target: string) { return this.clearRecheckByAgent(target, kind); },
  stuck: {
    // A construction search records where its rounds stood, and a direction restarts its round and candidate limits.
    async record(this: Controller, assetId: string) {
      return { searchRound: await this.isConstructionSearch(assetId) ? (await this.searchProgressFor(assetId)).lastRound : undefined };
    },
    // A direction also restarts a construction search's round and candidate limits; routes are chosen by the route scheduler.
    async resume(this: Controller, assetId: string) {
      if ((await this.isConstructionSearch(assetId)) || (await this.willRoute(assetId))) await this.setStage('select', { assetId: undefined });
      else await this.setStage('plan', { assetId, planId: undefined });
    },
    async parkReason(this: Controller, assetId: string) { return (await this.isConstructionSearch(assetId)) ? 'search_exhausted' : 'three_failures'; },
    async attempts(this: Controller, assetId: string) { return isConstructionSpec(await asset.call(this, assetId)) ? 'search round(s)' : 'proof attempt(s)'; },
    review: (assetId: string) => `its failed plans and search board (${LOOP_COMMAND} show <plan>, ${LOOP_COMMAND} search status ${assetId})`,
  },
  // What the run approved on an independent check alone, and the conjectures worth taking up next.
  async handover(this: Controller, run: AutonomousRun) {
    const ranked = (await this.rankedConjectures()).filter((item) => item.agreed || item.falsified);
    const checked = agentCheckedSince((await this.recentEvents(Number.MAX_SAFE_INTEGER)).filter((event) => String(event.at ?? '') >= run.startedAt));
    const checkedLines = [
      checked.definitions.length ? `- Definitions: ${checked.definitions.join(', ')}` : '',
      checked.citations.length ? `- Results taken from a source (checked against it): ${checked.citations.join(', ')}` : '',
      checked.proofs.length ? `- Proofs no plan of the loop wrote, checked as written: ${checked.proofs.join(', ')}` : '',
      checked.rechecked.length ? `- Proofs re-checked after something they rest on changed: ${checked.rechecked.join(', ')}` : '',
    ].filter(Boolean);
    const review = checkedLines.length ? `\n\nApproved on an independent agent's check alone; worth your review:\n${checkedLines.join('\n')}` : '';
    return {
      spent: run.explored ? `; it took up ${run.explored} conjecture(s) as goals of its own` : '',
      handoff: `${review}${ranked.length ? `\n\nConjectures worth taking up next, best first:\n${describeConjectures(ranked, CONJECTURES_LISTED)}` : ''}`,
      tell: `${checkedLines.length ? ', including what was approved on an independent agent\'s check alone (the handoff lists it)' : ''}${ranked.length ? `, and recommend the conjectures worth taking up next (${ranked.slice(0, 3).map((item) => item.id).join(', ')}; ${LOOP_COMMAND} conjecture list ranks them)` : ''}`,
    };
  },
  checkedAlone: (events: Array<Record<string, unknown>>) => ({ ...agentCheckedSince(events) }),
  async reassessment(this: Controller, { blockers, setAside, assets }) {
    const serving = (await this.rankedConjectures()).filter((item) => item.rank === 0 && (item.agreed || item.falsified));
    const offPath = setAside.filter((id) => !blockers.includes(id) && (COMMITTED_TYPES as readonly unknown[]).includes(assets.get(id)?.data.type));
    return {
      options: serving.length ? [`(c) Take up a conjecture that serves an open goal, as a goal: ${LOOP_COMMAND} conjecture promote <id> --as lemma|theorem|proposition, then list it under required_results. The leading ones:\n${describeConjectures(serving, CONJECTURES_LISTED)}`] : [],
      notes: offPath.length ? [`Set-aside results no goal needs any more (${offPath.slice(0, CONJECTURES_LISTED).join(', ')}${offPath.length > CONJECTURES_LISTED ? ', …' : ''}): if one is still believed, keep it as a conjecture: ${LOOP_COMMAND} conjecture demote <id> --note "<why it is believed and what it would give>" [--serves id,id].`] : [],
    };
  },
};
