// Which calls have led to the place where a program is, as the addresses of the call instructions, the innermost first. Nothing in the list is a guess: each step
// back has to come to the place right behind a call. Where one doesn't, the list ends. An interrupt has come in there, or a function doesn't say how it goes back.
//
// byWindows() and byTable() each return a function that says it for one core of the processor. A program comes by the same places again and again, so that function
// remembers what it has read in the code.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const MOST = 64; // a recursion can be far deeper, and says the same all the way

function once(find) {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, find(key));
    return known.get(key);
  };
}

// Two bytes of the program. Undefined where no memory is.
const half = (cpu, at) => (cpu.place(at) && cpu.place(at + 1) ? cpu.memory[cpu.place(at)] | (cpu.memory[cpu.place(at + 1)] << 8) : undefined);

// ---- Xtensa --------------------------------------------------------------------------------

const [PC, WINDOWBASE, WINDOWSTART, AR] = [16, 0x148, 0x149, 0x300]; // numbers for get() of xtensa.c

// Every function sees 16 of the 64 registers through a window of its own. Its a0 has the way back, and in the top two bits how far away the window of its caller is.
// Once others need the registers of a caller, its a0 and a1 are on the stack, right below that of the function that it has called.
export function byWindows(cpu) {
  const { get } = cpu.core;
  const callBefore = once((to) => {
    const [at, by] = [(((get(cpu.asking, PC) & 0xc0000000) | (to & 0x3fffffff)) >>> 0) - 3, to >>> 30];
    const [code, last] = [half(cpu, at), half(cpu, at + 1) >>> 8];
    const isCall = (code & 0x3f) === ((by << 4) | 5) || ((code & 0xf0ff) === ((by << 4) | 0xc0) && !last); // call4 to call12, callx4 to callx12
    return by && isCall ? at : null;
  });
  return (n) => {
    const calls = [];
    const inUse = get(n, WINDOWSTART);
    let window = get(n, WINDOWBASE);
    let [back, stack] = [get(n, AR + window * 4), get(n, AR + window * 4 + 1)];
    for (let at, isThere = true; calls.length < MOST && (at = callBefore(back >>> 0)); ) {
      calls.push(at);
      window = (window - (back >>> 30)) & 15;
      isThere &&= ((inUse >>> window) & 1) === 1;
      if (isThere) [back, stack] = [get(n, AR + window * 4), get(n, AR + window * 4 + 1)];
      else [back, stack] = [cpu.word(stack - 16), cpu.word(stack - 12)];
    }
    return calls;
  };
}

// ---- RISC-V and Arm ------------------------------------------------------------------------

// The compiler has written down how each function goes back, and crashes.py makes `table` from that: four numbers for each place where something about it changes.
//   the address from which on this holds
//   how far away the stack of the caller begins, times 4. Plus 1 if that is from the frame pointer and not from the stack pointer, plus 2 where a function begins or ends
//   how far below that the way back is. 0: still in its register
//   the same for the frame pointer of the caller
const [BY_FRAME, EDGE] = [1, 2];
const isUnknown = (how) => how >= 0xfffffffc; // the compiler doesn't say it, or no function is there

