import * as path from 'path';
import { latestDirection } from '@seek/kernel/store/ResearchRecords';
import { requiredAssetIds } from '@seek/kernel/protocol/project';
import { isRoutePlan } from './protocol/routeSchema';
import type { Controller } from '@seek/kernel/controller/Controller';
import type { LoopStage } from '@seek/kernel/controller/state';
import type { Finish } from '@seek/kernel/controller/support';

/**
 * One plan after another for a result: the pending plan, what follows a failed or rejected one,
 * and a plan stage that found no new approach (the failed-plan limit, paper v11 App. B).
 * Part of the research-loop controller when the proof workflow is assembled: these methods are
 * installed on Controller, share its state, and keep the names every entry point and test calls.
 */
export class Planning {

  /** The pending classic plan for an asset; routes (plans with route_lemmas) are worked on by the route scheduler instead. */
  async pendingPlan(this: Controller, assetId: string): Promise<string | undefined> {
    return (await this.plans()).find((plan) => plan.data.type === 'plan' && plan.data.target_asset === assetId && plan.data.status === 'pending' && !isRoutePlan(plan.data))?.id;
  }

  /** After a plan failed (or its proof was rejected): another plan, or, past the asset's limit, a direction from the researcher or the agent's own decision. */
  async afterFailedPlan(this: Controller, assetId: string, planId: string, what: string, finish: Finish, autonomous: boolean): Promise<{ stage: LoopStage; message: string }> {
    const failures = await this.failuresSinceDirection(assetId);
    const limit = (await this.allotment(assetId)) ?? (await this.loopSettings()).maxFailedPlans;
    if (failures >= limit) {
      const settings = await this.loopSettings();
      const main = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => '')).includes(assetId);
      if (settings.rigor.lemmaRoutes === 'on' && settings.routeWidth > 0 && !main && !(await this.isRouted(assetId))) {
        // The researcher's setting: a stuck lemma first gets a round of routes, then the blocked question.
        await this.writeDecision('route_request', assetId, `${failures} proof attempts failed for ${assetId}; plan several routes to it before asking the researcher.`, { reason: 'stuck', routeRound: 0 });
        return finish(`${what} (${failures}/${limit}). Next: several routes to ${assetId} side by side.`, 'select', { assetId: undefined, planId: undefined });
      }
      await this.setStage('plan', { planId: undefined });
      if (autonomous) return { stage: 'plan', message: await this.decideStuck(assetId, `${failures} approaches failed for ${assetId} since the last direction (its allotment was ${limit}).`) };
      await this.askQuestion('blocked', `${assetId} has ${failures} documented failed approaches since the last direction. Give a new direction, or skip to park it and move on.`, { assetId, timeoutSec: (await this.loopSettings()).questionTimeoutSeconds });
      return { stage: 'plan', message: `${failures} approaches failed for ${assetId} (limit ${limit}). Ask the researcher with ask_researcher(kind: "blocked"); if nobody answers, the loop acts on the researcher's setting (sets it aside, or records one new approach for you); do not park it yourself.` };
    }
    return finish(`${what} (${failures}/${limit}). Next: a different plan.`, 'plan', { planId: await this.pendingPlan(assetId) });
  }

  /**
   * The plan stage found no genuinely new approach. Nothing was executed, so no attempt is spent and
   * no failed plan is recorded: the result is stuck now. In autonomous mode the agent decides itself
   * (a new direction with budget allocate, or set it aside); a second "none" right after its own
   * direction, before any plan under it was tried, sets the result aside. Otherwise the researcher is
   * asked for a direction, as after the failed-plan limit.
   */
  async noNewPlan(this: Controller, files: { added: string[] }, summary: string, finish: Finish, autonomous: boolean): Promise<{ stage: LoopStage; message: string }> {
    const assetId = this.require().current.assetId!;
    if (!summary.trim()) throw new Error('Say in --summary why no new approach is in sight: what the failed plans show.');
    const written = files.added.filter((file) => path.posix.dirname(file) === this.paths.plans);
    if (written.length) throw new Error(`You wrote ${written.join(', ')}: report complete --plan <id> to execute it, or remove it and report none.`);
    await this.event('no_new_plan', { assetId });
    if (autonomous) {
      const direction = latestDirection(await this.decisions(), assetId);
      if (direction?.reason === 'autonomous' && !(await this.failuresSinceDirection(assetId))) {
        await this.park(assetId, 'agent_gave_up', summary.trim());
        return finish(`No plan came from your own direction for ${assetId}; it is set aside with your note. Continue with next.`, 'select', { assetId: undefined, planId: undefined });
      }
      await finish(`No new approach for ${assetId}.`, 'plan', { planId: undefined });
      return { stage: 'plan', message: await this.decideStuck(assetId, `No new approach is in sight for ${assetId}: ${summary.trim()}`) };
    }
    await finish(`No new approach for ${assetId}.`, 'plan', { planId: undefined });
    await this.askQuestion('blocked', `No new approach is in sight for ${assetId}: ${summary.trim()} Give a new direction, or skip to set it aside.`, { assetId, timeoutSec: (await this.loopSettings()).questionTimeoutSeconds });
    return { stage: 'plan', message: `No new approach for ${assetId}. Ask the researcher with ask_researcher(kind: "blocked"); if nobody answers, the loop acts on the researcher's setting (sets it aside, or records one new approach for you); do not park it yourself.` };
  }
}
