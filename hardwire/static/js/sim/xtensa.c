// An Xtensa processor: the LX7 of the ESP32-S3 and the ESP32-S2, and the LX6 of the ESP32.
//
// It runs a program the way rv32.c does. The first time that the program gets to an address, translate() turns what follows into a block of
// Ops, and go() goes from block to block. Time is counted in cycles, and a block adds its cycles when it ends.
//
// The processor has 64 registers, and a program sees 16 of them, a0 to a15, through a window. A call moves the window up by 4, 8 or 12, and a
// return moves it back. When it comes upon registers that an earlier function still needs, the processor calls the program's own code to save those
// on the stack. Here that happens as soon as a function begins, and not when it first uses such a register: no program can tell the difference, and
// no other instruction has to check.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

#include "core.h"

typedef float f32;
typedef double f64;

// ---- State ---------------------------------------------------------------------------------

// Special registers, by their numbers.
enum {
  LBEG = 0, LEND = 1, LCOUNT = 2, SAR = 3, BR = 4, SCOMPARE1 = 12, ACCLO = 16, ACCHI = 17, MR = 32, WINDOWBASE = 72, WINDOWSTART = 73, MEMCTL = 97,
  ATOMCTL = 99, EPC = 176, DEPC = 192, EPS = 192, EXCSAVE = 208, CPENABLE = 224, INTERRUPT = 226, INTCLEAR = 227,
  INTENABLE = 228, PS = 230, VECBASE = 231, EXCCAUSE = 232, DEBUGCAUSE = 233, CCOUNT = 234, PRID = 235, EXCVADDR = 238, CCOMPARE = 240,
};

// Parts of PS: the level up to which interrupts wait, "in an exception", "in a program", the window before an exception, how far the last call wants
// to move the window, and whether the window moves at all.
enum { LEVEL = 15, EXCM = 0x10, UM = 0x20, OWB = 8, CALLINC = 16, WOE = 0x40000 };

#define ALL 64 // registers

typedef struct {
  union {
    f32 f[16];
    u32 fw[16];
  };                 // first in here, see F
  u32 ar[ALL + 12];  // the last 12 stand for the first 12 while the window reaches over the end, see move()
  u32 sr[256];       // special registers. Some of them are kept elsewhere: see read_special()
  u32 ur[256];       // user registers
  u32 pc;
  u32 wb;            // where the window is: at register wb * 4
  u32 ws;            // one bit for each place where a window begins that is in use, and the same 16 bits again above them
  u32 callinc;       // PS.CALLINC, as bytes of registers: 0, 16, 32 or 48
  u32 windowed;      // the window may move: PS.WOE without PS.EXCM
  u32 loop_end;      // LEND, or 1 while PS.EXCM keeps loops from working
  u32 levels;        // interrupt lines
  u32 latched;       // interrupts that stay until somebody clears them: by an edge, by software, by a timer
  u32 due;           // those that can come right now
  u32 looked;        // CCOUNT when the timers were last compared with it
  u32 regions[2][8]; // what may be done in each eighth of the addresses. Only kept
} Core;

static Core cores[CORES];

#define SR(which) c->sr[which]

INLINE u8 *window(Core *c) { return (u8 *)&c->ar[c->wb * 4]; }

INLINE void move(Core *c, u32 to) {
  to &= 15;
  if (unlikely(c->wb > 12)) __builtin_memcpy(c->ar, c->ar + ALL, 48);
  if (unlikely(to > 12)) __builtin_memcpy(c->ar + ALL, c->ar, 48);
  c->wb = to;
}

#define PLACE(wb) (0x10001u << (wb)) // a bit of ws

// ---- Interrupts and exceptions -------------------------------------------------------------

// All of these chips have the same 32 interrupts. The level of each is fixed, and so is what raises it.
static const u32 of_level[8] = {0, 0x000637ff, 0x00380000, 0x28c08800, 0x53000000, 0x84010000, 0, 0x00004000};
static const u32 above[16] = {0xffffffff, 0xfff9c800, 0xffc1c800, 0xd7014000, 0x84014000, 0x4000, 0x4000};
static const u32 timers[3] = {1u << 6, 1u << 15, 1u << 16};
#define TIMERS 0x00018040u
#define SOFTWARE 0x20000080u
#define NMI 0x00004000u // can't be switched off
#define BY_EDGE (0x50400400u | NMI)
#define BY_LEVEL (~(TIMERS | SOFTWARE | BY_EDGE))

enum {
  ILLEGAL = 0, SYSCALL = 1, BAD_SIZE = 3, BY_INTERRUPT = 4, ALLOCA = 5, BY_ZERO = 6, NO_FETCH = 20, NO_LOAD = 28, NO_STORE = 29, NO_COPROCESSOR = 32,
};

INLINE u32 pending(const Core *c) { return (c->levels & BY_LEVEL) | c->latched; }

// Something about interrupts has changed: which ones can come now?
static void weigh(u32 n) {
  Core *c = &cores[n];
  u32 ps = SR(PS), level = ps & LEVEL;
  if (ps & EXCM && level < 3) level = 3;
  c->due = pending(c) & (SR(INTENABLE) | NMI) & above[level];
  if (!c->due) return;
  if (turns[n].asleep) wake(n);
}

// PS or LEND has changed.
static void settle(u32 n) {
  Core *c = &cores[n];
  c->windowed = (SR(PS) & (WOE | EXCM)) == WOE;
  c->loop_end = SR(PS) & EXCM ? 1 : SR(LEND);
  weigh(n);
}

EXPORT void lines(u32 n, u32 levels) {
  Core *c = &cores[n];
  c->latched |= levels & ~c->levels & BY_EDGE;
  c->levels = levels;
  weigh(n);
  if (c->due && n == clock.core) cut(); // so that the block in progress is the last one
}

INLINE u32 whole_ps(const Core *c) { return SR(PS) | c->callinc << (CALLINC - 4); }

static void set_ps(u32 n, u32 value) {
  Core *c = &cores[n];
  SR(PS) = value & 0x40f3f;
  c->callinc = (value >> CALLINC & 3) * 16;
  settle(n);
}

// An exception, or an interrupt of level 1.
static COLD void except(u32 n, u32 cause, u32 pc) {
  Core *c = &cores[n];
  u32 is_double = SR(PS) & EXCM;
  SR(is_double ? DEPC : EPC + 1) = pc;
  c->pc = SR(VECBASE) + (is_double ? 0x3c0 : SR(PS) & UM ? 0x340 : 0x300);
  SR(EXCCAUSE) = cause;
  SR(PS) |= EXCM;
  settle(n);
}

static COLD void to_level(u32 n, u32 level, u32 pc) {
  Core *c = &cores[n];
  SR(EPC + level) = pc;
  SR(EPS + level) = whole_ps(c);
  SR(PS) = (SR(PS) & ~LEVEL) | level | EXCM;
  c->pc = SR(VECBASE) + 0x100 + level * 0x40;
  settle(n);
}

// The highest interrupt that is due.
static COLD void interrupt(u32 n) {
  Core *c = &cores[n];
  u32 level = 7;
  while (!(c->due & of_level[level])) level--;
  if (level == 7) c->latched &= ~NMI;
  if (level == 1) except(n, BY_INTERRUPT, c->pc);
  else to_level(n, level, c->pc);
}

// The window is moved to the registers in question, for code of the program that saves them on the stack or brings them back.
static COLD void window_exception(u32 n, u32 to, u32 offset) {
  Core *c = &cores[n];
  SR(EPC + 1) = c->pc;
  SR(PS) = (SR(PS) & ~(15u << OWB)) | c->wb << OWB | EXCM;
  move(c, to);
  c->pc = SR(VECBASE) + offset;
  settle(n);
}

// Are registers that the window shows still in use by an earlier function?
INLINE u32 is_crowded(const Core *c) { return c->windowed && c->ws >> (c->wb + 1) & 7; }

static COLD void overflow(u32 n) {
  Core *c = &cores[n];
  u32 at = c->wb + 1 + __builtin_ctz(c->ws >> (c->wb + 1));
  u32 size = __builtin_ctz(c->ws >> ((at & 15) + 1)); // how many registers that function has: 4 for 0, 8 for 1, 12 for more
  window_exception(n, at, (size > 2 ? 2 : size) * 0x80);
}

// ---- Timers --------------------------------------------------------------------------------

// CCOUNT counts cycles, and three timers wait for it to reach a value. SR(CCOUNT) holds what to add to the time to get it.
static u32 count_now(u32 n, u32 cycles) { return cycles + cores[n].sr[CCOUNT]; }

// Rings the timers whose moment has come. Returns the cycles until the next one that may interrupt.
static u32 look(u32 n, u32 cycles) {
  Core *c = &cores[n];
  u32 now = count_now(n, cycles), passed = now - c->looked, next = NEVER, rang = 0;
  if ((i32)passed < 0) passed = 0;
  for (u32 i = 0; i < 3; i++) {
    if (SR(CCOMPARE + i) - c->looked - 1 < passed) rang |= timers[i];
    else if (SR(INTENABLE) & timers[i] & ~c->latched) {
      u32 away = SR(CCOMPARE + i) - now - 1;
      if (away < next) next = away;
    }
  }
  if (passed) c->looked = now;
  if (rang & ~c->latched) c->latched |= rang, weigh(n);
  return next == NEVER ? NEVER : next + 1;
}

// The stretch may not go on beyond the next timer.
static void until_timer(u32 n) {
  u32 away = look(n, cycles_now());
  if (clock.left > 0 && away < (u32)clock.left) clock.budget -= clock.left - (i32)away, clock.left = (i32)away;
}

static u32 nap(u32 n) {
  u32 away = look(n, clock.cycles);
  return cores[n].due ? 0 : away;
}

// ---- Special registers ---------------------------------------------------------------------

static u32 read_special(u32 n, u32 which) {
  Core *c = &cores[n];
  switch (which) {
    case PS: return whole_ps(c);
    case WINDOWBASE: return c->wb;
    case WINDOWSTART: return c->ws & 0xffff;
    case CCOUNT: return count_now(n, cycles_now());
    case INTERRUPT:
      look(n, cycles_now());
      return pending(c);
    case INTCLEAR: return 0;
  }
  return SR(which);
}

static void add_end(u32 end, u32 begin);

