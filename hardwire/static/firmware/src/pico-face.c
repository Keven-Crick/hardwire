// A face on a round touch display, for the Raspberry Pi Pico (RP2040, 125 MHz). Bare metal: no SDK, no boot ROM calls.
//
//   Display GC9A01 240x240, SPI1       SCK GP10, MOSI GP11, CS GP9, DC GP8, RST GP12
//   Touch   CST816S, I2C0 at 0x15      SDA GP4, SCL GP5, INT GP6, RST GP7
//   Button  to GND                     GP14
//
// It looks at your finger, and closes the eye that you press. The button, or a swipe to the side, changes its mood.
// Serial on UART0 (GP0, GP1), 115200 baud: "fps:60" once a second, and "finger 120,100" while it is touched.

#include "pico.h"

#define I2C0 0x40044000
enum { F_I2C = 3, SDA = 4, SCL = 5, T_RST = 7, CST816S = 0x15, FRAME_US = 16667 };

// ---- Display ---------------------------------------------------------------------------------

// The part of the glass that moves. All lengths below are in sixteenths of a pixel.
enum { X0 = 16, Y0 = 40, W = 208, H = 164 };
static uint16_t face_px[W * H];
static const Panel area = {X0, Y0, W, H, face_px};

// What the maker of the GC9A01 says to send after a reset: a command, how many bytes follow, and the bytes.
static const uint8_t setup[] = {
    0xef, 0, 0xeb, 1, 0x14, 0xfe, 0, 0xef, 0, 0xeb, 1, 0x14, 0x84, 1, 0x40, 0x85, 1, 0xff, 0x86, 1, 0xff, 0x87, 1, 0xff, 0x88, 1, 0x0a, 0x89, 1, 0x21,
    0x8a, 1, 0x00, 0x8b, 1, 0x80, 0x8c, 1, 0x01, 0x8d, 1, 0x01, 0x8e, 1, 0xff, 0x8f, 1, 0xff, 0xb6, 2, 0x00, 0x20, 0x90, 4, 0x08, 0x08, 0x08, 0x08,
    0xbd, 1, 0x06, 0xbc, 1, 0x00, 0xff, 3, 0x60, 0x01, 0x04, 0xc3, 1, 0x13, 0xc4, 1, 0x13, 0xc9, 1, 0x22, 0xbe, 1, 0x11, 0xe1, 2, 0x10, 0x0e,
    0xdf, 3, 0x21, 0x0c, 0x02, 0xf0, 6, 0x45, 0x09, 0x08, 0x08, 0x26, 0x2a, 0xf1, 6, 0x43, 0x70, 0x72, 0x36, 0x37, 0x6f,
    0xf2, 6, 0x45, 0x09, 0x08, 0x08, 0x26, 0x2a, 0xf3, 6, 0x43, 0x70, 0x72, 0x36, 0x37, 0x6f, 0xed, 2, 0x1b, 0x0b, 0xae, 1, 0x77, 0xcd, 1, 0x63,
    0xe8, 1, 0x34, 0x62, 12, 0x18, 0x0d, 0x71, 0xed, 0x70, 0x70, 0x18, 0x0f, 0x71, 0xef, 0x70, 0x70, 0x63, 12, 0x18, 0x11, 0x71, 0xf1, 0x70, 0x70,
    0x18, 0x13, 0x71, 0xf3, 0x70, 0x70, 0x64, 7, 0x28, 0x29, 0xf1, 0x01, 0xf1, 0x00, 0x07, 0x66, 10, 0x3c, 0x00, 0xcd, 0x67, 0x45, 0x45, 0x10, 0x00,
    0x00, 0x00, 0x67, 10, 0x00, 0x3c, 0x00, 0x00, 0x00, 0x01, 0x54, 0x10, 0x32, 0x98, 0x74, 7, 0x10, 0x85, 0x80, 0x00, 0x00, 0x4e, 0x00,
    0x98, 2, 0x3e, 0x07};

static void display_start(void) {
  tft_start(240, 0x08, 1); // blue first, inverted
  for (const uint8_t *at = setup; at < setup + sizeof setup; at += 2 + at[1]) tft_command(at[0], at + 2, at[1]);
}

