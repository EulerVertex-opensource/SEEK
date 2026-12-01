import * as path from 'path';
import { parseMarkdown, stringifyMarkdown } from '../protocol/frontmatter';
import { isApproved } from '../protocol/records';
import { LIBRARY_PREFIX, LibraryHit, ResultKind, findNodeFile, isLibraryId, locateNodeFile, searchLibrary } from '../store/registry';
import type { Controller } from './Controller';

/**
 * Library results brought into the project: sourced inputs with provenance (`derived_from`).
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class LibraryWork {

  // ---------- library ----------

  /** Library results matching the words, best first (no words: all of them), each with whether its approval is current. */
  async librarySearch(this: Controller, query: string, options: { type?: string; collection?: string; limit?: number; unapproved?: boolean } = {}): Promise<Array<LibraryHit & { approved: boolean }>> {
    const nodes = [...(await this.collectKind('asset')).values(), ...(await this.collectKind('definition')).values()];
    const records = (await this.approvals()).records;
    const raw = new Map(nodes.map((node) => [node.id, node.raw]));
    const hits = searchLibrary(nodes, this.paths, query, { ...options, limit: options.unapproved ? Number.MAX_SAFE_INTEGER : options.limit })
      .map((hit) => ({ ...hit, approved: hit.status === 'approved' && isApproved(records, hit.kind, hit.id, raw.get(hit.id)!) }));
    return (options.unapproved ? hits.filter((hit) => !hit.approved) : hits).slice(0, options.limit ?? (options.unapproved ? Number.MAX_SAFE_INTEGER : 20));
  }

  /**
   * Copy a library result into the project as a draft that records where it
   * came from, so it can be changed or generalized; the library copy stays as it is.
   */
  async promote(this: Controller, libraryId: string, newId?: string): Promise<string> {
    const assetFile = await findNodeFile(this.files, this.paths, 'asset', libraryId);
    const file = assetFile ?? await findNodeFile(this.files, this.paths, 'definition', libraryId);
    if (!file || locateNodeFile(file, this.paths)?.origin !== 'library') throw new Error(`No library result named ${libraryId}.`);
    const kind: ResultKind = assetFile ? 'asset' : 'definition';
    const id = newId ?? libraryId.slice(LIBRARY_PREFIX.length);
    if (!/^[a-z][a-z0-9_]*$/.test(id) || isLibraryId(id)) throw new Error(`Invalid project ID ${id}: use lowercase letters, digits, and underscores, without the ${LIBRARY_PREFIX} prefix.`);
    if (await findNodeFile(this.files, this.paths, 'asset', id) || await findNodeFile(this.files, this.paths, 'definition', id)) throw new Error(`Node ID already exists: ${id}`);
    const target = `${kind === 'asset' ? this.paths.assets : this.paths.definitions}/${id}.md`;
    const parsed = parseMarkdown(await this.files.readFile(file));
    parsed.data.status = 'draft';
    parsed.data.derived_from = libraryId;
    // A promoted copy is this project's own draft: it no longer stands for a node of an imported package.
    delete parsed.data.imported_from;
    // Relative links in the body were written for the library folder; re-point them from the new one.
    const body = parsed.content.replace(/\]\((?!https?:|#|\/)([^)\s]+\.md)\)/g, (_match, link: string) => {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), link));
      const relative = path.posix.relative(path.posix.dirname(target), resolved);
      return `](${relative.startsWith('.') ? relative : `./${relative}`})`;
    });
    await this.files.writeFile(target, stringifyMarkdown(body, parsed.data));
    await this.event('library_promoted', { libraryId, id, kind });
    return target;
  }
}
