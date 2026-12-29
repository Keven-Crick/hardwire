// An Arm processor of the Cortex-M family: M0+, M3, M4, M7 or M33, with all that Arm builds into it: the interrupt controller, the tick timer and
// the floating point unit. The rest of a chip is JavaScript, see arm.js. What this has in common with the other processors is in core.h.
//
// Instructions are not taken apart each time they run. The first time that the program gets to an address, translate() turns what follows, up to
// the next jump, into a block of Ops, and steps() goes from block to block. An instruction becomes one Op, or a few simple ones. Time is counted
// in cycles: a block adds what its instructions take when it ends. An interrupt waits for the end of a block, a few dozen instructions at most,
// except if the program has caused it itself: that one comes at once, because programs rely on it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
#define LOAD_WAITS 0 // see waits()
#define STORE_WAITS 0
#include "core.h"

// A coprocessor instruction, both halves. The page answers for the coprocessors that a chip has besides the floating point unit.
IMPORT("coprocessor") void page_coprocessor(u32 core, u32 instruction);
IMPORT("halt") void page_halt(u32 core); // it can't go on. get(core, 24) says why
IMPORT("deliver") void page_deliver(void); // a feed is full, see below

// ---- What kind of processor it is ----------------------------------------------------------

// arm.js fills this in, in this order.
static struct {
  u32 model;        // 0 is the M0+, else 3, 4, 7 or 33
  u32 id;           // what the register CPUID says
  u32 interrupts;   // how many
  u32 priorities;   // the bits of a priority that exist, such as 0xf0
  u32 floats;       // floating point: 0 none, 1 float, 2 also double
  u32 bits;         // 1: every bit in RAM and registers has an address of its own (bit banding)
  u32 coprocessors; // those that the page answers for, one bit each
  u32 reference;    // cycles between two steps of the tick timer's other clock
  u32 quick;        // the top byte of addresses where a register takes only one cycle, or 0
  u32 waits;        // cycles that any other register takes above the usual ones
  u32 regions;      // of the memory protection unit. A program can set them up and read them back, but nothing is protected
  u32 gates;        // the 512 bytes with the entrances to the secure side, or 0
  u32 beside;       // 1: the RP2350's locks sit beside the processors, 2: the RP2040's, with its divider, see beside_load()
  u32 touched;      // something has happened that can't be put back, or the page was asked for what changes by itself. The page sets it too, see arm-blocks.h
} chip;

EXPORT void *at_chip(void) { return &chip; }

// Cycles. `taken`: what a jump costs above the instruction itself.
typedef struct { u8 load, store, taken, multiply, longs, divide; } Cost;
static Cost cost(void) {
  switch (chip.model) {
    case 0: return (Cost){2, 2, 1, 1, 1, 1};
    case 3: return (Cost){2, 2, 2, 2, 4, 6};
    case 4: return (Cost){2, 1, 2, 1, 1, 6};
    case 7: return (Cost){1, 1, 1, 1, 1, 4};
    default: return (Cost){2, 1, 1, 1, 1, 6};
  }
}

// ---- State ---------------------------------------------------------------------------------

typedef struct {
  u32 r[16];        // r[13] is the stack pointer in use. r[15] is only a place to load to: the program counter is `pc`
  u32 t, u;         // for what an instruction needs between its Ops
  u32 zero;
  u32 it;           // conditions that are left over from a block that ended among conditional instructions, as the processor keeps them
  u32 n, z, c, v;   // the flags: N is the top bit of n, Z is set if z is 0, C is 1 or 0, V is the top bit of v
  u32 divider[5];   // of the RP2040: dividend, divisor, quotient, remainder, and whether the program has yet to take the quotient
  u32 s[32];        // the floating point registers
  // Ops name a field up to here by its distance from the start in bytes, which fits into a byte.
  u32 pc;
  u32 due;          // the exception to go to now, or 0
  u32 ipsr;         // the one that is running, or 0
  u32 control;
  u32 other_sp;     // the stack pointer that is not in use
  u32 primask, faultmask, basepri;
  u32 q, ge, fpscr;
  u32 sleeping;     // since a WFI: 1, or a WFE: 2
  u32 event;
  u32 stopped;      // why it can't go on: one of the reasons below, with a number above the lowest byte
  u32 holding, exclusive, held; // between LDREX and STREX: the address, and what was there
  u32 look, burst;  // when to look the next time whether the program only waits, see go()
  u32 pending[9], enabled[9], active[9], lines[9]; // one bit for each exception. Those of the chip's own interrupts begin at 16
  u8 priority[256 + 32];
  u32 vectors, group, scr, ccr, shcsr, cfsr, hfsr, bfar, cpacr;
  u32 tick, reload, tick_from, tick_steps, tick_held; // the tick timer, see tick()
  u32 counts, count_from;  // the cycle counter
  u32 limits[2];           // for the two stacks
  u32 crash_pc, crash_at, crash_bits; // the latest fault
  u32 region, regions[16][2];         // of the memory protection unit: which one the program sets up, and the two registers of each
  u32 area, areas[8][2];              // the same for the unit that says what is secure
  u32 plain[0x400];        // the other registers from 0xe000e000 on, which only keep their value
} __attribute__((aligned(16))) Core;

