// What the chips from the ESP32-C6 on have in the place of SYSTEM, RTC_CNTL and EXTMEM.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { slowDog } from './timers.js';
import { Flags, Unit } from './unit.js';

const HIGH = 2 ** 32;
const RESETS = 2; // the bit that resets a unit, in its register in PCR
const UNITS = {
  UART0: 'UART0', UART1: 'UART1', I2C0: 'I2C0', I2C: 'I2C0', I2C1: 'I2C1', RMT: 'RMT', LEDC: 'LEDC', TIMERGROUP0: 'TIMG0', TIMERGROUP1: 'TIMG1', SYSTIMER: 'SYSTIMER', SARADC: 'APB_SARADC', USB_DEVICE: 'USB_DEVICE', GDMA: 'DMA', SPI2: 'SPI2',
  SHA: 'SHA', AES: 'AES', RSA: 'RSA', I2S: 'I2S0', TWAI0: 'TWAI0', TWAI1: 'TWAI1', PCNT: 'PCNT', PWM: 'MCPWM0',
};

// All clocks and resets.
export class Pcr extends Unit {
  constructor(chip, name) {
    super(chip, name);
    chip.system = this;
    const { regs } = this.cpu;
    // Which clock a unit gets: one of its sources, divided.
    this.feeds = Object.fromEntries(Object.entries(chip.map.clocks.units).map(([register, sources]) => {
      const names = this.block.fieldsOf(register);
      const [select, whole, a, b] = ['_SEL', '_DIV_NUM', '_DIV_A', '_DIV_B'].map((end) => names.find((field) => field.endsWith(end))).map((field) => (field ? this.field(`${register}.${field}`) : { value: 0 }));
      return [register, { sources, select, whole, a, b }];
    }));
    for (const register of ['SYSCLK_CONF', 'CPU_FREQ_CONF']) this.on(register, { write: (value) => ((regs[this.at(register)] = value), this.setClock()) });
    for (const [register, unit] of [['TIMERGROUP0_TIMER_CLK_CONF', 'TIMG0'], ['TIMERGROUP1_TIMER_CLK_CONF', 'TIMG1']]) {
      if (!this.has(register)) continue;
      const at = this.at(register);
      this.on(register, {
        write: (value) => {
          chip.unit[unit]?.beforeClock?.();
          regs[at] = value;
          chip.unit[unit]?.afterClock?.();
        },
      });
    }
    if (this.has('BUS_CLK_UPDATE')) this.on('BUS_CLK_UPDATE', { write: () => {} }); // some chips take over new clocks on this order. Here they always do at once
    for (const [start, unit] of Object.entries(UNITS)) {
      if (!this.has(`${start}_CONF`)) continue;
      const at = this.at(`${start}_CONF`);
      this.on(`${start}_CONF`, {
        write: (value) => {
          const starts = value & ~regs[at] & RESETS;
          regs[at] = value;
          if (starts) chip.unit[unit]?.reset();
        },
      });
    }
  }

  // The clock of a unit in Hz. register: the one here in which the program chooses it.
  hz(register) {
    const { sources, select, whole, a, b } = this.feeds[register];
    const [low, high] = [Math.min(a.value, b.value), Math.max(a.value, b.value)]; // a fraction below 1. In some units a is above the line, in others b
    return (sources[select.value] || this.chip.clocks.xtal) / (whole.value + 1 + (low ? low / high : 0));
  }

  // The clock of the processor comes from one of three sources, and is divided twice.
  setClock() {
    const { cpu, chip } = this;
    const source = this.field('SOC_CLK_SEL').value;
    const kind = !this.has('CPU_HS_DIV_NUM') ? '' : source === 1 ? 'HS_' : 'LS_'; // some chips have two dividers, for the fast source and for the slow ones
    const by = (field) => (this.has(field) ? this.field(field).value + 1 : 1);
    const force120 = source === 1 && this.has('CPU_HS_120M_FORCE') && this.field('CPU_HS_120M_FORCE').value && !this.field('CPU_HS_DIV_NUM').value;
    const hz = force120 ? 120e6 : chip.map.clocks.cpu[source] / (by(`SYSCLK_CONF.${kind}DIV_NUM`) * by(`CPU_FREQ_CONF.CPU_${kind}DIV_NUM`));
    if (hz !== cpu.hz) cpu.hz = hz;
  }

  holds() {
    return false;
  }

  reset() {
    super.reset();
    this.setClock();
  }
}

// Interrupts that the program causes itself. The operating system changes tasks with them.
export class IntPri extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const at = this.at('CPU_INTR_FROM_CPU_#');
    this.on('CPU_INTR_FROM_CPU_#', { write: (value, n) => ((this.cpu.regs[at + n] = value), chip.interrupt(chip.source(`FROM_CPU_INTR${n}`), !!(value & 1))) });
  }
}

const HELD = 0x86; // a program holds the processor with this number, so that it doesn't happen by mistake
const [BY_EXT1, BY_PIN, BY_TIMER, BY_SERIAL] = [2, 4, 0x10, 0x40]; // what may end a sleep, and has
const [REJECTED, WOKEN] = [1 << 30, 1 << 31]; // interrupts

