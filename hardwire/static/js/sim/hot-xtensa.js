// What the Ops of xtensa.c do, for hot.js. An Op that is missing here stays with the interpreter.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { GO_TO_PC } from './hot.js';

const JUMP_CYCLES = 2; // as in xtensa.c
const [SAR, LCOUNT, BR, ACCLO, MR, CPENABLE, CCOUNT] = [3, 2, 4, 16, 32, 224, 234]; // special registers

// Registers as local variables: a0 to a15, f0 to f15, and the special ones that loops and shifts use all the time.
const AR = Array.from({ length: 16 }, (_, i) => `a${i}`);
const FR = Array.from({ length: 16 }, (_, i) => `f${i}`);
const a = (offset) => AR[offset / 4];
const f = (offset) => FR[offset / 4];
const SPECIAL = { sar: SAR, lcount: LCOUNT, br: BR, m0: MR, m1: MR + 1, m2: MR + 2, m3: MR + 3, acc: ACCLO }; // acc: ACCLO and ACCHI together

let sr = 0; // where the special registers begin in the Core. The same in every copy of xtensa.wasm

function slotOf(name) {
  if (name in SPECIAL) return { type: name === 'acc' ? 'i64' : 'i32', base: 'core', offset: sr + SPECIAL[name] * 4 };
  const number = +name.slice(1);
  return name[0] === 'a' ? { type: 'i32', base: 'registers', offset: number * 4 } : { type: 'f32', base: 'core', offset: number * 4 };
}

// The register that a word of the Core is, if it is one of the local variables.
const named = (offset) => (offset < 64 ? f(offset) : Object.keys(SPECIAL).find((name) => sr + SPECIAL[name] * 4 === offset));

const two = (...codes) => (w, o) => w.get(a(o.a)).get(a(o.b)).do(...codes).set(a(o.rd));
const fixed = (...codes) => (w, o) => w.get(a(o.a)).i(o.imm).do(...codes).set(a(o.rd));
const pick = (compare) => (w, o) => w.get(a(o.a)).get(a(o.b)).get(a(o.a)).get(a(o.b)).do(compare, 'select').set(a(o.rd));
const float = (code) => (w, o) => w.get(f(o.a)).get(f(o.b)).do(code).set(f(o.rd));
const high = (extend) => (w, o) => w.get(a(o.a)).do(extend).get(a(o.b)).do(extend, 'i64.mul').wide(32).do('i64.shr_u', 'i32.wrap_i64').set(a(o.rd));

// Goes back to the interpreter in front of this Op if the condition on the stack holds.
const unless = (w, o) => {
  w.open('if');
  w.leave(o.address, 0).end();
};
const divide = (code, isSigned) => (w, o) => {
  unless(w.get(a(o.b)).do('i32.eqz'), o);
  if (!isSigned) return w.get(a(o.a)).get(a(o.b)).do(code).set(a(o.rd));
  w.get(a(o.a)).i(0x80000000).do('i32.eq').get(a(o.b)).i(-1).do('i32.eq', 'i32.and').open('if', 'i32'); // the only quotient that is too large
  return w.i(0x80000000).do('else').get(a(o.a)).get(a(o.b)).do(code).end().set(a(o.rd));
};

// a * b + sum, rounded once: see multiply_add() in xtensa.c.
const multiplyAdd = (sign) => (w, o) => {
  const factor = () => (sign < 0 ? w.get(f(o.a)).do('f32.neg') : w.get(f(o.a)));
  factor().do('f64.promote_f32').get(f(o.b)).do('f64.promote_f32', 'f64.mul').get(f(o.rd)).do('f64.promote_f32', 'f64.add').tee('x');
  w.do('i64.reinterpret_f64', 'i32.wrap_i64').i(0x1fffffff).do('i32.and').i(0x10000000).do('i32.eq').open('if', 'f32');
  factor().get(f(o.b)).get(f(o.rd)).call('multiply_add_for');
  return w.do('else').get('x').do('f32.demote_f64').end().set(f(o.rd));
};

