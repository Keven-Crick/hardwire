// A RISC-V processor: WCH's QingKe V4C, as in the CH32X035. RV32IMAC and WCH's own eight short instructions for bytes and halfwords (XW), with the
// interrupt controller PFIC and the tick timer that WCH builds into the core.
//
// Instructions become blocks of Ops, as in rv32.c. What is different is all that a program notices around them: the table of handlers, the registers that
// the hardware saves by itself, user mode, and which control registers there are. "Manual" is the QingKe V4 Microprocessor Manual V1.5, "RM" the CH32X035
// Reference Manual V2.0.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

#define CORES 1
#include "core.h"

IMPORT("reset") void page_reset(u32 why); // the program restarts the chip, or the core is stuck, see RESTART
IMPORT("halt") void page_halt(void);      // it has crashed, and its handler goes round in circles

enum { RESTART = 1, DEADLOCK = 2 };

// ---- State ---------------------------------------------------------------------------------

#define WORDS 4            // of 32 interrupts each
#define STACKED 16         // registers that the hardware saves
#define STACK_DEPTH 2      // for so many handlers at a time (RM, PFIC_GISR)
#define LEVELS 4           // handlers that can be under way: two interrupts, an exception, and one more before the core is stuck

// What a handler has to give back when it ends.
typedef struct {
  u32 number, running, is_stacked;
  u32 mepc, mcause, mtval, mstatus; // of the handler that it has interrupted
  u32 saved[STACKED];
} Level;

typedef struct {
  u32 x[33];  // the registers; the last one takes what is written to x0. First in here, see R
  u32 pc;
  u32 irq;    // the interrupt to go to now, or 0
  u32 user;   // 1 in user mode
  u32 mstatus, mtvec, mepc, mcause, mtval, mscratch;
  u32 intsyscr;
  u32 depth;
  i32 running; // the priority of the handler that runs, as far as it keeps others from interrupting it
  Level levels[LEVELS];
  u32 crash_cause, crash_pc, crash_value; // the latest exception, except for those that its handler has caused
  u32 event, sleeps_for_event;
  // PFIC
  u32 lines[WORDS], pending[WORDS], enabled[WORDS], active[WORDS];
  u8 priority[WORDS * 32];
  u32 threshold, sctlr, vtf_numbers, vtf_addresses[4];
  // SysTick
  u32 tick_control, tick_flag, tick_seen, tick_rest;
  u64 tick_count, tick_compare;
} Core;

static Core cores[CORES];
static u32 others[CORES][4096]; // control registers that only have to keep their value

#define MIE 8u
#define MPIE 0x80u
#define MPP 0x1800u

// Bits of the control register 0x804.
#define HARDWARE_STACK 1u
#define NESTING 2u
#define SWITCHING 0x20u // no interrupts until the next mret, and that one leaves the registers as they are

enum { BAD_FETCH = 1, ILLEGAL = 2, BREAKPOINT = 3, ODD_LOAD = 4, BAD_LOAD = 5, ODD_STORE = 6, BAD_STORE = 7, ECALL_USER = 8, ECALL = 11 };
enum { NMI = 2, EXCEPTION = 3, AT_ECALL = 5, AT_ECALL_USER = 8, AT_BREAKPOINT = 9, TICK = 12, SOFTWARE = 14 }; // places in the table of handlers

#define NOTHING 0x100   // for `running`: no handler runs
#define UNSTOPPABLE (-1) // an exception

// ---- Interrupts ----------------------------------------------------------------------------

// SCTLR
#define SLEEP_ON_EXIT 2u
#define WFI_IS_WFE 8u
#define PENDING_WAKES 0x10u
#define SEND_EVENT 0x20u
#define NO_DEADLOCK_RESET 0x40u

#define BIT(x) (1u << ((x) & 31))

// Only the top bit of a priority decides whether one interrupt interrupts another. Without nesting none does.
static u32 can_go(const Core *c, u32 priority) {
  if (c->intsyscr & SWITCHING) return 0;
  return c->intsyscr & NESTING ? (i32)(priority & 0x80) < c->running : c->running == NOTHING;
}

static void rouse(u32 n) {
  cores[n].sleeps_for_event = 0;
  if (turns[n].asleep) wake(n);
}

static void send_event(u32 n) {
  if (turns[n].asleep && cores[n].sleeps_for_event) rouse(n);
  else cores[n].event = 1;
}

// Finds the interrupt that is next, after anything about them has changed. The smaller the number of a priority, the earlier.
static void pick(u32 n) {
  Core *c = &cores[n];
  u32 best = 0, highest = 0x100;
  c->irq = 0;
  if (c->pending[0] & (BIT(NMI) | BIT(EXCEPTION)) && c->running != UNSTOPPABLE) {
    c->irq = c->pending[0] & BIT(NMI) ? NMI : EXCEPTION;
    rouse(n);
    if (n == clock.core) cut();
    return;
  }
  for (u32 w = 0; w < WORDS; w++)
    for (u32 rest = c->pending[w] & c->enabled[w]; rest; rest &= rest - 1) {
      u32 x = w * 32 + __builtin_ctz(rest), priority = c->priority[x];
      if (priority < highest && (!c->threshold || priority < c->threshold)) best = x, highest = priority;
    }
  if (!best) return;
  rouse(n); // also if the program has switched off all interrupts
  if (!can_go(c, highest)) return;
  c->irq = best;
  if (n == clock.core) cut(); // so that the block in progress is the last one
}

// A unit raises its interrupt, or takes it back. As long as it is raised, its handler runs again and again.
static void line(u32 n, u32 x, u32 level) {
  Core *c = &cores[n];
  u32 *lines = &c->lines[x >> 5], was = *lines;
  *lines = level ? was | BIT(x) : was & ~BIT(x);
  if (!level || was & BIT(x)) return;
  c->pending[x >> 5] |= BIT(x);
  if (c->sctlr & PENDING_WAKES) send_event(n);
  pick(n);
}

EXPORT void interrupt(u32 n, u32 number, u32 level) { line(n, number, level); }
EXPORT void event(u32 n) { send_event(n); }

// ---- The tick timer ------------------------------------------------------------------------

#define RUNS 1u
#define INTERRUPTS 2u
#define FULL_CLOCK 4u // else an eighth of it
#define RELOADS 8u
#define DOWN 0x10u
#define INIT 0x20u
#define CALLS 0x80000000u // raises the software interrupt

