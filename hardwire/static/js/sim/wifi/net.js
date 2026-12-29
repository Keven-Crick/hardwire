// A computer on the network of a program: it finds the program, answers it, and opens connections to it. At home it is also everything else there: the router that gives out addresses,
// the one that knows the time, and the one that knows names. Nothing here gets out of the page.
//
// DHCP, DNS and the time are ported from esp32sim, commit 60e94fc, https://github.com/mikroverk/esp32sim
// Copyright (c) 2026 Joakim Eriksson, Alice and Mattia Fiumara. SPDX-License-Identifier: MIT
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { ARP, EVERYBODY, high, IP, same } from './frames.js';
import { join, text } from './keys.js';
import { ACK, Connection, readSegment, RST, SYN } from './tcp.js';

const [PING, TCP, UDP] = [1, 6, 17];
const NOBODY = Uint8Array.of(0, 0, 0, 0);
const ALL = Uint8Array.of(255, 255, 255, 255);
const MOST = 16; // connections at a time. A chip can't have more
const CENTURIES = 2208988800; // seconds from 1900, where the time of NTP begins, to 1970
export const ipOf = (ip) => ip.join('.');

const word = (bytes, at) => (bytes[at] << 8) | bytes[at + 1];
const long = (value) => [...high(value >>> 16), ...high(value)];

// The check sum of IP, TCP, UDP and ping. more: of what it also covers.
function sumOf(bytes, more = 0) {
  let sum = more;
  for (let at = 0; at < bytes.length; at += 2) sum += (bytes[at] << 8) | (bytes[at + 1] ?? 0);
  while (sum > 0xffff) sum = (sum & 0xffff) + Math.floor(sum / 0x10000);
  return sum;
}
const seal = (bytes, at, more) => (bytes.set(high(~sumOf(bytes, more)), at), bytes);

// The options of a DHCP message: number -> bytes.
function optionsOf(message) {
  const found = {};
  if (!same(message.subarray(236, 240), [99, 130, 83, 99])) return {};
  for (let at = 240; at < message.length;) {
    const tag = message[at++];
    if (!tag) continue;
    if (tag === 255) return found;
    const n = message[at++];
    if (!n || at + n > message.length || found[tag]) return {};
    found[tag] = message.subarray(at, at + n);
    at += n;
  }
  return {};
}
const dhcp = (head, options) => join(head, [0x63, 0x82, 0x53, 0x63], ...Object.entries(options).map(([number, value]) => [+number, value.length, ...value]), [255], new Uint8Array(60));

export class Computer {
  ip = NOBODY;
  other = null; // the program: { mac, ip }, as soon as it has said something
  connections = new Map(); // its port here -> one
  port = 49152;
  count = 0; // of the packets that it has sent

  // mac: its own. give(packet): sends one, see frames.js. refused(where): the program wants to talk to somebody who isn't here.
  constructor(cpu, { mac, give, refused = () => {} }) {
    Object.assign(this, { cpu, mac, give, refused });
  }

  // Which addresses are its own, and what it does with UDP: port -> what it answers. Both are different at home and as a guest.
  owns(ip) {
    return same(ip, this.ip);
  }
  services = {};

  // The program is gone, or has got another network.
  forget() {
    this.other = this.lease = null;
    for (const connection of [...this.connections.values()]) connection.end('The connection broke off.');
  }

  // A packet from the program.
  take({ to: target, from, type, data }) {
    if (from.length !== 6 || from[0] & 1 || !from.some(Boolean) || target.length !== 6) return;
    if (!(target[0] & 1) && !same(target, this.mac)) return;
    if (type === ARP) {
      if (data.length < 28 || !same(data.subarray(0, 7), [0, 1, 8, 0, 6, 4, 0]) || ![1, 2].includes(data[7]) || !same(data.subarray(8, 14), from)) return;
      return this.finds(data);
    }
    const length = word(data, 2);
    if (type !== IP || data[0] !== 0x45 || length < 20 || length > data.length || word(data, 6) & 0xbfff || !data[8] || sumOf(data.subarray(0, 20)) !== 65535) return;
    const [sender, to] = [data.slice(12, 16), data.slice(16, 20)];
    const body = data.subarray(20, length);
    const valid = () => sumOf(body, sumOf(data.subarray(12, 20)) + data[9] + body.length) === 65535;
    if (data[9] === UDP) {
      if (body.length < 8 || word(body, 4) !== body.length || (word(body, 6) && !valid())) return;
      return this.answer(body, from, sender, to);
    }
    if (!this.owns(to) || same(sender, NOBODY)) return;
    if (data[9] === TCP && valid()) {
      const segment = readSegment(body);
      if (!segment || !this.other || !same(this.other.ip, sender) || !same(this.other.mac, from)) return;
      this.connects(segment, sender, to);
    } else if (data[9] === PING && body.length >= 8 && body[0] === 8 && sumOf(body) === 65535) {
      const back = body.slice();
      back.fill(0, 0, 4);
      this.send(PING, to, { mac: from, ip: sender }, seal(back, 2));
    }
  }

