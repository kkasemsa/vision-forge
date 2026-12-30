// The hardware checks: what the app can work out from what it hears, and the plain-text report.
// Nothing here touches the screen, so it is covered by the tests.
import { PARAMS, describe } from './params.js';

export const SWITCHES = PARAMS.filter(p => p.tx && p.scale.type === 'enum');
export const BIPOLAR = PARAMS.filter(p => p.tx && p.scale.type === 'offset');

/** Finds the largest run of different CCs that arrived close together (a panel dump). */
export class BurstTracker {
  constructor(gapMs = 250) { this.gapMs = gapMs; this.current = new Set(); this.last = -Infinity; this.best = 0; }
  note(number, now) {
    if (now - this.last > this.gapMs) this.current = new Set();
    this.last = now;
    this.current.add(number);
    if (this.current.size > this.best) this.best = this.current.size;
    return this.best;
  }
}

/**
 * ctx: { kind, ports, connected, channels, obs, heardChannels, programs, burst, answers }
 * Returns the checklist rows: { id, title, how, result, state: 'todo' | 'done' | 'no', ask }.
 */
export function buildChecks(ctx) {
  const { obs, answers = {} } = ctx;
  const rows = [];
  const heard = Object.keys(obs.byCc).length;

  const portCount = (ctx.ports?.sources?.length ?? 0) + (ctx.ports?.destinations?.length ?? 0);
  rows.push({
    id: 'ports', title: 'The synth shows up as a MIDI device',
    how: 'Connect the USB-C cable. On a computer the n/vision needs Roland\'s driver; iOS cannot install drivers, so it only appears if the unit is class compliant. If it does not appear, use the MIDI sockets with an interface or a Bluetooth MIDI adaptor.',
    result: ctx.kind === 'demo' ? 'Running without hardware (simulated synth).'
      : ctx.connected ? `Connected: in “${ctx.connected.in}”, out “${ctx.connected.out}”.`
      : portCount ? `Ports found: ${[...(ctx.ports.sources ?? []), ...(ctx.ports.destinations ?? [])].map(p => p.name).filter((n, i, a) => a.indexOf(n) === i).join(', ')}. Not connected yet.`
      : 'No MIDI ports found.',
    state: ctx.kind !== 'demo' && ctx.connected ? 'done' : 'todo',
  });

  const chans = [...(ctx.heardChannels ?? [])].sort((a, b) => a - b);
  rows.push({
    id: 'hears', title: 'The panel transmits',
    how: 'Select LOWER on the synth and move FREQ, then select UPPER and move it again.',
    result: heard ? `Heard ${heard} different controls, on channel${chans.length > 1 ? 's' : ''} ${chans.join(' and ')}.` : 'Nothing heard yet.',
    state: heard ? 'done' : 'todo',
  });

  const learned = SWITCHES.filter(p => obs.learned(p));
  rows.push({
    id: 'switches', title: 'Switch positions',
    how: `Step each of these through every position: ${SWITCHES.map(p => p.name).join(', ')}. When a control has sent as many different values as it has positions, the app uses those values.`,
    result: `${learned.length} of ${SWITCHES.length} learned` + (learned.length ? `: ${learned.map(p => p.name).join(', ')}.` : '.'),
    state: learned.length === SWITCHES.length ? 'done' : 'todo',
  });

  const heardRange = BIPOLAR.filter(p => obs.range(p.cc));
  const swept = heardRange.filter(p => { const [lo, hi] = obs.range(p.cc); return hi - lo >= 100; });
  rows.push({
    id: 'bipolar', title: 'Depth controls with a centre',
    how: `Turn each fully down, then fully up: ${BIPOLAR.map(p => p.name).join(', ')}. For POSITION LFO and POSITION ENV do it once with the switch each way.`,
    result: heardRange.length ? `${swept.length} of ${BIPOLAR.length} swept end to end. Heard: ` + heardRange.map(p => `${p.name} ${obs.range(p.cc).join('–')}`).join(', ') + '.' : 'Nothing heard yet.',
    state: swept.length === BIPOLAR.length ? 'done' : 'todo',
  });

  rows.push({
    id: 'manual', title: 'MANUAL sends the whole panel',
    how: 'Press MANUAL on the synth. If the panel is transmitted, one press captures the sound into the app.',
    result: ctx.burst >= 20 ? `Yes: ${ctx.burst} controls arrived together.` : ctx.burst > 1 ? `Largest group heard so far: ${ctx.burst} controls.` : 'No group of controls heard yet.',
    state: ctx.burst >= 20 ? 'done' : 'todo',
  });

  const programs = ctx.programs ?? [];
  rows.push({
    id: 'patchOut', title: 'Changing patch on the synth transmits',
    how: 'Pick another patch on the synth and watch the log.',
    result: programs.length ? `Heard: ${programs.slice(-3).join('; ')}.` : 'No Bank Select or Program Change heard yet.',
    state: programs.length ? 'done' : 'todo',
  });

  rows.push({
    id: 'responds', title: 'The synth follows the app',
    how: 'Hold a note and press “Sweep FREQ”. The filter should open and close.',
    result: answers.responds === 'yes' ? 'Yes.' : answers.responds === 'no' ? 'No: check the part channels above.' : 'Not answered.',
    state: answers.responds === 'yes' ? 'done' : answers.responds === 'no' ? 'no' : 'todo',
    ask: { action: 'sweep', label: 'Sweep FREQ', key: 'responds' },
  });

  rows.push({
    id: 'patchIn', title: 'The app can select a patch',
    how: 'The Sound list gives Bank Select 71 / 3 and a program number, but the MIDI chart for a part does not list Program Change. Press “Select A12” and look at the display.',
    result: answers.patchIn === 'yes' ? 'Yes: the display changed.' : answers.patchIn === 'no' ? 'No: the patch did not change.' : 'Not answered.',
    state: answers.patchIn === 'yes' ? 'done' : answers.patchIn === 'no' ? 'no' : 'todo',
    ask: { action: 'selectA12', label: 'Select A12', key: 'patchIn' },
  });
  return rows;
}

