// What only the first ESP32 has: DPORT, the table that shows the flash and the PSRAM to the program, and its SHA.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { KINDS } from './sha.js';
import { Clocks, Efuse, resetsUnits } from './system.js';
import { Unit } from './unit.js';

// Clocks and resets of everything, the switch of the second core, and the orders for the caches.
export class Dport extends Clocks {
  constructor(chip, name) {
    super(chip, name);
    this.clockFrom(this.fieldOf('RTC_CNTL', 'SOC_CLK_SEL'), this.fieldOf('APB_CTRL', 'PRE_DIV_CNT'), this.field('CPUPERIOD_SEL'));
    this.secondCore(...['APPCPU_RESETTING', 'APPCPU_CLKGATE_EN', 'APPCPU_RUNSTALL'].map((field) => this.field(field)));
    resetsUnits(this, ['PERIP_RST_EN']);
    const PERI_RST_EN = this.at('PERI_RST_EN');
    const { regs } = this.cpu;
    this.on('PERI_RST_EN', { write: (value) => (value & ~regs[PERI_RST_EN] & 4 && chip.unit.RSA.reset(), (regs[PERI_RST_EN] = value)) }); // the register file has no names for its bits
    for (const core of ['PRO', 'APP']) this.atOnce(`${core}_CACHE_FLUSH_ENA`, `${core}_CACHE_FLUSH_DONE`); // what a cache has is never outdated here
  }

  reset() {
    super.reset();
    for (const core of ['PRO', 'APP']) this.field(`${core}_CACHE_STATE`).value = 1; // nothing to do
  }
}

// The boot ROM lets it read all bits again, and starts the chip once more if that takes no time.
export class EfuseReader extends Efuse {
  static LAYOUT = { CONF: 0xfc, CMD: 0x104 };

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const CMD = this.at('CMD');
    const done = cpu.alarm(() => (cpu.regs[CMD] = 0));
    this.on('CMD', { write: (value) => ((cpu.regs[CMD] = value), cpu.set(done, cpu.now + 1000)) });
  }
}

const NONE = 0x100; // in an entry: nothing is there

// Each entry is a page. Which entries are for which addresses is in `windows` in chips.js. Each core has a table of its own, but every program keeps both the same,
// so only that of the first one counts here.
export class FlashTable extends Unit {
  static LAYOUT = { ENTRY: { offset: 0, row: [0, 2048, 4] } };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    this.on('ENTRY', {
      write: (value, n) => {
        if (regs[this.base + n] === value) return;
        regs[this.base + n] = value;
        this.show(n);
      },
    });
  }

  show(n) {
    const { chip, cpu } = this;
    const { first, at, size, rights, memory: name } = chip.map.flash.windows.find(({ first, count }) => n >= first && n < first + count) ?? {};
    if (!name) return;
    const entry = cpu.regs[this.base + n];
    const [memory, from] = [chip[name], (entry & 0xff) * size];
    const isThere = !(entry & NONE) && from < (memory?.length ?? 0);
    cpu.map(at + (n - first) * size, size, isThere ? memory.byteOffset + from : 0, isThere ? rights : '');
  }

  reset() {
    super.reset();
    this.cpu.regs.fill(NONE, this.base, this.base + 2048);
    for (let n = 0; n < 2048; n++) this.show(n);
  }
}

// It has its registers once for each kind of SHA, and shows a digest only when the program asks for it, where the text was. The program turns the bytes of each word around.
export class ShaByKind extends Unit {
  static LAYOUT = { TEXT: 0, 'START#': { offset: 0x80, row: [0, 4, 0x10] }, 'CONTINUE#': { offset: 0x84, row: [0, 4, 0x10] }, 'LOAD#': { offset: 0x88, row: [0, 4, 0x10] } };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const units = [0, 2, 3, 4].map((kind) => ({ ...KINDS[kind], digest: null })); // SHA-1, 256, 384 and 512
    const add = (unit, digest) => (unit.digest = unit.run(Array.from(regs.subarray(this.base, this.base + unit.words)), digest));
    this.on('START#', { write: (value, n) => add(units[n], units[n].start) });
    this.on('CONTINUE#', { write: (value, n) => add(units[n], units[n].digest ?? units[n].start) });
    this.on('LOAD#', { write: (value, n) => units[n].digest?.forEach((word, i) => (regs[this.base + i] = word)) });
  }
}
