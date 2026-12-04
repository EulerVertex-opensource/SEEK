import { LOOP_COMMAND } from '../executors/AgentProviders';
import { parseMarkdown } from '../protocol/frontmatter';
import type { NextResult, Controller } from './Controller';
import { LoopState } from './state';
import { clearSelection, hasContextPack, stageSpec } from './stages';
import { workflows } from './workflows';
import { CONTEXT_PACK_PATH } from '../store/files';
import { WORDS } from '../protocol/vocabulary';

/**
 * One step of the research loop: compute or confirm the current stage and return the instruction
 * for the agent (`research-loop next`). The entry every driver calls.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Step {
  /** Compute or confirm the current stage and return the instruction for the agent. */
  async next(this: Controller): Promise<NextResult> {
    const state = this.require();
    if (state.status !== 'running') {
      // Paused by the loop itself (a run handed back): the agent may not resume; say why.
      const run = state.autonomy;
      if (state.status === 'paused' && run?.handedOverAt) return this.result(`Autonomous run finished: ${run.note ?? 'it handed back'}. The loop is back with the researcher; only they can start a new run. Stop working now and tell them briefly where things stand.`);
      return this.result(`The loop is ${state.status}. Run: ${LOOP_COMMAND} resume`);
    }
    await this.resolveOverdueQuestion();
    const run = await this.autonomy();
    if (run) {
      const question = state.pendingQuestion;
      if (question) {
        // Asked before autonomous mode was turned on: settle it the autonomous way.
        state.pendingQuestion = undefined;
        await this.event('question_expired', { questionId: question.id, kind: question.kind });
        await this.decideAlone(question.kind, question.prompt, question.assetId);
        if (state.status !== 'running') return this.result(state.lastError ?? undefined);
      }
      const over = this.autonomyOver(run, await this.loopSettings());
      if (over) return this.result(await this.handOver(over.kind, over.text));
      if (run.deciding && (state.parked[run.deciding] || !(await this.isDraftResult(run.deciding)))) { delete run.deciding; await this.save(); }
      if (run.deciding && state.stage !== 'batch') return this.result(await this.decisionInstruction(run.deciding));
    }
    // A batch is reported in full first, whatever one of its items raised.
    if (state.stage === 'batch' && !state.current.batch?.items.some((item) => !item.done)) await this.setStage('select', { assetId: undefined, planId: undefined });
    if (state.pendingQuestion && state.stage !== 'batch') return this.result(`Question ${state.pendingQuestion.id} (${state.pendingQuestion.kind}) is waiting for the researcher: ${state.pendingQuestion.prompt}`);
    // Selection reads nodes leniently and skips a file it cannot parse; deciding on that view would treat an existing result as missing.
    const unparsable = await this.unparsableNodes();
    if (unparsable.length) return this.result(`These research files do not parse, so the loop cannot tell what they hold:\n${unparsable.map((problem) => `- ${problem}`).join('\n')}\nFix them (keep their IDs; run research-maintenance validate), then run next. Do not re-create them under new IDs.`);
    // What the current stage works from changed since it began: its work would rest on an earlier version.
    const drift = await this.inputDrift();
    const driftNote = drift.length ? await this.afterInputDrift(drift) : undefined;
    await this.refreshRetired();
    // Each stage declares whether it still applies (StageSpec.reselect, perTarget, stale); an unknown stage name, from an earlier version, chooses again.
    const spec = stageSpec(state.stage);
    let recompute = !spec || Boolean(spec.reselect);
    if (!recompute && !(await this.isProjectApproved()) && state.stage !== 'draft_project') recompute = true;
    let target: Record<string, any> | undefined;
    let fallback = false;
    if (spec?.perTarget && state.current.assetId) {
      const file = `${this.paths.assets}/${state.current.assetId}.md`;
      target = (await this.files.exists(file)) ? parseMarkdown(await this.files.readFile(file)).data : undefined;
      fallback = !target || target.status !== 'draft' || Boolean(state.parked[state.current.assetId]);
    }
    if (spec?.stale ? await spec.stale.call(this, state, target, fallback) : fallback) recompute = true;
    // Between stages, a rewording from the teaching chat goes first: its check is short and the researcher is waiting on it.
    if (recompute && await this.startRevision()) recompute = false;
    const chosen = recompute ? await this.computeSelection() : undefined;
    // With several workers allowed, independent results are worked on side by side.
    if (chosen && await this.startBatch(chosen)) recompute = false;
    if (recompute && chosen) {
      const selection = chosen;
      const reset = { planId: undefined, ...clearSelection(), ideaId: undefined } as Partial<LoopState['current']>;
      const patch: Partial<LoopState['current']> = 'assetId' in selection ? { assetId: selection.assetId as string, ...reset } : { assetId: undefined, ...reset };
      // The chosen stage fills in what it starts from (StageSpec.begin), or says why it cannot begin.
      const begun = await stageSpec(selection.stage)?.begin?.call(this, selection, patch);
      if (begun === 'again') return this.next();
      if (typeof begun === 'string') return this.result(begun);
      await this.setStage(selection.stage, patch);
      if (selection.stage === 'scaffold') state.scaffoldBrief = { missing: selection.missing, incomplete: selection.incomplete, ...(selection.missingDefinitions?.length ? { missingDefinitions: selection.missingDefinitions } : {}), ...(selection.reviseDefinitions?.length ? { reviseDefinitions: selection.reviseDefinitions, verdicts: selection.verdicts } : {}) };
      if (selection.stage === 'waiting') { state.lastError = selection.reason; state.waitingOn = selection.waitingOn; }
      // The scaffold brief is read again when the agent reports, by another process: it is saved with the stage.
      if (selection.stage === 'waiting' || selection.stage === 'ready' || selection.stage === 'scaffold') await this.save();
      // An autonomous run with nothing else to do: a reassessment of the goals, or a workflow's own work (Workflow.whenIdle), before it hands back.
      if (selection.stage === 'waiting' && run && !(await this.assessGoals(run)) && !(await this.idleWork(run, selection.reason))) {
        // With budget left the run goes on (Autonomy.goOn), unless it waits on a definition only the researcher can settle.
        const researcherOnly = selection.waitingOn?.some((item) => item.kind === 'approval' && item.detail === 'definition');
        const going = researcherOnly ? undefined : await this.goOn(run, `nothing was left that it could do on its own (${selection.reason})`);
        if (!going) return this.result(await this.handOver('stuck', `nothing is left that it can do on its own (${selection.reason})`));
        const next = await this.next();
        return { ...next, instruction: `${going}\n\n${next.instruction}` };
      }
      // Every goal is done: the run hands back at once, unless the researcher allowed a workflow more work (conjectures to explore).
      if (selection.stage === 'ready' && run && !(await this.idleWork(run))) return this.result(await this.handOver('done', `every main result is ${WORDS.established} and accepted`));
    }
    // A stage may wait on something before its instruction (StageSpec.prepare).
    const waiting = await stageSpec(state.stage)?.prepare?.call(this);
    if (waiting) return this.result(waiting);
    const result = this.result();
    // A workflow's note goes first (an intake that just closed, say).
    for (const workflow of workflows()) {
      const note = await workflow.notes?.call(this);
      if (note) result.instruction = `${note}\n\n${result.instruction}`;
    }
    if (driftNote) result.instruction = `${driftNote.replace(/ (Continue with next\.|Check again against the current version: run next for the fresh context\.)/, '')}\n\n${result.instruction}`;
    if (state.stage === 'ready') {
      for (const note of this.atReady) {
        const text = await note();
        if (text) result.instruction += `\n${text}`;
      }
      for (const workflow of workflows()) {
        const more = await workflow.atReady?.call(this);
        if (more) result.instruction += `\n${more}`;
      }
    }
    if (!hasContextPack(state.stage)) return result;
    const pack = await this.contextPack();
    result.brief.context = { file: CONTEXT_PACK_PATH, tokens: pack.tokens, items: pack.included.map((item) => `${item.id}${Array.isArray(item.view) ? `#${item.view.join(',')}` : item.view === 'all' ? '' : `#${item.view}`}`), omitted: pack.omitted.map((item) => item.id), ...(pack.packs ? { packs: pack.packs } : {}) };
    if (pack.manifest.worker) result.brief.worker = pack.manifest.worker;
    if (pack.packs) {
      const unit = state.stage === 'batch' ? 'item' : 'slot';
      result.instruction += `\nWorker packs (research-worker-${pack.manifest.worker ?? 'deep'}, one per ${unit}; give each worker only its own pack and do not read them yourself): ${pack.packs.map((item) => `${unit} ${item.slot}: ${item.file} (~${item.tokens} tokens)`).join('; ')}.`;
      return result;
    }
    result.instruction += `\nContext pack (~${pack.tokens} tokens): ${CONTEXT_PACK_PATH}. Read it instead of the research folders; for anything else run ${LOOP_COMMAND} show <id> [--section Heading] and say why.${pack.manifest.worker ? ` Subagent: research-worker-${pack.manifest.worker}.` : ''}`;
    return result;
  }

  /** An autonomous run has nothing else to do (`waiting`, with why) or every goal is done: the first workflow's own work; whether one started any. */
  async idleWork(this: Controller, run: NonNullable<LoopState['autonomy']>, waiting?: string): Promise<boolean> {
    for (const workflow of workflows()) if (await workflow.whenIdle?.call(this, run, waiting)) return true;
    return false;
  }
}
