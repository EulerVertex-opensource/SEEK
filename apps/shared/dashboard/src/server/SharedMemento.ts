import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { KeptState } from './host';

export type { KeptState };

/**
 * A project's loop memory on this machine, shared by every host that opens it (the VS Code
 * extension and the Antigravity App plugin): the loop settings the researcher last set on a
 * dashboard, and the hand-back last announced. Kept per host, a project opened in both would have
 * one host put back settings the researcher changed in the other, and announce a hand-back twice.
 * A key not yet here is read from `legacy` (what VS Code kept before) and moved here when written.
 */
export class SharedMemento implements KeptState {
  private readonly file: string;

  constructor(root: string, private readonly legacy?: { get<T>(key: string): T | undefined }, home = os.homedir()) {
    const id = crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16);
    this.file = path.join(home, '.research-assistant', 'projects', `${id}.json`);
  }

  private read(): Record<string, unknown> {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }

  get<T>(key: string, fallback?: T): T | undefined {
    const values = this.read();
    if (Object.prototype.hasOwnProperty.call(values, key)) return values[key] as T;
    return this.legacy?.get<T>(key) ?? fallback;
  }

  async update(key: string, value: unknown): Promise<void> {
    const values = this.read();
    if (value === undefined) delete values[key]; else values[key] = value;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(values, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }
}
