import * as fs from 'fs';
import * as path from 'path';
import { applyEdits, modify, parse } from 'jsonc-parser';
import { SETTING_DEFAULTS } from '@seek/dashboard/server/commands';
import { Emitter, type HostSettings } from '@seek/dashboard/server/host';

/**
 * Settings, kept where VS Code keeps them where it can: a project's own in its
 * `.vscode/settings.json` (so a project opened in VS Code and in Antigravity has the same ones), the
 * machine's in this host's data folder, and the dashboard's defaults (SETTING_DEFAULTS). Settings
 * the host fixes (`overrides`) win over all of them.
 */

type Flat = Record<string, unknown>;
const cache = new Map<string, { mtime: number; values: Flat }>();

function readFlat(file: string): Flat {
  let mtime = -1;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return {}; }
  const known = cache.get(file);
  if (known && known.mtime === mtime) return known.values;
  let values: Flat = {};
  try {
    const parsed = parse(fs.readFileSync(file, 'utf8'), [], { allowTrailingComma: true });
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed as Flat;
  } catch { values = {}; }
  cache.set(file, { mtime, values });
  return values;
}

function writeFlat(file: string, key: string, value: unknown): void {
  let text = '{}\n';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* a new file */ }
  if (!text.trim()) text = '{}\n';
  text = applyEdits(text, modify(text, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
  cache.delete(file);
}

export interface FileSettings extends HostSettings {
  /** The project's own value, else the machine's: what a setting is when nothing fixes it. */
  inspect<T>(key: string): { workspaceValue?: T; globalValue?: T; defaultValue?: T };
  /** Write the setting to the project (`.vscode/settings.json`) or the machine. */
  write(key: string, value: unknown, where: 'project' | 'machine'): Promise<void>;
}

export function fileSettings(options: { root: string; dataDir: string; overrides?: Flat; defaults?: Flat }): FileSettings {
  const workspaceFile = path.join(options.root, '.vscode', 'settings.json');
  const globalFile = path.join(options.dataDir, 'settings.json');
  const defaults = options.defaults ?? SETTING_DEFAULTS;
  const overrides = options.overrides ?? {};
  const changed = new Emitter<(section: string) => boolean>();
  const own = (values: Flat, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined);
  const inspect = <T>(key: string) => ({
    workspaceValue: own(readFlat(workspaceFile), key) as T | undefined,
    globalValue: own(readFlat(globalFile), key) as T | undefined,
    defaultValue: own(defaults, key) as T | undefined,
  });
  const write = async (key: string, value: unknown, where: 'project' | 'machine') => {
    writeFlat(where === 'machine' ? globalFile : workspaceFile, key, value);
    changed.fire((prefix) => key === prefix || key.startsWith(`${prefix}.`));
  };
  return {
    get<T>(key: string, fallback: T): T {
      if (key in overrides) return overrides[key] as T;
      const value = inspect<T>(key);
      return (value.workspaceValue ?? value.globalValue ?? value.defaultValue ?? fallback) as T;
    },
    explicit<T>(key: string): T | undefined {
      const value = inspect<T>(key);
      return value.workspaceValue ?? value.globalValue;
    },
    // As in VS Code: the machine's, unless the project sets it.
    update: (key, value) => write(key, value, inspect(key).workspaceValue !== undefined ? 'project' : 'machine'),
    onDidChange: changed.event,
    inspect,
    write,
  };
}
