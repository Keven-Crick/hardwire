// The radio of an ESP32 chip, as far as its own software notices it: how it hands over frames of Wi-Fi, and gets those that are in the air. Espressif doesn't describe it. What is
// known comes from people who have watched the real one and the library that drives it: https://esp32-open-mac.be and esp32sim.
//
// Ported from esp32sim, commit 60e94fc, https://github.com/mikroverk/esp32sim
// Copyright (c) 2026 Joakim Eriksson, Alice and Mattia Fiumara. SPDX-License-Identifier: MIT
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { withFcs } from '../wifi/now.js';
import { Air } from '../wifi/air.js';
import { join } from '../wifi/keys.js';
import { Unit } from './unit.js';

const HAS_SENT = 1 << 7; // an event
const [FILLED, READY] = [0x40000000, 0x80000000]; // bits in the first word of a piece of the list
const [FOR_STATION, FOR_NETWORK] = [1 << 28, 1 << 29]; // for which side of the program a frame is
const LOW = 0xfffff; // the bits of an address that the registers have
const MOST = 256; // frames that wait. What is too much is lost, as in a real access point
const SOON = 100e3; // ns until it looks again whether the program is done with the last frame
const STUCK = 50e6; // ns after which it goes on without that
const LOUD = -40; // dBm
const onAir = (bytes) => 50e3 + bytes * 330; // ns: 24 Mbit/s

export class Wifi extends Unit {
  static LAYOUT = {
    RELOAD: 0x84, FIRST: 0x88, NEXT: 0x8c, LAST: 0x90, // the list of pieces of memory for frames that come in
    EVENTS: 0xc3c, EVENTS_CLEAR: 0xc40, 'FAILED#': { offset: 0xca4, row: [0, 2, 4] }, SENT_CLEAR: 0xcac, SENT: 0xcb0, 'SEND#': { offset: 0xd08, row: [0, 11, -8] }, READY: 0xd14, 'RESULT#': { offset: 0x1320, row: [0, 11, -76] },
    TIME_ORDER: { offset: 0x200c, fields: { READ_TIME0: ['1:0', ''], SET_TIME0: ['4', ''] } }, NEW_TIME0: 0x2010, TIME0: 0x2018, // a clock for the network, in us, two words
  };

  waiting = []; // frames that are in the air: { frame, at, channel, isForNetwork }
  first = 0; // where the list begins that the program has given
  next = 0; // the piece of it that comes next. Only the low bits, 0: none
  last = 0; // the one that was filled last
  isNew = false; // the program has given another list since then
  since = 0; // when that was

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const { reset: [unit, register] } = (this.form = chip.map.wifi);
    this.high = chip.map.dma.high;
    if (this.form.random) cpu.hook(cpu.index(this.form.random), { read: () => crypto.getRandomValues(new Uint32Array(1))[0] });
    this.air = chip.air = new Air(cpu, { toChip: (frame, ns, about) => this.comes({ frame, at: cpu.now + ns, ...about }) });
    this.arrives = cpu.alarm(() => this.deliver());
    this.allowed = this.has('EVENTS_ALLOWED') ? this.at('EVENTS_ALLOWED') : null; // in the later chips all are
    this.isOn = this.maybe('LISTENS');

    this.on('EVENTS_CLEAR', { write: (value) => this.changes(regs[this.at('EVENTS')] & ~value) });
    if (this.allowed) cpu.hook(this.allowed, { write: (value) => ((regs[this.allowed] = value), this.changes(regs[this.at('EVENTS')])) });
    this.on('SENT_CLEAR', { write: (value) => (regs[this.at('SENT')] &= ~value) });
    this.on('FAILED#', { write: () => {} });
    this.on('READY', { read: () => regs[this.at('READY')] | 1 });
    this.on('FIRST', {
      write: (value) => {
        const before = this.first;
        this.first = value & LOW;
        this.isNew = true;
        this.next ||= this.first;
        this.show();
        if (!before && this.first) this.air.listens(true);
      },
    });
    this.on('RELOAD', {
      write: (value) => {
        regs[this.at('RELOAD')] = value & ~1;
        if (value & 1) this.next ||= this.first;
        this.show();
      },
    });

    const queues = Array.from({ length: this.block.count('SEND#') }, (_, n) => ({ from: 0, done: cpu.alarm(() => this.sends(n)) }));
    this.queues = queues;
    this.on('SEND#', {
      write: (value, n) => {
        regs[this.at('SEND#', n)] = value;
        if (!(value & READY)) return;
        queues[n].from = this.high | (value & LOW);
        this.free = Math.max(cpu.now, this.free ?? 0) + onAir((cpu.word(queues[n].from) >>> 12) & 0xfff);
        cpu.set(queues[n].done, this.free);
      },
    });

