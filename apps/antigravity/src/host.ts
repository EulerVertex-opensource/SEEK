import * as crypto from 'crypto';
import * as path from 'path';
import { commandHandlers, DASHBOARD_COMMANDS } from '@seek/dashboard/server/commands';
import { DashboardServer } from '@seek/dashboard/server/DashboardServer';
import { AntigravityHost, FileState } from './AntigravityHost';
import { HOST_OVERRIDES } from './hostSettings';
import { PageChannel, type HostToSidecar, type SidecarToHost } from './protocol';
import { closeWatches } from './watch';

/**
 * One project's host process, started by the sidecar for each project a side pane opens: the
 * dashboard's back end (the same as VS Code runs, with its loop host and MCP bridge) on
 * AntigravityHost, talking to the sidecar over the process channel.
 *   SEEK_PROJECT_ROOT    the project folder
 *   SEEK_EXTENSION_ROOT  the built files the dashboard uses (out/, skills/)
 *   SEEK_HOST_DATA       where hosts keep settings, state, and logs
 *   SEEK_SIDECAR_TOKEN   the sidecar's token, added to the file links the page loads
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) { console.error(`[host] ${name} is not set.`); process.exit(2); }
  return value;
}

export async function main(): Promise<void> {
  const root = path.resolve(required('SEEK_PROJECT_ROOT'));
  const extensionRoot = path.resolve(required('SEEK_EXTENSION_ROOT'));
  const dataDir = path.resolve(required('SEEK_HOST_DATA'));
  const page = new PageChannel((message: HostToSidecar) => { if (process.send && process.connected) process.send(message); });
  process.on('message', (message) => page.receive(message as SidecarToHost));

  const project = crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
  let handlers: Record<string, () => Promise<unknown>> = {};
  const run = async (id: string) => {
    const handler = handlers[id];
    if (!handler) throw new Error(`command '${id}' not found`);
    await handler();
  };
  const host = new AntigravityHost(page, {
    root, extensionRoot, dataDir,
    token: process.env.SEEK_SIDECAR_TOKEN || undefined,
    overrides: HOST_OVERRIDES,
    legacyState: new FileState(path.join(dataDir, 'projects', `${project}.json`)),
    runCommand: run,
  });
  host.log.appendLine(`[activate] Antigravity host for ${root}.`);
  const server = new DashboardServer(host);
  handlers = commandHandlers(server, host);

  // The sidecar is gone (Antigravity restarted it, or closed): so is this project's host.
  process.on('disconnect', () => { try { server.dispose(); } finally { closeWatches(); process.exit(0); } });
  process.on('unhandledRejection', (error) => { console.error('[host] unhandled:', error); });

  void server.start().catch((error: unknown) => {
    host.log.appendLine(`[startup] Failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  // The page's command menu: VS Code's command palette.
  page.onIncoming((message) => {
    if (message.type !== 'command') return;
    void run(message.id).catch((error: unknown) => console.error(`[host] ${message.id}:`, error));
  });
  await server.open();
  page.notify({ kind: 'commands', items: DASHBOARD_COMMANDS.map(({ id, title }) => ({ id, title })) });
  page.post({ type: 'ready' });
}

if (require.main === module) void main().catch((error: unknown) => { console.error('[host] failed to start:', error); process.exit(1); });
