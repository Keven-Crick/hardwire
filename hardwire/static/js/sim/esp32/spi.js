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
    const isOld = !this.has('MS_DATA_BITLEN'); // the first chips have a length for each direction, and a DMA unit in each SPI unit
    this.flags = isOld ? new AtTheEnd(this) : new Flags(this, { raw: 'DMA_INT_RAW', st: 'DMA_INT_ST', ena: 'DMA_INT_ENA', clr: 'DMA_INT_CLR', isOpen: true });
    const ofUser = (field) => this.field(`USER.${field}`);
    this.use = Object.fromEntries(['USR_COMMAND', 'USR_ADDR', 'USR_DUMMY', 'USR_MOSI', 'USR_MISO', 'DOUTDIN'].map((field) => [field, ofUser(field)]));
    [this.command, this.commandBits, this.addressBits, this.dummyBits] = ['USR_COMMAND_VALUE', 'USR_COMMAND_BITLEN', 'USR_ADDR_BITLEN', 'USR_DUMMY_CYCLELEN'].map((field) => this.field(field));
    [this.outBits, this.inBits] = (isOld ? ['USR_MOSI_DBITLEN', 'USR_MISO_DBITLEN'] : ['MS_DATA_BITLEN', 'MS_DATA_BITLEN']).map((field) => this.field(field));
    [this.outHigh, this.inHigh] = ['USR_MOSI_HIGHPART', 'USR_MISO_HIGHPART'].map((field) => this.maybe(field)); // the second half of the buffer
    this.lines = { command: this.width('FCMD'), address: this.width('FADDR'), write: this.width('FWRITE'), read: this.width('FREAD') };
    [this.isDirect, this.before, this.period] = ['CLK_EQU_SYSCLK', 'CLKDIV_PRE', 'CLKCNT_N'].map((field) => this.field(field));
    [this.sendsLowFirst, this.getsLowFirst, this.isSlave, this.keepsCs] = ['WR_BIT_ORDER', 'RD_BIT_ORDER', 'SLAVE.MODE', 'CS_KEEP_ACTIVE'].map((field) => this.field(field));
    if (isOld) this.dma = new OwnDma(this);
    else {
      const [sends, gets] = ['DMA_TX_ENA', 'DMA_RX_ENA'].map((field) => this.field(field));
      this.dma = { sends: () => sends.value, gets: () => gets.value, take: (count, does) => chip.unit.DMA.take(name, count, does), give: (bytes) => chip.unit.DMA.give(name, bytes) };
    }
    const { signals } = chip.map.pins;
    const signal = (what) => signals[SIGNALS[name] + what];
    this.wires = { clock: signal('CLK'), data: signal('D'), answer: signal('Q') };
    this.selects = [0, 1, 2, 3, 4, 5].filter((n) => this.has(`CS${n}_DIS`)).map((n) => ({ isOff: this.field(`CS${n}_DIS`), signal: signal(`CS${n}`) }));
    this.fast = this.has('MST_CLK_SEL') ? this.field('MST_CLK_SEL') : null; // else its clock is that of all units
    this.buffer = new Uint8Array(regs.buffer, regs.byteOffset + this.at('W#') * 4, 64);

    const [CMD, start, update, over] = [this.at('CMD'), this.field('CMD.USR'), this.maybe('CMD.UPDATE'), isOld ? this.field('SLAVE.TRANS_DONE') : this.field(this.has('TRANS_DONE_INT_RAW') ? 'TRANS_DONE_INT_RAW' : 'DMA_INT_RAW.TRANS_DONE')];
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
    const fields = [[8, 'OCT'], [4, 'QUAD'], [4, 'QIO'], [2, 'DUAL'], [2, 'DIO']].filter(([, kind]) => this.has(`${what}_${kind}`)).map(([lines, kind]) => [lines, this.field(`${what}_${kind}`)]);
    return () => fields.find(([, field]) => field.value)?.[0] ?? 1;
  }

  get hz() {
    const source = this.chip.unit.PCR?.hz(`${this.name}_CLKM_CONF`) ?? (!this.fast ? this.chip.clocks.apb : this.fast.value ? PLL : this.chip.clocks.xtal);
    return this.isDirect.value ? source : source / ((this.before.value + 1) * (this.period.value + 1));
  }

  // For the logic analyzer. value: null for clocks without data. at: when they begin, because a phase on several lines may come first, and it isn't shown.
  trace(value, bits, answer, width, at) {
    if (width !== 1) return;
    const { chip, wires } = this, gpio = chip.unit.GPIO;
    const end = signal => chip.pins.find(p => gpio.isOn(signal, p.chip))?.name;
    const miso = chip.pins.find(p => p.chip === gpio.pinOf(wires.answer))?.name;
    const idle = this.field('CK_IDLE_EDGE').value;
    const mode = idle * 2 + (idle ^ this.field('CK_OUT_EDGE').value);
    const isStill = value === null && !!this.field('USR_DUMMY_IDLE').value;
    chip.logic.spi(end(wires.clock), end(wires.data), miso, this.hz, mode, value, answer, bits, at, isStill);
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
      if (chip.logic) this.trace(value, bits, 0, width);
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
    if (use.USR_DUMMY.value) {
      const clocks = this.dummyBits.value + 1;
      if (chip.logic) this.trace(null, clocks, 0, 1, chip.nanos + (cycles * 1e9) / this.hz);
      cycles += clocks;
    }

    const [out, into] = [this.outBits.value + 1, this.inBits.value + 1];
    const [sends, gets] = [use.USR_MOSI.value, use.USR_MISO.value];
    const both = use.DOUTDIN.value && sends && gets; // at the same time, else one after the other
    const isAnswered = gets && ports.some(({ answers }) => answers);
    if (sends) cycles += Math.ceil(out / lines.write());
    if (gets && !both) cycles += Math.ceil(into / lines.read());
    if (sends && !(both && isAnswered)) this.send(ports, out);
    if (gets) this.get(ports, both ? out : into, both, isAnswered);
    return cycles;
  }

  // Data that nobody answers: whole blocks at once.
  send(ports, bits) {
    const width = this.lines.write();
    const [whole, rest] = [bits >> 3, bits & 7];
    const give = (bytes) => {
      if (this.sendsLowFirst.value) bytes = bytes.map((byte) => turned[byte]);
      if (this.chip.logic) this.trace(bytes, 8, 0, width);
      for (const { port } of ports) port.block(bytes, width);
    };
    if (this.dma.sends()) this.dma.take((bits + 7) >> 3, give);
    else {
      const buffer = this.buffer.subarray(this.outHigh.value * 32);
      const { length } = buffer;
      for (let at = 0; at < whole; at += length) give(buffer.subarray(0, whole - at)); // what is longer goes around in the buffer. Programs fill areas with that
      if (rest) for (const { port } of ports) port.exchange(buffer[whole % length] >> (8 - rest), rest, width);
    }
  }

  // Data from a part, one byte at a time, while this unit sends its own or nothing.
  get(ports, bits, sends, isAnswered) {
    const { dma } = this;
    const count = (bits + 7) >> 3;
    const buffer = this.buffer.subarray(this.inHigh.value * 32);
    if (!isAnswered && !dma.gets()) return buffer.fill(0, 0, count);
    const sent = !sends ? new Uint8Array(count) : dma.sends() ? gather(count, (does) => dma.take(count, does)) : this.buffer.slice(this.outHigh.value * 32).subarray(0, count);
    const got = new Uint8Array(count);
    const width = this.lines[sends ? 'write' : 'read']();
    for (const { port, answers } of ports) {
      if (!answers) continue;
      for (let i = 0; i < count; i++) {
        const value = this.sendsLowFirst.value ? turned[sent[i]] : sent[i];
        const answer = port.exchange(value, 8, width);
        if (this.chip.logic) this.trace(value, 8, answer, width);
        got[i] |= this.getsLowFirst.value ? turned[answer] : answer;
      }
    }
    if (dma.gets()) dma.give(got);
    else buffer.set(got.subarray(0, buffer.length));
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

  reset() {
    super.reset();
    this.dma.reset?.();
  }
}