#define NO_END 0xffffffffffffffffull

// Steps until the flag goes up the next time. It does when the count gets to the value to compare with, or on the way down to 0.
static u64 tick_steps(const Core *c) {
  const u64 count = c->tick_count, compare = c->tick_compare;
  const u32 reloads = c->tick_control & RELOADS && count <= compare;
  if (c->tick_control & DOWN) return count ? count : reloads ? compare + 1 : NO_END;
  return count < compare ? compare - count : count == compare && reloads ? compare + 1 : NO_END;
}

static void tick_lines(u32 n) {
  const Core *c = &cores[n];
  line(n, TICK, c->tick_flag && c->tick_control & INTERRUPTS);
  line(n, SOFTWARE, c->tick_control >> 31);
}

// Brings the tick timer up to date.
static void tick(u32 n) {
  Core *c = &cores[n];
  const u32 now = cycles_now();
  u64 steps = now - c->tick_seen;
  c->tick_seen = now;
  if (!(c->tick_control & RUNS)) return;
  if (!(c->tick_control & FULL_CLOCK)) {
    steps += c->tick_rest;
    c->tick_rest = steps & 7;
    steps >>= 3;
  }
  if (!steps) return;
  const u64 compare = c->tick_compare, round = compare + 1;
  const u32 reloads = c->tick_control & RELOADS && c->tick_count <= compare && round;
  const u32 is_there = steps >= tick_steps(c);
  if (!(c->tick_control & DOWN)) c->tick_count = reloads ? (c->tick_count + steps) % round : c->tick_count + steps;
  else if (steps <= c->tick_count || !reloads) c->tick_count -= steps;
  else c->tick_count = compare - (steps - c->tick_count - 1) % round;
  if (!is_there || c->tick_flag) return;
  c->tick_flag = 1;
  tick_lines(n);
}

#define FAR 0x10000000 // steps. If it takes longer, somebody has to ask again then: a sleeping core passes 2^30 cycles at once

// Cycles until the tick timer interrupts.
static u32 nap(u32 n) {
  Core *c = &cores[n];
  tick(n);
  if (c->tick_flag || (c->tick_control & (RUNS | INTERRUPTS)) != (RUNS | INTERRUPTS)) return NEVER;
  const u64 steps = tick_steps(c);
  const u32 soon = steps < FAR ? steps : FAR;
  return c->tick_control & FULL_CLOCK ? soon : soon * 8 - c->tick_rest;
}

// ---- Registers of the core itself ----------------------------------------------------------

enum { // from 0xe000e000 on
  STATUS = 0, PENDS = 0x20, THRESHOLD = 0x40, CONFIG = 0x48, GLOBAL = 0x4c, VTF_NUMBERS = 0x50, VTF_ADDRESSES = 0x60, ENABLE = 0x100, DISABLE = 0x180, PEND = 0x200, UNPEND = 0x280,
  ACTIVE = 0x300, PRIORITIES = 0x400, SYSTEM = 0xd10, TICK_CONTROL = 0x1000, TICK_FLAG = 0x1004, TICK_COUNT = 0x1008, TICK_COMPARE = 0x1010,
};
#define PRIVATE 0xe000e000u
#define PRIVATE_SIZE 0x1018u
#define EXTERNAL(w) ((w) ? ~0u : 0xfffff000u) // the interrupts that a program can switch. Those below are always on
#define PENDABLE(w) ((w) ? ~0u : 0xfffff00cu)

static u32 word_at(const u64 *value, u32 at) { return (u32)(*value >> (at & 4) * 8); }

static u32 private_load(u32 n, u32 at) {
  const Core *c = &cores[n];
  const u32 w = at >> 2 & 31;
  switch (at) {
    case THRESHOLD: return c->threshold;
    case GLOBAL: {
      u32 pends = 0, runs = 0;
      for (u32 i = 0; i < WORDS; i++) pends |= c->pending[i];
      for (u32 i = 0; i < c->depth && i < 8; i++) runs = runs << 1 | 1;
      return (pends ? 1u << 9 : 0) | (runs ? 1u << 8 : 0) | runs;
    }
    case VTF_NUMBERS: return c->vtf_numbers;
    case SYSTEM: return c->sctlr;
    case TICK_CONTROL: return c->tick_control;
    case TICK_FLAG: tick(n); return c->tick_flag;
    case TICK_COUNT: case TICK_COUNT + 4: tick(n); return word_at(&c->tick_count, at - TICK_COUNT);
    case TICK_COMPARE: case TICK_COMPARE + 4: return word_at(&c->tick_compare, at - TICK_COMPARE);
  }
  if (at < STATUS + WORDS * 4) return c->enabled[w] | (w ? 0 : BIT(NMI) | BIT(EXCEPTION));
  if (at - PENDS < WORDS * 4) return c->pending[w - (PENDS >> 2)];
  if (at - VTF_ADDRESSES < 16) return c->vtf_addresses[(at - VTF_ADDRESSES) >> 2];
  if (at - ACTIVE < WORDS * 4) return c->active[(at - ACTIVE) >> 2];
  if (at - PRIORITIES < WORDS * 32) return *(const u32 *)&c->priority[at - PRIORITIES];
  return 0;
}

static void put_word(u64 *value, u32 at, u32 word) { *value = at & 4 ? (*value & 0xffffffffu) | (u64)word << 32 : (*value & ~0xffffffffull) | word; }

