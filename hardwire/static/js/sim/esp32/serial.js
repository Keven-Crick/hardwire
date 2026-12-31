// The serial ports of an ESP32 chip.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const PATIENCE = 20e6; // ns until the beginning of a line is shown
const MANY = 100; // lines
const LONGEST = 1000; // letters. A line that is longer counts as several

// What the computer sees of the serial ports. The ROM and ESP-IDF print to both of them, so on a board where both are connected, a line that UART0 has
// had isn't shown again when it comes over USB too.
export class Console {
  lines = []; // that UART0 has had
  line = ''; // the one that it is in
  held = ''; // what has come over USB, until it is clear whether UART0 has had that too
  isNew = false; // it hasn't, so the rest of the line needn't wait

  // ports: the names of those that are connected
  constructor(chip, ports) {
    Object.assign(this, { chip, ports });
    this.late = chip.cpu.alarm(() => this.line.startsWith(this.held) || this.show());
  }

  print(port, byte) {
    const { chip, ports, lines } = this;
    if (!ports.includes(port)) return;
    chip.traffic.uart++;
    const [letter, isUsb] = [String.fromCharCode(byte), port === 'USB_DEVICE'];
    const isEnd = byte === 10 || (isUsb ? this.held : this.line).length === LONGEST - 1;
    if (isUsb && ports.length > 1 && !this.isNew) {
      this.held += letter;
      if (!isEnd) return chip.cpu.set(this.late, chip.cpu.now + PATIENCE);
      const at = lines.indexOf(this.held);
      if (at >= 0) lines.splice(0, at + 1);
      else if (this.held !== this.line + letter) this.show();
      else if (byte === 10) this.line = ''; // the ROM gives each letter to USB first, so UART0 is about to end the same line
      this.held = '';
    } else {
      chip.serialOut.push(byte);
      if (!isUsb) this.line += letter;
    }
    if (!isEnd) return undefined;
    if (isUsb) this.isNew &&= byte !== 10;
    else {
      if (lines.push(this.line) > MANY) lines.shift();
      this.line = '';
    }
    return undefined;
  }

  show() {
    for (const letter of this.held) this.chip.serialOut.push(letter.charCodeAt(0));
    this.held = '';
    this.isNew = true;
  }

  // The chip starts again, perhaps in the middle of a line.
  reset() {
    if (!this.line.startsWith(this.held)) this.show();
    Object.assign(this, { line: '', held: '', isNew: false });
  }
}

const FIFO = 128; // bytes
const [RX_FULL, TX_EMPTY, RX_LOST, RX_SILENT, TX_DONE] = [1, 2, 0x10, 0x100, 0x4000]; // interrupts

export class Uart extends Unit {
  sent = 0; // when the last byte written so far will have left
  fifo = []; // received
  line = []; // on its way to the chip
  asked = 0; // when the program last looked how many bytes still wait
  taken = 0; // how many bytes it has read

