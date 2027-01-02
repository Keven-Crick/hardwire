// What parts connect to: the pins of the chip with their wires, and the buses. avr.js, pico.js and esp32.js add the chip itself.
//
// The far end of a wire is the name of a pin, 'VCC', 'GND', a wire between other parts such as '@reset', or nothing.
import { Buses } from './buses.js';

const VCC = { line: true, out: true };
const GND = { line: false, out: false };
const OPEN = { line: null, out: null };

// Why a program stops that switches on the radio of its board. It would wait for it forever.
export const noRadio = (name, does = 'Wi-Fi or Bluetooth') =>
  `This program uses ${does}. For that, the virtual ${name} has no radio, so it stops here. To test the rest, leave that out. To test the radio, take a real board.`;

export class Board extends Buses {
  serialOut = [];
  traffic = { i2c: 0, spi: 0, uart: 0, i2s: 0 };
  sampled = new Set(); // pins read as analog inputs
  fault = null; // why the program can't go on
  circuit = null; // what is around the chip, see LiveCircuit in analog-mna.js

  // Each pin gets `chip`, whatever the subclass needs to find it.
  setPins(bench, chipPin) {
    this.bench = bench;
    this.pins = bench.pins.map((name, i) => ({ name, chip: chipPin(i), wire: null, pull: null, line: null, out: null, lead: null, meter: new Meter(), edges: [], drives: [] }));
    this.pin = Object.fromEntries(this.pins.map((pin) => [pin.name, pin]));
  }

  // Works out a pin after anything about it changed. The chip's own output wins, then the wire, then its circuit, then a resistor.
  settle(pin) {
    const at = this.nanos;
    const out = this.output(pin); // true, false, or null while the chip only listens
    pin.lead?.drive(out ?? (this.pullUp(pin) ? 'up' : this.pullDown(pin) ? 'down' : null));
    const line = out ?? pin.wire ?? pin.lead?.level ?? pin.pull ?? this.pullUp(pin);
    if (out !== pin.out) {
      pin.out = out;
      pin.meter.set(out === true, at);
      for (const fn of pin.drives) fn(at);
    }
    if (line !== pin.line) {
      pin.line = line;
      this.input(pin, line);
      for (const fn of pin.edges) fn(line, at);
    }
  }

  // Only a circuit asks for this one: without it, a pin that nothing holds is low anyway.
  pullDown() {
    return false;
  }

  // The chip measures the voltage on a pin right now.
  sample(name) {
    this.sampled.add(name);
    this.pin[name].lead?.island.refresh();
  }

  // For an engine whose pins only move when somebody looks: brings them up to this moment.
  catchUp() {}

  // ---- For parts -----------------------------------------------------------------------------

  // Returns the pin object, creating an internal '@...' wire on demand so part attachment order never matters.
  wire(end) {
    return end?.startsWith('@') ? (this.pin[end] ??= { name: end, line: null, out: null, edges: [], drives: [] }) : this.pin[end];
  }

  // Calls fn(level, ns) each time the level at the end of this wire changes.
  watch(end, fn) {
    this.wire(end)?.edges.push(fn);
  }

  // Calls fn(ns) each time the chip starts or stops driving this pin, or drives it the other way.
  watchDrive(end, fn) {
    this.wire(end)?.drives.push(fn);
  }

  // The end of a wire as an object: its line is the level there now, its out what drives it. Worth keeping for a part that
  // looks at it for every byte.
  end(name) {
    return name === 'VCC' ? VCC : name === 'GND' ? GND : (this.pin[name] ?? OPEN);
  }

  level(end) {
    return this.end(end).line;
  }

  // Like level, but null if nothing strong holds it: a pull-up can't light an LED.
  strong(end) {
    return this.end(end).out;
  }

  // Measures how much of the time current can flow from one end to the other: what lights an LED or a backlight.
  current(plus, minus) {
    const meter = new Meter();
    const check = (at) => meter.set(this.strong(plus) === true && this.strong(minus) === false, at);
    check(this.nanos);
    this.watchDrive(plus, check);
    this.watchDrive(minus, check);
    return meter;
  }

  // Connects a pin to the supply (true) or to ground (false), or lets go (null). At a wire that no pin of the chip is on, it does nothing.
  drive(end, level) {
    const pin = this.pin[end];
    if (!pin?.meter) return;
    pin.wire = level;
    this.settle(pin);
  }