static void private_store(u32 n, u32 at, u32 value) {
  Core *c = &cores[n];
  if (at >= TICK_CONTROL) {
    tick(n);
    if (at == TICK_CONTROL) {
      if ((value ^ c->tick_control) & (RUNS | FULL_CLOCK)) c->tick_rest = 0;
      c->tick_control = value & (CALLS | 0x1f);
      if (value & INIT) c->tick_count = value & DOWN ? c->tick_compare : 0;
    } else if (at == TICK_FLAG) c->tick_flag &= value;
    else if (at < TICK_COMPARE) put_word(&c->tick_count, at - TICK_COUNT, value);
    else put_word(&c->tick_compare, at - TICK_COMPARE, value);
    tick_lines(n);
    if (n == clock.core) cut(); // go() has to see when it interrupts now
    return;
  }
  const u32 w = at >> 2 & 7;
  switch (at) {
    case THRESHOLD: c->threshold = value & 0xe0; break;
    case CONFIG:
      if (value >> 16 == 0xbeef && value & 0x80) page_reset(RESTART);
      return;
    case VTF_NUMBERS: c->vtf_numbers = value; return;
    case SYSTEM:
      if (value >> 31) page_reset(RESTART);
      if (value & SEND_EVENT) send_event(n);
      c->sctlr = value & (SLEEP_ON_EXIT | 4 | WFI_IS_WFE | PENDING_WAKES | NO_DEADLOCK_RESET);
      return;
    default:
      if (at - VTF_ADDRESSES < 16) c->vtf_addresses[(at - VTF_ADDRESSES) >> 2] = value;
      else if (at - PRIORITIES < WORDS * 32) *(u32 *)&c->priority[at - PRIORITIES] = value & 0xe0e0e0e0;
      else if (w >= WORDS) return;
      else if (at - ENABLE < 32) c->enabled[w] |= value & EXTERNAL(w);
      else if (at - DISABLE < 32) c->enabled[w] &= ~(value & EXTERNAL(w));
      else if (at - PEND < 32) c->pending[w] |= value & PENDABLE(w);
      else if (at - UNPEND < 32) c->pending[w] &= ~(value & PENDABLE(w));
      else return;
  }
  pick(n);
}

// ---- To a handler and back -----------------------------------------------------------------

static const u8 stacked[STACKED] = {1, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17, 28, 29, 30, 31};

static u32 word_from(u32 at) {
  const u32 page = pages[at >> PAGE];
  if (page & READ) return *(const u32 *)place_of(page, at & ~3u);
  clock.fault = 1;
  return 0;
}

// The table holds an instruction for each number, or with bit 1 of mtvec the address of the handler. Without bit 0 it has only one entry.
static u32 handler_of(const Core *c, u32 number) {
  for (u32 i = 0; i < 4; i++)
    if (number >= TICK && c->vtf_addresses[i] & 1 && (c->vtf_numbers >> i * 8 & 0xff) == number) return c->vtf_addresses[i] & ~1u;
  const u32 at = (c->mtvec & ~3u) + (c->mtvec & 1 ? number * 4 : 0);
  return c->mtvec & 2 ? word_from(at) & ~1u : at;
}

// back: where the program goes on afterwards.
static void enter(u32 n, u32 cause, u32 value, u32 back) {
  Core *c = &cores[n];
  const u32 is_interrupt = cause >> 31;
  const u32 number = is_interrupt ? cause & 0xff : cause == ECALL ? AT_ECALL : cause == ECALL_USER ? AT_ECALL_USER : cause == BREAKPOINT ? AT_BREAKPOINT : EXCEPTION;
  if (!is_interrupt && c->running != UNSTOPPABLE) c->crash_cause = cause, c->crash_pc = back, c->crash_value = value;
  if (number < TICK && c->running == UNSTOPPABLE) { // a crash while it handles another one
    if (c->sctlr & NO_DEADLOCK_RESET) page_halt();
    else page_reset(DEADLOCK);
    return;
  }
  Level *l = &c->levels[c->depth];
  l->number = number;
  l->running = c->running;
  l->mepc = c->mepc, l->mcause = c->mcause, l->mtval = c->mtval, l->mstatus = c->mstatus;
  l->is_stacked = c->intsyscr & HARDWARE_STACK && c->depth < STACK_DEPTH;
  if (l->is_stacked)
    for (u32 i = 0; i < STACKED; i++) l->saved[i] = c->x[stacked[i]];
  c->depth++;
  c->mepc = back;
  c->mcause = cause;
  c->mtval = value;
  c->mstatus = (c->mstatus & ~(MPIE | MPP)) | (c->mstatus & MIE ? MPIE : 0) | (c->user ? 0 : MPP); // MIE stays: `running` holds the others back (manual, 2.2)
  c->user = 0;
  c->pending[number >> 5] &= ~BIT(number);
  c->active[number >> 5] |= BIT(number);
  c->running = number < TICK ? UNSTOPPABLE : c->priority[number] & 0x80;
  c->pc = handler_of(c, number);
  clock.left -= 3;
  if (clock.fault) clock.fault = 0, page_reset(DEADLOCK); // no table there
  pick(n);
}

static void leave(u32 n) {
  Core *c = &cores[n];
  c->user = !(c->mstatus & MPP);
  c->mstatus = (c->mstatus & ~(MIE | MPP)) | (c->mstatus & MPIE ? MIE : 0) | MPIE;
  c->pc = c->mepc;
  if (c->depth) { // else it is how a program gets from its start to main()
    const Level *l = &c->levels[--c->depth];
    if (l->is_stacked && !(c->intsyscr & SWITCHING))
      for (u32 i = 0; i < STACKED; i++) c->x[stacked[i]] = l->saved[i];
    c->active[l->number >> 5] &= ~BIT(l->number);
    c->pending[l->number >> 5] |= c->lines[l->number >> 5] & BIT(l->number);
    c->running = l->running;
    if (c->depth) c->mepc = l->mepc, c->mcause = l->mcause, c->mtval = l->mtval, c->mstatus = l->mstatus;
    else if (c->sctlr & SLEEP_ON_EXIT) turns[n].asleep = 1;
  }
  c->intsyscr &= ~SWITCHING;
  pick(n);
}

// ---- Blocks --------------------------------------------------------------------------------

// One step of a block. The last one is followed by a Link for each way on. rd, a and b are registers, as their distance from x[0] in bytes.
typedef struct {
  u8 op, rd, a, b;
  i32 imm;
} Op;

typedef struct {
  Op *to; // 0 until the program goes there for the first time
  u32 pc;
} Link;

typedef struct {
  u32 pc;
  Op *ops;
  u32 next; // the next block with the same hash, plus 1
} Block;

enum {
  LI, ADDI, SLTI, SLTIU, XORI, ORI, ANDI, SLLI, SRLI, SRAI,
  ADD, SUB, SLL, SLT, SLTU, XOR, SRL, SRA, OR, AND,
  MUL, MULH, MULHSU, MULHU, DIV, DIVU, REM, REMU,
  LB, LH, LW, LBU, LHU, SB, SH, SW, AMO,
  // these end a block
  BEQ, BNE, BLT, BGE, BLTU, BGEU, JUMP, CALL, JALR, CONTROL, WFI, MRET, TRAP, CIRCLE,
};

