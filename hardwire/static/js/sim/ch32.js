// The CH32X035 of WCH: its pins, its clock and its units. The processor, with the interrupt controller and the tick timer in it, is qingke.c. Where the registers
// and their bits are comes from the register file. "RM" is the CH32X035 Reference Manual V2.0.
//
// Missing: USB, USB PD, PIOC, the amplifiers and comparators, touch keys, AWU, the window watchdog, and stop and standby mode. Their registers only keep what is
// written to them. A program that writes to the flash stops, and says why.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { ROLE } from './bench.js';
import { Board } from './board.js';
import { byTable, RISCV } from './calls.js';
import { Cpu } from './cpu.js';
import { Unit } from './esp32/unit.js';
import { Registers } from './registers.js';

const HSI = 48e6; // Hz. Every clock of the chip comes from it
const REFERENCE = 1.2; // volts on channel 15 of the ADC
const LOADER = 0x4000; // what the boot loader takes from the flash, if a board has one
const MANY = 400; // rounds of a timer between two looks. Beyond that nobody can tell them apart
const BURST = 512; // words that DMA hands to the SPI unit at once
const LEFT = 0; // the first word of `clock` in core.h

const CHIP = 0x03560601; // what a CH32X035G8U says it is, by WCH's ch32x035_dbgmcu.c

const numberOf = (name) => (name.charCodeAt(1) - 65) * 32 + Number(name.slice(2)); // PC19 is 83
const lowest = (bits) => 31 - Math.clz32(bits & -bits); // the number of the lowest bit that is set
const hex = (number) => `0x${(number >>> 0).toString(16).padStart(8, '0')}`;

const DEBUGGER = ['PC18', 'PC19'].map(numberOf);

// Which pins a unit is on, for each value of its field in AFIO_PCFR1 (RM, 8.3.2.1). Higher values do the same as the last one here.
const WIRES = {
  TIM1: ['CH1 CH2 CH3 CH4 CH1N CH2N CH3N', 'PB9 PB10 PB11 PC16 PB6 PB7 PB8', 'PB9 PB10 PB11 PC16 PA7 PB0 PB1', 'PB9 PB10 PB11 PB12 PB6 PB7 PB8', 'PC0 PC1 PC2 PC3 PC5 PC6 PC7', '- - PC14 - - - -'],
  TIM2: [
    'CH1 CH2 CH3 CH4 CH1N CH2N CH3N', 'PA0 PA1 PA2 PA3 PA21 PA22 PA23', 'PB21 PB15 PA2 PA3 PA12 PA13 PA14', 'PA0 PA1 PB3 PB4 PC3 PA22 PA23', 'PB21 PB15 PB3 PB4 PA12 PA13 PA14',
    'PB16 PB17 PB18 PB19 PC1 PC2 PC3', 'PC19 PA12 PA13 PC0 PC18 PB12 PB3', 'PC19 PC14 PC15 PC0 PB11 PB12 PB3',
  ],
  TIM3: ['CH1 CH2', 'PA6 PA7', 'PB4 PB5', 'PC19 PC18', 'PA3 PA4'],
  USART1: ['TX RX', 'PB10 PB11', 'PA10 PA11', 'PB10 PB11', 'PA7 PB2'],
  USART2: ['TX RX', 'PA2 PA3', 'PA20 PA19', 'PA15 PA16', 'PC0 PC1', 'PA15 PA16'],
  USART3: ['TX RX', 'PB3 PB4', 'PC18 PC19', 'PA18 PB14', 'PB16 PB17'],
  USART4: ['TX RX', 'PB0 PB1', 'PA5 PA9', 'PC16 PC17', 'PB9 PA10', 'PB13 PC19', 'PC17 PC16', 'PB13 PC19', 'PC17 PC16'],
  I2C1: ['SCL SDA', 'PA10 PA11', 'PA13 PA14', 'PC16 PC17', 'PC19 PC18', 'PC17 PC16', 'PC18 PC19', 'PC17 PC16', 'PC18 PC19'],
  SPI1: ['NSS SCK MISO MOSI', 'PA4 PA5 PA6 PA7', 'PB21 PB15 PA8 PA9', 'PA12 PA11 PA9 PA10', 'PC4 PC5 PC6 PC7'],
};

// The channel of the DMA unit that serves a request (RM, figure 9-1).
const REQUESTS = {
  ADC1: 1, SPI1_RX: 2, SPI1_TX: 3, USART1_TX: 4, USART1_RX: 5, USART2_RX: 6, USART2_TX: 7, USART3_TX: 2, USART3_RX: 3, USART4_TX: 1, USART4_RX: 8, I2C1_TX: 6, I2C1_RX: 7,
  TIM1_CH1: 2, TIM1_CH2: 3, TIM1_CH3: 6, TIM1_CH4: 4, TIM1_UP: 5, TIM2_CH1: 5, TIM2_CH2: 7, TIM2_CH3: 1, TIM2_CH4: 7, TIM2_UP: 2,
};

// The pins of the ADC's channels.
const INPUTS = ['PA0', 'PA1', 'PA2', 'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PC0', 'PC1', 'PC2', 'PC3'].map(numberOf);

// The tick timer is in the processor, where cpu.js can't see it. It ends a stretch when it is due, so time may pass at once only up to there.
class QingKe extends Cpu {
  pass(until) {
    const { clock } = this;
    const cycles = Math.min(Math.ceil((Math.min(until, this.next) - this.now) / this.cycle), clock[LEFT]);
    if (cycles > 0) clock[LEFT] -= cycles;
  }

  hurry(alarm) {
    this.pass(alarm.at);
    if (alarm.at <= this.now) this.ring(alarm);
  }
}

// What the units of this chip have in common.
class WchUnit extends Unit {
  asked = -Infinity; // when the program last looked how far the unit is

  // Fields of a register as masks, by their names.
  bits(register, names) {
    return Object.fromEntries(names.split(' ').map((name) => [name, this.field(`${register}.${name}`).bits]));
  }

  interrupt(name, isUp) {
    this.cpu.core.interrupt(0, this.chip.registers.interrupts[name], isUp ? 1 : 0);
  }

  // The program asks for something that this alarm will bring. If it has asked only just before, it does nothing but wait, so go straight there.
  awaits(alarm) {
    const { cpu } = this;
    if (alarm.at < Infinity && cpu.now - this.asked < 60 * cpu.cycle) cpu.hurry(alarm);
    this.asked = cpu.now;
  }

  // What the unit puts on one of its pins: true, false, or null if it doesn't.
  puts() {
    return null;
  }

  // Is that pin in use? isOut: the pin is set up to be driven by a unit.
  uses() {
    return false;
  }

  // Each unit has 1 KB of addresses.
  reset() {
    this.cpu.regs.fill(0, this.base, this.base + 0x100);
    super.reset();
  }
}

// ---- Clock and resets ------------------------------------------------------------------------

class Rcc extends WchUnit {
  hz = 0;
  gated = []; // units that have a clock of their own to switch on

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const { RMVF } = this.bits('RSTSCKR', 'RMVF');
    this.prescaler = this.field('HPRE');
    this.on('CFGR0', { write: (value) => ((regs[this.prescaler.at] = value), this.settle()) });
    this.on('RSTSCKR', { write: (value) => void (value & RMVF && (regs[this.at('RSTSCKR')] = 0)) });
    for (const register of ['AHBPCENR', 'APB2PCENR', 'APB1PCENR']) this.on(register, { write: (value) => ((regs[this.at(register)] = value), this.gate()) });
    for (const register of ['APB2PRSTR', 'APB1PRSTR']) {
      const at = this.at(register);
      this.on(register, {
        write: (value) => {
          const starts = value & ~regs[at];
          regs[at] = value;
          for (const { unit, resets } of this.gated) if (resets?.at === at && resets.bits & starts) unit.reset();
        },
      });
    }
  }

  // Called once, when every unit has hooked its registers.
  connect() {
    const { hooks } = this.cpu;
    const nowhere = this.cpu.index(0x4002fffc);
    this.cpu.hook(nowhere, { read: () => 0, write: () => {} });
    this.deaf = hooks[nowhere];
    for (const unit of Object.values(this.chip.unit)) {
      const field = unit.name.replace('GPIO', 'IOP');
      if (!this.has(`${field}EN`)) continue;
      this.gated.push({ unit, isOn: this.field(`${field}EN`), resets: this.has(`${field}RST`) ? this.field(`${field}RST`) : null, hooks: hooks.slice(unit.base, unit.base + 0x100), hears: true });
    }
  }

  // A program has to switch on the clock of a unit before it can reach its registers (RM, 3.3.3.2). Until then they take nothing and read as 0.
  gate() {
    const { hooks } = this.cpu;
    for (const one of this.gated) {
      const hears = one.isOn.value === 1;
      if (hears === one.hears) continue;
      one.hears = hears;
      if (hears) hooks.set(one.hooks, one.unit.base);
      else hooks.fill(this.deaf, one.unit.base, one.unit.base + 0x100);
    }
  }

  settle() {
    const { value } = this.prescaler;
    const hz = HSI / (value < 8 ? value + 1 : 2 ** (value - 7));
    if (hz === this.hz) return;
    this.hz = hz;
    const { timers } = this.chip;
    for (const timer of timers) timer.stand();
    this.cpu.hz = hz;
    for (const timer of timers) timer.goOn();
  }

  reset() {
    super.reset();
    this.gate();
    this.settle();
  }
}

