import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARAMS, BY_ID, BY_CC, SNAPSHOT_PARAMS, SECTIONS, describe, enumValues, optionIndex, FILTER_TYPES, NOTE_VALUES_LFO, NOTE_VALUES_DELAY } from '../js/nvision/params.js';
import { cc, parse, patchSelect, slotNumber, slotName, StreamParser } from '../js/nvision/midi.js';
import { PartState, Observations, makeSnapshot, readSnapshot, FORMAT } from '../js/nvision/patch.js';
import { Link } from '../js/nvision/link.js';
import { SimSynth } from '../js/nvision/sim.js';
import { buildChecks, buildReport, BurstTracker, SWITCHES, BIPOLAR } from '../js/nvision/checks.js';
import { Library, fileNameFor, freeFileName, memoryStorage, FILE_EXT } from '../js/store.js';
import { FACTORY_PATCHES, WAVETABLES } from '../js/data/factory.js';

// The chart on pp. 76-77 of the Reference Manual, typed in a second time, independently of
// params.js: [cc, transmitted]. If the two disagree, one of them was copied wrong.
const CHART = [[1,0],[3,1],[5,1],[7,0],[9,1],[10,0],[11,0],[14,1],[15,1],[16,1],[17,1],[18,1],[20,1],[21,1],[22,1],[23,1],[24,1],[25,1],[26,1],[27,1],[28,1],[29,1],[30,1],[31,0],
  [35,0],[41,0],[47,1],[48,1],[49,1],[50,1],[51,1],[52,1],[53,1],[54,1],[55,1],[56,1],[59,1],[60,1],[61,1],[64,0],[72,1],[73,1],[79,1],[80,1],[81,1],[82,1],[83,1],[84,0],
  [91,1],[92,1],[93,1],[94,1],[95,1],[96,1],[102,0],[103,0],[104,0],[109,0],[110,1],[118,1],[119,1]];

test('the parameter table matches the manual chart: 61 controls, 48 transmitted', () => {
  assert.equal(CHART.length, 61);
  assert.equal(PARAMS.length, 61);
  assert.deepEqual(PARAMS.map(p => p.cc).sort((a, b) => a - b), CHART.map(c => c[0]));
  for (const [number, tx] of CHART) assert.equal(BY_CC.get(number).tx, !!tx, `cc ${number} transmitted flag`);
  assert.equal(PARAMS.filter(p => p.tx).length, 48);
});

test('ids are unique, every control sits in a section, and nothing claims Bank Select', () => {
  assert.equal(new Set(PARAMS.map(p => p.id)).size, PARAMS.length);
  const sections = new Set(SECTIONS.map(s => s.id));
  for (const p of PARAMS) assert.ok(sections.has(p.section), p.id);
  for (const s of SECTIONS) assert.ok(PARAMS.some(p => p.section === s.id), s.id);
  assert.ok(!BY_CC.has(0) && !BY_CC.has(32));
});

test('snapshots hold the sound and leave out part mix and performance controllers', () => {
  const out = ['partLevel', 'pan', 'modWheel', 'expression', 'hold'];
  for (const id of out) assert.ok(!SNAPSHOT_PARAMS.includes(BY_ID[id]), id);
  assert.equal(SNAPSHOT_PARAMS.length, 56);
});

test('option counts follow the manual', () => {
  assert.equal(BY_ID.lfoWave.scale.options.length, 6);
  assert.equal(BY_ID.range.scale.options.length, 4);
  assert.equal(BY_ID.layer2Oct.scale.options.length, 3);
  assert.equal(BY_ID.drive.scale.options.length, 4);
  assert.equal(FILTER_TYPES.length, 9);
  assert.equal(BY_ID.wave1.scale.options.length, 63);
  assert.equal(NOTE_VALUES_LFO.length, 23);
  assert.equal(NOTE_VALUES_DELAY.length, 22);
  assert.equal(NOTE_VALUES_DELAY.at(-1), '2');
});

test('factory tables: 96 patches in slot order, 63 wavetables', () => {
  assert.equal(FACTORY_PATCHES.length, 96);
  FACTORY_PATCHES.forEach(([slot], i) => assert.equal(slotNumber(slot), i + 1));
  assert.equal(FACTORY_PATCHES[0][1], 'Inner Caller');
  assert.equal(FACTORY_PATCHES[95][1], 'Great Start');
  assert.equal(WAVETABLES.length, 63);
  assert.equal(WAVETABLES[62], 'Vector');
});

test('slot names and numbers cover A11 to E86', () => {
  assert.equal(slotNumber('A11'), 1);
  assert.equal(slotNumber('A12'), 2);
  assert.equal(slotNumber('B11'), 49);
  assert.equal(slotNumber('E86'), 240);
  assert.equal(slotNumber('A17'), null);
  assert.equal(slotNumber('F11'), null);
  for (let n = 1; n <= 240; n++) assert.equal(slotNumber(slotName(n)), n);
});

