// The wireless chip on the Pico W and the Pico 2 W, a CYW43439 from Infineon, for programs that leave its radio off. They need it too, because the LED of
// these boards hangs on one of its pins. So it starts, takes its firmware and answers the first commands. The firmware itself never runs.
//
// Three wires lead to it: select, clock, and one for data in both directions, where it also says between two commands that it has a packet. What goes over
// them is known from the driver in embassy (github.com/embassy-rs/embassy, cyw43, MIT or Apache-2.0). This contains nothing of it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

// The first 32 bits of a command say in which part of the chip something is read or written, where, and how many bytes.
const [BUS, INSIDE, PACKETS] = [0, 1, 2];

// Registers of the bus. Each byte has an address of its own.
const [CONTROL, INTERRUPTS, STATUS, TEST, DELAY] = [0x00, 0x04, 0x08, 0x14, 0x1d];
const [WHOLE_WORDS, LOW_BYTE_FIRST] = [1, 2]; // bits of CONTROL
const HAS_PACKET = 0x20; // of INTERRUPTS
const READY = 0x20; // of STATUS. With a packet: 0x100, and its length from bit 9 on

// Registers of the part that leads inside. Below them is a window of 32 KB, which three of them move.
const OWN = 0x10000;
const [WINDOW, DROP, CLOCK, SLEEP] = [0x0a, 0x0d, 0x0e, 0x1f];
const CLOCKS_RUN = 0xc0; // bits of CLOCK

const MEMORY = 0x80000;
const [CHIP, NUMBER] = [0x18000000, 43439]; // where it says what it is
const HELD = [0x18103800, 0x18104800]; // the resets of its processor and its memory, on until the program has loaded the firmware
const BLUETOOTH = 0x18000c7c; // a register that only a program with Bluetooth uses

// A packet: 12 bytes with its length and a number, then for a command 16 more, then what belongs to it.
const [HEAD, COMMAND_HEAD] = [12, 16];
const COMMANDS = 0; // the kind of packet
const REGISTERS = 1000; // as many are kept at most. The driver uses a few dozen
const CREDIT = 16; // how many more packets may come. As many can wait for the program, and further ones are lost
const [UP, GET, SET] = [2, 262, 263]; // commands: switch on the radio, read and write a setting that has a name
const CHANGES = 2; // a bit in the head of a command: it wants nothing back but that it is done
const ADDRESS = [0x28, 0xcd, 0xc1, 0, 0, 1]; // what the network would know it by. The first three bytes are those of Raspberry Pi

const u32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;

export class Wireless {
  isSelected = false;
  led = false;

  // say(level): what it puts on the data wire. onLed(isOn). onRadio(): the program switches on Wi-Fi or Bluetooth
  constructor({ say, onLed, onRadio }) {
    Object.assign(this, { say, onLed, onRadio });
    this.power(false);
  }

  power(isOn) {
    if (isOn === this.isOn) return;
    this.isOn = isOn;
    this.bus = new Uint8Array(0x100);
    this.bus.set([0xad, 0xbe, 0xed, 0xfe], TEST);
    this.own = new Uint8Array(0x20);
    this.memory = new Uint8Array(isOn ? MEMORY : 0);
    this.registers = new Map([[CHIP, NUMBER & 0xff], [CHIP + 1, NUMBER >> 8], ...HELD.map((at) => [at, 1])]); // behind the memory, by address
    this.packets = []; // for the program
    this.light(false);
  }

  light(isOn) {
    if (isOn !== this.led) this.onLed((this.led = isOn));
  }

  // ---- The wires ---------------------------------------------------------------------------

  select(isOn) {
    if (isOn === this.isSelected) return;
    this.isSelected = isOn;
    if (isOn) {
      Object.assign(this, { bits: 0, word: 0, sent: [] });
      return;
    }
    if (this.bits > 32 && this.part === PACKETS) {
      if (this.isWrite) this.take(this.sent);
      else this.packets.shift();
    }
    this.say(this.isOn && this.packets.length > 0);
  }

  // The clock rises. level: what the program has put on the data wire. The answer to a command begins with the next bit.
  tick(level) {
    if (!this.isSelected || !this.isOn) return;
    const n = this.bits++;
    if (n < 32 || this.isWrite) {
      this.word = (this.word << 1) | level;
      if (n % 32 < 31) return;
      const word = this.turn(this.word);
      if (n > 31) this.write(word);
      else {
        this.isWrite = word >>> 31 === 1;
        this.part = (word >>> 28) & 3;
        this.at = (word >>> 11) & 0x1ffff;
        this.length = word & 0x7ff;
        this.late = this.part === INSIDE ? this.bus[DELAY] : 0; // bytes that come before the answer
      }
      return;
    }
    if (n % 32 === 0) this.word = this.turn(this.read((n - 32) / 8 - this.late));
    this.say(this.word >>> 31 === 1);
    this.word <<= 1;
  }

