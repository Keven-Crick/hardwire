// When the PIO machines of the RP2040 and RP2350 do something. rp2350js steps each of them in every cycle of the chip, which is exact and slow. But most of
// the time a machine only counts: down a delay, or in a loop of jumps, as for a tone or a servo. This goes from one cycle in which something happens to the
// next. In between it leaves the machines alone, until somebody looks at them.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Tape } from './rp2-i2s.js';

// WaitType in rp2350js: what a machine waits for.
const [WAIT_PIN, WAIT_RX, WAIT_IRQ] = [1, 2, 4];

// Bits of EXECCTRL
const SIDE_IS_OPTIONAL = 1 << 30;
const SIDE_IS_DIRECTION = 1 << 29;

const PROGRAM = 0x48; // where the registers with the 32 instructions begin, and behind them
const SETTINGS = 0xc8; // those of the machines
const NOTHING = 0xa042; // mov y, y
const JUMP_IF_PIN = 0x00c0; // jmp pin, without its delay and where it goes
const LONGEST = 12; // instructions in a loop that is recognised
const MOST = 2 ** 28; // counts at a time

export class Machines {
  time = 0; // how far they have run, in ns
  quiet = null; // cycles after that in which all of them only count, or null if that has to be found out again
  heedsPins = false; // whether that depends on the level of a pin
  sounds = []; // the parts with I2S, see rp2-i2s.js
  tapes = new Map(); // machine -> its Tape, or null
  playing = []; // the same for each active machine, as long as `quiet` holds

  constructor(mcu) {
    this.mcu = mcu;
    // Whoever looks at a machine or changes something for it finds it as it is at that moment.
    const watch = (object, name, then) => {
      const was = object[name].bind(object);
      object[name] = (...args) => {
        this.catchUp();
        this.quiet = null;
        const result = was(...args);
        then?.(...args);
        return result;
      };
    };
    for (const pio of mcu.pio) {
      watch(pio, 'readUint32');
      watch(pio, 'writeUint32', (offset) => {
        pio.checkChangedPins(); // the program can have a machine carry out an instruction by hand
        if (offset >= PROGRAM && offset < PROGRAM + 128) pio.canAskPin = pio.instructions.some((opcode) => (opcode & 0xe0e0) === JUMP_IF_PIN);
        if (offset >= SETTINGS) this.tapes.clear();
      });
      watch(pio, 'reset');
    }
    watch(mcu, 'updatePioActiveLists');
    const setInput = mcu.gpioInputValueHasBeenSet.bind(mcu);
    mcu.gpioInputValueHasBeenSet = (index) => {
      if (this.quiet === null || this.heedsPins) {
        this.catchUp();
        this.quiet = null;
      }
      setInput(index);
    };
  }

  get cycle() {
    return 1e9 / this.mcu.clkSys;
  }

  // When a machine does something next, in ns. Infinity if all of them wait for the program, a wire or each other.
  get next() {
    if (!this.mcu.pioActiveSmCount) return Infinity;
    this.quiet ??= this.findQuiet();
    return this.time + (this.quiet + 1) * this.cycle;
  }

  // Goes to that moment and lets it happen.
  step() {
    this.pass(this.quiet);
    this.mcu.clock.nanosCounter = this.time += this.cycle;
    this.quiet = null;
    this.mcu.stepPios(1);
  }

  // Up to the chip's clock. Nothing happens on the way, because whoever moves the clock looks at `next` before.
  catchUp() {
    const { nanosCounter } = this.mcu.clock;
    if (!this.mcu.pioActiveSmCount) this.time = nanosCounter;
    const cycles = Math.floor((nanosCounter - this.time) / this.cycle);
    if (cycles <= 0) return;
    this.quiet ??= this.findQuiet();
    this.pass(Math.min(cycles, this.quiet));
  }