// Sleep, and around it the small units that stay on: why the chip started, restarts by the program, a clock and an alarm.
export class Pmu extends Unit {
  asleep = null; // { since, isDeep, cutsPins } while the chip sleeps

  constructor(chip, name) {
    super(chip, name);
    chip.rtc = this;
    const { cpu } = this;
    const { regs } = cpu;
    const [aon, start, timer] = ['LP_AON', 'LP_CLKRST', 'LP_TIMER'].map((other) => new Unit(chip, other));
    this.flags = new Flags(this, { st: 'HP_INT_ST', ena: 'HP_INT_ENA', clr: 'HP_INT_CLR' });

    this.cores = [{ cause: start.field('RESET_CAUSE.RESET_CAUSE') }];
    const [all, one] = [aon.field('HPSYS_SW_RESET'), aon.field('CPU_CORE0_SW_RESET')];
    this.isHeld = aon.field('CPU_CORE0_SW_STALL');
    aon.on('SYS_CFG', { write: (value) => ((regs[all.at] = value & ~all.bits), all.of(value) && chip.restart(3)) });
    aon.on('CPUCORE0_CFG', {
      write: (value) => {
        regs[one.at] = value & ~one.bits;
        if (one.of(value)) chip.restart(0xc);
        chip.settleCores();
      },
    });
    if (aon.has('GPIO_HOLD0')) {
      const at = aon.at('GPIO_HOLD0');
      aon.on('GPIO_HOLD0', {
        write: (value) => {
          regs[at] = value;
          for (let n = 0; n < Math.min(32, chip.unit.GPIO.count); n++) chip.unit.GPIO.keep(n, ((value >>> n) & 1) === 1);
        },
      });
    }
    if (aon.has('EXT_WAKEUP_CNTL')) {
      this.ext = aon.fields('EXT_WAKEUP_CNTL', { status: 'EXT_WAKEUP_STATUS', clear: 'EXT_WAKEUP_STATUS_CLR', sel: 'EXT_WAKEUP_SEL', lv: 'EXT_WAKEUP_LV' });
      const at = aon.at('EXT_WAKEUP_CNTL');
      aon.on('EXT_WAKEUP_CNTL', {
        write: (value) => {
          const kept = this.ext.clear.of(value) ? 0 : this.ext.status.value;
          regs[at] = (value & ~(this.ext.clear.bits | this.ext.status.bits)) | kept;
        },
      });
    }

    const update = timer.field('MAIN_TIMER_UPDATE');
    timer.on('UPDATE', {
      write: (value) => {
        if (!update.of(value)) return;
        const ticks = Math.floor((cpu.now * chip.clocks.slow[0]) / 1e9);
        regs[timer.at('MAIN_BUF0_LOW')] = ticks % HIGH;
        regs[timer.at('MAIN_BUF0_HIGH')] = ticks / HIGH;
      },
    });
    this.alarm = { isOn: timer.field('MAIN_TIMER_TAR_EN0'), high: timer.field('MAIN_TIMER_TAR_HIGH0'), low: timer.at('TAR0_LOW') };
    timer.flags = new Flags(timer, { source: 'LP_RTC_TIMER' });
    this.morning = cpu.alarm(() => (timer.flags.raise(WOKEN), this.wake(BY_TIMER)));
    for (const register of ['TAR0_LOW', 'TAR0_HIGH']) timer.on(register, { write: (value) => ((regs[timer.at(register)] = value), this.arm()) });

    const sleep = this.field('SLEEP_REQ');
    this.on('SLP_WAKEUP_CNTL0', { write: (value) => sleep.of(value) && this.sleep() });
    [this.mayWake, this.hasWoken, this.rejectCause] = [this.at('SLP_WAKEUP_CNTL2'), this.at('SLP_WAKEUP_STATUS0'), this.at('SLP_WAKEUP_STATUS1')];
    [this.rejectEn, this.rejectMask] = [this.maybe('SLP_REJECT_EN'), this.maybe('SLEEP_REJECT_ENA')];
    if (this.has('SLP_REJECT_CAUSE_CLR')) {
      const clearReject = this.field('SLP_REJECT_CAUSE_CLR');
      this.on('SLP_WAKEUP_CNTL4', {
        write: (value) => {
          regs[clearReject.at] = value & ~clearReject.bits;
          if (clearReject.of(value)) regs[this.rejectCause] = 0;
        },
      });
    }
  }

  holds() {
    return this.asleep !== null || this.isHeld.value === HELD;
  }

  arm() {
    const { alarm: { isOn, high, low }, cpu, chip } = this;
    const ticks = high.value * HIGH + cpu.regs[low];
    cpu.set(this.morning, isOn.value ? Math.max(cpu.now, (ticks * 1e9) / chip.clocks.slow[0]) : Infinity);
  }

