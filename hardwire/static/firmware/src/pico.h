// The Raspberry Pi Pico, and with -DRP2350 the Pico 2, without an SDK: start-up, clocks, pins, UART, SPI display, WS2812 by PIO. Shared by the demos.
#pragma once
#include <stdint.h>

#include "font5x7.h"

#define REG(address) (*(volatile uint32_t *)(address))
#define SET(address) REG((address) + 0x2000) // writes here set bits, and at +0x3000 clear them
#define CLR(address) REG((address) + 0x3000)

// Where the two chips differ. Everything else is the same.
#ifdef RP2350
#define CHIP "RP2350"
#define MHZ 150
#define RESETS 0x40020000
#define CLOCKS 0x40010000
#define XOSC 0x40048000
#define PLL_SYS 0x40050000
#define PLL_USB 0x40058000
#define IO_BANK0 0x40028000
#define PADS 0x40038000
#define UART0 0x40070000
#define SPI1 0x40088000
#define ADC 0x400a0000
#define PWM 0x400a8000
#define TIMER 0x400b0000
#define TICKS 0x40108000
#define PIN_HIGH 0xd0000018 // of SIO
#define PIN_LOW 0xd0000020
#define PIN_OUTPUT 0xd0000038
#define PIN_EVENTS (IO_BANK0 + 0x230)
#define TIMER_EVENTS (TIMER + 0x3c)
#define TIMER_ENABLE (TIMER + 0x40)
#define ADC_CLOCK (CLOCKS + 0x6c)
#define DMA_TO_SPI1 (26 << 17)
#define DMA_BUSY (1 << 26)
// ADC, DMA, IO, pads, PIO0, both PLLs, PWM, SPI1, timer, UART0
#define USED (1 << 0 | 1 << 2 | 1 << 6 | 1 << 9 | 1 << 11 | 1 << 14 | 1 << 15 | 1 << 16 | 1 << 19 | 1 << 23 | 1 << 26)
enum { IRQ_TIMER = 0, IRQ_DMA = 10, IRQ_UART = 33, IRQS = 52 };
#else
#define CHIP "RP2040"
#define MHZ 125
#define RESETS 0x4000c000
#define CLOCKS 0x40008000
#define XOSC 0x40024000
#define PLL_SYS 0x40028000
#define PLL_USB 0x4002c000
#define IO_BANK0 0x40014000
#define PADS 0x4001c000
#define UART0 0x40034000
#define SPI1 0x40040000
#define ADC 0x4004c000
#define PWM 0x40050000
#define TIMER 0x40054000
#define WATCHDOG 0x40058000
#define PIN_HIGH 0xd0000014 // of SIO
#define PIN_LOW 0xd0000018
#define PIN_OUTPUT 0xd0000024
#define PIN_EVENTS (IO_BANK0 + 0xf0)
#define TIMER_EVENTS (TIMER + 0x34)
#define TIMER_ENABLE (TIMER + 0x38)
#define ADC_CLOCK (CLOCKS + 0x60)
#define DMA_TO_SPI1 (18 << 15)
#define DMA_BUSY (1 << 24)
#define USED (1 << 0 | 1 << 2 | 1 << 5 | 1 << 8 | 1 << 10 | 1 << 12 | 1 << 13 | 1 << 14 | 1 << 17 | 1 << 21 | 1 << 22)
enum { IRQ_TIMER = 0, IRQ_DMA = 11, IRQ_UART = 20, IRQS = 32 };
#endif

#define SIO 0xd0000000
#define DMA 0x50000000
#define PIO0 0x50200000
#define NVIC_ENABLE 0xe000e100
#define TEXT_OF(x) #x
#define TEXT(x) TEXT_OF(x)

enum { F_SPI = 1, F_UART = 2, F_PWM = 4, F_SIO = 5, F_PIO0 = 6, F_NONE = 31 };
enum { RING = 2, LED = 3, DC = 8, CS = 9, SCK = 10, MOSI = 11, RST = 12, KEY_A = 14, KEY_B = 15, BOARD_LED = 25 };
static volatile char line[24];
static volatile uint8_t line_len, line_ready;

// ---- Start-up --------------------------------------------------------------------------------

extern uint32_t _data_load, _data_start, _data_end, _bss_start, _bss_end, _stack_top;
int main(void);

void reset(void) {
  uint32_t *from = &_data_load;
  for (uint32_t *to = &_data_start; to < &_data_end;) *to++ = *from++;
  for (uint32_t *to = &_bss_start; to < &_bss_end;) *to++ = 0;
  main();
}

static void stop(void) {
  for (;;) asm("wfi");
}