  // Lets cycles go by in which the machines only count, or play.
  pass(cycles) {
    if (cycles <= 0) return;
    const { cycle, playing, time } = this;
    const { pioActiveSms, pioActiveSmCount } = this.mcu;
    this.time += cycles * cycle;
    if (this.quiet !== null) this.quiet -= cycles;
    for (let i = 0; i < pioActiveSmCount; i++) {
      const sm = pioActiveSms[i];
      let counts = cycles;
      const before = sm.clockDiv === 256 ? 0 : sm.curClockPhase;
      if (sm.clockDiv !== 256) {
        const phase = sm.curClockPhase + cycles * 256;
        counts = Math.floor(phase / sm.clockDiv);
        sm.curClockPhase = phase - counts * sm.clockDiv;
      }
      if (!sm.enabled || !counts) continue;
      if (!sm.waiting && playing[i]) playing[i].go(sm, counts, time, before, cycle);
      else if (!sm.waiting) goOn(this.mcu, sm, counts);
      else if (sm.waitType >= WAIT_RX && sm.waitType !== WAIT_IRQ) sm.pio.fdebug |= 1 << (sm.index + (sm.waitType === WAIT_RX ? 0 : 24)); // that it waited can be read
    }
  }

  findQuiet() {
    const { pioActiveSms, pioActiveSmCount } = this.mcu;
    let least = Infinity;
    this.heedsPins = false;
    for (let i = 0; i < pioActiveSmCount; i++) this.heedsPins ||= heedsPins(pioActiveSms[i]);
    for (let i = 0; i < pioActiveSmCount && least > 0; i++) {
      this.playing[i] = this.heedsPins ? null : this.tapeOf(pioActiveSms[i]);
      least = Math.min(least, this.quietOf(pioActiveSms[i], this.playing[i]));
    }
    return least;
  }

  tapeOf(sm) {
    if (!this.sounds.length) return null;
    if (!this.tapes.has(sm)) this.tapes.set(sm, Tape.of(this.mcu, sm, this.sounds));
    const tape = this.tapes.get(sm);
    return tape?.isAlone ? tape : null;
  }

  // Each count takes clockDiv / 256 cycles.
  quietOf(sm, tape) {
    if (sm.stickyActive || sm.clockDiv < 256) return 0;
    if (sm.waiting && this.isStuck(sm)) return Infinity;
    const counts = sm.remainingDelay + (sm.waiting ? 0 : tape ? tape.ahead(sm) : countsOf(this.mcu, sm)) + 1;
    return (sm.clockDiv === 256 ? counts : Math.ceil((counts * sm.clockDiv - sm.curClockPhase) / 256)) - 1;
  }

  isStuck({ waitType, waitIndex, waitPolarity, waitTargetPio, pio, rxFIFO, txFIFO }) {
    if (waitType === WAIT_PIN) return this.mcu.gpio[waitIndex + pio.gpiobase]?.inputValue !== waitPolarity;
    if (waitType === WAIT_RX) return rxFIFO.full;
    if (waitType === WAIT_IRQ) return !!(waitTargetPio.irq & (1 << waitIndex)) !== waitPolarity;
    return txFIFO.empty;
  }
}

// Does a machine wait for a pin, or can it jump because of one before it does anything else?
function heedsPins({ waiting, waitType, pio }) {
  return waiting ? waitType === WAIT_PIN : pio.canAskPin;
}

// ---- Loops that only count -----------------------------------------------------------------

// Takes the next instruction if it changes nothing but x, y and the place in the program. at: { x, y, next }. Returns how many counts it takes, or 0 if it
// does more than that.
function take(mcu, sm, at) {
  const { pio, execCtrl } = sm;
  const opcode = pio.instructions[at.next];
  const isJump = opcode < 0x2000;
  if (!isJump && (opcode & 0xe0ff) !== NOTHING) return 0;

  // The upper bits of the delay can say what to do with some pins. If they are like that already, nothing happens.
  const count = sm.sidesetCount;
  const upper = (opcode >> 8) & 31;
  if (count && (!(execCtrl & SIDE_IS_OPTIONAL) || upper & 16)) {
    const pins = execCtrl & SIDE_IS_OPTIONAL ? count - 1 : count;
    const mask = pio.pinGroupMask(sm.sidesetBase, pins);
    const now = execCtrl & SIDE_IS_DIRECTION ? pio.pinDirections : pio.pinValues;
    if ((now ^ pio.rotateLeft(upper >> (5 - count), sm.sidesetBase)) & mask) return 0;
  }

  let next = at.next === sm.wrapTop ? sm.wrapBottom : (at.next + 1) & 31;
  if (isJump && decides(mcu, sm, (opcode >> 5) & 7, at)) next = opcode & 31;
  at.next = next;
  return 1 + (upper & ((1 << (5 - count)) - 1));
}

