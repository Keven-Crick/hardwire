// A RISC-V processor: RV32IMAC, with the registers and the interrupt controller that Espressif added to it.
//
// Instructions are not taken apart each time they run. The first time that the program gets to an address, translate() turns what
// follows, up to the next jump, into a block of Ops, and go() goes from block to block. Time is counted in cycles: a block adds what its
// instructions take when it ends, so an interrupt waits for the end of a block, a few dozen instructions at most.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

#include "core.h"

// ---- State ---------------------------------------------------------------------------------

typedef struct {
  u32 x[33];  // the registers; the last one takes what is written to x0. First in here, see R
  u32 pc;
  u32 irq;    // the interrupt that is due, or 0
  u32 user;   // 1 in user mode
  u32 mstatus, mtvec, mepc, mcause, mtval, mscratch;
  u32 counting, count_from; // Espressif's cycle counter: is it on, and what to take from the time to get its value
  u32 levels, edges;        // interrupt lines, and those that react to an edge and have seen one
  u32 enable, type, threshold, priority[32];
  u32 reserved, held;       // lr.w: the address, and what was there
} Core;

static Core cores[CORES];
static u32 others[CORES][4096]; // control registers that only have to keep their value

#define MIE 8u
#define MPIE 0x80u
#define MPP 0x1800u

enum { BAD_FETCH = 1, ILLEGAL = 2, BREAKPOINT = 3, BAD_LOAD = 5, BAD_STORE = 7, ECALL_USER = 8, ECALL = 11 };

// ---- Interrupts ----------------------------------------------------------------------------

// The controller has the same registers in the C3, C2, C6 and H2, only at another address. The page tells it with controller_at().
enum { ENABLE = 0, TYPE = 4, CLEAR = 8, PENDING = 0xc, PRIORITY = 0x10, THRESHOLD = 0x90, CONTROLLER_SIZE = 0x98 };
static u32 controller;
EXPORT void controller_at(u32 address) { controller = address; }

static u32 due(const Core *c) { return ((c->levels & ~c->type) | c->edges) & c->enable; }

static void pick(u32 n) {
  Core *c = &cores[n];
  u32 best = 0, highest = 0;
  for (u32 rest = due(c) & ~1u; rest; rest &= rest - 1) {
    u32 i = __builtin_ctz(rest), priority = c->priority[i];
    if (priority >= c->threshold && priority > highest) best = i, highest = priority;
  }
  c->irq = best;
  if (!best) return;
  wake(n);
  if (n == clock.core) cut(); // so that the block in progress is the last one
}

EXPORT void lines(u32 n, u32 levels) {
  Core *c = &cores[n];
  c->edges |= levels & ~c->levels & c->type;
  c->levels = levels;
  pick(n);
}

static u32 controller_read(const Core *c, u32 at) {
  switch (at) {
    case ENABLE: return c->enable;
    case TYPE: return c->type;
    case CLEAR: return 0;
    case PENDING: return due(c);
    case THRESHOLD: return c->threshold;
  }
  return at < THRESHOLD ? c->priority[(at - PRIORITY) >> 2] : 0;
}

static void controller_write(u32 n, u32 at, u32 value) {
  Core *c = &cores[n];
  if (at == ENABLE) c->enable = value;
  else if (at == TYPE) c->type = value, c->edges &= value;
  else if (at == CLEAR) c->edges &= ~value;
  else if (at == THRESHOLD) c->threshold = value & 15;
  else if (at >= PRIORITY && at < THRESHOLD) c->priority[(at - PRIORITY) >> 2] = value & 15;
  pick(n);
}

static u32 nap(u32 n) {
  (void)n;
  return NEVER; // the timers of these chips are units outside of the core
}

static void enter(Core *c, u32 cause, u32 value, u32 pc) {
  c->mepc = pc;
  c->mcause = cause;
  c->mtval = value;
  c->mstatus = (c->mstatus & ~(MIE | MPIE | MPP)) | (c->mstatus & MIE ? MPIE : 0) | (c->user ? 0 : MPP);
  c->user = 0;
  c->reserved = 1;
  c->pc = (c->mtvec & ~0xffu) + (cause >> 31 ? 4 * (cause & 31) : 0);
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
  BEQ, BNE, BLT, BGE, BLTU, BGEU, JUMP, CALL, JALR, CONTROL, WFI, MRET, TRAP,
};