static Core cores[CORES];

enum { LOCKED = 1, BROKE = 2, RESET = 3, CRASHED = 4 }; // for `stopped`

#define AT(field) ((u32)__builtin_offsetof(Core, field))
#define REG(i) ((i) * 4u)
#define FLOAT(i) (AT(s) + (i) * 4u)
enum { SP = REG(13), LR = REG(14), PC = REG(15), T = 64, U = 68, ZERO = 72 };

#define SPSEL 2u // of control: the program's own stack is in use
#define FPCA 4u  // the floating point registers hold something

// ---- Clocks --------------------------------------------------------------------------------

// Programs look at the clock more often than at anything else, so the core reads it without the page. This is the time in ns as cpu.js counts it, in the
// same steps, so that both always agree: at the start of the stretch, per cycle, and the latest that any processor or the page has seen.
static struct { double start, cycle, latest; } times;
EXPORT void *at_times(void) { return &times; }

static double now(void) {
  const double mine = times.start + (double)(clock.budget - clock.left) * times.cycle;
  if (mine > times.latest) times.latest = mine;
  return times.latest;
}

// Registers that show a count of time, with 64 bits in two halves. ns: how long a step takes. from: the count at the time 0.
static struct { u32 low, high; double ns, from; } counters[4];
EXPORT void counter(u32 i, u32 low, u32 high, double ns, double from) {
  counters[i].low = low, counters[i].high = high;
  counters[i].ns = ns, counters[i].from = from;
}

static u32 looked; // the program has looked at a clock
static u32 asked;  // the program has read something that it could be waiting for

static i32 counter_at(u32 at) {
  for (i32 i = 0; i < 4 && counters[i].low; i++)
    if (at == counters[i].low || at == counters[i].high) return i;
  return -1;
}

static u32 read_counter(u32 i, u32 at) {
  const u64 count = (u64)(now() / counters[i].ns + counters[i].from);
  looked = asked = 1;
  return at == counters[i].low ? (u32)count : (u32)(count >> 32);
}

// ---- Exceptions ----------------------------------------------------------------------------

enum { NMI = 2, HARD_FAULT, MEMORY_FAULT, BUS_FAULT, USAGE_FAULT, SVCALL = 11, PENDSV = 14, SYSTICK, FIRST_INTERRUPT };

static u32 load_any(u32 n, u32 at, u32 size);
static void store_any(u32 n, u32 at, u32 value, u32 size);

static u32 status(const Core *c) {
  return (c->n & 0x80000000u) | (u32)(c->z == 0) << 30 | c->c << 29 | c->v >> 31 << 28 | c->q << 27 | (c->it & 3) << 25 | 1u << 24 | c->ge << 16 | (c->it & 0xfc) << 8 | c->ipsr;
}

static void set_flags(Core *c, u32 value) {
  c->n = value;
  c->z = ~value & 1u << 30;
  c->c = value >> 29 & 1;
  c->v = value << 3;
}

static void set_status(Core *c, u32 value) {
  set_flags(c, value);
  c->q = value >> 27 & 1;
  c->ge = value >> 16 & 15;
  c->it = (value >> 8 & 0xfc) | (value >> 25 & 3);
}

// Low numbers go first. Only the upper part of a priority, the group, decides whether one exception interrupts another.
static i32 priority_of(const Core *c, u32 x) { return x < 4 ? (i32)x - 4 : c->priority[x]; }
static i32 group_of(const Core *c, i32 priority) { return priority < 0 ? priority : priority & (0xfe << c->group); }

// The priority of what is running now. masks: 0 leaves out PRIMASK, as WFI does.
static i32 running(const Core *c, u32 masks) {
  i32 least = 256;
  for (u32 w = 0; w < 8; w++)
    for (u32 rest = c->active[w]; rest; rest &= rest - 1) {
      i32 p = group_of(c, priority_of(c, w * 32 + __builtin_ctz(rest)));
      if (p < least) least = p;
    }
  if (c->basepri && group_of(c, c->basepri) < least) least = group_of(c, c->basepri);
  if (masks && c->primask && least > 0) least = 0;
  if (masks && c->faultmask && least > -1) least = -1;
  return least;
}

static void rouse(u32 n) {
  cores[n].sleeping = 0;
  if (turns[n].asleep) wake(n);
}

