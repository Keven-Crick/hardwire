// What the register files don't say about a chip: where its memories are, how its clocks run, and what is connected to what inside.
// A chip needs nothing else besides its register file and its boot ROM.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

import { xtensa } from '../hot-xtensa.js';
import { AesByWords } from './aes.js';
import { Converters, Sens } from './analog.js';
import { FlashMap, IntPri, LpDog, Pcr, Pmu } from './c6.js';
import { Dport, EfuseReader, FlashTable, ShaByKind } from './classic.js';
import { Lcd } from './lcd.js';
import { RsaByBlocks } from './rsa.js';
import { LowPads, CacheS3 } from './s3.js';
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

// How the radio of the S3 and the C3 hands over a frame, see wifi.js. head: bytes in front of it. about(): the first words of them. hasFrame: the events that say so.
const WIFI = { head: 48, hasFrame: 0x1004000, reset: ['APB_CTRL', 'WIFI_RST_EN'], about: ({ match, loud, channel, now }) => [match | (loud & 255), 0, (channel << 16) | (channel << 20), now, 0, 0xa6] };
const CALIBRATED = [...Array.from({ length: 8 }, (_, n) => [0x6000e040 + n * 4, 0x7000000, 0xc0000000]), [0x60006174, 0x10000]];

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
    always: [0x60008000, 0x400], // and these stay on while the rest sleeps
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
    dma: { high: 0x3fc00000, SPI2: 0, UHCI0: 2, I2S0: 3, AES: 6, SHA: 7, APB_SARADC: 8 }, // the high bits of its addresses, and what the units are called there
    more: { I2C_ANA_MST: [0x6000e000], SHA: [0x6003b000], AES: [0x6003a000], RSA: [0x6003c000], WIFI: [0x60033000] }, // what the register file doesn't have, units or registers of one: [address, registers that are elsewhere than in the C3]
    wifi: { ...WIFI, random: 0x6003507c }, // C3 hal_random uses the MAC RNG for action frames
    ready: CALIBRATED,
    radio: { does: 'Bluetooth', at: [[0x60031000, 0x2000]] }, // the registers of what is missing here
    sources: { RSA: 47, SHA: 49, AES: 48, WIFI: 0 }, // and interrupts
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

  'esp32-c6': {
    id: 13,
    memory: {
      ram: [0x80000, [0x40800000, 'rwx']],
      rom: [0x50000, [0x40000000, 'rx']],
      low: [0x4000, [0x50000000, 'rwx']],
    },
    registers: [[0x60000000, 0x100000], [0x20000000, 0x10000], [0xffff0000, 0x10000]],
    ofCpu: [[0x600c2000, 0x1000]],
    always: [0x600b0000, 0x4000],
    flash: { // orders and freeze: registers of the cache, see FlashMap
      hasModeApart: true, pages: 256, valid: 0x200, windows: [[0x42000000, 'rx']],
      cache: { at: 0x600c8000, orders: [[0x88, 3, 4], [0x98, 0xf, 0x10], [0xd8, 1, 2], [0x134, 0, 2]], freeze: [0x2c, 0x10000, 0x40000] },
    },
    controller: 0x20001000,
    debug: RV32,
    stoppedAt: 0x600c2048,
    interrupts: { sources: 77, status: 'INTR_STATUS_REG_0' },
    clocks: {
      xtal: 40e6, fast: 17.5e6, slow: [136e3, 17.5e6 / 32, 0], cpu: [40e6, 480e6, 17.5e6],
      units: { // the registers in PCR in which a program chooses the clock of a unit, and what there is to choose from
        UART0_SCLK_CONF: [0, 80e6, 17.5e6, 40e6], UART1_SCLK_CONF: [0, 80e6, 17.5e6, 40e6], RMT_SCLK_CONF: [0, 80e6, 17.5e6, 40e6], LEDC_SCLK_CONF: [0, 80e6, 17.5e6, 40e6],
        I2C_SCLK_CONF: [40e6, 17.5e6], SPI2_CLKM_CONF: [40e6, 80e6, 17.5e6], TIMERGROUP0_TIMER_CLK_CONF: [40e6, 80e6, 17.5e6], TIMERGROUP1_TIMER_CLK_CONF: [40e6, 80e6, 17.5e6],
        TIMERGROUP0_WDT_CLK_CONF: [40e6, 80e6, 17.5e6], TIMERGROUP1_WDT_CLK_CONF: [40e6, 80e6, 17.5e6],
      },
    },
    adc: {
      pins: [[0, 1, 2, 3, 4, 5, 6]],
      reads2000: [(750 * 2000) / 2850, (1000 * 2000) / 2850, (1500 * 2000) / 2900, (2800 * 2000) / 2850],
      errors: [[0], [0], [-1.2217864764388775, -0.0001954123107752, 0.0000006409679727], [-0.3915910437042445, -0.0031536470857564, 0.0000012493873014]],
    },
    rmt: { memory: 0x400, block: 48 },
    dma: { high: 0x40800000, SPI2: 0, UHCI0: 2, I2S0: 3, AES: 6, SHA: 7, APB_SARADC: 8, PARL_IO: 9 },
    more: { I2C_ANA_MST: [0x600af800, { CONF0: 0x18 }], SHA: [0x60089000], AES: [0x60088000], RSA: [0x6008a000], EFUSE: [0x600b0800, { STATUS: 0x1d0 }] },
    radio: { does: 'Wi-Fi, Bluetooth, Thread or Zigbee', at: [[0x600a1000, 0x8800], [0x600ad000, 0x1000]] }, // the registers around them also have clocks, and a switch of the ADC
    analog: { 0x361: 9 }, // the voltage reference is calibrated
    sources: { RSA: 75, SHA: 74, AES: 73 },
    units: { PCR: Pcr, PMU: Pmu, LP_WDT: LpDog, INTPRI: IntPri, SPI0: FlashMap, I2S0: null, MCPWM0: null }, // I2S and MCPWM have other signals here, and their clocks in PCR. Until that is written, nothing answers
    efuse: { RD_MAC_SPI_SYS_0: 0x00c60001, RD_MAC_SPI_SYS_1: 0xfffe0200, RD_MAC_SPI_SYS_3: (2 << 18) | (3 << 27) }, // the address 02:00:00:c6:00:01, revision 0.2, calibrated
    pins: {
      signals: {
        own: 128, U0TXD: 6, U0RXD: 6, U1TXD: 9, U1RXD: 9, CPU_GPIO: 28, LEDC0: 0, LEDC1: 1, LEDC2: 2, LEDC3: 3, LEDC4: 4, LEDC5: 5, RMT0: 71, RMT1: 72, I2C0_SCL: 45, I2C0_SDA: 46,
        FSPICLK: 63, FSPIQ: 64, FSPID: 65, FSPIHD: 66, FSPIWP: 67, FSPICS0: 68, FSPICS1: 101, FSPICS2: 102, FSPICS3: 103, FSPICS4: 104, FSPICS5: 105,
      },
      direct: { 0: { 16: 6, 17: 6 }, 2: { 2: 64, 4: 66, 5: 67, 6: 63, 7: 65, 16: 68, 17: 101, 18: 102, 19: 103, 20: 104, 21: 105 } },
      high: 0x38,
      pulledUp: [6, 9, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 28, 29, 30],
      boot: { 9: 8, 8: 4, 15: 0x10 },
    },
  },

  'esp32-h2': {
    id: 16,
    memory: {
      ram: [0x50000, [0x40800000, 'rwx']],
      rom: [0x20000, [0x40000000, 'rx']],
      low: [0x1000, [0x50000000, 'rwx']],
    },
    registers: [[0x60000000, 0x100000], [0x20000000, 0x10000], [0xffff0000, 0x10000]],
    ofCpu: [[0x600c2000, 0x1000]],
    always: [0x600b0000, 0x4000],
    flash: {
      hasModeApart: true, pages: 256, valid: 0x200, windows: [[0x42000000, 'rx']],
      cache: { at: 0x600c8000, orders: [[0x88, 3, 4], [0x98, 0xf, 0x10], [0xd8, 1, 2], [0x134, 0, 2]], freeze: [0x2c, 0x10000, 0x40000] },
    },
    controller: 0x20001000,
    debug: RV32,
    stoppedAt: 0x600c2048,
    interrupts: { sources: 65, status: 'INT_STATUS_REG_0' },
    clocks: {
      xtal: 32e6, fast: 8.5e6, slow: [136e3, 8.5e6 / 32, 0], cpu: [32e6, 96e6, 8.5e6, 64e6],
      units: {
        UART0_SCLK_CONF: [0, 48e6, 8.5e6, 32e6], UART1_SCLK_CONF: [0, 48e6, 8.5e6, 32e6], RMT_SCLK_CONF: [32e6, 8.5e6], LEDC_SCLK_CONF: [32e6, 8.5e6, 96e6],
        I2C0_SCLK_CONF: [32e6, 8.5e6], I2C1_SCLK_CONF: [32e6, 8.5e6], SPI2_CLKM_CONF: [32e6, 48e6, 8.5e6], TIMERGROUP0_TIMER_CLK_CONF: [32e6, 8.5e6, 48e6], TIMERGROUP1_TIMER_CLK_CONF: [32e6, 8.5e6, 48e6],
        TIMERGROUP0_WDT_CLK_CONF: [32e6, 8.5e6, 48e6], TIMERGROUP1_WDT_CLK_CONF: [32e6, 8.5e6, 48e6],
      },
    },
    adc: {
      pins: [[1, 2, 3, 4, 5]],
      reads2000: [(750 * 2000) / 2900, (1000 * 2000) / 2900, (1500 * 2000) / 2970, (2800 * 2000) / 2900],
      errors: [[-0.5081991760658888, 7.858995318513e-7], [-0.8359230818901277, 9.025419089179e-7], [-1.165668771581976, 8.294679249061e-7], [-0.3637329628677273, -1.9607259738935e-5, 7.871689227e-7]],
    },
    rmt: { memory: 0x400, block: 48 },
    dma: { high: 0x40800000, SPI2: 0, UHCI0: 2, I2S0: 3, AES: 6, SHA: 7, APB_SARADC: 8, PARL_IO: 9 },
    more: { I2C_ANA_MST: [0x600ad800, { CONF0: 0x18 }], SHA: [0x60089000], RNG: [0x600b2800, { DATA: 0x8 }] }, // the last one is elsewhere in chips before version 1.2, and this is one of them
    radio: { does: 'Bluetooth, Thread or Zigbee', at: [[0x600a5404, 4], [0x600a540c, 4]] }, // clocks and resets of the radio. The ADC needs the registers around them
    analog: { 0x361: 9 }, // the voltage reference is calibrated
    sources: { SHA: 61, SPI2: 59 },
    units: { PCR: Pcr, PMU: Pmu, LP_WDT: LpDog, INTPRI: IntPri, SPI0: FlashMap, I2S0: null, MCPWM0: null }, // I2S and MCPWM have other signals here, and their clocks in PCR. Until that is written, nothing answers
    efuse: { RD_MAC_SYS_0: 0x00820001, RD_MAC_SYS_1: 0xfffe0200, RD_MAC_SYS_3: 1 << 18, RD_SYS_PART1_DATA4: 2 << 2 }, // the address 02:00:00:82:00:01, version 0.1, calibrated
    pins: {
      signals: {
        own: 128, U0TXD: 6, U0RXD: 6, U1TXD: 9, U1RXD: 9, CPU_GPIO: 28, LEDC0: 0, LEDC1: 1, LEDC2: 2, LEDC3: 3, LEDC4: 4, LEDC5: 5, RMT0: 71, RMT1: 72, I2C0_SCL: 45, I2C0_SDA: 46, I2C1_SCL: 55, I2C1_SDA: 56,
        FSPICLK: 63, FSPIQ: 64, FSPID: 65, FSPIHD: 66, FSPIWP: 67, FSPICS0: 68, FSPICS1: 101, FSPICS2: 102, FSPICS3: 103, FSPICS4: 104, FSPICS5: 105,
      },
      direct: { 0: { 23: 6, 24: 6 }, 2: { 0: 64, 1: 68, 2: 67, 3: 66, 4: 63, 5: 65, 23: 101, 24: 102, 25: 103, 26: 104, 27: 105 } },
      high: 0x38,
      pulledUp: [9, 15, 16, 17, 18, 19, 20, 23, 24],
      boot: { 9: 8, 8: 4, 25: 0x10 },
    },
  },

  esp32: {
    id: 0,
    loaderAt: 0x1000, // where the boot loader is in the flash. In all others it is at the start
    cores: 2,
    start: 0x40000400,
    hot: xtensa,
    memory: {
      code: [0x30000, [0x40070000, 'rwxW']], // the first 64 KB are for the caches
      ram: [0x52000, [0x3ffae000, 'rw']], // the last 128 KB of it are at 0x400a0000 too, for instructions, but with the words in reverse order. No program that we know uses that
      rom: [0x70000, [0x40000000, 'rx'], [0x3ff90000, 'r', 0x60000]],
      rtc: [0x2000, [0x50000000, 'rwx']],
      rtcFast: [0x2000, [0x3ff80000, 'rw'], [0x400c0000, 'rwx']],
    },
    registers: [[0x3ff00000, 0x80000], [0x60000000, 0x40000, 0x3ff40000]],
    ofCpu: [],
    always: [0x3ff48000, 0x140],
    flash: {
      isLeft: true, // an address for the flash begins at the highest bit of its register
      windows: [
        { first: 0, count: 64, at: 0x3f400000, size: 0x10000, rights: 'r', memory: 'flash' },
        { first: 77, count: 179, at: 0x400d0000, size: 0x10000, rights: 'rxW', memory: 'flash' },
        { first: 1152, count: 128, at: 0x3f800000, size: 0x8000, rights: 'rw', memory: 'psram' },
      ],
    },
    debug: XTENSA,
    interrupts: { sources: 69, status: 'STATUS' },
    rmt: { memory: 0x800, block: 64 },
    dma: { high: 0x3ff00000 },
    clocks: { xtal: 40e6, pll: [80e6, 160e6, 240e6], fast: 8.5e6, slow: [150e3, 8.5e6 / 256, 0] },
    more: {
      INTERRUPT_CORE0: [0x3ff00104, { STATUS: -0x18 }], INTERRUPT_CORE1: [0x3ff00218, { STATUS: -0x120 }],
      SHA: [0x3ff03000], AES: [0x3ff01000], RSA: [0x3ff02000], MMU: [0x3ff10000], EFUSE: [0x3ff5a000], I2C_ANA_MST: [0x6000e000, { ORDER: { offset: 0, row: [0, 8, 4] } }],
      RTC_CNTL: [0x3ff48000, { MEM_CRC: { offset: 0x100, fields: { MEM_CRC_START: ['8', ''], MEM_CRC_FINISH: ['31', ''] } } }],
      APB_CTRL: [0x3ff66000, { DATE: { offset: 0x7c, about: 'After reset 0x96042000' } }], // the highest bit says that this is revision 3
      GPIO: [0x3ff44000, { 'FUNC#_OUT_SEL_CFG': { offset: 0x530, row: [0, 40, 4], about: 'After reset 0x100' } }], // as in all later chips: no unit sends on a pin
      WIFI: [0x3ff73000, {
        RELOAD: { offset: 0x84, fields: { LISTENS: ['31', ''] } }, MICROS: 0xc00, EVENTS_ALLOWED: 0xc40, EVENTS: 0xc48, EVENTS_CLEAR: 0xc4c, 'FAILED#': { offset: 0xcbc, row: [0, 2, 4] }, SENT_CLEAR: 0xcc4, SENT: 0xcc8,
        'SEND#': { offset: 0xd20, row: [0, 5, -8] }, READY: 0xd24, 'RESULT#': { offset: 0x1270, row: [0, 5, -60] },
        TIME_ORDER: { offset: 0x2010, fields: { READ_TIME0: ['0', ''], READ_TIME1: ['1', ''], READ_TIME2: ['2', ''], SET_TIME0: ['6', ''], SET_TIME1: ['7', ''], SET_TIME2: ['8', ''] } },
        TIME0: 0x2014, NEW_TIME0: 0x2024, TIME1: 0x2054, NEW_TIME1: 0x2060, TIME2: 0x2090, NEW_TIME2: 0x209c,
      }],
    },
    wifi: { head: 28, hasFrame: 0x1000024, isWhole: true, reset: ['DPORT', 'CORE_RST_EN'], about: ({ match, loud, channel, now }) => [match | (loud + 96), 0, 0xa6 | (channel << 16), now] }, // isWhole: its registers have whole addresses
    ready: [[0x3ff4e04c, 0x1000000, 0xc0000000], [0x3ff4e050, 0, 0x7000000], [0x3ff4e0c4, 0, 0x100], [0x3ff4e168, 0, 0x80000000], [0x3ff4607c, 0x80000000, 0, 3], [0x3ff58040, 0x80000000, 0, 0x10000000]], // the last one belongs to SDIO, which the boot ROM stops before it waits for a download
    analog: { 0x762: 0x80 }, // the clock of the radio is calibrated
    sources: { RSA: 51, WIFI: 0 },
    radio: { does: 'Bluetooth', at: [[0x3ff71000, 0xd0], [0x3ff710d4, 0x22c], [0x3ff71304, 0x1cfc]] },
    units: { DPORT: Dport, INTERRUPT_CORE1: Interrupts, MMU: FlashTable, EFUSE: EfuseReader, SHA: ShaByKind, AES: AesByWords, RSA: RsaByBlocks, APB_CTRL: Converters, SENS: Sens, I2S0: null, I2S1: null, MCPWM0: null, MCPWM1: null }, // its I2S is another one than in i2s.js, and the signals of MCPWM have other numbers
    firstStage: 1, // how many ticks of the slow clock the first stage of its watchdog counts as one
    causes: [[0xb, 7], [0xb, 8]], // of a restart by the watchdogs of the timer groups
    adc: {
      isTurned: true,
      pins: [[36, 37, 38, 39, 32, 33, 34, 35], [4, 0, 2, 15, 13, 12, 14, 27, 25, 26]],
      reads2000: [470.6837, 624.8027, 864.4842, 1611.279], // from adc_cali_line_fitting.c of ESP-IDF, Apache-2.0, for a reference of 1.1 V, like the next two
      errors: [[-75], [-78], [-107], [-142]],
      bends: [ // for each unit: the millivolts that read as 2880, 2944 and so on with the last attenuation. Up there it isn't a straight line any more
        [2453.5, 2501.5, 2548.5, 2592.5, 2635, 2678, 2718.5, 2758.5, 2796, 2832.5, 2868, 2900.5, 2932, 2963.5, 2993.5, 3023.5, 3052, 3080, 3107, 3134.5],
        [2447.5, 2495.5, 2542.5, 2586.5, 2629, 2672.5, 2714, 2753.5, 2791.5, 2828, 2862.5, 2894, 2925.5, 2956, 2985.5, 3014.5, 3042, 3069, 3095.5, 3122],
      ],
    },
    // The address 02:00:00:32:00:01 with its check sum, revision 3.0 in the package D0WD, a reference of 1.1 V, and a fast clock of 8.5 MHz, with which the boot ROM finds out how fast the crystal is.
    efuse: { BLK0_RDATA1: 0x00320001, BLK0_RDATA2: 0x00a10200, BLK0_RDATA3: (1 << 9) | (1 << 15), BLK0_RDATA4: 0x1000 | 85, BLK0_RDATA5: 1 << 20 },
    pins: {
      signals: { // SPI2 is HSPI, SPI3 is VSPI. The first eight of LEDC are the high-speed group
        own: 256, U0TXD: 14, U0RXD: 14, U1TXD: 17, U1RXD: 17, U2TXD: 198, U2RXD: 198, I2C0_SCL: 29, I2C0_SDA: 30, I2C1_SCL: 95, I2C1_SDA: 96,
        FSPICLK: 8, FSPIQ: 9, FSPID: 10, FSPICS0: 11, FSPIHD: 12, FSPIWP: 13, FSPICS1: 61, FSPICS2: 62,
        SPI3CLK: 63, SPI3Q: 64, SPI3D: 65, SPI3HD: 66, SPI3WP: 67, SPI3CS0: 68, SPI3CS1: 69, SPI3CS2: 70,
        ...Object.fromEntries(Array.from({ length: 16 }, (_, n) => [`LEDC${n}`, 71 + n])), ...Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`RMT${n}`, 87 + n])),
      },
      matrix: 2,
      alsoMatrix: [0, 2, 4, 5, 16, 17, 18, 19, 20, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39], // pins whose function 0 is the same
      direct: { 0: { 1: 14, 3: 14 }, 1: { 12: 9, 13: 10, 14: 8, 15: 11, 2: 13, 4: 12, 19: 64, 23: 65, 18: 63, 5: 68, 22: 67, 21: 66 }, 4: { 16: 198, 17: 198 } },
      high: 0x38,
      inputOnly: 34, // from this one on
      hearers: [{ core: 0, allowed: 4, due: 'PCPU_INT' }, { core: 1, allowed: 1, due: 'ACPU_INT' }],
      pads: { // where the pull-ups of these pins are, in RTC_IO
        4: 'TOUCH_PAD0.', 0: 'TOUCH_PAD1.', 2: 'TOUCH_PAD2.', 15: 'TOUCH_PAD3.', 13: 'TOUCH_PAD4.', 12: 'TOUCH_PAD5.', 14: 'TOUCH_PAD6.', 27: 'TOUCH_PAD7.',
        32: 'XTAL_32K_PAD.X32P_', 33: 'XTAL_32K_PAD.X32N_', 25: 'PAD_DAC1.PDAC1_', 26: 'PAD_DAC2.PDAC2_', 34: '', 35: '', 36: '', 37: '', 38: '', 39: '',
      },
      pulledUp: [0, 1, 3, 5, 6, 7, 8, 9, 10, 11, 14, 15],
      boot: { 5: 1, 15: 2, 4: 4, 2: 8, 0: 0x10, 12: 0x20 },
      barred: [ // with these the chip can't get at its flash: [bits of STRAP, what they are then, why]
        [0x20, 0x20, 'GPIO12 was high when the chip started. That sets the voltage for its flash to 1.8 V, but the flash of this board needs 3.3 V, so a real one can’t start the program either. Take away what holds GPIO12 high, then reset the board.'],
        [0x1c, 8, 'GPIO0 was low and GPIO2 high when the chip started. It then looks for a program in a second flash on GPIO12 to 15, which this board doesn’t have, so a real one can’t start the program either. Let go of GPIO0, then reset the board.'],
      ],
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
    always: [0x60008000, 0x400],
    flash: { table: { at: 0x600c5000, pages: 512, none: 0x4000, psram: 0x8000 }, windows: [[0x3c000000, 'r'], [0x42000000, 'rx']] },
    debug: XTENSA,
    stoppedAt: 0x600ce05c,
    interrupts: { sources: 99, status: 'PRO_INTR_STATUS_#' },
    rmt: { memory: 0x800, block: 48 },
    dma: { high: 0x3fc00000, SPI2: 0, SPI3: 1, UHCI0: 2, I2S0: 3, I2S1: 4, LCD_CAM: 5, AES: 6, SHA: 7, APB_SARADC: 8, RMT: 9 },
    clocks: { xtal: 40e6, pll: [80e6, 160e6, 240e6], fast: 17.5e6, slow: [136e3, 17.5e6 / 256, 0] },
    more: { I2C_ANA_MST: [0x6000e000], SHA: [0x6003b000], AES: [0x6003a000], RSA: [0x6003c000], WIFI: [0x60033000] },
    wifi: WIFI,
    ready: CALIBRATED,
    radio: { does: 'Bluetooth', at: [[0x60031000, 0x2000]] },
    analog: { 0x361: 9 }, // the voltage reference is calibrated
    sources: { RSA: 76, SHA: 78, AES: 77, WIFI: 0 },
    units: { EXTMEM: CacheS3, INTERRUPT_CORE1: Interrupts, APB_SARADC: Converters, SENS: Sens, RTC_IO: LowPads, LCD_CAM: Lcd },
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
    // The address 02:00:00:53:00:01, revision 0.2, and how each attenuation of the ADC reads 850 millivolts. The first one is not set in a new chip. It says that no download comes over USB OTG: that unit is missing here, and the boot ROM would crash on it.
    efuse: { RD_REPEAT_DATA3: 1 << 31, RD_MAC_SPI_SYS_0: 0x00530001, RD_MAC_SPI_SYS_1: 0x0200, RD_MAC_SPI_SYS_3: 2 << 18, RD_MAC_SPI_SYS_5: 0x3c000000, RD_SYS_PART1_DATA4: 1, RD_SYS_PART1_DATA6: 0xdd00bc00, RD_SYS_PART1_DATA7: 0x141450f8 },
    pins: {
      signals: {
        own: 256, U0TXD: 12, U0RXD: 12, U1TXD: 15, U1RXD: 15, U2TXD: 18, U2RXD: 18, I2C0_SCL: 89, I2C0_SDA: 90, I2C1_SCL: 91, I2C1_SDA: 92,
        I2S0_MCLK: 23, I2S0O_BCK: 22, I2S0O_WS: 24, I2S0O_SD: 25, I2S0I_SD: 25, I2S0I_BCK: 26, I2S0I_WS: 27,
        I2S1_MCLK: 21, I2S1O_BCK: 28, I2S1O_WS: 29, I2S1O_SD: 30, I2S1I_SD: 30, I2S1I_BCK: 31, I2S1I_WS: 32,
        LEDC0: 73, LEDC1: 74, LEDC2: 75, LEDC3: 76, LEDC4: 77, LEDC5: 78, LEDC6: 79, LEDC7: 80, RMT0: 81, RMT1: 82, RMT2: 83, RMT3: 84,
        MCPWM0_0A: 160, MCPWM0_0B: 161, MCPWM0_1A: 162, MCPWM0_1B: 163, MCPWM0_2A: 164, MCPWM0_2B: 165, MCPWM1_0A: 166, MCPWM1_0B: 167, MCPWM1_1A: 168, MCPWM1_1B: 169, MCPWM1_2A: 170, MCPWM1_2B: 171,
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
