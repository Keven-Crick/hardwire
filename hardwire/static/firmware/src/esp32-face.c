// A face that looks at you, 60 pictures a second. ESP32-C3, C6 or S3, without an SDK and without a library, see esp32-c3.h, esp32-c6.h, esp32-s3.h and esp32.h.
//
//                                    C3 DevKit      C6 DevKit      S3 DevKit      Seeed XIAO, with -DXIAO
//   TFT      ST7789 240x240   SCK    GPIO4          GPIO21         GPIO12         D8      RST with the reset of the board
//            on SPI2          MOSI   GPIO6          GPIO19         GPIO11         D10
//                             CS     GPIO7          GPIO18         GPIO10         D3
//                             DC     GPIO5          GPIO7          GPIO14         D6
//   Ring     16 x WS2812, RMT        GPIO10         GPIO10         GPIO21         D7
//   Buttons  A, B (to GND)           GPIO1, GPIO3   GPIO2, GPIO3   GPIO5, GPIO6   D2, D4
//   Knob     potentiometer           GPIO0          GPIO0          GPIO1          D1
//
// With -DPARROT, for the S3 DevKit, it also has ears and a voice, and repeats what you say:
//   INMP441 and MAX98357A    SCK, BCLK GPIO15    WS, LRC GPIO16    DIN of the amplifier GPIO17    SD of the microphone GPIO18, its L/R to GND
//
// The knob says where it looks. Button A pets it, button B changes its mood. Serial, over USB too: prints "fps:60,knob:2048" once a second, and takes the
// name of a mood.
//
// Copyright (c) 2026 Keven Crick, MIT
#ifdef __XTENSA__
#include "esp32-s3.h"
#ifdef XIAO
enum { SCK = 7, MOSI = 9, CS = 4, DC = 43, RING = 44, KEY_A = 3, KEY_B = 5, KNOB = 2 };
#else
enum { SCK = 12, MOSI = 11, CS = 10, DC = 14, RING = 21, KEY_A = 5, KEY_B = 6, KNOB = 1 };
#endif
#elif defined(C6)
#include "esp32-c6.h"
#ifdef XIAO
enum { SCK = 19, MOSI = 18, CS = 21, DC = 16, RING = 17, KEY_A = 2, KEY_B = 22, KNOB = 1 };
#else
enum { SCK = 21, MOSI = 19, CS = 18, DC = 7, RING = 10, KEY_A = 2, KEY_B = 3, KNOB = 0 };
#endif
#else
#include "esp32-c3.h"
#ifdef XIAO
enum { SCK = 8, MOSI = 10, CS = 5, DC = 21, RING = 20, KEY_A = 4, KEY_B = 6, KNOB = 3 };
#else
enum { SCK = 4, MOSI = 6, CS = 7, DC = 5, RING = 10, KEY_A = 1, KEY_B = 3, KNOB = 0 };
#endif
#endif
#ifdef PARROT
#include "esp32-sound.h"
#define VOICE (parrot.state == SPEAKS ? parrot.level : 0)
#else
#define VOICE 0
#endif
enum { W = 240, TOP = 40, ROWS = 160, GLOW = 14, FAR = 0x4000, LIGHTS = 16 }; // the rows of the display that change

typedef struct { uint8_t r, g, b; } Color;
typedef struct {
  const char *name;
  Color color;
  int16_t w, h, r;            // an eye: half its width, half its height, how round it is
  int16_t lid, tilt, cheek;   // how far the upper lid is down, how it leans, how far the cheek is up
  int16_t mouth, curve, open; // half the width, a smile or the opposite, how far it is open
} Mood;

static const Mood moods[] = {
    {"calm", {60, 215, 255}, 30, 38, 24, 0, 0, 0, 20, 6, 0},
    {"happy", {255, 205, 60}, 33, 36, 27, 0, 0, 24, 29, 13, 5},
    {"grumpy", {255, 82, 52}, 32, 30, 18, 14, 26, 0, 21, -8, 0},
    {"surprised", {196, 130, 255}, 34, 42, 34, 0, 0, 0, 8, 0, 10},
    {"sleepy", {104, 146, 255}, 32, 34, 22, 36, -5, 0, 12, 3, 0},
};
enum { MOODS = sizeof moods / sizeof *moods };
static const Color night = {5, 8, 18}, pink = {255, 70, 120};

