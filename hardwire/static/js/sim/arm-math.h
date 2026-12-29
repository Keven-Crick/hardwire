// What the less common instructions of arm.c calculate: floating point, and several small numbers in one register at once (DSP).
// w is always the whole instruction, its first half in the upper 16 bits.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

#define BITS(w, low, count) ((w) >> (low) & ((1u << (count)) - 1))
#define ROR(x, n) ((x) >> ((n) & 31) | (x) << (-(n) & 31))

static i32 half(u32 x, u32 upper) { return upper ? (i32)x >> 16 : (i16)x; }

// Limits x to a signed or unsigned number of so many bits, and notes in Q if it had to.
static i32 limit(Core *c, i64 x, u32 bits, u32 is_unsigned) {
  const i64 most = ((i64)1 << (is_unsigned ? bits : bits - 1)) - 1, least = is_unsigned ? 0 : -most - 1;
  if (x >= least && x <= most) return (i32)x;
  c->q = 1;
  return (i32)(x < least ? least : most);
}

// A sum of 32 bits that notes in Q if it didn't fit.
static u32 sum(Core *c, i64 x) {
  if (x != (i32)x) c->q = 1;
  return (u32)x;
}

// ---- Several numbers at once ---------------------------------------------------------------

// Adds or subtracts lanes of 8 or 16 bits. how: 0 plain, 1 limited, 2 halved, plus 4 for unsigned.
static u32 lanes(Core *c, u32 op, u32 how, u32 a, u32 b) {
  const u32 crosses = (op & 3) == 2, size = op & 3 ? 16 : 8, mask = (1u << size) - 1;
  u32 out = 0, ge = 0;
  for (u32 i = 0; i < 32; i += size) {
    u32 x = a >> i & mask, y = b >> (crosses ? 16 - i : i) & mask, minus = crosses ? (op == 2) == (i == 0) : op >> 2;
    i32 p = how & 4 ? (i32)x : (i32)(x << (32 - size)) >> (32 - size), q = how & 4 ? (i32)y : (i32)(y << (32 - size)) >> (32 - size);
    i32 r = minus ? p - q : p + q;
    if (!(how & 3) && (how & 4 && !minus ? r > (i32)mask : r >= 0)) ge |= (size == 16 ? 3u : 1u) << i / 8;
    if ((how & 3) == 1) {
      const i32 most = how & 4 ? (i32)mask : (i32)(mask >> 1), least = how & 4 ? 0 : -most - 1;
      r = r > most ? most : r < least ? least : r;
    }
    if ((how & 3) == 2) r >>= 1;
    out |= ((u32)r & mask) << i;
  }
  if (!(how & 3)) c->ge = ge;
  return out;
}

