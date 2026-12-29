// The ESP32-S3 without an SDK: its addresses, start-up, clock, interrupts and ADC. Only the first of its two cores runs. The rest is in esp32.h.
// Copyright (c) 2026 Keven Crick, MIT
#pragma once
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define RTC 0x60008000
#define SENS 0x60008800
#define ANALOG 0x6000e000
#define TIMG0 0x6001f000
#define SYSTEM 0x600c0000

// For esp32.h.
#define USB 0x60038000
#define CLOCKS (SYSTEM + 0x18) // two registers that switch the units on, and two that reset them
#define DMA_CONF 0x6003f060    // of channel 0, for sending
#define DMA_LINK 0x6003f080
#define DMA_FOR 0x6003f0a8
#define DMA_MISC 0x6003f3c8
#define BANK(pin) ((pin) >> 5) // 32 pins have a register together
enum { DMA_CLOCK = 1 << 4 };
enum { RMT_SEND = 0x20, RMT_WHY = 0x74, RMT_LISTEN = 0x78, RMT_FORGET = 0x7c, RMT_LIMIT = 0xa0, RMT_SETUP = 0xc0, RMT_MEMORY = 0x800 };
enum { PLAIN = 256, SPI_CLOCK = 101, SPI_DATA = 103, RMT_OUT = 81 }; // what can be on a pin
enum { SPI_SOURCE = 21, RMT_SOURCE = 40, BEAT_SOURCE = 57 };         // interrupts of the units

// In the boot ROM.
int ets_printf(const char *format, ...);
void ets_delay_us(uint32_t us);
void ets_update_cpu_frequency(uint32_t mhz); // so that it knows how long a microsecond is
void ets_isr_attach(int line, void *function, void *more);
void ets_isr_unmask(uint32_t lines);
void intr_matrix_set(int core, uint32_t source, uint32_t line);
void rom_i2c_writeReg(uint8_t part, uint8_t host, uint8_t reg, uint8_t value);
int main(void);

// ---- Start-up --------------------------------------------------------------------------------

extern uint32_t bss_start, bss_end;

// The PLL makes 480 MHz from the crystal, and the processor gets a third of it. The settings are those of Espressif's own start-up code.
static void full_speed(void) {
  REG(RTC) &= ~(1 << 6 | 1 << 8 | 1 << 10); // power for the PLL and for its bus
  REG(SYSTEM + 0x10) |= 1 << 2;             // 480 MHz
  REG(ANALOG + 0x44) &= ~(1 << 17);
  REG(ANALOG + 0x40) = (REG(ANALOG + 0x40) & ~(1 << 2)) | 1 << 3; // calibrate
  static const uint8_t settings[][2] = {{4, 0x6b}, {2, 0x50}, {3, 8}, {5, 0}, {6, 0x73}, {9, 3}};
  for (unsigned i = 0; i < 6; i++) rom_i2c_writeReg(0x66, 1, settings[i][0], settings[i][1]);
  while (!(REG(ANALOG + 0x40) & 1 << 24)) {}
  ets_delay_us(10);
  REG(ANALOG + 0x40) = (REG(ANALOG + 0x40) & ~(1 << 3)) | 1 << 2;
  REG(SYSTEM + 0x10) = (REG(SYSTEM + 0x10) & ~3) | 1; // 160 MHz
  REG(SYSTEM + 0x60) = (REG(SYSTEM + 0x60) & ~0xfff) | 1 << 10; // from the PLL
}

// The stack of the boot ROM is good enough: 8 KB.
__attribute__((noreturn, used)) void start(void) {
  REG(RTC + 0xb0) = 0x50d83aa1; // the boot ROM leaves its watchdogs on
  REG(RTC + 0x98) = 0;
  REG(TIMG0 + 0x64) = 0x50d83aa1;
  REG(TIMG0 + 0x48) = 0;
  REG(RTC + 0xb8) = 0x8f1d312a;
  REG(RTC + 0xb4) |= 1u << 31;
  for (uint32_t *to = &bss_start; to < &bss_end;) *to++ = 0;
  full_speed();
  ets_update_cpu_frequency(160);
  main();
  for (;;) asm("waiti 0");
}

// ---- Interrupts ------------------------------------------------------------------------------

enum { BEAT = 1, SENT = 2, PIXELS = 3 }; // the interrupts of the processor that are used here, all of level 1
static void on_beat(void), on_sent(void), on_pixels(void);

// The boot ROM has the code that they lead to, with a table of what to call.
static void listen(int source, int line) {
  static void (*const handlers[])(void) = {0, on_beat, on_sent, on_pixels};
  intr_matrix_set(0, source, line);
  ets_isr_attach(line, handlers[line], 0);
  ets_isr_unmask(1 << line);
}

#define LEVEL(level) asm volatile("rsil a2, " #level : : : "a2") // interrupts of this level and below have to wait

// Sleeps while the condition is true. The interrupts are off between the look and the waiti, so one that comes in the gap still wakes it.
#define SLEEP_WHILE(condition) \
  for (;;) {                   \
    LEVEL(3);                  \
    if (!(condition)) break;   \
    asm volatile("waiti 0");   \
  }                            \
  LEVEL(0)

static void interrupts_on(void) { LEVEL(0); }

#include "esp32.h"

// ---- ADC -------------------------------------------------------------------------------------

static void adc_start(int pin) {
  REG(IO_MUX + 4 + 4 * pin) = 1 << 12; // no digital input, no pull-up
  REG(SENS + 0x104) |= 1 << 30;        // its clock
  REG(SENS + 0x3c) |= 3 << 29;         // and its power
  REG(SENS + 0x10) = 0;                // it is for the program, not for the digital controller
  REG(SENS + 0x14) = 0xffffffff;       // the widest range on all channels
}

// GPIO1 to 10. 0 to 4095 for 0 to about 3.1 V.
static int adc(int pin) {
  uint32_t what = 1u << 31 | 1 << (18 + pin) | 1 << 18;
  REG(SENS + 0x0c) = what;
  REG(SENS + 0x0c) = what | 1 << 17;
  while (!(REG(SENS + 0x0c) & 1 << 16)) {}
  return REG(SENS + 0x0c) & 0xfff;
}
