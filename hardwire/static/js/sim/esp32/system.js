// Interrupts, clocks, power and resets of an ESP32 chip, and the small units around them.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Watchdog } from './timers.js';
import { Flags, Unit } from './unit.js';

const HIGH = 2 ** 32;

// Connects the interrupts of all units to the lines of a processor core. Each core has one of these.
export class Interrupts extends Unit {
  active = new Set(); // numbers of the interrupts that are up
  lines = 0;

  // The first registers say for each interrupt which line it goes to, and `status` which of them are up.
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { sources, status } = chip.map.interrupts;
    Object.assign(this, { core: +name.at(-1), status: this.at(status) });
    chip.matrix.push(this);
    cpu.hook(this.base, { write: (value, i) => ((cpu.regs[i] = value & 31), this.update()) }, sources);
  }

  set(source, isUp) {
    if (isUp === this.active.has(source)) return;
    if (isUp) this.active.add(source);
    else this.active.delete(source);
    this.cpu.regs[this.status + (source >> 5)] ^= 1 << (source & 31);
    this.update();
  }

  update() {
    let lines = 0;
    for (const source of this.active) lines |= 1 << this.cpu.regs[this.base + source];
    if (lines === this.lines) return;
    this.lines = lines;
    this.tell();
  }

  tell() {
    this.cpu.core.lines(this.core, this.lines);
  }

  reset() {
    super.reset();
    this.active.clear();
    this.lines = 0;
  }
}

// Which unit a program resets with a bit of PERIP_RST_EN0 or PERIP_RST_EN1.
const RESETS = {
  UART_RST: 'UART0', UART1_RST: 'UART1', UART2_RST: 'UART2', SPI2_RST: 'SPI2', SPI3_RST: 'SPI3', I2C_EXT0_RST: 'I2C0', I2C_EXT1_RST: 'I2C1', RMT_RST: 'RMT', LEDC_RST: 'LEDC', TIMERGROUP_RST: 'TIMG0', TIMERGROUP1_RST: 'TIMG1',
  SYSTIMER_RST: 'SYSTIMER', APB_SARADC_RST: 'APB_SARADC', USB_DEVICE_RST: 'USB_DEVICE', DMA_RST: 'DMA', CRYPTO_SHA_RST: 'SHA', I2S0_RST: 'I2S0', I2S1_RST: 'I2S1',
};

// Clocks and resets of everything else.
export class System extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    [this.source, this.divider, this.speed] = ['SOC_CLK_SEL', 'PRE_DIV_CNT', 'CPUPERIOD_SEL'].map((field) => this.field(field));
    for (const register of ['CPU_PER_CONF', 'SYSCLK_CONF']) this.on(register, { write: (value) => ((regs[this.at(register)] = value), this.setClock()) });
    this.on('CPU_INTR_FROM_CPU_#', { write: (value, n) => ((regs[this.at('CPU_INTR_FROM_CPU_#', n)] = value), chip.interrupt(chip.source(`FROM_CPU_INTR${n}`), !!(value & 1))) });
    const [start, done] = [this.field('RTC_MEM_CRC_START'), this.field('RTC_MEM_CRC_FINISH')];
    this.on('RTC_FASTMEM_CONFIG', { write: (value) => (regs[start.at] = start.of(value) ? value | done.bits : value & ~done.bits) });
    for (const register of ['PERIP_RST_EN0', 'PERIP_RST_EN1']) {
      const at = this.at(register);
      const bits = Object.entries(RESETS).filter(([field]) => this.has(`${register}.${field}`)).map(([field, unit]) => [this.field(`${register}.${field}`).bits, unit]);
      this.on(register, {
        write: (value) => {
          const starts = value & ~regs[at];
          regs[at] = value;
          for (const [bit, unit] of bits) if (starts & bit) chip.unit[unit]?.reset();
        },
      });
    }
  }

  setClock() {
    const { clocks } = this.chip;
    const isFast = this.source.value === 1;
    const hz = isFast ? clocks.pll[this.speed.value] : (this.source.value ? clocks.fast : clocks.xtal) / (this.divider.value + 1);
    const units = Object.values(this.chip.unit);
    for (const unit of units) unit.beforeClock?.();
    clocks.apb = isFast ? 80e6 : hz;
    clocks.uart[1] = clocks.apb;
    for (const unit of units) unit.afterClock?.();
    if (hz !== this.cpu.hz) this.cpu.hz = hz;
  }

  // Whether a core stands still. Only a chip with a second one can switch it off here.
  holds() {
    return false;
  }

  reset() {
    super.reset();
    this.setClock();
  }
}

const SLOW_CAUSES = { 2: 0xd, 3: 9, 4: 0x10 }; // of a restart by the slow watchdog: the CPU, everything but the part that stays on, or that too
const [ONE_PIN, SOME_PINS, PINS, CLOCK, SERIAL] = [1, 2, 4, 8, 0x40]; // what can wake the chip: bits of WAKEUP_ENA, and of WAKEUP_CAUSE afterwards. The first two only the S3 has
const HELD = 0x86; // a program holds a core with this number, of which two registers have a part each, so that it doesn't happen by mistake

