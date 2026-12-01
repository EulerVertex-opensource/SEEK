import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { PackageApprovalNode, isApproved } from '../protocol/records';
import { researchDigest, statementDigest } from '../protocol/digests';
import { packageProblemsIn } from '../library/PackageService';
import { PackageLock, lockPath, parseLock, vendoredPath } from '../library/packages';
import { ResultKind, findNodeFile, locateNodeFile } from '../store/registry';
import type { Controller } from './Controller';

/**
 * Imported Library packages: version-pinned, checked by file digests, accepted as a whole (App. C).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class ImportedPackages {

  // ---------- imported packages ----------

  async packageLock(this: Controller, alias: string): Promise<PackageLock> {
    const file = lockPath(this.paths.library, alias);
    return parseLock(await this.files.readFile(file), file);
  }

  /** The alias of the imported package a result belongs to, if any. */
  async importedPackageOf(this: Controller, kind: ResultKind, id: string): Promise<string | undefined> {
    const file = await findNodeFile(this.files, this.paths, kind, id);
    const location = file ? locateNodeFile(file, this.paths) : undefined;
    if (location?.origin !== 'library' || !location.collection) return undefined;
    return await this.files.exists(lockPath(this.paths.library, location.collection)) ? location.collection : undefined;
  }

  async packageReason(this: Controller, alias: string): Promise<string> {
    const lock = await this.packageLock(alias).catch(() => undefined);
    if (!lock) return `Imported package ${alias}: accept it once to use its results as known.`;
    const count = Object.keys(lock.nodes).length;
    return `Imported package ${lock.package} ${lock.version} (${count} result${count === 1 ? '' : 's'} and definition${count === 1 ? '' : 's'} in ${this.paths.library}/${alias}): accept it once to use them as known.`;
  }

  async packageProblemsFor(this: Controller, alias: string): Promise<string[]> {
    const prefix = `${this.paths.library}/${alias}/`;
    return (await packageProblemsIn(this.files, this.paths)).filter((problem) => problem.startsWith(prefix));
  }

  /** Whether an imported package is accepted, and which of its results its record does not (or no longer) cover. */
  async packageStatus(this: Controller, alias: string): Promise<{ approved: boolean; pending: string[]; version?: string; approvedVersion?: string }> {
    const lock = await this.packageLock(alias);
    const records = (await this.approvals()).records;
    const record = records.find((item) => item.kind === 'package' && item.target === alias);
    const pending: string[] = [];
    for (const [id, node] of Object.entries(lock.nodes)) {
      const raw = await this.files.readFile(vendoredPath(this.paths.library, alias, node.kind, id)).catch(() => '');
      let status: unknown;
      try { status = raw ? parseMarkdown(raw).data.status : undefined; } catch { status = undefined; }
      if (!raw || status !== 'approved' || !isApproved(records, node.kind, id, raw)) pending.push(id);
    }
    return { approved: !pending.length, pending, version: lock.version, ...(record?.version ? { approvedVersion: record.version } : {}) };
  }

  /**
   * The researcher accepts an imported package: every result in it becomes
   * approved under one record holding each result's digests. Only the
   * extension (a human click), the researcher's terminal, or auto mode calls this.
   */
  async approvePackage(this: Controller, alias: string, source: string): Promise<string[]> {
    const lock = await this.packageLock(alias);
    const problems = await this.packageProblemsFor(alias);
    if (problems.length) throw new Error(`Cannot accept package ${alias}; it no longer matches its lockfile:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
    const nodes: Record<string, PackageApprovalNode> = {};
    for (const [id, node] of Object.entries(lock.nodes)) {
      const file = vendoredPath(this.paths.library, alias, node.kind, id);
      const parsed = parseMarkdown(await this.files.readFile(file));
      if (parsed.data.status !== 'approved') {
        parsed.data.status = 'approved';
        await this.writeOwned(file, stringifyMarkdown(parsed.content, parsed.data));
      }
      const raw = await this.files.readFile(file);
      nodes[id] = { digest: researchDigest(raw, node.kind), statement: statementDigest(raw) };
    }
    const file = await this.approvals();
    // The package record replaces earlier ones and any per-result records of its results.
    file.records = file.records.filter((record) => !(record.kind === 'package' && record.target === alias) && !((record.kind === 'asset' || record.kind === 'definition') && lock.nodes[record.target]));
    const provenance = await this.provenance();
    file.records.push({
      kind: 'package', target: alias, digest: lock.digest, approvedAt: provenance.created_at, source, performed_by: provenance.performed_by,
      ...(provenance.base_commit ? { base_commit: provenance.base_commit } : {}), ...(provenance.extension_version ? { extension_version: provenance.extension_version } : {}),
      package: lock.package, version: lock.version, nodes,
    });
    await this.writeApprovals(file);
    const ids = Object.keys(lock.nodes);
    if (this.state) {
      this.state.approvalQueue = this.state.approvalQueue.filter((item) => !(item.kind === 'package' && item.target === alias) && !ids.includes(item.target));
      await this.save();
    }
    if (source !== 'auto') for (const [id, node] of Object.entries(lock.nodes)) await this.clearHold(node.kind, id);
    await this.event('approved', { kind: 'package', target: alias, source, version: lock.version });
    return ids;
  }

}