  // Who has this address? Asks and answers have the same form.
  finds(data) {
    const [mac, ip, wanted] = [data.slice(8, 14), data.slice(14, 18), data.slice(24, 28)];
    const isFree = same(ip, NOBODY); // it asks because it wants to take the address itself
    if (!isFree) this.other = { mac, ip };
    if (data[7] === 1 && this.owns(wanted) && !same(wanted, ip)) this.give({ to: mac, from: this.mac, type: ARP, data: join([0, 1, 8, 0, 6, 4, 0, 2], this.mac, wanted, mac, ip) });
  }

  answer(body, mac, ip, to) {
    const [from, port] = [word(body, 0), word(body, 2)];
    const back = this.services[port]?.call(this, body.subarray(8, word(body, 4)), mac);
    if (back) this.udp(port, from, back, to, { mac, ip });
  }

  udp(from, port, data, own, other) {
    const all = join(high(from), high(port), high(8 + data.length), [0, 0], data);
    this.send(UDP, own, other, all, 6);
  }

  // sumAt: where in `data` the check sum is that also covers the addresses.
  send(kind, own, { mac, ip }, data, sumAt) {
    if (sumAt !== undefined) seal(data, sumAt, sumOf(join(own, ip)) + kind + data.length);
    const head = seal(join([0x45, 0], high(20 + data.length), high(this.count++ & 0xffff), [0x40, 0, 64, kind, 0, 0], own, ip), 10);
    this.give({ to: mac, from: this.mac, type: IP, data: join(head, data) });
  }

  // ---- TCP ---------------------------------------------------------------------------------

  connects(segment, ip, to) {
    const connection = this.connections.get(segment.port);
    if (connection && connection.port === segment.from) return connection.take(segment);
    if (segment.flags & RST) return;
    if (segment.flags & SYN) this.refused(`${ipOf(to)}:${segment.port}`);
    const { seq, ack, flags, data } = segment;
    const back = flags & ACK ? { seq: ack, flags: RST } : { seq: 0, ack: seq + data.length + (flags & SYN ? 1 : 0), flags: RST | ACK };
    this.segment(segment.port, segment.from, back, to);
  }

  segment(from, port, { seq, ack = 0, flags, window = 0, options = [], data = [] }, own) {
    if (this.other) this.send(TCP, own, this.other, join(high(from), high(port), long(seq), long(ack), [(5 + options.length / 4) << 4, flags], high(window), [0, 0, 0, 0], options, data), 16);
  }

  // Opens a connection to a port of the program. on: { data(bytes), ended(why) }, with null for why if both sides are done. -> { write(bytes), finish(), end(why) }
  connect(port, on) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
    if (!this.other) throw new Error('The program has no network yet.');
    if (this.connections.size >= MOST) throw new Error('There are too many connections already.');
    do this.port = this.port === 65535 ? 49152 : this.port + 1;
    while (this.connections.has(this.port));
    const own = this.port;
    const connection = new Connection(this.cpu, port, { ...on, send: (segment) => this.segment(own, port, segment, this.ip), over: () => this.connections.delete(own) });
    this.connections.set(own, connection);
    return connection;
  }
}

// Everything behind the access point at home.
export class HomeNet extends Computer {
  ip = Uint8Array.of(192, 168, 1, 2); // of the one that opens connections
  router = Uint8Array.of(192, 168, 1, 1);
  free = Uint8Array.of(192, 168, 1, 100); // what the program gets

