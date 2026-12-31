// The pins of an ESP32 chip: which unit gets to which pin, levels, pull-ups, and interrupts by pins.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { ROLE } from '../bench.js';
import { Unit } from './unit.js';

const MATRIX = 1; // the function of a pad that leads to the matrix, in most chips. The others connect it with one certain unit
const BOTH = [{ allowed: 1, due: 'PCPU_INT' }]; // which bit of a pin allows interrupts, and where the program sees them. The first ESP32 has that for each core
const [RISES, FALLS, CHANGES, IS_LOW, IS_HIGH] = [1, 2, 3, 4, 5]; // when a pin interrupts
const CSR = 0xffff0000; // where rv32.c has the registers of the CPU that reach pins

// How the names of signals begin, and what a pin is for that is connected to one.
const ROLES = [[/^U\d/, ROLE.uart], [/^LEDC|^MCPWM/, ROLE.pwm], [/^I2C/, ROLE.i2c], [/^I2S/, ROLE.i2s], [/SPI/, ROLE.spi]];
const RESTS_HIGH = /^U\d|^I2C|SPICS/; // while nothing goes on

const lowest = (bits) => 31 - Math.clz32(bits & -bits); // the number of the lowest bit that is set

// GPIO and IO_MUX. A unit puts levels on its signals, and the matrix connects each pin with any signal.
export class Gpio extends Unit {
  version = 0; // rises when something else is connected

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const { signals } = chip.map.pins;
    this.mux = new Mux(chip, 'IO_MUX', this);
    this.count = this.block.count('PIN#');
    Object.assign(this, chip.map.pins);
    this.levels = new Uint8Array(512); // of the signals
    this.lines = new Uint8Array(this.count); // of the pins
    this.roles = new Map(Object.entries(signals).flatMap(([signal, number]) => ROLES.filter(([start]) => start.test(signal)).map(([, role]) => [number, role])));
    this.users = new Map(); // signal -> numbers of the pins that it is on
    this.kept = new Map(); // pins that the program holds: number -> what the chip puts on them, whatever else happens

    const all = (field) => Array.from({ length: this.count }, (_, n) => this.field(field, n));
    this.fields = { signal: all('OUT_SEL'), isInverted: all('INV_SEL'), hasEnable: all('OEN_SEL'), isEnableInverted: all('OEN_INV_SEL'), isOpenDrain: all('PAD_DRIVER') };
    [this.when, this.allowed, this.wakes] = ['INT_TYPE', 'INT_ENA', 'WAKEUP_ENABLE'].map(all);
    this.inputs = Array.from({ length: this.block.count('FUNC#_IN_SEL_CFG') }, (_, signal) => ({ pin: this.field('IN_SEL', signal), isUsed: this.field('FUNC#_IN_SEL_CFG.SEL', signal), isInverted: this.field('IN_INV_SEL', signal) }));
    // The same per pin, for quick use.
    this.pins = Array.from({ length: this.count }, () => ({ signal: signals.own, isInverted: false, isAlwaysOn: false, isEnableInverted: false, isOpenDrain: false, isRead: true, pull: null, role: null }));