// ---- Pins ------------------------------------------------------------------------------------

// Up to 24 pins. Each has four bits that say what it does: the lower two are 0 for an input, and the upper two say which kind (RM, 8.3.1.1).
class Gpio extends WchUnit {
  levels = 0; // a bit for each pin
  analog = 0; // those that are analog inputs read as 0

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.first = numberOf(`P${name.at(-1)}0`);
    this.OUT = this.at('OUTDR');
    this.modes = ['CFGLR', 'CFGHR', 'CFGXR'].map((register) => this.at(register));
    this.modes.forEach((at, i) =>
      cpu.hook(at, {
        write: (value) => {
          regs[at] = value;
          for (let n = i * 8; n < i * 8 + 8; n++) this.analog = this.mode(n) ? this.analog & ~(1 << n) : this.analog | (1 << n);
          this.settle(0xff << (i * 8));
        },
      }),
    );
    const change = (value) => {
      const changed = (regs[this.OUT] ^ value) & 0xffffff;
      regs[this.OUT] ^= changed;
      this.settle(changed);
    };
    this.on('OUTDR', { write: change });
    // If a program sets and clears the same pin at once, setting it counts.
    this.on('BSHR', { write: (value) => change((regs[this.OUT] & ~(value >>> 16)) | (value & 0xffff)) });
    this.on('BSXR', { write: (value) => change((regs[this.OUT] & ~(value & 0xff0000)) | ((value & 0xff) << 16)) });
    this.on('BCR', { write: (value) => change(regs[this.OUT] & ~value) });
    this.on('INDR', { read: () => (chip.catchUp(), this.levels & ~this.analog) });
  }

  mode(n) {
    return (this.cpu.regs[this.modes[n >> 3]] >>> ((n & 7) * 4)) & 15;
  }

  isSet(n) {
    return ((this.cpu.regs[this.OUT] >>> n) & 1) === 1;
  }

  settle(changed) {
    for (let rest = changed; rest; rest &= rest - 1) this.chip.settlePin(this.first + lowest(rest));
  }

  reset() {
    super.reset();
    this.analog = 0;
    this.settle(0xffffff);
  }
}

// Says which unit is on which pin, and which port an external interrupt comes from.
class Afio extends WchUnit {
  users = new Map(); // number of a pin -> the units that it can belong to now, as [unit, its name for the pin]
  pins = {}; // the other way round: 'I2C1.SDA' -> number

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const at = this.at('PCFR1');
    this.debugger = this.field('SW_CFG');
    this.sources = [this.at('EXTICR1'), this.at('EXTICR2')];
    this.on('PCFR1', { write: (value) => ((regs[at] = value), this.route()) });
  }

  route() {
    this.users.clear();
    this.pins = {};
    for (const [name, [signals, ...rows]] of Object.entries(WIRES)) {
      const row = rows[Math.min(this.field(`${name}_RM`).value, rows.length - 1)].split(' ');
      signals.split(' ').forEach((signal, i) => {
        if (row[i] === '-') return;
        const number = numberOf(row[i]);
        this.pins[`${name}.${signal}`] = number;
        if (!this.users.has(number)) this.users.set(number, []);
        this.users.get(number).push([this.chip.unit[name], signal]);
      });
    }
    this.chip.settleAll();
  }

  // 0, 1 or 2 for the port A, B or C.
  portOf(line) {
    return (this.cpu.regs[this.sources[line >> 4]] >>> ((line & 15) * 2)) & 3;
  }

  // After a reset the two pins of the debugger are nobody else's (RM, SW_CFG).
  isTaken(number) {
    return DEBUGGER.includes(number) && this.debugger.value !== 4;
  }

  reset() {
    super.reset();
    this.route();
  }
}

// Interrupts and events when a pin changes.
class Exti extends WchUnit {
  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    [this.ALLOWED, this.EVENTS, this.RISES, this.FALLS, this.SEEN] = ['INTENR', 'EVENR', 'RTENR', 'FTENR', 'INTFR'].map((register) => this.at(register));
    this.on('INTENR', { write: (value) => ((regs[this.ALLOWED] = value), this.tell()) });
    this.on('INTFR', { write: (value) => ((regs[this.SEEN] &= ~value), this.tell()) });
    this.on('SWIEVR', { write: (value) => this.raise(value & 0x3fffffff) });
  }

  edge(number, level) {
    const line = number & 31;
    if ((this.cpu.regs[level ? this.RISES : this.FALLS] >>> line) & 1 && this.chip.unit.AFIO.portOf(line) === number >> 5) this.raise(1 << line);
  }

  raise(which) {
    const { regs, core } = this.cpu;
    regs[this.SEEN] |= which;
    if (regs[this.EVENTS] & which) core.event(0);
    this.tell();
  }

  tell() {
    const { regs } = this.cpu;
    const now = regs[this.SEEN] & regs[this.ALLOWED];
    for (const [name, those] of [['EXTI7_0', 0xff], ['EXTI15_8', 0xff00], ['EXTI25_16', 0x3ff0000]]) this.interrupt(name, (now & those) !== 0);
  }

  reset() {
    super.reset();
    this.tell();
  }
}

// ---- DMA -------------------------------------------------------------------------------------

const [ENDED, HALF, FAILED] = [2, 4, 8]; // flags of a channel. The bits that allow an interrupt for them are in the same places of its CFGR

class Dma extends WchUnit {
  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    this.is = this.bits('CFGR#', 'EN DIR CIRC PINC MINC MEM2MEM');
    this.FLAGS = this.at('INTFR');
    this.channels = [1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => ({
      n,
      setup: this.at('CFGR#', i),
      count: this.at('CNTR#', i),
      total: 0,
      outside: 0, // the address in the unit, and the one in memory. The registers keep the first ones
      inside: 0,
      isAsked: false, // by an event. It is kept until the channel is on
      isBusy: false,
      units: [], // that use it: { wants, begin }, see connect()
    }));
    this.on('CFGR#', { write: (value, i) => this.setUp(this.channels[i], value, this.at('PADDR#', i), this.at('MADDR#', i)) });
    this.on('INTFCR', {
      write: (value) => {
        for (const { n } of this.channels) {
          const shift = (n - 1) * 4;
          const cleared = (value >>> shift) & 1 ? 15 : (value >>> shift) & 14;
          const left = (regs[this.FLAGS] >>> shift) & 14 & ~cleared;
          regs[this.FLAGS] = (regs[this.FLAGS] & ~(15 << shift)) | ((left | (left ? 1 : 0)) << shift);
        }
        this.tell();
      },
    });
  }

  setUp(channel, value, outside, inside) {
    const { regs } = this.cpu;
    const starts = value & ~regs[channel.setup] & this.is.EN;
    regs[channel.setup] = value;
    if (starts) Object.assign(channel, { total: regs[channel.count] & 0xffff, outside: regs[outside], inside: regs[inside] });
    this.tell();
    if (starts) for (const { begin } of channel.units) begin?.();
    this.serve(channel);
  }

  // ---- For the units -----------------------------------------------------------------------

  // wants() -> does the unit wait for this request? begin(), for a unit that can use burst(), is called when the channel is switched on.
  connect(request, wants, begin) {
    this.channels[REQUESTS[request] - 1].units.push({ wants, begin });
  }

  // Something has changed that the unit's wants() looks at.
  look(request) {
    this.serve(this.channels[REQUESTS[request] - 1]);
  }

  // An event asks for one word.
  pulse(request) {
    const channel = this.channels[REQUESTS[request] - 1];
    channel.isAsked = true;
    this.serve(channel);
  }

  // How many words are still to come, or 0 if the channel is off.
  left(request) {
    const { regs } = this.cpu;
    const { setup, count } = this.channels[REQUESTS[request] - 1];
    return regs[setup] & this.is.EN ? regs[count] : 0;
  }

  // For a unit that sends many words: the next ones as they are in memory, so that they don't need a stretch of time each. CNTR goes down at once, and the flags
  // come when the unit calls done(). Null if they don't lie one after the other.
  burst(request, size) {
    const { cpu, is } = this;
    const { regs } = cpu;
    const channel = this.channels[REQUESTS[request] - 1];
    const setup = regs[channel.setup];
    const [outside, inside] = sizes(setup);
    const count = Math.min(BURST, regs[channel.count]);
    if (!(setup & is.EN) || !(setup & is.DIR) || !(setup & is.MINC) || setup & is.PINC || !count || outside !== size || inside !== size) return null;
    const at = cpu.place(channel.inside);
    if (!at || cpu.place(channel.inside + count * size - 1) !== at + count * size - 1) return null;
    const from = regs[channel.count];
    channel.inside += count * size;
    regs[channel.count] -= count;
    const done = () => regs[channel.setup] & is.EN && this.moved(channel, from);
    return { bytes: cpu.memory.slice(at, at + count * size), count, done };
  }

  // ---- Moving ------------------------------------------------------------------------------

  serve(channel) {
    if (channel.isBusy) return; // the word that it moves makes the unit look again
    const { regs } = this.cpu;
    const { EN, MEM2MEM } = this.is;
    channel.isBusy = true;
    for (let most = 65536; most && regs[channel.setup] & EN && regs[channel.count]; most--) {
      if (!channel.isAsked && !(regs[channel.setup] & MEM2MEM) && !channel.units.some(({ wants }) => wants())) break;
      channel.isAsked = false;
      this.move(channel);
    }
    channel.isBusy = false;
  }

  move(channel) {
    const { is } = this;
    const { regs } = this.cpu;
    const setup = regs[channel.setup];
    const [outside, inside] = sizes(setup);
    const isOut = setup & is.DIR;
    const value = isOut ? this.read(channel.inside, inside) : this.read(channel.outside, outside);
    if (value === null || !(isOut ? this.write(channel.outside, value, outside) : this.write(channel.inside, value, inside))) {
      regs[channel.setup] &= ~is.EN;
      this.raise(channel, FAILED);
      return;
    }
    if (setup & is.PINC) channel.outside += outside;
    if (setup & is.MINC) channel.inside += inside;
    this.moved(channel, regs[channel.count]--);
  }

  // Some words are done. before: how many were left then.
  moved(channel, before) {
    const { cpu: { regs }, is } = this;
    const left = regs[channel.count];
    const half = channel.total >> 1;
    if (before > half && left <= half) this.raise(channel, HALF);
    if (left) return;
    if (regs[channel.setup] & is.CIRC && !(regs[channel.setup] & is.MEM2MEM)) {
      regs[channel.count] = channel.total;
      const i = channel.n - 1;
      Object.assign(channel, { outside: regs[this.at('PADDR#', i)], inside: regs[this.at('MADDR#', i)] });
    }
    this.raise(channel, ENDED);
  }

  // Null if nothing answers there.
  read(address, size) {
    const { cpu } = this;
    const from = (address & -size) >>> 0;
    const at = cpu.place(from);
    if (!at) return cpu.index(from) < 0 ? null : cpu.load(from, size) >>> 0;
    return size === 4 ? cpu.words[at >>> 2] : size === 2 ? cpu.memory[at] | (cpu.memory[at + 1] << 8) : cpu.memory[at];
  }

  write(address, value, size) {
    const { cpu } = this;
    const to = (address & -size) >>> 0;
    const at = cpu.place(to);
    if (!at) {
      if (cpu.index(to) < 0) return false;
      cpu.store(to, value, size);
      return true;
    }
    if (!cpu.isWritable(to)) return false;
    cpu.changes(to, size);
    for (let i = 0; i < size; i++) cpu.memory[at + i] = value >>> (i * 8);
    return true;
  }

  raise(channel, flag) {
    this.cpu.regs[this.FLAGS] |= (flag | 1) << ((channel.n - 1) * 4);
    this.tell();
  }

  tell() {
    const { regs } = this.cpu;
    for (const { n, setup } of this.channels) this.interrupt(`DMA1_CHANNEL${n}`, ((regs[this.FLAGS] >>> ((n - 1) * 4)) & regs[setup] & 14) !== 0);
  }

  reset() {
    super.reset();
    for (const channel of this.channels) channel.isAsked = false;
    this.tell();
  }
}