const addressOf = (w, o) => (o.imm >> 16 ? w.get(a(o.a)).i(o.imm >> 16).do('i32.add') : w.get(a(o.a)));
const load = (kind) => (w, o) => addressOf(w, o).load(o, o.imm & 0xffff, kind).set(a(o.rd));
const store = (kind) => (w, o) => addressOf(w, o).store(o, o.imm & 0xffff, () => w.get(a(o.rd)), kind);
const floatAddress = (w, o) => (o.b === 0xff ? addressOf(w, o) : w.get(a(o.a)).get(a(o.b)).do('i32.add'));

// The rarer instructions. scale: a float times a power of two, as a double.
const scale = (w, o) => {
  w.get(f(o.a)).do('f64.promote_f32');
  return o.b ? w.double(2 ** o.b).do('f64.mul') : w;
};
const toInt = (code) => (w, o) => {
  scale(w, o).do(code).tee('x').double(2147483647).do('f64.lt').get('x').double(-2147483649).do('f64.gt', 'i32.and').open('if', 'i32');
  w.get('x').code.push(0xaa); // i32.trunc_f64_s
  return w.do('else').get('x').double(0).do('f64.lt').i(0x7fffffff).do('i32.add').end().set(a(o.rd)); // too large, or not a number
};
const fromInt = (convert) => (w, o) => {
  w.get(a(o.a)).do(convert);
  return (o.b ? w.double(2 ** -o.b).do('f64.mul') : w).do('f32.demote_f64').set(f(o.rd));
};
const setBit = (w, bit) => w.i(bit).do('i32.shl').get('br').i(~(1 << bit)).do('i32.and', 'i32.or').set('br'); // with 0 or 1 on the stack
const COMPARE = { 2: 'f32.eq', 4: 'f32.lt', 6: 'f32.le' }; // the others also hold if one of them is not a number: the opposite of the opposite
const OPPOSITE = { 3: ['f32.lt', 'f32.gt'], 5: ['f32.ge'], 7: ['f32.gt'] };
const moveIf = (...test) => (w, o) => w.get(f(o.a)).get(f(o.rd)).get(a(o.b)).i(0).do(...test, 'select').set(f(o.rd));

// 16 bits by 16 bits, added to a sum of 40 bits. Some of these load the next number at the same time.
const isLoading = (kind) => [0, 1, 4, 5, 8, 9].includes(kind);
function multiplyAccumulate(w, o) {
  const [how, kind] = [(o.imm >> 8) & 15, (o.imm >> 12) & 15];
  const half = (name, isHigh) => (isHigh ? w.get(name).i(16).do('i32.shr_s') : w.get(name).do('i32.extend16_s'));
  if (kind < 8) {
    half(kind === 3 || kind === 7 ? a(o.a) : `m${(o.rd >> 2) & 1}`, how & 1);
    if (how < 4) w.i(0xffff).do('i32.and');
    half(kind >= 4 ? AR[o.b] : `m${2 + ((o.b >> 2) & 1)}`, how & 2);
    if (how < 4) w.i(0xffff).do('i32.and');
    w.do('i32.mul', how < 4 ? 'i64.extend_i32_u' : 'i64.extend_i32_s').set('wide');
  }
  if (isLoading(kind)) {
    w.get(a(o.a)).i(kind & 1 ? -4 : 4).do('i32.add').load(o, 0).set(`m${o.rd & 3}`);
    w.get(a(o.a)).i(kind & 1 ? -4 : 4).do('i32.add').set(a(o.a));
  }
  if (kind >= 8) return w;
  if (how < 8) return w.get('wide').set('acc');
  return w.get('acc').get('wide').do(how < 12 ? 'i64.add' : 'i64.sub').wide(24).do('i64.shl').wide(24).do('i64.shr_s').set('acc');
}

