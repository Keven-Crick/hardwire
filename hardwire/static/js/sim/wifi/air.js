// What is around the radio of a chip: the Wi-Fi at home, which a program can join, and a guest who joins the network that a program opens. All of it is in the page, and nothing gets out.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Echo, withFcs } from './now.js';
import { DATA, FROM_NETWORK, read, same } from './frames.js';
import { masterKey, text } from './keys.js';
import { Guest } from './guest.js';
import { Home } from './home.js';
import { GuestNet, HomeNet, ipOf } from './net.js';

export class Air {
  refused = new Set(); // the last places outside that the program wanted to reach

  // toChip(frame, ns, about): a frame for the chip, after this time. about: { channel, isForNetwork: for the one that the program has opened }.
  constructor(cpu, { toChip }) {
    this.echo = new Echo(toChip);
    const net = (this.homeNet = new HomeNet(cpu, {
      mac: Uint8Array.of(2, 0x48, 0x57, 0, 0, 1),
      give: (packet) => this.home.give(packet),
      refused: (where) => {
        this.refused.add(where);
        if (this.refused.size > 8) this.refused.delete(this.refused.values().next().value);
      },
    }));
    this.home = new Home(cpu, { send: (frame, ns) => toChip(frame, ns, { channel: this.home.channel }), take: (packet) => net.take(packet) });
    this.home.onLeave = () => net.forget();
    this.guest = new Guest(cpu, {
      send: (frame, ns) => toChip(frame, ns, { channel: this.guest.channel, isForNetwork: true }), findKey: (name) => name === this.guestName ? this.guestKey : null,
      net: new GuestNet(cpu, { mac: Uint8Array.of(2, 0x48, 0x57, 0, 2, 1), give: (packet) => this.guest.give(packet) }),
    });
  }

  // Only explicit virtual credentials. Never inspect the sketch's memory or accept an open fallback.
  configure(name, passphrase, own = false) {
    if (!name || text(name).length > 32 || !/^[ -~]{8,63}$/.test(passphrase)) throw Error('Use a test SSID and 8 to 63 printable ASCII characters.');
    const key = masterKey(passphrase, name);
    if (own) {
      this.guest.lose();
      this.guestName = name;
      this.guestKey = key;
    } else {
      this.home.lose();
      this.home.name = name;
      this.home.key = key;
    }
  }

  listens(isOn) {
    this.home.listens(isOn);
    if (isOn) return;
    this.guest.lose();
  }

  // The chip has sent a frame. It is one of its own network, or from somebody who wants to join another one.
  hear(frame) {
    if (frame.length < 24 || frame[0] & 3 || (frame[1] & 3) === 3) return;
    if (frame[0] === 0xd0) return this.echo.hear(withFcs(frame), this.home.member?.isIn ? this.home.channel : 1);
    const { kind, flags, from, third } = read(frame);
    if (kind === DATA ? flags & FROM_NETWORK : same(from, third)) this.guest.hear(frame);
    else this.home.hear(frame);
  }

  // Where the program can be reached: the one that it has joined, and the one that it has opened. -> [{ name, ip, net, isOwn }]
  get networks() {
    const { home, homeNet, guest } = this;
    const all = [];
    if (home.member?.isIn) all.push({ name: home.name, ip: homeNet.other && ipOf(homeNet.other.ip), net: homeNet, isOwn: false });
    if (guest.state === 'in') all.push({ name: guest.network.name, ip: guest.net.server && ipOf(guest.net.server), net: guest.net, isOwn: true });
    return all;
  }
}
