#include "face.h"

#include <Arduino_GFX_Library.h>

static const int PIN_DC = D6;
static const int PIN_CS = D3;
static const int PIN_SCK = D8;
static const int PIN_MOSI = D10;
static const int PIN_RST = D2;

static const int CX = 120;
static const int CY = 120;

static Arduino_DataBus *bus =
    new Arduino_ESP32SPI(PIN_DC, PIN_CS, PIN_SCK, PIN_MOSI);
static Arduino_GFX *panel =
    new Arduino_GC9A01(bus, PIN_RST, 0 /* rotation */, true /* IPS */);
static Arduino_Canvas *canvas = new Arduino_Canvas(240, 240, panel);
static Arduino_GFX *gfx = canvas;

static const uint16_t C_BG = 0x10A3;
static const uint16_t C_SKY = 0x8E7F;
static const uint16_t C_SKY_DRY = 0xF5C8;
static const uint16_t C_SOIL = 0x6A24;
static const uint16_t C_POT = 0xC2A4;
static const uint16_t C_POT_DARK = 0xA1C3;
static const uint16_t C_RIM = 0xD345;
static const uint16_t C_LEAF = 0x3D08;
static const uint16_t C_LEAF_DRY = 0x8C64;
static const uint16_t C_STEM = 0x2C05;
static const uint16_t C_EYE = 0x2104;
static const uint16_t C_WHITE = 0xFFFF;
static const uint16_t C_BLUSH = 0xFBB0;
static const uint16_t C_HAPPY = 0x2E68;
static const uint16_t C_OK = 0xE5C0;
static const uint16_t C_THIRST = 0x3C1F;
static const uint16_t C_DROP = 0x4D7F;

static uint16_t moodColor(Mood mood) {
  if (mood == MOOD_HAPPY) return C_HAPPY;
  if (mood == MOOD_OK) return C_OK;
  return C_THIRST;
}

static void drawLeaf(int x, int y, int rx, int ry, uint16_t color) {
  gfx->fillEllipse(x, y, rx, ry, color);
  gfx->drawEllipse(x, y, rx, ry, C_STEM);
}

static void drawDrop(int x, int y) {
  gfx->fillCircle(x, y + 4, 7, C_DROP);
  gfx->fillTriangle(x, y - 8, x - 7, y + 4, x + 7, y + 4, C_DROP);
  gfx->fillCircle(x - 2, y + 3, 2, C_WHITE);
}

static void drawRing(int percent, uint16_t color) {
  int filled = constrain(percent, 0, 100) * 60 / 100;
  for (int i = 0; i < 60; i++) {
    float a = (-90.0f + i * 6.0f) * 0.0174533f;
    int x = CX + (int)(cosf(a) * 112);
    int y = CY + (int)(sinf(a) * 112);
    gfx->fillCircle(x, y, i < filled ? 4 : 2, i < filled ? color : 0x39C7);
  }
}

void faceBegin() {
  if (!canvas->begin()) {
    panel->begin();
    gfx = panel;
  }
  gfx->fillScreen(C_BG);
  if (gfx == canvas) canvas->flush();
}

