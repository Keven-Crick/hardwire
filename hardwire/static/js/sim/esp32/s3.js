// What the ESP32-S3 has of its own.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { System } from './system.js';
import { Unit } from './unit.js';

// Clocks and resets, and the switch of the second processor core.
export class SystemS3 extends System {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const CONTROL = this.at('CORE_1_CONTROL_0');
    [this.isReset, this.hasClock, this.isStalled] = ['RESETING', 'CLKGATE_EN', 'RUNSTALL'].map((field) => this.field(`CORE_1_CONTROL_0.CONTROL_CORE_1_${field}`));
    this.on('CORE_1_CONTROL_0', {
      write: (value) => {
        const wasReset = this.isReset.value;
        cpu.regs[CONTROL] = value;
        if (wasReset && !this.isReset.value) chip.startCore(1);
        else chip.settleCores();
      },
    });
  }

  holds(core) {
    return core === 1 && !!(this.isReset.value || !this.hasClock.value || this.isStalled.value);
  }
}

// The ADC as a program uses it for single values, and the temperature sensor.
export class Sens extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    for (const n of [1, 2]) {
      const register = `SAR_MEAS${n}_CTRL2`;
      const at = this.at(register);
      const [data, done, start, pads] = [`MEAS${n}_DATA_SAR`, `MEAS${n}_DONE_SAR`, `MEAS${n}_START_SAR`, `SAR${n}_EN_PAD`].map((field) => this.field(field));
      const attenuation = this.at(`SAR_ATTEN${n}`);
      const finish = cpu.alarm(() => {
        const channel = 31 - Math.clz32(pads.value); // -1: none, to measure what the ADC itself adds. That is nothing here
        data.value = channel < 0 ? 0 : chip.unit.APB_SARADC.read(n, channel, (regs[attenuation] >>> (channel * 2)) & 3);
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
    const degrees = this.field('SAR_TSENS_OUT');
    this.on('SAR_TSENS_CTRL', { read: () => ((degrees.value = chip.unit.APB_SARADC.degrees()), regs[degrees.at]) });
  }

  reset() {
    super.reset();
    this.field('SAR_TSENS_READY').value = 1;
  }
}

// Two caches, one for instructions and one for data, and a table of 512 pages that says which part of the flash or the PSRAM the program sees where.
export class CacheS3 extends Unit {
  // Registers with an order, its bits, and the bit that says that it is done. It always is at once: there is nothing to fetch and nothing to forget.
  static ORDERS = [
    [0x1c, 3, 4], [0x28, 7, 8], [0x34, 1, 2], [0x40, 1, 2], [0x4c, 0, 8], // data: lock, sync, occupy, preload, autoload
    [0x7c, 3, 4], [0x88, 1, 2], [0x94, 1, 2], [0xa0, 0, 8], // instructions: lock, sync, preload, autoload
  ];

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    for (const [offset, order, done] of CacheS3.ORDERS) {
      const at = this.base + offset / 4;
      cpu.hook(at, { write: (value) => (regs[at] = (value & ~order) | done), read: () => regs[at] | done });
    }
    for (const kind of ['DCACHE', 'ICACHE']) {
      const [at, freeze, frozen] = [this.at(`${kind}_FREEZE`), this.field(`${kind}_FREEZE.ENA`), this.field(`${kind}_FREEZE.DONE`)];
      cpu.hook(at, { write: (value) => (regs[at] = freeze.of(value) ? value | frozen.bits : value & ~frozen.bits) });
    }
    const { table, windows } = chip.map.flash;
    Object.assign(this, { windows, ...table, table: cpu.index(table.at) });
    cpu.hook(this.table, {
      write: (value, i) => {
        if (regs[i] === value) return;
        regs[i] = value;
        this.show(i - this.table);
      },
    }, this.pages);
  }

  // Each page is 64 KB.
  show(page) {
    const { cpu, chip, none, psram } = this;
    const entry = cpu.regs[this.table + page];
    const memory = entry & psram ? chip.psram : chip.flash;
    const from = (entry & (none - 1)) * 0x10000;
    const isThere = !(entry & none) && from < (memory?.length ?? 0);
    for (const [address, rights] of this.windows) cpu.map(address + page * 0x10000, 0x10000, isThere ? memory.byteOffset + from : 0, !isThere ? '' : entry & psram ? `${rights}w` : rights);
  }

  reset() {
    super.reset();
    this.field('CACHE_STATE.ICACHE_STATE').value = this.field('CACHE_STATE.DCACHE_STATE').value = 1; // nothing to do
    this.cpu.regs.fill(this.none, this.table, this.table + this.pages);
    for (let page = 0; page < this.pages; page++) this.show(page);
  }
}

// The pads of GPIO0 to GPIO21 have a second set of switches, which stays on while the chip sleeps. A program pulls the pin of a button up there, so that the button can wake the chip.
export class LowPads extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const row = (register, count) => Array.from({ length: count }, (_, n) => this.at(register, n));
    this.pads = [...row('TOUCH_PAD#', 15), ...['XTAL_32P_PAD', 'XTAL_32N_PAD', 'PAD_DAC1', 'PAD_DAC2'].map((register) => this.at(register)), ...row('RTC_PAD#', 3)];
    [this.up, this.down] = ['RUE', 'RDE'].map((field) => this.field(`TOUCH_PAD#.${field}`).bits); // the others have them at the same place
    this.pads.forEach((at, n) => {
      cpu.hook(at, {
        write: (value) => {
          const changed = cpu.regs[at] ^ value;
          cpu.regs[at] = value;
          if (changed & (this.up | this.down)) chip.unit.GPIO.connect(n);
        },
      });
    });
  }

  // true: up, false: down, null: neither.
  pull(n) {
    const value = this.cpu.regs[this.pads[n]];
    return value & this.up ? true : value & this.down ? false : null;
  }
}
