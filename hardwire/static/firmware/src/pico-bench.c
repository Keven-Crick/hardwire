// Hardwire bench demo for the Raspberry Pi Pico (RP2040, 125 MHz) and Pico 2 (RP2350, 150 MHz). Bare metal: no SDK, no boot ROM calls.
//
//   TFT     ST7789 240x240, SPI1       SCK GP10, MOSI GP11, CS GP9, DC GP8, RST GP12
//   Ring    16 x WS2812, PIO           GP2
//   Buttons A, B (to GND)              GP14, GP15
//   Knob    potentiometer              GP26
//   Sensor  TMP36 temperature          GP27
//   LED     PWM                        GP3, plus the on-board LED on GP25
//
// Serial on UART0 (GP0, GP1), 115200 baud: prints "temp:23.4,knob:2048,fps:30" ten times a second.
// Send help, mode, shape, or say <text>.

#include "pico.h"

#ifdef RP2350
enum { PIXELS = 16, FRAME_US = 16667, RINGS = 120, SIDES = 16 }; // twice the pictures, four times the faces
#else
enum { PIXELS = 16, FRAME_US = 33333, RINGS = 60, SIDES = 8 };
#endif

// ---- Maths -----------------------------------------------------------------------------------

static uint32_t root(uint32_t v) {
  uint32_t r = 0;
  for (uint32_t bit = 1u << 30; bit; bit >>= 2) {
    if (v >= r + bit) v -= r + bit, r = (r >> 1) + bit;
    else r >>= 1;
  }
  return r;
}

typedef struct {
  int x, y, z;
} Vec;

