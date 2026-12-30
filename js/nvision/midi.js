// MIDI messages the app builds and reads. Channels are 1-16 everywhere outside this file.

export const cc = (channel, number, value) => [0xB0 | (channel - 1), number & 0x7F, value & 0x7F];
export const programChange = (channel, program) => [0xC0 | (channel - 1), program & 0x7F];
export const noteOn = (channel, note, velocity = 100) => [0x90 | (channel - 1), note & 0x7F, velocity & 0x7F];
export const noteOff = (channel, note) => [0x90 | (channel - 1), note & 0x7F, 0];

/**
 * Bank Select + Program Change for a patch slot, as the manual's Sound list gives it:
 * MSB 71, LSB 3, program 1-96 for A11-B86. `program` is 1-based here, as printed.
 */
export function patchSelect(channel, msb, lsb, program) {
  return [cc(channel, 0, msb), cc(channel, 32, lsb), programChange(channel, program - 1)];
}

/** "A11" ... "E86" -> 1..240, counting group, then bank (1-8), then number (1-6). */
export function slotNumber(slot) {
  const m = /^([A-E])([1-8])([1-6])$/.exec(slot);
  if (!m) return null;
  return 'ABCDE'.indexOf(m[1]) * 48 + (Number(m[2]) - 1) * 6 + Number(m[3]);
}

export function slotName(number) {
  if (!(number >= 1 && number <= 240)) return null;
  const n = number - 1;
  return 'ABCDE'[Math.floor(n / 48)] + (Math.floor((n % 48) / 6) + 1) + ((n % 6) + 1);
}

/** Reads one complete channel message into something the app can use. Other messages give null. */
export function parse(bytes) {
  if (!bytes || bytes.length < 2) return null;
  const status = bytes[0];
  if (status < 0x80 || status >= 0xF0) return null;
  const channel = (status & 0x0F) + 1;
  const d1 = bytes[1] & 0x7F;
  const d2 = (bytes[2] ?? 0) & 0x7F;
  switch (status & 0xF0) {
    case 0x80: return { type: 'noteOff', channel, note: d1 };
    case 0x90: return d2 === 0 ? { type: 'noteOff', channel, note: d1 } : { type: 'noteOn', channel, note: d1, velocity: d2 };
    case 0xA0: return { type: 'polyPressure', channel, note: d1, value: d2 };
    case 0xB0: return { type: 'cc', channel, number: d1, value: d2 };
    case 0xC0: return { type: 'program', channel, program: d1 + 1 };
    case 0xD0: return { type: 'pressure', channel, value: d1 };
    case 0xE0: return { type: 'bend', channel, value: ((d2 << 7) | d1) - 8192 };
  }
  return null;
}

/**
 * Splits a raw MIDI byte stream into complete channel messages, honouring running status and
 * skipping real-time bytes and SysEx. Used for transports that hand over raw bytes (Web MIDI
 * already splits them; the simulator and tests use this).
 */
export class StreamParser {
  constructor() { this.status = 0; this.data = []; this.inSysex = false; }

  feed(bytes) {
    const out = [];
    for (const b of bytes) {
      if (b >= 0xF8) continue;                         // clock, start, stop, active sensing
      if (b === 0xF0) { this.inSysex = true; this.status = 0; continue; }
      if (b === 0xF7) { this.inSysex = false; continue; }
      if (b >= 0xF1) { this.inSysex = false; this.status = 0; continue; }
      if (b & 0x80) { this.inSysex = false; this.status = b; this.data = []; continue; }
      if (this.inSysex || !this.status) continue;
      this.data.push(b);
      const need = (this.status & 0xF0) === 0xC0 || (this.status & 0xF0) === 0xD0 ? 1 : 2;
      if (this.data.length === need) {
        out.push([this.status, ...this.data]);
        this.data = [];                                 // running status: keep the status byte
      }
    }
    return out;
  }
}

export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
