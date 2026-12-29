// The LCD side of the unit LCD_CAM in the ESP32-S3: a bus of 8 or 16 lines side by side, for displays that keep the picture themselves.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const DONE = 2; // interrupt
const turned = Uint8Array.from({ length: 256 }, (_, byte) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, bit) => sum | (((byte >> bit) & 1) << (7 - bit)), 0)); // the bits of a byte the other way round

// A transaction has up to three phases: one or two words from a register, a pause, and data from memory. All of it reaches the parts at its start, then
// the time passes that the wires would take.
export class Lcd extends Unit {
  version = -1; // of the pin matrix when it was last looked at
  reached = []; // the parts on the pins that this unit is connected to
  free = 0; // when the last transaction is over

  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this, { raw: 'LC_DMA_INT_RAW', st: 'LC_DMA_INT_ST', ena: 'LC_DMA_INT_ENA', clr: 'LC_DMA_INT_CLR' });
    this.use = this.fields('LCD_USER', {
      start: 'LCD_START', update: 'LCD_UPDATE', reset: 'LCD_RESET', command: 'LCD_CMD', twice: 'LCD_CMD_2_CYCLE_EN', dummy: 'LCD_DUMMY', dummies: 'LCD_DUMMY_CYCLELEN', data: 'LCD_DOUT', length: 'LCD_DOUT_CYCLELEN',
      goesOn: 'LCD_ALWAYS_OUT_EN', isWide: 'LCD_2BYTE_EN', swapsPairs: 'LCD_8BITS_ORDER', swapsBytes: 'LCD_BYTE_ORDER', turnsBits: 'LCD_BIT_ORDER',
    });
    this.dc = this.fields('LCD_MISC', { idle: 'LCD_CD_IDLE_EDGE', command: 'LCD_CD_CMD_SET', dummy: 'LCD_CD_DUMMY_SET', data: 'LCD_CD_DATA_SET' });
    this.clock = this.fields('LCD_CLOCK', { source: 'LCD_CLK_SEL', whole: 'LCD_CLKM_DIV_NUM', part: 'LCD_CLKM_DIV_B', of: 'LCD_CLKM_DIV_A', isDirect: 'LCD_CLK_EQU_SYSCLK', count: 'LCD_CLKCNT_N' });
    this.word = this.field('LCD_CMD_VALUE');
    const [USER, MISC] = [this.at('LCD_USER'), this.at('LCD_MISC')];
    const { start, update, reset } = this.use;
    this.done = cpu.alarm(() => {
      start.value = 0;
      this.flags.raise(DONE);
    });
    this.on('LCD_USER', {
      write: (value) => {
        const starts = start.of(value) && !start.value;
        regs[USER] = value & ~update.bits & ~reset.bits; // it takes over new settings at once
        if (!starts) return;
        const cycles = this.run();
        this.free = Math.max(this.free, cpu.now) + (cycles * 1e9) / this.hz;
        cpu.set(this.done, this.free);
      },
      read: () => {
        if (start.value) cpu.hurry(this.done); // a program that looks here waits for the end
        return regs[USER];
      },
    });
    const empties = this.field('LCD_MISC.LCD_AFIFO_RESET');
    this.on('LCD_MISC', {
      write: (value) => {
        regs[MISC] = value & ~empties.bits;
        this.tell('idle');
      },
    });
  }

  get hz() {
    const { source, whole, part, of, isDirect, count } = this.clock;
    const from = [0, this.chip.clocks.xtal, 240e6, 160e6][source.value] || this.chip.clocks.xtal;
    return from / ((whole.value || 256) + (of.value ? part.value / of.value : 0)) / (isDirect.value ? 1 : count.value + 1);
  }

  // The D/C line has a level for each phase.
  tell(phase) {
    const { GPIO: gpio } = this.chip.unit;
    gpio.put(gpio.signals.LCD_DC, this.dc.idle.value ^ (phase === 'idle' ? 0 : this.dc[phase].value));
  }

  // Does a transaction and returns how many clock cycles it takes.
  run() {
    const { use, chip } = this;
    const { GPIO: gpio, DMA: dma } = chip.unit;
    const isWide = use.isWide.value;
    const ports = this.look();
    gpio.put(gpio.signals.LCD_CS, 0);
    chip.traffic.spi++;
    let cycles = 0;
    if (use.command.value) {
      this.tell('command');
      for (const word of [this.word.value & 0xffff, this.word.value >>> 16].slice(0, 1 + use.twice.value)) {
        for (const { port } of ports) {
          if (isWide) port.write(word >> 8);
          port.write(word & 0xff);
        }
        cycles++;
      }
    }
    if (use.dummy.value) {
      this.tell('dummy');
      cycles += use.dummies.value + 1;
    }
    if (use.data.value) {
      this.tell('data');
      const most = use.goesOn.value ? Infinity : (use.length.value + 1) << isWide; // it can go on until the list of the DMA unit ends
      // On 16 lines the first byte in memory is the low half of a word, and the parts want the high one first.
      const swaps = isWide ? !use.swapsBytes.value : use.swapsPairs.value;
      dma.take(this.name, most, (bytes) => {
        if (swaps) bytes = bytes.map((_, i) => bytes[i ^ 1]);
        if (use.turnsBits.value) bytes = bytes.map((byte) => turned[byte]);
        for (const { port } of ports) port.block(bytes);
        cycles += bytes.length >> isWide;
      });
    }
    this.tell('idle');
    gpio.put(gpio.signals.LCD_CS, 1);
    return cycles;
  }

  // The parts whose pins this unit is connected to. It stays the same until the program connects something else.
  look() {
    const { GPIO: gpio } = this.chip.unit;
    if (this.version === gpio.version) return this.reached;
    this.version = gpio.version;
    const { signals } = gpio;
    this.reached = this.chip.ports.parallel.filter(({ WR, D }) => gpio.isOn(signals.LCD_PCLK, WR) && D.every((pin, line) => gpio.isOn(signals.LCD_DATA0 + line, pin)));
    return this.reached;
  }

  reset() {
    super.reset();
    this.free = 0;
    this.cpu.set(this.done, Infinity);
    const { GPIO: gpio } = this.chip.unit;
    gpio.put(gpio.signals.LCD_CS, 1);
    this.tell('idle');
  }
}
