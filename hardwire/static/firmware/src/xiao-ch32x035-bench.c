// A voltmeter on the Seeed XIAO CH32X035: an OLED draws what a knob gives, and an LED and the RGB LED of the board follow it.
//
//   OLED SSD1306, I2C 0x3C   SDA D4 (PC19), SCL D5 (PC18)
//   knob                     D1 (PA1), analog
//   LED                      D0 (PA0), PWM of timer 2
//   button to ground         D2 (PA2)
//   buzzer                   D3 (PA3), timer 3
//   on the board             RGB LED PB8, green LED PA4, which is on when its pin is low
//
// Serial on USART1 (D6, D7), 115200 baud: prints "knob:2048,volts:1.65,duty:50,fps:30" ten times a second, and takes the words red, green, blue, off and auto
// for the RGB LED. The button does the same, one after the other, with a beep.
//
// D4 and D5 are the pins of the debugger, too. This program takes them away from it. To flash the board again, use its boot loader.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
#include "ch32x035.h"
#include "font5x7.h"

// ---- What the processor can do ---------------------------------------------------------------

// WCH's eight short instructions for bytes and halfwords, by their numbers, so that they are in here whatever the assembler makes of sb and lbu.
static int short_ones_work(void) {
  uint8_t memory[8] = {0};
  register uint32_t at asm("a0") = (uint32_t)memory, value asm("a1") = 0xfedc8ba9;
  register uint32_t byte asm("a2"), half asm("a3"), byte_on_stack asm("a4"), half_on_stack asm("a5");
  asm volatile(
      "addi sp, sp, -32\n"
      ".2byte 0xb14c\n" // c.sb a1, 5(a0)
      ".2byte 0x3150\n" // c.lbu a2, 5(a0)
      ".2byte 0xa16e\n" // c.sh a1, 6(a0)
      ".2byte 0x2176\n" // c.lhu a3, 6(a0)
      ".2byte 0x81cc\n" // c.sbsp a1, 3(sp)
      ".2byte 0x8198\n" // c.lbusp a4, 3(sp)
      ".2byte 0x81ec\n" // c.shsp a1, 18(sp)
      ".2byte 0x81bc\n" // c.lhusp a5, 18(sp)
      "addi sp, sp, 32"
      : "=&r"(byte), "=&r"(half), "=&r"(byte_on_stack), "=&r"(half_on_stack)
      : "r"(at), "r"(value)
      : "memory");
  const int is_stored = memory[4] == 0 && memory[5] == 0xa9 && memory[6] == 0xa9 && memory[7] == 0x8b;
  return is_stored && byte == 0xa9 && half == 0x8ba9 && byte_on_stack == 0xa9 && half_on_stack == 0x8ba9;
}

static volatile uint32_t software;
static HANDLER void on_software(void) { software++; }

// ---- Button and serial input -----------------------------------------------------------------

static volatile uint32_t presses;
static HANDLER void on_pin(void) {
  static uint32_t last;
  REG(EXTI + 0x14) = 1 << 2;
  if (ms - last > 120) presses++; // contacts bounce
  last = ms;
}

static char line[16];
static volatile uint32_t length, is_whole;
static HANDLER void on_serial(void) {
  const char c = REG(USART1 + 4);
  if (is_whole) return;
  if (c == '\n' || c == '\r') line[length] = 0, is_whole = length > 0, length = 0;
  else if (length < sizeof line - 1) line[length++] = c;
}

static int is(const char *a, const char *b) {
  while (*a && *a == *b) a++, b++;
  return *a == *b;
}

// ---- OLED ------------------------------------------------------------------------------------

enum { SB = 1, ADDR = 2, BTF = 4, TXE = 0x80, FAILED = 0x400 };
static uint8_t frame[1024];
static volatile uint32_t is_sending;
static int has_screen;

