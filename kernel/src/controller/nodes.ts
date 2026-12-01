import { AssetInfo } from './support';
import { locateNodeFile, ResultKind, nodeFolders, findNodeFile } from '../store/registry';
import { parseMarkdown } from '../protocol/frontmatter';
import { TENTATIVE_TYPE } from '../protocol/families';
import * as path from 'path';
import type { Controller } from './Controller';
import { evidenceDigest, statementDigest } from '../protocol/digests';

/**
 * Reading the project’s research nodes: assets, definitions, and plans as the loop sees them, with
 * the plans that vouch for a proof and the files that do not parse.
 * Part of the research-loop controller: these methods are installed on Controller,
 * share its state, and keep the names every entry point and test calls.
 */
export class Nodes {
  // ---------- research nodes ----------

  async collect(this: Controller, folder: string): Promise<Map<string, AssetInfo>> {
    const nodes = new Map<string, AssetInfo>();
    for (const file of await this.files.listFiles(folder)) {
      const raw = await this.files.readFile(file);
      const location = locateNodeFile(file, this.paths);
      const library = location?.origin === 'library' ? { origin: 'library' as const, collection: location.collection } : {};
      try { const parsed = parseMarkdown(raw); nodes.set(path.posix.basename(file, '.md'), { id: path.posix.basename(file, '.md'), file, raw, data: parsed.data, body: parsed.content, ...library }); } catch { /* skipped here; next() stops while one exists (unparsableNodes) */ }
    }
    return nodes;
  }

  /** Project and library nodes of one kind, keyed by ID; a project node wins over a library node with the same ID. */
  async collectKind(this: Controller, kind: ResultKind): Promise<Map<string, AssetInfo>> {
    const nodes = new Map<string, AssetInfo>();
    for (const folder of await nodeFolders(this.files, this.paths, kind)) for (const [id, node] of await this.collect(folder)) if (!nodes.has(id)) nodes.set(id, node);
    return nodes;
  }

  /** The file of an asset or definition, in the project or the library; the project path when it does not exist yet. */
  async nodeFile(this: Controller, kind: ResultKind, id: string): Promise<string> {
    return (await findNodeFile(this.files, this.paths, kind, id)) ?? `${kind === 'asset' ? this.paths.assets : this.paths.definitions}/${id}.md`;
  }

  async plans(this: Controller): Promise<AssetInfo[]> { return [...(await this.collect(this.paths.plans)).values()]; }

  async failedPlans(this: Controller, assetId: string): Promise<string[]> {
    return (await this.plans()).filter((plan) => plan.data.type === 'plan' && plan.data.target_asset === assetId && plan.data.status === 'failed').map((plan) => plan.id);
  }

  /** The succeeded plans that produced exactly this proof of exactly this statement. */
  async vouchingPlans(this: Controller, assetId: string, raw: string): Promise<AssetInfo[]> {
    const evidence = evidenceDigest(raw);
    const statement = statementDigest(raw);
    return (await this.plans()).filter((plan) => plan.data.type === 'plan' && plan.data.target_asset === assetId && plan.data.status === 'succeeded'
      && plan.data.proof_digest === evidence && plan.data.statement_digest === statement);
  }

  /** Asset, definition, and plan files that exist but do not parse, with the parser's message. */
  async unparsableNodes(this: Controller): Promise<string[]> {
    const folders = [...await nodeFolders(this.files, this.paths, 'asset'), ...await nodeFolders(this.files, this.paths, 'definition'), this.paths.plans];
    const problems: string[] = [];
    for (const folder of [...new Set(folders)]) for (const file of await this.files.listFiles(folder)) {
      const raw = await this.files.readFile(file).catch(() => undefined);
      if (raw === undefined) { problems.push(`${file}: cannot be read`); continue; }
      try { parseMarkdown(raw); } catch (error) { problems.push(`${file}: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`); }
    }
    return problems;
  }

  /** Whether the asset is of the tentative type (a conjecture in SEEK-MATH). */
  async isTentative(this: Controller, assetId: string): Promise<boolean> {
    return (await this.typeOf(assetId)) === TENTATIVE_TYPE;
  }

  /** An asset's type as its file says; undefined when it is missing or does not parse. */
  async typeOf(this: Controller, assetId: string): Promise<string | undefined> {
    const raw = await this.files.readFile(`${this.paths.assets}/${assetId}.md`).catch(() => '');
    try { const type = raw ? parseMarkdown(raw).data.type : undefined; return typeof type === 'string' ? type : undefined; } catch { return undefined; }
  }
}
