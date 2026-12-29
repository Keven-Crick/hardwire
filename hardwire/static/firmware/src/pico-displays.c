// A large TFT and four 7-segment digits on the Raspberry Pi Pico (RP2040, 125 MHz). Bare metal: no SDK, no boot ROM calls.
//
//   TFT     ILI9341 240x320, SPI1      SCK GP10, MOSI GP11, CS GP9, DC GP8, RST GP12
//   Digits  4 x 7 segments, common     A-G on GP16-GP22, DP on GP28, digits 1-4 on GP4-GP7
//           cathode, taking turns
//   Strip   8 x WS2812, PIO            GP2
//   Buttons A, B (to GND)              GP14, GP15
//   Knob    potentiometer              GP26
//   Sensor  TMP36 temperature          GP27
//
// Button A switches the digits between a stopwatch and the temperature, button B starts the stopwatch over.
// Serial on UART0 (GP0, GP1), 115200 baud: prints "temp:23.4,knob:2048,fps:20" ten times a second.

#include "pico.h"

enum { PIXELS = 8, FRAME_US = 50000, SEGMENT_A = 16, DP = 28, DIGIT_1 = 4 };

// ---- Digits ------------------------------------------------------------------------------------

static volatile uint8_t shown[4]; // segments A to G in bits 0 to 6, the point in bit 7

// Each digit gets a millisecond in turn. A digit is on while its common pin is low.
void on_tick(void) {
  static int digit;
  REG(TIMER_EVENTS) = 2;
  REG(TIMER + 0x14) = now() + 1000;
  REG(PIN_HIGH) = 15 << DIGIT_1; // all off, so the next pattern can't shine on the old digit
  digit = (digit + 1) & 3;
  uint32_t on = (shown[digit] & 127) << SEGMENT_A | (uint32_t)(shown[digit] >> 7) << DP;
  REG(PIN_LOW) = (127 << SEGMENT_A | 1 << DP) & ~on;
  REG(PIN_HIGH) = on;
  REG(PIN_LOW) = 1 << (DIGIT_1 + digit);
}

static void digits_start(void) {
  for (int i = 0; i < 4; i++) output(DIGIT_1 + i, 1);
  for (int i = 0; i < 7; i++) output(SEGMENT_A + i, 0);
  output(DP, 0);
  REG(TIMER_ENABLE) = 3; // alarm 0 for sleeping, alarm 1 for this
  REG(TIMER + 0x14) = now() + 1000;
}

// Four digits with a point after digit `point`. blank_zero hides a leading zero.
static void digits_show(int value, int point, int blank_zero, int letter) {
  static const uint8_t patterns[] = {0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f};
  int last = letter ? 2 : 3;
  if (letter) shown[3] = letter;
  for (int i = last; i >= 0; i--, value /= 10) shown[i] = (i == 0 && blank_zero && !value ? 0 : patterns[value % 10]) | (i == point ? 128 : 0);
}

// ---- Picture -----------------------------------------------------------------------------------

enum { W = 240, SKY = 176, DESK = 144 };
static uint16_t sky_px[W * SKY], desk_px[W * DESK];
static const Panel sky = {0, 0, W, SKY, sky_px}, desk = {0, SKY, W, DESK, desk_px};
static uint16_t palette[256];

// Night blue, sea green, mint, sand, and back.
static void make_palette(void) {
  static const uint8_t stops[5][3] = {{6, 10, 38}, {10, 96, 118}, {104, 226, 172}, {250, 214, 150}, {6, 10, 38}};
  for (int i = 0; i < 256; i++) {
    const uint8_t *a = stops[i >> 6], *b = stops[(i >> 6) + 1];
    int f = i & 63, c[3];
    for (int k = 0; k < 3; k++) c[k] = a[k] + (b[k] - a[k]) * f / 64;
    palette[i] = RGB(c[0], c[1], c[2]);
  }
}

// Slow waves crossing each other. Computed for every second pixel in both directions, then doubled.
static void draw_sky(int t) {
  static int across[W / 2];
  for (int x = 0; x < W / 2; x++) across[x] = SIN(x * 7 + t * 3) + SIN(x * 4 - t * 2);
  uint16_t *px = sky_px;
  for (int y = 0; y < SKY / 2; y++, px += W * 2) {
    int down = SIN(y * 6 - t * 2) + SIN(y * 9 + t);
    int slant = y * 5 + t * 4;
    uint32_t *to = (uint32_t *)px, *below = (uint32_t *)(px + W);
    for (int x = 0; x < W / 2; x++) {
      uint32_t color = palette[(across[x] + down + SIN(x * 5 + slant)) >> 10 & 255];
      color |= color << 16;
      *to++ = color, *below++ = color;
    }
  }
}

