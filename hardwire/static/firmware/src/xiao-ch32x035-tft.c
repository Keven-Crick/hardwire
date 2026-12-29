// A test for the SPI and I2C units of the CH32X035.
//
//   TFT ST7789, 240x240   SCK D8 (PA5), MOSI D10 (PA7), CS D3 (PA3), DC D2 (PA2), RST tied high
//   BME280, I2C 0x76      SDA D4 (PC19), SCL D5 (PC18)
//
// Eight colour bars, sent as 16-bit words by DMA. A white square in the middle, sent byte after byte by the program itself. Serial on D6, 115200 baud, says when a
// picture is done, and how warm it is.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
#include "ch32x035.h"

enum { RXNE = 1, READY = 2, BUSY = 0x80, WIDE = 1 << 11 };

__attribute__((used, section(".vectors"))) void (*const vectors[64])(void) = {[2] = on_crash, [CRASH] = on_crash, [5] = on_crash, [8] = on_crash, [9] = on_crash, [TICK] = on_tick};

// ---- BME280 ----------------------------------------------------------------------------------

enum { SB = 1, ADDR = 2, BTF = 4, HAS_BYTE = 0x40, TXE = 0x80, MASTER = 3 << 16, SENDS = 7 << 16 };

// WCH's library waits for flags of STAR1 and STAR2 in one look, which also clears ADDR. Arduino programs do it like that, so this one does, too.
static int reaches(uint32_t want) {
  for (const uint32_t from = ms; ms - from < 5;) {
    const uint32_t flags = REG(I2C1 + 0x14);
    if (((flags | REG(I2C1 + 0x18) << 16) & want) == want) return 1;
  }
  return 0;
}

static int address(uint8_t byte) {
  REG(I2C1) |= 1 << 8;
  if (!reaches(MASTER | SB)) return 0;
  REG(I2C1 + 0x10) = byte;
  return reaches(byte & 1 ? MASTER | ADDR : SENDS | TXE | ADDR);
}

static int tell(uint8_t byte) {
  REG(I2C1 + 0x10) = byte;
  return reaches(SENDS | TXE | BTF);
}

static int hear(uint8_t from, uint8_t *to, int count) {
  if (!address(0x76 << 1) || !tell(from) || !address(0x76 << 1 | 1)) return 0;
  REG(I2C1) |= 1 << 10;
  for (; count; count--) {
    if (count == 1) REG(I2C1) &= ~(1 << 10); // no answer to the last one, so the sensor lets go
    if (!reaches(HAS_BYTE)) return 0;
    *to++ = REG(I2C1 + 0x10);
  }
  REG(I2C1) |= 1 << 9;
  return 1;
}

// In hundredths of a degree, by the formula of the data sheet. 0 if nobody answers.
static int32_t celsius(void) {
  static uint8_t factors[6], raw[3];
  if (!address(0x76 << 1) || !tell(0xf4) || !tell(0x27)) return 0;
  if (!hear(0x88, factors, 6) || !hear(0xfa, raw, 3)) return 0;
  const int32_t t = raw[0] << 12 | raw[1] << 4 | raw[2] >> 4, t1 = factors[0] | factors[1] << 8, t2 = (int16_t)(factors[2] | factors[3] << 8), t3 = (int16_t)(factors[4] | factors[5] << 8);
  const int32_t fine = (((t >> 3) - (t1 << 1)) * t2 >> 11) + ((((t >> 4) - t1) * ((t >> 4) - t1) >> 12) * t3 >> 14);
  return (fine * 5 + 128) >> 8;
}

// ---- TFT -------------------------------------------------------------------------------------

static void send(uint8_t byte) {
  while (!(REG(SPI1 + 8) & READY)) {}
  REG(SPI1 + 0xc) = byte;
}

static void finish(void) {
  while (!(REG(SPI1 + 8) & READY)) {}
  while (REG(SPI1 + 8) & BUSY) {}
}

static void command(uint8_t op, const uint8_t *data, int count) {
  finish();
  CLEAR(PA, 2);
  CLEAR(PA, 3);
  send(op);
  finish();
  SET(PA, 2);
  while (count--) send(*data++);
  finish();
  SET(PA, 3);
}

// The part of the picture that the next pixels are for.
static void window(int x0, int y0, int x1, int y1) {
  command(0x2a, (uint8_t[]){0, x0, 0, x1}, 4);
  command(0x2b, (uint8_t[]){0, y0, 0, y1}, 4);
}

static void begin_pixels(void) {
  CLEAR(PA, 2);
  CLEAR(PA, 3);
  send(0x2c);
  finish();
  SET(PA, 2);
}

int main(void) {
  static const uint16_t bars[] = {0xffff, 0xffe0, 0x07ff, 0x07e0, 0xf81f, 0xf800, 0x001f, 0x0000};
  static uint16_t row[240];
  REG(RCC + 0x14) |= 1;
  REG(RCC + 0x18) = 1 << 14 | 1 << 12 | 7 << 2 | 1;
  REG(RCC + 0x1c) = 1 << 21;
  REG(AFIO + 4) = 4 << 24 | 5 << 2; // D4 and D5 for I2C instead of the debugger
  start_clock();
  start_serial();
  SET(PA, 3);
  pin(PA, 2, OUTPUT), pin(PA, 3, OUTPUT), pin(PA, 5, UNIT), pin(PA, 7, UNIT);
  REG(SPI1) = 3 << 8 | 1 << 6 | 1 << 2; // master, 24 MHz, CS by hand
  pin(PC, 18, UNIT), pin(PC, 19, UNIT);
  REG(I2C1 + 4) = 48;              // MHz
  REG(I2C1 + 0x1c) = 1 << 15 | 40; // 400 kHz
  REG(I2C1) = 1;

  command(0x11, 0, 0);
  sleep_until(ms + 120);
  command(0x3a, (uint8_t[]){0x55}, 1);
  command(0x36, (uint8_t[]){0}, 1);
  command(0x21, 0, 0);
  command(0x29, 0, 0);

  for (int x = 0; x < 240; x++) row[x] = bars[x / 30];
  REG(DMA1 + 0x38) = SPI1 + 0xc;
  for (uint32_t pictures = 1;; pictures++) {
    const uint32_t from = ms;
    window(0, 0, 239, 239);
    begin_pixels();
    REG(SPI1) &= ~(1 << 6);
    REG(SPI1) |= WIDE;
    REG(SPI1) |= 1 << 6;
    REG(SPI1 + 4) = 1 << 1;
    for (int y = 0; y < 240; y++) {
      REG(DMA1 + 0x30) = 0;
      REG(DMA1 + 4) = 0xf << 8;
      REG(DMA1 + 0x34) = 240;
      REG(DMA1 + 0x3c) = (uint32_t)row;
      REG(DMA1 + 0x30) = 1 << 10 | 1 << 8 | 1 << 7 | 1 << 4 | 1;
      while (!(REG(DMA1) & 2 << 8)) {}
    }
    finish();
    SET(PA, 3);
    REG(SPI1 + 4) = 0;
    REG(SPI1) &= ~(1 << 6 | WIDE);
    REG(SPI1) |= 1 << 6;

    window(100, 100, 139, 139);
    begin_pixels();
    for (int i = 0; i < 40 * 40 * 2; i++) send(0xff);
    finish();
    SET(PA, 3);
    print_number("pictures:", pictures, 0), print_number(",ms:", ms - from, 0), print_number(",celsius:", celsius(), 2), print("\r\n");
    sleep_until(ms + 20);
  }
}