static void write_special(u32 n, u32 which, u32 value) {
  Core *c = &cores[n];
  switch (which) {
    case PS: set_ps(n, value); return;
    case WINDOWBASE: move(c, value); return;
    case WINDOWSTART: c->ws = (value & 0xffff) * 0x10001; return;
    case LEND:
      SR(LEND) = value;
      add_end(value, SR(LBEG));
      settle(n);
      return;
    case CCOUNT:
      SR(CCOUNT) = value - cycles_now();
      c->looked = value;
      until_timer(n);
      return;
    case CCOMPARE: case CCOMPARE + 1: case CCOMPARE + 2:
      look(n, cycles_now());
      SR(which) = value;
      c->latched &= ~timers[which - CCOMPARE];
      weigh(n);
      until_timer(n);
      return;
    case INTENABLE:
      SR(INTENABLE) = value;
      weigh(n);
      until_timer(n);
      return;
    case INTERRUPT: c->latched |= value & (SOFTWARE | (BY_EDGE & ~NMI)); weigh(n); return;
    case INTCLEAR: c->latched &= ~(value & (SOFTWARE | BY_EDGE)); weigh(n); return;
    case PRID: case DEBUGCAUSE: return;
  }
  SR(which) = value;
}

// Reading or writing these does nothing else, so a program gets at them directly. mask: the bits that they have.
static u32 is_plain(u32 which, u32 *mask) {
  *mask = which == SAR ? 63 : which == BR ? 0xffff : which == VECBASE ? ~0x3ffu : ~0u;
  switch (which) {
    case PS: case WINDOWBASE: case WINDOWSTART: case LEND: case CCOUNT: case CCOMPARE: case CCOMPARE + 1: case CCOMPARE + 2: case INTENABLE: case INTERRUPT:
    case INTCLEAR: case PRID: case DEBUGCAUSE: case CPENABLE: case ACCHI: return 0;
  }
  return 1;
}

// ---- Blocks --------------------------------------------------------------------------------

// One step of a block. The last one is followed by a Link for each way on. rd, a and b are registers, as their distance from the first in bytes.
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

// What an Op does is in go(). Those of the second list end a block.
#define STEPS(X) \
  X(LI) X(MOV) X(ADDI) X(ANDI) X(SLLI) X(SRLI) X(SRAI) X(EXTUI) X(ADD) X(SUB) X(AND) X(OR) X(XOR) X(ADDX) X(SUBX) X(NEG) X(ABS) X(SEXT) \
  X(NSAU) X(SALT) X(SALTU) X(MIN) X(MAX) X(MINU) X(MAXU) X(MULL) X(MULUH) X(MULSH) X(MUL16U) X(MUL16S) X(QUOU) X(QUOS) X(REMU) X(REMS) \
  X(MOVEQZ) X(MOVNEZ) X(MOVLTZ) X(MOVGEZ) X(MOVF) X(MOVT) X(SSR) X(SSL) X(SSA8L) X(SSAI) X(SLL) X(SRL) X(SRA) X(SRC) X(SLL_BY) X(SRL_BY) \
  X(SRA_BY) X(SRC_BY) X(L8UI) X(L16UI) X(L16SI) X(L32I) X(S8I) X(S16I) X(S32I) X(S32C1I) X(LSI) X(SSI) X(ADDS) X(SUBS) X(MULS) X(MADDS) \
  X(MSUBS) X(MOVS) X(GET) X(PUT) X(RSR) X(RSR_CCOUNT) X(RSIL) X(SET_LOOP) X(COPROCESSOR) X(MORE) X(ENTRY) X(MOVSP)
#define LAST_STEPS(X) \
  X(BEQZ) X(BNEZ) X(BLTZ) X(BGEZ) X(BEQI) X(BNEI) X(BLTI) X(BGEI) X(BLTUI) X(BGEUI) X(BEQ) X(BNE) X(BLT) X(BGE) X(BLTU) X(BGEU) X(BNONE) \
  X(BANY) X(BALL) X(BNALL) X(BBC) X(BBS) X(BNONEI) X(BANYI) X(BF) X(BT) X(LOOPNEZ) X(LOOPGTZ) X(LOOPEND) X(JUMP) X(CALL0) X(CALLN) \
  X(CALLX0) X(CALLXN) X(JX) X(RETW) X(WSR) X(XSR) X(ROTW) X(WAITI) X(RETURN) X(BREAK) X(RAISE) X(NATIVE) X(GO_ON)
#define NAME(name) name,
#define TEXT(name) #name " "
enum { STEPS(NAME) LAST_STEPS(NAME) };

#define MAX_OPS 0x100000
#define MAX_BLOCKS 0x10000
#define LONGEST 64         // instructions in a block
#define LONGEST_CYCLES 200 // the sum has to fit into a byte
#define HASH(pc) (((pc) ^ (pc) >> 16) & 0xffff)
#define FAST(pc) (((pc) ^ (pc) >> 12) & 0xfff)

static Op ops[MAX_OPS];
static u32 where[MAX_OPS]; // the instruction that each of them comes from
static Block blocks[MAX_BLOCKS];
static u32 heads[0x10000];
static struct { u32 pc; Op *to; } fast[0x1000]; // where returns and calls through pointers went lately
static u32 used_ops, used_blocks;
static u32 stale;     // code has changed, so all blocks have to go
static u32 forgotten; // how often they went

// Loops without a jump at their end. A block has to end where one does, so this knows all the ends that a program has used.
static struct { u32 end, begin; } ends[0x1000];
static u32 used_ends;
static u8 passed[0x20000]; // one bit per address, more or less: a block goes on from one instruction to the next here
#define ARRIVED 0x80000000u // in a pc: the end of a loop, reached from the instruction before it

static COLD void forget_blocks(void) {
  used_ops = used_blocks = stale = 0;
  forgotten++;
  __builtin_memset(heads, 0, sizeof heads);
  __builtin_memset(fast, 0, sizeof fast);
  __builtin_memset(code, 0, sizeof code);
  __builtin_memset(passed, 0, sizeof passed);
}

static void outdated(void) {
  stale = 1;
  cut();
}

static u32 end_at(u32 pc) {
  u32 i = FAST(pc);
  while (ends[i].end && ends[i].end != pc) i = (i + 1) & 0xfff;
  return i;
}

static void add_end(u32 end, u32 begin) {
  if (!end || ends[end_at(end)].end) return;
  if (used_ends > 0xc00) {
    __builtin_memset(ends, 0, sizeof ends);
    used_ends = 0;
    outdated();
  }
  u32 i = end_at(end);
  ends[i].end = end;
  ends[i].begin = begin;
  used_ends++;
  if (passed[(end >> 3) & 0x1ffff] >> (end & 7) & 1) outdated();
}

// Goes on after the last instruction of a loop.
static void arrive(Core *c) {
  c->pc &= ~ARRIVED;
  if (c->pc == c->loop_end && SR(LCOUNT)) SR(LCOUNT)--, c->pc = SR(LBEG);
}

// ---- The window, done at once --------------------------------------------------------------

// The code that saves registers on the stack and brings them back is the same in every program, to the last byte: it is from the manual of the
// processor. Where that is so, all that it does happens here in one go.

// Is it there? E: s32e or l32e, with a register, the one with the address, and an offset.
static COLD u32 is_from_manual(u32 base) {
#define E(op, value, address, offset) ((op) | (16 + (offset) / 4) << 12 | (address) << 8 | (value) << 4)
  enum { SAVE = 0x490000, LOAD = 0x090000 };
  for (i32 size = 4; size <= 12; size += 4)
    for (u32 back = 0; back < 2; back++) {
      u32 want[16], count = 0, op = back ? LOAD : SAVE, above = back ? (u32)size - 1 : 0;
      for (i32 i = 0; i < size; i++) {
        if (size > 4 && i == (back ? 3 : 1)) want[count++] = E(LOAD, above, 1, -12);
        want[count++] = i < 4 ? E(op, i, size + 1, i * 4 - 16) : E(op, i, above, (i - size) * 4 - 16);
      }
      want[count++] = back ? 0x3500 : 0x3400; // rfwu, rfwo
      for (u32 i = 0; i < count * 3; i++) {
        const u8 *p = code_at(base + (size / 4 - 1) * 0x80 + back * 0x40 + i);
        if (!p || *p != (u8)(want[i / 3] >> i % 3 * 8)) return 0;
        took(p);
      }
    }
  return 1;
}

static u32 is_usual(const Core *c) {
  static u32 base = 1, since, answer;
  if (base != SR(VECBASE) || since != forgotten) base = SR(VECBASE), since = forgotten, answer = is_from_manual(base);
  return answer && !stale;
}

// `count` registers on the stack, if that is ordinary memory.
static u32 *on_stack(u32 at, u32 count) {
  u32 to = writes[at >> PAGE], last = at + count * 4 - 1;
  return !to || at & 3 || writes[last >> PAGE] != to || code[(at + to) >> CHUNK] || code[(last + to) >> CHUNK] ? 0 : (u32 *)(at + to);
}

// The registers of the function whose window begins at `at`: a0 to a3 are on the stack of the one that it has called, the others on that of its caller.
static u32 swap(Core *c, u32 at, u32 size, u32 is_back) {
#define AT(i) c->ar[(at * 4 + (i)) & 63]
  u32 *first = on_stack(AT(size + 1) - 16, 4), *others = 0;
  if (!first) return 0;
  if (size > 4) {
    const u32 *above = on_stack((is_back ? first[1] : AT(1)) - 12, 1);
    if (!above || !(others = on_stack(*above - size * 4, size - 4))) return 0;
  }
  for (u32 i = 0; i < size; i++) {
    u32 *place = i < 4 ? &first[i] : &others[i - 4];
    if (is_back) AT(i) = *place;
    else *place = AT(i);
  }
  clock.left -= (i32)size + 6;
  return 1;
}

// Saves what is still in use in the window. 0 if the program has to do that itself.
static COLD u32 make_room(Core *c) {
  if (!is_usual(c)) return 0;
  if (c->wb > 12) __builtin_memcpy(c->ar, c->ar + ALL, 48);
  while (is_crowded(c)) {
    u32 at = c->wb + 1 + __builtin_ctz(c->ws >> (c->wb + 1)), next = __builtin_ctz(c->ws >> ((at & 15) + 1));
    if (!swap(c, at, next > 1 ? 12 : next * 4 + 4, 0)) return 0;
    c->ws &= ~PLACE(at & 15);
  }
  return 1;
}

