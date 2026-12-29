// I2S of an ESP32 chip: sound from memory to an amplifier, and from a microphone to memory.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const PIECE = 0.004; // seconds of sound that go to a part at once
const SHORTEST = 20e-6; // and no less than that, nor more than MOST samples of a channel. Else a program with a mistake in its clock would keep the computer busy
const MOST = 4096;
const PLL = [0, 240e6, 160e6]; // Hz, by the number of the clock source. 0 is the crystal

const read = [ // a sample of 1 to 4 bytes from memory, as large as 32 bits allow
  (bytes, at) => bytes[at] << 24,
  (bytes, at) => (bytes[at] << 16) | (bytes[at + 1] << 24),
  (bytes, at) => (bytes[at] << 8) | (bytes[at + 1] << 16) | (bytes[at + 2] << 24),
  (bytes, at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24),
];

// One of the two directions. Their registers have the same names, with TX or RX in front.
class Way {
  at = 0; // when the piece that is on its way now is over, in ns
  frames = 0; // how long it is. A frame has one sample for each channel

  constructor(unit, name) {
    const { chip, cpu } = unit;
    const field = (what) => unit.field(`${name}_${what}`);
    Object.assign(this, { unit, chip, isOut: name === 'TX', channelsAt: unit.at(`${name}_TDM_CTRL`) });
    [this.start, this.follows, this.fills, this.isPdm, this.rightFirst] = ['START', 'SLAVE_MOD', '24_FILL_EN', 'PDM_EN', 'WS_IDLE_POL'].map(field);
    [this.source, this.whole, this.x, this.y, this.z, this.isMore] = ['CLK_SEL', 'CLKM_DIV_NUM', 'CLKM_DIV_X', 'CLKM_DIV_Y', 'CLKM_DIV_Z', 'CLKM_DIV_YN1'].map(field);
    [this.perBit, this.half, this.bits, this.last] = ['BCK_DIV_NUM', 'HALF_SAMPLE_BITS', 'BITS_MOD', 'TDM_TOT_CHAN_NUM'].map(field);
    this.over = cpu.alarm(() => {
      if (this.isOut) this.play();
      else this.record();
      this.next();
    });
    const update = field('UPDATE');
    unit.on(`${name}_CONF`, {
      write: (value) => {
        const was = this.start.value;
        cpu.regs[update.at] = value & ~update.bits; // it takes over new settings at once
        if (this.start.value === was) return;
        this.at = cpu.now;
        if (was) cpu.set(this.over, Infinity);
        else this.next();
      },
    });
  }

  // Bits in a second. The clock is divided by whole + b / a, and the registers say b / a in a roundabout way.
  get hz() {
    const [x, y, z] = [this.x, this.y, this.z].map(({ value }) => value);
    const a = (x + 1) * z + y;
    const part = z ? (this.isMore.value ? a - z : z) / a : 0;
    return (PLL[this.source.value] || this.chip.clocks.xtal) / ((this.whole.value || 256) + part) / (this.perBit.value + 1);
  }

  // Samples in a second, for each channel.
  get rate() {
    const { unit } = this;
    const other = this.isOut ? unit.rx : unit.tx;
    if (this.follows.value && unit.isShared.value && !other.follows.value) return other.rate;
    if (!this.isPdm.value) return this.hz / (2 * (this.half.value + 1));
    return this.isOut ? (this.hz * (unit.pdmFs?.value || 480)) / (64 * (unit.pdmFp?.value || 960)) : this.hz / (unit.halves?.value ? 128 : 64);
  }

  // How samples lie in memory: bytes for each, which channels have one there, and which side of the sound that is, 0 for left.
  get layout() {
    const bits = this.bits.value + 1;
    const mask = this.chip.cpu.regs[this.channelsAt] & 0xffff;
    const count = this.isPdm.value ? 2 : this.last.value + 1;
    const channels = Array.from({ length: count }, (_, n) => ({ isOn: !!((mask >> n) & 1), side: +(n >= count / 2) ^ (this.isPdm.value || this.rightFirst.value) }));
    return { size: bits > 16 && bits <= 24 && this.fills.value ? 4 : Math.ceil(bits / 8), channels, inMemory: channels.filter(({ isOn }) => isOn || (this.isOut && this.unit.skips.value)) };
  }

