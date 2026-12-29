// Virtual WPA2 access point for one station.
//
// Ported from esp32sim, commit 60e94fc, https://github.com/mikroverk/esp32sim
// Copyright (c) 2026 Joakim Eriksson, Alice and Mattia Fiumara. SPDX-License-Identifier: MIT
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { abilities, about, ANSWER, ASSOCIATE, ASSOCIATED, AUTHENTICATE, BEACON, bodyOf, DATA, DEAUTHENTICATE, DISASSOCIATE, element, EVERYBODY, frame, FROM_NETWORK, high, KEYS, keyMessage, LOCKED, low, packetOf, PAIR, PROBE, PROBED, RATES, read, readKeyMessage, REASSOCIATE, SAFE, same, SECURE, SIGNED } from './frames.js';
import { join, meeting, pairKeys, wrap } from './keys.js';

const CHANNEL = 6;
const BEAT = 102.4e6; // ns from one beacon to the next
const PATIENCE = 1e9; // ns that it waits for an answer in the handshake
const TRIES = 4;
const TOO_LATE = 15; // the reason why it then sends the program away
const random = (count) => crypto.getRandomValues(new Uint8Array(count));

export class Home {
  name = 'Hardwire';
  isOn = true;
  channel = CHANNEL;
  member = null; // the program, once it has joined: { mac, point, isIn: it may send packets }
  sent = 0; // frames

  // send(frame, ns): a frame for the program, after this time. take(packet): the network behind it.
  constructor(cpu, { send, take }) {
    Object.assign(this, { cpu, send, take });
    this.points = [{ mac: Uint8Array.of(2, 0x48, 0x57, 0, 1, 1), isSafe: true }];
    this.onLeave = () => {};
    this.beat = cpu.alarm(() => this.beacon());
    this.patience = cpu.alarm(() => this.ask());
  }

  // The radio of the chip begins to listen, or stops.
  listens(isOn) {
    if (!isOn) this.lose();
    this.cpu.set(this.beat, isOn && this.isOn ? this.cpu.now + BEAT : Infinity);
  }

  lose() {
    this.member = null;
    this.onLeave();
    this.cpu.set(this.patience, Infinity);
  }

  // A frame from one of the two.
  tell(point, kind, to, ...body) {
    this.send(frame(kind, 0, to, point.mac, point.mac, this.sent++, ...body), 300e3);
  }

  describe(point, kind, to) {
    const now = Math.floor(this.cpu.now / 1000); // in us, as 8 bytes
    const more = { ...point, name: this.name, channel: CHANNEL };
    this.tell(point, kind, to, low(now), low(now >>> 16), low(now / 2 ** 32), [0, 0, 100, 0], abilities(point), about(more));
  }

  beacon() {
    for (const point of this.member ? [this.member.point] : this.points) this.describe(point, BEACON, EVERYBODY);
    this.cpu.set(this.beat, this.cpu.now + BEAT);
  }

  // The program has sent a frame.
  hear(all) {
    if (!this.isOn) return;
    const it = read(all);
    const { kind, to, from, body } = it;
    if (kind === PROBE) {
      const name = new TextDecoder().decode(element(body, 0) ?? new Uint8Array(0));
      if (!name || name === this.name) for (const point of this.points) this.describe(point, PROBED, from);
      return;
    }
    const point = this.points.find(({ mac }) => same(mac, to));
    if (!point) return;
    if (kind === AUTHENTICATE && body[2] === 1) this.tell(point, AUTHENTICATE, from, [body[0], body[1], 2, 0, body[0] ? 13 : 0, 0]); // 13: only without any other way of proof
    else if (kind === ASSOCIATE || kind === REASSOCIATE) this.join(point, from.slice());
    else if (kind === DEAUTHENTICATE || kind === DISASSOCIATE) this.lose();
    else if (kind === DATA && this.member && same(from, this.member.mac)) this.pass(packetOf(it));
  }

  join(point, mac) {
    this.lose();
    this.member = { mac, point, isIn: !point.isSafe, tries: 0, count: 0, locked: 0, nonce: random(32), keys: null };
    this.tell(point, ASSOCIATED, mac, abilities(point), [0, 0, 1, 0xc0], RATES);
    if (point.isSafe) this.cpu.set(this.patience, this.cpu.now + 30e6);
  }

  // The first message of the handshake. If no good answer comes, it asks again, and in the end it sends the program away.
  ask() {
    const { member, cpu } = this;
    if (member.tries++ === TRIES) {
      this.tell(member.point, DEAUTHENTICATE, member.mac, [TOO_LATE, 0]);
      return this.lose();
    }
    this.give({ to: member.mac, from: member.point.mac, ...keyMessage({ what: 2 | PAIR | ANSWER, count: ++member.count, nonce: member.nonce }) });
    cpu.set(this.patience, cpu.now + PATIENCE);
  }

  // A packet from the program.
  pass(packet) {
    if (!packet) return;
    if (packet.type !== KEYS) {
      if (this.member.isIn) this.take(packet);
      return;
    }
    const { member, cpu } = this;
    const message = readKeyMessage(packet.data);
    if (!message || !(message.what & SIGNED) || message.count !== member.count) return;
    if (message.what & SECURE) {
      if (member.keys && message.what === 0x30a && message.isSignedBy(member.keys.sign)) member.isIn = true;
      return;
    }
    if (member.keys || !this.key || !member.tries || message.what !== 0x10a) return;
    const both = meeting([member.point.mac, member.mac], [member.nonce, message.nonce]);
    const keys = pairKeys(this.key, both);
    if (!message.isSignedBy(keys.sign)) return;
    member.keys = keys;
    cpu.set(this.patience, Infinity);
    const shared = join(SAFE, [0xdd, 22, 0, 0x0f, 0xac, 1, 1, 0], random(16), [0xdd, 0]); // the key for what goes to everybody
    this.give({ to: member.mac, from: member.point.mac, ...keyMessage({ what: 0x13ca, count: ++member.count, nonce: member.nonce, data: wrap(member.keys.hide, shared), sign: member.keys.sign }) });
  }

  // A packet for the program.
  give(packet) {
    const { member } = this;
    if (!member) return;
    const isLocked = member.isIn && member.point.isSafe;
    const { to, from } = packet;
    this.send(frame(DATA, FROM_NETWORK | (isLocked ? LOCKED : 0), to, member.point.mac, from, this.sent++, bodyOf(packet, isLocked ? ++member.locked : null, to[0] & 1)), 300e3);
  }
}