// Finds the exception that is next, after anything about them has changed.
static void pick(u32 n) {
  Core *c = &cores[n];
  u32 best = 0;
  i32 highest = 256;
  c->due = 0;
  for (u32 w = 0; w < 8; w++)
    for (u32 rest = c->pending[w] & c->enabled[w]; rest; rest &= rest - 1) {
      u32 x = w * 32 + __builtin_ctz(rest);
      i32 p = priority_of(c, x);
      if (p < highest) best = x, highest = p;
    }
  if (!best) return;
  highest = group_of(c, highest);
  if (highest < running(c, 0)) rouse(n); // also if PRIMASK holds it back
  if (highest < running(c, 1)) c->due = best;
}

static void pend(u32 n, u32 x) {
  cores[n].pending[x >> 5] |= 1u << (x & 31);
  pick(n);
}

// The page raises an interrupt, or takes it back. As long as it is raised, its handler runs again and again.
EXPORT void interrupt(u32 n, u32 number, u32 level) {
  Core *c = &cores[n];
  u32 x = number + FIRST_INTERRUPT, bit = 1u << (x & 31), *line = &c->lines[x >> 5], was = *line;
  *line = level ? was | bit : was & ~bit;
  if (!level || was & bit) return;
  pend(n, x);
  if (c->due && n == clock.core) cut(); // so that the block in progress is the last one
}

// For the page: the NMI, and an event for a core that waits for one.
EXPORT void raise(u32 n, u32 x) { pend(n, x); }
EXPORT void event(u32 n) {
  if (cores[n].sleeping == 2) rouse(n);
  else cores[n].event = 1;
}

// Goes to the handler of an exception. back: where the program goes on afterwards.
static void enter(u32 n, u32 x, u32 back) {
  Core *c = &cores[n];
  const u32 thread = !c->ipsr, floats = c->control & FPCA ? 72 : 0;
  const u32 below = c->r[13] - 32 - floats, frame = below & ~7u;
  const u32 values[8] = {c->r[0], c->r[1], c->r[2], c->r[3], c->r[12], c->r[14], back, status(c) | (below != frame) << 9};
  for (u32 i = 0; i < 8; i++) store_any(n, frame + i * 4, values[i], 4);
  if (floats) {
    for (u32 i = 0; i < 16; i++) store_any(n, frame + 32 + i * 4, c->s[i], 4);
    store_any(n, frame + 96, c->fpscr, 4);
  }
  c->r[14] = 0xffffffe1u | (floats ? 0 : 16) | (thread ? 8 : 0) | (thread && c->control & SPSEL ? 4 : 0);
  c->r[13] = frame;
  if (c->control & SPSEL) {
    c->r[13] = c->other_sp;
    c->other_sp = frame;
  }
  c->control &= ~(SPSEL | FPCA);
  c->pending[x >> 5] &= ~(1u << (x & 31));
  c->active[x >> 5] |= 1u << (x & 31);
  c->ipsr = x;
  c->it = 0;
  c->holding = 0;
  c->event = 1;
  chip.touched = 1;
  clock.left -= 12;
  u32 to = load_any(n, c->vectors + x * 4, 4);
  if (clock.fault || !(to & 1)) { // no room on the stack, or no handler
    clock.fault = 0;
    c->stopped = LOCKED;
  }
  c->pc = to & ~1u;
  pick(n);
}

// Back from a handler. how: the value that it has jumped to, EXC_RETURN.
static void resume(u32 n, u32 how) {
  Core *c = &cores[n];
  const u32 x = c->ipsr, bit = 1u << (x & 31), own = how & 8 && how & 4;
  c->active[x >> 5] &= ~bit;
  c->pending[x >> 5] |= c->lines[x >> 5] & bit;
  if (x != NMI) c->faultmask = 0;
  u32 at = own ? c->other_sp : c->r[13], psr;
  for (u32 i = 0; i < 4; i++) c->r[i] = load_any(n, at + i * 4, 4);
  c->r[12] = load_any(n, at + 16, 4);
  c->r[14] = load_any(n, at + 20, 4);
  c->pc = load_any(n, at + 24, 4) & ~1u;
  psr = load_any(n, at + 28, 4);
  at += 32;
  c->control &= ~(SPSEL | FPCA);
  if (!(how & 16)) {
    for (u32 i = 0; i < 16; i++) c->s[i] = load_any(n, at + i * 4, 4);
    c->fpscr = load_any(n, at + 64, 4);
    c->control |= FPCA;
    at += 72;
  }
  at += psr >> 7 & 4;
  if (own) {
    c->other_sp = c->r[13];
    c->control |= SPSEL;
  }
  c->r[13] = at;
  set_status(c, psr);
  c->ipsr = how & 8 ? 0 : psr & 0x1ff;
  c->holding = 0;
  c->event = 1;
  chip.touched = 1;
  clock.left -= 10;
  if (clock.fault) clock.fault = 0, c->stopped = LOCKED;
  if (c->scr & 2 && how & 8) c->sleeping = 1;
  pick(n);
}

