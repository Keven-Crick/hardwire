// An Arm processor, Cortex-M0+ or M33, as the rest of a chip sees it. The processor itself is in arm.wasm, made from arm.c. What it has in common
// with the others is in cpu.js.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Cpu } from './cpu.js';

// id: what the register CPUID says. floats: 1 if it has a floating point unit.
export const MODELS = {
  M0: { model: 0, id: 0x410cc601, priorities: 0xc0 },
  M33: { model: 33, id: 0x410fd214, priorities: 0xf0, floats: 1 },
};

// The words of `chip` in arm.c. The last one is not a setting, see hook().
const WORDS = ['model', 'id', 'interrupts', 'priorities', 'floats', 'bits', 'coprocessors', 'reference', 'quick', 'waits', 'regions', 'gates', 'beside', 'touched'];
const PLACES = Object.fromEntries(WORDS.map((name, i) => [name, i]));
const [PC, EXCEPTION, STOPPED, FAULT_PC, FAULT_AT, FAULT_BITS] = [15, 19, 24, 25, 26, 27]; // numbers for get()
const [LOCKED, BROKE, RESET] = [1, 2, 3]; // why it has stopped. Anything else is a crash whose handler goes round in circles
const HARD_FAULT = 3;
const [BUDGET, LEFT, REFUSED] = [1, 0, 5]; // words of `clock` in core.h
const [START, CYCLE, LATEST] = [0, 1, 2]; // of `times` in arm.c

const hex = (value) => `0x${(value >>> 0).toString(16).padStart(8, '0')}`;

export class Arm extends Cpu {
  feeds = []; // SPI units that the core serves by itself at times, see feed.js
  halted = null; // why the program can't go on: { reset: true }, { breakpoint: number } or { crash: text }

  // memory and registers as in cpu.js. chip: one of MODELS, plus interrupts: how many, and what else arm.c has in `chip`.
  constructor(wasm, { registers, memory, ...chip }) {
    const coprocessor = (n, w) => {
      this.acts = true; // it can move pins, too
      this.coprocessor(n, w >>> 0);
      this.acts = false;
    };
    super(wasm, { registers, memory, calls: { coprocessor, halt: (n) => this.halt(n), deliver: () => this.deliver() } });
    this.chip = new Uint32Array(this.memory.buffer, this.core.at_chip(), WORDS.length);
    for (const name of WORDS) this.setting(name, chip[name] ?? 0);
    // The core reads the clock too.
    const { run } = this.core;
    const times = (this.times = new Float64Array(this.memory.buffer, this.core.at_times(), 3));
    times[CYCLE] = this.cycle;
    this.core = { ...this.core, run: (cycles) => ((times[START] = this.time), run(cycles)) };
  }

  get now() {
    const { clock, times } = this;
    const now = this.time + (clock[BUDGET] - clock[LEFT]) * this.cycle;
    return now > times[LATEST] ? (times[LATEST] = now) : times[LATEST];
  }

  get hz() {
    return super.hz;
  }

  set hz(hz) {
    super.hz = hz;
    this.times[START] = this.time;
    this.times[CYCLE] = this.cycle;
  }

  setting(name, value) {
    this.chip[PLACES[name]] = value;
  }

  // steady: what is read there only changes when an alarm rings or the program writes something. Then a program that asks again and again only waits,
  // and the core lets the time up to the next alarm pass at once. For any other register the core has to know that it was read.
  hook(i, { read, write, steady }, count) {
    const noted = read && !steady ? (n) => (this.setting('touched', 1), read(n)) : read;
    super.hook(i, { read: noted, write }, count);
  }

  // The parts get what the program has sent by hand. That has to be before anything else happens to the pins.
  deliver() {
    for (const feed of this.feeds) feed.deliver();
  }

  run(end, deadline) {
    super.run(end, deadline);
    this.deliver();
  }

  interrupt(number, on, n = 0) {
    this.core.interrupt(n, number, on ? 1 : 0);
  }

  // Nothing answers at the address that the program reads or writes just now.
  refuse() {
    this.clock[REFUSED] = 1;
  }

  // Starts at a table of handlers: stack pointer and first instruction are in its first two words.
  start(vectors, n = 0) {
    this.halted = null;
    this.core.start(n, vectors);
  }

  coprocessor() {}

  halt(n) {
    const get = (what) => this.core.get(n, what) >>> 0;
    const why = get(STOPPED);
    if ((why & 255) === RESET) this.halted = { reset: true };
    else if ((why & 255) === BROKE && get(EXCEPTION) !== HARD_FAULT) this.halted = { breakpoint: why >>> 8, pc: get(PC) };
    else this.halted = { crash: describe(get(FAULT_PC), get(FAULT_AT), get(FAULT_BITS), (why & 255) === LOCKED) };
    this.stop();
  }
}

// A fault in words. The addresses are those that a crash report or a debugger uses.
function describe(pc, at, bits, isLocked) {
  const what =
    bits & 0x8000 ? `it read or wrote ${hex(at)}, where this chip has nothing`
    : bits & 0x100 ? `it jumped to ${hex(at)}, where there is no program`
    : bits & 0x10000 ? 'the processor doesn’t know the instruction there'
    : bits & 0x20000 ? `it jumped to the address ${hex(at)}, which is not that of a function`
    : bits & 0x80000 ? 'it uses the floating point unit, which is off'
    : bits & 0x1000000 ? `it read or wrote several bytes at ${hex(at)}, an address that this processor can only use byte by byte`
    : 'an exception that nothing handles';
  return `The program crashed at ${hex(pc)}: ${what}.${isLocked ? ' That happened while it was handling another crash.' : ''}`;
}