// Brings the registers of the caller back. by: how far its window is away.
static COLD u32 bring_back(Core *c, u32 by) {
  if (!is_usual(c)) return 0;
  if (c->wb > 12) __builtin_memcpy(c->ar, c->ar + ALL, 48);
  if (!swap(c, c->wb - by, by * 4, 1)) return 0;
  c->ws |= PLACE((c->wb - by) & 15);
  return 1;
}

// ---- From instructions to Ops --------------------------------------------------------------

#define BITS(w, low, count) ((w) >> (low) & ((1u << (count)) - 1))
#define SIGNED(value, count) ((i32)((u32)(value) << (32 - (count))) >> (32 - (count)))

// What the instructions do that are too rare for an Op of their own. more() has them.
#define RARE(X) \
  X(NSA) X(CLAMPS) X(WSR_ACCHI) X(SSA8B) X(SUB_ANDB) X(SUB_ANDBC) X(SUB_ORB) X(SUB_ORBC) X(SUB_XORB) X(ANY4) X(ALL4) X(ANY8) X(ALL8) \
  X(RER) X(WER) X(TLB_READ) X(TLB_WRITE) X(ROUND_S) X(TRUNC_S) X(FLOOR_S) X(CEIL_S) X(UTRUNC_S) X(FLOAT_S) X(UFLOAT_S) X(ABS_S) X(NEG_S) \
  X(CONST_S) X(MADDN_S) X(RECIP0_S) X(RSQRT0_S) X(SQRT0_S) X(NEXP01_S) X(MKSADJ_S) X(MKDADJ_S) X(COMPARE_S) X(MOVEQZ_S) X(MOVNEZ_S) \
  X(MOVLTZ_S) X(MOVGEZ_S) X(MOVF_S) X(MOVT_S) X(MAC)
enum { RARE(NAME) };

#define JUMP_CYCLES 2 // what a jump that is taken costs above the usual cycle
#define DIVIDE_CYCLES 8

static const i16 constants[16] = {-1, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 32, 64, 128, 256}; // for branches

// Takes the instruction at `at` apart: its bytes, and how many they are. 0 if nothing can be run there.
static u32 fetch(u32 at, u32 *word) {
  const u8 *p = code_at(at);
  if (!p) return 0;
  u32 size = (*p & 15) < 8 ? 3 : (*p & 15) < 14 ? 2 : 4, w = 0;
  for (u32 i = 0; i < size; i++) {
    p = code_at(at + i);
    if (!p) return 0;
    took(p);
    w |= (u32)*p << (i * 8);
  }
  *word = w;
  return size;
}

