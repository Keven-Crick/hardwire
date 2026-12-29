// How the plant buddy looks. Everything is drawn into a picture in memory first,
// so nothing flickers.
#include "face.h"
#include <Arduino_GFX_Library.h>
#include <Adafruit_GFX.h>
#include <Fonts/FreeSansBold9pt7b.h>

static Arduino_DataBus *bus = new Arduino_ESP32SPI(D4 /*DC*/, D3 /*CS*/, D8 /*SCK*/, D10 /*MOSI*/, GFX_NOT_DEFINED);
static Arduino_GFX *tft = new Arduino_GC9A01(bus, D5 /*RST*/, 0, true);
static Arduino_Canvas *g = new Arduino_Canvas(240, 240, tft);

struct Rgb { float r, g, b; };
static const Rgb BG_WET = {205, 240, 222}, BG_DRY = {255, 214, 178};
static const Rgb LEAF_WET = {62, 178, 92}, LEAF_DRY = {186, 158, 72};
static const Rgb VEIN_WET = {38, 138, 70}, VEIN_DRY = {146, 116, 48};

static uint16_t c565(const Rgb &c) { return RGB565((int)c.r, (int)c.g, (int)c.b); }
static Rgb mix(const Rgb &a, const Rgb &b, float k) {
  return {a.r + (b.r - a.r) * k, a.g + (b.g - a.g) * k, a.b + (b.b - a.b) * k};
}
static const uint16_t POT = RGB565(232, 132, 92), RIM = RGB565(244, 156, 114), POT_DARK = RGB565(204, 106, 70);
static const uint16_t INK = RGB565(66, 42, 40), CHEEK = RGB565(255, 128, 128), WHITE_ = RGB565(255, 255, 255);
static const uint16_t WATER = RGB565(52, 152, 230), TEXT_ = RGB565(84, 58, 52);

bool faceBegin() {
  if (!g->begin(40000000)) return false;
  g->setFont(&FreeSansBold9pt7b);
  g->setTextWrap(false);
  return true;
}

static void drop(int x, int y, int r, uint16_t c) {
  g->fillCircle(x, y, r, c);
  g->fillTriangle(x - r + 1, y - 1, x + r - 1, y - 1, x, y - 2 * r - 1, c);
}

static void heart(int x, int y, int r, uint16_t c) {
  g->fillCircle(x - r, y, r, c);
  g->fillCircle(x + r, y, r, c);
  g->fillTriangle(x - 2 * r, y + 1, x + 2 * r, y + 1, x, y + 3 * r, c);
}

// A thick curved line: a mouth or a closed eye. bend > 0 smiles.
static void curve(int x, int y, int half, float bend, int thick, uint16_t c) {
  for (float i = -half; i <= half; i += 0.5f) {
    float k = i / half;
    g->fillCircle(lroundf(x + i), lroundf(y + bend * (1 - k * k)), thick, c);
  }
}

// A leaf grows from (x, y). angle: 0 points sideways, negative is up. sag bends its tip down.
static void leaf(float x, float y, int side, float angle, float sag, float length, float width, uint16_t fill, uint16_t vein) {
  const int N = 34;
  float px[N + 1], py[N + 1];
  for (int i = 0; i <= N; i++) {
    px[i] = x;
    py[i] = y;
    float k = (float)i / N, a = angle + sag * k;
    g->fillCircle(lroundf(x), lroundf(y), lroundf(1 + width * powf(sinf(PI * powf(k, 0.8f)), 0.8f)), fill);
    x += side * cosf(a) * length / N;
    y += sinf(a) * length / N;
  }
  for (int i = 2; i < N - 5; i++) g->fillCircle(lroundf(px[i]), lroundf(py[i]), 1, vein);
}

static void eye(int x, int y, Mood m, bool blink, float t) {
  if (m == YAY) return curve(x, y + 3, 8, -8, 1, INK);
  if (blink) return curve(x, y, 8, 3, 1, INK);
  g->fillCircle(x, y, 9, INK);
  g->fillCircle(x - 3, y - 4, 3, WHITE_);
  g->fillCircle(x + 3, y + 3, 1, WHITE_);
  if (m == THIRSTY) g->fillCircle(x + 2, y + 3, 3, WHITE_);  // watery eyes
}

