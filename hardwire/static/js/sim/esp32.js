// ESP32 chips. The program starts as in the real chip: from the boot ROM, through the boot loader, with the image exactly as it was built.
// The processor is a core in WebAssembly, see cpu.js. What the units do is in esp32/, and what differs from chip to chip in esp32/chips.js.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { ROLE } from './bench.js';
import { Board, noRadio } from './board.js';
import { byTable, byWindows, RISCV } from './calls.js';
import { Cpu } from './cpu.js';
import { Aes } from './esp32/aes.js';
import { Adc } from './esp32/analog.js';
import { CHIPS } from './esp32/chips.js';
import { Cache, FlashPort } from './esp32/flash.js';
import { I2c } from './esp32/i2c.js';
import { I2s } from './esp32/i2s.js';
import { Mcpwm } from './esp32/mcpwm.js';
import { Gpio } from './esp32/pins.js';
import { Ledc, Rmt } from './esp32/pulses.js';
import { Console, Uart, UsbSerial } from './esp32/serial.js';
import { Rsa } from './esp32/rsa.js';
import { Sha } from './esp32/sha.js';
import { Dma, Spi } from './esp32/spi.js';
import { AnalogBus, Efuse, Interrupts, Random, Rtc, System } from './esp32/system.js';
import { SysTimer, TimerGroup } from './esp32/timers.js';
import { Wifi } from './esp32/wifi.js';
import { Hot } from './hot.js';
import { Registers } from './registers.js';

const MB = 0x100000;

// The units that a chip has if its register file has them. They are made in this order: the others need the clocks. `units` in chips.js can add
// some, put another class in the place of one of these, or leave one out (null).
const UNITS = {
  SYSTEM: System, INTERRUPT_CORE0: Interrupts, GPIO: Gpio, RTC_CNTL: Rtc, EFUSE: Efuse, RNG: Random, I2C_ANA_MST: AnalogBus, EXTMEM: Cache, SPI1: FlashPort, SYSTIMER: SysTimer, TIMG0: TimerGroup, TIMG1: TimerGroup,
  UART0: Uart, UART1: Uart, UART2: Uart, USB_DEVICE: UsbSerial, SHA: Sha, DMA: Dma, SPI2: Spi, SPI3: Spi, I2C0: I2c, I2C1: I2c, I2S0: I2s, I2S1: I2s, APB_SARADC: Adc, LEDC: Ledc, RMT: Rmt,
  AES: Aes, RSA: Rsa, WIFI: Wifi,
  MCPWM0: Mcpwm, MCPWM1: Mcpwm,
};
const SAME = { I2C0: 'I2C_EXT0', I2C1: 'I2C_EXT1', APB_SARADC: 'APB_ADC' }; // units whose interrupt has another name
const EVERYTHING = [1, 0xf, 0x10, 0x12, 0x13]; // causes of a restart that also reach the part that is always on
const ONLY_CPU = [0xb, 0xc, 0xd, 0x11];

export class Esp32 extends Board {
  unit = {}; // name -> unit
  again = []; // what has to start again: [why, which core]
  moment = null; // the time of what happens to the pins just now, if it isn't the present
  catchingUp = false; // prevents re-entrant catchUp while lazy edges settle pins
  temperature = 27; // of the chip, in degrees C
  matrix = []; // the interrupts of each processor core
  ports = { spi: [], i2c: [], parallel: [], i2s: [], pdm: [] }; // where parts are connected: the numbers of their pins, and `port`, see buses.js
  pinAt = []; // the number of a GPIO -> its pin. Those that lead nowhere on this board are missing
  // Three of the units are special for the whole chip, and don't have the same name in each:
  rtc = null; // stays on while the rest sleeps: { cores: [{ cause }], asleep, holds(core), wake(cause) }
  system = null; // has the clocks: { holds(core) }
  converters = null; // for the analog inputs: { volts }
  air = null; // what is around its radio, see wifi/air.js. Not every chip has one here

