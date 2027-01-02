// Virtual parts. Each one sees only what the real part would: levels on wires and bytes on buses.
//
// Types, pins and settings are those of a wiring plan, see parts.json. attach(board, pins) connects a part; pins says where
// each of its pins goes. look(ns) returns what there is to see now, or undefined if nothing changed since the last time.
// set(value) moves an input: a button, a knob, the temperature of the room.
import { Meter } from './board.js';
import { twoWire } from './buses.js';
import { glyph } from './font.js';
import { Paper, PAPERS } from './epaper.js';
import { numbers } from './glass.js';
import { CustomI2c } from './i2c-chip.js';
import { I2cSwitches } from './i2c-switches.js';
import { CardputerKeyboard, Tca8418Keyboard } from './keyboard.js';
import { Oled, OLEDS } from './oled.js';
import { Panel, PANELS } from './panels.js';
import { Ads1115, Bme280, Bmp280, Hcsr04, Mpu6050, Sht40, Vl53l0x } from './sensors.js';
import { Amplifier, I2sMicrophone, PdmMicrophone } from './sound.js';

// ---- HD44780: character display, 16x2 or 20x4 ----------------------------------------------

// How dark a dot is depends on the volts between its supply and V0. With 1/16 duty and 1/5 bias a dot that is on feels 0.316 of them on average and one that is off 0.245: the roots of 0.1 and 0.06. In the
// datasheets of six modules the best are 4.2 to 5 V, mostly 4.5. That the one is 95 % dark there and the other 5 % is an estimate.
const FEELS = [Math.sqrt(0.1), Math.sqrt(0.06)];
const BEST = 4.5;
const darkness = (volts) => FEELS.map((share) => 1 / (1 + Math.exp(((BEST * (FEELS[0] + FEELS[1])) / 2 - share * volts) / 0.0545)));

// Wired directly (RS, E, D4-D7, perhaps D0-D3 and RW), or through the usual PCF8574 backpack on I2C.
class CharLcd {
  used = false;
  phase = 0;
  across = BEST; // the volts that its contrast comes from. A backpack has a knob of its own for that

  // full: the volts of its supply
  constructor({ size, address, full = 5 }) {
    this.full = full;
    [this.cols, this.rows] = numbers(size);
    this.itsAddress = Number(address);
    this.power(true);
  }

  // Without power it is dark and doesn't answer. When it is back, it knows nothing of what it was told before.
  power(isOn) {
    Object.assign(this, {
      isOn, address: isOn ? this.itsAddress : null, dirty: true,
      text: new Uint8Array(128).fill(0x20), custom: new Uint8Array(64), // and eight characters that the firmware can draw itself
      at: 0, inCustom: false, step: 1, shifts: false, on: false, cursor: false, blink: false, shift: 0, isFourBit: false, isSetUp: false,
      high: null, // the first half of a byte in 4-bit mode
      port: 0, light: false,
    });
  }

  attach(board, pins) {
    if (pins.SDA) {
      board.pull(pins.SDA, true);
      board.pull(pins.SCL, true);
      board.i2c(pins.SDA, pins.SCL, this);
      return;
    }
    // Its light is on with some volts from A to K. Behind a resistor and a transistor that can be much less than the supply has.
    const voltsAt = (end) => (end?.startsWith('@') ? board.wire(end).volts : { true: board.bench.volts, false: 0 }[board.strong(end)]);
    const check = (at = board.nanos) => this.backlight.set(voltsAt(pins.A) - voltsAt(pins.K) > 0.5, at);
    this.backlight = new Meter();
    for (const end of [pins.A, pins.K]) board.watchDrive(end, check);
    check();
    if ('V0' in pins) this.measure = this.contrast(board, pins.V0);
    // It reads its pins at the moment E falls.
    const data = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'];
    board.watch(pins.E, (level) => {
      if (level || !this.isOn || board.level(pins.RW)) return;
      this.used = true;
      this.latch(board.level(pins.RS), data.reduce((byte, name, bit) => byte | (board.level(pins[name]) << bit), 0));
    });
  }

  // Returns what tells the volts between its supply and V0, on average since the last time: with PWM there that is what counts. Resistors inside lead from V0 to the supply, so an open one has that, too. Where nobody calculates it, it is right.
  contrast(board, end) {
    const { full } = this;
    const volts = () => (!end || end === 'VCC' ? full : end.startsWith('@') ? (board.wire(end).volts ?? full - BEST) : ({ true: board.bench.volts, false: 0 }[board.strong(end)] ?? full));
    let [sum, from, since, now] = [0, board.nanos, board.nanos, volts()];
    const add = (at = board.nanos) => ([sum, since, now] = [sum + now * (at - since), at, volts()]);
    board.watchDrive(end, add);
    return (at) => {
      add(at);
      const mean = at > from ? sum / (at - from) : now;
      [sum, from] = [0, at];
      return full - mean;
    };
  }