static int absolute(int v) { return v < 0 ? -v : v; }
static int max(int a, int b) { return a > b ? a : b; }
static int min(int a, int b) { return a < b ? a : b; }
static uint32_t random(void) {
  static uint32_t x = 2463534242;
  x ^= x << 13, x ^= x >> 17;
  return x ^= x << 5;
}

// ---- Drawing ---------------------------------------------------------------------------------

// Lengths are in sixteenths of a pixel. For each pixel of a row, `near` has the distance to the edge of the closest shape, negative inside.
// The colour depends on nothing else, which gives smooth edges and a glow for free.
static uint16_t frames[2][W * ROWS];
static int16_t near[W];
static uint16_t root[4096]; // of its index times 512

static void make_roots(void) {
  uint32_t r = 0;
  for (uint32_t i = 0; i < 4096; i++) {
    while ((r + 1) * (r + 1) <= i << 9) r++;
    root[i] = r;
  }
}
static int distance(int x, int y) { return root[min((uint32_t)(x * x + y * y) >> 9, 4095)]; }

static uint16_t pack(int r, int g, int b) { // for the display: 5, 6 and 5 bits, the high byte first
  uint32_t v = (r & 0xf8) << 8 | (g & 0xfc) << 3 | b >> 3;
  return v >> 8 | v << 8;
}
static Color mix(Color a, Color b, int share) { // share of b, 0 to 256
  return (Color){a.r + ((b.r - a.r) * share >> 8), a.g + ((b.g - a.g) * share >> 8), a.b + ((b.b - a.b) * share >> 8)};
}

typedef struct { int x, y, w, h, r, lid, tilt, cheek; } Eye;

static void eye_row(const Eye *e, int row) {
  int y = row * 16 + 8 - e->y, dy = absolute(y) - (e->h - e->r), reach = e->w + GLOW * 16;
  if (dy - e->r > GLOW * 16) return;
  int from = max(0, (e->x - reach) >> 4), to = min(W - 1, (e->x + reach) >> 4);
  int cheek = e->cheek ? y - (e->h + 1000 - e->cheek) : 0; // the cheek is a large ball below
  for (int px = from; px <= to; px++) {
    int x = px * 16 + 8 - e->x, dx = absolute(x) - (e->w - e->r);
    int d = (dx > 0 && dy > 0 ? distance(dx, dy) : max(dx, dy)) - e->r;
    d = max(d, e->lid - e->h + x * e->tilt / 64 - y);
    if (e->cheek) d = max(d, 1000 - distance(x, cheek));
    if (d < near[px]) near[px] = d;
  }
}

static void mouth_row(int cx, int cy, int half, int curve, int open, int row) {
  int y = row * 16 + 8 - cy, reach = half + GLOW * 16;
  if (absolute(y) > absolute(curve) + open + (GLOW + 4) * 16) return;
  int from = max(0, (cx - reach) >> 4), to = min(W - 1, (cx + reach) >> 4);
  for (int px = from; px <= to; px++) {
    int x = px * 16 + 8 - cx, over = max(0, absolute(x) - half), inside = min(absolute(x), half);
    int bow = 256 - inside * inside / (half * half / 256 + 1); // 256 in the middle, 0 at both ends
    int d = max(0, absolute(y - (curve * bow >> 8)) - (open * root[bow >> 1] >> 8)); // the root makes the ends round
    d = (over ? distance(over, d) : d) - 40;
    if (d < near[px]) near[px] = d;
  }
}

// Rosy cheeks, over what is there already.
static void blush(uint16_t *frame, int cx, int cy, int share) {
  for (int y = -9; y <= 9; y++) {
    for (int x = -20; x <= 20; x++) {
      int at = 256 - x * x * 256 / 420 - y * y * 256 / 90;
      uint16_t *p = &frame[(cy + y) * W + cx + x];
      if (at <= 0 || cx + x < 0 || cx + x >= W) continue;
      uint32_t v = (uint16_t)(*p << 8 | *p >> 8);
      Color c = mix((Color){v >> 8 & 0xf8, v >> 3 & 0xfc, v << 3 & 0xf8}, pink, at * share >> 9);
      *p = pack(c.r, c.g, c.b);
    }
  }
}

