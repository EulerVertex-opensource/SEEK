import * as path from 'path';
import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { ApprovalFile, ApprovalRecord, addedRecordKind, approvalDigest, isApproved } from '../protocol/records';
import { researchDigest, statementDigest } from '../protocol/digests';
import { projectSection, requiredAssetIds } from '../protocol/project';
import { appendProjectRevision, legacyApprovalsPath, readApprovals, writeApprovals } from '../store/ApprovalStore';
import { approvalKind } from './workflows';
import { listNodeFiles } from '../store/registry';
import type { Controller, ValidationResult } from './Controller';
import matter from 'gray-matter';
import { RevisionNode, planReconcile, ImpactPlan } from '../contracts/changeImpact';

/**
 * Approval records: acceptance bound to the content and statement digests (paper v11, §3.4).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Approvals {

  // ---------- approvals ----------

  async approvals(this: Controller): Promise<ApprovalFile> {
    return readApprovals(this.files, this.paths.researchRoot);
  }

  async writeApprovals(this: Controller, file: ApprovalFile): Promise<void> {
    const touched = await writeApprovals(this.files, this.paths.researchRoot, file);
    await this.refreshSnapshot(touched);
  }

  async record(this: Controller, kind: ApprovalRecord['kind'], target: string, raw: string, source: string): Promise<void> {
    const file = await this.approvals();
    const previous = file.records.find((entry) => entry.kind === kind && entry.target === target);
    file.records = file.records.filter((entry) => !(entry.kind === kind && entry.target === target));
    const provenance = await this.provenance();
    const record: ApprovalRecord = { kind, target, digest: approvalDigest(raw, kind), approvedAt: provenance.created_at, source, performed_by: provenance.performed_by };
    if (kind !== 'project') record.statement = statementDigest(raw);
    if (provenance.base_commit) record.base_commit = provenance.base_commit;
    if (provenance.extension_version) record.extension_version = provenance.extension_version;
    file.records.push(record);
    await this.writeApprovals(file);
    if (kind === 'project') await this.recordProjectRevision(raw, record, previous);
  }

  async recordProjectRevision(this: Controller, project: string, record: ApprovalRecord, previous?: ApprovalRecord): Promise<void> {
    const written = await appendProjectRevision(this.files, this.paths.researchRoot, project, record, previous);
    if (!written) return;
    await this.refreshSnapshot([written]);
    await this.event('project_revision', { file: written });
  }

  /** Record digests for nodes that were approved before the loop existed, so validation does not revert them. */
  async adoptExistingApprovals(this: Controller): Promise<string[]> {
    const file = await this.approvals();
    const adopted: string[] = [];
    for (const kind of ['asset', 'definition'] as const) {
      for (const filePath of await listNodeFiles(this.files, this.paths, kind)) {
        const raw = await this.files.readFile(filePath);
        let data: Record<string, any>;
        try { data = parseMarkdown(raw).data; } catch { continue; }
        const id = path.posix.basename(filePath, '.md');
        if (data.status !== 'approved' || file.records.some((record) => record.kind === kind && record.target === id)) continue;
        file.records.push({ kind, target: id, digest: researchDigest(raw, kind), approvedAt: this.now(), source: 'adopted', statement: statementDigest(raw) });
        adopted.push(id);
      }
    }
    const project = await this.files.readFile(this.paths.projectMd).catch(() => '');
    if (project && !file.records.some((record) => record.kind === 'project') && requiredAssetIds(project).length && projectSection(project, 'Main Problem')) {
      // Never adopt project approval silently: the researcher must approve goals once.
    }
    if (adopted.length) { await this.writeApprovals(file); await this.event('approvals_adopted', { adopted }); }
    return adopted;
  }

  async isProjectApproved(this: Controller, project?: string): Promise<boolean> {
    const raw = project ?? await this.files.readFile(this.paths.projectMd).catch(() => '');
    return Boolean(raw) && isApproved((await this.approvals()).records, 'project', 'project', raw);
  }

  /**
   * Researcher approval. Only the extension (a human click, dashboard, or editor)
   * may call this, or auto mode the researcher turned on (source `auto`).
   */
  async approve(this: Controller, kind: ApprovalRecord['kind'], target: string, source: string): Promise<void> {
    if (kind === 'project') {
      const raw = await this.files.readFile(this.paths.projectMd);
      if (!requiredAssetIds(raw).length) throw new Error('Add asset IDs to required_results in project.md before approving the project.');
      await this.record('project', 'project', raw, source);
    } else if (addedRecordKind(kind)) {
      // A record kind a workflow added approves what it covers of the asset (the statement, for a specification); the asset stays draft.
      await this.record(kind, target, await this.files.readFile(`${this.paths.assets}/${target}.md`), source);
    } else {
      if (kind !== 'asset' && kind !== 'definition') throw new Error(`Approval of ${kind} ${target} goes through its own request.`);
      const file = await this.nodeFile(kind, target);
      const raw = await this.files.readFile(file);
      const parsed = parseMarkdown(raw);
      parsed.data.status = 'approved';
      const approved = stringifyMarkdown(parsed.content, parsed.data);
      await this.writeOwned(file, approved);
      await this.record(kind, target, approved, source);
    }
    if (this.state) {
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => kind === 'project' ? item.kind !== 'project'
        : !(item.target === target && (item.kind === kind || (kind === 'asset' && (item.kind === 'citation' || Boolean(approvalKind(item.kind)?.ofAsset))))));
      if (kind === 'asset') await this.clearPark(target, `approved (${source})`);
      await this.save();
    }
    if ((kind === 'asset' || kind === 'definition') && source !== 'auto') await this.clearHold(kind, target);
    await this.event('approved', { kind, target, source });
  }

  /** Record a researcher's approval made in the dashboard or editor (file already says approved). */
  async recordExisting(this: Controller, kind: 'asset' | 'definition', target: string, source: string): Promise<boolean> {
    const file = await this.nodeFile(kind, target);
    if (!(await this.files.exists(file))) return false;
    const raw = await this.files.readFile(file);
    let data: Record<string, any>;
    try { data = parseMarkdown(raw).data; } catch { return false; }
    if (data.status !== 'approved') return false;
    if (isApproved((await this.approvals()).records, kind, target, raw)) return false;
    await this.record(kind, target, raw, source);
    await this.refreshSnapshot([file]);
    await this.clearHold(kind, target);
    if (this.state) {
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => !(item.target === target && (['asset', 'citation', 'definition'].includes(item.kind) || Boolean(approvalKind(item.kind)?.ofAsset))));
      await this.clearPark(target, `approved (${source})`);
      await this.save();
    }
    await this.event('approved', { kind, target, source });
    return true;
  }

  /**
   * Revert approvals that no longer match their digest. When an approved
   * statement or definition changed, everything that rests on it, however
   * indirectly, either goes back to review (rigor "revert") or is marked for
   * re-check and kept from auto mode (rigor "flag").
   */
  async reconcile(this: Controller, changedId?: string, options: { dryRun?: boolean; details?: Array<{ id: string; reason: string }> } = {}): Promise<string[]> {
    const approvals = await this.approvals();
    const nodes = new Map<string, RevisionNode>();
    for (const kind of ['asset', 'definition'] as const) {
      for (const file of await listNodeFiles(this.files, this.paths, kind)) {
        const raw = await this.files.readFile(file);
        try { nodes.set(path.posix.basename(file, '.md'), { kind, file, raw, data: parseMarkdown(raw).data }); } catch { /* skip */ }
      }
    }
    // The change-impact contract plans the reverts and re-check flags; the setting is read only when a statement changed.
    const input = { nodes, records: approvals.records, changedId };
    let planned = planReconcile(input);
    if ('needsPolicy' in planned) planned = planReconcile(input, (await this.loopSettings()).rigor.onDependencyChange);
    const plan = planned as ImpactPlan;
    options.details?.push(...plan.details);
    if (options.dryRun) return plan.reverted;
    for (const effect of plan.effects) {
      if (effect.type === 'revert') {
        await this.files.writeFile(effect.file, effect.raw);
        await this.addHold(effect.kind, effect.id, effect.reason.split(':')[0]);
        await this.event('approval_invalidated', { id: effect.id, reason: effect.reason });
      } else {
        await this.addHold(effect.kind, effect.id, `recheck:${effect.because}`);
        await this.event('recheck_flagged', { id: effect.id, because: effect.because });
      }
    }
    if (plan.reverted.length) { approvals.records = plan.records; await this.writeApprovals(approvals); }
    return plan.reverted;
  }

  /** Agent-agnostic backstop: approved nodes without a verified record are reverted; changed dependencies invalidate dependants. */
  async validateWorkspace(this: Controller, options: { fix?: boolean } = {}): Promise<ValidationResult> {
    const problems: string[] = [];
    const fixed: string[] = [];
    const approvals = await this.approvals();
    for (const kind of ['asset', 'definition'] as const) {
      for (const file of await listNodeFiles(this.files, this.paths, kind)) {
        const raw = await this.files.readFile(file);
        let parsed: matter.GrayMatterFile<string>;
        try { parsed = parseMarkdown(raw); } catch { problems.push(`${file}: invalid YAML`); continue; }
        const id = path.posix.basename(file, '.md');
        if (parsed.data.status !== 'approved') continue;
        if (!isApproved(approvals.records, kind, id, raw)) {
          problems.push(`${file}: status approved without a matching researcher approval record.`);
          if (options.fix) {
            parsed.data.status = 'draft';
            await this.files.writeFile(file, stringifyMarkdown(parsed.content, parsed.data));
            approvals.records = approvals.records.filter((record) => !(record.kind === kind && record.target === id));
            fixed.push(id);
            await this.addHold(kind, id, 'approved_without_record');
            await this.event('approval_invalidated', { id, reason: 'validate' });
          }
        }
      }
    }
    if (fixed.length) await this.writeApprovals(approvals);
    if (options.fix) fixed.push(...await this.reconcile());
    return { problems, fixed };
  }

  /**
   * Re-apply `status: approved` where a researcher's approval record still
   * matches the node's current content. Repairs nodes that a stale driver
   * reverted while their records survived; never approves anything new.
   */
  async restoreApprovals(this: Controller): Promise<string[]> {
    const records = (await this.approvals()).records;
    const restored: string[] = [];
    for (const kind of ['asset', 'definition'] as const) {
      for (const file of await listNodeFiles(this.files, this.paths, kind)) {
        const raw = await this.files.readFile(file);
        let parsed: matter.GrayMatterFile<string>;
        try { parsed = parseMarkdown(raw); } catch { continue; }
        const id = path.posix.basename(file, '.md');
        if (parsed.data.status === 'approved' || !isApproved(records, kind, id, raw)) continue;
        parsed.data.status = 'approved';
        await this.writeOwned(file, stringifyMarkdown(parsed.content, parsed.data));
        restored.push(id);
      }
    }
    // Retire an emptied legacy approvals.json that an old driver may have re-created.
    if (await this.files.exists(legacyApprovalsPath(this.paths.researchRoot))) await this.writeApprovals({ version: 1, records });
    if (this.state && restored.length) {
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => !restored.includes(item.target));
      await this.save();
    }
    if (restored.length) await this.event('approvals_restored', { restored });
    return restored;
  }
}