  // The backpack puts each I2C byte on eight wires: D7-D4, backlight, E, RW, RS.
  start() {
    this.used = true;
  }
  write(byte) {
    if (this.port & 4 && !(byte & 4) && !(this.port & 2)) this.latch(this.port & 1, this.port & 0xf0);
    if (!!(byte & 8) !== this.light) this.dirty = true;
    this.light = !!(byte & 8);
    this.port = byte;
  }

  latch(isText, byte) {
    if (this.isFourBit) {
      if (this.high === null) {
        this.high = byte & 0xf0;
        return;
      }
      byte = this.high | (byte >> 4);
      this.high = null;
    }
    this.dirty = true;
    if (isText) this.store(byte);
    else this.command(byte);
  }

  store(byte) {
    if (this.inCustom) {
      this.custom[this.at & 63] = byte & 31;
      this.at = (this.at + this.step) & 63;
      return;
    }
    this.text[this.at] = byte;
    this.move(this.step);
    if (this.shifts) this.shift += this.step;
  }

  // Memory holds two lines of 40. The end of one leads to the start of the other.
  move(step) {
    this.at = (this.at + step) & 127;
    if (step > 0) this.at = this.at === 0x28 ? 0x40 : this.at === 0x68 ? 0 : this.at;
    else this.at = this.at === 0x3f ? 0x27 : this.at === 0x7f ? 0x67 : this.at;
  }

  command(byte) {
    if (byte & 0x80) [this.at, this.inCustom] = [byte & 127, false];
    else if (byte & 0x40) [this.at, this.inCustom] = [byte & 63, true];
    else if (byte & 0x20) {
      this.isFourBit = !(byte & 0x10);
      this.high = null;
      this.isSetUp ||= this.isFourBit || !!(byte & 0x08);
    } else if (byte & 0x10) {
      const step = byte & 4 ? 1 : -1;
      if (byte & 8) this.shift -= step;
      else this.move(step);
    } else if (byte & 0x08) [this.on, this.cursor, this.blink] = [!!(byte & 4), !!(byte & 2), !!(byte & 1)];
    else if (byte & 0x04) [this.step, this.shifts] = [byte & 2 ? 1 : -1, !!(byte & 1)];
    else if (byte & 0x03) {
      [this.at, this.shift, this.inCustom] = [0, 0, false];
      if (byte & 0x02) return; // home; the other one also clears
      this.text.fill(0x20);
      this.step = 1;
    }
  }

  // One byte per row of dots and character, the leftmost dot in bit 4.
  look(ns) {
    const phase = this.on && this.blink ? Math.floor(ns / 409.6e6) & 1 : 0;
    const light = this.isOn && (this.backlight ? this.backlight.take(ns) > 0.02 : this.light);
    const across = this.measure?.(ns) ?? this.across;
    if (!this.dirty && phase === this.phase && light === this.light && Math.abs(across - this.across) < 0.01) return undefined;
    Object.assign(this, { light, across });
    this.dirty = false;
    this.phase = phase;
    const { cols, rows } = this;
    const dots = new Uint8Array(cols * rows * 8);
    const text = Array(rows).fill('');
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cell = (row * cols + col) * 8;
        // Power without set-up shows a row of blocks, as on the real one.
        if (this.isOn && !this.isSetUp && row % 2 === 0) dots.fill(31, cell, cell + 8);
        if (!this.on) continue;
        // Rows 1 and 3 show the first line of memory, rows 2 and 4 the second.
        const along = (row >> 1) * cols + col + this.shift;
        const at = (row & 1 ? 0x40 : 0) + (((along % 40) + 40) % 40);
        const code = this.text[at];
        text[row] += code >= 0x20 && code < 0x7e ? String.fromCharCode(code) : code === 0xdf ? '°' : '\u25a1'; // a box for a drawn one
        dots.set(code < 16 ? this.custom.subarray((code & 7) * 8, (code & 7) * 8 + 8) : glyph(code), cell);
        if (this.inCustom || at !== this.at) continue;
        if (this.cursor) dots[cell + 7] = 31;
        if (phase) dots.fill(31, cell, cell + 8);
      }
    }
    const contrast = this.measure ? darkness(across) : [1, 0];
    const isHidden = this.isOn && contrast[0] < 0.25;
    const written = text.map((row) => row.trim()).filter(Boolean).join(' / ');
    const note = isHidden && `Nothing can be seen on it: V0 has ${(this.full - across).toFixed(1)} V and needs about ${Math.max(this.full - BEST, 0).toFixed(1)}${written && `. The program has written: ${written}`}`;
    return { dots, cols, rows, light: this.light, contrast, text: isHidden ? text.map(() => '') : text, ...(note && { note }) };
  }
}

// ---- 7-segment digits ----------------------------------------------------------------------

const SEGMENTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'DP'];

// Segments A to G in bits 0 to 6, and what people read.
const READS = {
  0x3f: '0', 0x06: '1', 0x5b: '2', 0x4f: '3', 0x66: '4', 0x6d: '5', 0x7d: '6', 0x07: '7', 0x7f: '8', 0x6f: '9', 0x67: '9', 0x27: '7', 0x7c: 'b',
  0x77: 'A', 0x39: 'C', 0x58: 'c', 0x5e: 'd', 0x79: 'E', 0x71: 'F', 0x76: 'H', 0x38: 'L', 0x54: 'n', 0x5c: 'o', 0x73: 'P', 0x50: 'r', 0x78: 't', 0x3e: 'U', 0x40: '-', 0x08: '_', 0x63: '°', 0x00: ' ',
};

// While a digit changes, some of the old one is still there. More than half of the brightest is only ever one of the two.
function readDigits(segments, colonAfter = -1) {
  let text = '';
  for (let digit = 0; digit < segments.length / 8; digit++) {
    const levels = segments.slice(digit * 8, digit * 8 + 8);
    const half = Math.max(0.04, Math.max(...levels) / 2);
    const bits = levels.reduce((sum, level, i) => sum | ((level > half) << i), 0);
    text += READS[bits & 127] ?? '?';
    if (bits & 128) text += digit === colonAfter ? ':' : colonAfter < 0 ? '.' : '';
  }
  return text;
}

// Wired segment by segment. Several digits share those wires and take turns, faster than an eye can follow.
class Digits {
  constructor({ type, common }) {
    this.commons = type === '7seg-1' ? ['COM'] : ['D1', 'D2', 'D3', 'D4'];
    this.lit = common === 'cathode'; // the level that lights a segment
    this.sums = new Float64Array(this.commons.length * 8);
    this.shown = new Float32Array(this.commons.length * 8);
    this.from = this.since = 0;
  }

  attach(board, pins) {
    const commons = this.commons.map((name) => pins[name]);
    this.read = () => {
      this.segments = SEGMENTS.map((name) => board.strong(pins[name]) === this.lit);
      this.active = commons.map((end) => board.strong(end) === !this.lit);
    };
    this.read();
    for (const end of new Set([...SEGMENTS.map((name) => pins[name]), ...commons])) {
      board.watchDrive(end, (at) => {
        this.tally(at);
        this.read();
      });
    }
  }

  tally(at) {
    this.active.forEach((active, digit) => active && this.segments.forEach((on, i) => on && (this.sums[digit * 8 + i] += at - this.since)));
    this.since = at;
  }

  // Brightness of each segment, averaged over about 30 ms as an eye does.
  look(at) {
    this.tally(at);
    const span = at - this.from;
    if (span <= 0) return undefined;
    const keep = Math.exp(-span / 30e6);
    this.shown.forEach((shown, i) => (this.shown[i] = shown * keep + Math.min(1, (this.sums[i] / span) * this.commons.length) * (1 - keep)));
    this.sums.fill(0);
    this.from = at;
    return { segments: this.shown.slice(), text: readDigits(this.shown) };
  }
}

// TM1637: four digits and a colon behind two wires.
class Tm1637 {
  used = false;
  ram = new Uint8Array(6);

  constructor() {
    this.power(true);
  }

  // Without power it is dark, and it forgets everything.
  power(isOn) {
    this.ram.fill(0);
    Object.assign(this, { isOn, dirty: true, on: false, bright: 0, at: 0, steps: true, first: true });
  }

  attach(board, { CLK, DIO }) {
    board.pull(CLK, true);
    board.pull(DIO, true);
    twoWire(board, CLK, DIO, { lowFirst: true, start: () => (this.first = true), byte: (value) => this.take(value) });
  }

  take(byte) {
    if (!this.isOn) return false;
    this.used = this.dirty = true;
    if (!this.first) {
      if (this.at < 6) this.ram[this.at] = byte;
      if (this.steps) this.at++;
    } else if (byte >> 6 === 1) this.steps = !(byte & 4);
    else if (byte >> 6 === 3) this.at = byte & 7;
    else if (byte >> 6 === 2) [this.on, this.bright] = [!!(byte & 8), byte & 7];
    this.first = false; // after an address, data follows
    return true;
  }

  look() {
    if (!this.dirty) return undefined;
    this.dirty = false;
    const level = this.on ? [1, 2, 4, 10, 11, 12, 13, 14][this.bright] / 14 : 0;
    const segments = Float32Array.from({ length: 32 }, (_, i) => ((this.ram[i >> 3] >> (i & 7)) & 1) * level);
    return { segments, text: readDigits(segments, 1) };
  }
}

// ---- Lamps, relay, buzzer ------------------------------------------------------------------

