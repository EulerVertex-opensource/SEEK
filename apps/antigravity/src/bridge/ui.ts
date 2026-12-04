import type { HostRequest } from '../protocol';

/**
 * What VS Code shows around the dashboard, shown in the side pane instead: popups and dialogs, a
 * status bar along the bottom, and the extension's commands (VS Code's command palette). Plain DOM
 * in a shadow root, styled from the same theme variables as the dashboard.
 */

export interface Actions {
  answer(id: number, value: unknown): void;
  command(id: string): void;
  openFile(path: string): void;
  sendToChat(text: string, newChat: boolean): Promise<void>;
  canSendToChat(newChat: boolean): boolean;
}

/** VS Code's `$(icon)` names in status text, as characters. */
const ICONS: Record<string, string> = {
  check: '✓', beaker: '⚗', book: '📖', clippy: '📋', lightbulb: '💡', 'repo-pull': '⇣', 'repo-push': '⇡', sync: '⟳', 'sync~spin': '⟳', 'loading~spin': '⟳',
  warning: '⚠', error: '⛔', edit: '✎', 'debug-continue': '▶', 'debug-pause': '⏸', 'debug-stop': '■', 'debug-disconnect': '○', 'circle-filled': '●', 'circle-outline': '○', info: 'ℹ',
  'mortar-board': '🎓', rocket: '🚀', 'pass-filled': '✓', 'person': '👤', 'bell': '🔔', clock: '⏱', 'cloud-upload': '⇡', 'cloud-download': '⇣',
};
export const iconText = (text: string) => text.replace(/\$\(([a-z0-9~-]+)\)\s?/g, (_match, name: string) => (ICONS[name] ? `${ICONS[name]} ` : ''));
const plain = (markdown: string) => markdown.replace(/\*\*|__|`/g, '').replace(/\*([^*]+)\*/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

const STYLE = `
:host { all: initial; }
.bar { position: fixed; left: 0; right: 0; bottom: 0; height: 24px; display: flex; align-items: center; gap: 10px; padding: 0 8px;
  font: 12px var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-sideBar-background); border-top: 1px solid var(--vscode-panel-border); z-index: 2147483000; box-sizing: border-box; }
.bar .item { cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 60%; padding: 0 4px; border-radius: 3px; }
.bar .item.warning { background: var(--vscode-inputValidation-warningBackground); }
.bar .item.error { background: var(--vscode-inputValidation-errorBackground); }
.bar .message { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--vscode-descriptionForeground); }
.bar button { font: inherit; color: inherit; background: none; border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 0 8px; cursor: pointer; height: 18px; }
.menu { position: fixed; right: 6px; bottom: 28px; max-height: 60vh; overflow: auto; min-width: 260px; background: var(--vscode-editorWidget-background); color: var(--vscode-foreground);
  border: 1px solid var(--vscode-panel-border); border-radius: 6px; box-shadow: 0 6px 24px rgba(0,0,0,.2); z-index: 2147483001; font: 13px var(--vscode-font-family); padding: 4px; }
.menu div { padding: 6px 10px; border-radius: 4px; cursor: pointer; }
.menu div:hover { background: var(--vscode-list-hoverBackground); }
.toasts { position: fixed; right: 10px; bottom: 32px; display: flex; flex-direction: column; gap: 8px; max-width: min(420px, calc(100vw - 20px)); z-index: 2147483002; }
.toast { background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-panel-border); border-left: 4px solid var(--vscode-button-background);
  border-radius: 6px; padding: 10px 12px; box-shadow: 0 6px 24px rgba(0,0,0,.18); font: 13px/1.45 var(--vscode-font-family); }
.toast.warning { border-left-color: var(--vscode-editorWarning-foreground); }
.toast.error { border-left-color: var(--vscode-errorForeground); }
.toast .close { float: right; cursor: pointer; border: none; background: none; color: var(--vscode-descriptionForeground); font-size: 14px; }
.toast pre { white-space: pre-wrap; word-break: break-word; font: 12px var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 6px 8px; border-radius: 4px; margin: 6px 0; max-height: 120px; overflow: auto; }
.row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; justify-content: flex-end; }
button.primary, button.secondary { font: 13px var(--vscode-font-family); border-radius: 4px; padding: 4px 12px; cursor: pointer; border: 1px solid transparent; }
button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border-color: var(--vscode-panel-border); }
.backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: flex-start; justify-content: center; padding-top: 12vh; z-index: 2147483003; }
.dialog { width: min(560px, calc(100vw - 24px)); max-height: 76vh; overflow: auto; background: var(--vscode-editorWidget-background); color: var(--vscode-foreground);
  border: 1px solid var(--vscode-panel-border); border-radius: 8px; box-shadow: 0 12px 40px rgba(0,0,0,.3); padding: 14px 16px; font: 13px/1.5 var(--vscode-font-family); box-sizing: border-box; }