// ---- Life ------------------------------------------------------------------------------------

// A number that follows another one like something on a spring, in 256ths.
typedef struct { int x, v; } Spring;
static int follow(Spring *s, int to) {
  s->v += (to * 256 - s->x) / 9;
  s->v -= s->v / 3;
  return s->x += s->v;
}

static struct { Spring w, h, r, lid, tilt, cheek, mouth, curve, open, look, tip, size, red, green, blue, blush; } now;
static int mood, closed; // closed: how far a blink is, 0 to 256

static void picture(uint16_t *frame, int look, int petted, uint32_t t) {
  const Mood *m = &moods[mood];
  int cheek = petted ? 40 : m->cheek, lid = petted ? 0 : m->lid;
  int breath = (int)(t & 127) - 64;
  breath = (4096 - breath * breath) * (t & 128 ? 1 : -1) / 128; // sixteenths of a pixel, up and down
  int size = follow(&now.size, 256);
  int w = follow(&now.w, m->w) >> 4, h = follow(&now.h, m->h) >> 4, r = follow(&now.r, m->r) >> 4;
  int x = follow(&now.look, look) >> 4, y = 58 * 16 + breath + (follow(&now.tip, petted ? 5 : 0) >> 4);
  Color color = {min(255, max(0, follow(&now.red, m->color.r) >> 8)), min(255, max(0, follow(&now.green, m->color.g) >> 8)), min(255, max(0, follow(&now.blue, m->color.b) >> 8))};
  h = max(40, h * (256 - closed) >> 8);
  Eye eyes[2];
  int lids = follow(&now.lid, lid) >> 4, tilt = follow(&now.tilt, petted ? 0 : m->tilt) >> 8, cheeks = max(0, follow(&now.cheek, cheek) >> 4) * (256 - closed) >> 8;
  for (int i = 0; i < 2; i++) {
    int side = i ? 1 : -1, near_you = 256 + side * x / 24; // the eye on the side where it looks is closer to you
    int ew = (w * near_you >> 8) * (size >> 4) >> 12, eh = (h * near_you >> 8) * (size >> 4) >> 12;
    eyes[i] = (Eye){120 * 16 + x + side * (46 * 16 - absolute(x) / 12), y, ew, eh, min(min(r, ew), eh), lids, -side * tilt, cheeks};
  }
  int half = follow(&now.mouth, petted ? 24 : m->mouth) >> 4, curve = follow(&now.curve, petted ? 12 : m->curve) >> 4, open = max(VOICE / 110, follow(&now.open, petted ? 0 : m->open) >> 4);

  Eye round = {120 * 16 + x * 3 / 4, 128 * 16 + breath, half + 40, open + 40, half + 40, -0x4000, 0, 0}; // a mouth that says oh

  // What a distance looks like: the glow is the same for all rows, the eyes are lighter at the top.
  uint16_t shade[8 + GLOW * 4 + 1];
  for (int i = 0; i <= GLOW * 4; i++) {
    int left = GLOW * 4 - i;
    Color c = mix(night, color, left * left * 130 / (GLOW * GLOW * 16));
    shade[8 + i] = pack(c.r, c.g, c.b);
  }
  Color halo = mix(night, color, 130);
  for (int row = 0; row < ROWS; row++) {
    for (int i = 0; i < W; i++) near[i] = FAR;
    eye_row(&eyes[0], row);
    eye_row(&eyes[1], row);
    if (open > half) eye_row(&round, row);
    else mouth_row(round.x, round.y, half, curve, open, row);
    Color body = mix(color, (Color){255, 255, 255}, max(20, 150 - row));
    for (int i = 0; i < 8; i++) {
      Color c = mix(body, halo, i * 32);
      shade[i] = pack(c.r, c.g, c.b);
    }
    uint16_t *to = &frame[row * W];
    for (int i = 0; i < W; i++) to[i] = shade[min(max(near[i] + 32, 0) >> 2, 8 + GLOW * 4)];
  }
  int share = follow(&now.blush, petted ? 256 : 0) >> 8;
  if (share > 4) {
    blush(frame, 120 - 62 + (x >> 4), 106, share);
    blush(frame, 120 + 62 + (x >> 4), 106, share);
  }
}