  // A word as it goes over the wire, or back: at first in two halves with the lower one first, later whole, with either end first.
  turn(word) {
    const how = this.bus[CONTROL];
    if (!(how & WHOLE_WORDS)) return ((word << 16) | (word >>> 16)) >>> 0;
    return how & LOW_BYTE_FIRST ? ((word << 24) | ((word & 0xff00) << 8) | ((word >>> 8) & 0xff00) | (word >>> 24)) >>> 0 : word >>> 0;
  }

  read(from) {
    let word = 0;
    for (let i = 0; i < 4; i++) if (from + i >= 0 && from + i < this.length) word |= this.byte(this.at + from + i) << (i * 8);
    return word >>> 0;
  }

  write(word) {
    for (let i = 0; i < 4 && this.length > 0; i++, this.length--) this.setByte(this.at++, (word >>> (i * 8)) & 0xff);
  }

  // ---- What is behind them -----------------------------------------------------------------

  byte(at) {
    const { part, packets, own, bus } = this;
    if (part === PACKETS) return packets[0]?.[at] ?? 0;
    if (part === BUS) {
      const [first] = packets;
      if (at >> 1 === INTERRUPTS >> 1) return at === INTERRUPTS && first ? HAS_PACKET : 0;
      if (at >> 2 === STATUS >> 2) return ((READY | (first ? 0x100 | (first.length << 9) : 0)) >>> ((at & 3) * 8)) & 0xff;
      return bus[at & 0xff];
    }
    if (at >= OWN) {
      const value = own[at & 0x1f];
      return (at & 0x1f) === CLOCK ? value | CLOCKS_RUN : (at & 0x1f) === SLEEP ? value | ((value & 1) << 1) : value;
    }
    const inside = this.inside(at);
    return this.memory[inside] ?? this.registers.get(inside) ?? 0;
  }

  setByte(at, value) {
    if (this.part === PACKETS) this.sent.push(value);
    else if (this.part === BUS) {
      if (at < TEST || at > TEST + 3) this.bus[at & 0xff] = value;
    } else if (at >= OWN) {
      this.own[at & 0x1f] = value;
      if ((at & 0x1f) === DROP && value & 1) this.packets.shift();
    } else {
      const inside = this.inside(at);
      if (inside >> 2 === BLUETOOTH >> 2) this.onRadio();
      if (inside < MEMORY) this.memory[inside] = value;
      else if (this.registers.has(inside) || this.registers.size < REGISTERS) this.registers.set(inside, value);
    }
  }

  inside(at) {
    const { own } = this;
    return ((own[WINDOW + 2] << 24) | (own[WINDOW + 1] << 16) | ((own[WINDOW] & 0x80) << 8) | (at & 0x7fff)) >>> 0;
  }

  // ---- Commands ----------------------------------------------------------------------------

  take(packet) {
    const at = packet[7]; // where what is in it begins
    if ((packet[5] & 15) !== COMMANDS || packet.length < at + COMMAND_HEAD || this.packets.length >= CREDIT) return;
    const what = u32(packet, at);
    const length = packet[at + 8] & CHANGES ? 0 : u32(packet, at + 4) & 0xffff;
    const answer = this.obey(what, packet.slice(at + COMMAND_HEAD), length);
    const size = HEAD + COMMAND_HEAD + length;
    const back = new Uint8Array(size);
    back.set([size & 0xff, size >> 8, ~size & 0xff, (~size >> 8) & 0xff, packet[4], COMMANDS, 0, HEAD, 0, (packet[4] + CREDIT) & 0xff]);
    back.set(packet.slice(at, at + 12), HEAD); // the last four bytes say what went wrong: nothing
    back.set(answer.slice(0, length), HEAD + COMMAND_HEAD);
    this.packets.push(back);
  }

  obey(what, data, length) {
    if (what === UP) this.onRadio();
    if (what !== GET && what !== SET) return [];
    const end = data.indexOf(0);
    const name = String.fromCharCode(...data.slice(0, end));
    if (what === GET) return name === 'cur_etheraddr' ? ADDRESS : name === 'ccgpioin' ? [+this.led | 4] : new Uint8Array(length); // 4: power comes over USB
    if (name === 'gpioout' && data[end + 1] & 1) this.light((data[end + 5] & 1) === 1);
    return [];
  }
}
