import { ChildProcess, fork } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type { HostRequest, HostToSidecar, SidecarToHost } from './protocol';

/**
 * The plugin's sidecar: the web server behind SEEK-MATH's side pane in the Antigravity App. The
 * pane's page asks which project its conversation works in; the sidecar starts one host process per
 * project (the dashboard's back end on AntigravityHost, see host.ts), serves the
 * dashboard that host builds, and relays its messages: the dashboard's to and from the host, and
 * what VS Code would show around it (popups, pickers, the status bar), which the page shows.
 * Antigravity starts it with the port and token it gives the pane (and puts the token in the pane's
 * address); run by hand it picks a free port and a token of its own, and prints the address to open.
 */

const HERE = __dirname;
const EXTENSION_ROOT = process.env.SEEK_EXTENSION_ROOT ?? path.join(HERE, 'ext');
const DATA = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ?? path.join(os.homedir(), '.research-assistant', 'antigravity');
const GIVEN_TOKEN = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || undefined;
/** Every request that opens a project, reads a file or reaches a host carries it: other pages in a browser on this machine can reach 127.0.0.1 too. */
const TOKEN = GIVEN_TOKEN ?? crypto.randomBytes(24).toString('hex');
const PORT = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? 0);
/** How long a poll waits for something to say. */
const POLL_MS = 25_000;
/** How many messages a host keeps for a page that polls late. */
const KEPT = 2000;

interface Item { seq: number; kind: 'post' | 'request' | 'notify' | 'settle' | 'html' | 'exit'; id?: number; msg?: unknown; request?: HostRequest }
interface Poller { since: number; respond: (items: Item[]) => void; timer: ReturnType<typeof setTimeout> }

/** One project's host process and what the pages showing it need to catch up. */
class ProjectHost {
  child: ChildProcess | undefined;
  html: string | undefined;
  private htmlWaiters: Array<(html: string | undefined) => void> = [];
  private items: Item[] = [];
  seq = 0;
  /** Questions not yet answered, status items, the last status message, the command list: shown to a page that opens later. */
  readonly open = new Map<number, HostRequest>();
  readonly statusItems = new Map<number, HostRequest>();
  lastStatus: { request: HostRequest; at: number } | undefined;
  commands: HostRequest | undefined;
  private pollers = new Set<Poller>();

  constructor(readonly root: string) {}

