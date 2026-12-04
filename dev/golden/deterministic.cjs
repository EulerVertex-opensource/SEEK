// Preloaded (node --require) into every golden-run process so two builds see the same clock,
// random numbers, and pid. Each step sets SEEK_GOLDEN_NOW; the clock stands still within a step.
'use strict';
const crypto = require('crypto');

const now = Number(process.env.SEEK_GOLDEN_NOW || Date.parse('2026-01-01T00:00:00Z'));
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(now); else super(...args); }
  static now() { return now; }
}
global.Date = FixedDate;

let seed = Number(process.env.SEEK_GOLDEN_SEED || 1) >>> 0;
function next() {
  seed = (seed + 0x6D2B79F5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
Math.random = next;
const bytes = (size) => { const buffer = Buffer.alloc(size); for (let i = 0; i < size; i++) buffer[i] = Math.floor(next() * 256); return buffer; };
const define = (target, key, value) => { try { Object.defineProperty(target, key, { value, configurable: true, writable: true }); } catch { /* not overridable here */ } };
define(crypto, 'randomBytes', (size, callback) => { const value = bytes(size); if (callback) { callback(null, value); return undefined; } return value; });
const uuid = () => {
  const b = bytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
define(crypto, 'randomUUID', uuid);
define(crypto, 'getRandomValues', (array) => { const b = bytes(array.byteLength); new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(b); return array; });
if (globalThis.crypto) define(globalThis.crypto, 'randomUUID', uuid);
try { Object.defineProperty(process, 'pid', { value: 4242, configurable: true }); } catch { /* keep the real pid */ }