static void on_timer(void) { REG(TIMER_EVENTS) = 1; }
__attribute__((weak)) void on_tick(void); // timer alarm 1, for demos that need a steady beat
static void on_dma(void) { REG(DMA + 0x40c) = 1; }
static void on_uart(void) {
  while (!(REG(UART0 + 0x18) & 1 << 4)) {
    char c = REG(UART0);
    if (line_ready) continue;
    if (c == '\n' || c == '\r') {
      line[line_len] = 0;
      line_ready = line_len > 0;
      line_len = 0;
    } else if (line_len < sizeof line - 1) {
      line[line_len++] = c;
    }
  }
  REG(UART0 + 0x44) = 0x7ff;
}

__attribute__((section(".vectors"), used)) static const void *const vectors[16 + IRQS] = {
    &_stack_top, reset, stop, stop, [11] = stop, [14] = stop, [15] = stop,
    [16 + IRQ_TIMER] = on_timer, [16 + IRQ_TIMER + 1] = on_tick, [16 + IRQ_DMA] = on_dma, [16 + IRQ_UART] = on_uart};

#ifdef RP2350
// The boot ROM looks for this in the first 4 KB. It says: a program for the Arm processors, on the secure side.
__attribute__((section(".definition"), used)) static const uint32_t image_definition[] = {0xffffded3, 0x10210142, 0x000001ff, 0, 0xab123579};
#endif

static void pll(uint32_t base, uint32_t feedback, uint32_t div1, uint32_t div2) {
  REG(base + 0) = 1;                                // reference divider
  REG(base + 8) = feedback;                         // VCO = 12 MHz x feedback
  CLR(base + 4) = 1 << 0 | 1 << 5;                  // power up the PLL and its VCO
  while (!(REG(base + 0) & 1u << 31)) {}            // wait for lock
  REG(base + 12) = div1 << 16 | div2 << 12;
  CLR(base + 4) = 1 << 3;                           // power up the output dividers
}

static void clocks(void) {
  REG(XOSC + 0x0c) = 47;                            // start-up delay, about 1 ms
  REG(XOSC) = 0xfab << 12 | 0xaa0;
  while (!(REG(XOSC + 0x04) & 1u << 31)) {}
  REG(CLOCKS + 0x30) = 2;                           // clk_ref from the crystal
  REG(CLOCKS + 0x3c) = 0;                           // clk_sys from clk_ref while the PLLs start
  while (!(REG(CLOCKS + 0x44) & 1)) {}
  pll(PLL_SYS, 125, 750 / MHZ, 2);                  // 1500 MHz, divided down to MHZ
  pll(PLL_USB, 100, 5, 5);                          // 48 MHz
  REG(CLOCKS + 0x3c) = 1;                           // clk_sys from PLL_SYS
  while (!(REG(CLOCKS + 0x44) & 2)) {}
  REG(CLOCKS + 0x48) = 1 << 11;                     // clk_peri from clk_sys
  REG(ADC_CLOCK) = 1 << 11;                         // clk_adc from PLL_USB
#ifdef RP2350
  REG(TICKS + 0x1c) = 12;                           // 1 us tick for the timer
  REG(TICKS + 0x18) = 1;
#else
  REG(WATCHDOG + 0x2c) = 1 << 9 | 12;               // 1 us tick for the timer
#endif
}

static uint32_t now(void) { return REG(TIMER + 0x28); }

// Sleep until `done` reads zero under `mask`. Interrupts stay masked between the test and the wfi,
// so one that arrives in the gap still wakes the core.
#define SLEEP_WHILE(condition)      \
  for (;;) {                        \
    asm volatile("cpsid i");        \
    if (!(condition)) break;        \
    asm volatile("wfi\n cpsie i\n nop"); \
  }                                 \
  asm volatile("cpsie i")

static void sleep_until(uint32_t t) {
  REG(TIMER + 0x10) = t;
  SLEEP_WHILE((int32_t)(now() - t) < 0);
}

static void pin(int n, int function, uint32_t pad) {
  REG(PADS + 4 + 4 * n) = pad;
  REG(IO_BANK0 + 4 + 8 * n) = function;
}
#define PAD_OUT 0x56 // input on, 4 mA, Schmitt
#define PAD_PULL_UP 0x5a
#define PAD_ANALOG 0x80

static inline void put(int n, int high) { REG(high ? PIN_HIGH : PIN_LOW) = 1 << n; }
static void output(int n, int high) {
  put(n, high);
  REG(PIN_OUTPUT) = 1 << n;
  pin(n, F_SIO, PAD_OUT);
}

// ---- Serial ----------------------------------------------------------------------------------

static void put_char(char c) {
  while (REG(UART0 + 0x18) & 1 << 5) {}
  REG(UART0) = c;
}
static void print(const char *s) {
  while (*s) put_char(*s++);
}