// WS2812 (NeoPixel) chain. A bit is the width of a high pulse: about 0.4 us for 0, 0.8 us for 1.
// The wire held low for 50 us shows the data. `skip` pixels are in front of these and take their share first.
class Ws2812 {
  isOn = true;
  dirty = true;
  rose = null;
  fell = 0;
  bits = 0;

  constructor({ count, size, skip = 0, order = 'grb' }) {
    this.order = order; // of the colours on the wire. Some take red first
    this.count = count ?? numbers(size).reduce((w, h) => w * h);
    this.skip = skip;
    this.shift = new Uint8Array(this.count * 3);
    this.grb = new Uint8Array(this.count * 3);
  }

  // PWR: a pin that gives it power while it is high, on some boards.
  attach(board, { DIN, PWR }) {
    board.watch(DIN, (level, at) => this.isOn && this.edge(level, at));
    if (PWR) fedBy(board, this, PWR);
  }

  // Without power it is dark, and it forgets what it was to show.
  power(isOn) {
    this.isOn = isOn;
    if (isOn) return;
    this.grb.fill(0);
    this.bits = 0;
    this.dirty = true;
  }

  edge(high, at) {
    if (high) {
      if (at - this.fell > 50_000) this.latch();
      this.rose = at;
      return;
    }
    if (this.rose === null) return;
    this.fell = at;
    const byte = (this.bits >> 3) - this.skip * 3;
    if (byte >= 0 && byte < this.shift.length) this.shift[byte] = (this.shift[byte] << 1) | (at - this.rose > 550 ? 1 : 0);
    this.bits++;
  }

  latch() {
    const whole = Math.min(Math.floor(this.bits / 24) - this.skip, this.count) * 3;
    this.bits = 0;
    if (whole <= 0) return;
    this.grb.set(this.shift.subarray(0, whole));
    this.dirty = true;
  }

  look(at) {
    if (this.bits && at - this.fell > 50_000) this.latch();
    if (!this.dirty) return undefined;
    this.dirty = false;
    const { grb } = this;
    if (this.order === 'rgb') return { colors: grb.slice() };
    return { colors: grb.map((_, i) => grb[i % 3 === 0 ? i + 1 : i % 3 === 1 ? i - 1 : i]) };
  }
}

// One LED, or three in one case: R, G and B with a common pin.
class Led {
  constructor({ common }) {
    this.common = common;
  }

  attach(board, { A, C, R, G, B, COM }) {
    const lamps = this.common ? [R, G, B].map((end) => (this.common === 'cathode' ? [end, COM] : [COM, end])) : [[A, C]];
    this.meters = lamps.map(([plus, minus]) => board.current(plus, minus));
  }

  look(at) {
    const levels = this.meters.map((meter) => meter.take(at));
    return levels.length === 1 ? { level: levels[0] } : { rgb: levels };
  }
}

// Both kinds of motor have `pull`: how much of its start current one takes just now, as a share of it. sags() in analog-mna.js estimates from that what their supply has to give.
const JUMP = 10; // degrees. A larger step starts the motor of a servo from rest. The small ones of a sweep hardly load it
const AWHILE = 20e6; // ns: many periods of PWM, and less than a small motor needs until it turns

// Measure one complete driven cycle in chip time, never the interval between pictures.
class Servo {
  pull = 0;
  isOn = true;

  // Without power it stays where it is.
  power(isOn) {
    this.isOn = isOn;
  }

  attach(board, { SIG }) {
    let rise, high;
    board.watchDrive(SIG, (at) => {
      const drive = this.isOn ? board.strong(SIG) : null;
      if (drive === null) rise = high = undefined;
      else if (!drive) high = (at - rise) / 1000;
      else {
        const period = (at - rise) / 1000; // microseconds
        rise = at;
        if (!(high > 0 && high < period)) return;
        // Fast PWM (analogWrite) previews duty. A servo frame uses pulse width instead.
        if (period < 5000) this.angle = Math.round((180 * high) / period);
        else if (period <= 30000 && high >= 500 && high <= 2500) this.angle = Math.round(Math.max(0, Math.min(180, (high - 1000) * 0.18)));
      }
    });
  }

  look() {
    this.pull = 0;
    if (this.angle === this.shown) return undefined;
    this.pull = Math.abs(this.angle - this.shown) < JUMP ? 0 : 1; // also the first time, because nobody knows where it stands
    this.shown = this.angle;
    return { angle: this.angle };
  }
}

const MOVES = 5e6; // ns until the contact of a relay is on its other side. The datasheet of the SRD has 10 ms at most, and 5 on the way back

class Relay {
  isOn = true;

  constructor({ id, active }) {
    this.id = id;
    this.active = active === 'high';
  }

