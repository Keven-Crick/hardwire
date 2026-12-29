#include "face_amoled.h"
#include <math.h>

static inline uint16_t rgb565(uint8_t r, uint8_t g, uint8_t b) {
  return ((uint16_t)(r & 0xF8) << 8) |
         ((uint16_t)(g & 0xFC) << 3) |
         ((uint16_t)(b >> 3));
}

// AMOLED outer dark theme + pastel face palette
static const uint16_t COL_OUTER_BG    = rgb565(12, 16, 15);
static const uint16_t COL_PILL_BG     = rgb565(30, 38, 36);
static const uint16_t COL_PILL_TXT    = rgb565(190, 212, 202);
static const uint16_t COL_TRACK_BG    = rgb565(36, 44, 42);

static const uint16_t COL_BG_ECSTATIC = rgb565(214, 249, 224);
static const uint16_t COL_BG_HAPPY    = rgb565(228, 250, 238);
static const uint16_t COL_BG_DRYING   = rgb565(255, 244, 212);
static const uint16_t COL_BG_THIRSTY  = rgb565(255, 224, 218);
static const uint16_t COL_BG_PETTED   = rgb565(255, 232, 242);

static const uint16_t COL_INK         = rgb565(62, 46, 42);
static const uint16_t COL_WHITE       = rgb565(255, 255, 255);
static const uint16_t COL_BLUSH       = rgb565(255, 152, 174);
static const uint16_t COL_BLUSH_DEEP  = rgb565(255, 118, 152);
static const uint16_t COL_MOUTH_IN    = rgb565(242, 116, 128);
static const uint16_t COL_HEART       = rgb565(255, 96, 136);
static const uint16_t COL_DROP        = rgb565(74, 178, 255);
static const uint16_t COL_DROP_LIGHT  = rgb565(190, 236, 255);
static const uint16_t COL_SPARKLE     = rgb565(255, 206, 68);

static const uint16_t COL_RING_BG     = rgb565(42, 52, 48);
static const uint16_t COL_RING_GREEN  = rgb565(64, 208, 124);
static const uint16_t COL_RING_MINT   = rgb565(46, 204, 174);
static const uint16_t COL_RING_AMBER  = rgb565(246, 178, 52);
static const uint16_t COL_RING_CORAL  = rgb565(246, 94, 86);

static const uint16_t COL_LEAF_LUSH   = rgb565(56, 198, 94);
static const uint16_t COL_LEAF_OK     = rgb565(78, 188, 96);
static const uint16_t COL_LEAF_DRY    = rgb565(184, 176, 72);
static const uint16_t COL_LEAF_WILT   = rgb565(178, 140, 74);
static const uint16_t COL_STEM        = rgb565(74, 138, 70);

static void drawThickArc(Arduino_Canvas &gfx, int cx, int cy, int r, int thickness,
                         float startDeg, float endDeg, uint16_t color) {
  if (endDeg <= startDeg) return;
  float step = 1.8f;
  int halfT = thickness / 2;
  for (float deg = startDeg; deg <= endDeg; deg += step) {
    float rad = (deg - 90.0f) * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + (int)lroundf(sinf(rad) * r);
    gfx.fillCircle(x, y, halfT, color);
  }
}

static void drawFilledEllipse(Arduino_Canvas &gfx, int cx, int cy, int rx, int ry, uint16_t color) {
  for (int dy = -ry; dy <= ry; dy++) {
    float ny = (float)dy / (float)ry;
    int dx = (int)lroundf(rx * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
    gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, color);
  }
}

static void drawWaterDrop(Arduino_Canvas &gfx, int cx, int cy, int r, uint16_t color) {
  gfx.fillCircle(cx, cy + r / 2, r, color);
  gfx.fillTriangle(cx - r, cy + r / 3, cx + r, cy + r / 3, cx, cy - r - r / 3, color);
  gfx.fillCircle(cx - r / 3, cy + r / 3, max(2, r / 3), COL_DROP_LIGHT);
}

static void drawHeart(Arduino_Canvas &gfx, int cx, int cy, int s, uint16_t color) {
  int r = max(3, s / 2);
  gfx.fillCircle(cx - r, cy - r / 3, r, color);
  gfx.fillCircle(cx + r, cy - r / 3, r, color);
  gfx.fillTriangle(cx - 2 * r, cy, cx + 2 * r, cy, cx, cy + 2 * r + 1, color);
}

static void drawSparkle(Arduino_Canvas &gfx, int cx, int cy, int r, uint16_t color) {
  gfx.fillRect(cx - r, cy - 1, 2 * r + 1, 3, color);
  gfx.fillRect(cx - 1, cy - r, 3, 2 * r + 1, color);
  gfx.fillCircle(cx, cy, max(2, r / 3), color);
}