#define MAX_OPS 0x100000
#define MAX_BLOCKS 0x10000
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
#define S_TYPE(imm, rs2, rs1) (BITS(imm, 5, 7) << 25 | (rs2) << 20 | (rs1) << 15 | 2 << 12 | BITS(imm, 0, 5) << 7 | 0x23)
#define B_TYPE(imm, rs1, f3) (BITS(imm, 12, 1) << 31 | BITS(imm, 5, 6) << 25 | (rs1) << 15 | (f3) << 12 | BITS(imm, 1, 4) << 8 | BITS(imm, 11, 1) << 7 | 0x63)
#define J_TYPE(imm, rd) (BITS(imm, 20, 1) << 31 | BITS(imm, 1, 10) << 21 | BITS(imm, 11, 1) << 20 | BITS(imm, 12, 8) << 12 | (rd) << 7 | 0x6f)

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
    case 2: return I_TYPE(word, d, 2, s, 0x03);
    case 6: return S_TYPE(word, s, d);
    case 8: return I_TYPE(imm, rd, 0, rd, 0x13);
    case 9: return J_TYPE(jump, 1);
    case 10: return I_TYPE(imm, 0, 0, rd, 0x13);
    case 11:
      if (rd != 2) return imm ? (u32)imm << 12 | rd << 7 | 0x37 : 0;
      return I_TYPE(SIGNED((c >> 3 & 0x200) | (c >> 2 & 0x10) | (c << 1 & 0x40) | (c << 4 & 0x180) | (c << 3 & 0x20), 10), 2, 0, 2, 0x13);
    case 12:
      if (BITS(c, 10, 2) == 2) return I_TYPE(imm, d, 7, d, 0x13);
      if (BITS(c, 12, 1)) return 0;
      if (BITS(c, 10, 2) < 2) return I_TYPE(rs2 | (c & 0x400), d, 5, d, 0x13);
      return BITS(c, 5, 2) ? R_TYPE(0, s, d, (0x7640 >> BITS(c, 5, 2) * 4 & 7), d) : R_TYPE(0x20, s, d, 0, d);
    case 13: return J_TYPE(jump, 0);
    case 14: return B_TYPE(branch, d, 0);
    case 15: return B_TYPE(branch, d, 1);
    case 16: return BITS(c, 12, 1) ? 0 : I_TYPE(rs2, rd, 1, rd, 0x13);
    case 18: return rd ? I_TYPE((c >> 7 & 0x20) | (c >> 2 & 0x1c) | (c << 4 & 0xc0), 2, 2, rd, 0x03) : 0;
    case 20:
      if (rs2) return R_TYPE(0, rs2, BITS(c, 12, 1) ? rd : 0, 0, rd);
      if (!rd) return BITS(c, 12, 1) ? 0x00100073 : 0;
      return I_TYPE(0, rd, 0, BITS(c, 12, 1), 0x67);
    case 22: return S_TYPE((c >> 7 & 0x3c) | (c >> 1 & 0xc0), rs2, 2);
  }
  return 0;
}

#define JUMP_CYCLES 1 // what a jump that is taken costs above the usual cycle
#define DIVIDE_CYCLES 16

