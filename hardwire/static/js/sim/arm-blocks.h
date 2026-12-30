// How arm.c runs a program: the Ops, how they are made from instructions, and what each of them does.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

// ---- Ops -----------------------------------------------------------------------------------

// One step of a block. rd, a and b are fields of Core, as their distance from its start in bytes. The last Op is followed by a Link for each way on.
typedef struct {
  u8 op, rd, a, b;
  i32 imm;
} Op;

typedef struct {
  Op *to; // 0 until the program goes there for the first time
  u32 pc;
} Link;

typedef struct {
  u32 pc, it; // where it begins, and with which conditions, see Core
  Op *ops;
  u32 next;   // the next block with the same hash, plus 1
} Block;

// The conditions of Arm, in the order of their numbers, with the flags as they are kept in Core.
#define CONDITIONS(X)                                                                         \
  X(EQ, c->z == 0) X(NE, c->z != 0) X(CS, c->c != 0) X(CC, c->c == 0)                          \
  X(MI, (i32)c->n < 0) X(PL, (i32)c->n >= 0) X(VS, (i32)c->v < 0) X(VC, (i32)c->v >= 0)        \
  X(HI, c->c && c->z) X(LS, !c->c || !c->z) X(GE, (i32)(c->n ^ c->v) >= 0) X(LT, (i32)(c->n ^ c->v) < 0) \
  X(GT, c->z && (i32)(c->n ^ c->v) >= 0) X(LE, !c->z || (i32)(c->n ^ c->v) < 0)

// The same right after x and y have been compared, r being x - y.
#define COMPARISONS(X)                                                                        \
  X(EQ, x == y) X(NE, x != y) X(CS, x >= y) X(CC, x < y) X(MI, (i32)r < 0) X(PL, (i32)r >= 0)  \
  X(VS, (i32)((x ^ y) & (x ^ r)) < 0) X(VC, (i32)((x ^ y) & (x ^ r)) >= 0) X(HI, x > y) X(LS, x <= y) \
  X(GE, (i32)x >= (i32)y) X(LT, (i32)x < (i32)y) X(GT, (i32)x > (i32)y) X(LE, (i32)x <= (i32)y)

#define SKIPS(name, test) SKIP_##name,
#define BRANCHES(name, test) B_##name,
#define COMPARES(name, test) CMP_##name,
#define COMPARES_IMM(name, test) CMPI_##name,

enum {
  // The twin of an Op with an S sets the flags too, and comes right after it. See sets()
  ADD, ADDS, ADDI, ADDIS, SUB, SUBS, SUBI, SUBIS, RSBI, RSBIS, ADC, ADCS, SBC, SBCS,
  LSLI, LSLIS, LSRI, LSRIS, ASRI, ASRIS, RORI, RORIS, RRX, RRXS, LSL, LSLS, LSR, LSRS, ASR, ASRS, ROR_, RORS,
  LI, MOV, ADDL, AND, ANDI, ORR, ORRI, EOR, EORI, BIC, ORN, MOVT, BFI, UBFX, SBFX,
  MUL, MLA, MLS, UMULL, SMULL, UMLAL, SMLAL, UDIV, SDIV,
  SXTB, SXTH, UXTB, UXTH, REV, REV16, REVSH, RBIT, CLZ, READ_, ABOUT,
  LDR, LDRH, LDRSH, LDRB, LDRSB, LDRR, LDRHR, LDRSHR, LDRBR, LDRSBR, LDRA, LDREX, STREX,
  FADD, FSUB, FMUL, FDIV, FMLA, FMLS, FFMA, FFMS, FSQRT, I2F, U2F, F2I, F2U,
  NO_RESULT, // those below don't write rd
  NZ = NO_RESULT, STR, STRH, STRB, PUT, STRR, STRHR, STRBR, LDM, STM, RARE, FLOATING, FLOATS_ON, FCMP, FLAGS_OF_FLOATS, COPROCESSOR,
  CONDITIONS(SKIPS)
  // These end a block.
  CONDITIONS(BRANCHES) COMPARISONS(COMPARES) COMPARISONS(COMPARES_IMM) BZ, BNZ, BN, BP, CBZ, CBNZ,
  JUMP, CALL, CALL_TO, GO, CHANGE, SLEEP, SERVICE, BREAK, FAULT
};

#define MAX_OPS 0x100000
#define MAX_BLOCKS 0x10000
#define LONGEST 192 // Ops in a block, about
#define ROOM 512    // that a block never needs
#define HASH(pc) ((pc) >> 1 & 0xffff)
#define FAST(pc) ((pc) >> 1 & 0xfff)

static Op ops[MAX_OPS];
static Block blocks[MAX_BLOCKS];
static u32 heads[0x10000];
static struct { u32 pc; Op *to; } fast[0x1000]; // where returns and calls through pointers went lately. pc with the 1 that such addresses have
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

// The address of the instruction that an Op belongs to. index: its number in the block, in halfwords.
static u32 pc_of(const Op *o, u32 index) {
  u32 low = 0, high = used_blocks;
  while (high - low > 1) {
    u32 middle = (low + high) / 2;
    if (blocks[middle].ops <= o) low = middle;
    else high = middle;
  }
  return blocks[low].pc + index * 2;
}

static u32 is_long(u32 h) { return h >> 11 > 28; }

static u32 after(u32 pc) {
  const u16 *p = code_at(pc);
  return pc + (p && is_long(*p) ? 4 : 2);
}

// ---- From instructions to Ops --------------------------------------------------------------

enum { F_NZ = 1, F_C = 2, F_V = 4, F_ALL = 7 };
#define NONE 0xffu
// In the constant of a load or store:
#define MORE 0x100u   // an interrupt has to wait: other Ops of the same instruction follow, or other conditional instructions
#define STRICT 0x200u // the address has to be a multiple of four, on every processor

static Op *o; // where the next Op goes
static Cost costs;

static struct {
  u32 core;
  Op *first;
  u32 pc, at, next;  // of the block, of the instruction, and of the one after it
  u32 cycles, cost;  // before the instruction, and what it takes itself
  u32 ended;
  u32 nz;            // the register that N and Z have to be taken from, if no Op has done that yet
  Op *setter[3];     // the Ops that have set NZ, C and V, as long as nobody has looked at them
  u8 uses[ROOM];     // of each Op: how many of these are still from it
  Op *barrier;       // an Op before this one can't be joined with a later one
  u32 it;            // the conditions of the next instructions, as the processor keeps them
  Op *skip;          // the Op that decides about the conditional instructions at the moment
  u32 condition, floats;
} t;

// N and Z are due: something looks at them, or their register is about to change.
static void settle(void) {
  if (t.nz == NONE) return;
  *o++ = (Op){NZ, 0, t.nz, 0, 0};
  t.nz = NONE;
}

static void emit(u32 op, u32 rd, u32 a, u32 b, u32 imm) {
  if (op < NO_RESULT && rd == t.nz) settle();
  *o++ = (Op){op, rd, a, b, (i32)imm};
}

// Something looks at the flags here, so whoever has set them has to do it.
static void needs_flags(void) {
  settle();
  t.setter[0] = t.setter[1] = t.setter[2] = 0;
}

// The next Op sets these flags. If nobody has looked at what an earlier Op has put there, that one needn't set them.
static void sets(u32 flags) {
  if (t.it) { // perhaps it doesn't run at all
    t.condition = NONE;
    return;
  }
  if (flags & F_NZ) t.nz = NONE;
  for (u32 i = 0; i < 3; i++) {
    if (!(flags >> i & 1)) continue;
    Op *was = t.setter[i];
    if (was && !--t.uses[was - t.first]) was->op--;
    t.setter[i] = o;
  }
  t.uses[o - t.first] = __builtin_popcount(flags);
}

// An Op that has a twin with flags.
static void count(u32 op, u32 rd, u32 a, u32 b, u32 imm, u32 flags) {
  if (flags) sets(flags);
  emit(op + !!flags, rd, a, b, imm);
}

// An Op whose result says what N and Z are, if s.
static void logic(u32 op, u32 rd, u32 a, u32 b, u32 imm, u32 s) {
  if (s && !t.it) {
    sets(F_NZ);
    t.setter[0] = 0;
    t.uses[o - t.first] = 0;
  }
  emit(op, rd, a, b, imm);
  if (!s) return;
  t.nz = rd;
  if (t.it) settle(), t.condition = NONE;
}

static void link(u32 pc) { *(Link *)o++ = (Link){0, pc}; }

// The conditions of the instruction after this one.
static u32 later(u32 it) { return it & 7 ? (it & 0xe0) | (it << 1 & 0x1f) : 0; }

static void end(u32 op, u32 rd, u32 a, u32 b, u32 imm) {
  needs_flags();
  if (later(t.it) && op >= CHANGE && op < FAULT) emit(LI, AT(it), 0, 0, later(t.it));
  emit(op, rd, a, b, imm);
  t.ended = 1;
}

static void jump(u32 pc) {
  end(JUMP, 0, 0, t.cycles + t.cost, 0);
  link(pc);
}

// To an address in a register. Bit 0 has to be set.
static void go_to(u32 reg) { end(GO, 0, reg, t.cycles + t.cost + costs.taken, 0); }

static void undefined(u32 bits) {
  end(FAULT, 0, USAGE_FAULT, t.cycles + 1, bits);
  link(t.at);
}

static void branch(u32 cond, u32 pc) {
  const u32 no = t.cycles + 1, yes = no + costs.taken;
  Op *last = o - 1;
  const u32 joins = last >= t.barrier && last->rd == T && t.nz == NONE;
  if (joins && last->op == SUBS) *last = (Op){CMP_EQ + cond, no, last->a, last->b, (i32)yes};
  else if (joins && last->op == SUBIS) *last = (Op){CMPI_EQ + cond, no, last->a, yes, last->imm};
  else if (t.nz != NONE && (cond < 2 || cond == 4 || cond == 5)) {
    *o++ = (Op){cond < 2 ? BZ + cond : BN + cond - 4, no, t.nz, yes, 0};
    t.nz = NONE;
  } else {
    needs_flags();
    emit(B_EQ + cond, no, 0, yes, 0);
  }
  link(pc);
  link(t.next);
  t.ended = 1;
}

