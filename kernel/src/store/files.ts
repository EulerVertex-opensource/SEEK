import * as path from 'path';
import { PRODUCT_NAME } from '../protocol/vocabulary';

/**
 * Where the research state lives on disk and the file port every store uses.
 * Loop state under STATE_DIR is local to a checkout; the shared folders are committed.
 */

export const STATE_DIR = '.research-assistant-loop';
/** Loop state is rewritten by several processes (extension, MCP bridges, CLI) while others read it, so it is replaced atomically. */
export const isLoopStatePath = (relativePath: string) => relativePath.replace(/\\/g, '/').startsWith(`${STATE_DIR}/`);
export const STATE_PATH = `${STATE_DIR}/state.json`;
export const EVENTS_PATH = `${STATE_DIR}/events.jsonl`;
export const SNAPSHOT_PATH = `${STATE_DIR}/snapshot.json`;
export const BRIDGE_PATH = `${STATE_DIR}/bridge.json`;
/** The current stage's compiled context pack and its manifest (files it covers, token estimate). */
export const CONTEXT_PACK_PATH = `${STATE_DIR}/context/current.md`;
export const CONTEXT_MANIFEST_PATH = `${STATE_DIR}/context/current.json`;
/** The full gap report of an autonomous reassessment of the goals; the instruction carries only its lead. */
export const ASSESSMENT_PATH = `${STATE_DIR}/context/assessment.md`;
/** Local sync bookkeeping (conflict in progress, last prepare); never committed. */
export const SYNC_PATH = `${STATE_DIR}/sync.json`;
/**
 * sha256 of the driver script the running extension ships. Hooks run the copy
 * under the skills folder; a copy that differs is stale and must not act,
 * because an older engine misreads newer files (e.g. split approvals).
 */
export const DRIVER_PATH = `${STATE_DIR}/driver.json`;
/** Whether an agent is in a turn right now; written only from the agent's side (see AgentActivity). */
export const AGENT_PATH = `${STATE_DIR}/agent.json`;
/** Local loop policy (auto mode, limits) the researcher sets in the dashboard; the agent may not write it. */
export const LOOP_SETTINGS_PATH = `${STATE_DIR}/settings.json`;
/** Results auto mode must leave to the researcher, e.g. after a dependency changed under an approval. */
export const AUTO_HOLDS_PATH = `${STATE_DIR}/auto-holds.json`;
/** User-level registry of running extension bridges, so a globally registered MCP server can find the project. */
export const BRIDGE_REGISTRY = ['.research-assistant', 'bridges.json'];
export interface BridgeEntry { root: string; port: number; token: string; pid: number; startedAt: string }
/**
 * Chat links that open a node's page in the dashboard. Agent chats render only
 * web links and file paths (Codex drops vscode:// links), so a link points at a
 * small local file per node; when an editor opens one, the extension closes it
 * and shows the node in the dashboard. Without the extension, the file names
 * the node's own file.
 */
export const DASHBOARD_LINKS_DIR = `${STATE_DIR}/open`;
export const dashboardLinkPath = (id: string) => `${DASHBOARD_LINKS_DIR}/${id}.md`;
export const dashboardLinkStub = (title: string, file: string) =>
  `# ${title}\n\nOpening this in the ${PRODUCT_NAME} dashboard. If nothing happened, the ${PRODUCT_NAME} extension is not running in this window; the file itself is ${file}.\n`;
/** Write the link file of each node that lacks one or names another title or file; returns how many were written. */
export async function writeDashboardLinks(files: LoopFiles, nodes: Array<{ id: string; title: string; file: string }>): Promise<number> {
  let written = 0;
  for (const node of nodes) {
    const stub = dashboardLinkStub(node.title, node.file);
    if ((await files.readFile(dashboardLinkPath(node.id)).catch(() => undefined)) === stub) continue;
    await files.writeFile(dashboardLinkPath(node.id), stub);
    written++;
  }
  return written;
}

export interface LoopFiles {
  readFile(relativePath: string): Promise<string>;
  writeFile(relativePath: string, content: string): Promise<void>;
  /** Append without reading the file back, so writers in other processes never lose lines. */
  appendFile?(relativePath: string, content: string): Promise<void>;
  /** Create the file only if it does not exist yet, atomically across processes; false when it already exists. Backs the state lock. */
  createExclusive?(relativePath: string, content: string): Promise<boolean>;
  exists(relativePath: string): Promise<boolean>;
  listFiles(relativeDir: string, extension?: string): Promise<string[]>;
  /** Immediate subfolders (paths relative to the project); used to discover library collections. */
  listDirs?(relativeDir: string): Promise<string[]>;
  deleteFile?(relativePath: string): Promise<void>;
  /** Remove a folder only when it is empty; a no-op otherwise. Git does not track empty folders, so removals clean them up. */
  deleteEmptyDir?(relativeDir: string): Promise<void>;
}

/** Git-tracked folders that carry research meaning which used to live only in local loop state. */
export interface SharedFolders { checks: string; decisions: string; handoffs: string; approvals: string; candidates: string }
export function sharedFolders(researchRoot: string): SharedFolders {
  const join = (child: string) => researchRoot === '.' ? child : path.posix.join(researchRoot, child);
  return { checks: join('checks'), decisions: join('decisions'), handoffs: join('handoffs'), approvals: join('approvals'), candidates: join('candidates') };
}

export interface ResearchFolders { assets: string; definitions: string; ideas: string; plans: string; library?: string; checks?: string; decisions?: string; handoffs?: string; candidates?: string }

export function safeRelativeFile(filePath: string): string {
  const normalized = path.posix.normalize(filePath.replace(/\\/g, '/'));
  if (path.posix.isAbsolute(normalized) || normalized === '..' || normalized.startsWith('../') || normalized.includes('\0')) throw new Error(`Unsafe file path: ${filePath}`);
  return normalized;
}