// The conditions of a jump, by their numbers.
function decides(mcu, sm, condition, at) {
  switch (condition) {
    case 1: return at.x === 0;
    case 2: return (at.x = (at.x - 1) >>> 0) !== 0xffffffff;
    case 3: return at.y === 0;
    case 4: return (at.y = (at.y - 1) >>> 0) !== 0xffffffff;
    case 5: return at.x !== at.y;
    case 6: return !!mcu.gpio[sm.jmpPin + sm.pio.gpiobase]?.inputValue;
    case 7: return sm.outputShiftCount < sm.pullThreshold;
  }
  return true;
}

const placeOf = (sm) => ({ x: sm.x >>> 0, y: sm.y >>> 0, next: sm.nextPC & 31 });

// One round from here: how many counts it takes, what it does to x and y, and how many rounds go the same way. rounds is 0 if this is no such loop. Then
// counts is how long the instructions take up to the first one that does more.
function roundOf(mcu, sm) {
  const start = placeOf(sm);
  const at = { ...start };
  const asked = []; // the conditions on the way: x and y when they were asked, and the answer
  let counts = 0;
  for (let i = 0; i < LONGEST; i++) {
    const { x, y, next } = at;
    const condition = sm.pio.instructions[next] < 0x2000 ? (sm.pio.instructions[next] >> 5) & 7 : 0;
    const taken = take(mcu, sm, at);
    if (!taken) break;
    counts += taken;
    if (condition > 0 && condition < 6) asked.push([condition, x, y]);
    if (at.next !== start.next) continue;
    const [dx, dy] = [(at.x - start.x) | 0, (at.y - start.y) | 0];
    if (dx < -1 || dy < -1 || dx > 0 || dy > 0) break;
    let rounds = MOST;
    for (const [kind, thenX, thenY] of asked) rounds = Math.min(rounds, holds(kind, thenX, thenY, dx, dy));
    return { counts, dx, dy, rounds };
  }
  return { counts, dx: 0, dy: 0, rounds: 0 };
}

// How many rounds a condition has the same answer, if x and y were like this in the first one and go down by 1 or stay.
function holds(condition, x, y, dx, dy) {
  const [value, step] = condition < 3 ? [x, dx] : condition < 5 ? [y, dy] : [dx < dy ? (x - y) >>> 0 : (y - x) >>> 0, dx === dy ? 0 : -1];
  if (!step) return MOST;
  return value === 0 ? 1 : value; // it changes when that gets to 0
}

// For how many counts a machine does nothing but count, after the delay that it is in.
function countsOf(mcu, sm) {
  const { counts, rounds } = roundOf(mcu, sm);
  return rounds ? Math.min(counts * rounds, MOST) : counts;
}

// Lets a machine count on. That it does nothing else in this time is known.
function goOn(mcu, sm, counts) {
  const delay = Math.min(sm.remainingDelay, counts);
  sm.remainingDelay -= delay;
  let left = counts - delay;
  if (!left) return;
  const round = roundOf(mcu, sm);
  const rounds = round.rounds && Math.min(Math.floor((left - 1) / round.counts), round.rounds); // the last instruction is taken for real, so that sm.pc is right
  const at = placeOf(sm);
  left -= rounds * round.counts;
  at.x = (at.x + rounds * round.dx) >>> 0;
  at.y = (at.y + rounds * round.dy) >>> 0;
  while (left > 0) {
    sm.pc = at.next;
    const taken = take(mcu, sm, at);
    sm.remainingDelay = Math.max(0, taken - left);
    left -= taken;
  }
  sm.x = at.x;
  sm.y = at.y;
  sm.nextPC = at.next;
}
