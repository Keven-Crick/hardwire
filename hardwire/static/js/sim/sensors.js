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

  // Several registers in one transfer come as pairs of number and value. Only reading goes on to the next one.
  write(byte) {
    const isNumber = this.head;
    super.write(byte);
    this.head = !isNumber;
  }

  // The calibration, the chip id, the status and the data are read only, and the register for the reset always reads as 0.
  // Two bits of the control register say whether it sleeps, measures once, or goes on measuring.
  put(register, byte) {
    if (register === 0xe0 && byte === 0xb6) this.reset();
    if (register !== 0xf2 && register !== 0xf4 && register !== 0xf5) return;
    super.put(register, byte);
    if (register === 0xf4 && byte & 3) {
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

// ---- BMP280: temperature and pressure ------------------------------------------------------------
//
// The same Bosch design as the BME280, without humidity. Its chip id (0xD0) is 0x58, where the BME280 has 0x60.
// It has no humidity control (0xF2) and no humidity data (0xFD, 0xFE), and no humidity calibration (0xA1, 0xE1 to 0xE7).
// Those registers are reserved: writes do nothing, and they read as 0. The temperature and pressure calibration, the compensation,
// and the modes, oversampling, standby and filter of 0xF4 and 0xF5 are those of the BME280 model.

export class Bmp280 extends Bme280 {
  now = { temperature: 22.5, pressure: 1013 };

  reset() {
    super.reset();
    this.values[0xd0] = 0x58;
    this.values[0xa1] = 0;
    this.values.fill(0, 0xe1, 0xe8);
    this.values[0xfd] = 0;
    this.values[0xfe] = 0;
  }

  put(register, byte) {
    if (register !== 0xf2) super.put(register, byte);
  }

  measure() {
    super.measure();
    this.values[0xfd] = 0;
    this.values[0xfe] = 0;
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

  // As on the real one, all that is read in one go comes from the same moment. A program may start at any of the values.
  start(isRead) {
    super.start(isRead);
    if (isRead) this.measure();
  }

  get(register) {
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

// ---- VL53L0X: time-of-flight laser distance sensor ---------------------------------------------
//
// I2C peripheral at default 7-bit address 0x29 (changeable at runtime via reg 0x8A).
// Answers the register traffic of both Pololu VL53L0X and Adafruit_VL53L0X (ST STSW-IMG005 API).
//
// Register map notes (real vs approximated):
//   0xC0..0xC2  Model ID (0xEE, 0xAA) and Revision ID (0x10 = cut 1.1). Exact per ST datasheet.
//   0xFF        Register bank / page selector (0x00 normal, 0x01 extended, 0x06/0x07 NVM).
//               Separating pages ensures page-1 0x00 writes during stop_variable setup do not
//               trigger SYSRANGE_START on page 0.
//   0xBF        Soft reset (0x00 holds 0xC0 at 0x00; 0x01 releases and resets). Approximated.
//   0x8A        I2C_SLAVE_DEVICE_ADDRESS (bits 6:0). Changes active I2C address until reset/power-off.
//   0x00        SYSRANGE_START: bit 0 single-shot (clears immediately, latches a fresh sample and
//               raises 0x13 = 0x04); bit 1 (0x02) continuous back-to-back; bit 2 (0x04) continuous timed.
//   0x04..0x07  SYSTEM_INTERMEASUREMENT_PERIOD (32-bit BE, in oscillator ticks). Used for timed mode.
//   0x0B        SYSTEM_INTERRUPT_CLEAR: writing bit 0 clears 0x13 to 0x00 (required by ST API's
//               ClearInterruptMask loop); in continuous mode schedules the next sample after period_ms.
//   0x13        RESULT_INTERRUPT_STATUS: 0x04 when a sample is ready, 0x00 after clear.
//   0x14..0x1F  12-byte ranging result block (approximated signal/ambient/SPAD counts):
//                 0x14      DeviceRangeStatus: 0x59 (internal status 11 = valid -> PAL 0) in range,
//                           0x30 (internal status 6 = phase fail -> PAL 4) out of range.
//                 0x16..17  EffectiveSpadRtnCount (8.8 fixed point): 0x0600 (6.0 SPADs).
//                 0x1A..1B  SignalRate (9.7 fixed point MCPS): 0x0400 (8.0 MCPS) in range, 0 out.
//                 0x1C..1D  AmbientRate (9.7 fixed point MCPS): 0x0010 (0.125 MCPS).
//                 0x1E..1F  RangeMilliMeter (uint16 BE): 30..1200 mm in range, 8190 out of range.
//   0xB0..0xB5  GLOBAL_CONFIG_SPAD_ENABLES_REF_0..5: initialized to all 0xFF (48 good SPADs).
//   0x46,0x50..52,0x70..72,0xF8..F9  Default timing/VCSEL/oscillator calibration values so
//               getMeasurementTimingBudget() and timed mode compute valid durations.
//   Page 0x01:  0x91 = stop_variable (0x3C); 0xB6..0xB7 = peak signal rate ref (0x0A00 = 20 MCPS)
//               so ST API ref-SPAD management converges immediately without looping.
//   Page 0x07:  0x94 (NVM addr), 0x83 (strobe: writing 0x00 loads 0x90..0x93 and sets 0x83 = 0x01).
//               Approximated factory NVM values: 0x6B (6 non-aperture ref SPADs), 0x24/0x25 (all-good
//               SPAD map), 0x02 (ModuleId 1), 0x7B (Revision 34 / TS1), 0x73..0x76 (zero factory offset).

const VL53_MIN_MM = 30;
const VL53_MAX_MM = 1200;
const VL53_OUT_OF_RANGE_MM = 8190;
// Ruler measurements from a GY-VL53L0XV2 on a white flat target, 50 to 800 mm.
// Noise is fitted to this board. Offset varies between units: two boards from the same pack
// read +7.16 mm and -6.20 mm at 200 mm (average +0.48 mm), so the default stays at 0 mm.
// Set the offset control to match a particular board.
const VL53_DEFAULT_OFFSET_MM = 0;
const VL53_NOISE_BASE_MM = 1.58;
const VL53_NOISE_QUAD = 5.6e-6;
const VL53_OSC_CAL = 984; // typical OSC_CALIBRATE_VAL (~1 ms per 984 ticks)

// Box-Muller standard normal N(0, 1) using a small deterministic-friendly PRNG fallback or Math.random.
function gaussian() {
  const u1 = Math.max(1e-12, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

const VL53_NVM = {
  0x6b: [0x00, 0x00, 0x06, 0x00], // 6 non-aperture reference SPADs (byte 0x92 = 0x06)
  0x24: [0xff, 0xff, 0xff, 0xff], // RefGoodSpadMap[0..3]
  0x25: [0xff, 0xff, 0x00, 0x00], // RefGoodSpadMap[4..5]
  0x02: [0x01, 0x00, 0x00, 0x00], // ModuleId = 1
  0x7b: [0x22, 0x00, 0x00, 0x00], // Revision = 34 (TS1), PartUIDUpper
  0x7c: [0x00, 0x00, 0x00, 0x01], // PartUIDLower
  0x73: [0x00, 0x00, 0x00, 0x00], // SignalRateMeasFixed1104_400_mm (hi)
  0x74: [0x00, 0x00, 0x00, 0x00], // SignalRateMeasFixed1104_400_mm (lo)
  0x75: [0x00, 0x00, 0x00, 0x00], // DistMeasFixed1104_400_mm (hi) -> 0 = no NVM offset shift
  0x76: [0x00, 0x00, 0x00, 0x00], // DistMeasFixed1104_400_mm (lo)
};

export class Vl53l0x extends Sensor {
  now = { distance: 250, offset: VL53_DEFAULT_OFFSET_MM, noise: 1 };
  page = 0;
  pages = {};
  inReset = false;
  continuous = false;
  timed = false;
  nextReadyAt = 0;

  constructor(spec) {
    super(spec);
    this.reset();
  }

  bank() {
    return this.page === 0 ? this.values : (this.pages[this.page] ??= new Uint8Array(256));
  }

  reset() {
    this.address = this.itsAddress;
    this.page = 0;
    this.pages = { 1: new Uint8Array(256), 6: new Uint8Array(256), 7: new Uint8Array(256) };
    this.inReset = false;
    this.continuous = false;
    this.timed = false;
    this.nextReadyAt = 0;

    this.values.fill(0);
    // Identification registers
    this.values[0xc0] = 0xee;
    this.values[0xc1] = 0xaa;
    this.values[0xc2] = 0x10; // cut 1.1 -> ProductRevisionMajor=1, Minor=1
    // Default config / timing / SPAD registers
    this.values[0x01] = 0xff; // SYSTEM_SEQUENCE_CONFIG
    this.values[0x0a] = 0x04; // SYSTEM_INTERRUPT_CONFIG_GPIO (new sample ready)
    this.values[0x46] = 0x25; // MSRC_CONFIG_TIMEOUT_MACROP
    this.values[0x50] = 0x06; // PRE_RANGE_CONFIG_VCSEL_PERIOD (14 PCLKs)
    this.values.set([0x00, 0x96], 0x51); // PRE_RANGE_CONFIG_TIMEOUT_MACROP
    this.values[0x70] = 0x04; // FINAL_RANGE_CONFIG_VCSEL_PERIOD (10 PCLKs)
    this.values.set([0x01, 0xfe], 0x71); // FINAL_RANGE_CONFIG_TIMEOUT_MACROP
    this.values[0x8a] = this.itsAddress & 0x7f;
    this.values.fill(0xff, 0xb0, 0xb6); // GLOBAL_CONFIG_SPAD_ENABLES_REF_0..5
    this.values[0xbf] = 0x01; // out of reset
    this.fill(0xf8, [VL53_OSC_CAL]); // OSC_CALIBRATE_VAL

    // Page 1 defaults: stop_variable and reference peak signal rate (20.0 MCPS in 9.7 fixed point)
    this.pages[1][0x91] = 0x3c;
    this.pages[1][0xb6] = 0x0a;
    this.pages[1][0xb7] = 0x00;

    // Seed initial ranging result block
    this.measure();
    this.values[0x13] = 0x00;
  }

  periodNs() {
    if (!this.timed) return 1e6; // 1 ms virtual inter-measurement gap in back-to-back continuous mode
    const raw =
      ((this.values[0x04] << 24) >>> 0) +
      (this.values[0x05] << 16) +
      (this.values[0x06] << 8) +
      this.values[0x07];
    const ms = Math.max(1, Math.round(raw / VL53_OSC_CAL));
    return ms * 1e6;
  }

  measure() {
    const distance = Number(this.now.distance ?? 250);
    const offset = Number(this.now.offset ?? VL53_DEFAULT_OFFSET_MM);
    // Noise control is a multiplier: 0 disables noise, 1 is the measured curve, 2 doubles it.
    const noise = Math.max(0, Number(this.now.noise ?? 1)) * (VL53_NOISE_BASE_MM + VL53_NOISE_QUAD * distance * distance);
    const inRange = distance >= VL53_MIN_MM && distance <= VL53_MAX_MM;

    if (inRange) {
      const jitter = noise > 0 ? gaussian() * noise : 0;
      const mm = Math.max(VL53_MIN_MM, Math.min(VL53_MAX_MM, Math.round(distance + offset + jitter)));
      this.values[0x14] = 0x59; // internal status 11 (valid range) -> PAL RangeStatus 0
      this.fill(0x16, [0x0600]); // EffectiveSpadRtnCount = 6.0 (8.8)
      this.fill(0x1a, [0x0400]); // SignalRate = 8.0 MCPS (9.7)
      this.fill(0x1c, [0x0010]); // AmbientRate = 0.125 MCPS (9.7)
      this.fill(0x1e, [mm]);
    } else {
      this.values[0x14] = 0x30; // internal status 6 (phase fail) -> PAL RangeStatus 4 (out of range)
      this.fill(0x16, [0x0600]);
      this.fill(0x1a, [0x0040]); // SignalRate = 0.5 MCPS (above 0.25 limit so ST API reports RangeStatus=4 Phase Fail)
      this.fill(0x1c, [0x0010]);
      this.fill(0x1e, [VL53_OUT_OF_RANGE_MM]);
    }
  }

  put(register, byte) {
    if (register === 0xff) {
      this.page = byte;
      return;
    }
    const b = this.bank();
    b[register] = byte;

    if (this.page === 7) {
      // NVM read strobe: writing 0x00 to 0x83 loads 4 bytes for NVM addr in 0x94 into 0x90..0x93
      if (register === 0x83 && byte === 0x00) {
        const words = VL53_NVM[b[0x94]] ?? [0x00, 0x00, 0x00, 0x00];
        b.set(words, 0x90);
        b[0x83] = 0x01; // strobe complete
      }
      return;
    }

    if (this.page !== 0) return;

    if (register === 0xbf) {
      if (byte === 0x00) {
        this.inReset = true;
      } else if (this.inReset) {
        this.reset();
      }
      return;
    }

    if (register === 0x8a) {
      this.address = byte & 0x7f;
      return;
    }

    if (register === 0x00) {
      // SYSRANGE_START
      if (byte & 0x04) {
        this.continuous = true;
        this.timed = true;
        this.measure();
        this.values[0x13] = 0x04;
      } else if (byte & 0x02) {
        this.continuous = true;
        this.timed = false;
        this.measure();
        this.values[0x13] = 0x04;
      } else if (byte & 0x01) {
        if (this.continuous) {
          // Pololu stopContinuous() writes 0x01 to stop continuous mode
          this.continuous = false;
          this.timed = false;
        }
        this.values[0x00] = byte & ~0x01; // start bit clears immediately
        this.measure();
        this.values[0x13] = 0x04; // new sample ready (also satisfies ref-calibration polls)
      }
      return;
    }

    if (register === 0x0b && byte & 0x01) {
      // SYSTEM_INTERRUPT_CLEAR
      this.values[0x13] = 0x00;
      if (this.continuous) {
        const now = this.board?.nanos ?? 0;
        this.nextReadyAt = now + this.periodNs();
      }
    }
  }

  get(register) {
    if (register === 0xff) return this.page;
    if (this.page === 0) {
      if (this.inReset && register === 0xc0) return 0x00;
      if (register === 0x13 && this.continuous && this.values[0x13] === 0) {
        const now = this.board?.nanos ?? 0;
        if (now >= this.nextReadyAt) {
          this.measure();
          this.values[0x13] = 0x04;
        }
      }
    }
    return this.bank()[register];
  }
}

// ---- SHT40: temperature and humidity ---------------------------------------------------------------
//
// Sensirion SHT4x, I2C address 0x44 (0x45 and 0x46 on some variants). The program writes one command byte, waits, and reads the answer.
// 0xFD, 0xF6 and 0xE0 measure temperature and humidity with high, medium or low repeatability. The six heater commands (0x39, 0x32, 0x2F,
// 0x24, 0x1E, 0x15) heat for 1 s or 0.1 s and then measure with high repeatability. Each answer is six bytes: temperature, CRC, humidity, CRC.
// 0x89 reads the serial number, also six bytes. 0x94 is a soft reset.
// While it measures or heats, or after a soft reset, it answers a read with a NACK, as the datasheet says. It doesn't stretch the clock.
// The answer can be read only once. After that, a read gives 0xFF bytes.
// T = -45 + 175 x S / 65535 degrees C, RH = -6 + 125 x S / 65535 %RH. The humidity is cropped to 0 ... 100 %RH, as the datasheet advises.
// CRC-8: polynomial 0x31, start 0xFF, CRC(0xBEEF) = 0x92.

const SHT4X_SERIAL = 0x53485434; // a fixed serial number, "SHT4" in ASCII. Every real one has its own
// Longest durations of datasheet v7.3, table 5, in ms: low 1.6, medium 4.5, high 8.3. Soft reset: at most 1 ms.
const SHT4X_MEASURE_MS = { 0xfd: 8.3, 0xf6: 4.5, 0xe0: 1.6 };
// Heater commands: heater-on time (long pulse 1 s, short pulse 0.1 s, typical) and then a high repeatability measurement.
const SHT4X_HEATER_MS = { 0x39: 1000, 0x32: 100, 0x2f: 1000, 0x24: 100, 0x1e: 1000, 0x15: 100 };
const SHT4X_RESET_MS = 0.5; // typical; the datasheet gives 1 ms at most, and Adafruit waits 1 ms
// Repeatability of datasheet v7.3, tables 1 and 2: three times the standard deviation of consecutive readings. So sigma is a third of it.
const SHT4X_NOISE = {
  high: { t: 0.04 / 3, rh: 0.08 / 3 },
  medium: { t: 0.07 / 3, rh: 0.15 / 3 },
  low: { t: 0.1 / 3, rh: 0.25 / 3 },
};

export function sht4xCrc(hi, lo) {
  let crc = 0xff;
  for (const byte of [hi, lo]) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

const sht4xWord = (value) => {
  const [hi, lo] = [(value >> 8) & 0xff, value & 0xff];
  return [hi, lo, sht4xCrc(hi, lo)];
};
const sht4xTicks = (value) => Math.max(0, Math.min(65535, Math.round(value)));

export class Sht40 extends Sensor {
  now = { temperature: 22.5, humidity: 45, noise: 1 };

  constructor(spec) {
    super({ ...spec, address: spec.address ?? 0x44 });
    this.reset();
  }

  // Its own address, so that it can stay away from the bus while it is busy. Without power it doesn't answer either.
  get address() {
    return this.isOn && !this.busy ? this.itsAddress : null;
  }

  set address(value) {}

  reset() {
    this.isOn = true;
    this.busy = false;
    this.answer = null;
    this.at = 0;
    this.beat = (this.beat ?? 0) + 1;
  }

  power(isOn) {
    this.reset();
    this.isOn = isOn;
  }

  // Becomes busy for ms, then calls done. A reset or a loss of power before that cancels it.
  wait(ms, done) {
    this.busy = true;
    this.answer = null;
    const { beat } = this;
    const finish = () => {
      if (beat !== this.beat) return;
      done();
      this.busy = false;
    };
    if (this.board?.later) this.board.later(ms * 1e6, finish);
    else finish();
  }

  measure(repeatability) {
    const { now } = this;
    const scale = Math.max(0, Number(now.noise ?? 1));
    const sigma = SHT4X_NOISE[repeatability];
    const jitter = (s) => (scale > 0 ? gaussian() * scale * s : 0);
    const t = Number(now.temperature ?? 22.5) + jitter(sigma.t);
    const rh = Math.max(0, Math.min(100, Number(now.humidity ?? 45) + jitter(sigma.rh)));
    this.answer = [...sht4xWord(sht4xTicks(((t + 45) * 65535) / 175)), ...sht4xWord(sht4xTicks(((rh + 6) * 65535) / 125))];
  }

  write(byte) {
    switch (byte) {
      case 0xfd:
      case 0xf6:
      case 0xe0:
        this.wait(SHT4X_MEASURE_MS[byte], () => this.measure(byte === 0xfd ? 'high' : byte === 0xf6 ? 'medium' : 'low'));
        break;
      case 0x39:
      case 0x32:
      case 0x2f:
      case 0x24:
      case 0x1e:
      case 0x15:
        // The heater warms the sensor, but how much depends on the board and the air flow, so the readings stay at the set values.
        this.wait(SHT4X_HEATER_MS[byte] + SHT4X_MEASURE_MS[0xfd], () => this.measure('high'));
        break;
      case 0x89: {
        const s = SHT4X_SERIAL;
        this.answer = [...sht4xWord(s >>> 16), ...sht4xWord(s & 0xffff)];
        this.at = 0;
        break;
      }
      case 0x94:
        this.beat++;
        this.wait(SHT4X_RESET_MS, () => {});
        break;
    }
  }

  start(isRead) {
    if (!isRead) return;
    this.at = 0;
    this.sending = this.answer;
    this.answer = null; // read only once
  }

  read() {
    const byte = this.sending ? (this.sending[this.at] ?? 0xff) : 0xff;
    this.at++;
    return byte;
  }

  stop() {
    this.sending = null;
  }
}

// ---- HC-SR04: ultrasonic distance sensor ---------------------------------------------------------
//
// Four pins: VCC (5 V), TRIG, ECHO, GND. A high pulse of at least 10 us on TRIG starts a measurement.
// After a short delay ECHO goes high for the time the sound needs to go to the target and back:
// 2 x distance / speed of sound. Speed of sound is 343 m/s at 20 degrees C, and changes with the temperature control.
// Below 20 mm or beyond 4000 mm, or with nothing to reflect the sound, ECHO stays high for about 38 ms, as on the real module.
// The datasheet asks for at least 60 ms between triggers.

const HCSR04_MIN_MM = 20;
const HCSR04_MAX_MM = 4000;
const HCSR04_TRIG_NS = 9_000; // 10 us, but a Pico that waits until its timer of whole microseconds is 10 further can be done almost 1 us earlier
const HCSR04_DELAY_NS = 450_000; // from the end of the trigger pulse until ECHO goes high
const HCSR04_TIMEOUT_NS = 38_000_000; // ECHO high when no echo comes back
const HCSR04_SPEED_20C = 343; // m/s at 20 degrees C
// Ruler measurements from one HC-SR04 on a flat target at 20 degrees C, 50 to 1000 mm.
// Noise is sigma = a + b x d^2 mm, as for the VL53L0X. The fit leaves out six short echoes at 1000 mm,
// probably side reflections. The error at these distances ranged from -1.2 to +7.0 mm (average +3.7 mm)
// without a steady trend, so the default offset stays at 0 mm. Set the offset control to match a unit.
const HCSR04_NOISE_BASE_MM = 0.47;
const HCSR04_NOISE_QUAD = 2.3e-6;

export class Hcsr04 {
  now = { distance: 250, offset: 0, noise: 1, temperature: 20 };
  busy = false;
  rose = null;
  beat = 0;

  attach(board, { TRIG, ECHO }) {
    this.board = board;
    this.echo = ECHO;
    board.drive(ECHO, false);
    board.watch(TRIG, (level, at) => {
      if (level === true) {
        this.rose = this.off ? null : at;
      } else if (this.rose !== null) {
        const width = at - this.rose;
        this.rose = null;
        if (width >= HCSR04_TRIG_NS && !this.busy) this.ping(board);
      }
    });
  }

  // Without power it neither listens nor answers, and it forgets what it was about to do.
  power(isOn) {
    this.off = !isOn;
    if (isOn) return;
    this.beat++;
    this.busy = false;
    this.rose = null;
    this.board.drive(this.echo, false);
  }

  set(values) {
    this.now = { ...this.now, ...values };
  }

  speed() {
    const t = Number(this.now.temperature ?? 20);
    return HCSR04_SPEED_20C + 0.606 * ((Number.isFinite(t) ? t : 20) - 20); // m/s
  }

  // The distance the echo stands for, in mm, or null if no echo comes back.
  reading() {
    const distance = Number(this.now.distance ?? 250);
    if (!(distance >= HCSR04_MIN_MM && distance <= HCSR04_MAX_MM)) return null;
    const offset = Number(this.now.offset ?? 0);
    const sigma = Math.max(0, Number(this.now.noise ?? 1)) * (HCSR04_NOISE_BASE_MM + HCSR04_NOISE_QUAD * distance * distance);
    const mm = distance + offset + (sigma > 0 ? gaussian() * sigma : 0);
    return mm > 0 ? mm : null;
  }

  ping(board) {
    if (this.off) return;
    this.busy = true;
    const { beat } = this;
    const mm = this.reading();
    // mm / speed: mm and m/s give milliseconds, so x 1e6 for ns, times 2 for the way there and back.
    const high = mm === null ? HCSR04_TIMEOUT_NS : Math.round((2 * mm * 1e6) / this.speed());
    board.later(HCSR04_DELAY_NS, () => {
      if (beat !== this.beat) return;
      board.drive(this.echo, true);
      board.later(high, () => {
        if (beat !== this.beat) return;
        board.drive(this.echo, false);
        this.busy = false;
      });
    });
  }
}