// ---- Touch -----------------------------------------------------------------------------------

static void touch_start(void) {
  CLR(RESETS) = 1 << 3;
  while (!(REG(RESETS + 8) & 1 << 3)) {}
  output(T_RST, 0);
  sleep_until(now() + 10000);
  put(T_RST, 1);
  sleep_until(now() + 50000);
  pin(SDA, F_I2C, PAD_PULL_UP);
  pin(SCL, F_I2C, PAD_PULL_UP);
  REG(I2C0 + 0x6c) = 0;
  REG(I2C0 + 0x00) = 1 << 6 | 1 << 5 | 2 << 1 | 1; // master, 400 kHz
  REG(I2C0 + 0x04) = CST816S;
  REG(I2C0 + 0x1c) = 126;
  REG(I2C0 + 0x20) = 187;
  REG(I2C0 + 0xa0) = 11;
  REG(I2C0 + 0x7c) = 38;
  REG(I2C0 + 0x6c) = 1;
}

// Asks for the gesture, the number of fingers and where the first one is. The answer comes while the face is being drawn.
static void touch_ask(void) {
  REG(I2C0 + 0x10) = 0x01;
  for (int i = 0; i < 6; i++) REG(I2C0 + 0x10) = 1 << 8 | (i == 0) << 10 | (i == 5) << 9;
}

// 1 while it is touched. A chip that sleeps doesn't answer, and then nobody touches it.
static int touch_take(int *x, int *y, int *gesture) {
  *gesture = 0;
  int isThere = REG(I2C0 + 0x78) == 6;
  static uint8_t in[6];
  for (int i = 0; REG(I2C0 + 0x78); i++) {
    uint8_t byte = REG(I2C0 + 0x10);
    if (i < 6) in[i] = byte;
  }
  (void)REG(I2C0 + 0x40); // clears what went wrong
  if (!isThere) return 0;
  *gesture = in[0];
  if (in[1] != 1) return 0;
  *x = (in[2] & 15) << 8 | in[3];
  *y = (in[4] & 15) << 8 | in[5];
  return 1;
}

// ---- Shapes ----------------------------------------------------------------------------------

static uint16_t arc[257];          // a quarter of a circle: its height at 0 to 256, 1024 at the top
static uint8_t row[H][3];          // the colour of each row
static uint16_t tone[H];           // the same for a whole pixel

static void make_arc(void) {
  for (int i = 0; i <= 256; i++) {
    uint32_t v = (1 << 20) - 16 * i * i, r = 0;
    for (uint32_t bit = 1 << 20; bit; bit >>= 2) {
      if (v >= r + bit) v -= r + bit, r = (r >> 1) + bit;
      else r >>= 1;
    }
    arc[i] = r;
  }
}

// One column of a shape, measured at four places. That gives soft edges: a pixel is as bright as the share of it that is covered.
static void column(int x, const int *top, const int *bottom) {
  if (x < 0 || x >= W) return;
  int from = H, to = 0, whole = 0, end = H;
  for (int i = 0; i < 4; i++) {
    if (top[i] >= bottom[i]) {
      whole = H;
      continue;
    }
    int a = top[i] >> 4, b = (bottom[i] + 15) >> 4;
    if (a < from) from = a;
    if (b > to) to = b;
    if ((top[i] + 15) >> 4 > whole) whole = (top[i] + 15) >> 4;
    if (bottom[i] >> 4 < end) end = bottom[i] >> 4;
  }
  if (from < 0) from = 0;
  if (to > H) to = H;
  uint16_t *px = &face_px[from * W + x];
  for (int y = from; y < to; y++, px += W) {
    if (y >= whole && y < end) {
      *px = tone[y];
      continue;
    }
    int cover = 0; // up to 64
    for (int i = 0; i < 4; i++) {
      int a = y * 16 > top[i] ? y * 16 : top[i], b = y * 16 + 16 < bottom[i] ? y * 16 + 16 : bottom[i];
      if (b > a) cover += b - a;
    }
    *px = RGB(row[y][0] * cover >> 6, row[y][1] * cover >> 6, row[y][2] * cover >> 6);
  }
}