    // Levels and directions, 32 pins in each register.
    const banks = ['', '1'].filter((bank, b) => this.has(`OUT${bank}`) && b * 32 < this.count);
    this.plain = banks.map(() => 0); // bits of the pins that simply have the level in OUT, see follow()
    this.readable = banks.map(() => 0); // and of those that the program can read
    [this.OUT, this.ENABLE, this.IN, this.STATUS] = ['OUT', 'ENABLE', 'IN', 'STATUS'].map((register) => banks.map((bank) => this.at(register + bank)));
    this.hearers = (chip.map.pins.hearers ?? BOTH).map(({ core, allowed, due }) => ({ core, allowed, due: banks.map((bank) => this.at(due + bank)) }));
    this.source = chip.source(name);
    banks.forEach((bank, b) => {
      const real = 0xffffffff >>> Math.max(0, (b + 1) * 32 - this.count); // the bits that a pin belongs to. The others stay 0, whatever a program writes
      const settle = (changed) => {
        for (; changed; changed &= changed - 1) chip.settlePin(b * 32 + lowest(changed));
      };
      const follow = (changed) => {
        this.follow(b, changed & this.plain[b]);
        settle(changed & ~this.plain[b]);
      };
      const enable = (changed) => {
        for (let rest = changed; rest; rest &= rest - 1) this.sort(b * 32 + lowest(rest));
        settle(changed);
      };
      for (const [register, done] of [['OUT', follow], ['ENABLE', enable], ['STATUS', () => this.check()]]) {
        const at = this.at(register + bank);
        const change = (value) => {
          const changed = (regs[at] ^ value) & real;
          regs[at] ^= changed;
          if (changed) done(changed);
        };
        this.on(register + bank, { write: change });
        this.on(`${register}${bank}_W1TS`, { write: (value) => change(regs[at] | value) });
        this.on(`${register}${bank}_W1TC`, { write: (value) => change(regs[at] & ~value) });
      }
    });
    this.on('FUNC#_OUT_SEL_CFG', { write: (value, n) => ((regs[this.fields.signal[n].at] = value), this.connect(n)) });
    this.on('PIN#', { write: (value, n) => ((regs[this.when[n].at] = value), this.connect(n), this.hold(n)) });
    this.on('FUNC#_IN_SEL_CFG', { write: (value, signal) => ((regs[this.inputs[signal].pin.at] = value), this.assign()) });
    if (signals.CPU_GPIO) this.addFast();
  }

  // Eight signals that the CPU reaches with one instruction.
  addFast() {
    const { cpu, signals: { CPU_GPIO } } = this;
    const [ENABLED, READ, WRITTEN] = [0x803, 0x804, 0x805].map((register) => cpu.index(CSR + register * 4));
    const bits = [0, 1, 2, 3, 4, 5, 6, 7];
    cpu.hook(ENABLED, { write: (value) => (cpu.regs[ENABLED] = value & 255) });
    cpu.hook(READ, { read: () => bits.reduce((sum, bit) => sum | (this.level(CPU_GPIO + bit) << bit), 0) });
    cpu.hook(WRITTEN, {
      write: (value) => {
        cpu.regs[WRITTEN] = value & 255;
        for (const bit of bits) this.put(CPU_GPIO + bit, (value >> bit) & 1);
      },
    });
  }

  // ---- For the units -----------------------------------------------------------------------

  // Sets the level on a signal that a unit sends.
  put(signal, level) {
    if (this.levels[signal] === +level) return;
    this.levels[signal] = +level;
    for (const n of this.users.get(signal) ?? []) this.chip.settlePin(n);
  }

  // Does this signal go out on this pin?
  isOn(signal, n) {
    return this.pins[n]?.signal === signal;
  }

  // Does the program want an interrupt when this signal changes on a pin?
  interruptsBy(signal) {
    return (this.users.get(signal) ?? []).some((n) => this.when[n].value && this.pins[n].isRead);
  }

  // The pin that a unit gets this signal from, or -1.
  pinOf(signal) {
    const { pin, isUsed } = this.inputs[signal];
    if (isUsed.value) return pin.value < this.count ? pin.value : -1;
    return this.pins.findIndex((_, n) => this.direct[this.mux.function[n].value]?.[n] === signal);
  }

  // The level that it gets from there: 0 or 1.
  level(signal) {
    const { pin, isInverted } = this.inputs[signal];
    const n = this.pinOf(signal);
    return (n < 0 ? +(pin.value === this.high) : this.pins[n].isRead ? this.lines[n] : 0) ^ isInverted.value;
  }

  // ---- For the board -----------------------------------------------------------------------

  // What the chip puts on a pin: true, false, or null while it only listens. In deep sleep its pins have no power.
  output(n) {
    if (this.kept.size && this.kept.has(n)) return this.kept.get(n);
    if (this.chip.rtc?.asleep?.cutsPins) return null;
    const { regs } = this.cpu;
    const { signal, isInverted, isAlwaysOn, isEnableInverted, isOpenDrain } = this.pins[n];
    const [bank, bit] = [n >> 5, 1 << (n & 31)];
    if (signal < 0 || n >= this.inputOnly || (isAlwaysOn || (regs[this.ENABLE[bank]] & bit) !== 0) === isEnableInverted) return null;
    const level = (signal === this.signals.own ? (regs[this.OUT[bank]] & bit) !== 0 : this.levels[signal] === 1) !== isInverted;
    return level && isOpenDrain ? null : level;
  }

  // The level on a pin has changed.
  input(n, level) {
    this.lines[n] = +level;
    this.show(n);
    const type = this.when[n].value;
    if (type && this.pins[n].isRead) {
      if (type === CHANGES || type === (level ? RISES : FALLS)) this.cpu.regs[this.STATUS[n >> 5]] |= 1 << (n & 31);
      this.hold(n);
    }
    if (this.chip.rtc?.asleep) this.watchOver();
  }

  settleAll() {
    for (let n = 0; n < this.count; n++) this.chip.settlePin(n);
  }

  // The program holds a pin as it is, or no longer.
  keep(n, isKept) {
    if (n >= this.count || isKept === this.kept.has(n)) return;
    if (isKept) this.kept.set(n, this.output(n));
    else this.kept.delete(n);
    this.sort(n);
    this.chip.settlePin(n);
  }

  letGo() {
    const held = [...this.kept.keys()];
    this.kept.clear();
    for (const n of held) this.sort(n);
    this.settleAll();
  }

  role(n) {
    const { role, pull, isOpenDrain, signal } = this.pins[n];
    if (role !== null) return role;
    if (this.output(n) !== null || (isOpenDrain && signal === this.signals.own && (this.cpu.regs[this.ENABLE[n >> 5]] >> (n & 31)) & 1)) return ROLE.output;
    return pull === true ? ROLE['pull-up'] : pull === false ? ROLE['pull-down'] : ROLE.input;
  }

  // ---- Inside ------------------------------------------------------------------------------

  // Programs that move a whole bus by hand change many pins with each write. These have only a new level, so all of them get it before anybody hears of it.
  follow(bank, changed) {
    if (!changed) return;
    const { chip, lines, cpu: { regs } } = this;
    const value = regs[this.OUT[bank]];
    regs[this.IN[bank]] = (regs[this.IN[bank]] & ~changed) | (value & changed & this.readable[bank]);
    const now = chip.nanos;
    let heard = 0;
    for (let rest = changed; rest; rest &= rest - 1) {
      const bit = lowest(rest);
      const level = (value >>> bit) & 1;
      const n = bank * 32 + bit;
      lines[n] = level;
      const pin = chip.pinAt[n];
      if (!pin) continue;
      pin.out = pin.line = level === 1;
      pin.meter.set(level === 1, now);
      if (pin.lead || pin.edges.length || pin.drives.length) heard |= 1 << bit;
    }
    for (; heard; heard &= heard - 1) chip.tell(chip.pinAt[bank * 32 + lowest(heard)], now);
  }

  // Is a pin one of those? It is if it only sends what the program puts into OUT, nothing holds it, and no interrupt waits for it.
  sort(n) {
    const { signal, isInverted, isOpenDrain, isEnableInverted, isRead } = this.pins[n];
    const [bank, bit] = [n >> 5, 1 << (n & 31)];
    const isPlain = signal === this.signals.own && !isInverted && !isOpenDrain && !isEnableInverted && (this.cpu.regs[this.ENABLE[bank]] & bit) !== 0 && !this.when[n].value && !this.kept.has(n);
    this.plain[bank] = isPlain ? this.plain[bank] | bit : this.plain[bank] & ~bit;
    this.readable[bank] = isRead ? this.readable[bank] | bit : this.readable[bank] & ~bit;
  }

  // The registers of pin n have changed.
  connect(n) {
    const { fields, mux, users } = this;
    const pin = this.pins[n];
    const way = mux.function[n].value;
    const isFree = way === mux.matrix || (way === 0 && !!this.alsoMatrix?.includes(n));
    const signal = isFree ? fields.signal[n].value : (this.direct[way]?.[n] ?? -1);
    if (users.has(pin.signal)) users.set(pin.signal, users.get(pin.signal).filter((other) => other !== n));
    users.set(signal, [...(users.get(signal) ?? []), n]);
    Object.assign(pin, {
      signal,
      isInverted: isFree && !!fields.isInverted[n].value,
      isAlwaysOn: !isFree || (signal !== this.signals.own && !fields.hasEnable[n].value), // else ENABLE counts
      isEnableInverted: isFree && !!fields.isEnableInverted[n].value,
      isOpenDrain: !!fields.isOpenDrain[n].value,
      isRead: !!mux.isRead[n].value,
      pull: mux.up[n].value ? true : mux.down[n].value ? false : (this.chip.unit.RTC_IO?.pull?.(n) ?? null),
    });
    this.sort(n);
    this.show(n);
    this.chip.settlePin(n);
    this.assign();
    if (this.when[n].value) this.chip.unit.LEDC?.wait();
  }

  // Says for each pin which unit it belongs to. The one that sends on it counts more than one that listens.
  assign() {
    this.version++;
    const listens = new Map();
    for (const [signal, role] of this.roles) if (signal < this.inputs.length) listens.set(this.pinOf(signal), role);
    this.pins.forEach((pin, n) => (pin.role = this.roles.get(pin.signal) ?? listens.get(n) ?? null));
  }

  // Puts the level of a pin where the program reads it.
  show(n) {
    const [at, bit] = [this.IN[n >> 5], 1 << (n & 31)];
    if (this.lines[n] && this.pins[n].isRead) this.cpu.regs[at] |= bit;
    else this.cpu.regs[at] &= ~bit;
  }

  // An interrupt by a level lasts as long as the level.
  hold(n) {
    if (this.when[n].value === (this.lines[n] ? IS_HIGH : IS_LOW)) this.cpu.regs[this.STATUS[n >> 5]] |= 1 << (n & 31);
    this.check();
  }

  check() {
    const { chip, source, cpu: { regs } } = this;
    for (const { core, allowed, due } of this.hearers) {
      let any = 0;
      this.STATUS.forEach((at, bank) => {
        let now = 0;
        for (let rest = regs[at]; rest; rest &= rest - 1) if (this.allowed[bank * 32 + lowest(rest)].value & allowed) now |= rest & -rest;
        regs[due[bank]] = now;
        any |= now;
      });
      if (core === undefined) chip.interrupt(source, any !== 0);
      else chip.matrix[core].set(source, any !== 0);
    }
  }

  // Is this the level on a pin? type: IS_LOW or IS_HIGH.
  isAt(n, type) {
    return type === (this.lines[n] ? IS_HIGH : IS_LOW);
  }

  // Does a pin have the level that may end a light sleep?
  wakesChip() {
    return this.wakes.some((wakes, n) => wakes.value && this.isAt(n, this.when[n].value));
  }

  watchOver() {
    const { rtc } = this.chip;
    if (!rtc?.asleep) return;
    const cause = rtc.pinsThatWake?.(rtc.asleep.isDeep) ?? (this.wakesChip() ? 4 : 0);
    if (cause) rtc.wake(cause);
  }

  reset() {
    super.reset();
    this.cpu.regs[this.at('STRAP')] = this.strapped ?? 0;
    this.levels.fill(0);
    for (const [signal, number] of Object.entries(this.signals)) if (RESTS_HIGH.test(signal)) this.levels[number] = 1;
    this.mux.reset();
    for (let n = 0; n < this.count; n++) this.connect(n);
    this.check();
  }

  // The levels of some pins at the start say what the chip does then. noFlash: why it can't get at its flash with them, or null.
  latch() {
    const strapped = Object.entries(this.boot).reduce((sum, [n, bit]) => sum | (this.lines[n] ? bit : 0), 0);
    this.cpu.regs[this.at('STRAP')] = this.strapped = strapped;
    this.noFlash = this.barred?.find(([bits, levels]) => (strapped & bits) === levels)?.[2] ?? null;
  }
}

