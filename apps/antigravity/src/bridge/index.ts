import type { HostRequest } from '../protocol';
import { applyThemeClass, THEME_BRIDGE_CSS } from './theme';
import { HostUi } from './ui';

/**
 * The page side of the Antigravity host. On the side pane's first page it finds the conversation's
 * project and opens its dashboard. On the dashboard it is what VS Code is to a webview: it gives the
 * dashboard `acquireVsCodeApi()` (messages go to the project's host process through the sidecar,
 * and the host's come back by long polling) and shows what VS Code would show around it.
 */

interface SidecarPage {
  conversationId?: string | null;
  fetch(url: string, options?: RequestInit): Promise<Response>;
  getWorkspaceUris(): Promise<string[]>;
  onWorkspaceChange(listener: (uris: string[]) => void): () => void;
  agent?: { sendMessage?(message: string, conversationId?: string): Promise<unknown>; startConversation?(message: string, title?: string): Promise<unknown> };
  ui?: { toggleAuxPane?(request: { tabType: string; uri: string }): void };
}
declare global {
  interface Window {
    sidecar?: SidecarPage;
    __SEEK__?: { root: string; since: number };
    acquireVsCodeApi?: () => { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): unknown };
  }
}

interface Item { seq: number; kind: 'post' | 'request' | 'notify' | 'settle' | 'html' | 'exit'; id?: number; msg?: unknown; request?: HostRequest }

async function call<T = Record<string, unknown>>(route: string, payload: unknown): Promise<{ status: number; data: T }> {
  const token = new URLSearchParams(location.search).get('token');
  const send = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(token ? { 'X-Sidecar-Token': token } : {}) };
  const response = await send(route, { method: 'POST', headers, body: JSON.stringify(payload) });
  return { status: response.status, data: await response.json().catch(() => ({})) as T };
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

function openDashboard(root: string): void {
  const query = new URLSearchParams(location.search);
  query.set('root', root);
  location.replace(`/dashboard.html?${query.toString()}`);
}

/** The side pane's first page: which project does this conversation work in? */
async function shell(): Promise<void> {
  const status = document.getElementById('seek-shell-status');
  const recentBox = document.getElementById('seek-shell-recent');
  const uris = await withTimeout(window.sidecar?.getWorkspaceUris() ?? Promise.resolve([]), 4000, [] as string[]);
  const { data } = await call<{ root?: string; recent?: Array<{ root: string; initialized: boolean }> }>('/api/projects', { workspaceUris: uris });
  if (data.root) { openDashboard(data.root); return; }
  if (status) status.textContent = 'This conversation has no project folder. Open a folder for it in Antigravity, or open a recent SEEK-MATH project here:';
  for (const project of data.recent ?? []) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'seek-recent';
    link.textContent = project.root + (project.initialized ? '' : ' (not set up yet)');
    link.addEventListener('click', () => openDashboard(project.root));
    recentBox?.appendChild(link);
  }
  window.sidecar?.onWorkspaceChange(() => { location.reload(); });
}