// The interrupt at the end of a transaction, in the first chips: a bit in the register SLAVE. A program may also set it, to cause one.
class AtTheEnd {
  constructor(unit) {
    const { chip, cpu: { regs } } = unit;
    const SLAVE = unit.at('SLAVE');
    [this.over, this.wanted] = ['SLAVE.TRANS_DONE', 'SLAVE.INT_EN'].map((field) => unit.field(field));
    this.update = () => chip.interrupt(chip.source(unit.name), !!(this.over.value && this.wanted.value & 16)); // the bits below it are for a unit that is not the master
    unit.on('SLAVE', { write: (value) => ((regs[SLAVE] = value), this.update()) });
  }

  raise() {
    this.over.value = 1;
    this.update();
  }

  reset() {
    this.update();
  }
}

const SIGNALS = { SPI2: 'FSPI', SPI3: 'SPI3' }; // how the names of their signals begin

const OWNED = 0x80000000; // bits of a descriptor: the DMA unit may use it
const LAST = 0x40000000;
const BUFFER = 64; // bytes that a channel certainly has in its buffer soon after the start
const MOST_PIECES = 0x10000; // descriptors in one transfer. The RAM of a chip has no room for so many
const MOST_BYTES = 0x1000000; // and bytes. A picture for a large display has a few million

