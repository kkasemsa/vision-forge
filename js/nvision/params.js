// Every Control Change the n/vision recognises on a part channel, from the
// "MIDI Implementation Chart (Part)" in the Reference Manual (pp. 76-77, chart version 1.01).
//
// What the manual gives:   the CC number, whether the panel transmits it (tx), and the parameter's
//                          range as shown on the unit (the `manual` text).
// What the manual does not give: how a 0-127 CC value maps to that range. The `scale` below is a
// best guess (direct index for switches, 64 = centre for bipolar depths). Until a value has been
// checked on a real unit the app shows the raw CC value and marks the reading with "≈".
//
//   kind   fader  : long slider on the panel          dial   : knob on the panel, or menu-only
//          enum   : a few named positions             toggle : off / on
//   scale  raw    : shown as the CC value itself
//          offset : shown as value - 64 (bipolar)
//          enum   : shown as options[value]; on/off switches send 0 and 127
//   scope  patch  : part of the sound                 fx     : delay/reverb unit, shared by both parts
//          part   : part mix (level, pan), kept with the pattern, not with the patch
//          play   : performance controllers, never stored in a snapshot

import { WAVETABLES } from '../data/factory.js';

export const NOTE_VALUES_LFO = ['64t', '1/64', '32t', '1/32', '16t', '1/32.', '1/16', '8t', '1/16.', '1/8', '4t', '1/8.',
  '1/4', '2t', '1/4.', '1/2', '1t', '1/2.', '1', '2t (double)', '1.', '2', '4'];
export const NOTE_VALUES_DELAY = NOTE_VALUES_LFO.slice(0, 22);
export const FILTER_TYPES = ['LP 12', 'LP 24', 'BP 12', 'BP 24', 'HP 12', 'HP 24', 'LP R', 'LP M', 'LP S'];

const raw = { type: 'raw' };
const offset = { type: 'offset' };
const en = options => ({ type: 'enum', options });
const toggle = () => ({ type: 'enum', options: ['OFF', 'ON'], values: [0, 127], loose: true });
const waves = en(WAVETABLES.map((name, i) => `${String(i + 1).padStart(2, '0')} ${name}`));

export const SECTIONS = [
  { id: 'lfo', name: 'LFO' },
  { id: 'osc', name: 'OSCILLATOR' },
  { id: 'mod', name: 'P-MOD / S-MOD', note: 'Not on the panel: these reach menu parameters.' },
  { id: 'filter', name: 'FILTER' },
  { id: 'env', name: 'ENVELOPE', note: 'The panel has one set of sliders and an ENV SELECT switch. Over MIDI each envelope has its own controls.' },
  { id: 'amp', name: 'AMP / PLAY' },
  { id: 'fx', name: 'EFFECTS', note: 'Delay and reverb time and feedback belong to the effect unit, which both parts share.' },
  { id: 'part', name: 'PART', note: 'Part level and pan are kept with the pattern, not with the patch, so snapshots leave them out.' },
];

const P = (cc, id, section, name, full, kind, scale, manual, extra = {}) =>
  ({ cc, id, section, name, full, kind, scale, manual, tx: true, scope: 'patch', ...extra });