// The part that stays on when the rest sleeps: a clock of its own, why the chip started, a watchdog, and sleep itself.
export class Rtc extends Unit {
  asleep = null; // { since, isDeep, cutsPins, stopsDog } while the chip sleeps

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this, { raw: 'INT_RAW_RTC', st: 'INT_ST_RTC', ena: 'INT_ENA_RTC', clr: 'INT_CLR_RTC', source: 'RTC_CORE' });
    this.cores = ['PRO', 'APP'].slice(0, chip.map.cores ?? 1).map((who) => ({
      cause: this.field(`RESET_CAUSE_${who}CPU`), restart: this.field(`SW_${who}CPU_RST`), low: this.field(`SW_STALL_${who}CPU_C0`), high: this.field(`SW_STALL_${who}CPU_C1`),
    }));
    const all = this.field('SW_SYS_RST');
    const orders = this.cores.reduce((bits, { restart }) => bits | restart.bits, all.bits);
    this.on('OPTIONS0', {
      write: (value) => {
        regs[all.at] = value & ~orders;
        if (all.of(value)) chip.restart(3);
        else this.cores.forEach(({ restart }, core) => restart.of(value) && chip.restart(0xc, core));
        chip.settleCores();
      },
    });
    this.on('SW_CPU_STALL', { write: (value) => ((regs[this.at('SW_CPU_STALL')] = value), chip.settleCores()) });
    const update = this.field('TIME_UPDATE.TIME_UPDATE');
    this.on('TIME_UPDATE', {
      write: (value) => {
        if (!update.of(value)) return;
        const ticks = Math.floor((cpu.now * chip.clocks.slow[0]) / 1e9);
        regs[this.at('TIME_LOW0')] = ticks % HIGH;
        regs[this.at('TIME_HIGH0')] = ticks / HIGH;
      },
    });

    const [isOn, guardsBoot] = [this.field('WDT_EN'), this.field('WDT_FLASHBOOT_MOD_EN')];
    const stages = [0, 1, 2, 3].map((n) => ({ hold: this.at(`WDTCONFIG${n + 1}`), action: this.field(`WDT_STG${n}`) }));
    this.dog = new Watchdog(
      cpu,
      () => ({ isOn: isOn.value || guardsBoot.value, tick: 1e9 / chip.clocks.slow[0], stages: stages.map(({ hold, action }, n) => ({ hold: regs[hold] * (n ? 1 : 2), action: action.value })) }),
      (action) => {
        if (action === 1) this.flags.raise(this.field('WDT_INT_RAW').bits);
        else if (action in SLOW_CAUSES) chip.restart(SLOW_CAUSES[action]);
      },
    );
    for (let n = 0; n < 5; n++) cpu.hook(this.at(`WDTCONFIG${n}`), { write: (value, i) => ((regs[i] = value), this.dog.arm()) });
    this.on('WDTFEED', { write: () => this.dog.feed() });

    const sleep = this.field('SLEEP_EN');
    this.on('STATE0', { write: (value) => (sleep.of(value) ? this.sleep() : (regs[sleep.at] = value)) });
    this.morning = cpu.alarm(() => this.wake(CLOCK));
    // Six pins can wake a C3 from deep sleep.
    this.alert = [0, 1, 2, 3, 4, 5].filter((n) => this.has(`GPIO_PIN${n}_WAKEUP_ENABLE`)).map((n) => ({ isOn: this.field(`GPIO_PIN${n}_WAKEUP_ENABLE`), level: this.field(`GPIO_PIN${n}_INT_TYPE`) }));
    // Pins that the program holds. Those that work in deep sleep have a register of their own, and `first` is the pin of the lowest bit in the other one.
    const { low, first } = chip.map.pins.held;
    for (const [register, from, to, shift] of [['PAD_HOLD', 0, low, 0], ['DIG_PAD_HOLD', low, 32 + first, first]]) {
      const at = this.at(register);
      this.on(register, {
        write: (value) => {
          regs[at] = value;
          for (let n = from; n < to; n++) chip.unit.GPIO.keep(n, ((value >>> (n - shift)) & 1) === 1);
        },
      });
    }
  }

  holds(core) {
    const { low, high } = this.cores[core];
    return this.asleep !== null || ((high.value << 2) | low.value) === HELD;
  }

  // Which pins have the level just now that may wake the chip, as bits of WAKEUP_CAUSE.
  pinsThatWake(isDeep) {
    const { GPIO: gpio, RTC_IO: pads } = this.chip.unit;
    const wanted = this.field('WAKEUP_ENA').value;
    const among = (count, isIt) => Array.from({ length: count }, (_, n) => (isIt(n) ? 1 << n : 0)).reduce((sum, bit) => sum | bit, 0);
    let causes = 0;
    if (wanted & PINS) {
      const pins = among(this.alert.length, (n) => this.alert[n].isOn.value && gpio.isAt(n, this.alert[n].level.value));
      if (pins) this.field('GPIO_WAKEUP_STATUS').value = pins;
      if (pins || (!isDeep && gpio.wakesChip())) causes |= PINS;
    }
    if (!pads) return causes;
    if (wanted & ONE_PIN && gpio.lines[pads.field('EXT_WAKEUP0.SEL').value] === this.field('EXT_WAKEUP0_LV').value) causes |= ONE_PIN;
    if (wanted & SOME_PINS) {
      const [which, level] = [this.field('EXT_WAKEUP1_SEL').value, this.field('EXT_WAKEUP1_LV').value];
      const pins = among(22, (n) => (which >> n) & 1 && gpio.lines[n] === level);
      if (pins) this.field('EXT_WAKEUP1_STATUS.EXT_WAKEUP1_STATUS').value = pins;
      if (pins) causes |= SOME_PINS;
    }
    return causes;
  }

  // A light sleep goes on where it was, a deep one ends with a restart.
  sleep() {
    const { cpu, chip } = this;
    const isDeep = !!this.field('DG_WRAP_PD_EN').value;
    const wanted = this.field('WAKEUP_ENA').value;
    const now = this.pinsThatWake(isDeep);
    if (now & this.field('SLEEP_REJECT_ENA').value && this.field(isDeep ? 'DEEP_SLP_REJECT_EN' : 'LIGHT_SLP_REJECT_EN').value) {
      this.field('REJECT_CAUSE').value = now;
      return this.flags.raise(this.field('SLP_REJECT_INT_RAW').bits); // it doesn't even fall asleep
    }
    this.asleep = { since: cpu.now, isDeep, cutsPins: isDeep && !this.field('DG_PAD_AUTOHOLD_EN').value, stopsDog: this.field('WDT_PAUSE_IN_SLP').value };
    for (const unit of Object.values(chip.unit)) unit.fallAsleep?.();
    if (this.asleep.stopsDog) this.dog.fallAsleep();
    if (isDeep) chip.unit.GPIO.settleAll();
    chip.settleCores();
    cpu.cut(cpu.now);
    const ticks = this.field('SLP_VAL_HI').value * HIGH + this.field('SLP_VAL_LO').value;
    if (wanted & CLOCK) cpu.set(this.morning, Math.max(cpu.now + 1000, (ticks * 1e9) / chip.clocks.slow[0]));
    if (now) this.wake(now);
  }

  // Something happens on a pin or a serial port of a chip that sleeps.
  look() {
    const causes = this.pinsThatWake(this.asleep.isDeep);
    if (causes) this.wake(causes);
  }

  hears(port) {
    const cause = port < 2 ? SERIAL << port : 0;
    if (!this.asleep.isDeep && this.field('WAKEUP_ENA').value & cause) this.wake(cause);
  }

  wake(cause) {
    const { cpu, chip, asleep } = this;
    if (!asleep) return;
    this.asleep = null;
    cpu.set(this.morning, Infinity);
    this.field('WAKEUP_CAUSE').value = cause;
    if (asleep.stopsDog) this.dog.wakeUp();
    if (asleep.isDeep) return chip.restart(5);
    for (const unit of Object.values(chip.unit)) unit.wakeUp?.(cpu.now - asleep.since);
    chip.settleCores();
    this.flags.raise(this.field('SLP_WAKEUP_INT_RAW').bits);
  }

  reset() {
    super.reset();
    this.chip.unit.GPIO.letGo();
    this.dog.feed();
  }
}