// ---- Loads and stores

#define HERE ((t.at - t.pc) >> 1)

// What the constant of a load or store holds: the offset, and when it happens.
static u32 access(u32 offset, u32 how) { return offset << 16 | how | (t.it ? MORE : 0) | t.cycles; }
static u32 access_by(u32 shift) { return shift << 24 | HERE << 16 | (t.it ? MORE : 0) | t.cycles; }

static void load(u32 op, u32 rd, u32 base, u32 offset, u32 how) {
  emit(op, rd, base, HERE, access(offset, how));
  t.cost = costs.load;
}
static void store(u32 op, u32 from, u32 base, u32 offset, u32 how) {
  emit(op == STR && base == SP ? PUT : op, from, base, HERE, access(offset, how));
  t.cost = costs.store;
}

// A constant beside the program. In flash it stays what it is, so there is nothing to load any more.
static void literal(u32 op, u32 rd, u32 at) {
  const u32 page = pages[at >> PAGE], size = op == LDR ? 4 : op == LDRH || op == LDRSH ? 2 : 1;
  t.cost = costs.load;
  if (page & READ && !(page & (WRITE | WHOLE)) && !(at & (size - 1))) {
    const void *p = place_of(page, at);
    took(p);
    emit(LI, rd, 0, 0, op == LDR ? *(u32 *)p : op == LDRH ? *(u16 *)p : op == LDRSH ? (u32) * (i16 *)p : op == LDRB ? *(u8 *)p : (u32) * (i8 *)p);
  } else if (op == LDR) emit(LDRA, rd, t.cycles, HERE, at);
  else {
    emit(LI, T, 0, 0, at);
    load(op, rd, T, 0, 0);
  }
}

// down: the registers lie below the address in `base`. back: that one moves along.
static void many(u32 op, u32 base, u32 mask, u32 down, u32 back) {
  const u32 how = __builtin_popcount(mask) * 4 | (back ? 2 : 0) | down;
  settle();
  emit(op, how, base, HERE, mask << 16 | t.cycles);
  t.cost = __builtin_popcount(mask) + 1;
  if (op == LDM && mask >> 15) go_to(PC);
}

// ---- Instructions of 16 bits

static void shift(u32 op, u32 rd, u32 a, u32 n, u32 s) { count(op, rd, a, 0, n, s ? F_NZ | F_C : 0); }
static void shift_by(u32 op, u32 rd, u32 a, u32 b, u32 s) {
  t.setter[1] = 0; // a shift by 0 leaves C as it was
  count(op, rd, a, b, 0, s ? F_NZ | F_C : 0);
}

static void narrow(u32 h) {
  const u32 d = REG(h & 7), n = REG(h >> 3 & 7), m = REG(h >> 6 & 7), five = h >> 6 & 31, big = REG(h >> 8 & 7), eight = h & 255;
  const u32 s = !t.it, all = s ? F_ALL : 0; // inside of an IT block these don't set flags
  switch (h >> 11) {
    case 0:
      if (five) shift(LSLI, d, n, five, s);
      else logic(MOV, d, n, 0, 0, s);
      return;
    case 1: shift(LSRI, d, n, five ? five : 32, s); return;
    case 2: shift(ASRI, d, n, five ? five : 32, s); return;
    case 3:
      if (h & 0x400) count(h & 0x200 ? SUBI : ADDI, d, n, 0, h >> 6 & 7, all);
      else count(h & 0x200 ? SUB : ADD, d, n, m, 0, all);
      return;
    case 4: logic(LI, big, 0, 0, eight, s); return;
    case 5: count(SUBI, T, big, 0, eight, F_ALL); return;
    case 6: count(ADDI, big, big, 0, eight, all); return;
    case 7: count(SUBI, big, big, 0, eight, all); return;
    case 8:
      if (h & 0x400) { // registers above 7 too
        const u32 to = REG((h >> 4 & 8) | (h & 7));
        u32 from = REG(h >> 3 & 15);
        const u32 kind = h >> 8 & 3, target = to == PC && kind != 1 ? T : to;
        if (kind == 3) {
          if (h & 0x80) end(CALL_TO, 0, from, t.cycles + 1 + costs.taken, t.next | 1);
          else go_to(from);
          return;
        }
        if (from == PC) emit(LI, T, 0, 0, t.at + 4), from = T;
        if (kind == 1) count(SUB, T, to, from, 0, F_ALL);
        else if (kind == 2) emit(MOV, target, from, 0, 0);
        else if (to == PC) emit(ADDI, T, from, 0, t.at + 4);
        else emit(ADD, to, to, from, 0);
        if (target == T && kind != 1) {
          emit(ORRI, T, T, 0, 1);
          go_to(T);
        }
        return;
      }
      switch (h >> 6 & 15) {
        case 0: logic(AND, d, d, n, 0, s); return;
        case 1: logic(EOR, d, d, n, 0, s); return;
        case 2: shift_by(LSL, d, d, n, s); return;
        case 3: shift_by(LSR, d, d, n, s); return;
        case 4: shift_by(ASR, d, d, n, s); return;
        case 5: needs_flags(); count(ADC, d, d, n, 0, all); return;
        case 6: needs_flags(); count(SBC, d, d, n, 0, all); return;
        case 7: shift_by(ROR_, d, d, n, s); return;
        case 8: logic(AND, T, d, n, 0, 1); return;
        case 9: count(RSBI, d, n, 0, 0, all); return;
        case 10: count(SUB, T, d, n, 0, F_ALL); return;
        case 11: count(ADD, T, d, n, 0, F_ALL); return;
        case 12: logic(ORR, d, d, n, 0, s); return;
        case 13: logic(MUL, d, d, n, 0, s); t.cost = costs.multiply; return;
        case 14: logic(BIC, d, d, n, 0, s); return;
        default: logic(ORN, d, ZERO, n, 0, s); return;
      }
    case 9: literal(LDR, big, ((t.at + 4) & ~3u) + eight * 4); return;
    case 10: case 11: {
      static const u8 kinds[8] = {STRR, STRHR, STRBR, LDRSBR, LDRR, LDRHR, LDRBR, LDRSHR};
      const u32 op = kinds[h >> 9 & 7];
      emit(op, d, n, m, access_by(0));
      t.cost = op < NO_RESULT ? costs.load : costs.store;
      return;
    }
    case 12: store(STR, d, n, five * 4, 0); return;
    case 13: load(LDR, d, n, five * 4, 0); return;
    case 14: store(STRB, d, n, five, 0); return;
    case 15: load(LDRB, d, n, five, 0); return;
    case 16: store(STRH, d, n, five * 2, 0); return;
    case 17: load(LDRH, d, n, five * 2, 0); return;
    case 18: store(STR, big, SP, eight * 4, 0); return;
    case 19: load(LDR, big, SP, eight * 4, 0); return;
    case 20: emit(LI, big, 0, 0, ((t.at + 4) & ~3u) + eight * 4); return;
    case 21: emit(ADDI, big, SP, 0, eight * 4); return;
    case 24: many(STM, big, eight, 0, 1); return;
    case 25: many(LDM, big, eight, 0, !(eight >> (h >> 8 & 7) & 1)); return;
    case 28: {
      t.cost = 1 + costs.taken;
      jump(t.at + 4 + (u32)((i32)(h << 21) >> 20));
      return;
    }
  }
  if (h >> 12 == 13) {
    const u32 cond = h >> 8 & 15;
    if (cond < 14) branch(cond, t.at + 4 + (u32)((i32)(h << 24) >> 23));
    else if (cond == 15) {
      end(SERVICE, 0, 0, t.cycles + 1, 0);
      link(t.next);
    } else undefined(UNDEFINED);
    return;
  }

  // Miscellaneous, 1011 ....
  if (h >> 7 == 0x160) emit(ADDI, SP, SP, 0, (h & 127) * 4);
  else if (h >> 7 == 0x161) emit(ADDI, SP, SP, 0, -(h & 127) * 4);
  else if (h >> 8 == 0xb2) emit((u8[]){SXTH, SXTB, UXTH, UXTB}[h >> 6 & 3], d, 0, n, 0);
  else if (h >> 9 == 0x5a) many(STM, SP, eight | (h & 0x100) << 6, 1, 1);
  else if (h >> 9 == 0x5e) many(LDM, SP, eight | (h & 0x100) << 7, 0, 1);
  else if (h >> 6 == 0x2e8) emit(REV, d, 0, n, 0);
  else if (h >> 6 == 0x2e9) emit(REV16, d, 0, n, 0);
  else if (h >> 6 == 0x2eb) emit(REVSH, d, 0, n, 0);
  else if (h >> 5 == 0x5b3) {
    end(CHANGE, 0, 0, t.cycles + 1, (h & 0x10 ? MASK_ON : MASK_OFF) | (h & 3) << 8);
    link(t.next);
  } else if (h >> 8 == 0xbe) {
    end(BREAK, 0, 0, t.cycles + 1, eight);
    link(t.next);
  } else if (h >> 8 == 0xbf && !(h & 15)) {
    const u32 hint = h >> 4 & 15;
    if (hint == 2 || hint == 3) {
      end(SLEEP, 0, hint == 3 ? 1 : 2, t.cycles + 1, 0);
      link(t.next);
    } else if (hint == 4) {
      end(CHANGE, 0, 0, t.cycles + 1, SEND_EVENT);
      link(t.next);
    }
  } else if (chip.model && (h & 0xf500) == 0xb100) { // CBZ, CBNZ
    settle();
    emit(h & 0x800 ? CBNZ : CBZ, t.cycles + 1, d, t.cycles + 1 + costs.taken, 0);
    link(t.at + 4 + ((h >> 3 & 0x40) | (h >> 2 & 0x3e)));
    link(t.next);
    t.ended = 1;
  } else if (chip.model && h >> 8 == 0xbf) {
    t.it = eight; // counts from the next one on
    t.condition = NONE;
  } else undefined(UNDEFINED);
}

// ---- Instructions of 32 bits