void faceDraw(const Look &l) {
  float t = l.t;
  // Fully upright from 60 % water, fully limp at 20 %.
  float dry = l.mood == LOST ? 0.5f : constrain((0.60f - l.water) / 0.40f, 0.0f, 1.0f);
  if (l.mood == YAY) dry = 0;
  uint16_t bg = c565(mix(BG_WET, BG_DRY, dry));
  uint16_t leafC = c565(mix(LEAF_WET, LEAF_DRY, dry)), veinC = c565(mix(VEIN_WET, VEIN_DRY, dry));
  g->fillScreen(bg);

  // Water level: beads around the rim, open at the bottom where the text is.
  const int BEADS = 25;
  for (int i = 0; i < BEADS; i++) {
    float a = radians(140 + 260.0f * i / (BEADS - 1));
    bool on = l.mood != LOST && l.water * BEADS > i + 0.5f;
    g->fillCircle(lroundf(120 + 110 * cosf(a)), lroundf(120 + 110 * sinf(a)), on ? 4 : 2, on ? WATER : WHITE_);
  }

  int hop = l.mood == YAY ? lroundf(-9 * fabsf(sinf(t * 6))) : 0;
  int shake = l.mood == THIRSTY && fmodf(t, 4) < 0.5f ? lroundf(2 * sinf(t * 40)) : 0;
  float cx = 120 + shake;
  float sway = sinf(t * (l.mood == YAY ? 6 : 1.6f)) * (1 - 0.7f * dry);

  g->fillEllipse(cx, 191, 44 + hop / 2, 5, c565(mix(mix(BG_WET, BG_DRY, dry), {90, 80, 80}, 0.22f)));

  // Stem: bends over as it dries.
  float tipX = cx + 4 * sway + 12 * dry, tipY = 62 + 6 * dry + hop;
  float midX = cx - 2, midY = 74 + hop - 10 * dry;
  for (int i = 0; i <= 50; i++) {
    float k = i / 50.0f, q = 1 - k;
    float x = q * q * cx + 2 * q * k * midX + k * k * tipX;
    float y = q * q * (112 + hop) + 2 * q * k * midY + k * k * tipY;
    g->fillCircle(lroundf(x), lroundf(y), 3, veinC);
  }
  // Pot
  int x = lroundf(cx), y = hop;
  for (int i = 0; i <= 62; i++) {
    int half = 47 - i * 13 / 62;
    if (i > 56) half -= (i - 56);  // round lower corners
    g->drawFastHLine(x - half, 126 + i + y, 2 * half, POT);
  }
  g->fillRect(x - 46, 126 + y, 92, 4, POT_DARK);
  g->fillRoundRect(x - 54, 108 + y, 108, 19, 7, RIM);

  // Leaves, in front of the pot so that limp ones hang over its rim
  float up = -0.75f + 0.80f * dry, sag = 0.5f + 0.95f * dry, slim = 1 - 0.3f * dry;
  leaf(tipX, tipY, -1, up + 0.10f * sway, sag, 58, 13 * slim, leafC, veinC);
  leaf(tipX, tipY, 1, up - 0.10f * sway, sag, 52, 12 * slim, leafC, veinC);

  // Face
  int ey = 150 + y;
  bool blink = fmodf(t, 3.7f) < 0.14f;
  eye(x - 20, ey, l.mood, blink, t);
  eye(x + 20, ey, l.mood, blink, t);
  if (l.mood != LOST) {
    g->fillEllipse(x - 33, ey + 13, 5, 3, CHEEK);
    g->fillEllipse(x + 33, ey + 13, 5, 3, CHEEK);
  }
  switch (l.mood) {
    case YAY:
      g->fillCircle(x, ey + 14, 8, INK);
      g->fillRect(x - 9, ey + 5, 19, 8, POT);
      g->fillCircle(x, ey + 19, 3, CHEEK);
      break;
    case HAPPY: curve(x, ey + 10, 8, 6, 1, INK); break;
    case PECKISH: curve(x, ey + 14, 6, 0, 1, INK); break;
    case THIRSTY: curve(x, ey + 19, 8, -6, 1, INK); break;
    case LOST: g->fillCircle(x, ey + 15, 4, INK); break;
  }
  if (l.mood == THIRSTY) {  // eyebrows and a tear
    for (int i = 0; i < 10; i++) {
      g->fillCircle(x - 26 + i, ey - 12 - i / 3, 1, INK);
      g->fillCircle(x + 26 - i, ey - 12 - i / 3, 1, INK);
    }
    float k = fmodf(t, 2.4f) / 2.4f;
    if (k < 0.75f) drop(x + 29, lroundf(ey + 9 + 28 * k), 3, WATER);
  }
  if (l.mood == YAY) {
    for (int i = 0; i < 5; i++) {
      float k = fmodf(t * 0.6f + i * 0.23f, 1);
      int hx = 48 + i * 36 + lroundf(4 * sinf(t * 3 + i));
      if (i % 2) heart(hx, lroundf(120 - 78 * k), 3, CHEEK);
      else drop(hx, lroundf(44 + 78 * k), 4, WATER);
    }
  }

  int16_t bx, by;
  uint16_t w, h;
  g->getTextBounds(l.text, 0, 0, &bx, &by, &w, &h);
  g->setTextColor(TEXT_);
  g->setCursor(120 - w / 2 - bx, 215);
  g->print(l.text);
  g->flush();
}