// Waits for a flag of the I2C unit. 0: nobody has answered.
static int reaches(uint32_t flag) {
  const uint32_t from = ms;
  while (!(REG(I2C1 + 0x14) & flag))
    if (REG(I2C1 + 0x14) & FAILED || ms - from > 3) return 0;
  return 1;
}

static void i2c_stop(void) {
  REG(I2C1) |= 1 << 9;
  REG(I2C1 + 0x14) = ~FAILED & 0xffff;
}

// The first two bytes: to whom, and whether commands (0) or pixels (0x40) follow.
static int i2c_begin(uint8_t what) {
  const uint32_t from = ms;
  while (REG(I2C1 + 0x18) & 2 && ms - from < 3) {}
  REG(I2C1) |= 1 << 8;
  if (!reaches(SB)) return i2c_stop(), 0;
  REG(I2C1 + 0x10) = 0x3c << 1;
  if (!reaches(ADDR)) return i2c_stop(), 0;
  (void)REG(I2C1 + 0x18); // this lets the data begin
  REG(I2C1 + 0x10) = what;
  return reaches(TXE);
}

static int start_screen(void) {
  static const uint8_t setup[] = {0xae, 0xd5, 0x80, 0xa8, 63, 0xd3, 0, 0x40, 0x8d, 0x14, 0x20, 0, 0xa1, 0xc8, 0xda, 0x12, 0x81, 0xcf, 0xd9, 0xf1, 0xdb, 0x40, 0xa4, 0xa6, 0x21, 0, 127, 0x22, 0, 7, 0xaf};
  pin(PC, 18, UNIT), pin(PC, 19, UNIT);
  REG(I2C1 + 4) = 48;                 // MHz
  REG(I2C1 + 0x1c) = 1 << 15 | 40;    // 400 kHz
  REG(I2C1) = 1;
  if (!i2c_begin(0)) return 0;
  for (unsigned i = 0; i < sizeof setup; i++) {
    REG(I2C1 + 0x10) = setup[i];
    if (!reaches(TXE)) return i2c_stop(), 0;
  }
  reaches(BTF);
  i2c_stop();
  REG(DMA1 + 0x74) = I2C1 + 0x10; // channel 6: from memory to there
  listen(DMA_6, 0x80);
  return 1;
}

// The picture goes out by itself. At its end the last two bytes are still on their way.
static void send_frame(void) {
  if (!i2c_begin(0x40)) return;
  is_sending = 1;
  REG(DMA1 + 0x6c) = 0;
  REG(DMA1 + 0x70) = sizeof frame;
  REG(DMA1 + 0x78) = (uint32_t)frame;
  REG(DMA1 + 0x6c) = 1 << 7 | 1 << 4 | 1 << 1 | 1;
  REG(I2C1 + 4) = 1 << 11 | 48;
}

static HANDLER void on_frame_sent(void) {
  REG(DMA1 + 4) = 0xf << 20;
  REG(I2C1 + 4) = 48;
  while (!(REG(I2C1 + 0x14) & (BTF | FAILED))) {}
  i2c_stop();
  is_sending = 0;
}

static void write(int x, int row, const char *text) {
  for (; *text && x < 123; text++, x += 6)
    for (int i = 0; i < 5; i++) frame[row * 128 + x + i] = font[*text - ' '][i];
}

static void draw(int volts, int duty) {
  static uint8_t past[128]; // heights, the latest one last
  for (int i = 0; i < 1024; i++) frame[i] = 0;
  char text[16], *end = decimal(text, volts, 2);
  *end++ = ' ', *end++ = 'V', *end = 0;
  write(0, 0, "XIAO CH32X035");
  write(92, 0, text);
  for (int x = 0; x < 128; x++) frame[128 + x] = x * 100 < duty * 128 ? 0x7e : x == 127 ? 0x7e : 0x42; // a bar
  for (int x = 0; x < 127; x++) past[x] = past[x + 1];
  past[127] = duty * 45 / 100;
  for (int x = 0; x < 128; x++) {
    const int y = 62 - past[x];
    for (int down = y; down < 64; down += down < y + 2 ? 1 : 4) frame[down / 8 * 128 + x] |= 1 << (down & 7);
  }
}

