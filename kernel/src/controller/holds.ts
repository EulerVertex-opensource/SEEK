import { AUTO_HOLDS_PATH } from '../store/files';
import { requiredAssetIds } from '../protocol/project';
import type { Controller } from './Controller';
import { workflows } from './workflows';

/**
 * Holds that keep automatic acceptance off a result pending review; local to a checkout (App. B).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Holds {

  // ---------- auto-mode holds ----------

  async holds(this: Controller): Promise<Record<string, { reason: string; at: string }>> {
    try { return JSON.parse(await this.files.readFile(AUTO_HOLDS_PATH)) as Record<string, { reason: string; at: string }>; } catch { return {}; }
  }

  /** Keep auto mode off a result whose approval was revoked by a change; only the researcher lifts it. */
  async addHold(this: Controller, kind: 'asset' | 'definition', target: string, reason: string): Promise<void> {
    const holds = await this.holds();
    holds[`${kind}:${target}`] = { reason, at: this.now() };
    await this.files.writeFile(AUTO_HOLDS_PATH, JSON.stringify(holds, null, 2) + '\n');
  }

  /** Results marked for re-check because something they rest on changed: node ID → the changed node's ID. */
  async recheckFlags(this: Controller): Promise<Record<string, string>> {
    const flags: Record<string, string> = {};
    for (const [key, hold] of Object.entries(await this.holds())) if (hold.reason.startsWith('recheck:')) flags[key.slice(key.indexOf(':') + 1)] = hold.reason.slice('recheck:'.length);
    return flags;
  }

  /** The researcher read a flagged result again and it still holds. */
  async confirmRecheck(this: Controller, id: string): Promise<void> {
    const holds = await this.holds();
    const key = Object.keys(holds).find((entry) => entry.endsWith(`:${id}`) && holds[entry].reason.startsWith('recheck:'));
    if (!key) return;
    delete holds[key];
    await this.files.writeFile(AUTO_HOLDS_PATH, JSON.stringify(holds, null, 2) + '\n');
    await this.event('recheck_cleared', { id });
  }

  async clearHold(this: Controller, kind: 'asset' | 'definition', target: string): Promise<void> {
    const holds = await this.holds();
    if (!holds[`${kind}:${target}`]) return;
    delete holds[`${kind}:${target}`];
    await this.files.writeFile(AUTO_HOLDS_PATH, JSON.stringify(holds, null, 2) + '\n');
  }

  /** Set the researcher's focus to required results (none clears it); returns the focus now. */
  async setFocus(this: Controller, ids: string[]): Promise<string[]> {
    const state = this.require();
    const required = requiredAssetIds(await this.files.readFile(this.paths.projectMd).catch(() => ''));
    const unknown = ids.filter((id) => !required.includes(id));
    if (unknown.length) throw new Error(`The focus can only name required results; not under required_results: ${unknown.join(', ')}.`);
    if (ids.length) state.focus = [...new Set(ids)]; else delete state.focus;
    await this.save();
    await this.event('focus_set', { ids: state.focus ?? [] });
    return state.focus ?? [];
  }

  async park(this: Controller, assetId: string, reason: string, note?: string): Promise<void> {
    const state = this.require();
    state.parked[assetId] = { reason, at: this.now(), note };
    if (state.autonomy?.deciding === assetId) delete state.autonomy.deciding;
    await this.writeDecision('parked', assetId, note ?? '', { reason });
    await this.save();
    await this.event('parked', { assetId, reason });
  }

  async unpark(this: Controller, assetId: string): Promise<void> {
    const state = this.require();
    delete state.parked[assetId];
    await this.writeDecision('unparked', assetId, 'Unparked by the researcher.');
    await this.save();
    await this.event('unparked', { assetId });
  }

  /** Lift a park; a park that collaborators can see (a decision record) is lifted by a record too. */
  async clearPark(this: Controller, assetId: string, why: string): Promise<void> {
    const entry = this.state?.parked[assetId];
    if (!entry) return;
    delete this.state!.parked[assetId];
    // A park a workflow keeps in local state only was never recorded, so lifting it records nothing (Workflow.localParkReasons).
    if (!workflows().some((workflow) => workflow.localParkReasons?.includes(entry.reason))) await this.writeDecision('unparked', assetId, why);
  }
}