// Returns 0 if there is no such instruction.
static u32 dsp(Core *c, u32 w) {
  const u32 n = c->r[BITS(w, 16, 4)], m = c->r[BITS(w, 0, 4)], extra = BITS(w, 12, 4), low = BITS(w, 4, 4);
  const i64 a = extra == 15 ? 0 : (i32)c->r[extra];
  u32 *const d = &c->r[BITS(w, 8, 4)];
  const u32 shift = BITS(w, 12, 3) << 2 | BITS(w, 6, 2);

  if (w >> 20 == 0xeac) { // PKH: half of one, half of the other
    if (w & 0x20) *d = (n & 0xffff0000) | ((u32)((i32)m >> (shift ? shift : 31)) & 0xffff);
    else *d = (n & 0xffff) | ((m << shift) & 0xffff0000);
    return !(w & 0x10);
  }
  if (w >> 24 == 0xf3) { // SSAT, USAT and those for two halves
    const u32 is_unsigned = BITS(w, 23, 1), bits = BITS(w, 0, 5) + !is_unsigned;
    if (w & 1u << 21 && !shift) *d = ((u32)limit(c, half(n, 0), BITS(w, 0, 4) + !is_unsigned, is_unsigned) & 0xffff) | (u32)limit(c, half(n, 1), BITS(w, 0, 4) + !is_unsigned, is_unsigned) << 16;
    else *d = (u32)limit(c, w & 1u << 21 ? (i32)n >> shift : (i32)(n << shift), bits, is_unsigned);
    return 1;
  }
  if (w >> 24 == 0xfa) {
    const u32 op = BITS(w, 20, 4), kind = op & 7;
    if (extra != 15) return 0;
    if (op == 2 || op == 3) { // SXTAB16, UXTAB16
      const u32 x = ROR(m, BITS(w, 4, 2) * 8), first = BITS(w, 16, 4) == 15 ? 0 : n;
      const u32 lower = op == 2 ? (u32)(i8)x : x & 0xff, upper = op == 2 ? (u32)(i8)(x >> 16) : x >> 16 & 0xff;
      *d = ((first + lower) & 0xffff) | ((first >> 16) + upper) << 16;
      return low >> 3;
    }
    if (op < 8) return 0;
    if (low < 8) {
      if (kind == 3 || kind == 7 || (low & 3) == 3) return 0;
      *d = lanes(c, kind, low, n, m);
      return 1;
    }
    if (op == 8 && low < 12) { // QADD, QDADD, QSUB, QDSUB
      const i64 y = low & 1 ? limit(c, (i64)(i32)n * 2, 32, 0) : (i32)n;
      *d = (u32)limit(c, low & 2 ? (i32)m - y : (i32)m + y, 32, 0);
      return 1;
    }
    if (op == 10 && low == 8) { // SEL
      u32 mask = 0;
      for (u32 i = 0; i < 4; i++) mask |= (c->ge >> i & 1 ? 0xffu : 0) << i * 8;
      *d = (n & mask) | (m & ~mask);
      return 1;
    }
    return 0;
  }

  const u32 turned = low & 1 ? ROR(m, 16) : m, upper = low & 1;
  const i64 one = (i64)half(n, 0) * half(turned, 0), two = (i64)half(n, 1) * half(turned, 1), all = (i64)(i32)n * (i32)m;
  switch (BITS(w, 20, 4)) {
    case 1: *d = sum(c, (i64)half(n, low >> 1 & 1) * half(m, upper) + a); return low < 4;
    case 2: *d = sum(c, one + two + a); return low < 2;
    case 3: *d = sum(c, ((i64)(i32)n * half(m, upper) >> 16) + a); return low < 2;
    case 4: *d = sum(c, one - two + a); return low < 2;
    case 5: *d = (u32)((u64)((a << 32) + all + (upper ? 0x80000000ll : 0)) >> 32); return low < 2;
    case 6: *d = (u32)((u64)((a << 32) - all + (upper ? 0x80000000ll : 0)) >> 32); return low < 2;
    case 7: {
      u32 total = (u32)a;
      for (u32 i = 0; i < 32; i += 8) {
        const i32 apart = (i32)(n >> i & 255) - (i32)(m >> i & 255);
        total += (u32)(apart < 0 ? -apart : apart);
      }
      *d = total;
      return !low;
    }
    case 12: case 13: case 14: {
      u32 *const l = &c->r[extra];
      u64 x = (u64)*d << 32 | *l;
      if (BITS(w, 20, 4) == 14) {
        if (low != 6) return 0;
        x = (u64)n * m + *d + *l;
      } else if (BITS(w, 20, 4) == 12 && low >> 2 == 2) x += (u64)((i64)half(n, low >> 1 & 1) * half(m, upper));
      else if (low >> 1 == 6) x += (u64)(BITS(w, 20, 1) ? one - two : one + two);
      else return 0;
      *l = (u32)x;
      *d = (u32)(x >> 32);
      return 1;
    }
  }
  return 0;
}

// ---- Floating point ------------------------------------------------------------------------

INLINE float as_float(u32 bits) { return __builtin_bit_cast(float, bits); }
INLINE u32 bits_of(float x) { return __builtin_bit_cast(u32, x); }
INLINE double as_double(u64 bits) { return __builtin_bit_cast(double, bits); }
INLINE u64 bits_of_double(double x) { return __builtin_bit_cast(u64, x); }

// What comes out if a calculation has no result: one of its numbers, if that was no number already, else the usual one. Loud ones go first, and get quiet.
static u32 no_number(u32 x, u32 y) {
  const u32 x_is = x << 1 > 0xff000000u, y_is = y << 1 > 0xff000000u, x_loud = x_is && !(x & 0x400000), y_loud = y_is && !(y & 0x400000);
  if (!x_is && !y_is) return 0x7fc00000;
  return (x_loud || (x_is && !y_loud) ? x : y) | 0x400000;
}