const rare = {
  MAC: multiplyAccumulate,
  WSR_ACCHI: (w, o) => w.get('acc').wide(0xffffffff).do('i64.and').get(a(o.rd)).do('i32.extend8_s', 'i64.extend_i32_s').wide(32).do('i64.shl', 'i64.or').set('acc'),
  ROUND_S: toInt('f64.nearest'), TRUNC_S: toInt('f64.trunc'), FLOOR_S: toInt('f64.floor'), CEIL_S: toInt('f64.ceil'),
  FLOAT_S: fromInt('f64.convert_i32_s'), UFLOAT_S: fromInt('f64.convert_i32_u'),
  ABS_S: (w, o) => w.get(f(o.a)).do('f32.abs').set(f(o.rd)),
  NEG_S: (w, o) => w.get(f(o.a)).do('f32.neg').set(f(o.rd)),
  CONST_S: (w, o) => w.double([0, 1, 2, 0.5][o.a] ?? 0).do('f32.demote_f64').set(f(o.rd)),
  MADDN_S: multiplyAdd(1),
  RECIP0_S: (w, o) => w.double(1).do('f32.demote_f64').get(f(o.a)).do('f32.div').set(f(o.rd)),
  RSQRT0_S: (w, o) => w.double(1).do('f32.demote_f64').get(f(o.a)).do('f32.sqrt', 'f32.div').set(f(o.rd)),
  SQRT0_S: (w, o) => w.get(f(o.a)).do('f32.sqrt').set(f(o.rd)),
  MKSADJ_S: (w, o) => w.get(f(o.a)).do('f32.sqrt').set(f(o.rd)),
  MKDADJ_S: (w, o) => w.get(f(o.a)).get(f(o.rd)).do('f32.div').set(f(o.rd)),
  NEXP01_S: (w, o) => w.get(f(o.a)).do('i32.reinterpret_f32').tee('t').i(0x80000000).do('i32.xor').i(0x807fffff).do('i32.and').i(0x3f800000).i(0x40000000).get('t').i(0x800000).do('i32.and', 'select', 'i32.or', 'f32.reinterpret_i32').set(f(o.rd)),
  COMPARE_S: (w, o) => {
    const which = o.imm >> 8;
    const compare = (code) => w.get(f(o.a)).get(f(o.b)).do(code);
    if (which === 1) w.get(f(o.a)).get(f(o.a)).do('f32.ne').get(f(o.b)).get(f(o.b)).do('f32.ne', 'i32.or');
    else if (which in COMPARE) compare(COMPARE[which]);
    else {
      const [first, second] = OPPOSITE[which];
      compare(first);
      if (second) compare(second).do('i32.or');
      w.do('i32.eqz');
    }
    return setBit(w, o.rd);
  },
  MOVEQZ_S: moveIf('i32.eq'), MOVNEZ_S: moveIf('i32.ne'), MOVLTZ_S: moveIf('i32.lt_s'), MOVGEZ_S: moveIf('i32.ge_s'),
  MOVT_S: (w, o) => w.get(f(o.a)).get(f(o.rd)).get('br').i(1 << o.b).do('i32.and', 'select').set(f(o.rd)),
  MOVF_S: (w, o) => w.get(f(o.rd)).get(f(o.a)).get('br').i(1 << o.b).do('i32.and', 'select').set(f(o.rd)),
  CLAMPS: (w, o) => {
    const most = 2 ** o.b - 1;
    w.get(a(o.a)).i(most).get(a(o.a)).i(most).do('i32.lt_s', 'select').tee('t').i(~most).get('t').i(~most);
    return w.do('i32.gt_s', 'select').set(a(o.rd));
  },
  NSA: (w, o) => w.get(a(o.a)).get(a(o.a)).i(31).do('i32.shr_s', 'i32.xor').i(1).do('i32.shl').i(1).do('i32.or', 'i32.clz').set(a(o.rd)),
};