// Bytes of a word in the unit, and of one in memory. The value 3 is reserved.
const sizes = (setup) => [Math.min(4, 1 << ((setup >>> 8) & 3)), Math.min(4, 1 << ((setup >>> 10) & 3))];

// ---- Serial ports ----------------------------------------------------------------------------

class Usart extends WchUnit {
  static role = ROLE.uart;
  sending = null; // the byte that is on the wire
  waiting = null; // the one behind it
  coming = []; // what is on its way to the chip
  received = 0;

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const { TXE, TC, RXNE, IDLE, ORE } = (this.is = this.bits('STATR', 'TXE TC RXNE IDLE ORE'));
    [this.FLAGS, this.DIVIDER, this.SETUP] = ['STATR', 'BRR', 'CTLR1'].map((register) => this.at(register));
    [this.isOn, this.sends, this.listens, this.isLong, this.stops, this.fetches, this.gives] = ['UE', 'TE', 'RE', 'M', 'STOP', 'DMAT', 'DMAR'].map((field) => this.field(field));
    this.sent = cpu.alarm(() => this.next());
    this.arrival = cpu.alarm(() => this.arrive());
    this.silence = cpu.alarm(() => ((regs[this.FLAGS] |= IDLE), this.tell()));
    this.on('STATR', {
      read: () => {
        this.awaits(this.arrival.at < this.sent.at ? this.arrival : this.sent);
        return regs[this.FLAGS];
      },
      write: (value) => ((regs[this.FLAGS] &= value | ~(TC | RXNE)), this.tell()),
    });
    this.on('DATAR', {
      read: () => {
        const byte = this.received;
        regs[this.FLAGS] &= ~(RXNE | IDLE | ORE);
        this.tell();
        return byte;
      },
      write: (value) => {
        if (!this.isOn.value || !this.sends.value) return;
        this.waiting = value & 0x1ff;
        regs[this.FLAGS] &= ~(TC | TXE);
        if (this.sending === null) this.next();
        else this.tell();
      },
    });
    for (const register of ['CTLR1', 'CTLR3']) this.on(register, { write: (value) => ((regs[this.at(register)] = value), chip.settleUnit(name), this.tell()) });
    chip.unit.DMA1.connect(`${name}_TX`, () => this.isOn.value && this.sends.value && this.fetches.value && regs[this.FLAGS] & TXE);
    chip.unit.DMA1.connect(`${name}_RX`, () => this.gives.value && regs[this.FLAGS] & RXNE);
  }

  get baud() {
    return this.isOn.value ? this.cpu.hz / Math.max(16, this.cpu.regs[this.DIVIDER]) : 0;
  }

  // How long a byte takes, in ns.
  get byte() {
    const bits = 9 + this.isLong.value + [1, 0.5, 2, 1.5][this.stops.value];
    return bits * Math.max(16, this.cpu.regs[this.DIVIDER]) * this.cpu.cycle;
  }

  // The byte on the wire has gone, and the one behind it follows.
  next() {
    const { cpu, is } = this;
    this.sending = this.waiting;
    this.waiting = null;
    cpu.regs[this.FLAGS] |= this.sending === null ? is.TC : is.TXE;
    if (this.sending !== null) {
      cpu.set(this.sent, cpu.now + this.byte);
      this.chip.prints(this.name, this.sending & 0xff);
    }
    this.tell();
  }

  receive(bytes) {
    if (!this.coming.length) this.cpu.set(this.arrival, this.cpu.now + this.byte);
    this.coming.push(...bytes);
  }

  arrive() {
    const { cpu, is } = this;
    const byte = this.coming.shift();
    if (this.isOn.value && this.listens.value) {
      if (cpu.regs[this.FLAGS] & is.RXNE) cpu.regs[this.FLAGS] |= is.ORE; // the new one is lost
      else this.received = byte;
      cpu.regs[this.FLAGS] |= is.RXNE;
      cpu.set(this.silence, cpu.now + this.byte);
    }
    if (this.coming.length) cpu.set(this.arrival, cpu.now + this.byte);
    this.tell();
  }

  // TXE, TC, RXNE and IDLE are at the same bits as those in CTLR1 that let them interrupt.
  tell() {
    const { regs } = this.cpu;
    const { ORE, RXNE } = this.is;
    const seen = regs[this.FLAGS] | (regs[this.FLAGS] & ORE ? RXNE : 0);
    this.interrupt(this.name, this.isOn.value === 1 && (seen & regs[this.SETUP] & 0xf0) !== 0);
    this.chip.unit.DMA1.look(`${this.name}_TX`);
    this.chip.unit.DMA1.look(`${this.name}_RX`);
  }

  // The wire rests high. Its bits are not made, because nobody but a serial port could read them.
  puts(signal) {
    return signal === 'TX' && this.isOn.value && this.sends.value ? true : null;
  }

  uses(signal, isOut) {
    return this.isOn.value === 1 && (signal === 'TX' ? isOut && this.sends.value === 1 : !isOut && this.listens.value === 1);
  }

  reset() {
    const { cpu } = this;
    super.reset();
    Object.assign(this, { sending: null, waiting: null });
    this.coming.length = 0;
    for (const alarm of [this.sent, this.arrival, this.silence]) cpu.set(alarm, Infinity);
    this.tell();
  }
}

// ---- I2C -------------------------------------------------------------------------------------

const [START, ADDRESS, SEND, RECEIVE, STOP] = [1, 2, 3, 4, 5]; // what is on the wires

