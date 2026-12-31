// The flash and the PSRAM of an ESP32 chip: the memory chips, the unit that sends them commands, and the cache that shows the flash to the program.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

const PAGE = 256; // bytes that can be written at a time
const ROOM = 64; // bytes of a command that fit into the registers

// A flash chip of the size that the board has. maker: the first byte of its ID, 0xc8 for a GD25Q from GigaDevice, 0xef for a W25Q from Winbond.
// run() takes a command as it comes over the wire.
export class FlashChip {
  busy = 0; // until when
  status = [0, 2, 0]; // four lines may be used
  mayWrite = false;
  fourByte = false; // 32-bit addresses, for chips above 16 MB

  // memory: a part of cpu.memory
  constructor(cpu, memory, maker = 0xc8) {
    Object.assign(this, { cpu, memory, maker, size: memory.length });
  }

  run(command, address, data, wanted) {
    const { memory, size } = this;
    const answer = new Uint8Array(wanted);
    const at = (address >>> 0) % size;
    const erase = (step, ns) => {
      const from = at - (at % step);
      this.write(from, step, ns, () => memory.fill(0xff, from, from + step));
    };
    switch (command) {
      case 0x9f:
        answer.set([this.maker, 0x40, Math.log2(size)].slice(0, wanted));
        break;
      case 0x05:
        answer.fill(this.status[0] | (this.busy > this.cpu.now ? 1 : 0) | (this.mayWrite ? 2 : 0));
        break;
      case 0x35: case 0x15:
        answer.fill(this.status[command === 0x35 ? 1 : 2]);
        break;
      case 0x01: case 0x31:
        this.write(0, 0, 1e6, () => {
          if (command === 0x31) this.status[1] = data[0];
          else [this.status[0], this.status[1]] = [data[0] & 0xfc, data[1] ?? this.status[1]];
        });
        break;
      case 0x06: case 0x50:
        this.mayWrite = true;
        break;
      case 0x04:
        this.mayWrite = false;
        break;
      case 0xb7:
        this.fourByte = true;
        break;
      case 0xe9:
        this.fourByte = false;
        break;
      case 0x03: case 0x0b: case 0x3b: case 0xbb: case 0x6b: case 0xeb:
      case 0x13: case 0x0c: case 0x3c: case 0xbc: case 0x6c: case 0xec:
        for (let i = 0; i < wanted; i++) answer[i] = memory[(at + i) % size];
        break;
      case 0x02: case 0x32: case 0x12: case 0x34: {
        const from = at - (at % PAGE);
        this.write(from, PAGE, 4e5, () => data.forEach((byte, i) => (memory[from + ((at + i) % PAGE)] &= byte))); // writing can only clear bits
        break;
      }
      case 0x20: case 0x21: erase(0x1000, 45e6); break;
      case 0x52: case 0x5c: erase(0x8000, 150e6); break;
      case 0xd8: case 0xdc: erase(0x10000, 250e6); break;
      case 0x60: case 0xc7: erase(size, 10e9); break;
      case 0x4b:
        answer.forEach((_, i) => (answer[i] = i * 17)); // its serial number
        break;
    }
    return answer;
  }

  write(from, count, ns, change) {
    if (!this.mayWrite) return;
    if (count) this.cpu.core.changes(this.memory.byteOffset + from, count);
    change();
    this.mayWrite = false;
    this.busy = this.cpu.now + ns;
  }
}

// A PSRAM of AP Memory: more RAM, on the same wires as the flash. The program sets it up with these commands, then the cache shows it in the memory of the
// chip. There are some with four lines and some with eight, and each kind knows only its own commands.
class PsramChip {
  // memory: a part of cpu.memory
  constructor(cpu, memory, lines) {
    const size = Math.log2(memory.length) - 21; // 0 for 2 MB, 1 for 4 MB, ...
    const id = [0x0d, 0x5d, (size << 5) | 6, 0, 0, 0, 0, 0]; // who made it, that it works, its size
    const modes = [0x28, 0x0d, 0x90 | (size * 2 - 1), 0x60, 0, 0, 0, 0, 5]; // the same and more, in the registers of the other kind
    Object.assign(this, { cpu, memory, lines, id, modes });
  }

