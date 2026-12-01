import { parseMarkdown, stringifyMarkdown } from '@seek/kernel/protocol/frontmatter';
import type { Provenance } from '@seek/kernel/store/ResearchRecords';

/**
 * Falsification checks: the shared records of a counterexample search that found nothing, or of a
 * candidate counterexample that was rejected. The loop writes them; a check covers the statement it
 * was made against.
 */

function clean<T extends Record<string, unknown>>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T;
}

/** A falsification check as read. */
export interface CheckInfo { id: string; target: string; outcome: string; statementDigest?: string; createdAt?: string; performedBy?: string }

export function parseCheck(id: string, raw: string): CheckInfo | undefined {
  let data: Record<string, any>;
  try { data = parseMarkdown(raw).data; } catch { return undefined; }
  if (data.type !== 'falsification_check' || typeof data.target_asset !== 'string') return undefined;
  return { id, target: data.target_asset, outcome: String(data.outcome ?? ''), statementDigest: data.statement_digest, createdAt: data.created_at, performedBy: data.performed_by };
}

/** Add the loop-owned fields to an agent-written check: which statement it checked, by whom, on which commit. */
export function stampCheck(raw: string, statement: string, provenance: Provenance): string {
  const parsed = parseMarkdown(raw);
  return stringifyMarkdown(parsed.content, clean({ ...parsed.data, statement_digest: statement, ...provenance }));
}

export function checkMarkdown(target: string, outcome: 'no_counterexample_found' | 'counterexample_rejected', cases: string, limitations: string, statement: string, provenance: Provenance): string {
  return stringifyMarkdown(`\n## Cases checked\n\n${cases.trim()}\n\n## Limitations\n\n${limitations.trim()}\n`, clean({
    type: 'falsification_check', title: `Falsification check: ${target}`, target_asset: target, outcome, statement_digest: statement, ...provenance,
  }));
}