static COLD Op *translate(u32 pc) {
  if (stale || used_blocks == MAX_BLOCKS || used_ops + 2 * LONGEST + 8 > MAX_OPS) forget_blocks();
  Op *const first = ops + used_ops, *o = first;
  u32 at = pc, cycles = 0, size = 0;
  u32 known = 0, value[16]; // registers that hold a constant, one bit each
  u32 checked = 0;          // coprocessors that are known to be on
  Link *way = 0;
  Op before;

#define EMIT(...) (where[o - ops] = at, *o++ = (Op){__VA_ARGS__})
#define LINK(target) (*(way = (Link *)o++) = (Link){0, target})
#define REG(x) ((x) * 4)
#define TO(x) (known &= ~(1u << (x)), (x) * 4)
#define KNOWS(x) (known >> (x) & 1)
#define FOLLOWS(op_) (o > first && o[-1].op == (op_) && (before = *--o, 1)) // one Op for two instructions that belong together
#define CONSTANT(x, number) (known |= 1u << (x), value[x] = (number), EMIT(LI, REG(x), 0, 0, (i32)value[x]))
#define ACCESS(offset) (i32)((u32)(offset) << 16 | cycles) // a load or store also says after how many cycles it comes
#define AFTER(address) (ends[end_at(address)].end ? (address) | ARRIVED : (address)) // the way on behind an instruction that ends a block
#define TWO_WAYS(op_, a_, b_, imm_, target) (EMIT(op_, cycles, a_, b_, (i32)(imm_)), LINK(target), LINK(AFTER(at + size)))
#define OFFSET_OF(field) (i32)(u32)&((Core *)0)->field

  for (u32 count = 0;; count++) {
    u32 w = 0;
    size = fetch(at, &w);
    if (!size && !count) return 0;
    if (!size || count == LONGEST || cycles > LONGEST_CYCLES) { // goes on in the next block
      EMIT(JUMP, cycles, 0, 0, 0);
      LINK(at);
      break;
    }
    u32 op0 = w & 15, t = BITS(w, 4, 4), s = BITS(w, 8, 4), r = BITS(w, 12, 4), op1 = BITS(w, 16, 4), op2 = BITS(w, 20, 4), imm8 = BITS(w, 16, 8);
    u32 is_done = 1; // else nobody knows this instruction
    cycles++;

    switch (op0) {
      case 0:
        switch (op1) {
          case 0:
            switch (op2) {
              case 0:
                switch (r) {
                  case 0: { // RET, RETW, JX, CALLX
                    u32 kind = t >> 2, by = t & 3;
                    if (kind == 2 && by < 3) {
                      if (by == 1) EMIT(RETW, cycles + JUMP_CYCLES, 0, 0, (i32)at);
                      else if (by && KNOWS(s)) EMIT(JUMP, cycles + JUMP_CYCLES, 0, 0, 0);
                      else EMIT(JX, cycles + JUMP_CYCLES, by ? REG(s) : 0, 0, 0);
                      LINK(by == 2 && KNOWS(s) ? value[s] : at + size);
                    } else if (kind == 3) {
                      u32 back = by << 30 | ((at + size) & 0x3fffffff);
                      if (!by) back = at + size;
                      if (KNOWS(s)) {
                        EMIT(by ? CALLN : CALL0, cycles + JUMP_CYCLES, by * 16, 0, (i32)back);
                        LINK(value[s]);
                      } else {
                        EMIT(by ? CALLXN : CALLX0, cycles + JUMP_CYCLES, REG(s), by * 16, (i32)back);
                        LINK(at + size);
                      }
                    } else is_done = 0;
                    break;
                  }
                  case 1: EMIT(MOVSP, TO(t), REG(s), cycles, 0); break;
                  case 2: break; // ISYNC, RSYNC, ESYNC, DSYNC, EXCW, MEMW, EXTW, NOP: everything is done in order here
                  case 3: // back from an exception
                    if (t == 0 && (s < 3 || s == 4 || s == 5)) EMIT(RETURN, cycles + JUMP_CYCLES, s, 0, 0), LINK(at);
                    else if (t == 1) EMIT(RETURN, cycles + JUMP_CYCLES, 8, s, 0), LINK(at);
                    else is_done = 0;
                    break;
                  case 4: EMIT(BREAK, cycles, 8, 0, 0), LINK(AFTER(at + size)); break;
                  case 5:
                    if (s == 0) EMIT(RAISE, cycles, SYSCALL, 0, 0), LINK(at); // s = 1 is for simulators, and does nothing
                    break;
                  case 6: EMIT(RSIL, TO(t), s, cycles, (i32)(at + size)); break;
                  case 7: EMIT(WAITI, cycles, s, 0, 0), LINK(AFTER(at + size)); break;
                  case 8: case 9: case 10: case 11: EMIT(MORE, t, s, 0, ANY4 + (i32)r - 8); break;
                  default: is_done = 0;
                }
                break;
              case 1: EMIT(AND, TO(r), REG(s), REG(t), 0); break;
              case 2:
                if (s == t) EMIT(MOV, TO(r), REG(s), 0, 0);
                else EMIT(OR, TO(r), REG(s), REG(t), 0);
                break;
              case 3: EMIT(XOR, TO(r), REG(s), REG(t), 0); break;
              case 4:
                switch (r) {
                  case 0: EMIT(SSR, 0, REG(s), 0, 0); break;
                  case 1: EMIT(SSL, 0, REG(s), 0, 0); break;
                  case 2: EMIT(SSA8L, 0, REG(s), 0, 0); break;
                  case 3: EMIT(MORE, 0, REG(s), 0, SSA8B); break;
                  case 4: EMIT(SSAI, 0, 0, 0, (i32)(s | (t & 1) << 4)); break;
                  case 6: EMIT(MORE, TO(t), REG(s), 0, RER); break;
                  case 7: EMIT(MORE, REG(t), REG(s), 0, WER); break;
                  case 8: EMIT(ROTW, cycles, 0, 0, SIGNED(t, 4)), LINK(AFTER(at + size)); break;
                  case 14: EMIT(MORE, TO(t), REG(s), 0, NSA); break;
                  case 15: EMIT(NSAU, TO(t), REG(s), 0, 0); break;
                  default: is_done = 0;
                }
                break;
              case 5:
                if ((r & 7) == 6) EMIT(MORE, REG(t), REG(s), r >> 3, TLB_WRITE);
                else if ((r & 7) != 4) EMIT(MORE, TO(t), REG(s), r >> 3, TLB_READ | ((r & 7) == 7) << 8);
                break;
              case 6:
                if (s > 1) is_done = 0;
                else EMIT(s ? ABS : NEG, TO(r), REG(t), 0, 0);
                break;
              case 8: EMIT(ADD, TO(r), REG(s), REG(t), 0); break;
              case 9: case 10: case 11: EMIT(ADDX, TO(r), REG(s), REG(t), (i32)op2 - 8); break;
              case 12: EMIT(SUB, TO(r), REG(s), REG(t), 0); break;
              case 13: case 14: case 15: EMIT(SUBX, TO(r), REG(s), REG(t), (i32)op2 - 12); break;
              default: is_done = 0;
            }
            break;

          case 1:
            switch (op2) {
              case 0: case 1: {
                u32 by = 32 - (t | (op2 & 1) << 4);
                if (KNOWS(s) && by < 32) CONSTANT(r, value[s] << by);
                else EMIT(SLLI, TO(r), REG(s), 0, (i32)by & 31);
                break;
              }
              case 2: case 3: EMIT(SRAI, TO(r), REG(t), 0, (i32)(s | (op2 & 1) << 4)); break;
              case 4: EMIT(SRLI, TO(r), REG(t), 0, (i32)s); break;
              case 6: EMIT(XSR, cycles, REG(t), BITS(w, 8, 8), 0), LINK(AFTER(at + size)); break;
              case 8:
                if (FOLLOWS(SSAI)) EMIT(SRC_BY, TO(r), REG(s), REG(t), before.imm);
                else EMIT(SRC, TO(r), REG(s), REG(t), 0);
                break;
              case 9:
                if (FOLLOWS(SSR)) EMIT(SRL_BY, TO(r), REG(t), before.a, 0);
                else EMIT(SRL, TO(r), REG(t), 0, 0);
                break;
              case 10:
                if (FOLLOWS(SSL)) EMIT(SLL_BY, TO(r), REG(s), before.a, 0);
                else EMIT(SLL, TO(r), REG(s), 0, 0);
                break;
              case 11:
                if (FOLLOWS(SSR)) EMIT(SRA_BY, TO(r), REG(t), before.a, 0);
                else EMIT(SRA, TO(r), REG(t), 0, 0);
                break;
              case 12: EMIT(MUL16U, TO(r), REG(s), REG(t), 0); break;
              case 13: EMIT(MUL16S, TO(r), REG(s), REG(t), 0); break;
              default: is_done = 0;
            }
            break;

          case 2:
            switch (op2) {
              case 0: case 1: case 2: case 3: case 4: EMIT(MORE, r, s, t, SUB_ANDB + (i32)op2); break;
              case 6: EMIT(SALTU, TO(r), REG(s), REG(t), 0); break;
              case 7: EMIT(SALT, TO(r), REG(s), REG(t), 0); break;
              case 8: EMIT(MULL, TO(r), REG(s), REG(t), 0); break;
              case 10: EMIT(MULUH, TO(r), REG(s), REG(t), 0); break;
              case 11: EMIT(MULSH, TO(r), REG(s), REG(t), 0); break;
              case 12: case 13: case 14: case 15:
                EMIT(QUOU + op2 - 12, TO(r), REG(s), REG(t), (i32)cycles);
                cycles += DIVIDE_CYCLES;
                break;
              default: is_done = 0;
            }
            break;

          case 3: {
            u32 which = BITS(w, 8, 8), mask;
            switch (op2) {
              case 0:
                if (which == CCOUNT) EMIT(RSR_CCOUNT, TO(t), 0, cycles, 0);
                else if (is_plain(which, &mask) || which == CPENABLE || which == PRID || which == INTENABLE || which == ACCHI || which == LEND || which >= CCOMPARE)
                  EMIT(GET, TO(t), 0, 0, OFFSET_OF(sr[which]));
                else EMIT(RSR, TO(t), 0, cycles, (i32)which);
                break;
              case 1:
                if (is_plain(which, &mask)) {
                  if (~mask) EMIT(PUT, REG(t), which == VECBASE ? 10 : 0, which == VECBASE ? 0 : 32 - __builtin_popcount(mask), OFFSET_OF(sr[which]));
                  else EMIT(PUT, REG(t), 0, 0, OFFSET_OF(sr[which]));
                } else if (which == ACCHI) EMIT(MORE, REG(t), 0, 0, WSR_ACCHI);
                else EMIT(WSR, cycles, REG(t), which, 0), LINK(AFTER(at + size));
                break;
              case 2: EMIT(SEXT, TO(r), REG(s), 0, 24 - (i32)t); break;
              case 3: EMIT(MORE, TO(r), REG(s), t + 7, CLAMPS); break;
              case 4: EMIT(MIN, TO(r), REG(s), REG(t), 0); break;
              case 5: EMIT(MAX, TO(r), REG(s), REG(t), 0); break;
              case 6: EMIT(MINU, TO(r), REG(s), REG(t), 0); break;
              case 7: EMIT(MAXU, TO(r), REG(s), REG(t), 0); break;
              case 8: case 9: case 10: case 11: EMIT(MOVEQZ + op2 - 8, TO(r), REG(s), REG(t), 0); break;
              case 12: case 13: EMIT(MOVF + op2 - 12, TO(r), REG(s), 0, 1 << t); break;
              case 14: EMIT(GET, TO(r), 0, 0, OFFSET_OF(ur[s << 4 | t])); break;
              case 15: EMIT(PUT, REG(t), 0, 0, OFFSET_OF(ur[which])); break;
            }
            break;
          }

          case 4: case 5: {
            u32 by = s | (op1 & 1) << 4, mask = (2u << op2) - 1;
            if (!by) EMIT(ANDI, TO(r), REG(t), 0, (i32)mask);
            else if (by + op2 >= 31) EMIT(SRLI, TO(r), REG(t), 0, (i32)by);
            else EMIT(EXTUI, TO(r), REG(t), by, (i32)mask);
            break;
          }

          case 8: { // LSX, LSXP, SSX, SSXP: the address is the sum of two registers, or the first one, which moves on by the second
            if (op2 & ~5u) {
              is_done = 0;
              break;
            }
            if (!(checked & 1)) checked |= 1, EMIT(COPROCESSOR, cycles, 0, 0, 0);
            u32 op = op2 & 4 ? SSI : LSI;
            if (op2 & 1) {
              EMIT(op, REG(r), REG(s), 0xff, ACCESS(0));
              EMIT(ADD, TO(s), REG(s), REG(t), 0);
            } else EMIT(op, REG(r), REG(s), REG(t), ACCESS(0));
            break;
          }

          case 9:
            if (op2 == 0) EMIT(L32I, TO(t), REG(s), 0, ACCESS((i32)(r | 0xfffffff0) * 4));
            else if (op2 == 4) EMIT(S32I, REG(t), REG(s), 0, ACCESS((i32)(r | 0xfffffff0) * 4));
            else if (op2 == 5) EMIT(S32I, REG(t), REG(s), 0, ACCESS(r * 4)); // S32NB
            else is_done = 0;
            break;

          case 10: case 11:
            if (!(checked & 1)) checked |= 1, EMIT(COPROCESSOR, cycles, 0, 0, 0);
            if (op1 == 11) {
              if (op2 >= 1 && op2 <= 7) EMIT(MORE, r, REG(s), REG(t), COMPARE_S | (i32)op2 << 8);
              else if (op2 >= 8 && op2 <= 11) EMIT(MORE, REG(r), REG(s), REG(t), MOVEQZ_S + (i32)op2 - 8);
              else if (op2 == 12 || op2 == 13) EMIT(MORE, REG(r), REG(s), t, MOVF_S + (i32)op2 - 12);
              else is_done = 0;
              break;
            }
            switch (op2) {
              case 0: EMIT(ADDS, REG(r), REG(s), REG(t), 0); break;
              case 1: EMIT(SUBS, REG(r), REG(s), REG(t), 0); break;
              case 2: EMIT(MULS, REG(r), REG(s), REG(t), 0); break;
              case 4: EMIT(MADDS, REG(r), REG(s), REG(t), 0); break;
              case 5: EMIT(MSUBS, REG(r), REG(s), REG(t), 0); break;
              case 6: EMIT(MORE, REG(r), REG(s), REG(t), MADDN_S); break;
              case 7: break; // DIVN.S, see divide
              case 8: EMIT(MORE, TO(r), REG(s), t, ROUND_S); break;
              case 9: EMIT(MORE, TO(r), REG(s), t, TRUNC_S); break;
              case 10: EMIT(MORE, TO(r), REG(s), t, FLOOR_S); break;
              case 11: EMIT(MORE, TO(r), REG(s), t, CEIL_S); break;
              case 12: EMIT(MORE, REG(r), REG(s), t, FLOAT_S); break;
              case 13: EMIT(MORE, REG(r), REG(s), t, UFLOAT_S); break;
              case 14: EMIT(MORE, TO(r), REG(s), t, UTRUNC_S); break;
              case 15:
                switch (t) {
                  case 0: EMIT(MOVS, REG(r), REG(s), 0, 0); break;
                  case 1: EMIT(MORE, REG(r), REG(s), 0, ABS_S); break;
                  case 3: EMIT(MORE, REG(r), s, 0, CONST_S); break;
                  case 4: EMIT(GET, TO(r), 0, 0, OFFSET_OF(fw[s])); break;
                  case 5: EMIT(PUT, REG(s), 0, 0, OFFSET_OF(fw[r])); break;
                  case 6: EMIT(MORE, REG(r), REG(s), 0, NEG_S); break;
                  // A division takes some fifteen instructions, from a first guess to the exact result. Here MKDADJ.S has the result at once, and MKSADJ.S that of
                  // a square root. ADDEXPM.S takes it over, and the two after it, ADDEXP.S and DIVN.S, have nothing left to do.
                  case 7: case 8: EMIT(MORE, REG(r), REG(s), 0, RECIP0_S); break; // DIV0.S
                  case 9: EMIT(MORE, REG(r), REG(s), 0, SQRT0_S); break;
                  case 10: EMIT(MORE, REG(r), REG(s), 0, RSQRT0_S); break;
                  case 11: EMIT(MORE, REG(r), REG(s), 0, NEXP01_S); break;
                  case 12: EMIT(MORE, REG(r), REG(s), 0, MKSADJ_S); break;
                  case 13: EMIT(MORE, REG(r), REG(s), 0, MKDADJ_S); break;
                  case 14: break;
                  case 15: EMIT(MOVS, REG(r), REG(s), 0, 0); break;
                  default: is_done = 0;
                }
                break;
              default: is_done = 0;
            }
            break;
          default: is_done = 0;
        }
        break;

      case 1: { // L32R: a constant from the memory in front of the program
        u32 from = ((at + 3) & ~3u) + (0xfffc0000 | w >> 8 << 2);
        const u32 *p = code_at(from);
        if (p) {
          took(p);
          CONSTANT(t, *p);
        } else {
          EMIT(LI, TO(t), 0, 0, (i32)from);
          EMIT(L32I, REG(t), REG(t), 0, ACCESS(0));
        }
        break;
      }

      case 2:
        switch (r) {
          case 0: EMIT(L8UI, TO(t), REG(s), 0, ACCESS(imm8)); break;
          case 1: EMIT(L16UI, TO(t), REG(s), 0, ACCESS(imm8 * 2)); break;
          case 2: case 11: EMIT(L32I, TO(t), REG(s), 0, ACCESS(imm8 * 4)); break; // 11: L32AI
          case 4: EMIT(S8I, REG(t), REG(s), 0, ACCESS(imm8)); break;
          case 5: EMIT(S16I, REG(t), REG(s), 0, ACCESS(imm8 * 2)); break;
          case 6: case 15: EMIT(S32I, REG(t), REG(s), 0, ACCESS(imm8 * 4)); break; // 15: S32RI
          case 9: EMIT(L16SI, TO(t), REG(s), 0, ACCESS(imm8 * 2)); break;
          case 10: CONSTANT(t, (u32)SIGNED(s << 8 | imm8, 12)); break;
          case 12: case 13: {
            i32 by = SIGNED(imm8, 8) * (r == 13 ? 256 : 1);
            if (KNOWS(s)) CONSTANT(t, value[s] + (u32)by);
            else EMIT(ADDI, TO(t), REG(s), 0, by);
            break;
          }
          case 14: EMIT(S32C1I, TO(t), REG(s), 0, ACCESS(imm8 * 4)); break;
          default: is_done = 0;
        }
        break;

      case 3: // LSI, SSI, LSIP, SSIP
        if (r & 3) {
          is_done = 0;
          break;
        }
        if (!(checked & 1)) checked |= 1, EMIT(COPROCESSOR, cycles, 0, 0, 0);
        EMIT(r & 4 ? SSI : LSI, REG(t), REG(s), 0xff, ACCESS(r & 8 ? 0 : imm8 * 4));
        if (r & 8) EMIT(ADDI, TO(s), REG(s), 0, (i32)imm8 * 4);
        break;

      case 4: // multiply and add, with a sum of 40 bits
        if (op2 > 9) {
          is_done = 0;
          break;
        }
        if (op2 < 2 || op2 == 4 || op2 == 5 || op2 > 7) known &= ~(1u << s);
        EMIT(MORE, r, REG(s), t, (i32)(MAC | w >> 16 << 8));
        break;

      case 5: { // CALL
        u32 by = t & 3, target = (at & ~3u) + 4 + ((u32)SIGNED(w >> 6, 18) << 2);
        EMIT(by ? CALLN : CALL0, cycles + JUMP_CYCLES, by * 16, 0, (i32)(by ? by << 30 | ((at + size) & 0x3fffffff) : at + size));
        LINK(target);
        break;
      }

      case 6: {
        u32 near = at + 4 + (u32)SIGNED(imm8, 8), far = at + 4 + (u32)SIGNED(w >> 12, 12), kind = t >> 2;
        switch (t & 3) {
          case 0:
            EMIT(JUMP, cycles + JUMP_CYCLES, 0, 0, 0);
            LINK(at + 4 + (u32)SIGNED(w >> 6, 18));
            break;
          case 1: TWO_WAYS(BEQZ + kind, REG(s), 0, 0, far); break;
          case 2: TWO_WAYS(BEQI + kind, REG(s), 0, constants[r], near); break;
          case 3:
            if (kind == 0) {
              EMIT(ENTRY, cycles, REG(s), 0, (i32)(w >> 12) * 8);
              known = 0;
            } else if (kind == 1) {
              if (r < 2) TWO_WAYS(BF + r, 0, 0, 1 << s, near);
              else if (r >= 8 && r <= 10) {
                u32 end = at + 4 + imm8;
                add_end(end, at + size);
                EMIT(SET_LOOP, 0, REG(s), 0, (i32)(at + size));
                o[-1].rd = (u8)imm8;
                if (r > 8) TWO_WAYS(r == 9 ? LOOPNEZ : LOOPGTZ, REG(s), 0, 0, end);
              } else is_done = 0;
            } else TWO_WAYS(kind == 2 ? BLTUI : BGEUI, REG(s), 0, r == 0 ? 32768 : r == 1 ? 65536 : constants[r], near);
        }
        break;
      }

      case 7: {
        static const u8 kinds[16] = {BNONE, BEQ, BLT, BLTU, BALL, BBC, BNONEI, BNONEI, BANY, BNE, BGE, BGEU, BNALL, BBS, BANYI, BANYI};
        u32 op = kinds[r], target = at + 4 + (u32)SIGNED(imm8, 8);
        if (op == BNONEI || op == BANYI) TWO_WAYS(op, REG(s), 0, 1u << (t | (r & 1) << 4), target);
        else TWO_WAYS(op, REG(s), REG(t), 0, target);
        break;
      }

      case 8: EMIT(L32I, TO(t), REG(s), 0, ACCESS(r * 4)); break;
      case 9: EMIT(S32I, REG(t), REG(s), 0, ACCESS(r * 4)); break;
      case 10: EMIT(ADD, TO(r), REG(s), REG(t), 0); break;
      case 11: {
        i32 by = t ? (i32)t : -1;
        if (KNOWS(s)) CONSTANT(r, value[s] + (u32)by);
        else EMIT(ADDI, TO(r), REG(s), 0, by);
        break;
      }
      case 12:
        if (t & 8) TWO_WAYS(t & 4 ? BNEZ : BEQZ, REG(s), 0, 0, at + 4 + ((t & 3) << 4 | r));
        else {
          i32 imm = (i32)((t & 7) << 4 | r);
          CONSTANT(s, (u32)(imm >= 96 ? imm - 128 : imm));
        }
        break;
      case 13:
        if (r == 0) EMIT(MOV, TO(t), REG(s), 0, 0);
        else if (r != 15) is_done = 0;
        else if (t == 0) EMIT(JX, cycles + JUMP_CYCLES, 0, 0, 0), LINK(at + size);
        else if (t == 1) EMIT(RETW, cycles + JUMP_CYCLES, 0, 0, (i32)at), LINK(at + size);
        else if (t == 2) EMIT(BREAK, cycles, 16, 0, 0), LINK(AFTER(at + size));
        else if (t != 3) is_done = 0;
        break;
      default: is_done = 0;
    }

    if (!is_done) {
      EMIT(RAISE, cycles, ILLEGAL, 0, (i32)w);
      LINK(at);
    }
    if (way) break;
    at += size;
    u32 i = end_at(at);
    if (ends[i].end) {
      EMIT(LOOPEND, cycles, 0, 0, (i32)at);
      LINK(ends[i].begin);
      LINK(at);
      break;
    }
    passed[(at >> 3) & 0x1ffff] |= 1u << (at & 7);
  }

  used_ops = o - ops;
  if (stale) return 0; // a new loop ends in the middle of another block: once more, from nothing
  blocks[used_blocks++] = (Block){pc, first, heads[HASH(pc)]};
  heads[HASH(pc)] = used_blocks;
  return first;
}

