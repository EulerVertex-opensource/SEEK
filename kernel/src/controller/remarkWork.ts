import { parseMarkdown } from '../protocol/frontmatter';
import { RemarkInput, Remarks } from '../store/Remarks';
import { Remark, RemarkFrom, isRemarkChecked, remarkReferenceProblems } from '../protocol/remarks';
import { listNodeFiles } from '../store/registry';
import type { Controller } from './Controller';

/**
 * Remarks: annotations for people, never claims a result relies on.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class RemarkWork {

  // ---------- remarks ----------

  /** Remarks on results (see protocol/remarks.ts); outside the stage change set, so writing one never disturbs a stage. */
  remarks(this: Controller): Remarks { return new Remarks(this.files, this.paths); }

  /** Add a remark; one the loop writes must be on the result it is working on. */
  /** Add a remark; one the loop writes must be on the result it is working on. `link` is the chat link to it (it opens the result's dashboard page). */
  async addRemark(this: Controller, input: RemarkInput): Promise<Remark & { link: string }> {
    const state = this.state;
    const remarks = this.remarks();
    const remark = await remarks.add(input, { at: this.now(), loop: { running: state?.status === 'running', assetId: state?.current.assetId, stageStartedAt: state?.current.stageStartedAt } });
    await this.event('remark_added', { assetId: input.target, remarkId: remark.id, origin: input.origin, from: input.from });
    return { ...remark, link: await remarks.link(remark) };
  }

  async editRemark(this: Controller, id: string, changes: { title?: string; body?: string; anchor?: string }, by: RemarkFrom): Promise<Remark> {
    const remark = await this.remarks().edit(id, changes, by, this.now());
    await this.event('remark_edited', { assetId: remark.target, remarkId: id, from: by });
    return remark;
  }

  /**
   * The researcher agrees a remark may appear in the paper, as written. Only the
   * extension calls this (a click in the dashboard); an edit afterwards needs a
   * new approval. It approves the remark's text, never a result.
   */
  async approveRemark(this: Controller, id: string, source: string): Promise<void> {
    let remark = await this.remarks().get(id);
    if (remark.status !== 'active') throw new Error(`${id} is archived; restore it before approving it for the paper.`);
    // Approving a remark for the paper means the researcher read it: an agent's counts as checked too.
    if (!isRemarkChecked(remark)) remark = await this.remarks().check(id, this.now());
    await this.record('remark', id, await this.files.readFile(remark.file), source);
    await this.event('remark_approved', { assetId: remark.target, remarkId: id, source });
  }

  /** The researcher read an agent's remark and agrees with it as worded now (the dashboard only). An edit afterwards unchecks it. */
  async checkRemark(this: Controller, id: string, source: string): Promise<void> {
    const remark = await this.remarks().check(id, this.now());
    await this.event('remark_checked', { assetId: remark.target, remarkId: id, source });
  }

  /** Remark files that are malformed or name no target, and nodes whose relations name a remark. */
  async remarkProblems(this: Controller, targets: ReadonlySet<string>): Promise<string[]> {
    const remarks = this.remarks();
    const problems = await remarks.problems(targets);
    const ids = new Set((await remarks.all()).map((remark) => remark.id));
    if (!ids.size) return problems;
    for (const kind of ['asset', 'definition'] as const) {
      for (const file of await listNodeFiles(this.files, this.paths, kind)) {
        try { problems.push(...remarkReferenceProblems(file, parseMarkdown(await this.files.readFile(file)).data, ids)); } catch { /* reported elsewhere */ }
      }
    }
    for (const folder of [this.paths.ideas, this.paths.plans]) {
      for (const file of await this.files.listFiles(folder)) {
        try { problems.push(...remarkReferenceProblems(file, parseMarkdown(await this.files.readFile(file)).data, ids)); } catch { /* reported elsewhere */ }
      }
    }
    return problems;
  }

  async restoreRemark(this: Controller, id: string, by: RemarkFrom): Promise<Remark> {
    const remark = await this.remarks().restore(id, by, this.now());
    await this.event('remark_restored', { assetId: remark.target, remarkId: id, from: by });
    return remark;
  }

  async archiveRemark(this: Controller, id: string, by: RemarkFrom): Promise<Remark> {
    const remark = await this.remarks().archive(id, by, this.now());
    await this.event('remark_archived', { assetId: remark.target, remarkId: id, from: by });
    return remark;
  }
}