    // Its clocks. A program reads one by an order, and sets it in the same way.
    if (this.has('MICROS')) this.on('MICROS', { read: () => cpu.now / 1000 });
    this.clocks = [0, 1, 2].filter((n) => this.has(`TIME${n}`)).map((n) => ({ at: this.at(`TIME${n}`), from: this.at(`NEW_TIME${n}`), read: this.field(`READ_TIME${n}`).bits, set: this.field(`SET_TIME${n}`).bits, ahead: 0 }));
    this.on('TIME_ORDER', {
      write: (value) => {
        const now = Math.floor(cpu.now / 1000);
        for (const clock of this.clocks) {
          if (value & clock.read) [regs[clock.at], regs[clock.at + 1]] = [now + clock.ahead, (now + clock.ahead) / 2 ** 32];
          if (value & clock.set) clock.ahead = regs[clock.from] + regs[clock.from + 1] * 2 ** 32 - now;
        }
        regs[this.at('TIME_ORDER')] = this.clocks.reduce((rest, { set }) => rest & ~set, value);
      },
    });

    const block = chip.registers.blocks[unit];
    const at = cpu.index(block.base) + block.at(register);
    cpu.hook(at, { write: (value) => { regs[at] = value; if (value & 4) this.reset(); } });
  }

  // What the program reads about the list.
  show() {
    const { cpu: { regs }, form } = this;
    const all = (at) => (at && form.isWhole ? this.high | at : at) >>> 0;
    [regs[this.at('FIRST')], regs[this.at('NEXT')], regs[this.at('LAST')]] = [all(this.first), all(this.next), form.isWhole ? all(this.last) : this.last && this.last | 0x1000000];
  }

  changes(events) {
    const { chip, cpu: { regs }, name } = this;
    regs[this.at('EVENTS')] = events;
    chip.interrupt(chip.source(name), (events & (this.allowed ? regs[this.allowed] : -1)) !== 0);
  }

  // A frame of the program has gone out. Its last four bytes are room for the check sum.
  sends(n) {
    const { cpu, cpu: { regs }, queues } = this;
    const { from } = queues[n];
    const [head, at] = [cpu.word(from), cpu.word(from + 4)];
    const size = ((head >>> 12) & 0xfff) - 4;
    const frame = size >= 24 ? cpu.bytes(at, size)?.slice() : null;
    regs[this.at('SEND#', n)] &= ~0xc0000000;
    regs[this.at('RESULT#', n)] &= ~0xf000; // it went well
    regs[this.at('SENT')] |= 1 << n;
    this.changes(regs[this.at('EVENTS')] | HAS_SENT);
    if (frame?.length >= 24) this.air.hear(frame);
  }

  // ---- Frames that come in -----------------------------------------------------------------

  comes(one) {
    if (this.waiting.length >= MOST || (this.has('LISTENS') && !this.isOn.value)) return;
    this.waiting.push(one);
    if (this.waiting.length === 1) this.cpu.set(this.arrives, one.at);
  }

  // One after the other, and only when the program has seen the last one.
  deliver() {
    const { cpu, waiting } = this;
    const [one] = waiting;
    if (!one) return;
    if (one.at > cpu.now) return cpu.set(this.arrives, one.at);
    if (this.last && cpu.word(this.high | this.last) & FILLED && cpu.now - this.since < STUCK) return cpu.set(this.arrives, cpu.now + SOON);
    waiting.shift();
    this.fill(one);
    if (waiting.length) cpu.set(this.arrives, Math.max(waiting[0].at, cpu.now + onAir(waiting[0].frame.length)));
  }

  // Puts a frame into the next piece of memory. If the program has none ready, it is lost, as in the real chip.
  fill({ frame, channel, isForNetwork }) {
    const { cpu, form } = this;
    const size = form.head + frame.length + 4;
    const isReady = () => {
      const head = this.next ? cpu.word(this.high | this.next) : 0;
      return (head & (READY | FILLED)) >>> 0 === READY && (head & 0xfff) >= size && cpu.place(cpu.word((this.high | this.next) + 4)) !== 0;
    };
    if (!isReady() && this.isNew) this.next = this.first;
    this.isNew = false;
    if (!isReady()) return;
    const from = this.high | this.next;
    const to = cpu.word(from + 4);
    const about = new Uint32Array(form.head / 4);
    about.set(form.about({ match: isForNetwork ? FOR_NETWORK : FOR_STATION, loud: LOUD, channel, now: cpu.now / 1000 }));
    about[about.length - 1] = frame.length + 4;
    const buffer = cpu.bytes(to, size);
    if (buffer?.length !== size) return;
    cpu.changes(to, size);
    buffer.set(join(new Uint8Array(about.buffer), withFcs(frame)));
    cpu.words[cpu.place(from) >>> 2] = ((cpu.word(from) & ~0xfff000) | (size << 12) | READY | FILLED) >>> 0;
    this.last = this.next;
    this.next = cpu.word(from + 8) & LOW;
    this.since = cpu.now;
    this.show();
    this.changes(cpu.regs[this.at('EVENTS')] | form.hasFrame);
  }

  reset() {
    super.reset();
    this.waiting.length = 0;
    Object.assign(this, { first: 0, next: 0, last: 0, isNew: false, since: 0 });
    for (const { done } of this.queues) this.cpu.set(done, Infinity);
    this.cpu.set(this.arrives, Infinity);
    this.show();
    this.changes(0);
    this.cpu.regs[this.at('SENT')] = 0;
    this.air.listens(false);
  }
}