const steps = {
  LI: (w, o) => w.i(o.imm).set(a(o.rd)),
  MOV: (w, o) => w.get(a(o.a)).set(a(o.rd)),
  ADDI: fixed('i32.add'), ANDI: fixed('i32.and'), SLLI: fixed('i32.shl'), SRLI: fixed('i32.shr_u'), SRAI: fixed('i32.shr_s'),
  EXTUI: (w, o) => w.get(a(o.a)).i(o.b).do('i32.shr_u').i(o.imm).do('i32.and').set(a(o.rd)),
  ADD: two('i32.add'), SUB: two('i32.sub'), AND: two('i32.and'), OR: two('i32.or'), XOR: two('i32.xor'),
  ADDX: (w, o) => w.get(a(o.a)).i(o.imm).do('i32.shl').get(a(o.b)).do('i32.add').set(a(o.rd)),
  SUBX: (w, o) => w.get(a(o.a)).i(o.imm).do('i32.shl').get(a(o.b)).do('i32.sub').set(a(o.rd)),
  NEG: (w, o) => w.i(0).get(a(o.a)).do('i32.sub').set(a(o.rd)),
  ABS: (w, o) => w.get(a(o.a)).get(a(o.a)).i(31).do('i32.shr_s').tee('t').do('i32.xor').get('t').do('i32.sub').set(a(o.rd)),
  SEXT: (w, o) => (o.imm === 24 ? w.get(a(o.a)).do('i32.extend8_s') : o.imm === 16 ? w.get(a(o.a)).do('i32.extend16_s') : w.get(a(o.a)).i(o.imm).do('i32.shl').i(o.imm).do('i32.shr_s')).set(a(o.rd)),
  NSAU: (w, o) => w.get(a(o.a)).do('i32.clz').set(a(o.rd)),
  SALT: two('i32.lt_s'), SALTU: two('i32.lt_u'), MIN: pick('i32.lt_s'), MAX: pick('i32.gt_s'), MINU: pick('i32.lt_u'), MAXU: pick('i32.gt_u'),
  MULL: two('i32.mul'), MULUH: high('i64.extend_i32_u'), MULSH: high('i64.extend_i32_s'),
  MUL16U: (w, o) => w.get(a(o.a)).i(0xffff).do('i32.and').get(a(o.b)).i(0xffff).do('i32.and', 'i32.mul').set(a(o.rd)),
  MUL16S: (w, o) => w.get(a(o.a)).do('i32.extend16_s').get(a(o.b)).do('i32.extend16_s', 'i32.mul').set(a(o.rd)),
  QUOU: divide('i32.div_u'), QUOS: divide('i32.div_s', true), REMU: divide('i32.rem_u'), REMS: divide('i32.rem_s'),
  MOVEQZ: (w, o) => w.get(a(o.rd)).get(a(o.a)).get(a(o.b)).do('select').set(a(o.rd)),
  MOVNEZ: (w, o) => w.get(a(o.a)).get(a(o.rd)).get(a(o.b)).do('select').set(a(o.rd)),
  MOVLTZ: (w, o) => w.get(a(o.a)).get(a(o.rd)).get(a(o.b)).i(0).do('i32.lt_s', 'select').set(a(o.rd)),
  MOVGEZ: (w, o) => w.get(a(o.rd)).get(a(o.a)).get(a(o.b)).i(0).do('i32.lt_s', 'select').set(a(o.rd)),
  MOVF: (w, o) => w.get(a(o.rd)).get(a(o.a)).get('br').i(o.imm).do('i32.and', 'select').set(a(o.rd)),
  MOVT: (w, o) => w.get(a(o.a)).get(a(o.rd)).get('br').i(o.imm).do('i32.and', 'select').set(a(o.rd)),

  SSR: (w, o) => w.get(a(o.a)).i(31).do('i32.and').set('sar'),
  SSL: (w, o) => w.i(32).get(a(o.a)).i(31).do('i32.and', 'i32.sub').set('sar'),
  SSA8L: (w, o) => w.get(a(o.a)).i(3).do('i32.and').i(3).do('i32.shl').set('sar'),
  SSAI: (w, o) => w.i(o.imm).set('sar'),
  SLL: (w, o) => w.get(a(o.a)).do('i64.extend_i32_u').wide(32).do('i64.shl').get('sar').do('i64.extend_i32_u', 'i64.shr_u', 'i32.wrap_i64').set(a(o.rd)),
  SRL: (w, o) => w.get(a(o.a)).do('i64.extend_i32_u').get('sar').do('i64.extend_i32_u', 'i64.shr_u', 'i32.wrap_i64').set(a(o.rd)),
  SRA: (w, o) => w.get(a(o.a)).do('i64.extend_i32_s').get('sar').do('i64.extend_i32_u', 'i64.shr_s', 'i32.wrap_i64').set(a(o.rd)),
  SRC: (w, o) => w.get(a(o.a)).do('i64.extend_i32_u').wide(32).do('i64.shl').get(a(o.b)).do('i64.extend_i32_u', 'i64.or').get('sar').do('i64.extend_i32_u', 'i64.shr_u', 'i32.wrap_i64').set(a(o.rd)),
  SLL_BY: (w, o) => w.i(32).get(a(o.b)).i(31).do('i32.and').tee('t').do('i32.sub').set('sar').get(a(o.a)).get('t').do('i32.shl').set(a(o.rd)),
  SRL_BY: (w, o) => w.get(a(o.b)).i(31).do('i32.and').set('sar').get(a(o.a)).get('sar').do('i32.shr_u').set(a(o.rd)),
  SRA_BY: (w, o) => w.get(a(o.b)).i(31).do('i32.and').set('sar').get(a(o.a)).get('sar').do('i32.shr_s').set(a(o.rd)),
  SRC_BY: (w, o) => {
    w.i(o.imm).set('sar');
    if (!o.imm) return w.get(a(o.b)).set(a(o.rd));
    return w.get(a(o.a)).i(32 - o.imm).do('i32.shl').get(a(o.b)).i(o.imm).do('i32.shr_u', 'i32.or').set(a(o.rd));
  },

  L8UI: load('load8_u'), L16UI: load('load16_u'), L16SI: load('load16_s'), L32I: load('load'), S8I: store('store8'), S16I: store('store16'), S32I: store('store'),
  LSI: (w, o) => floatAddress(w, o).load(o, o.imm & 0xffff, 'load', 'f32').set(f(o.rd)),
  SSI: (w, o) => floatAddress(w, o).store(o, o.imm & 0xffff, () => w.get(f(o.rd)), 'store', 'f32'),
  ADDS: float('f32.add'), SUBS: float('f32.sub'), MULS: float('f32.mul'), MADDS: multiplyAdd(1), MSUBS: multiplyAdd(-1),
  MOVS: (w, o) => w.get(f(o.a)).set(f(o.rd)),

  GET: (w, o) => {
    const name = named(o.imm);
    if (name === 'acc') return w.get('acc').do('i32.wrap_i64').set(a(o.rd));
    if (o.imm === sr + (ACCLO + 1) * 4) return w.get('acc').wide(32).do('i64.shr_u', 'i32.wrap_i64').set(a(o.rd));
    if (!name) return w.get('core').memory('i32.load', o.imm).set(a(o.rd));
    w.get(name);
    if (o.imm < 64) w.do('i32.reinterpret_f32');
    return w.set(a(o.rd));
  },
  PUT: (w, o) => {
    const name = named(o.imm);
    if (name === 'acc') return w.get('acc').wide(-0x100000000).do('i64.and').get(a(o.rd)).do('i64.extend_i32_u', 'i64.or').set('acc');
    if (!name) w.get('core');
    w.get(a(o.rd));
    if (o.a) w.i(-(1 << o.a)).do('i32.and');
    if (o.b) w.i(2 ** (32 - o.b) - 1).do('i32.and');
    if (!name) return w.memory('i32.store', o.imm);
    if (o.imm < 64) w.do('f32.reinterpret_i32');
    return w.set(name);
  },
  RSR_CCOUNT: (w, o) => w.word(w.places.clock + 8).word(w.places.clock + 4).do('i32.add').get('left').do('i32.sub').i(o.b).do('i32.add').get('core').memory('i32.load', sr + CCOUNT * 4).do('i32.add').set(a(o.rd)),
  SET_LOOP: (w, o) => {
    const { loop_end } = w.places;
    const end = o.imm + 1 + o.rd;
    w.get(a(o.a)).i(1).do('i32.sub').set('lcount').get('core').i(o.imm).memory('i32.store', sr).get('core').i(end).memory('i32.store', sr + 4);
    return w.get('core').i(1).i(end).get('core').memory('i32.load', loop_end).i(1).do('i32.eq', 'select').memory('i32.store', loop_end);
  },
  COPROCESSOR: (w, o) => unless(w.get('core').memory('i32.load', sr + CPENABLE * 4).i(1 << o.a).do('i32.and', 'i32.eqz'), o),
  MORE: (w, o) => rare[o.rare](w, o),
  ENTRY: () => {}, // see begin()
};
steps.MORE.knows = (o) => o.rare in rare;
steps.ENTRY.knows = (o, number) => number === 1; // only at the start of a function

