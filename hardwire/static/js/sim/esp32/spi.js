// SPI for displays and other parts, and the DMA unit that feeds it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const PLL = 80e6;
const turned = Uint8Array.from({ length: 256 }, (_, byte) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, bit) => sum | (((byte >> bit) & 1) << (7 - bit)), 0)); // the bits of a byte the other way round

// SPI2 and SPI3. All that a transaction sends reaches the parts at its start, then the time passes that the wire would take.
export class Spi extends Unit {
  version = -1; // of the pin matrix when it was last looked at
  reached = []; // the parts on the pins that this unit is connected to

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this, { raw: 'DMA_INT_RAW', st: 'DMA_INT_ST', ena: 'DMA_INT_ENA', clr: 'DMA_INT_CLR', isOpen: true });
    const ofUser = (field) => this.field(`USER.${field}`);
    this.use = Object.fromEntries(['USR_COMMAND', 'USR_ADDR', 'USR_DUMMY', 'USR_MOSI', 'USR_MISO', 'DOUTDIN'].map((field) => [field, ofUser(field)]));
    [this.command, this.commandBits, this.addressBits, this.dummyBits, this.dataBits] = ['USR_COMMAND_VALUE', 'USR_COMMAND_BITLEN', 'USR_ADDR_BITLEN', 'USR_DUMMY_CYCLELEN', 'MS_DATA_BITLEN'].map((field) => this.field(field));
    this.lines = { command: this.width('FCMD'), address: this.width('FADDR'), write: this.width('FWRITE'), read: this.width('FREAD') };
    [this.isDirect, this.before, this.period] = ['CLK_EQU_SYSCLK', 'CLKDIV_PRE', 'CLKCNT_N'].map((field) => this.field(field));
    [this.sendsLowFirst, this.getsLowFirst, this.isSlave, this.keepsCs] = ['WR_BIT_ORDER', 'RD_BIT_ORDER', 'SLAVE.MODE', 'CS_KEEP_ACTIVE'].map((field) => this.field(field));
    [this.dmaSends, this.dmaGets] = ['DMA_TX_ENA', 'DMA_RX_ENA'].map((field) => this.field(field));
    const { signals } = chip.map.pins;
    const signal = (what) => signals[SIGNALS[name] + what];
    this.wires = { clock: signal('CLK'), data: signal('D'), answer: signal('Q') };
    this.selects = [0, 1, 2, 3, 4, 5].map((n) => ({ isOff: this.field(`CS${n}_DIS`), signal: signal(`CS${n}`) }));
    this.isFast = this.field('MST_CLK_SEL');
    this.buffer = new Uint8Array(regs.buffer, regs.byteOffset + this.at('W#') * 4, 64);

    const [CMD, start, update, over] = [this.at('CMD'), this.field('CMD.USR'), this.field('CMD.UPDATE'), this.field('TRANS_DONE_INT_RAW')];
    this.done = cpu.alarm(() => {
      start.value = 0;
      if (!this.keepsCs.value) this.select(1);
      this.flags.raise(over.bits);
    });
    this.on('CMD', {
      write: (value) => {
        const starts = start.of(value) && !start.value && !this.isSlave.value;
        regs[CMD] = value & ~update.bits & ~start.bits; // it takes over new settings at once
        if (!starts) return;
        start.value = 1;
        const cycles = this.run();
        cpu.set(this.done, cpu.now + (cycles * 1e9) / this.hz);
      },
      read: () => {
        if (start.value) cpu.hurry(this.done); // a program that looks here waits for the end
        return regs[CMD];
      },
    });
  }

  // On how many lines a part of a transaction goes: 1, 2, 4 or 8.
  width(what) {
    const fields = [[8, 'OCT'], [4, 'QUAD'], [2, 'DUAL']].filter(([, kind]) => this.has(`${what}_${kind}`)).map(([lines, kind]) => [lines, this.field(`${what}_${kind}`)]);
    return () => fields.find(([, field]) => field.value)?.[0] ?? 1;
  }

  get hz() {
    const source = this.isFast.value ? PLL : this.chip.clocks.xtal;
    return this.isDirect.value ? source : source / ((this.before.value + 1) * (this.period.value + 1));
  }

  // Does a transaction and returns how many clock cycles it takes.
  run() {
    const { use, chip, lines } = this;
    const { regs } = this.cpu;
    const ports = this.look();
    this.select(0);
    chip.traffic.spi++;
    let cycles = 0;
    const send = (value, bits, width) => {
      for (const { port } of ports) port.exchange(value, bits, width);
      cycles += Math.ceil(bits / width);
    };
    if (use.USR_COMMAND.value) {
      const bits = this.commandBits.value + 1;
      const value = this.command.value;
      send((((value & 255) << 8) | (value >> 8)) >> (16 - bits), bits, lines.command()); // the first byte is the low one
    }
    if (use.USR_ADDR.value) {
      const bits = this.addressBits.value + 1;
      send(regs[this.at('ADDR')] >>> (32 - bits), bits, lines.address());
    }
    if (use.USR_DUMMY.value) cycles += this.dummyBits.value + 1;

    const bits = this.dataBits.value + 1;
    const [sends, gets] = [use.USR_MOSI.value, use.USR_MISO.value];
    const both = use.DOUTDIN.value && sends && gets;
    const isAnswered = gets && ports.some(({ answers }) => answers);
    if (sends) cycles += Math.ceil(bits / lines.write());
    if (gets && !both) cycles += Math.ceil(bits / lines.read());
    if (sends && !isAnswered) this.send(ports, bits);
    if (gets) this.get(ports, bits, sends, isAnswered);
    return cycles;
  }

  // Data that nobody answers: whole blocks at once.
  send(ports, bits) {
    const width = this.lines.write();
    const [whole, rest] = [bits >> 3, bits & 7];
    const give = (bytes) => {
      if (this.sendsLowFirst.value) bytes = bytes.map((byte) => turned[byte]);
      for (const { port } of ports) port.block(bytes, width);
    };
    if (this.dmaSends.value) this.chip.unit.DMA.take(this.name, (bits + 7) >> 3, give);
    else {
      if (whole) give(this.buffer.subarray(0, whole));
      if (rest) for (const { port } of ports) port.exchange(this.buffer[whole] >> (8 - rest), rest, width);
    }
  }

  // Data from a part, one byte at a time, while this unit sends its own or nothing.
  get(ports, bits, sends, isAnswered) {
    const count = (bits + 7) >> 3;
    if (!isAnswered && !this.dmaGets.value) return this.buffer.fill(0, 0, count);
    const sent = !sends ? new Uint8Array(count) : this.dmaSends.value ? this.chip.unit.DMA.fetch(this.name, count) : this.buffer.slice(0, count);
    const got = new Uint8Array(count);
    const width = this.lines[sends ? 'write' : 'read']();
    for (const { port, answers } of ports) {
      if (!answers) continue;
      for (let i = 0; i < count; i++) {
        const answer = port.exchange(this.sendsLowFirst.value ? turned[sent[i]] : sent[i], 8, width);
        got[i] |= this.getsLowFirst.value ? turned[answer] : answer;
      }
    }
    if (this.dmaGets.value) this.chip.unit.DMA.give(this.name, got);
    else this.buffer.set(got.subarray(0, 64));
  }

  // The chip select lines that this transaction uses.
  select(level) {
    const { GPIO: gpio } = this.chip.unit;
    for (const { isOff, signal } of this.selects) if (!isOff.value) gpio.put(signal, level);
  }

  // The parts whose pins this unit is connected to. It stays the same until the program connects something else.
  look() {
    const { GPIO: gpio } = this.chip.unit;
    if (this.version === gpio.version) return this.reached;
    this.version = gpio.version;
    const { clock, data, answer } = this.wires;
    this.reached = this.chip.ports.spi.filter(({ SCK, MOSI }) => gpio.isOn(clock, SCK) && gpio.isOn(data, MOSI)).map(({ MISO, port }) => ({ port, answers: MISO !== undefined && gpio.pinOf(answer) === MISO }));
    return this.reached;
  }
}