test('messages: CC, patch select and parsing', () => {
  assert.deepEqual(cc(1, 3, 87), [0xB0, 3, 87]);
  assert.deepEqual(cc(16, 119, 200 & 0x7F), [0xBF, 119, 72]);
  assert.deepEqual(patchSelect(2, 71, 3, 2), [[0xB1, 0, 71], [0xB1, 32, 3], [0xC1, 1]]);
  assert.deepEqual(parse([0xB0, 3, 87]), { type: 'cc', channel: 1, number: 3, value: 87 });
  assert.deepEqual(parse([0xC1, 1]), { type: 'program', channel: 2, program: 2 });
  assert.equal(parse([0xF8]), null);
  assert.equal(parse([0x90, 60, 0]).type, 'noteOff');
});

test('the stream parser handles running status, real-time bytes and SysEx', () => {
  const sp = new StreamParser();
  assert.deepEqual(sp.feed([0xB0, 3, 10, 3, 11, 0xF8, 9, 0xFE, 40]), [[0xB0, 3, 10], [0xB0, 3, 11], [0xB0, 9, 40]]);
  assert.deepEqual(sp.feed([0xF0, 0x41, 1, 2, 0xF7, 0xC0, 5, 6]), [[0xC0, 5], [0xC0, 6]]);
  assert.deepEqual(sp.feed([0xB0, 3]), []);
  assert.deepEqual(sp.feed([99]), [[0xB0, 3, 99]]);
});

test('a part knows only what it was told, and sends only that', () => {
  const part = new PartState();
  assert.equal(part.get('cutoff'), null);
  assert.deepEqual(part.messages(1), []);
  part.set('cutoff', 87); part.set('resonance', 300); part.set('pan', 70); part.set('nonsense', 5);
  assert.equal(part.get('resonance'), 127);
  assert.deepEqual(part.messages(3), [[0xB2, 3, 87], [0xB2, 9, 127]]);       // pan is not part of the sound
  assert.deepEqual(part.snapshotValues(), { cutoff: 87, resonance: 127 });
  part.forget('cutoff');
  assert.equal(part.knownCount(), 1);
});

