// The chips of the Picos, RP2040 and RP2350, without the wires around them. rp2350js has everything but the Arm processors: those are in arm.wasm, many
// times as fast. This file gives both of them one memory and one clock. The RP2350 has RISC-V processors too, and they are those of rp2350js.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { coprocessorExecute, RP2040, RP2350 } from '../../vendor/rp2350js.js';
import { Arm, MODELS } from './arm.js';
import { Feed } from './feed.js';
import { FlashChip } from './esp32/flash.js';
import { sendBlocks } from './rp2-blocks.js';
import { FlashPort } from './rp2-flash.js';
import { Machines } from './rp2-pio.js';

const FLASH = 0x10000000;
const RAM = 0x20000000;
const USB_RAM = 0x50100000;
const SIO = 0xd0000000;
const FIFO_WRITE = SIO + 0x54;
const CACHE_END = 0x14000000; // behind the last address of the RP2040 at which its flash can be read
const BOOT2 = 0x100; // the second-stage boot loader fills the first 256 bytes of the RP2040's flash
const SOON = 128; // cycles

// The registers of an SPI unit, and what its state says. It holds eight words in each direction.
const [SPI_DATA, SPI_STATE] = [0x08, 0x0c];
const SPI = { before: 8, behind: 8, empty: 1, room: 2, has: 4, full: 8, busy: 16 };
const WINBOND = 0xef;
const PAD = 0x56; // a pin of the RP2040 after a reset: input on, pulled down, 4 mA

// A program can write numbers into the registers of the clocks that ask for any speed. These chips are made for 200 MHz at most.
const FASTEST = 1e9; // Hz
const TOO_FAST = { crash: 'This program sets the clock of the chip to more than 1 GHz. That is far beyond what a real one can do, so it stops here.' };

// flash: where it can be read, besides FLASH. The other addresses only differ in what the cache does.
const CHIPS = {
  rp2040: { Chip: RP2040, ...MODELS.M0, interrupts: 32, regions: 8, beside: 2, flash: [0x11000000, 0x12000000, 0x13000000] },
  rp2350: { Chip: RP2350, ...MODELS.M33, interrupts: 52, regions: 8, beside: 1, gates: 0x7e00, coprocessors: 0xb1, flash: [0x14000000, 0x1c000000] },
};

// Registers that only change when an alarm of rp2350js rings or the program writes something, see hook() in arm.js. Units by their names in rp2350js.
const STEADY = {
  uart: [0x18],
  spi: [0x0c],
  i2c: [0x34, 0x70, 0x74, 0x78, 0x80],
  adc: [0x00, 0x08],
  pio: [0x04, 0x08, 0x0c, 0x30],
  dma: Array.from({ length: 256 }, (_, i) => i * 4),
};
const STEADY_SIO = [0x04, 0x08, 0x50]; // the pins, and whether the other processor has written

// The unit that switches parts of the chip off and on (PSM), and in it the second processor.
const POWER = { rp2040: [0x40010, 1 << 16], rp2350: [0x40018, 1 << 24] };

// What rp2350js doesn't have on the RP2040: the control of the flash's cache, which has nothing to do here, and addresses where nothing is.
const CACHE = { readUint32: (offset) => (offset === 0 || offset === 8 ? 3 : 0), writeUint32Atomic() {} };
const NOTHING = {
  readUint32() {
    throw new Error('There is nothing at this address.');
  },
  writeUint32Atomic() {
    throw new Error('There is nothing at this address.');
  },
};

// What the register CTRL of a DMA channel says: that it runs, and that there was nothing where it wanted to read or write.
const BUSY = { rp2040: 1 << 24, rp2350: 1 << 26 };
const [FAILED, READ_FAILED, WRITE_FAILED] = [1 << 31, 1 << 30, 1 << 29];

// The interrupts by which one processor calls the other: for a word in its FIFO, and on the RP2350 for its doorbell.
const CALLS = { rp2040: [15, 16], rp2350: [25, 26, 27, 28] };

// ---- Everything but the processors ---------------------------------------------------------

// Its time only goes on with advance().
class Units {
  // turnSecond(isOn): the program switches the second processor off, or on again.
  constructor(mcu, kind, turnSecond) {
    this.mcu = mcu;
    this.clock = mcu.clock;
    this.machines = new Machines(mcu);
    this.power = powerUnit(mcu, POWER[kind], turnSecond);
    for (const channel of mcu.dma.channels) endFailed(mcu, channel, kind);
    sendBlocks(mcu);
    if (mcu.ioQspi) showSelect(mcu);
  }

