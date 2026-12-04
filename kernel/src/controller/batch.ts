import { LOOP_COMMAND } from '../executors/AgentProviders';
import type { Controller } from './Controller';
import { BatchItem, LoopState, StageReport, LoopStage } from './state';
import type { Selection } from './support';
import { stageFields, stageSpec } from './stages';

/**
 * Batches: several stages for different results run side by side, each by its own worker, and each
 * reported on its own against only the files it owns.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Batch {

  // ---------- batches: several results worked on at once ----------

  /**
   * What a selection takes, so the next worker of a batch passes over it: what its stage says
   * (StageSpec.selectionKey; a route for a reduction, say, since several routes to one result are
   * reduced side by side), else the result.
   */
  selectionKey(this: Controller, selection: Selection): string | undefined {
    const key = stageSpec(selection.stage)?.selectionKey;
    if (key) return key(selection);
    return 'assetId' in selection ? selection.assetId as string : undefined;
  }

  /** One item of a batch from a selection of a stage a batch may hold (StageSpec.batchItem). */
  async batchItem(this: Controller, selection: Selection, item: number): Promise<BatchItem | undefined> {
    const spec = stageSpec(selection.stage);
    if (!spec?.batchable) return undefined;
    return spec.batchItem?.call(this, selection, item);
  }

  /** What an item's stage sees as `current`: the batch's, without any stage's own fields, narrowed to the item. */
  itemCurrent(this: Controller, item: BatchItem, base: LoopState['current']): LoopState['current'] {
    const kept = stageFields();
    const rest = Object.fromEntries(Object.entries(base).filter(([field]) => !kept.includes(field))) as LoopState['current'];
    const { item: _item, stage: _stage, done: _done, assetId, planId, inputs, statementDigest, ...fields } = item;
    return { ...rest, assetId, planId, ...fields, inputs, statementDigest };
  }

  /**
   * With more than one worker allowed and the chosen stage one a batch may hold, gather more stages
   * for other results (selection passing over the results already taken) and start a batch. Returns
   * whether it did; one item alone runs as an ordinary stage.
   */
  async startBatch(this: Controller, first: Selection): Promise<boolean> {
    const workers = (await this.loopSettings()).parallelWorkers;
    if (workers < 2) return false;
    const head = await this.batchItem(first, 1);
    if (!head) return false;
    const items = [head];
    const skip = new Set([this.selectionKey(first)!]);
    for (let tries = 0; items.length < workers && tries < workers * 3; tries++) {
      const next = await this.selectOnce(skip);
      const key = this.selectionKey(next);
      if (!key || skip.has(key)) break;
      skip.add(key);
      const item = await this.batchItem(next, items.length + 1);
      if (item) items.push(item);
    }
    if (items.length < 2) return false;
    await this.setStage('batch', { assetId: undefined, planId: undefined, batch: { items } });
    const state = this.require();
    for (const item of items) {
      const inputs = await this.freezeInputs(item.stage, this.itemCurrent(item, state.current));
      if (inputs) item.inputs = inputs;
    }
    await this.save();
    await this.event('batch_started', { items: items.map((item) => ({ item: item.item, stage: item.stage, assetId: item.assetId })) });
    return true;
  }

  /** The files an item owns among the changed ones: its plan, and what its stage says it owns (its target's proof, the plan it writes). */
  async itemOwned(this: Controller, item: BatchItem, files: string[]): Promise<Set<string>> {
    const owned = new Set<string>();
    const owns = stageSpec(item.stage)?.itemOwns;
    for (const file of files) {
      if (item.planId && file === `${this.paths.plans}/${item.planId}.md`) owned.add(file);
      else if (owns && await owns.call(this, item, file)) owned.add(file);
    }
    return owned;
  }

  /**
   * Report one item of a batch: the item's stage runs its usual report against its own files only,
   * as if it were the stage (no snapshot is retaken, so the other items' changes stay checked). The
   * last item also checks that nothing outside the items changed, then the batch closes.
   */
  async reportBatchItem(this: Controller, report: StageReport): Promise<{ stage: LoopStage; message: string }> {
    const state = this.require();
    const batch = state.current.batch;
    if (!batch) throw new Error(`No batch is open; run ${LOOP_COMMAND} next.`);
    if (report.item === undefined) throw new Error(`A batch is open: report each item with --item <n> (open: ${batch.items.filter((entry) => !entry.done).map((entry) => entry.item).join(', ')}).`);
    const item = batch.items.find((entry) => entry.item === report.item);
    if (!item) throw new Error(`No item ${report.item} in this batch (items ${batch.items.map((entry) => entry.item).join(', ')}).`);
    if (item.done) throw new Error(`Item ${item.item} was reported already (${item.done.outcome}).`);
    const changes = await this.changedFiles();
    const changed = [...changes.added, ...changes.modified, ...changes.removed];
    const last = batch.items.every((entry) => entry === item || entry.done);
    if (last) {
      // Nothing but the items' own files (and ideas) may have changed during the batch.
      const ownedByAny = new Set<string>();
      for (const entry of batch.items) for (const file of await this.itemOwned(entry, changed)) ownedByAny.add(file);
      this.itemScope = (file) => !ownedByAny.has(file);
      try {
        const { problems } = await this.validateStageFiles();
        if (problems.length) throw new Error(`Batch validation failed (files no item owns):\n- ${problems.join('\n- ')}\nRestore your own unintended changes with git and report item ${item.item} again.`);
      } finally { this.itemScope = undefined; }
    }
    const owned = await this.itemOwned(item, changed);
    const saved = { stage: state.stage, current: state.current };
    this.itemMode = { batch: saved.current };
    this.itemScope = (file) => owned.has(file);
    state.stage = item.stage;
    state.current = this.itemCurrent(item, saved.current);
    let result: { stage: LoopStage; message: string };
    try {
      result = await this.reportStage(report);
    } finally {
      state.stage = saved.stage;
      state.current = saved.current;
      this.itemMode = undefined;
      this.itemScope = undefined;
    }
    item.done = { outcome: report.outcome, summary: report.summary, at: this.now() };
    const open = batch.items.filter((entry) => !entry.done);
    if (!open.length) {
      await this.event('batch_finished', { items: batch.items.length });
      await this.setStage('select', { assetId: undefined, planId: undefined });
      // Attempts spent by earlier items may have used up the budget: the run ends now that the batch is reported.
      const run = await this.autonomy();
      const over = run ? this.autonomyOver(run, await this.loopSettings()) : undefined;
      if (over) return { stage: this.require().stage, message: `Item ${item.item}: ${result.message}\n${await this.handOver(over.kind, over.text)}` };
      return { stage: 'select', message: `Item ${item.item}: ${result.message}\nEvery item of the batch is reported. Continue with ${LOOP_COMMAND} next.` };
    }
    await this.save();
    return { stage: 'batch', message: `Item ${item.item}: ${result.message}\nStill to report: item(s) ${open.map((entry) => entry.item).join(', ')}.` };
  }
}
