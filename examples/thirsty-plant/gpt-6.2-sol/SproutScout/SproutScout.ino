#include <Adafruit_GFX.h>

#if defined(ARDUINO_XIAO_ESP32S3)
#include <Adafruit_ST7789.h>
#include <SPI.h>
#else
#include <Arduino_GFX_Library.h>
#include <Wire.h>
#include <esp_heap_caps.h>
#endif

constexpr int kScreen = 240;
GFXcanvas16 frame(kScreen, kScreen);

#if defined(ARDUINO_XIAO_ESP32S3)
// Display driver: https://github.com/adafruit/Adafruit-ST7735-Library (MIT).
constexpr int kSoilPin = D1;
constexpr int kDisplayDc = D6;

// Set these from serial readings in watered and dry soil for your own pot.
// This probe's voltage rises as the soil dries.
constexpr int kWetMv = 1250;
constexpr int kDryMv = 2500;
constexpr int kThirstyAt = 32;
constexpr int kRecoveredAt = 42;

Adafruit_ST7789 display(-1, kDisplayDc, -1);
#else
// Waveshare ESP32-S3-Touch-AMOLED-1.8.
// Display driver: https://github.com/moononournation/Arduino_GFX (BSD).
constexpr int kAmoledWidth = 368;
constexpr int kAmoledHeight = 448;
constexpr int kPreviewSize = 360;
constexpr uint8_t kExpander = 0x20;

Arduino_ESP32QSPI displayBus(12, 11, 4, 5, 6, 7);
Arduino_CO5300 co5300(&displayBus, GFX_NOT_DEFINED, 0, kAmoledWidth, kAmoledHeight, 16);
Arduino_SH8601 sh8601(&displayBus, GFX_NOT_DEFINED, 0, kAmoledWidth, kAmoledHeight);
Arduino_OLED* display = nullptr;
uint16_t* previewPixels = nullptr;

int readExpander(uint8_t reg) {
  Wire.beginTransmission(kExpander);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(kExpander, uint8_t{1}) != 1) {
    return -1;
  }
  return Wire.read();
}