#define MAX_OPS 0x20000
#define MAX_BLOCKS 0x4000
#define LONGEST 96         // instructions in a block
#define LONGEST_CYCLES 220 // the sum has to fit into a byte
#define HASH(pc) ((pc) >> 1 & 0xffff)
#define FAST(pc) ((pc) >> 1 & 0xfff)

static Op ops[MAX_OPS];
static Block blocks[MAX_BLOCKS];
static u32 heads[0x10000];
static struct { u32 pc; Op *to; } fast[0x1000]; // where returns and calls through pointers went lately
static u32 used_ops, used_blocks;
static u32 stale; // code has changed, so all blocks have to go

static COLD void forget_blocks(void) {
  used_ops = used_blocks = stale = 0;
  __builtin_memset(heads, 0, sizeof heads);
  __builtin_memset(fast, 0, sizeof fast);
  __builtin_memset(code, 0, sizeof code);
}

static void outdated(void) {
  stale = 1;
  cut();
}

// ---- From instructions to Ops --------------------------------------------------------------

#define BITS(w, low, count) ((w) >> (low) & ((1u << (count)) - 1))
#define SIGNED(value, count) ((i32)((u32)(value) << (32 - (count))) >> (32 - (count)))

#define I_TYPE(imm, rs1, f3, rd, code) ((u32)(imm) << 20 | (rs1) << 15 | (f3) << 12 | (rd) << 7 | (code))
#define R_TYPE(f7, rs2, rs1, f3, rd) ((u32)(f7) << 25 | (rs2) << 20 | (rs1) << 15 | (f3) << 12 | (rd) << 7 | 0x33)
#define STORES(imm, rs2, rs1, f3) (BITS(imm, 5, 7) << 25 | (rs2) << 20 | (rs1) << 15 | (f3) << 12 | BITS(imm, 0, 5) << 7 | 0x23)
#define LOADS(imm, rs1, f3, rd) I_TYPE(imm, rs1, f3, rd, 0x03)
#define B_TYPE(imm, rs1, f3) (BITS(imm, 12, 1) << 31 | BITS(imm, 5, 6) << 25 | (rs1) << 15 | (f3) << 12 | BITS(imm, 1, 4) << 8 | BITS(imm, 11, 1) << 7 | 0x63)
#define J_TYPE(imm, rd) (BITS(imm, 20, 1) << 31 | BITS(imm, 1, 10) << 21 | BITS(imm, 11, 1) << 20 | BITS(imm, 12, 8) << 12 | (rd) << 7 | 0x6f)

enum { BYTE = 0, HALF = 1, WORD = 2, UNSIGNED_BYTE = 4, UNSIGNED_HALF = 5 }; // funct3 of a load or store

// WCH's own short instructions (XW). They take the places of c.fld, c.fsd, c.fldsp and c.fsdsp, which only a processor with doubles has, and one that
// RISC-V keeps free. The encoding is that of LLVM's RISCVInstrInfoXwch.td, and of what WCH's GCC 15.2 makes.
//
//   001 u0 u4:3 rs1' u2:1 rd'  00  c.lbu           100 00 u3:0    00 rd'  00  c.lbusp
//   101 u0 u4:3 rs1' u2:1 rs2' 00  c.sb            100 00 u3:1 u4 01 rd'  00  c.lhusp
//   001  u5:3   rs1' u2:1 rd'  10  c.lhu           100 00 u3:0    10 rs2' 00  c.sbsp
//   101  u5:3   rs1' u2:1 rs2' 10  c.sh            100 00 u3:1 u4 11 rs2' 00  c.shsp
static u32 expand_xw(u32 c) {
  const u32 base = BITS(c, 7, 3) + 8, reg = BITS(c, 2, 3) + 8, low = BITS(c, 5, 2) << 1;
  const u32 byte = low | BITS(c, 12, 1) | BITS(c, 10, 2) << 3, half = low | BITS(c, 10, 3) << 3;
  switch ((c & 3) << 3 | c >> 13) {
    case 1: return LOADS(byte, base, UNSIGNED_BYTE, reg);
    case 5: return STORES(byte, reg, base, BYTE);
    case 17: return LOADS(half, base, UNSIGNED_HALF, reg);
    case 21: return STORES(half, reg, base, HALF);
  }
  if (BITS(c, 11, 2)) return 0;
  const u32 bytes = BITS(c, 7, 4), halves = BITS(c, 8, 3) << 1 | BITS(c, 7, 1) << 4;
  switch (BITS(c, 5, 2)) {
    case 0: return LOADS(bytes, 2, UNSIGNED_BYTE, reg);
    case 1: return LOADS(halves, 2, UNSIGNED_HALF, reg);
    case 2: return STORES(bytes, reg, 2, BYTE);
  }
  return STORES(halves, reg, 2, HALF);
}