  // Lets happen what is due up to this time, in its order. So DMA has its turn between two cycles of PIO, and fills a FIFO in time.
  advance(to) {
    const { clock, machines } = this;
    this.inUnits = true;
    try {
    for (;;) {
      const alarm = clock.nextAlarm?.nanos <= to ? clock.nextAlarm : null;
      if (machines.next <= (alarm ? alarm.nanos : to)) {
        machines.step();
        continue;
      }
      if (!alarm) break;
      clock.nextAlarm = alarm.next;
      clock.nanosCounter = alarm.nanos;
      alarm.callback.fire();
    }
    clock.nanosCounter = to;
    } finally {
      this.inUnits = false;
    }
  }

  // When something happens next if the program leaves the units alone. What PIO does can concern the program at any moment, but stopping it for every cycle
  // of a machine would take too long.
  get due() {
    const { clock, machines, mcu } = this;
    return Math.min(clock.nextAlarm?.nanos ?? Infinity, Math.max(machines.next, clock.nanosCounter + (SOON * 1e9) / mcu.clkSys));
  }
}

// Programs for the RP2350 can see at the pin that selects the flash whether a command to it is over. rp2350js doesn't show that.
function showSelect({ ioQspi, xipQmi }) {
  const [STATE, HIGH] = [0x18, 1 << 9];
  const read = ioQspi.readUint32.bind(ioQspi);
  ioQspi.readUint32 = (offset) => (offset === STATE ? (xipQmi.csActive || xipQmi.flashAutoFrameOpen ? 0 : HIGH) : read(offset));
}

// The program can switch the second processor off and on again. Then it begins in the boot ROM, as after a reset, and the first one waits for a word from
// there. rp2350js doesn't do that. -> the registers: what is forced on, what is forced off, what the watchdog resets
function powerUnit({ peripherals }, [key, second], turnSecond) {
  const regs = new Uint32Array(3);
  const isOff = () => (regs[1] & second) !== 0;
  Object.assign(peripherals[key], {
    readUint32: (offset) => regs[offset >>> 2] ?? (second * 2 - 1) & ~regs[1], // the fourth one says what is ready
    writeUint32(offset, value) {
      const was = isOff();
      regs[offset >>> 2] = value;
      if (was !== isOff()) turnSecond(was);
    },
  });
  return regs;
}

// A DMA channel ends at an address where nothing is, or where its words don't fit. Its CTRL says which of the two addresses that was, and its interrupt comes in any
// case. rp2350js would stop the whole chip. What belongs to the processors is out of reach for DMA, and the RP2040 can't write to its boot ROM and its flash like this.
function endFailed(mcu, channel, kind) {
  const { dma } = mcu;
  const readOnly = kind === 'rp2040' ? CACHE_END : 0; // rp2350js knows that of the RP2350
  const move = (read, write, size, turn = (word) => word) => () => {
    const [from, to] = [channel.readAddr >>> 0, channel.writeAddr >>> 0];
    let failed = READ_FAILED;
    try {
      if (from >= SIO || from % size) NOTHING.readUint32();
      const word = turn(read.call(mcu, from));
      failed = WRITE_FAILED;
      if (to >= SIO || to % size) NOTHING.readUint32();
      if (to >= readOnly) write.call(mcu, to, word);
    } catch {
      channel.ctrl = (channel.ctrl | FAILED | failed) & ~BUSY[kind];
      dma.intRaw |= 1 << channel.index;
      dma.checkInterrupts();
    }
  };
  const { readUint8, readUint16, readUint32, writeUint8, writeUint16, writeUint32 } = mcu;
  const store = channel.writeUint32.bind(channel);
  Object.assign(channel, {
    transfer8: move(readUint8, writeUint8, 1),
    transfer16: move(readUint16, writeUint16, 2),
    transfer32: move(readUint32, writeUint32, 4),
    transferSwap16: move(readUint16, writeUint16, 2, (word) => ((word & 0xff) << 8) | (word >>> 8)),
    transferSwap32: move(readUint32, writeUint32, 4, (word) => ((word << 24) | ((word & 0xff00) << 8) | ((word >>> 8) & 0xff00) | (word >>> 24)) >>> 0),
    writeUint32(offset, value) {
      store(offset, value);
      if (!(channel.ctrl & (READ_FAILED | WRITE_FAILED))) channel.ctrl &= ~FAILED; // the program has taken note of both
    },
  });
}