  attach(board, { IN }) {
    // What hangs on its contacts is calculated, and here they move.
    const contacts = `${this.id}:contacts`;
    const turn = board.circuit?.has(contacts) ? board.circuit.controls(contacts).set : () => {};
    // Without power a spring opens it.
    const tell = () => {
      const closed = this.isOn && board.strong(IN) === this.active;
      if (closed !== (this.closed ?? false)) board.later(MOVES, () => this.closed === closed && turn(closed));
      Object.assign(this, { closed, dirty: true });
    };
    this.power = (isOn) => ((this.isOn = isOn), tell());
    board.watchDrive(IN, tell);
    tell();
  }

  look() {
    if (!this.dirty) return undefined;
    this.dirty = false;
    return { level: +this.closed };
  }
}

// One without a board. Mostly the circuit around it is calculated, and says what it does. Else its coil is on while its two ends differ.
class CoilRelay extends Relay {
  attach(board, { COIL1, COIL2 }) {
    const tell = () => {
      const [a, b] = [board.strong(COIL1), board.strong(COIL2)];
      Object.assign(this, { closed: a !== null && b !== null && a !== b, dirty: true });
    };
    for (const pin of [COIL1, COIL2]) if (pin) board.watchDrive(pin, tell);
    tell();
  }
}

// Measures how much of the time an H-bridge drives (fwd, rev) and brakes, so both fast-decay and slow-decay PWM measure cleanly. The rest of the time it coasts.
class BridgeMeter {
  state = 'coast';
  from = 0; // when somebody last looked
  shares = { fwd: new Meter(), rev: new Meter(), brake: new Meter() };

  set(state, at) {
    if (state === this.state) return;
    this.shares[this.state]?.set(false, at);
    this.shares[state]?.set(true, at);
    this.state = state;
  }

  // Called once before anything is measured, too: what was before doesn't count.
  take(at) {
    const [fwd, rev, brake] = Object.values(this.shares).map((meter) => meter.take(at));
    const span = at - this.from;
    this.from = at;
    const speed = Math.max(-1, Math.min(1, fwd - rev));
    const mode = speed > 0.005 ? 'fwd' : speed < -0.005 ? 'rev' : brake >= 0.5 ? 'brake' : 'coast';
    return { mode, speed: +speed.toFixed(4), duty: +Math.abs(speed).toFixed(4), span };
  }
}

// TI DRV8833 dual H-bridge motor driver (SLVSAC8 Table 2).
// Per channel (IN1, IN2) when awake: 0,0 = coast (Hi-Z), 1,0 = forward (H,L), 0,1 = reverse (L,H), 1,1 = brake (L,L).
// Active-low nSLEEP: unwired defaults awake (breakout pull-up); driven low forces both bridges into coast/sleep.
class Drv8833 {
  a = new BridgeMeter();
  b = new BridgeMeter();
  isOn = true;
  awake = true;
  shown = '';

  attach(board, pins) {
    const now = board.nanos;
    this.a.take(now);
    this.b.take(now);
    if (pins.nFAULT && !pins.nFAULT.startsWith('@')) board.pull(pins.nFAULT, true); // active-low open-drain, idle high
    const isAwake = () => this.isOn && (!pins.nSLEEP || board.level(pins.nSLEEP) === true);
    const drive = (meter, in1Pin, in2Pin, out1Pin, out2Pin, at) => {
      const awake = isAwake();
      const in1 = !!board.level(in1Pin);
      const in2 = !!board.level(in2Pin);
      let state = 'coast';
      let out1 = null;
      let out2 = null;
      if (awake) {
        if (in1 && !in2) [state, out1, out2] = ['fwd', true, false];
        else if (!in1 && in2) [state, out1, out2] = ['rev', false, true];
        else if (in1 && in2) [state, out1, out2] = ['brake', false, false];
      }
      meter.set(state, at);
      board.feed(out1Pin, out1);
      board.feed(out2Pin, out2);
    };
    const updateA = (at = board.nanos) => {
      this.awake = isAwake();
      drive(this.a, pins.AIN1, pins.AIN2, pins.AOUT1, pins.AOUT2, at);
    };
    const updateB = (at = board.nanos) => {
      this.awake = isAwake();
      drive(this.b, pins.BIN1, pins.BIN2, pins.BOUT1, pins.BOUT2, at);
    };
    const updateAll = (at = board.nanos) => (updateA(at), updateB(at));
    for (const pin of new Set([pins.AIN1, pins.AIN2])) if (pin) board.watch(pin, (_, at) => updateA(at));
    for (const pin of new Set([pins.BIN1, pins.BIN2])) if (pin) board.watch(pin, (_, at) => updateB(at));
    if (pins.nSLEEP) board.watch(pins.nSLEEP, (_, at) => updateAll(at));
    this.power = (isOn) => ((this.isOn = isOn), updateAll()); // without power both motors coast
    updateAll(now);
  }

