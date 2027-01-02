// VISION FORGE: screens and wiring. The rules (parameters, snapshots, checks) live in js/nvision/.
import { VERSION } from './version.js';
import { createTransport, isNative } from './transport.js';
import { createLibrary, loadSettings, saveSettings, fileNameFor, deliverFile } from './store.js';
import { Backup, BACKUP_FILE_NAME, CATEGORY_NUMBERS, SLOT_COUNT } from './nvision/svd.js';
import { PARAMS, SECTIONS, BY_ID, BY_CC, SNAPSHOT_PARAMS, describe, enumValues, optionIndex } from './nvision/params.js';
import { PartState, Observations, makeSnapshot, CATEGORIES } from './nvision/patch.js';
import { Link } from './nvision/link.js';
import { cc, parse, patchSelect, slotNumber, slotName, noteOn, noteOff } from './nvision/midi.js';
import { buildChecks, buildReport, BurstTracker, SWITCHES } from './nvision/checks.js';
import { FACTORY_PATCHES } from './data/factory.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PARTS = ['lower', 'upper'];
const PART_NAME = { lower: 'Lower', upper: 'Upper' };
const SMALL_ENUM = 4;      // switches with up to this many positions show every position as a button

const saved = loadSettings();
const blankCur = () => ({ snapId: null, name: '', category: 'Other', notes: '', base: '', dirty: false });
const state = {
  tab: 'edit',
  part: saved.part === 'upper' ? 'upper' : 'lower',
  parts: { lower: new PartState(), upper: new PartState() },
  cur: { lower: blankCur(), upper: blankCur() },
  channels: { lower: clampCh(saved.channels?.lower, 1), upper: clampCh(saved.channels?.upper, 2) },
  obs: new Observations(saved.obs),
  answers: saved.answers ?? {},
  portNames: saved.portNames ?? null,
  focus: null,
  ports: { sources: [], destinations: [] },
  connected: null,           // { in, out } port names
  heardChannels: new Set(),
  programs: [],
  burst: new BurstTracker(),
  stray: null,
  log: [],
  list: 'mine', search: '', cat: 'All',
  backup: null,              // the opened synth backup file (Backup), kept in memory only
  backupView: 'patches',     // 'patches' | 'patterns'
  pe: null,                  // step editor: { index, part, page, base, sel: { step, note } | null }
};
for (const part of PARTS) {
  const w = saved.work?.[part];
  if (w?.values) state.parts[part].load(w.values);
  if (w?.cur) state.cur[part] = { ...blankCur(), ...w.cur };
}
state.theme = saved.theme === 'abyss' ? 'abyss' : 'panel';
state.view = saved.view === 'all' ? 'all' : 'pages';
state.page = typeof saved.page === 'string' ? saved.page : 'osc';
function applyTheme() { if (state.theme === 'panel') document.documentElement.dataset.theme = 'panel'; else delete document.documentElement.dataset.theme; }
applyTheme();
function clampCh(v, fallback) { return Number.isInteger(v) && v >= 1 && v <= 16 ? v : fallback; }

let transport, link, library;
let persistTimer = null;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => saveSettings({
    part: state.part, theme: state.theme, view: state.view, page: state.page, channels: state.channels, obs: state.obs.toJSON(), answers: state.answers, portNames: state.portNames,
    work: Object.fromEntries(PARTS.map(p => [p, { values: state.parts[p].values, cur: state.cur[p] }])),
  }), 300);
}