// A list may lead back to itself. The real unit then works on it in the background, for as long as the program wants. Here all of a transfer happens at its start,
// so this one would never end.
function giveUp(chip) {
  chip.fault = `This program has started a DMA transfer without an end: its list of descriptors probably leads back to itself. A real board works on that in the background. The virtual ${chip.bench.name} does every transfer at once, so it stops here. If the list should end, its last descriptor needs 0 as the next one. To test a transfer that never ends, take a real board.`;
  chip.cpu.stop();
}

// Takes up to `count` bytes from memory along a list of descriptors, and calls does(bytes) for each piece. channel: { next: { OUT, IN }, used }, where it is in
// the list. done(at, head): this descriptor has been sent.
function readList(chip, channel, count, does, done) {
  const { cpu } = chip;
  for (let [pieces, taken] = [0, 0]; count > 0 && channel.next.OUT; pieces++) {
    if (pieces === MOST_PIECES || taken >= MOST_BYTES) return giveUp(chip);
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
    channel.next.OUT = cpu.word(at + 8);
    done(at, head);
  }
}

// The same into memory. done(at, isLast): this one is full, or all bytes are there.
function writeList(chip, channel, bytes, done) {
  const { cpu } = chip;
  for (let [pieces, from] = [0, 0]; from < bytes.length && channel.next.IN; pieces++) {
    if (pieces === MOST_PIECES) return giveUp(chip);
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
    done(at, isLast);
    if (!part) return;
  }
}

// `count` bytes in one array. take(does) calls does(bytes) for each piece of them.
function gather(count, take) {
  const all = new Uint8Array(count);
  let at = 0;
  take((bytes) => {
    all.set(bytes, at);
    at += bytes.length;
  });
  return all;
}

// The DMA unit that each SPI unit of the first chips has for itself. It works as soon as the program has started a list, and until the list ends.
class OwnDma {
  next = { OUT: 0, IN: 0 };
  used = 0;

