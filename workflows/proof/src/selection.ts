import type { Controller } from '@seek/kernel/controller/Controller';
import type { SelectionContext, WorkflowSelector } from '@seek/kernel/controller/workflows';
import type { AssetInfo, Selection } from '@seek/kernel/controller/support';
import { REFUTING_TYPE } from '@seek/kernel/protocol/families';
import { isApproved } from '@seek/kernel/protocol/records';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { isRoutePlan } from './protocol/routeSchema';
import { isConstructionSpec } from './acceptance';

/**
 * The proof workflow's part of selection (kernel taskSelection.ts): for each result the loop
 * works on, its next step. A result confirmed refuted sends the goals back; a candidate
 * counterexample waits for the researcher; a written proof is checked or goes to review; then,
 * with its prerequisites settled, the result is searched for counterexamples (or a construction is
 * searched for), and planned, one plan after another or through parallel routes.
 */
export async function proofSelector(this: Controller, ctx: SelectionContext): Promise<WorkflowSelector> {
  const { state, assets, approvals, required, order, settled, work, offer, waitsOnDefinition, settings, skip } = ctx;
  const rigor = settings.rigor;
  const examples = [...assets.values()].filter((asset) => asset.data.type === REFUTING_TYPE && typeof asset.data.refutes === 'string');
  const checks = await this.checks();
  const decisions = await this.decisions();
  // Results worked on through routes (parallel routes), not by one plan after another.
  const routed = new Set<string>();
  const allPlans = await this.plans();
  const isRoutedNow = async (id: string) => {
    const mine = allPlans.filter((plan) => plan.data.target_asset === id && isRoutePlan(plan.data));
    if (mine.some((plan) => plan.data.status === 'pending')) return true;
    if (settings.routeWidth === 0) return false;
    if (mine.length) return true;
    if (this.routeRequest(id, await this.lastRouteRound(id, mine), decisions)) return true;
    // A main result not yet attempted starts with a round of routes; one already attempted the classic way stays so.
    return required.includes(id) && !allPlans.some((plan) => plan.data.target_asset === id);
  };
  const flags = await this.recheckFlags();
  const agentRechecks = await this.agentMayRecheck();
  // Lemmas of open routes are in scope too, but only the route scheduler works on them.
  const routeOnly = new Set(order.filter((id) => !ctx.base.includes(id)));
  return {
    settledVisit: async (id: string, asset: AssetInfo): Promise<void> => {
      // Marked for re-check (something it rests on changed) while auto mode may let the agent's re-check stand in for the researcher.
      if (flags[id] && agentRechecks) {
        const check = await this.proofToCheck(id, asset.raw);
        const checked = check ? undefined : await this.checkedProofRecheck(id, asset.raw);
        if (check) offer(id, { stage: 'verify_proof', assetId: id, planId: check.planId, recheck: check.changed.length ? check.changed : [flags[id]] });
        else if (checked) offer(id, { stage: 'verify_node', node: { ...checked, changed: checked.changed?.length ? checked.changed : [flags[id]] } });
        else if (await this.recheckSettled(id, asset.raw)) await this.clearRecheckByAgent(id);
      }
    },
    visit: async (id: string, asset: AssetInfo): Promise<Selection | void> => {
      const confirmedRefutation = examples.find((example) => example.data.refutes === id && example.data.status === 'approved');
      if (confirmedRefutation) {
        if (!state.researcherInput) state.researcherInput = { kind: 'project', text: `${id} is refuted by ${confirmedRefutation.id}; revise the goal under a new asset ID.`, at: this.now() };
        return { stage: 'draft_project', note: `${id} is refuted by ${confirmedRefutation.id}.` };
      }
      const pendingExample = examples.find((example) => example.data.refutes === id && example.data.status === 'draft');
      if (pendingExample) {
        await this.enqueueApproval('counterexample', pendingExample.id, `Candidate counterexample to ${id}: confirm or reject.`);
        if (!state.parked[id]) state.parked[id] = { reason: 'counterexample_pending', at: this.now() };
        return;
      }
      if (state.parked[id]) return;
      if (evidenceText(asset.body) && !state.progress[id]?.changesRequested) {
        // The researcher's own proof, which they asked the loop to complete: checked as written, then repaired where the check found a gap.
        const repair = await this.repairWork(id, asset.raw, decisions);
        if (repair) { offer(id, repair); return; }
        // A proof the loop wrote is checked independently before it goes to approval, when the researcher asked for that,
        // and again when something it rests on changed since.
        const check = await this.proofToCheck(id, asset.raw);
        if (check) { offer(id, { stage: 'verify_proof', assetId: id, planId: check.planId, ...(check.changed.length ? { recheck: check.changed } : {}) }); return; }
        // A proof checked independently as written (the researcher's manuscript, say) is checked again once something it rests on changed.
        const checked = await this.checkedProofRecheck(id, asset.raw);
        if (checked) { offer(id, { stage: 'verify_node', node: checked }); return; }
        await this.enqueueApproval('asset', id, 'Proof is written; review and approve or request changes.');
        settled.add(id); return;
      }
      const deps = Array.isArray(asset.data.depends_on) ? asset.data.depends_on as string[] : [];
      if (!deps.every((dep) => settled.has(dep))) return;
      if (waitsOnDefinition(id)) return;
      if (isConstructionSpec(asset.raw)) {
        // What to search for is the researcher's call: no search tokens before the specification is approved.
        if (!isApproved(approvals, 'specification', id, asset.raw)) await this.enqueueApproval('specification', id, 'Approve the required properties (P1, P2, …) before the construction search starts.');
        else offer(id, { stage: 'search', assetId: id, mode: 'construct' });
        return;
      }
      // The researcher's setting may skip the counterexample search (for every result, or for all but the main ones); a requested search always runs.
      const skipSearch = rigor.refuteSearch === 'off' || (rigor.refuteSearch === 'main' && !required.includes(id));
      const requested = await this.searchRequest(id, decisions);
      if (!((this.isFalsified(id, asset.raw, checks) || skipSearch) && !requested)) offer(id, { stage: 'search', assetId: id, mode: 'refute' });
      else if (await isRoutedNow(id)) routed.add(id);
      else offer(id, { stage: 'plan', assetId: id });
    },
    choose: async (): Promise<Selection | 'reselect' | undefined> => {
      let candidate: Selection | undefined;
      const routing = routed.size ? { ...(await this.routeGraph({ assets, settled, examples, maxLive: settings.maxLiveRoutes })), work, routed, required, decisions, settings, skip } : undefined;
      for (const id of order) {
        if (routing && routed.has(id) && !routeOnly.has(id)) {
          const selection = await this.routeSelection(id, routing);
          if (selection === 'reselect') return 'reselect';
          if (selection) { candidate = selection; break; }
          continue;
        }
        const offered = work.get(id);
        // A lemma reached only through routes is the scheduler's, except a check of its proof, which never hurts.
        if (!offered || (routeOnly.has(id) && offered.stage !== 'verify_proof' && offered.stage !== 'verify_node')) continue;
        candidate = offered;
        break;
      }
      return candidate;
    },
    // Nothing on the way to the goals is actionable: work on conjectures, when the researcher allows it.
    idle: () => this.conjectureWork({ assets, approvals, checks, examples, refuteSearch: rigor.refuteSearch }),
    // A candidate counterexample to a result on the way to the goals waits for the researcher.
    holdsReady: () => examples.some((example) => example.data.status === 'draft' && order.includes(example.data.refutes)),
  };
}