// Only as a master. Each step of a transfer waits for the program, which sees how far it is by the flags in STAR1 (RM, figures 15-3 and 15-4).
class I2c extends WchUnit {
  static role = ROLE.i2c;
  doing = 0;
  part = null; // the one that has answered to the address
  isReading = false;
  isMoving = false; // the address is done, and data goes on
  next = null; // to send: the byte behind the one on the wires. Received: the one that DATAR has no room for
  hears = true; // the part gets an answer to the next byte, so it goes on sending
  latched = true; // the same for the byte after that, see POS
  hasLooked = false; // at STAR1, since ADDR came

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.is = { ...this.bits('STAR1', 'SB ADDR BTF STOPF RXNE TXE BERR ARLO AF OVR PECERR'), ...this.bits('STAR2', 'MSL BUSY TRA'), ...this.bits('CTLR1', 'PE START STOP ACK POS SWRST'), ...this.bits('CTLR2', 'ITERREN ITEVTEN ITBUFEN DMAEN LAST') };
    const { is } = this;
    [this.CONTROL, this.SETUP, this.DATA, this.FLAGS, this.STATE] = ['CTLR1', 'CTLR2', 'DATAR', 'STAR1', 'STAR2'].map((register) => this.at(register));
    [this.divider, this.isFast, this.duty] = ['CCR', 'F_S', 'DUTY'].map((field) => this.field(field));
    this.step = cpu.alarm(() => this.done());
    this.on('CTLR1', {
      write: (value) => {
        regs[this.CONTROL] = value;
        if (!(value & is.PE) || value & is.SWRST) this.leave();
        chip.settleUnit(name);
        this.goOn();
      },
    });
    this.on('CTLR2', { write: (value) => ((regs[this.SETUP] = value), this.tell()) });
    this.on('STAR1', {
      read: () => {
        this.awaits(this.step);
        this.hasLooked = true;
        return regs[this.FLAGS];
      },
      write: (value) => ((regs[this.FLAGS] &= value | ~(is.BERR | is.ARLO | is.AF | is.OVR | is.PECERR)), this.tell()),
    });
    this.on('STAR2', {
      read: () => {
        const state = regs[this.STATE];
        if (regs[this.FLAGS] & is.ADDR && this.hasLooked) this.beginData();
        return state;
      },
    });
    this.on('DATAR', { write: (value) => this.put(value & 0xff), read: () => this.take() });
    chip.unit.DMA1.connect('I2C1_TX', () => regs[this.SETUP] & is.DMAEN && this.isMoving && !this.isReading && regs[this.FLAGS] & is.TXE);
    chip.unit.DMA1.connect('I2C1_RX', () => regs[this.SETUP] & is.DMAEN && regs[this.FLAGS] & is.RXNE);
  }

  // The time of a bit, in ns (RM, 15.9.8).
  get bit() {
    return Math.max(1, this.divider.value) * (this.isFast.value ? (this.duty.value ? 25 : 3) : 2) * this.cpu.cycle;
  }

  begin(what, bits) {
    this.doing = what;
    this.cpu.set(this.step, this.cpu.now + bits * this.bit);
  }

  // Nothing is on the wires, so whatever comes next can begin.
  goOn() {
    const { cpu: { regs }, is } = this;
    if (this.doing || !(regs[this.CONTROL] & is.PE)) return;
    if (regs[this.CONTROL] & is.STOP && regs[this.STATE] & is.MSL) this.begin(STOP, 1);
    else if (regs[this.CONTROL] & is.START) this.begin(START, 1);
    else if (!this.isMoving) return;
    else if (this.isReading) {
      if (this.hears && this.next === null) this.begin(RECEIVE, 9);
    } else if (this.next !== null) {
      const byte = this.next;
      this.next = null;
      regs[this.FLAGS] = (regs[this.FLAGS] | is.TXE) & ~is.BTF;
      this.chip.traffic.i2c++;
      this.part.write(byte);
      this.begin(SEND, 9);
      this.tell();
    }
  }

  done() {
    const { chip, cpu: { regs }, is } = this;
    const what = this.doing;
    this.doing = 0;
    if (what === START) {
      regs[this.CONTROL] &= ~is.START;
      regs[this.STATE] = is.MSL | is.BUSY;
      regs[this.FLAGS] = (regs[this.FLAGS] | is.SB) & ~(is.TXE | is.BTF);
      Object.assign(this, { isMoving: false, next: null });
    } else if (what === ADDRESS) {
      const byte = this.next;
      this.next = null;
      this.isReading = (byte & 1) === 1;
      chip.traffic.i2c++;
      this.part = this.find(byte >> 1);
      this.part?.start(this.isReading);
      regs[this.FLAGS] |= !this.part ? is.AF : this.isReading ? is.ADDR : is.ADDR | is.TXE; // both at once: WCH's library looks for them together, and its look clears ADDR
      if (!this.isReading) regs[this.STATE] |= is.TRA;
      this.hasLooked = false;
    } else if (what === SEND) {
      if (this.next === null) regs[this.FLAGS] |= is.BTF;
    } else if (what === RECEIVE) this.got();
    else {
      regs[this.CONTROL] &= ~is.STOP;
      regs[this.FLAGS] &= ~(is.TXE | is.BTF);
      this.leave();
    }
    this.goOn();
    this.tell();
  }

  // A byte has come in. ACK says whether the part gets an answer to it, or with POS to the next one.
  got() {
    const { chip, cpu: { regs }, is } = this;
    const wants = (regs[this.CONTROL] & is.ACK) !== 0 && !(regs[this.SETUP] & is.DMAEN && regs[this.SETUP] & is.LAST && chip.unit.DMA1.left('I2C1_RX') === 1);
    this.hears = regs[this.CONTROL] & is.POS ? this.latched : wants;
    this.latched = wants;
    chip.traffic.i2c++;
    const byte = this.part.read() & 0xff;
    if (regs[this.FLAGS] & is.RXNE) {
      this.next = byte; // the clock stands still until the program has fetched the one before
      regs[this.FLAGS] |= is.BTF;
    } else {
      regs[this.DATA] = byte;
      regs[this.FLAGS] |= is.RXNE;
    }
  }

  // The program has seen that the part answers.
  beginData() {
    const { cpu: { regs }, is } = this;
    regs[this.FLAGS] &= ~is.ADDR;
    Object.assign(this, { isMoving: true, hears: true, latched: true });
    this.goOn();
    this.tell();
  }

  put(byte) {
    const { cpu: { regs }, is } = this;
    regs[this.DATA] = byte;
    if (regs[this.FLAGS] & is.SB) {
      regs[this.FLAGS] &= ~is.SB;
      this.next = byte;
      this.begin(ADDRESS, 9);
    } else if (!this.isReading && (this.isMoving || regs[this.FLAGS] & is.ADDR)) {
      this.next = byte;
      regs[this.FLAGS] &= ~(is.TXE | is.BTF);
      this.goOn();
    }
    this.tell();
  }

  take() {
    const { cpu: { regs }, is } = this;
    const byte = regs[this.DATA];
    if (!(regs[this.FLAGS] & is.RXNE)) return byte;
    if (this.next === null) regs[this.FLAGS] &= ~is.RXNE;
    else {
      regs[this.DATA] = this.next;
      this.next = null;
      regs[this.FLAGS] &= ~is.BTF;
      this.goOn();
    }
    this.tell();
    return byte;
  }

  // The part with this address, if both of its wires are on the pins of the unit.
  find(address) {
    const { chip } = this;
    const { pins } = chip.unit.AFIO;
    const [clock, data] = [pins['I2C1.SCL'], pins['I2C1.SDA']];
    if (!chip.isLent(clock) || !chip.isLent(data)) return null;
    return chip.i2cPorts.find(({ SCL, SDA, port }) => SCL === clock && SDA === data && port.address === address)?.port ?? null;
  }

  leave() {
    const { cpu } = this;
    this.part?.stop();
    Object.assign(this, { doing: 0, part: null, isMoving: false, next: null });
    cpu.set(this.step, Infinity);
    cpu.regs[this.STATE] = 0;
    if (!(cpu.regs[this.CONTROL] & this.is.PE) || cpu.regs[this.CONTROL] & this.is.SWRST) cpu.regs[this.FLAGS] = 0;
    this.tell();
  }

  tell() {
    const { cpu: { regs }, is } = this;
    const [flags, setup] = [regs[this.FLAGS], regs[this.SETUP]];
    const events = is.SB | is.ADDR | is.BTF | is.STOPF | (setup & is.ITBUFEN ? is.TXE | is.RXNE : 0);
    this.interrupt('I2C1_EV', (setup & is.ITEVTEN) !== 0 && (flags & events) !== 0);
    this.interrupt('I2C1_ER', (setup & is.ITERREN) !== 0 && (flags & (is.BERR | is.ARLO | is.AF | is.OVR | is.PECERR)) !== 0);
    this.chip.unit.DMA1.look('I2C1_TX');
    this.chip.unit.DMA1.look('I2C1_RX');
  }

  uses(signal, isOut) {
    return isOut && (this.cpu.regs[this.CONTROL] & this.is.PE) !== 0;
  }

  reset() {
    super.reset();
    this.leave();
  }
}

// ---- SPI -------------------------------------------------------------------------------------

