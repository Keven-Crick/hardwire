// AES, one block of 16 bytes at a time.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

// The S-box comes from the inverse of each number in the field that AES counts in, so it is worked out here and not listed.
const double = (x) => ((x << 1) ^ (x & 0x80 ? 0x11b : 0)) & 255;
const [SBOX, BACK] = [new Uint8Array(256), new Uint8Array(256)];
for (let p = 1, q = 1, first = true; first || p !== 1; first = false) {
  p ^= double(p); // times 3
  q ^= q << 1; // and divided by 3
  q ^= q << 2;
  q ^= q << 4;
  q = (q ^ (q & 0x80 ? 0x09 : 0)) & 255;
  const turned = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
  SBOX[p] = (turned ^ 0x63) & 255;
}
SBOX[0] = 0x63;
SBOX.forEach((value, at) => (BACK[value] = at));

// key: 16, 24 or 32 bytes. -> { encrypt(block), decrypt(block) }, each with a new block as its result.
export function aes(key) {
  const rounds = key.length / 4 + 6;
  const k = new Uint8Array(16 * (rounds + 1)); // a key for each round
  k.set(key);
  for (let at = key.length, factor = 1; at < k.length; at += 4) {
    let word = k.slice(at - 4, at);
    if (at % key.length === 0) {
      word = [SBOX[word[1]] ^ factor, SBOX[word[2]], SBOX[word[3]], SBOX[word[0]]];
      factor = double(factor);
    } else if (key.length === 32 && at % 32 === 16) word = word.map((byte) => SBOX[byte]);
    for (let i = 0; i < 4; i++) k[at + i] = k[at - key.length + i] ^ word[i];
  }
  const add = (block, round) => block.forEach((_, i) => (block[i] ^= k[round * 16 + i]));
  // Each column becomes a mix of its four bytes, with the factors 2 3 1 1. For the way back 14 11 13 9: that is the same after one more step.
  const mix = (block) => {
    for (let c = 0; c < 16; c += 4) {
      const [p, q, r, s] = block.subarray(c, c + 4);
      const all = p ^ q ^ r ^ s;
      block[c] ^= all ^ double(p ^ q);
      block[c + 1] ^= all ^ double(q ^ r);
      block[c + 2] ^= all ^ double(r ^ s);
      block[c + 3] ^= all ^ double(s ^ p);
    }
  };
  const before = (block) => {
    for (let c = 0; c < 16; c += 4) {
      const [even, odd] = [double(double(block[c] ^ block[c + 2])), double(double(block[c + 1] ^ block[c + 3]))];
      block[c] ^= even;
      block[c + 2] ^= even;
      block[c + 1] ^= odd;
      block[c + 3] ^= odd;
    }
  };
  return {
    encrypt(input) {
      let block = Uint8Array.from(input);
      add(block, 0);
      for (let round = 1; round <= rounds; round++) {
        block = block.map((_, i) => SBOX[block[(i + 4 * (i & 3)) & 15]]); // row n moves by n columns
        if (round < rounds) mix(block);
        add(block, round);
      }
      return block;
    },
    decrypt(input) {
      let block = Uint8Array.from(input);
      for (let round = rounds; round; round--) {
        add(block, round);
        if (round < rounds) {
          before(block);
          mix(block);
        }
        block = block.map((_, i) => BACK[block[(i + 12 * (i & 3)) & 15]]);
      }
      add(block, 0);
      return block;
    },
  };
}
