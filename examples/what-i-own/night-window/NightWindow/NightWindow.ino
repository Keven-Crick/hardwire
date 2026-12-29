#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

constexpr int screenWidth = 128;
constexpr int screenHeight = 64;
constexpr int frameMs = 40;
constexpr int debounceMs = 25;

Adafruit_SSD1306 oled(screenWidth, screenHeight, &Wire, -1);

bool breathing = false;
bool buttonSample = HIGH;
bool buttonStable = HIGH;
unsigned long buttonChangedAt = 0;
unsigned long lastFrame = 0;
float phase = 0;
bool displayReady = false;

struct Star {
  uint8_t x;
  uint8_t y;
};

constexpr Star stars[] = {
  {9, 19}, {15, 10}, {24, 27}, {31, 14}, {39, 20}, {45, 9},
  {54, 29}, {64, 12}, {72, 22}, {81, 8}, {109, 13}, {117, 24}
};

void drawSpark(int x, int y) {
  oled.drawFastHLine(x - 2, y, 5, SSD1306_WHITE);
  oled.drawFastVLine(x, y - 2, 5, SSD1306_WHITE);
}

void drawLandscape() {
  for (unsigned int i = 0; i < sizeof(stars) / sizeof(stars[0]); ++i) {
    const Star &star = stars[i];
    if (static_cast<unsigned int>(phase * 24) % 12 == i) {
      drawSpark(star.x, star.y);
    } else {
      oled.drawPixel(star.x, star.y, SSD1306_WHITE);
    }
  }

  oled.fillCircle(96, 19, 9, SSD1306_WHITE);
  oled.fillCircle(100, 15, 8, SSD1306_BLACK);

  oled.drawLine(0, 44, 23, 33, SSD1306_WHITE);
  oled.drawLine(23, 33, 45, 43, SSD1306_WHITE);
  oled.drawLine(32, 43, 58, 30, SSD1306_WHITE);
  oled.drawLine(58, 30, 82, 43, SSD1306_WHITE);
  oled.drawLine(74, 43, 103, 34, SSD1306_WHITE);
  oled.drawLine(103, 34, 127, 44, SSD1306_WHITE);
  oled.drawFastHLine(0, 46, 128, SSD1306_WHITE);

  const int shimmer = roundf(4 * sinf(TWO_PI * phase));
  oled.drawFastHLine(89 + shimmer, 49, 14, SSD1306_WHITE);
  oled.drawFastHLine(81 - shimmer, 54, 28, SSD1306_WHITE);
  oled.drawFastHLine(95 + shimmer, 59, 18, SSD1306_WHITE);
  oled.drawFastHLine(11, 55, 15, SSD1306_WHITE);
  oled.drawFastHLine(32, 51, 11, SSD1306_WHITE);
  oled.drawFastHLine(49, 60, 15, SSD1306_WHITE);
}

void drawBreathing() {
  const bool inhale = phase < 0.4f;
  const float progress = inhale ? phase / 0.4f : (1.0f - phase) / 0.6f;
  const float eased = (1.0f - cosf(PI * progress)) * 0.5f;
  const int radius = 7 + roundf(14 * eased);

  oled.drawCircle(64, 25, 22, SSD1306_WHITE);
  oled.fillCircle(64, 25, radius, SSD1306_WHITE);

  oled.setCursor(inhale ? 43 : 40, 53);
  oled.print(inhale ? "INHALE" : "EXHALE");
  oled.drawFastHLine(7, 57, 24, SSD1306_WHITE);
  oled.drawFastHLine(97, 57, 24, SSD1306_WHITE);
}

bool beginDisplay(uint8_t address) {
  Wire.beginTransmission(address);
  return Wire.endTransmission() == 0 &&
         oled.begin(SSD1306_SWITCHCAPVCC, address, false, false);
}

void setup() {
  Serial.begin(115200);
  pinMode(D3, INPUT_PULLUP);
  analogReadResolution(12);
  Wire.begin(D4, D5);
  displayReady = beginDisplay(0x3C) || beginDisplay(0x3D);
  oled.setTextColor(SSD1306_WHITE);
  lastFrame = millis();
  Serial.println(displayReady ? "Night Window: landscape" : "Night Window: OLED unavailable");
}

void loop() {
  const unsigned long now = millis();
  const bool reading = digitalRead(D3);
  if (reading != buttonSample) {
    buttonSample = reading;
    buttonChangedAt = now;
  }
  if (reading != buttonStable && now - buttonChangedAt >= debounceMs) {
    buttonStable = reading;
    if (buttonStable == LOW) {
      breathing = !breathing;
      phase = 0;
      lastFrame = now;
      Serial.println(breathing ? "Night Window: breathing" : "Night Window: landscape");
    }
  }

  const unsigned long elapsed = now - lastFrame;
  if (!displayReady || elapsed < frameMs) return;

  lastFrame = now;
  const float knob = analogRead(D1) / 4095.0f;
  const float period = breathing ? 12000 - 5000 * knob : 9000 - 6500 * knob;
  phase = fmodf(phase + elapsed / period, 1.0f);

  oled.clearDisplay();
  if (breathing) {
    drawBreathing();
  } else {
    drawLandscape();
  }
  oled.display();
}