// The long form of a 16-bit instruction, or 0 if there is no such instruction.
static u32 expand(u32 c) {
  u32 rd = BITS(c, 7, 5), rs2 = BITS(c, 2, 5), d = BITS(c, 7, 3) + 8, s = BITS(c, 2, 3) + 8;
  i32 imm = SIGNED(BITS(c, 12, 1) << 5 | rs2, 6);
  u32 word = (c >> 7 & 0x38) | (c >> 4 & 4) | (c << 1 & 0x40);
  i32 jump = SIGNED((c >> 1 & 0xb40) | (c >> 7 & 0x10) | (c << 2 & 0x400) | (c << 1 & 0x80) | (c >> 2 & 0xe) | (c << 3 & 0x20), 12);
  i32 branch = SIGNED((c >> 4 & 0x100) | (c >> 7 & 0x18) | (c << 1 & 0xc0) | (c >> 2 & 6) | (c << 3 & 0x20), 9);
  switch ((c & 3) << 3 | c >> 13) {
    case 0: {
      u32 up = (c >> 7 & 0x30) | (c >> 1 & 0x3c0) | (c >> 4 & 4) | (c >> 2 & 8);
      return up ? I_TYPE(up, 2, 0, s, 0x13) : 0;
    }
    case 1: case 4: case 5: case 17: case 21: return expand_xw(c);
    case 2: return LOADS(word, d, WORD, s);
    case 6: return STORES(word, s, d, WORD);
    case 8: return I_TYPE(imm, rd, 0, rd, 0x13);
    case 9: return J_TYPE(jump, 1);
    case 10: return I_TYPE(imm, 0, 0, rd, 0x13);
    case 11:
      if (rd != 2) return imm ? (u32)imm << 12 | rd << 7 | 0x37 : 0;
      imm = SIGNED((c >> 3 & 0x200) | (c >> 2 & 0x10) | (c << 1 & 0x40) | (c << 4 & 0x180) | (c << 3 & 0x20), 10);
      return imm ? I_TYPE(imm, 2, 0, 2, 0x13) : 0;
    case 12:
      if (BITS(c, 10, 2) == 2) return I_TYPE(imm, d, 7, d, 0x13);
      if (BITS(c, 12, 1)) return 0;
      if (BITS(c, 10, 2) < 2) return I_TYPE(rs2 | (c & 0x400), d, 5, d, 0x13);
      return BITS(c, 5, 2) ? R_TYPE(0, s, d, (0x7640 >> BITS(c, 5, 2) * 4 & 7), d) : R_TYPE(0x20, s, d, 0, d);
    case 13: return J_TYPE(jump, 0);
    case 14: return B_TYPE(branch, d, 0);
    case 15: return B_TYPE(branch, d, 1);
    case 16: return BITS(c, 12, 1) ? 0 : I_TYPE(rs2, rd, 1, rd, 0x13);
    case 18: return rd ? LOADS((c >> 7 & 0x20) | (c >> 2 & 0x1c) | (c << 4 & 0xc0), 2, WORD, rd) : 0;
    case 20:
      if (rs2) return R_TYPE(0, rs2, BITS(c, 12, 1) ? rd : 0, 0, rd);
      if (!rd) return BITS(c, 12, 1) ? 0x00100073 : 0;
      return I_TYPE(0, rd, 0, BITS(c, 12, 1), 0x67);
    case 22: return STORES((c >> 7 & 0x3c) | (c >> 1 & 0xc0), rs2, 2, WORD);
  }
  return 0;
}

#define JUMP_CYCLES 1 // what a jump that is taken costs above the usual cycle
#define DIVIDE_CYCLES 16

static COLD Op *translate(u32 n, u32 pc) {
  if (stale || used_blocks == MAX_BLOCKS || used_ops + LONGEST * 2 + 4 > MAX_OPS) forget_blocks();
  Op *first = ops + used_ops, *o = first;
  u32 at = pc, cycles = 0, size = 0;
  Link *way = 0;
  for (u32 count = 0;; count++, at += size) {
    const u16 *p = code_at(at), *more = p;
    u32 w = p ? *p : 0;
    size = 2;
    if (p && (w & 3) == 3) {
      more = code_at(at + 2);
      if (more) w |= (u32)*more << 16;
      size = 4;
    }
    if (!more && !count) {
      enter(n, BAD_FETCH, pc, pc);
      return 0;
    }
    if (!more || count == LONGEST || cycles > LONGEST_CYCLES) { // goes on in the next block
      *o++ = (Op){JUMP, 0, 0, cycles, 0};
      *(way = (Link *)o++) = (Link){0, at};
      break;
    }
    took(p);
    took(more);

    u32 found = w;
    if (size == 2) w = expand(w);
    u32 f3 = BITS(w, 12, 3), f7 = w >> 25;
    u8 rd = BITS(w, 7, 5) * 4, rs1 = BITS(w, 15, 5) * 4, rs2 = BITS(w, 20, 5) * 4, to = rd ? rd : 32 * 4;
    i32 imm = (i32)w >> 20;
    cycles++;
    // A load or store says which halfword of the block it is, and after how many cycles, for the clock and for exceptions.
#define ACCESS(value) (i32)((u32)(value) << 16 | cycles)
    switch (w & 0x7f) {
      case 0x37:
        *o++ = (Op){LI, to, 0, 0, w & 0xfffff000};
        continue;
      case 0x17:
        *o++ = (Op){LI, to, 0, 0, at + (w & 0xfffff000)};
        continue;
      case 0x13: {
        u32 kind = (u32[]){ADDI, SLLI, SLTI, SLTIU, XORI, f7 == 0x20 ? SRAI : SRLI, ORI, ANDI}[f3];
        if (f3 == 1 || f3 == 5) {
          if (f7 & ~(f3 == 5 ? 0x20u : 0)) break;
          imm &= 31;
        }
        if (kind == ADDI && o > first && o[-1].op == LI && o[-1].rd == rs1 && rs1 == rd && rd) o[-1].imm += imm; // the second half of a constant
        else if (kind == ADDI && !rs1) *o++ = (Op){LI, to, 0, 0, imm};
        else *o++ = (Op){kind, to, rs1, 0, imm};
        continue;
      }
      case 0x33:
        if (f7 == 1) {
          *o++ = (Op){MUL + f3, to, rs1, rs2, 0};
          if (f3 >= 4) cycles += DIVIDE_CYCLES;
        } else if (f7 == 0) *o++ = (Op){(u32[]){ADD, SLL, SLT, SLTU, XOR, SRL, OR, AND}[f3], to, rs1, rs2, 0};
        else if (f7 == 0x20 && (f3 == 0 || f3 == 5)) *o++ = (Op){f3 ? SRA : SUB, to, rs1, rs2, 0};
        else break;
        continue;
      case 0x03:
        if (f3 == 3 || f3 > 5) break;
        *o++ = (Op){(u32[]){LB, LH, LW, 0, LBU, LHU}[f3], to, rs1, (at - pc) >> 1, ACCESS(imm)};
        continue;
      case 0x23:
        if (f3 > 2) break;
        *o++ = (Op){SB + f3, rs2, rs1, (at - pc) >> 1, ACCESS((imm & ~31) | BITS(w, 7, 5))};
        continue;
      case 0x2f: {
        const u32 kind = w >> 27;
        if (f3 != 2 || (kind & 3 && kind > 3) || (kind == 2 && rs2)) break;
        *o++ = (Op){LI, 32 * 4, 0, 0, kind | rs2 << 8}; // what AMO needs besides its registers
        *o++ = (Op){AMO, to, rs1, (at - pc) >> 1, ACCESS(0)};
        continue;
      }
      case 0x0f:
        if (f3 > 1) break;
        if (!f3) continue;     // fence
        *o++ = (Op){JUMP, 0, 0, cycles, 0}; // fence.i: what follows is fetched again, and an interrupt can come
        *(way = (Link *)o++) = (Link){0, at + size};
        break;
      case 0x63: {
        if (f3 == 2 || f3 == 3) break;
        i32 by = SIGNED(BITS(w, 31, 1) << 12 | BITS(w, 7, 1) << 11 | BITS(w, 25, 6) << 5 | BITS(w, 8, 4) << 1, 13);
        *o++ = (Op){(u32[]){BEQ, BNE, 0, 0, BLT, BGE, BLTU, BGEU}[f3], cycles, rs1, rs2, 0};
        *(Link *)o++ = (Link){0, at + by};
        *(way = (Link *)o++) = (Link){0, at + size};
        break;
      }
      case 0x6f: {
        i32 by = SIGNED(BITS(w, 31, 1) << 20 | BITS(w, 12, 8) << 12 | BITS(w, 20, 1) << 11 | BITS(w, 21, 10) << 1, 21);
        *o++ = (Op){!by ? CIRCLE : rd ? CALL : JUMP, to, 0, cycles + JUMP_CYCLES, at + size};
        *(way = (Link *)o++) = (Link){0, at + by};
        break;
      }
      case 0x67:
        if (f3) break;
        *o++ = (Op){JALR, to, rs1, cycles + JUMP_CYCLES, imm};
        *(way = (Link *)o++) = (Link){0, at + size};
        break;
      case 0x73:
        if (f3 & 3) {
          *o++ = (Op){CONTROL, to, rs1, cycles, (i32)(f3 << 12 | w >> 20)};
          *(way = (Link *)o++) = (Link){0, at + size};
        } else if (w == 0x10500073) {
          *o++ = (Op){WFI, 0, 0, cycles, 0};
          *(way = (Link *)o++) = (Link){0, at + size};
        } else if (w == 0x30200073) {
          *o++ = (Op){MRET, 0, 0, cycles, 0};
          *(way = (Link *)o++) = (Link){0, at};
        } else if (w == 0x00000073 || w == 0x00100073) {
          *o++ = (Op){TRAP, w == 0x73 ? ECALL : BREAKPOINT, 0, cycles, 0};
          *(way = (Link *)o++) = (Link){0, at};
        }
        break;
    }
    if (!way) {
      *o++ = (Op){TRAP, ILLEGAL, 0, cycles, (i32)found};
      *(way = (Link *)o++) = (Link){0, at};
    }
    break;
  }
  used_ops = o - ops;
  blocks[used_blocks++] = (Block){pc, first, heads[HASH(pc)]};
  heads[HASH(pc)] = used_blocks;
  return first;
}

