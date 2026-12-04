/**
 * What a project's host process and its sidecar say to each other, and what the dashboard's page
 * in Antigravity's side pane is asked to show (see bridge/ui.ts). One host process serves one
 * project, as one VS Code window does.
 */

/** A request to the page: a dialog to show (the page answers it) or something to show or do (no answer). */
export type HostRequest =
  | { kind: 'message'; severity: 'info' | 'warning' | 'error'; message: string; detail?: string; modal?: boolean; items: string[] }
  | { kind: 'input'; title?: string; prompt?: string; value?: string; placeHolder?: string; password?: boolean; error?: string }
  | { kind: 'quickPick'; title?: string; placeHolder?: string; canPickMany?: boolean; items: Array<{ label: string; description?: string; detail?: string }> }
  | { kind: 'path'; mode: 'save' | 'open'; title?: string; label?: string; value?: string; folders?: boolean; many?: boolean }
  | { kind: 'status'; text: string; timeout?: number }
  | { kind: 'statusItem'; id: number; text: string; tooltip?: string; command?: string; level?: 'warning' | 'error'; visible: boolean }
  | { kind: 'openFile'; path: string; line?: number }
  | { kind: 'openLink'; url: string }
  | { kind: 'clipboard'; text: string }
  | { kind: 'commands'; items: Array<{ id: string; title: string }> };

/** What a host process sends its sidecar. */
export type HostToSidecar =
  | { type: 'post'; msg: unknown }
  | { type: 'html'; html: string }
  | { type: 'request'; id: number; request: HostRequest }
  | { type: 'notify'; request: HostRequest }
  | { type: 'settle'; id: number }
  | { type: 'ready' };

/** What the sidecar sends a host process. */
export type SidecarToHost =
  | { type: 'ui'; msg: unknown }
  | { type: 'reply'; id: number; value: unknown }
  | { type: 'command'; id: string; args?: unknown[] }
  | { type: 'focus'; focused: boolean };

/**
 * The host process's end of the channel to its sidecar: what it shows on the page, the questions it
 * asks there (each answered once), and what the page and the sidecar send it.
 */
export class PageChannel {
  private readonly waiting = new Map<number, (value: unknown) => void>();
  private nextId = 1;
  private readonly incoming = new Set<(message: SidecarToHost) => void>();

  constructor(private readonly send: (message: HostToSidecar) => void) {}

  post(message: HostToSidecar): void { this.send(message); }

  /** Show something on the page and wait for its answer (undefined when it was dismissed). */
  ask<T>(request: HostRequest): Promise<T | undefined> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, (value) => resolve(value as T | undefined));
      this.send({ type: 'request', id, request });
    });
  }

  notify(request: HostRequest): void { this.send({ type: 'notify', request }); }

  /** A message from the sidecar: an answer goes to its question, anything else to the listeners. */
  receive(message: SidecarToHost): void {
    if (message.type === 'reply') {
      const resolve = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      this.send({ type: 'settle', id: message.id });
      resolve?.(message.value);
      return;
    }
    for (const listener of [...this.incoming]) listener(message);
  }

  onIncoming(listener: (message: SidecarToHost) => void): { dispose(): void } {
    this.incoming.add(listener);
    return { dispose: () => { this.incoming.delete(listener); } };
  }
}
