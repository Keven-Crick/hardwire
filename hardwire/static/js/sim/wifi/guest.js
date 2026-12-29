// Somebody with a phone, as a program finds them that opens a Wi-Fi network of its own: joins that network with the right password, and gets an address from the program.
//
// Ported from esp32sim, commit 60e94fc, https://github.com/mikroverk/esp32sim
// Copyright (c) 2026 Joakim Eriksson, Alice and Mattia Fiumara. SPDX-License-Identifier: MIT
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { ASSOCIATE, ASSOCIATED, AUTHENTICATE, BEACON, bodyOf, DATA, DEAUTHENTICATE, DISASSOCIATE, element, frame, KEYS, keyMessage, LOCKED, packetOf, PAIR, RATES, read, readKeyMessage, same, SECURE, SIGNED, TO_NETWORK } from './frames.js';
import { join, meeting, pairKeys, text } from './keys.js';

const PATIENCE = 1e9; // ns that it waits for an answer before it starts again
const SILENCE = 3e9; // ns without a beacon after which the network is gone
const SIGN_OF_LIFE = 8e9; // ns after which it says that it is still there, because the program sends silent guests away
const CIPHERS = [0, 0x0f, 0xac]; // how the names of the usual ways to lock something begin

// How a network is locked, from its beacon: { isSafe, group: the cipher for what goes to everybody }, or null if a password is not enough or not the usual way.
function lockOf(body, isPrivate) {
  const about = element(body, 48);
  if (!about) return isPrivate ? null : { isSafe: false };
  const list = (at) => Array.from({ length: about[at] }, (_, i) => Array.from(about.subarray(at + 2 + i * 4, at + 6 + i * 4)));
  const pairs = list(6);
  const ways = list(8 + pairs.length * 4);
  const has = (all, number) => all.some((one) => same(one, [...CIPHERS, number]));
  return has(pairs, 4) && has(ways, 2) ? { isSafe: true, group: about[5] } : null;
}

export class Guest {
  state = 'away'; // then 'asks', 'joins', 'proves' and 'in'
  network = null; // { mac, name, channel, isSafe, group }
  problem = null; // why it can't join
  sent = 0; // frames

  // send(frame, ns): a frame for the program, after this time. findKey(name): the master key of the network with this name, from the local configuration. net: its computer, see net.js.
  constructor(cpu, { send, findKey, net }) {
    Object.assign(this, { cpu, send, findKey, net });
    this.patience = cpu.alarm(() => this.waited());
    this.silence = cpu.alarm(() => this.lose());
    this.life = cpu.alarm(() => this.lives());
  }

  get mac() {
    return this.net.mac;
  }

  get channel() {
    return this.network?.channel ?? 1;
  }

  lose(problem = null) {
    this.state = 'away';
    this.network = this.keys = null;
    this.problem = problem;
    this.from = this.cpu.now + PATIENCE; // not at once again
    for (const alarm of [this.patience, this.silence, this.life]) this.cpu.set(alarm, Infinity);
    this.net.forget();
  }

  waited() {
    if (this.state !== 'in') return this.lose(this.state === 'proves' ? 'It doesn\'t accept the password.' : null);
    if (this.net.owns(this.net.ip)) return;
    this.net.ask();
    this.cpu.set(this.patience, this.cpu.now + PATIENCE);
  }

  goes(state) {
    this.state = state;
    this.cpu.set(this.patience, this.cpu.now + PATIENCE);
  }

  // A frame to the network.
  tell(kind, ...body) {
    const { mac } = this.network;
    this.send(frame(kind, 0, mac, this.mac, mac, this.sent++, ...body), 300e3);
  }

  lives() {
    const { mac } = this.network;
    this.send(frame(0x48, TO_NETWORK, mac, this.mac, mac, this.sent++), 0);
    this.cpu.set(this.life, this.cpu.now + SIGN_OF_LIFE);
  }

