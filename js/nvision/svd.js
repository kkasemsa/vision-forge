// The n/vision backup file (BACKUP/NVISIONBackup.svd), as far as it has been worked out from one
// real file (system program 1.01):
//
//   0x00  2 bytes, then "SVD5"
//   0x10  directory: 16-byte entries  { tag[4], "DD25", offset u32le, size u32le }
//           PRFa  128 records x 11524 bytes   patterns (name at +0x00)
//           PATa  256 records x  2048 bytes   patches: slots A11-E86 are records 0-239
//           SYSa  system settings             DIFa  device info
//   chunk  { count u32le, recordSize u32le, headerSize u32le (16), 0 } then the records
//   patch record   +0x00 16-byte header, the same in every record
//                  +0x10 name, 16 ASCII characters padded with spaces
//                  +0x20 category number (21 Bass, 34 Lead, 36 Pad/Str, 37 Bellpad, 38 PolyKey,
//                        39 FX, 40 Pluck, 42 Pulsating; 0 in INITIAL TONE)
//
// The sound parameters inside a record are not decoded yet, so the library moves whole records.
// No checksum has been found, but an edited file has not been restored to a unit yet.

export const PATCH_SIZE = 2048;
export const SLOT_COUNT = 240;
export const NAME_LENGTH = 16;
export const BACKUP_FILE_NAME = 'NVISIONBackup.svd';
export const CATEGORY_NUMBERS = { 0: 'No category', 21: 'Bass', 34: 'Lead', 36: 'Pad/Str', 37: 'Bellpad', 38: 'PolyKey', 39: 'FX', 40: 'Pluck', 42: 'Pulsating' };
export const PATCH_FILE_FORMAT = 'nvision-patch';

const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

function readChunk(bytes, entry) {
  if (entry.offset + 16 > bytes.length || entry.offset + entry.size > bytes.length) throw new Error(`The ${entry.tag} section runs past the end of the file.`);
  const count = u32(bytes, entry.offset), recordSize = u32(bytes, entry.offset + 4), headerSize = u32(bytes, entry.offset + 8);
  if (headerSize + count * recordSize !== entry.size) throw new Error(`The ${entry.tag} section has an unexpected size.`);
  return { ...entry, count, recordSize, first: entry.offset + headerSize };
}

/** Text a name field can hold: printable ASCII, 16 characters. */
export function cleanPatchName(name) {
  return String(name ?? '').normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_LENGTH);
}

export class Backup {
  /** Reads a backup file. Throws with a plain reason if it is not one this app understands. */
  constructor(input) {
    const bytes = new Uint8Array(input);
    if (bytes.length < 0x60 || ascii(bytes, 2, 4) !== 'SVD5') throw new Error('This is not an n/vision backup file (no SVD5 header).');
    const dir = {};
    for (let o = 0x10; o + 16 <= bytes.length && ascii(bytes, o + 4, 4) === 'DD25'; o += 16) {
      const tag = ascii(bytes, o, 4);
      dir[tag] = { tag, offset: u32(bytes, o + 8), size: u32(bytes, o + 12) };
    }
    if (!dir.PATa) throw new Error('This backup file has no patch section.');
    this.pat = readChunk(bytes, dir.PATa);
    if (this.pat.recordSize !== PATCH_SIZE || this.pat.count < SLOT_COUNT) throw new Error(`The patch section is not the layout this app knows (${this.pat.count} records of ${this.pat.recordSize} bytes).`);
    this.prf = dir.PRFa ? readChunk(bytes, dir.PRFa) : null;
    this.bytes = bytes.slice();
    this.header = this.record(0).slice(0, 16);
    for (let i = 0; i < this.pat.count; i++) {
      if (!this.record(i).subarray(0, 16).every((v, k) => v === this.header[k])) throw new Error(`Patch record ${i + 1} does not start the way the others do.`);
    }
    this.changes = 0;
  }