  // command: 8 bits with four lines, 16 with eight.
  run(command, address, data, wanted) {
    const { cpu, memory, lines, id, modes } = this;
    const at = address % memory.length;
    const read = () => memory.slice(at, at + wanted);
    const write = () => {
      const fits = data.subarray(0, memory.length - at);
      cpu.core.changes(memory.byteOffset + at, fits.length);
      memory.set(fits, at);
    };
    const known = lines === 8
      ? { 0x0000: read, 0x8080: write, 0x4040: () => modes.slice(at, at + wanted), 0xc0c0: () => [0, 4, 6, 8].includes(at) && (modes[at] = data[0]) }
      : { 0x03: read, 0x0b: read, 0xeb: read, 0x02: write, 0x38: write, 0x9f: () => id.slice(0, wanted) };
    const answer = new Uint8Array(wanted);
    const said = known[command]?.();
    if (wanted && said) answer.set(said);
    return answer;
  }
}

// SPI1 sends commands to the flash and the PSRAM: read, erase, write. The cache reads through SPI0, which needs no imitation.
export class FlashPort extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { regs } = this.cpu;
    const memory = new FlashChip(this.cpu, chip.flash);
    const psram = chip.psram && new PsramChip(this.cpu, chip.psram, chip.psramLines);
    this.buffer = new Uint8Array(regs.buffer, regs.byteOffset + this.at('W#') * 4, ROOM);
    const [ADDR, STATUS, CMD] = [this.at('ADDR'), this.at('RD_STATUS'), this.at('CMD')];
    const [hasCommand, hasAddress, sends, reads] = ['USR_COMMAND', 'USR_ADDR', 'USR_MOSI', 'USR_MISO'].map((field) => this.field(`USER.${field}`));
    const [command, addressBits, sent, wanted] = ['USR_COMMAND_VALUE', 'USR_ADDR_BITLEN', 'USR_MOSI_DBITLEN', 'USR_MISO_DBITLEN'].map((field) => this.field(field));
    const commandBits = this.field('USR_COMMAND_BITLEN');
    const isFlashOff = this.field('CS0_DIS');
    const twoBytes = this.field('WRSR_2B');
    const { hasModeApart } = chip.map.flash; // the bits that some commands have behind the address are in another register
    const bytes = (isUsed, length) => (isUsed.value ? Math.min(ROOM, (length.value + 8) >> 3) : 0);

    // The unit knows some commands by itself. Address and length are in one register for them.
    const own = {
      USR: () => {
        const data = this.buffer.slice(0, bytes(sends, sent));
        const code = hasCommand.value ? command.value & (2 ** (commandBits.value + 1) - 1) : 0;
        if (isFlashOff.value) return this.buffer.set(psram ? psram.run(code, hasAddress.value ? regs[ADDR] : 0, data, bytes(reads, wanted)) : new Uint8Array(bytes(reads, wanted)));
        const cmd = code & 255;
        const wide = memory.fourByte || [0x13, 0x0c, 0x3c, 0xbc, 0x6c, 0xec, 0x12, 0x34, 0x21, 0x5c, 0xdc].includes(cmd);
        const given = chip.map.flash.isLeft ? regs[ADDR] >>> (31 - addressBits.value) : regs[ADDR]; // in the first ESP32 it begins at the highest bit
        const missing = hasAddress.value ? (wide ? 32 : 24) - (addressBits.value + 1) : 0; // bits of the address. Programs also send more, or its last byte as data
        const address = missing > 0 ? data.slice(0, missing >> 3).reduce((sum, byte) => ((sum << 8) | byte) >>> 0, given) : given >>> (hasModeApart ? 0 : -missing);
        return this.buffer.set(memory.run(cmd, wide ? address >>> 0 : address & 0xffffff, data.slice(Math.max(0, missing >> 3)), bytes(reads, wanted)));
      },
      FLASH_READ: (address, count) => this.buffer.set(memory.run(0x03, address, [], count)),
      FLASH_WREN: () => memory.run(0x06, 0, [], 0),
      FLASH_WRDI: () => memory.run(0x04, 0, [], 0),
      FLASH_RDID: () => this.buffer.set(memory.run(0x9f, 0, [], 3)),
      FLASH_RDSR: () => (regs[STATUS] = memory.run(0x05, 0, [], 1)[0]),
      FLASH_WRSR: () => memory.run(0x01, 0, [regs[STATUS] & 255, ...(twoBytes.value ? [(regs[STATUS] >> 8) & 255] : [])], 0),
      FLASH_PP: (address, count) => memory.run(0x02, address, this.buffer.slice(0, count), 0),
      FLASH_SE: (address) => memory.run(0x20, address, [], 0),
      FLASH_BE: (address) => memory.run(0xd8, address, [], 0),
      FLASH_CE: () => memory.run(0xc7, 0, [], 0),
    };
    const orders = Object.entries(own).map(([name, run]) => [this.field(`CMD.${name}`), run]);
    // It is done before the next instruction. Only erasing and writing take their time, inside the memory chip.
    this.on('CMD', {
      write: (value) => {
        regs[CMD] = 0;
        const { noFlash } = chip.unit.GPIO;
        if (noFlash) {
          chip.fault = noFlash; // by now the boot ROM has printed how it starts
          return this.cpu.stop();
        }
        for (const [order, run] of orders) if (order.of(value)) return run(regs[ADDR] & 0xffffff, Math.min(ROOM, regs[ADDR] >>> 24 || ROOM));
      },
    });
  }
}