  look(at) {
    const a = this.a.take(at);
    const b = this.b.take(at);
    const sleep = !this.awake;
    const key = `${sleep}|${a.mode}:${Math.round(a.duty * 100)}|${b.mode}:${Math.round(b.duty * 100)}`;
    if (key === this.shown) return undefined;
    this.shown = key;
    return { sleep, a: { mode: a.mode, speed: a.speed, duty: a.duty }, b: { mode: b.mode, speed: b.speed, duty: b.duty } };
  }
}

// Brushed DC motor (such as an N20 gearmotor). Driven by an H-bridge (DRV8833 AOUT1/AOUT2 or BOUT1/BOUT2) or two pins directly.
class DcMotor {
  meter = new BridgeMeter();
  angle = 0;
  shown = '';
  pull = 0;
  drives = [0, 0]; // how hard it was driven in the last two stretches of AWHILE or a little more, from -1 to 1
  driven = 0; // the same since then, times ns
  from = 0;
  share = 1; // of its full speed, while it is driven

  // full: the volts of its supply. Behind a transistor it gets less, and turns as much slower.
  constructor({ full }) {
    this.full = full;
  }

  attach(board, pins) {
    const plus = pins['+'] ?? pins.A;
    const minus = pins['-'] ?? pins.B;
    const now = board.nanos;
    this.meter.take(now);
    this.from = now;
    const voltsAt = (end, level) => (end?.startsWith('@') ? board.wire(end).volts : undefined) ?? (level ? this.full : 0);
    const update = (at = board.nanos) => {
      const [p, m] = [plus, minus].map((end) => board.strong(end));
      const across = this.full ? (voltsAt(plus, p) - voltsAt(minus, m)) / this.full : p - m;
      const state = p === null || m === null ? 'coast' : Math.abs(across) < 0.1 ? 'brake' : across > 0 ? 'fwd' : 'rev';
      if (state === 'fwd' || state === 'rev') this.share = Math.min(Math.abs(across), 1);
      this.meter.set(state, at);
    };
    for (const pin of new Set([plus, minus])) if (pin) board.watchDrive(pin, (at) => update(at));
    update(now);
  }

  look(at) {
    const { mode, speed: driven, duty, span } = this.meter.take(at);
    const speed = +(driven * this.share).toFixed(4);
    this.driven += speed * span;
    this.pull = at - this.from < AWHILE ? 0 : this.start(at);
    if (span > 0 && Math.abs(speed) > 0.005) this.angle = (((this.angle + speed * (span / 1e9) * 540) % 360) + 360) % 360;
    const angle = Math.round(this.angle) % 360;
    const key = `${mode}|${Math.round(speed * 100)}|${angle}`;
    if (key === this.shown) return undefined;
    this.shown = key;
    return { mode, speed, duty, angle };
  }

  // It takes much while it is driven harder than it turns already, twice as much if it has to turn round, and nothing while it slows down. It turns as it was driven in the stretch before
  // the last one, because the start may have begun in the middle of that. A program that starts it gently, with PWM that grows, stays low.
  start(at) {
    const drive = this.driven / (at - this.from);
    const pull = Math.max(0, Math.sign(drive) * (drive - this.drives[0]));
    [this.drives, this.driven, this.from] = [[this.drives[1], drive], 0, at];
    return pull;
  }
}

// Plays what it is fed. Held high it only clicks, unless it is the kind that makes its own tone; `level` tells the two apart.
// Of several notes since somebody last looked it tells the longest, and never a mixture of two, or of one and a rest.
class Buzzer {
  first = null; // the beat with which this note began, or the last one before somebody looked
  last = 0;
  count = 0; // beats since the first
  period = NaN; // of this note. Not known yet: any beat fits
  longest = 0;
  best = Infinity; // the period of the longest one
  from = 0; // when somebody last looked
  hz = 0;
  level = 0;

  attach(board, { '+': plus, '-': minus = 'GND' }) {
    this.held = board.current(plus, minus);
    const start = (at) => {
      if (board.strong(plus) !== true || board.strong(minus) !== false) return;
      const beat = at - this.last;
      if (this.first === null || beat > 2 * this.period) [this.first, this.count] = [at, 0]; // after a rest
      else if (Math.abs(beat - this.period) > 0.03 * this.period) [this.first, this.count] = [this.last, 1]; // another note
      else this.count++;
      this.last = at;
      const long = at - this.first;
      this.period = long / this.count;
      if (long > this.longest) [this.longest, this.best] = [long, this.period];
    };
    for (const end of [plus, minus]) board.watchDrive(end, start);
  }

  look(at) {
    if (at - this.from < 40e6) return undefined; // time for a beat, down to 25 Hz
    const level = +(this.held.take(at) > 0.98);
    const hz = level ? 0 : Math.round(1e9 / this.best);
    this.first = this.last > this.from ? this.last : null;
    [this.count, this.longest, this.best] = [0, 0, Infinity];
    this.from = at;
    if (hz === this.hz && level === this.level) return undefined;
    Object.assign(this, { hz, level });
    return { hz, level };
  }
}

