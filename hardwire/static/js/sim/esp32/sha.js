// SHA-1, SHA-224 and SHA-256, one block of 64 bytes at a time. The boot loader checks the program with it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

const swap = (value) => ((value & 0xff) << 24) | ((value & 0xff00) << 8) | ((value >>> 8) & 0xff00) | (value >>> 24);
const turn = (value, by) => (value >>> by) | (value << (32 - by));

// The first 32 bits after the point of the roots of the first primes. SHA-256 is built on them.
const primes = Array.from({ length: 312 }, (_, n) => n).filter((n) => n > 1 && !Array.from({ length: n }, (_, i) => i).some((i) => i > 1 && n % i === 0));
const point = (x) => ((x - Math.floor(x)) * 2 ** 32) | 0;
const K = Int32Array.from(primes, (n) => point(Math.cbrt(n)));
const STARTS = [
  [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0, 0, 0, 0],
  [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4],
  primes.slice(0, 8).map((n) => point(Math.sqrt(n))),
];

export class Sha extends Unit {
  static LAYOUT = { MODE: 0, BLOCK_NUM: { offset: 0xc, fields: { DMA_BLOCK_NUM: ['5:0', ''] } }, START: 0x10, CONTINUE: 0x14, BUSY: 0x18, DMA_START: 0x1c, DMA_CONTINUE: 0x20, CLEAR_IRQ: 0x24, INT_ENA: 0x28, H: 0x40, TEXT: 0x80 };

  constructor(chip, name) {
    super(chip, name);
    this.schedule = new Int32Array(80);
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
    const text = new Uint8Array(regs.buffer, regs.byteOffset + this.at('TEXT') * 4, 64);
    const data = this.chip.unit.DMA.fetch(this.name, this.blocks.value * 64);
    for (let at = 0; at + 64 <= data.length; at += 64) {
      text.set(data.subarray(at, at + 64));
      this.hash(isFirst);
      isFirst = false;
    }
    if (regs[this.at('INT_ENA')] & 1) this.chip.interrupt(this.chip.source(this.name), true);
  }

  hash(isFirst) {
    const { schedule: w, cpu: { regs } } = this;
    const [H, TEXT] = [this.at('H'), this.at('TEXT')];
    const mode = regs[this.at('MODE')] & 3;
    const h = isFirst ? STARTS[mode] : Array.from(regs.subarray(H, H + 8), swap);
    for (let i = 0; i < 16; i++) w[i] = swap(regs[TEXT + i]);
    const now = mode ? sha256(w, h) : sha1(w, h);
    for (let i = 0; i < 8; i++) regs[H + i] = swap(h[i] + now[i]);
  }
}

function sha256(w, [a, b, c, d, e, f, g, h]) {
  for (let i = 0; i < 64; i++) {
    if (i > 15) {
      const [x, y] = [w[i - 15], w[i - 2]];
      w[i] = w[i - 16] + (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) + w[i - 7] + (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10));
    }
    const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
    const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    [h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
  }
  return [a, b, c, d, e, f, g, h];
}

function sha1(w, [a, b, c, d, e]) {
  for (let i = 0; i < 80; i++) {
    if (i > 15) w[i] = turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 31);
    const mix = i < 20 ? ((b & c) | (~b & d)) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6;
    [e, d, c, b, a] = [d, c, turn(b, 2), a, (turn(a, 27) + mix + e + w[i]) | 0];
  }
  return [a, b, c, d, e, 0, 0, 0];
}