static Op *find(u32 n, u32 pc) {
  if (!stale)
    for (u32 i = heads[HASH(pc)]; i; i = blocks[i - 1].next)
      if (blocks[i - 1].pc == pc) return blocks[i - 1].ops;
  return translate(n, pc);
}

// The address of a load or store.
static u32 pc_of(const Op *o) {
  u32 low = 0, high = used_blocks;
  while (high - low > 1) {
    u32 middle = (low + high) / 2;
    if (blocks[middle].ops <= o) low = middle;
    else high = middle;
  }
  return blocks[low].pc + o->b * 2;
}

// Where the program goes on behind a load or store.
static u32 behind(const Op *o) {
  const u32 pc = pc_of(o);
  return pc + ((*(const u16 *)code_at(pc) & 3) == 3 ? 4 : 2);
}

// ---- Memory --------------------------------------------------------------------------------

static COLD u32 load_other(u32 n, u32 at, u32 size) {
  if (at - PRIVATE >= PRIVATE_SIZE) return load_slowly(at, size);
  clock.left -= 1;
  const u32 value = private_load(n, (at - PRIVATE) & ~3u) >> (at & 3) * 8;
  return size == 4 ? value : size == 2 ? value & 0xffff : value & 0xff;
}

static COLD void store_other(u32 n, u32 at, u32 value, u32 size) {
  if (at - PRIVATE >= PRIVATE_SIZE) return store_slowly(at, value, size);
  const u32 to = (at - PRIVATE) & ~3u;
  if (size < 4) { // WCH's headers write a priority as a byte
    const u32 shift = (at & 3) * 8, mask = ((1u << size * 8) - 1) << shift;
    value = (private_load(n, to) & ~mask) | (value << shift & mask);
  }
  private_store(n, to, value);
}

// lr.w, sc.w and the instructions that change a word in memory in one go. Returns what goes into rd. On this core lr.w is a plain load, and sc.w a store that
// always succeeds (manual, 1.1).
static COLD u32 atomic(u32 n, u32 at, u32 kind, u32 value) {
  if (kind == 3) {
    store_other(n, at, value, 4);
    return 0;
  }
  u32 was = load_other(n, at, 4);
  if (clock.fault || kind == 2) return was;
  switch (kind) {
    case 0: value += was; break;
    case 4: value ^= was; break;
    case 8: value |= was; break;
    case 12: value &= was; break;
    case 16: value = (i32)value < (i32)was ? value : was; break;
    case 20: value = (i32)value > (i32)was ? value : was; break;
    case 24: value = value < was ? value : was; break;
    case 28: value = value > was ? value : was; break;
  }
  store_other(n, at, value, 4);
  return was;
}

// ---- Control registers ---------------------------------------------------------------------

// Those that the manual lists in chapter 8, and the two that WCH's core_riscv.c reads besides. Any other is an illegal instruction: also mcycle, which
// many RISC-V chips have.
static u32 csr_exists(u32 which) {
  switch (which) {
    case 0x300: case 0x301: case 0x305: case 0x340: case 0x341: case 0x342: case 0x343: case 0x3a0: case 0x3b0: case 0x3b1: case 0x3b2: case 0x3b3:
    case 0x800: case 0x804: case 0xbc0: case 0xbc2: case 0xbc3: case 0xbd0: case 0xf11: case 0xf12: case 0xf13: case 0xf14: case 0xfc0:
      return 1;
  }
  return 0;
}

// Two bits of its number say which mode it needs, and two more whether it can be written.
static u32 csr_allowed(const Core *c, u32 which, u32 writes) {
  return csr_exists(which) && !(c->user && which >> 8 & 3) && !(writes && which >> 10 == 3);
}

