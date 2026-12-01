/**
 * Version-bound review (paper v11, §3.4, Table 2): a verdict or an approval concerns the version
 * examined, not every later version of the same object. These helpers compare the statement
 * digests a record was stamped with against the current ones.
 */

/** The stamped digests equal the current ones exactly: same dependencies, same statements. */
export function sameDigests(stamped: unknown, current: Record<string, string>): boolean {
  if (!stamped || typeof stamped !== 'object' || Array.isArray(stamped)) return false;
  const entries = Object.entries(stamped as Record<string, unknown>);
  return entries.length === Object.keys(current).length && entries.every(([id, digest]) => current[id] === digest);
}

/** The dependencies whose statement digest differs from the one stamped (added, removed, or changed). */
export function changedDigests(stamped: unknown, current: Record<string, string>): string[] {
  const old = stamped && typeof stamped === 'object' && !Array.isArray(stamped) ? stamped as Record<string, unknown> : {};
  return [...new Set([...Object.keys(old), ...Object.keys(current)])].filter((id) => old[id] !== current[id]).sort();
}

/**
 * Holds an agent's re-check may lift: something the result rests on changed. A change to the
 * result itself, or an approval without a record, stays with the researcher (App. B).
 */
export function isLiftableHold(reason: string): boolean {
  return reason === 'dependency_changed' || reason.startsWith('recheck:');
}
