// AES of an ESP32 chip. Wi-Fi needs it for the key of a network, and programs for HTTPS.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { aes } from '../aes.js';
import { Unit } from './unit.js';

const xor = (a, b) => a.map((byte, i) => byte ^ b[i]);

// How one block follows from the one before. it: { encrypt, decrypt, back: it unlocks, iv }. -> the new block
const WAYS = [
  (it, block) => (it.back ? it.decrypt(block) : it.encrypt(block)), // ECB
  (it, block) => { // CBC
    const out = it.back ? xor(it.decrypt(block), it.iv) : it.encrypt(xor(block, it.iv));
    it.iv = it.back ? block.slice() : out;
    return out;
  },
  (it, block) => xor(block, (it.iv = it.encrypt(it.iv))), // OFB
  (it, block) => { // CTR
    const out = xor(block, it.encrypt(it.iv));
    for (let i = 15; i >= 0 && !(it.iv[i] = (it.iv[i] + 1) & 255); i--);
    return out;
  },
  (it, block) => block.map((byte) => { // CFB with 8 bits
    const out = byte ^ it.encrypt(it.iv)[0];
    it.iv = Uint8Array.of(...it.iv.subarray(1), it.back ? byte : out);
    return out;
  }),
  (it, block) => { // CFB with 128 bits
    const out = xor(block, it.encrypt(it.iv));
    it.iv = it.back ? block.slice() : out;
    return out;
  },
];

export class Aes extends Unit {
  static LAYOUT = { KEY: 0, TEXT_IN: 0x20, TEXT_OUT: 0x30, MODE: 0x40, TRIGGER: 0x48, STATE: 0x4c, IV: 0x50, DMA_ENABLE: 0x90, BLOCK_MODE: 0x94, BLOCK_NUM: 0x98, INT_CLR: 0xac, INT_ENA: 0xb0, DMA_EXIT: 0xb8 };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const at = Object.fromEntries(Object.keys(Aes.LAYOUT).map((register) => [register, this.at(register)]));
    const bytes = (register, count) => new Uint8Array(regs.buffer, regs.byteOffset + at[register] * 4, count);
    const begin = () => {
      const mode = regs[at.MODE];
      return { ...aes(bytes('KEY', 16 + 8 * Math.min(2, mode & 3)).slice()), back: (mode & 4) !== 0, iv: bytes('IV', 16).slice() };
    };
    const all = () => {
      const pieces = [];
      chip.unit.DMA.take(name, regs[at.BLOCK_NUM] * 16, (piece) => pieces.push(piece.slice()));
      const [it, way] = [begin(), WAYS[regs[at.BLOCK_MODE] & 7] ?? WAYS[0]];
      const out = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
      let to = 0;
      for (const piece of pieces) {
        out.set(piece, to);
        to += piece.length;
      }
      for (let from = 0; from + 16 <= out.length; from += 16) out.set(way(it, out.slice(from, from + 16)), from);
      bytes('IV', 16).set(it.iv);
      chip.unit.DMA.give(name, out);
      regs[at.STATE] = 2; // done
      if (regs[at.INT_ENA] & 1) chip.interrupt(chip.source(name), true);
    };
    this.on('TRIGGER', { write: (value) => value & 1 && (regs[at.DMA_ENABLE] & 1 ? all() : bytes('TEXT_OUT', 16).set(WAYS[0](begin(), bytes('TEXT_IN', 16)))) });
    this.on('INT_CLR', { write: () => chip.interrupt(chip.source(name), false) });
    this.on('DMA_EXIT', { write: () => (regs[at.STATE] = 0) });
  }
}

// The one in the first ESP32 has the text in the same place before and after. A program can have the bytes of a word, and the words, the other way round.
export class AesByWords extends Unit {
  static LAYOUT = { START: 0, IDLE: 4, MODE: 8, KEY: 0x10, TEXT: 0x30, ENDIAN: 0x40 };

  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const order = (words, how) => {
      const all = how & 2 ? words.slice() : words.slice().reverse();
      if (!(how & 1)) new Uint8Array(all.buffer).forEach((_, i, bytes) => i % 4 < 2 && ([bytes[i], bytes[i ^ 3]] = [bytes[i ^ 3], bytes[i]]));
      return all;
    };
    const [MODE, KEY, TEXT, ENDIAN] = ['MODE', 'KEY', 'TEXT', 'ENDIAN'].map((register) => this.at(register));
    this.on('START', {
      write: (value) => {
        if (!(value & 1)) return;
        const [mode, how] = [regs[MODE], regs[ENDIAN]];
        const key = order(regs.slice(KEY, KEY + 4 + 2 * Math.min(2, mode & 3)), how);
        const text = new Uint8Array(order(regs.slice(TEXT, TEXT + 4), how >> 2).buffer);
        const { encrypt, decrypt } = aes(new Uint8Array(key.buffer));
        const out = mode & 4 ? decrypt(text) : encrypt(text);
        regs.set(order(new Uint32Array(out.buffer), how >> 4), TEXT);
      },
    });
    this.on('IDLE', { read: () => 1 });
  }

  reset() {
    super.reset();
    this.cpu.regs[this.at('ENDIAN')] = 0x3f;
  }
}