static COLD Op *translate(Core *c, u32 pc) {
  if (stale || used_blocks == MAX_BLOCKS || used_ops + LONGEST + 4 > MAX_OPS) forget_blocks();
  Op *first = ops + used_ops, *o = first;
  u32 at = pc, cycles = 0, size = 0;
  Link *way = 0;
  for (u32 n = 0;; n++, at += size) {
    const u16 *p = code_at(at), *more = p;
    u32 w = p ? *p : 0;
    size = 2;
    if (p && (w & 3) == 3) {
      more = code_at(at + 2);
      if (more) w |= (u32)*more << 16;
      size = 4;
    }
    if (!more && !n) {
      enter(c, BAD_FETCH, pc, pc);
      return 0;
    }
    if (!more || n == LONGEST || cycles > LONGEST_CYCLES) { // goes on in the next block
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
      case 0x2f:
        if (f3 != 2) break;
        *o++ = (Op){LI, 32 * 4, 0, 0, w >> 27 | rs2 << 8}; // what AMO needs besides its registers
        *o++ = (Op){AMO, to, rs1, (at - pc) >> 1, ACCESS(0)};
        continue;
      case 0x0f:
        continue; // fence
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
        *o++ = (Op){rd ? CALL : JUMP, to, 0, cycles + JUMP_CYCLES, at + size};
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
          if (w >> 30 == 3 && (rs1 || (f3 & 3) == 1)) break; // that one can only be read. abort() ends this way
          *o++ = (Op){CONTROL, to, rs1, cycles, (i32)(f3 << 12 | w >> 20)};
          *(way = (Link *)o++) = (Link){0, at + size};
        } else if (w == 0x10500073 || w == 0x30200073) {
          *o++ = (Op){w == 0x10500073 ? WFI : MRET, 0, 0, cycles, 0};
          *(way = (Link *)o++) = (Link){0, at + size};
        } else if (w == 0x00000073 || w == 0x00100073) {
          *o++ = (Op){TRAP, w == 0x73 ? ECALL : BREAKPOINT, 0, cycles, w == 0x73 ? 0 : (i32)at};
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

static Op *find(Core *c, u32 pc) {
  if (!stale)
    for (u32 i = heads[HASH(pc)]; i; i = blocks[i - 1].next)
      if (blocks[i - 1].pc == pc) return blocks[i - 1].ops;
  return translate(c, pc);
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

// ---- Memory --------------------------------------------------------------------------------

static COLD u32 load_other(u32 n, u32 at, u32 size) {
  if (at - controller >= CONTROLLER_SIZE) return load_slowly(at, size);
  clock.left -= LOAD_WAITS;
  return controller_read(&cores[n], at - controller);
}

static COLD void store_other(u32 n, u32 at, u32 value, u32 size) {
  if (at - controller >= CONTROLLER_SIZE) return store_slowly(at, value, size);
  clock.left -= STORE_WAITS;
  controller_write(n, at - controller, value);
}

// lr.w, sc.w and the instructions that change a word in memory in one go. Returns what goes into rd.
static COLD u32 atomic(u32 n, u32 at, u32 kind, u32 value) {
  Core *c = &cores[n];
  u32 was = load_other(n, at, 4);
  if (clock.fault) return 0;
  if (kind == 2) {
    c->reserved = at;
    c->held = was;
    return was;
  }
  if (kind == 3) {
    u32 lost = c->reserved != at || c->held != was;
    c->reserved = 1;
    if (!lost) store_other(n, at, value, 4);
    return lost;
  }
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

#define CSR(which) (0xffff0000u + (which) * 4) // those that reach pins are for the page, which finds them at these addresses

static u32 csr_read(u32 n, u32 which) {
  const Core *c = &cores[n];
  switch (which) {
    case 0x300: return c->mstatus;
    case 0x305: return c->mtvec | 1;
    case 0x340: return c->mscratch;
    case 0x341: return c->mepc;
    case 0x342: return c->mcause;
    case 0x343: return c->mtval;
    case 0x7e1: case 0x801: return c->counting;
    case 0x7e2: case 0x802: return c->counting ? cycles_now() - c->count_from : c->count_from;
    case 0x803: case 0x804: case 0x805: return page_load(CSR(which), 4);
    case 0xb00: case 0xc00: return cycles_now();
    case 0xf14: return n;
  }
  return others[n][which];
}

static void csr_write(u32 n, u32 which, u32 value) {
  Core *c = &cores[n];
  switch (which) {
    case 0x300: c->mstatus = value & (MIE | MPIE | MPP | 0x20001f); return;
    case 0x305: c->mtvec = value; return;
    case 0x340: c->mscratch = value; return;
    case 0x341: c->mepc = value & ~1u; return;
    case 0x342: c->mcause = value; return;
    case 0x343: c->mtval = value; return;
    case 0x7e1: case 0x801: {
      u32 count = csr_read(n, 0x7e2);
      c->counting = value & 1;
      c->count_from = c->counting ? cycles_now() - count : count;
      return;
    }
    case 0x7e2: case 0x802: c->count_from = c->counting ? cycles_now() - value : value; return;
    case 0x803: case 0x804: case 0x805: page_store(CSR(which), value, 4); return;
  }
  others[n][which] = value;
}

// ---- Running -------------------------------------------------------------------------------

INLINE void go_on(const u32 n) {
  Core *const c = &cores[n];
  Link *from = 0; // the way here, to go straight on the next time
  i32 left;
  Op *o;

again:
  if (c->irq && c->mstatus & MIE) enter(c, 0x80000000u | c->irq, 0, c->pc), from = 0;
  if (stale) from = 0;
  {
    u32 before = used_blocks;
    o = find(c, c->pc);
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
    if (likely(to)) {                                 \
      to += at;                                       \
      if (unlikely(code[to >> CHUNK])) {              \
        clock.left = left;                            \
        outdated();                                   \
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
        u32 before = IMM & 0xffff, what = o[-1].imm;
        clock.left = left - before;
        c->pc = pc_of(o);
        u32 value = atomic(n, A, what & 31, R(what >> 8));
        left = clock.left + before;
        if (unlikely(clock.fault)) goto failed;
        SET(value);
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
        u32 which = IMM & 0xfff, how = IMM >> 12, value = how & 4 ? o->a / 4u : A;
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc;
        u32 was = (how & 3) == 1 && o->rd == 32 * 4 ? 0 : csr_read(n, which);
        if ((how & 3) == 1) csr_write(n, which, value);
        else if (o->a) csr_write(n, which, (how & 3) == 2 ? was | value : was & ~value);
        R(o->rd) = was;
        left = clock.left;
        if (c->irq && c->mstatus & MIE) goto again;
        FOLLOW(o + 1)
      }
      case WFI:
        left -= o->b;
        c->pc = ((Link *)(o + 1))->pc;
        clock.left = left;
        if (c->irq) goto again;
        turns[n].asleep = 1;
        goto out;
      case MRET:
        left -= o->b;
        clock.left = left;
        c->user = !(c->mstatus & MPP);
        c->mstatus = (c->mstatus & ~(MIE | MPP)) | (c->mstatus & MPIE ? MIE : 0) | MPIE;
        c->pc = c->mepc;
        if (left <= 0) goto out;
        goto again;
      case TRAP:
        left -= o->b;
        clock.left = left;
        enter(c, o->rd == ECALL && c->user ? ECALL_USER : o->rd, IMM, ((Link *)(o + 1))->pc);
        if (left <= 0) goto out;
        goto again;
      default: __builtin_unreachable();
    }

  failed: { // a load or store that nothing answers to
    clock.fault = 0;
    left -= IMM & 0xffff;
    clock.left = left;
    enter(c, o->op >= SB && o->op <= AMO ? BAD_STORE : BAD_LOAD, A + (IMM >> 16), pc_of(o));
    if (left <= 0) goto out;
    goto again;
  }
  }

out:
  clock.left = left;
}

// One copy for each core, so that the compiler knows where the registers are.
static __attribute__((noinline)) void go_first(void) { go_on(0); }
static __attribute__((noinline)) void go_second(void) { go_on(1); }
static void go(u32 n) {
  if (n) go_second();
  else go_first();
}

EXPORT void start(u32 n, u32 pc) {
  Core *c = &cores[n];
  __builtin_memset(c, 0, sizeof *c);
  __builtin_memset(others[n], 0, sizeof others[n]);
  c->mstatus = MPP;
  c->counting = 1;
  c->count_from = clock.cycles;
  c->mtvec = c->pc = pc;
  c->reserved = 1;
  turns[n].on = 1;
  turns[n].ahead = 0;
  wake(n);
  outdated();
}

// Numbers for the debugger: 0 to 31 the registers, 32 the program counter, from 0x1000 on the control registers.
EXPORT u32 get(u32 n, u32 reg) { return reg < 32 ? cores[n].x[reg] : reg == 32 ? cores[n].pc : csr_read(n, reg & 0xfff); }

EXPORT void set(u32 n, u32 reg, u32 value) {
  if (reg == 32) cores[n].pc = value;
  else if (reg > 32) csr_write(n, reg & 0xfff, value);
  else if (reg) cores[n].x[reg] = value;
}