  // Which pins have the level just now that may wake the chip, as bits of SLP_WAKEUP_CNTL2.
  pinsThatWake(isDeep) {
    const { GPIO: gpio } = this.chip.unit;
    const wanted = this.cpu.regs[this.mayWake];
    let causes = 0;
    if (wanted & BY_EXT1 && this.ext) {
      const [sel, lv] = [this.ext.sel.value, this.ext.lv.value];
      let pins = 0;
      for (let n = 0; n < 8; n++) if ((sel >> n) & 1 && gpio.lines[n] === ((lv >> n) & 1)) pins |= 1 << n;
      if (pins) {
        this.ext.status.value = pins;
        causes |= BY_EXT1;
      }
    }
    if (wanted & BY_PIN && !isDeep && gpio.wakesChip()) causes |= BY_PIN;
    return causes;
  }

  // A light sleep goes on where it was, a deep one ends with a restart.
  sleep() {
    const { cpu, chip } = this;
    const isDeep = !!this.field('HP_SLEEP_PD_TOP_PD_EN').value;
    const now = this.pinsThatWake(isDeep);
    if (this.rejectEn.value && (now & this.rejectMask.value)) {
      cpu.regs[this.rejectCause] = now;
      return this.flags.raise(REJECTED);
    }
    this.asleep = { since: cpu.now, isDeep, cutsPins: isDeep };
    chip.pause();
    if (isDeep) chip.unit.GPIO.settleAll();
    cpu.cut(cpu.now);
    if (now) this.wake(now);
  }

  // Text comes over a serial port of a chip that sleeps.
  hears(port) {
    const cause = port < 2 ? BY_SERIAL << port : 0;
    if (!this.asleep.isDeep && this.cpu.regs[this.mayWake] & cause) this.wake(cause);
  }

  wake(cause) {
    const { cpu, chip, asleep } = this;
    if (!asleep || !(cpu.regs[this.mayWake] & cause)) return;
    this.asleep = null;
    cpu.regs[this.hasWoken] = cause;
    if (asleep.isDeep) {
      cpu.set(this.morning, Infinity);
      chip.unit.LP_WDT?.resume?.();
      return chip.restart(5);
    }
    chip.resume(cpu.now - asleep.since);
    this.flags.raise(WOKEN);
  }

  reset() {
    super.reset();
    this.asleep = null;
    this.chip.unit.GPIO.letGo();
    this.arm();
  }
}

// The watchdog that also runs while the chip sleeps.
export class LpDog extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const end = this.has('INT_ST_RTC') ? '_RTC' : '';
    this.flags = new Flags(this, { st: `INT_ST${end}`, ena: `INT_ENA${end}`, clr: `INT_CLR${end}` });
    this.dog = slowDog(this, [0, 1, 2, 3].map((n) => this.at('CONFIG#', n)), this.field('INT_RAW.LP_WDT_INT_RAW').bits, this.has('WDTFEED') ? 'WDTFEED' : 'FEED');
  }

  reset() {
    super.reset();
    this.dog.feed();
  }
}

// SPI0, through which the cache reads the flash. It has the table that says which part of the flash the program sees where. What is in the flash is always up
// to date here, so there is nothing to fetch and nothing to forget, and an order to the cache to do so is done at once.
export class FlashMap extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const { pages, windows, valid, cache } = chip.map.flash;
    Object.assign(this, { windows, valid, entries: new Uint32Array(pages), size: this.field('MMU_PAGE_SIZE') });
    const [WHICH, SIZE] = [this.at('MMU_ITEM_INDEX'), this.at('MMU_POWER_CTRL')];
    this.on('MMU_ITEM_CONTENT', {
      write: (value) => {
        const page = regs[WHICH] % pages;
        if (this.entries[page] === value) return;
        this.entries[page] = value;
        this.show(page);
      },
      read: () => this.entries[regs[WHICH] % pages],
    });
    this.on('MMU_POWER_CTRL', {
      write: (value) => {
        const isSame = this.size.of(value) === this.size.value;
        if (!isSame) this.hide();
        regs[SIZE] = value;
        if (!isSame) this.showAll();
      },
    });
    // Registers of the cache with an order, its bits, and the bit that says that it is done. A freeze lasts as long as its bit is there.
    for (const [offset, order, done] of cache.orders) {
      const at = cpu.index(cache.at + offset);
      cpu.hook(at, { write: (value) => (regs[at] = value & ~order), read: () => regs[at] | done });
    }
    const [offset, freeze, frozen] = cache.freeze;
    const FREEZE = cpu.index(cache.at + offset);
    cpu.hook(FREEZE, { write: (value) => (regs[FREEZE] = value & freeze ? value | frozen : value & ~frozen) });
  }

  get step() {
    return 0x10000 >> this.size.value;
  }

  show(page) {
    const { cpu, chip: { flash }, step, valid } = this;
    const entry = this.entries[page];
    const from = (entry & (valid - 1)) * step;
    const isThere = !!(entry & valid) && from < flash.length;
    for (const [address, rights] of this.windows) cpu.map(address + page * step, step, flash.byteOffset + from, isThere ? rights : '');
  }

  showAll() {
    for (let page = 0; page < this.entries.length; page++) this.show(page);
  }

  hide() {
    for (const [address] of this.windows) this.cpu.map(address, this.entries.length * this.step, 0, '');
  }

  reset() {
    this.hide();
    super.reset();
    this.entries.fill(0);
  }
}