// The instruction at pc has done something that it must not. bits: for the register CFSR. at: the address that it wanted.
static COLD void fault(u32 n, u32 kind, u32 bits, u32 pc, u32 at) {
  Core *c = &cores[n];
  c->cfsr |= bits;
  if (bits & 1u << 15) c->bfar = at;
  c->crash_pc = pc;
  c->crash_at = at;
  c->crash_bits = bits;
  if (chip.model && c->shcsr >> (12 + kind) & 1 && group_of(c, c->priority[kind]) < running(c, 1)) {
    enter(n, kind, pc);
    return;
  }
  c->hfsr |= 1u << 30;
  if (running(c, 1) <= -1) c->stopped = LOCKED;
  else enter(n, HARD_FAULT, pc);
}

enum { // bits of CFSR
  BAD_FETCH = 1u << 8, BAD_ACCESS = 1u << 9 | 1u << 15, UNDEFINED = 1u << 16, NOT_THUMB = 1u << 17, NO_COPROCESSOR = 1u << 19, UNALIGNED = 1u << 24
};

// ---- The registers of the processor itself, from 0xe0000000 on ------------------------------

static void outdated(void);

static u32 tick_unit(const Core *c) { return c->tick & 4 || !chip.reference ? 1 : chip.reference; }

// Brings the tick timer up to date: `tick_steps` since it was at its highest, and the last of them at `tick_from`. It counts steps because the cycles of a
// whole round don't always fit into 32 bits.
static void tick(u32 n) {
  Core *c = &cores[n];
  if (!(c->tick & 1) || !c->reload) return;
  const u32 unit = tick_unit(c), steps = (cycles_now() - c->tick_from) / unit;
  c->tick_from += steps * unit;
  c->tick_steps += steps;
  if (c->tick_steps <= c->reload) return;
  c->tick_steps %= c->reload + 1;
  c->tick |= 1u << 16;
  if (c->tick & 2) pend(n, SYSTICK);
}

static u32 tick_value(const Core *c) { // after tick()
  if (!(c->tick & 1)) return c->tick_held;
  return c->tick_steps > c->reload ? 0 : c->reload - c->tick_steps;
}

static u32 count_value(const Core *c) { return c->counts & 1 ? cycles_now() - c->count_from : c->count_from; }

// The bits of 32 interrupts, from the bits of all exceptions.
static u32 word_of(const u32 *all, u32 w) { return w < 8 ? all[w] >> 16 | all[w + 1] << 16 : 0; }
static void change_word(u32 *all, u32 w, u32 value, u32 on) {
  if (w > 7) return;
  u32 low = value << 16, high = value >> 16;
  all[w] = on ? all[w] | low : all[w] & ~low;
  all[w + 1] = on ? all[w + 1] | high : all[w + 1] & ~high;
}

// Where a byte of these registers is a priority, or 0.
static u8 *priority_at(Core *c, u32 at) {
  if (at - 0xe000e400 < chip.interrupts) return &c->priority[at - 0xe000e400 + FIRST_INTERRUPT];
  if (at - 0xe000ed18 < 12) return &c->priority[at - 0xe000ed18 + 4];
  return 0;
}

// The two registers of a region of the memory protection unit, or 0. They are there four times: for the region that is chosen, and on the M33 for the
// three after it, so that a program can set up four at once.
static u32 *region_at(Core *c, u32 at) {
  const u32 i = (at - 0xe000ed9c) >> 2;
  if (i > 7) return 0;
  return &c->regions[(chip.model == 33 && i > 1 ? (c->region & 12) + i / 2 : c->region) & 15][at >> 2 & 1];
}

// The first region that is on and has this address in it, or -1.
static i32 covers(const u32 (*regions)[2], u32 count, u32 at) {
  for (u32 i = 0; i < count; i++)
    if (regions[i][0] & 1 && at >= (regions[i][1] & ~31u) && at <= (regions[i][0] | 31)) return (i32)i;
  return -1;
}

// What the M33 answers when a program asks about an address (TT): whether it may read and write there, and which regions it lies in. A boot ROM can check
// that these answers are right. Everything runs on the secure side here.
static COLD u32 about(const Core *c, u32 at) {
  enum { MAY_READ = 1u << 18, MAY_WRITE = 1u << 19, SECURE = 1u << 22, IS_GATE = 1u << 23 | 2u << 24 };
  u32 answer = SECURE | MAY_READ | MAY_WRITE;
  if (chip.gates && at - chip.gates < 512) answer |= IS_GATE;
  const i32 region = c->plain[0xd94 / 4] & 1 ? covers(c->regions, chip.regions, at) : -1, area = c->plain[0xdd0 / 4] & 1 ? covers(c->areas, 8, at) : -1;
  if (region >= 0) answer |= 1u << 16 | (u32)region;
  if (region >= 0 && c->regions[region][1] & 4) answer &= ~(u32)MAY_WRITE;
  if (area >= 0) answer |= 1u << 17 | (u32)area << 8;
  return answer;
}

