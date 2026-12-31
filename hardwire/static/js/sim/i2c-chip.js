import { ROLE } from './bench.js';

// A chip on I2C that is a row of registers. The program writes the number of one, and then writes or reads from there on.
// A subclass says what is special about some of them, in get() and put().
export class I2cChip {
  values = new Uint8Array(256);
  at = 0;
  head = false; // the next byte is the number of a register

  start(isRead) {
    if (!isRead) this.head = true;
  }

  write(byte) {
    if (this.head) this.at = byte;
    else this.put(this.at++, byte);
    this.head = false;
  }

  read() {
    return this.get(this.at++) & 0xff;
  }

  get(register) {
    return this.values[register];
  }

  put(register, byte) {
    this.values[register] = byte;
  }
}

// Sanitizes optional interactive slider descriptors declared by a project-local I2C module.
export function cleanInputs(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [key, cfg] of Object.entries(raw)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const min = Number(cfg.min ?? 0);
    const max = Number(cfg.max ?? 100);
    const step = Number(cfg.step ?? 1);
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min || !Number.isFinite(step) || step <= 0) continue;
    const startRaw = Number(cfg.start ?? min);
    const start = Number.isFinite(startRaw) ? Math.min(max, Math.max(min, startRaw)) : min;
    const labels = Array.isArray(cfg.labels) ? cfg.labels.slice(0, 16).map((label) => String(label).slice(0, 32)) : undefined;
    out[key] = { name: String(cfg.name ?? key), min, max, step, start, unit: String(cfg.unit ?? ''), ...(labels?.length ? { labels } : {}) };
  }
  return out;
}

// A project-local custom I2C device loaded from an ES module in the active project folder.
// Supports arbitrary multi-byte write transactions (flushed at STOP or repeated START) and stateful reads
// returning either a full byte array / Uint8Array for the transaction or one byte per clock.
export class CustomI2c {
  constructor(spec, mod) {
    this.spec = spec;
    this.itsAddress = Number(spec.address);
    this.unpulled = spec.i2c?.unpulled ?? []; // wires that only the chip of the board can pull up, see plan.js
    this.isOn = true;
    this.mod = mod;
    this.values = {};
    this.inputs = {};
    this.writing = false;
    this.tx = [];
    this.rx = null;
    this.rxPos = 0;
    this.reply = null;
  }

  // It answers while it has power and both wires get high. One that is low under the I2C unit of the chip has no pull-up, not even the weak
  // one in the chip. A program that moves the wires by hand needs no such look: without a pull-up, they never say that something starts.
  get address() {
    const { board, unpulled } = this;
    const isDown = (end) => !board.level(end) && board.role(board.pin[end]) === ROLE.i2c;
    return this.isOn && !unpulled.some(isDown) ? this.itsAddress : null;
  }

  attach(board, pins) {
    this.board = board;
    this.pins = pins;
    const { SDA, SCL } = this.spec.i2c ?? pins;
    for (const end of [SDA, SCL]) if (end && !this.unpulled.includes(end)) board.pull(end, true);
    const factory = typeof this.mod === 'function' ? this.mod : this.mod?.default ?? this.mod?.create ?? this.mod;
    const staticInputs = cleanInputs(this.mod?.inputs);
    for (const [k, cfg] of Object.entries(staticInputs)) this.values[k] = cfg.start;
    const ctx = {
      id: this.spec.id,
      address: this.itsAddress,
      values: this.values,
      now: () => board.nanos,
      later: (ms, fn) => board.later(ms * 1e6, fn),
      drive: (pin, level) => pins[pin] && board.drive(pins[pin], level),
      setVolts: (pin, volts) => pins[pin] && board.setVolts(pins[pin], volts),
    };
    this.device = typeof factory === 'function' ? factory(ctx) : factory;
    if (!this.device || (typeof this.device.write !== 'function' && typeof this.device.read !== 'function')) {
      throw new Error(`${this.spec.sim ?? this.spec.id} must export a function returning { write, read }.`);
    }
    this.inputs = Object.keys(staticInputs).length ? staticInputs : cleanInputs(this.device.inputs);
    for (const [k, cfg] of Object.entries(this.inputs)) this.values[k] ??= cfg.start;
    if (SDA && SCL) board.i2c(SDA, SCL, this);
  }

  set(values) {
    if (!values || typeof values !== 'object') return;
    Object.assign(this.values, values);
    this.device?.set?.({ ...this.values });
  }

  power(isOn) {
    this.isOn = isOn;
    this.writing = false;
    this.tx.length = 0;
    this.rx = null;
    this.rxPos = 0;
    this.reply = null;
    this.device?.reset?.();
  }

  flushWrite() {
    if (!this.writing) return;
    this.writing = false;
    if (!this.tx.length) return;
    const bytes = Uint8Array.from(this.tx);
    this.tx.length = 0;
    const out = this.device.write?.(bytes);
    this.reply = out && typeof out.length === 'number' ? out : null;
  }

  start(isRead) {
    this.flushWrite();
    if (isRead) {
      this.rx = null;
      this.rxPos = 0;
    } else {
      this.writing = true;
      this.tx.length = 0;
    }
  }

  write(byte) {
    this.tx.push(byte & 0xff);
  }

  read() {
    if (this.rx === null) {
      if (typeof this.device.read === 'function') {
        const out = this.device.read(this.rxPos);
        if (typeof out === 'number') {
          this.rxPos++;
          return out & 0xff;
        }
        if (out && typeof out.length === 'number') this.rx = out;
      }
      if (this.rx === null && this.reply) this.rx = this.reply;
      if (this.rx === null) return 0xff;
    }
    const byte = this.rxPos < this.rx.length ? this.rx[this.rxPos] : 0xff;
    this.rxPos++;
    return byte & 0xff;
  }

  stop() {
    this.flushWrite();
    this.rx = null;
    this.rxPos = 0;
  }
}