static Op *find(u32 n, u32 pc) {
  for (;;) {
    if (!stale)
      for (u32 i = heads[HASH(pc)]; i; i = blocks[i - 1].next)
        if (blocks[i - 1].pc == pc) return blocks[i - 1].ops;
    Op *o = translate(pc);
    if (o) return o;
    if (stale) continue;
    cores[n].sr[EXCVADDR] = pc;
    except(n, NO_FETCH, pc);
    return 0;
  }
}

// ---- What the rarer instructions do --------------------------------------------------------

// a * b + sum, rounded once. The product of two floats is exact in a double. Only if the sum then ends up exactly in the middle between two floats, it
// matters what got lost when it was rounded to a double.
static f32 multiply_add(f32 a, f32 b, f32 sum) {
  union { f64 f; u64 u; } total;
  f64 product = (f64)a * b;
  total.f = product + sum;
  if (unlikely((total.u & 0x1fffffff) == 0x10000000)) {
    f64 back = total.f - product, lost = (product - (total.f - back)) + (sum - back);
    if (lost != 0) total.u += (lost > 0) == (total.f > 0) ? 1 : -1;
  }
  return (f32)total.f;
}

static const f64 powers[16] = {1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768};

static u32 to_int(f64 value) {
  return value != value || value >= 2147483647.0 ? 0x7fffffff : value <= -2147483648.0 ? 0x80000000 : (u32)(i32)value;
}

// A part of a product: a register, or one half of it with its sign.
INLINE i32 half(u32 value, u32 is_high) { return (i16)(is_high ? value >> 16 : value); }

// The instructions that multiply 16 bits by 16 bits and add to a sum of 40 bits. Some load the next number at the same time.
static void multiply_accumulate(Core *c, u8 *ar, u32 r, u32 *as, u32 t, u32 op1, u32 op2) {
  u32 x = op2 == 2 || op2 == 6 || op2 == 0 || op2 == 1 || op2 == 4 || op2 == 5 ? SR(MR + (r >> 2 & 1)) : *as;
  u32 y = op2 == 7 || op2 == 6 || op2 == 4 || op2 == 5 ? *(u32 *)(ar + t * 4) : SR(MR + 2 + (t >> 2 & 1));
  if (op2 < 2 || op2 == 4 || op2 == 5 || op2 > 7) {
    u32 from = *as + (op2 & 1 ? -4u : 4u), loaded = load_slowly(from, 4);
    if (clock.fault) {
      SR(EXCVADDR) = from;
      return;
    }
    *as = from;
    SR(MR + (r & 3)) = loaded;
    if (op2 > 7) return;
  }
  i64 sum = (i64)((u64)SR(ACCHI) << 32 | SR(ACCLO)), product = (i64)half(x, op1 & 1) * half(y, op1 >> 1 & 1);
  switch (op1 >> 2) {
    case 0: sum = (i64)((u64)(u16)half(x, op1 & 1) * (u16)half(y, op1 >> 1 & 1)); break;
    case 1: sum = product; break;
    case 2: sum += product; break;
    case 3: sum -= product; break;
  }
  SR(ACCLO) = (u32)sum;
  SR(ACCHI) = (u32)(sum << 24 >> 56);
}

#define R(offset) (*(u32 *)(ar + (offset)))
#define F(offset) (*(f32 *)((u8 *)c + (offset)))
#define FW(offset) (*(u32 *)((u8 *)c + (offset)))