static u64 no_double(u64 x, u64 y) {
  const u64 quiet = 1ull << 51;
  const u32 x_is = x << 1 > 0xffe0000000000000ull, y_is = y << 1 > 0xffe0000000000000ull, x_loud = x_is && !(x & quiet), y_loud = y_is && !(y & quiet);
  if (!x_is && !y_is) return 0x7ff8000000000000ull;
  return (x_loud || (x_is && !y_loud) ? x : y) | quiet;
}

// a * b + c, rounded once. A double holds the product exactly. The sum is first rounded so that its last bit says that something is missing. Then
// rounding it again to a float gives the right number.
static u32 fused(u32 a, u32 b, u32 c) {
  const double p = (double)as_float(a) * as_float(b), s = p + as_float(c), back = s - p, missing = (p - (s - back)) + (as_float(c) - back);
  const u64 bits = bits_of_double(s);
  if (s != s) return p == p || (c << 1 > 0xff000000u && !(c & 0x400000)) ? no_number(c, 0) : a << 1 > 0xff000000u || b << 1 > 0xff000000u ? no_number(c, no_number(a, b)) : 0x7fc00000;
  if (missing == 0 || missing != missing || bits & 1) return bits_of((float)s);
  return bits_of((float)as_double((missing > 0) == (s > 0) ? bits + 1 : bits - 1));
}

// The same for doubles, where the product is kept in two parts.
static double fused_double(double a, double b, double c) {
  const double p = a * b, k = 134217729.0;
  if (!(p - p == 0) || !(c - c == 0) || __builtin_fabs(a) > 1e290 || __builtin_fabs(b) > 1e290) return p + c;
  const double ah = a * k - (a * k - a), al = a - ah, bh = b * k - (b * k - b), bl = b - bh;
  const double rest = ((ah * bh - p) + ah * bl + al * bh) + al * bl, s = p + c, back = s - p;
  return s + ((p - (s - back)) + (c - back) + rest);
}

// What the comparison of two numbers puts into the flags.
static u32 compared(double x, double y) { return x == y ? 0x60000000u : x < y ? 0x80000000u : x > y ? 0x20000000u : 0x30000000u; }

// how: 0 to the nearest, halves away from 0; 1 to the nearest, halves to the even one; 2 up; 3 down; 4 towards 0.
static double rounded(double x, u32 how) {
  switch (how) {
    case 0: {
      const double down = __builtin_trunc(x);
      return __builtin_fabs(x - down) >= 0.5 ? down + __builtin_copysign(1, x) : __builtin_copysign(down, x);
    }
    case 1: return __builtin_rint(x);
    case 2: return __builtin_ceil(x);
    case 3: return __builtin_floor(x);
  }
  return __builtin_trunc(x);
}

// The rounding that the program has chosen.
static u32 chosen(const Core *c) { return (c->fpscr >> 22 & 3) + 1; }

static u32 to_whole(double x, u32 is_signed) { return is_signed ? (u32)__builtin_wasm_trunc_saturate_s_i32_f64(x) : __builtin_wasm_trunc_saturate_u_i32_f64(x); }

// Numbers with 16 bits.
static double from_half(u32 h) {
  const u32 exponent = h >> 10 & 31, digits = h & 0x3ff;
  const double x = exponent == 31 ? (digits ? as_double(0x7ff8000000000000ull | (u64)digits << 42) : __builtin_inf()) : exponent ? (0x400 + digits) * as_double((u64)(exponent + 1023 - 25) << 52) : digits * 0x1p-24;
  return h & 0x8000 ? -x : x;
}

static u32 to_half(double x) {
  const u32 sign = (u32)(bits_of_double(x) >> 48 & 0x8000);
  const double size = __builtin_fabs(x);
  if (x != x) return sign | 0x7e00 | (u32)(bits_of_double(x) >> 42 & 0x3ff);
  if (size >= 65520) return sign | 0x7c00;
  if (size < 0x1p-14) return sign | (u32)__builtin_rint(size * 0x1p24);
  const i32 exponent = (i32)(bits_of_double(size) >> 52) - 1023;
  return sign | ((u32)(exponent + 14) << 10) + (u32)__builtin_rint(size * as_double((u64)(1023 + 10 - exponent) << 52));
}

