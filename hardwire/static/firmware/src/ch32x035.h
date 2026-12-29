// The CH32X035 without an SDK: its addresses, start-up, clock, interrupts and pins. Shared by the programs for the XIAO CH32X035. Registers as in the CH32X035
// Reference Manual V2.0. Needs WCH's GCC, because only that knows handlers whose registers the processor saves. Copyright (c) 2026 Keven Crick, MIT
#pragma once
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define REG8(address) (*(volatile uint8_t *)(address))
#define TIM2 0x40000000
#define TIM3 0x40000400
#define I2C1 0x40005400
#define AFIO 0x40010000
#define EXTI 0x40010400
#define PA 0x40010800
#define PB 0x40010c00
#define PC 0x40011000
#define ADC1 0x40012400
#define TIM1 0x40012c00
#define SPI1 0x40013000
#define USART1 0x40013800
#define DMA1 0x40020000
#define RCC 0x40021000
#define FLASH 0x40022000
#define PFIC 0xe000e000
#define TICKS 0xe000f000

#define HZ 48000000
#define HANDLER __attribute__((interrupt("WCH-Interrupt-fast"), used))

int main(void);

// ---- Start-up --------------------------------------------------------------------------------

extern uint32_t data_from, data_start, data_end, bss_start, bss_end;
extern void (*const vectors[64])(void); // each program has its own table

__attribute__((naked, used, section(".start"))) void start(void) {
  asm(".option push\n .option norelax\n la gp, __global_pointer$\n .option pop\n la sp, stack_top\n j begin");
}

__attribute__((noreturn, used)) void begin(void) {
  for (uint32_t *from = &data_from, *to = &data_start; to < &data_end;) *to++ = *from++;
  for (uint32_t *to = &bss_start; to < &bss_end;) *to++ = 0;
  REG(FLASH) = 2;   // the flash needs wait states at this speed
  REG(RCC + 4) = 0; // 48 MHz. After a reset it is a sixth of that
  asm volatile("csrw 0xbc0, %0" ::"r"(0x1f));  // pipeline and branch prediction, as in WCH's start-up
  asm volatile("csrw 0x804, %0" ::"r"(3));     // the processor saves the registers for a handler, and an interrupt can interrupt another one
  asm volatile("csrw mtvec, %0" ::"r"((uint32_t)vectors | 3)); // a table of addresses
  asm volatile("csrw mstatus, %0" ::"r"(0x1888));             // interrupts on
  main();
  for (;;) asm volatile("wfi");
}

// ---- Interrupts and time ---------------------------------------------------------------------

enum { CRASH = 3, TICK = 12, SOFTWARE = 14, PIN_0_TO_7 = 20, DMA_5 = 26, DMA_6 = 27, SERIAL = 32 }; // places in the table

// The top three bits of the priority count. The lower the number, the earlier, and those from 0x80 on can be interrupted by the others.
static void listen(int number, int priority) {
  REG8(PFIC + 0x400 + number) = priority;
  REG(PFIC + 0x100 + 4 * (number >> 5)) = 1u << (number & 31);
}

static volatile uint32_t ms;

static HANDLER void on_tick(void) {
  REG(TICKS + 4) = 0;
  ms++;
}

static HANDLER void on_crash(void) {
  for (;;) {}
}

static void start_clock(void) {
  REG(TICKS + 0x10) = HZ / 1000 - 1;
  REG(TICKS + 0x14) = 0;
  listen(TICK, 0x80);
  REG(TICKS) = 0x2f; // from 0 to there again and again, with an interrupt
}

static void sleep_until(uint32_t when) {
  while ((int32_t)(ms - when) < 0) asm volatile("wfi");
}

// ---- Pins ------------------------------------------------------------------------------------

enum { ANALOG = 0, PULLED = 8, OUTPUT = 3, UNIT = 11 }; // what a pin is for. PULLED: up or down, as its output says. UNIT: a unit drives it

static void pin(uint32_t port, int n, uint32_t use) {
  volatile uint32_t *setup = (volatile uint32_t *)(port + (n < 8 ? 0 : n < 16 ? 4 : 0x1c));
  *setup = (*setup & ~(15u << (n & 7) * 4)) | use << (n & 7) * 4;
}

#define SET(port, n) (REG((port) + 0x10) = 1u << (n))
#define CLEAR(port, n) (REG((port) + 0x14) = 1u << (n))

// ---- Serial port on D6, 115200 baud ----------------------------------------------------------

static void start_serial(void) {
  pin(PB, 10, UNIT);
  SET(PB, 11);
  pin(PB, 11, PULLED);
  REG(USART1 + 8) = (HZ + 57600) / 115200;
  REG(USART1 + 0xc) = 1 << 13 | 1 << 5 | 3 << 2; // on, both ways, with an interrupt for each byte that comes in
}

static void put(char c) {
  while (!(REG(USART1) & 1 << 7)) {}
  REG(USART1 + 4) = c;
}

static void print(const char *text) {
  while (*text) put(*text++);
}

// Writes a number and returns its end. places: digits behind the point.
static char *decimal(char *out, uint32_t value, int places) {
  char digits[11];
  int count = 0;
  do digits[count++] = '0' + value % 10;
  while ((value /= 10) || count <= places);
  while (count) {
    *out++ = digits[--count];
    if (count && count == places) *out++ = '.';
  }
  *out = 0;
  return out;
}

static void print_number(const char *name, uint32_t value, int places) {
  char text[12];
  decimal(text, value, places);
  print(name), print(text);
}