export const PARAMS = [
  // LFO
  P(14, 'lfoRate', 'lfo', 'RATE', 'LFO Rate', 'fader', raw, '0–127', { exact: true }),
  P(15, 'lfoRateNote', 'lfo', 'RATE NOTE', 'LFO Rate (note), used when LFO Rate Sync is on', 'enum', en(NOTE_VALUES_LFO), '64t … 4'),
  P(16, 'lfoDelay', 'lfo', 'DELAY TIME', 'LFO Delay Time', 'dial', raw, '0–127', { exact: true }),
  P(17, 'lfoWave', 'lfo', 'WAVE', 'LFO Waveform', 'enum', en(['SINE', 'TRI', 'SAW UP', 'SAW DOWN', 'SQR', 'RND']), 'SINE, TRI, SAW-UP, SAW-DOWN, SQR, RND'),
  P(18, 'lfoKeyTrig', 'lfo', 'KEY TRG', 'LFO Key Trigger', 'toggle', toggle(), 'OFF, ON'),
  P(109, 'ampLfo', 'lfo', 'AMP', 'LFO Amp Depth', 'dial', offset, '−100–+100', { tx: false }),

  // OSCILLATOR
  P(29, 'position', 'osc', 'POSITION', 'Wavetable Position', 'fader', raw, '0–127', { exact: true }),
  P(60, 'posLfo', 'osc', 'POSITION LFO', 'Position LFO Depth (slider and +/− switch)', 'fader', offset, '−63–+63'),
  P(61, 'posEnv', 'osc', 'POSITION ENV', 'Position Env Depth (slider and NORMAL/INVERT switch)', 'fader', offset, '−63–+63'),
  P(30, 'posRnd', 'osc', 'POSITION RANDOM', 'Position Random Sens', 'dial', raw, '0–63'),
  P(72, 'wave1', 'osc', 'LAYER1 WAVE', 'Wave Layer1 Number', 'enum', waves, '001–063'),
  P(73, 'wave2', 'osc', 'LAYER2 WAVE', 'Wave Layer2 Number', 'enum', waves, '001–063'),
  P(20, 'layerMix', 'osc', 'LAYER MIX', 'Layer Mix', 'fader', raw, '0–127', { exact: true }),
  P(26, 'mixEnv', 'osc', 'MIX ENV', 'Layer Mix Env Depth', 'dial', offset, '−63–+63'),
  P(27, 'mixLfo', 'osc', 'MIX LFO', 'Layer Mix LFO Depth', 'dial', offset, '−63–+63'),
  P(31, 'mixRnd', 'osc', 'MIX RANDOM', 'Layer Mix Random Sens', 'dial', raw, '0–63', { tx: false }),
  P(25, 'range', 'osc', 'RANGE', 'Range', 'enum', en(["16'", "8'", "4'", "2'"]), "16', 8', 4', 2'"),
  P(28, 'layer2Oct', 'osc', 'LAYER2 OCT', 'Layer2 Octave Down', 'enum', en(['0', '−1', '−2']), '−2–0'),
  P(24, 'pitchLfo', 'osc', 'PITCH LFO', 'LFO Pitch Depth', 'dial', offset, '−63–+63'),
  P(59, 'spread', 'osc', 'SPREAD', 'Spread Depth', 'dial', raw, '0 (OFF), 1–20'),
  P(21, 'shaper', 'osc', 'WAVE SHAPER', 'S-MOD Shaping Depth', 'dial', raw, '0–127', { exact: true }),
  P(23, 'wsLfo', 'osc', 'W.S LFO', 'S-MOD LFO Depth', 'dial', offset, '−63–+63'),
  P(22, 'wsEnv', 'osc', 'W.S ENV', 'S-MOD Env Depth', 'dial', offset, '−63–+63'),

  // P-MOD / S-MOD (menu parameters that have a CC)
  P(35, 'wsDrive', 'mod', 'WS DRIVE', 'S-MOD Drive', 'dial', raw, '0–127', { tx: false, exact: true }),
  P(102, 'pmodX', 'mod', 'P-MOD X', 'P-MOD-X (chart name: PD X)', 'dial', offset, '−63–63', { tx: false }),
  P(103, 'pmodLfo', 'mod', 'P-MOD LFO', 'P-MOD LFO Depth (chart name: PD LFO DEPTH)', 'dial', offset, '−63–63', { tx: false }),
  P(104, 'pmodEnv', 'mod', 'P-MOD ENV', 'P-MOD Env Depth (chart name: PD ENV DEPTH)', 'dial', offset, '−63–63', { tx: false }),

  // FILTER
  P(3, 'cutoff', 'filter', 'FREQ', 'Cutoff Frequency', 'fader', raw, '0–127', { exact: true }),
  P(9, 'resonance', 'filter', 'RES', 'Resonance', 'fader', raw, '0–127', { exact: true }),
  P(82, 'filterEnv', 'filter', 'ENV', 'Filter Env Depth', 'fader', offset, 'slider 0–+63, menu −63–63'),
  P(81, 'filterLfo', 'filter', 'LFO', 'LFO Filter Depth', 'fader', offset, 'slider 0–+100, menu −100–100'),
  P(79, 'hpf', 'filter', 'HPF', 'HPF Cutoff', 'dial', raw, '0–127', { exact: true }),
  P(83, 'keyFollow', 'filter', 'KYBD', 'Cutoff Keyfollow', 'dial', offset, 'knob 0–+200, menu −200–200'),
  P(80, 'drive', 'filter', 'DRIVE', 'Filter Drive', 'enum', en(['0', '1', '2', '3']), '0–3'),
  P(84, 'filterType', 'filter', 'TYPE', 'Filter Type', 'enum', en(FILTER_TYPES), 'LP12, LP24, BP12, BP24, HP12, HP24, LP R, LP M, LP S', { tx: false }),

  // ENVELOPE
  P(47, 'oscA', 'env', 'OSC A', 'OSC Env Attack Time', 'fader', raw, '0–127', { exact: true, group: 'OSC' }),
  P(48, 'oscD', 'env', 'OSC D', 'OSC Env Decay Time', 'fader', raw, '0–127', { exact: true, group: 'OSC' }),
  P(49, 'fltA', 'env', 'FILTER A', 'Filter Env Attack Time', 'fader', raw, '0–127', { exact: true, group: 'FILTER' }),
  P(50, 'fltD', 'env', 'FILTER D', 'Filter Env Decay Time', 'fader', raw, '0–127', { exact: true, group: 'FILTER' }),
  P(51, 'fltS', 'env', 'FILTER S', 'Filter Env Sustain Level', 'fader', raw, '0–127', { exact: true, group: 'FILTER' }),
  P(52, 'fltR', 'env', 'FILTER R', 'Filter Env Release Time', 'fader', raw, '0–127', { exact: true, group: 'FILTER' }),
  P(53, 'ampA', 'env', 'AMP A', 'Amp Env Attack Time', 'fader', raw, '0–127', { exact: true, group: 'AMP' }),
  P(54, 'ampD', 'env', 'AMP D', 'Amp Env Decay Time', 'fader', raw, '0–127', { exact: true, group: 'AMP' }),
  P(55, 'ampS', 'env', 'AMP S', 'Amp Env Sustain Level', 'fader', raw, '0–127', { exact: true, group: 'AMP' }),
  P(56, 'ampR', 'env', 'AMP R', 'Amp Env Release Time', 'fader', raw, '0–127', { exact: true, group: 'AMP' }),

  // AMP / PLAY
  P(110, 'ampLevel', 'amp', 'LEVEL', 'Amp Level', 'fader', raw, '0–127', { exact: true }),
  P(118, 'portaSw', 'amp', 'PORTAMENTO', 'Portamento Switch', 'toggle', toggle(), 'OFF, ON'),
  P(5, 'portaTime', 'amp', 'PORTA TIME', 'Portamento Time', 'dial', raw, '0–127', { exact: true }),
  P(119, 'monoPoly', 'amp', 'MONO / POLY', 'Mono/Poly', 'enum', en(['MONO', 'POLY']), 'MONO, POLY'),
  P(41, 'bendPitch', 'amp', 'BEND PITCH', 'Chart name: BEND PITCH. The manual does not say which menu item this is.', 'dial', raw, 'not stated', { tx: false }),

  // EFFECTS
  P(93, 'delaySend', 'fx', 'DELAY', 'Part Delay Send Level', 'fader', raw, '0–127', { exact: true }),
  P(94, 'delayTime', 'fx', 'TIME', 'Delay Time (sync off)', 'fader', raw, '1–1300 ms', { scope: 'fx' }),
  P(95, 'delayNote', 'fx', 'TIME NOTE', 'Delay Time as a note value (sync on)', 'enum', en(NOTE_VALUES_DELAY), '64t … 2', { scope: 'fx' }),
  P(96, 'delayFb', 'fx', 'FEEDBACK', 'Delay Feedback', 'fader', raw, 'slider 0–+98 %, menu −98–98 %', { scope: 'fx' }),
  P(91, 'reverbSend', 'fx', 'REVERB', 'Part Reverb Send Level', 'dial', raw, '0–127', { exact: true }),
  P(92, 'reverbTime', 'fx', 'REVERB TIME', 'Reverb Time', 'dial', raw, '0.1–10.0 s', { scope: 'fx' }),

  // PART and performance controllers
  P(7, 'partLevel', 'part', 'PART LEVEL', 'Part Volume (chart name: PATTERN PART LEVEL)', 'fader', raw, '0–127', { tx: false, scope: 'part', exact: true }),
  P(10, 'pan', 'part', 'PAN', 'Part Pan', 'dial', offset, 'L64–R63', { tx: false, scope: 'part' }),
  P(1, 'modWheel', 'part', 'MOD WHEEL', 'Modulation Wheel', 'dial', raw, '0–127', { tx: false, scope: 'play', exact: true }),
  P(11, 'expression', 'part', 'EXPRESSION', 'Expression', 'dial', raw, '0–127', { tx: false, scope: 'play', exact: true }),
  P(64, 'hold', 'part', 'HOLD PEDAL', 'Hold Pedal', 'toggle', toggle(), 'OFF, ON', { tx: false, scope: 'play' }),
];