static COLD u32 system_load(u32 n, u32 at) {
  Core *c = &cores[n];
  if (at - 0xe000e100 < 0x280) return word_of((const u32 *[]){c->enabled, c->enabled, c->pending, c->pending, c->active}[(at - 0xe000e100) >> 7], at >> 2 & 31);
  if (priority_at(c, at)) {
    u32 value = 0;
    for (u32 i = 0; i < 4; i++) value |= (priority_at(c, at + i) ? *priority_at(c, at + i) : 0) << i * 8;
    return value;
  }
  switch (at) {
    case 0xe0001000: return c->counts | 0x40000000;
    case 0xe0001004: looked = asked = 1; return count_value(c);
    case 0xe000e004: return (chip.interrupts - 1) >> 5;
    case 0xe000e010: {
      looked = asked = 1;
      tick(n);
      const u32 value = c->tick;
      if (value >> 16) chip.touched = 1; // reading it takes it back
      c->tick &= ~(1u << 16);
      return value;
    }
    case 0xe000e014: return c->reload;
    case 0xe000e018: looked = asked = 1; tick(n); return tick_value(c);
    case 0xe000e01c: return 0;
    case 0xe000ed00: return chip.id;
    case 0xe000ed04: {
      u32 next = 0, any = c->pending[0] & c->enabled[0] & 0xffff0000u;
      for (u32 w = 1; w < 8; w++) any |= c->pending[w] & c->enabled[w];
      if (any || c->pending[0] & c->enabled[0]) {
        i32 highest = 256;
        for (u32 x = 2; x < 256; x++)
          if (c->pending[x >> 5] & c->enabled[x >> 5] & 1u << (x & 31) && priority_of(c, x) < highest) next = x, highest = priority_of(c, x);
      }
      return c->ipsr | next << 12 | (u32)(any != 0) << 22 | (c->pending[0] >> SYSTICK & 1) << 26 | (c->pending[0] >> PENDSV & 1) << 28 | (c->pending[0] >> NMI & 1) << 31;
    }
    case 0xe000ed08: return c->vectors;
    case 0xe000ed0c: return 0xfa050000u | c->group << 8;
    case 0xe000ed10: return c->scr;
    case 0xe000ed14: return c->ccr;
    case 0xe000ed24: return c->shcsr;
    case 0xe000ed28: return c->cfsr;
    case 0xe000ed2c: return c->hfsr;
    case 0xe000ed34: case 0xe000ed38: return c->bfar;
    case 0xe000ed88: return c->cpacr;
    case 0xe000ed90: return chip.regions << 8;
    case 0xe000ed98: return c->region;
    case 0xe000edd4: return chip.model == 33 ? 8 : 0;
    case 0xe000edd8: return c->area;
    case 0xe000eddc: case 0xe000ede0: return c->areas[c->area][at >> 2 & 1];
    case 0xe000edf0: return 0; // no debugger
    case 0xe000ef40: return chip.floats ? chip.floats > 1 ? 0x10110221 : 0x10110021 : 0;
    case 0xe000ef44: return chip.floats ? chip.floats > 1 ? 0x12000011 : 0x11000011 : 0;
    case 0xe000ef48: return chip.floats && chip.model > 4 ? 0x40 : 0;
  }
  if (region_at(c, at)) return *region_at(c, at);
  return at >> 12 == 0xe000e ? c->plain[at >> 2 & 0x3ff] : 0;
}

