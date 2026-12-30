// What newer ESP32 chips have in common, for programs without an SDK: a steady beat, pins, a display on SPI with DMA, NeoPixels, both serial ports.
// The file of the chip includes this one. Copyright (c) 2026 Keven Crick, MIT
#pragma once

#ifndef UART0
#define UART0 0x60000000
#define GPIO 0x60004000
#define IO_MUX 0x60009000
#define RMT 0x60016000
#define SYSTIMER 0x60023000
#define SPI2 0x60024000
#endif

// ---- A steady beat ---------------------------------------------------------------------------

static volatile uint32_t beats;
static void on_beat(void) {
  REG(SYSTIMER + 0x6c) = 1;
  beats++;
}

// Calls on_beat this often. The timer counts with 16 MHz.
static void beat(uint32_t ticks) {
  REG(SYSTIMER + 0x34) = ticks;
  REG(SYSTIMER + 0x50) = 1;
  REG(SYSTIMER + 0x34) = 1 << 30 | ticks; // again and again
  REG(SYSTIMER) |= 1 << 24;
  REG(SYSTIMER + 0x64) = 1;
  listen(BEAT_SOURCE, BEAT);
}

// ---- Pins ------------------------------------------------------------------------------------

static void output(int pin, int signal) {
  REG(IO_MUX + 4 + 4 * pin) = 1 << 12 | 2 << 10;
  REG(GPIO + 0x554 + 4 * pin) = signal;
  REG(GPIO + 0x24 + 12 * BANK(pin)) = 1 << (pin & 31);
}
static void put(int pin, int level) { REG(GPIO + (level ? 0x08 : 0x0c) + 12 * BANK(pin)) = 1 << (pin & 31); }
static void button(int pin) { REG(IO_MUX + 4 + 4 * pin) = 1 << 12 | 1 << 9 | 1 << 8; } // with a pull-up
static int pressed(int pin) { return !(REG(GPIO + 0x3c + 4 * BANK(pin)) >> (pin & 31) & 1); }

// ---- Display: ST7789 on SPI2, 40 MHz ---------------------------------------------------------

typedef struct Piece { uint32_t head; const void *data; struct Piece *next; } Piece; // what the DMA unit reads
enum { PIECE = 4080, TURN = 7 * PIECE }; // bytes. The SPI unit can send 32 KB in one go
static volatile const uint8_t *to_send;
static volatile uint32_t left;
static int dc_pin;

static void spi_go(uint32_t bytes) {
  REG(SPI2 + 0x1c) = bytes * 8 - 1;
  REG(SPI2) = 1 << 23;
  while (REG(SPI2) & 1 << 23) {}
  REG(SPI2) = 1 << 24;
}

static void send_turn(void) {
  static Piece pieces[7];
  uint32_t size = left < TURN ? left : TURN, at = 0;
  for (int i = 0; at < size; i++) {
    uint32_t part = size - at < PIECE ? size - at : PIECE, last = at + part == size;
    pieces[i] = (Piece){1u << 31 | last << 30 | part << 12 | part, (const uint8_t *)to_send + at, last ? 0 : &pieces[i + 1]};
    at += part;
  }
  to_send += size;
  left -= size;
  REG(DMA_CONF) = 1; // start over
  REG(DMA_CONF) = 0;
  REG(DMA_LINK) = ((uint32_t)pieces & 0xfffff) | 1 << 21;
  REG(SPI2 + 0x30) = 1 << 28 | 1u << 31;
  REG(SPI2 + 0x30) = 1 << 28;
  spi_go(size);
}

static void on_sent(void) {
  REG(SPI2 + 0x38) = 1 << 12;
  if (left) send_turn();
  else REG(SPI2 + 0x34) = 0;
}

static void tell(int is_data, const uint8_t *bytes, int count) {
  put(dc_pin, is_data);
  REG(SPI2 + 0x30) = 0;
  for (int i = 0; i < count; i += 4) REG(SPI2 + 0x98 + i) = bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | (uint32_t)bytes[i + 3] << 24;
  spi_go(count);
  while (REG(SPI2) & 1 << 24) {}
}
static void command(int op, int count, uint8_t a, uint8_t b, uint8_t c, uint8_t d) {
  tell(0, (uint8_t[4]){op}, 1);
  if (count) tell(1, (uint8_t[4]){a, b, c, d}, count);
}

// Whole rows, two bytes for each pixel, the high one first. It returns at once, and `left` is 0 when all of them are on their way.
static void show(int y, int rows, const uint16_t *pixels) {
  SLEEP_WHILE(left || REG(SPI2 + 0x34));
  while (REG(SPI2) & 1 << 24) {}
  command(0x2a, 4, 0, 0, 0, 239);
  command(0x2b, 4, 0, y, 0, y + rows - 1);
  command(0x2c, 0, 0, 0, 0, 0);
  put(dc_pin, 1);
  to_send = (const uint8_t *)pixels;
  left = rows * 240 * 2;
  REG(SPI2 + 0x38) = 1 << 12;
  REG(SPI2 + 0x34) = 1 << 12; // interrupt at the end of each turn
  send_turn();
}