// When the chip starts over, rp2350js leaves what the processors have sent each other. The second one was called again then by a first one that didn't know of it any more, and waited
// for its answer for ever.
function forgetCalls({ core, identifier, sio }) {
  sio.rxFIFO.reset();
  sio.txFIFO.reset();
  sio.bellIn?.fill(0);
  for (const one of sio.sioCore) one.ROE = one.WOF = false; // it has read an empty FIFO, or written to a full one
  for (const one of core) for (const irq of CALLS[identifier]) one.setInterrupt(irq, false);
}

// ---- With Arm processors -------------------------------------------------------------------

export class Rp2 extends Arm {
  // kind: one of CHIPS. flashSize: what the board has. rom: the boot ROM of the RP2040, or nothing. Then a program that calls it stops with
  // halted = { noRom: true }.
  constructor(wasm, kind, { image, flashSize, rom }) {
    const { Chip, flash, ...chip } = CHIPS[kind];
    const mcu = new Chip({ coreArch: 'arm' });
    const size = { rom: mcu.bootrom.length * 4, ram: mcu.sram.length, flash: mcu.flash.length };
    super(wasm, { registers: [], memory: size.rom + size.ram + size.flash, waits: 2, quick: SIO >>> 24, ...chip });
    this.mcu = mcu;
    this.units = new Units(mcu, kind, (isOn) => this.turnSecond(isOn));
    this.isNew = kind === 'rp2350';

    // Memory
    const { buffer } = this.memory;
    const [inRom, inRam, inFlash] = [this.room(size.rom), this.shared('sram', size.ram), this.shared('flash', size.flash)];
    mcu.flash.fill(0xff);
    mcu.flash.set(image);
    this.map(RAM, size.ram, inRam, 'rwx');
    for (const at of [FLASH, ...flash]) this.map(at, size.flash, inFlash, 'rx');
    this.hasRom = this.isNew || !!rom;
    if (this.hasRom) {
      const words = new Uint32Array(buffer, inRom, mcu.bootrom.length);
      if (rom) new Uint8Array(buffer, inRom, size.rom).set(rom);
      else words.set(mcu.bootrom);
      mcu.bootrom = words;
      this.map(0, size.rom, inRom, 'rx');
    }
    if (this.isNew) {
      mcu.sramDecode = mcu.flashDecode = mcu.psramDecode = new Uint8Array(0); // 100 MB for its own processors
      mcu.invalidateSramDecode = (address, count) => this.changes(address, count);
      mcu.invalidateFlashDecode = (address, count) => this.changes(FLASH + (address & (size.flash - 1)), count);
    } else {
      const port = new FlashPort(mcu, new FlashChip(this, mcu.flash.subarray(0, flashSize), WINBOND));
      Object.assign(mcu.peripherals, { 0x14000: CACHE, 0x18000: port, 0x40018: port.pins });
      mcu.findPeripheral = (address) => mcu.peripherals[(address >>> 14) << 2] ?? (address >= SIO || address >>> 12 === USB_RAM >>> 12 ? undefined : NOTHING);
    }

    // Processors
    this.levels = mcu.core.map(() => new Uint8Array(64)); // of the interrupt lines
    mcu.core.forEach((stub, n) => {
      const levels = this.levels[n];
      stub.setInterrupt = (irq, isOn) => {
        if (levels[irq] === +isOn) return;
        levels[irq] = +isOn;
        this.interrupt(irq, isOn, n);
      };
      stub.regs = this.registersOf(n);
    });

    // Time
    this.wake = this.alarm(() => {
      this.sync();
      this.plan();
    });
    mcu.addClockListener({ onClockChange: (hz) => this.setClock(hz) });
    this.setClock(mcu.clkSys);
    mcu.watchdog.onWatchdogTrigger = () => {
      this.halted = { reset: true };
      this.stop();
    };

    this.timers = [mcu.timer0, mcu.timer1].filter(Boolean);
    for (const timer of this.timers) {
      const rebase = timer.rebase.bind(timer);
      timer.rebase = (...source) => {
        rebase(...source);
        this.showTimers();
      };
    }
    this.showTimers();

    this.feeds = mcu.spi.map((unit, i) => {
      const base = this.baseOf(unit);
      return new Feed(this, i, { ...SPI, state: base + SPI_STATE, data: base + SPI_DATA }, (bytes) => unit.onBlock(bytes));
    });
    this.feedsConcern = new Set([mcu.dma, ...mcu.spi].map((unit) => this.baseOf(unit) >>> 14)); // units, with the addresses that set or clear single bits

    this.steady = new Set(STEADY_SIO.map((offset) => SIO + offset));
    for (const [key, unit] of Object.entries(mcu.peripherals)) {
      const name = Object.keys(STEADY).find((other) => [mcu[other]].flat().includes(unit));
      for (const offset of STEADY[name] ?? []) this.steady.add(key * 0x1000 + offset);
    }
    this.boot();
  }