// code: RISCV or THUMB, how to read the instructions.
export function byTable(cpu, table, code) {
  // Where the last row begins whose address isn't above this one. Negative: there is none.
  const rowOf = (address) => {
    let [low, high] = [0, table.length >>> 2];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (table[middle * 4] <= address) low = middle + 1;
      else high = middle;
    }
    return low * 4 - 4;
  };

  // The function at an address: where it begins, its calls by the address behind each, and the jumps by which it can be left. Undefined if the table doesn't know it.
  const functionAt = (address) => {
    let row = rowOf(address);
    while (row >= 0 && !(table[row + 1] & EDGE)) row -= 4;
    return row < 0 || isUnknown(table[row + 1]) ? undefined : read(row);
  };
  const read = once((row) => {
    const from = table[row];
    do row += 4;
    while (row < table.length && !(table[row + 1] & EDGE));
    if (row >= table.length) return undefined; // the last row of all has to be the end of a function
    const steps = [];
    for (let at = from; at < table[row]; at += steps.at(-1).size) steps.push({ at, ...code.step(cpu, at) });
    const isInside = ({ to }) => to !== null && to >= from && to < table[row];
    return {
      from,
      calls: new Map(steps.filter(({ isCall }) => isCall).map((one) => [one.at + one.size, one])),
      jumps: steps.filter((one) => one.to !== undefined && !one.isCall && !isInside(one)),
      // An interrupt handler of the program's own has no way back of its own. In its place is that of the code that it has interrupted, which has nothing to do with it.
      isHandler: steps.some(({ isResume }) => isResume),
    };
  });

  // Can jumps alone lead from the beginning of one function to that of another? Also true if there is no telling.
  const canLead = (from, to, depth = 4) => {
    if (from === to || from === null || !depth) return true;
    const here = functionAt(from);
    return here?.from !== from || here.jumps.some((jump) => canLead(jump.to, to, depth - 1));
  };

  // The call that comes back to this address, and before it what has led on from there to the function at `at`. Null if there is no call.
  // A function whose last act is a call leaves by a jump, and the stack no longer knows of it. But the call that it was entered by still says which one it was, and if only
  // one of its jumps can lead to where the program is, that one was taken. Where it isn't certain which one, the beginning of the function stands for it.
  const wayFrom = (to, at) => {
    const call = functionAt(to - 2)?.calls.get(to - code.odd) ?? code.callBefore(cpu, to); // the second one for code that the table doesn't know, such as assembly
    if (!call) return null;
    const way = [call.at];
    const { from } = functionAt(at);
    for (let next = call.to; next && next !== from && way.length < 8; ) {
      const here = functionAt(next);
      if (here?.from !== next) break;
      const jumps = here.jumps.filter((jump) => canLead(jump.to, from));
      way.unshift(jumps.length === 1 ? jumps[0].at : next);
      next = jumps.length === 1 ? jumps[0].to : null;
    }
    return way;
  };

  const ruleAt = once((at) => {
    const [, how, link, saved] = table.subarray(Math.max(0, rowOf(at)));
    if ((functionAt(at)?.isHandler ?? true) || isUnknown(how)) return null;
    return { size: how >>> 2, isByFrame: how & BY_FRAME, link, saved, wayFrom: once((to) => wayFrom(to, at)) };
  });

  return (n) => {
    const calls = [];
    let [at, back, stack, frame] = code.registers.map((reg) => cpu.core.get(n, reg) >>> 0);
    for (let rule; calls.length < MOST && (rule = ruleAt(at)); at = calls.at(-1)) {
      stack = (rule.isByFrame ? frame : stack) + rule.size;
      if (rule.link) back = cpu.word(stack - rule.link);
      else if (calls.length) break; // it has called something, so the register is no longer its own. Only the first function of a task gives up its way back
      if (rule.saved) frame = cpu.word(stack - rule.saved);
      const way = rule.wayFrom(back);
      if (!way) break;
      calls.push(...way);
    }
    return calls;
  };
}

const part = (word, from, count, to) => ((word >>> from) & ((1 << count) - 1)) << to;
const signed = (value, top) => (value & (top - 1)) - (value & top);
const wordAt = (cpu, at) => half(cpu, at) | (half(cpu, at + 2) << 16);