static void display(int sck, int mosi, int cs, int dc) {
  dc_pin = dc;
#ifdef PCR
  spi_dma_clocks();
#else
  REG(CLOCKS) |= 1 << 6; // clocks on, resets off: SPI2 and DMA
  REG(CLOCKS + 8) &= ~(1 << 6);
  REG(CLOCKS + 4) |= 1 << 6;
  REG(CLOCKS + 12) &= ~(1 << 6);
#endif
  REG(SPI2 + 0xe8) = 7;                    // from the 80 MHz clock
  REG(SPI2 + 0x0c) = 1 << 12 | 1;          // halved
  REG(SPI2 + 0xe0) = 0;                    // master
  REG(SPI2 + 0x08) = 0;
  REG(SPI2 + 0x10) = 1 << 27;              // only sends
  REG(SPI2 + 0x20) = 0x3f;                 // no chip select of its own
  REG(DMA_MISC) = DMA_CLOCK;
  REG(DMA_FOR) = 0;                        // channel 0 works for SPI2
  output(sck, SPI_CLOCK);
  output(mosi, SPI_DATA);
  output(cs, PLAIN);
  output(dc, PLAIN);
  put(cs, 0);
  command(0x01, 0, 0, 0, 0, 0);            // start over
  ets_delay_us(120000);
  command(0x11, 0, 0, 0, 0, 0);            // wake up
  ets_delay_us(20000);
  command(0x3a, 1, 0x55, 0, 0, 0);         // 16 bits for each pixel
  command(0x36, 1, 0, 0, 0, 0);
  command(0x21, 0, 0, 0, 0, 0);            // this glass shows true colours when it is inverted
  listen(SPI_SOURCE, SENT);
}
static void display_on(void) { command(0x29, 0, 0, 0, 0, 0); }

// ---- NeoPixels: channel 0 of the RMT unit ----------------------------------------------------

static const uint8_t *bits_of; // three bytes for each pixel: green, red, blue
static uint32_t bit_at, bit_count, half;

static void fill_half(void) {
  for (int i = 0; i < 96; i++, bit_at++) {
    uint32_t word = 0; // the end
    if (bit_at < bit_count) word = bits_of[bit_at >> 3] << (bit_at & 7) & 0x80 ? 18u << 16 | 0x8000 | 32 : 34u << 16 | 0x8000 | 16; // in steps of 25 ns
    REG(RMT + RMT_MEMORY + 4 * (half * 96 + i)) = word;
  }
  half ^= 1;
}

static void on_pixels(void) {
  uint32_t why = REG(RMT + RMT_WHY);
  REG(RMT + RMT_FORGET) = why;
  if (why & 1 << 8) fill_half();
}

static void pixels_start(int pin) {
#ifdef PCR
  rmt_clocks();
#else
  REG(CLOCKS) |= 1 << 9;
  REG(CLOCKS + 8) &= ~(1 << 9);
#endif
  REG(RMT + RMT_SETUP) = 1 << 26 | 1 << 24 | 1; // 80 MHz, and the program writes to its memory
  REG(RMT + RMT_LIMIT) = 96;                    // interrupt when half of the memory is free
  REG(RMT + RMT_LISTEN) = 1 << 8 | 1;
  output(pin, RMT_OUT);
  listen(RMT_SOURCE, PIXELS);
}

static void pixels_show(const uint8_t *grb, int count) {
  bits_of = grb;
  bit_count = count * 24;
  bit_at = half = 0;
  fill_half();
  fill_half();
  uint32_t settings = 4 << 16 | 2 << 8 | 1 << 6 | 1 << 4; // four blocks of memory in a ring, 40 MHz, low between two pictures
  REG(RMT + RMT_SEND) = settings | 3 << 1;     // start at the beginning
  REG(RMT + RMT_SEND) = settings | 1 << 24;
  REG(RMT + RMT_SEND) = settings | 1;
}

// ---- Serial ports: UART0 with 115200 baud, and the USB port of the chip. ets_printf prints to both ----------------

static int heard(void) { return REG(UART0 + 0x1c) & 0x3ff ? (int)(REG(UART0) & 0xff) : REG(USB + 4) & 1 << 2 ? (int)(REG(USB) & 0xff) : -1; }

// A line that has come in, or 0.
static const char *hear(void) {
  static char line[24];
  static unsigned length;
  for (int c; (c = heard()) >= 0;) {
    if (c != '\n' && c != '\r') {
      if (length < sizeof line - 1) line[length++] = c;
    } else if (length) {
      line[length] = 0;
      length = 0;
      return line;
    }
  }
  return 0;
}
