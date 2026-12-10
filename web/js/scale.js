// Weighing scale support.
// One continuous basket: each product's weight = new stable reading - previous accepted reading.
// Scales are modular: SimulatedScale for testing, WebSerialScale for USB/serial scales in Chrome on a PC.
// Add a BluetoothScale later with the same onReading(cb) shape.

export const STABLE_MS = 700;        // reading must not change for this long to count as stable
export const NOISE_KG = 0.002;       // changes smaller than 2 g are treated as noise
export const MIN_ITEM_KG = 0.005;    // ignore items lighter than 5 g

export class BasketTracker {
  constructor() { this.accepted = 0; }
  // Weight waiting to be added for the next product
  pending(current) { return Math.round((current - this.accepted) * 1000) / 1000; }
  // Accept the pending weight for a product. Returns the item weight in kg.
  accept(current, stable) {
    if (!stable) throw new Error('Wait for the scale to settle');
    const d = this.pending(current);
    if (d < MIN_ITEM_KG) throw new Error(d < 0 ? 'Basket is lighter than before. Press "Reset basket" if you removed items.' : 'Put the item on the scale first');
    this.accepted = Math.round(current * 1000) / 1000;
    return d;
  }
  // Undo an accepted item (e.g. a bill line was deleted while it is still in the basket)
  release(kg) { this.accepted = Math.max(0, Math.round((this.accepted - kg) * 1000) / 1000); }
  reset(current = 0) { this.accepted = Math.round(current * 1000) / 1000; }
}

// Decides stability from a stream of readings
export class StabilityDetector {
  constructor(ms = STABLE_MS) { this.ms = ms; this.last = null; this.since = 0; }
  push(weight, now = Date.now()) {
    if (this.last === null || Math.abs(weight - this.last) > NOISE_KG) { this.last = weight; this.since = now; }
    return now - this.since >= this.ms;
  }
}

class BaseScale {
  constructor() { this.listeners = new Set(); this.weight = 0; this.stable = false; this.det = new StabilityDetector(); }
  onReading(cb) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  emit(weight, forcedStable) {
    this.weight = Math.max(0, Math.round(weight * 1000) / 1000);
    this.stable = forcedStable ?? this.det.push(this.weight);
    for (const cb of this.listeners) cb({ weight: this.weight, stable: this.stable });
  }
}

export class SimulatedScale extends BaseScale {
  constructor() { super(); this.name = 'Simulated scale'; this.timer = null; }
  async connect() { this.timer = setInterval(() => this.emit(this.weight), 200); this.emit(0); }
  set(kg) { this.emit(kg); }
  add(kg) { this.emit(this.weight + kg); }
  disconnect() { clearInterval(this.timer); }
}

// Parses common scale outputs such as "ST,GS,+  1.250kg", "  1.250 kg", "W:1250g"
export function parseScaleLine(line) {
  const m = String(line).match(/([-+]?\s*\d+(?:\.\d+)?)\s*(kg|g)?/i);
  if (!m) return null;
  let v = parseFloat(m[1].replace(/\s/g, ''));
  if (Number.isNaN(v)) return null;
  if ((m[2] || '').toLowerCase() === 'g') v = v / 1000;
  const flag = /\bST\b/i.test(line) ? true : /\bUS\b/i.test(line) ? false : undefined;
  return { weight: v, stable: flag };
}

export class WebSerialScale extends BaseScale {
  constructor(baudRate = 9600) { super(); this.name = 'USB scale'; this.baudRate = baudRate; }
  static supported() { return 'serial' in navigator; }
  async connect() {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    this.reading = true;
    const decoder = new TextDecoderStream();
    this.port.readable.pipeTo(decoder.writable).catch(() => {});
    this.reader = decoder.readable.getReader();
    let buf = '';
    (async () => {
      while (this.reading) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split(/\r?\n|\r/);
        buf = lines.pop();
        for (const l of lines) {
          const r = parseScaleLine(l);
          if (r) this.emit(r.weight, r.stable === undefined ? undefined : r.stable && this.det.push(r.weight));
        }
      }
    })();
  }
  async disconnect() { this.reading = false; try { await this.reader?.cancel(); await this.port?.close(); } catch {} }
}
