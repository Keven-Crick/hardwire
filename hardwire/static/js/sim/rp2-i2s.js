// Sound over I2S on the Picos. They have no unit for it, so a PIO machine moves the wires, and the clock alone changes some million times in a second. If each
// change went its whole way, from the machine to the pin, along the wire and into the part, it would take several times as long as on a real chip.
//
// A machine that only moves the wires of sound parts, with nobody else on them, gives its bits straight to these parts. That goes on until it needs the next
// word or has one ready. That moment, and every instruction that does more, belongs to rp2350js.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const [OPTIONAL, DIRECTIONS] = [1 << 30, 1 << 29]; // bits of EXECCTRL: the side-set can be left out, or it switches directions
const STICKY = 3 << 17; // of EXECCTRL: what OUT does lasts longer than a cycle, or not every time
const [AUTOPUSH, AUTOPULL, IN_RIGHT, OUT_RIGHT] = [1 << 16, 1 << 17, 1 << 18, 1 << 19]; // of SHIFTCTRL
const [JMP, IN, OUT, MOV, SET] = [0, 2, 3, 5, 7]; // the upper three bits of an instruction
const ONE_PIN = 1; // the lower eight of IN and OUT: pins, 1
const FAR = 1000; // counts to look ahead. A word takes a few hundred at most
const FIRST_PIO = 6; // what a pin has to be set to for PIO0. The others follow

// The next place in the program after a jump, or null if it asks for something else. at: { x, y }, sent: bits of the word that are gone, of `all`.
function jumps(condition, at, sent, all) {
  switch (condition) {
    case 0: return true;
    case 1: return at.x === 0;
    case 2: return (at.x = (at.x - 1) >>> 0) !== 0xffffffff;
    case 3: return at.y === 0;
    case 4: return (at.y = (at.y - 1) >>> 0) !== 0xffffffff;
    case 5: return at.x >>> 0 !== at.y >>> 0;
    case 7: return sent < all;
  }
  return null; // it depends on a pin
}

// MOV and SET between x, y and a number. Returns whether it is one of these.
function sets(opcode, at) {
  const [what, value] = [(opcode >> 5) & 7, opcode & 31];
  if (what !== 1 && what !== 2) return false;
  if (opcode >>> 13 === MOV && value !== 1 && value !== 2) return false;
  at[what === 1 ? 'x' : 'y'] = opcode >>> 13 === SET ? value : value === 1 ? at.x : at.y;
  return true;
}

export class Tape {
  // The sound parts that a machine moves the wires of, or null if it does something else. sounds: all of them, { clock, ws, data, wire, drive } with the pins
  // of board.js. wire() is described at i2s() in buses.js, and drive(level) puts a level on the wire from a microphone.
  static of(mcu, sm, sounds) {
    const { pio, execCtrl, sidesetBase, sidesetCount, outBase, outCount, inBase } = sm;
    const count = sidesetCount - (execCtrl & OPTIONAL ? 1 : 0);
    if (count < 1 || sidesetBase + count > 32 || outCount > 1 || execCtrl & (DIRECTIONS | STICKY)) return null;
    const placeOf = (pin) => pin.chip.index - pio.gpiobase; // among the pins of this PIO
    const isSide = (pin) => placeOf(pin) >= sidesetBase && placeOf(pin) < sidesetBase + count;
    const parts = sounds.filter(({ clock }) => isSide(clock));
    if (!parts.length) return null;
    const [{ clock, ws }] = parts;
    const data = parts.find((part) => !part.drive)?.data;
    const fits = parts.every((part) => part.clock === clock && part.ws === ws && placeOf(part.data) === (part.drive ? inBase : outBase));
    if (!fits || !isSide(ws) || count !== 2) return null;
    return Object.assign(new Tape(), {
      parts, clock, ws, data, room: parts.find((part) => part.drive), unit: FIRST_PIO + mcu.pio.indexOf(pio),
      CLOCK: 1 << placeOf(clock), WS: 1 << placeOf(ws), DATA: data ? 1 << outBase : 0, SIDE: ((1 << count) - 1) << sidesetBase, // one bit for each pin
    });
  }

  // Is nobody else on these wires, and does nobody want to be told about them?
  get isAlone() {
    const { parts, clock, ws, data, unit } = this;
    const isFree = (pin, others) => pin.chip.functionSelect === unit && pin.edges.length === others && !pin.drives.length && !(pin.chip.irqEnableMask | pin.chip.irqEnableMask1);
    return isFree(clock, parts.length) && isFree(ws, 0) && (!data || isFree(data, 0));
  }