  offset(i) {
    if (!Number.isInteger(i) || i < 0 || i >= SLOT_COUNT) throw new Error('That slot does not exist.');
    return this.pat.first + i * PATCH_SIZE;
  }
  /** A view of record i (0-based, any record including the 16 past E86). */
  record(i) { const o = this.pat.first + i * PATCH_SIZE; return this.bytes.subarray(o, o + PATCH_SIZE); }

  name(i) { const o = this.offset(i); return ascii(this.bytes, o + 0x10, NAME_LENGTH).replace(/\s+$/, ''); }
  categoryNumber(i) { return this.bytes[this.offset(i) + 0x20]; }
  category(i) { return CATEGORY_NUMBERS[this.categoryNumber(i)] ?? `Category ${this.categoryNumber(i)}`; }
  slots() { return Array.from({ length: SLOT_COUNT }, (_, i) => ({ index: i, name: this.name(i), category: this.category(i) })); }
  presetNames() {
    if (!this.prf) return [];
    return Array.from({ length: this.prf.count }, (_, i) => ascii(this.bytes, this.prf.first + i * this.prf.recordSize, NAME_LENGTH).replace(/\s+$/, ''));
  }

  rename(i, name) {
    const clean = cleanPatchName(name);
    if (!clean) throw new Error('A patch name needs at least one letter or digit (plain Latin characters only).');
    const o = this.offset(i) + 0x10;
    for (let k = 0; k < NAME_LENGTH; k++) this.bytes[o + k] = k < clean.length ? clean.charCodeAt(k) : 0x20;
    this.changes++;
    return clean;
  }
  setCategory(i, number) {
    if (!(number in CATEGORY_NUMBERS)) throw new Error('That category is not one the factory patches use.');
    this.bytes[this.offset(i) + 0x20] = number; this.changes++;
  }
  copy(from, to) {
    const a = this.offset(from), b = this.offset(to);
    if (a !== b) { this.bytes.copyWithin(b, a, a + PATCH_SIZE); this.changes++; }
  }
  swap(i, j) {
    const a = this.offset(i), b = this.offset(j);
    if (a === b) return;
    const keep = this.bytes.slice(a, a + PATCH_SIZE);
    this.bytes.copyWithin(a, b, b + PATCH_SIZE);
    this.bytes.set(keep, b);
    this.changes++;
  }
  /** Moves a patch to another slot; the patches in between shift by one. */
  move(from, to) {
    this.offset(from); this.offset(to);
    const step = from < to ? 1 : -1;
    const before = this.changes;
    for (let i = from; i !== to; i += step) this.swap(i, i + step);
    this.changes = before + (from === to ? 0 : 1);
  }

  /** One patch as a file of its own, so it can be kept and put into another backup later. */
  exportPatch(i) {
    const rec = this.record(i).slice(); this.offset(i);
    let bin = ''; for (const v of rec) bin += String.fromCharCode(v);
    return { format: PATCH_FILE_FORMAT, version: 1, name: this.name(i), category: this.category(i), size: PATCH_SIZE, data: btoa(bin) };
  }
  importPatch(i, file) {
    const o = this.offset(i);
    if (!file || file.format !== PATCH_FILE_FORMAT) throw new Error('This is not an n/vision patch file.');
    if (file.version !== 1 || typeof file.data !== 'string') throw new Error('This patch file is a kind this version of the app cannot read.');
    let bin; try { bin = atob(file.data); } catch { throw new Error('The patch file is damaged.'); }
    if (bin.length !== PATCH_SIZE) throw new Error('The patch file is damaged (wrong length).');
    const rec = Uint8Array.from(bin, c => c.charCodeAt(0));
    if (!rec.subarray(0, 16).every((v, k) => v === this.header[k])) throw new Error('This patch was saved from a different system version than this backup.');
    this.bytes.set(rec, o); this.changes++;
    return this.name(i);
  }

  /** The whole file, ready for the RESTORE folder. Same length as the file that was opened. */
  toBytes() { return this.bytes.slice(); }
}