/** The dashboard's page: VS Code's side of the webview. */
function dashboard(config: { root: string; since: number }): void {
  let since = config.since;
  let first = true;
  let state: unknown;
  // Messages keep their order: one request at a time.
  let sending = Promise.resolve();
  const post = (route: string, payload: Record<string, unknown>) => { sending = sending.then(() => call(route, { root: config.root, ...payload }).then(() => undefined, () => undefined)); };

  window.acquireVsCodeApi = () => ({
    postMessage: (msg: unknown) => post('/api/post', { msg }),
    getState: () => state,
    setState: (next: unknown) => { state = next; return next; },
  });

  const conversation = window.sidecar?.conversationId || undefined;
  const ui = new HostUi({
    answer: (id, value) => post('/api/reply', { id, value }),
    command: (id) => post('/api/command', { id }),
    openFile: (file) => {
      const open = window.sidecar?.ui?.toggleAuxPane;
      if (open) open({ tabType: 'fileView', uri: `file://${file.split('/').map(encodeURIComponent).join('/')}` });
      else ui.setMessage(`Open ${file} in the editor.`, 10_000);
    },
    canSendToChat: (newChat) => Boolean(newChat ? window.sidecar?.agent?.startConversation : window.sidecar?.agent?.sendMessage && conversation),
    sendToChat: async (text, newChat) => {
      if (newChat) await window.sidecar!.agent!.startConversation!(text);
      else await window.sidecar!.agent!.sendMessage!(text, conversation);
    },
  });

  const handle = (item: Item) => {
    switch (item.kind) {
      // Synchronously, in order, as VS Code delivers a webview's messages.
      case 'post': window.dispatchEvent(new MessageEvent('message', { data: item.msg })); return;
      case 'request': if (item.id !== undefined && item.request) ui.ask(item.id, item.request); return;
      case 'settle': if (item.id !== undefined) ui.settle(item.id); return;
      case 'notify': if (item.request) ui.notify(item.request); return;
      case 'html': location.reload(); return;
      case 'exit': ui.setMessage('The SEEK-MATH host stopped; reopening…'); setTimeout(() => location.reload(), 1500); return;
    }
  };

  let failures = 0;
  const poll = async (): Promise<void> => {
    for (;;) {
      try {
        const { status, data } = await call<{ items?: Item[]; reset?: boolean; reload?: boolean }>('/api/poll', { root: config.root, since, first });
        // The sidecar restarted (its hosts with it), or this page fell too far behind: start over.
        if (status === 409 || data.reload || data.reset) { location.reload(); return; }
        if (status !== 200) throw new Error(`status ${status}`);
        first = false;
        if (failures) { failures = 0; ui.setMessage('', 1); }
        for (const item of data.items ?? []) { since = Math.max(since, item.seq); handle(item); }
      } catch {
        failures++;
        ui.setMessage('Lost contact with the SEEK-MATH sidecar; retrying…');
        await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 500 * 2 ** Math.min(failures, 5))));
      }
    }
  };
  void poll();

  const focus = () => post('/api/focus', { focused: document.visibilityState === 'visible' && document.hasFocus() });
  window.addEventListener('focus', focus);
  window.addEventListener('blur', focus);
  document.addEventListener('visibilitychange', focus);
  focus();

  // A conversation that moves to another project shows that project's dashboard.
  window.sidecar?.onWorkspaceChange?.((uris) => {
    void call<{ root?: string }>('/api/projects', { workspaceUris: uris }).then(({ data }) => { if (data.root && data.root !== config.root) openDashboard(data.root); });
  });
}

function installTheme(): void {
  const style = document.createElement('style');
  // The dashboard fills the page above the status bar (its outer box asks for the whole window, 100vh).
  style.textContent = `${THEME_BRIDGE_CSS}\n#root { height: calc(100% - 24px) !important; }\n#root > div { height: 100% !important; }\nbody.seek-shell { margin: 0; padding: 24px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }\n.seek-shell h1 { font-size: 18px; }\n.seek-recent { display: block; margin: 6px 0; padding: 6px 10px; text-align: left; font: 13px var(--vscode-font-family); color: var(--vscode-textLink-foreground); background: none; border: 1px solid var(--vscode-panel-border); border-radius: 4px; cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }`;
  document.head.appendChild(style);
  const apply = () => applyThemeClass();
  // The App pushes its theme after the page loads, and again when it changes.
  window.addEventListener('message', (event) => { if ((event.data as { type?: string })?.type === 'theme-change') setTimeout(apply, 0); });
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  if (document.body) apply(); else document.addEventListener('DOMContentLoaded', apply);
}

installTheme();
if (window.__SEEK__) {
  const config = window.__SEEK__;
  if (document.body) dashboard(config); else document.addEventListener('DOMContentLoaded', () => dashboard(config));
} else {
  const start = () => { void shell().catch((error: unknown) => { const status = document.getElementById('seek-shell-status'); if (status) status.textContent = `SEEK-MATH could not start: ${String(error)}`; }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}