  // files: { wasm: the processor core, rom: the boot ROM, registers: the register file }
  constructor(bench, image, { wasm, rom, registers }) {
    super();
    const map = (this.map = CHIPS[bench.model]);
    const size = flashSize(image, map, bench);
    this.registers = new Registers(registers);
    const units = { ...UNITS, ...map.units };
    for (const [name, [at, more = {}]] of Object.entries(map.more)) this.registers.add(name, at, { ...units[name].LAYOUT, ...more });
    Object.assign(this.registers.interrupts, map.sources);
    this.clocks = { ...map.clocks, apb: map.clocks.xtal, uart: [0, map.clocks.xtal, map.clocks.fast, map.clocks.xtal] };

    const more = bench.psram?.size ?? 0;
    const total = Object.values(map.memory).reduce((sum, [bytes]) => sum + bytes, size + more + 0x1000);
    const cpu = (this.cpu = new Cpu(wasm, { registers: map.registers, memory: total }));
    this.memory = {};
    for (const [name, [bytes, ...places]] of Object.entries(map.memory)) {
      const at = cpu.room(bytes);
      this.memory[name] = cpu.memory.subarray(at, at + bytes);
      for (const [address, rights, from = 0] of places) cpu.map(address, bytes - from, at + from, rights);
    }
    this.memory.rom.set(rom);
    const at = cpu.room(size);
    this.flash = cpu.memory.subarray(at, at + size).fill(0xff);
    this.flash.set(image);
    if (more) {
      const at = cpu.room(more);
      Object.assign(this, { psram: cpu.memory.subarray(at, at + more), psramLines: bench.psram.lines });
    }
    cpu.core.controller_at?.(map.controller);
    if (map.hot) cpu.hot = new Hot(cpu, map.hot);
    this.console = new Console(this, bench.serial);
    for (const [name, Kind] of Object.entries(units)) if (Kind && name in this.registers.blocks) new Kind(this, name);
    if (map.radio) this.withoutRadio(map.radio);
    if (map.ready) this.calibrated(map.ready);
    this.setPins(bench, (i) => bench.numbers?.[i] ?? Number(bench.pins[i].replace('GPIO', '')));
    for (const pin of this.pins) this.pinAt[pin.chip] = pin;
    this.power(1);
  }

  // ---- For the units -----------------------------------------------------------------------

  // The number of an interrupt.
  source(name) {
    const number = this.registers.interrupts[name] ?? this.registers.interrupts[SAME[name]];
    if (number === undefined) throw new Error(`The register file of the ${this.registers.chip} has no interrupt ${name}.`);
    return number;
  }

  interrupt(source, isUp) {
    for (const matrix of this.matrix) matrix.set(source, isUp);
  }

  // A serial port has sent a byte.
  prints(port, byte) {
    this.console.print(port, byte);
  }

  // A program that switches on the radio would wait for it forever.
  withoutRadio({ does, at }) {
    const stop = () => {
      this.fault = noRadio(this.bench.name, does);
      this.cpu.stop();
      return 0;
    };
    for (const [address, size] of at) this.cpu.hook(this.cpu.index(address), { read: stop, write: stop }, size / 4);
  }

  // Registers in which software waits until a part of the chip is calibrated, or has stopped: [address, bits that are set then, bits that are not, bits that start it].
  // Here that takes no time.
  calibrated(all) {
    const { cpu, cpu: { regs } } = this;
    for (const [address, isSet, isClear = 0, start = 0] of all) {
      const at = cpu.index(address);
      cpu.hook(at, { read: () => (regs[at] & ~(isSet | isClear)) | ((regs[at] & start) === start ? isSet : 0) });
    }
  }

  // The chip starts again, or one of its cores, as soon as the instruction that wants this is done.
  restart(cause, core = 0) {
    this.again.push([cause, core]);
    this.cpu.stop();
  }