// The constant that is meant by 12 bits of an instruction. turned: 1 if it was rotated, because then C becomes its top bit.
static u32 constant(u32 w, u32 *turned) {
  const u32 x = w & 255, how = (w >> 23 & 8) | (w >> 12 & 7);
  *turned = how > 3;
  switch (how) {
    case 0: return x;
    case 1: return x << 16 | x;
    case 2: return x << 24 | x << 8;
    case 3: return x << 24 | x << 16 | x << 8 | x;
  }
  return ROR(x | 0x80, how << 1 | x >> 7);
}

// Does the processor have this instruction? Tried on a processor that nobody needs.
static Core nobody;
static u32 has_dsp(u32 w) { return chip.model > 3 && dsp(&nobody, w); }
static u32 has_fp(u32 w) { return fp(&nobody, w); }

static u32 amount(u32 w) { return (w >> 10 & 28) | (w >> 6 & 3); }

// Shifts the last register of an instruction, as its bits 4 to 7 and 12 to 14 say.
static void shifted(u32 w, u32 rd, u32 s) {
  const u32 m = REG(w & 15), n = amount(w);
  switch (w >> 4 & 3) {
    case 0:
      if (n) shift(LSLI, rd, m, n, s);
      else emit(MOV, rd, m, 0, 0);
      return;
    case 1: shift(LSRI, rd, m, n ? n : 32, s); return;
    case 2: shift(ASRI, rd, m, n ? n : 32, s); return;
  }
  if (n) shift(RORI, rd, m, n, s);
  else {
    needs_flags();
    shift(RRX, rd, m, 0, s);
  }
}

// AND, ADD and so on. The second operand is register b, or the constant if b is NONE.
static u32 process(u32 w, u32 b, u32 imm) {
  const u32 op = w >> 21 & 15, s = w >> 20 & 1, n = w >> 16 & 15, d = w >> 8 & 15, k = b == NONE, all = s ? F_ALL : 0;
  const u32 only_flags = d == 15 && s, rd = only_flags ? T : REG(d), a = REG(n);
  if (d == 15 && (!s || op == 1 || op == 2 || op == 3 || op > 13)) return 0;
  switch (op) {
    case 0: logic(k ? ANDI : AND, rd, a, b, imm, s); return 1;
    case 1: logic(k ? ANDI : BIC, rd, a, b, ~imm, s); return 1;
    case 2:
      if (n == 15) logic(k ? LI : MOV, rd, b, 0, imm, s);
      else logic(k ? ORRI : ORR, rd, a, b, imm, s);
      return 1;
    case 3:
      if (k) logic(n == 15 ? LI : ORRI, rd, a, 0, ~imm, s);
      else logic(ORN, rd, n == 15 ? ZERO : a, b, 0, s);
      return 1;
    case 4: logic(k ? EORI : EOR, rd, a, b, imm, s); return 1;
    case 8: count(k ? ADDI : ADD, rd, a, b, imm, all); return 1;
    case 10: case 11:
      if (k) emit(LI, T, 0, 0, imm), b = T;
      needs_flags();
      count(op == 10 ? ADC : SBC, rd, a, b, 0, all);
      return 1;
    case 13: count(k ? SUBI : SUB, rd, a, b, imm, all); return 1;
    case 14:
      if (k) count(RSBI, rd, a, 0, imm, all);
      else count(SUB, rd, b, a, 0, all);
      return 1;
  }
  return 0;
}

static u32 with_constant(u32 w) {
  u32 turned, imm = constant(w, &turned);
  if (!process(w, NONE, imm)) return 0;
  const u32 op = w >> 21 & 15;
  if (turned && w >> 20 & 1 && op < 5) { // the bit that was rotated last goes to C
    Op *was = t.setter[1];
    if (!t.it && was && !--t.uses[was - t.first]) was->op--;
    t.setter[1] = 0;
    *o++ = (Op){LI, AT(c), 0, 0, (i32)(imm >> 31)};
  }
  return 1;
}

static u32 with_register(u32 w) {
  const u32 op = w >> 21 & 15, s = w >> 20 & 1, n = w >> 16 & 15, d = w >> 8 & 15, type = w >> 4 & 3, by = amount(w);
  if (op == 6) return !has_dsp(w) ? 0 : (settle(), emit(RARE, 0, 0, 0, w), 1);
  if (!type && !by) return process(w, REG(w & 15), 0);
  if (op == 2 && n == 15) { // a shift of its own
    if (d == 15) return 0;
    shifted(w, REG(d), s);
    return 1;
  }
  if (op == 8 && !s && !type && d != 15) {
    emit(ADDL, REG(d), REG(n), REG(w & 15), by);
    return 1;
  }
  if (op == 10 || op == 11) needs_flags();
  shifted(w, T, s && op < 5);
  return process(w, T, 0);
}

// MOVW, ADDW, bit fields and so on.
static u32 with_plain_constant(u32 w) {
  const u32 n = w >> 16 & 15, d = REG(w >> 8 & 15), a = REG(n), twelve = (w >> 15 & 0x800) | (w >> 4 & 0x700) | (w & 255), low = amount(w), high = w & 31;
  switch (w >> 20 & 31) {
    case 0:
      if (n == 15) emit(LI, d, 0, 0, ((t.at + 4) & ~3u) + twelve);
      else emit(ADDI, d, a, 0, twelve);
      return 1;
    case 10:
      if (n == 15) emit(LI, d, 0, 0, ((t.at + 4) & ~3u) - twelve);
      else emit(ADDI, d, a, 0, -twelve);
      return 1;
    case 4: emit(LI, d, 0, 0, n << 12 | twelve); return 1;
    case 12:
      if (o > t.barrier && o[-1].op == LI && o[-1].rd == d && t.nz != d) o[-1].imm = (o[-1].imm & 0xffff) | (i32)((n << 12 | twelve) << 16); // the other half
      else emit(MOVT, d, 0, 0, (n << 12 | twelve) << 16);
      return 1;
    case 20: emit(SBFX, d, a, 31 - high - low, 31 - high); return low + high < 32;
    case 28: emit(UBFX, d, a, low, (2u << high) - 1); return low + high < 32;
    case 22: emit(BFI, d, n == 15 ? ZERO : a, low, ((2u << (high - low)) - 1) << low); return high >= low;
    case 18: case 26: if (!low && chip.model < 4) return 0; // fall through
    case 16: case 24:
      settle();
      emit(RARE, 0, 0, 0, w);
      return 1;
  }
  return 0;
}

static u32 control(u32 w) {
  const u32 s = w >> 26 & 1, j1 = w >> 13 & 1, j2 = w >> 11 & 1;
  if (w & 0x1000) { // B, BL
    const u32 by = (u32)((i32)(s << 31 | (u32)(j1 == s) << 30 | (u32)(j2 == s) << 29 | (w & 0x3ff0000) << 3 | (w & 0x7ff) << 8) >> 7);
    t.cost = 1 + costs.taken;
    if (w & 0x4000) {
      end(CALL, 0, 0, t.cycles + t.cost + 1, t.next | 1);
      link(t.at + 4 + by);
    } else if (chip.model) jump(t.at + 4 + by);
    else return 0;
    return 1;
  }
  if (w & 0x4000) return 0;
  if ((w >> 22 & 15) < 14) {
    if (!chip.model) return 0;
    branch(w >> 22 & 15, t.at + 4 + (u32)((i32)(s << 31 | j2 << 30 | j1 << 29 | (w & 0x3f0000) << 7 | (w & 0x7ff) << 12) >> 11));
    return 1;
  }
  if ((w & 0xffe0d000) == 0xf3808000) { // MSR
    end(CHANGE, 0, REG(w >> 16 & 15), t.cycles + 2, WRITE_SPECIAL | (w >> 10 & 3) << 4 | (w & 255) << 8);
    link(t.next);
    return 1;
  }
  if ((w & 0xffe0d000) == 0xf3e08000) { // MRS
    if ((w & 255) < 4) needs_flags();
    emit(READ_, REG(w >> 8 & 15), 0, 0, w & 255);
    t.cost = 2;
    return 1;
  }
  if (w >> 16 == 0xf3bf) {
    const u32 which = w >> 4 & 15;
    if (which == 2) { // CLREX
      end(CHANGE, 0, 0, t.cycles + 1, FORGET);
      link(t.next);
    }
    if (which == 6 && !t.it) jump(t.next); // ISB: from here on, changed code counts
    return which == 2 || (which > 3 && which < 7);
  }
  if (w >> 16 == 0xf3af) {
    const u32 hint = w & 255;
    if (hint == 2 || hint == 3) {
      end(SLEEP, 0, hint == 3 ? 1 : 2, t.cycles + 1, 0);
      link(t.next);
    } else if (hint == 4) {
      end(CHANGE, 0, 0, t.cycles + 1, SEND_EVENT);
      link(t.next);
    }
    return 1;
  }
  return 0;
}