export const BY_ID = Object.fromEntries(PARAMS.map(p => [p.id, p]));
export const BY_CC = new Map(PARAMS.map(p => [p.cc, p]));

/** Snapshot content: the sound itself. Part mix and performance controllers stay out. */
export const SNAPSHOT_PARAMS = PARAMS.filter(p => p.scope === 'patch' || p.scope === 'fx');

/**
 * The CC values that select each option of an enum parameter, in option order.
 * `learned` (from Calibration) wins; otherwise fixed values on the parameter; otherwise the index.
 */
export function enumValues(param, learned) {
  const n = param.scale.options.length;
  if (learned?.length === n) return learned;
  if (param.scale.values) return param.scale.values;
  return Array.from({ length: n }, (_, i) => i);
}

/** Index of the option a CC value stands for, or -1 if the value matches none. */
export function optionIndex(param, value, learned) {
  if (param.scale.type !== 'enum') return -1;
  const values = enumValues(param, learned);
  // An on/off switch: the app sends 0 and 127, and reads any non-zero value as ON.
  if (param.scale.loose && !learned) return value === 0 ? 0 : 1;
  return values.indexOf(value);
}

/**
 * How a value reads on screen.
 * Returns { text, sure }: `sure` is false while the mapping is still the app's guess.
 */
export function describe(param, value, learned) {
  if (value == null) return { text: '–', sure: true };
  const scale = param.scale;
  if (scale.type === 'enum') {
    const i = optionIndex(param, value, learned);
    if (i < 0) return { text: String(value), sure: false };
    return { text: scale.options[i], sure: !!learned };
  }
  if (scale.type === 'offset') {
    const v = Math.max(-63, Math.min(63, value - 64));
    return { text: (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v), sure: false };
  }
  return { text: String(value), sure: !!param.exact };
}