  // All that the program doesn't have itself: whoever it wants to reach, the way goes through here.
  owns(ip) {
    return !same(ip, this.other?.ip ?? this.free) && !same(ip, this.free);
  }

  services = {
    // Addresses.
    67(asks, mac) {
      const answer = { 1: 2, 3: 5 }[optionsOf(asks)[53]?.[0]]; // an offer, or that it is so
      if (asks[0] !== 1 || !answer) return;
      if (!same(asks.subarray(28, 34), mac)) return;
      if (answer === 5) this.other = this.lease = { mac: mac.slice(), ip: this.free };
      const head = new Uint8Array(236);
      head.set([2, 1, 6]);
      head.set(asks.subarray(4, 8), 4); // which question this belongs to
      head.set(this.free, 16);
      head.set(this.router, 20);
      head.set(mac, 28);
      const back = dhcp(head, { 1: [255, 255, 255, 0], 3: this.router, 6: this.router, 51: long(86400), 53: [answer], 54: this.router });
      this.udp(67, 68, back, this.router, asks[10] & 0x80 ? { mac: EVERYBODY, ip: ALL } : { mac, ip: this.free });
    },

    // Names. All of them lead to the router, which knows the time and nothing else.
    53(asks) {
      if (asks.length < 17 || asks[2] & 0xf8 || word(asks, 4) !== 1) return;
      let end = 12;
      while (asks[end]) {
        if (asks[end] > 63 || end > 266) return;
        end += asks[end] + 1;
      }
      if (end + 5 > asks.length || word(asks, end + 3) !== 1) return;
      end += 5;
      const isUsual = word(asks, end - 4) === 1; // else it wants an address with 16 bytes, for example
      const names = [];
      for (let at = 12; asks[at]; at += asks[at] + 1) names.push(new TextDecoder().decode(asks.subarray(at + 1, at + 1 + asks[at])));
      if (isUsual) this.names.set(names.join('.'), true);
      if (this.names.size > 8) this.names.delete(this.names.keys().next().value);
      return join(asks.subarray(0, 2), [0x81, 0x80, 0, 1, 0, +isUsual, 0, 0, 0, 0], asks.subarray(12, end), isUsual ? [0xc0, 12, 0, 1, 0, 1, ...long(60), 0, 4, ...this.router] : []);
    },

    // The time: that of this computer.
    123(asks) {
      if (asks.length < 48 || (asks[0] & 7) !== 3) return;
      const now = Date.now() / 1000 + CENTURIES;
      const time = [...long(now % 2 ** 32), ...long((now % 1) * 2 ** 32)];
      return join([0x24, 1, asks[2], 0xec], new Uint8Array(8), text('LOCL'), time, asks.subarray(40, 48), time, time);
    },
  };
  names = new Map(); // the last ones that the program has asked for
}

// A guest in the network of a program: it asks the program for an address.
export class GuestNet extends Computer {
  server = null;

  forget() {
    super.forget();
    this.ip = NOBODY;
    this.server = null;
  }

  // Asks for one, or for the one that it was offered.
  ask(offer) {
    const head = new Uint8Array(236);
    head.set([1, 1, 6]);
    head.set(this.mac.subarray(2), 4);
    head.set(this.mac, 28);
    this.udp(68, 67, dhcp(head, offer ? { 50: offer.ip, 53: [3], 54: offer.server } : { 53: [1], 55: [1, 3, 6] }), NOBODY, { mac: EVERYBODY, ip: ALL });
  }

  owns(ip) {
    return !same(ip, NOBODY) && same(ip, this.ip);
  }

  services = {
    68(message, mac) {
      const { 53: kind, 54: server } = optionsOf(message);
      if (message[0] !== 2 || !same(message.subarray(28, 34), this.mac) || server?.length !== 4 || !kind || !same(message.subarray(4, 8), this.mac.subarray(2))) return;
      const ip = message.slice(16, 20);
      if (kind[0] === 2) this.ask({ ip, server: server.slice() });
      if (kind[0] !== 5) return;
      this.ip = ip;
      this.server = server.slice();
      this.other = { mac: mac.slice(), ip: this.server };
      this.lease = { mac: this.mac, ip };
    },
  };
}
