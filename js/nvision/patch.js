// The editor's picture of the synth, and the snapshot file format.
//
// The n/vision has no patch dump, so the app can only know a value that it sent itself or that
// the panel transmitted. Everything else is "unknown" and is left alone when a snapshot is sent.
import { PARAMS, BY_ID, BY_CC, SNAPSHOT_PARAMS } from './params.js';
import { cc } from './midi.js';

export const FORMAT = 'nvision-snapshot';
export const FORMAT_VERSION = 1;
export const CATEGORIES = ['Bellpad', 'Pad/Str', 'PolyKey', 'Pulsating', 'Lead', 'Bass', 'Pluck', 'FX', 'Other'];

/** One sound-generator part (LOWER or UPPER): the values the app knows, and where each came from. */
export class PartState {
  constructor() { this.values = {}; this.origin = {}; }

  set(id, value, origin = 'app') {
    if (!BY_ID[id]) return false;
    const v = Math.max(0, Math.min(127, Math.round(value)));
    const changed = this.values[id] !== v;
    this.values[id] = v;
    this.origin[id] = origin;
    return changed;
  }

  get(id) { return this.values[id] ?? null; }
  forget(id) { delete this.values[id]; delete this.origin[id]; }
  clear() { this.values = {}; this.origin = {}; }
  knownCount(params = SNAPSHOT_PARAMS) { return params.filter(p => this.values[p.id] != null).length; }

  /** The messages that set every known value, in table order. */
  messages(channel, params = SNAPSHOT_PARAMS) {
    return params.filter(p => this.values[p.id] != null).map(p => cc(channel, p.cc, this.values[p.id]));
  }

  /** Values worth keeping in a snapshot. */
  snapshotValues() {
    const out = {};
    for (const p of SNAPSHOT_PARAMS) if (this.values[p.id] != null) out[p.id] = this.values[p.id];
    return out;
  }

  load(values, origin = 'app') {
    this.clear();
    for (const [id, v] of Object.entries(values)) this.set(id, v, origin);
  }
}

let counter = 0;
export function newId() {
  counter = (counter + 1) % 1296;
  return Date.now().toString(36) + counter.toString(36).padStart(2, '0') + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
}

export function makeSnapshot({ name, category = 'Other', notes = '', base = '', values, appVersion = '' }) {
  const now = new Date().toISOString();
  return { format: FORMAT, version: FORMAT_VERSION, id: newId(), name: cleanName(name), category, notes, base, values: { ...values }, created: now, modified: now, app: appVersion };
}

export function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || 'Untitled';
}

/**
 * Checks a snapshot read from a file and returns a clean copy, or throws with a plain reason.
 * Unknown parameter ids are dropped (a newer app may know more); bad values are refused.
 */
export function readSnapshot(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('This is not a snapshot file.');
  if (data.format !== FORMAT) throw new Error('This is not an n/vision snapshot file.');
  if (!(data.version >= 1) || data.version > FORMAT_VERSION) throw new Error(`This snapshot was saved by a newer version of the app (file format ${data.version}).`);
  if (!data.values || typeof data.values !== 'object' || Array.isArray(data.values)) throw new Error('The snapshot holds no parameter values.');
  const values = {};
  for (const [id, v] of Object.entries(data.values)) {
    if (!BY_ID[id]) continue;
    if (!Number.isInteger(v) || v < 0 || v > 127) throw new Error(`The value for ${id} is not a number from 0 to 127.`);
    values[id] = v;
  }
  const date = s => (typeof s === 'string' && !Number.isNaN(Date.parse(s)) ? s : new Date().toISOString());
  return {
    format: FORMAT, version: FORMAT_VERSION,
    id: typeof data.id === 'string' && /^[a-z0-9]{4,24}$/.test(data.id) ? data.id : newId(),
    name: cleanName(data.name),
    category: CATEGORIES.includes(data.category) ? data.category : 'Other',
    notes: typeof data.notes === 'string' ? data.notes.slice(0, 2000) : '',
    base: typeof data.base === 'string' && /^[A-E][1-8][1-6]$/.test(data.base) ? data.base : '',
    values, created: date(data.created), modified: date(data.modified),
    app: typeof data.app === 'string' ? data.app.slice(0, 20) : '',
  };
}

/**
 * What the panel has been seen to transmit, per CC: the facts the manual leaves out.
 * A switch whose every position has been seen teaches the app the real value of each position.
 */
export class Observations {
  constructor(saved) { this.byCc = {}; if (saved) this.restore(saved); }

  note(channel, number, value) {
    const o = this.byCc[number] ?? (this.byCc[number] = { seen: [], count: 0, channel });
    o.count++;
    o.channel = channel;
    o.last = value;
    if (!o.seen.includes(value)) o.seen.push(value);
    return o;
  }

  get(number) { return this.byCc[number] ?? null; }
  range(number) { const o = this.byCc[number]; return o?.seen.length ? [Math.min(...o.seen), Math.max(...o.seen)] : null; }

  /**
   * The learned position values of an enum parameter: known once the panel has sent exactly as
   * many different values as the control has positions. On/off switches need both.
   */
  learned(param) {
    if (param.scale.type !== 'enum' || !param.tx) return null;
    const o = this.byCc[param.cc];
    if (!o || o.seen.length !== param.scale.options.length) return null;
    return [...o.seen].sort((a, b) => a - b);
  }

  clear() { this.byCc = {}; }
  toJSON() { return this.byCc; }
  restore(saved) {
    this.byCc = {};
    for (const [k, o] of Object.entries(saved ?? {})) {
      if (!BY_CC.has(Number(k)) && !(Number(k) >= 0 && Number(k) <= 127)) continue;
      if (!o || !Array.isArray(o.seen)) continue;
      this.byCc[k] = { seen: o.seen.filter(v => Number.isInteger(v) && v >= 0 && v <= 127), count: o.count | 0, channel: o.channel | 0, last: o.last };
    }
  }
}

export { PARAMS };
