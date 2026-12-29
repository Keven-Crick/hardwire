#include "face.h"
#include <math.h>

static inline uint16_t rgb565(uint8_t r, uint8_t g, uint8_t b) {
  return ((uint16_t)(r & 0xF8) << 8) |
         ((uint16_t)(g & 0xFC) << 3) |
         ((uint16_t)(b >> 3));
}

// Pastel palette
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

static const uint16_t COL_RING_BG     = rgb565(210, 220, 214);
static const uint16_t COL_RING_GREEN  = rgb565(64, 198, 118);
static const uint16_t COL_RING_MINT   = rgb565(46, 196, 166);
static const uint16_t COL_RING_AMBER  = rgb565(244, 172, 48);
static const uint16_t COL_RING_CORAL  = rgb565(242, 92, 84);

static const uint16_t COL_LEAF_LUSH   = rgb565(62, 194, 96);
static const uint16_t COL_LEAF_OK     = rgb565(82, 186, 98);
static const uint16_t COL_LEAF_DRY    = rgb565(184, 176, 72);
static const uint16_t COL_LEAF_WILT   = rgb565(178, 140, 74);
static const uint16_t COL_STEM        = rgb565(76, 138, 72);

static void drawThickArc(GFXcanvas16 &gfx, int cx, int cy, int r, int thickness,
                         float startDeg, float endDeg, uint16_t color) {
  if (endDeg <= startDeg) return;
  float step = 2.0f;
  int halfT = thickness / 2;
  for (float deg = startDeg; deg <= endDeg; deg += step) {
    float rad = (deg - 90.0f) * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + (int)lroundf(sinf(rad) * r);
    gfx.fillCircle(x, y, halfT, color);
  }
}

static void drawWaterDrop(GFXcanvas16 &gfx, int cx, int cy, int r, uint16_t color) {
  // Bottom round bulb
  gfx.fillCircle(cx, cy + r / 2, r, color);
  // Pointed top
  gfx.fillTriangle(cx - r, cy + r / 3, cx + r, cy + r / 3, cx, cy - r - r / 3, color);
  // Glossy shine
  gfx.fillCircle(cx - r / 3, cy + r / 3, max(1, r / 3), COL_DROP_LIGHT);
}

static void drawHeart(GFXcanvas16 &gfx, int cx, int cy, int s, uint16_t color) {
  int r = max(2, s / 2);
  gfx.fillCircle(cx - r, cy - r / 3, r, color);
  gfx.fillCircle(cx + r, cy - r / 3, r, color);
  gfx.fillTriangle(cx - 2 * r, cy, cx + 2 * r, cy, cx, cy + 2 * r + 1, color);
}

static void drawSparkle(GFXcanvas16 &gfx, int cx, int cy, int r, uint16_t color) {
  gfx.drawFastHLine(cx - r, cy, 2 * r + 1, color);
  gfx.drawFastVLine(cx, cy - r, 2 * r + 1, color);
  gfx.fillCircle(cx, cy, max(1, r / 3), color);
}

static void drawFilledEllipse(GFXcanvas16 &gfx, int cx, int cy, int rx, int ry, uint16_t color) {
  for (int dy = -ry; dy <= ry; dy++) {
    float ny = (float)dy / (float)ry;
    int dx = (int)lroundf(rx * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
    gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, color);
  }
}

