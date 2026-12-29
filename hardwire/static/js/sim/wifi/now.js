// Unencrypted ESP-NOW action frames (one vendor element, up to 250 bytes).
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { EVERYBODY, frame, macOf, read, same } from './frames.js';
import { join } from './keys.js';

const OUI = [0x18, 0xfe, 0x34];
export const PEER = Uint8Array.of(2, 0x48, 0x57, 0, 3, 1);
const unicast = (mac) => mac.length === 6 && !(mac[0] & 1) && mac.some(Boolean);
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => Array.from({ length: 8 }).reduce((sum) => (sum & 1 ? 0xedb88320 ^ (sum >>> 1) : sum >>> 1), n));
export const sumOf = (bytes) => ~bytes.reduce((sum, byte) => TABLE[(sum ^ byte) & 255] ^ (sum >>> 8), -1) >>> 0;
export function withFcs(frame) {
  const crc = sumOf(frame);
  return join(frame, [crc, crc >>> 8, crc >>> 16, crc >>> 24]);
}

export function action(from, to, data, seq) {
  if (!unicast(from) || !(unicast(to) || same(to, EVERYBODY)) || !data.length || data.length > 250) throw Error('Invalid ESP-NOW frame');
  return withFcs(frame(0xd0, 0, to, from, EVERYBODY, seq, [127, ...OUI], crypto.getRandomValues(new Uint8Array(4)), [221, data.length + 5, ...OUI, 4, 1], data));
}

export function receive(bytes, recipient) {
  if (bytes.length < 44 || bytes.length > 293 || bytes[0] !== 0xd0 || bytes[1] & ~8 || bytes[22] & 15) return null;
  const raw = bytes.subarray(0, -4);
  if (!same(bytes, withFcs(raw))) return null;
  const { from, to, third, body } = read(raw);
  if (!unicast(from) || same(from, recipient) || !(same(to, EVERYBODY) || same(to, recipient)) || !same(third, EVERYBODY)) return null;
  if (body[0] !== 127 || !same(body.subarray(1, 4), OUI) || body[8] !== 221 || body[9] !== body.length - 10) return null;
  if (!same(body.subarray(10, 13), OUI) || body[13] !== 4 || ![1, 2].includes(body[14])) return null;
  return { from, to, data: body.slice(15) };
}

// One local peer per board. The board initiates; the peer echoes its payload back.
export class Echo {
  count = 0;
  last = null;
  constructor(send) { this.send = send; }
  hear(bytes, channel) {
    const packet = receive(bytes, PEER);
    if (!packet) return;
    const { from, data } = packet;
    const reply = action(PEER, from, data, ++this.count);
    this.last = { from: macOf(from), size: data.length, hex: Array.from(data.slice(0, 16), b => b.toString(16).padStart(2, '0')).join(' ') };
    this.send(reply.slice(0, -4), 2e6, { channel });
  }
}