  // Lets the time of the next piece begin. It ends where a piece of memory does, so that the program hears of that at the right moment.
  next() {
    const { unit, chip, rate } = this;
    const { size, inMemory } = this.layout;
    const bytes = this.isOut ? chip.unit.DMA.left(unit.name) : unit.ends.value;
    const usual = Math.ceil(rate * PIECE);
    const there = Math.floor(bytes / size / inMemory.length) || usual;
    this.frames = Math.min(MOST, Math.max(Math.ceil(rate * SHORTEST), this.isOut ? Math.min(there, usual) : there));
    this.at += (this.frames * 1e9) / rate;
    chip.cpu.set(this.over, this.at);
  }

  play() {
    const { frames, unit, rate } = this;
    const { size, channels, inMemory } = this.layout;
    const bytes = unit.chip.unit.DMA.fetch(unit.name, frames * inMemory.length * size); // silence if there is nothing
    unit.look();
    if (!unit.speakers.length) return;
    let samples;
    if (size === 2 && inMemory.length === 2 && channels.every(({ isOn, side }, n) => isOn && side === n)) samples = new Int16Array(bytes.buffer);
    else {
      samples = new Int32Array(2 * frames);
      for (let i = 0, at = 0; i < frames; i++) {
        let value = 0;
        for (const channel of channels) {
          const isThere = inMemory.includes(channel);
          if (channel.isOn) value = read[size - 1](bytes, at);
          else if (!unit.copies.value) value = 0; // a channel that is off is silent, or says the same as the one before
          if (isThere) at += size;
          samples[2 * i + channel.side] = value;
        }
      }
    }
    unit.chip.traffic.i2s++;
    for (const { port } of unit.speakers) port.play(samples, rate);
  }

  record() {
    const { frames, unit, rate } = this;
    const { size, inMemory } = this.layout;
    const samples = size > 2 ? new Int32Array(2 * frames) : new Int16Array(2 * frames);
    unit.look();
    const ports = this.isPdm.value ? unit.pdms : unit.microphones;
    for (const { port } of ports) port.record(samples, rate);
    if (ports.length) unit.chip.traffic.i2s++;
    const bytes = new Uint8Array(frames * inMemory.length * size);
    const shift = size > 2 ? 32 - 8 * size : 16 - 8 * size;
    let at = 0;
    for (let i = 0; i < frames; i++) {
      for (const { side } of inMemory) for (let k = 0, value = samples[2 * i + side] >> shift; k < size; k++, value >>= 8) bytes[at++] = value;
    }
    const part = unit.ends.value || bytes.length; // the program wants to hear of each so many bytes
    for (let from = 0; from < bytes.length; from += part) unit.chip.unit.DMA.give(unit.name, bytes.subarray(from, from + part));
  }
}

export class I2s extends Unit {
  version = -1; // of the pin matrix when it was last looked at
  speakers = []; // the parts on the pins that this unit is connected to
  microphones = [];
  pdms = [];

  constructor(chip, name) {
    super(chip, name);
    this.flags = new Flags(this);
    [this.isShared, this.skips, this.copies, this.ends] = ['SIG_LOOPBACK', 'TX_TDM_SKIP_MSK_EN', 'TX_CHAN_EQUAL', 'RX_EOF_NUM'].map((field) => this.field(field));
    [this.pdmFs, this.pdmFp, this.halves] = ['TX_PDM_FS', 'TX_PDM_FP', 'RX_PDM_SINC_DSR_16_EN'].map((field) => (this.has(field) ? this.field(field) : null)); // not every unit has a filter for PDM
    this.tx = new Way(this, 'TX');
    this.rx = new Way(this, 'RX');
    const idle = this.field('TX_IDLE');
    this.on('STATE', { read: () => ((idle.value = +!this.tx.start.value), this.cpu.regs[idle.at]) });
  }

  // A microphone may get its clock from the sending side, if both share their wires.
  look() {
    const { GPIO: gpio } = this.chip.unit;
    if (this.version === gpio.version) return;
    this.version = gpio.version;
    const signal = (what) => gpio.signals[`${this.name}${what}`];
    const gets = (what, pin) => gpio.isOn(signal(`O_${what}`), pin) || gpio.isOn(signal(`I_${what}`), pin);
    const { i2s, pdm } = this.chip.ports;
    const from = gpio.pinOf(signal('I_SD'));
    const clocked = i2s.filter(({ BCLK, WS }) => gets('BCK', BCLK) && gets('WS', WS));
    this.speakers = clocked.filter(({ DATA, port }) => port.play && gpio.isOn(signal('O_SD'), DATA));
    this.microphones = clocked.filter(({ DATA, port }) => port.record && DATA === from);
    this.pdms = pdm.filter(({ CLK, DATA }) => gets('WS', CLK) && DATA === from);
  }

  reset() {
    super.reset();
    for (const { over } of [this.tx, this.rx]) this.cpu.set(over, Infinity);
  }
}
