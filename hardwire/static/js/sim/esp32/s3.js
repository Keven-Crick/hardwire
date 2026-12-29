// What the ESP32-S3 has of its own.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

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