test('snapshot files: round trip, and bad files are refused with a reason', () => {
  const snap = makeSnapshot({ name: '  Glass\tPad  ', category: 'Pad/Str', base: 'A12', values: { cutoff: 80, wave1: 12 }, appVersion: '0.1.0' });
  assert.equal(snap.name, 'Glass Pad');
  const back = readSnapshot(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(back, snap);
  assert.throws(() => readSnapshot(null), /not a snapshot/);
  assert.throws(() => readSnapshot({ format: 'other' }), /not an n\/vision snapshot/);
  assert.throws(() => readSnapshot({ format: FORMAT, version: 99, values: {} }), /newer version/);
  assert.throws(() => readSnapshot({ format: FORMAT, version: 1, values: { cutoff: 128 } }), /0 to 127/);
  assert.throws(() => readSnapshot({ format: FORMAT, version: 1, values: { cutoff: '80' } }), /0 to 127/);
  const loose = readSnapshot({ format: FORMAT, version: 1, name: '', category: 'Nope', base: 'Z99', values: { cutoff: 1, fromTheFuture: 5 } });
  assert.equal(loose.name, 'Untitled');
  assert.equal(loose.category, 'Other');
  assert.equal(loose.base, '');
  assert.deepEqual(loose.values, { cutoff: 1 });
});

test('readings: exact ranges are plain numbers, bipolar depths are a guess, switches name their position', () => {
  assert.deepEqual(describe(BY_ID.cutoff, 87), { text: '87', sure: true });
  assert.deepEqual(describe(BY_ID.posLfo, 76), { text: '+12', sure: false });
  assert.deepEqual(describe(BY_ID.posLfo, 64), { text: '0', sure: false });
  assert.deepEqual(describe(BY_ID.posLfo, 0), { text: '−63', sure: false });
  assert.deepEqual(describe(BY_ID.lfoWave, 1), { text: 'TRI', sure: false });
  assert.deepEqual(describe(BY_ID.lfoWave, 99), { text: '99', sure: false });
  assert.deepEqual(describe(BY_ID.cutoff, null), { text: '–', sure: true });
  assert.equal(optionIndex(BY_ID.portaSw, 0), 0);
  assert.equal(optionIndex(BY_ID.portaSw, 1), 1);
  assert.equal(optionIndex(BY_ID.portaSw, 127), 1);
  assert.deepEqual(enumValues(BY_ID.portaSw), [0, 127]);
});

test('a switch is learned once the panel has sent every position, and then the learned values are used', () => {
  const obs = new Observations();
  const wave = BY_ID.lfoWave;
  for (const v of [0, 25, 51, 76, 102]) obs.note(1, 17, v);
  assert.equal(obs.learned(wave), null);                         // five of six positions
  obs.note(1, 17, 127); obs.note(1, 17, 25);
  assert.deepEqual(obs.learned(wave), [0, 25, 51, 76, 102, 127]);
  assert.deepEqual(describe(wave, 51, obs.learned(wave)), { text: 'SAW UP', sure: true });
  assert.deepEqual(enumValues(wave, obs.learned(wave)), [0, 25, 51, 76, 102, 127]);
  assert.equal(obs.learned(BY_ID.filterType), null);              // never transmitted, so never learned
  const restored = new Observations(JSON.parse(JSON.stringify(obs)));
  assert.deepEqual(restored.learned(wave), [0, 25, 51, 76, 102, 127]);
  assert.deepEqual(restored.range(17), [0, 127]);
});

test('the send queue keeps only the newest value per control and keeps order across sends', async () => {
  const sent = [];
  let fire = null;
  const transport = { send: async (messages, interval) => { sent.push({ messages, interval }); } };
  const link = new Link(transport, { setTimer: fn => { fire = fn; return 1; } });
  for (let v = 0; v <= 100; v++) link.control(1, 3, v);
  link.control(1, 9, 5);
  link.control(2, 3, 7);
  fire();
  await link.sendNow([[0xB0, 110, 1]], 3);
  assert.deepEqual(sent, [
    { messages: [[0xB0, 3, 100], [0xB0, 9, 5], [0xB1, 3, 7]], interval: 0 },
    { messages: [[0xB0, 110, 1]], interval: 3 },
  ]);
});

test('a failed send is reported and does not block the next one', async () => {
  const errors = []; let calls = 0;
  const transport = { send: async () => { if (++calls === 1) throw new Error('No MIDI device is connected'); } };
  const link = new Link(transport, { onError: e => errors.push(e.message) });
  await link.sendNow([[0xB0, 3, 1]]);
  await link.sendNow([[0xB0, 3, 2]]);
  assert.deepEqual(errors, ['No MIDI device is connected']);
  assert.equal(calls, 2);
});

test('the simulated synth: receives by part channel, transmits only what the chart says it does', () => {
  const sim = new SimSynth({ lower: 4, upper: 5 });
  const heard = [];
  sim.onTransmit(b => heard.push(b));
  sim.receive(cc(5, 3, 44)); sim.receive(cc(9, 3, 1));
  for (const m of patchSelect(4, 71, 3, 2)) sim.receive(m);
  assert.equal(sim.state.upper[3], 44);
  assert.equal(sim.state.lower[3], undefined);
  assert.deepEqual([sim.bank.lower, sim.program.lower], [[71, 3], 2]);
  assert.equal(sim.move('cutoff', 90), true);
  assert.equal(sim.move('filterType', 2), false);
  assert.deepEqual(heard, [[0xB3, 3, 90]]);
});

test('checks and report reflect what was heard', () => {
  const obs = new Observations();
  const burst = new BurstTracker();
  const ctx = () => ({ version: '0.1.0', kind: 'native', ports: { sources: [{ id: 1, name: 'n/vision' }], destinations: [{ id: 2, name: 'n/vision' }] }, connected: { in: 'n/vision', out: 'n/vision' },
    channels: { lower: 1, upper: 2 }, obs, heardChannels: new Set([1]), programs: [], burst: burst.best, answers: {}, log: ['x'], now: 'T' });
  let rows = Object.fromEntries(buildChecks(ctx()).map(r => [r.id, r]));
  assert.equal(rows.ports.state, 'done');
  assert.equal(rows.hears.state, 'todo');
  assert.equal(rows.switches.result, `0 of ${SWITCHES.length} learned.`);
  const sim = new SimSynth();
  let t = 0;
  sim.onTransmit(b => { const m = parse(b); obs.note(m.channel, m.number, m.value); burst.note(m.number, t += 5); });
  for (const p of SWITCHES) sim.cycle(p.id);
  for (const p of BIPOLAR) { sim.move(p.id, 1); sim.move(p.id, 127); }
  rows = Object.fromEntries(buildChecks(ctx()).map(r => [r.id, r]));
  assert.equal(rows.hears.state, 'done');
  assert.equal(rows.switches.state, 'done');
  assert.equal(rows.bipolar.state, 'done');
  assert.equal(rows.manual.state, 'done');                       // many different controls close together
  assert.equal(rows.patchIn.state, 'todo');
  const report = buildReport(ctx());
  assert.match(report, /VISION FORGE 0\.1\.0 hardware report/);
  assert.match(report, / 17 WAVE .*learned SINE=0, TRI=1/);
  assert.match(report, /  3 FREQ: not heard/);
  assert.match(report, / 60 POSITION LFO .*: 1 127/);
});

test('a burst is counted only when controls arrive close together', () => {
  const b = new BurstTracker(250);
  b.note(3, 0); b.note(9, 100); b.note(3, 150);
  assert.equal(b.best, 2);
  b.note(14, 1000); b.note(15, 1001); b.note(16, 1002);
  assert.equal(b.best, 3);
});

class FakeBackend {
  constructor(files = {}) { this.files = { ...files }; this.writes = []; }
  async list() { return Object.entries(this.files).map(([file, text]) => ({ file, text })); }
  async write(file, text) { this.writes.push(file); this.files[file] = text; }
  async remove(file) { delete this.files[file]; }
}

test('library: save, rename moves the file, same names get separate files, delete removes the file', async () => {
  const backend = new FakeBackend();
  const lib = new Library(backend);
  await lib.load();
  const a = await lib.save(makeSnapshot({ name: 'Glass Pad', values: { cutoff: 1 } }));
  const b = await lib.save(makeSnapshot({ name: 'Glass Pad', values: { cutoff: 2 } }));
  assert.deepEqual(Object.keys(backend.files).sort(), ['Glass Pad 2.nvsnap', 'Glass Pad.nvsnap']);
  assert.equal(lib.fileOf(a.id), 'Glass Pad.nvsnap');
  assert.equal(lib.fileOf(b.id), 'Glass Pad 2.nvsnap');
  await lib.save({ ...a, name: 'Ice: Pad/1' });
  assert.deepEqual(Object.keys(backend.files).sort(), ['Glass Pad 2.nvsnap', 'Ice Pad 1.nvsnap']);
  await lib.save({ ...b, values: { cutoff: 9 } });                // update in place keeps its own file
  assert.deepEqual(Object.keys(backend.files).sort(), ['Glass Pad 2.nvsnap', 'Ice Pad 1.nvsnap']);
  await lib.remove(b.id);
  assert.deepEqual(Object.keys(backend.files), ['Ice Pad 1.nvsnap']);
  const again = new Library(backend);
  await again.load();
  assert.equal(again.items.length, 1);
  assert.equal(again.items[0].name, 'Ice: Pad/1');
  assert.deepEqual(again.items[0].values, { cutoff: 1 });
});

test('library: files that are not snapshots are reported and never touched', async () => {
  const good = JSON.stringify(makeSnapshot({ name: 'Keep', values: { cutoff: 3 } }));
  const backend = new FakeBackend({ 'Keep.nvsnap': good, 'Broken.nvsnap': '{oops', 'Other.nvsnap': '{"format":"x"}', 'Copy of Keep.nvsnap': good });
  const lib = new Library(backend);
  await lib.load();
  assert.equal(lib.items.length, 1);
  assert.deepEqual(lib.unreadable.map(u => u.file).sort(), ['Broken.nvsnap', 'Copy of Keep.nvsnap', 'Other.nvsnap']);
  assert.equal(Object.keys(backend.files).length, 4);
  assert.deepEqual(backend.writes, []);
});

test('library: importing the same file twice gives two snapshots, and junk is refused', async () => {
  const lib = new Library(new FakeBackend());
  await lib.load();
  const text = JSON.stringify(makeSnapshot({ name: 'Bell', values: { cutoff: 3 } }));
  const one = await lib.importText(text), two = await lib.importText(text);
  assert.notEqual(one.id, two.id);
  assert.equal(lib.items.length, 2);
  await assert.rejects(lib.importText('hello'), /not JSON/);
  await assert.rejects(lib.importText('{"format":"nvision-snapshot","version":1}'), /no parameter values/);
});

test('file names are safe and readable', () => {
  assert.equal(fileNameFor('Ice: Pad/1'), 'Ice Pad 1' + FILE_EXT);
  assert.equal(fileNameFor('...hidden'), 'hidden' + FILE_EXT);
  assert.equal(fileNameFor('   '), 'Untitled' + FILE_EXT);
  assert.equal(fileNameFor('แพดแก้ว'), 'แพดแก้ว' + FILE_EXT);
  const taken = new Map([['A.nvsnap', 'x'], ['A 2.nvsnap', 'y']]);
  assert.equal(freeFileName({ id: 'z', name: 'A' }, taken), 'A 3.nvsnap');
  assert.equal(freeFileName({ id: 'y', name: 'A' }, taken), 'A 2.nvsnap');
  const s = memoryStorage(); s.setItem('k', 1); assert.equal(s.getItem('k'), '1');
});