  // The network of the program has sent a frame.
  hear(all) {
    const it = read(all);
    const { kind, to, from, body } = it;
    if (kind === BEACON) return this.sees(from, body);
    const isForUs = same(to, this.mac);
    if (this.state === 'away' || !same(from, this.network.mac) || (!isForUs && !(to[0] & 1))) return;
    if (kind === DEAUTHENTICATE || kind === DISASSOCIATE) this.lose();
    else if (kind === DATA) this.pass(packetOf(it, to[0] & 1 && this.network.group === 2 ? 12 : 8)); // the older cipher has 12 bytes behind
    else if (kind === AUTHENTICATE && this.state === 'asks' && body[2] === 2) {
      if (body[4]) return this.lose(`It refuses with status ${body[4]}.`);
      const { name, isSafe } = this.network;
      this.goes('joins');
      this.tell(ASSOCIATE, [isSafe ? 0x11 : 1, 4, 10, 0, 0, text(name).length], text(name), RATES, this.lock());
    } else if (kind === ASSOCIATED && this.state === 'joins') {
      if (body[2] || body[3]) return this.lose(`It refuses with status ${body[2] | (body[3] << 8)}.`);
      this.goes(this.network.isSafe ? 'proves' : 'in');
      if (!this.network.isSafe) this.enters();
    }
  }

  // What it says about how it locks: as the network does.
  lock() {
    const { isSafe, group } = this.network;
    return isSafe ? [48, 20, 1, 0, ...CIPHERS, group, 1, 0, ...CIPHERS, 4, 1, 0, ...CIPHERS, 2, 0, 0] : [];
  }

  sees(mac, body) {
    if (this.state !== 'away') {
      if (same(mac, this.network.mac)) this.cpu.set(this.silence, this.cpu.now + SILENCE);
      return;
    }
    if (this.cpu.now < (this.from ?? 0)) return;
    const name = new TextDecoder().decode(element(body.subarray(12), 0));
    const lock = lockOf(body.subarray(12), body[10] & 0x10);
    if (!lock) {
      this.problem = 'It wants more than a password, or uses an old way to lock.';
      return;
    }
    this.network = { mac: mac.slice(), name, channel: element(body.subarray(12), 3)?.[0] ?? 1, ...lock };
    this.key = lock.isSafe ? this.findKey(name) : null;
    if (lock.isSafe && !this.key) return this.lose('Its password wasn\'t found.');
    this.problem = null;
    this.cpu.set(this.silence, this.cpu.now + SILENCE);
    this.goes('asks');
    this.tell(AUTHENTICATE, [0, 0, 1, 0, 0, 0]);
  }

  enters() {
    this.goes('in');
    this.net.ask();
    this.cpu.set(this.life, this.cpu.now + SIGN_OF_LIFE);
  }

  // A packet from the program.
  pass(packet) {
    if (!packet || same(packet.from, this.mac)) return; // its own ones to everybody come back
    if (packet.type !== KEYS) {
      if (this.state === 'in') this.net.take(packet);
      return;
    }
    const message = readKeyMessage(packet.data);
    if (!message || this.state !== 'proves' || !this.key) return;
    const answer = (more) => this.give({ to: this.network.mac, from: this.mac, ...keyMessage({ count: message.count, sign: this.keys.sign, ...more }) });
    if (message.what === 0x8a) {
      this.counter = message.count;
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      this.keys = pairKeys(this.key, meeting([this.network.mac, this.mac], [message.nonce, nonce]));
      answer({ what: 2 | PAIR | SIGNED, nonce, data: this.lock() });
    } else if (message.what === 0x13ca && message.count > this.counter && this.keys && message.isSignedBy(this.keys.sign)) {
      answer({ what: 2 | PAIR | SIGNED | SECURE });
      this.locked = 0;
      if (this.state !== 'in') this.enters();
    }
  }

  // A packet for the program.
  give(packet) {
    if (this.state === 'away') return;
    const isLocked = this.state === 'in' && this.network.isSafe;
    this.send(frame(DATA, TO_NETWORK | (isLocked ? LOCKED : 0), this.network.mac, this.mac, packet.to, this.sent++, bodyOf(packet, isLocked ? ++this.locked : null, false)), 300e3);
  }
}