static void drawSprout(Arduino_Canvas &gfx, int cx, int baseY, PlantMood mood, float phase) {
  float sway = sinf(phase) * (mood == PlantMood::THIRSTY ? 2.0f : 5.5f);
  int droop = (mood == PlantMood::THIRSTY) ? 11 : (mood == PlantMood::DRYING ? 4 : 0);

  uint16_t leafCol = COL_LEAF_OK;
  if (mood == PlantMood::ECSTATIC || mood == PlantMood::PETTED) leafCol = COL_LEAF_LUSH;
  else if (mood == PlantMood::DRYING) leafCol = COL_LEAF_DRY;
  else if (mood == PlantMood::THIRSTY) leafCol = COL_LEAF_WILT;

  int tipX = cx + (int)lroundf(sway);
  int tipY = baseY - 22 + droop / 2;

  for (int dx = -2; dx <= 2; dx++) {
    gfx.drawLine(cx + dx, baseY, tipX + dx, tipY, COL_STEM);
  }
  gfx.fillCircle(cx, baseY + 1, 4, COL_STEM);

  int lx = tipX - 18;
  int ly = tipY - 4 + droop;
  drawFilledEllipse(gfx, lx, ly, 17, 8, leafCol);
  gfx.drawLine(tipX, tipY, lx - 7, ly + (droop > 0 ? 1 : -1), COL_STEM);

  int rx = tipX + 18;
  int ry = tipY - 6 + droop;
  drawFilledEllipse(gfx, rx, ry, 17, 8, leafCol);
  gfx.drawLine(tipX, tipY, rx + 7, ry + (droop > 0 ? 1 : -1), COL_STEM);
}

static void drawHappyArcEye(Arduino_Canvas &gfx, int cx, int cy, int r) {
  for (int deg = -155; deg <= -25; deg += 3) {
    float rad = deg * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + (int)lroundf(sinf(rad) * r);
    gfx.fillCircle(x, y, 4, COL_INK);
  }
}

static void drawGlossyEye(Arduino_Canvas &gfx, int cx, int cy, int r, int lookX, int lookY, bool teary) {
  gfx.fillCircle(cx, cy, r, COL_INK);
  gfx.fillCircle(cx - r / 3 + lookX, cy - r / 3 + lookY, max(4, r / 3), COL_WHITE);
  gfx.fillCircle(cx + r / 3 + lookX, cy + r / 4 + lookY, max(2, r / 6), COL_WHITE);

  if (teary) {
    drawFilledEllipse(gfx, cx, cy + r - 4, r - 4, 5, COL_DROP_LIGHT);
    drawFilledEllipse(gfx, cx, cy + r - 1, r - 5, 4, COL_DROP);
  }
}

static void drawSmileMouth(Arduino_Canvas &gfx, int cx, int cy, int r, bool openHappy) {
  if (openHappy) {
    for (int dy = 0; dy <= r; dy++) {
      float ny = (float)dy / (float)r;
      int dx = (int)lroundf(r * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
      gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, COL_INK);
    }
    for (int dy = 5; dy <= r - 4; dy++) {
      float ny = (float)dy / (float)r;
      int dx = (int)lroundf((r - 4) * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
      if (dx > 0) gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, COL_MOUTH_IN);
    }
  } else {
    for (int deg = 20; deg <= 160; deg += 4) {
      float rad = deg * 0.0174532925f;
      int x = cx + (int)lroundf(cosf(rad) * r);
      int y = cy + (int)lroundf(sinf(rad) * (r * 0.7f));
      gfx.fillCircle(x, y, 3, COL_INK);
    }
  }
}

static void drawSadMouth(Arduino_Canvas &gfx, int cx, int cy, int r, float phase) {
  int wobble = (int)lroundf(sinf(phase * 3.0f) * 2.0f);
  for (int deg = 200; deg <= 340; deg += 4) {
    float rad = deg * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + 16 + wobble + (int)lroundf(sinf(rad) * (r * 0.65f));
    gfx.fillCircle(x, y, 3, COL_INK);
  }
}

static void drawWavyMouth(Arduino_Canvas &gfx, int cx, int cy, int halfW) {
  for (int dx = -halfW; dx <= halfW; dx += 2) {
    int dy = (int)lroundf(sinf((float)dx * 0.28f) * 3.5f);
    gfx.fillCircle(cx + dx, cy + dy, 3, COL_INK);
  }
}

static void drawCenteredText(Arduino_Canvas &gfx, const char *txt, int cx, int y, uint8_t size, uint16_t color) {
  gfx.setTextSize(size);
  gfx.setTextColor(color);
  int16_t x1, y1;
  uint16_t w, h;
  gfx.getTextBounds(txt, 0, y, &x1, &y1, &w, &h);
  gfx.setCursor(cx - (int)w / 2, y);
  gfx.print(txt);
}