const SIGNALS = { SPI2: 'FSPI', SPI3: 'SPI3' }; // how the names of their signals begin

const OWNED = 0x80000000; // bits of a descriptor: the DMA unit may use it
const LAST = 0x40000000;
const BUFFER = 64; // bytes that a channel certainly has in its buffer soon after the start
const MOST_PIECES = 0x10000; // descriptors in one transfer. The RAM of a chip has no room for so many
const MOST_BYTES = 0x1000000; // and bytes. A picture for a large display has a few million

// Carries data between memory and the other units, along lists of descriptors: size and length, address, next one.
export class Dma extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const isSplit = this.has('OUT_INT_RAW_CH#'); // in some chips both directions have interrupts of their own, with other numbers
    const why = (way, ...names) => names.map((name) => this.field(`${isSplit ? way : ''}INT_RAW_CH#.${way}${name}`).bits);
    [this.IN_DONE, this.IN_END] = why('IN_', 'DONE', 'SUC_EOF');
    [this.OUT_DONE, this.OUT_END, this.OUT_ALL] = why('OUT_', 'DONE', 'EOF', 'TOTAL_EOF');
    const flags = (way, n) => new Flags(this, { raw: `${way}INT_RAW_CH#`, st: `${way}INT_ST_CH#`, ena: `${way}INT_ENA_CH#`, clr: `${way}INT_CLR_CH#`, n, source: `DMA_${way}CH${n}` });
    this.high = chip.map.dma.high; // a link has only the low bits of an address
    this.channels = Array.from({ length: this.block.count('OUT_LINK_CH#') }, (_, n) => {
      const out = isSplit ? flags('OUT_', n) : flags('', n);
      return { n, next: { OUT: 0, IN: 0 }, used: 0, out, into: isSplit ? flags('IN_', n) : out, OUT: this.field('PERI_OUT_SEL', n), IN: this.field('PERI_IN_SEL', n), givesBack: this.field('OUT_AUTO_WRBACK', n) };
    });
    // The real unit has the first bytes of a list in its buffer soon after the start, and some programs wait for that. This one fetches them when they are sent.
    const buffers = ['', '_L1', '_L2', '_L3'].map((level) => `OUTFIFO_EMPTY${level}`).filter((field) => this.has(field)).map((field) => this.field(field));
    this.on('OUTFIFO_STATUS_CH#', { read: (n) => buffers.reduce((sum, { bits }) => (this.channels[n].next.OUT ? sum & ~bits : sum | bits), regs[this.at('OUTFIFO_STATUS_CH#', n)]) });
    for (const way of ['OUT', 'IN']) {
      this.on(`${way}_LINK_CH#`, {
        write: (value, n) => {
          const channel = this.channels[n];
          const field = (what) => this.field(`${way}LINK_${what}`, n);
          const at = this.at(`${way}_LINK_CH#`, n);
          if (field('START').of(value)) Object.assign(channel.next, { [way]: (this.high | field('ADDR').of(value)) >>> 0 });
          if (field('START').of(value) && way === 'OUT') this.begin(channel);
          if (field('STOP').of(value)) channel.next[way] = 0;
          regs[at] = (value & ~(field('START').bits | field('STOP').bits | field('RESTART').bits)) | field('PARK').bits;
          if (field('START').of(value)) this.copy(channel);
        },
      });
    }
  }

  channelOf(name, way) {
    const id = this.chip.map.dma[name];
    return this.channels.find((channel) => channel[way].value === id && channel.next[way]);
  }

  // A first piece that is short is in the buffer at once, and the program has its descriptor back, even if no unit ever takes the bytes.
  begin(channel) {
    channel.used = 0;
    const at = channel.next.OUT;
    const head = this.cpu.word(at);
    if (((head >>> 12) & 0xfff) <= BUFFER) this.giveBack(channel, at, head);
  }

  // If the program wants to know when it may use a descriptor again.
  giveBack(channel, at, head) {
    const { cpu } = this;
    if (channel.givesBack.value && cpu.place(at)) cpu.words[cpu.place(at) >>> 2] = head & ~OWNED;
  }

  // How many bytes are left of the piece of memory that a unit gets next. 0: there is none.
  left(name) {
    const channel = this.channelOf(name, 'OUT');
    return channel ? ((this.cpu.word(channel.next.OUT) >>> 12) & 0xfff) - channel.used : 0;
  }

  // Takes `count` bytes from memory for a unit, and calls does(bytes) for each piece.
  take(name, count, does) {
    const channel = this.channelOf(name, 'OUT');
    if (channel) this.read(channel, count, does);
  }

  read(channel, count, does) {
    const { cpu } = this;
    for (let [pieces, taken] = [0, 0]; count > 0 && channel.next.OUT; pieces++) {
      if (pieces === MOST_PIECES || taken >= MOST_BYTES) return this.giveUp();
      const at = channel.next.OUT;
      const head = cpu.word(at);
      const length = (head >>> 12) & 0xfff;
      const part = Math.min(count, length - channel.used);
      const bytes = part > 0 ? cpu.bytes(cpu.word(at + 4) + channel.used, part) : null;
      if (bytes) does(bytes);
      channel.used += part;
      taken += part;
      count -= part;
      if (channel.used < length) return;
      channel.used = 0;
      this.giveBack(channel, at, head);
      channel.next.OUT = cpu.word(at + 8);
      cpu.regs[this.at('OUT_EOF_DES_ADDR_CH#', channel.n)] = at;
      channel.out.raise(this.OUT_DONE | (head & LAST ? this.OUT_END : 0) | (channel.next.OUT ? 0 : this.OUT_ALL));
    }
  }

  // A list may lead back to itself. The real unit then works on it in the background, for as long as the program wants. Here all of a transfer happens at its start,
  // so this one would never end.
  giveUp() {
    const { chip, cpu } = this;
    chip.fault = `This program has started a DMA transfer without an end: its list of descriptors probably leads back to itself. A real board works on that in the background. The virtual ${chip.bench.name} does every transfer at once, so it stops here. If the list should end, its last descriptor needs 0 as the next one. To test a transfer that never ends, take a real board.`;
    cpu.stop();
  }

  // The same in one array.
  fetch(name, count) {
    const all = new Uint8Array(count);
    let at = 0;
    this.take(name, count, (bytes) => {
      all.set(bytes, at);
      at += bytes.length;
    });
    return all;
  }

  // Puts bytes from a unit into memory.
  give(name, bytes) {
    const channel = this.channelOf(name, 'IN');
    if (channel) this.write(channel, bytes);
  }

  write(channel, bytes) {
    const { cpu } = this;
    for (let [pieces, from] = [0, 0]; from < bytes.length && channel.next.IN; pieces++) {
      if (pieces === MOST_PIECES) return this.giveUp();
      const at = channel.next.IN;
      const head = cpu.word(at);
      const part = Math.min(bytes.length - from, head & 0xfff);
      const to = cpu.word(at + 4);
      if (part && cpu.bytes(to, part)) {
        cpu.changes(to, part);
        cpu.bytes(to, part).set(bytes.subarray(from, from + part));
      }
      from += part;
      const isLast = from >= bytes.length;
      cpu.words[cpu.place(at) >>> 2] = (head & 0xfff) | (part << 12) | (isLast ? LAST : 0); // the program may use it again
      channel.next.IN = cpu.word(at + 8);
      if (isLast) cpu.regs[this.at('IN_SUC_EOF_DES_ADDR_CH#', channel.n)] = at;
      channel.into.raise(this.IN_DONE | (isLast ? this.IN_END : 0));
      if (!part) return;
    }
  }

  // From memory to memory, once both ends of a channel are ready.
  copy(channel) {
    if (!this.field('MEM_TRANS_EN', channel.n).value || !channel.next.OUT || !channel.next.IN) return;
    const pieces = [];
    this.read(channel, Infinity, (bytes) => pieces.push(bytes.slice()));
    if (this.chip.fault) return;
    const all = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
    pieces.reduce((at, piece) => (all.set(piece, at), at + piece.length), 0);
    this.write(channel, all);
  }

  reset() {
    super.reset();
    for (const { next, out, into } of this.channels) {
      Object.assign(next, { OUT: 0, IN: 0 });
      out.reset();
      into.reset();
    }
  }
}