  constructor(chip, name) {
    super(chip, name);
    this.number = +name.at(-1);
    const { cpu } = this;
    const { regs } = cpu;
    const [STATUS, CONF0, CONF1] = ['STATUS', 'CONF0', 'CONF1'].map((register) => this.at(register));
    this.full = this.field('RXFIFO_FULL_THRHD');
    this.empty = this.field('TXFIFO_EMPTY_THRHD');
    this.listens = this.field('RX_TOUT_EN');
    this.hearsItself = this.field('LOOPBACK');
    this.patience = this.field('RX_TOUT_THRHD');
    this.divider = this.field('CLKDIV.CLKDIV');
    this.fraction = this.field(this.has('CLKDIV.FRAG') ? 'CLKDIV.FRAG' : 'CLKDIV.CLKDIV_FRAG');
    this.isFast = this.has('TICK_REF_ALWAYS_ON') ? this.field('TICK_REF_ALWAYS_ON') : null; // in chips where it can't choose anything else
    if (this.has('SCLK_SEL')) this.clock = ['SCLK_SEL', 'SCLK_DIV_NUM', 'SCLK_DIV_A', 'SCLK_DIV_B'].map((field) => this.field(field));

    this.flags = new Flags(this, { always: () => (this.fifo.length >= this.full.value ? RX_FULL : 0) | (this.waiting() < this.few ? TX_EMPTY : 0), changed: () => this.progress() });
    this.drained = cpu.alarm(() => this.progress());
    this.arrival = cpu.alarm(() => this.arrive());
    this.silence = cpu.alarm(() => this.fifo.length && this.flags.raise(RX_SILENT));
    this.on('FIFO', {
      write: (value) => {
        this.sent = Math.max(this.sent, cpu.now) + this.byte;
        if (chip.logic && name === "UART0") {
          const gpio = chip.unit.GPIO;
          const defaultTx = chip.map.id === 13 ? 16 : chip.pin.GPIO43 ? 43 : 21;
          const tx = chip.bench.same?.TX ?? (gpio.isOn(gpio.signals.U0TXD, defaultTx) ? chip.pinAt[defaultTx]?.name : null) ?? (chip.pin.GPIO43 ? "GPIO43" : "GPIO21");
          if (tx && chip.pin[tx]) chip.logic.uart(tx, value & 255, this.baud, this.sent - this.byte);
        }
        chip.prints(name, value & 255);
        this.flags.seen &= ~TX_DONE;
        if (this.flags.wanted & (TX_EMPTY | TX_DONE)) this.progress();
        if (this.hearsItself.value && this.line.length < FIFO) this.receive([value & 255]);
      },
      read: () => {
        if (this.fifo.length) this.taken++;
        const byte = this.fifo.shift() ?? 0;
        this.flags.update();
        return byte;
      },
    });
    const [received, waiting] = [this.field('RXFIFO_CNT'), this.field('TXFIFO_CNT')];
    const sending = this.field('ST_UTX_OUT'); // a program only looks there to wait for the end
    this.on('STATUS', {
      read: () => {
        waiting.value = this.look();
        received.value = this.fifo.length;
        if (sending.at === STATUS) sending.value = this.sent > cpu.now ? 1 : 0;
        return regs[STATUS];
      },
    });
    if (this.has('MEM_RX_RD_ADDR')) { // where in its memory the next byte to read is, and the next one to come
      const [first, next] = [this.field('MEM_RX_RD_ADDR'), this.field('MEM_RX_WR_ADDR')];
      this.on('MEM_RX_STATUS', { read: () => ((first.value = this.taken % FIFO), (next.value = (this.taken + this.fifo.length) % FIFO), regs[first.at]) });
    }
    if (this.has('FSM_STATUS')) this.on('FSM_STATUS', { read: () => (cpu.pass(this.sent), (sending.value = this.sent > cpu.now ? 1 : 0), regs[sending.at]) });
    const [emptyRx, emptyTx] = [this.field('RXFIFO_RST'), this.field('TXFIFO_RST')];
    this.on('CONF0', {
      write: (value) => {
        regs[CONF0] = value;
        if (emptyRx.of(value)) this.fifo.length = 0;
        if (emptyTx.of(value)) this.sent = 0;
        this.flags.update();
      },
    });
    this.on('CONF1', { write: (value) => ((regs[CONF1] = value), this.progress()) });
    if (this.has('REG_UPDATE')) {
      const update = this.field('REG_UPDATE'); // it goes back to 0 once the unit has taken over the new settings
      cpu.hook(update.at, { write: (value) => (regs[update.at] = value & ~update.bits) });
    }
  }

  get baud() {
    let hz = this.chip.unit.PCR?.hz(`${this.name}_SCLK_CONF`);
    if (this.isFast) hz = this.isFast.value ? this.chip.clocks.apb : 1e6;
    else if (!hz) {
      const [source, whole, a, b] = this.clock.map((field) => field.value);
      hz = this.chip.clocks.uart[source] / (whole + 1 + (a ? b / a : 0));
    }
    return hz / Math.max(1, this.divider.value + this.fraction.value / 16);
  }

  // How long a byte takes, in ns: usually ten bits.
  get byte() {
    return 1e10 / this.baud;
  }

  // With fewer bytes than this left to send, the unit interrupts. The boot ROM of the first ESP32 leaves the register at 0, and Arduino does too: then it interrupts when none is left.
  get few() {
    return Math.max(1, this.empty.value);
  }

  // Bytes that still wait behind the one that is being sent.
  waiting() {
    const { now } = this.cpu;
    return this.sent > now ? Math.ceil((this.sent - now) / this.byte - 1e-6) - 1 : 0;
  }

  // The same for a program that asks. If it asks again and again, it waits until there are fewer.
  look() {
    const { cpu } = this;
    const count = this.waiting();
    if (count && (count > FIFO - 4 || cpu.now - this.asked < 100 * cpu.cycle)) cpu.pass(this.sent - count * this.byte);
    this.asked = cpu.now;
    return Math.min(this.waiting(), FIFO);
  }

  // The bytes to send have become few enough for an interrupt, or none is left.
  progress() {
    const { cpu, sent, flags } = this;
    if (sent && sent <= cpu.now) flags.seen |= TX_DONE;
    flags.update();
    const few = sent - this.few * this.byte;
    cpu.set(this.drained, flags.wanted & TX_EMPTY && few > cpu.now ? few : flags.wanted & TX_DONE && sent > cpu.now ? sent : Infinity);
  }

  receive(bytes) {
    const { rtc } = this.chip;
    if (rtc.asleep) return rtc.hears?.(this.number); // nobody listens while the chip sleeps, but it may wake it
    if (!this.line.length) this.cpu.set(this.arrival, this.cpu.now + this.byte);
    this.line.push(...bytes);
  }