static u32 csr_read(u32 n, u32 which) {
  const Core *c = &cores[n];
  switch (which) {
    case 0x300: return c->mstatus;
    case 0x301: return 0x40901105; // RV32 with A, C, I, M, user mode and X
    case 0x305: return c->mtvec;
    case 0x340: return c->mscratch;
    case 0x341: return c->mepc;
    case 0x342: return c->mcause;
    case 0x343: return c->mtval;
    case 0x800: return c->mstatus & (MIE | MPIE);
    case 0x804: return c->intsyscr;
    case 0xf12: return 0xdc68d883; // "WCH-V4C", in the letters of the manual, 8.2
    case 0xf13: return 0xdc688001;
  }
  return others[n][which];
}

static void csr_write(u32 n, u32 which, u32 value) {
  Core *c = &cores[n];
  switch (which) {
    case 0x300: c->mstatus = value & (MIE | MPIE | MPP); return;
    case 0x301: return;
    case 0x305: c->mtvec = value; return;
    case 0x340: c->mscratch = value; return;
    case 0x341: c->mepc = value & ~1u; return;
    case 0x342: c->mcause = value; return;
    case 0x343: c->mtval = value; return;
    case 0x800: c->mstatus = (c->mstatus & ~(MIE | MPIE)) | (value & (MIE | MPIE)); return;
    case 0x804: c->intsyscr = value & (HARDWARE_STACK | NESTING | SWITCHING); pick(n); return;
  }
  others[n][which] = value;
}

// ---- Running -------------------------------------------------------------------------------

static void go(const u32 n) {
  Core *const c = &cores[n];
  Link *from = 0; // the way here, to go straight on the next time
  i32 left;
  Op *o;

  const u32 next = nap(n);
  if (next < (u32)clock.left) clock.budget -= clock.left - (i32)next, clock.left = next;

again:
  if (c->irq && (c->mstatus & MIE || c->irq < TICK)) enter(n, 0x80000000u | c->irq, 0, c->pc), from = 0;
  if (stale) from = 0;
  {
    u32 before = used_blocks;
    o = find(n, c->pc);
    if (!o) { // the fetch has failed, and pc is at the handler now
      if (--clock.left <= 0) return;
      goto again;
    }
    if (from && used_blocks >= before) from->to = o;
    from = 0;
    fast[FAST(c->pc)].pc = c->pc;
    fast[FAST(c->pc)].to = o;
  }
  left = clock.left;

#define R(offset) (*(u32 *)((u8 *)c + (offset)))
#define NEXT \
  o++;       \
  continue
#define SET(value)       \
  R(o->rd) = (value); \
  NEXT
#define A R(o->a)
#define B R(o->b)
#define IMM o->imm
#define FOLLOW(link)                  \
  {                                   \
    Link *way = (Link *)(link);       \
    if (unlikely(left <= 0)) {        \
      c->pc = way->pc;                \
      goto out;                       \
    }                                 \
    if (likely(way->to)) {            \
      o = way->to;                    \
      continue;                       \
    }                                 \
    c->pc = way->pc;                  \
    clock.left = left;                \
    from = way;                       \
    goto again;                       \
  }
#define BRANCH(condition)                             \
  if (condition) {                                    \
    left -= o->rd + JUMP_CYCLES;                      \
    FOLLOW(o + 1);                                    \
  }                                                   \
  left -= o->rd;                                      \
  FOLLOW(o + 2)
#define LOAD(type, size, extend)                      \
  {                                                   \
    u32 at = A + (IMM >> 16), to = reads[at >> PAGE]; \
    if (unlikely(at & (size - 1))) goto odd;          \
    if (likely(to)) {                                 \
      SET(*(type *)(at + to));                        \
    }                                                 \
    u32 before = IMM & 0xffff;                        \
    clock.left = left - before;                       \
    u32 value = load_other(n, at, size);              \
    left = clock.left + before;                       \
    if (unlikely(clock.fault)) goto failed;           \
    SET(extend(value));                               \
  }
#define STORE(type, size)                             \
  {                                                   \
    u32 at = A + (IMM >> 16), to = writes[at >> PAGE]; \
    if (unlikely(at & (size - 1))) goto odd;          \
    if (likely(to)) {                                 \
      to += at;                                       \
      if (unlikely(code[to >> CHUNK])) {              \
        clock.left = left;                            \
        changes(to, size);                            \
        left = clock.left;                            \
      }                                               \
      *(type *)to = R(o->rd);                         \
      NEXT;                                           \
    }                                                 \
    u32 before = IMM & 0xffff;                        \
    clock.left = left - before;                       \
    c->pc = pc_of(o);                                 \
    store_other(n, at, R(o->rd), size);               \
    left = clock.left + before;                       \
    if (unlikely(clock.fault)) goto failed;           \
    if (unlikely(c->irq)) goto called;                \
    NEXT;                                             \
  }

  for (;;) {
    switch (o->op) {
      case LI: SET(IMM);
      case ADDI: SET(A + IMM);
      case SLTI: SET((i32)A < IMM);
      case SLTIU: SET(A < (u32)IMM);
      case XORI: SET(A ^ IMM);
      case ORI: SET(A | IMM);
      case ANDI: SET(A & IMM);
      case SLLI: SET(A << (IMM & 31));
      case SRLI: SET(A >> (IMM & 31));
      case SRAI: SET((i32)A >> (IMM & 31));
      case ADD: SET(A + B);
      case SUB: SET(A - B);
      case SLL: SET(A << (B & 31));
      case SLT: SET((i32)A < (i32)B);
      case SLTU: SET(A < B);
      case XOR: SET(A ^ B);
      case SRL: SET(A >> (B & 31));
      case SRA: SET((i32)A >> (B & 31));
      case OR: SET(A | B);
      case AND: SET(A & B);
      case MUL: SET(A * B);
      case MULH: SET((u32)((i64)(i32)A * (i32)B >> 32));
      case MULHSU: SET((u32)((i64)(i32)A * (i64)(u64)B >> 32));
      case MULHU: SET((u32)((u64)A * B >> 32));
      case DIV: SET(!B ? ~0u : A == 0x80000000u && B == ~0u ? A : (u32)((i32)A / (i32)B));
      case DIVU: SET(B ? A / B : ~0u);
      case REM: SET(!B ? A : A == 0x80000000u && B == ~0u ? 0 : (u32)((i32)A % (i32)B));
      case REMU: SET(B ? A % B : A);
      case LB: LOAD(i8, 1, (i32)(i8))
      case LH: LOAD(i16, 2, (i32)(i16))
      case LW: LOAD(u32, 4, )
      case LBU: LOAD(u8, 1, )
      case LHU: LOAD(u16, 2, )
      case SB: STORE(u8, 1)
      case SH: STORE(u16, 2)
      case SW: STORE(u32, 4)
      case AMO: {
        if (unlikely(A & 3)) goto odd;
        u32 before = IMM & 0xffff, what = o[-1].imm;
        clock.left = left - before;
        c->pc = pc_of(o);
        u32 value = atomic(n, A, what & 31, R(what >> 8));
        left = clock.left + before;
        if (unlikely(clock.fault)) goto failed;
        R(o->rd) = value;
        if (unlikely(c->irq)) goto called;
        NEXT;
      }
      case BEQ: BRANCH(A == B)
      case BNE: BRANCH(A != B)
      case BLT: BRANCH((i32)A < (i32)B)
      case BGE: BRANCH((i32)A >= (i32)B)
      case BLTU: BRANCH(A < B)
      case BGEU: BRANCH(A >= B)
      case CALL:
        R(o->rd) = IMM;
        // fall through
      case JUMP:
        left -= o->b;
        FOLLOW(o + 1)
      case JALR: {
        u32 to = (A + IMM) & ~1u;
        R(o->rd) = ((Link *)(o + 1))->pc;
        left -= o->b;
        c->pc = to;
        if (unlikely(left <= 0)) goto out;
        if (likely(fast[FAST(to)].pc == to)) {
          o = fast[FAST(to)].to;
          continue;
        }
        clock.left = left;
        goto again;
      }
      case CONTROL: {
        const u32 which = IMM & 0xfff, how = IMM >> 12, value = how & 4 ? o->a / 4u : A, writes = (how & 3) == 1 || o->a;
        left -= o->b;
        clock.left = left;
        if (unlikely(!csr_allowed(c, which, writes))) {
          const u32 at = ((Link *)(o + 1))->pc - 4, rd = o->rd == 32 * 4 ? 0 : o->rd / 4u;
          enter(n, ILLEGAL, which << 20 | (o->a / 4u) << 15 | how << 12 | rd << 7 | 0x73, at);
          if (clock.left <= 0) return;
          goto again;
        }
        c->pc = ((Link *)(o + 1))->pc;
        const u32 was = csr_read(n, which);
        if (writes) csr_write(n, which, (how & 3) == 1 ? value : (how & 3) == 2 ? was | value : was & ~value);
        R(o->rd) = was;
        left = clock.left;
        if (c->irq) goto again;
        FOLLOW(o + 1)
      }
      case WFI:
        left -= o->b;
        c->pc = ((Link *)(o + 1))->pc;
        clock.left = left;
        c->sleeps_for_event = c->sctlr & WFI_IS_WFE;
        if (c->sleeps_for_event && c->event) {
          c->event = 0;
          goto again;
        }
        pick(n);
        for (u32 w = 0; w < WORDS; w++)
          if (c->pending[w] & c->enabled[w]) goto awake;
        turns[n].asleep = 1;
        return;
      awake:
        if (clock.left <= 0) return;
        goto again;
      case MRET:
        left -= o->b;
        clock.left = left;
        if (c->user) enter(n, ILLEGAL, 0x30200073, ((Link *)(o + 1))->pc);
        else leave(n);
        if (clock.left <= 0 || turns[n].asleep) return;
        goto again;
      case TRAP:
        left -= o->b;
        clock.left = left;
        enter(n, o->rd == ECALL && c->user ? ECALL_USER : o->rd, IMM, ((Link *)(o + 1))->pc);
        if (clock.left <= 0) return;
        goto again;
      case CIRCLE: // it jumps to itself, so only an interrupt can get it on
        R(o->rd) = IMM;
        c->pc = ((Link *)(o + 1))->pc;
        clock.left = left - o->b;
        if (c->running == UNSTOPPABLE) page_halt();
        if (clock.left > 0) clock.left = 0;
        return;
      default: __builtin_unreachable();
    }

  called: // the store has raised an interrupt. That doesn't wait for the end of the block: a program may look right behind it whether it has come
    clock.left = left - (IMM & 0xffff);
    c->pc = behind(o);
    goto again;

  failed: // a load or store that nothing answers to
    clock.fault = 0;
    left -= IMM & 0xffff;
    clock.left = left;
    enter(n, o->op >= SB && o->op <= AMO ? BAD_STORE : BAD_LOAD, A + (IMM >> 16), pc_of(o));
    if (clock.left <= 0) return;
    goto again;

  odd: // an address that isn't a multiple of the size
    left -= IMM & 0xffff;
    clock.left = left;
    enter(n, o->op >= SB && o->op <= AMO ? ODD_STORE : ODD_LOAD, A + (IMM >> 16), pc_of(o));
    if (clock.left <= 0) return;
    goto again;
  }

out:
  clock.left = left;
}

