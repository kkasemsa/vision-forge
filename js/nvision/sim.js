// A stand-in n/vision for the browser demo and the tests. It remembers what it was sent and can
// "move a control", which transmits the CC the real panel would. It makes no sound.
import { BY_ID, enumValues } from './params.js';
import { cc, parse } from './midi.js';

export class SimSynth {
  /** `enumMaps` lets a test give a switch position values that differ from the app's guess. */
  constructor({ lower = 1, upper = 2, enumMaps = {} } = {}) {
    this.channels = { lower, upper };
    this.enumMaps = enumMaps;
    this.received = [];
    this.state = { lower: {}, upper: {} };
    this.program = { lower: null, upper: null };
    this.bank = { lower: [null, null], upper: [null, null] };
    this.listeners = new Set();
    this.selected = 'lower';
  }

  onTransmit(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(bytes) { this.listeners.forEach(fn => fn(bytes)); }

  receive(bytes) {
    this.received.push(bytes);
    const m = parse(bytes);
    if (!m) return;
    const part = m.channel === this.channels.lower ? 'lower' : m.channel === this.channels.upper ? 'upper' : null;
    if (!part) return;
    if (m.type === 'cc' && m.number === 0) this.bank[part][0] = m.value;
    else if (m.type === 'cc' && m.number === 32) this.bank[part][1] = m.value;
    else if (m.type === 'cc') this.state[part][m.number] = m.value;
    else if (m.type === 'program') this.program[part] = m.program;
  }

  /** Moves a panel control on the selected part. Controls the chart marks "x" send nothing. */
  move(id, value) {
    const p = BY_ID[id];
    if (!p || !p.tx) return false;
    this.state[this.selected][p.cc] = value;
    this.emit(cc(this.channels[this.selected], p.cc, value));
    return true;
  }

  /** Steps a switch through every position, as someone calibrating would. */
  cycle(id) {
    const p = BY_ID[id];
    if (!p || p.scale.type !== 'enum') return;
    for (const v of this.enumMaps[id] ?? enumValues(p)) this.move(id, v);
  }
}
