// I2C of an ESP32 chip, as a master.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const FIFO = 32; // bytes
const MOST = 8 * 255; // bytes that one list of commands can read. Here they come all at once, so the program can't fetch any of them in between
const [WRITE, STOP, READ, END, START] = [1, 2, 3, 4, 6]; // what a command does
const OLD = [START, WRITE, READ, STOP, END]; // the same by the numbers that the first chips have for that
const [RX_FULL, TX_LOW, PAUSED, DONE, NO_ANSWER] = [1, 2, 8, 0x80, 0x400]; // interrupts

// It goes through a list of up to eight commands, or 16 in the first chips. All that they do reaches the parts at once, then the time passes that the wire would take.
export class I2c extends Unit {
  version = -1; // of the pin matrix when it was last looked at
  reached = [];
  sent = []; // bytes that the program wants to send
  got = []; // and those that it hasn't fetched yet
  part = null; // the one that is being talked to
  isFirst = false; // the next byte is an address
  isBusy = false; // between start and stop

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.isOld = !this.has('CONF_UPGATE');
    [this.low, this.high, this.high2, this.fromFast, this.whole] = ['SCL_LOW_PERIOD.SCL_LOW_PERIOD', 'SCL_HIGH_PERIOD.SCL_HIGH_PERIOD', 'SCL_WAIT_HIGH_PERIOD', 'SCLK_SEL', 'SCLK_DIV_NUM'].map((field) => this.maybe(field));
    const [rxMark, txMark] = (this.isOld ? ['RXFIFO_FULL_THRHD', 'TXFIFO_EMPTY_THRHD'] : ['RXFIFO_WM_THRHD', 'TXFIFO_WM_THRHD']).map((field) => this.field(field));
    this.flags = new Flags(this, { st: 'INT_STATUS', always: () => (this.got.length > rxMark.value ? RX_FULL : 0) | (this.sent.length < txMark.value ? TX_LOW : 0) });
    this.result = 0;
    this.done = cpu.alarm(() => this.flags.raise(this.result));
    this.on('DATA', {
      write: (value) => {
        if (this.sent.length < FIFO) this.sent.push(value & 255);
        this.flags.update();
      },
      read: () => {
        const byte = this.got.shift() ?? 0;
        this.flags.update();
        return byte;
      },
    });
    const [emptyRx, emptyTx] = [this.field('RX_FIFO_RST'), this.field('TX_FIFO_RST')];
    this.on('FIFO_CONF', {
      write: (value) => {
        regs[emptyRx.at] = value;
        if (emptyRx.of(value)) this.got.length = 0;
        if (emptyTx.of(value)) this.sent.length = 0;
        this.flags.update();
      },
    });
    const [received, waiting, busy] = [this.field('SR.RXFIFO_CNT'), this.field('SR.TXFIFO_CNT'), this.field('SR.BUS_BUSY')];
    this.on('SR', {
      read: () => {
        received.value = Math.min(this.got.length, FIFO);
        waiting.value = this.sent.length;
        busy.value = +this.isBusy;
        return regs[busy.at];
      },
    });
    const [starts, resets, updates] = [this.field('TRANS_START'), this.maybe('FSM_RST'), this.maybe('CONF_UPGATE')];
    this.on('CTR', {
      write: (value) => {
        regs[starts.at] = value & ~(starts.bits | resets.bits | updates.bits);
        if (resets.of(value)) this.leave();
        if (starts.of(value)) this.run();
      },
    });
    if (this.has('SCL_RST_SLV_EN')) {
      const clears = this.field('SCL_RST_SLV_EN'); // nine clock pulses that free the bus. They are done at once
      this.on('SCL_SP_CONF', { write: (value) => (regs[clears.at] = value & ~clears.bits) });
    }
    this.on('INT_RAW', { read: () => (this.done.at < Infinity && cpu.hurry(this.done), regs[this.flags.raw]) });
  }

  // How long a bit takes, in ns.
  get bit() {
    const { clocks, unit: { PCR: pcr } } = this.chip;
    const hz = pcr?.hz(pcr.has('I2C_SCLK_CONF') ? 'I2C_SCLK_CONF' : `${this.name}_SCLK_CONF`) ?? (this.isOld ? clocks.apb : this.fromFast.value ? clocks.fast : clocks.xtal) / (this.whole.value + 1);
    return ((this.low.value + 1 + this.high.value + this.high2.value) * 1e9) / hz;
  }

  run() {
    const { regs } = this.cpu;
    let bits = 0;
    const trace = (value, ack) => {
      const gpio = this.chip.unit.GPIO;
      const end = what => this.chip.pins.find(p => gpio.isOn(gpio.signals[`${this.name}_${what}`], p.chip))?.name;
      this.chip.logic.i2c(end('SDA'), end('SCL'), this.chip.nanos + bits * this.bit, this.bit, value, ack);
    };
    this.result = 0;
    for (let n = 0; n < (this.isOld ? 16 : 8) && !this.result; n++) {
      const at = this.at('COMD0') + n; // some files have the eight of them as a row, others one by one
      const command = regs[at] & 0x3fff;
      const [what, count, checks] = [this.isOld ? OLD[command >> 11] : command >> 11, command & 255, command & 0x100];
      regs[at] = command | 0x80000000; // done
      if (what === START) {
        if (this.chip.logic) trace('start');
        this.isBusy = this.isFirst = true;
        bits++;
      } else if (what === WRITE) {
        for (let i = 0; i < count && !this.result; i++) {
          const byte = this.sent.shift() ?? 0, ack = this.send(byte);
          if (this.chip.logic) trace(byte, ack);
          bits += 9;
          if (!ack && checks) this.result = NO_ANSWER;
        }
      } else if (what === READ) {
        for (let i = 0; i < count; i++, bits += 9) {
          const byte = this.part ? this.part.read() : 0xff;
          if (this.chip.logic) trace(byte, !(command & 0x400));
          if (this.got.length < MOST) this.got.push(byte); // else it is lost
        }
      } else if (what === STOP) {
        if (this.chip.logic) trace('stop');
        this.leave();
        bits++;
        this.result = DONE;
      } else if (what === END) this.result = PAUSED;
      else break;
    }
    if (this.result === NO_ANSWER) this.leave();
    this.flags.update();
    this.cpu.set(this.done, this.result ? this.cpu.now + bits * this.bit : Infinity);
  }

  // One byte to the parts. Does somebody answer?
  send(byte) {
    this.chip.traffic.i2c++;
    if (this.isFirst) {
      this.isFirst = false;
      this.part = this.look().find(({ address }) => address === byte >> 1) ?? null;
      this.part?.start(!!(byte & 1));
    } else this.part?.write(byte);
    return this.part !== null;
  }

  leave() {
    this.part?.stop();
    this.part = null;
    this.isBusy = false;
  }

  // The parts whose pins this unit is connected to.
  look() {
    const { GPIO: gpio } = this.chip.unit;
    if (this.version === gpio.version) return this.reached;
    this.version = gpio.version;
    const [clock, data] = ['SCL', 'SDA'].map((line) => gpio.signals[`${this.name}_${line}`]);
    this.reached = this.chip.ports.i2c.filter(({ SCL, SDA }) => gpio.isOn(clock, SCL) && gpio.isOn(data, SDA)).map(({ port }) => port);
    return this.reached;
  }

  reset() {
    this.sent.length = this.got.length = 0;
    Object.assign(this, { part: null, isBusy: false, isFirst: false });
    super.reset();
    this.flags.update();
  }
}