// ---- Ops that end a block ------------------------------------------------------------------

const spend = (w, cycles) => w.get('left').i(cycles).do('i32.sub').set('left');

// condition(w, o) puts it on the stack. links[0]() goes where the branch leads to, links[1]() behind it.
const branch = (condition) => ({
  links: 2,
  write(w, o, links) {
    spend(w, o.rd);
    condition(w, o);
    w.open('if');
    spend(w, JUMP_CYCLES);
    links[0]();
    w.do('else');
    links[1]();
    return w.end();
  },
});
const zero = (...codes) => branch((w, o) => w.get(a(o.a)).i(0).do(...codes));
const number = (...codes) => branch((w, o) => w.get(a(o.a)).i(o.imm).do(...codes));
const both = (...codes) => branch((w, o) => w.get(a(o.a)).get(a(o.b)).do(...codes));
const bit = (...codes) => branch((w, o) => w.get(a(o.a)).get(a(o.b)).do('i32.shr_u').i(1).do('i32.and', ...codes));

// A call moves the window by `by` bytes of registers, or not at all. Those in front of it are out of reach for the function that is called.
const calls = (by, isThrough) => ({
  links: isThrough ? 0 : 1,
  isCall: true,
  back: (o, pc) => (by(o) ? ((pc & 0xc0000000) | (o.imm & 0x3fffffff)) >>> 0 : o.imm >>> 0),
  write(w, o, [goOn], callee) {
    const first = by(o) / 4; // of the registers that the other function can reach
    if (isThrough) w.get('core').get(a(o.a)).memory('i32.store', w.places.pc);
    w.i(o.imm).set(a(by(o)));
    if (by(o)) w.get('core').i(by(o)).memory('i32.store', w.places.callinc);
    spend(w, o.rd);
    w.through(callee?.address, o.back, {
      window: w.places.wb,
      needs: (name) => !first || (AR.indexOf(name) !== first + 1 && !FR.includes(name)), // its stack pointer comes from `entry`
      gives: (name) => !first || (AR.indexOf(name) < 0 && !FR.includes(name)) || (AR.indexOf(name) >= first + 2 && AR.indexOf(name) < first + 6), // what it returns is in its a2 to a5
    });
    return goOn();
  },
});

