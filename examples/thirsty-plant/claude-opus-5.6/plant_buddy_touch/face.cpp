// How the plant buddy looks. Everything is drawn into a picture in memory first,
// so nothing flickers.
#include "face.h"
#include <Arduino_GFX_Library.h>
#include <Adafruit_GFX.h>
#include <Fonts/FreeSansBold9pt7b.h>
#include <Fonts/FreeSansBold18pt7b.h>

static Arduino_DataBus *bus = new Arduino_ESP32QSPI(12 /*CS*/, 11 /*SCK*/, 4, 5, 6, 7);
static Arduino_OLED *oled = nullptr;

// The plant is laid out on a grid 240 wide; the pen scales it up to the 368x448 screen.
// ox and oy wander by a few pixels, so that no edge burns into the AMOLED.
static const float S = 368 / 240.0f;
struct Pen {
  Arduino_Canvas *c = nullptr;
  float ox = 0, oy = 0;
  int X(float x) { return lroundf(x * S + ox); }
  int Y(float y) { return lroundf(y * S + oy); }
  void fillScreen(uint16_t k) { c->fillScreen(k); }
  void fillCircle(float x, float y, float r, uint16_t k) { c->fillCircle(X(x), Y(y), lroundf(r * S), k); }
  void fillEllipse(float x, float y, float a, float b, uint16_t k) { c->fillEllipse(X(x), Y(y), lroundf(a * S), lroundf(b * S), k); }
  void fillRect(float x, float y, float w, float h, uint16_t k) { c->fillRect(X(x), Y(y), X(x + w) - X(x), Y(y + h) - Y(y), k); }
  void fillRoundRect(float x, float y, float w, float h, float r, uint16_t k) { c->fillRoundRect(X(x), Y(y), lroundf(w * S), lroundf(h * S), lroundf(r * S), k); }
  void fillTriangle(float a, float b, float d, float e, float f, float h, uint16_t k) { c->fillTriangle(X(a), Y(b), X(d), Y(e), X(f), Y(h), k); }
  void text(const char *s, const GFXfont *font, int y, uint16_t k) {  // centred; y in pixels
    int16_t bx, by;
    uint16_t w, h;
    c->setFont(font);
    c->getTextBounds(s, 0, 0, &bx, &by, &w, &h);
    c->setTextColor(k);
    c->setCursor(184 - w / 2 - bx + lroundf(ox), y + lroundf(oy));
    c->print(s);
  }
};
static Pen pen, *g = &pen;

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

bool faceBegin(bool co5300) {
  if (co5300) oled = new Arduino_CO5300(bus, GFX_NOT_DEFINED, 0, 368, 448, 16, 0, 0, 0);
  else oled = new Arduino_SH8601(bus, GFX_NOT_DEFINED, 0, 368, 448);
  pen.c = new Arduino_Canvas(368, 448, oled);
  if (!pen.c->begin(40000000)) return false;
  pen.c->setTextWrap(false);
  return true;
}

void faceBrightness(uint8_t level) { oled->setBrightness(level); }

static void drop(float x, float y, float r, uint16_t c) {
  g->fillCircle(x, y, r, c);
  g->fillTriangle(x - r + 1, y - 1, x + r - 1, y - 1, x, y - 2 * r - 1, c);
}

static void heart(float x, float y, float r, uint16_t c) {
  g->fillCircle(x - r, y, r, c);
  g->fillCircle(x + r, y, r, c);
  g->fillTriangle(x - 2 * r, y + 1, x + 2 * r, y + 1, x, y + 3 * r, c);
}

// A thick curved line: a mouth or a closed eye. bend > 0 smiles.
static void curve(float x, float y, float half, float bend, float thick, uint16_t c) {
  for (float i = -half; i <= half; i += 0.5f) {
    float k = i / half;
    g->fillCircle(x + i, y + bend * (1 - k * k), thick, c);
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
    g->fillCircle(x, y, 1 + width * powf(sinf(PI * powf(k, 0.8f)), 0.8f), fill);
    x += side * cosf(a) * length / N;
    y += sinf(a) * length / N;
  }
  for (int i = 2; i < N - 5; i++) g->fillCircle(px[i], py[i], 0.9f, vein);
}

