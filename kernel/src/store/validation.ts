import * as path from 'path';
import type matter from 'gray-matter';
import { parseMarkdown } from '../protocol/frontmatter';
import { NodeKind } from '../protocol/families';
import { nodeProblems } from '../protocol/schema';
import { hasSection, sectionContent, statementPart, stripManagedBlocks } from '../protocol/sections';
import { protocols } from '../protocol/workflows';
import type { EvidenceWords } from '../protocol/domain';
import { LIBRARY_PREFIX, isLibraryId, locateNodeFile } from './registry';
import { ResearchFolders } from './files';

export function statementIncomplete(body: string): boolean {
  const statement = stripManagedBlocks(statementPart(body));
  return !statement.trim() || /Write the .* here\.|Describe the .* here\./.test(statement);
}

/**
 * Validate one research Markdown file. By default it applies the rules for a
 * file the agent wrote; `committed` accepts researcher-approved nodes and the
 * loop-written shared records, for whole-workspace checks after a pull.
 */
export function validateResearchFile(filePath: string, raw: string, folders: ResearchFolders, paperIds: Set<string>, options: { committed?: boolean; planEvidence?: (targetAsset: unknown) => EvidenceWords } = {}): void {
  if (!filePath.endsWith('.md')) throw new Error(`Research file must be Markdown: ${filePath}`);
  let parsed: matter.GrayMatterFile<string>;
  try { parsed = parseMarkdown(raw); } catch (error) { throw new Error(`${filePath}: invalid YAML frontmatter (${String(error)})`); }
  const { data, content } = parsed;
  const id = path.posix.basename(filePath, '.md');
  if (!/^[a-z][a-z0-9_]*$/.test(id)) throw new Error(`Invalid node ID: ${id}`);
  if (typeof data.title !== 'string' || !data.title.trim()) throw new Error(`${id}: title is required.`);
  const folder = path.posix.dirname(filePath);
  const location = folders.library ? locateNodeFile(filePath, { assets: folders.assets, definitions: folders.definitions, library: folders.library }) : undefined;
  if (location?.origin === 'library' && !isLibraryId(id)) throw new Error(`${filePath}: library node IDs must start with ${LIBRARY_PREFIX}.`);
  if (location?.origin === 'project' && isLibraryId(id)) throw new Error(`${filePath}: the ${LIBRARY_PREFIX} prefix is reserved for library nodes.`);
  const kind: NodeKind | undefined = location?.kind ?? (folder === folders.assets ? 'asset' : folder === folders.definitions ? 'definition' : folder === folders.ideas ? 'idea' : folder === folders.plans ? 'plan' : undefined);
  if (kind) {
    const problems = nodeProblems(kind, id, data, content, { allowApproved: options.committed, paperIds, ...(kind === 'plan' && options.planEvidence ? { planEvidence: options.planEvidence(data.target_asset) } : {}) });
    if (kind === 'asset' && !problems.length && data.status === 'draft' && statementIncomplete(content)) problems.push(`${id}: asset statement is incomplete.`);
    if (problems.length) throw new Error(problems[0]);
  } else if ((folders.checks && folder === folders.checks) || (folders.candidates && folder === folders.candidates)) {
    // Shared records a workflow writes: its protocol knows their formats (WorkflowProtocol.recordProblems).
    const where = folder === folders.checks ? 'checks' : 'candidates';
    const problems = protocols().map((protocol) => protocol.recordProblems?.(where, id, data, content, { committed: options.committed })).find((found) => found !== undefined);
    if (!problems) throw new Error(`${id}: no workflow of this profile writes ${where} records like this one.`);
    if (problems.length) throw new Error(problems[0]);
  } else if (options.committed && folders.decisions && folder === folders.decisions) {
    if (data.type !== 'decision' || typeof data.target !== 'string' || typeof data.kind !== 'string') throw new Error(`${id}: invalid decision record.`);
  } else if (options.committed && folders.handoffs && folder === folders.handoffs) {
    if (data.type !== 'handoff') throw new Error(`${id}: invalid handoff record.`);
  } else throw new Error(`Research loop may not write ${filePath}.`);
}