  pull(end, level) {
    const pin = this.pin[end];
    if (!pin?.meter) return;
    pin.pull = level;
    this.settle(pin);
  }

  // Sets a wire that no pin of the chip is on. more: { share } says how much of its full brightness a lamp on it gets, { volts } what is on it exactly. at: when, if that is over already.
  feed(name, level, more, at = this.nanos) {
    if (!name?.startsWith('@')) return;
    const wire = this.wire(name);
    if (more) Object.assign(wire, more);
    const isSame = wire.line === level && wire.out === level;
    const volts = wire.volts ?? 0;
    if (isSame && Math.abs(volts - (wire.told ?? 0)) < 0.05) return; // what takes its power from there has to hear of that, too
    wire.line = wire.out = level;
    wire.told = volts;
    for (const fn of wire.drives) fn(at);
    if (!isSame) for (const fn of wire.edges) fn(level, at);
  }

  // What an output of a part gives: to a pin of the chip, or to another part
  give(end, level) {
    this.feed(end, level);
    this.drive(end, level);
  }

  setVolts(end, volts) {
    if (end?.startsWith('@')) this.feed(end, volts > this.bench.volts / 2, { volts });
    if (!this.pin[end]?.meter) return;
    this.analog(end, volts);
    this.drive(end, volts > this.bench.volts / 2);
  }
}

const FLICKER = 25e6; // ns. What goes on and off faster than that looks steady
const short = (value) => +value.toPrecision(3);
const time = (ns) => (ns < 1e6 ? `${short(ns / 1e3)} µs` : ns < 1e9 ? `${short(ns / 1e6)} ms` : `${short(ns / 1e9)} s`);

// Measures how much of the time something was on. That is how bright an LED on a PWM pin looks.
export class Meter {
  on = false;
  since = 0;
  sum = 0;
  from = 0;
  share = 0; // the last one
  changes = new Float64Array(8); // when it went on or off, a ring
  count = 0;

  set(on, at) {
    if (on === this.on) return;
    if (this.on) this.sum += at - this.since;
    this.on = on;
    this.since = at;
    this.changes[this.count++ & 7] = at;
  }

  // How long the last four stretches were, the newest first. That one was the opposite of now. None if it stays as it is.
  past(at) {
    const past = [];
    for (let i = this.count - 1; i > Math.max(0, this.count - 5); i--) past.push(this.changes[i & 7] - this.changes[(i - 1) & 7]);
    return past.length < 2 || at - this.changes[(this.count - 1) & 7] > 1.5 * Math.max(...past) ? [] : past;
  }

  // How long a period is if they follow a steady beat, or 0.
  period(at) {
    const [a, b, c = a, d = b] = this.past(at);
    return Math.abs(a - c) + Math.abs(b - d) < 0.1 * (a + b) ? a + b : 0;
  }

  // The same, but only of what goes on and off too fast to see it, such as PWM.
  beat(at) {
    const period = this.period(at);
    return period < FLICKER ? period : 0;
  }

  // When it last went on. There a period begins.
  get begun() {
    return this.changes[(this.count - (this.on ? 1 : 2)) & 7];
  }

  // Whoever looks once can't see that something blinks, so this says it: "1 Hz, 50% high", or the last four stretches if they follow no
  // steady beat. Undefined if it stays as it is.
  rhythm(at) {
    const [past, period] = [this.past(at), this.period(at)];
    if (period) return `${short(1e9 / period)} Hz, ${short((100 * past[+this.on]) / period)}% high`;
    return past.map((ns, i) => `${this.on === (i % 2 === 1) ? 'high' : 'low'} ${time(ns)}`).reverse().join(', ') || undefined;
  }

  // The share since the last call, 0 to 1. Of PWM it counts whole periods, and the one that isn't over belongs to the next call. With a piece of a period in it, the
  // share would depend on when somebody looks.
  take(at) {
    if (this.on) this.sum += at - this.since;
    this.since = at;
    const end = this.beat(at) ? this.begun : at;
    if (end > this.from) {
      const rest = end < at ? (this.on ? at : this.changes[(this.count - 1) & 7]) - end : 0;
      this.share = Math.min(1, (this.sum - rest) / (end - this.from));
      [this.from, this.sum] = [end, rest];
    } else if (end === at) this.share = +this.on;
    return this.share;
  }
}