// ---- Moods -----------------------------------------------------------------------------------

// Half the width and height of an eye and the radius of its corners. LID: the share that the upper lid covers, of 256. SLANT: how much deeper it hangs
// at the nose. LIFT: how far the lower lid rises in the middle. Then half the width of the mouth, how much higher its ends are, how far it opens up
// and down, and the colour.
enum { EW, EH, ER, LID, SLANT, LIFT, MW, SMILE, UP, DOWN, RED, GREEN_, BLUE_, FIELDS };
#define PX * 16
static const int16_t moods[][FIELDS] = {
    {27 PX, 36 PX, 22 PX, 0, 0, 0, 24 PX, 9 PX, 0, 0, 110, 222, 255},          // calm
    {32 PX, 33 PX, 27 PX, 0, 0, 38 PX, 36 PX, 14 PX, 0, 20 PX, 255, 208, 84},  // happy
    {30 PX, 31 PX, 22 PX, 130, -7 PX, 0, 13 PX, 2 PX, 0, 0, 158, 146, 255},    // sleepy
    {31 PX, 43 PX, 31 PX, 0, 0, 0, 7 PX, 0, 9 PX, 9 PX, 226, 240, 255},        // surprised
    {31 PX, 31 PX, 20 PX, 66, 15 PX, 0, 23 PX, -9 PX, 0, 0, 255, 104, 72},     // grumpy
};
enum { MOODS = sizeof moods / sizeof moods[0] };
static int look[FIELDS]; // on its way to one of them

// side: -1 for the left eye, 1 for the right one. shut: 0 to 256.
static void eye(int cx, int cy, int side, int shut) {
  int w = look[EW], h = (look[EH] * (256 - shut) >> 8) + 2 PX, r = look[ER] < h ? look[ER] : h, lift = look[LIFT] * (256 - shut) >> 8;
  int lid = cy - h + (2 * h * look[LID] >> 8);
  for (int x = (cx - w) >> 4; x <= (cx + w) >> 4; x++) {
    int top[4], bottom[4];
    for (int i = 0; i < 4; i++) {
      int at = x * 16 + 2 + i * 4 - cx, far = at < 0 ? -at : at;
      top[i] = bottom[i] = 0;
      if (far >= w) continue;
      int half = far <= w - r ? h : h - r + (r * arc[divide((far - w + r) * 256, r)] >> 10);
      int share = divide(at * 256, w), cut = lid - (look[SLANT] * share * side >> 8), low = cy + h - (lift * (65536 - share * share) >> 16);
      top[i] = cut > cy - half ? cut : cy - half;
      bottom[i] = low < cy + half ? low : cy + half;
    }
    column(x, top, bottom);
  }
}

static void mouth(int cx, int cy) {
  int w = look[MW], thick = 50;
  for (int x = (cx - w - thick) >> 4; x <= (cx + w + thick) >> 4; x++) {
    int top[4], bottom[4];
    for (int i = 0; i < 4; i++) {
      int at = x * 16 + 2 + i * 4 - cx, far = at < 0 ? -at : at, isEnd = far > w;
      top[i] = bottom[i] = 0;
      if (far >= w + thick) continue;
      int share = isEnd ? 256 : divide(far * 256, w), half = isEnd ? thick * arc[divide((far - w) * 256, thick)] >> 10 : thick;
      int y = cy - (look[SMILE] * share * share >> 16), round = arc[divide(far * 256, w + thick)];
      int up = (thick + look[UP]) * round >> 10, down = (thick + look[DOWN]) * round >> 10; // an open one is a circle or half of one
      top[i] = y - (look[UP] && up > half ? up : half);
      bottom[i] = y + (look[DOWN] && down > half ? down : half);
    }
    column(x, top, bottom);
  }
}

// ---- Main ------------------------------------------------------------------------------------

static uint32_t chance(uint32_t below) {
  static uint32_t seed = 0x5eed1e55;
  seed ^= seed << 13, seed ^= seed >> 17, seed ^= seed << 5;
  return (uint32_t)(((uint64_t)seed * below) >> 32);
}