static __attribute__((noinline)) void more(Core *c, u8 *ar, const Op *o) {
  u32 a = o->a, b = o->b, rd = o->rd, extra = (u32)o->imm >> 8;
  u32 br = SR(BR);
#define BIT(n) (br >> (n) & 1)
#define SET_BIT(value) SR(BR) = (br & ~(1u << rd)) | (u32)(value) << rd
  switch (o->imm & 0xff) {
    case NSA: {
      u32 v = R(a) ^ (u32)((i32)R(a) >> 31);
      R(rd) = v ? __builtin_clz(v) - 1 : 31;
      return;
    }
    case CLAMPS: {
      i32 most = (1 << b) - 1, v = (i32)R(a);
      R(rd) = (u32)(v > most ? most : v < ~most ? ~most : v);
      return;
    }
    case WSR_ACCHI: SR(ACCHI) = (u32)(i32)(i8)R(rd); return;
    case SSA8B: SR(SAR) = 32 - (R(a) & 3) * 8; return;
    case SUB_ANDB: SET_BIT(BIT(a) & BIT(b)); return;
    case SUB_ANDBC: SET_BIT(BIT(a) & !BIT(b)); return;
    case SUB_ORB: SET_BIT(BIT(a) | BIT(b)); return;
    case SUB_ORBC: SET_BIT(BIT(a) | !BIT(b)); return;
    case SUB_XORB: SET_BIT(BIT(a) ^ BIT(b)); return;
    case ANY4: SET_BIT((br >> a & 15) != 0); return;
    case ALL4: SET_BIT((br >> a & 15) == 15); return;
    case ANY8: SET_BIT((br >> a & 255) != 0); return;
    case ALL8: SET_BIT((br >> a & 255) == 255); return;
    case RER: R(rd) = 0; return; // of the debugger and the like. There is none
    case WER: return;
    case TLB_READ: R(rd) = (R(a) & 0xe0000000) | (extra ? c->regions[b][R(a) >> 29] : 0); return;
    case TLB_WRITE: c->regions[b][R(a) >> 29] = R(rd) & 15; return;

    case ROUND_S: R(rd) = to_int(__builtin_rint(F(a) * powers[b])); return;
    case TRUNC_S: R(rd) = to_int(__builtin_trunc(F(a) * powers[b])); return;
    case FLOOR_S: R(rd) = to_int(__builtin_floor(F(a) * powers[b])); return;
    case CEIL_S: R(rd) = to_int(__builtin_ceil(F(a) * powers[b])); return;
    case UTRUNC_S: {
      f64 v = __builtin_trunc(F(a) * powers[b]);
      R(rd) = v != v || v >= 4294967295.0 ? 0xffffffff : v < 0 ? to_int(v) : (u32)v;
      return;
    }
    case FLOAT_S: F(rd) = (f32)((i32)R(a) / powers[b]); return;
    case UFLOAT_S: F(rd) = (f32)(R(a) / powers[b]); return;
    case ABS_S: FW(rd) = FW(a) & 0x7fffffff; return;
    case NEG_S: FW(rd) = FW(a) ^ 0x80000000; return;
    case CONST_S: F(rd) = a == 1 ? 1.0f : a == 2 ? 2.0f : a == 3 ? 0.5f : 0.0f; return;
    case MADDN_S: F(rd) = multiply_add(F(a), F(b), F(rd)); return;
    case RECIP0_S: F(rd) = 1.0f / F(a); return;
    case RSQRT0_S: F(rd) = 1.0f / __builtin_sqrtf(F(a)); return;
    case SQRT0_S: F(rd) = __builtin_sqrtf(F(a)); return;
    case NEXP01_S: FW(rd) = ((FW(a) ^ 0x80000000) & 0x807fffff) | ((FW(a) >> 23 & 1) ? 0x3f800000 : 0x40000000); return;
    case MKSADJ_S: F(rd) = __builtin_sqrtf(F(a)); return;
    case MKDADJ_S: F(rd) = F(a) / F(rd); return;
    case COMPARE_S: {
      f32 x = F(a), y = F(b);
      u32 is_open = x != x || y != y;
      SET_BIT(extra == 1 ? is_open : extra == 2 ? x == y : extra == 3 ? is_open || x == y : extra == 4 ? x < y : extra == 5 ? is_open || x < y : extra == 6 ? x <= y : is_open || x <= y);
      return;
    }
    case MOVEQZ_S: if (!R(b)) FW(rd) = FW(a); return;
    case MOVNEZ_S: if (R(b)) FW(rd) = FW(a); return;
    case MOVLTZ_S: if ((i32)R(b) < 0) FW(rd) = FW(a); return;
    case MOVGEZ_S: if ((i32)R(b) >= 0) FW(rd) = FW(a); return;
    case MOVF_S: if (!BIT(b)) FW(rd) = FW(a); return;
    case MOVT_S: if (BIT(b)) FW(rd) = FW(a); return;
    case MAC: multiply_accumulate(c, ar, rd, &R(a), b, extra & 15, extra >> 4); return;
  }
}

// ---- Functions for busy blocks --------------------------------------------------------------

// hot.js turns blocks that keep the processor busy into functions in WebAssembly. Such a function gets the Core, the window and the cycles that are
// left, and returns the address of an Op or a Link, with what to do about it in the low bits.
enum { GO_ON_AT = 0, TAKE_LINK = 1, GO_TO_PC = 2, HAS_FAILED = 3, LOOK_AGAIN = 4 };
typedef u32 (*Function)(Core *c, u8 *ar, i32 left, u32 depth); // depth: how many of them are in progress, one inside of the other

// Where the program was each time that its turn ended, and which functions and loops it began many times. What shows up here again and again is busy.
static struct { u32 pc, cycles; } seen[1024];
static u32 busy[16], used_busy;
static u32 enough = 150000; // cycles
EXPORT void busy_after(u32 cycles) { enough = cycles; }

static COLD void note(u32 pc, u32 cycles) {
  u32 i = (pc ^ pc >> 10) & 1023;
  if (seen[i].pc != pc) {
    if (seen[i].cycles > cycles) {
      seen[i].cycles -= cycles;
      return;
    }
    seen[i].pc = pc;
    seen[i].cycles = 0;
  }
  seen[i].cycles += cycles;
  if (seen[i].cycles < enough || used_busy == 16) return;
  busy[used_busy++] = pc;
  seen[i].cycles = 0;
}

// `entry` and jumps count in their spare byte how often they run.
#define COUNT(pc) \
  if (unlikely(!++o->b)) note(pc, 256 * 40)

// The address of a busy block, or 0.
EXPORT u32 next_busy(void) { return used_busy ? busy[--used_busy] : 0; }

EXPORT u32 generation(void) { return stale ? 0 : forgotten; } // all blocks are gone when this changes. 0: they will be in a moment

EXPORT const Op *block_at(u32 pc) {
  if (!stale)
    for (u32 i = heads[HASH(pc)]; i; i = blocks[i - 1].next)
      if (blocks[i - 1].pc == pc) return blocks[i - 1].ops;
  return 0;
}

// Copies the first Op of a block to another place, for a function that can't do it. After it the block goes on as before.
EXPORT const Op *displace(const Op *first) {
  if (used_ops + 3 > MAX_OPS) return 0;
  Op *copy = ops + used_ops;
  used_ops += 3;
  for (u32 i = 0; i < 3; i++) copy[i] = first[i], where[copy + i - ops] = where[first + i - ops];
  if (first->op < BEQZ) copy[1] = (Op){GO_ON, 0, 0, 0, (i32)(first + 1)};
  return copy;
}

// From now on a function does this block. Other functions may still know the first Op by its address, so it says where the copy is.
EXPORT void replace(Op *first, u32 function, const Op *copy) {
  *(u32 *)first = NATIVE | (u32)(copy - ops) << 8;
  first->imm = (i32)function;
}
INLINE const Op *original(const Op *o) { return o->op == NATIVE ? ops + (*(const u32 *)o >> 8) : o; }

// For these functions: what they don't do themselves.
EXPORT u32 load_for(Core *c, u32 at, u32 size) {
  u32 value = load_slowly(at, size);
  if (clock.fault) SR(EXCVADDR) = at;
  return value;
}
EXPORT void store_for(Core *c, u32 at, u32 value, u32 size, const Op *o) {
  c->pc = where[o - ops];
  store_slowly(at, value, size);
  if (clock.fault) SR(EXCVADDR) = at;
}
// `entry`. Returns the registers in the new window, or 0 if the interpreter has to do it.
EXPORT u8 *enter_for(Core *c, u8 *ar, const Op *o) {
  if (!c->windowed) return 0;
  u32 from = c->wb, by = c->callinc;
  *(u32 *)(ar + by + o->a) = *(u32 *)(ar + o->a) - (u32)o->imm;
  move(c, from + by / 16);
  c->ws |= PLACE(c->wb);
  if (!is_crowded(c) || make_room(c)) return window(c);
  c->ws &= ~PLACE(c->wb); // back, and the interpreter begins again
  move(c, from);
  return 0;
}

// `retw`. Returns what comes next.
EXPORT u32 return_for(Core *c, const u8 *ar, const Op *o) {
  u32 back = *(const u32 *)ar, by = back >> 30;
  if (!by || !c->windowed || (!(c->ws >> (c->wb + 16 - by) & 1) && !bring_back(c, by))) return (u32)o;
  c->ws &= ~PLACE(c->wb);
  move(c, c->wb - by);
  c->pc = ((u32)original(o)->imm & 0xc0000000) | (back & 0x3fffffff);
  return GO_TO_PC;
}

// A call that didn't come back with one function. This runs others until the program is behind the call again, with the window where it was, and returns
// GO_TO_PC then. Otherwise it returns what the interpreter has to go on with.
EXPORT u32 call_for(Core *c, u32 next, u32 back, u32 wb, u32 depth) {
  for (;;) {
    const Op *o = (const Op *)(next & ~7u);
    if ((next & 7) == TAKE_LINK) o = ((const Link *)o)->to;
    else if ((next & 7) != GO_TO_PC) break;
    else if (c->pc == back && c->wb == wb) break;
    else o = fast[FAST(c->pc)].pc == c->pc ? fast[FAST(c->pc)].to : 0;
    if (!o || o->op != NATIVE || clock.left <= 0) break;
    next = ((Function)(u32)o->imm)(c, window(c), clock.left, depth);
  }
  return next;
}
EXPORT f32 multiply_add_for(f32 a, f32 b, f32 sum) { return multiply_add(a, b, sum); }

// What the page has to know: names, in the order of their numbers, and where things are.
EXPORT const char *names(u32 which) { return which == 0 ? STEPS(TEXT) : which == 1 ? LAST_STEPS(TEXT) : RARE(TEXT); }
EXPORT u32 place_in(u32 which) {
#define IN(field) (u32)&((Core *)0)->field
  const u32 places[] = {IN(sr), IN(pc), IN(wb), IN(ws), IN(callinc), IN(windowed), IN(loop_end), (u32)reads, (u32)writes, (u32)code, (u32)&clock, NATIVE};
  return places[which];
}

// ---- Running -------------------------------------------------------------------------------