  start(): void {
    if (this.child && this.child.exitCode === null) return;
    this.html = undefined;
    const child = fork(path.join(HERE, 'host.cjs'), [], {
      cwd: this.root,
      env: { ...process.env, SEEK_PROJECT_ROOT: this.root, SEEK_EXTENSION_ROOT: EXTENSION_ROOT, SEEK_HOST_DATA: DATA, SEEK_SIDECAR_TOKEN: TOKEN ?? '' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    this.child = child;
    child.on('message', (message) => this.fromHost(message as HostToSidecar));
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.open.clear();
      this.push({ kind: 'exit', msg: code });
      for (const resolve of this.htmlWaiters.splice(0)) resolve(undefined);
    });
  }

  send(message: SidecarToHost): boolean {
    if (!this.child?.connected) return false;
    this.child.send(message);
    return true;
  }

  private fromHost(message: HostToSidecar): void {
    switch (message.type) {
      case 'post': this.push({ kind: 'post', msg: message.msg }); return;
      case 'html': {
        const changed = this.html !== undefined && this.html !== message.html;
        this.html = message.html;
        for (const resolve of this.htmlWaiters.splice(0)) resolve(message.html);
        if (changed) this.push({ kind: 'html' });
        return;
      }
      case 'request': this.open.set(message.id, message.request); this.push({ kind: 'request', id: message.id, request: message.request }); return;
      case 'settle': this.open.delete(message.id); this.push({ kind: 'settle', id: message.id }); return;
      case 'notify': {
        const request = message.request;
        if (request.kind === 'statusItem') this.statusItems.set(request.id, request);
        else if (request.kind === 'status') this.lastStatus = { request, at: Date.now() };
        else if (request.kind === 'commands') this.commands = request;
        this.push({ kind: 'notify', request });
        return;
      }
      case 'ready': return;
    }
  }

  private push(item: Omit<Item, 'seq'>): void {
    const full = { ...item, seq: ++this.seq } as Item;
    this.items.push(full);
    if (this.items.length > KEPT) this.items.splice(0, this.items.length - KEPT);
    for (const poller of [...this.pollers]) this.answer(poller);
  }

  private answer(poller: Poller): void {
    const items = this.items.filter((item) => item.seq > poller.since);
    if (!items.length) return;
    this.pollers.delete(poller);
    clearTimeout(poller.timer);
    poller.respond(items);
  }

  /**
   * What a page should show when it first opens: the open questions, the status bar, the command list.
   * Numbered `seq`, the last item the page receives with it: a page moves on to the highest number it
   * saw, so a higher one would skip the items that came in meanwhile (the dashboard's `init`, say).
   */
  snapshot(seq: number): Item[] {
    const notes: Item[] = [...this.statusItems.values(), ...(this.commands ? [this.commands] : [])].map((request) => ({ seq, kind: 'notify', request }));
    if (this.lastStatus && (this.lastStatus.request as { timeout?: number }).timeout && Date.now() - this.lastStatus.at < ((this.lastStatus.request as { timeout?: number }).timeout ?? 0)) notes.push({ seq, kind: 'notify', request: this.lastStatus.request });
    const questions: Item[] = [...this.open.entries()].map(([id, request]) => ({ seq, kind: 'request', id, request }));
    return [...notes, ...questions];
  }

  /** Items after `since`, now or as soon as there are any (or none after a while). Too old a `since`: the page reloads. */
  poll(since: number): Promise<{ items: Item[]; reset?: boolean }> {
    const oldest = this.items[0]?.seq ?? this.seq + 1;
    if (since < oldest - 1 && since < this.seq) return Promise.resolve({ items: [], reset: true });
    return new Promise((resolve) => {
      const poller: Poller = { since, respond: (items) => resolve({ items }), timer: setTimeout(() => { this.pollers.delete(poller); resolve({ items: [] }); }, POLL_MS) };
      this.pollers.add(poller);
      this.answer(poller);
    });
  }

  /** The dashboard's HTML, once the host has built it (undefined if it failed to start). */
  htmlReady(timeoutMs = 60_000): Promise<string | undefined> {
    if (this.html !== undefined) return Promise.resolve(this.html);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), timeoutMs);
      this.htmlWaiters.push((html) => { clearTimeout(timer); resolve(html); });
    });
  }

  stop(): void { this.child?.kill(); }
}

const hosts = new Map<string, ProjectHost>();
function hostFor(root: string): ProjectHost {
  let host = hosts.get(root);
  if (!host) { host = new ProjectHost(root); hosts.set(root, host); }
  host.start();
  rememberProject(root);
  return host;
}

// ---------- projects ----------

const RECENT = path.join(DATA, 'recent-projects.json');
function recentProjects(): string[] {
  try { const list = JSON.parse(fs.readFileSync(RECENT, 'utf8')); return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : []; } catch { return []; }
}
function rememberProject(root: string): void {
  const list = [root, ...recentProjects().filter((item) => item !== root)].slice(0, 20);
  try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(RECENT, JSON.stringify(list, null, 2) + '\n'); } catch { /* best effort */ }
}

const isProject = (folder: string) => fs.existsSync(path.join(folder, '.research-assistant.json'));
function folderOf(uri: string): string | undefined {
  try { return uri.startsWith('file:') ? decodeURIComponent(new URL(uri).pathname) : path.isAbsolute(uri) ? uri : undefined; } catch { return undefined; }
}

/** The project a conversation's workspace folders hold: the first that is a SEEK project, else the first folder. */
export function chooseProject(workspaceUris: string[]): { root?: string; initialized: boolean } {
  const folders = workspaceUris.map(folderOf).filter((folder): folder is string => Boolean(folder && fs.existsSync(folder)));
  const project = folders.find(isProject);
  if (project) return { root: path.resolve(project), initialized: true };
  return folders[0] ? { root: path.resolve(folders[0]), initialized: false } : { initialized: false };
}

