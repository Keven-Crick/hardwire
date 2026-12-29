// The analog inputs of an ESP32 chip, and its temperature sensor.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const TIME = 12_000; // ns that a conversion takes
const OFFSETS = { 5: -2, 7: -1, 15: 0, 11: 1, 10: 2 }; // of the temperature sensor, by what its converter is set to

// What the converters make of the voltage on a pin. It isn't linear, and reads 4095 long before the supply voltage, as the real one. A program that
// takes the calibration of the chip into account, for example with analogReadMilliVolts, gets the right voltage.
export class Converters extends Unit {
  volts = new Map(); // number of the GPIO -> volts

  constructor(chip, name) {
    super(chip, name);
    chip.converters = this;
  }

  // Unit 1 or 2 -> 0 to 4095
  read(unit, channel, attenuation) {
    const { pins, reads2000, errors, bends } = this.chip.map.adc;
    const number = pins[unit - 1]?.[channel];
    if (number === undefined) return 0;
    const pin = this.chip.pinAt[number];
    if (pin) this.chip.sample(pin.name);
    const true_ = (this.volts.get(number) ?? 0) * 1000;
    const bend = attenuation === 3 ? (bends?.[unit - 1] ?? []) : [];
    const i = bend.findLastIndex((from) => from <= true_);
    if (i >= 0) return i === bend.length - 1 ? 4095 : Math.round(2880 + 64 * (i + (true_ - bend[i]) / (bend[i + 1] - bend[i])));
    let millivolts = true_; // what the calibration makes of the reading, before it takes away its error
    for (let i = 0; i < 6; i++) millivolts = true_ + errors[attenuation].reduce((sum, factor, power) => sum + factor * millivolts ** power, 0);
    return Math.min(4095, Math.max(0, Math.round((millivolts * 2000) / reads2000[attenuation])));
  }

  // What the temperature sensor reads.
  degrees() {
    const { temperature, unit } = this.chip;
    return (temperature + 27.88 * (OFFSETS[unit.I2C_ANA_MST.values.get(0x669) & 15] ?? 0) + 20.52) / 0.4386;
  }
}

// Single values, as the C3 and the chips after it do them.
export class Adc extends Converters {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this);
    const [start, channel, attenuation] = ['SARADC_ONETIME_START', 'SARADC_ONETIME_CHANNEL', 'SARADC_ONETIME_ATTEN'].map((field) => this.field(field));
    const units = [1, 2].filter((n) => this.has(`SARADC${n}_ONETIME_SAMPLE`)).map((n) => ({ n, isOn: this.field(`SARADC${n}_ONETIME_SAMPLE`), data: this.at(`SAR${n}DATA_STATUS`), done: this.field(`APB_SARADC${n}_DONE_INT_RAW`) }));
    const done = cpu.alarm(() => {
      for (const unit of units) {
        if (!unit.isOn.value) continue;
        regs[unit.data] = this.read(unit.n, channel.value, attenuation.value) | (channel.value << 13);
        this.flags.raise(unit.done.bits);
      }
    });
    this.on('ONETIME_SAMPLE', {
      write: (value) => {
        const starts = start.of(value) && !start.value;
        regs[start.at] = value;
        if (starts) cpu.set(done, cpu.now + TIME);
      },
    });
    this.on('INT_RAW', {
      read: () => {
        if (done.at < Infinity) cpu.hurry(done);
        return regs[this.flags.raw];
      },
    });
    if (this.has('TSENS_OUT')) {
      const out = this.field('TSENS_OUT');
      this.on('APB_TSENS_CTRL', { read: () => ((out.value = this.degrees()), regs[out.at]) });
    }
  }
}

// Single values, as the Xtensa chips do them, and the temperature sensor.
export class Sens extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const { converters } = chip;
    for (const n of [1, 2]) {
      const register = this.has(`SAR_MEAS${n}_CTRL2`) ? `SAR_MEAS${n}_CTRL2` : `SAR_MEAS_START${n}`;
      const at = this.at(register);
      const [data, done, start, pads] = [`MEAS${n}_DATA_SAR`, `MEAS${n}_DONE_SAR`, `MEAS${n}_START_SAR`, `SAR${n}_EN_PAD`].map((field) => this.field(field));
      const attenuation = this.at(`SAR_ATTEN${n}`);
      const [turnsBack, width] = [this.maybe(`SAR${n}_DATA_INV`), this.maybe(`SAR${n}_BIT_WIDTH`)];
      const { isTurned } = chip.map.adc; // the first ESP32 counts down from 4095 unless the program turns that back, and can give fewer than 12 bits
      const finish = cpu.alarm(() => {
        const channel = 31 - Math.clz32(pads.value); // -1: none, to measure what the ADC itself adds. That is nothing here
        const value = channel < 0 ? 0 : converters.read(n, channel, (regs[attenuation] >>> (channel * 2)) & 3);
        data.value = !isTurned ? value : (turnsBack.value ? value : 4095 - value) >> (3 - width.value);
        done.value = 1;
      });
      const answer = data.bits | done.bits;
      this.on(register, {
        write: (value) => {
          const starts = start.of(value) && !start.value;
          regs[at] = (value & ~answer) | (starts ? 0 : regs[at] & answer);
          if (starts) cpu.set(finish, cpu.now + 12_000);
        },
        read: () => {
          if (finish.at < Infinity) cpu.hurry(finish); // the program waits for the result
          return regs[at];
        },
      });
    }
    if (this.has('SAR_TSENS_OUT')) {
      const degrees = this.field('SAR_TSENS_OUT');
      this.on('SAR_TSENS_CTRL', { read: () => ((degrees.value = converters.degrees()), regs[degrees.at]) });
    } else {
      const [degrees, done] = ['TSENS_OUT', 'TSENS_RDY_OUT'].map((field) => this.field(field)); // in Fahrenheit
      this.on('SAR_SLAVE_ADDR3', { read: () => ((degrees.value = chip.temperature * 1.8 + 32), regs[degrees.at] | done.bits) });
    }
  }

  reset() {
    super.reset();
    if (this.has('SAR_TSENS_READY')) this.field('SAR_TSENS_READY').value = 1;
  }
}
