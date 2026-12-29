// SHA-1 and SHA-2, one block at a time. The boot loader checks the program with it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

const swap = (value) => ((value & 0xff) << 24) | ((value & 0xff00) << 8) | ((value >>> 8) & 0xff00) | (value >>> 24);
const turn = (value, by) => (value >>> by) | (value << (32 - by));

// The first 32 bits after the point of the roots of the first primes. SHA-256 is built on them, and SHA-512 on the first 64.
const primes = Array.from({ length: 410 }, (_, n) => n).filter((n) => n > 1 && !Array.from({ length: n }, (_, i) => i).some((i) => i > 1 && n % i === 0));
const point = (x) => ((x - Math.floor(x)) * 2 ** 32) | 0;
const K = Int32Array.from(primes, (n) => point(Math.cbrt(n)));

const only64 = (value) => BigInt.asUintN(64, value);
const halves = (value) => [Number(value >> 32n), Number(value & 0xffffffffn)];
function point64(prime, root) {
  let found = 0n;
  for (let bit = 1n << 69n; bit; bit >>= 1n) if ((found + bit) ** root <= BigInt(prime) << (64n * root)) found += bit;
  return only64(found);
}
let K64 = null; // when somebody needs them

// What there is, by the numbers that most chips have for that. words: in a block. start: the digest before the first one. run(w, h) -> the digest with one more block.
const roots64 = (from) => primes.slice(from, from + 8).flatMap((n) => halves(point64(n, 2n)));
export const KINDS = [
  { words: 16, start: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0, 0, 0, 0], run: sha1 },
  { words: 16, start: [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4], run: sha256 },
  { words: 16, start: primes.slice(0, 8).map((n) => point(Math.sqrt(n))), run: sha256 },
  { words: 32, start: roots64(8), run: sha512 }, // SHA-384
  { words: 32, start: roots64(0), run: sha512 },
];

export class Sha extends Unit {
  static LAYOUT = { MODE: 0, BLOCK_NUM: { offset: 0xc, fields: { DMA_BLOCK_NUM: ['5:0', ''] } }, START: 0x10, CONTINUE: 0x14, BUSY: 0x18, DMA_START: 0x1c, DMA_CONTINUE: 0x20, CLEAR_IRQ: 0x24, INT_ENA: 0x28, H: 0x40, TEXT: 0x80 };

  constructor(chip, name) {
    super(chip, name);
    this.blocks = this.field('DMA_BLOCK_NUM');
    this.on('START', { write: () => this.hash(true) });
    this.on('CONTINUE', { write: () => this.hash(false) });
    this.on('DMA_START', { write: () => this.stream(true) });
    this.on('DMA_CONTINUE', { write: () => this.stream(false) });
    this.on('CLEAR_IRQ', { write: () => chip.interrupt(chip.source(name), false) });
  }

  // Many blocks at once from memory. Digest and text have their bytes in the order of memory.
  stream(isFirst) {
    const { regs } = this.cpu;
    const size = this.kind.words * 4;
    const text = new Uint8Array(regs.buffer, regs.byteOffset + this.at('TEXT') * 4, size);
    const data = this.chip.unit.DMA.fetch(this.name, this.blocks.value * size);
    for (let at = 0; at < data.length; at += size) {
      text.set(data.subarray(at, at + size));
      this.hash(isFirst);
      isFirst = false;
    }
    if (regs[this.at('INT_ENA')] & 1) this.chip.interrupt(this.chip.source(this.name), true);
  }

  get kind() {
    return KINDS[this.cpu.regs[this.at('MODE')] & 7] ?? KINDS[4];
  }

  hash(isFirst) {
    const { kind: { words, start, run }, cpu: { regs } } = this;
    const [H, TEXT] = [this.at('H'), this.at('TEXT')];
    const h = isFirst ? start : Array.from(regs.subarray(H, H + start.length), swap);
    run(Array.from(regs.subarray(TEXT, TEXT + words), swap), h).forEach((word, i) => (regs[H + i] = swap(word)));
  }
}

const w = new Int32Array(80); // the words that a block becomes

function sha256(text, start) {
  w.set(text);
  let [a, b, c, d, e, f, g, h] = start;
  for (let i = 0; i < 64; i++) {
    if (i > 15) {
      const [x, y] = [w[i - 15], w[i - 2]];
      w[i] = w[i - 16] + (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) + w[i - 7] + (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10));
    }
    const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
    const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    [h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
  }
  return [a, b, c, d, e, f, g, h].map((word, i) => word + start[i]);
}

// The same with numbers of 64 bits. Each is two words, the high half first.
function sha512(text, start) {
  K64 ??= primes.map((n) => point64(n, 3n));
  const join = (words) => Array.from({ length: words.length / 2 }, (_, i) => (BigInt(words[i * 2] >>> 0) << 32n) | BigInt(words[i * 2 + 1] >>> 0));
  const turned = (value, ...by) => by.reduce((sum, n) => sum ^ (value >> n) ^ only64(value << (64n - n)), 0n);
  const w = join(text);
  const from = join(start);
  let [a, b, c, d, e, f, g, h] = from;
  for (let i = 0; i < 80; i++) {
    if (i > 15) w[i] = only64(w[i - 16] + (turned(w[i - 15], 1n, 8n) ^ (w[i - 15] >> 7n)) + w[i - 7] + (turned(w[i - 2], 19n, 61n) ^ (w[i - 2] >> 6n)));
    const one = h + turned(e, 14n, 18n, 41n) + ((e & f) ^ (only64(~e) & g)) + K64[i] + w[i];
    const two = turned(a, 28n, 34n, 39n) + ((a & b) ^ (a & c) ^ (b & c));
    [h, g, f, e, d, c, b, a] = [g, f, e, only64(d + one), c, b, a, only64(one + two)];
  }
  return [a, b, c, d, e, f, g, h].flatMap((value, i) => halves(only64(value + from[i])));
}

function sha1(text, start) {
  w.set(text);
  let [a, b, c, d, e] = start;
  for (let i = 0; i < 80; i++) {
    if (i > 15) w[i] = turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 31);
    const mix = i < 20 ? ((b & c) | (~b & d)) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6;
    [e, d, c, b, a] = [d, c, turn(b, 2), a, (turn(a, 27) + mix + e + w[i]) | 0];
  }
  return [a, b, c, d, e, 0, 0, 0].map((word, i) => word + start[i]);
}
