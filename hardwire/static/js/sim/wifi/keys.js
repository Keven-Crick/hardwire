// What WPA2 works out from a password: IEEE 802.11 with a passphrase and CCMP.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { aes } from '../aes.js';
import { KINDS } from '../esp32/sha.js';

const [{ start: START, run: add }] = KINDS; // SHA-1

export const join = (...parts) => {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
export const text = (string) => new TextEncoder().encode(string);

// The digest of `data`, if `done` bytes went into `state` before.
function digest(data, state = START, done = 0) {
  const length = Math.ceil((data.length + 9) / 64) * 64;
  const all = new Uint8Array(length);
  all.set(data);
  all[data.length] = 0x80;
  const view = new DataView(all.buffer);
  view.setUint32(length - 4, (done + data.length) * 8);
  for (let at = 0; at < length; at += 64) state = add(Array.from({ length: 16 }, (_, i) => view.getInt32(at + i * 4)), state);
  return state;
}

const bytesOf = (words) => {
  const view = new DataView(new ArrayBuffer(20));
  for (let i = 0; i < 5; i++) view.setInt32(i * 4, words[i]);
  return new Uint8Array(view.buffer);
};

export const sha1 = (data) => bytesOf(digest(data));

// HMAC with SHA-1. For the same key it can be used many times. key: up to 64 bytes.
export function signer(key) {
  const [inner, outer] = [0x36, 0x5c].map((mask) => add(Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((word, n) => (word << 8) | ((key[i * 4 + n] ?? 0) ^ mask), 0)), START));
  return (data) => bytesOf(digest(bytesOf(digest(data, inner, 64)), outer, 64));
}

// The master key of a network: 32 bytes. It takes 16,384 blocks of SHA-1, on purpose.
export function masterKey(password, name) {
  const sign = signer(text(password));
  return join(...[1, 2].map((n) => {
    let last = sign(join(text(name), [0, 0, 0, n]));
    const sum = last.slice();
    for (let i = 1; i < 4096; i++) {
      last = sign(last);
      for (let k = 0; k < 20; k++) sum[k] ^= last[k];
    }
    return sum;
  })).subarray(0, 32);
}

const isLess = (a, b) => {
  const at = a.findIndex((byte, i) => byte !== b[i]);
  return at >= 0 && a[at] < b[at];
};

// What both sides sign to get the keys of one connection: their addresses and the random numbers that they have sent each other.
export const meeting = (macs, nonces) => join(text('Pairwise key expansion'), [0], ...[macs, nonces].flatMap(([a, b]) => (isLess(a, b) ? [a, b] : [b, a])));

// The keys of a connection: the first signs the messages of the handshake, the second hides what is in them.
export function pairKeys(master, both) {
  const sign = signer(master);
  const first = sign(join(both, [0]));
  return { sign: signer(first.subarray(0, 16)), get hide() { return join(first, sign(join(both, [1]))).subarray(16, 32); } };
}

// AES key wrap, RFC 3394.
export function wrap(key, data) {
  const { encrypt } = aes(key);
  let head = new Uint8Array(8).fill(0xa6);
  const all = Uint8Array.from(data);
  const count = data.length / 8;
  for (let n = 1; n <= 6 * count; n++) {
    const at = ((n - 1) % count) * 8;
    const block = encrypt(join(head, all.subarray(at, at + 8)));
    head = block.slice(0, 8);
    head[7] ^= n & 255;
    head[6] ^= n >> 8;
    all.set(block.subarray(8), at);
  }
  return join(head, all);
}