static COLD void system_store(u32 n, u32 at, u32 value) {
  Core *c = &cores[n];
  if (at - 0xe000e100 < 0x200) {
    u32 w = at >> 2 & 31, kind = (at - 0xe000e100) >> 7;
    change_word(kind < 2 ? c->enabled : c->pending, w, value, !(kind & 1));
    if (kind == 3 && w < 8) change_word(c->pending, w, value & word_of(c->lines, w) & ~word_of(c->active, w), 1); // still raised
    pick(n);
    return;
  }
  if (priority_at(c, at)) {
    for (u32 i = 0; i < 4; i++)
      if (priority_at(c, at + i)) *priority_at(c, at + i) = value >> i * 8 & chip.priorities;
    pick(n);
    return;
  }
  switch (at) {
    case 0xe0001000:
      if ((value ^ c->counts) & 1) c->count_from = value & 1 ? cycles_now() - c->count_from : count_value(c);
      c->counts = value & 0x3ffffff;
      return;
    case 0xe0001004: c->count_from = c->counts & 1 ? cycles_now() - value : value; return;
    case 0xe000e010:
      tick(n);
      if ((value ^ c->tick) & 1) {
        if (value & 1) c->tick_from = cycles_now(), c->tick_steps = c->tick_held ? c->reload - c->tick_held : 0;
        else c->tick_held = tick_value(c);
      }
      c->tick = (c->tick & 1u << 16) | (value & 7);
      if (clock.core == n) cut(); // go() has to see when the next tick is
      return;
    case 0xe000e014: c->reload = value & 0xffffff; cut(); return;
    case 0xe000e018:
      c->tick_from = cycles_now();
      c->tick_steps = c->tick_held = 0;
      c->tick &= ~(1u << 16);
      cut();
      return;
    case 0xe000ed04:
      if (value & 1u << 27) c->pending[0] &= ~(1u << PENDSV);
      if (value & 1u << 25) c->pending[0] &= ~(1u << SYSTICK);
      if (value & 1u << 28) c->pending[0] |= 1u << PENDSV;
      if (value & 1u << 26) c->pending[0] |= 1u << SYSTICK;
      if (value & 1u << 31) c->pending[0] |= 1u << NMI;
      pick(n);
      return;
    case 0xe000ed08: c->vectors = value & ~0x7fu; return;
    case 0xe000ed0c:
      if (value >> 16 != 0x05fa) return;
      if (chip.model) c->group = value >> 8 & 7;
      if (value & 5) c->stopped = RESET;
      pick(n);
      return;
    case 0xe000ed10: c->scr = value; return;
    case 0xe000ed14: c->ccr = value; return;
    case 0xe000ed24: c->shcsr = value; return;
    case 0xe000ed28: c->cfsr &= ~value; return;
    case 0xe000ed2c: c->hfsr &= ~value; return;
    case 0xe000ed88: c->cpacr = value; return;
    case 0xe000ed90: return;
    case 0xe000ed98: c->region = value & 15; return;
    case 0xe000edd4: case 0xe000ede4: return;
    case 0xe000edd8: c->area = value & 7; return;
    case 0xe000eddc: c->areas[c->area][1] = value & ~31u; return;
    case 0xe000ede0: c->areas[c->area][0] = value & ~28u; return;
    case 0xe000ef00: pend(n, (value & 0x1ff) % 240 + FIRST_INTERRUPT); return;
  }
  if (region_at(c, at)) {
    if (chip.model != 33 && at & 4 && value & 16) c->region = value & 15; // the address says which region too
    *region_at(c, at) = chip.model == 33 && !(at & 4) ? value & ~16u : value;
    return;
  }
  if (at >> 12 == 0xe000e) c->plain[at >> 2 & 0x3ff] = value;
}

// ---- Memory --------------------------------------------------------------------------------

// What a register costs above an ordinary load or store.
static void waits(u32 at) {
  asked = 1;
  clock.left -= at >> 24 == chip.quick && chip.quick ? -1 : (i32)chip.waits;
}

// Every bit from 0x20000000 on is a word from 0x22000000 on, and the same for the registers from 0x40000000 on.
static u32 is_bit(u32 at) { return chip.bits && (at >> 25 == 0x22000000 >> 25 || at >> 25 == 0x42000000 >> 25); }
static u32 word_with(u32 at) { return (at & 0xf0000000u) + (at >> 5 & 0xffffc); }

// One round of a loop is noted: what the page has answered, and which conditional instructions have run. Then the same round is tried at a later time, with
// the same answers, see tries_later() in arm-blocks.h.
static u32 noting, trying;
static struct { u32 at, value; } answers[8];
static u32 used_answers;
static u8 choices[256];
static u32 used_choices;

static u32 answer_again(u32 at) {
  for (u32 i = 0; i < used_answers; i++)
    if (answers[i].at == at) return answers[i].value;
  chip.touched = 1;
  return 0;
}

// What the RP2040 and the RP2350 have beside their processors, from 0xd0000000 on (SIO). Programs use some of it so often that asking the page would be too
// slow: which processor this is, the locks between the two, and the divider, because an M0+ can't divide.
enum { SIO = 0xd0000000u, LOCKS_TAKEN = 0x5c, DIVIDEND = 0x60, QUOTIENT = 0x70, DIVIDER_STATE = 0x78, LOCKS = 0x100 };
static u32 locks;

static u32 is_beside(u32 at) {
  if (at >> 28 != SIO >> 28 || !chip.beside) return 0;
  at -= SIO;
  return !at || at == LOCKS_TAKEN || at - LOCKS < 128 || (chip.beside == 2 && at - DIVIDEND <= DIVIDER_STATE - DIVIDEND);
}

static u32 beside_load(u32 n, u32 at) {
  Core *c = &cores[n];
  at -= SIO;
  if (at >= LOCKS) { // reading takes the lock, or says 0
    const u32 lock = 1u << (at >> 2 & 31), free = lock & ~locks;
    locks |= lock;
    chip.touched = 1;
    return free;
  }
  if (!at) return n;
  if (at == LOCKS_TAKEN) return locks;
  if (at == DIVIDER_STATE) return 1 | c->divider[4] << 1;
  if (at == QUOTIENT) c->divider[4] = 0;
  return at < QUOTIENT ? c->divider[at >> 2 & 1] : c->divider[2 + (at >> 2 & 1)];
}