static char *decimal(char *out, int v) {
  char digits[10];
  int n = 0;
  if (v < 0) *out++ = '-', v = -v;
  do digits[n++] = '0' + v % 10;
  while (v /= 10);
  while (n) *out++ = digits[--n];
  *out = 0;
  return out;
}
static char *tenths(char *out, int v) {
  if (v < 0) *out++ = '-', v = -v;
  out = decimal(out, v / 10);
  *out++ = '.';
  return decimal(out, v % 10);
}

// ---- Maths -----------------------------------------------------------------------------------

static int16_t wave[1024]; // one turn of a sine, 1.0 = 16384

// Build the table by turning a unit vector 1/1024 of a circle at a time.
static void make_wave(void) {
  int64_t s = 0, c = 1 << 30;
  for (int i = 0; i < 1024; i++) {
    wave[i] = (s + (1 << 15)) >> 16;
    int64_t s1 = (s * 1073721611 + c * 6588356) >> 30;
    c = (c * 1073721611 - s * 6588356) >> 30;
    s = s1;
  }
}
#define SIN(a) wave[(a) & 1023]
#define COS(a) wave[((a) + 256) & 1023]

// The RP2040's hardware divider: eight cycles, against about sixty instructions in software. The processor of the RP2350 can divide.
static inline int divide(int a, int b) {
#ifdef RP2350
  return a / b;
#else
  REG(SIO + 0x68) = a;
  REG(SIO + 0x6c) = b;
  asm volatile("b 1f\n1: b 1f\n1: b 1f\n1: b 1f\n1:");
  return REG(SIO + 0x70);
#endif
}

// ---- Display ---------------------------------------------------------------------------------

typedef struct {
  int x, y, w, h;
  uint16_t *px;
} Panel;

#define RGB(r, g, b) ((r) >> 3 << 11 | (g) >> 2 << 5 | (b) >> 3)
enum { WHITE = RGB(231, 233, 234), GREY = RGB(110, 116, 126), FAINT = RGB(34, 36, 40), GREEN = RGB(95, 207, 138), BLUE = RGB(80, 150, 240) };


static void spi_width(int bits) {
  while (REG(SPI1 + 0x0c) & 1 << 4) {}
  REG(SPI1 + 4) = 0;
  REG(SPI1 + 0) = bits - 1;
  REG(SPI1 + 4) = 2;
}
static void tft_command(uint8_t op, const uint8_t *args, int n) {
  spi_width(8);
  put(DC, 0);
  REG(SPI1 + 8) = op;
  while (REG(SPI1 + 0x0c) & 1 << 4) {}
  put(DC, 1);
  while (n--) {
    while (!(REG(SPI1 + 0x0c) & 2)) {}
    REG(SPI1 + 8) = *args++;
  }
  while (REG(SPI1 + 0x0c) & 1 << 4) {}
}
static void window(int x, int y, int w, int h) {
  int x1 = x + w - 1, y1 = y + h - 1;
  tft_command(0x2a, (uint8_t[]){x >> 8, x, x1 >> 8, x1}, 4);
  tft_command(0x2b, (uint8_t[]){y >> 8, y, y1 >> 8, y1}, 4);
  tft_command(0x2c, 0, 0);
  spi_width(16);
}

// DMA feeds the pixels while the core sleeps.
static void show(const Panel *p) {
  window(p->x, p->y, p->w, p->h);
  REG(DMA + 0) = (uint32_t)p->px;
  REG(DMA + 4) = SPI1 + 8;
  REG(DMA + 8) = p->w * p->h;
  REG(DMA + 12) = 1 | 1 << 2 | 1 << 4 | DMA_TO_SPI1; // 16-bit, step the source, paced by SPI1
  SLEEP_WHILE(REG(DMA + 12) & DMA_BUSY);
  while (REG(SPI1 + 0x0c) & 1 << 4) {}
}

// ST7789: 240 rows, 0x00, inverted. ILI9341: 320 rows, 0x48 (mirrored columns, blue first), not inverted.
static void tft_start(int rows, uint8_t madctl, int invert) {
  output(CS, 0);
  output(DC, 1);
  output(RST, 0);
  pin(SCK, F_SPI, PAD_OUT);
  pin(MOSI, F_SPI, PAD_OUT);
  REG(SPI1 + 0x10) = 2; // half the clock: 62.5 or 75 MHz
  REG(SPI1 + 0x24) = 2;
  sleep_until(now() + 1000);
  put(RST, 1);
  sleep_until(now() + 120000);
  tft_command(0x11, 0, 0);
  sleep_until(now() + 5000);
  tft_command(0x3a, (uint8_t[]){0x55}, 1);
  tft_command(0x36, &madctl, 1);
  if (invert) tft_command(0x21, 0, 0);
  window(0, 0, 240, rows);
  for (int i = 0; i < 240 * rows; i++) {
    while (!(REG(SPI1 + 0x0c) & 2)) {}
    REG(SPI1 + 8) = 0;
  }
  tft_command(0x29, 0, 0);
}

