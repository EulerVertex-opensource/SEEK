import { findNodeFile } from '../store/registry';
import { parseMarkdown } from '../protocol/frontmatter';
import type { Controller } from './Controller';
import { LoopStage, FrozenInput, LoopState } from './state';
import { statementDigest, evidenceDigest, researchDigest } from '../protocol/digests';
import { stageSpec } from './stages';
import type { FreezeInputs } from './stages/types';
import { STORED } from '../protocol/stored';

/**
 * What a stage works from, frozen when it begins, so a verdict covers exactly the versions it examined
 * (version-bound review, paper v11 §3.4). An input that changes before the report voids the work.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class FrozenInputs {

  // ---------- frozen stage inputs ----------

  /** The digest of one part of a node file as it is now; '' when the file is missing or does not parse. */
  async inputDigest(this: Controller, file: string, part: FrozenInput['part'], kind: FrozenInput['kind']): Promise<string> {
    const raw = await this.files.readFile(file).catch(() => '');
    if (!raw.trim()) return '';
    try { return part === 'statement' ? statementDigest(raw) : part === STORED.evidencePart ? evidenceDigest(raw) : researchDigest(raw, kind); } catch { return ''; }
  }

  /**
   * What a stage works from, frozen as the stage begins: what the stage declares (StageSpec.freeze),
   * typically the result's own statement (and its proof, for a proof check), and the statements of
   * the results and definitions it rests on. Undefined for a stage whose outcome rests on nothing frozen.
   */
  async freezeInputs(this: Controller, stage: LoopStage, current: LoopState['current']): Promise<FrozenInput[] | undefined> {
    const freeze = stageSpec(stage)?.freeze;
    if (!freeze) return undefined;
    const inputs: FrozenInput[] = [];
    const add = async (kind: FrozenInput['kind'], id: string, part: FrozenInput['part']) => {
      const file = (await findNodeFile(this.files, this.paths, kind, id)) ?? await this.nodeFile(kind, id);
      inputs.push({ id, kind, file, part, digest: await this.inputDigest(file, part, kind) });
    };
    const result = async (id: string, parts: Array<Exclude<FrozenInput['part'], 'node'>>) => {
      const file = (await findNodeFile(this.files, this.paths, 'asset', id)) ?? await this.nodeFile('asset', id);
      let data: Record<string, any> = {};
      try { data = parseMarkdown(await this.files.readFile(file)).data; } catch { /* missing or unparsable: frozen as '' below */ }
      for (const part of parts) await add('asset', id, part);
      for (const dep of Array.isArray(data.depends_on) ? data.depends_on : []) await add('asset', String(dep), 'statement');
      for (const definition of Array.isArray(data.uses_definitions) ? data.uses_definitions : []) await add('definition', String(definition), 'statement');
    };
    const helpers: FreezeInputs = { add, result, inputs };
    return freeze.call(this, current, helpers);
  }

  /**
   * What the current stage's target rests on that changed since the stage began. The target itself is
   * left out: a change to the result under check is the stage rules' business (the checker may not edit
   * it), and its frozen digests serve only to stamp the verdict on the version that was checked.
   */
  async inputDrift(this: Controller): Promise<FrozenInput[]> {
    const state = this.state;
    const inputs = state?.current.inputs;
    const spec = state ? stageSpec(state.stage) : undefined;
    if (!state || !inputs?.length || !spec?.freeze) return [];
    const target = spec.frozenTarget ? spec.frozenTarget(state.current) : state.current.assetId;
    return this.changedInputs(inputs.filter((input) => input.id !== target));
  }

  /** The frozen statement digests of what `id` rests on, as a proof's dependency_digests; undefined when one was missing. */
  frozenDependencies(this: Controller, id: string, inputs = this.state?.current.inputs): Record<string, string> | undefined {
    if (!inputs) return undefined;
    const deps = inputs.filter((input) => input.id !== id && input.part === 'statement');
    if (deps.some((input) => !input.digest)) return undefined;
    return Object.fromEntries(deps.map((input) => [input.id, input.digest]));
  }

  /** The frozen digest of one part of the stage's own target, if the stage froze it. */
  frozenPart(this: Controller, id: string, part: FrozenInput['part']): string | undefined {
    return this.state?.current.inputs?.find((input) => input.id === id && input.part === part)?.digest;
  }

  /**
   * Something the stage worked from changed before its report (the researcher edited it, a sync
   * brought it, another chat changed it). The work covered the earlier version only: an execution
   * is set aside (not a failed approach) and the result is planned anew; a check's verdict is set
   * aside and the check runs again on the current version. The change itself is never undone.
   */
  async afterInputDrift(this: Controller, drift: FrozenInput[]): Promise<string> {
    const state = this.require();
    const stage = state.stage;
    const assetId = state.current.assetId;
    const names = [...new Set(drift.map((input) => input.id))];
    const list = names.join(', ');
    const notOurs = `This is someone else's change: do not revert ${names.length > 1 ? 'them' : 'it'}.`;
    await this.event('inputs_changed', { stage, assetId, planId: state.current.planId, changed: drift.map((input) => `${input.id}#${input.part}`) });
    // The stage undoes what it started and says what follows; a check sets its verdict aside and runs again.
    const handled = await stageSpec(stage)?.afterDrift?.call(this, { state, names, list, notOurs });
    if (handled !== undefined) return handled;
    await this.setStage(stage, {});
    return `${list} changed during the check, so its verdict covers only the earlier version and is set aside. Check again against the current version: run next for the fresh context. ${notOurs}`;
  }

  /** A verdict written into a file (a candidate's or a counterexample's) stays under another heading, so it cannot pass for the next check's. */
  async setAsideVerdictIn(this: Controller, file: string, heading = 'Verdict'): Promise<void> {
    const raw = await this.files.readFile(file).catch(() => '');
    const pattern = new RegExp(`^## ${heading}[ \\t]*$`, 'gm');
    if (!raw || !new RegExp(pattern.source, 'm').test(raw)) return;
    await this.writeOwned(file, raw.replace(pattern, `## Earlier ${heading.toLowerCase()}`));
  }

  /** The frozen inputs whose file no longer has the frozen digest. */
  async changedInputs(this: Controller, inputs: FrozenInput[]): Promise<FrozenInput[]> {
    const changed: FrozenInput[] = [];
    for (const input of inputs) if (await this.inputDigest(input.file, input.part, input.kind) !== input.digest) changed.push(input);
    return changed;
  }
}
