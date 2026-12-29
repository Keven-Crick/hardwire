// What the register files don't say about a chip: where its memories are, how its clocks run, and what is connected to what inside.
// A chip needs nothing else besides its register file and its boot ROM.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

import { xtensa } from '../hot-xtensa.js';
import { Converters } from './analog.js';
import { Lcd } from './lcd.js';
import { CacheS3, LowPads, Sens, SystemS3 } from './s3.js';
import { Interrupts } from './system.js';

// What a debugger shows of a processor, and the numbers that rv32.c and xtensa.c have for it.
const RV32 = Object.fromEntries([
  ...'zero ra sp gp tp t0 t1 t2 s0 s1 a0 a1 a2 a3 a4 a5 a6 a7 s2 s3 s4 s5 s6 s7 s8 s9 s10 s11 t3 t4 t5 t6 pc'.split(' ').map((name, i) => [name, i]),
  ['mstatus', 0x1300], ['mtvec', 0x1305], ['mepc', 0x1341], ['mcause', 0x1342], ['mtval', 0x1343],
]);
const XTENSA = {
  ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`a${i}`, i])), pc: 16,
  ps: 0x1e6, sar: 0x103, lbeg: 0x100, lend: 0x101, lcount: 0x102, windowbase: 0x148, windowstart: 0x149, epc1: 0x1b1, exccause: 0x1e8, excvaddr: 0x1ee,
};

