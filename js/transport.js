// Picks how the app talks to the synth.
//   inside the iOS app      the NvisionMidi native plugin (CoreMIDI: USB, DIN interface, Bluetooth)
//   desktop Chrome or Edge  Web MIDI, so the hardware checks can be run from a Mac or PC
//   anywhere else           a simulated synth, so the screens can be tried without hardware
import { SimSynth } from './nvision/sim.js';

const cap = globalThis.window?.Capacitor;
export const isNative = !!cap?.isNativePlatform?.();

// A native call that never answers must not freeze the screen: fail it with a clear message.
function guard(promise, label, ms = 5000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label}: no answer from the MIDI plugin after ${ms / 1000} s`)), ms)),
  ]);
}

class Base {
  constructor() { this.handlers = new Set(); }
  onMessage(handler) { this.handlers.add(handler); return () => this.handlers.delete(handler); }
  deliver(bytes) { this.handlers.forEach(h => h(bytes)); }
  async openBluetooth() { throw new Error('Bluetooth MIDI pairing is only in the iOS app.'); }
}

class NativeTransport extends Base {
  constructor(plugin) { super(); this.plugin = plugin; this.kind = 'native'; }

  async init(onSetupChanged) {
    await guard(this.plugin.addListener('midi', ev => { for (const m of ev.messages) this.deliver(m); }), 'listen');
    await guard(this.plugin.addListener('setupChanged', () => onSetupChanged?.()), 'listen');
  }
  async listPorts() {
    const { sources, destinations } = await guard(this.plugin.listEndpoints(), 'list ports');
    return { sources, destinations };
  }
  connect(sourceId, destinationId) { return guard(this.plugin.connect({ sourceId, destinationId }), 'connect'); }
  disconnect() { return this.plugin.disconnect(); }
  send(messages, intervalMs = 0) {
    const wait = 5000 + messages.length * (intervalMs + 2);
    return guard(this.plugin.send({ messages, intervalMs }), 'send', wait);
  }
  openBluetooth() { return this.plugin.openBluetooth(); }
}

class WebMidiTransport extends Base {
  constructor(access) { super(); this.access = access; this.kind = 'webmidi'; this.input = null; this.output = null; }

  async init(onSetupChanged) { this.access.onstatechange = () => onSetupChanged?.(); }
  async listPorts() {
    const list = map => [...map.values()].filter(p => p.state !== 'disconnected').map(p => ({ id: p.id, name: p.name || 'MIDI port' }));
    return { sources: list(this.access.inputs), destinations: list(this.access.outputs) };
  }
  async connect(sourceId, destinationId) {
    await this.disconnect();
    this.input = this.access.inputs.get(sourceId) ?? null;
    this.output = this.access.outputs.get(destinationId) ?? null;
    if (!this.input || !this.output) throw new Error('That MIDI port is no longer available');
    this.input.onmidimessage = ev => { if (ev.data[0] < 0xF0) this.deliver(Array.from(ev.data)); };
  }
  async disconnect() { if (this.input) this.input.onmidimessage = null; this.input = this.output = null; }
  async send(messages, intervalMs = 0) {
    if (!this.output) throw new Error('No MIDI device is connected');
    let at = performance.now();
    for (const m of messages) { this.output.send(m, at); at += intervalMs; }
    if (intervalMs) await new Promise(r => setTimeout(r, messages.length * intervalMs));
  }
}

class DemoTransport extends Base {
  constructor() { super(); this.kind = 'demo'; this.sim = new SimSynth(); this.connected = false; this.sim.onTransmit(b => { if (this.connected) this.deliver(b); }); }
  async init() {}
  async listPorts() { const p = [{ id: 'sim', name: 'Simulated n/vision' }]; return { sources: p, destinations: p }; }
  async connect() { this.connected = true; }
  async disconnect() { this.connected = false; }
  async send(messages) {
    if (!this.connected) throw new Error('No MIDI device is connected');
    for (const m of messages) this.sim.receive(m);
  }
}

export async function createTransport(onSetupChanged) {
  let transport;
  if (isNative) {
    const { registerPlugin } = await import('./vendor/capacitor-core.js');
    transport = new NativeTransport(registerPlugin('NvisionMidi'));
  } else if (!globalThis.VISION_FORGE_DEMO && globalThis.navigator?.requestMIDIAccess && !new URLSearchParams(globalThis.location?.search ?? '').has('demo')) {
    try { transport = new WebMidiTransport(await navigator.requestMIDIAccess({ sysex: false })); } catch { /* refused: fall back to the demo */ }
  }
  transport ??= new DemoTransport();
  await transport.init(onSetupChanged);
  return transport;
}
