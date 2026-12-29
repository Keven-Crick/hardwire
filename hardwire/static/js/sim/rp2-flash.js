// The unit of the RP2040 that sends commands to the flash (SSI), for programs that store something there: EEPROM, files, settings. rp2350js can only read
// with it. For the RP2350 it has everything.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { BasePeripheral } from '../../vendor/rp2350js.js';

const [ENABLE, SENDING, RECEIVED, STATUS, DATA, BEHIND_DATA] = [0x08, 0x20, 0x24, 0x28, 0x60, 0xf0];
const isData = (offset) => offset >= DATA && offset < BEHIND_DATA;
const [HAS_ROOM, IS_EMPTY, HAS_DATA] = [2, 4, 8]; // bits of STATUS
const SELECT = 0x0c; // among the registers of the pins: the one that selects the flash
const HELD_LOW = 2 << 8; // its value while the program selects the flash by hand, as the boot ROM does

// Commands that the flash answers, with the bytes that come before its answer: the command, an address, and what only takes time.
const ANSWERED = { 0x03: 4, 0x0b: 5, 0x4b: 5, 0x05: 1, 0x15: 1, 0x35: 1, 0x9f: 1 };
const READS = [0x03, 0x0b];
const AT_ADDRESS = [0x02, 0x20, 0x52, 0xd8]; // write, and erase 4, 32 or 64 KB
const LONGEST = 4 + 256; // bytes of a command: itself, an address and a page to write
const WAITING = 16; // answers that the unit can hold. Further ones are lost

export class FlashPort extends BasePeripheral {
  regs = new Uint32Array(0x400);
  answers = [];
  frame = []; // the command that has been sent since the flash was selected
  count = 0; // how many bytes went over the wire since then. While the flash answers, the program sends some that mean nothing
  isHeld = false;

  // flash: a FlashChip
  constructor(mcu, flash) {
    super(mcu, 'SSI');
    this.flash = flash;
    this.pins = new Pins(mcu, (isHeld) => {
      this.isHeld = isHeld;
      this.finish();
    });
  }

  readUint32(offset) {
    if (isData(offset)) return this.answers.shift() ?? 0;
    if (offset === SENDING) return 0;
    if (offset === RECEIVED) return this.answers.length;
    if (offset !== STATUS) return this.regs[offset >> 2];
    if (!this.isHeld) this.finish(); // the program waits until everything is sent. The unit selects the flash no longer than that
    return HAS_ROOM | IS_EMPTY | (this.answers.length ? HAS_DATA : 0);
  }

  writeUint32(offset, value) {
    if (isData(offset)) {
      const answer = this.exchange(value & 0xff);
      if (this.answers.length < WAITING) this.answers.push(answer);
    } else this.regs[offset >> 2] = value;
    if (offset === ENABLE && !value) this.answers = [];
  }

  exchange(byte) {
    const { flash, frame } = this;
    if (frame.length < LONGEST) frame.push(byte);
    const [command] = frame;
    const at = this.count++ - ANSWERED[command];
    if (!(at >= 0)) return 0xff;
    return READS.includes(command) ? flash.run(command, this.address + at, [], 1)[0] : flash.run(command, 0, [], 8)[at & 7]; // the longest is its serial number
  }

  get address() {
    return (this.frame[1] << 16) | (this.frame[2] << 8) | this.frame[3];
  }

  // The flash does what it was told once it isn't selected any more.
  finish() {
    const { frame } = this;
    const [command] = frame;
    if (frame.length && !(command in ANSWERED)) {
      const hasAddress = AT_ADDRESS.includes(command);
      this.flash.run(command, hasAddress ? this.address : 0, frame.slice(hasAddress ? 4 : 1), 0);
    }
    this.frame = [];
    this.count = 0;
  }
}

// The pins of the flash (IO_QSPI).
class Pins extends BasePeripheral {
  regs = new Uint32Array(0x400);

  constructor(mcu, onSelect) {
    super(mcu, 'IO_QSPI');
    this.onSelect = onSelect;
  }

  readUint32(offset) {
    return this.regs[offset >> 2];
  }

  writeUint32(offset, value) {
    const changes = this.regs[offset >> 2] ^ value;
    this.regs[offset >> 2] = value;
    if (offset === SELECT && changes & (3 << 8)) this.onSelect((value & (3 << 8)) === HELD_LOW);
  }
}