// ---------- HTTP ----------

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.pdf': 'application/pdf', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json',
};

function reply(response: http.ServerResponse, status: number, body: string | Buffer, type = 'application/json'): void {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}
const json = (response: http.ServerResponse, value: unknown, status = 200) => reply(response, status, JSON.stringify(value));

function tokenOk(request: http.IncomingMessage, url: URL): boolean {
  return request.headers['x-sidecar-token'] === TOKEN || url.searchParams.get('token') === TOKEN;
}

async function body(request: http.IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  const value = JSON.parse(text);
  return value && typeof value === 'object' ? value : {};
}

/** The sidecar SDK's page script (window.sidecar: the pane's workspace, its conversation, the side pane), from the App's own copy. */
function preloadScript(): string | undefined {
  const candidates: string[] = [];
  try { candidates.push(require.resolve('sidecar_sdk/preload.js')); } catch { /* not on the module path */ }
  const appData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  // <app data>/sidecar_data/<plugin>/<sidecar>/data -> <app data>/lib/node_modules/sidecar_sdk
  if (appData) candidates.push(path.resolve(appData, '..', '..', '..', '..', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'));
  candidates.push(path.join(os.homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'));
  for (const file of candidates) { try { return fs.readFileSync(file, 'utf8'); } catch { /* next */ } }
  return undefined;
}

/** Without the App's script (the page opened in a browser for testing): a page with no workspace, which can only open a recent project. */
const FALLBACK_PRELOAD = `window.sidecar = window.sidecar || { conversationId: new URLSearchParams(location.search).get('conversationId'), fetch: (url, options = {}) => { const headers = new Headers(options.headers || {}); headers.set('Content-Type', 'application/json'); const token = new URLSearchParams(location.search).get('token'); if (token) headers.set('X-Sidecar-Token', token); return fetch(url, { ...options, headers }); }, getWorkspaceUris: async () => [], onWorkspaceChange: () => () => {}, agent: {}, ui: {} };`;

function inside(file: string, folder: string): boolean {
  const relative = path.relative(folder, file);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** A file the dashboard loads: the extension's own, or one in a project a host serves. */
function serveFile(response: http.ServerResponse, file: string): void {
  const full = path.resolve(file);
  const allowed = [EXTENSION_ROOT, HERE, ...hosts.keys()].some((folder) => inside(full, folder));
  if (!allowed) { reply(response, 403, 'Forbidden', 'text/plain'); return; }
  fs.readFile(full, (error, data) => {
    if (error) { reply(response, 404, 'Not found', 'text/plain'); return; }
    reply(response, 200, data, TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream');
  });
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** The page the side pane opens: it asks the conversation's workspace, then opens that project's dashboard. */
function shellPage(): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>SEEK-MATH</title></head>
<body class="seek-shell"><main id="seek-shell"><h1>SEEK-MATH</h1><p id="seek-shell-status">Finding this conversation's project…</p><div id="seek-shell-recent"></div></main>
<script src="/preload.js"></script><script src="/bridge.js"></script></body></html>`;
}

/** The host's dashboard HTML with the bridge added: its scripts run first, under the page's nonce. */
function dashboardPage(html: string, root: string, since: number): string {
  const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(html)?.[1] ?? '';
  const setup = `<script nonce="${nonce}" src="/preload.js"></script>
  <script nonce="${nonce}">window.__SEEK__ = ${JSON.stringify({ root, since }).replace(/</g, '\\u003c')};</script>
  <script nonce="${nonce}" src="/bridge.js"></script>`;
  return html.replace(/<body([^>]*)>/, `<body$1>\n  ${setup}`);
}

async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const route = url.pathname;
  if (request.method === 'GET') {
    if (route === '/' || route === '/ui.html') { reply(response, 200, shellPage(), TYPES['.html']); return; }
    if (route === '/preload.js') { reply(response, 200, preloadScript() ?? FALLBACK_PRELOAD, TYPES['.js']); return; }
    if (route === '/bridge.js') { serveFile(response, path.join(HERE, 'bridge.js')); return; }
    if (route === '/health') { json(response, tokenOk(request, url) ? { ok: true, projects: [...hosts.keys()] } : { ok: true }); return; }
    if (route === '/dashboard.html') {
      // Opening a project starts a process for it: only the pane, which has the token, may.
      if (!tokenOk(request, url)) { reply(response, 401, 'Unauthorized', 'text/plain'); return; }
      const root = url.searchParams.get('root');
      if (!root || !path.isAbsolute(root) || !fs.existsSync(root)) { reply(response, 400, 'No project folder.', 'text/plain'); return; }
      const host = hostFor(path.resolve(root));
      const html = await host.htmlReady();
      if (!html) { reply(response, 500, `<p>SEEK-MATH could not open ${escapeHtml(root)}. The sidecar's log has the reason.</p>`, TYPES['.html']); return; }
      reply(response, 200, dashboardPage(html, host.root, host.seq), TYPES['.html']);
      return;
    }
    if (route === '/file') {
      if (!tokenOk(request, url)) { reply(response, 401, 'Unauthorized', 'text/plain'); return; }
      serveFile(response, url.searchParams.get('p') ?? '');
      return;
    }
    reply(response, 404, 'Not found', 'text/plain');
    return;
  }
  if (request.method !== 'POST' || !route.startsWith('/api/')) { reply(response, 405, 'Method not allowed', 'text/plain'); return; }
  if (!tokenOk(request, url)) { json(response, { error: 'unauthorized' }, 401); return; }
  // JSON only: a form another page posts cross-site cannot be JSON without the browser asking first.
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) { json(response, { error: 'expected application/json' }, 415); return; }
  const data = await body(request);
  if (route === '/api/projects') {
    const uris = Array.isArray(data.workspaceUris) ? data.workspaceUris.map(String) : [];
    json(response, { ...chooseProject(uris), recent: recentProjects().filter((root) => fs.existsSync(root)).map((root) => ({ root, initialized: isProject(root) })) });
    return;
  }
  const root = typeof data.root === 'string' ? path.resolve(data.root) : '';
  const host = hosts.get(root);
  if (!host) { json(response, { error: 'no host for this project', reload: true }, 409); return; }
  switch (route) {
    case '/api/post': json(response, { ok: host.send({ type: 'ui', msg: data.msg }) }); return;
    case '/api/reply': json(response, { ok: host.send({ type: 'reply', id: Number(data.id), value: data.value }) }); return;
    case '/api/command': json(response, { ok: host.send({ type: 'command', id: String(data.id ?? ''), args: Array.isArray(data.args) ? data.args : [] }) }); return;
    case '/api/focus': json(response, { ok: host.send({ type: 'focus', focused: Boolean(data.focused) }) }); return;
    case '/api/poll': {
      const since = Number(data.since ?? 0);
      const result = await host.poll(since);
      const first = data.first ? host.snapshot(result.items.length ? result.items[result.items.length - 1].seq : since) : [];
      json(response, { ...result, items: [...first, ...result.items], alive: Boolean(host.child) });
      return;
    }
    default: json(response, { error: 'unknown route' }, 404);
  }
}

export function startSidecar(port = PORT): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error('[sidecar] request failed:', error);
      if (!response.headersSent) json(response, { error: error instanceof Error ? error.message : String(error) }, 500);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const bound = typeof address === 'object' && address ? address.port : port;
    console.log(`[sidecar] SEEK-MATH listening on 127.0.0.1:${bound}`);
    if (!GIVEN_TOKEN) console.log(`[sidecar] Not started by Antigravity; open http://127.0.0.1:${bound}/ui.html?token=${TOKEN}`);
    resolve(server);
  }));
}

export function stopHosts(): void { for (const host of hosts.values()) host.stop(); }

if (require.main === module) {
  void startSidecar();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { stopHosts(); process.exit(0); });
}
