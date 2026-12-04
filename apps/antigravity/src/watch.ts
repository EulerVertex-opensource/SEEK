import * as fs from 'fs';
import * as path from 'path';
import { Emitter, type FileWatch } from '@seek/dashboard/server/host';
import { globToRegExp } from './glob';

/**
 * File watches for the Antigravity host, as VS Code's file watcher reports them: a glob under a
 * folder, and each file it matches created, changed or deleted, by its full path. One recursive
 * `fs.watch` per folder serves every watch under it.
 */

interface Watcher {
  base: string;
  regex: RegExp;
  created: Emitter<string>;
  changed: Emitter<string>;
  deleted: Emitter<string>;
}

const SKIP = /(^|\/)(\.git|node_modules)(\/|$)/;
const watchers = new Set<Watcher>();
/** Files seen to exist, so a write is a change and not a creation (an atomic save replaces the file). */
const known = new Set<string>();
const roots = new Map<string, fs.FSWatcher>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();

function settle(full: string): void {
  let exists = false;
  try { exists = fs.statSync(full).isFile(); } catch { exists = false; }
  const was = known.has(full);
  if (exists) known.add(full); else known.delete(full);
  if (!exists && !was) return;
  for (const watcher of watchers) {
    const relative = path.relative(watcher.base, full).split(path.sep).join('/');
    if (relative.startsWith('..') || !watcher.regex.test(relative)) continue;
    if (!exists) watcher.deleted.fire(full);
    else if (was) watcher.changed.fire(full);
    else watcher.created.fire(full);
  }
}

function ensureRoot(base: string): void {
  for (const watched of roots.keys()) if (base === watched || base.startsWith(watched + path.sep)) return;
  try {
    const watcher = fs.watch(base, { recursive: true }, (_event, name) => {
      if (!name) return;
      const relative = String(name).split(path.sep).join('/');
      if (SKIP.test(relative)) return;
      const full = path.join(base, String(name));
      // One write can raise several events: report the file once, as it ends up.
      clearTimeout(pending.get(full));
      pending.set(full, setTimeout(() => { pending.delete(full); settle(full); }, 60));
    });
    watcher.on('error', () => { roots.delete(base); });
    roots.set(base, watcher);
  } catch (error) { console.error(`[watch] cannot watch ${base}:`, error); }
}

/** Note the files the pattern already matches, under the folder its fixed part names. */
function prime(base: string, pattern: string, regex: RegExp): void {
  const fixed: string[] = [];
  for (const part of pattern.split('/')) { if (/[*?{[]/.test(part)) break; fixed.push(part); }
  let budget = 5000;
  const visit = (folder: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (--budget < 0) return;
      const full = path.join(folder, entry.name);
      const relative = path.relative(base, full).split(path.sep).join('/');
      if (SKIP.test(relative)) continue;
      if (entry.isDirectory() && depth < 6) visit(full, depth + 1);
      else if (entry.isFile() && regex.test(relative)) known.add(full);
    }
  };
  const start = path.join(base, ...fixed);
  try {
    const stat = fs.statSync(start);
    if (stat.isFile()) { if (regex.test(fixed.join('/'))) known.add(start); }
    else if (stat.isDirectory()) visit(start, fixed.length);
  } catch { /* nothing there yet */ }
}

/** Watch the files `glob` matches under `base`. */
export function watchFiles(base: string, glob: string): FileWatch {
  const watcher: Watcher = { base, regex: globToRegExp(glob), created: new Emitter(), changed: new Emitter(), deleted: new Emitter() };
  prime(watcher.base, glob, watcher.regex);
  ensureRoot(watcher.base);
  watchers.add(watcher);
  return {
    onDidCreate: watcher.created.event,
    onDidChange: watcher.changed.event,
    onDidDelete: watcher.deleted.event,
    dispose: () => { watchers.delete(watcher); watcher.created.dispose(); watcher.changed.dispose(); watcher.deleted.dispose(); },
  };
}

/** Stop every file watch (a host process that ends). */
export function closeWatches(): void {
  for (const watcher of roots.values()) watcher.close();
  roots.clear();
}