// Shows the flash in the memory of the chip. What is in the flash is always up to date here, so there is nothing to fetch and nothing to forget,
// and an order to do so is done at once.
export class Cache extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { table, windows } = chip.map.flash;
    const { regs } = cpu;
    const orders = [['ICACHE_LOCK_CTRL', ['ICACHE_LOCK_ENA', 'ICACHE_UNLOCK_ENA'], 'ICACHE_LOCK_DONE'], ['ICACHE_SYNC_CTRL', ['ICACHE_INVALIDATE_ENA'], 'ICACHE_SYNC_DONE'], ['ICACHE_PRELOAD_CTRL', ['ICACHE_PRELOAD_ENA'], 'ICACHE_PRELOAD_DONE'], ['ICACHE_AUTOLOAD_CTRL', [], 'ICACHE_AUTOLOAD_DONE']];
    for (const [register, order, done] of orders) {
      const [at, off, on] = [this.at(register), order.reduce((sum, field) => sum | this.field(field).bits, 0), this.field(done).bits];
      this.on(register, { write: (value) => (regs[at] = (value & ~off) | on) });
    }
    const [FREEZE, freeze, frozen] = [this.at('ICACHE_FREEZE'), this.field('ICACHE_FREEZE.ENA'), this.field('ICACHE_FREEZE.DONE')];
    this.on('ICACHE_FREEZE', { write: (value) => (regs[FREEZE] = freeze.of(value) ? value | frozen.bits : value & ~frozen.bits) });

    Object.assign(this, { windows, pages: table.pages, none: table.none, table: cpu.index(table.at) });
    cpu.hook(this.table, {
      write: (value, i) => {
        const entry = value & (this.none * 2 - 1);
        if (regs[i] === entry) return;
        regs[i] = entry;
        this.show(i - this.table);
      },
    }, table.pages);
  }

  // Each page is 64 KB. A bit in its entry says that nothing is there.
  show(page) {
    const entry = this.cpu.regs[this.table + page];
    const from = entry * 0x10000;
    const { flash } = this.chip;
    const isThere = !(entry & this.none) && from < flash.length;
    for (const [address, rights] of this.windows) this.cpu.map(address + page * 0x10000, 0x10000, flash.byteOffset + from, isThere ? rights : '');
  }

  reset() {
    super.reset();
    this.cpu.regs.fill(this.none, this.table, this.table + this.pages);
    for (let page = 0; page < this.pages; page++) this.show(page);
  }
}