// Only as a master, without the check sum. A word goes to the parts at once, and then the time passes that the wires would take.
class Spi extends WchUnit {
  static role = ROLE.spi;
  waiting = null; // the word behind the one on the wires
  isBusy = false;
  answer = null; // what the parts have said, or null if nobody can fetch it
  burst = null;

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.is = { ...this.bits('STATR', 'RXNE TXE OVR BSY'), ...this.bits('CTLR2', 'RXDMAEN TXDMAEN SSOE ERRIE RXNEIE TXEIE') };
    const { is } = this;
    [this.FLAGS, this.DATA, this.SETUP] = ['STATR', 'DATAR', 'CTLR2'].map((register) => this.at(register));
    [this.isOn, this.isMaster, this.speed, this.isWide, this.isReversed, this.rest, this.isOneWire, this.sends, this.isManual] = ['SPE', 'MSTR', 'BR', 'DFF', 'LSBFIRST', 'CPOL', 'BIDIMODE', 'BIDIOE', 'SSM'].map((field) => this.field(field));
    this.sent = cpu.alarm(() => this.done());
    this.on('STATR', {
      read: () => {
        if (this.isBusy) this.awaits(this.sent);
        return regs[this.FLAGS];
      },
      write: () => {},
    });
    this.on('DATAR', {
      write: (value) => {
        this.waiting = value & (this.isWide.value ? 0xffff : 0xff);
        regs[this.FLAGS] &= ~is.TXE;
        this.goOn();
      },
      read: () => {
        const value = regs[this.DATA];
        regs[this.FLAGS] &= ~(is.RXNE | is.OVR);
        this.tell();
        return value;
      },
    });
    for (const register of ['CTLR1', 'CTLR2']) this.on(register, { write: (value) => ((regs[this.at(register)] = value), chip.settleUnit(name), this.goOn()) });
    chip.unit.DMA1.connect('SPI1_TX', () => this.isSending && !this.isBusy && regs[this.SETUP] & is.TXDMAEN && this.waiting === null, () => this.goOn());
    chip.unit.DMA1.connect('SPI1_RX', () => regs[this.SETUP] & is.RXDMAEN && regs[this.FLAGS] & is.RXNE);
  }

  get isSending() {
    return this.isOn.value === 1 && this.isMaster.value === 1;
  }

  // The time of a bit, in ns.
  get bit() {
    return 2 ** (this.speed.value + 1) * this.cpu.cycle;
  }

  // The parts on the pins of the unit.
  get reached() {
    const { chip } = this;
    const { pins } = chip.unit.AFIO;
    const [clock, data, answers] = ['SCK', 'MOSI', 'MISO'].map((signal) => pins[`SPI1.${signal}`]);
    if (!chip.isLent(clock) || !chip.isLent(data)) return [];
    return chip.spiPorts.filter(({ SCK, MOSI }) => SCK === clock && MOSI === data).map(({ port, MISO }) => ({ port, answers: MISO === answers }));
  }

  goOn() {
    const { cpu, is } = this;
    const { regs } = cpu;
    if (this.isSending && !this.isBusy) {
      const count = this.waiting === null ? this.beginBurst() : this.beginWord();
      if (count) {
        this.isBusy = true;
        regs[this.FLAGS] |= is.BSY;
        this.chip.traffic.spi += count;
        cpu.set(this.sent, cpu.now + count * 8 * this.bit);
      }
    }
    this.tell();
  }

  // Each of the two returns how many bytes are on the wires now.
  beginWord() {
    const { cpu: { regs }, is } = this;
    const bits = this.isWide.value ? 16 : 8;
    const word = this.isReversed.value ? reversed(this.waiting, bits) : this.waiting;
    this.waiting = null;
    regs[this.FLAGS] |= is.TXE;
    let answer = 0;
    for (const { port, answers } of this.reached) {
      const said = port.exchange(word, bits);
      if (answers) answer |= said;
    }
    this.answer = this.isOneWire.value && this.sends.value ? null : this.isReversed.value ? reversed(answer, bits) : answer;
    return bits / 8;
  }

  beginBurst() {
    const { cpu: { regs }, is } = this;
    if (!(regs[this.SETUP] & is.TXDMAEN) || regs[this.SETUP] & is.RXDMAEN || this.isReversed.value) return 0;
    const size = this.isWide.value ? 2 : 1;
    this.burst = this.chip.unit.DMA1.burst('SPI1_TX', size);
    if (!this.burst) return 0;
    const { bytes } = this.burst;
    if (size === 2) for (let i = 0; i < bytes.length; i += 2) [bytes[i], bytes[i + 1]] = [bytes[i + 1], bytes[i]]; // the high byte goes first
    for (const { port } of this.reached) port.block(bytes);
    this.answer = 0;
    return bytes.length;
  }

  done() {
    const { cpu: { regs }, is, burst } = this;
    this.isBusy = false;
    this.burst = null;
    regs[this.FLAGS] &= ~is.BSY;
    if (this.answer !== null) {
      if (regs[this.FLAGS] & is.RXNE) regs[this.FLAGS] |= is.OVR;
      else regs[this.DATA] = this.answer;
      regs[this.FLAGS] |= is.RXNE;
    }
    burst?.done();
    this.goOn();
  }

  tell() {
    const { cpu: { regs }, is } = this;
    const [flags, setup] = [regs[this.FLAGS], regs[this.SETUP]];
    this.interrupt('SPI1', (flags & is.TXE && setup & is.TXEIE) || (flags & is.RXNE && setup & is.RXNEIE) || (flags & is.OVR && setup & is.ERRIE));
    this.chip.unit.DMA1.look('SPI1_RX');
    this.chip.unit.DMA1.look('SPI1_TX');
  }

  puts(signal) {
    if (!this.isSending || signal === 'MISO') return null;
    if (signal === 'NSS') return !this.isManual.value && this.cpu.regs[this.SETUP] & this.is.SSOE ? false : null;
    return signal === 'SCK' && this.rest.value === 1;
  }

  uses(signal, isOut) {
    return this.isOn.value === 1 && isOut === (signal !== 'MISO') && (signal !== 'NSS' || this.puts('NSS') !== null);
  }

  reset() {
    super.reset();
    Object.assign(this, { waiting: null, isBusy: false, answer: null, burst: null });
    this.cpu.set(this.sent, Infinity);
    this.tell();
  }
}

const reversed = (word, bits) => Array.from({ length: bits }, (_, i) => ((word >> i) & 1) << (bits - 1 - i)).reduce((sum, bit) => sum | bit, 0);

// ---- ADC -------------------------------------------------------------------------------------

// Started by the program. The timers and pins that could start it, too, are not connected, and there is no analog watchdog.
class Adc extends WchUnit {
  volts = new Map(); // number of a pin -> volts
  running = null; // { channels: those that are still to do, isInjected, place: of the next result }

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.is = { ...this.bits('STATR', 'EOC JEOC STRT JSTRT'), ...this.bits('CTLR1', 'EOCIE JEOCIE'), ...this.bits('CTLR2', 'ADON SWSTART JSWSTART EXTTRIG JEXTTRIG') };
    const { is } = this;
    [this.FLAGS, this.ALLOWED, this.CONTROL, this.DATA] = ['STATR', 'CTLR1', 'CTLR2', 'RDATAR'].map((register) => this.at(register));
    [this.scans, this.isEndless, this.isLeft, this.gives, this.divider, this.source, this.injectedSource, this.length, this.injectedLength, this.follows] = ['SCAN', 'CONT', 'ALIGN', 'DMA', 'CLK_DIV', 'EXTSEL', 'JEXTSEL', 'L', 'JL', 'JAUTO'].map((field) => this.field(field));
    this.order = Array.from({ length: 16 }, (_, i) => this.field(`SQ${i + 1}`));
    this.injected = Array.from({ length: 4 }, (_, i) => this.field(`JSQ${i + 1}`));
    this.times = Array.from({ length: 16 }, (_, channel) => this.field(`SMP${channel}`));
    this.ready = cpu.alarm(() => this.done());
    this.on('STATR', { read: () => (this.awaits(this.ready), regs[this.FLAGS]), write: (value) => ((regs[this.FLAGS] &= value), this.tell()) });
    this.on('CTLR1', { write: (value) => ((regs[this.ALLOWED] = value), this.tell()) });
    this.on('CTLR2', {
      write: (value) => {
        const before = regs[this.CONTROL];
        regs[this.CONTROL] = value & ~(is.SWSTART | is.JSWSTART);
        if (!(value & is.ADON)) this.halt();
        else if (!(before & is.ADON)) return; // this only wakes it up
        else if (value === before) this.start(false); // ADON once more
        else {
          if (value & is.SWSTART && value & is.EXTTRIG && this.source.value === 7) this.start(false);
          if (value & is.JSWSTART && value & is.JEXTTRIG && this.injectedSource.value === 7) this.start(true);
        }
      },
    });
    this.on('RDATAR', { read: () => ((regs[this.FLAGS] &= ~is.EOC), this.tell(), regs[this.DATA]) });
  }

  // How long a channel takes, in ns: 4 to 11 steps to take the voltage, and 13 to measure it. The codes of the divider are in RM, 10.3.15.
  time(channel) {
    const { value } = this.divider;
    return (4 + (this.times[channel]?.value ?? 0) + 13) * (value === 0x101 ? 3 : (value & 15) + 1) * this.cpu.cycle;
  }

  start(isInjected) {
    const { cpu: { regs }, is } = this;
    const count = !this.scans.value ? 1 : isInjected ? this.injectedLength.value + 1 : this.length.value + 1;
    const fields = isInjected ? this.injected.slice(3 - (this.scans.value ? this.injectedLength.value : 0)) : this.order.slice(0, count);
    this.running = { channels: fields.map((field) => field.value), isInjected, place: 0 };
    regs[this.FLAGS] |= isInjected ? is.JSTRT : is.STRT;
    this.cpu.set(this.ready, this.cpu.now + this.time(this.running.channels[0]));
  }

  halt() {
    this.running = null;
    this.cpu.set(this.ready, Infinity);
  }

  done() {
    const { chip, cpu, is, running } = this;
    const { regs } = cpu;
    const value = this.measure(running.channels.shift());
    if (running.isInjected) {
      const n = running.place++;
      regs[this.at('IDATAR#', n)] = (value - (regs[this.at('IOFR#', n)] & 0xfff)) & 0xffff;
    } else {
      regs[this.DATA] = this.isLeft.value ? value << 4 : value;
      if (this.gives.value) chip.unit.DMA1.pulse('ADC1');
    }
    if (running.channels.length) cpu.set(this.ready, cpu.now + this.time(running.channels[0]));
    else {
      regs[this.FLAGS] |= running.isInjected ? is.EOC | is.JEOC : is.EOC;
      this.running = null;
      if (!running.isInjected && this.follows.value) this.start(true);
      else if (this.isEndless.value) this.start(false);
    }
    this.tell();
  }

  // 0 to 4095 for 0 V to the supply.
  measure(channel) {
    const { chip } = this;
    const number = INPUTS[channel];
    const pin = chip.pinAt.get(number);
    if (pin) chip.sample(pin.name);
    const volts = channel === 15 ? REFERENCE : (this.volts.get(number) ?? 0);
    return Math.round((Math.min(Math.max(volts, 0), chip.bench.volts) / chip.bench.volts) * 4095);
  }

  tell() {
    const { cpu: { regs }, is } = this;
    const [flags, allowed] = [regs[this.FLAGS], regs[this.ALLOWED]];
    this.interrupt('ADC1', (flags & is.EOC && allowed & is.EOCIE) || (flags & is.JEOC && allowed & is.JEOCIE));
  }

  reset() {
    super.reset();
    this.halt();
    this.tell();
  }
}

