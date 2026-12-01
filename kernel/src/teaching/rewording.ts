import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { isApproved } from '../protocol/records';
import { evidenceDigest, statementDigest } from '../protocol/digests';
import { sectionContent, stripManagedBlocks } from '../protocol/sections';
import { EvidenceRevision, REVISIONS_DIR, withEvidence } from '../protocol/revisions';
import { understandingParts } from './understanding';
import { Teaching } from './Teaching';
import { findNodeFile, isLibraryPath } from '../store/registry';
import type { Controller } from '../controller/Controller';
import { WORDS } from '../protocol/vocabulary';
import { evidenceOf, evidenceText } from '../protocol/evidence';

/**
 * Proof rewordings the teaching chat proposes: a new proof version that returns through examination (App. C).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Rewording {

  // ---------- rewordings from the teaching chat ----------

  async removeFile(this: Controller, file: string): Promise<void> {
    if (this.files.deleteFile) await this.files.deleteFile(file);
    else await this.files.writeFile(file, '');
  }

  /** Remarks a rewording proposed before remarks had files of their own: the researcher's, from the teaching chat. */
  async legacyRemarks(this: Controller, assetId: string, text: string): Promise<void> {
    if (!text.trim()) return;
    await this.remarks().add({ target: assetId, title: 'Remarks from the teaching chat', body: text, origin: 'researcher', from: 'teaching' }, { at: this.now() });
    await this.event('remark_added', { assetId, origin: 'researcher', from: 'teaching' });
  }

  /**
   * Apply one rewording the teaching chat proposed (see revisions.ts). Remarks
   * an older proposal carried become a remark file at once. A reworded proof replaces the old one, which its rewrite plan keeps, and the
   * independent check runs on it next, whatever the researcher's check
   * setting. A proposal made against an older version is dropped. Returns
   * true when it started that check.
   */
  async startRevision(this: Controller): Promise<boolean> {
    for (const file of await this.files.listFiles(REVISIONS_DIR, '.json')) {
      let revision: EvidenceRevision | undefined;
      try { revision = JSON.parse(await this.files.readFile(file)) as EvidenceRevision; } catch { revision = undefined; }
      const drop = async (reason: string) => { await this.removeFile(file); await this.event('revision_discarded', { assetId: revision?.id, reason }); };
      if (!revision?.id) { await drop('unreadable'); continue; }
      const nodeFile = (await findNodeFile(this.files, this.paths, 'asset', revision.id)) ?? (await findNodeFile(this.files, this.paths, 'definition', revision.id));
      if (!nodeFile || isLibraryPath(nodeFile, this.paths)) { await drop('no such result in the project'); continue; }
      const raw = await this.files.readFile(nodeFile);
      const parts = understandingParts(raw);
      if (parts.statementDigest !== revision.baseStatement || (revision.proof && parts.evidenceDigest !== revision.baseProof)) { await drop('the result changed after the rewording was proposed'); continue; }
      const parsed = parseMarkdown(raw);
      if (revision.remarks) await this.legacyRemarks(revision.id, revision.remarks);
      if (!revision.proof) { await this.removeFile(file); continue; }
      const wasApproved = parsed.data.status === 'approved' && isApproved((await this.approvals()).records, 'asset', revision.id, raw);
      // The result's evidence, in the form of the workflow it goes through.
      const { heading, words } = evidenceOf(parsed.content, parsed.data.type, await this.workflowChoice());
      // The changed proof is not what the researcher approved: it is a draft again until they accept it.
      const data = { ...parsed.data, status: parsed.data.status === 'approved' ? 'draft' : parsed.data.status };
      const newRaw = stringifyMarkdown(withEvidence(parsed.content, revision.proof, heading), data);
      await this.files.writeFile(nodeFile, newRaw);
      let planId = `${revision.id}_rewording`;
      for (let n = 2; await this.files.exists(`${this.paths.plans}/${planId}.md`); n++) planId = `${revision.id}_rewording_${n}`;
      const previous = stripManagedBlocks(evidenceText(parsed.content)).trim();
      const body = [
        `## Goal\n\nTarget: [${String(parsed.data.title ?? revision.id)}](../assets/${revision.id}.md)\n\nReword the ${words.evidence} as the researcher asked in the teaching chat; the ${WORDS.subject} stays the same.`,
        `## Plan

1. [x] Reword the ${words.evidence} as described under ## Changes.`,
        `## Verification

An independent check of the reworded ${words.evidence} against the statement, as for any ${words.evidence}.`,
        `## Changes\n\n${revision.changes ?? 'Rewording.'}`,
        `## Previous ${words.evidence}\n\n${previous}`,
        `## Outcome\n\nThe reworded ${words.evidence} is in [${String(parsed.data.title ?? revision.id)}](../assets/${revision.id}.md).`,
      ].join('\n\n');
      await this.files.writeFile(`${this.paths.plans}/${planId}.md`, stringifyMarkdown(`\n${body}\n`, {
        type: 'plan', title: `Reworded ${words.evidence} of ${String(parsed.data.title ?? revision.id)}`, status: 'succeeded', target_asset: revision.id, purpose: 'rewrite', inspired_by: [], tags: [],
        proof_digest: evidenceDigest(newRaw), statement_digest: statementDigest(newRaw), dependency_digests: await this.dependencyDigests(data) ?? {},
        rewrites_proof_digest: parts.evidenceDigest, ...(wasApproved ? { was_approved: true } : {}),
      }));
      await this.removeFile(file);
      await this.event('revision_started', { assetId: revision.id, planId });
      // The revised version goes through its workflow's independent check (Workflow.checkRevision).
      const workflow = await this.workflowFor(parsed.data.type);
      if (workflow?.checkRevision) await workflow.checkRevision.call(this, revision.id, planId);
      else await this.setStage('select', { assetId: undefined, planId: undefined });
      return true;
    }
    return false;
  }

  /** A confirmed rewording: the researcher's understanding moves to the wording they asked for (and remarks an older rewording plan carried become a remark file). */
  async finishRewrite(this: Controller, assetId: string, planContent: string, planData: Record<string, any>, assetRaw: string): Promise<void> {
    if (/^## Remarks to add[ \t]*$/m.test(planContent)) {
      const remarks = sectionContent(planContent, 'Remarks to add');
      if (remarks !== '(remove the remarks)') await this.legacyRemarks(assetId, remarks);
    }
    await new Teaching(this.files, this.paths).carryMark(assetId, String(planData.rewrites_proof_digest ?? ''), assetRaw, this.now());
  }

  /** A rejected rewording: the previous proof comes back (approved again when it was), and the rewrite plan is abandoned, not counted as a failed attempt. */
  async rejectRewrite(this: Controller, assetId: string, planId: string): Promise<string> {
    const planFile = `${this.paths.plans}/${planId}.md`;
    const plan = parseMarkdown(await this.files.readFile(planFile));
    const file = `${this.paths.assets}/${assetId}.md`;
    const asset = parseMarkdown(await this.files.readFile(file));
    const { heading, words } = evidenceOf(asset.content, asset.data.type, await this.workflowChoice());
    const restored = { content: withEvidence(asset.content, sectionContent(plan.content, `Previous ${words.evidence}`), heading), data: { ...asset.data } };
    const approvedAgain = plan.data.was_approved === true && isApproved((await this.approvals()).records, 'asset', assetId, stringifyMarkdown(restored.content, { ...restored.data, status: 'approved' }));
    if (approvedAgain) restored.data.status = 'approved';
    await this.writeOwned(file, stringifyMarkdown(restored.content, restored.data));
    plan.data.status = 'abandoned';
    delete plan.data.verified_proof_digest;
    const content = `${plan.content.trimEnd()}\n\n## Failure\n\nThe independent check rejected the reworded ${words.evidence}; ## Verdict names the step. The previous ${words.evidence} was restored.\n`;
    await this.writeOwned(planFile, stringifyMarkdown(content, plan.data));
    await this.event('revision_rejected', { assetId, planId });
    return `The reworded ${words.evidence} of ${assetId} did not pass the independent check (## Verdict in ${planId}); the previous ${words.evidence} is back${approvedAgain ? ' and still approved' : ''}. Tell the researcher in one line, naming the step; the teaching chat shows the verdict. Continue with next.`;
  }

}