  // How many counts pass until the machine needs a word, has one ready, or comes to an instruction for something else.
  ahead(sm) {
    const { pio, wrapTop, wrapBottom, shiftCtrl, pullThreshold, pushThreshold } = sm;
    const pull = this.data && shiftCtrl & AUTOPULL ? pullThreshold : 0;
    const push = this.room && shiftCtrl & AUTOPUSH ? pushThreshold : 0;
    const delays = (1 << (5 - sm.sidesetCount)) - 1;
    const at = { x: sm.x >>> 0, y: sm.y >>> 0 };
    let [next, sent, got, counts] = [sm.nextPC & 31, sm.outputShiftCount, sm.inputShiftCount, 0];
    while (counts < FAR) {
      const opcode = pio.instructions[next];
      const kind = opcode >>> 13;
      let to = next === wrapTop ? wrapBottom : (next + 1) & 31;
      if (kind === JMP) {
        const isTaken = jumps((opcode >> 5) & 7, at, sent, pullThreshold);
        if (isTaken === null) return counts;
        if (isTaken) to = opcode & 31;
      } else if (kind === OUT) {
        if ((opcode & 255) !== ONE_PIN || ++sent >= pull) return counts;
      } else if (kind === IN) {
        if ((opcode & 255) !== ONE_PIN || ++got >= push) return counts;
      } else if ((kind !== MOV && kind !== SET) || !sets(opcode, at)) return counts;
      counts += 1 + ((opcode >> 8) & delays);
      next = to;
    }
    return counts;
  }

  // Lets counts pass, at most as many as ahead() says. A count takes clockDiv / 256 cycles of the chip, and what it does happens at the end of a whole one.
  // time: the moment before the first count, in ns. phase: what of it had passed already, in 256ths. cycle: ns.
  go(sm, counts, time, phase, cycle) {
    const { pio, clockDiv, wrapTop, wrapBottom, execCtrl, shiftCtrl, sidesetBase, sidesetCount, pullThreshold } = sm;
    const { parts, clock, ws, data, room, CLOCK, WS, DATA, SIDE } = this;
    const delays = (1 << (5 - sidesetCount)) - 1;
    const isOptional = !!(execCtrl & OPTIONAL);
    const before = room?.data.wire;
    let heard = before; // what a microphone puts on its wire
    let values = pio.pinValues;
    let done = Math.min(sm.remainingDelay, counts);
    sm.remainingDelay -= done;
    while (done < counts) {
      sm.pc = sm.nextPC & 31;
      const opcode = pio.instructions[sm.pc];
      const kind = opcode >>> 13;
      let to = sm.pc === wrapTop ? wrapBottom : (sm.pc + 1) & 31;
      let now = values;
      if (kind === JMP) {
        if (jumps((opcode >> 5) & 7, sm, sm.outputShiftCount, pullThreshold)) to = opcode & 31;
      } else if (kind === OUT) {
        const isRight = shiftCtrl & OUT_RIGHT;
        const bit = isRight ? sm.outputShiftReg & 1 : sm.outputShiftReg >>> 31;
        sm.outputShiftReg = isRight ? sm.outputShiftReg >>> 1 : sm.outputShiftReg << 1;
        sm.outputShiftCount++;
        now = bit ? now | DATA : now & ~DATA;
      } else if (kind === IN) {
        const bit = +(room ? (heard ?? room.data.chip.pullupEnabled) : 0);
        sm.inputShiftReg = shiftCtrl & IN_RIGHT ? (sm.inputShiftReg >>> 1) | (bit << 31) : (sm.inputShiftReg << 1) | bit;
        sm.inputShiftCount++;
      } else sets(opcode, sm);
      sm.nextPC = to;

      const upper = (opcode >> 8) & 31;
      if (!isOptional || upper & 16) now = (now & ~SIDE) | (((upper >> (5 - sidesetCount)) << sidesetBase) & SIDE);
      const changed = now ^ values;
      if (changed) {
        const at = time + Math.ceil(((done + 1) * clockDiv - phase) / 256) * cycle;
        if (changed & DATA) data.meter.set((now & DATA) !== 0, at);
        if (changed & WS) ws.meter.set((now & WS) !== 0, at);
        if (changed & CLOCK) {
          clock.meter.set((now & CLOCK) !== 0, at);
          for (let i = 0; i < parts.length; i++) {
            const level = parts[i].wire((now & CLOCK) !== 0, (now & WS) !== 0, (now & DATA) !== 0, at);
            if (level !== undefined) heard = level;
          }
        }
        values = now;
      }
      done += 1 + (upper & delays);
    }
    sm.remainingDelay += done - counts;

    // The pins and the wires as they are now. The parts know already, so they don't count this again.
    pio.pinValues = values;
    pio.checkChangedPins();
    if (heard !== before) room.drive(heard);
  }
}