  // Room for a memory that rp2350js uses too, which has an array for each width.
  shared(name, size) {
    const at = this.room(size);
    const { buffer } = this.memory;
    const arrays = { [name]: new Uint8Array(buffer, at, size), [`${name}16`]: new Uint16Array(buffer, at, size / 2), [`${name}32`]: new Uint32Array(buffer, at, size / 4), [`${name}View`]: new DataView(buffer, at, size) };
    Object.assign(this.mcu, arrays);
    return at;
  }

  // The registers of a processor, as the coprocessors in rp2350js want to see them.
  registersOf(n) {
    const { core } = this;
    return {
      r: new Uint32Array(this.memory.buffer, core.at_registers(n), 15),
      get xpsr() {
        return core.get(n, 16);
      },
      set xpsr(value) {
        core.set(n, 16, value);
      },
    };
  }

  setClock(hz) {
    this.hz = hz;
    this.setting('reference', Math.round(hz / 1e6)); // the tick timers can also count microseconds
    if (hz <= FASTEST) return;
    this.halted = TOO_FAST;
    this.stop();
  }

  // The address of a unit.
  baseOf(unit) {
    const { peripherals } = this.mcu;
    return Object.keys(peripherals).find((key) => peripherals[key] === unit) * 0x1000;
  }

  // The core reads the counts of the timers itself, as long as they count microseconds.
  showTimers() {
    this.timers.forEach((timer, i) => {
      const base = this.baseOf(timer);
      this.core.counter(i, timer.onClkSys ? 1 : base + 0x28, timer.onClkSys ? 1 : base + 0x24, 1000, timer.tickOffset);
    });
  }

  // Both processors begin in the boot ROM, where the second one waits until the program needs it. The RP2040 skips the check of the boot loader: its
  // first one begins where that would hand over, at the image's own table of handlers.
  boot() {
    const { core, gpio, ppb } = this.mcu;
    if (!this.isNew) for (const pin of gpio) pin.padValue = PAD;
    core.forEach((stub, n) => {
      if (this.isNew) {
        ppb.resetCoreState(n);
        stub.ppb().cpacr = ~0; // arm.c has looked whether a coprocessor is on
      }
      this.begin(n);
    });
  }

  // The coprocessors stay as they are: the boot ROM expects of the second processor that the first one has set up its coprocessor 7 before.
  begin(n) {
    if (this.hasRom || n === 0) this.start(this.isNew || n ? 0 : FLASH + BOOT2, n);
    this.levels[n].forEach((isOn, irq) => isOn && this.interrupt(irq, 1, n));
  }

  turnSecond(isOn) {
    if (!isOn) this.core.stall(1, 1);
    else if (this.hasRom) this.begin(1);
    else this.missRom();
  }

  // ---- Registers ---------------------------------------------------------------------------

  load(address, size) {
    const { mcu } = this;
    if (address < 0x4000 && !this.hasRom) return this.missRom();
    this.deliver();
    this.sync();
    if (!this.steady.has(address)) this.setting('touched', 1);
    mcu.currentCore = this.asking;
    let value = 0;
    try {
      value = size === 4 ? mcu.readUint32(address) : size === 2 ? mcu.readUint16(address) : mcu.readUint8(address);
    } catch {
      this.refuse();
    }
    this.plan();
    return value;
  }

  store(address, value, size) {
    const { mcu } = this;
    if (!this.isNew && address < CACHE_END) return; // boot ROM and flash
    if (address === FIFO_WRITE && !this.hasRom) this.missRom(); // the second processor would answer from there
    this.deliver();
    this.sync();
    if (this.feedsConcern.has(address >>> 14)) this.takeBack();
    mcu.currentCore = this.asking;
    try {
      if (size === 4) mcu.writeUint32(address, value >>> 0); // a count of 0xffffffff, for a DMA without an end, must not become -1
      else if (size === 2) mcu.writeUint16(address, value);
      else mcu.writeUint8(address, value);
    } catch {
      this.refuse();
    }
    this.arrange();
    this.plan();
  }