// LDM and STM, LDRD and STRD, LDREX and STREX, TBB and TBH.
static u32 several(u32 w) {
  const u32 n = w >> 16 & 15, base = REG(n), one = w >> 12 & 15, two = w >> 8 & 15, loads = w >> 20 & 1, back = w >> 21 & 1, up = w >> 23 & 1, before = w >> 24 & 1;
  if (!(w & 1u << 22)) {
    const u32 mask = w & 0xffff;
    if (before == up || !mask || n == 15 || mask & 1u << 13 || (!loads && mask >> 15)) return 0;
    many(loads ? LDM : STM, base, mask, before, back && !(loads && mask >> n & 1));
    return 1;
  }
  if (w == 0xe97fe97f) return chip.model == 33; // SG
  if (before || back) {
    const u32 by = (up ? w & 255 : -(w & 255)) * 4;
    u32 from = base, at = before ? by : 0;
    if (n == 15) {
      if (!loads) return 0;
      const u32 place = ((t.at + 4) & ~3u) + by;
      literal(LDR, REG(one), place);
      literal(LDR, REG(two), place + 4);
      return 1;
    }
    if (back && before) emit(ADDI, base, base, 0, by), at = 0;
    if (loads) {
      const u32 swap = REG(one) == from;
      load(LDR, REG(swap ? two : one), from, swap ? at + 4 : at, STRICT);
      load(LDR, REG(swap ? one : two), from, swap ? at : at + 4, STRICT);
    } else {
      store(STR, REG(one), from, at, STRICT | MORE);
      store(STR, REG(two), from, at + 4, STRICT | (back && !before ? MORE : 0));
    }
    if (back && !before) emit(ADDI, base, base, 0, by);
    t.cost++;
    return 1;
  }
  if (!up) { // LDREX, STREX
    u32 at = base;
    if (!loads && one == 15) { // TT
      if (chip.model != 33) return 0;
      emit(ABOUT, REG(two), base, 0, 0);
      return 1;
    }
    if (w & 255) emit(ADDI, T, base, 0, (w & 255) * 4), at = T;
    if (loads) emit(LDREX, REG(one), at, HERE, access(4, 0));
    else emit(STREX, REG(two), at, REG(one), 4u << 24 | HERE << 16 | t.cycles);
    t.cost = 2;
    return 1;
  }
  const u32 kind = w >> 4 & 15, size = 1u << (kind & 3);
  if (kind < 2) {
    if (!loads) return 0;
    const u32 from = n == 15 ? U : base;
    if (n == 15) emit(LI, U, 0, 0, t.at + 4);
    emit(kind ? LDRHR : LDRBR, T, from, REG(w & 15), access_by(kind));
    emit(LSLI, T, T, 0, 1);
    emit(ADDI, T, T, 0, (t.at + 4) | 1);
    t.cost = 2;
    go_to(T);
    return 1;
  }
  if (kind < 4 || (kind & 3) == 3 || (kind > 5 && chip.model != 33)) return 0;
  t.cost = 2;
  if (kind >> 2 == 2) { // LDA, STL
    if (loads) load(kind & 2 ? LDR : kind & 1 ? LDRH : LDRB, REG(one), base, 0, STRICT);
    else store(kind & 2 ? STR : kind & 1 ? STRH : STRB, REG(one), base, 0, STRICT);
  } else if (loads) emit(LDREX, REG(one), base, HERE, access(size, 0));
  else emit(STREX, REG(w & 15), base, REG(one), size << 24 | HERE << 16 | t.cycles);
  return 1;
}

static u32 single(u32 w) {
  const u32 n = w >> 16 & 15, r = w >> 12 & 15, size = w >> 21 & 3, loads = w >> 20 & 1, is_signed = w >> 24 & 1, base = REG(n);
  if (size == 3 || (!loads && (is_signed || n == 15)) || (is_signed && size == 2)) return 0;
  if (loads && r == 15 && size < 2) return 1; // PLD, PLI
  const u32 op = loads ? (size == 2 ? LDR : size ? (is_signed ? LDRSH : LDRH) : is_signed ? LDRSB : LDRB) : size == 2 ? STR : size ? STRH : STRB;
  const u32 rd = r == 15 ? PC : REG(r);
  if (n == 15) literal(op, rd, ((t.at + 4) & ~3u) + (w >> 23 & 1 ? w & 0xfff : -(w & 0xfff)));
  else if (w >> 23 & 1) {
    if (loads) load(op, rd, base, w & 0xfff, 0);
    else store(op, rd, base, w & 0xfff, 0);
  } else if (!(w >> 6 & 63)) {
    emit(loads ? op + LDRR - LDR : op + STRR - STR, rd, base, REG(w & 15), access_by(w >> 4 & 3));
    t.cost = loads ? costs.load : costs.store;
  } else if (w >> 11 & 1) {
    const u32 before = w >> 10 & 1, by = w >> 9 & 1 ? w & 255 : -(w & 255), back = w >> 8 & 1;
    if (!before && !back) return 0;
    if (before && back) emit(ADDI, base, base, 0, by);
    if (loads) load(op, rd, base, back ? 0 : by, 0);
    else store(op, rd, base, back ? 0 : by, before ? 0 : MORE);
    if (!before) emit(ADDI, base, base, 0, by);
  } else return 0;
  if (loads && r == 15) go_to(PC);
  return 1;
}

static u32 by_register(u32 w) {
  const u32 n = w >> 16 & 15, d = REG(w >> 8 & 15), m = REG(w & 15), op = w >> 20 & 15, low = w >> 4 & 15;
  if ((w & 0xf000) != 0xf000) return 0;
  if (op < 8 && !low) {
    shift_by((u8[]){LSL, LSR, ASR, ROR_}[op >> 1], d, REG(n), m, op & 1);
    return 1;
  }
  if (op < 6 && op >> 1 != 1 && low > 7 && low < 12) { // SXTH and so on, perhaps rotated, perhaps added to something
    u32 from = m;
    const u32 kind = (u8[]){SXTH, UXTH, 0, 0, SXTB, UXTB}[op], sum = n != 15;
    if (sum && chip.model < 4) return 0;
    if (low & 3) emit(RORI, T, m, 0, (low & 3) * 8), from = T;
    emit(kind, sum ? T : d, 0, from, 0);
    if (sum) emit(ADD, d, REG(n), T, 0);
    return 1;
  }
  if (op == 9 && low >> 2 == 2) {
    emit((u8[]){REV, REV16, RBIT, REVSH}[low & 3], d, 0, m, 0);
    return 1;
  }
  if (op == 11 && low == 8) {
    emit(CLZ, d, 0, m, 0);
    return 1;
  }
  if (!has_dsp(w)) return 0;
  settle();
  emit(RARE, 0, 0, 0, w);
  return 1;
}

static u32 multiply(u32 w) {
  const u32 n = REG(w >> 16 & 15), d = REG(w >> 8 & 15), m = REG(w & 15), l = REG(w >> 12 & 15), op = w >> 20 & 15, low = w >> 4 & 15;
  t.cost = op > 7 ? costs.longs : costs.multiply;
  switch (op << 4 | low) {
    case 0x00: emit(l == PC ? MUL : MLA, d, n, m, l); return 1;
    case 0x01: emit(MLS, d, n, m, l); return 1;
    case 0x9f: case 0xbf: emit(op == 9 ? SDIV : UDIV, d, n, m, 0); t.cost = costs.divide; return 1;
    case 0x80: case 0xa0: case 0xc0: case 0xe0:
      if (t.nz == d) settle();
      emit((u8[]){SMULL, UMULL, SMLAL, UMLAL}[(op >> 1) - 4], l, n, m, d);
      return 1;
  }
  if (!has_dsp(w)) return 0;
  settle();
  emit(RARE, 0, 0, 0, w);
  return 1;
}

static u32 floating(u32 w) {
  const u32 wide = w >> 8 & 1, n = w >> 16 & 15, r = REG(w >> 12 & 15), loads = w >> 20 & 1, kind = (w >> 21 & 4) | (w >> 20 & 3), op = w >> 6 & 1, upper = w >> 7 & 1;
  const u32 fd = FLOAT((w >> 11 & 30) | (w >> 22 & 1 & !wide)), fn = FLOAT((w >> 15 & 30) | (upper & !wide)), fm = FLOAT((w << 1 & 30) | (w >> 5 & 1 & !wide));
  if (!t.floats || t.it) {
    settle();
    emit(FLOATS_ON, 0, 0, HERE, t.cycles);
    t.floats = !t.it;
  }
  if ((w & 0x0fe00000) == 0x0c400000) { // two registers at once, to or from the processor's own
    if (loads) emit(MOV, r, fm, 0, 0), emit(MOV, REG(n), fm + 4, 0, 0);
    else emit(MOV, fm, r, 0, 0), emit(MOV, fm + 4, REG(n), 0, 0);
    return 1;
  }
  if ((w >> 25 & 7) == 6) {
    const u32 before = w >> 24 & 1, up = w >> 23 & 1, back = w >> 21 & 1, by = (w & 255) * 4, base = REG(n);
    if (before && !back) {
      const u32 offset = up ? by : -by;
      for (u32 i = 0; i <= wide * 4; i += 4) {
        if (n == 15) literal(LDR, fd + i, ((t.at + 4) & ~3u) + offset + i);
        else if (loads) load(LDR, fd + i, base, offset + i, STRICT);
        else store(STR, fd + i, base, offset + i, STRICT | (i < wide * 4 ? MORE : 0));
      }
      return n != 15 || loads;
    }
    if (!before && !up) return chip.model == 33; // VLSTM, VLLDM
    if (before == up || n == 15) return 0;
    const u32 bytes = by & ~(wide * 4);
    if (!bytes || fd + bytes > FLOAT(32)) return 0;
    if (before) emit(ADDI, base, base, 0, -by);
    for (u32 i = 0; i < bytes; i += 4) {
      if (loads) load(LDR, fd + i, base, i, STRICT);
      else store(STR, fd + i, base, i, STRICT | (i + 4 < bytes || (back && !before) ? MORE : 0));
    }
    if (back && !before) emit(ADDI, base, base, 0, by);
    t.cost = 1 + bytes / 4;
    return 1;
  }
  if (w & 16) {
    const u32 to = wide ? FLOAT((w >> 15 & 30) | (w >> 21 & 1)) : fn;
    if (w >> 28 == 0xf) return 0;
    if (!(kind >> 2) && (wide || !(kind & 2))) emit(MOV, loads ? r : to, loads ? to : r, 0, 0);
    else if (!wide && (w >> 21 & 7) == 7 && n == 1) {
      if (loads && r == PC) {
        needs_flags();
        emit(FLAGS_OF_FLOATS, 0, 0, 0, 0);
        t.condition = NONE;
      } else {
        settle();
        emit(RARE, loads, r, 0, 0);
      }
    } else return 0;
    return 1;
  }
  if (!wide && w >> 28 == 0xe) {
    if (kind < 7 && !(kind == 4 && op) && kind != 1 && kind != 5 && !(kind == 2 && op)) {
      emit((u8[]){FMLA, 0, FMUL, FADD, FDIV, 0, FFMA}[kind] + (kind != 4 && op), fd, fn, fm, 0);
      t.cost = kind == 4 ? 14 : kind == 0 || kind == 6 ? 3 : 1;
      return 1;
    }
    if (kind == 7) {
      if (!op && !upper) return emit(LI, fd, 0, 0, small_constant(w)), 1;
      if (op && n == 0) return upper ? emit(ANDI, fd, fm, 0, 0x7fffffff) : emit(MOV, fd, fm, 0, 0), 1;
      if (op && n == 1 && !upper) return emit(EORI, fd, fm, 0, 0x80000000), 1;
      if (op && n == 1) return emit(FSQRT, fd, 0, fm, 0), t.cost = 14, 1;
      if (op && n == 8) return emit(upper ? I2F : U2F, fd, 0, fm, 0), 1;
      if (op && n >> 1 == 6 && upper) return emit(n & 1 ? F2I : F2U, fd, 0, fm, 0), 1;
      if (op && n >> 1 == 2) return settle(), emit(FCMP, 0, fd, n & 1 ? ZERO : fm, 0), 1;
    }
  }
  if (w >> 28 == 0xf && !(kind & 4)) needs_flags(); // VSEL looks at them
  if (!has_fp(w)) return 0;
  settle();
  emit(FLOATING, 0, 0, 0, w);
  t.cost = kind == 4 ? 14 : 1;
  return 1;
}

