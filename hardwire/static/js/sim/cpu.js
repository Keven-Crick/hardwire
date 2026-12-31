// A processor core in WebAssembly, as the rest of a chip sees it: memory, registers that do something, time and alarms.
// This side is the same for every core that is built on core.h: RISC-V, Xtensa, Arm.
//
// A unit of the chip hooks its registers, and sets alarms for what takes time. Between two alarms only the program runs. While every core
// waits for an interrupt, time jumps to the next alarm, so a chip that waits costs nothing.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const [LEFT, BUDGET, CYCLES, CORE, ASLEEP, FAULT] = [0, 1, 2, 3, 4, 5]; // words of `clock` in core.h
const [ON_READ, ON_WRITE, WHICH] = [0x8000, 0x4000, 0x3fff]; // bits of a hook
const RIGHTS = { r: 1, w: 2, x: 4, W: 8, U: 16 }; // W: only whole words, U: registers of units
const MOST = 0x4000; // cycles at a time, so that the host's clock is looked at often enough
const LONG = 2 ** 30; // the same while every core sleeps, because then they pass at once
const PAGE = 0x1000;

export class Cpu {
  time = 0; // in ns, at the start of the stretch that runs, or now if none does
  latest = 0; // that any core has seen
  cycle = 25; // ns
  alarms = [];
  spare = []; // alarms of later() that have rung
  next = Infinity; // no alarm is due before this
  stopped = false; // ends run()
  acts = false; // what happens just now is the doing of the instruction that the program is at, and not of an alarm or of somebody outside
  end = 0; // when run() returns
  rests = 0; // how often a stretch may still go on after hurry(), so that run() gets to look at the host's clock
  hot = null; // turns busy code into WebAssembly, see hot.js
  reads = [null];
  writes = [null];

  // registers: [[address, size], ...], whole blocks of 64 KB. [address, size, other]: the same registers as at the address `other`.
  // memory: bytes for RAM, ROM and flash together, see room(). calls: what else the core asks the page for, by name.
  constructor(wasm, { registers, memory, calls }) {
    const store = (at, value, size) => {
      this.acts = true;
      this.store(at >>> 0, value, size);
      this.acts = false;
    };
    const page = { ...calls, load: (at, size) => this.load(at >>> 0, size), store };
    const { exports } = new WebAssembly.Instance(wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm), { page });
    this.core = exports;
    this.free = Math.ceil(exports.__heap_base.value / PAGE) * PAGE;
    const count = registers.reduce((sum, [, size, other]) => sum + (other === undefined ? size / 4 : 0), 0);
    const missing = this.free + memory + count * 6 + 2 * PAGE - exports.memory.buffer.byteLength;
    if (missing > 0) exports.memory.grow(Math.ceil(missing / 0x10000));
    const { buffer } = exports.memory;
    this.memory = new Uint8Array(buffer); // all that the module has. An address of the chip is elsewhere in it, see place()
    this.words = new Uint32Array(buffer);
    this.pages = new Uint32Array(buffer, exports.at_pages(), 0x100000);
    this.clock = new Int32Array(buffer, exports.at_clock(), 6);