static void drawSprout(GFXcanvas16 &gfx, PlantMood mood, float phase) {
  int baseX = 120;
  int baseY = 56;
  float sway = sinf(phase) * (mood == PlantMood::THIRSTY ? 1.5f : 4.0f);
  int droop = (mood == PlantMood::THIRSTY) ? 8 : (mood == PlantMood::DRYING ? 3 : 0);

  uint16_t leafCol = COL_LEAF_OK;
  if (mood == PlantMood::ECSTATIC || mood == PlantMood::PETTED) leafCol = COL_LEAF_LUSH;
  else if (mood == PlantMood::DRYING) leafCol = COL_LEAF_DRY;
  else if (mood == PlantMood::THIRSTY) leafCol = COL_LEAF_WILT;

  int tipX = baseX + (int)lroundf(sway);
  int tipY = baseY - 16 + droop / 2;

  // Stem (thick)
  for (int dx = -1; dx <= 1; dx++) {
    gfx.drawLine(baseX + dx, baseY, tipX + dx, tipY, COL_STEM);
  }
  // Tiny soil/head base arc
  gfx.fillCircle(baseX, baseY + 1, 3, COL_STEM);

  // Left leaf
  int lx = tipX - 13;
  int ly = tipY - 3 + droop;
  drawFilledEllipse(gfx, lx, ly, 12, 6, leafCol);
  gfx.drawLine(tipX, tipY, lx - 5, ly + (droop > 0 ? 1 : -1), COL_STEM);

  // Right leaf
  int rx = tipX + 13;
  int ry = tipY - 5 + droop;
  drawFilledEllipse(gfx, rx, ry, 12, 6, leafCol);
  gfx.drawLine(tipX, tipY, rx + 5, ry + (droop > 0 ? 1 : -1), COL_STEM);
}

static void drawHappyArcEye(GFXcanvas16 &gfx, int cx, int cy, int r) {
  // Cute upward '^' arch eye
  for (int deg = -155; deg <= -25; deg += 4) {
    float rad = deg * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + (int)lroundf(sinf(rad) * r);
    gfx.fillCircle(x, y, 3, COL_INK);
  }
}

static void drawGlossyEye(GFXcanvas16 &gfx, int cx, int cy, int r, int lookX, int lookY, bool teary) {
  // Main dark iris
  gfx.fillCircle(cx, cy, r, COL_INK);
  // Big white catchlight
  gfx.fillCircle(cx - r / 3 + lookX, cy - r / 3 + lookY, max(3, r / 3), COL_WHITE);
  // Tiny secondary sparkle
  gfx.fillCircle(cx + r / 3 + lookX, cy + r / 4 + lookY, max(1, r / 6), COL_WHITE);

  if (teary) {
    // Shimmering tear pool at the bottom of the eye
    drawFilledEllipse(gfx, cx, cy + r - 3, r - 3, 4, COL_DROP_LIGHT);
    drawFilledEllipse(gfx, cx, cy + r - 1, r - 4, 3, COL_DROP);
  }
}

static void drawSmileMouth(GFXcanvas16 &gfx, int cx, int cy, int r, bool openHappy) {
  if (openHappy) {
    // Cute open 'D' happy smile
    for (int dy = 0; dy <= r; dy++) {
      float ny = (float)dy / (float)r;
      int dx = (int)lroundf(r * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
      gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, COL_INK);
    }
    // Pink tongue/inside
    for (int dy = 4; dy <= r - 3; dy++) {
      float ny = (float)dy / (float)r;
      int dx = (int)lroundf((r - 3) * sqrtf(fmaxf(0.0f, 1.0f - ny * ny)));
      if (dx > 0) gfx.drawFastHLine(cx - dx, cy + dy, 2 * dx + 1, COL_MOUTH_IN);
    }
  } else {
    // Gentle curved smile
    for (int deg = 20; deg <= 160; deg += 5) {
      float rad = deg * 0.0174532925f;
      int x = cx + (int)lroundf(cosf(rad) * r);
      int y = cy + (int)lroundf(sinf(rad) * (r * 0.7f));
      gfx.fillCircle(x, y, 2, COL_INK);
    }
  }
}

static void drawSadMouth(GFXcanvas16 &gfx, int cx, int cy, int r, float phase) {
  int wobble = (int)lroundf(sinf(phase * 3.0f) * 1.5f);
  for (int deg = 200; deg <= 340; deg += 5) {
    float rad = deg * 0.0174532925f;
    int x = cx + (int)lroundf(cosf(rad) * r);
    int y = cy + 12 + wobble + (int)lroundf(sinf(rad) * (r * 0.65f));
    gfx.fillCircle(x, y, 2, COL_INK);
  }
}

static void drawWavyMouth(GFXcanvas16 &gfx, int cx, int cy, int halfW) {
  for (int dx = -halfW; dx <= halfW; dx += 2) {
    int dy = (int)lroundf(sinf((float)dx * 0.35f) * 2.5f);
    gfx.fillCircle(cx + dx, cy + dy, 2, COL_INK);
  }
}