// Large text with a dark edge, readable on any sky.
static void headline(int x, int y, int size, const char *s) {
  for (int k = 0; k < 4; k++) text(&sky, x + (k & 1 ? 2 : -2), y + (k & 2 ? 2 : -2), size, s, RGB(4, 8, 24));
  text(&sky, x, y, size, s, 0xffff);
}

static void bar(int y, const char *name, int share, const char *value, uint16_t color) {
  text(&desk, 12, y, 1, name, GREY);
  text(&desk, 200, y, 1, value, WHITE);
  fill(&desk, 52, y, 136, 7, FAINT);
  fill(&desk, 52, y, 136 * share / 1000, 7, color);
}

// ---- Main --------------------------------------------------------------------------------------

int main(void) {
  start();
  digits_start();
  make_palette();
  print("\r\nHardwire displays demo, RP2040 at 125 MHz\r\n");
  tft_start(320, 0x48, 0);

  static int16_t temps[216];
  char buf[16];
  int mode = 0, frames = 0, fps = 0, samples = 0, held = adc(1) << 3, wave_at = 0;
  uint32_t next = now(), report = next, second = next + 1000000, began = next;

  for (;;) {
    sleep_until(next += FRAME_US);
    uint32_t t = now();
    if (t - next > FRAME_US) next = t; // fell behind: carry on from here
    int knob = adc(0);
    held += adc(1) - (held >> 3);
    int temp = (int)((held >> 3) * 33000 / 4096 - 5000) / 10;
    int a = !(REG(SIO + 4) & 1 << KEY_A), b = !(REG(SIO + 4) & 1 << KEY_B);
    if (tapped(KEY_A)) mode ^= 1;
    if (tapped(KEY_B)) began = t;

    int tenth = (t - began) / 100000;
    if (mode) digits_show(temp < 0 ? 0 : temp, 1, 1, 0x39);               // "23.4C"
    else digits_show(tenth / 600 % 10 * 1000 + tenth % 600, 0, 0, 0);     // minutes, seconds, tenths
    if (!mode) shown[2] |= 128;

    wave_at += 1 + (knob >> 9);
    draw_sky(wave_at);
    tenths(buf, temp);
    headline(26, 56, 8, buf);
    text(&sky, 12, 12, 1, "HARDWIRE", 0xffff);
    text(&sky, W - 12 - 7 * 6, 12, 1, "ILI9341", 0xffff);
    show(&sky);

    for (int i = 0; i < PIXELS; i++) {
      int on = knob >= i * 512 + 64;
      ring_send(on ? 12 + i * 22 : 1, on ? 150 - i * 19 : 1, on ? 20 : 2);
    }
    frames++;

    if ((int32_t)(t - report) >= 0) {
      report = t + 100000;
      if (samples < 216) samples++;
      for (int i = 0; i < 215; i++) temps[i] = temps[i + 1];
      temps[215] = temp;

      fill(&desk, 0, 0, W, DESK, 0);
      decimal(buf, knob * 100 / 4095);
      bar(12, "KNOB", knob * 1000 / 4095, buf, BLUE);
      tenths(buf, temp);
      bar(28, "TEMP", temp < 0 ? 0 : temp > 500 ? 1000 : temp * 2, buf, GREEN);
      text(&desk, 12, 46, 1, "A", a ? 0xffff : GREY), text(&desk, 28, 46, 1, "B", b ? 0xffff : GREY);
      text(&desk, 52, 46, 1, mode ? "digits: temperature" : "digits: stopwatch", GREY);
      for (int i = 216 - samples; i < 216; i++) {
        int tall = temps[i] < 0 ? 0 : temps[i] > 500 ? 70 : temps[i] * 70 / 500; // 0 to 50 degrees
        fill(&desk, 12 + i, 134 - tall, 1, tall, RGB(14, 52, 40));
        fill(&desk, 12 + i, 133 - tall, 1, 2, GREEN);
      }
      show(&desk);

      tenths(buf, temp);
      print("temp:"), print(buf);
      decimal(buf, knob);
      print(",knob:"), print(buf);
      decimal(buf, fps);
      print(",fps:"), print(buf), print("\r\n");
    }
    if ((int32_t)(t - second) >= 0) second += 1000000, fps = frames, frames = 0;
  }
}