static void broad(u32 w) {
  const u32 which = w >> 25 & 15, coprocessor = w >> 8 & 15;
  u32 ok = 0;
  if (!chip.model) ok = which > 7 && which < 12 && w & 0x8000 && control(w);
  else if (which == 4) ok = several(w);
  else if (which == 5) ok = with_register(w);
  else if (which < 8 || which > 13) {
    if (coprocessor >> 1 != 5 ? !(chip.coprocessors >> coprocessor & 1) : !chip.floats) ok = 0;
    else if (coprocessor >> 1 == 5) ok = floating(w);
    else {
      needs_flags();
      emit(COPROCESSOR, t.it ? 1 : 0, 0, HERE, w);
      t.condition = NONE;
      ok = 1;
    }
  } else if (which < 12) ok = w & 0x8000 ? control(w) : which & 1 ? with_plain_constant(w) : with_constant(w);
  else if (which == 12) ok = single(w);
  else ok = w >> 24 & 1 ? multiply(w) : by_register(w);
  if (!ok) undefined(UNDEFINED);
}

// ---- Blocks

// Conditional instructions: an Op in front of them skips them, unless the condition holds. The next one can share it, if it has the same condition and
// no flag has changed.
static void close_skip(void) {
  if (!t.skip) return;
  t.skip->imm = o - t.skip - 1;
  t.skip = 0;
  t.barrier = o;
}

static COLD Op *translate(u32 n, u32 pc, const u32 begin) {
  if (stale || used_blocks == MAX_BLOCKS || used_ops + ROOM > MAX_OPS) forget_blocks();
  costs = cost();
  __builtin_memset(&t, 0, sizeof t);
  t.core = n;
  t.pc = t.next = pc;
  t.first = t.barrier = o = ops + used_ops;
  t.nz = t.condition = NONE;
  t.it = begin;
  if (begin) emit(LI, AT(it), 0, 0, 0);

  while (!t.ended) {
    const u16 *p = code_at(t.next);
    t.at = t.next;
    t.cost = 1;
    if (!p || ((o - t.first > LONGEST || t.cycles > 160 || t.at - t.pc > 480) && !t.it)) {
      if (!p && t.at == t.pc) return 0;
      t.cost = 0;
      jump(t.at); // goes on in the next block
      break;
    }
    took(p);
    u32 h = *p;
    t.next = t.at + 2;
    if (is_long(h)) {
      const u16 *q = code_at(t.next);
      if (!q) return 0;
      took(q);
      h = h << 16 | *q;
      t.next += 2;
    }

    const u32 it = t.it;
    if (it) {
      const u32 cond = it >> 4;
      if (cond != t.condition) close_skip();
      if (!t.skip && cond < 14) {
        needs_flags();
        t.skip = o;
        t.condition = cond;
        emit(SKIP_EQ + cond, 0, 0, 0, 0);
      }
    }
    if (h >> 16) broad(h);
    else narrow(h);
    t.cycles += t.cost;
    if (!it) continue;
    t.it = later(it);
    if (t.ended && t.skip) t.ended = 0, t.condition = NONE, close_skip(); // if it was skipped, the program goes on behind it
    if (!t.it) close_skip();
  }

  Op *first = t.first;
  used_ops = o - ops;
  blocks[used_blocks++] = (Block){pc, begin, first, heads[HASH(pc)]};
  heads[HASH(pc)] = used_blocks;
  return first;
}

static Op *find(u32 n, u32 pc, u32 it) {
  if (!stale)
    for (u32 i = heads[HASH(pc)]; i; i = blocks[i - 1].next)
      if (blocks[i - 1].pc == pc && blocks[i - 1].it == it) return blocks[i - 1].ops;
  return translate(n, pc, it);
}

// ---- Does the program only wait? -------------------------------------------------------------

// If the program comes back to the same place with the same registers, has changed nothing in memory, and has read nothing that changes by itself,
// then it goes on like this until an interrupt comes or the page changes something. So the time up to then can pass at once.

#define WATCHED (AT(s) / 4)
static struct {
  const Op *at; // the load that has asked
  u32 value, others, since;
  u32 r[WATCHED + 32];
} seen[CORES];
static u32 altered; // something in memory is different now. Below seen.r[13] on the stack it doesn't count: what is there belongs to functions that are over
static u32 looking; // idles() is at work

enum { PATIENCE = 400 }; // cycles. Shorter waits are not worth the effort

static u32 watched(const Core *c) { return c->control & FPCA ? WATCHED + 32 : WATCHED; }

static u32 is_back(u32 n) {
  const Core *c = &cores[n];
  u32 other = 0;
  for (u32 i = 0; i < watched(c); i++) other |= c->r[i] ^ seen[n].r[i];
  return !other;
}

static void remember(u32 n) {
  const Core *c = &cores[n];
  for (u32 i = 0; i < watched(c); i++) seen[n].r[i] = c->r[i];
  chip.touched = altered = looked = 0;
}

// The program has read a register of the chip or a clock. Is this a loop that asks again and again?
static u32 polls(u32 n, const Op *at, u32 value) {
  Core *c = &cores[n];
  if (!(chip.touched | altered)) {
    if (at != seen[n].at && ++seen[n].others < 8) return 0;
    if (at == seen[n].at && !looked && value == seen[n].value && is_back(n)) return 1;
    if (at == seen[n].at && looked) {
      seen[n].others = 0;
      if (cycles_now() - seen[n].since > (c->burst ? c->burst : PATIENCE) && (i32)c->look > 0) c->look = 0, cut(); // idles() has to find out
      return 0;
    }
  }
  seen[n].at = at;
  seen[n].value = value;
  seen[n].others = 0;
  seen[n].since = cycles_now();
  remember(n);
  return 0;
}

// ---- Running -------------------------------------------------------------------------------

static u32 wrong; // the address that couldn't be read or written
enum { NOTHING_THERE = 1, NOT_ALIGNED, IS_OFF }; // for clock.fault

// The loads that `reads` doesn't settle: registers, addresses where nothing is, and those that are not a multiple of the size.
static COLD u32 load_hard(u32 n, const Op *by, u32 at, u32 size, u32 is_strict) {
  wrong = at;
  if (at & (size - 1)) {
    if (!chip.model || cores[n].ccr & 8 || is_strict) return clock.fault = NOT_ALIGNED;
    u32 value = 0;
    for (u32 i = 0; i < size; i++) value |= (load_any(n, at + i, 1) & 255) << i * 8;
    return value;
  }
  asked = 0;
  const u32 value = load_other(n, at, size);
  if (asked && !looking && polls(n, by, value) && clock.left > 0) clock.left = 0;
  return value;
}

static COLD void store_hard(u32 n, u32 at, u32 value, u32 size, u32 is_strict) {
  wrong = at;
  if (at & (size - 1)) {
    if (!chip.model || cores[n].ccr & 8 || is_strict) clock.fault = NOT_ALIGNED;
    else for (u32 i = 0; i < size; i++) store_any(n, at + i, value >> i * 8 & 255, 1);
    chip.touched = 1;
    return;
  }
  store_other(n, at, value, size);
}

// LDM and STM where the quick way doesn't work.
static COLD void many_hard(u32 n, const Op *by, u32 at, u32 mask, u32 stores) {
  Core *c = &cores[n];
  if (stores) {
    if (!trying) c->pc = pc_of(by, by->b);
    chip.touched = 1;
  }
  for (; mask && !clock.fault; mask &= mask - 1, at += 4) {
    u32 *r = &c->r[__builtin_ctz(mask)];
    if (stores) store_hard(n, at, *r, 4, 1);
    else if (reads[at >> PAGE] && !(at & 3)) *r = *(u32 *)(at + reads[at >> PAGE]);
    else {
      const u32 value = load_hard(n, by, at, 4, 1);
      if (!clock.fault) *r = value;
    }
  }
}

// Whether a conditional instruction runs. A trial ends where it would go another way than the round before.
static COLD u32 is_same_choice(u32 yes) {
  if (noting | trying) {
    if (used_choices == sizeof choices || (trying && choices[used_choices] != yes)) return 0;
    choices[used_choices++] = (u8)yes;
  }
  return 1;
}

static u32 differs(const Core *c, const u32 *memory, u32 mask) {
  u32 other = 0;
  for (; mask; mask &= mask - 1) other |= *memory++ ^ c->r[__builtin_ctz(mask)];
  return other;
}