// The pads: which function, a pull-up or a pull-down, and whether the level is read.
class Mux extends Unit {
  constructor(chip, name, gpio) {
    super(chip, name);
    this.gpio = gpio;
    const { matrix = MATRIX, pads = {} } = chip.map.pins;
    this.matrix = matrix;
    const count = this.has('GPIO#') ? this.block.count('GPIO#') : 0;
    this.pads = Array.from({ length: gpio.block.count('PIN#') }, (_, n) => (n < count ? ['GPIO#', n] : !count && this.has(`GPIO${n}`) ? [`GPIO${n}`, 0] : null)); // the register of each
    const all = (field) => this.pads.map((pad) => (pad ? this.field(`${pad[0]}.${field}`, pad[1]) : { value: field === 'MCU_SEL' ? matrix : 0 }));
    [this.function, this.up, this.down, this.isRead] = ['MCU_SEL', 'FUN_WPU', 'FUN_WPD', 'FUN_IE'].map(all);
    this.pads.forEach((pad, n) => pad && this.listen(this, pad[0], pad[1], n));
    // In the first ESP32 the pull-ups of many pins are in the part of the chip that is always on.
    const always = Object.keys(pads).length ? new Unit(chip, 'RTC_IO') : null;
    for (const [n, name] of Object.entries(pads)) {
      [this.up[n], this.down[n]] = ['RUE', 'RDE'].map((field) => (name ? always.field(name + field) : { value: 0 }));
      if (name) this.listen(always, name.split('.')[0], 0, n);
    }
  }

  // A write to this register can change something about pin n, and perhaps about others that are in it too.
  listen(unit, register, row, n) {
    const at = unit.at(register, row);
    const pins = ((this.pinsOf ??= new Map()).get(at) ?? []).concat(+n);
    this.pinsOf.set(at, pins);
    this.cpu.hook(at, {
      write: (value) => {
        this.cpu.regs[at] = value;
        for (const pin of pins) this.gpio.connect(pin);
      },
    });
  }

  reset() {
    super.reset();
    this.pads.forEach((pad, n) => pad && (this.up[n].value = +this.gpio.pulledUp.includes(n)));
  }
}