    // Registers are ordinary memory until somebody hooks them.
    const [at, hooks] = [this.room(count * 4), this.room(count * 2)];
    this.regs = new Uint32Array(buffer, at, count);
    this.hooks = new Uint16Array(buffer, hooks, count);
    exports.registers_at(at, hooks);
    this.blocks = new Int32Array(0x10000).fill(-1); // per 64 KB of addresses: where its registers begin
    let used = 0;
    for (const [address, size, other] of registers) {
      let first = other === undefined ? used : this.index(other);
      if (other === undefined) used += size / 4;
      this.map(address, size, at + first * 4, 'U');
      for (let block = address / 0x10000; block < (address + size) / 0x10000; block++, first += 0x4000) this.blocks[block] = first;
    }
  }

  // ---- Memory ------------------------------------------------------------------------------

  // Room for a memory of the chip, in that of the module.
  room(size) {
    const at = this.free;
    this.free += Math.ceil(size / PAGE) * PAGE;
    return at;
  }

  // From now on these addresses are the memory at `to`. rights: letters of RIGHTS, or '' for: nothing there any more.
  map(address, size, to, rights) {
    this.core.map(address, size, to, [...rights].reduce((sum, letter) => sum | RIGHTS[letter], 0));
  }

  // Where an address is in `memory`, or 0. Registers don't count.
  place(address) {
    const page = this.pages[address >>> 12];
    return page && !(page & RIGHTS.U) ? ((page & -PAGE) | (address & (PAGE - 1))) >>> 0 : 0;
  }

  // For DMA: `size` bytes at an address, or null. Whoever writes there calls changes() before.
  bytes(address, size) {
    const at = this.place(address);
    return at ? this.memory.subarray(at, at + size) : null;
  }

  changes(address, size) {
    this.core.changes(this.place(address), size);
  }

  word(address) {
    return this.words[this.place(address) >>> 2];
  }

  // For a debugger. Nothing happens to a register that is only looked at. An address that leads nowhere reads as 0.
  peek(address) {
    const i = this.index(address);
    return i < 0 ? this.core.peek(address) >>> 0 : this.regs[i];
  }

  poke(address, value) {
    if (this.index(address) >= 0) this.store(address, value, 4);
    else if (this.place(address)) {
      this.changes(address, 4);
      this.words[this.place(address) >>> 2] = value;
    } else throw new Error(`Nothing can be written at 0x${address.toString(16)}.`);
  }

  // ---- Registers ---------------------------------------------------------------------------

  // The number of a register: its place in `regs`. Negative if nothing is there.
  index(address) {
    const first = this.blocks[address >>> 16];
    return first < 0 ? -1 : first + ((address & 0xffff) >>> 2);
  }

  // Calls read(i) or write(value, i) instead of using the register as memory. i is its number.
  hook(i, { read, write }, count = 1) {
    const which = this.reads.push(read ?? null) - 1;
    this.writes.push(write ?? null);
    this.hooks.fill(which | (read ? ON_READ : 0) | (write ? ON_WRITE : 0), i, i + count);
  }

  load(address, size) {
    const i = this.index(address);
    if (i < 0) return (this.clock[FAULT] = 1);
    const hook = this.hooks[i];
    const value = hook & ON_READ ? this.reads[hook & WHICH](i) : this.regs[i];
    return size === 4 ? value : (value >>> ((address & 3) * 8)) & (size === 2 ? 0xffff : 0xff);
  }

  store(address, value, size) {
    const i = this.index(address);
    if (i < 0) {
      this.clock[FAULT] = 1;
      return;
    }
    if (size < 4) {
      const shift = (address & 3) * 8;
      const mask = (size === 2 ? 0xffff : 0xff) << shift;
      value = (this.regs[i] & ~mask) | ((value << shift) & mask);
    }
    const hook = this.hooks[i];
    if (hook & ON_WRITE) this.writes[hook & WHICH](value >>> 0, i);
    else this.regs[i] = value;
  }

  // The core that reads or writes a register just now.
  get asking() {
    return this.clock[CORE];
  }

  // ---- Time --------------------------------------------------------------------------------

  // Exact also in the middle of a stretch, when an instruction reads or writes a register. Cores take turns, so the second one begins earlier than
  // the first one has ended. For what they see together the clock stands still then, and never goes back.
  get now() {
    const now = this.time + (this.clock[BUDGET] - this.clock[LEFT]) * this.cycle;
    return now > this.latest ? (this.latest = now) : this.latest;
  }

  get hz() {
    return 1e9 / this.cycle;
  }

  // A program can choose a source that the chip doesn't have. Then nothing changes.
  set hz(hz) {
    if (!(hz > 0)) return;
    const { clock } = this;
    const done = clock[BUDGET] - clock[LEFT];
    this.time += done * this.cycle;
    clock[CYCLES] += done;
    clock[BUDGET] = clock[LEFT];
    this.cycle = 1e9 / hz;
    this.cut(this.next);
  }

  alarm(ring) {
    const alarm = { at: Infinity, ring };
    this.alarms.push(alarm);
    return alarm;
  }

  // at: a time in ns, or Infinity for never.
  set(alarm, at) {
    alarm.at = at;
    if (at >= this.next) return;
    this.next = at;
    this.cut(at);
  }

  // Calls fn once, when this many ns have passed.
  later(ns, fn) {
    const alarm =
      this.spare.pop() ??
      this.alarm(() => {
        this.spare.push(alarm);
        alarm.then();
      });
    alarm.then = fn;
    this.set(alarm, this.now + ns);
  }

  // The stretch that runs ends at this time, or earlier.
  cut(at) {
    const { clock } = this;
    const left = Math.max(0, Math.ceil((at - this.now) / this.cycle));
    if (left >= clock[LEFT]) return;
    clock[BUDGET] -= clock[LEFT] - left;
    clock[LEFT] = left;
  }

  // The program looks again and again whether it is this late. Nothing else happens before the next alarm, so go straight there.
  pass(until) {
    const cycles = Math.ceil((Math.min(until, this.next) - this.now) / this.cycle);
    if (cycles > 0) this.clock[LEFT] -= cycles;
  }

  // The same if it looks for something that this alarm does. By the time it has its answer, that is done.
  hurry(alarm) {
    this.pass(alarm.at);
    if (alarm.at > this.now) return;
    alarm.at = Infinity;
    if (this.rests-- > 0) {
      this.next = this.soonest(); // the stretch was only this short because of that alarm
      this.core.extend(Math.min(MOST, Math.ceil((Math.min(this.next, this.end) - this.now) / this.cycle)));
    }
    alarm.ring();
  }

  ring(alarm) {
    alarm.at = Infinity;
    alarm.ring();
  }

  soonest() {
    let least = Infinity;
    for (const { at } of this.alarms) if (at < least) least = at;
    return least;
  }

  // Ends run() as soon as the instruction in progress is done.
  stop() {
    this.stopped = true;
    this.cut(this.now);
  }

  // Runs until the chip's clock reaches `end`, or the host's clock reaches `deadline`, or somebody calls stop().
  run(end, deadline) {
    const { clock, core } = this;
    this.stopped = false;
    this.end = end;
    for (let n = 1; this.time < end && !this.stopped; n++) {
      const until = Math.min(end, this.next);
      this.rests = 100;
      if (until > this.time) {
        const cycles = core.run(Math.min(clock[ASLEEP] ? LONG : MOST, Math.ceil((until - this.time) / this.cycle)));
        this.time += cycles * this.cycle; // not in one line: the program can change the clock, and `time` with it
      }
      if (this.time >= this.next) {
        for (const alarm of this.alarms) if (alarm.at <= this.time) this.ring(alarm);
        this.next = this.soonest();
      }
      if (n % 16) continue;
      this.hot?.work();
      if (performance.now() > deadline) return;
    }
  }
}