static void drawCenteredText(GFXcanvas16 &gfx, const char *txt, int y, uint8_t size, uint16_t color) {
  gfx.setTextSize(size);
  gfx.setTextColor(color);
  int16_t x1, y1;
  uint16_t w, h;
  gfx.getTextBounds(txt, 0, y, &x1, &y1, &w, &h);
  gfx.setCursor(120 - (int)w / 2, y);
  gfx.print(txt);
}

void drawPlantFace(GFXcanvas16 &gfx, const FaceState &st) {
  uint16_t bg = COL_BG_HAPPY;
  uint16_t ringCol = COL_RING_GREEN;
  const char *label = "FEELING GOOD";

  switch (st.mood) {
    case PlantMood::ECSTATIC:
      bg = COL_BG_ECSTATIC;
      ringCol = COL_RING_MINT;
      label = st.justWatered ? "YUM! WATER!" : "SO HAPPY!";
      break;
    case PlantMood::HAPPY:
      bg = COL_BG_HAPPY;
      ringCol = COL_RING_GREEN;
      label = "FEELING GOOD";
      break;
    case PlantMood::DRYING:
      bg = COL_BG_DRYING;
      ringCol = COL_RING_AMBER;
      label = "A BIT DRY...";
      break;
    case PlantMood::THIRSTY:
      bg = COL_BG_THIRSTY;
      ringCol = COL_RING_CORAL;
      label = "WATER ME!";
      break;
    case PlantMood::PETTED:
      bg = COL_BG_PETTED;
      ringCol = COL_HEART;
      label = "THANK YOU!";
      break;
  }

  gfx.fillScreen(bg);

  // Outer moisture gauge ring (arc from 210 deg to 510 deg = 300 deg sweep around top/sides)
  // Actually a full 360-degree ring starting from top (0 deg) looks super clean on a round screen!
  drawThickArc(gfx, 120, 120, 112, 8, 0.0f, 360.0f, COL_RING_BG);
  float pctAngle = (float)constrain(st.moisturePct, 0, 100) * 3.6f;
  if (pctAngle > 1.0f) {
    drawThickArc(gfx, 120, 120, 112, 8, 0.0f, pctAngle, ringCol);
  }

  // Cute sprout on top
  drawSprout(gfx, st.mood, st.phase);

  // Eyes position
  int leftEyeX = 80;
  int rightEyeX = 160;
  int eyeY = 112;
  int eyeR = 17;

  // Blush cheeks
  uint16_t blushCol = (st.mood == PlantMood::PETTED || st.mood == PlantMood::ECSTATIC)
                          ? COL_BLUSH_DEEP
                          : COL_BLUSH;
  if (st.mood != PlantMood::THIRSTY) {
    drawFilledEllipse(gfx, leftEyeX - 14, eyeY + 22, 13, 7, blushCol);
    drawFilledEllipse(gfx, rightEyeX + 14, eyeY + 22, 13, 7, blushCol);
  }

  // Draw eyes based on mood & blink
  if (st.mood == PlantMood::PETTED || st.mood == PlantMood::ECSTATIC) {
    drawHappyArcEye(gfx, leftEyeX, eyeY + 6, 16);
    drawHappyArcEye(gfx, rightEyeX, eyeY + 6, 16);
  } else if (st.blinking) {
    // Gentle closed blink line
    gfx.fillRoundRect(leftEyeX - 15, eyeY - 2, 30, 5, 2, COL_INK);
    gfx.fillRoundRect(rightEyeX - 15, eyeY - 2, 30, 5, 2, COL_INK);
  } else if (st.mood == PlantMood::HAPPY) {
    int bob = (int)lroundf(sinf(st.phase) * 1.5f);
    drawGlossyEye(gfx, leftEyeX, eyeY + bob, eyeR, 0, 0, false);
    drawGlossyEye(gfx, rightEyeX, eyeY + bob, eyeR, 0, 0, false);
  } else if (st.mood == PlantMood::DRYING) {
    drawGlossyEye(gfx, leftEyeX, eyeY, eyeR - 1, 2, -2, false);
    drawGlossyEye(gfx, rightEyeX, eyeY, eyeR - 1, 2, -2, false);
    // Worried little eyebrows
    gfx.drawLine(leftEyeX - 12, eyeY - 22, leftEyeX + 6, eyeY - 27, COL_INK);
    gfx.drawLine(leftEyeX - 12, eyeY - 21, leftEyeX + 6, eyeY - 26, COL_INK);
    gfx.drawLine(rightEyeX - 6, eyeY - 27, rightEyeX + 12, eyeY - 22, COL_INK);
    gfx.drawLine(rightEyeX - 6, eyeY - 26, rightEyeX + 12, eyeY - 21, COL_INK);
    // Cute sweat drop
    int dropBob = (int)lroundf(sinf(st.phase * 2.0f) * 2.0f);
    drawWaterDrop(gfx, 188, 78 + dropBob, 7, COL_DROP);
  } else { // THIRSTY
    drawGlossyEye(gfx, leftEyeX, eyeY, eyeR, 0, 1, true);
    drawGlossyEye(gfx, rightEyeX, eyeY, eyeR, 0, 1, true);
    // Sad angled eyebrows
    for (int t = 0; t < 2; t++) {
      gfx.drawLine(leftEyeX - 14, eyeY - 20 + t, leftEyeX + 8, eyeY - 27 + t, COL_INK);
      gfx.drawLine(rightEyeX - 8, eyeY - 27 + t, rightEyeX + 14, eyeY - 20 + t, COL_INK);
    }
    // Animated falling teardrops
    float t1 = fmodf(st.phase, 6.28318f) / 6.28318f;
    int tearY1 = eyeY + 18 + (int)(t1 * 28.0f);
    drawWaterDrop(gfx, leftEyeX - 6, tearY1, 5, COL_DROP);

    float t2 = fmodf(st.phase + 3.14159f, 6.28318f) / 6.28318f;
    int tearY2 = eyeY + 18 + (int)(t2 * 28.0f);
    drawWaterDrop(gfx, rightEyeX + 6, tearY2, 5, COL_DROP);

    // Pulsing water drop reminder near upper right
    int dropR = 7 + (int)lroundf(sinf(st.phase * 2.5f) * 1.5f);
    drawWaterDrop(gfx, 186, 74, dropR, COL_DROP);
  }

  // Mouth
  int mouthY = 142;
  if (st.mood == PlantMood::ECSTATIC || st.mood == PlantMood::PETTED) {
    drawSmileMouth(gfx, 120, mouthY - 4, 15, true);
  } else if (st.mood == PlantMood::HAPPY) {
    drawSmileMouth(gfx, 120, mouthY - 4, 13, false);
  } else if (st.mood == PlantMood::DRYING) {
    drawWavyMouth(gfx, 120, mouthY + 4, 12);
  } else {
    drawSadMouth(gfx, 120, mouthY + 2, 13, st.phase);
  }

  // Floating hearts / sparkles for joyful states
  if (st.mood == PlantMood::PETTED || st.justWatered) {
    int dy1 = (int)lroundf(sinf(st.phase * 2.0f) * 4.0f);
    int dy2 = (int)lroundf(cosf(st.phase * 2.0f) * 4.0f);
    drawHeart(gfx, 52, 76 + dy1, 8, COL_HEART);
    drawHeart(gfx, 188, 72 + dy2, 8, COL_HEART);
    drawSparkle(gfx, 174, 54, 6, COL_SPARKLE);
  } else if (st.mood == PlantMood::ECSTATIC) {
    int sp = 5 + (int)lroundf(sinf(st.phase * 2.0f) * 2.0f);
    drawSparkle(gfx, 54, 78, sp, COL_SPARKLE);
    drawSparkle(gfx, 186, 76, sp, COL_SPARKLE);
  }

  // Bottom status text
  drawCenteredText(gfx, label, 172, 2, COL_INK);

  // Moisture percentage pill
  char pctBuf[16];
  snprintf(pctBuf, sizeof(pctBuf), "%d%%", constrain(st.moisturePct, 0, 100));
  drawCenteredText(gfx, pctBuf, 196, 2, ringCol);

  // Subtle snooze badge when alert chime is muted
  if (st.snoozed && st.mood == PlantMood::THIRSTY) {
    drawCenteredText(gfx, "zZz", 62, 1, COL_INK);
  }
}