void writeExpander(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(kExpander);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

bool initAmoled() {
  Wire.begin(15, 14);
  const int outputs = readExpander(1);
  const int directions = readExpander(3);
  if (outputs >= 0 && directions >= 0) {
    // The expander controls panel reset, panel power and touch reset.
    writeExpander(1, outputs & ~0x07);
    writeExpander(3, directions & ~0x07);
    delay(20);
    writeExpander(1, outputs | 0x07);
    delay(120);
  }

  Wire.beginTransmission(0x38);
  const bool olderPanel = Wire.endTransmission() == 0;
  display = olderPanel ? static_cast<Arduino_OLED*>(&sh8601) : &co5300;
  Serial.printf("Sprout Scout | display=%s\n", olderPanel ? "SH8601" : "CO5300");
  if (!display->begin()) {
    return false;
  }
  display->setBrightness(128);
  display->fillScreen(0);
  previewPixels = static_cast<uint16_t*>(
      heap_caps_malloc(kPreviewSize * kPreviewSize * sizeof(uint16_t), MALLOC_CAP_SPIRAM));
  return previewPixels != nullptr;
}
#endif

constexpr uint16_t rgb(uint8_t r, uint8_t g, uint8_t b) {
  return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
}

constexpr uint16_t kInk = rgb(34, 60, 48);
constexpr uint16_t kGreen = rgb(52, 125, 88);
constexpr uint16_t kBlue = rgb(66, 139, 174);
constexpr uint16_t kPaper = rgb(255, 251, 234);

void centered(const char* text, int y, uint8_t size, uint16_t color) {
  frame.setTextSize(size);
  frame.setTextColor(color);
  frame.setCursor((kScreen - strlen(text) * 6 * size) / 2, y);
  frame.print(text);
}

void sparkle(int x, int y, int r, uint16_t color) {
  frame.fillTriangle(x, y - r, x - 3, y, x + 3, y, color);
  frame.fillTriangle(x, y + r, x - 3, y, x + 3, y, color);
  frame.drawFastHLine(x - r + 1, y, 2 * r - 1, color);
}

void drop(int x, int y, uint16_t color) {
  frame.fillTriangle(x, y - 12, x - 7, y + 1, x + 7, y + 1, color);
  frame.fillCircle(x, y + 2, 7, color);
  frame.fillCircle(x - 2, y + 2, 1, kPaper);
}

void drawSprout(bool thirsty) {
  const uint16_t leaf = thirsty ? rgb(142, 151, 70) : rgb(68, 150, 94);
  const uint16_t lightLeaf = thirsty ? rgb(185, 172, 84) : rgb(113, 179, 100);
  const uint16_t halo = thirsty ? rgb(246, 222, 173) : rgb(225, 239, 193);
  frame.fillCircle(120, 96, 55, halo);

  frame.fillRoundRect(116, thirsty ? 84 : 70, 8, thirsty ? 29 : 43, 4, kGreen);
  if (thirsty) {
    frame.fillTriangle(120, 91, 92, 77, 82, 100, leaf);
    frame.fillCircle(88, 88, 12, leaf);
    frame.fillTriangle(120, 92, 146, 78, 159, 99, lightLeaf);
    frame.fillCircle(150, 88, 12, lightLeaf);
    drop(177, 100, kBlue);
  } else {
    frame.fillTriangle(120, 87, 83, 62, 84, 84, leaf);
    frame.fillCircle(92, 72, 13, leaf);
    frame.fillTriangle(120, 81, 155, 52, 155, 75, lightLeaf);
    frame.fillCircle(144, 64, 13, lightLeaf);
    sparkle(66, 80, 7, kGreen);
    sparkle(176, 66, 8, kGreen);
  }
  frame.fillCircle(62, 112, 2, kGreen);
  frame.fillCircle(172, 123, 2, kGreen);

  frame.fillRoundRect(86, 107, 68, 43, 12, rgb(192, 99, 70));
  frame.fillRoundRect(80, 103, 80, 13, 6, rgb(222, 133, 95));
  frame.fillCircle(107, 126, 3, kInk);
  frame.fillCircle(133, 126, 3, kInk);
  frame.fillCircle(99, 133, 3, rgb(238, 152, 124));
  frame.fillCircle(141, 133, 3, rgb(238, 152, 124));
  if (thirsty) {
    frame.drawCircle(120, 134, 3, kInk);
  } else {
    frame.drawLine(116, 132, 119, 135, kInk);
    frame.drawLine(119, 135, 124, 131, kInk);
  }
}

void drawScreen(bool thirsty, int segments, bool preview) {
  frame.fillScreen(thirsty ? rgb(245, 229, 203) : rgb(223, 237, 209));
  frame.fillRoundRect(7, 7, 226, 226, 19, kPaper);
  frame.drawRoundRect(7, 7, 226, 226, 19, thirsty ? rgb(209, 159, 108) : rgb(148, 184, 133));

  centered("S P R O U T  S C O U T", 24, 1, kGreen);
  drawSprout(thirsty);
  centered(thirsty ? "I'm thirsty!" : "Happy roots", 162, 2, kInk);
  centered(thirsty ? "Water me, please." : "Soil is moist.", 183, 1, kInk);

  centered(preview ? "DEMO / NO SOIL PROBE" : "S O I L   M O I S T U R E", 202, 1, kGreen);
  for (int i = 0; i < 10; ++i) {
    frame.fillRoundRect(45 + 15 * i, 215, 12, 6, 3,
                        i < segments ? kBlue : rgb(226, 222, 196));
  }
  uint16_t* pixels = frame.getBuffer();
#if defined(ARDUINO_XIAO_ESP32S3)
  display.drawRGBBitmap(0, 0, pixels, kScreen, kScreen);
#else
  // Scale the pixel art and send a single even-aligned rectangle to the AMOLED.
  for (int y = 0; y < kPreviewSize; ++y) {
    const uint16_t* row = pixels + (y * kScreen / kPreviewSize) * kScreen;
    for (int x = 0; x < kPreviewSize; ++x) {
      previewPixels[y * kPreviewSize + x] = row[x * kScreen / kPreviewSize];
    }
  }
  display->draw16bitRGBBitmap((kAmoledWidth - kPreviewSize) / 2,
                            (kAmoledHeight - kPreviewSize) / 2,
                            previewPixels, kPreviewSize, kPreviewSize);
#endif
}

#if defined(ARDUINO_XIAO_ESP32S3)
int readSoilMv() {
  int total = 0;
  for (int i = 0; i < 8; ++i) {
    total += analogReadMilliVolts(kSoilPin);
    delay(3);
  }
  return total / 8;
}

int filteredMv = 0;
bool thirsty = false;
int lastSegments = -1;
unsigned long lastReport = 0;

void updatePlant() {
  const int sample = readSoilMv();
  filteredMv = lastSegments < 0 ? sample : (3 * filteredMv + sample) / 4;
  const int moisture = constrain((kDryMv - filteredMv) * 100 / (kDryMv - kWetMv), 0, 100);
  // Hysteresis keeps the expression steady around the watering threshold.
  const bool nextThirsty = thirsty ? moisture < kRecoveredAt : moisture <= kThirstyAt;
  const int segments = (moisture + 5) / 10;
  const bool changed = lastSegments < 0 || nextThirsty != thirsty;
  thirsty = nextThirsty;

  if (changed || segments != lastSegments) {
    drawScreen(thirsty, segments, false);
    lastSegments = segments;
  }
  if (changed || millis() - lastReport >= 1000) {
    Serial.printf("Sprout Scout | probe=%d mV | moisture=%d%% | %s\n",
                  filteredMv, moisture, thirsty ? "THIRSTY" : "HAPPY ROOTS");
    lastReport = millis();
  }
}

void setup() {
  Serial.begin(115200);
  analogSetPinAttenuation(kSoilPin, ADC_11db);
  SPI.begin(D8, -1, D10, -1);
  display.init(kScreen, kScreen, SPI_MODE3);
  display.setRotation(0);
  frame.setTextWrap(false);
}

void loop() {
  updatePlant();
  delay(225);
}
#else
bool demoReady = false;
bool demoThirsty = false;
unsigned long lastDemoFrame = 0;

void showDemo() {
  drawScreen(demoThirsty, demoThirsty ? 2 : 8, true);
  Serial.printf("Sprout Scout | DEMO / NO SOIL PROBE | frame sent: %s\n",
                demoThirsty ? "THIRSTY" : "HAPPY ROOTS");
  lastDemoFrame = millis();
}

void setup() {
  Serial.begin(115200);
  demoReady = frame.getBuffer() && initAmoled();
  if (!demoReady) {
    Serial.println("Sprout Scout | display or framebuffer initialization failed");
    return;
  }
  frame.setTextWrap(false);
  showDemo();
}

void loop() {
  if (demoReady && millis() - lastDemoFrame >= 5000) {
    demoThirsty = !demoThirsty;
    showDemo();
  }
  delay(25);
}
#endif