.dialog h2 { font-size: 14px; margin: 0 0 6px; font-weight: 600; }
.dialog .detail { white-space: pre-wrap; color: var(--vscode-descriptionForeground); margin: 6px 0; }
.dialog .prompt { color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
.dialog input[type=text], .dialog input[type=password], .dialog textarea { width: 100%; box-sizing: border-box; font: 13px var(--vscode-font-family); padding: 6px 8px; border-radius: 4px;
  border: 1px solid var(--vscode-input-border); background: var(--vscode-input-background); color: var(--vscode-input-foreground); outline: none; }
.dialog input:focus, .dialog textarea:focus { border-color: var(--vscode-focusBorder); }
.dialog .error { color: var(--vscode-errorForeground); margin-top: 4px; }
.dialog .items { margin-top: 8px; display: flex; flex-direction: column; gap: 2px; }
.dialog .pick { padding: 6px 8px; border-radius: 4px; cursor: pointer; display: flex; gap: 8px; align-items: baseline; }
.dialog .pick:hover, .dialog .pick.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
.dialog .pick .description { color: var(--vscode-descriptionForeground); font-size: 12px; }
.dialog .pick .detailLine { display: block; color: var(--vscode-descriptionForeground); font-size: 12px; }
`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label: string, primary: boolean, onClick: () => void): HTMLButtonElement {
  const node = element('button', { class: primary ? 'primary' : 'secondary', type: 'button' }, label);
  node.addEventListener('click', onClick);
  return node;
}

export class HostUi {
  private readonly shadow: ShadowRoot;
  private readonly bar: HTMLDivElement;
  private readonly itemsBox: HTMLSpanElement;
  private readonly messageBox: HTMLSpanElement;
  private readonly toasts: HTMLDivElement;
  private readonly statusItems = new Map<number, Extract<HostRequest, { kind: 'statusItem' }>>();
  private commands: Array<{ id: string; title: string }> = [];
  private messageTimer: ReturnType<typeof setTimeout> | undefined;
  /** Shown questions by id: a toast or the dialog. */
  private readonly shown = new Map<number, HTMLElement>();
  /** Dialogs wait their turn: one at a time. */
  private readonly queue: Array<{ id: number; request: HostRequest }> = [];
  private dialogId: number | undefined;

  constructor(private readonly actions: Actions) {
    const holder = element('div', { id: 'seek-host-ui' });
    document.body.appendChild(holder);
    this.shadow = holder.attachShadow({ mode: 'open' });
    this.shadow.appendChild(element('style', {}, STYLE));
    this.bar = element('div', { class: 'bar' });
    this.itemsBox = element('span');
    this.messageBox = element('span', { class: 'message' });
    const more = element('button', { type: 'button', title: 'SEEK-MATH commands' }, 'Commands');
    more.addEventListener('click', () => this.toggleMenu());
    this.bar.append(this.itemsBox, this.messageBox, more);
    this.toasts = element('div', { class: 'toasts' });
    this.shadow.append(this.bar, this.toasts);
  }

  /** A line in the status bar (e.g. "connection lost"). */
  setMessage(text: string, timeout?: number): void {
    clearTimeout(this.messageTimer);
    this.messageBox.textContent = iconText(text);
    if (timeout) this.messageTimer = setTimeout(() => { this.messageBox.textContent = ''; }, timeout);
  }

  notify(request: HostRequest): void {
    switch (request.kind) {
      case 'status': this.setMessage(request.text, request.timeout ?? 15_000); return;
      case 'statusItem': this.statusItems.set(request.id, request); this.renderItems(); return;
      case 'commands': this.commands = request.items; return;
      case 'openFile': this.actions.openFile(request.path); return;
      case 'openLink': window.open(request.url, '_blank', 'noopener'); return;
      case 'clipboard': this.clipboard(request.text); return;
      case 'message': this.toast(undefined, request); return;
      default: return;
    }
  }

  ask(id: number, request: HostRequest): void {
    if (this.shown.has(id) || this.queue.some((item) => item.id === id)) return;
    if (request.kind === 'message' && !request.modal) { this.toast(id, request); return; }
    this.queue.push({ id, request });
    this.nextDialog();
  }

  /** Answered here or on another page: take it down. */
  settle(id: number): void {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index >= 0) this.queue.splice(index, 1);
    this.shown.get(id)?.remove();
    this.shown.delete(id);
    if (this.dialogId === id) { this.dialogId = undefined; this.nextDialog(); }
  }

  private finish(id: number, value: unknown): void {
    this.settle(id);
    this.actions.answer(id, value);
  }

  private renderItems(): void {
    this.itemsBox.replaceChildren();
    for (const item of [...this.statusItems.values()].filter((entry) => entry.visible && entry.text)) {
      const node = element('span', { class: `item${item.level ? ` ${item.level}` : ''}`, title: item.tooltip ? plain(item.tooltip) : '' }, iconText(item.text));
      if (item.command) node.addEventListener('click', () => this.actions.command(item.command!));
      this.itemsBox.appendChild(node);
    }
  }

  private toggleMenu(): void {
    const open = this.shadow.querySelector('.menu');
    if (open) { open.remove(); return; }
    const menu = element('div', { class: 'menu' });
    for (const command of [...this.commands].sort((a, b) => a.title.localeCompare(b.title))) {
      const row = element('div', {}, command.title);
      row.addEventListener('click', () => { menu.remove(); this.actions.command(command.id); });
      menu.appendChild(row);
    }
    if (!this.commands.length) menu.appendChild(element('div', {}, 'No commands yet.'));
    this.shadow.appendChild(menu);
  }

  private toast(id: number | undefined, request: Extract<HostRequest, { kind: 'message' }>): void {
    const node = element('div', { class: `toast ${request.severity}` });
    const close = element('button', { class: 'close', type: 'button', title: 'Close' }, '×');
    close.addEventListener('click', () => (id === undefined ? node.remove() : this.finish(id, undefined)));
    node.append(close, element('div', {}, request.message));
    if (request.detail) node.appendChild(element('div', { class: 'detail' }, request.detail));
    if (request.items.length && id !== undefined) {
      const row = element('div', { class: 'row' });
      request.items.forEach((label, index) => row.appendChild(button(label, index === 0, () => this.finish(id, index))));
      node.appendChild(row);
    }
    this.toasts.appendChild(node);
    if (id !== undefined) this.shown.set(id, node);
    else if (request.severity === 'info') setTimeout(() => node.remove(), 12_000);
  }

  /** Text VS Code would put on the clipboard for the researcher to paste into the agent chat: copy it, or send it straight there. */
  private clipboard(text: string): void {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    const node = element('div', { class: 'toast' });
    const close = element('button', { class: 'close', type: 'button', title: 'Close' }, '×');
    close.addEventListener('click', () => node.remove());
    node.append(close, element('div', {}, 'For the agent chat:'), element('pre', {}, text));
    const row = element('div', { class: 'row' });
    const send = (newChat: boolean) => async () => {
      try { await this.actions.sendToChat(text, newChat); node.remove(); this.setMessage(newChat ? 'Sent in a new chat.' : 'Sent to this chat.', 6000); }
      catch (error) { this.setMessage(`Could not send it (${error instanceof Error ? error.message : String(error)}): copy it and paste it into the chat.`, 12_000); }
    };
    if (this.actions.canSendToChat(false)) row.appendChild(button('Send to this chat', true, send(false)));
    if (this.actions.canSendToChat(true)) row.appendChild(button('Send in a new chat', false, send(true)));
    row.appendChild(button('Copy', false, () => { void navigator.clipboard?.writeText(text).then(() => this.setMessage('Copied.', 4000), () => this.setMessage('Select the text and copy it.', 6000)); }));
    node.appendChild(row);
    this.toasts.appendChild(node);
  }

  private nextDialog(): void {
    if (this.dialogId !== undefined || !this.queue.length) return;
    const { id, request } = this.queue.shift()!;
    this.dialogId = id;
    const backdrop = element('div', { class: 'backdrop' });
    const dialog = element('div', { class: 'dialog', role: 'dialog' });
    backdrop.appendChild(dialog);
    this.shown.set(id, backdrop);
    this.shadow.appendChild(backdrop);
    const cancel = () => this.finish(id, undefined);
    backdrop.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); cancel(); } });

    if (request.kind === 'message') {
      dialog.appendChild(element('h2', {}, request.message));
      if (request.detail) dialog.appendChild(element('div', { class: 'detail' }, request.detail));
      const row = element('div', { class: 'row' });
      request.items.forEach((label, index) => row.appendChild(button(label, index === 0, () => this.finish(id, index))));
      row.appendChild(button(request.items.length ? 'Cancel' : 'OK', !request.items.length, cancel));
      dialog.appendChild(row);
      (row.querySelector('button') as HTMLButtonElement | null)?.focus();
      return;
    }

    if (request.kind === 'input' || request.kind === 'path') {
      const title = request.kind === 'input' ? request.title : request.title ?? (request.mode === 'save' ? 'Save as' : request.folders ? 'Choose a folder' : 'Choose a file');
      if (title) dialog.appendChild(element('h2', {}, iconText(title)));
      const prompt = request.kind === 'input' ? request.prompt : `A path on this computer${request.many ? ', one per line' : ''}; a relative path is inside the project.`;
      if (prompt) dialog.appendChild(element('div', { class: 'prompt' }, prompt));
      const field = request.kind === 'path' && request.many ? element('textarea', { rows: '4' }) : element('input', { type: request.kind === 'input' && request.password ? 'password' : 'text' });
      field.value = request.value ?? '';
      if (request.kind === 'input' && request.placeHolder) field.setAttribute('placeholder', request.placeHolder);
      dialog.appendChild(field);
      if (request.kind === 'input' && request.error) dialog.appendChild(element('div', { class: 'error' }, request.error));
      const submit = () => this.finish(id, field.value);
      field.addEventListener('keydown', (event: Event) => {
        const key = event as KeyboardEvent;
        // In a list of paths, Enter starts a new line; Cmd/Ctrl+Enter submits.
        if (key.key === 'Enter' && !(field instanceof HTMLTextAreaElement && !key.metaKey && !key.ctrlKey)) { key.preventDefault(); submit(); }
      });
      const row = element('div', { class: 'row' });
      row.append(button('Cancel', false, cancel), button(request.kind === 'path' ? request.label ?? 'OK' : 'OK', true, submit));
      dialog.appendChild(row);
      setTimeout(() => { field.focus(); if (field instanceof HTMLInputElement) field.select(); }, 0);
      return;
    }

    if (request.kind === 'quickPick') {
      if (request.title) dialog.appendChild(element('h2', {}, iconText(request.title)));
      const filter = element('input', { type: 'text', placeholder: request.placeHolder ?? 'Type to filter' });
      dialog.appendChild(filter);
      const list = element('div', { class: 'items' });
      dialog.appendChild(list);
      const chosen = new Set<number>();
      let active = 0;
      let visible: number[] = [];
      const render = () => {
        const query = filter.value.trim().toLowerCase();
        visible = request.items.map((_item, index) => index).filter((index) => !query || `${request.items[index].label} ${request.items[index].description ?? ''}`.toLowerCase().includes(query));
        active = Math.min(active, Math.max(visible.length - 1, 0));
        list.replaceChildren(...visible.map((index, position) => {
          const item = request.items[index];
          const row = element('div', { class: `pick${position === active ? ' active' : ''}` });
          if (request.canPickMany) { const box = element('input', { type: 'checkbox' }); box.checked = chosen.has(index); row.appendChild(box); }
          const text = element('span');
          text.append(element('span', {}, iconText(item.label)));
          if (item.description) text.append(' ', element('span', { class: 'description' }, iconText(item.description)));
          if (item.detail) text.append(element('span', { class: 'detailLine' }, iconText(item.detail)));
          row.appendChild(text);
          row.addEventListener('click', () => pick(index));
          return row;
        }));
      };
      const pick = (index: number) => {
        if (!request.canPickMany) { this.finish(id, index); return; }
        if (chosen.has(index)) chosen.delete(index); else chosen.add(index);
        render();
      };
      filter.addEventListener('input', () => { active = 0; render(); });
      filter.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown') { active = Math.min(active + 1, visible.length - 1); render(); event.preventDefault(); }
        else if (event.key === 'ArrowUp') { active = Math.max(active - 1, 0); render(); event.preventDefault(); }
        else if (event.key === 'Enter' && visible.length) { event.preventDefault(); if (request.canPickMany) this.finish(id, [...chosen]); else pick(visible[active]); }
      });
      const row = element('div', { class: 'row' });
      row.appendChild(button('Cancel', false, cancel));
      if (request.canPickMany) row.appendChild(button('OK', true, () => this.finish(id, [...chosen])));
      dialog.appendChild(row);
      render();
      setTimeout(() => filter.focus(), 0);
    }
  }
}