EXPORT void start(u32 n, u32 pc) {
  Core *c = &cores[n];
  __builtin_memset(c, 0, sizeof *c);
  __builtin_memset(others[n], 0, sizeof others[n]);
  others[n][0xbc2] = 0x01000002; // the reset value of cstrcr
  c->running = NOTHING;
  c->tick_seen = cycles_now();
  c->pc = pc;
  turns[n].on = 1;
  turns[n].ahead = 0;
  wake(n);
  outdated();
}

// For the debugger: a register of the core itself, from 0xe000e000 on.
EXPORT u32 look(u32 n, u32 at) { return at - PRIVATE < PRIVATE_SIZE ? private_load(n, (at - PRIVATE) & ~3u) : 0; }

// Numbers for the debugger: 0 to 31 the registers, 32 the program counter, 33 whether it is in user mode, 34 to 36 the latest crash: its cause, where it was,
// and mtval. From 0x1000 on the control registers.
EXPORT u32 get(u32 n, u32 reg) {
  const Core *c = &cores[n];
  if (reg < 32) return c->x[reg];
  switch (reg) {
    case 32: return c->pc;
    case 33: return c->user;
    case 34: return c->crash_cause;
    case 35: return c->crash_pc;
    case 36: return c->crash_value;
  }
  return csr_read(n, reg & 0xfff);
}

EXPORT void set(u32 n, u32 reg, u32 value) {
  if (reg == 32) cores[n].pc = value & ~1u;
  else if (reg >= 0x1000) csr_write(n, reg & 0xfff, value);
  else if (reg && reg < 32) cores[n].x[reg] = value;
}