static void eye(float x, float y, Mood m, bool blink, float t) {
  if (m == YAY) return curve(x, y + 3, 8, -8, 1, INK);
  if (blink) return curve(x, y, 8, 3, 1, INK);
  g->fillCircle(x, y, 9, INK);
  g->fillCircle(x - 3, y - 4, 3, WHITE_);
  g->fillCircle(x + 3, y + 3, 1, WHITE_);
  if (m == THIRSTY) g->fillCircle(x + 2, y + 3, 3, WHITE_);  // watery eyes
}

void faceDraw(const Look &l) {
  float t = l.t;
  pen.ox = 4 * sinf(t / 97);
  pen.oy = 4 + 4 * sinf(t / 71);
  // Fully upright from 60 % water, fully limp at 20 %.
  float dry = l.mood == LOST ? 0.0f : constrain((0.60f - l.water) / 0.40f, 0.0f, 1.0f);
  if (l.mood == YAY) dry = 0;
  uint16_t bg = c565(mix(BG_WET, BG_DRY, dry));
  uint16_t leafC = c565(mix(LEAF_WET, LEAF_DRY, dry)), veinC = c565(mix(VEIN_WET, VEIN_DRY, dry));
  g->fillScreen(bg);

  // Water level: beads around the rim, open at the bottom where the text is.
  const int BEADS = 25;
  for (int i = 0; i < BEADS; i++) {
    float a = radians(140 + 260.0f * i / (BEADS - 1));
    bool on = l.mood != LOST && l.water * BEADS > i + 0.5f;
    g->fillCircle(120 + 110 * cosf(a), 122 + 110 * sinf(a), on ? 4 : 2, on ? WATER : WHITE_);
  }

  float hop = l.mood == YAY ? -9 * fabsf(sinf(t * 6)) : 0;
  float shake = l.mood == THIRSTY && fmodf(t, 4) < 0.5f ? 2 * sinf(t * 40) : 0;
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
    g->fillCircle(x, y, 3, veinC);
  }
  // Pot
  float x = cx, y = hop;
  int top = pen.Y(126 + y), rows = lroundf(62 * S);
  for (int i = 0; i <= rows; i++) {
    float k = i / S, half = 47 - k * 13 / 62;
    if (k > 56) half -= 6 - sqrtf(max(0.0f, 36 - (k - 56) * (k - 56)));  // round lower corners
    pen.c->drawFastHLine(pen.X(x - half), top + i, lroundf(2 * half * S), POT);
  }
  g->fillRect(x - 46, 126 + y, 92, 4, POT_DARK);
  g->fillRoundRect(x - 54, 108 + y, 108, 19, 7, RIM);

  // Leaves, in front of the pot so that limp ones hang over its rim
  float up = -0.75f + 0.80f * dry, sag = 0.5f + 0.95f * dry, slim = 1 - 0.3f * dry;
  leaf(tipX, tipY, -1, up + 0.10f * sway, sag, 58, 13 * slim, leafC, veinC);
  leaf(tipX, tipY, 1, up - 0.10f * sway, sag, 52, 12 * slim, leafC, veinC);

  // Face
  float ey = 150 + y;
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
      g->fillCircle(x - 26 + i, ey - 12 - i / 3.0f, 1, INK);
      g->fillCircle(x + 26 - i, ey - 12 - i / 3.0f, 1, INK);
    }
    float k = fmodf(t, 2.4f) / 2.4f;
    if (k < 0.75f) drop(x + 29, ey + 9 + 28 * k, 3, WATER);
  }
  if (l.mood == YAY) {
    for (int i = 0; i < 5; i++) {
      float k = fmodf(t * 0.6f + i * 0.23f, 1);
      float hx = 48 + i * 36 + 4 * sinf(t * 3 + i);
      if (i % 2) heart(hx, 120 - 78 * k, 3, CHEEK);
      else drop(hx, 44 + 78 * k, 4, WATER);
    }
  }

  g->text(l.text, &FreeSansBold18pt7b, 392, TEXT_);
  g->text(l.small, &FreeSansBold9pt7b, 424, TEXT_);
  pen.c->flush();
}