// ---- Timers ----------------------------------------------------------------------------------

const [FROZEN, RAISES, LOWERS, TOGGLES, LOW, HIGH, PWM, PWM_INVERTED] = [0, 1, 2, 3, 4, 5, 6, 7]; // what an output does, OCxM

// A timer counts in rounds, and in each there are the same events: a channel gets to its value, and at the end comes the update. If nobody waits for them, they are
// only worked out when somebody looks, with the time at which they have happened. So a lamp on PWM costs a waiting chip next to nothing.
//
// Missing: inputs of any kind, timers that start each other, dead time and the brake.
class Timer extends WchUnit {
  static role = ROLE.pwm;
  isOn = false;
  begin = 0; // of the round in progress, in ns
  step = 0; // where in the round it stands while it is off
  divider = 1;
  top = 0xffff; // the highest count
  length = 0x10000; // steps in a round
  events = [[0x10000, 0]]; // of a round, in their order: [step, number of the channel, or 0 for the update]
  next = 0; // which of them comes next
  repeats = 0; // rounds until the next update
  isBusy = false;

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.isAdvanced = this.has('BDTR');
    this.is = { ...this.bits('CTLR1', 'CEN UDIS URS OPM'), ...this.bits('DMAINTENR', 'UIE') };
    [this.CONTROL, this.ALLOWED, this.FLAGS, this.PRESCALER, this.RELOAD] = ['CTLR1', 'DMAINTENR', 'INTFR', 'PSC', 'ATRLR'].map((register) => this.at(register));
    this.isBuffered = this.field('ARPE');
    if (this.isAdvanced) [this.isDown, this.centred, this.isOut, this.showsIdle, this.pauses] = ['DIR', 'CMS', 'MOE', 'OSSI', 'RPTCR.RPTCR'].map((field) => this.field(field));
    this.channels = [1, 2, 3, 4].map((n) => ({
      n,
      value: 0, // to compare with, as it is in use
      isHigh: false, // OCxREF
      signals: [`${name}.CH${n}`, `${name}.CH${n}N`],
      buffer: this.at(`CH${n}CVR`),
      ...Object.fromEntries(Object.entries({ mode: `OC${n}M`, isBuffered: `OC${n}PE`, input: `CC${n}S`, isOut: `CC${n}E`, isInverted: `CC${n}P` }).map(([key, field]) => [key, this.field(field)])),
      ...(this.isAdvanced && { idle: this.field(`OIS${n}`) }),
      ...(this.isAdvanced && n < 4 && { twin: { isOut: this.field(`CC${n}NE`), isInverted: this.field(`CC${n}NP`), idle: this.field(`OIS${n}N`) } }),
    }));
    this.due = cpu.alarm(() => (this.catchUp(), this.plan()));