// ---- RGB LED ---------------------------------------------------------------------------------

// With each step of timer 1, a sixth of a microsecond, DMA writes a word to the port of the LED: a bit there goes high, low, or stays. A bit of a colour is eight
// steps: high for two of them is a 0, and for five a 1. The first two words do nothing: a request may be left from the last time.
static uint32_t steps[2 + 24 * 8];

static void start_pixel(void) {
  CLEAR(PB, 8);
  pin(PB, 8, OUTPUT);
  REG(TIM1 + 0x2c) = 7;
  REG(TIM1 + 0xc) = 1 << 8;
  REG(DMA1 + 0x60) = PB + 0x10;
  REG(DMA1 + 0x64) = (uint32_t)steps;
  listen(DMA_5, 0);
}

static void color(uint32_t red, uint32_t green, uint32_t blue) {
  const uint32_t bits = green << 16 | red << 8 | blue;
  for (int i = 0; i < 24; i++) {
    uint32_t *step = &steps[2 + i * 8];
    for (int n = 0; n < 8; n++) step[n] = 0;
    step[0] = 1 << 8;
    step[bits >> (23 - i) & 1 ? 5 : 2] = 1 << 24;
  }
  REG(DMA1 + 0x58) = 0;
  REG(DMA1 + 0x5c) = sizeof steps / 4;
  REG(DMA1 + 0x58) = 3 << 12 | 2 << 10 | 2 << 8 | 1 << 7 | 1 << 4 | 1 << 1 | 1;
  REG(TIM1 + 0x24) = 0;
  REG(TIM1) = 1;
}

static HANDLER void on_pixel_sent(void) {
  REG(TIM1) = 0;
  REG(DMA1 + 4) = 0xf << 16;
}

// ---- Knob, LED and buzzer --------------------------------------------------------------------

static void start_analog(void) {
  pin(PA, 1, ANALOG);
  REG(ADC1 + 0x50) = 0x35;     // an eighth of a microsecond for a step
  REG(ADC1 + 0x10) = 7 << 3;   // 11 steps to take the voltage
  REG(ADC1 + 0x34) = 1;        // channel 1
  REG(ADC1 + 8) = 1;
  REG(ADC1 + 8) = 1 << 20 | 7 << 17 | 1; // it begins when the program says so
}

static uint32_t knob(void) {
  uint32_t sum = 0;
  for (int i = 0; i < 4; i++) {
    REG(ADC1 + 8) |= 1 << 22;
    while (!(REG(ADC1) & 2)) {}
    sum += REG(ADC1 + 0x4c);
  }
  return (sum + 2) / 4;
}

static void start_light(void) {
  pin(PA, 0, UNIT);
  REG(TIM2 + 0x28) = HZ / 1000000 - 1;
  REG(TIM2 + 0x2c) = 999;               // 1 kHz
  REG(TIM2 + 0x18) = 6 << 4 | 1 << 3;   // high until the count gets to the value
  REG(TIM2 + 0x20) = 1;
  REG(TIM2 + 0x44) = 1 << 15;           // this timer has a main switch for its outputs
  REG(TIM2 + 0x14) = 1;
  REG(TIM2) = 1 << 7 | 1;
}

static void tone(uint32_t hz) {
  REG(TIM3 + 0x20) = 0;
  if (!hz) return;
  REG(TIM3 + 0x28) = HZ / 1000000 - 1;
  REG(TIM3 + 0x2c) = 1000000 / hz - 1;
  REG(TIM3 + 0x34) = 500000 / hz;
  REG(TIM3 + 0x18) = 6 << 4;
  REG(TIM3 + 0x20) = 1;
  REG(TIM3 + 0x14) = 1;
  REG(TIM3) = 1;
}

// ---- All together ----------------------------------------------------------------------------

