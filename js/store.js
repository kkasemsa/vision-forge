// Where snapshots and settings are kept.
//   iOS app   one file per snapshot in the app's Documents/Snapshots folder, so they show in the
//             Files app and can be copied, backed up and shared like any other file.
//   browser   localStorage.
// Settings (ports, channels, what the panel was seen to send) stay in localStorage on both.
import { readSnapshot } from './nvision/patch.js';

export const FILE_EXT = '.nvsnap';
const DIR = 'Snapshots';

/** A file name that is safe everywhere and still readable. */
export function fileNameFor(name) {
  const base = name.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^\.+/, '').trim().slice(0, 50) || 'Untitled';
  return base + FILE_EXT;
}

/** Picks a file name for `snap` that no other snapshot is using. `taken`: file name -> snapshot id. */
export function freeFileName(snap, taken) {
  const first = fileNameFor(snap.name);
  const stem = first.slice(0, -FILE_EXT.length);
  // A snapshot that already has a file under this name keeps it, numbered or not.
  for (const [file, id] of taken) {
    if (id === snap.id && file.startsWith(stem) && /^( \d+)?$/.test(file.slice(stem.length, -FILE_EXT.length))) return file;
  }
  if (!taken.has(first)) return first;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} ${n}${FILE_EXT}`;
    if (!taken.has(candidate) || taken.get(candidate) === snap.id) return candidate;
  }
  return `${stem} ${snap.id}${FILE_EXT}`;
}

class MemoryBackend {
  constructor(storage) { this.storage = storage; this.key = 'visionforge.snapshots'; }
  async list() {
    try { return Object.entries(JSON.parse(this.storage?.getItem(this.key) ?? '{}')).map(([file, text]) => ({ file, text })); } catch { return []; }
  }
  all() { try { return JSON.parse(this.storage?.getItem(this.key) ?? '{}'); } catch { return {}; } }
  async write(file, text) { const a = this.all(); a[file] = text; this.storage?.setItem(this.key, JSON.stringify(a)); }
  async remove(file) { const a = this.all(); delete a[file]; this.storage?.setItem(this.key, JSON.stringify(a)); }
}

class FilesBackend {
  constructor(fs) { this.fs = fs; }
  async ensure() { try { await this.fs.mkdir({ path: DIR, directory: 'DOCUMENTS', recursive: true }); } catch { /* already there */ } }
  async list() {
    await this.ensure();
    const { files } = await this.fs.readdir({ path: DIR, directory: 'DOCUMENTS' });
    const out = [];
    for (const f of files) {
      if (f.type !== 'file' || !f.name.endsWith(FILE_EXT)) continue;
      try {
        const { data } = await this.fs.readFile({ path: `${DIR}/${f.name}`, directory: 'DOCUMENTS', encoding: 'utf8' });
        out.push({ file: f.name, text: data });
      } catch { out.push({ file: f.name, text: null }); }
    }
    return out;
  }
  async write(file, text) { await this.ensure(); await this.fs.writeFile({ path: `${DIR}/${file}`, directory: 'DOCUMENTS', encoding: 'utf8', data: text }); }
  async remove(file) { await this.fs.deleteFile({ path: `${DIR}/${file}`, directory: 'DOCUMENTS' }); }
}

export class Library {
  constructor(backend) { this.backend = backend; this.items = []; this.files = new Map(); this.unreadable = []; }

  /** Reads every snapshot. Files that are not valid snapshots are listed in `unreadable`, never deleted. */
  async load() {
    this.items = []; this.files = new Map(); this.unreadable = [];
    for (const { file, text } of await this.backend.list()) {
      try {
        const snap = readSnapshot(JSON.parse(text));
        if (this.items.some(s => s.id === snap.id)) { this.unreadable.push({ file, reason: 'A copy of a snapshot that is already in the library.' }); continue; }
        this.items.push(snap); this.files.set(file, snap.id);
      } catch (err) { this.unreadable.push({ file, reason: err.message }); }
    }
    this.sort();
    return this.items;
  }

  sort() { this.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })); }
  get(id) { return this.items.find(s => s.id === id) ?? null; }
  fileOf(id) { for (const [file, sid] of this.files) if (sid === id) return file; return null; }

  /** Adds or updates a snapshot. The file is read back and checked before the old one is removed. */
  async save(snap) {
    const clean = readSnapshot(snap);
    clean.modified = new Date().toISOString();
    const text = JSON.stringify(clean, null, 1);
    readSnapshot(JSON.parse(text));
    const previous = this.fileOf(clean.id);
    const file = freeFileName(clean, this.files);
    await this.backend.write(file, text);
    if (previous && previous !== file) { await this.backend.remove(previous); this.files.delete(previous); }
    this.files.set(file, clean.id);
    const i = this.items.findIndex(s => s.id === clean.id);
    if (i >= 0) this.items[i] = clean; else this.items.push(clean);
    this.sort();
    return clean;
  }

  async remove(id) {
    const file = this.fileOf(id);
    if (file) { await this.backend.remove(file); this.files.delete(file); }
    this.items = this.items.filter(s => s.id !== id);
  }

  /** Imports file text. A snapshot whose id is already in the library comes in as a separate copy. */
  async importText(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('This file is not a snapshot (it is not JSON).'); }
    const snap = readSnapshot(data);
    if (this.get(snap.id)) snap.id = readSnapshot({ ...snap, id: undefined }).id;
    return this.save(snap);
  }
}

export async function createLibrary(isNative) {
  if (isNative) {
    try {
      const { registerPlugin } = await import('./vendor/capacitor-core.js');
      return new Library(new FilesBackend(registerPlugin('Filesystem')));
    } catch { /* fall through */ }
  }
  let storage = null;
  try { storage = globalThis.localStorage ?? null; storage?.getItem('x'); } catch { storage = null; }
  return new Library(new MemoryBackend(storage ?? memoryStorage()));
}

export function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); } };
}

const SETTINGS_KEY = 'visionforge.settings';
export function loadSettings() {
  try { return JSON.parse(globalThis.localStorage?.getItem(SETTINGS_KEY) ?? '{}') ?? {}; } catch { return {}; }
}
export function saveSettings(settings) {
  try { globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode: settings last for this visit only */ }
}

/**
 * Hands a file to the user. In the iOS app it is written under the app's folder in Files and the
 * path is returned; in a browser it is downloaded and null is returned.
 */
export async function deliverFile(isNative, folder, name, bytes, type = 'application/octet-stream') {
  if (isNative) {
    const { registerPlugin } = await import('./vendor/capacitor-core.js');
    const fs = registerPlugin('Filesystem');
    try { await fs.mkdir({ path: folder, directory: 'DOCUMENTS', recursive: true }); } catch { /* already there */ }
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    await fs.writeFile({ path: `${folder}/${name}`, directory: 'DOCUMENTS', data: btoa(bin) });   // no encoding: data is base64
    return `${folder}/${name}`;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return null;
}