static void go(const u32 n) {
  Core *const c = &cores[n];
  Link *from = 0; // the way here, to go straight on the next time
  u8 *ar;         // a0
  i32 left;
  Op *o;
  until_timer(n);

again:
  if (unlikely(c->pc & ARRIVED)) arrive(c), from = 0;
  if (unlikely(c->due)) interrupt(n), from = 0;
  if (unlikely(is_crowded(c)) && !make_room(c)) overflow(n), from = 0;
  if (stale) from = 0;
  {
    u32 before = forgotten;
    o = find(n, c->pc);
    if (!o) {
      from = 0;
      goto again; // the fetch has failed, and pc is at the handler now
    }
    if (from && forgotten == before) from->to = o;
    from = 0;
    fast[FAST(c->pc)].pc = c->pc;
    fast[FAST(c->pc)].to = o;
  }
  ar = window(c);
  left = clock.left;

#define NEXT \
  o++;       \
  continue
#define SET(value)     \
  R(o->rd) = (value); \
  NEXT
#define A R(o->a)
#define B R(o->b)
#define IMM o->imm
#define HERE where[o - ops]
// Stops in front of this address.
#define LEAVE(address)          \
  {                             \
    c->pc = (address);          \
    clock.left = left;          \
    if (left <= 0) goto out;    \
    goto again;                 \
  }
#define FOLLOW(link)            \
  {                             \
    Link *way = (Link *)(link); \
    if (unlikely(left <= 0)) {  \
      c->pc = way->pc;          \
      goto out;                 \
    }                           \
    if (likely(way->to)) {      \
      o = way->to;              \
      continue;                 \
    }                           \
    c->pc = way->pc;            \
    clock.left = left;          \
    from = way;                 \
    goto again;                 \
  }
#define GO_TO(address)                             \
  {                                                \
    u32 to = (address);                            \
    c->pc = to;                                    \
    if (unlikely(left <= 0)) goto out;             \
    if (likely(fast[FAST(to)].pc == to)) {         \
      o = fast[FAST(to)].to;                       \
      continue;                                    \
    }                                              \
    clock.left = left;                             \
    goto again;                                    \
  }
#define BRANCH(condition)           \
  if (condition) {                  \
    left -= o->rd + JUMP_CYCLES;    \
    FOLLOW(o + 1);                  \
  }                                 \
  left -= o->rd;                    \
  FOLLOW(o + 2)
// Anything that needs to know the time, or can change how long this stretch is.
#define TIMED(before, what)         \
  clock.left = left - (i32)(before); \
  what;                             \
  left = clock.left + (i32)(before)
#define LOAD_AT(address, type, size, put, extend)    \
  {                                                  \
    u32 at = (address), to = reads[at >> PAGE];      \
    if (likely(to)) {                                \
      put = *(type *)(at + to);                      \
      NEXT;                                          \
    }                                                \
    u32 loaded;                                      \
    TIMED(IMM & 0xffff, loaded = load_slowly(at, size)); \
    if (unlikely(clock.fault)) {                     \
      SR(EXCVADDR) = at;                             \
      goto failed;                                   \
    }                                                \
    put = extend(loaded);                            \
    NEXT;                                            \
  }
#define STORE_AT(address, type, size, value)         \
  {                                                  \
    u32 at = (address), to = writes[at >> PAGE];     \
    if (likely(to)) {                                \
      to += at;                                      \
      if (unlikely(code[to >> CHUNK])) {             \
        TIMED(0, changes(to, size));                 \
      }                                              \
      *(type *)to = (type)(value);                   \
      NEXT;                                          \
    }                                                \
    c->pc = HERE;                                    \
    TIMED(IMM & 0xffff, store_slowly(at, value, size)); \
    if (unlikely(clock.fault)) {                     \
      SR(EXCVADDR) = at;                             \
      goto failed;                                   \
    }                                                \
    NEXT;                                            \
  }
#define LOAD(type, size, extend) LOAD_AT(A + (u32)(IMM >> 16), type, size, R(o->rd), extend)
#define STORE(type, size) STORE_AT(A + (u32)(IMM >> 16), type, size, R(o->rd))

  for (;;) {
    switch (o->op) {
      case LI: SET((u32)IMM);
      case MOV: SET(A);
      case ADDI: SET(A + (u32)IMM);
      case ANDI: SET(A & (u32)IMM);
      case SLLI: SET(A << (IMM & 31));
      case SRLI: SET(A >> (IMM & 31));
      case SRAI: SET((u32)((i32)A >> (IMM & 31)));
      case EXTUI: SET(A >> (o->b & 31) & (u32)IMM);
      case ADD: SET(A + B);
      case SUB: SET(A - B);
      case AND: SET(A & B);
      case OR: SET(A | B);
      case XOR: SET(A ^ B);
      case ADDX: SET((A << (IMM & 31)) + B);
      case SUBX: SET((A << (IMM & 31)) - B);
      case NEG: SET(-A);
      case ABS: SET((i32)A < 0 ? -A : A);
      case SEXT: SET((u32)((i32)(A << (IMM & 31)) >> (IMM & 31)));
      case NSAU: SET(A ? (u32)__builtin_clz(A) : 32);
      case SALT: SET((i32)A < (i32)B);
      case SALTU: SET(A < B);
      case MIN: SET((i32)A < (i32)B ? A : B);
      case MAX: SET((i32)A > (i32)B ? A : B);
      case MINU: SET(A < B ? A : B);
      case MAXU: SET(A > B ? A : B);
      case MULL: SET(A * B);
      case MULUH: SET((u32)((u64)A * B >> 32));
      case MULSH: SET((u32)((i64)(i32)A * (i32)B >> 32));
      case MUL16U: SET((A & 0xffff) * (B & 0xffff));
      case MUL16S: SET((u32)((i16)A * (i16)B));
      case QUOU:
        if (unlikely(!B)) goto by_zero;
        SET(A / B);
      case QUOS:
        if (unlikely(!B)) goto by_zero;
        SET(A == 0x80000000u && B == ~0u ? A : (u32)((i32)A / (i32)B));
      case REMU:
        if (unlikely(!B)) goto by_zero;
        SET(A % B);
      case REMS:
        if (unlikely(!B)) goto by_zero;
        SET(A == 0x80000000u && B == ~0u ? 0 : (u32)((i32)A % (i32)B));
      case MOVEQZ: SET(B ? R(o->rd) : A);
      case MOVNEZ: SET(B ? A : R(o->rd));
      case MOVLTZ: SET((i32)B < 0 ? A : R(o->rd));
      case MOVGEZ: SET((i32)B < 0 ? R(o->rd) : A);
      case MOVF: SET(SR(BR) & (u32)IMM ? R(o->rd) : A);
      case MOVT: SET(SR(BR) & (u32)IMM ? A : R(o->rd));

      // The amount of a shift is in SAR. For a shift to the left that is 32 minus the amount.
      case SSR: SR(SAR) = A & 31; NEXT;
      case SSL: SR(SAR) = 32 - (A & 31); NEXT;
      case SSA8L: SR(SAR) = (A & 3) * 8; NEXT;
      case SSAI: SR(SAR) = (u32)IMM; NEXT;
      case SLL: SET((u32)((u64)A << 32 >> (SR(SAR) & 63)));
      case SRL: SET((u32)((u64)A >> (SR(SAR) & 63)));
      case SRA: SET((u32)((i64)(i32)A >> (SR(SAR) & 63)));
      case SRC: SET((u32)(((u64)A << 32 | B) >> (SR(SAR) & 63)));
      case SLL_BY: {
        u32 by = B & 31;
        SR(SAR) = 32 - by;
        SET(A << by);
      }
      case SRL_BY: {
        u32 by = B & 31;
        SR(SAR) = by;
        SET(A >> by);
      }
      case SRA_BY: {
        u32 by = B & 31;
        SR(SAR) = by;
        SET((u32)((i32)A >> by));
      }
      case SRC_BY: SR(SAR) = (u32)IMM; SET((u32)(((u64)A << 32 | B) >> (IMM & 31)));

      case L8UI: LOAD(u8, 1, )
      case L16UI: LOAD(u16, 2, )
      case L16SI: LOAD(i16, 2, (u32)(i32)(i16))
      case L32I: LOAD(u32, 4, )
      case S8I: STORE(u8, 1)
      case S16I: STORE(u16, 2)
      case S32I: STORE(u32, 4)
      case S32C1I: { // stores only if SCOMPARE1 is there, and tells what was
        u32 at = A + (u32)(IMM >> 16), was;
        c->pc = HERE;
        TIMED(IMM & 0xffff, was = load_slowly(at, 4); if (!clock.fault && was == SR(SCOMPARE1)) store_slowly(at, R(o->rd), 4));
        if (unlikely(clock.fault)) {
          SR(EXCVADDR) = at;
          goto failed;
        }
        SET(was);
      }
      case LSI: LOAD_AT(A + (o->b == 0xff ? (u32)(IMM >> 16) : B), u32, 4, FW(o->rd), )
      case SSI: STORE_AT(A + (o->b == 0xff ? (u32)(IMM >> 16) : B), u32, 4, FW(o->rd))

      case ADDS: F(o->rd) = F(o->a) + F(o->b); NEXT;
      case SUBS: F(o->rd) = F(o->a) - F(o->b); NEXT;
      case MULS: F(o->rd) = F(o->a) * F(o->b); NEXT;
      case MADDS: F(o->rd) = multiply_add(F(o->a), F(o->b), F(o->rd)); NEXT;
      case MSUBS: F(o->rd) = multiply_add(-F(o->a), F(o->b), F(o->rd)); NEXT;
      case MOVS: FW(o->rd) = FW(o->a); NEXT;

      case GET: SET(*(u32 *)((u8 *)c + IMM));
      case PUT: *(u32 *)((u8 *)c + IMM) = R(o->rd) >> o->a << o->a << o->b >> o->b; NEXT;
      case RSR: {
        u32 value;
        TIMED(o->b, value = read_special(n, (u32)IMM));
        SET(value);
      }
      case RSR_CCOUNT: SET(clock.cycles + (u32)(clock.budget - left) + o->b + SR(CCOUNT));
      case RSIL: {
        u32 was = whole_ps(c);
        SR(PS) = (SR(PS) & ~LEVEL) | o->a;
        R(o->rd) = was;
        weigh(n);
        if (unlikely(c->due)) {
          left -= o->b;
          LEAVE((u32)IMM);
        }
        NEXT;
      }
      case SET_LOOP:
        SR(LCOUNT) = A - 1;
        SR(LBEG) = (u32)IMM;
        SR(LEND) = (u32)IMM + 1 + o->rd;
        if (likely(c->loop_end != 1)) c->loop_end = SR(LEND);
        NEXT;
      case COPROCESSOR:
        if (unlikely(!(SR(CPENABLE) >> o->a & 1))) {
          left -= o->rd;
          clock.left = left;
          except(n, NO_COPROCESSOR + o->a, HERE);
          LEAVE(c->pc);
        }
        NEXT;
      case MORE:
        more(c, ar, o);
        if (unlikely(clock.fault)) goto failed;
        NEXT;
      case ENTRY: {
        if (unlikely(!c->windowed)) goto illegal;
        COUNT(HERE);
        R(c->callinc + o->a) = A - (u32)IMM;
        move(c, c->wb + c->callinc / 16);
        c->ws |= PLACE(c->wb);
        ar = window(c);
        if (unlikely(c->ws >> (c->wb + 1) & 7)) {
          u32 is_done;
          TIMED(0, is_done = make_room(c));
          if (!is_done) {
            left -= o->rd;
            LEAVE(HERE + 3);
          }
        }
        NEXT;
      }
      case MOVSP: // the stack pointer may only move while the registers of the caller aren't on the stack
        if (unlikely(!(c->ws >> (c->wb + 13) & 7))) {
          left -= o->b;
          clock.left = left;
          except(n, ALLOCA, HERE);
          LEAVE(c->pc);
        }
        SET(A);

      case BEQZ: BRANCH(!A);
      case BNEZ: BRANCH(A);
      case BLTZ: BRANCH((i32)A < 0);
      case BGEZ: BRANCH((i32)A >= 0);
      case BEQI: BRANCH(A == (u32)IMM);
      case BNEI: BRANCH(A != (u32)IMM);
      case BLTI: BRANCH((i32)A < IMM);
      case BGEI: BRANCH((i32)A >= IMM);
      case BLTUI: BRANCH(A < (u32)IMM);
      case BGEUI: BRANCH(A >= (u32)IMM);
      case BEQ: BRANCH(A == B);
      case BNE: BRANCH(A != B);
      case BLT: BRANCH((i32)A < (i32)B);
      case BGE: BRANCH((i32)A >= (i32)B);
      case BLTU: BRANCH(A < B);
      case BGEU: BRANCH(A >= B);
      case BNONE: BRANCH(!(A & B));
      case BANY: BRANCH(A & B);
      case BALL: BRANCH(!(~A & B));
      case BNALL: BRANCH(~A & B);
      case BBC: BRANCH(!(A >> (B & 31) & 1));
      case BBS: BRANCH(A >> (B & 31) & 1);
      case BNONEI: BRANCH(!(A & (u32)IMM));
      case BANYI: BRANCH(A & (u32)IMM);
      case BF: BRANCH(!(SR(BR) & (u32)IMM));
      case BT: BRANCH(SR(BR) & (u32)IMM);
      case LOOPNEZ: BRANCH(!A);
      case LOOPGTZ: BRANCH((i32)A <= 0);
      case LOOPEND:
        left -= o->rd;
        if (SR(LCOUNT) && c->loop_end == (u32)IMM) {
          SR(LCOUNT)--;
          if (unlikely(((Link *)(o + 1))->pc != SR(LBEG))) LEAVE(SR(LBEG));
          FOLLOW(o + 1);
        }
        FOLLOW(o + 2)
      case JUMP:
        left -= o->rd;
        COUNT(((Link *)(o + 1))->pc);
        FOLLOW(o + 1)
      case CALL0:
        R(0) = (u32)IMM;
        left -= o->rd;
        FOLLOW(o + 1)
      case CALLN:
        R(o->a) = (u32)IMM;
        c->callinc = o->a;
        left -= o->rd;
        FOLLOW(o + 1)
      case CALLX0: {
        u32 target = A;
        R(0) = (u32)IMM;
        left -= o->rd;
        GO_TO(target)
      }
      case CALLXN: {
        u32 target = A;
        B = (u32)IMM;
        c->callinc = o->b;
        left -= o->rd;
        GO_TO(target)
      }
      case JX: left -= o->rd; GO_TO(A)
      case RETW: {
        u32 back = R(0), by = back >> 30;
        if (unlikely(!by || !c->windowed)) goto illegal;
        left -= o->rd;
        u32 is_there = c->ws >> (c->wb + 16 - by) & 1;
        if (unlikely(!is_there)) {
          TIMED(0, is_there = bring_back(c, by));
        }
        if (likely(is_there)) {
          c->ws &= ~PLACE(c->wb);
          move(c, c->wb - by);
          ar = window(c);
          GO_TO(((u32)IMM & 0xc0000000) | (back & 0x3fffffff))
        }
        c->pc = (u32)IMM;
        window_exception(n, c->wb - by, by * 0x80 - 0x40); // the registers of the caller are on the stack
        LEAVE(c->pc)
      }

      case WSR: case XSR: {
        u32 value = A;
        TIMED(o->rd, if (o->op == XSR) A = read_special(n, o->b); write_special(n, o->b, value));
        left -= o->rd;
        ar = window(c);
        if (unlikely(c->due || is_crowded(c))) LEAVE(((Link *)(o + 1))->pc)
        FOLLOW(o + 1)
      }
      case ROTW:
        move(c, c->wb + (u32)IMM);
        ar = window(c);
        left -= o->rd;
        if (unlikely(is_crowded(c))) LEAVE(((Link *)(o + 1))->pc)
        FOLLOW(o + 1)
      case WAITI:
        SR(PS) = (SR(PS) & ~LEVEL) | o->a;
        left -= o->rd;
        c->pc = ((Link *)(o + 1))->pc;
        clock.left = left;
        look(n, cycles_now());
        weigh(n);
        if (c->due) LEAVE(c->pc)
        turns[n].asleep = 1;
        goto out;
      case RETURN:
        left -= o->rd;
        clock.left = left;
        if (o->a == 8) { // RFI
          c->pc = SR(EPC + o->b);
          set_ps(n, SR(EPS + o->b));
          LEAVE(c->pc)
        }
        c->pc = SR(o->a == 2 ? DEPC : EPC + 1);
        if (o->a == 2) LEAVE(c->pc) // RFDE
        if (o->a >= 4) { // RFWO, RFWU: the end of what window_exception() has begun
          if (o->a == 4) c->ws &= ~PLACE(c->wb);
          else c->ws |= PLACE(c->wb);
          move(c, SR(PS) >> OWB);
        }
        SR(PS) &= ~EXCM;
        settle(n);
        LEAVE(c->pc)
      case BREAK: // for a debugger. The program gets it if there is none
        left -= o->rd;
        if ((SR(PS) & LEVEL) >= 6) FOLLOW(o + 1)
        clock.left = left;
        SR(DEBUGCAUSE) = o->a;
        to_level(n, 6, HERE);
        LEAVE(c->pc)
      case RAISE:
        left -= o->rd;
        clock.left = left;
        except(n, o->a, HERE);
        LEAVE(c->pc)
      case NATIVE: {
        clock.left = left;
        u32 next = ((Function)(u32)IMM)(c, ar, left, 0);
        left = clock.left;
        ar = window(c);
        o = (Op *)(next & ~7u);
        switch (next & 7) {
          case TAKE_LINK: FOLLOW(o)
          case GO_TO_PC: GO_TO(c->pc)
          case HAS_FAILED: o = (Op *)original(o); goto failed;
          case LOOK_AGAIN: LEAVE(c->pc)
        }
        continue;
      }
      case GO_ON: o = (Op *)(u32)IMM; continue;
      default: __builtin_unreachable();
    }

  illegal:
    left -= o->rd;
    clock.left = left;
    except(n, ILLEGAL, HERE);
    LEAVE(c->pc)

  by_zero:
    left -= IMM;
    clock.left = left;
    except(n, BY_ZERO, HERE);
    LEAVE(c->pc)

  failed: { // a load or store that nothing answers to
    u32 is_store = o->op >= S8I && o->op <= S32I ? 1 : o->op == SSI, page = pages[SR(EXCVADDR) >> PAGE];
    clock.fault = 0;
    left -= o->op == MORE ? 0 : IMM & 0xffff;
    clock.left = left;
    except(n, page & WHOLE ? BAD_SIZE : is_store ? NO_STORE : NO_LOAD, HERE);
    LEAVE(c->pc)
  }
  }

out:
  clock.left = left;
  if (c->pc & ARRIVED) arrive(c);
  if (!turns[n].asleep) note(c->pc, (u32)clock.budget);
}