static void beside_store(u32 n, u32 at, u32 value) {
  u32 *d = cores[n].divider;
  at -= SIO;
  if (at >= LOCKS) {
    locks &= ~(1u << (at >> 2 & 31));
    chip.touched = 1;
    return;
  }
  if (at < DIVIDEND || at == DIVIDER_STATE) return;
  d[4] = 1;
  if (at >= QUOTIENT) { // an interrupt puts back what it found here
    d[2 + (at >> 2 & 1)] = value;
    return;
  }
  d[at >> 2 & 1] = value;
  const u32 is_signed = at & 8, a = d[0], b = d[1];
  if (!b) d[2] = is_signed && (i32)a < 0 ? 1 : ~0u, d[3] = a;
  else if (is_signed && b == ~0u) d[2] = -a, d[3] = 0;
  else if (is_signed) d[2] = (u32)((i32)a / (i32)b), d[3] = (u32)((i32)a % (i32)b);
  else d[2] = a / b, d[3] = a % b;
}

// SPI units that the program feeds by hand, see feed.js. A word that is written waits until those before it are over, then takes its time on the wire, and
// another one has come back.
#define FEEDS 4
#define MOST_FED 2048
typedef struct {
  u32 state, data;                                // the addresses of its two registers, or 0 while the page serves it
  u32 always, room, empty, busy, idle, has, full; // bits of `state`
  u32 before, behind;                             // how many words can wait to be sent and to be taken
  u32 sent, taken;                                // since it began. taken: of those that came back
  u32 count;                                      // words that the page hasn't got yet
  double word, end;                               // how long a word takes, and when the last one is over, in ns
  u32 words[MOST_FED];
} Feed;
static Feed feeds[FEEDS];
EXPORT void *at_feed(u32 i) { return &feeds[i]; }

// A feed that is off has no address. Programs do write to address 0: TinyUSB does with every answer on endpoint 0, which has no control register.
static Feed *feed_at(u32 at) {
  for (u32 i = 0; i < FEEDS; i++)
    if (feeds[i].state && (at == feeds[i].state || at == feeds[i].data)) return &feeds[i];
  return 0;
}

// How many words are not over yet, with the one on the wire.
static u32 are_coming(const Feed *f) {
  const double left = f->end - now();
  return left > 0 ? (u32)__builtin_ceil(left / f->word - 1e-6) : 0;
}

// Asking for the state changes nothing, because a trial does that too, at a time that has not come yet.
static u32 feed_load(Feed *f, u32 at) {
  const u32 coming = are_coming(f), waiting = coming ? coming - 1 : 0, came = f->sent - coming - f->taken;
  const u32 back = came < f->behind ? came : f->behind; // the others found no room and are lost
  looked = asked = 1;
  if (at == f->data) {
    f->taken += came - back + (back != 0);
    chip.touched = 1;
    return 0;
  }
  return f->always | (waiting < f->before ? f->room : 0) | (waiting ? 0 : f->empty) | (coming ? f->busy : f->idle) | (back ? f->has : 0) | (back == f->behind ? f->full : 0);
}

static void feed_store(Feed *f, u32 value) {
  const u32 coming = are_coming(f);
  chip.touched = 1;
  if (coming > f->before) return; // no room
  f->end = (coming ? f->end : now()) + f->word;
  f->sent++;
  f->words[f->count++] = value;
  if (f->count == MOST_FED) page_deliver();
}

static COLD u32 load_other(u32 n, u32 at, u32 size) {
  if (at >> 18 == 0xe0000000u >> 18) return system_load(n, at & ~3u) >> (at & 3) * 8;
  if (is_bit(at)) return load_any(n, word_with(at), 4) >> (at >> 2 & 31) & 1;
  if (is_beside(at)) return clock.left++, beside_load(n, at & ~3u) >> (at & 3) * 8;
  waits(at);
  const i32 i = counter_at(at);
  if (i >= 0) return read_counter(i, at);
  Feed *f = feed_at(at);
  if (f) return feed_load(f, at);
  if (trying) return answer_again(at);
  const u32 value = load_slowly(at, size);
  if (noting) {
    if (used_answers == 8) chip.touched = 1;
    else answers[used_answers].at = at, answers[used_answers++].value = value;
  }
  return value;
}

