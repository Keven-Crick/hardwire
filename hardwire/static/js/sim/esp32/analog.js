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

  // Unit 1 or 2 -> 0 to 4095
  read(unit, channel, attenuation) {
    const { pins, reads2000, errors } = this.chip.map.adc;
    const number = pins[unit - 1]?.[channel];
    if (number === undefined) return 0;
    const pin = this.chip.pinAt[number];
    if (pin) this.chip.sample(pin.name);
    const true_ = (this.volts.get(number) ?? 0) * 1000;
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

// Single values, as the C3 does them. The S3 has another unit for that, see Sens in s3.js.
export class Adc extends Converters {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this);
    const [start, channel, attenuation] = ['SARADC_ONETIME_START', 'SARADC_ONETIME_CHANNEL', 'SARADC_ONETIME_ATTEN'].map((field) => this.field(field));
    const units = [1, 2].map((n) => ({ n, isOn: this.field(`SARADC${n}_ONETIME_SAMPLE`), data: this.at(`SAR${n}DATA_STATUS`), done: this.field(`APB_SARADC${n}_DONE_INT_RAW`) }));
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
    const out = this.field('TSENS_OUT');
    this.on('APB_TSENS_CTRL', { read: () => ((out.value = this.degrees()), regs[out.at]) });
  }
}