    // Whatever the program changes, the events up to this moment have happened before.
    const on = (register, change) =>
      this.on(register, {
        write: (value, n) => {
          this.catchUp();
          change(value & 0xffff, n);
          this.plan();
        },
      });
    on('CTLR1', (value) => {
      regs[this.CONTROL] = value;
      const isOn = (value & this.is.CEN) !== 0;
      if (isOn === this.isOn) return this.arrange();
      return isOn ? this.goOn() : this.stand();
    });
    on('DMAINTENR', (value) => ((regs[this.ALLOWED] = value), this.tell()));
    on('SWEVGR', (value) => this.cause(value));
    for (const register of ['CHCTLR1', 'CHCTLR2']) on(register, (value) => ((regs[this.at(register)] = value), this.arrange()));
    for (const register of ['CCER', ...(this.isAdvanced ? ['BDTR', 'CTLR2'] : [])]) on(register, (value) => ((regs[this.at(register)] = value), chip.settleUnit(name)));
    on('ATRLR', (value) => {
      regs[this.RELOAD] = value;
      if (this.isBuffered.value) return;
      this.top = value;
      this.arrange();
    });
    on('CH#CVR', (value, i) => {
      const channel = this.channels[i];
      regs[channel.buffer] = value;
      if (channel.isBuffered.value) return;
      channel.value = value;
      this.arrange();
    });
    this.on('CNT', { read: () => (this.catchUp(), this.countAt(this.place)), write: (value) => (this.catchUp(), this.goTo(value & 0xffff), this.plan()) });
    this.on('INTFR', {
      read: () => {
        this.catchUp();
        if (this.isRunning && cpu.now - this.asked < 60 * cpu.cycle) {
          cpu.pass(this.begin + this.events[this.next][0] * this.tick);
          this.catchUp();
        }
        this.asked = cpu.now;
        return regs[this.FLAGS];
      },
      write: (value) => (this.catchUp(), (regs[this.FLAGS] &= value), this.tell()),
    });
  }

  // ---- Counting ----------------------------------------------------------------------------

  // With 0 as the highest count it stands still.
  get isRunning() {
    return this.isOn && this.top > 0;
  }

  get tick() {
    return this.divider * this.cpu.cycle;
  }

  // The step of the round at this moment.
  get place() {
    return this.isRunning ? Math.min(this.length - 1, Math.floor((this.chip.nanos - this.begin) / this.tick + 1e-6)) : this.step;
  }

  goesDown(step) {
    return this.centred?.value ? step >= this.top : this.isDown?.value === 1;
  }

  countAt(step) {
    if (this.centred?.value) return step <= this.top ? step : 2 * this.top - step;
    return this.isDown?.value ? Math.max(0, this.top - step) : step;
  }

  goOn() {
    this.isOn = (this.cpu.regs[this.CONTROL] & this.is.CEN) !== 0;
    this.begin = this.chip.nanos - this.step * this.tick;
    this.arrange(true);
    this.plan();
  }

  stand() {
    this.catchUp();
    this.step = this.place;
    this.isOn = false;
  }

  goTo(count) {
    const step = this.isDown?.value && !this.centred.value ? Math.max(0, this.top - count) : count;
    this.step = step;
    this.begin = this.chip.nanos - step * this.tick;
    this.arrange(true);
  }

  // Works out the events of a round, and what the outputs are now. isNew: those of the step in progress are still to come.
  arrange(isNew = false) {
    const { top } = this;
    const centred = this.centred?.value ?? 0;
    const isDown = this.isDown?.value === 1;
    const step = this.isRunning ? Math.floor((this.chip.nanos - this.begin) / this.tick + 1e-6) : this.step;
    this.length = centred ? 2 * top : top + 1;
    if (step >= this.length) this.length = 0x10000; // the end has come closer, and the count has passed it already. It goes on to the last number that it has
    this.events = this.channels
      .filter(({ input, value }) => !input.value && value <= top)
      .flatMap(({ n, value }) => {
        if (!centred) return [[isDown ? top - value : value, n]];
        return [...(centred !== 1 && value < top ? [[value, n]] : []), ...(centred !== 2 && value > 0 ? [[2 * top - value, n]] : [])];
      })
      .sort(([a], [b]) => a - b);
    this.events.push([this.length, 0]);
    this.next = this.events.findIndex(([at]) => at > step || (isNew && at === step));
    this.show(step);
  }

  // The outputs that follow the count, or are held.
  show(step) {
    for (const channel of this.channels) {
      const mode = channel.mode.value;
      if (mode < LOW || channel.input.value) continue;
      this.put(channel, mode === HIGH || (mode >= PWM && this.isActive(channel, step) === (mode === PWM)));
    }
  }

  isActive({ value }, step) {
    const count = this.countAt(step);
    return this.goesDown(step) ? count <= value : count < value;
  }

  // ---- Events ------------------------------------------------------------------------------

  // Everything up to now.
  catchUp() {
    if (this.isBusy || !this.isRunning) return;
    const { cpu, chip } = this;
    const { now } = cpu;
    this.isBusy = true;
    const missing = Math.floor((now - this.begin) / (this.length * this.tick));
    if (missing > MANY) this.skip((missing - 8) & ~1);
    while (this.isRunning) {
      const [step, n] = this.events[this.next];
      const at = this.begin + step * this.tick;
      if (at > now) break;
      chip.moment = at;
      this.next++;
      if (n) this.match(this.channels[n - 1], step);
      else this.turn(at);
    }
    chip.moment = null;
    this.isBusy = false;
  }

  // So many rounds that one long pulse can stand for them. An even number, so that outputs that toggle end up where they were.
  skip(rounds) {
    const { chip } = this;
    const span = rounds * this.length * this.tick;
    for (const channel of this.channels) {
      const mode = channel.mode.value;
      if (mode < PWM || !channel.isOut.value || channel.input.value) continue;
      const steps = this.centred?.value ? Math.min(2 * channel.value, this.length) : Math.min(channel.value + (this.isDown?.value ?? 0), this.length);
      const high = ((mode === PWM ? steps : this.length - steps) / this.length) * span;
      chip.moment = this.begin;
      if (high) this.put(channel, true);
      chip.moment = this.begin + high;
      if (high < span) this.put(channel, false);
    }
    this.begin += span;
    this.cpu.regs[this.FLAGS] |= this.events.reduce((sum, [, n]) => sum | (1 << n), 0);
    this.tell();
  }

  match(channel, step) {
    const { n } = channel;
    const mode = channel.mode.value;
    if (mode === RAISES || mode === LOWERS) this.put(channel, mode === RAISES);
    else if (mode === TOGGLES) this.put(channel, !channel.isHigh);
    else if (mode !== FROZEN) this.show(step);
    this.raise(1 << n, `CH${n}`);
  }

  // A round ends.
  turn(at) {
    const { regs } = this.cpu;
    const { UDIS, OPM, CEN } = this.is;
    this.begin = at;
    this.next = 0;
    const isUpdate = !this.repeats && !(regs[this.CONTROL] & UDIS);
    if (this.repeats) this.repeats--;
    if (isUpdate) this.load();
    if (regs[this.CONTROL] & OPM) {
      regs[this.CONTROL] &= ~CEN;
      Object.assign(this, { isOn: false, step: 0 });
    }
    this.arrange(true);
    if (isUpdate) this.raise(1, 'UP');
  }

  // Takes over what the program has prepared.
  load() {
    const { regs } = this.cpu;
    this.divider = (regs[this.PRESCALER] & 0xffff) + 1;
    this.top = regs[this.RELOAD] & 0xffff;
    this.repeats = this.pauses?.value ?? 0;
    for (const channel of this.channels) channel.value = regs[channel.buffer] & 0xffff;
  }

  // The program causes events itself.
  cause(which) {
    const { regs } = this.cpu;
    if (which & 1) {
      if (!(regs[this.CONTROL] & this.is.UDIS)) this.load();
      this.step = 0;
      this.begin = this.chip.nanos;
      this.arrange(true);
      if (!(regs[this.CONTROL] & (this.is.UDIS | this.is.URS))) this.raise(1, 'UP');
    }
    for (const { n } of this.channels) if (which & (1 << n)) this.raise(1 << n, `CH${n}`);
  }

  // The bits for DMA are eight above those for interrupts, which are at the places of the flags.
  raise(flag, name) {
    const { regs } = this.cpu;
    regs[this.FLAGS] |= flag;
    if (regs[this.ALLOWED] & flag) this.tell();
    if (regs[this.ALLOWED] & (flag << 8) && REQUESTS[`${this.name}_${name}`]) this.chip.unit.DMA1.pulse(`${this.name}_${name}`);
  }

  tell() {
    const { regs } = this.cpu;
    const now = regs[this.FLAGS] & regs[this.ALLOWED];
    if (!this.isAdvanced) this.interrupt(this.name, (now & 0x1f) !== 0);
    else {
      this.interrupt(`${this.name}_UP`, (now & 1) !== 0);
      this.interrupt(`${this.name}_CC`, (now & 0x1e) !== 0);
    }
  }

  // Sets the alarm for the next event that somebody waits for, or for the end of the round, if there is none before that.
  plan() {
    const allowed = this.cpu.regs[this.ALLOWED];
    const wanted = (allowed | (allowed >>> 8)) & 0x1f;
    const event = this.isRunning && wanted ? (this.events.find(([, n], i) => i >= this.next && (wanted >> n) & 1) ?? this.events.at(-1)) : null;
    this.cpu.set(this.due, event ? this.begin + event[0] * this.tick : Infinity);
  }

  // ---- Outputs -----------------------------------------------------------------------------

  put(channel, level) {
    if (channel.isHigh === level) return;
    channel.isHigh = level;
    const { chip } = this;
    for (const signal of channel.signals) {
      const number = chip.unit.AFIO.pins[signal];
      if (number !== undefined) chip.settlePin(number);
    }
  }

  // CH1, or CH1N for the output that goes the other way (RM, 12.3.7).
  puts(signal) {
    const channel = this.channels[signal[2] - 1];
    const output = signal[3] ? channel.twin : channel;
    if (!output?.isOut.value || channel.input.value) return null;
    if (this.isAdvanced && !this.isOut.value) return this.showsIdle.value ? output.idle.value === 1 : null;
    const level = output === channel || !channel.isOut.value ? channel.isHigh : !channel.isHigh;
    return level !== (output.isInverted.value === 1);
  }

  uses(signal, isOut) {
    return isOut && this.puts(signal) !== null;
  }

  reset() {
    const { cpu } = this;
    super.reset();
    Object.assign(this, { isOn: false, step: 0, divider: 1, top: 0xffff, repeats: 0 });
    for (const channel of this.channels) Object.assign(channel, { value: 0, isHigh: false });
    this.arrange(true);
    cpu.set(this.due, Infinity);
    this.tell();
    this.chip.settleUnit(this.name);
  }
}

// ---- Watchdog, and the flash -----------------------------------------------------------------

// It counts 1024ths of the clock, divided by 4 to 256, and restarts the chip at 0 (RM, 5.3).
class Watchdog extends WchUnit {
  isOpen = false;
  isOn = false;

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    [this.DIVIDER, this.RELOAD] = [this.at('PSCR'), this.at('RLDR')];
    this.bite = cpu.alarm(() => chip.restart('IWDGRSTF'));
    this.on('CTLR', {
      write: (value) => {
        this.isOpen = value === 0x5555;
        if (value === 0xcccc) this.isOn = true;
        if (this.isOn && (value === 0xcccc || value === 0xaaaa)) cpu.set(this.bite, cpu.now + (((regs[this.RELOAD] & 0xfff) + 1) * 2 ** Math.min(8, (regs[this.DIVIDER] & 7) + 2) * 1024e9) / HSI);
      },
    });
    for (const register of ['PSCR', 'RLDR']) this.on(register, { write: (value) => void (this.isOpen && (regs[this.at(register)] = value)) });
  }

  reset() {
    super.reset();
    Object.assign(this, { isOpen: false, isOn: false });
    this.cpu.set(this.bite, Infinity);
  }
}

class Flash extends WchUnit {
  constructor(chip, name) {
    super(chip, name);
    const stop = () => chip.stop(`This program writes to the flash, as the EEPROM library does. The virtual ${chip.bench.name} can’t do that yet, so it stops here.`);
    for (const register of ['KEYR', 'OBKEYR', 'MODEKEYR']) this.on(register, { write: stop });
  }
}

// ---- The chip --------------------------------------------------------------------------------

// In this order: units need the ones before them.
const UNITS = {
  RCC: Rcc, GPIOA: Gpio, GPIOB: Gpio, GPIOC: Gpio, AFIO: Afio, EXTI: Exti, DMA1: Dma, USART1: Usart, USART2: Usart, USART3: Usart, USART4: Usart, I2C1: I2c, SPI1: Spi, ADC1: Adc,
  TIM1: Timer, TIM2: Timer, TIM3: Timer, IWDG: Watchdog, FLASH: Flash,
};
const NAMES = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', ...Array.from({ length: 8 }, (_, i) => `a${i}`), ...Array.from({ length: 10 }, (_, i) => `s${i + 2}`), 't3', 't4', 't5', 't6', 'pc'];
const [CAUSE, CRASHED_AT, VALUE] = [34, 35, 36]; // numbers for get() of the core
const PRIVATE = 0xe000e000; // where the registers of the core itself begin

export class Ch32 extends Board {
  unit = {}; // name -> unit
  timers = [];
  i2cPorts = []; // where parts are connected: the numbers of their pins, and `port`, see buses.js
  spiPorts = [];
  pinAt = new Map(); // number of a pin of the chip -> the pin of the board
  lines = new Uint8Array(96); // levels, also of pins that lead nowhere
  moment = null; // the time of what happens to the pins just now, if it isn't the present
  again = null; // why the chip has to start over