__attribute__((used, section(".vectors"))) void (*const vectors[64])(void) = {
    [2] = on_crash, [CRASH] = on_crash, [5] = on_crash, [8] = on_crash, [9] = on_crash, [TICK] = on_tick, [SOFTWARE] = on_software,
    [PIN_0_TO_7] = on_pin, [DMA_5] = on_pixel_sent, [DMA_6] = on_frame_sent, [SERIAL] = on_serial,
};

int main(void) {
  REG(RCC + 0x14) |= 1;                                                              // clocks for DMA,
  REG(RCC + 0x18) = 1 << 14 | 1 << 11 | 1 << 9 | 7 << 2 | 1;                         // USART1, timer 1, ADC, ports, AFIO,
  REG(RCC + 0x1c) = 1 << 21 | 3;                                                     // I2C, timers 2 and 3
  REG(AFIO + 4) = 4 << 24 | 3 << 21 | 5 << 2;                                        // D4 and D5 for I2C instead of the debugger, timer 3 on D3
  start_clock();
  start_serial();
  listen(SERIAL, 0x80);
  listen(SOFTWARE, 0xe0);

  print("\r\nXIAO CH32X035, 48 MHz. Words: red green blue off auto\r\nshort instructions: ");
  print(short_ones_work() ? "ok" : "WRONG");
  REG(PFIC + 0x200) = 1 << SOFTWARE;
  asm volatile("fence.i");
  print(software == 1 ? ", software interrupt: ok" : ", software interrupt: WRONG");

  SET(PA, 2);
  pin(PA, 2, PULLED);
  REG(EXTI + 0xc) = 1 << 2; // when it falls
  REG(EXTI) = 1 << 2;
  listen(PIN_0_TO_7, 0x80);
  SET(PA, 4);
  pin(PA, 4, OUTPUT);
  pin(PA, 3, UNIT);
  start_analog();
  start_light();
  start_pixel();
  has_screen = start_screen();
  print(has_screen ? ", OLED: ok\r\n" : ", OLED: no answer\r\n");

  static const char *const words[] = {"auto", "red", "green", "blue", "off"};
  uint32_t mode = 0, heard = 0, quiet_at = 0, frames = 0, fps = 0;
  for (uint32_t now = ms, next = now, second = now, said = now;; next += 33, sleep_until(next)) {
    now = ms;
    const uint32_t raw = knob(), volts = (raw * 330 + 2047) / 4095, duty = (raw * 100 + 2047) / 4095;
    REG(TIM2 + 0x34) = (raw * 1000 + 2047) / 4095;
    if (is_whole) {
      for (uint32_t i = 0; i < 5; i++) if (is(line, words[i])) mode = i;
      print("RGB LED: "), print(words[mode]), print("\r\n");
      is_whole = 0;
    }
    if (presses != heard) {
      heard = presses, mode = (mode + 1) % 5, quiet_at = now + 90;
      tone(880);
      print("RGB LED: "), print(words[mode]), print("\r\n");
    }
    if (quiet_at && (int32_t)(now - quiet_at) >= 0) tone(0), quiet_at = 0;

    // All of its brightness would hurt the eyes. auto: from blue over green to red.
    const uint32_t hue = raw * 80 / 4095;
    if (mode == 0) color(hue > 40 ? hue - 40 : 0, hue > 40 ? 80 - hue : hue, hue > 40 ? 0 : 40 - hue);
    else color(mode == 1 ? 40 : 0, mode == 2 ? 40 : 0, mode == 3 ? 40 : 0);

    if (now % 1000 < 50) CLEAR(PA, 4);
    else SET(PA, 4);
    if (has_screen && !is_sending) draw(volts, duty), send_frame(), frames++;
    if (now - second >= 1000) fps = frames, frames = 0, second += 1000;
    if (now - said >= 100) {
      said += 100;
      print_number("knob:", raw, 0), print_number(",volts:", volts, 2), print_number(",duty:", duty, 0), print_number(",fps:", fps, 0), print("\r\n");
    }
  }
}