static void fill(const Panel *p, int x, int y, int w, int h, uint16_t color) {
  for (int j = y; j < y + h; j++)
    for (int i = x; i < x + w; i++) p->px[j * p->w + i] = color;
}

static int text(const Panel *p, int x, int y, int size, const char *s, uint16_t color) {
  for (; *s; s++) {
    int narrow = *s == '.';
    for (int col = narrow ? 1 : 0; col < (narrow ? 4 : 5); col++)
      for (int row = 0; row < 8; row++)
        if (font[*s - 32][col] >> row & 1) fill(p, x + (col - narrow) * size, y + row * size, size, size, color);
    x += (narrow ? 4 : 6) * size;
  }
  return x;
}

// ---- WS2812 ----------------------------------------------------------------------------------

// Four PIO instructions at 8 MHz make the WS2812 waveform: high 375 ns for a 0, 750 ns for a 1.
// The side-set bit is the pin, so the line rests low while the state machine waits for data.
static void ring_start(void) {
  static const uint16_t program[] = {
      0x6321, // 0: out x, 1    side 0 [3]
      0x1223, // 1: jmp !x, 3   side 1 [2]
      0x1200, // 2: jmp 0       side 1 [2]
      0xa242, // 3: mov y, y    side 0 [2]
  };
  for (int i = 0; i < 4; i++) REG(PIO0 + 0x48 + 4 * i) = program[i];
  REG(PIO0 + 0xc8) = MHZ * 65536 / 8;                // down to 8 MHz
  REG(PIO0 + 0xcc) = 3 << 12;                       // wrap 3 -> 0
  REG(PIO0 + 0xd0) = 24 << 25 | 1 << 17 | 1 << 18;  // pull 24 bits at a time, top bit first
  REG(PIO0 + 0xdc) = 1 << 29 | 1 << 26 | RING << 10 | RING << 5;
  REG(PIO0 + 0xd8) = 0xe081;                        // set pindirs, 1
  pin(RING, F_PIO0, PAD_OUT);
  SET(PIO0) = 1;
}

static void ring_send(int r, int g, int b) {
  while (REG(PIO0 + 4) & 1 << 16) {}
  REG(PIO0 + 0x10) = (uint32_t)g << 24 | r << 16 | b << 8;
}

// ---- Inputs ----------------------------------------------------------------------------------

static int adc(int channel) {
  REG(ADC) = channel << 12 | 1 << 2 | 1;
  while (!(REG(ADC) & 1 << 8)) {}
  return REG(ADC + 4);
}

// A press is a falling edge, latched by the pin itself, ignoring contact bounce for 120 ms.
static int tapped(int n) {
  static uint32_t last[2];
  uint32_t reg = PIN_EVENTS + 4 * (n / 8), edge = 4u << 4 * (n % 8);
  if (!(REG(reg) & edge)) return 0;
  REG(reg) = edge;
  uint32_t t = now();
  if (t - last[n & 1] < 120000) return 0;
  last[n & 1] = t;
  return 1;
}

// Everything that both demos use: clocks, serial port, buttons, analog inputs, LED chain.
static void start(void) {
  CLR(RESETS) = USED;
  while ((REG(RESETS + 8) & USED) != USED) {}
  clocks();
  make_wave();

  pin(0, F_UART, PAD_OUT);
  pin(1, F_UART, PAD_PULL_UP);
  enum { BAUD = (MHZ * 1000000 * 4LL + 57600) / 115200 }; // the divider in 64ths, for 16 samples per bit
  REG(UART0 + 0x24) = BAUD / 64;
  REG(UART0 + 0x28) = BAUD % 64;
  REG(UART0 + 0x2c) = 3 << 5 | 1 << 4;
  REG(UART0 + 0x38) = 1 << 4 | 1 << 6;
  REG(UART0 + 0x30) = 1 << 9 | 1 << 8 | 1;
  REG(TIMER_ENABLE) = 1;
  REG(DMA + 0x404) = 1;
  REG(NVIC_ENABLE) = 3 << IRQ_TIMER | 1 << IRQ_DMA;
  REG(NVIC_ENABLE + 4 * (IRQ_UART / 32)) = 1 << IRQ_UART % 32;

  pin(KEY_A, F_SIO, PAD_PULL_UP);
  pin(KEY_B, F_SIO, PAD_PULL_UP);
  pin(26, F_NONE, PAD_ANALOG);
  pin(27, F_NONE, PAD_ANALOG);
  REG(ADC) = 1;
  ring_start();
  tapped(KEY_A), tapped(KEY_B); // drop edges from power-up
}
