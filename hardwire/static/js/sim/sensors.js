// Sensors on I2C. set({ name: value, ... }) says what there is to measure, in the units of bench.js.
import { I2cChip } from './i2c-chip.js';

// What they have in common: an address that the plan can set, and pull-ups on the module.
class Sensor extends I2cChip {
  constructor({ address }) {
    super();
    this.address = this.itsAddress = Number(address);
  }

  attach(board, { SDA, SCL }) {
    this.board = board;
    board.pull(SDA, true);
    board.pull(SCL, true);
    board.i2c(SDA, SCL, this);
  }

  set(values) {
    this.now = values;
  }

  // Without power it doesn't answer, and it forgets what the program has set.
  power(isOn) {
    this.address = isOn ? this.itsAddress : null;
    this.reset();
  }

  // Puts numbers into registers, from the high byte to the low one.
  fill(register, values, bytes = 2) {
    for (const value of values) for (let i = bytes - 1; i >= 0; i--) this.values[register++] = value >> (8 * i);
  }
}

// ---- BME280: temperature, humidity and pressure ------------------------------------------------

// Every real one is a little different, and says how in these numbers. The program works out the true values with them.
const [T1, T2, T3] = [27504, 26435, -1000];
const [P1, P2, P3, P4, P5, P6, P7, P8, P9] = [36477, -10685, 3024, 2855, 140, -7, 15500, -14600, 6000];
const [H1, H2, H3, H4, H5, H6] = [75, 362, 0, 325, 50, 30];

// The formulas of its datasheet, from what is in the registers to the true value. fine is the temperature on a finer scale, which the other two need.
const fineOf = (raw) => (raw / 16384 - T1 / 1024) * T2 + (raw / 131072 - T1 / 8192) ** 2 * T3;
function pascal(raw, fine) {
  const a = fine / 2 - 64000;
  const b = ((a * a * P6) / 32768 + a * P5 * 2) / 4 + P4 * 65536;
  const c = (1 + ((P3 * a * a) / 524288 + P2 * a) / 524288 / 32768) * P1;
  const p = ((1048576 - raw - b / 4096) * 6250) / c;
  return p + ((P9 * p * p) / 2147483648 + (p * P8) / 32768 + P7) / 16;
}
function percent(raw, fine) {
  const a = fine - 76800;
  const h = (raw - (H4 * 64 + (H5 / 16384) * a)) * ((H2 / 65536) * (1 + (H6 / 67108864) * a * (1 + (H3 / 67108864) * a)));
  return h * (1 - (H1 * h) / 524288);
}