// careful: this copy is for idles(). Its trials must not leave anything behind, neither in memory nor in the units of the chip, so they give up before.
INLINE void steps_on(const u32 n, const u32 careful) {
  Core *const c = &cores[n];
  Link *from = 0;  // the way here, to go straight on the next time
  u32 changed = 0; // what stores have changed in memory
  i32 left;
  u32 to;
  Op *o;

again:
  if (c->due) enter(n, c->due, c->pc), from = 0;
  if (c->stopped || c->sleeping) {
    turns[n].asleep = !!c->sleeping;
    if (c->stopped) page_halt(n), cut();
    altered |= changed;
    return;
  }
  if (stale) from = 0;
  {
    const u32 before = used_blocks;
    o = find(n, c->pc, c->it);
    if (!o) {
      fault(n, BUS_FAULT, BAD_FETCH, c->pc, c->pc);
      goto again;
    }
    if (from && used_blocks >= before) from->to = o;
    from = 0;
    if (!c->it) {
      fast[FAST(c->pc)].pc = c->pc | 1;
      fast[FAST(c->pc)].to = o;
    }
  }
  left = clock.left;

#define R(offset) (*(u32 *)((u8 *)c + (offset)))
#define F(offset) (*(float *)((u8 *)c + (offset)))
#define NEXT \
  o++;       \
  continue
#define SET(value)       \
  R(o->rd) = (value); \
  NEXT
#define SETF(value, x, y)                              \
  {                                                    \
    const u32 one = bits_of(x), two = bits_of(y);      \
    const float r = (value);                           \
    R(o->rd) = likely(r == r) ? bits_of(r) : no_number(one, two); \
    NEXT;                                              \
  }
#define A R(o->a)
#define B R(o->b)
#define IMM o->imm
#define FLAGS(result, carry, overflow) \
  c->n = c->z = (result);              \
  c->c = (carry);                      \
  c->v = (overflow)
#define GIVE_UP       \
  {                   \
    chip.touched = 1; \
    goto done;        \
  }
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
#define BRANCH(condition, yes)        \
  if (condition) {                    \
    left -= yes;                      \
    FOLLOW(o + 1);                    \
  }                                   \
  left -= o->rd;                      \
  FOLLOW(o + 2)

#define WHEN (IMM & 0xff) // cycles from the start of the block
#define NEAR (A + (u32)(IMM >> 16))
#define FAR (A + (B << (IMM >> 24)))
#define LOAD(address, type, size)                              \
  {                                                            \
    const u32 at = (address), by = reads[at >> PAGE];          \
    if (likely(by) && likely(!(at & (size - 1)))) {            \
      SET((u32) * (type *)(at + by));                          \
    }                                                          \
    altered |= changed;                                        \
    changed = 0;                                               \
    clock.left = left - WHEN;                                  \
    const u32 value = load_hard(n, o, at, size, IMM & STRICT); \
    left = clock.left + WHEN;                                  \
    if (unlikely(clock.fault)) goto failed;                    \
    SET((u32)(type)value);                                     \
  }
// counts: whether it matters for a program that only waits, see `altered`
#define STORE(address, type, size, counts)                     \
  {                                                            \
    const u32 at = (address), by = writes[at >> PAGE], value = R(o->rd); \
    if (careful && trying && (by ? at & (size - 1) || ((counts) && *(type *)(at + by) != (type)value) : !is_beside(at))) GIVE_UP \
    if (likely(by) && likely(!(at & (size - 1)))) {            \
      type *place = (type *)(at + by);                         \
      if (unlikely(code[(u32)place >> CHUNK])) {               \
        clock.left = left - WHEN;                              \
        changes((u32)place, size);                             \
        left = clock.left + WHEN;                              \
      }                                                        \
      if (counts) changed |= *place ^ (type)value;             \
      *place = (type)value;                                    \
      NEXT;                                                    \
    }                                                          \
    clock.left = left - WHEN;                                  \
    if (!trying) c->pc = pc_of(o, INDEX);                      \
    store_hard(n, at, value, size, IMM & STRICT);              \
    left = clock.left + WHEN;                                  \
    if (unlikely(clock.fault)) goto failed;                    \
    if (unlikely(c->due | c->stopped)) {                       \
      if (!(IMM & MORE)) {                                     \
        c->pc = after(pc_of(o, INDEX));                        \
        clock.left = left - WHEN - 1;                          \
        goto again;                                            \
      }                                                        \
      if (left > 0) clock.budget -= left, left = 0; /* at the end of this block, then */ \
    }                                                          \
    NEXT;                                                      \
  }
// The number of the instruction in the block: loads and stores with a second register have it elsewhere.
#define INDEX ((o->op >= STRR && o->op <= STRBR) || (o->op >= LDRR && o->op <= LDRSBR) || o->op == STREX ? (u32)IMM >> 16 & 0xff : o->b)

#define SHIFT_FLAGS(result, carry)    \
  c->n = c->z = (result);             \
  c->c = (carry)

  for (;;) {
    switch (o->op) {
      case ADD: SET(A + B);
      case ADDS: {
        const u32 x = A, y = B, r = x + y;
        FLAGS(r, r < x, (x ^ r) & (y ^ r));
        SET(r);
      }
      case ADDI: SET(A + IMM);
      case ADDIS: {
        const u32 x = A, y = IMM, r = x + y;
        FLAGS(r, r < x, (x ^ r) & (y ^ r));
        SET(r);
      }
      case SUB: SET(A - B);
      case SUBS: {
        const u32 x = A, y = B, r = x - y;
        FLAGS(r, x >= y, (x ^ y) & (x ^ r));
        SET(r);
      }
      case SUBI: SET(A - IMM);
      case SUBIS: {
        const u32 x = A, y = IMM, r = x - y;
        FLAGS(r, x >= y, (x ^ y) & (x ^ r));
        SET(r);
      }
      case RSBI: SET(IMM - A);
      case RSBIS: {
        const u32 x = IMM, y = A, r = x - y;
        FLAGS(r, x >= y, (x ^ y) & (x ^ r));
        SET(r);
      }
      case ADC: SET(A + B + c->c);
      case ADCS: {
        const u32 x = A, y = B;
        const u64 all = (u64)x + y + c->c;
        const u32 r = (u32)all;
        FLAGS(r, (u32)(all >> 32), (x ^ r) & (y ^ r));
        SET(r);
      }
      case SBC: SET(A + ~B + c->c);
      case SBCS: {
        const u32 x = A, y = ~B;
        const u64 all = (u64)x + y + c->c;
        const u32 r = (u32)all;
        FLAGS(r, (u32)(all >> 32), (x ^ r) & (y ^ r));
        SET(r);
      }
      case LSLI: SET(A << IMM);
      case LSLIS: {
        const u32 x = A, r = x << IMM;
        SHIFT_FLAGS(r, x >> (32 - IMM) & 1);
        SET(r);
      }
      case LSRI: SET((u32)((u64)A >> IMM));
      case LSRIS: {
        const u32 x = A, r = (u32)((u64)x >> IMM);
        SHIFT_FLAGS(r, x >> (IMM - 1) & 1);
        SET(r);
      }
      case ASRI: SET((u32)((i64)(i32)A >> IMM));
      case ASRIS: {
        const u32 x = A, r = (u32)((i64)(i32)x >> IMM);
        SHIFT_FLAGS(r, x >> (IMM - 1) & 1);
        SET(r);
      }
      case RORI: SET(ROR(A, IMM));
      case RORIS: {
        const u32 x = A, r = ROR(x, IMM);
        SHIFT_FLAGS(r, r >> 31);
        SET(r);
      }
      case RRX: SET(A >> 1 | c->c << 31);
      case RRXS: {
        const u32 x = A, r = x >> 1 | c->c << 31;
        SHIFT_FLAGS(r, x & 1);
        SET(r);
      }
      case LSL: SET((B & 255) > 31 ? 0 : A << (B & 31));
      case LSLS: {
        const u32 x = A, by = B & 255, r = by > 31 ? 0 : x << by;
        SHIFT_FLAGS(r, !by ? c->c : by > 32 ? 0 : x >> (32 - by) & 1);
        SET(r);
      }
      case LSR: SET((B & 255) > 31 ? 0 : A >> (B & 31));
      case LSRS: {
        const u32 x = A, by = B & 255, r = by > 31 ? 0 : x >> by;
        SHIFT_FLAGS(r, !by ? c->c : by > 32 ? 0 : x >> (by - 1) & 1);
        SET(r);
      }
      case ASR: SET((u32)((i32)A >> ((B & 255) > 31 ? 31 : B & 31)));
      case ASRS: {
        const u32 x = A, by = B & 255, r = (u32)((i32)x >> (by > 31 ? 31 : by));
        SHIFT_FLAGS(r, !by ? c->c : (u32)((i32)x >> (by > 31 ? 31 : by - 1)) & 1);
        SET(r);
      }
      case ROR_: SET(ROR(A, B));
      case RORS: {
        const u32 x = A, by = B & 255, r = ROR(x, by);
        SHIFT_FLAGS(r, by ? r >> 31 : c->c);
        SET(r);
      }

      case LI: SET(IMM);
      case MOV: SET(A);
      case ADDL: SET(A + (B << IMM));
      case AND: SET(A & B);
      case ANDI: SET(A & IMM);
      case ORR: SET(A | B);
      case ORRI: SET(A | IMM);
      case EOR: SET(A ^ B);
      case EORI: SET(A ^ IMM);
      case BIC: SET(A & ~B);
      case ORN: SET(A | ~B);
      case MOVT: SET((R(o->rd) & 0xffff) | (u32)IMM);
      case BFI: SET((R(o->rd) & ~IMM) | (A << o->b & IMM));
      case UBFX: SET(A >> o->b & IMM);
      case SBFX: SET((u32)((i32)(A << o->b) >> IMM));
      case MUL: SET(A * B);
      case MLA: SET(A * B + R(IMM));
      case MLS: SET(R(IMM) - A * B);
#define LONG(value)                 \
  {                                 \
    const u64 all = (u64)(value);   \
    R(IMM) = (u32)(all >> 32);      \
    SET((u32)all);                  \
  }
#define BEFORE ((u64)R(IMM) << 32 | R(o->rd))
      case UMULL: LONG((u64)A * B)
      case SMULL: LONG((i64)(i32)A * (i32)B)
      case UMLAL: LONG(BEFORE + (u64)A * B)
      case SMLAL: LONG(BEFORE + (u64)((i64)(i32)A * (i32)B))
      case UDIV: SET(B ? A / B : 0);
      case SDIV: SET(!B ? 0 : B == ~0u ? -A : (u32)((i32)A / (i32)B));
      case SXTB: SET((u32)(i8)B);
      case SXTH: SET((u32)(i16)B);
      case UXTB: SET(B & 0xff);
      case UXTH: SET(B & 0xffff);
      case REV: SET(__builtin_bswap32(B));
      case REV16: SET(ROR(__builtin_bswap32(B), 16));
      case REVSH: SET((u32)(i16)__builtin_bswap16((u16)B));
      case RBIT: SET(__builtin_bitreverse32(B));
      case CLZ: SET(B ? (u32)__builtin_clz(B) : 32);
      case READ_: SET(read_special(c, IMM));
      case ABOUT: SET(about(c, A));

      case LDR: LOAD(NEAR, u32, 4)
      case LDRH: LOAD(NEAR, u16, 2)
      case LDRSH: LOAD(NEAR, i16, 2)
      case LDRB: LOAD(NEAR, u8, 1)
      case LDRSB: LOAD(NEAR, i8, 1)
      case LDRR: LOAD(FAR, u32, 4)
      case LDRHR: LOAD(FAR, u16, 2)
      case LDRSHR: LOAD(FAR, i16, 2)
      case LDRBR: LOAD(FAR, u8, 1)
      case LDRSBR: LOAD(FAR, i8, 1)
      case LDRA: {
        const u32 at = IMM, by = reads[at >> PAGE];
        if (likely(by) && likely(!(at & 3))) {
          SET(*(u32 *)(at + by));
        }
        altered |= changed;
        changed = 0;
        clock.left = left - o->a;
        const u32 value = load_hard(n, o, at, 4, 0);
        left = clock.left + o->a;
        if (unlikely(clock.fault)) goto failed;
        SET(value);
      }
      case LDREX: {
        const u32 size = (u32)IMM >> 16;
        if (unlikely((wrong = A) & (size - 1))) clock.fault = NOT_ALIGNED;
        const u32 value = clock.fault ? 0 : load_exclusive(n, wrong, size);
        if (unlikely(clock.fault)) goto failed;
        SET(value);
      }
      case STREX: {
        const u32 size = (u32)IMM >> 24;
        if (careful && trying) GIVE_UP
        clock.left = left - WHEN;
        if (unlikely((wrong = A) & (size - 1))) clock.fault = NOT_ALIGNED;
        if (!trying) c->pc = pc_of(o, INDEX);
        const u32 failed = clock.fault ? 0 : store_exclusive(n, wrong, B, size);
        left = clock.left + WHEN;
        if (unlikely(clock.fault)) goto failed;
        changed |= !failed;
        SET(failed);
      }

      case FADD: SETF(F(o->a) + F(o->b), F(o->a), F(o->b))
      case FSUB: SETF(F(o->a) - F(o->b), F(o->a), F(o->b))
      case FMUL: SETF(F(o->a) * F(o->b), F(o->a), F(o->b))
      case FDIV: SETF(F(o->a) / F(o->b), F(o->a), F(o->b))
      case FMLA: {
        const float x = F(o->a), y = F(o->b), product = x * y, p = product == product ? product : as_float(no_number(bits_of(x), bits_of(y)));
        SETF(F(o->rd) + p, F(o->rd), p)
      }
      case FMLS: {
        const float x = F(o->a), y = F(o->b), product = x * y, p = as_float((product == product ? bits_of(product) : no_number(bits_of(x), bits_of(y))) ^ 0x80000000);
        SETF(F(o->rd) + p, F(o->rd), p)
      }
      case FFMA: R(o->rd) = fused(A, B, R(o->rd)); NEXT;
      case FFMS: R(o->rd) = fused(A ^ 0x80000000, B, R(o->rd)); NEXT;
      case FSQRT: SETF(__builtin_sqrtf(F(o->b)), F(o->b), F(o->b))
      case I2F: F(o->rd) = (float)(i32)B; NEXT;
      case U2F: F(o->rd) = (float)B; NEXT;
      case F2I: SET((u32)__builtin_wasm_trunc_saturate_s_i32_f32(F(o->b)));
      case F2U: SET(__builtin_wasm_trunc_saturate_u_i32_f32(F(o->b)));
      case FCMP: c->fpscr = (c->fpscr & 0x0fffffff) | compared(F(o->a), F(o->b)); NEXT;
      case FLOATS_ON:
        if (unlikely(!(c->cpacr >> 20 & 3))) {
          clock.fault = IS_OFF;
          goto failed;
        }
        c->control |= FPCA;
        NEXT;
      case FLAGS_OF_FLOATS: set_flags(c, c->fpscr); NEXT;
      case FLOATING: fp(c, IMM); NEXT;
      case RARE:
        if (IMM) dsp(c, IMM);
        else if (o->rd) A = c->fpscr;
        else c->fpscr = A;
        NEXT;

      case NZ: c->n = c->z = A; NEXT;
      case STR: STORE(NEAR, u32, 4, 1)
      case STRH: STORE(NEAR, u16, 2, 1)
      case STRB: STORE(NEAR, u8, 1, 1)
      case PUT: STORE(NEAR, u32, 4, at >= seen[n].r[13])
      case STRR: STORE(FAR, u32, 4, 1)
      case STRHR: STORE(FAR, u16, 2, 1)
      case STRBR: STORE(FAR, u8, 1, 1)
      case LDM: case STM: {
        const u32 bytes = o->rd & 0x7c, at = o->rd & 1 ? A - bytes : A, end = o->rd & 1 ? at : at + bytes, stores = o->op == STM;
        const u32 by = (stores ? writes : reads)[at >> PAGE];
        u32 mask = (u32)IMM >> 16;
        if (likely(by) && likely(!(at & 3)) && likely((at ^ (at + bytes - 4)) >> PAGE == 0) && likely(!stores || !(code[(at + by) >> CHUNK] | code[(at + by + bytes - 4) >> CHUNK]))) {
          u32 *p = (u32 *)(at + by);
          if (stores) {
            const u32 counts = o->a != SP || at >= seen[n].r[13];
            if (careful && trying && counts && differs(c, p, mask)) GIVE_UP
            u32 other = 0;
            for (; mask; mask &= mask - 1, p++) {
              const u32 value = c->r[__builtin_ctz(mask)];
              other |= *p ^ value;
              *p = value;
            }
            if (counts) changed |= other;
            if (o->rd & 2) A = end;
          } else {
            if (o->rd & 2) A = end;
            for (; mask; mask &= mask - 1) c->r[__builtin_ctz(mask)] = *p++;
          }
          NEXT;
        }
        if (careful && trying && stores) GIVE_UP
        altered |= changed;
        changed = 0;
        clock.left = left - WHEN;
        many_hard(n, o, at, mask, stores);
        left = clock.left + WHEN;
        if (unlikely(clock.fault)) goto failed;
        if (o->rd & 2) A = end;
        NEXT;
      }
      case COPROCESSOR:
        if (unlikely(!(c->cpacr >> ((u32)IMM >> 8 & 15) * 2 & 3))) {
          clock.fault = IS_OFF;
          goto failed;
        }
        clock.left = left;
        c->pc = pc_of(o, o->b);
        page_coprocessor(n, IMM);
        left = clock.left;
        chip.touched = 1;
        if (unlikely(c->due | c->stopped)) {
          if (!o->rd) {
            c->pc = after(pc_of(o, o->b));
            goto again;
          }
          if (left > 0) clock.budget -= left, left = 0;
        }
        NEXT;

#define X(name, test)  \
  case SKIP_##name: {   \
    const u32 yes = (test); \
    if (careful && !is_same_choice(yes)) GIVE_UP \
    if (!yes) o += IMM; \
    NEXT;              \
  }
      CONDITIONS(X)
#undef X
#define X(name, test) \
  case B_##name: BRANCH(test, o->b)
      CONDITIONS(X)
#undef X
#define X(name, test)                                   \
  case CMP_##name: {                                    \
    const u32 x = A, y = B, r = x - y;                  \
    FLAGS(r, x >= y, (x ^ y) & (x ^ r));                \
    BRANCH(test, IMM)                                   \
  }
      COMPARISONS(X)
#undef X
#define X(name, test)                                   \
  case CMPI_##name: {                                   \
    const u32 x = A, y = IMM, r = x - y;                \
    FLAGS(r, x >= y, (x ^ y) & (x ^ r));                \
    BRANCH(test, o->b)                                  \
  }
      COMPARISONS(X)