// Memory that can be written once: address, version, calibration. Nothing here can be burned.
export class Efuse extends Unit {
  reset() {
    super.reset();
    for (const [register, value] of Object.entries(this.chip.map.efuse)) this.cpu.regs[this.at(register)] = value;
  }
}

// Random numbers.
export class Random extends Unit {
  constructor(chip, name) {
    super(chip, name);
    this.on('DATA', { read: () => (Math.random() * HIGH) >>> 0 });
  }
}

// The analog parts, such as the PLL, have registers of their own behind a small bus. They only have to keep their values.
export class AnalogBus extends Unit {
  static LAYOUT = { ORDER: { offset: 0, row: [0, 2, 4] }, CONF0: 0x40 };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const values = (this.values = new Map(Object.entries(chip.map.analog ?? {}).map(([which, value]) => [+which, value]))); // which part in the low 8 bits, which register above
    this.on('ORDER', {
      write: (value, n) => {
        const which = value & 0xffff;
        if (value & 0x1000000) values.set(which, (value >> 16) & 255);
        regs[this.at('ORDER', n)] = which | ((values.get(which) ?? 0) << 16);
      },
    });
    this.on('CONF0', { write: (value) => (regs[this.at('CONF0')] = value | 0x1000000) }); // the PLL is calibrated
  }

  reset() {
    this.cpu.regs[this.at('CONF0')] = 0x1000000;
  }
}
