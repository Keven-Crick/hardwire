// Frames of IEEE 802.11: how they begin, what is in them, and how what they carry becomes a packet and back.
//
// Ported from esp32sim, commit 60e94fc, https://github.com/mikroverk/esp32sim
// Copyright (c) 2026 Joakim Eriksson, Alice and Mattia Fiumara. SPDX-License-Identifier: MIT
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { join, text } from './keys.js';

// The first byte says what kind it is.
export const [ASSOCIATE, ASSOCIATED, REASSOCIATE, PROBE, PROBED, BEACON, DISASSOCIATE, AUTHENTICATE, DEAUTHENTICATE, DATA] = [0x00, 0x10, 0x20, 0x40, 0x50, 0x80, 0xa0, 0xb0, 0xc0, 0x08];
export const [TO_NETWORK, FROM_NETWORK, LOCKED] = [0x01, 0x02, 0x40]; // bits of the second one
export const EVERYBODY = new Uint8Array(6).fill(0xff);
export const [IP, ARP, KEYS] = [0x0800, 0x0806, 0x888e]; // what a packet is
const SNAP = [0xaa, 0xaa, 3, 0, 0, 0]; // stands before that
const QOS = 0x80; // in the first byte of data: the header is 2 bytes longer
const EMPTY = 0x40; // and: nothing is in there, it only says that the sender is still here

export const same = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
export const macOf = (mac) => Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join(':');
export const low = (value) => [value & 255, (value >> 8) & 255];
export const high = (value) => [(value >> 8) & 255, value & 255];

// count: of the frames that the sender has sent. third: the network, or where a packet comes from or goes to.
export const frame = (kind, flags, to, from, third, count, ...body) => join([kind, flags, 0, 0], to, from, third, low((count & 0xfff) << 4), ...body);

export function read(all) {
  const kind = all[0] & 0xfc;
  const isData = (kind & 0x0c) === DATA;
  return {
    kind: isData ? DATA : kind, flags: all[1], to: all.subarray(4, 10), from: all.subarray(10, 16), third: all.subarray(16, 22),
    body: isData && kind & EMPTY ? null : all.subarray(isData && kind & QOS ? 26 : 24),
  };
}

// The elements at the end of a frame: a number, a length, and that many bytes. Undefined if it isn't there.
export function element(body, id) {
  for (let at = 0; at + 2 <= body.length; at += 2 + body[at + 1]) if (body[at] === id && at + 2 + body[at + 1] <= body.length) return body.subarray(at + 2, at + 2 + body[at + 1]);
  return undefined;
}

export const RATES = [1, 8, 0x82, 0x84, 0x8b, 0x96, 0x0c, 0x12, 0x18, 0x24, 50, 4, 0x30, 0x48, 0x60, 0x6c]; // 1 to 54 Mbit/s
export const SAFE = [48, 20, 1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 2, 0, 0]; // WPA2 with a password and CCMP

// What a network says about itself in its beacons.
export const about = ({ name, channel, isSafe }) => join([0, text(name).length], text(name), RATES, [3, 1, channel, 5, 4, 0, 1, 0, 0], isSafe ? SAFE : []);
export const abilities = ({ isSafe }) => low(0x0401 | (isSafe ? 0x10 : 0));

// A packet is { to, from, type, data }. A real radio locks what is in a frame of a safe network, with 8 bytes in front of it and 8 behind. The radio here has these bytes too, but
// locks nothing: no program can see that, because the chip does that by itself.
export function packetOf({ flags, to, from, third, body }, behind = 8) {
  if (!body) return null;
  const inside = flags & LOCKED ? body.subarray(8, -behind) : body;
  if (inside.length < 8 || !SNAP.every((byte, i) => inside[i] === byte)) return null;
  const ends = flags & TO_NETWORK ? { to: third, from } : { to, from: third };
  return { ...ends, type: (inside[6] << 8) | inside[7], data: inside.subarray(8) };
}

// The other way round. number: how many locked frames there were before, or null in an open network. isForAll: it was locked with the key that all share.
export function bodyOf({ type, data }, number, isForAll) {
  const inside = [SNAP, high(type), data];
  if (number === null) return join(...inside);
  return join([...low(number), 0, isForAll ? 0x60 : 0x20, ...low(number >>> 16), 0, 0], ...inside, new Uint8Array(8));
}

// Messages of the handshake in which both sides get the keys of a safe network.
export const [PAIR, ANSWER, SIGNED, SECURE] = [0x0008, 0x0080, 0x0100, 0x0200]; // bits of `what`

export function keyMessage({ what, count, nonce = new Uint8Array(32), data = [], sign }) {
  const message = join([2, 3], high(95 + data.length), [2], high(what), [0, 16, 0, 0, 0, 0], high(count >>> 16), high(count), nonce, new Uint8Array(48), high(data.length), data);
  if (sign) message.set(sign(message).subarray(0, 16), 81);
  return { type: KEYS, data: message };
}

export function readKeyMessage(bytes) {
  const length = 4 + ((bytes[2] << 8) | bytes[3]);
  if (bytes[1] !== 3 || length < 99 || length > bytes.length || bytes[4] !== 2 || bytes.subarray(9, 13).some(Boolean) || length !== 99 + bytes[97] * 256 + bytes[98]) return null;
  const message = bytes.slice(0, length);
  const signature = message.slice(81, 97);
  message.fill(0, 81, 97);
  return {
    what: (message[5] << 8) | message[6], count: ((message[13] << 24) | (message[14] << 16) | (message[15] << 8) | message[16]) >>> 0, nonce: message.slice(17, 49), data: message.subarray(99),
    isSignedBy: (sign) => same(sign(message).subarray(0, 16), signature),
  };
}