// A light runs around the ring, in the colour of the mood. While somebody pets it, all of them glow.
static void ring(int petted, uint32_t t) {
  static uint8_t grb[LIGHTS * 3];
  int head = t * 3 % (LIGHTS * 16);
  Color c = petted ? pink : (Color){now.red.x >> 8, now.green.x >> 8, now.blue.x >> 8};
  int wave = absolute((int)(t & 63) - 32);
  for (int i = 0; i < LIGHTS; i++) {
    int behind = (head - i * 16 + LIGHTS * 16) % (LIGHTS * 16);
    int share = petted ? 30 + wave * 2 : max(4, 100 - behind);
    grb[i * 3] = c.g * share >> 8;
    grb[i * 3 + 1] = c.r * share >> 8;
    grb[i * 3 + 2] = c.b * share >> 8;
  }
  pixels_show(grb, LIGHTS);
}

static void feel(int which) {
  mood = which;
  now.size.v += 5000; // a little jump
  ets_printf("mood: %s\n", moods[mood].name);
}

int main(void) {
  make_roots();
  button(KEY_A);
  button(KEY_B);
  adc_start(KNOB);
  pixels_start(RING);
  beat(16000000 / 60);
  interrupts_on();
  display(SCK, MOSI, CS, DC);
  uint16_t dark = pack(night.r, night.g, night.b);
  for (int i = 0; i < W * ROWS; i++) frames[0][i] = dark;
  show(0, 120, frames[0]);
  show(120, 120, frames[0]);
  SLEEP_WHILE(left);
  now.size.x = 90 * 256;
  now.red.x = night.r << 8, now.green.x = night.g << 8, now.blue.x = night.b << 8;
  ets_printf("hello. moods:");
  for (int i = 0; i < MOODS; i++) ets_printf(" %s", moods[i].name);
  ets_printf("\n");
#ifdef PARROT
  sound_start(15, 16, 17, 18); // only now: from here on sound() is called often enough
#endif

  uint32_t blink = 120, glance = 200, frame = 0, shown = 0, second = beats + 60, was = beats;
  int off = 0, was_b = 0, fps = 0;
  for (uint32_t t = 0;; t++) {
    int knob = adc(KNOB), petted = pressed(KEY_A), b = pressed(KEY_B);
    if (b && !was_b) feel((mood + 1) % MOODS);
    was_b = b;
#ifdef PARROT
    sound();
#endif
    const char *line = hear();
    for (int i = 0; line && i < MOODS; i++) {
      const char *a = line, *n = moods[i].name;
      while (*a && *a == *n) a++, n++;
      if (!*a && !*n) feel(i);
    }

    if (t >= blink) { // closes within 4 pictures and opens within 6
      int step = t - blink;
      closed = step < 4 ? 64 * (step + 1) : 256 - 43 * (step - 3);
      if (step >= 9) closed = 0, blink = t + (random() % 8 ? 90 + random() % 200 : 12); // sometimes twice
    }
    if (t >= glance) off = (int)(random() % 9) - 4, glance = t + 40 + random() % 120;
    picture(frames[frame], (min(knob, 4000) - 2000) * 34 / 2000 + off, petted, t);
    SLEEP_WHILE(beats == was); // 60 times a second
    was = beats;
    show(TOP, ROWS, frames[frame]);
    frame ^= 1;
    shown++;
    if (t % 2 == 0) ring(petted, t);
    if ((int32_t)(beats - second) >= 0) {
      fps = shown;
      shown = 0;
      second += 60;
      ets_printf("fps:%d,knob:%d\n", fps, knob);
      if (t < 100) display_on();
    }
    if (t == 2) display_on();
  }
}