  // cause: the number that the program reads as the reason for the start. It also says how much of the chip starts over. pc: where that core was.
  power(cause, core = 0, pc = 0) {
    const { cpu, unit, map, rtc, registers: { blocks } } = this;
    const { cores } = rtc;
    if (ONLY_CPU.includes(cause)) {
      cores[core].cause.value = cause;
      if (core) return this.startCore(core);
      for (const [address, size] of map.ofCpu) cpu.regs.fill(0, cpu.index(address), cpu.index(address) + size / 4);
    } else {
      const [first, last] = [cpu.index(map.always[0]), cpu.index(map.always[0]) + map.always[1] / 4];
      const kept = EVERYTHING.includes(cause) ? null : cpu.regs.slice(first, last);
      cpu.regs.fill(0);
      for (const { base, resets } of Object.values(blocks)) for (const [at, value] of resets) cpu.regs[cpu.index(base) + at] = value;
      for (const one of Object.values(unit)) if (!kept || one.base < first || one.base >= last) one.reset();
      if (kept) cpu.regs.set(kept, first);
      for (const one of cores) one.cause.value = cause;
    }
    if (map.stoppedAt) cpu.regs[cpu.index(map.stoppedAt)] = pc;
    rtc.asleep = null;
    this.console.reset();
    if (EVERYTHING.includes(cause)) this.isFresh = true;
    this.startCore(0);
  }

  startCore(core) {
    this.cpu.core.start(core, this.map.start ?? 0x40000000);
    this.matrix[core].tell();
    this.settleCores();
  }

  // The chip falls asleep, and wakes after `ns`. What runs on the fast clocks stands still in between.
  pause() {
    for (const unit of Object.values(this.unit)) unit.pause?.();
    this.settleCores();
  }

  resume(ns) {
    for (const unit of Object.values(this.unit)) unit.resume?.(ns);
    this.settleCores();
  }

  // Decides which cores run now.
  settleCores() {
    const { rtc, system } = this;
    for (let core = 0; core < rtc.cores.length; core++) this.cpu.core.stall(core, rtc.holds(core) || system.holds(core));
  }

  // ---- Pins --------------------------------------------------------------------------------

  // One that leads nowhere on this board has the level that the chip itself gives it.
  settlePin(number) {
    const pin = this.pinAt[number];
    if (pin) return this.settle(pin);
    const { GPIO: gpio } = this.unit;
    const level = +(gpio.output(number) ?? gpio.pins[number].pull === true);
    if (level !== gpio.lines[number]) gpio.input(number, level);
  }

  output({ chip }) {
    return this.unit.GPIO.output(chip);
  }

  pullUp({ chip }) {
    return this.unit.GPIO.pins[chip].pull === true;
  }

  tell(pin, at) {
    pin.lead?.drive(pin.out);
    for (const fn of pin.drives) fn(at);
    for (const fn of pin.edges) fn(pin.line, at);
  }

  pullDown({ chip }) {
    return this.unit.GPIO.pins[chip].pull === false;
  }

  catchUp() {
    if (this.catchingUp) return;
    this.catchingUp = true;
    try {
      const { now } = this.cpu;
      const units = ['LEDC', 'MCPWM0', 'MCPWM1'].map((name) => this.unit[name]).filter(Boolean);
      const active = [];
      for (const unit of units) {
        for (const item of unit.sources()) {
          const event = unit.nextEdge(item, now);
          if (event) active.push({ unit, item, event });
        }
      }
      while (active.length) {
        let best = 0;
        for (let i = 1; i < active.length; i++) if (active[i].event.at < active[best].event.at) best = i;
        const one = active[best];
        one.unit.emit(one.item, one.event);
        one.event = one.unit.nextEdge(one.item, now);
        if (!one.event) active.splice(best, 1);
      }
      for (const unit of units) unit.afterCatchUp(now);
    } finally {
      this.catchingUp = false;
    }
  }

  input({ chip }, level) {
    this.unit.GPIO.input(chip, level);
  }

  analog(name, volts) {
    this.converters?.volts.set(this.pin[name].chip, volts);
  }

  role({ name, chip }) {
    return this.sampled.has(name) ? ROLE.adc : this.unit.GPIO.role(chip);
  }

  // ---- Buses -------------------------------------------------------------------------------

  // The names of pins as numbers. The ends of wires that are not pins are left out.
  numbered(pins) {
    return Object.fromEntries(Object.entries(pins).flatMap(([name, end]) => (this.pin[end] ? [[name, this.pin[end].chip]] : [])));
  }

  hardSpi(pins, port) {
    this.ports.spi.push({ ...this.numbered(pins), port });
    this.unit.GPIO.version++; // so that the units look again
  }

  hardI2c(pins, port) {
    this.ports.i2c.push({ ...this.numbered(pins), port });
    this.unit.GPIO.version++;
  }