void drawAmoledSprout(Arduino_Canvas &gfx, const AmoledFaceState &st) {
  const int W = 368;
  const int CX = W / 2; // 184
  const int CY = 208;

  uint16_t faceBg = COL_BG_HAPPY;
  uint16_t ringCol = COL_RING_GREEN;
  const char *label = "FEELING GOOD";

  switch (st.mood) {
    case PlantMood::ECSTATIC:
      faceBg = COL_BG_ECSTATIC;
      ringCol = COL_RING_MINT;
      label = st.justWatered ? "YUM! WATER!" : "SO HAPPY!";
      break;
    case PlantMood::HAPPY:
      faceBg = COL_BG_HAPPY;
      ringCol = COL_RING_GREEN;
      label = "FEELING GOOD";
      break;
    case PlantMood::DRYING:
      faceBg = COL_BG_DRYING;
      ringCol = COL_RING_AMBER;
      label = "A BIT DRY...";
      break;
    case PlantMood::THIRSTY:
      faceBg = COL_BG_THIRSTY;
      ringCol = COL_RING_CORAL;
      label = "WATER ME!";
      break;
    case PlantMood::PETTED:
      faceBg = COL_BG_PETTED;
      ringCol = COL_HEART;
      label = "THANK YOU!";
      break;
  }

  gfx.fillScreen(COL_OUTER_BG);

  // Top mode pill (tappable: y 12..44, x 92..276)
  gfx.fillRoundRect(92, 12, 184, 32, 16, COL_PILL_BG);
  drawCenteredText(gfx, st.demoMode ? "TOUCH DEMO" : "SOIL GPIO17", CX, 21, 2, COL_PILL_TXT);

  // Outer moisture gauge ring
  drawThickArc(gfx, CX, CY, 152, 10, 0.0f, 360.0f, COL_RING_BG);
  float pctAngle = (float)constrain(st.moisturePct, 0, 100) * 3.6f;
  if (pctAngle > 1.0f) {
    drawThickArc(gfx, CX, CY, 152, 10, 0.0f, pctAngle, ringCol);
  }

  // Pastel medallion face
  gfx.fillCircle(CX, CY, 140, faceBg);

  // Cute sprout on top
  drawSprout(gfx, CX, CY - 82, st.mood, st.phase);

  // Eyes
  int leftEyeX = CX - 52;
  int rightEyeX = CX + 52;
  int eyeY = CY - 12;
  int eyeR = 22;

  // Rosy cheeks
  uint16_t blushCol = (st.mood == PlantMood::PETTED || st.mood == PlantMood::ECSTATIC)
                          ? COL_BLUSH_DEEP
                          : COL_BLUSH;
  if (st.mood != PlantMood::THIRSTY) {
    drawFilledEllipse(gfx, leftEyeX - 18, eyeY + 28, 17, 9, blushCol);
    drawFilledEllipse(gfx, rightEyeX + 18, eyeY + 28, 17, 9, blushCol);
  }

  if (st.mood == PlantMood::PETTED || st.mood == PlantMood::ECSTATIC) {
    drawHappyArcEye(gfx, leftEyeX, eyeY + 8, 21);
    drawHappyArcEye(gfx, rightEyeX, eyeY + 8, 21);
  } else if (st.blinking) {
    gfx.fillRoundRect(leftEyeX - 20, eyeY - 3, 40, 6, 3, COL_INK);
    gfx.fillRoundRect(rightEyeX - 20, eyeY - 3, 40, 6, 3, COL_INK);
  } else if (st.mood == PlantMood::HAPPY) {
    int bob = (int)lroundf(sinf(st.phase) * 2.0f);
    drawGlossyEye(gfx, leftEyeX, eyeY + bob, eyeR, 0, 0, false);
    drawGlossyEye(gfx, rightEyeX, eyeY + bob, eyeR, 0, 0, false);
  } else if (st.mood == PlantMood::DRYING) {
    drawGlossyEye(gfx, leftEyeX, eyeY, eyeR - 1, 3, -3, false);
    drawGlossyEye(gfx, rightEyeX, eyeY, eyeR - 1, 3, -3, false);
    // Worried eyebrows
    for (int t = 0; t < 3; t++) {
      gfx.drawLine(leftEyeX - 16, eyeY - 28 + t, leftEyeX + 8, eyeY - 35 + t, COL_INK);
      gfx.drawLine(rightEyeX - 8, eyeY - 35 + t, rightEyeX + 16, eyeY - 28 + t, COL_INK);
    }
    int dropBob = (int)lroundf(sinf(st.phase * 2.0f) * 3.0f);
    drawWaterDrop(gfx, CX + 90, CY - 58 + dropBob, 9, COL_DROP);
  } else { // THIRSTY
    drawGlossyEye(gfx, leftEyeX, eyeY, eyeR, 0, 2, true);
    drawGlossyEye(gfx, rightEyeX, eyeY, eyeR, 0, 2, true);
    for (int t = 0; t < 3; t++) {
      gfx.drawLine(leftEyeX - 18, eyeY - 26 + t, leftEyeX + 10, eyeY - 35 + t, COL_INK);
      gfx.drawLine(rightEyeX - 10, eyeY - 35 + t, rightEyeX + 18, eyeY - 26 + t, COL_INK);
    }
    float t1 = fmodf(st.phase, 6.28318f) / 6.28318f;
    int tearY1 = eyeY + 24 + (int)(t1 * 36.0f);
    drawWaterDrop(gfx, leftEyeX - 8, tearY1, 6, COL_DROP);

    float t2 = fmodf(st.phase + 3.14159f, 6.28318f) / 6.28318f;
    int tearY2 = eyeY + 24 + (int)(t2 * 36.0f);
    drawWaterDrop(gfx, rightEyeX + 8, tearY2, 6, COL_DROP);

    int dropR = 9 + (int)lroundf(sinf(st.phase * 2.5f) * 2.0f);
    drawWaterDrop(gfx, CX + 88, CY - 62, dropR, COL_DROP);
  }

  // Mouth
  int mouthY = CY + 28;
  if (st.mood == PlantMood::ECSTATIC || st.mood == PlantMood::PETTED) {
    drawSmileMouth(gfx, CX, mouthY - 5, 20, true);
  } else if (st.mood == PlantMood::HAPPY) {
    drawSmileMouth(gfx, CX, mouthY - 5, 17, false);
  } else if (st.mood == PlantMood::DRYING) {
    drawWavyMouth(gfx, CX, mouthY + 6, 16);
  } else {
    drawSadMouth(gfx, CX, mouthY + 2, 17, st.phase);
  }

  // Hearts / sparkles
  if (st.mood == PlantMood::PETTED || st.justWatered) {
    int dy1 = (int)lroundf(sinf(st.phase * 2.0f) * 5.0f);
    int dy2 = (int)lroundf(cosf(st.phase * 2.0f) * 5.0f);
    drawHeart(gfx, CX - 92, CY - 58 + dy1, 10, COL_HEART);
    drawHeart(gfx, CX + 92, CY - 62 + dy2, 10, COL_HEART);
    drawSparkle(gfx, CX + 72, CY - 88, 8, COL_SPARKLE);
  } else if (st.mood == PlantMood::ECSTATIC) {
    int sp = 7 + (int)lroundf(sinf(st.phase * 2.0f) * 2.5f);
    drawSparkle(gfx, CX - 88, CY - 56, sp, COL_SPARKLE);
    drawSparkle(gfx, CX + 88, CY - 60, sp, COL_SPARKLE);
  }

  // Status label & percentage inside medallion
  drawCenteredText(gfx, label, CX, CY + 62, 2, COL_INK);

  char pctBuf[16];
  snprintf(pctBuf, sizeof(pctBuf), "%d%%", constrain(st.moisturePct, 0, 100));
  drawCenteredText(gfx, pctBuf, CX, CY + 92, 3, ringCol);

  // Bottom bar: touch moisture slider (demo mode) or sensor readout (sensor mode)
  if (st.demoMode) {
    drawCenteredText(gfx, "SLIDE MOISTURE  |  TAP FACE", CX, 376, 2, COL_PILL_TXT);

    const int trackX = 34;
    const int trackW = 300;
    const int trackY = 408;
    const int trackH = 14;
    gfx.fillRoundRect(trackX, trackY, trackW, trackH, 7, COL_TRACK_BG);

    int fillW = (trackW * constrain(st.moisturePct, 0, 100)) / 100;
    if (fillW > 8) {
      gfx.fillRoundRect(trackX, trackY, fillW, trackH, 7, ringCol);
    }

    int knobX = trackX + fillW;
    gfx.fillCircle(knobX, trackY + trackH / 2, 13, COL_WHITE);
    gfx.fillCircle(knobX, trackY + trackH / 2, 8, ringCol);
  } else {
    char adcBuf[32];
    snprintf(adcBuf, sizeof(adcBuf), "ADC: %d  (GPIO17)", st.rawAdc);
    drawCenteredText(gfx, adcBuf, CX, 384, 2, COL_PILL_TXT);
    drawCenteredText(gfx, "TAP TOP FOR DEMO", CX, 412, 2, ringCol);
  }
}
