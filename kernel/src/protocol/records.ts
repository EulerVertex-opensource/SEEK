import { protocols } from './workflows';
import { STORED } from './stored';
import { researchDigest, statementDigest } from './digests';

/**
 * Supporting records (paper v11, App. A): an approval binds acceptance to content and
 * statement digests; it is kept apart from the objects it concerns.
 */

export interface ApprovalRecord {
  /**
   * `remark`: the researcher agreed a remark may appear in the paper; it covers the remark's text, not any result.
   * `package`: the researcher accepted an imported package (target: its alias); `digest` is the package digest and
   * `nodes` holds each result's digests, so every result it covers counts as approved while its content matches.
   * A workflow adds its own record kinds (WorkflowProtocol.approvalRecords), extending ApprovalRecordKinds.
   */
  kind: ApprovalRecordKind; target: string; digest: string; approvedAt: string; source?: string;
  statement?: string; performed_by?: string; base_commit?: string; extension_version?: string;
  /** Only on a package record. */
  package?: string; version?: string; nodes?: Record<string, PackageApprovalNode>;
}
export interface PackageApprovalNode { digest: string; statement: string }
export interface ApprovalFile { version: 1; records: ApprovalRecord[] }

/** What a record approves. The kernel's kinds are here; a workflow adds its own by extending this interface. */
export interface ApprovalRecordKinds { project: true; asset: true; definition: true; remark: true; package: true }
export type ApprovalRecordKind = keyof ApprovalRecordKinds & string;

/** The record kinds the workflows add, with their folders and what their digest covers. */
export function addedRecordKind(kind: string) {
  return protocols().flatMap((protocol) => protocol.approvalRecords ?? []).find((entry) => entry.kind === kind);
}

/** The digest a record of this kind covers; a workflow's kind may cover the statement only (writing what was searched for later keeps it). */
export function approvalDigest(raw: string, kind: ApprovalRecordKind): string {
  // A package record is not compared against one file's digest; its results carry their own (see isApproved).
  if (addedRecordKind(kind)?.digest === 'statement') return statementDigest(raw);
  return researchDigest(raw, kind === 'project' || kind === 'definition' ? kind : 'asset');
}

export function isApproved(records: ApprovalRecord[], kind: ApprovalRecordKind, target: string, raw: string): boolean {
  const digest = approvalDigest(raw, kind);
  if (records.some((record) => record.kind === kind && record.target === target && record.digest === digest)) return true;
  // A result of an imported package is also approved by the package's one record.
  return (kind === 'asset' || kind === 'definition') && records.some((record) => record.kind === 'package' && record.nodes?.[target]?.digest === digest);
}

/**
 * The record that approves a result: its own, else the package record that
 * covers it, presented as a per-result record (digest and statement).
 */
export function approvalRecordOf(records: ApprovalRecord[], kind: 'asset' | 'definition', target: string): ApprovalRecord | undefined {
  const own = records.find((record) => record.kind === kind && record.target === target);
  if (own) return own;
  const pkg = records.find((record) => record.kind === 'package' && record.nodes?.[target]);
  if (!pkg) return undefined;
  const node = pkg.nodes![target];
  return { kind, target, digest: node.digest, statement: node.statement, approvedAt: pkg.approvedAt, source: `package:${pkg.target}`, ...(pkg.performed_by ? { performed_by: pkg.performed_by } : {}) };
}

/** What `verify_node` checks: a definition, or a result taken from a source (a citation or a library result). */
/**
 * What an independent check reads: a definition, a result against its cited source, or a proof as
 * written (one no loop plan produced, such as the researcher's manuscript). `changed`: a re-check of
 * a proof after these dependencies or definitions changed.
 */
export interface NodeCheckTarget { id: string; mode: 'definition' | 'citation' | typeof STORED.evidencePart; changed?: string[] }