/** The report to copy back: every fact the checks gathered, as plain text. */
export function buildReport(ctx) {
  const { obs } = ctx;
  const lines = [];
  lines.push(`VISION FORGE ${ctx.version} hardware report`);
  lines.push(`Made: ${ctx.now ?? new Date().toISOString()}`);
  lines.push(`Transport: ${ctx.kind}`);
  lines.push(`Ports in: ${(ctx.ports?.sources ?? []).map(p => p.name).join(' | ') || 'none'}`);
  lines.push(`Ports out: ${(ctx.ports?.destinations ?? []).map(p => p.name).join(' | ') || 'none'}`);
  lines.push(`Connected: ${ctx.connected ? `${ctx.connected.in} / ${ctx.connected.out}` : 'no'}`);
  lines.push(`App channels: lower ${ctx.channels.lower}, upper ${ctx.channels.upper}`);
  lines.push('');
  lines.push('Checks');
  for (const row of buildChecks(ctx)) lines.push(`- ${row.title}: ${row.result}`);
  lines.push('');
  lines.push('Heard per control (cc, name, manual range, count, channel, values in the order first heard)');
  for (const p of PARAMS) {
    const o = obs.get(p.cc);
    if (!o) { if (p.tx) lines.push(`${String(p.cc).padStart(3)} ${p.name}: not heard`); continue; }
    const values = o.seen.length > 24 ? `${o.seen.length} values, ${Math.min(...o.seen)}–${Math.max(...o.seen)}` : o.seen.join(' ');
    const learned = obs.learned(p);
    lines.push(`${String(p.cc).padStart(3)} ${p.name} [${p.manual}] x${o.count} ch${o.channel}: ${values}${learned ? `  => learned ${p.scale.options.map((n, i) => `${n}=${learned[i]}`).join(', ')}` : ''}`);
  }
  const unknown = Object.keys(obs.byCc).map(Number).filter(n => !PARAMS.some(p => p.cc === n)).sort((a, b) => a - b);
  if (unknown.length) {
    lines.push('');
    lines.push('Controls heard that are not in the manual\'s chart');
    for (const n of unknown) { const o = obs.get(n); lines.push(`${String(n).padStart(3)} x${o.count} ch${o.channel}: ${o.seen.slice(0, 24).join(' ')}`); }
  }
  if (ctx.programs?.length) { lines.push(''); lines.push('Patch changes heard'); for (const p of ctx.programs.slice(-12)) lines.push(`- ${p}`); }
  if (ctx.log?.length) { lines.push(''); lines.push('Last messages'); for (const l of ctx.log.slice(-40)) lines.push(l); }
  return lines.join('\n');
}

export { describe };