  // files: { wasm: the processor core, registers: the register file }
  constructor(bench, image, { wasm, registers }) {
    super();
    if (image.length > bench.flash) throw new Error(`This image is ${image.length} bytes. The ${bench.name} has ${bench.flash} bytes of flash.`);
    this.registers = new Registers(registers);
    const [flash, ram] = [0x10000, 0x5000]; // the core knows memory in pages of 4 KB, so the last two KB behind the flash read as if they were erased
    const cpu = (this.cpu = new QingKe(wasm, { registers: [[0x40000000, 0x30000]], memory: flash + ram + 0x1000, calls: { reset: (why) => (why === 1 ? this.restart('SFTRSTF') : this.crash(true)), halt: () => this.crash(false) } }));
    cpu.isWritable = (address) => (cpu.pages[address >>> 12] & 2) !== 0;

    const at = cpu.room(flash);
    cpu.memory.fill(0xff, at, at + flash);
    this.flash = cpu.memory.subarray(at, at + bench.flash);
    this.flash.set(image);
    for (const address of [0, 0x08000000]) cpu.map(address, flash, at, 'rx');
    cpu.map(0x20000000, ram, cpu.room(ram), 'rwx');

    // What the factory has written: which chip this is, how large its flash is, and a number of its own. This one is made up.
    const factory = cpu.room(0x1000);
    cpu.memory.fill(0xff, factory, factory + 0x1000);
    cpu.map(0x1ffff000, 0x1000, factory, 'r');
    for (const [offset, word] of [[0x704, CHIP], [0x7e0, 0xffff0000 | (bench.flash >> 10)], [0x7e8, 0x64726148], [0x7ec, 0x65726977], [0x7f0, 0xffffffff]]) cpu.words[(factory + offset) >>> 2] = word;

    this.setPins(bench, (i) => numberOf(bench.ports[i]));
    for (const pin of this.pins) this.pinAt.set(pin.chip, pin);
    for (const [name, Kind] of Object.entries(UNITS)) {
      const unit = new Kind(this, name);
      if (unit instanceof Timer) this.timers.push(unit);
    }
    this.unit.RCC.connect();
    this.power('PORRSTF');
  }

  // ---- Start and end -----------------------------------------------------------------------

  // All registers start over. RAM stays as it is. why: the bit of RCC_RSTSCKR that tells the program.
  power(why) {
    const { cpu, unit: { RCC, ...others } } = this;
    const at = RCC.at('RSTSCKR');
    const before = why === 'PORRSTF' ? 0 : cpu.regs[at];
    cpu.core.start(0, this.entry);
    RCC.reset();
    cpu.regs[at] = before | RCC.field(`RSTSCKR.${why}`).bits;
    for (const one of Object.values(others)) one.reset();
    this.sampled.clear();
    this.settleAll();
  }

  // A program from a .uf2 file leaves room for the boot loader of the board, which would start it. Without one it starts by itself.
  get entry() {
    const isErased = (from) => this.flash.subarray(from, from + 4).every((byte) => byte === 0xff);
    return isErased(0) && !isErased(LOADER) ? LOADER : 0;
  }

  restart(why) {
    this.again = why;
    this.cpu.stop();
  }

  stop(why) {
    this.fault ??= why;
    this.cpu.stop();
  }

  // Nothing handles an exception. inside: what should have done that crashed itself. The real chip then starts over, again and again.
  crash(inside) {
    const [cause, at, value] = [CAUSE, CRASHED_AT, VALUE].map((number) => this.cpu.core.get(0, number) >>> 0);
    const what = {
      1: 'there is no program',
      2: `the processor doesn’t know the instruction ${hex(value)} there`,
      3: 'a breakpoint, and no debugger is there',
      4: `it read several bytes at ${hex(value)}, which this processor can only do at a multiple of their number`,
      5: `it read ${hex(value)}, where this chip has nothing`,
      6: `it wrote several bytes to ${hex(value)}, which this processor can only do at a multiple of their number`,
      7: `it wrote to ${hex(value)}, where this chip has nothing that can be written`,
    }[cause];
    this.stop(`The program crashed at ${hex(at)}: ${what ?? 'an exception that nothing handles'}.${inside ? ' Its handler for that crashed too.' : ''}`);
  }

  // ---- Pins --------------------------------------------------------------------------------

  settlePin(number) {
    const pin = this.pinAt.get(number);
    if (pin) return this.settle(pin);
    this.hear(number, this.output({ chip: number }) ?? this.pullUp({ chip: number })); // nothing is on a pin that leads nowhere on this board. It follows the chip itself
    return undefined;
  }

  settleAll() {
    for (const name of ['GPIOA', 'GPIOB', 'GPIOC']) this.unit[name]?.settle(0xffffff);
  }

  // Something has changed about what a unit does with its pins.
  settleUnit(name) {
    for (const [signal, number] of Object.entries(this.unit.AFIO.pins)) if (signal.startsWith(`${name}.`)) this.settlePin(number);
  }

  // The port of a pin, and what the pin is set up for.
  setupOf(number) {
    const port = this.unit[`GPIO${'ABC'[number >> 5]}`];
    return [port, port.mode(number & 31)];
  }

  // Has the program given this pin to the units?
  isLent(number) {
    const [, mode] = this.setupOf(number);
    return (mode & 3) !== 0 && (mode & 8) !== 0 && !this.unit.AFIO.isTaken(number);
  }

  output({ chip: number }) {
    const [port, mode] = this.setupOf(number);
    if (!(mode & 3) || this.unit.AFIO.isTaken(number)) return null;
    if (!(mode & 8)) return port.isSet(number & 31);
    for (const [unit, signal] of this.unit.AFIO.users.get(number) ?? []) {
      const level = unit.puts(signal);
      if (level !== null) return level;
    }
    return null;
  }

  pullUp({ chip: number }) {
    const [port, mode] = this.setupOf(number);
    return mode === 8 && port.isSet(number & 31);
  }

  pullDown({ chip: number }) {
    const [port, mode] = this.setupOf(number);
    return mode === 8 && !port.isSet(number & 31);
  }

  input({ chip: number }, level) {
    this.hear(number, level);
  }

  hear(number, level) {
    if (this.lines[number] === +level) return;
    this.lines[number] = +level;
    const [port] = this.setupOf(number);
    const bit = 1 << (number & 31);
    port.levels = level ? port.levels | bit : port.levels & ~bit;
    this.unit.EXTI?.edge(number, level);
  }

  analog(name, volts) {
    this.unit.ADC1.volts.set(this.pin[name].chip, volts);
  }

  role({ name, chip: number, out }) {
    if (this.sampled.has(name)) return ROLE.adc;
    const [port, mode] = this.setupOf(number);
    const isOut = this.isLent(number);
    if (isOut || !(mode & 3)) {
      const [unit] = this.unit.AFIO.users.get(number)?.find(([one, signal]) => one.uses(signal, isOut)) ?? [];
      if (unit) return unit.constructor.role;
    }
    if (out !== null) return ROLE.output;
    return mode !== 8 ? ROLE.input : port.isSet(number & 31) ? ROLE['pull-up'] : ROLE['pull-down'];
  }

  // ---- Buses -------------------------------------------------------------------------------

  numbered(pins) {
    return Object.fromEntries(Object.entries(pins).flatMap(([name, end]) => (this.pin[end]?.meter ? [[name, this.pin[end].chip]] : [])));
  }

  hardI2c(pins, port) {
    this.i2cPorts.push({ ...this.numbered(pins), port });
  }

  hardSpi(pins, port) {
    this.spiPorts.push({ ...this.numbered(pins), port });
  }

  // ---- Serial ports ------------------------------------------------------------------------

  // The page has one log for the ports that `serial` names. What somebody types there goes to the first one that listens.
  get talking() {
    return this.bench.serial.map((name) => this.unit[name]).filter((port) => port.isOn.value);
  }

  prints(name, byte) {
    if (!this.bench.serial.includes(name)) return;
    this.serialOut.push(byte);
    this.traffic.uart++;
  }

  serialIn(bytes) {
    this.talking.find((port) => port.listens.value)?.receive(bytes);
  }

  get baud() {
    return Math.round(this.talking[0]?.baud ?? 0);
  }

  // ---- For the verb debug ------------------------------------------------------------------

  debug({ action, address, count = 1, value }) {
    const { cpu } = this;
    const at = (Number(address) & ~3) >>> 0;
    if (action === 'registers') return { registers: Object.fromEntries(NAMES.slice(1).map((name, i) => [name, hex(cpu.core.get(0, i + 1))])) };
    if (action === 'read') return { words: Array.from({ length: count }, (_, i) => hex(at + i * 4 >= PRIVATE ? cpu.core.look(0, at + i * 4) : cpu.peek(at + i * 4))) };
    if (action !== 'write') throw new Error('Here debug can halt, resume, read registers, and read and write memory.');
    cpu.poke(at, Number(value));
    return {};
  }

  // ---- Time --------------------------------------------------------------------------------

  get pc() {
    return this.moment === null && this.cpu.acts ? this.cpu.core.get(this.cpu.asking, 32) >>> 0 : undefined;
  }

  // As in esp32.js.
  follow(table) {
    const calls = table && byTable(this.cpu, table, RISCV);
    return calls && (() => calls(0));
  }

  get nanos() {
    return this.moment ?? this.cpu.now;
  }

  get hz() {
    return this.cpu.hz;
  }

  later(ns, fn) {
    this.cpu.later(ns, fn);
  }

  catchUp() {
    for (const timer of this.timers) timer.catchUp();
  }

  // Runs until the chip's own clock reaches `seconds`, or the host's clock reaches `deadline`.
  run(seconds, deadline) {
    const { cpu } = this;
    const end = seconds * 1e9;
    while (cpu.time < end && !this.fault) {
      cpu.run(end, deadline);
      this.catchUp();
      if (!this.again) return;
      const why = this.again;
      this.again = null;
      this.power(why);
      if (performance.now() > deadline) return; // a chip can restart again and again, each time after a few microseconds
    }
  }
}
