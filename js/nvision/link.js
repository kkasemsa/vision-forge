// Sends edits to the synth without flooding it. Dragging a fader produces far more values than a
// 31.25 kbaud DIN cable carries, so only the newest value per control waits in the queue.
import { cc } from './midi.js';

export class Link {
  /** transport: { send(messages, intervalMs) }.  onError: called with an Error when a send fails. */
  constructor(transport, { flushMs = 12, onSent, onError, setTimer = (fn, ms) => setTimeout(fn, ms) } = {}) {
    this.transport = transport;
    this.flushMs = flushMs;
    this.onSent = onSent;
    this.onError = onError;
    this.setTimer = setTimer;
    this.pending = new Map();           // "channel:cc" -> message
    this.timer = null;
    this.busy = Promise.resolve();
  }

  /** Queues a CC. A later value for the same control replaces an earlier one still waiting. */
  control(channel, number, value) {
    this.pending.set(`${channel}:${number}`, cc(channel, number, value));
    if (!this.timer) this.timer = this.setTimer(() => this.flush(), this.flushMs);
  }

  flush() {
    this.timer = null;
    if (!this.pending.size) return this.busy;
    const messages = [...this.pending.values()];
    this.pending.clear();
    return this.sendNow(messages, 0);
  }

  /** Sends messages in order, after anything already on its way, with a pause after each one. */
  sendNow(messages, intervalMs = 3) {
    if (!messages.length) return this.busy;
    this.busy = this.busy.then(() => this.transport.send(messages, intervalMs)).then(
      () => { this.onSent?.(messages); },
      err => { this.onError?.(err); },
    );
    return this.busy;
  }
}