#undef X
      case BZ: { const u32 x = c->n = c->z = A; BRANCH(x == 0, o->b) }
      case BNZ: { const u32 x = c->n = c->z = A; BRANCH(x != 0, o->b) }
      case BN: { const u32 x = c->n = c->z = A; BRANCH((i32)x < 0, o->b) }
      case BP: { const u32 x = c->n = c->z = A; BRANCH((i32)x >= 0, o->b) }
      case CBZ: BRANCH(A == 0, o->b)
      case CBNZ: BRANCH(A != 0, o->b)
      case CALL:
        c->r[14] = IMM;
        // fall through
      case JUMP:
        left -= o->b;
        FOLLOW(o + 1)
      case CALL_TO:
        to = A;
        c->r[14] = IMM;
        goto go;
      case GO:
        to = A;
      go:
        left -= o->b;
        if (likely(fast[FAST(to)].pc == to)) {
          if (unlikely(left <= 0)) {
            c->pc = to & ~1u;
            goto out;
          }
          o = fast[FAST(to)].to;
          continue;
        }
        clock.left = left;
        if (to >> 24 == 0xff && c->ipsr) resume(n, to);
        else if (to & 1) c->pc = to & ~1u;
        else fault(n, USAGE_FAULT, NOT_THUMB, to, to);
        if (clock.left <= 0) goto done; // also if a handler is due: an interrupt that nobody clears comes back for ever
        goto again;
      case CHANGE:
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc;
        special(n, IMM & 0xff, (u32)IMM >> 8, A);
        chip.touched = 1;
        left = clock.left;
        if (c->due) goto again;
        FOLLOW(o + 1)
      case SLEEP:
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc;
        if (o->a == 2 && c->event) {
          c->event = 0;
          FOLLOW(o + 1)
        }
        c->sleeping = o->a;
        chip.touched = 1;
        pick(n);
        goto again;
      case SERVICE:
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc;
        if (group_of(c, c->priority[SVCALL]) < running(c, 1)) enter(n, SVCALL, c->pc);
        else fault(n, USAGE_FAULT, 0, c->pc - 2, 0);
        goto again;
      case BREAK:
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc - 2;
        c->stopped = BROKE | (u32)IMM << 8;
        goto again;
      case FAULT:
        left -= o->b;
        clock.left = left;
        c->pc = ((Link *)(o + 1))->pc;
        fault(n, o->a, IMM, c->pc, 0);
        goto again;
      default: __builtin_unreachable();
    }

  failed: { // a load or store that didn't work
    const u32 kind = clock.fault, pc = pc_of(o, INDEX);
    clock.fault = 0;
    if (careful && trying) GIVE_UP
    clock.left = left - (o->op == LDRA ? o->a : o->op == COPROCESSOR ? 0 : WHEN) - 1;
    c->pc = pc;
    if (kind == IS_OFF) fault(n, USAGE_FAULT, NO_COPROCESSOR, pc, 0);
    else if (kind == NOT_ALIGNED) fault(n, USAGE_FAULT, UNALIGNED, pc, wrong);
    else fault(n, BUS_FAULT, BAD_ACCESS, pc, wrong);
    goto again;
  }
  }

