import { Selection } from '@seek/kernel/controller/support';
import { DecisionInfo } from '@seek/kernel/store/ResearchRecords';
import { findNodeFile, isLibraryPath } from '@seek/kernel/store/registry';
import { sectionContent, stripManagedBlocks, hasSection } from '@seek/kernel/protocol/sections';
import { isCited } from '@seek/kernel/protocol/schema';
import { withEvidence } from '@seek/kernel/protocol/revisions';
import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import { isProofTarget } from './binding';
import type { Controller } from '@seek/kernel/controller/Controller';
import { evidenceText } from '@seek/kernel/protocol/evidence';
import { evidenceDigest } from '@seek/kernel/protocol/digests';

/**
 * Repairing the researcher’s own proofs: a gap an independent check found is closed by a repair plan
 * that keeps their argument; a failed repair restores their proof as written.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Repair {

  // ---------- the researcher's own results: intake and repair ----------

  /** Whether the researcher asked the loop to fill the gaps in their own proof of this result. */
  async repairConsent(this: Controller, assetId: string, decisions?: DecisionInfo[]): Promise<boolean> {
    return (decisions ?? await this.decisions()).some((item) => item.kind === 'repair_request' && item.target === assetId);
  }

  /**
   * What a result whose proof the researcher asked the loop to complete needs next: a check of the
   * proof as written when this version has none, a repair plan when the check found a gap. A proof a
   * loop plan wrote (a repair among them) goes the usual way, and so does one the check confirmed.
   */
  async repairWork(this: Controller, assetId: string, raw: string, decisions?: DecisionInfo[]): Promise<Selection | undefined> {
    if (!(await this.repairConsent(assetId, decisions))) return undefined;
    let content: string;
    try { content = parseMarkdown(raw).content; } catch { return undefined; }
    if (!evidenceText(content) || (await this.vouchingPlans(assetId, raw)).length) return undefined;
    const verdict = await this.nodeVerdict({ id: assetId, mode: 'proof' }, raw);
    if (!verdict) return { stage: 'verify_node', node: { id: assetId, mode: 'proof' } };
    if (verdict.reason !== 'rejected') return undefined;
    return { stage: 'plan', assetId, repair: verdict.text.trim() || 'the independent check rejected the proof as written.' };
  }

  /** The gap a pending repair plan closes, or undefined for any other plan. */
  async repairGapOf(this: Controller, planId: string): Promise<string | undefined> {
    try {
      const plan = parseMarkdown(await this.files.readFile(`${this.paths.plans}/${planId}.md`));
      return plan.data.purpose === 'repair' ? sectionContent(plan.content, 'Gap') || 'see ## Gap in the plan.' : undefined;
    } catch { return undefined; }
  }

  /** A plan written to repair the researcher's proof keeps that proof as written, and the gap it closes. */
  async markRepairPlan(this: Controller, planId: string, assetRaw: string, gap: string): Promise<void> {
    const file = `${this.paths.plans}/${planId}.md`;
    const plan = parseMarkdown(await this.files.readFile(file));
    const previous = stripManagedBlocks(sectionContent(parseMarkdown(assetRaw).content, 'Proof')).trim();
    let content = plan.content.trimEnd();
    if (!hasSection(content, 'Gap')) content += `\n\n## Gap\n\n${gap}`;
    if (!hasSection(content, 'Previous proof')) content += `\n\n## Previous proof\n\n${previous}`;
    await this.writeOwned(file, stringifyMarkdown(`${content}\n`, { ...plan.data, purpose: 'repair', repairs_proof_digest: evidenceDigest(assetRaw) }));
  }

  /** A failed repair leaves the researcher's proof as they wrote it, for the next attempt to start from. */
  async restoreRepairedProof(this: Controller, assetId: string, planContent: string): Promise<void> {
    const previous = sectionContent(planContent, 'Previous proof');
    if (!previous) return;
    const file = `${this.paths.assets}/${assetId}.md`;
    const asset = parseMarkdown(await this.files.readFile(file));
    if (stripManagedBlocks(sectionContent(asset.content, 'Proof')).trim() === previous.trim()) return;
    await this.writeOwned(file, stringifyMarkdown(withEvidence(asset.content, previous, 'Proof'), asset.data));
  }

  /**
   * The researcher asks the loop to complete their own proofs of these results: each is checked as
   * written, and a gap the check finds is repaired by a plan that keeps the rest of their argument.
   * Never automatic: the agent runs this only when the researcher asks. Returns the message for the agent.
   */
  async requestRepair(this: Controller, ids: string[]): Promise<string> {
    const asked: string[] = [];
    const skipped: string[] = [];
    const choice = await this.workflowChoice();
    for (const id of [...new Set(ids)]) {
      const file = await findNodeFile(this.files, this.paths, 'asset', id);
      const raw = file ? await this.files.readFile(file).catch(() => '') : '';
      let data: Record<string, any> = {};
      try { data = raw ? parseMarkdown(raw).data : {}; } catch { data = {}; }
      if (!file || !raw || isLibraryPath(file, this.paths)) { skipped.push(`${id} (no such result in the project)`); continue; }
      if (data.status !== 'draft' || !isProofTarget(data.type, choice) || isCited(data.source)) { skipped.push(`${id} (not a draft result the loop proves)`); continue; }
      if (await this.repairConsent(id)) { asked.push(id); continue; }
      await this.writeDecision('repair_request', id, `The researcher asked the loop to check their proof of ${id} and fill the gaps the check finds, keeping the rest of their argument.`);
      await this.event('repair_requested', { assetId: id });
      asked.push(id);
    }
    if (!asked.length) throw new Error(`Nothing to repair: ${skipped.join('; ')}.`);
    return `The loop will check ${asked.join(', ')} as written and repair the gaps it finds${skipped.length ? `; skipped ${skipped.join('; ')}` : ''}.`;
  }
}
