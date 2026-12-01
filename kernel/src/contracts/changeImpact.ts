import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { researchDigest, statementDigest } from '../protocol/digests';
import { ApprovalRecord, approvalRecordOf } from '../protocol/records';
import { evidenceText } from '../protocol/evidence';

/**
 * Change-aware integration (paper v11, §3.5 and Table 2; App. B "Revision and Pending Obligations").
 *
 * - A version is accepted: acceptance is bound to that content. When approved content changes,
 *   reconciliation invalidates the acceptance (`content_changed`).
 * - A statement or Declaration changes: the declared uses are reconsidered. Everything that rests
 *   on it through `depends_on` or `uses_definitions`, however indirectly, either returns to draft
 *   (Careful, rigor `revert`) or receives a re-check flag and keeps its approval (Fast, `flag`).
 *   Traversal follows declared links only.
 *
 * Pure: it reads a snapshot and returns the effects in the order the controller applies them.
 */

export type ChangePolicy = 'revert' | 'flag';

export interface RevisionNode { kind: 'asset' | 'definition'; file: string; raw: string; data: Record<string, any> }

export type ImpactEffect =
  /** Write `raw` (status draft) to `file`, hold the result for the researcher, and record the invalidation. */
  | { type: 'revert'; id: string; kind: 'asset' | 'definition'; file: string; raw: string; reason: string }
  /** Hold the result for a re-check because `because` changed; its approval stays. */
  | { type: 'flag'; id: string; kind: 'asset' | 'definition'; because: string };

export interface ImpactPlan {
  effects: ImpactEffect[];
  /** The approval records after the reverts; written back when anything was reverted. */
  records: ApprovalRecord[];
  reverted: string[];
  details: Array<{ id: string; reason: string }>;
}

/** Everything that rests on `id`: results through depends_on or uses_definitions, definitions through depends_on. */
export function downstreamOf(nodes: ReadonlyMap<string, RevisionNode>, id: string): string[] {
  const found = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const current = queue.shift()!;
    for (const [otherId, other] of nodes) {
      if (found.has(otherId) || otherId === id) continue;
      const uses = [...(Array.isArray(other.data.depends_on) ? other.data.depends_on : []), ...(other.kind === 'asset' && Array.isArray(other.data.uses_definitions) ? other.data.uses_definitions : [])];
      if (uses.includes(current)) { found.add(otherId); queue.push(otherId); }
    }
  }
  return [...found];
}

/**
 * Plan a reconciliation over `nodes` (every asset and definition by ID) against the approval
 * `records`. `changedId` limits the check to one node. Without a `policy`, planning stops at the
 * first statement change and reports `needsPolicy`, so the caller reads the setting only when a
 * statement changed, as the loop always has.
 */
export function planReconcile(
  input: { nodes: ReadonlyMap<string, RevisionNode>; records: readonly ApprovalRecord[]; changedId?: string },
  policy?: ChangePolicy,
): ImpactPlan | { needsPolicy: true } {
  const nodes = new Map([...input.nodes].map(([id, node]) => [id, { ...node }]));
  let records: ApprovalRecord[] = structuredClone(input.records as ApprovalRecord[]);
  const effects: ImpactEffect[] = [];
  const reverted: string[] = [];
  const details: Array<{ id: string; reason: string }> = [];

  const revert = (id: string, reason: string) => {
    const node = nodes.get(id);
    if (!node || node.data.status !== 'approved') return;
    const parsed = parseMarkdown(node.raw);
    parsed.data.status = 'draft';
    node.raw = stringifyMarkdown(parsed.content, parsed.data);
    node.data = parsed.data;
    records = records.filter((record) => !(record.kind === node.kind && record.target === id));
    // A package record stops covering the changed result; the rest of the package stays approved.
    for (const record of records) if (record.kind === 'package' && record.nodes?.[id]) delete record.nodes[id];
    reverted.push(id);
    details.push({ id, reason });
    effects.push({ type: 'revert', id, kind: node.kind, file: node.file, raw: node.raw, reason });
  };
  /** Mark for re-check: an approved result, or a draft with a written proof, that rests on something changed. */
  const flag = (id: string, because: string) => {
    const node = nodes.get(id);
    if (!node || !(node.data.status === 'approved' || (node.kind === 'asset' && evidenceText(parseMarkdown(node.raw).content)))) return;
    details.push({ id, reason: `recheck:${because}` });
    effects.push({ type: 'flag', id, kind: node.kind, because });
  };

  const candidates = input.changedId ? [input.changedId] : [...nodes.keys()];
  for (const id of candidates) {
    const node = nodes.get(id);
    if (!node || node.data.status !== 'approved') continue;
    const record = approvalRecordOf(records, node.kind, id);
    if (!record) continue; // approved without a record: handled by validateWorkspace (agent) or recorded by the extension (human)
    if (record.digest !== researchDigest(node.raw, node.kind)) revert(id, 'content_changed');
    if (record.statement && record.statement !== statementDigest(node.raw)) {
      if (!policy) return { needsPolicy: true };
      for (const otherId of downstreamOf(nodes, id)) {
        if (policy === 'revert') revert(otherId, `dependency_changed:${id}`);
        else flag(otherId, id);
      }
    }
  }
  return { effects, records, reverted, details };
}