out:
  clock.left = left;
done:
  altered |= changed;
}

// One copy for each core, so that the compiler knows where the registers are.
static __attribute__((noinline)) void steps_first(void) { steps_on(0, 0); }
static __attribute__((noinline)) void steps_second(void) { steps_on(1, 0); }
static __attribute__((noinline)) void steps_carefully(u32 n) { steps_on(n, 1); }
static void steps(u32 n) {
  if (n) steps_second();
  else steps_first();
}

// ---- Turns ---------------------------------------------------------------------------------

// Cycles until the tick timer interrupts, after tick().
static u32 until_tick(const Core *c) {
  if ((c->tick & 3) != 3 || !c->reload) return NEVER;
  const u64 cycles = (u64)(c->reload + 1 - c->tick_steps) * tick_unit(c) - (cycles_now() - c->tick_from);
  return cycles < NEVER ? (u32)cycles : NEVER;
}

static u32 nap(u32 n) {
  tick(n);
  return until_tick(&cores[n]);
}

static void shorten(u32 most) {
  if ((i32)most < 0 || clock.left <= (i32)most) return;
  clock.budget -= clock.left - (i32)most;
  clock.left = (i32)most;
}

// One round of a loop: from here, block by block, until the program is at `pc` again, with the stack as it is then. way: the blocks that a trial has to
// take, or where to note them. A trial also ends behind the last of them, because the program has left the loop there, and what comes next can't be put back.
// Returns how many they were, or 0 if it goes elsewhere or something has happened that can't be put back.
#define LONGEST_ROUND 128
static u32 way[LONGEST_ROUND], way_length;

static u32 goes_round(u32 n, u32 pc, u32 sp, u32 most) {
  const Core *c = &cores[n];
  const u32 from = cycles_now();
  used_choices = 0;
  for (u32 i = 0; i < LONGEST_ROUND && cycles_now() - from <= most; i++) {
    if (trying && (i == way_length || way[i] != c->pc)) return 0;
    way[i] = c->pc;
    steps_carefully(n);
    if (chip.touched || c->sleeping || c->stopped) return 0;
    if (c->pc == pc && c->r[13] == sp) return way_length = i + 1;
  }
  return 0;
}

// Where a loop is compared with the round before: in its outermost function, because what the others have on the stack is over then.
static struct { u32 pc, sp; } place[CORES];

static u32 find_place(u32 n, u32 most) {
  const Core *c = &cores[n];
  const u32 blocks = goes_round(n, c->pc, c->r[13], most);
  if (!blocks) return 0;
  place[n].pc = c->pc;
  place[n].sp = c->r[13];
  for (u32 i = 0; i < blocks; i++) { // the same way once more
    steps_carefully(n);
    if (chip.touched || c->sleeping || c->stopped) return 0;
    if (c->r[13] > place[n].sp) place[n].pc = c->pc, place[n].sp = c->r[13];
  }
  return 1;
}

// Many programs also look at the clock while they wait, to give up after some time, or to do something every second. So one more round is tried much later.
// If it takes the same way, all the rounds before it would have done so too, and the time up to there can pass. If not, everything is put back.
// Returns how many cycles have passed like this.
static i32 tries_later(u32 n, i32 most, u32 round) {
  Core *c = &cores[n];
  const i32 budget = clock.budget, left = clock.left;
  const double latest = times.latest;
  const u32 count = watched(c), tick_from = c->tick_from, tick_steps = c->tick_steps, tick = c->tick;
  static u32 after[WATCHED + 32];
  for (u32 i = 0; i < count; i++) after[i] = c->r[i];
  trying = 1;
  i32 skip = most - 2 * (i32)round;
  for (; skip >= 4 * (i32)round; skip /= 4) {
    clock.budget += skip;
    if (goes_round(n, place[n].pc, place[n].sp, 2 * round)) {
      // A register that has gone on by the same step as before, although so much more time has passed, counts the rounds. They all have to run then.
      u32 is_count = 0;
      for (u32 i = 0; i < count; i++) is_count |= after[i] != seen[n].r[i] && c->r[i] - after[i] == after[i] - seen[n].r[i];
      if (!is_count) break;
    }
    for (u32 i = 0; i < count; i++) c->r[i] = after[i];
    c->pc = place[n].pc;
    c->tick_from = tick_from;
    c->tick_steps = tick_steps;
    c->tick = tick;
    clock.budget = budget;
    clock.left = left;
    times.latest = latest;
    chip.touched = 0;
  }
  trying = 0;
  return skip >= 4 * (i32)round ? skip : 0;
}

// Does the program only wait? Then lets the time pass, at most up to the end of this stretch. It has to run a little further to find out.
static u32 idles(u32 n) {
  i32 later = clock.left;
  u32 yes = 0;
  clock.budget -= later; // one block at a time
  clock.left = 0;
  looking = 1;
  seen[n].at = 0;
  chip.touched = 0;
  if (place[n].pc ? goes_round(n, place[n].pc, place[n].sp, (u32)later) : find_place(n, (u32)later) && goes_round(n, place[n].pc, place[n].sp, (u32)later)) {
    remember(n);
    noting = 1;
    used_answers = 0;
    const u32 from = cycles_now();
    const u32 blocks = goes_round(n, place[n].pc, place[n].sp, (u32)later);
    noting = 0;
    if (blocks && !altered && !looked && is_back(n)) {
      yes = 1;
      if (later + clock.left > 0) clock.left = -later;
    } else if (blocks && !altered && looked) {
      yes = 1;
      later -= tries_later(n, later + clock.left, cycles_now() - from);
    }
  }
  if (!yes) place[n].pc = 0;
  looking = 0;
  if (!chip.touched) clock.budget += later, clock.left += later; // else the page may have something to do earlier now
  return yes;
}

// How long to run before looking whether the program only waits.
enum { SOON = 2048, LATE = 0x10000 };

static void go(u32 n) {
  Core *c = &cores[n];
  tick(n);
  shorten(until_tick(c));
  if ((i32)c->look <= 0) {
    u32 waited = place[n].pc, yes = idles(n);
    if (yes && c->ipsr == HARD_FAULT && !looked) c->stopped = CRASHED, page_halt(n); // the usual handler goes round in circles
    while (yes && clock.left > 0) waited = 1, yes = idles(n); // perhaps only a part of the time could pass at once
    if (yes) c->burst = c->look = 0; // the next stretch begins in the same loop
    else if (waited) c->burst = 0, c->look = PATIENCE; // the wait is over, and often the next one begins soon
    else {
      c->burst = c->burst ? (c->burst < LATE ? c->burst * 2 : LATE) : SOON;
      c->look = c->burst;
    }
    if (clock.left <= 0) return;
  }
  shorten(c->look);
  const u32 before = cycles_now();
  steps(n);
  c->look -= cycles_now() - before;
}

// ---- For the page --------------------------------------------------------------------------

// A reset. vectors: where the program has its table of handlers. Stack pointer and first instruction come from there. The first processor can also
// restart the second one while it runs itself.
EXPORT void start(u32 n, u32 vectors) {
  Core *c = &cores[n];
  __builtin_memset(c, 0, sizeof *c);
  c->enabled[0] = 0xffff;
  c->ccr = 0x200;
  c->vectors = vectors;
  c->r[13] = load_any(n, vectors, 4) & ~3u;
  c->r[14] = ~0u;
  c->pc = load_any(n, vectors + 4, 4) & ~1u;
  clock.fault = 0;
  seen[n].at = 0;
  if (!n) locks = 0;
  turns[n].on = 1;
  turns[n].ahead = 0;
  wake(n);
  outdated();
}

EXPORT void *at_registers(u32 n) { return cores[n].r; } // the first 15, for coprocessors

// Numbers for the debugger and for arm.js: 0 to 15 the registers, 16 the flags, 17 and 18 the two stack pointers, 19 the exception that is running,
// 20 CONTROL, 21 the table of handlers, 22 PRIMASK, 32 to 63 the floating point registers. What went wrong: 24 why it has stopped, 25 to 27 the latest
// fault with its instruction, its address, and its bits.
EXPORT u32 get(u32 n, u32 reg) {
  Core *c = &cores[n];
  if (reg < 15) return c->r[reg];
  if (reg - 32 < 32) return c->s[reg - 32];
  switch (reg) {
    case 15: return c->pc;
    case 16: return status(c);
    case 17: case 18: return *stack_pointer(c, reg - 17);
    case 19: return c->ipsr;
    case 20: return c->control;
    case 21: return c->vectors;
    case 22: return c->primask;
    case 24: return c->stopped;
    case 25: return c->crash_pc;
    case 26: return c->crash_at;
    case 27: return c->crash_bits;
  }
  return 0;
}

EXPORT void set(u32 n, u32 reg, u32 value) {
  Core *c = &cores[n];
  if (reg < 15) c->r[reg] = value;
  else if (reg - 32 < 32) c->s[reg - 32] = value;
  else if (reg == 15) c->pc = value & ~1u;
  else if (reg == 16) set_status(c, value);
  else if (reg == 17 || reg == 18) *stack_pointer(c, reg - 17) = value & ~3u;
  else if (reg == 21) c->vectors = value;
  else if (reg == 24) c->stopped = value;
  else if (reg == 28) c->cpacr = value;
}