EXPORT void start(u32 n, u32 pc) {
  Core *c = &cores[n];
  __builtin_memset(c, 0, sizeof *c);
  SR(PRID) = n ? 0xabab : 0xcdcd;
  SR(PS) = 0x1f;
  SR(VECBASE) = 0x40000000;
  SR(ATOMCTL) = 0x28;
  SR(MEMCTL) = 1;
  SR(CPENABLE) = 0xff;
  c->ws = PLACE(0);
  c->pc = pc;
  SR(CCOUNT) = -clock.cycles;
  settle(n);
  turns[n].on = 1;
  turns[n].asleep = turns[n].ahead = 0;
  clock.asleep = 0;
  outdated();
}

// Numbers for the debugger: 0 to 15 the registers, 16 the program counter, from 0x100 on the special registers, from 0x200 on the user registers, from 0x300 on all 64
// registers, from 0x400 on those for floating point.
static u32 *place(Core *c, u32 reg) {
  u32 i = reg & 0xff;
  switch (reg >> 8) {
    case 0: return i < 16 ? &c->ar[c->wb * 4 + i] : &c->pc;
    case 2: return &c->ur[i];
    case 3: return &c->ar[(i & 63) + ((i & 63) < 12 && (i & 63) + ALL < c->wb * 4 + 16 ? ALL : 0)];
    case 4: return &c->fw[i & 15];
  }
  return &c->sr[i];
}

EXPORT u32 get(u32 n, u32 reg) { return reg >> 8 == 1 ? read_special(n, reg & 0xff) : *place(&cores[n], reg); }

EXPORT void set(u32 n, u32 reg, u32 value) {
  if (reg >> 8 == 1) write_special(n, reg & 0xff, value);
  else *place(&cores[n], reg) = value;
}