static COLD void store_other(u32 n, u32 at, u32 value, u32 size) {
  if (is_beside(at)) {
    clock.left++;
    beside_store(n, at, value);
    return;
  }
  chip.touched = 1;
  if (at >> 18 == 0xe0000000u >> 18) {
    if (size < 4) {
      u32 shift = (at & 3) * 8, mask = ((1u << size * 8) - 1) << shift;
      value = (value << shift & mask) | (at - 0xe000ed28 < 4 ? 0 : system_load(n, at & ~3u) & ~mask);
    }
    system_store(n, at & ~3u, value);
    return;
  }
  if (is_bit(at)) {
    u32 bit = 1u << (at >> 2 & 31), was = load_any(n, word_with(at), 4);
    store_any(n, word_with(at), value & 1 ? was | bit : was & ~bit, 4);
    return;
  }
  waits(at);
  Feed *f = feed_at(at);
  if (f && at == f->data) {
    feed_store(f, value);
    return;
  }
  const u32 page = pages[at >> PAGE];
  if (page && !(page & (WRITE | UNIT))) page_store(at, value, size); // flash. The page knows what this chip does then
  else store_slowly(at, value, size);
}

static u32 load_any(u32 n, u32 at, u32 size) {
  u32 to = reads[at >> PAGE];
  if (!to) return load_other(n, at, size);
  return size == 4 ? *(u32 *)(at + to) : size == 2 ? *(u16 *)(at + to) : *(u8 *)(at + to);
}

static void store_any(u32 n, u32 at, u32 value, u32 size) {
  u32 to = writes[at >> PAGE];
  if (!to) {
    store_other(n, at, value, size);
    return;
  }
  to += at;
  if (code[to >> CHUNK]) changes(to, size);
  if (size == 4) *(u32 *)to = value;
  else if (size == 2) *(u16 *)to = value;
  else *(u8 *)to = value;
}

// LDREX and STREX. Two cores take turns, so all that one has to notice is that the other has stored something else there in between.
static u32 load_exclusive(u32 n, u32 at, u32 size) {
  Core *c = &cores[n];
  c->holding = 1;
  c->exclusive = at;
  return c->held = load_any(n, at, size);
}

static u32 store_exclusive(u32 n, u32 at, u32 value, u32 size) {
  Core *c = &cores[n];
  const u32 may = c->holding && c->exclusive == at && c->held == load_any(n, at, size);
  c->holding = 0;
  if (may) store_any(n, at, value, size);
  return !may;
}

// ---- Special registers and hints -----------------------------------------------------------

enum { WRITE_SPECIAL, MASK_ON, MASK_OFF, SEND_EVENT, FORGET };

static u32 *stack_pointer(Core *c, u32 own) { return own == (c->control & SPSEL) >> 1 ? &c->r[13] : &c->other_sp; }

static COLD u32 read_special(Core *c, u32 which) {
  switch (which) {
    case 0: case 1: case 2: case 3: return (which & 1 ? c->ipsr : 0) | (status(c) & 0xf80f0000u);
    case 5: case 7: return c->ipsr;
    case 8: case 9: return *stack_pointer(c, which & 1);
    case 10: case 11: return c->limits[which & 1];
    case 16: return c->primask;
    case 17: case 18: return c->basepri;
    case 19: return c->faultmask;
    case 20: return c->control;
  }
  return 0;
}

// parts: which of the flags count, 2 for NZCVQ and 1 for GE.
static COLD void write_special(u32 n, u32 which, u32 value, u32 parts) {
  Core *c = &cores[n];
  switch (which) {
    case 0: case 1: case 2: case 3:
      if (parts & 2) set_flags(c, value), c->q = value >> 27 & 1;
      if (parts & 1) c->ge = value >> 16 & 15;
      return;
    case 8: case 9: *stack_pointer(c, which & 1) = value & ~3u; return;
    case 10: case 11: c->limits[which & 1] = value & ~7u; return;
    case 16: c->primask = value & 1; break;
    case 17: c->basepri = value & chip.priorities; break;
    case 18:
      value &= chip.priorities;
      if (value && (!c->basepri || value < c->basepri)) c->basepri = value;
      break;
    case 19: c->faultmask = value & 1; break;
    case 20:
      if (!c->ipsr && (value ^ c->control) & SPSEL) {
        u32 sp = c->r[13];
        c->r[13] = c->other_sp;
        c->other_sp = sp;
        c->control ^= SPSEL;
      }
      c->control = (c->control & SPSEL) | (value & (chip.floats ? 5 : 1));
      return;
    default: return;
  }
  pick(n);
}

static COLD void special(u32 n, u32 what, u32 which, u32 value) {
  Core *c = &cores[n];
  switch (what & 15) {
    case WRITE_SPECIAL: write_special(n, which, value, what >> 4); break;
    case MASK_ON: case MASK_OFF:
      if (which & 2) c->primask = what == MASK_ON;
      if (which & 1) c->faultmask = what == MASK_ON;
      pick(n);
      break;
    case SEND_EVENT:
      for (u32 other = 0; other < CORES; other++) event(other);
      break;
    case FORGET: c->holding = 0;
  }
}

#include "arm-math.h"
#include "arm-blocks.h"