// A loudspeaker without an amplifier, at a transistor or at a pin. It listens to its current, see Ear in analog-mna.js, and only plays what changes: with a steady one it is silent, and gets warm.
// And nobody hears the PWM of a motor.
class Loudspeaker extends Buzzer {
  constructor({ id }) {
    super();
    this.ear = `@${id}`;
  }

  attach(board) {
    super.attach(board, { '+': this.ear, '-': 'GND' });
  }

  look(at) {
    const look = super.look(at);
    const hz = look?.hz <= 20e3 ? look.hz : 0;
    return look && { hz, level: +(hz > 0) };
  }
}

// ---- Shift register ------------------------------------------------------------------------

// 74HC595: eight outputs behind three wires. When SRCLK rises, it takes the bit at SER and moves the others on. When RCLK rises, the outputs get what it has then. In a row of them each
// takes what falls out of the one before, at QHS. A program clocks it by hand, as shiftOut() does, or sends whole bytes over SPI.
class ShiftRegister {
  bits = 0; // the latest in bit 0, which goes to QA
  shown = 0; // what the outputs have

  attach(board, pins) {
    const show = () => [...'ABCDEFGH'].forEach((letter, i) => board.give(pins[`Q${letter}`], board.level(pins.OE) === false ? !!((this.shown >> i) & 1) : null));
    const pass = () => board.give(pins.QHS, this.bits > 127);
    const shift = (bit) => {
      const last = this.bits >> 7;
      this.bits = board.level(pins.SRCLR) === false ? 0 : ((this.bits << 1) | bit) & 255;
      return last;
    };
    // By hand. RCLK comes first: with both clocks on one wire the outputs are one bit behind. QHS changes only when the clock falls, so that the next one in the row still takes the old bit.
    board.watch(pins.RCLK, (level) => {
      if (!level) return;
      this.shown = this.bits;
      show();
    });
    board.watch(pins.SRCLK, (level) => (level ? shift(+!!board.level(pins.SER)) : pass()));
    board.watch(pins.OE, show);
    board.watch(pins.SRCLR, (level) => {
      if (level) return;
      this.bits = 0;
      pass();
    });
    // Over SPI there are no levels on the wires. So each hands its bits on.
    const take = (bit) => {
      const last = shift(bit);
      pass();
      board.wire(pins.QHS)?.next?.(last);
    };
    const exchange = (value, bits = 8) => {
      for (let i = bits - 1; i >= 0; i--) take((value >> i) & 1);
      return 0;
    };
    if (pins.SER?.startsWith('@')) board.wire(pins.SER).next = take;
    else board.hardSpi({ SCK: pins.SRCLK, MOSI: pins.SER }, { exchange, block: (bytes) => bytes.forEach((byte) => exchange(byte)), speaks: false });
    show();
    pass();
  }
}

// ---- Inputs --------------------------------------------------------------------------------

// Contacts. A button joins 1 and 2 while it is pressed. A switch joins COM to 1, or to 2 once it is on.
// A pin that is joined to a supply or to ground follows it. An open one is free, unless a resistor holds it.
class Contacts {
  attach(board, { 1: one, 2: two, COM }) {
    const isRail = (end) => end === 'VCC' || end === 'GND';
    const join = (a, b, closed) => {
      if (isRail(a)) [a, b] = [b, a];
      if (isRail(b)) board.drive(a, closed ? b === 'VCC' : null);
    };
    this.set = (on) => {
      if (!COM) return join(one, two, on);
      join(COM, on ? one : two, false);
      join(COM, on ? two : one, true);
    };
  }
}

// From a pin of the chip to the supply or to ground. It only counts while nobody drives that pin.
class Resistor {
  attach(board, { 1: pin, 2: rail }) {
    board.pull(pin, rail === 'VCC');
  }
}

// Anything that turns a value into a voltage. Without power that is 0 V.
class Analog {
  constructor({ type }) {
    this.toVolts = {
      potentiometer: (percent, supply) => (percent / 100) * supply,
      trimmer: (percent, supply) => (percent / 100) * supply,
      'light-sensor': (percent, supply) => (percent / 100) * supply, // more light, more volts
      tmp36: (celsius) => 0.5 + celsius / 100, // 0.5 V at 0 degrees, 10 mV per degree
      'soil-moisture': (percent) => 2.5 - percent / 80, // the wetter, the fewer volts, on any supply
    }[type];
  }

  attach(board, { OUT }) {
    let [value, isOn] = [null, true];
    const tell = () => value !== null && board.setVolts(OUT, isOn ? this.toVolts(value, board.bench.volts) : 0);
    this.set = (now) => {
      value = now;
      tell();
    };
    this.power = (now) => {
      isOn = now;
      tell();
    };
  }
}