// ---------- small helpers ----------
let toastTimer = null;
function toast(text, bad = false) {
  const el = $('#toast');
  el.textContent = text; el.classList.toggle('bad', bad); el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 5000 : 2600);
}
function logLine(dir, text) {
  const t = new Date();
  const stamp = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}.${String(t.getMilliseconds()).padStart(3, '0')}`;
  state.log.push(`${stamp} ${dir} ${text}`);
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
  if (state.tab === 'midi') scheduleMidiRender();
}
function describeMessage(bytes) {
  const m = parse(bytes);
  if (!m) return bytes.join(' ');
  if (m.type === 'cc') {
    const p = BY_CC.get(m.number);
    const label = m.number === 0 ? 'Bank MSB' : m.number === 32 ? 'Bank LSB' : p ? p.name : 'not in chart';
    return `ch${m.channel} CC ${m.number} = ${m.value} (${label})`;
  }
  if (m.type === 'program') return `ch${m.channel} Program ${m.program}`;
  if (m.type === 'noteOn') return `ch${m.channel} Note ${m.note} on ${m.velocity}`;
  if (m.type === 'noteOff') return `ch${m.channel} Note ${m.note} off`;
  if (m.type === 'bend') return `ch${m.channel} Bend ${m.value}`;
  return `ch${m.channel} ${m.type}`;
}
const part = () => state.parts[state.part];
const cur = () => state.cur[state.part];
const learnedFor = p => state.obs.learned(p);

// ---------- sheet ----------
let sheetClose = null;
function openSheet(html, onClick) {
  const back = $('#sheet-back'), sheet = $('#sheet');
  sheet.innerHTML = html;
  back.hidden = false;
  sheet.scrollTop = 0;
  const handler = ev => {
    const btn = ev.target.closest('button');
    if (btn && onClick) onClick(btn, sheet);
  };
  sheet.addEventListener('click', handler);
  sheetClose = () => { sheet.removeEventListener('click', handler); back.hidden = true; sheet.innerHTML = ''; sheetClose = null; };
}
function closeSheet() { sheetClose?.(); }
$('#sheet-back').addEventListener('click', ev => { if (ev.target.id === 'sheet-back') closeSheet(); });

// ---------- Edit: build ----------
// Colour says what a control does, wherever it sits: violet is driven by the LFO, yellow by an
// envelope, grey is randomness. The rest take a colour for their job within the section.
const TINT = {
  posLfo: 'lfo', mixLfo: 'lfo', pitchLfo: 'lfo', wsLfo: 'lfo', filterLfo: 'lfo', pmodLfo: 'lfo',
  posEnv: 'env', mixEnv: 'env', wsEnv: 'env', filterEnv: 'env', pmodEnv: 'env',
  posRnd: 'part', mixRnd: 'part',
  layerMix: 'mod', shaper: 'amp', wsDrive: 'amp', spread: 'filter', wave2: 'mod', layer2Oct: 'mod',
  resonance: 'fx', hpf: 'mod', keyFollow: 'amp', drive: 'amp', filterType: 'osc',
  oscA: 'osc', oscD: 'osc', fltA: 'filter', fltD: 'filter', fltS: 'filter', fltR: 'filter', ampA: 'amp', ampD: 'amp', ampS: 'amp', ampR: 'amp',
  reverbSend: 'osc', reverbTime: 'osc', delayNote: 'fx', portaSw: 'lfo', portaTime: 'lfo', monoPoly: 'mod', bendPitch: 'part',
  lfoDelay: 'osc', lfoWave: 'amp', lfoKeyTrig: 'mod', lfoRateNote: 'lfo', ampLfo: 'amp',
  pan: 'osc', modWheel: 'lfo', expression: 'amp', hold: 'mod',
};
const tintStyle = id => (TINT[id] ? ` style="--hue:var(--h-${TINT[id]})"` : '');
const ENV_TINT = { OSC: 'osc', FILTER: 'filter', AMP: 'amp' };

function controlHtml(p) {
  return controlMarkup(p).replace('data-id=', `${tintStyle(p.id)} data-id=`);
}
function controlMarkup(p) {
  const rx = p.tx ? '' : '<i class="rxonly" title="The panel does not transmit this one"></i>';
  const label = `<span class="name">${esc(p.name)}</span>`;
  if (p.kind === 'fader') {
    return `<div class="ctl fader unknown" data-id="${p.id}" tabindex="0" role="slider" aria-label="${esc(p.full)}" aria-valuemin="0" aria-valuemax="127">${rx}${label}<div class="track"><div class="fill"></div><div class="thumb"></div></div><span class="val">–</span></div>`;
  }
  if (p.kind === 'dial') {
    return `<div class="ctl dial unknown" data-id="${p.id}" tabindex="0" role="slider" aria-label="${esc(p.full)}" aria-valuemin="0" aria-valuemax="127">${rx}${label}<svg viewBox="0 0 50 50" aria-hidden="true"><g transform="rotate(135 25 25)"><circle class="ring" cx="25" cy="25" r="20" pathLength="100" stroke-dasharray="75 100"/><circle class="arc" cx="25" cy="25" r="20" pathLength="100"/></g><circle class="knob" cx="25" cy="25" r="13"/><line class="tick" x1="25" y1="25" x2="25" y2="25"/></svg><span class="val">–</span></div>`;
  }
  if (p.kind === 'toggle') {
    return `<div class="ctl toggle unknown" data-id="${p.id}">${rx}${label}<button type="button" data-toggle>–</button></div>`;
  }
  if (p.scale.options.length <= SMALL_ENUM) {
    return `<div class="ctl pick unknown" data-id="${p.id}">${rx}${label}<div class="opts">${p.scale.options.map((o, i) => `<button type="button" data-opt="${i}">${esc(o)}</button>`).join('')}</div></div>`;
  }
  return `<div class="ctl pick wide unknown" data-id="${p.id}">${rx}${label}<button type="button" data-pick>–</button></div>`;
}

// On a wide screen the Edit tab shows one page of sections at a time so nothing needs scrolling; "All" brings the long list back.
const PAGES = [['osc'], ['lfo', 'mod'], ['filter'], ['env'], ['amp', 'fx', 'part']];
const pageOf = id => PAGES.find(p => p.includes(id)) ?? PAGES[0];
function applyView() {
  const paged = state.view === 'pages' && window.innerWidth >= 760, page = pageOf(state.page);
  $('#sections').classList.toggle('pages', paged);
  $('#sections').dataset.page = paged ? page.join('-') : '';
  document.querySelector('#tab-edit .legend').hidden = paged;
  for (const sec of document.querySelectorAll('#sections .sec')) sec.hidden = paged && !page.includes(sec.dataset.sec);
  for (const b of document.querySelectorAll('#jump [data-jump]')) b.classList.toggle('on', paged && page.includes(b.dataset.jump));
  const v = document.querySelector('#jump [data-view]'); v.textContent = paged ? 'Show all' : 'One page at a time'; v.hidden = window.innerWidth < 760;
}
function buildSections() {
  $('#jump').innerHTML = SECTIONS.map(s => `<button type="button" data-jump="${s.id}">${esc(s.name)}</button>`).join('') + '<button type="button" data-view class="viewbtn"></button>';
  $('#sections').innerHTML = SECTIONS.map(s => {
    const ps = PARAMS.filter(p => p.section === s.id);
    let body;
    if (s.id === 'env') {
      const groups = ['OSC', 'FILTER', 'AMP'];
      body = `<div class="group">${groups.map(g => `<div class="envbox" style="--hue:var(--h-${ENV_TINT[g]})"><b class="envname">${g}</b><svg class="envcurve unknown" data-env="${g}" viewBox="0 0 100 34" preserveAspectRatio="none"><polyline points=""/></svg><div class="envgroup">${ps.filter(p => p.group === g).map(controlHtml).join('')}</div></div>`).join('')}</div>`;
    } else {
      const rows = [ps.filter(p => p.kind === 'fader'), ps.filter(p => p.kind === 'dial'), ps.filter(p => p.kind === 'enum' || p.kind === 'toggle')].filter(r => r.length);
      body = rows.map(r => `<div class="group">${r.map(controlHtml).join('')}</div>`).join('');
    }
    const viz = s.id === 'osc' ? '<svg class="viz wave unknown" id="viz-wave" viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden="true"></svg><p class="vizcap">A sketch of where POSITION, LAYER MIX and WAVE SHAPER sit. It is not the wavetable\'s real shape.</p>'
      : s.id === 'filter' ? '<svg class="viz filter unknown" id="viz-filter" viewBox="0 0 300 96" preserveAspectRatio="none" aria-hidden="true"></svg><p class="vizcap">A sketch of the filter from FREQ, RES, HPF and TYPE, not a measurement.</p>' : '';
    return `<section class="sec" data-sec="${s.id}" id="sec-${s.id}"><h2>${esc(s.name)}<span data-count="${s.id}"></span></h2>${s.note ? `<p class="secnote">${esc(s.note)}</p>` : ''}<div class="secbody">${viz ? `<div class="vizbox">${viz}</div>` : ''}<div class="groups">${body}</div></div></section>`;
  }).join('');
}

// ---------- Edit: draw ----------
const CENTRE = 64 / 127;
function drawControl(id, heard = false) {
  const p = BY_ID[id];
  const el = document.querySelector(`.ctl[data-id="${id}"]`);
  if (!el) return;
  const value = part().get(id);
  const known = value != null;
  el.classList.toggle('unknown', !known);
  el.classList.toggle('heard', known && (heard || part().origin[id] === 'synth'));
  el.classList.toggle('focused', state.focus === id);
  const d = describe(p, value, learnedFor(p));
  const text = !known ? '–' : p.scale.type === 'offset' ? `≈${d.text}` : d.text;
  if (p.kind === 'fader' || p.kind === 'dial') {
    el.querySelector('.val').textContent = text;
    el.setAttribute('aria-valuenow', known ? value : '');
    el.setAttribute('aria-valuetext', text);
    const v = known ? value / 127 : 0;
    const from = p.scale.type === 'offset' ? Math.min(v, CENTRE) : 0;
    const span = p.scale.type === 'offset' ? Math.abs(v - CENTRE) : v;
    if (p.kind === 'fader') {
      const track = el.querySelector('.track');
      track.style.setProperty('--v', v); track.style.setProperty('--from', from); track.style.setProperty('--span', span);
    } else {
      const arc = el.querySelector('.arc');
      arc.setAttribute('stroke-dasharray', `${Math.max(span * 75, 0.01)} 100`);
      arc.setAttribute('stroke-dashoffset', -from * 75);
      const a = (135 + v * 270) * Math.PI / 180;
      const tick = el.querySelector('.tick');
      tick.setAttribute('x1', 25 + Math.cos(a) * 5); tick.setAttribute('y1', 25 + Math.sin(a) * 5);
      tick.setAttribute('x2', 25 + Math.cos(a) * 12); tick.setAttribute('y2', 25 + Math.sin(a) * 12);
    }
  } else if (p.kind === 'toggle') {
    const btn = el.querySelector('button');
    const i = known ? optionIndex(p, value, learnedFor(p)) : -1;
    btn.textContent = known ? (i < 0 ? String(value) : p.scale.options[i]) : '–';
    btn.classList.toggle('on', i === 1);
  } else if (p.scale.options.length <= SMALL_ENUM) {
    const i = known ? optionIndex(p, value, learnedFor(p)) : -1;
    el.querySelectorAll('[data-opt]').forEach(b => b.classList.toggle('on', Number(b.dataset.opt) === i));
  } else {
    el.querySelector('button').textContent = text;
  }
  if (p.group) drawEnv(p.group);
  if (WAVE_VIZ.has(id)) drawWaveViz();
  if (FILTER_VIZ.has(id)) drawFilterViz();
}

function drawEnv(group) {
  const svg = document.querySelector(`.envcurve[data-env="${group}"]`);
  if (!svg) return;
  const key = group === 'OSC' ? 'osc' : group === 'FILTER' ? 'flt' : 'amp';
  const get = s => part().get(key + s);
  const a = get('A'), d = get('D'), s = group === 'OSC' ? 0 : get('S'), r = group === 'OSC' ? 0 : get('R');
  const known = [a, d, s, r].every(v => v != null);
  svg.classList.toggle('unknown', !known);
  const A = (a ?? 20) / 127 * 28, D = (d ?? 50) / 127 * 28, S = 32 - (s ?? 80) / 127 * 30, R = (r ?? 40) / 127 * 28;
  const pts = group === 'OSC'
    ? [[0, 32], [A, 2], [A + D, 32], [100, 32]]
    : [[0, 32], [A, 2], [A + D, S], [72, S], [72 + R, 32], [100, 32]];
  svg.querySelector('polyline').setAttribute('points', pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' '));
}

// Pictures: sketches driven by the values, to make the panel readable at a glance.
function drawWaveViz() {
  const svg = $('#viz-wave'); if (!svg) return;
  const pos = part().get('position'), mix = part().get('layerMix'), shape = part().get('shaper');
  svg.classList.toggle('unknown', pos == null);
  const N = 18, at = Math.round(((pos ?? 64) / 127) * (N - 1)), m = (mix ?? 64) / 127, sh = (shape ?? 0) / 127;
  let html = '';
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1), x0 = 14 + t * 70, y0 = 98 - t * 74, w = 200;
    const pts = [];
    for (let k = 0; k <= 48; k++) {
      const x = k / 48, ph = x * Math.PI * 2;
      let y = Math.sin(ph) * (1 - t * .7) + Math.sin(ph * (2 + Math.floor(t * 4))) * t * .55 * (1 - m) + Math.sin(ph * 3 + t * 4) * t * .45 * m;
      y = Math.sin(y * (1 + sh * 3.2)) / (1 + sh * .4);
      pts.push(`${(x0 + x * w).toFixed(1)},${(y0 - y * 13).toFixed(1)}`);
    }
    html += `<polyline class="frame${i === at ? ' at' : ''}" points="${pts.join(' ')}"/>`;
  }
  svg.innerHTML = html;
}
function drawFilterViz() {
  const svg = $('#viz-filter'); if (!svg) return;
  const f = part().get('cutoff'), r = part().get('resonance'), h = part().get('hpf'), ty = part().get('filterType');
  svg.classList.toggle('unknown', f == null);
  const c = (f ?? 90) / 127, res = (r ?? 0) / 127, hp = (h ?? 0) / 127;
  const name = ty == null ? 'LP' : (describe(BY_ID.filterType, ty, null).text || 'LP');
  const kind = name.startsWith('BP') ? 'bp' : name.startsWith('HP') ? 'hp' : 'lp', steep = /24|R|M|S/.test(name) ? 2 : 1;
  const pts = [];
  for (let k = 0; k <= 100; k++) {
    const x = k / 100, d = (x - c) * 9 * steep;
    let g = kind === 'lp' ? Math.min(0, -d) : kind === 'hp' ? Math.min(0, d) : -Math.abs(d) * .8;
    g += res * 3.2 * Math.exp(-((x - c) ** 2) / .0022);
    g += Math.min(0, (x - hp * .8) * 14);
    const y = Math.max(6, Math.min(92, 46 - g * 9));
    pts.push(`${(x * 300).toFixed(1)},${y.toFixed(1)}`);
  }
  svg.innerHTML = `<path class="area" d="M0,96 L${pts.join(' L')} L300,96 Z"/><polyline class="curve" points="${pts.join(' ')}"/>`;
}
const WAVE_VIZ = new Set(['position', 'layerMix', 'shaper']), FILTER_VIZ = new Set(['cutoff', 'resonance', 'hpf', 'filterType']);

function drawAllControls() {
  drawWaveViz(); drawFilterViz();
  for (const p of PARAMS) drawControl(p.id);
  for (const g of ['OSC', 'FILTER', 'AMP']) drawEnv(g);
  drawCounts(true);
}
function drawCounts(full = false) {
  for (const s of SECTIONS) {
    const ps = PARAMS.filter(p => p.section === s.id);
    const n = ps.filter(p => part().get(p.id) != null).length;
    const el = document.querySelector(`[data-count="${s.id}"]`);
    if (el) el.textContent = `${n} of ${ps.length} known`;
  }
  const known = part().knownCount();
  const hint = $('#edit-hint');
  // The hint sits above the controls. Removing it mid-drag would slide the fader out from under
  // the finger (Safari does not anchor scrolling), so it only goes away on a full redraw.
  if (full || !known || !drag) hint.hidden = known > 0;
  if (!known) hint.textContent = 'Nothing known yet. The n/vision cannot report its settings over MIDI, so the app learns a value when you set it here or move it on the synth. Dashed controls are ones it has not heard.';
  $('#send-all').textContent = known ? `Send ${known}` : 'Send';
}
function drawEditBar() {
  document.querySelectorAll('#part-switch button').forEach(b => b.classList.toggle('on', b.dataset.part === state.part));
  const c = cur();
  const sub = [`${PART_NAME[state.part]} part, channel ${state.channels[state.part]}`, c.snapId ? (c.dirty ? 'edited' : 'saved') : 'not saved', c.base ? `base ${c.base}` : ''].filter(Boolean).join(' · ');
  $('#snap-name').innerHTML = `${esc(c.name || 'Untitled')}<small>${esc(sub)}</small>`;
  $('#save').textContent = c.snapId ? 'Save' : 'Save…';
}
function drawFocus() {
  const id = state.focus;
  const bar = $('#focus');
  const p = id ? BY_ID[id] : null;
  bar.hidden = !p || state.tab !== 'edit';
  document.body.classList.toggle('has-focus', !bar.hidden);
  if (!p) return;
  const v = part().get(id);
  const d = describe(p, v, learnedFor(p));
  bar.dataset.sec = p.section;
  bar.style.setProperty('--hue', `var(--h-${TINT[id] ?? p.section})`);
  $('#focus-name').innerHTML = `<b>${esc(p.name)}</b><small>CC ${p.cc} · manual range ${esc(p.manual)}</small>`;
  const shown = v == null ? '–' : p.scale.type === 'offset' ? `≈${d.text}` : d.text;
  $('#focus-value').innerHTML = `${esc(shown)}<small>${v == null ? 'not known' : `CC value ${v}`}</small>`;
}
function setFocus(id) {
  const old = state.focus;
  state.focus = id;
  if (old && old !== id) document.querySelector(`.ctl[data-id="${old}"]`)?.classList.remove('focused');
  document.querySelector(`.ctl[data-id="${id}"]`)?.classList.add('focused');
  drawFocus();
}

// ---------- Edit: change values ----------
function setValue(id, value, { send = true } = {}) {
  const p = BY_ID[id];
  const before = part().get(id);
  part().set(id, value, 'app');
  const after = part().get(id);
  if (before === after && part().origin[id] === 'app') { drawControl(id); return; }
  if (p.scope === 'patch' || p.scope === 'fx') cur().dirty = true;
  drawControl(id); drawCounts(); drawEditBar(); if (state.focus === id) drawFocus();
  if (send && state.connected) link.control(state.channels[state.part], p.cc, after);
  persist();
}
function nudge(delta) {
  const id = state.focus; if (!id) return;
  const p = BY_ID[id];
  const v = part().get(id);
  setValue(id, v == null ? (p.scale.type === 'offset' ? 64 : 0) : Math.max(0, Math.min(127, v + delta)));
}

let drag = null;
function onPointerDown(ev) {
  const el = ev.target.closest('.ctl');
  if (!el) return;
  const id = el.dataset.id, p = BY_ID[id];
  setFocus(id);
  if (p.kind !== 'fader' && p.kind !== 'dial') return;
  const v = part().get(id);
  drag = { id, el, pointer: ev.pointerId, y: ev.clientY, start: v ?? (p.scale.type === 'offset' ? 64 : 0), range: p.kind === 'fader' ? 124 : 170, moved: false };
  el.setPointerCapture(ev.pointerId);
  ev.preventDefault();
}
function onPointerMove(ev) {
  if (!drag || ev.pointerId !== drag.pointer) return;
  const dy = drag.y - ev.clientY;
  if (!drag.moved && Math.abs(dy) < 3) return;
  drag.moved = true;
  setValue(drag.id, Math.max(0, Math.min(127, Math.round(drag.start + dy * 127 / drag.range))));
}
function onPointerUp(ev) {
  if (!drag || ev.pointerId !== drag.pointer) return;
  drag = null;
  drawCounts();
}

function openPicker(id) {
  const p = BY_ID[id];
  const values = enumValues(p, learnedFor(p));
  const draw = () => {
    const i = optionIndex(p, part().get(id), learnedFor(p));
    return `<h3>${esc(p.name)}</h3><p>${learnedFor(p) ? 'Position values learned from your synth.' : 'Position values are the app\'s guess until the hardware checks have heard this control.'}</p>
      <div class="options">${p.scale.options.map((o, n) => `<button type="button" data-opt="${n}" class="${n === i ? 'on' : ''}">${esc(o)}</button>`).join('')}</div>
      <div class="actions"><button type="button" data-done class="primary">Done</button></div>`;
  };
  openSheet(draw(), btn => {
    if (btn.dataset.done != null) return closeSheet();
    if (btn.dataset.opt != null) {
      setValue(id, values[Number(btn.dataset.opt)]);
      document.querySelectorAll('#sheet .options button').forEach(b => b.classList.toggle('on', b === btn));
    }
  });
  document.querySelector('#sheet .options .on')?.scrollIntoView({ block: 'center' });
}

function openParamDetails(id) {
  const p = BY_ID[id];
  const v = part().get(id);
  const o = state.obs.get(p.cc);
  const learned = learnedFor(p);
  openSheet(`<h3>${esc(p.name)}</h3><p>${esc(p.full)}</p>
    <dl><dt>Control Change</dt><dd>${p.cc}</dd>
    <dt>Manual range</dt><dd>${esc(p.manual)}</dd>
    <dt>Value now</dt><dd>${v == null ? 'not known' : `CC value ${v}` + (part().origin[id] === 'synth' ? ', heard from the synth' : ', set in the app')}</dd>
    <dt>Panel transmits</dt><dd>${p.tx ? 'yes' : 'no: the app can set it, but cannot hear it'}</dd>
    <dt>Heard so far</dt><dd>${o ? `${o.seen.length} different value${o.seen.length === 1 ? '' : 's'} (${Math.min(...o.seen)}–${Math.max(...o.seen)})` : 'nothing'}</dd>
    ${p.scale.type === 'enum' ? `<dt>Positions</dt><dd>${learned ? p.scale.options.map((n, i) => `${esc(n)} = ${learned[i]}`).join(', ') : 'not confirmed yet'}</dd>` : ''}
    ${p.scale.type === 'offset' ? '<dt>Reading</dt><dd>“≈” assumes CC value 64 is the centre. Not confirmed yet.</dd>' : ''}
    <dt>Kept in snapshots</dt><dd>${p.scope === 'patch' ? 'yes' : p.scope === 'fx' ? 'yes (shared by both parts)' : 'no'}</dd></dl>
    <div class="actions">${p.scale.type === 'offset' ? '<button type="button" data-centre>Set to centre (64)</button>' : ''}<button type="button" data-forget ${v == null ? 'disabled' : ''}>Forget this value</button><button type="button" data-done class="primary">Done</button></div>`,
  btn => {
    if (btn.dataset.centre != null) setValue(id, 64);
    if (btn.dataset.forget != null) { part().forget(id); cur().dirty = true; drawControl(id); drawCounts(); drawEditBar(); drawFocus(); persist(); }
    closeSheet();
  });
}

// ---------- Edit: snapshots ----------
async function sendAll(quiet = false) {
  const ch = state.channels[state.part];
  const messages = part().messages(ch);
  if (!messages.length) { if (!quiet) toast('Nothing to send yet. Set a control or load a snapshot first.'); return 0; }
  if (!state.connected) { if (!quiet) toast('Not connected to a synth. Open the MIDI tab to connect.', true); return 0; }
  await link.sendNow(messages, 3);
  if (!quiet) toast(`Sent ${messages.length} values to the ${PART_NAME[state.part]} part (channel ${ch}).`);
  return messages.length;
}

function slotOptions(selected) {
  let html = '<option value="">Not noted</option>';
  for (let n = 1; n <= 240; n++) { const s = slotName(n); html += `<option ${s === selected ? 'selected' : ''}>${s}</option>`; }
  return html;
}
function detailsForm(c, title, action) {
  return `<h3>${esc(title)}</h3>
    <label>Name<input type="text" id="f-name" maxlength="60" value="${esc(c.name || '')}" placeholder="Untitled" autocomplete="off"></label>
    <label>Category<select id="f-cat">${CATEGORIES.map(k => `<option ${k === c.category ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label>Base patch on the synth<select id="f-base">${slotOptions(c.base)}</select></label>
    <p>A snapshot holds only the controls MIDI can reach. Menu-only settings (step LFO, EQ, drawing, chorus) come from whatever patch is selected on the synth, so note which one you started from.</p>
    <label>Notes<textarea id="f-notes" maxlength="2000">${esc(c.notes || '')}</textarea></label>
    <div class="actions"><button type="button" data-cancel>Cancel</button><button type="button" data-ok class="primary">${esc(action)}</button></div>`;
}
const readForm = () => ({ name: $('#f-name').value, category: $('#f-cat').value, base: $('#f-base').value, notes: $('#f-notes').value });

async function saveCurrent({ asNew = false } = {}) {
  const c = cur();
  const values = part().snapshotValues();
  if (!Object.keys(values).length) { toast('Nothing to save yet. Set a control or move one on the synth first.'); return; }
  const existing = !asNew && c.snapId ? library.get(c.snapId) : null;
  if (existing) {
    try {
      const snap = await library.save({ ...existing, name: c.name, category: c.category, notes: c.notes, base: c.base, values });
      Object.assign(c, { name: snap.name, dirty: false });
      drawEditBar(); persist(); renderLibrary();
      toast(`Saved “${snap.name}” (${Object.keys(values).length} values).`);
    } catch (err) { toast(`Could not save: ${err.message}`, true); }
    return;
  }
  openSheet(detailsForm({ ...c, name: asNew && c.name ? `${c.name} copy` : c.name }, 'Save snapshot', 'Save'), async btn => {
    if (btn.dataset.cancel != null) return closeSheet();
    if (btn.dataset.ok == null) return;
    try {
      const snap = await library.save(makeSnapshot({ ...readForm(), values, appVersion: VERSION }));
      Object.assign(c, { snapId: snap.id, name: snap.name, category: snap.category, notes: snap.notes, base: snap.base, dirty: false });
      closeSheet(); drawEditBar(); persist(); renderLibrary();
      toast(`Saved “${snap.name}” (${Object.keys(values).length} values).`);
    } catch (err) { toast(`Could not save: ${err.message}`, true); }
  });
  $('#f-name').focus();
}

function editCurrentDetails() {
  const c = cur();
  openSheet(detailsForm(c, 'Snapshot details', 'Done'), btn => {
    if (btn.dataset.cancel != null) return closeSheet();
    if (btn.dataset.ok == null) return;
    const f = readForm();
    if (f.name !== c.name || f.category !== c.category || f.base !== c.base || f.notes !== c.notes) c.dirty = true;
    Object.assign(c, f);
    closeSheet(); drawEditBar(); persist();
  });
}

async function loadSnapshot(snap, target) {
  state.part = target;
  part().load(snap.values);
  state.cur[target] = { snapId: snap.id, name: snap.name, category: snap.category, notes: snap.notes, base: snap.base, dirty: false };
  state.focus = null;
  showTab('edit');
  drawEditBar(); drawAllControls(); drawFocus(); persist();
  const n = Object.keys(snap.values).length;
  if (state.connected) { await sendAll(true); toast(`Loaded “${snap.name}” and sent ${n} values to the ${PART_NAME[target]} part.`); }
  else toast(`Loaded “${snap.name}”. Not connected, so nothing was sent.`);
}

function openMore() {
  const other = state.part === 'lower' ? 'upper' : 'lower';
  const c = cur();
  const saved = c.snapId ? library.get(c.snapId) : null;
  openSheet(`<h3>${esc(c.name || 'Untitled')}</h3>
    <div class="stack">
      <button type="button" data-act="details">Name, category, base patch, notes</button>
      <button type="button" data-act="saveas">Save as a new snapshot</button>
      <button type="button" data-act="revert" ${saved && c.dirty ? '' : 'disabled'}>Go back to the saved version</button>
      <button type="button" data-act="copy">Copy these values to the ${PART_NAME[other]} part</button>
      <button type="button" data-act="new" class="danger">Start fresh (forget every value)</button>
    </div>
    <div class="actions"><button type="button" data-act="close">Close</button></div>`,
  async btn => {
    const act = btn.dataset.act;
    closeSheet();
    if (act === 'details') editCurrentDetails();
    if (act === 'saveas') saveCurrent({ asNew: true });
    if (act === 'revert' && saved) loadSnapshot(saved, state.part);
    if (act === 'copy') {
      state.parts[other].load(part().values);
      state.cur[other] = { ...cur(), snapId: null, dirty: true };
      persist();
      if (state.connected) { await link.sendNow(state.parts[other].messages(state.channels[other]), 3); toast(`Copied to the ${PART_NAME[other]} part and sent.`); }
      else toast(`Copied to the ${PART_NAME[other]} part.`);
    }
    if (act === 'new') confirmSheet('Start fresh?', 'Every value the app knows for this part is forgotten. Nothing is sent to the synth and saved snapshots stay as they are.', 'Forget every value', () => {
      part().clear(); state.cur[state.part] = blankCur(); state.focus = null;
      drawEditBar(); drawAllControls(); drawFocus(); persist();
    });
  });
}
function confirmSheet(title, text, action, onYes) {
  openSheet(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="actions"><button type="button" data-no>Cancel</button><button type="button" data-yes class="danger">${esc(action)}</button></div>`, btn => {
    closeSheet();
    if (btn.dataset.yes != null) onYes();
  });
}

// ---------- Library ----------
const shortCat = c => c.replace(/^Synth /, '');
function renderLibrary() {
  document.querySelectorAll('#lib-switch button').forEach(b => b.classList.toggle('on', b.dataset.list === state.list));
  $('#import').hidden = state.list !== 'mine';
  const cats = ['All', ...CATEGORIES.filter(c => state.list !== 'factory' || c !== 'Other')];
  if (!cats.includes(state.cat)) state.cat = 'All';
  $('#cats').innerHTML = cats.map(c => `<button type="button" data-cat="${c}" class="${c === state.cat ? 'on' : ''}">${c}</button>`).join('');
  const q = state.search.trim().toLowerCase();
  const list = $('#lib-list'), note = $('#lib-note');
  note.hidden = true;
  $('#backup-bar').hidden = state.list !== 'backup';
  const editing = state.list === 'backup' && !!state.pe && !!state.backup;
  $('#cats').hidden = editing || (state.list === 'backup' && state.backupView === 'patterns');
  $('#search').hidden = editing;
  if (state.list === 'backup') return renderBackup(q, list, note);
  if (state.list === 'mine') {
    const items = library.items.filter(s => (state.cat === 'All' || s.category === state.cat) && (!q || s.name.toLowerCase().includes(q)));
    if (library.unreadable.length) {
      note.hidden = false; note.className = 'banner warn';
      note.textContent = `${library.unreadable.length} file${library.unreadable.length === 1 ? '' : 's'} in the Snapshots folder could not be read and ${library.unreadable.length === 1 ? 'was' : 'were'} left untouched: ${library.unreadable.map(u => u.file).join(', ')}`;
    }
    if (!items.length) {
      list.outerHTML = `<div id="lib-list" class="empty">${library.items.length ? '<b>No snapshot matches</b>Try another name or category.' : '<b>No snapshots yet</b>Shape a sound on the Edit tab, then press Save. Each snapshot keeps the controls MIDI can reach.'}</div>`;
      return;
    }
    const html = items.map(s => `<button type="button" class="item ${[state.cur.lower.snapId, state.cur.upper.snapId].includes(s.id) ? 'current' : ''}" data-snap="${s.id}"><b>${esc(s.name)}</b><span class="meta">${new Date(s.modified).toLocaleDateString()}</span><small>${esc(s.category)} · ${Object.keys(s.values).length} values${s.base ? ` · base ${s.base}` : ''}</small></button>`).join('');
    list.outerHTML = `<div id="lib-list" class="list">${html}</div>`;
  } else {
    note.hidden = false; note.className = 'banner';
    note.textContent = 'The 96 factory patches (groups A and B) as the manual lists them. Selecting one from here is still an experiment: see check 8 on the MIDI tab.';
    const items = FACTORY_PATCHES.filter(([, name, cat]) => (state.cat === 'All' || shortCat(cat) === state.cat) && (!q || name.toLowerCase().includes(q)));
    if (!items.length) { list.outerHTML = '<div id="lib-list" class="empty"><b>No factory patch matches</b>Try another name or category.</div>'; return; }
    let html = '', bank = '';
    for (const [slot, name, cat] of items) {
      if (slot.slice(0, 2) !== bank) { bank = slot.slice(0, 2); html += `<div class="bankhead">Group ${bank[0]} · Bank ${bank[1]}</div>`; }
      html += `<button type="button" class="item" data-slot="${slot}"><b>${esc(name)}</b><span class="meta">${slot}</span><small>${esc(shortCat(cat))}</small></button>`;
    }
    list.outerHTML = `<div id="lib-list" class="list">${html}</div>`;
  }
}

// ---------- Library: synth backup file ----------
const slotOf = i => slotName(i + 1);
function renderBackup(q, list, note) {
  const bar = $('#backup-bar'), b = state.backup;
  note.hidden = false; note.className = 'banner';
  if (!b) {
    bar.innerHTML = '<button type="button" class="primary" data-backup="open">Open a backup file</button>';
    note.textContent = 'A backup file holds all 240 patches complete, menu settings included. To make one: hold MENU while switching the synth on, connect it by USB, and copy NVISIONBackup.svd out of the BACKUP folder.';
    list.outerHTML = '<div id="lib-list" class="empty"><b>No backup file open</b>Open one to rename patches, rearrange slots, and move single patches between backups.</div>';
    return;
  }
  bar.innerHTML = `<div class="seg"><button type="button" data-backup="patches" class="${state.backupView === 'patches' ? 'on' : ''}">Patches</button><button type="button" data-backup="patterns" class="${state.backupView === 'patterns' ? 'on' : ''}">Patterns</button></div><button type="button" class="primary" data-backup="save" ${b.changes ? '' : 'disabled'}>Save file for RESTORE</button><button type="button" data-backup="open">Open another</button>`;
  if (state.backupView === 'patterns') return renderPatterns(q, list, note);
  note.textContent = (b.changes ? `${b.changes} change${b.changes === 1 ? '' : 's'} not saved to a file yet. ` : 'No changes yet. ')
    + 'Keep your original backup: restoring an edited file to a synth has not been tried yet. Patterns may refer to patches by slot, so moving a patch can change what a pattern plays.';
  const items = b.slots().filter(s => (state.cat === 'All' || s.category === state.cat || (state.cat === 'Other' && !CATEGORIES.includes(s.category))) && (!q || s.name.toLowerCase().includes(q)));
  if (!items.length) { list.outerHTML = '<div id="lib-list" class="empty"><b>No patch matches</b>Try another name or category.</div>'; return; }
  let html = '', bank = '';
  for (const s of items) {
    const slot = slotOf(s.index);
    if (slot.slice(0, 2) !== bank) { bank = slot.slice(0, 2); html += `<div class="bankhead">Group ${bank[0]} · Bank ${bank[1]}</div>`; }
    html += `<button type="button" class="item" data-bslot="${s.index}"><b>${esc(s.name || '(no name)')}</b><span class="meta">${slot}</span><small>${esc(s.category)}</small></button>`;
  }
  list.outerHTML = `<div id="lib-list" class="list">${html}</div>`;
}
// ---------- Library: patterns and the step editor ----------
const PATTERN_SLOTS = 96;
const patternLabel = i => `${'AB'[Math.floor(i / 48)]}.${Math.floor((i % 48) / 6) + 1}${'ABCDEF'[i % 6]}`;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);
const ROWS = 24;
function patchOfPart(pp) {
  const b = state.backup;
  if (pp.bank[0] !== 71 || pp.bank[1] < 3) return `Bank ${pp.bank.join(' / ')}, program ${pp.program}`;
  const i = (pp.bank[1] - 3) * 128 + pp.program - 1;
  return i < SLOT_COUNT ? `${slotOf(i)} ${b.name(i)}` : `Bank ${pp.bank.join(' / ')}, program ${pp.program}`;
}
function renderPatterns(q, list, note) {
  const b = state.backup;
  if (state.pe) return renderStepEditor(list, note);
  note.textContent = (b.changes ? `${b.changes} change${b.changes === 1 ? '' : 's'} not saved to a file yet. ` : '') + 'Tap a pattern to edit its steps. Restoring an edited file to a synth has not been tried yet, so keep your original backup.';
  let html = '', bank = '';
  for (let i = 0; i < Math.min(PATTERN_SLOTS, b.prf?.count ?? 0); i++) {
    const p = b.pattern(i);
    if (q && !p.name.toLowerCase().includes(q)) continue;
    const label = patternLabel(i);
    if (label.slice(0, 3) !== bank) { bank = label.slice(0, 3); html += `<div class="bankhead">Group ${bank[0]} · Bank ${bank[2]}</div>`; }
    const count = p.lower.steps.length + p.upper.steps.length;
    html += `<button type="button" class="item" data-pattern="${i}"><b>${esc(p.name)}</b><span class="meta">${label}</span><small>${count ? `${p.tempo} BPM · lower ${p.lower.steps.length} steps of ${p.lower.length} · upper ${p.upper.steps.length} of ${p.upper.length}` : 'empty'}</small></button>`;
  }
  list.outerHTML = html ? `<div id="lib-list" class="list">${html}</div>` : '<div id="lib-list" class="empty"><b>No pattern matches</b>Try another name.</div>';
}
function openPattern(i) {
  const p = state.backup.pattern(i);
  const notes = p.lower.steps.flatMap(s => s.notes.map(n => n.note));
  state.pe = { index: i, part: 'lower', page: 0, base: baseFor(notes, 36), sel: null };
  renderLibrary();
}
const baseFor = (notes, fallback) => (notes.length ? Math.max(0, Math.min(96, Math.floor(Math.min(...notes) / 12) * 12)) : fallback);
function renderStepEditor(list, note) {
  const b = state.backup, pe = state.pe, p = b.pattern(pe.index), pp = p[pe.part];
  note.hidden = true;
  const pages = Math.ceil(pp.length / 16);
  if (pe.page >= pages) pe.page = pages - 1;
  const first = pe.page * 16;
  const byStep = new Map(pp.steps.map(s => [s.step, s.notes]));
  let grid = '<span class="corner"></span>';
  for (let c = 0; c < 16; c++) {
    const st = first + c + 1, ns = byStep.get(st) ?? [];
    const above = ns.some(n => n.note >= pe.base + ROWS), below = ns.some(n => n.note < pe.base);
    grid += `<span class="stephead${st > pp.length ? ' off' : ''}${c % 4 === 0 ? ' beat' : ''}">${st}${above ? '<i>▲</i>' : ''}${below ? '<i>▼</i>' : ''}</span>`;
  }
  for (let r = ROWS - 1; r >= 0; r--) {
    const n = pe.base + r, black = [1, 3, 6, 8, 10].includes(n % 12);
    grid += `<span class="key${black ? ' black' : ''}${n % 12 === 0 ? ' c' : ''}">${noteName(n)}</span>`;
    for (let c = 0; c < 16; c++) {
      const st = first + c + 1, hit = (byStep.get(st) ?? []).find(x => x.note === n);
      const sel = pe.sel && pe.sel.step === st && pe.sel.note === n;
      grid += `<button type="button" class="cell${black ? ' black' : ''}${c % 4 === 0 ? ' beat' : ''}${hit ? ' on' : ''}${hit?.tie ? ' tie' : ''}${sel ? ' sel' : ''}" data-step="${st}" data-note="${n}" ${st > pp.length ? 'disabled' : ''} aria-label="Step ${st} ${noteName(n)}${hit ? ' on' : ''}"></button>`;
    }
  }
  const selNote = pe.sel ? (byStep.get(pe.sel.step) ?? []).find(x => x.note === pe.sel.note) : null;
  if (!selNote) pe.sel = null;
  const html = `<div id="lib-list" class="steped">
    <div class="row"><button type="button" data-pe="back">‹ Patterns</button><button type="button" data-pe="name" class="snapname">${esc(p.name)}<small>${patternLabel(pe.index)} · ${esc(PART_NAME[pe.part])} part plays ${esc(patchOfPart(pp))}</small></button>
      <label>Tempo<input type="number" id="pe-tempo" min="40" max="300" step="1" value="${Math.round(p.tempo)}" inputmode="numeric"></label></div>
    <div class="row">
      <div class="seg">${PARTS.map(x => `<button type="button" data-pe-part="${x}" class="${x === pe.part ? 'on' : ''}">${PART_NAME[x]}</button>`).join('')}</div>
      <label>Length<select id="pe-length">${Array.from({ length: 64 }, (_, k) => `<option ${k + 1 === pp.length ? 'selected' : ''}>${k + 1}</option>`).join('')}</select></label>
      <div class="seg">${Array.from({ length: pages }, (_, k) => `<button type="button" data-pe-page="${k}" class="${k === pe.page ? 'on' : ''}">${k * 16 + 1}–${Math.min(pp.length, k * 16 + 16)}</button>`).join('')}</div>
      <div class="seg"><button type="button" data-pe="down" aria-label="Lower octave" ${pe.base <= 0 ? 'disabled' : ''}>▼</button><button type="button" data-pe="up" aria-label="Higher octave" ${pe.base >= 96 ? 'disabled' : ''}>▲</button></div>
      <button type="button" data-pe="clear" class="danger" ${pp.steps.length ? '' : 'disabled'}>Clear part</button>
    </div>
    <div class="row sound">
      <label class="grow">${esc(PART_NAME[pe.part])} patch<select id="pe-patch">${pp.slot == null ? `<option selected disabled>${esc(patchOfPart(pp))}</option>` : ''}${Array.from({ length: SLOT_COUNT }, (_, k) => `<option value="${k}" ${k === pp.slot ? 'selected' : ''}>${slotOf(k)} ${esc(b.name(k))}</option>`).join('')}</select></label>
      <label>Volume<input type="number" id="pe-volume" min="0" max="127" value="${pp.volume}" inputmode="numeric"></label>
      <label>Delay<input type="number" id="pe-delay" min="0" max="127" value="${pp.delaySend}" inputmode="numeric"></label>
      <label>Reverb<input type="number" id="pe-reverb" min="0" max="127" value="${pp.reverbSend}" inputmode="numeric"></label>
    </div>
    <div class="roll" data-sec="${pe.part === 'lower' ? 'filter' : 'lfo'}">${grid}</div>
    ${selNote ? `<div class="row notebar"><b>Step ${pe.sel.step} · ${noteName(pe.sel.note)}</b><label>Velocity <output id="pe-velv">${selNote.velocity}</output><input type="range" id="pe-vel" min="1" max="127" value="${selNote.velocity}"></label><button type="button" data-pe="tie" class="${selNote.tie ? 'primary' : ''}">Tie to next step</button><button type="button" data-pe="delete" class="danger">Delete note</button></div>`
      : '<p class="dim small">Tap a square to add a note, tap a note to select it, tap it again to remove it. ▲ ▼ beside a step number means it has notes outside the octaves shown.</p>'}
  </div>`;
  list.outerHTML = html;
}
// Applies a change to the open part's steps, writes it into the backup and redraws.
function editSteps(change, length) {
  const b = state.backup, pe = state.pe, pp = b.pattern(pe.index)[pe.part];
  const steps = pp.steps.map(s => ({ step: s.step, notes: s.notes.map(n => ({ ...n })) }));
  const next = change(steps) ?? steps;
  try { b.setSteps(pe.index, pe.part, next.filter(s => s.notes.length).sort((x, y) => x.step - y.step), length ?? pp.length); }
  catch (err) { toast(err.message, true); }
  renderLibrary();
}
function audition(note, velocity) {
  if (!state.connected) return;
  const ch = state.channels[state.pe.part];
  link.sendNow([noteOn(ch, note, velocity)], 0);
  setTimeout(() => link.sendNow([noteOff(ch, note)], 0), 220);
}
function tapCell(step, note) {
  const pe = state.pe;
  const pp = state.backup.pattern(pe.index)[pe.part];
  const here = pp.steps.find(s => s.step === step)?.notes ?? [];
  const hit = here.find(n => n.note === note);
  if (hit && pe.sel?.step === step && pe.sel.note === note) { pe.sel = null; return editSteps(steps => { const s = steps.find(x => x.step === step); s.notes = s.notes.filter(n => n.note !== note); }); }
  if (hit) { pe.sel = { step, note }; audition(note, hit.velocity); return renderLibrary(); }
  if (here.length >= 8) return toast('A step holds at most 8 notes.', true);
  pe.sel = { step, note }; audition(note, 100);
  editSteps(steps => { let s = steps.find(x => x.step === step); if (!s) { s = { step, notes: [] }; steps.push(s); } s.notes.push({ note, velocity: 100, tie: false }); s.notes.sort((x, y) => x.note - y.note); });
}
function stepEditorAction(btn) {
  const b = state.backup, pe = state.pe;
  if (btn.dataset.pePart) { pe.part = btn.dataset.pePart; pe.sel = null; pe.page = 0; pe.base = baseFor(b.pattern(pe.index)[pe.part].steps.flatMap(s => s.notes.map(n => n.note)), pe.part === 'lower' ? 36 : 60); return renderLibrary(); }
  if (btn.dataset.pePage) { pe.page = Number(btn.dataset.pePage); return renderLibrary(); }
  const act = btn.dataset.pe;
  if (act === 'back') { state.pe = null; return renderLibrary(); }
  if (act === 'up' || act === 'down') { pe.base = Math.max(0, Math.min(96, pe.base + (act === 'up' ? 12 : -12))); return renderLibrary(); }
  if (act === 'tie') return editSteps(steps => { const n = steps.find(x => x.step === pe.sel.step).notes.find(x => x.note === pe.sel.note); n.tie = !n.tie; });
  if (act === 'delete') { const { step, note } = pe.sel; pe.sel = null; return editSteps(steps => { const s = steps.find(x => x.step === step); s.notes = s.notes.filter(n => n.note !== note); }); }
  if (act === 'clear') return confirmSheet(`Clear the ${PART_NAME[pe.part]} part?`, 'Every note of this part in this pattern is removed from the open backup. The file on disk is not touched until you save.', 'Clear part', () => { pe.sel = null; editSteps(() => []); });
  if (act === 'name') {
    openSheet(`<h3>Pattern name</h3><label>Name (16 plain characters)<input type="text" id="pe-name" maxlength="16" value="${esc(b.pattern(pe.index).name)}" autocomplete="off"></label><div class="actions"><button type="button" data-no>Cancel</button><button type="button" data-ok class="primary">Rename</button></div>`, x => {
      if (x.dataset.ok != null) { try { b.renamePattern(pe.index, $('#pe-name').value); } catch (err) { return toast(err.message, true); } }
      closeSheet(); renderLibrary();
    });
    $('#pe-name').focus();
  }
}
let peBusy = false;   // redrawing removes the focused field, which can fire a second change event mid-redraw
function stepEditorChange(el) {
  if (peBusy) return;
  peBusy = true; try { stepEditorApply(el); } finally { peBusy = false; }
}
function stepEditorApply(el) {
  const b = state.backup, pe = state.pe;
  if (el.id === 'pe-tempo') { try { b.setTempo(pe.index, Number(el.value)); } catch (err) { toast(err.message, true); } return renderLibrary(); }
  if (el.id === 'pe-patch') { try { b.setPatternPatch(pe.index, pe.part, Number(el.value)); } catch (err) { toast(err.message, true); } return renderLibrary(); }
  if (el.id === 'pe-volume' || el.id === 'pe-delay' || el.id === 'pe-reverb') {
    const key = { 'pe-volume': 'volume', 'pe-delay': 'delaySend', 'pe-reverb': 'reverbSend' }[el.id];
    try { b.setPartMix(pe.index, pe.part, { [key]: Number(el.value) }); } catch (err) { toast(err.message, true); }
    return renderLibrary();
  }
  if (el.id === 'pe-vel') return editSteps(steps => { steps.find(x => x.step === pe.sel.step).notes.find(x => x.note === pe.sel.note).velocity = Number(el.value); });
  if (el.id === 'pe-length') {
    const length = Number(el.value), pp = b.pattern(pe.index)[pe.part];
    const lost = pp.steps.filter(s => s.step > length).length;
    const apply = () => { pe.sel = null; editSteps(steps => steps.filter(s => s.step <= length), length); };
    if (lost) confirmSheet(`Shorten to ${length} steps?`, `${lost} step${lost === 1 ? '' : 's'} with notes after step ${length} will be removed.`, 'Shorten', apply); else apply();
    if (lost) renderLibrary();
  }
}

async function openBackupFile(file) {
  try {
    const b = new Backup(new Uint8Array(await file.arrayBuffer()));
    state.backup = b; state.list = 'backup'; state.cat = 'All'; state.pe = null;
    renderLibrary();
    const named = b.slots().filter(s => s.name !== 'INITIAL TONE').length;
    toast(`Opened ${file.name}: ${named} named patches, ${SLOT_COUNT - named} initial.`);
  } catch (err) { toast(`Could not open ${file.name}: ${err.message}`, true); }
}
async function saveBackupFile() {
  const b = state.backup; if (!b) return;
  try {
    const where = await deliverFile(isNative, 'Restore', BACKUP_FILE_NAME, b.toBytes());
    b.changes = 0; renderLibrary();
    openSheet(`<h3>File ready</h3><p>${where ? `Saved in Files → On My iPhone or iPad → VISION FORGE → ${esc(where)}.` : `Downloaded as ${BACKUP_FILE_NAME}.`}</p>
      <p>To load it: hold MENU while switching the synth on, connect it by USB, delete the BACKUP folder on the NVISION drive, copy this file into the RESTORE folder, eject, then press PAGE/TIE. Restoring replaces every patch, pattern and system setting on the synth.</p>
      <p>This has not been tried on a real unit yet. Keep the original backup file so you can restore it if anything looks wrong.</p>
      <div class="actions"><button type="button" class="primary">Done</button></div>`, closeSheet);
  } catch (err) { toast(`Could not save the file: ${err.message}`, true); }
}
function slotSelect(id, selected) {
  const b = state.backup;
  return `<select id="${id}">${Array.from({ length: SLOT_COUNT }, (_, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${slotOf(i)} ${esc(b.name(i))}</option>`).join('')}</select>`;
}
let patchTarget = null;
function openBackupSlot(i) {
  const b = state.backup; if (!b) return;
  const firstFree = b.slots().find(s => s.name === 'INITIAL TONE' && s.index !== i)?.index ?? (i + 1) % SLOT_COUNT;
  openSheet(`<h3>${slotOf(i)} ${esc(b.name(i))}</h3>
    <label>Name (16 plain characters)<input type="text" id="b-name" maxlength="16" value="${esc(b.name(i))}" autocomplete="off"></label>
    <label>Category<select id="b-cat">${Object.entries(CATEGORY_NUMBERS).map(([n, label]) => `<option value="${n}" ${Number(n) === b.categoryNumber(i) ? 'selected' : ''}>${label}</option>`).join('')}${b.categoryNumber(i) in CATEGORY_NUMBERS ? '' : `<option value="${b.categoryNumber(i)}" selected>${esc(b.category(i))}</option>`}</select></label>
    <div class="actions"><button type="button" data-act="apply" class="primary">Apply name and category</button></div>
    <label>Other slot${slotSelect('b-dest', firstFree)}</label>
    <div class="stack">
      <button type="button" data-act="copy">Copy this patch into the other slot (replaces it)</button>
      <button type="button" data-act="swap">Swap with the other slot</button>
      <button type="button" data-act="move">Move to the other slot (patches in between shift)</button>
      <button type="button" data-act="export">Save this patch as a file</button>
      <button type="button" data-act="import">Replace this patch from a patch file</button>
    </div>
    <div class="actions"><button type="button" data-act="close">Close</button></div>`,
  async btn => {
    const act = btn.dataset.act, dest = Number($('#b-dest').value);
    try {
      if (act === 'apply') {
        const cat = Number($('#b-cat').value);
        const name = $('#b-name').value;
        if (name.trim() !== b.name(i)) b.rename(i, name);
        if (cat !== b.categoryNumber(i)) b.setCategory(i, cat);
        toast(`${slotOf(i)} is now “${b.name(i)}”.`);
      }
      if (act === 'copy') { if (dest === i) return toast('Pick a different slot.', true); b.copy(i, dest); toast(`Copied to ${slotOf(dest)}.`); }
      if (act === 'swap') { if (dest === i) return toast('Pick a different slot.', true); b.swap(i, dest); toast(`Swapped ${slotOf(i)} and ${slotOf(dest)}.`); }
      if (act === 'move') { if (dest === i) return toast('Pick a different slot.', true); b.move(i, dest); toast(`Moved to ${slotOf(dest)}.`); }
      if (act === 'export') {
        const file = b.exportPatch(i);
        const name = fileNameFor(file.name || slotOf(i)).replace(/\.nvsnap$/, '.nvpatch');
        const where = await deliverFile(isNative, 'Patches', name, new TextEncoder().encode(JSON.stringify(file)), 'application/json');
        toast(where ? `Saved in Files → VISION FORGE → ${where}` : `Downloaded ${name}.`);
      }
      if (act === 'import') { patchTarget = i; closeSheet(); $('#patch-file').click(); return; }
    } catch (err) { return toast(err.message, true); }
    closeSheet(); renderLibrary();
  });
}
async function importPatchFile(file) {
  const b = state.backup, i = patchTarget; patchTarget = null;
  if (!b || i == null) return;
  try { const name = b.importPatch(i, JSON.parse(await file.text())); renderLibrary(); toast(`${slotOf(i)} is now “${name}”.`); }
  catch (err) { toast(`Could not use ${file.name}: ${err instanceof SyntaxError ? 'it is not a patch file.' : err.message}`, true); }
}

function openSnapshot(id) {
  const s = library.get(id);
  if (!s) return;
  const n = Object.keys(s.values).length;
  openSheet(`<h3>${esc(s.name)}</h3>
    <p>${esc(s.category)} · ${n} of ${SNAPSHOT_PARAMS.length} controls${s.base ? ` · base patch ${s.base}` : ''}</p>
    ${s.notes ? `<p>${esc(s.notes)}</p>` : ''}
    <p>Loading sends these ${n} values. Controls the snapshot does not hold, and the menu-only settings, stay as they are on the synth.</p>
    <div class="stack">
      <button type="button" data-act="lower" class="primary">Load into the Lower part</button>
      <button type="button" data-act="upper">Load into the Upper part</button>
      <button type="button" data-act="dup">Duplicate</button>
      <button type="button" data-act="export">${isNative ? 'Where is the file?' : 'Download the file'}</button>
      <button type="button" data-act="delete" class="danger">Delete</button>
    </div>
    <div class="actions"><button type="button" data-act="close">Close</button></div>`,
  async btn => {
    const act = btn.dataset.act;
    closeSheet();
    if (act === 'lower' || act === 'upper') loadSnapshot(s, act);
    if (act === 'dup') {
      try { const copy = await library.save(makeSnapshot({ ...s, name: `${s.name} copy`, appVersion: VERSION })); renderLibrary(); toast(`Made “${copy.name}”.`); }
      catch (err) { toast(`Could not duplicate: ${err.message}`, true); }
    }
    if (act === 'export') exportSnapshot(s);
    if (act === 'delete') confirmSheet(`Delete “${s.name}”?`, 'The snapshot file is removed from this device. This cannot be undone.', 'Delete', async () => {
      try {
        await library.remove(s.id);
        for (const p of PARTS) if (state.cur[p].snapId === s.id) { state.cur[p].snapId = null; state.cur[p].dirty = true; }
        renderLibrary(); drawEditBar(); persist(); toast(`Deleted “${s.name}”.`);
      } catch (err) { toast(`Could not delete: ${err.message}`, true); }
    });
  });
}
function exportSnapshot(s) {
  const file = library.fileOf(s.id) ?? fileNameFor(s.name);
  if (isNative) { toast(`Files app → On My iPhone or iPad → VISION FORGE → Snapshots → ${file}`); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(s, null, 1)], { type: 'application/json' }));
  a.download = file; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importFiles(files) {
  let ok = 0; const bad = [];
  for (const f of files) {
    try { await library.importText(await f.text()); ok++; } catch (err) { bad.push(`${f.name}: ${err.message}`); }
  }
  renderLibrary();
  if (bad.length) toast(`${ok} imported. ${bad.join(' ')}`, true); else toast(`${ok} snapshot${ok === 1 ? '' : 's'} imported.`);
}
function openFactory(slot) {
  const entry = FACTORY_PATCHES.find(f => f[0] === slot);
  const program = slotNumber(slot);
  openSheet(`<h3>${slot} ${esc(entry[1])}</h3><p>${esc(shortCat(entry[2]))} · Bank Select 71 / 3, Program ${program}</p>
    <p>Selecting sends Bank Select and Program Change. The manual's chart for a part does not list Program Change, so the synth may ignore it.</p>
    <div class="stack">
      <button type="button" data-act="lower" class="primary">Select on the Lower part</button>
      <button type="button" data-act="upper">Select on the Upper part</button>
      <button type="button" data-act="base">Note it as the base of the sound being edited</button>
    </div><div class="actions"><button type="button" data-act="close">Close</button></div>`,
  async btn => {
    const act = btn.dataset.act;
    closeSheet();
    if (act === 'base') { cur().base = slot; cur().dirty = true; drawEditBar(); persist(); toast(`Base patch noted as ${slot}.`); }
    if (act === 'lower' || act === 'upper') {
      if (!state.connected) return toast('Not connected to a synth. Open the MIDI tab to connect.', true);
      await link.sendNow(patchSelect(state.channels[act], 71, 3, program), 3);
      toast(`Sent Bank 71 / 3, Program ${program} to the ${PART_NAME[act]} part.`);
    }
  });
}

// ---------- MIDI ----------
let midiRenderQueued = false;
function scheduleMidiRender() {
  if (midiRenderQueued) return;
  midiRenderQueued = true;
  requestAnimationFrame(() => { midiRenderQueued = false; renderMidi(); });
}
const checkCtx = () => ({
  version: VERSION, kind: transport.kind, ports: state.ports, connected: state.connected, channels: state.channels, obs: state.obs,
  heardChannels: state.heardChannels, programs: state.programs, burst: state.burst.best, answers: state.answers, log: state.log,
});
function renderStatus() {
  const pill = $('#status');
  pill.className = 'pill';
  if (transport.kind === 'demo') { pill.textContent = state.connected ? 'Simulated synth' : 'No synth'; pill.classList.add('demo'); }
  else if (state.connected) { pill.textContent = state.connected.out; pill.classList.add('ok'); }
  else pill.textContent = 'Not connected';
}
function renderPorts() {
  const fill = (sel, ports, want) => {
    sel.innerHTML = ports.length ? ports.map(p => `<option value="${esc(p.id)}" ${p.name === want ? 'selected' : ''}>${esc(p.name)}</option>`).join('') : '<option value="">None found</option>';
  };
  fill($('#port-in'), state.ports.sources, state.connected?.in ?? state.portNames?.in);
  fill($('#port-out'), state.ports.destinations, state.connected?.out ?? state.portNames?.out);
  $('#port-use').disabled = !state.ports.sources.length || !state.ports.destinations.length;
  $('#bluetooth').hidden = transport.kind !== 'native';
  $('#demo-card').hidden = transport.kind !== 'demo';
  const text = $('#conn-text');
  if (transport.kind === 'demo') text.textContent = 'No MIDI here, so the app is talking to a simulated synth. Everything works except the sound.';
  else if (state.connected) text.textContent = `Connected. Listening to “${state.connected.in}”, sending to “${state.connected.out}”.`;
  else if (!state.ports.sources.length && !state.ports.destinations.length) text.textContent = 'No MIDI device found. Connect the n/vision by USB-C, or through a MIDI interface on its MIDI sockets, then come back here.';
  else text.textContent = 'Pick the ports the synth is on, then press Connect.';
  for (const p of PARTS) {
    const sel = $(`#ch-${p}`);
    sel.innerHTML = Array.from({ length: 16 }, (_, i) => `<option ${i + 1 === state.channels[p] ? 'selected' : ''}>${i + 1}</option>`).join('');
  }
}
function renderMidi() {
  const stray = $('#stray');
  stray.hidden = state.stray == null;
  if (state.stray != null) stray.innerHTML = `The synth is sending on channel ${state.stray}, which neither part is set to. <br><button type="button" data-stray="lower">Use ${state.stray} for Lower</button><button type="button" data-stray="upper">Use ${state.stray} for Upper</button>`;
  $('#checks').innerHTML = buildChecks(checkCtx()).map(r => `<li class="${r.state === 'done' ? 'done' : r.state === 'no' ? 'no' : ''}"><b>${esc(r.title)}</b><span class="how">${esc(r.how)}</span><span class="result ${r.state === 'done' ? 'ok' : r.state === 'no' ? 'bad' : ''}">${esc(r.result)}${r.ask ? `<span class="ask"><button type="button" class="small" data-do="${r.ask.action}">${esc(r.ask.label)}</button><button type="button" class="small" data-answer="${r.ask.key}:yes">It worked</button><button type="button" class="small" data-answer="${r.ask.key}:no">Nothing happened</button></span>` : ''}</span></li>`).join('');
  const heard = PARAMS.filter(p => state.obs.get(p.cc));
  $('#observed').innerHTML = heard.length
    ? '<span class="h">CC</span><span class="h">Control</span><span class="h">Values heard</span>' + heard.map(p => {
      const o = state.obs.get(p.cc), l = state.obs.learned(p);
      return `<span>${p.cc}</span><span>${esc(p.name)}</span><span class="${l ? 'learned' : ''}">${l ? `learned ${l.join(' ')}` : o.seen.length > 8 ? `${o.seen.length} values, ${Math.min(...o.seen)}–${Math.max(...o.seen)}` : o.seen.join(' ')}</span>`;
    }).join('')
    : '<span class="dim">Nothing yet. Move a control on the synth.</span>';
  const log = $('#log');
  log.textContent = state.log.slice(-120).join('\n') || 'No messages yet.';
  log.scrollTop = log.scrollHeight;
}

async function refreshPorts() {
  try { state.ports = await transport.listPorts(); } catch (err) { state.ports = { sources: [], destinations: [] }; toast(err.message, true); }
  if (state.connected && (!state.ports.sources.some(p => p.name === state.connected.in) || !state.ports.destinations.some(p => p.name === state.connected.out))) {
    state.connected = null;
    toast('The synth was disconnected.', true);
  }
  if (!state.connected) await autoConnect();
  renderStatus(); renderPorts(); if (state.tab === 'midi') renderMidi();
}
const LOOKS_LIKE = /n.?vision|boutique/i;
async function autoConnect() {
  const { sources, destinations } = state.ports;
  if (!sources.length || !destinations.length) return;
  const pick = (ports, want) => ports.find(p => p.name === want) ?? ports.find(p => LOOKS_LIKE.test(p.name)) ?? (ports.length === 1 ? ports[0] : null);
  const src = pick(sources, state.portNames?.in), dst = pick(destinations, state.portNames?.out);
  if (src && dst) await connect(src, dst, true);
}
async function connect(src, dst, quiet = false) {
  try {
    await transport.connect(src.id, dst.id);
    state.connected = { in: src.name, out: dst.name };
    state.portNames = { in: src.name, out: dst.name };
    persist();
    logLine('··', `connected: in “${src.name}”, out “${dst.name}”`);
    if (!quiet) toast(`Connected to ${dst.name}.`);
  } catch (err) { state.connected = null; toast(`Could not connect: ${err.message}`, true); }
  renderStatus(); renderPorts(); if (state.tab === 'midi') renderMidi();
}

function onIncoming(bytes) {
  const m = parse(bytes);
  logLine('←', describeMessage(bytes));
  if (!m) return;
  if (m.type === 'program') { state.programs.push(`Program ${m.program} on ch${m.channel}`); return; }
  if (m.type !== 'cc') return;
  if (m.number === 0 || m.number === 32) { state.programs.push(`Bank ${m.number === 0 ? 'MSB' : 'LSB'} ${m.value} on ch${m.channel}`); return; }
  state.heardChannels.add(m.channel);
  state.obs.note(m.channel, m.number, m.value);
  state.burst.note(m.number, performance.now());
  const target = PARTS.find(p => state.channels[p] === m.channel);
  state.stray = target ? null : m.channel;
  const p = BY_CC.get(m.number);
  if (p && target) {
    state.parts[target].set(p.id, m.value, 'synth');
    if (p.scope === 'patch' || p.scope === 'fx') state.cur[target].dirty = true;
    if (target === state.part) {
      drawControl(p.id, true); drawCounts(); drawEditBar(); if (state.focus === p.id) drawFocus();
    }
  }
  persist();
}

async function runCheckAction(action) {
  if (!state.connected) return toast('Not connected to a synth.', true);
  const ch = state.channels[state.part];
  if (action === 'sweep') {
    const back = part().get('cutoff') ?? 127;
    const up = Array.from({ length: 54 }, (_, i) => 20 + i * 2), down = [...up].reverse().filter(v => v >= back);
    await link.sendNow([...up, ...down, back].map(v => cc(ch, 3, v)), 15);
    part().set('cutoff', back, 'app'); drawControl('cutoff'); drawCounts(); persist();
    toast('Swept FREQ up and back.');
  }
  if (action === 'selectA12') {
    await link.sendNow(patchSelect(ch, 71, 3, 2), 3);
    toast(`Sent Bank 71 / 3, Program 2 on channel ${ch}.`);
  }
}
function runSim(kind) {
  const sim = transport.sim;
  if (!sim || !state.connected) return toast('Connect to the simulated synth first.', true);
  sim.selected = state.part;
  sim.channels = { ...state.channels };
  if (kind === 'sweep') { let v = 30; const t = setInterval(() => { sim.move('cutoff', v); v += 6; if (v > 127) clearInterval(t); }, 40); }
  if (kind === 'switches') {
    const odd = { lfoWave: [0, 25, 51, 76, 102, 127] };      // one switch that does not follow the guess
    let i = 0;
    const t = setInterval(() => {
      const p = SWITCHES[i++]; if (!p) return clearInterval(t);
      for (const v of odd[p.id] ?? enumValues(p)) sim.move(p.id, v);
    }, 60);
  }
  if (kind === 'manual') for (const p of PARAMS.filter(q => q.tx)) sim.move(p.id, p.scale.type === 'enum' ? enumValues(p)[0] : 30 + (p.cc * 7) % 90);
}

// ---------- tabs and events ----------
function showTab(tab) {
  state.tab = tab;
  for (const t of ['edit', 'library', 'midi']) $(`#tab-${t}`).hidden = t !== tab;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'library') renderLibrary();
  if (tab === 'midi') { renderPorts(); renderMidi(); }
  drawFocus();
  window.scrollTo(0, 0);
}

function wire() {
  $('#tabs').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) showTab(b.dataset.tab); });
  $('#status').addEventListener('click', () => showTab('midi'));
  $('#theme').addEventListener('click', () => { state.theme = state.theme === 'panel' ? 'abyss' : 'panel'; applyTheme(); persist(); });

  const sections = $('#sections');
  sections.addEventListener('pointerdown', onPointerDown);
  sections.addEventListener('pointermove', onPointerMove);
  sections.addEventListener('pointerup', onPointerUp);
  sections.addEventListener('pointercancel', onPointerUp);
  sections.addEventListener('click', ev => {
    const el = ev.target.closest('.ctl'); if (!el) return;
    const id = el.dataset.id, p = BY_ID[id];
    const btn = ev.target.closest('button'); if (!btn) return;
    const values = enumValues(p, learnedFor(p));
    if (btn.dataset.toggle != null) setValue(id, optionIndex(p, part().get(id), learnedFor(p)) === 1 ? values[0] : values[1]);
    else if (btn.dataset.opt != null) setValue(id, values[Number(btn.dataset.opt)]);
    else if (btn.dataset.pick != null) openPicker(id);
  });
  sections.addEventListener('keydown', ev => {
    const el = ev.target.closest('.ctl'); if (!el || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
    ev.preventDefault(); setFocus(el.dataset.id);
    nudge((ev.key === 'ArrowUp' || ev.key === 'ArrowRight' ? 1 : -1) * (ev.shiftKey ? 8 : 1));
  });
  sections.addEventListener('focusin', ev => { const el = ev.target.closest('.ctl'); if (el) setFocus(el.dataset.id); });

  $('#jump').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.view != null) { state.view = state.view === 'pages' ? 'all' : 'pages'; applyView(); persist(); return; }
    state.page = b.dataset.jump;
    if ($('#sections').classList.contains('pages')) { applyView(); persist(); window.scrollTo({ top: 0 }); }
    else $(`#sec-${b.dataset.jump}`).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  window.addEventListener('resize', applyView);
  applyView();
  $('#part-switch').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    state.part = b.dataset.part; state.focus = null;
    drawEditBar(); drawAllControls(); drawFocus(); persist();
  });
  $('#send-all').addEventListener('click', () => sendAll());
  $('#save').addEventListener('click', () => saveCurrent());
  $('#more').addEventListener('click', openMore);
  $('#snap-name').addEventListener('click', editCurrentDetails);

  let hold = null;
  const repeat = delta => { nudge(delta); hold = setTimeout(function again() { nudge(delta); hold = setTimeout(again, 70); }, 380); };
  for (const [id, delta] of [['#focus-down', -1], ['#focus-up', 1]]) {
    const b = $(id);
    b.addEventListener('pointerdown', ev => { ev.preventDefault(); repeat(delta); });
    for (const e of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(e, () => clearTimeout(hold));
    b.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); nudge(delta); } });
  }
  $('#focus-name').addEventListener('click', () => state.focus && openParamDetails(state.focus));

  $('#lib-switch').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { state.list = b.dataset.list; renderLibrary(); } });
  $('#cats').addEventListener('click', ev => { const b = ev.target.closest('button'); if (b) { state.cat = b.dataset.cat; renderLibrary(); } });
  $('#search').addEventListener('input', ev => { state.search = ev.target.value; renderLibrary(); });
  $('#tab-library').addEventListener('click', ev => {
    const b = ev.target.closest('.item'); if (!b) return;
    if (b.dataset.snap) openSnapshot(b.dataset.snap);
    if (b.dataset.slot) openFactory(b.dataset.slot);
    if (b.dataset.bslot) openBackupSlot(Number(b.dataset.bslot));
    if (b.dataset.pattern) openPattern(Number(b.dataset.pattern));
  });
  $('#tab-library').addEventListener('click', ev => {
    if (!state.pe || !state.backup) return;
    const cell = ev.target.closest('.cell');
    if (cell) return tapCell(Number(cell.dataset.step), Number(cell.dataset.note));
    const btn = ev.target.closest('[data-pe], [data-pe-part], [data-pe-page]');
    if (btn) stepEditorAction(btn);
  });
  $('#tab-library').addEventListener('change', ev => { if (state.pe && ev.target.closest('.steped')) stepEditorChange(ev.target); });
  $('#tab-library').addEventListener('input', ev => { if (ev.target.id === 'pe-vel') $('#pe-velv').textContent = ev.target.value; });
  $('#backup-bar').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.backup === 'patches' || b.dataset.backup === 'patterns') { state.backupView = b.dataset.backup; state.pe = null; renderLibrary(); }
    if (b.dataset.backup === 'save') saveBackupFile();
    if (b.dataset.backup === 'open') {
      if (state.backup?.changes) confirmSheet('Open another file?', `${state.backup.changes} change${state.backup.changes === 1 ? '' : 's'} to the open backup have not been saved to a file and will be lost.`, 'Open another', () => $('#backup-file').click());
      else $('#backup-file').click();
    }
  });
  $('#backup-file').addEventListener('change', async ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) await openBackupFile(f); });
  $('#patch-file').addEventListener('change', async ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) await importPatchFile(f); });
  $('#import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', async ev => { const files = [...ev.target.files]; ev.target.value = ''; if (files.length) await importFiles(files); });

  $('#port-use').addEventListener('click', () => {
    const src = state.ports.sources.find(p => String(p.id) === $('#port-in').value), dst = state.ports.destinations.find(p => String(p.id) === $('#port-out').value);
    if (src && dst) connect(src, dst);
  });
  $('#bluetooth').addEventListener('click', () => transport.openBluetooth().catch(err => toast(err.message, true)));
  for (const p of PARTS) $(`#ch-${p}`).addEventListener('change', ev => { state.channels[p] = Number(ev.target.value); state.stray = null; persist(); drawEditBar(); renderMidi(); });
  $('#tab-midi').addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.stray) { state.channels[b.dataset.stray] = state.stray; state.stray = null; persist(); renderPorts(); renderMidi(); drawEditBar(); }
    if (b.dataset.do) runCheckAction(b.dataset.do);
    if (b.dataset.answer) { const [k, v] = b.dataset.answer.split(':'); state.answers[k] = v; persist(); renderMidi(); }
    if (b.dataset.sim) runSim(b.dataset.sim);
  });
  $('#copy-report').addEventListener('click', async () => {
    const text = buildReport(checkCtx());
    try { await navigator.clipboard.writeText(text); toast('Report copied. Paste it into the chat.'); }
    catch { openSheet(`<h3>Hardware report</h3><p>Copying was blocked. Select the text and copy it.</p><textarea readonly style="min-height:50vh">${esc(text)}</textarea><div class="actions"><button type="button" class="primary">Done</button></div>`, closeSheet); }
  });
  $('#clear-obs').addEventListener('click', () => confirmSheet('Forget what was heard?', 'The learned switch positions and the check answers are cleared. Snapshots are not affected.', 'Forget', () => {
    state.obs.clear(); state.answers = {}; state.programs = []; state.heardChannels.clear(); state.burst = new BurstTracker();
    persist(); renderMidi(); drawAllControls();
  }));
  $('#clear-log').addEventListener('click', () => { state.log = []; renderMidi(); });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeSheet(); });
}

async function boot() {
  $('#version').textContent = VERSION;
  buildSections();
  wire();
  library = await createLibrary(isNative);
  try { await library.load(); } catch (err) { toast(`Could not read the snapshot folder: ${err.message}`, true); }
  transport = await createTransport(() => refreshPorts());
  link = new Link(transport, {
    onSent: messages => { for (const m of messages.slice(0, 80)) logLine('→', describeMessage(m)); },
    onError: err => toast(`Send failed: ${err.message}`, true),
  });
  transport.onMessage(onIncoming);
  drawEditBar(); drawAllControls(); showTab('edit');
  await refreshPorts();
}

boot().catch(err => {
  console.error(err);
  const el = $('#toast'); el.hidden = false; el.classList.add('bad'); el.textContent = `The app could not start: ${err.message}`;
});
