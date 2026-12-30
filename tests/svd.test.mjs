import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Backup, PATCH_SIZE, cleanPatchName, BACKUP_FILE_NAME } from '../js/nvision/svd.js';

// A made-up file with the same layout as a real backup (the real one holds Roland's factory
// sounds, so it is not kept in this repository).
function fakeBackup({ patches = 256, prfCount = 4, prfSize = 64 } = {}) {
  const prfLen = 16 + prfCount * prfSize, patLen = 16 + patches * PATCH_SIZE, sysLen = 16 + 8;
  const out = new Uint8Array(0x50 + prfLen + patLen + sysLen);
  const dv = new DataView(out.buffer);
  const text = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  out[0] = 0x4e; text(2, 'SVD5');
  let at = 0x50;
  [['PRFa', prfLen], ['PATa', patLen], ['SYSa', sysLen]].forEach(([tag, len], n) => { text(0x10 + n * 16, tag + 'DD25'); dv.setUint32(0x18 + n * 16, at, true); dv.setUint32(0x1c + n * 16, len, true); at += len; });
  const chunk = (o, count, size) => { dv.setUint32(o, count, true); dv.setUint32(o + 4, size, true); dv.setUint32(o + 8, 16, true); };
  chunk(0x50, prfCount, prfSize);
  for (let i = 0; i < prfCount; i++) text(0x60 + i * prfSize, `Pattern ${i + 1}`.padEnd(16));
  const pat = 0x50 + prfLen; chunk(pat, patches, PATCH_SIZE);
  for (let i = 0; i < patches; i++) {
    const o = pat + 16 + i * PATCH_SIZE;
    out.set([0, 0, 0, 0, 1, 1, 6, 0, 0x10, 0, 0, 0, 0, 0, 0, 0], o);
    text(o + 0x10, (i < 3 ? ['Alpha', 'Beta', 'Gamma'][i] : 'INITIAL TONE').padEnd(16));
    out[o + 0x20] = i < 3 ? [37, 21, 34][i] : 0;
    for (let k = 0x30; k < PATCH_SIZE; k += 97) out[o + k] = (i * 7 + k) & 0x7f;
  }
  chunk(pat + patLen, 1, 8);
  return out;
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

test('a backup opens, lists 240 slots, and writes back byte for byte', () => {
  const raw = fakeBackup();
  const b = new Backup(raw);
  const slots = b.slots();
  assert.equal(slots.length, 240);
  assert.deepEqual(slots.slice(0, 4).map(s => [s.name, s.category]), [['Alpha', 'Bellpad'], ['Beta', 'Bass'], ['Gamma', 'Lead'], ['INITIAL TONE', 'No category']]);
  assert.deepEqual(b.presetNames(), ['Pattern 1', 'Pattern 2', 'Pattern 3', 'Pattern 4']);
  assert.ok(same(b.toBytes(), raw));
  assert.equal(b.changes, 0);
  assert.equal(BACKUP_FILE_NAME, 'NVISIONBackup.svd');
});

test('rename and category change touch only those bytes', () => {
  const raw = fakeBackup(), b = new Backup(raw);
  assert.equal(b.rename(1, '  Wärm   Sub ✨ with a long tail '), 'Warm Sub with a ');
  b.setCategory(1, 36);
  const out = b.toBytes();
  const changed = []; for (let i = 0; i < raw.length; i++) if (raw[i] !== out[i]) changed.push(i);
  const rec = b.offset(1);
  assert.ok(changed.every(i => i >= rec + 0x10 && i <= rec + 0x20));
  assert.equal(b.name(1), 'Warm Sub with a');
  assert.equal(b.category(1), 'Pad/Str');
  assert.throws(() => b.rename(1, 'แพด'), /at least one/);
  assert.throws(() => b.setCategory(1, 99), /category/);
  assert.equal(cleanPatchName('a\u0000b'), 'ab');
});

test('copy, swap and move rearrange whole records and can be undone', () => {
  const raw = fakeBackup(), b = new Backup(raw);
  b.swap(0, 239); assert.equal(b.name(239), 'Alpha'); assert.equal(b.name(0), 'INITIAL TONE');
  b.swap(239, 0); assert.ok(same(b.toBytes(), raw));
  b.move(0, 2); assert.deepEqual([b.name(0), b.name(1), b.name(2)], ['Beta', 'Gamma', 'Alpha']);
  b.move(2, 0); assert.ok(same(b.toBytes(), raw));
  b.copy(0, 5); assert.equal(b.name(5), 'Alpha'); assert.ok(same(b.record(5), b.record(0)));
  assert.equal(b.toBytes().length, raw.length);
  assert.throws(() => b.swap(0, 240), /does not exist/);       // the 16 records past E86 are left alone
  assert.throws(() => b.copy(-1, 0), /does not exist/);
});

test('a single patch can be saved to a file and put back, and bad files are refused', () => {
  const raw = fakeBackup(), b = new Backup(raw);
  const file = JSON.parse(JSON.stringify(b.exportPatch(2)));
  assert.equal(file.name, 'Gamma');
  b.copy(10, 2); assert.equal(b.name(2), 'INITIAL TONE');
  assert.equal(b.importPatch(2, file), 'Gamma');
  assert.ok(same(b.toBytes(), raw));
  assert.throws(() => b.importPatch(2, { format: 'x' }), /not an n\/vision patch file/);
  assert.throws(() => b.importPatch(2, { ...file, data: file.data.slice(8) }), /damaged/);
  const other = { ...file, data: btoa('\u0001' + atob(file.data).slice(1)) };
  assert.throws(() => b.importPatch(2, other), /different system version/);
  assert.ok(same(b.toBytes(), raw));                            // refused files change nothing
});

test('files that are not backups are refused with a reason', () => {
  assert.throws(() => new Backup(new Uint8Array(10)), /SVD5/);
  assert.throws(() => new Backup(new TextEncoder().encode('x'.repeat(200))), /SVD5/);
  const cut = fakeBackup().slice(0, 5000);
  assert.throws(() => new Backup(cut), /past the end/);
  assert.throws(() => new Backup(fakeBackup({ patches: 100 })), /not the layout/);
  const odd = fakeBackup(); odd[0x50 + 16 + 4 * 64 + 16 + 3 * PATCH_SIZE + 5] = 9;
  assert.throws(() => new Backup(odd), /record 4 does not start/);
});