// registers: the numbers that get() has for the program counter, the way back, the stack pointer and the frame pointer.
// odd: what a way back has above the address behind the call.
// callBefore(): the call right before such an address, going by the bytes there alone, or null.
// step(): how long an instruction is, and where it leads if it is a jump or a call. to: null if that is in a register. A return leads nowhere here. isResume: from an interrupt.
export const RISCV = {
  registers: [32, 1, 2, 8], // pc, ra, sp, s0
  odd: 0,
  callBefore(cpu, to) {
    const one = [to - 4, to - 2].map((at) => ({ at, ...this.step(cpu, at) })).find(({ at, size, isCall }) => isCall && at + size === to); // a long one that isn't there is far less likely
    return one ?? null;
  },
  step(cpu, at) {
    const [word, next] = [wordAt(cpu, at), wordAt(cpu, at + 4)];
    if ((word & 3) !== 3) { // two bytes: c.j and c.jal, c.jr and c.jalr
      const far = part(word, 3, 3, 1) | part(word, 11, 1, 4) | part(word, 2, 1, 5) | part(word, 7, 1, 6) | part(word, 6, 1, 7) | part(word, 9, 2, 8) | part(word, 8, 1, 10) | part(word, 12, 1, 11);
      if ((word & 0x6003) === 0x2001) return { size: 2, to: at + signed(far, 0x800), isCall: !(word & 0x8000) };
      return (word & 0xe07f) === 0x8002 && word & 0xf80 && (word & 0xffff) !== 0x8082 ? { size: 2, to: null, isCall: !!(word & 0x1000) } : { size: 2 };
    }
    const [kind, target] = [word & 0x7f, part(word, 7, 5, 0)];
    if (kind === 0x6f) return { size: 4, to: at + signed(part(word, 21, 10, 1) | part(word, 20, 1, 11) | part(word, 12, 8, 12) | part(word, 31, 1, 20), 0x100000), isCall: target > 0 }; // jal
    if (kind === 0x17 && (next & 0x7f) === 0x67 && part(next, 15, 5, 0) === target) return { size: 8, to: (at + (word & 0xfffff000) + (next >> 20)) >>> 0, isCall: part(next, 7, 5, 0) > 0 }; // auipc and jalr
    if (kind === 0x67 && word !== 0x8067) return { size: 4, to: null, isCall: target > 0 }; // jalr
    return { size: 4, isResume: word === 0x30200073 }; // mret
  },
};

// A handler on a Cortex-M needs no care: what it has as its way back is no address.
export const THUMB = {
  registers: [15, 14, 13, 7],
  odd: 1, // it is Thumb code
  callBefore(cpu, to) {
    const [first, second] = [this.step(cpu, to - 5), this.step(cpu, to - 3)];
    return !(to & 1) ? null : first.size === 4 && first.isCall ? { at: to - 5, to: first.to } : second.size === 2 && second.isCall ? { at: to - 3, to: null } : null;
  },
  step(cpu, at) {
    const [first, second] = [half(cpu, at), half(cpu, at + 2)];
    if (first < 0xe800) { // two bytes: b, bx and blx
      if ((first & 0xf800) === 0xe000) return { size: 2, to: at + 4 + signed(first << 1, 0x800) };
      return (first & 0xff07) === 0x4700 && (first & 0xfff8) !== 0x4770 ? { size: 2, to: null, isCall: !!(first & 0x80) } : { size: 2 };
    }
    const [sign, one, two] = [part(first, 10, 1, 0), part(second, 13, 1, 0), part(second, 11, 1, 0)];
    if ((first & 0xf800) === 0xf000 && (second & 0x9000) === 0x9000) { // b.w and bl
      const far = part(second, 0, 11, 1) | part(first, 0, 10, 12) | (+(two === sign) << 22) | (+(one === sign) << 23) | (sign << 24);
      return { size: 4, to: at + 4 + signed(far, 0x1000000), isCall: !!(second & 0x4000) };
    }
    if ((first & 0xf800) === 0xf000 && (second & 0xd000) === 0x8000 && (first & 0x380) !== 0x380) { // the same with a condition
      return { size: 4, to: at + 4 + signed(part(second, 0, 11, 1) | part(first, 0, 6, 12) | (one << 18) | (two << 19) | (sign << 20), 0x100000) };
    }
    return { size: 4 };
  },
};