  constructor(unit) {
    const { chip, cpu: { regs } } = unit;
    Object.assign(this, { chip, unit });
    this.flags = new Flags(unit, { raw: 'DMA_INT_RAW', st: 'DMA_INT_ST', ena: 'DMA_INT_ENA', clr: 'DMA_INT_CLR', source: `${unit.name}_DMA` });
    this.bits = Object.fromEntries(['OUT_DONE', 'OUT_EOF', 'OUT_TOTAL_EOF', 'IN_DONE', 'IN_SUC_EOF'].map((name) => [name, unit.field(`${name}_INT_RAW`).bits]));
    for (const way of ['OUT', 'IN']) {
      const [address, start, stop, empties] = [`${way}LINK_ADDR`, `${way}LINK_START`, `${way}LINK_STOP`, `DMA_CONF.${way}_RST`].map((field) => unit.field(field));
      unit.on(`DMA_${way}_LINK`, {
        write: (value) => {
          regs[address.at] = value & ~start.bits & ~stop.bits;
          if (start.of(value)) this.begin(way, address.of(value));
          if (stop.of(value)) this.begin(way, 0);
        },
      });
      this[way] = empties;
    }
    unit.on('DMA_CONF', { write: (value) => ((regs[this.OUT.at] = value), ['OUT', 'IN'].forEach((way) => this[way].of(value) && this.begin(way, 0))) });
  }

  // address: only its low bits. 0: nothing.
  begin(way, address) {
    this.next[way] = address && (this.chip.map.dma.high | address) >>> 0;
    if (way === 'OUT') this.used = 0;
  }

  sends() {
    return !!this.next.OUT;
  }

  gets() {
    return !!this.next.IN;
  }

  take(count, does) {
    const { chip, unit, flags, bits, next } = this;
    readList(chip, this, count, does, (at, head) => {
      chip.cpu.regs[unit.at('OUT_EOF_DES_ADDR')] = at;
      flags.raise(bits.OUT_DONE | (head & LAST ? bits.OUT_EOF : 0) | (next.OUT ? 0 : bits.OUT_TOTAL_EOF));
    });
  }

  give(bytes) {
    const { chip, unit, flags, bits } = this;
    writeList(chip, this, bytes, (at, isLast) => {
      if (isLast) chip.cpu.regs[unit.at('IN_SUC_EOF_DES_ADDR')] = at;
      flags.raise(bits.IN_DONE | (isLast ? bits.IN_SUC_EOF : 0));
    });
  }

  reset() {
    this.begin('OUT', 0);
    this.begin('IN', 0);
    this.flags.reset();
  }
}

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
    readList(this.chip, channel, count, does, (at, head) => {
      this.giveBack(channel, at, head);
      this.cpu.regs[this.at('OUT_EOF_DES_ADDR_CH#', channel.n)] = at;
      channel.out.raise(this.OUT_DONE | (head & LAST ? this.OUT_END : 0) | (channel.next.OUT ? 0 : this.OUT_ALL));
    });
  }

  // The same in one array.
  fetch(name, count) {
    return gather(count, (does) => this.take(name, count, does));
  }

  // Puts bytes from a unit into memory.
  give(name, bytes) {
    const channel = this.channelOf(name, 'IN');
    if (channel) this.write(channel, bytes);
  }

  write(channel, bytes) {
    writeList(this.chip, channel, bytes, (at, isLast) => {
      if (isLast) this.cpu.regs[this.at('IN_SUC_EOF_DES_ADDR_CH#', channel.n)] = at;
      channel.into.raise(this.IN_DONE | (isLast ? this.IN_END : 0));
    });
  }

  // From memory to memory, once both ends of a channel are ready.
  copy(channel) {
    if (!this.field('MEM_TRANS_EN', channel.n).value || !channel.next.OUT || !channel.next.IN) return;
    const pieces = [];
    this.read(channel, Infinity, (bytes) => pieces.push(bytes.slice()));
    if (this.chip.fault) return;
    this.write(channel, gather(pieces.reduce((sum, { length }) => sum + length, 0), (does) => pieces.forEach(does)));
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
