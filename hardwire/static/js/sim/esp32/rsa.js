// Arithmetic with large numbers. As ESP-IDF sets it up, mbedTLS does RSA and elliptic curves with it, so programs for HTTPS need it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

const PAIR = 6; // ns to multiply two words. An estimate, not measured: with it, RSA on the ESP32 and the S3 takes no longer than Espressif's own tests allow

// What both kinds have in common. The numbers are in memories of their own: X, Y, the modulus M, and Z, which has the result afterwards.
class Large extends Unit {
  isDone = false; // and the program hasn't cleared the interrupt yet

  constructor(chip, name) {
    super(chip, name);
    this.done = chip.cpu.alarm(() => this.finish());
    this.on('CLEAN', { read: () => 1 }); // a reset clears the memories at once
  }

  // The result of run(words) is there at once, but the program hears of it only after the time that this takes. Until then others can run.
  start(words, run) {
    this.pairs = 0;
    this.put(run(words), words);
    this.cpu.set(this.done, this.cpu.now + this.pairs * PAIR);
  }

  // Whether it has nothing to do. A program that asks this waits for it.
  isIdle() {
    if (this.done.at < Infinity) this.cpu.hurry(this.done);
    return +(this.done.at === Infinity);
  }

  // The lowest `words` words from there on, the lowest word first.
  get(memory, words, from = 0) {
    const at = this.at(memory) + from;
    let value = 0n;
    for (let i = words - 1; i >= 0; i--) value = (value << 32n) | BigInt(this.cpu.regs[at + i] >>> 0);
    return value;
  }

  put(value, words) {
    const at = this.at('Z');
    for (let i = 0; i < words; i++, value >>= 32n) this.cpu.regs[at + i] = Number(BigInt.asUintN(32, value));
  }

  // Montgomery's way to multiply: (a, b) -> a * b / R mod M, where R = 2 ** (32 * words). M_PRIME is the lowest word of -1 / M mod R, and each step
  // doubles how much of it is known. So, as in the chip, a program that gives a wrong one gets a wrong result.
  montgomery(words) {
    const M = this.get('M', words);
    const bits = 32 * words;
    let inverse = BigInt(this.cpu.regs[this.at('M_PRIME')] >>> 0);
    for (let known = 64; known < bits * 2; known *= 2) inverse = BigInt.asUintN(known, inverse * (2n + M * inverse));
    return (a, b) => {
      this.pairs += 2 * words * words;
      const product = a * b;
      const result = (product + BigInt.asUintN(bits, product * inverse) * M) >> BigInt(bits);
      return result < M ? result : result - M;
    };
  }

  // X ** Y mod M. bits: how many of Y count. The program has put R * R mod M into Z.
  power(words, bits = 32 * words) {
    const times = this.montgomery(words);
    const square = this.get('Z', words);
    const x = times(this.get('X', words), square);
    let z = times(1n, square);
    for (const bit of BigInt.asUintN(bits, this.get('Y', words)).toString(2)) {
      z = times(z, z);
      if (bit === '1') z = times(z, x);
    }
    return times(z, 1n);
  }

  // X * Y, twice as long. Here Y is in the upper half of Z.
  product(words) {
    this.pairs += words * words;
    return this.get('X', words) * this.get('Z', words, words);
  }

  finish() {
    this.isDone = true;
    this.tell();
  }

  clear() {
    this.isDone = false;
    this.tell();
  }

  tell(isOn = true) {
    this.chip.interrupt(this.chip.source(this.name), this.isDone && isOn);
  }

  reset() {
    super.reset();
    this.cpu.set(this.done, Infinity);
    for (const memory of 'MZYX') this.cpu.regs.fill(0, this.at(memory), this.at(memory) + 128);
    this.clear();
  }
}

export class Rsa extends Large {
  static LAYOUT = {
    M: 0, Z: 0x200, Y: 0x400, X: 0x600, M_PRIME: 0x800, MODE: 0x804, CLEAN: 0x808, MODEXP_START: 0x80c, MODMULT_START: 0x810, MULT_START: 0x814, IDLE: 0x818, INT_CLR: 0x81c, SEARCH_ENABLE: 0x824, SEARCH_POS: 0x828, INT_ENA: 0x82c,
  };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const [MODE, SEARCH_ENABLE, SEARCH_POS, INT_ENA] = ['MODE', 'SEARCH_ENABLE', 'SEARCH_POS', 'INT_ENA'].map((register) => this.at(register));
    const does = (register, run) => this.on(register, { write: (value) => value & 1 && this.start((regs[MODE] & 127) + 1, run) }); // words of the result
    does('MODEXP_START', (words) => this.power(words, regs[SEARCH_ENABLE] & 1 ? Math.min((regs[SEARCH_POS] & 0xfff) + 1, 32 * words) : undefined));
    does('MODMULT_START', (words) => {
      const times = this.montgomery(words);
      return times(times(this.get('X', words), this.get('Y', words)), this.get('Z', words)); // R * R mod M, as above
    });
    does('MULT_START', (words) => this.product(words >> 1));
    this.on('IDLE', { read: () => this.isIdle() });
    this.on('INT_CLR', { write: (value) => value & 1 && this.clear() });
    this.on('INT_ENA', { write: (value) => ((regs[INT_ENA] = value), this.tell()) });
  }

  tell() {
    super.tell((this.cpu.regs[this.at('INT_ENA')] & 1) !== 0);
  }
}

// The one in the first ESP32 counts in blocks of 16 words. It has no order for X * Y mod M: a program multiplies twice in Montgomery's way instead.
export class RsaByBlocks extends Large {
  static LAYOUT = { M: 0, Z: 0x200, Y: 0x400, X: 0x600, M_PRIME: 0x800, MODEXP_MODE: 0x804, MODEXP_START: 0x808, MULT_MODE: 0x80c, MULT_START: 0x810, INTERRUPT: 0x814, CLEAN: 0x818 };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const does = (register, mode, run) => this.on(register, { write: (value) => value & 1 && this.start(((regs[this.at(mode)] & 7) + 1) * 16, run) });
    does('MODEXP_START', 'MODEXP_MODE', (words) => this.power(words));
    does('MULT_START', 'MULT_MODE', (words) => (regs[this.at('MULT_MODE')] & 8 ? this.product(words >> 1) : this.montgomery(words)(this.get('X', words), this.get('Z', words))));
    this.on('INTERRUPT', { read: () => (this.isIdle(), +this.isDone), write: (value) => value & 1 && this.clear() });
  }
}