const ends = {
  BEQZ: zero('i32.eq'), BNEZ: zero('i32.ne'), BLTZ: zero('i32.lt_s'), BGEZ: zero('i32.ge_s'),
  BEQI: number('i32.eq'), BNEI: number('i32.ne'), BLTI: number('i32.lt_s'), BGEI: number('i32.ge_s'), BLTUI: number('i32.lt_u'), BGEUI: number('i32.ge_u'),
  BEQ: both('i32.eq'), BNE: both('i32.ne'), BLT: both('i32.lt_s'), BGE: both('i32.ge_s'), BLTU: both('i32.lt_u'), BGEU: both('i32.ge_u'),
  BNONE: both('i32.and', 'i32.eqz'), BANY: both('i32.and'),
  BALL: branch((w, o) => w.get(a(o.a)).i(-1).do('i32.xor').get(a(o.b)).do('i32.and', 'i32.eqz')),
  BNALL: branch((w, o) => w.get(a(o.a)).i(-1).do('i32.xor').get(a(o.b)).do('i32.and')),
  BBC: bit('i32.eqz'), BBS: bit(), BNONEI: number('i32.and', 'i32.eqz'), BANYI: number('i32.and'),
  BF: branch((w, o) => w.get('br').i(o.imm).do('i32.and', 'i32.eqz')), BT: branch((w, o) => w.get('br').i(o.imm).do('i32.and')),
  LOOPNEZ: zero('i32.eq'), LOOPGTZ: zero('i32.le_s'),
  LOOPEND: {
    links: 2,
    write(w, o, links) {
      spend(w, o.rd);
      w.get('lcount').do('i32.eqz').i(1).do('i32.xor').get('core').memory('i32.load', w.places.loop_end).i(o.imm).do('i32.eq', 'i32.and').open('if');
      w.get('lcount').i(1).do('i32.sub').set('lcount');
      links[0]();
      w.do('else');
      links[1]();
      return w.end();
    },
  },
  JUMP: { links: 1, write: (w, o, links) => (spend(w, o.rd), links[0]()) },
  CALL0: calls(() => 0), CALLN: calls((o) => o.a), CALLX0: calls(() => 0, true), CALLXN: calls((o) => o.b, true),
  JX: {
    links: 0,
    write(w, o) {
      w.get('core').get(a(o.a)).memory('i32.store', w.places.pc);
      spend(w, o.rd);
      return w.leave(0, GO_TO_PC);
    },
  },
  RETW: {
    links: 0,
    write(w, o) {
      w.returns = o; // the rest is in finish(), once the registers are back in their places
      w.i(o.rd).set('mark').leave(o.address, 0);
    },
  },
};