// Scale to length 256.
static Vec unit(Vec v) {
  while (v.x > 16000 || v.x < -16000 || v.y > 16000 || v.y < -16000 || v.z > 16000 || v.z < -16000)
    v.x >>= 1, v.y >>= 1, v.z >>= 1;
  int n = root(v.x * v.x + v.y * v.y + v.z * v.z);
  if (!n) n = 1;
  return (Vec){divide(v.x * 256, n), divide(v.y * 256, n), divide(v.z * 256, n)};
}
static Vec cross(Vec a, Vec b) { return (Vec){a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }

// ---- Display ---------------------------------------------------------------------------------

static uint16_t view_px[136 * 136], side_px[88 * 136], chart_px[224 * 64];
static const Panel view = {8, 24, 136, 136, view_px}, side = {148, 24, 88, 136, side_px}, chart = {8, 168, 224, 64, chart_px};

// ---- Solids ----------------------------------------------------------------------------------

static struct { // tubes of up to RINGS rings with SIDES points each
  int16_t x, y, z;
} mesh[RINGS][SIDES], facing[RINGS][SIDES];
static int rings; // how many of RINGS this solid uses

// A point on the centre line of the tube, a from 0 to 1023.
static Vec path(int shape, int a) {
  if (shape == 0) { // trefoil knot
    int r = 2 * 16384 + COS(3 * a);
    return (Vec){(r >> 6) * (COS(2 * a) >> 4) >> 13, (r >> 6) * (SIN(2 * a) >> 4) >> 13, SIN(3 * a) * 62 >> 14};
  }
  if (shape == 1) return (Vec){COS(a) * 74 >> 14, SIN(a) * 74 >> 14, 0}; // ring
  return (Vec){COS(a) * 86 >> 14, SIN(2 * a) * 44 >> 14, SIN(a) * 30 >> 14}; // figure eight
}

static void build(int shape) {
  static const uint8_t count[] = {60, 32, 48}, radius[] = {23, 34, 22};
  rings = count[shape] * RINGS / 60;
  for (int i = 0; i < rings; i++) {
    int a = i * 1024 / rings;
    Vec c = path(shape, a), b = path(shape, a + 12), d = path(shape, a - 12);
    Vec along = unit((Vec){(b.x - d.x) * 64, (b.y - d.y) * 64, (b.z - d.z) * 64});
    Vec out = shape == 0 ? (Vec){b.x + d.x, b.y + d.y, b.z + d.z} : (Vec){0, 0, 1};
    Vec v = unit(cross(along, unit((Vec){out.x * 64, out.y * 64, out.z * 64}))), u = unit(cross(v, along));
    for (int j = 0; j < SIDES; j++) {
      int t = j * 1024 / SIDES, m = t + 512 / SIDES;
      mesh[i][j].x = c.x * 4 + ((u.x * COS(t) + v.x * SIN(t)) >> 14) * radius[shape] / 64;
      mesh[i][j].y = c.y * 4 + ((u.y * COS(t) + v.y * SIN(t)) >> 14) * radius[shape] / 64;
      mesh[i][j].z = c.z * 4 + ((u.z * COS(t) + v.z * SIN(t)) >> 14) * radius[shape] / 64;
      facing[i][j].x = (u.x * COS(m) + v.x * SIN(m)) >> 14;
      facing[i][j].y = (u.y * COS(m) + v.y * SIN(m)) >> 14;
      facing[i][j].z = (u.z * COS(m) + v.z * SIN(m)) >> 14;
    }
  }
}

// Fill a four-sided face. Points are in sixteenths of a pixel.
static void face(const Panel *p, const int (*pt)[2], uint16_t color) {
  int top = pt[0][1], bottom = top;
  for (int i = 1; i < 4; i++) {
    if (pt[i][1] < top) top = pt[i][1];
    if (pt[i][1] > bottom) bottom = pt[i][1];
  }
  int y0 = (top + 15) >> 4, y1 = (bottom + 15) >> 4;
  if (y0 < 0) y0 = 0;
  if (y1 > p->h) y1 = p->h;
  static int left[136], right[136];
  for (int y = y0; y < y1; y++) left[y] = p->w << 16, right[y] = 0;
  for (int i = 0; i < 4; i++) {
    const int *a = pt[i], *b = pt[(i + 1) & 3];
    if (a[1] > b[1]) {
      const int *t = a;
      a = b, b = t;
    }
    int from = (a[1] + 15) >> 4, to = (b[1] + 15) >> 4;
    if (from == to) continue;
    int slope = divide((b[0] - a[0]) * 65536, b[1] - a[1]);
    int x = a[0] * 4096 + (slope >> 4) * (from * 16 - a[1]);
    for (int y = from; y < to; y++, x += slope) {
      if (y < y0 || y >= y1) continue;
      if (x < left[y]) left[y] = x;
      if (x > right[y]) right[y] = x;
    }
  }
  for (int y = y0; y < y1; y++) {
    int x0 = left[y] <= 0 ? 0 : (left[y] + 0xffff) >> 16, x1 = (right[y] + 0xffff) >> 16;
    if (x1 > p->w) x1 = p->w;
    uint16_t *px = &p->px[y * p->w + x0];
    for (int n = x1 - x0; n > 0; n--) *px++ = color;
  }
}

// Colour wheel, hue 0..255, each channel 0..255.
static void wheel(int hue, int *r, int *g, int *b) {
  hue = (hue & 255) * 3;
  int f = hue & 255, up = f, down = 255 - f;
  *r = hue < 256 ? down : hue < 512 ? 0 : up;
  *g = hue < 256 ? up : hue < 512 ? down : 0;
  *b = hue < 256 ? 0 : hue < 512 ? up : down;
}

static void draw_solid(const Panel *p, int ax, int ay, int hue) {
  static int16_t sx[RINGS][SIDES], sy[RINGS][SIDES], sz[RINGS][SIDES];
  static int16_t next[RINGS * SIDES], first[64];
  int cx = COS(ax), sxa = SIN(ax), cy = COS(ay), sya = SIN(ay);
  for (uint32_t *px = (uint32_t *)p->px, *end = px + p->w * p->h / 2; px < end; px += 8)
    px[0] = px[1] = px[2] = px[3] = px[4] = px[5] = px[6] = px[7] = 0;
  int step = divide(65536, rings), tint[RINGS][3];
  for (int i = 0; i < rings; i++) {
    wheel(hue + (i * step >> 8), &tint[i][0], &tint[i][1], &tint[i][2]);
    for (int k = 0; k < 3; k++) tint[i][k] = (tint[i][k] * 3 + 255) >> 2; // a little pale, so it reads as plastic
    for (int j = 0; j < SIDES; j++) {
      int x = mesh[i][j].x, y = mesh[i][j].y, z = mesh[i][j].z;
      int x1 = (x * cy + z * sya) >> 14, z1 = (z * cy - x * sya) >> 14;
      int y1 = (y * cx - z1 * sxa) >> 14, z2 = (z1 * cx + y * sxa) >> 14;
      int scale = divide(3400 << 12, z2 + 1700);
      sx[i][j] = 68 * 16 + (x1 * scale >> 12);
      sy[i][j] = 68 * 16 + (y1 * scale >> 12);
      sz[i][j] = z2;
    }
  }
  // Sort faces by depth into 64 bins, then paint from the back.
  for (int i = 0; i < 64; i++) first[i] = -1;
  for (int i = 0; i < rings; i++)
    for (int j = 0; j < SIDES; j++) {
      int i1 = i + 1 == rings ? 0 : i + 1, j1 = (j + 1) & (SIDES - 1);
      int area = (sx[i1][j] - sx[i][j]) * (sy[i][j1] - sy[i][j]) - (sy[i1][j] - sy[i][j]) * (sx[i][j1] - sx[i][j]);
      if (area <= 0) continue; // facing away
      int bin = (sz[i][j] + sz[i1][j] + sz[i][j1] + sz[i1][j1] + 2400) * 7 >> 9; // about 64 bins over the range
      bin = bin < 0 ? 0 : bin > 63 ? 63 : bin;
      next[i * SIDES + j] = first[bin];
      first[bin] = i * SIDES + j;
    }
  for (int bin = 63; bin >= 0; bin--)
    for (int f = first[bin]; f >= 0; f = next[f]) {
      int i = f / SIDES, j = f % SIDES, i1 = i + 1 == rings ? 0 : i + 1, j1 = (j + 1) & (SIDES - 1);
      int x = facing[i][j].x, y = facing[i][j].y, z = facing[i][j].z;
      int x1 = (x * cy + z * sya) >> 14, z1 = (z * cy - x * sya) >> 14;
      int y1 = (y * cx - z1 * sxa) >> 14, z2 = (z1 * cx + y * sxa) >> 14;
      int light = (-x1 * 90 - y1 * 130 - z2 * 200) >> 8; // from above, left and in front
      if (light < 0) light = 0;
      if (light > 255) light = 255;
      int shine = light > 215 ? (light - 215) * 5 : 0;
      light = 40 + (light * 216 >> 8);
      int r = (tint[i][0] * light >> 8) + shine, g = (tint[i][1] * light >> 8) + shine, b = (tint[i][2] * light >> 8) + shine;
      r = r > 255 ? 255 : r, g = g > 255 ? 255 : g, b = b > 255 ? 255 : b;
      int corner[4][2] = {{sx[i][j], sy[i][j]}, {sx[i1][j], sy[i1][j]}, {sx[i1][j1], sy[i1][j1]}, {sx[i][j1], sy[i][j1]}};
      face(p, (const int(*)[2])corner, RGB(r, g, b));
    }
}

// ---- LED ring --------------------------------------------------------------------------------

static void ring_draw(int mode, int phase, int knob) {
  for (int i = 0; i < PIXELS; i++) {
    int r = 0, g = 0, b = 0, level = 0;
    if (mode == 0) wheel(phase + i * 16, &r, &g, &b), level = 150;
    else if (mode == 1) {
      int behind = ((phase >> 4) - i) & (PIXELS - 1);
      r = 64, g = 255, b = 128, level = behind < 7 ? 200 >> behind : 0;
    } else if (mode == 2) {
      if (i < (knob + 128) >> 8) wheel(85 - i * 5, &r, &g, &b), level = 170;
      else r = g = 2, b = 3, level = 255;
    }
    ring_send(r * level >> 8, g * level >> 8, b * level >> 8);
  }
}

// ---- Main ------------------------------------------------------------------------------------

static int starts(const char *s, const char *with) {
  while (*with)
    if (*s++ != *with++) return 0;
  return 1;
}

int main(void) {
  start();
  for (int slice = 1; slice <= 4; slice += 3) { // GP3 is slice 1 B, GP25 slice 4 B
    REG(PWM + slice * 0x14 + 0x04) = 32 << 4;
    REG(PWM + slice * 0x14 + 0x10) = 4095;
    REG(PWM + slice * 0x14 + 0x00) = 1;
  }
  pin(LED, F_PWM, PAD_OUT);
  pin(BOARD_LED, F_PWM, PAD_OUT);
  print("\r\nHardwire bench demo, " CHIP " at " TEXT(MHZ) " MHz\r\n");
  tft_start(240, 0x00, 1);

  Panel head = {8, 6, 224, 12, chart_px}; // borrows the chart's memory before the chart needs it
  fill(&head, 0, 0, 224, 12, 0);
  text(&head, 0, 2, 1, "HARDWIRE", WHITE);
  text(&head, 224 - 14 * 6, 2, 1, CHIP " " TEXT(MHZ) " MHz", GREY);
  show(&head);

  static int16_t temps[224], knobs[224];
  static char say[24];
  char buf[16];
  int shape = 0, mode = 0, frames = 0, fps = 0, ax = 0, ay = 0, phase = 0, samples = 0, held = adc(1) << 3;
  uint32_t next = now(), report = next, second = next + 1000000;
  build(shape);

  for (;;) {
    sleep_until(next += FRAME_US);
    uint32_t t = now();
    if (t - next > FRAME_US) next = t; // fell behind: carry on from here
    int knob = adc(0);
    held += adc(1) - (held >> 3); // smooth the sensor over eight frames
    int temp = (int)((held >> 3) * 33000 / 4096 - 5000) / 10; // TMP36: 10 mV per degree, 0.5 V at 0
    REG(PWM + 1 * 0x14 + 0x0c) = (uint32_t)(knob * knob >> 12) << 16;
    REG(PWM + 4 * 0x14 + 0x0c) = (uint32_t)((16384 + SIN(t >> 11)) >> 4) << 16;

    int a = tapped(KEY_A), b = tapped(KEY_B);
    if (line_ready) {
      const char *in = (const char *)line;
      if (starts(in, "say ")) {
        int n = 0;
        for (in += 4; *in && n < 14; in++) say[n++] = *in >= ' ' && *in <= '~' ? *in : ' ';
        say[n] = 0;
      } else if (starts(in, "mode")) b = 1;
      else if (starts(in, "shape")) a = 1;
      else print("commands: help, mode, shape, say <text>\r\n");
      line_ready = 0;
    }
    if (a) build(shape = (shape + 1) % 3);
    if (b) mode = (mode + 1) % 4;

    int speed = 2 + (knob >> 8);
    ax += speed, ay += speed + speed / 2, phase += 2 + (knob >> 10);
    draw_solid(&view, ax, ay, phase >> 1);
    show(&view);
    ring_draw(mode, phase, knob);
    frames++;

    if ((int32_t)(t - report) >= 0) {
      report = t + 100000;
      if (samples < 224) samples++;
      for (int i = 0; i < 223; i++) temps[i] = temps[i + 1], knobs[i] = knobs[i + 1];
      temps[223] = temp, knobs[223] = knob;

      fill(&side, 0, 0, 88, 136, 0);
      text(&side, 4, 4, 1, "TEMP", GREY);
      tenths(buf, temp);
      int x = text(&side, 4, 16, 3, buf, WHITE);
      if (x < 78) text(&side, x, 16, 1, "o", GREY), text(&side, x + 5, 18, 1, "C", GREY);
      text(&side, 4, 52, 1, "KNOB", GREY);
      decimal(buf, knob * 100 / 4095);
      x = text(&side, 4, 64, 2, buf, WHITE);
      text(&side, x, 71, 1, "%", GREY);
      fill(&side, 4, 84, 80, 4, FAINT);
      fill(&side, 4, 84, knob * 80 / 4095, 4, BLUE);
      text(&side, 4, 104, 1, say[0] ? say : "FPS", say[0] ? GREEN : GREY);
      decimal(buf, fps);
      text(&side, 4, 116, 2, buf, WHITE);
      show(&side);

      fill(&chart, 0, 0, 224, 64, 0);
      for (int y = 0; y < 64; y += 21) fill(&chart, 0, y, 224, 1, FAINT);
      for (int i = 224 - samples; i < 223; i++) {
        for (int k = 0; k < 2; k++) {
          int v0 = k ? temps[i] / 8 : knobs[i] / 68, v1 = k ? temps[i + 1] / 8 : knobs[i + 1] / 68; // 0-50 C, 0-4095
          int y0 = 61 - (v0 < 0 ? 0 : v0 > 60 ? 60 : v0), y1 = 61 - (v1 < 0 ? 0 : v1 > 60 ? 60 : v1);
          int top = y0 < y1 ? y0 : y1, tall = (y0 < y1 ? y1 : y0) - top + 1;
          fill(&chart, i, top, 1, tall < 2 ? 2 : tall, k ? GREEN : BLUE);
        }
      }
      show(&chart);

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