int main(void) {
  start();
  make_arc();
  print("\r\nHardwire face demo, RP2040 at 125 MHz\r\n");
  display_start();
  touch_start();

  char words[16];
  int mood = 0, frames = 0, gx = 0, gy = 0, wx = 0, wy = 0, fx = 0, fy = 0, shut[2] = {0, 0}, state[FIELDS];
  uint32_t next = now(), second = next + 1000000, blink = next + 1500000, wander = blink, told = next;
  for (int i = 0; i < FIELDS; i++) state[i] = moods[0][i] * 16;
  touch_ask();

  for (;;) {
    sleep_until(next += FRAME_US);
    uint32_t t = now();
    if (t - next > FRAME_US) next = t; // fell behind: carry on from here

    int gesture, isTouched = touch_take(&fx, &fy, &gesture);
    touch_ask();
    static int was;
    if (gesture == was) gesture = 0; // each one counts once
    else was = gesture;
    if (tapped(KEY_A) || gesture == 3) mood = (mood + 1) % MOODS;
    if (gesture == 4) mood = (mood + MOODS - 1) % MOODS;
    for (int i = 0; i < FIELDS; i++) {
      state[i] += (moods[mood][i] * 16 - state[i]) / 6;
      look[i] = state[i] >> 4;
    }

    // Where it looks: at the finger, or here and there.
    if (isTouched) {
      wx = (fx - 120) * 5, wy = (fy - 116) * 4;
      wander = t + 1200000;
      if (t - told > 100000) {
        told = t;
        decimal(words, fx), print("finger "), print(words);
        decimal(words, fy), print(","), print(words), print("\r\n");
      }
    } else if ((int32_t)(t - wander) >= 0) {
      wander = t + 600000 + chance(2200000);
      wx = (int)chance(600) - 300, wy = (int)chance(300) - 170;
      if (chance(3) == 0) wx = wy = 0;
    }
    gx += (wx - gx) / 5, gy += (wy - gy) / 5;

    // Eyes and mouth, a little up and down as it breathes. The eye on the side where it looks is the nearer one.
    int breath = SIN(t >> 12) >> 9, cy = (104 - Y0) * 16 + gy + breath;
    int wink = t - blink, lids = wink < 0 ? 0 : wink < 70000 ? wink / 274 : wink < 190000 ? 256 - (wink - 70000) / 469 : 0;
    if (wink > 190000) blink = t + 1400000 + chance(3600000);
    for (int i = 0; i < 2; i++) {
      int side = i ? 1 : -1, cx = (120 - X0) * 16 + side * (44 PX + (look[EW] - 27 PX)) + gx;
      int dx = (fx - X0) * 16 - cx, dy = (fy - Y0) * 16 - cy, isPoked = isTouched && dx > -30 PX && dx < 30 PX && dy > -36 PX && dy < 36 PX;
      shut[i] += ((isPoked ? 256 : 0) - shut[i]) / 3;
      if (!isPoked && shut[i] < 3) shut[i] = 0;
    }

    for (uint32_t *px = (uint32_t *)face_px, *end = px + W * H / 2; px < end; px += 4) px[0] = px[1] = px[2] = px[3] = 0;
    for (int y = 0; y < H; y++) {
      int light = 270 - y * 74 / H; // paler at the top
      for (int k = 0; k < 3; k++) {
        int v = look[RED + k] * light >> 8;
        row[y][k] = v > 255 ? 255 : v;
      }
      tone[y] = RGB(row[y][0], row[y][1], row[y][2]);
    }
    int whole = look[EH];
    for (int i = 0; i < 2; i++) {
      int side = i ? 1 : -1;
      look[EH] = whole + gx * side / 6;
      eye((120 - X0) * 16 + side * (44 PX + (look[EW] - 27 PX)) + gx, cy, side, lids > shut[i] ? lids : shut[i]);
    }
    look[EH] = whole;
    mouth((120 - X0) * 16 + gx * 3 / 4, cy + 62 PX - gy / 4);
    show(&area);

    frames++;
    if ((int32_t)(t - second) >= 0) {
      second += 1000000;
      decimal(words, frames), print("fps:"), print(words), print("\r\n");
      frames = 0;
    }
  }
}