// The constant in a VMOV, as a float.
static u32 small_constant(u32 w) {
  const u32 x = BITS(w, 16, 4) << 4 | BITS(w, 0, 4);
  return x >> 7 << 31 | (x & 0x40 ? 0x3e000000u : 0x40000000u) | (x & 0x3f) << 19;
}

// All that isn't an Op of its own. Returns 0 if there is no such instruction.
static u32 fp(Core *c, u32 w) {
  const u32 wide = BITS(w, 8, 1), op = BITS(w, 6, 1), kind = BITS(w, 23, 1) << 2 | BITS(w, 20, 2), upper = BITS(w, 7, 1), what = BITS(w, 16, 4);
  const u32 single_d = BITS(w, 12, 4) << 1 | BITS(w, 22, 1), single_m = BITS(w, 0, 4) << 1 | BITS(w, 5, 1), single_n = BITS(w, 16, 4) << 1 | upper;
  u32 *const s = c->s;
  double *const doubles = (double *)c->s;
  if (wide && chip.floats < 2) return 0;
  double *const dd = &doubles[BITS(w, 12, 4)];
  const double x = wide ? doubles[BITS(w, 16, 4)] : as_float(s[single_n]), y = wide ? doubles[BITS(w, 0, 4)] : as_float(s[single_m]);
  const double z = wide ? *dd : as_float(s[single_d]);
  double r;

  // The bits of the two numbers that a calculation starts from
  const u32 n_bits = s[single_n], m_bits = s[single_m];
  const u64 n_wide = bits_of_double(doubles[BITS(w, 16, 4)]), m_wide = bits_of_double(doubles[BITS(w, 0, 4)]);

#define RESULT(value)                                                                                       \
  {                                                                                                         \
    r = (value);                                                                                            \
    if (wide) *dd = r == r ? r : as_double(no_double(n_wide, m_wide));                                       \
    else s[single_d] = r == r ? bits_of((float)r) : no_number(kind == 7 ? m_bits : n_bits, m_bits);         \
    return 1;                                                                                               \
  }

  if (w >> 28 == 0xf) { // those that came later: FPv5
    if (chip.model < 7) return 0;
    if (!(kind & 4)) { // VSEL
      static const u8 conditions[4] = {0, 6, 10, 12};
      const u32 f = status(c), cond = conditions[BITS(w, 20, 2)], is_z = f >> 30 & 1, is_ge = (f >> 31) == (f >> 28 & 1);
      if (op) return 0;
      RESULT((cond == 0 ? is_z : cond == 6 ? f >> 28 & 1 : cond == 10 ? is_ge : !is_z && is_ge) ? x : y);
    }
    if (kind == 4 && !wide && no_number(n_bits, m_bits) != 0x7fc00000 && (n_bits << 1 > 0xff000000u ? !(n_bits & 0x400000) : 0 || (m_bits << 1 > 0xff000000u && !(m_bits & 0x400000)))) {
      return s[single_d] = no_number(n_bits, m_bits), 1; // a loud one wins
    }
    if (kind == 4) RESULT(x != x ? y : y != y ? x : op ? (x < y || (x == y && __builtin_signbit(x)) ? x : y) : (x > y || (x == y && !__builtin_signbit(x)) ? x : y));
    if (kind == 7 && what >> 2 == 2 && op && !upper) RESULT(rounded(y, what & 3));
    if (kind == 7 && what >> 2 == 3 && op) return s[single_d] = to_whole(rounded(y, what & 3), upper), 1;
    return 0;
  }

  switch (kind) {
    case 0: if (wide) RESULT(op ? z - x * y : z + x * y); RESULT(op ? (float)z - (float)x * (float)y : (float)z + (float)x * (float)y);
    case 1: if (wide) RESULT(op ? -z - x * y : -z + x * y); RESULT(op ? -(float)z - (float)x * (float)y : -(float)z + (float)x * (float)y);
    case 2: if (wide) RESULT(op ? -(x * y) : x * y); RESULT(op ? -((float)x * (float)y) : (float)x * (float)y);
    case 3: if (wide) RESULT(op ? x - y : x + y); RESULT(op ? (float)x - (float)y : (float)x + (float)y);
    case 4: if (op) return 0; if (wide) RESULT(x / y); RESULT((float)x / (float)y);
    case 5: if (wide) RESULT(fused_double(op ? -x : x, y, -z)); return s[single_d] = fused(op ? n_bits ^ 0x80000000 : n_bits, m_bits, s[single_d] ^ 0x80000000), 1;
    case 6: if (wide) RESULT(fused_double(op ? -x : x, y, z)); return s[single_d] = fused(op ? n_bits ^ 0x80000000 : n_bits, m_bits, s[single_d]), 1;
  }
  if (!op) {
    if (upper) return 0;
    RESULT(as_float(small_constant(w)));
  }
  switch (what) {
    case 0: // VMOV, VABS
      if (wide) return s[BITS(w, 12, 4) * 2] = s[BITS(w, 0, 4) * 2], s[BITS(w, 12, 4) * 2 + 1] = s[BITS(w, 0, 4) * 2 + 1] & (upper ? 0x7fffffff : ~0u), 1;
      return s[single_d] = s[single_m] & (upper ? 0x7fffffff : ~0u), 1;
    case 1: // VNEG, VSQRT
      if (upper) { if (wide) RESULT(__builtin_sqrt(y)); RESULT(__builtin_sqrtf((float)y)); }
      if (wide) return s[BITS(w, 12, 4) * 2] = s[BITS(w, 0, 4) * 2], s[BITS(w, 12, 4) * 2 + 1] = s[BITS(w, 0, 4) * 2 + 1] ^ 0x80000000, 1;
      return s[single_d] = s[single_m] ^ 0x80000000, 1;
    case 2: RESULT(from_half(s[single_m] >> (upper ? 16 : 0) & 0xffff));
    case 3: {
      const u32 h = to_half(y);
      return s[single_d] = upper ? (s[single_d] & 0xffff) | h << 16 : (s[single_d] & 0xffff0000) | h, 1;
    }
    case 4: return c->fpscr = (c->fpscr & 0x0fffffff) | compared(z, y), 1;
    case 5: return c->fpscr = (c->fpscr & 0x0fffffff) | compared(z, 0), 1;
    case 6: if (chip.model < 7) return 0; RESULT(rounded(y, upper ? 4 : chosen(c)));
    case 7:
      if (!upper) { if (chip.model < 7) return 0; RESULT(rounded(y, chosen(c))); }
      if (wide) return s[single_d] = bits_of((float)y), 1;
      return chip.floats > 1 ? *dd = as_float(s[single_m]), 1 : 0;
    case 8: if (!wide) return s[single_d] = bits_of(upper ? (float)(i32)s[single_m] : (float)s[single_m]), 1; RESULT(upper ? (double)(i32)s[single_m] : (double)s[single_m]);
    case 12: case 13: return s[single_d] = to_whole(upper ? y : rounded(y, chosen(c)), what & 1), 1;
    case 10: case 11: case 14: case 15: { // numbers with a fixed point
      const u32 size = upper ? 32 : 16, places = size - (BITS(w, 0, 4) << 1 | BITS(w, 5, 1)), is_unsigned = what & 1;
      const double one = as_double((u64)(1023 + places) << 52);
      if (places > 32) return 0;
      if (what < 12) {
        const u32 from = wide ? s[BITS(w, 12, 4) * 2] : s[single_d];
        RESULT((size == 16 ? (is_unsigned ? (double)(u16)from : (i16)from) : is_unsigned ? (double)from : (i32)from) / one);
      }
      double scaled = z * one;
      if (size == 16) scaled = scaled != scaled ? 0 : is_unsigned ? (scaled < 0 ? 0 : scaled > 65535 ? 65535 : scaled) : scaled < -32768 ? -32768 : scaled > 32767 ? 32767 : scaled;
      const u32 whole = to_whole(scaled, !is_unsigned);
      if (wide) s[BITS(w, 12, 4) * 2] = whole, s[BITS(w, 12, 4) * 2 + 1] = is_unsigned ? 0 : (u32)((i32)whole >> 31);
      else s[single_d] = whole;
      return 1;
    }
  }
  return 0;
#undef RESULT
}
