// The ESP32-C3 without an SDK: its addresses, start-up, clock, interrupts and ADC. The rest is in esp32.h. Copyright (c) 2026 Keven Crick, MIT
#pragma once
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define RTC 0x60008000
#define ANALOG 0x6000e000
#define TIMG0 0x6001f000
#define SARADC 0x60040000
#define SYSTEM 0x600c0000
#define INTERRUPTS 0x600c2000

// For esp32.h.
#define USB 0x60043000
#define CLOCKS (SYSTEM + 0x10) // two registers that switch the units on, and two that reset them
#define DMA_CONF 0x6003f0d0    // of channel 0, for sending
#define DMA_LINK 0x6003f0e0
#define DMA_FOR 0x6003f100
#define DMA_MISC 0x6003f044
#define BANK(pin) 0            // 32 pins have a register together
enum { DMA_CLOCK = 1 << 3 };
enum { RMT_SEND = 0x10, RMT_WHY = 0x3c, RMT_LISTEN = 0x40, RMT_FORGET = 0x44, RMT_LIMIT = 0x58, RMT_SETUP = 0x68, RMT_MEMORY = 0x400 };
enum { PLAIN = 128, SPI_CLOCK = 63, SPI_DATA = 65, RMT_OUT = 51 };  // what can be on a pin
enum { SPI_SOURCE = 19, RMT_SOURCE = 28, BEAT_SOURCE = 37 };        // interrupts of the units

int ets_printf(const char *format, ...); // these are in the boot ROM
void ets_delay_us(uint32_t us);
void ets_update_cpu_frequency(uint32_t mhz); // so that it knows how long a microsecond is
int main(void);

// ---- Start-up --------------------------------------------------------------------------------

extern uint32_t bss_start, bss_end;

__attribute__((naked, used)) void start(void) {
  asm(".option push\n .option norelax\n la gp, __global_pointer$\n .option pop\n la sp, stack_top\n la t0, vectors\n csrw mtvec, t0\n j begin");
}

// The PLL makes 480 MHz from the crystal, and the processor gets a third of it. The settings are those of Espressif's own start-up code.
static void analog(uint32_t part, uint32_t reg, uint32_t value) {
  REG(ANALOG) = 0x05000000 | value << 16 | reg << 8 | part;
  while (REG(ANALOG) & 1 << 25) {}
}

static void full_speed(void) {
  REG(RTC) &= ~(1 << 6 | 1 << 8 | 1 << 10); // power for the PLL and for its bus
  REG(SYSTEM + 0x08) |= 1 << 2;             // 480 MHz
  REG(ANALOG + 0x44) &= ~(1 << 17);
  REG(ANALOG + 0x40) = (REG(ANALOG + 0x40) & ~(1 << 2)) | 1 << 3; // calibrate
  static const uint8_t settings[][2] = {{4, 0x6b}, {2, 0x50}, {3, 8}, {5, 0}, {6, 0x63}, {9, 2}};
  for (unsigned i = 0; i < 6; i++) analog(0x66, settings[i][0], settings[i][1]);
  while (!(REG(ANALOG + 0x40) & 1 << 24)) {}
  ets_delay_us(10);
  REG(ANALOG + 0x40) = (REG(ANALOG + 0x40) & ~(1 << 3)) | 1 << 2;
  REG(SYSTEM + 0x08) = (REG(SYSTEM + 0x08) & ~3) | 1; // 160 MHz
  REG(SYSTEM + 0x58) = (REG(SYSTEM + 0x58) & ~0xfff) | 1 << 10; // from the PLL
}

__attribute__((noreturn, used)) void begin(void) {
  REG(RTC + 0xa8) = 0x50d83aa1; // the boot ROM leaves its watchdogs on
  REG(RTC + 0x90) = 0;
  REG(TIMG0 + 0x64) = 0x50d83aa1;
  REG(TIMG0 + 0x48) = 0;
  REG(RTC + 0xb0) = 0x8f1d312a;
  REG(RTC + 0xac) |= 1u << 31;
  for (uint32_t *to = &bss_start; to < &bss_end;) *to++ = 0;
  full_speed();
  ets_update_cpu_frequency(160);
  main();
  for (;;) asm("wfi");
}

// ---- Interrupts ------------------------------------------------------------------------------

enum { BEAT = 1, SENT = 2, PIXELS = 3 }; // the interrupts of the processor that are used here
static void on_beat(void), on_sent(void), on_pixels(void);

__attribute__((interrupt("machine"), aligned(4), used)) void on_trap(void) {
  uint32_t cause, at;
  asm volatile("csrr %0, mcause\n csrr %1, mepc" : "=r"(cause), "=r"(at));
  if (cause == (1u << 31 | BEAT)) on_beat();
  else if (cause == (1u << 31 | SENT)) on_sent();
  else if (cause == (1u << 31 | PIXELS)) on_pixels();
  else {
    ets_printf("stopped at 0x%x, cause %d\n", at, cause);
    for (;;) {}
  }
}

__attribute__((naked, aligned(256), section(".text.vectors"), used)) void vectors(void) {
  asm(".option push\n .option norvc\n .rept 32\n j on_trap\n .endr\n .option pop");
}

static void listen(int source, int line) {
  REG(INTERRUPTS + 4 * source) = line;
  REG(INTERRUPTS + 0x114 + 4 * line) = 1; // priority
  REG(INTERRUPTS + 0x104) |= 1 << line;
}

// Sleeps while the condition is true. The interrupts are off between the look and the wfi, so one that comes in the gap still wakes it.
#define SLEEP_WHILE(condition)              \
  for (;;) {                                \
    asm volatile("csrci mstatus, 8");       \
    if (!(condition)) break;                \
    asm volatile("wfi\n csrsi mstatus, 8"); \
  }                                         \
  asm volatile("csrsi mstatus, 8")

static void interrupts_on(void) { asm volatile("csrsi mstatus, 8"); }

#include "esp32.h"

// ---- ADC -------------------------------------------------------------------------------------

static void adc_start(int pin) {
  REG(IO_MUX + 4 + 4 * pin) = 1 << 12;     // no digital input, no pull-up
  REG(SARADC + 0x54) = 2 << 21 | 1 << 8 | 15; // 5 MHz
  REG(SARADC) = 1 << 30 | 3 << 27 | 1 << 7 | 1 << 6;
}

// Channels 0 to 4 are GPIO0 to 4. 0 to 4095 for 0 to about 2.7 V.
static int adc(int channel) {
  uint32_t what = 1u << 31 | channel << 25 | 3 << 23;
  REG(SARADC + 0x4c) = 1u << 31;
  REG(SARADC + 0x20) = what;
  ets_delay_us(3);
  REG(SARADC + 0x20) = what | 1 << 29;
  while (!(REG(SARADC + 0x44) & 1u << 31)) {}
  return REG(SARADC + 0x2c) & 0xfff;
}
