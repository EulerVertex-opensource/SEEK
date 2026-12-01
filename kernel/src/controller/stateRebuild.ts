import { deriveParked, deriveChangesRequested } from '../store/ResearchRecords';
import type { Controller } from './Controller';
import { workflows } from './workflows';
import { researchDigest } from '../protocol/digests';

/**
 * Re-deriving the local loop state from the shared research records, so a fresh clone, a deleted
 * state.json, or a pull sees what the project already knows; and the one-time migration of older state.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class StateRebuild {
  /**
   * Re-derive the research meaning of the local state from the shared records,
   * so a fresh clone, a deleted state.json, or a pull sees what collaborators
   * decided. Legacy local-only facts are first written out as records.
   */
  async rebuildState(this: Controller): Promise<{ parked: string[]; changesRequested: string[]; migrated: string[] }> {
    const state = this.require();
    const migrated = await this.migrateLocalState();
    const decisions = await this.decisions();
    const assets = await this.collect(this.paths.assets);
    const local = new Set(workflows().flatMap((workflow) => workflow.localParkReasons ?? []));
    const localPending = Object.fromEntries(Object.entries(state.parked).filter(([, info]) => local.has(info.reason)));
    state.parked = { ...deriveParked(decisions), ...localPending };
    const requested = deriveChangesRequested(decisions, (target) => { const raw = assets.get(target)?.raw; return raw ? researchDigest(raw, 'asset') : undefined; });
    for (const id of Object.keys(state.progress)) if (state.progress[id].changesRequested && !requested[id]) state.progress[id] = { ...state.progress[id], changesRequested: undefined };
    for (const [id, text] of Object.entries(requested)) state.progress[id] = { ...state.progress[id], changesRequested: text };
    await this.save();
    return { parked: Object.keys(state.parked), changesRequested: Object.keys(requested), migrated };
  }

  /** One-time export of facts that older versions kept only in state.json. */
  async migrateLocalState(this: Controller): Promise<string[]> {
    const state = this.require();
    const migrated: string[] = [];
    for (const workflow of workflows()) if (workflow.migrate) migrated.push(...await workflow.migrate.call(this));
    const local = new Set(workflows().flatMap((workflow) => workflow.localParkReasons ?? []));
    const recorded = deriveParked(await this.decisions());
    for (const [assetId, info] of Object.entries(state.parked)) {
      if (local.has(info.reason) || recorded[assetId]) continue;
      await this.writeDecision('parked', assetId, info.note ?? '', { reason: info.reason });
      migrated.push(`parked:${assetId}`);
    }
    return migrated;
  }
}