// It only says something in a circuit with its resistor, and that is calculated
class Phototransistor {
  attach() {}
  set() {}
}

// A part that only the user knows. Its outputs give what somebody sets, in volts, or 1 and 0 where it is only high or low.
class ByHand {
  isOn = true;

  constructor({ gives }) {
    this.gives = Object.entries(gives);
  }

  attach(board, pins) {
    const tell = () => {
      for (const [pin, most] of this.values ? this.gives : []) {
        if (Array.isArray(most)) board.setVolts(pins[pin], this.isOn ? this.values[pin] : 0);
        else board.give(pins[pin], this.isOn ? !!this.values[pin] : null);
      }
    };
    this.set = (values) => ((this.values = values), tell());
    this.power = (isOn) => ((this.isOn = isOn), tell());
  }
}

const TYPES = {
  ...Object.fromEntries(Object.keys(OLEDS).map((type) => [type, Oled])),
  ...Object.fromEntries(Object.keys(PANELS).map((type) => [type, Panel])),
  ...Object.fromEntries(Object.keys(PAPERS).map((type) => [type, Paper])),
  lcd1602: CharLcd,
  'lcd1602-i2c': CharLcd,
  lcd2004: CharLcd,
  'lcd2004-i2c': CharLcd,
  '7seg-1': Digits,
  '7seg-4': Digits,
  tm1637: Tm1637,
  'neopixel-ring': Ws2812,
  'neopixel-strip': Ws2812,
  'neopixel-matrix': Ws2812,
  led: Led,
  'rgb-led': Led,
  relay: Relay,
  'bare-relay': CoilRelay,
  sg90: Servo,
  drv8833: Drv8833,
  'dc-motor': DcMotor,
  buzzer: Buzzer,
  speaker: Loudspeaker,
  button: Contacts,
  switch: Contacts,
  'cardputer-keyboard': CardputerKeyboard,
  'tca8418-keyboard': Tca8418Keyboard,
  resistor: Resistor,
  '74hc595': ShiftRegister,
  potentiometer: Analog,
  trimmer: Analog,
  phototransistor: Phototransistor,
  'light-sensor': Analog,
  tmp36: Analog,
  'soil-moisture': Analog,
  bme280: Bme280,
  'bme280-6pin': Bme280,
  bmp280: Bmp280,
  sht40: Sht40,
  mpu6050: Mpu6050,
  ads1115: Ads1115,
  vl53l0x: Vl53l0x,
  hcsr04: Hcsr04,
  max98357a: Amplifier,
  inmp441: I2sMicrophone,
  'pdm-mic': PdmMicrophone,
  'i2c-switches': I2cSwitches,
  module: ByHand,
  chip: ByHand,
};

// A part that runs from a pin of the chip has power while that is high. A pin that goes low empties the capacitor beside it, too, so the power is gone at once.
function fedBy(board, part, pin) {
  const tell = () => part.power(board.strong(pin) === true);
  board.watchDrive(pin, tell);
  tell();
}

const BRIDGED = 1e5; // ns without power that the capacitor beside a chip bridges: 100 nF, and about 1 mA. And a chip needs about as long to wake up

// A part behind a transistor or a switch has power while at least so many volts are left for it. PWM at 0 % still has a short spike in each period, and at 100 % sometimes a short gap. No chip
// notices either.
function fedThrough(board, part, { plus, minus, least }) {
  const voltsAt = (end) => (typeof end === 'string' ? (board.wire(end).volts ?? 0) : end);
  const isOn = () => voltsAt(plus) - voltsAt(minus) > least - 0.05;
  let [is, since, knows] = [isOn(), 0, null]; // is it on, since when, and what does the part know of it
  const settle = () => knows === is || part.power((knows = is));
  settle();
  const tell = (at = board.nanos) => {
    if (isOn() === is) return;
    if (at - since > BRIDGED) settle(); // an ESP32 tells of its PWM long after
    [is, since] = [!is, at];
    board.later(at + BRIDGED - board.nanos, () => since === at && settle());
  };
  for (const end of [plus, minus]) if (typeof end === 'string') board.watchDrive(end, tell);
}

// Makes a part and connects it. One without power stays dark, whatever the firmware sends. One with a feed has power while the chip holds that pin high, and one behind a transistor or a switch while
// these leave it enough volts.
export function connect(board, spec, customModule = null) {
  const part = spec.sim ? new CustomI2c(spec, customModule) : new TYPES[spec.type](spec);
  if (board.circuit?.has(spec.id)) return Object.assign(part, board.circuit.controls(spec.id)); // there, its power is a voltage like any other
  part.dead = !!spec.dead;
  if (part.dead) return part;
  part.attach(board, spec.pins);
  if (spec.feed) fedBy(board, part, spec.feed);
  if (spec.behind) fedThrough(board, part, spec.behind);
  return part;
}