// ---- The window ----------------------------------------------------------------------------

// `entry`, before any register is a local variable. If the window reaches over the end of the registers, or upon some that are in use, the core
// has a function for it, and if that can't do it either, the interpreter does.
function begin(w, o) {
  const { windowed, wb, ws, callinc, clock } = w.places;
  const core = (offset) => w.get('core').memory('i32.load', offset);
  core(callinc).tee('u').i(4).do('i32.shr_u');
  core(wb).tee('v').do('i32.add').tee('t').i(12).do('i32.gt_u').get('v').i(12).do('i32.gt_u', 'i32.or');
  core(ws).tee('v').get('t').i(1).do('i32.add', 'i32.shr_u').i(7).do('i32.and', 'i32.or');
  core(windowed).do('i32.eqz', 'i32.or').open('if');
  w.get('core').get('registers').i(o.address).call('enter_for').tee('registers').do('i32.eqz').open('if');
  w.i(o.address).do('return').end();
  w.word(clock).set('left').do('else');
  w.get('registers').get('u').do('i32.add').tee('u').get('registers').memory('i32.load', o.a).i(o.imm).do('i32.sub').memory('i32.store', o.a);
  w.get('u').set('registers').get('core').get('t').memory('i32.store', wb);
  w.get('core').get('v').i(0x10001).get('t').do('i32.shl', 'i32.or').memory('i32.store', ws).end();
}

// `retw`: back to the window of the caller, if its registers are still there. `mark` is how many cycles the last block took, or 0 if this isn't one.
function finish(w) {
  const o = w.returns;
  if (!o) return;
  const { windowed, wb, ws, pc, clock } = w.places;
  const core = (offset) => w.get('core').memory('i32.load', offset);
  w.get('mark').open('if');
  w.get('a0').i(30).do('i32.shr_u').set('t'); // how far
  core(wb).tee('v').get('t').do('i32.ge_u').get('v').i(13).do('i32.lt_u', 'i32.and').get('t').i(0).do('i32.ne', 'i32.and');
  core(windowed).do('i32.and');
  core(ws).tee('u').get('v').get('t').do('i32.sub', 'i32.shr_u', 'i32.and').open('if');
  w.get('core').get('u').i(0x10001).get('v').do('i32.shl').i(-1).do('i32.xor', 'i32.and').memory('i32.store', ws);
  w.get('core').get('v').get('t').do('i32.sub').memory('i32.store', wb);
  w.get('core').get('a0').i(0x3fffffff).do('i32.and').i(o.imm & 0xc0000000).do('i32.or').memory('i32.store', pc);
  w.i(GO_TO_PC).set('next').do('else');
  w.get('registers').get('a0').memory('i32.store', 0);
  w.i(0).get('left').memory('i32.store', clock).get('core').get('registers').i(o.address).call('return_for').set('next').word(clock).set('left').end();
  w.get('next').i(GO_TO_PC).do('i32.eq').open('if');
  w.get('left').get('mark').do('i32.sub').set('left').end().end();
}

// What a function has to take from the registers when it begins with `entry`, and what it has to put back at `retw`: the others hold nothing then that
// anybody could use.
const isArgument = (name) => AR.indexOf(name) < 8 && !FR.includes(name);
const isResult = (name) => AR.indexOf(name) < 6 && name !== 'a0' && !FR.includes(name);

export const xtensa = {
  steps,
  ends,
  slotOf,
  function(w, first) {
    const isWhole = first.name === 'ENTRY';
    if (w.returns) w.local('a0');
    return w.function((w) => isWhole && begin(w, first), finish, isWhole ? isArgument : undefined, w.returns && isResult);
  },
  onlyFirst: 'ENTRY', // nothing leads back to it
  places: ['sr', 'pc', 'wb', 'ws', 'callinc', 'windowed', 'loop_end', 'reads', 'writes', 'code', 'clock', 'NATIVE'],
  start: (places) => (sr = places.sr),
};