// The number in the registers for which a formula that rises gives this value.
function search(formula, value, top) {
  let [low, high] = [0, top];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (formula(middle) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class Bme280 extends Sensor {
  now = { temperature: 22.5, humidity: 45, pressure: 1013 };

  constructor(spec) {
    super(spec);
    this.reset();
  }

  reset() {
    this.values.fill(0);
    this.values[0xd0] = 0x60;
    [T1, T2, T3, P1, P2, P3, P4, P5, P6, P7, P8, P9].forEach((v, i) => this.values.set([v & 0xff, (v >> 8) & 0xff], 0x88 + 2 * i));
    this.values[0xa1] = H1;
    this.values.set([H2 & 0xff, H2 >> 8, H3, H4 >> 4, (H4 & 15) | ((H5 & 15) << 4), H5 >> 4, H6], 0xe1);
    this.values.set([0x80, 0, 0, 0x80, 0, 0, 0x80, 0], 0xf7);
  }

  // Two bits of the control register say whether it sleeps, measures once, or goes on measuring.
  put(register, byte) {
    super.put(register, byte);
    if (register === 0xe0 && byte === 0xb6) this.reset();
    else if (register === 0xf4 && byte & 3) {
      this.measure();
      if ((byte & 3) !== 3) this.values[0xf4] = byte & 0xfc;
    }
  }

  start(isRead) {
    super.start(isRead);
    if (isRead && (this.values[0xf4] & 3) === 3) this.measure();
  }

  // Those that the program has left out stay as they are after a reset.
  measure() {
    const { now, values } = this;
    const temperature = search((raw) => fineOf(raw) / 5120, now.temperature, 0xfffff);
    const fine = fineOf(temperature);
    const pressure = 1048575 - search((raw) => pascal(1048575 - raw, fine), now.pressure * 100, 0xfffff);
    if (values[0xf4] & 0x1c) this.fill(0xf7, [pressure << 4], 3);
    if (values[0xf4] & 0xe0) this.fill(0xfa, [temperature << 4], 3);
    if (values[0xf2] & 7) this.fill(0xfd, [search((raw) => percent(raw, fine), now.humidity, 0xffff)]);
  }
}

// ---- MPU-6050: how it is tilted, and how fast it turns -----------------------------------------

const GYRO = [131, 65.5, 32.8, 16.4]; // steps per degree and second, for each range
const G = [16384, 8192, 4096, 2048]; // steps per g
const turn = Math.PI / 180;

export class Mpu6050 extends Sensor {
  now = { roll: 0, pitch: 0, turning: 0 };
  roll = 0; // where it is on its way to that. A hand moves it there within a moment, and the gyroscope feels it
  pitch = 0;
  at = 0;
  beat = 0;

  constructor(spec) {
    super(spec);
    this.reset();
  }

  attach(board, pins) {
    super.attach(board, pins);
    this.int = pins.INT;
  }

  reset() {
    this.values.fill(0);
    this.values[0x6b] = 0x40; // asleep
    this.values[0x75] = 0x68;
  }

  power(isOn) {
    super.power(isOn);
    this.beat++;
    this.board.drive(this.int, null);
  }

  put(register, byte) {
    super.put(register, byte);
    if (register === 0x6b && byte & 0x80) this.reset();
    if (register === 0x38 || register === 0x19 || register === 0x1a) this.tick(++this.beat);
  }

  // Reading the first of the measured values takes all of them at the same moment.
  get(register) {
    if (register === 0x3b || register === 0x43 || register === 0x41) this.measure();
    const value = super.get(register);
    if (register === 0x3a) {
      this.values[0x3a] = 0;
      if (this.values[0x37] & 0x20) this.signal(false);
    }
    return value;
  }

  measure() {
    const { values, now, board } = this;
    if (values[0x6b] & 0x40) return; // asleep, it keeps the last ones
    const seconds = Math.min((board.nanos - this.last) / 1e9 || 0, 1);
    this.last = board.nanos;
    const near = 1 - Math.exp(-seconds / 0.08);
    const [dr, dp] = [(now.roll - this.roll) * near, (now.pitch - this.pitch) * near];
    this.roll += dr;
    this.pitch += dp;
    const [roll, pitch] = [this.roll * turn, this.pitch * turn];
    const g = G[(values[0x1c] >> 3) & 3];
    const steps = GYRO[(values[0x1b] >> 3) & 3];
    const whole = (value) => Math.max(-32768, Math.min(32767, Math.round(value)));
    this.fill(0x3b, [-Math.sin(pitch) * g, Math.sin(roll) * Math.cos(pitch) * g, Math.cos(roll) * Math.cos(pitch) * g].map(whole));
    this.fill(0x41, [whole((25 - 36.53) * 340)]);
    this.fill(0x43, [seconds ? dr / seconds : 0, seconds ? dp / seconds : 0, now.turning].map((rate) => whole(rate * steps)));
  }

  // Tells the program that there is something new, as often as it wants.
  tick(beat) {
    const { values, board } = this;
    if (beat !== this.beat || !(values[0x38] & 1)) return;
    const filter = values[0x1a] & 7;
    board.later(((1 + values[0x19]) / (filter === 0 || filter === 7 ? 8000 : 1000)) * 1e9, () => {
      if (beat !== this.beat) return;
      values[0x3a] |= 1;
      this.signal(true);
      if (!(values[0x37] & 0x20)) board.later(50e3, () => this.signal(false));
      this.tick(beat);
    });
  }

  signal(isOn) {
    this.board.drive(this.int, isOn !== !!(this.values[0x37] & 0x80));
  }
}

// ---- ADS1115: four voltages --------------------------------------------------------------------

const RANGE = [6.144, 4.096, 2.048, 1.024, 0.512, 0.256, 0.256, 0.256]; // volts
const RATE = [8, 16, 32, 64, 128, 250, 475, 860]; // measurements a second
const INPUTS = [[0, 1], [0, 3], [1, 3], [2, 3], [0], [1], [2], [3]]; // what it measures, one input or the difference between two
const FRESH = [0, 0x8583, 0x8000, 0x7fff]; // what is in its registers after power on

// Four registers of 16 bits: the result, the settings, and two limits.
export class Ads1115 extends Sensor {
  now = {};
  words = [...FRESH];
  half = null; // the first byte of a word
  second = false; // the next byte to read is the low one
  ready = 0; // when the result is there
  beat = 0;

  attach(board, pins) {
    super.attach(board, pins);
    this.pins = pins;
    board.pull(pins.ALRT, true);
  }

  reset() {
    Object.assign(this, { words: [...FRESH], ready: 0, isOver: false });
    this.beat++;
    this.board.drive(this.pins.ALRT, null);
  }

  start(isRead) {
    super.start(isRead);
    this.half = null;
    this.second = false;
  }

  write(byte) {
    if (this.head) {
      this.head = false;
      this.at = byte & 3;
    } else if (this.half === null) this.half = byte;
    else {
      this.store((this.half << 8) | byte);
      this.half = null;
    }
  }

  store(word) {
    if (this.at === 0) return;
    this.words[this.at] = word;
    if (this.at !== 1) return;
    const isOnce = !!(word & 0x100);
    if (isOnce && !(word & 0x8000)) return;
    this.beat++;
    this.convert(this.beat);
  }

  convert(beat) {
    const { board, words } = this;
    const period = 1e9 / RATE[(words[1] >> 5) & 7];
    this.ready = board.nanos + period;
    const isWatched = (words[1] & 3) !== 3;
    if (isWatched) board.drive(this.pins.ALRT, null);
    board.later(period, () => {
      if (beat !== this.beat) return;
      const value = this.measure();
      words[0] = value & 0xffff;
      if (isWatched) this.alert(value);
      if (!(words[1] & 0x100)) this.convert(beat);
    });
  }

  // Limits that make no sense, the upper one below zero and the lower one above, mean: say when a result is there.
  alert(value) {
    const [low, high] = [this.words[2], this.words[3]].map((word) => (word << 16) >> 16);
    if (high < 0 && low >= 0) this.isOver = true;
    else if (value > high) this.isOver = true;
    else if (value < low) this.isOver = false;
    this.board.drive(this.pins.ALRT, this.isOver ? !!(this.words[1] & 8) : null);
  }

  // A wire that something else holds counts, else the value that was set for this input.
  volts(input) {
    const { board, pins, now } = this;
    const name = `A${input}`;
    const end = board.end(pins[name]);
    return end.volts ?? (end.out === null ? (now[name] ?? 0) : end.out ? board.bench.volts : 0);
  }

  measure() {
    const settings = this.words[1];
    const [plus, minus] = INPUTS[(settings >> 12) & 7];
    const volts = this.volts(plus) - (minus === undefined ? 0 : this.volts(minus));
    return Math.max(-32768, Math.min(32767, Math.round((volts / RANGE[(settings >> 9) & 7]) * 32768)));
  }

  read() {
    const { at, words, board } = this;
    const word = at === 1 ? (words[1] & 0x7fff) | (board.nanos >= this.ready ? 0x8000 : 0) : words[at];
    this.second = !this.second;
    return this.second ? word >> 8 : word & 0xff;
  }
}