  // The core serves the SPI units that the program feeds by hand, as long as no part on their pins has anything to say.
  arrange() {
    const { dma, spi } = this.mcu;
    spi.forEach((unit, i) => {
      const feed = this.feeds[i];
      const { dataBits, dreq } = unit;
      const isByHand = () => !dma.channels.some((channel) => channel.active && (channel.treqValue === dreq.tx || channel.treqValue === dreq.rx));
      const may = unit.enabled && unit.masterMode && !unit.intEnable && dataBits % 8 === 0 && unit.clockFrequency > 0 && !unit.mayAnswer();
      if (feed.isOn) {
        if (!may) this.takeBack();
      } else if (may && !unit.busy && unit.txFIFO.empty && unit.rxFIFO.empty && isByHand()) feed.begin(dataBits, (dataBits * 1e9) / unit.clockFrequency);
    });
  }

  // rp2350js serves them again: before something about them changes, and before DMA can begin to use them.
  takeBack() {
    this.mcu.spi.forEach((unit, i) => {
      if (!this.feeds[i].isOn) return;
      const { coming, back, end } = this.feeds[i].end();
      for (let n = Math.min(back + Math.max(0, coming - 1), SPI.behind); n > 0; n--) unit.rxFIFO.push(0);
      unit.busy = coming > 0;
      if (unit.busy) this.mcu.clock.createAlarm({ fire: () => unit.completeTransmit(0) }).schedule(end - this.now);
      unit.fifosUpdated();
    });
  }

  missRom() {
    this.halted = { noRom: true };
    this.stop();
    return 0;
  }

  // Of the RP2350: number 0 moves pins, 4 and 5 calculate with doubles, 7 checks that the program hasn't been tampered with.
  coprocessor(n, instruction) {
    const stub = this.mcu.core[n];
    const isPins = !(instruction & 0xf00);
    if (isPins) {
      this.deliver();
      this.sync();
    }
    coprocessorExecute(stub, instruction >>> 16, instruction & 0xffff);
    if (isPins) {
      this.arrange();
      this.plan();
    }
    if (stub.pendingFault < 0) return;
    stub.pendingFault = -1;
    this.core.raise(n, 2);
  }

  // ---- Time --------------------------------------------------------------------------------

  // Brings the units to the moment at which the program is.
  sync() {
    this.units.advance(this.now);
  }

  // The program must not run past what the units do next. It may stop too early.
  plan() {
    const { due } = this.units;
    if (due < this.wake.at) this.set(this.wake, due);
  }

  run(end, deadline) {
    do {
      this.plan(); // a button could have been pressed
      super.run(end, deadline);
      if (!this.halted?.reset) break;
      this.reset();
    } while (performance.now() < deadline); // some programs start over again and again
    this.sync();
  }

  // By the watchdog, or by the program.
  reset() {
    this.mcu.reset();
    forgetCalls(this.mcu);
    this.units.power.fill(0);
    this.mcu.watchdog.resetAfterTrigger(); // which remembers why
    this.boot();
  }
}

// ---- With RISC-V processors ----------------------------------------------------------------

// rp2350js takes one instruction after the other.
export class RiscV {
  halted = null;
  acts = false; // as in cpu.js

  constructor(image) {
    this.mcu = new RP2350({ coreArch: 'riscv' });
    this.mcu.flash.set(image);
    const [, second] = this.mcu.core;
    this.units = new Units(this.mcu, 'rp2350', (isOn) => (isOn ? second.reset() : (second.waiting = true)));
    this.mcu.addClockListener({ onClockChange: (hz) => hz > FASTEST && (this.halted = TOO_FAST) });
  }

  run(end, deadline) {
    const { mcu, units } = this;
    const { clock } = mcu;
    const [first, second] = mcu.core;
    const sleeps = (core) => core.waiting && !core.interruptsUpdated; // it looks at an interrupt with its next step
    this.acts = true;
    for (let n = 1; clock.nanosCounter < end && !this.halted; n++) {
      const cycle = 1e9 / mcu.clkSys;
      let cycles;
      if (sleeps(first) && sleeps(second)) {
        cycles = Math.max(1, Math.ceil((Math.min(units.due, end) - clock.nanosCounter) / cycle));
        first.addCycles(cycles);
        second.addCycles(cycles);
      } else cycles = mcu.stepCores();
      units.advance(clock.nanosCounter + cycles * cycle);
      if (mcu.watchdogResetPending) {
        mcu.watchdogReset();
        forgetCalls(mcu);
        units.power.fill(0);
      }
      if (n % 0x4000 === 0 && performance.now() > deadline) break;
    }
    this.acts = false;
  }
}