void faceDraw(Mood mood, int percent, uint32_t now) {
  bool thirsty = mood == MOOD_THIRSTY;
  bool blink = (now % 3200) < 140;
  int bob = (int)((now / 180) % 8);
  if (bob > 4) bob = 8 - bob;
  int wilt = thirsty ? 22 : (mood == MOOD_OK ? 6 : 0);
  uint16_t sky = thirsty ? C_SKY_DRY : C_SKY;
  uint16_t leaf = thirsty ? C_LEAF_DRY : C_LEAF;
  uint16_t accent = moodColor(mood);

  gfx->fillScreen(C_BG);
  gfx->fillCircle(CX, CY, 118, sky);
  gfx->fillRect(0, 168, 240, 72, C_SOIL);
  gfx->fillCircle(CX, 168, 70, C_SOIL);

  drawRing(percent, accent);

  int stemTop = 78 + wilt + bob;
  gfx->fillRoundRect(116, stemTop, 8, 92 - wilt, 3, C_STEM);

  drawLeaf(90, 98 + wilt + bob, 22, thirsty ? 9 : 12, leaf);
  drawLeaf(150, 98 + wilt + bob, 22, thirsty ? 9 : 12, leaf);
  drawLeaf(98, 80 + wilt + bob / 2, 16, thirsty ? 8 : 10, leaf);
  drawLeaf(142, 80 + wilt + bob / 2, 16, thirsty ? 8 : 10, leaf);
  if (!thirsty) {
    gfx->fillCircle(120, 62 + bob, 10, mood == MOOD_HAPPY ? 0xFBAE : 0xFEA0);
    gfx->fillCircle(120, 62 + bob, 4, 0xFE60);
  } else {
    drawDrop(168, 70);
    drawDrop(74, 78);
  }

  gfx->fillRoundRect(78, 148, 84, 18, 4, C_RIM);
  gfx->fillTriangle(86, 164, 154, 164, 146, 214, C_POT);
  gfx->fillTriangle(86, 164, 146, 214, 94, 214, C_POT);
  gfx->drawFastHLine(96, 176, 48, C_POT_DARK);

  int eyeY = 186;
  int leftX = 104;
  int rightX = 136;
  if (blink) {
    gfx->drawFastHLine(leftX - 8, eyeY, 16, C_EYE);
    gfx->drawFastHLine(rightX - 8, eyeY, 16, C_EYE);
  } else if (thirsty) {
    gfx->fillCircle(leftX, eyeY, 8, C_WHITE);
    gfx->fillCircle(rightX, eyeY, 8, C_WHITE);
    gfx->fillCircle(leftX, eyeY + 2, 4, C_EYE);
    gfx->fillCircle(rightX, eyeY + 2, 4, C_EYE);
    gfx->drawLine(leftX - 10, eyeY - 8, leftX + 6, eyeY - 4, C_EYE);
    gfx->drawLine(rightX + 10, eyeY - 8, rightX - 6, eyeY - 4, C_EYE);
  } else {
    gfx->fillCircle(leftX, eyeY, 8, C_WHITE);
    gfx->fillCircle(rightX, eyeY, 8, C_WHITE);
    gfx->fillCircle(leftX + 1, eyeY, 4, C_EYE);
    gfx->fillCircle(rightX + 1, eyeY, 4, C_EYE);
    gfx->fillCircle(leftX + 2, eyeY - 2, 1, C_WHITE);
    gfx->fillCircle(rightX + 2, eyeY - 2, 1, C_WHITE);
  }

  gfx->fillCircle(94, 196, 5, C_BLUSH);
  gfx->fillCircle(146, 196, 5, C_BLUSH);

  if (thirsty) {
    gfx->drawLine(110, 208, 120, 202, C_EYE);
    gfx->drawLine(120, 202, 130, 208, C_EYE);
    gfx->drawLine(110, 209, 120, 203, C_EYE);
    gfx->drawLine(120, 203, 130, 209, C_EYE);
  } else if (mood == MOOD_OK) {
    gfx->drawFastHLine(110, 204, 20, C_EYE);
  } else {
    gfx->drawCircle(120, 198, 10, C_EYE);
    gfx->fillRect(110, 188, 20, 10, C_POT);
  }

  gfx->setTextColor(C_WHITE);
  gfx->setTextSize(2);
  const char *label = thirsty ? "thirsty!" : (mood == MOOD_OK ? "a sip?" : "happy");
  int16_t x1, y1;
  uint16_t tw, th;
  gfx->getTextBounds(label, 0, 0, &x1, &y1, &tw, &th);
  gfx->setCursor(CX - (int)tw / 2, 28);
  gfx->print(label);

  gfx->setTextSize(1);
  gfx->setCursor(102, 220);
  gfx->printf("%d%% wet", percent);

  if (gfx == canvas) canvas->flush();
}