  hardParallel(pins, port) {
    this.ports.parallel.push({ ...this.numbered(pins), D: pins.D.map((end) => this.pin[end]?.chip), port });
    this.unit.GPIO.version++;
  }

  hardI2s(pins, port) {
    this.ports.i2s.push({ ...this.numbered(pins), port });
    this.unit.GPIO.version++;
  }

  hardPdm(pins, port) {
    this.ports.pdm.push({ ...this.numbered(pins), port });
    this.unit.GPIO.version++;
  }

  // ---- Serial ports ------------------------------------------------------------------------

  serialIn(bytes) {
    const { ports } = this.console;
    const usesUsb = ports.length > 1 ? this.unit.USB_DEVICE.listens : ports[0] === 'USB_DEVICE';
    this.unit[usesUsb ? 'USB_DEVICE' : 'UART0'].receive(bytes);
  }

  get baud() {
    return Math.round(this.unit.UART0.baud);
  }

  // ---- For the verb debug ------------------------------------------------------------------

  debug({ action, address, count = 1, value }) {
    const { cpu } = this;
    const hex = (number) => `0x${(number >>> 0).toString(16).padStart(8, '0')}`;
    const at = (Number(address) & ~3) >>> 0;
    if (action === 'registers') return { registers: Object.fromEntries(Object.entries(this.map.debug).map(([name, number]) => [name, hex(cpu.core.get(0, number))])) };
    if (action === 'read') return { words: Array.from({ length: count }, (_, i) => hex(cpu.peek(at + i * 4))) };
    if (action !== 'write') throw new Error('Here debug can halt, resume, read registers, and read and write memory.');
    cpu.poke(at, Number(value));
    return {};
  }

  // ---- Time --------------------------------------------------------------------------------

  // Where the program is, if what happens just now is its doing.
  get pc() {
    return this.moment === null && this.cpu.acts ? this.cpu.core.get(this.cpu.asking, this.map.debug.pc) >>> 0 : undefined;
  }

  // A function that says which calls have led there. table: see calls.js. An Xtensa needs none, and a RISC-V core says nothing without one.
  follow(table) {
    const { cpu, map } = this;
    const calls = map.debug.windowbase ? byWindows(cpu) : table && byTable(cpu, table, RISCV);
    return calls && (() => calls(cpu.asking));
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

  // Runs until the chip's own clock reaches `seconds`, or the host's clock reaches `deadline`.
  run(seconds, deadline) {
    const { cpu } = this;
    const end = seconds * 1e9;
    while (cpu.time < end && !this.fault) {
      if (this.isFresh) this.unit.GPIO.latch();
      this.isFresh = false;
      cpu.run(end, deadline);
      this.catchUp();
      if (!this.again.length) return;
      for (const [cause, core] of this.again.splice(0)) this.power(cause, core, cpu.core.get(core, this.map.debug.pc));
      if (performance.now() > deadline) return; // a chip can restart again and again, each time after a few microseconds
    }
  }
}

const PROGRAM = [0x32, 0x54, 0xcd, 0xab]; // how the description of a program begins, right behind the first header. That of a boot loader begins with another byte

// How large the flash is: as on the board, but at least what the image was built for. With less, the program doesn't start.
function flashSize(image, map, bench) {
  const head = image.subarray(map.loaderAt ?? 0);
  if (head[0] !== 0xe9 || PROGRAM.every((byte, i) => head[32 + i] === byte)) {
    throw new Error(`This file has no boot loader. The virtual ${bench.name} needs the whole image from address 0 on: boot loader, partition table and program in one file, such as the .merged.bin that Arduino makes.`);
  }
  if (head[12] !== map.id) throw new Error(`This image is for another chip. The ${bench.name} has an ${bench.chip}.`);
  const size = 2 ** Math.ceil(Math.log2(Math.max(bench.flash ?? 4 * MB, (head[3] >> 4 < 6 ? 1 << (head[3] >> 4) : 1) * MB, image.length)));
  if (size > 32 * MB) throw new Error(`This image is for a board with ${size / MB} MB of flash. The virtual one can have 32 MB at most.`);
  return size;
}
