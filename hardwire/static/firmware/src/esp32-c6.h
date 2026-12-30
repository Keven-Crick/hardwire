// The ESP32-C6 without an SDK: its addresses, start-up, clock, interrupts and ADC. The rest is in esp32.h. Copyright (c) 2026 Keven Crick, MIT
#pragma once
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define TIMG0 0x60008000
#define SARADC 0x6000e000
#define INTERRUPTS 0x60010000
#define PLIC 0x20001000
#define PCR 0x60096000
#define LP_WDT 0x600b1c00

// For esp32.h.
#define UART0 0x60000000
#define RMT 0x60006000
#define SYSTIMER 0x6000a000
#define USB 0x6000f000
#define SPI2 0x60081000
#define IO_MUX 0x60090000
#define GPIO 0x60091000
#define DMA_CONF 0x600800d0    // of channel 0, for sending
#define DMA_LINK 0x600800e0
#define DMA_FOR 0x60080100
#define DMA_MISC 0x60080064
#define BANK(pin) 0            // 32 pins have a register together
enum { DMA_CLOCK = 1 << 3 };
enum { RMT_SEND = 0x10, RMT_WHY = 0x3c, RMT_LISTEN = 0x40, RMT_FORGET = 0x44, RMT_LIMIT = 0x58, RMT_SETUP = 0x68, RMT_MEMORY = 0x400 };
enum { PLAIN = 128, SPI_CLOCK = 63, SPI_DATA = 65, RMT_OUT = 71 };  // what can be on a pin
enum { SPI_SOURCE = 72, RMT_SOURCE = 49, BEAT_SOURCE = 57 };        // interrupts of the units

int ets_printf(const char *format, ...); // these are in the boot ROM
void ets_delay_us(uint32_t us);
void ets_update_cpu_frequency(uint32_t mhz); // so that it knows how long a microsecond is
int main(void);

// ---- Start-up --------------------------------------------------------------------------------

extern uint32_t bss_start, bss_end;

__attribute__((naked, used)) void start(void) {
  asm(".option push\n .option norelax\n la gp, __global_pointer$\n .option pop\n la sp, stack_top\n la t0, vectors\n csrw mtvec, t0\n j begin");
}

static void full_speed(void) {
  REG(PCR + 0x118) = 0;                                          // CPU_HS_DIV_NUM = 0 (div 1)
  REG(PCR + 0x110) = (REG(PCR + 0x110) & ~(3u << 16)) | 1 << 16; // SPLL (480 MHz) / 3 = 160 MHz
}

__attribute__((noreturn, used)) void begin(void) {
  REG(LP_WDT + 0x18) = 0x50d83aa1; // the boot ROM leaves its watchdogs on
  REG(LP_WDT) = 0;
  REG(LP_WDT + 0x20) = 0x50d83aa1;
  REG(LP_WDT + 0x1c) |= 1u << 18;
  REG(TIMG0 + 0x64) = 0x50d83aa1;
  REG(TIMG0 + 0x48) = 0;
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
  REG(PLIC + 0x10 + 4 * line) = 1; // priority
  REG(PLIC) |= 1u << line;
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

static void spi_dma_clocks(void) {
  REG(PCR + 0xc0) = 1;                   // SPI2 clock on, reset off
  REG(PCR + 0xc4) = 1 << 22 | 1 << 20;   // SPI2 80 MHz
  REG(PCR + 0xbc) = 1;                   // GDMA clock on, reset off
}

static void rmt_clocks(void) {
  REG(PCR + 0x2c) = 1;                   // RMT clock on, reset off
  REG(PCR + 0x30) = 1 << 22 | 1 << 20;   // RMT 80 MHz, div 1
}

#include "esp32.h"

// ---- ADC -------------------------------------------------------------------------------------

static void adc_start(int pin) {
  REG(PCR + 0x80) = 1 | 1 << 2;            // SARADC clock on, reset off
  REG(PCR + 0x84) = 1 << 22 | 1 << 20 | 15 << 12; // 80 MHz / 16 = 5 MHz
  REG(IO_MUX + 4 + 4 * pin) = 1 << 12;     // no digital input, no pull-up
  REG(SARADC + 0x54) = 2 << 21 | 1 << 8 | 15;
  REG(SARADC) = 1 << 30 | 3 << 27 | 1 << 7 | 1 << 6;
}

// Channels 0 to 6 are GPIO0 to 6. 0 to 4095 for 0 to about 3.1 V.
static int adc(int channel) {
  uint32_t what = 1u << 31 | channel << 25 | 3 << 23;
  REG(SARADC + 0x4c) = 1u << 31;
  REG(SARADC + 0x20) = what;
  ets_delay_us(3);
  REG(SARADC + 0x20) = what | 1 << 29;
  while (!(REG(SARADC + 0x44) & 1u << 31)) {}
  return REG(SARADC + 0x2c) & 0xfff;
}