  arrive() {
    const { cpu, flags } = this;
    const byte = this.line.shift();
    if (this.fifo.length < FIFO) this.fifo.push(byte);
    else flags.seen |= RX_LOST;
    flags.update();
    if (this.line.length) cpu.set(this.arrival, cpu.now + this.byte);
    cpu.set(this.silence, this.listens.value ? cpu.now + (this.patience.value * this.byte) / 10 : Infinity);
  }

  reset() {
    this.sent = 0;
    this.fifo.length = 0;
    super.reset();
  }
}

const [FRAME, RECEIVED, FETCHED, POLLED] = [2, 4, 8, 0x100]; // interrupts
const PACKET = 64;

// The serial port that the chip has on its own USB pins. A computer is always plugged in.
export class UsbSerial extends Unit {
  fifo = []; // received
  coming = []; // what the computer still has to send
  held = 0; // bytes written that the computer hasn't fetched
  isSending = false;
  hasRead = false;
  frame = 0; // the last one that the program knows of
  polled = 0; // the last frame in which the program saw an IN token on EP1
  asked = -Infinity; // when the program last saw the TX FIFO busy

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    this.flags = new Flags(this, {
      always: () => (this.now > this.frame ? FRAME : 0) | (this.now > this.polled ? POLLED : 0),
      changed: () => this.tick(),
    });
    this.fetched = cpu.alarm(() => {
      this.held = 0;
      this.isSending = false;
      this.flags.raise(FETCHED | POLLED);
    });
    this.ticks = cpu.alarm(() => this.tick());
    this.arrival = cpu.alarm(() => this.next());
    this.on('EP1', {
      write: (value) => {
        if (this.isSending) return;
        this.held++;
        chip.prints(name, value & 255);
        if (this.held === PACKET) this.flush();
      },
      read: () => {
        this.hasRead = true;
        this.asked = -Infinity;
        if (!this.fifo.length) return 0;
        const byte = this.fifo.shift();
        if (!this.fifo.length && this.coming.length) cpu.set(this.arrival, cpu.now + 20_000);
        return byte;
      },
    });
    const [done, room, some] = ['WR_DONE', 'SERIAL_IN_EP_DATA_FREE', 'SERIAL_OUT_EP_DATA_AVAIL'].map((field) => this.field(field));
    this.on('EP1_CONF', {
      write: (value) => done.of(value) && this.flush(),
      read: () => {
        if (this.isSending && cpu.now - this.asked < 100 * cpu.cycle) cpu.hurry(this.fetched); // hurry only tight polling loops, not single checks or WR_DONE RMW
        this.asked = this.isSending ? cpu.now : -Infinity;
        return (this.isSending ? 0 : room.bits) | (this.fifo.length ? some.bits : 0);
      },
    });
    this.on('INT_RAW', { read: () => (this.flags.update(), cpu.regs[this.flags.raw]) });
    this.on('INT_ST', { read: () => (this.flags.update(), cpu.regs[this.flags.st]) });
    cpu.hook(this.at('INT_CLR'), {
      write: (value) => {
        this.flags.seen &= ~value;
        if (value & FRAME) this.frame = this.now;
        if (value & POLLED) this.polled = this.now;
        this.tick();
      },
    });
    this.on('FRAM_NUM', { read: () => this.now & 0x7ff });
  }

  // USB counts milliseconds.
  get now() {
    return Math.floor(this.cpu.now / 1e6);
  }

  // Also without a byte: a program then waits for the interrupt that comes when the computer has fetched the empty packet.
  flush() {
    if (this.isSending) return;
    this.isSending = true;
    this.asked = -Infinity;
    this.cpu.set(this.fetched, this.cpu.now + 5_000 + this.held * 700);
  }

  tick() {
    this.flags.update();
    const need = (this.flags.wanted & FRAME && this.now <= this.frame) || (this.flags.wanted & POLLED && this.now <= this.polled);
    this.cpu.set(this.ticks, need ? (this.now + 1) * 1e6 : Infinity);
  }

  pause() {
    this.cpu.set(this.ticks, Infinity);
  }

  resume() {
    this.frame = this.polled = this.now;
    this.tick();
  }

  // Does the program want to hear what comes in here?
  get listens() {
    return this.hasRead || !!(this.flags.wanted & RECEIVED);
  }

  // It comes in packets, each with an interrupt of its own. The computer keeps the next one until the program has read the one before.
  receive(bytes) {
    this.coming.push(...bytes);
    this.next();
  }

  next() {
    if (this.fifo.length || !this.coming.length) return;
    this.fifo.push(...this.coming.splice(0, PACKET));
    this.flags.raise(RECEIVED);
  }

  reset() {
    this.coming.length = 0;
    Object.assign(this, { held: 0, isSending: false, hasRead: false, frame: this.now, polled: this.now, asked: -Infinity });
    this.fifo.length = 0;
    this.cpu.set(this.fetched, Infinity);
    this.cpu.set(this.arrival, Infinity);
    this.cpu.set(this.ticks, Infinity);
    super.reset();
    this.flags.raise(FETCHED);
  }
}