export const CHIPS = {
  'esp32-c3': {
    id: 5, // in the header of an image
    // name: [size, [address, rights], ...]. One memory can be at several addresses. A third number says how far into it that one begins.
    memory: {
      ram: [0x60000, [0x3fc80000, 'rw'], [0x40380000, 'rwx']],
      cache: [0x4000, [0x4037c000, 'rwx']],
      rom: [0x60000, [0x40000000, 'rx'], [0x3ff00000, 'r', 0x40000]],
      rtc: [0x2000, [0x50000000, 'rwx']],
    },
    registers: [[0x60000000, 0xe0000], [0xffff0000, 0x10000]], // the last one is where rv32.c has those registers of the CPU that reach pins
    ofCpu: [[0x600c1000, 0x1000], [0x600ce000, 0x1000], [0x600d0000, 0x1000]], // these start over with the CPU: what it may reach, what watches it
    flash: { table: { at: 0x600c5000, pages: 128, none: 0x100 }, windows: [[0x3c000000, 'r'], [0x42000000, 'rx']] },
    controller: 0x600c2104,
    debug: RV32,
    stoppedAt: 0x600ce048, // where the ROM looks up at which instruction a restart has stopped the program
    interrupts: { sources: 62, status: 'INTR_STATUS_REG_0' },
    clocks: { xtal: 40e6, pll: [80e6, 160e6], fast: 17.5e6, slow: [136e3, 17.5e6 / 256, 0] },
    adc: {
      pins: [[0, 1, 2, 3, 4], [5]], // of its two units
      reads2000: [400, 550, 750, 1370], // millivolts that read as 2000, for each attenuation. The calibration in the eFuse says the same
      errors: [ // of a straight line through that, as factors for 1, x, x², ... in millivolts. From curve_fitting_coefficients.c of ESP-IDF, Apache-2.0
        [-0.225966470500043, -0.0007265418501948, 0.0000109410402681],
        [0.4229623392600516, -0.0000731527490903, 0.0000088166562521],
        [-1.017859239236435, -0.0097159265299153, 0.0000149794028038],
        [-1.4912262772850453, -0.0228549975564099, 0.0000356391935717, -0.0000000179964582, 0.0000000000042046],
      ],
    },
    rmt: { memory: 0x400, block: 48 }, // where its memory begins, from its first register on, and how many words each channel has
    dma: { high: 0x3fc00000, SPI2: 0, I2S0: 3, SHA: 7 }, // the high bits of its addresses, and the numbers that the units have there
    more: { I2C_ANA_MST: 0x6000e000, SHA: 0x6003b000 }, // units that the register file doesn't have
    radio: [0x60031000, 0x5000], // the units that only a program with Wi-Fi or Bluetooth uses
    sources: { SHA: 49 }, // and interrupts
    efuse: { RD_MAC_SPI_SYS_0: 0x00c30001, RD_MAC_SPI_SYS_1: 0x0200, RD_MAC_SPI_SYS_3: 3 << 18, RD_SYS_PART1_DATA4: 1 | (100 << 12) }, // the address 02:00:00:c3:00:01, revision 0.3, calibrated
    pins: {
      signals: {
        own: 128, U0TXD: 6, U0RXD: 6, U1TXD: 9, U1RXD: 9, CPU_GPIO: 28, LEDC0: 45, LEDC1: 46, LEDC2: 47, LEDC3: 48, LEDC4: 49, LEDC5: 50, RMT0: 51, RMT1: 52, I2C0_SCL: 53, I2C0_SDA: 54,
        I2S0_MCLK: 12, I2S0O_BCK: 13, I2S0O_WS: 14, I2S0O_SD: 15, I2S0I_SD: 15, I2S0I_BCK: 16, I2S0I_WS: 17,
        FSPICLK: 63, FSPIQ: 64, FSPID: 65, FSPIHD: 66, FSPIWP: 67, FSPICS0: 68, FSPICS1: 69, FSPICS2: 70, FSPICS3: 71, FSPICS4: 72, FSPICS5: 73,
      },
      direct: { 0: { 20: 6, 21: 6 }, 2: { 2: 64, 4: 66, 5: 67, 6: 63, 7: 65, 10: 68 } }, // function: { pin: signal }
      high: 0x1e, // in the matrix: not a pin, but always high
      held: { low: 6, first: 0 }, // a program holds the pins before `low` with PAD_HOLD, the others with DIG_PAD_HOLD, whose lowest bit is the pin `first`
      pulledUp: [9, 12, 13, 14, 15, 16, 17, 20, 21],
      boot: { 9: 8, 8: 4, 2: 1 }, // pins that are read at the start, and their bits in STRAP
    },
  },

  'esp32-s3': {
    id: 9,
    cores: 2,
    start: 0x40000400,
    hot: xtensa, // how to turn busy code into WebAssembly
    memory: {
      ram: [0x70000, [0x40370000, 'rwxW'], [0x3fc88000, 'rw', 0x8000]], // W: over the bus for instructions only whole words
      ram2: [0x10000, [0x3fcf0000, 'rw']],
      rom: [0x60000, [0x40000000, 'rx'], [0x3ff00000, 'r', 0x40000]],
      rtc: [0x2000, [0x50000000, 'rwx']],
      rtcFast: [0x2000, [0x600fe000, 'rwx']],
    },
    registers: [[0x60000000, 0xe0000]],
    ofCpu: [[0x600c1000, 0x1000], [0x600ce000, 0x1000], [0x600d0000, 0x1000]],
    flash: { table: { at: 0x600c5000, pages: 512, none: 0x4000, psram: 0x8000 }, windows: [[0x3c000000, 'r'], [0x42000000, 'rx']] },
    debug: XTENSA,
    stoppedAt: 0x600ce05c,
    interrupts: { sources: 99, status: 'PRO_INTR_STATUS_#' },
    rmt: { memory: 0x800, block: 48 },
    dma: { high: 0x3fc00000, SPI2: 0, SPI3: 1, I2S0: 3, I2S1: 4, LCD_CAM: 5, SHA: 7 },
    clocks: { xtal: 40e6, pll: [80e6, 160e6, 240e6], fast: 17.5e6, slow: [136e3, 17.5e6 / 256, 0] },
    more: { I2C_ANA_MST: 0x6000e000, SHA: 0x6003b000 },
    radio: [0x60031000, 0x4000], // behind it are the random numbers, which other programs need too
    analog: { 0x361: 9 }, // the voltage reference is calibrated
    sources: { SHA: 78 },
    units: { SYSTEM: SystemS3, EXTMEM: CacheS3, INTERRUPT_CORE1: Interrupts, APB_SARADC: Converters, SENS: Sens, RTC_IO: LowPads, LCD_CAM: Lcd },
    adc: {
      pins: [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]],
      reads2000: [1.7e6 / 3656, 1.7e6 / 2762, 1.7e6 / 1934, 1.7e6 / 1024],
      errors: [
        [-2.7856531419538344, -0.0050871540569528, 9.798249589e-06],
        [-2.9831022915028695, -0.0049393185868806, 1.01379430548e-05],
        [-2.3285545746296417, -0.0147640181047414, 2.08385525314e-05],
        [-0.644403418269478, -0.0644334888647536, 0.0001297891447611, -0.000000070769718, 0.000000000013515],
      ],
    },
    // The address 02:00:00:53:00:01, revision 0.2, and how each attenuation of the ADC reads 850 millivolts.
    efuse: { RD_MAC_SPI_SYS_0: 0x00530001, RD_MAC_SPI_SYS_1: 0x0200, RD_MAC_SPI_SYS_3: 2 << 18, RD_MAC_SPI_SYS_5: 0x3c000000, RD_SYS_PART1_DATA4: 1, RD_SYS_PART1_DATA6: 0xdd00bc00, RD_SYS_PART1_DATA7: 0x141450f8 },
    pins: {
      signals: {
        own: 256, U0TXD: 12, U0RXD: 12, U1TXD: 15, U1RXD: 15, U2TXD: 18, U2RXD: 18, I2C0_SCL: 89, I2C0_SDA: 90, I2C1_SCL: 91, I2C1_SDA: 92,
        I2S0_MCLK: 23, I2S0O_BCK: 22, I2S0O_WS: 24, I2S0O_SD: 25, I2S0I_SD: 25, I2S0I_BCK: 26, I2S0I_WS: 27,
        I2S1_MCLK: 21, I2S1O_BCK: 28, I2S1O_WS: 29, I2S1O_SD: 30, I2S1I_SD: 30, I2S1I_BCK: 31, I2S1I_WS: 32,
        LEDC0: 73, LEDC1: 74, LEDC2: 75, LEDC3: 76, LEDC4: 77, LEDC5: 78, LEDC6: 79, LEDC7: 80, RMT0: 81, RMT1: 82, RMT2: 83, RMT3: 84,
        FSPICLK: 101, FSPIQ: 102, FSPID: 103, FSPIHD: 104, FSPIWP: 105, FSPICS0: 110, FSPICS1: 111, FSPICS2: 112, FSPICS3: 113, FSPICS4: 114, FSPICS5: 115,
        SPI3CLK: 66, SPI3Q: 67, SPI3D: 68, SPI3HD: 69, SPI3WP: 70, SPI3CS0: 71, SPI3CS1: 72, SPI3CS2: 127,
        LCD_CS: 132, LCD_DATA0: 133, LCD_DE: 150, LCD_HSYNC: 151, LCD_VSYNC: 152, LCD_DC: 153, LCD_PCLK: 154,
      },
      direct: { 0: { 43: 12, 44: 12 }, 4: { 9: 104, 10: 110, 11: 103, 12: 101, 13: 102, 14: 105 } },
      high: 0x38,
      held: { low: 22, first: 21 },
      pulledUp: [0, 43, 44],
      boot: { 0: 8, 46: 4, 45: 0x10, 3: 0x20 },
    },
  },
};
