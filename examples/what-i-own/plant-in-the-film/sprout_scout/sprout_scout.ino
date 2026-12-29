#include <Wire.h>
#include <Preferences.h>
#include <Adafruit_GFX.h>
// Adafruit SSD1306 (BSD-3-Clause): https://github.com/adafruit/Adafruit_SSD1306
#include <Adafruit_SSD1306.h>

constexpr int SoilPin = 1;
constexpr int ButtonPin = 5;
constexpr int SdaPin = 8;
constexpr int SclPin = 9;
constexpr int MinimumSpan = 150;

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
Preferences settings;
bool screenReady;
bool storageReady;
bool thirsty;
int dryPoint;
int wetPoint;
int pendingDry;
int reading;
float filtered;
uint32_t lastSample;
uint32_t lastReport;
uint32_t retryUntil;
bool rawPressed;
bool stablePressed;
uint32_t buttonChanged;
uint32_t pressStarted;

enum class View { DrySetup, WetSetup, Plant };
View view = View::DrySetup;

void centerText(const char *label, int y, int size = 1) {
  oled.setTextSize(size);
  oled.setCursor((128 - strlen(label) * 6 * size) / 2, y);
  oled.print(label);
}

void drawSprout(bool needsWater, bool blink) {
  oled.drawLine(64, 22, 64, 10, SSD1306_WHITE);
  oled.fillCircle(59, 10, 4, SSD1306_WHITE);
  oled.fillCircle(69, needsWater ? 13 : 7, 4, SSD1306_WHITE);
  oled.fillRoundRect(44, 21, 40, 6, 2, SSD1306_WHITE);
  oled.drawLine(47, 27, 51, 44, SSD1306_WHITE);
  oled.drawLine(81, 27, 77, 44, SSD1306_WHITE);
  oled.drawFastHLine(51, 44, 27, SSD1306_WHITE);
  if (blink) {
    oled.drawFastHLine(54, 33, 5, SSD1306_WHITE);
    oled.drawFastHLine(70, 33, 5, SSD1306_WHITE);
  } else {
    oled.fillCircle(56, 33, 2, SSD1306_WHITE);
    oled.fillCircle(72, 33, 2, SSD1306_WHITE);
  }
  if (needsWater) {
    oled.drawLine(61, 40, 64, 37, SSD1306_WHITE);
    oled.drawLine(64, 37, 67, 40, SSD1306_WHITE);
    oled.drawTriangle(97, 17, 93, 25, 101, 25, SSD1306_WHITE);
    oled.drawLine(94, 26, 100, 26, SSD1306_WHITE);
    oled.drawFastHLine(95, 27, 5, SSD1306_WHITE);
  } else {
    oled.drawLine(61, 37, 64, 40, SSD1306_WHITE);
    oled.drawLine(64, 40, 67, 37, SSD1306_WHITE);
    oled.drawFastVLine(96, 19, 7, SSD1306_WHITE);
    oled.drawFastHLine(93, 22, 7, SSD1306_WHITE);
    oled.drawFastVLine(32, 27, 5, SSD1306_WHITE);
    oled.drawFastHLine(30, 29, 5, SSD1306_WHITE);
  }
}

int readSoil() {
  int sum = 0;
  for (int i = 0; i < 16; ++i) {
    sum += analogRead(SoilPin);
    delay(2);
  }
  return sum / 16;
}

bool validCalibration(int dry, int wet) {
  return dry > 0 && dry < 4095 && wet > 0 && wet < 4095 &&
         abs(wet - dry) >= MinimumSpan;
}

void render(uint32_t now, bool probeMissing) {
  if (!screenReady) return;

  oled.clearDisplay();
  if (view == View::Plant && !probeMissing) {
    drawSprout(thirsty, now % 3800 < 150);
    centerText(thirsty ? "Water me!" : "I'm happy!", 49, 2);
  } else {
    centerText("SPROUT SCOUT", 4);
    oled.drawFastHLine(20, 16, 88, SSD1306_WHITE);
    if (probeMissing) {
      centerText("Check soil probe", 27);
      centerText("No usable reading", 44);
    } else if (retryUntil && static_cast<int32_t>(retryUntil - now) > 0) {
      centerText("Readings too close", 27);
      centerText("Try dry setup again", 44);
    } else {
      const bool captureDry = view == View::DrySetup;
      centerText(captureDry ? "1. When soil is" : "2. Water plant", 24);
      centerText(captureDry ? "ready for water" : "and let it drain", 36);
      centerText("Tap button to save", 53);
    }
  }
  oled.display();
}

void checkButton(uint32_t now, bool probeMissing) {
  const bool pressed = digitalRead(ButtonPin) == LOW;
  if (pressed != rawPressed) {
    rawPressed = pressed;
    buttonChanged = now;
  }
  if (pressed == stablePressed || now - buttonChanged < 35) return;

  stablePressed = pressed;
  if (pressed) {
    pressStarted = now;
    return;
  }
  if (view == View::Plant) {
    if (now - pressStarted >= 1500) {
      retryUntil = 0;
      view = View::DrySetup;
      Serial.println("Setup: sample soil when it is ready for water.");
    }
    return;
  }
  if (probeMissing) return;
  const int sample = readSoil();
  if (view == View::DrySetup) {
    pendingDry = sample;
    retryUntil = 0;
    view = View::WetSetup;
    Serial.printf("Dry point saved: %d. Water, let drain, then tap.\n", pendingDry);
    return;
  }
  if (!validCalibration(pendingDry, sample)) {
    view = View::DrySetup;
    retryUntil = now + 2200;
    Serial.println("Calibration rejected: readings too close or out of range.");
    return;
  }
  dryPoint = pendingDry;
  wetPoint = sample;
  const uint32_t packed = (static_cast<uint32_t>(dryPoint) << 16) | wetPoint;
  if (!storageReady || settings.putUInt("points", packed) != sizeof(packed)) {
    Serial.println("Calibration active for this session; saving failed.");
  }
  filtered = sample;
  thirsty = false;
  view = View::Plant;
  Serial.printf("Calibrated: dry=%d wet=%d\n", dryPoint, wetPoint);
}

void setup() {
  Serial.begin(115200);
  pinMode(ButtonPin, INPUT_PULLUP);
  pinMode(SoilPin, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(SoilPin, ADC_11db);
  Wire.begin(SdaPin, SclPin);
  // The display has no separate reset connection. Skip the library splash.
  screenReady = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C, false, false);
  if (screenReady) {
    oled.setTextColor(SSD1306_WHITE);
    oled.setTextWrap(false);
  }
  storageReady = settings.begin("sprout-scout", false);
  const uint32_t points = storageReady ? settings.getUInt("points", 0) : 0;
  dryPoint = points >> 16;
  wetPoint = points & 0xffff;
  if (validCalibration(dryPoint, wetPoint)) view = View::Plant;

  reading = readSoil();
  filtered = reading;
  Serial.println("Sprout Scout ready.");
}

void loop() {
  const uint32_t now = millis();
  bool probeMissing = reading <= 0 || reading >= 4095;
  checkButton(now, probeMissing);
  if (now - lastSample < 250) {
    delay(5);
    return;
  }
  lastSample = now;
  const bool wasMissing = probeMissing;
  reading = readSoil();
  probeMissing = reading <= 0 || reading >= 4095;

  if (!probeMissing) {
    filtered = wasMissing ? reading : filtered + (reading - filtered) * 0.2f;
    if (view == View::Plant) {
      const float progress = (filtered - dryPoint) / (wetPoint - dryPoint);
      if (progress <= 0.02f) thirsty = true;
      if (progress >= 0.12f) thirsty = false;
    }
  }
  render(now, probeMissing);
  if (now - lastReport >= 2000) {
    lastReport = now;
    const char *status = "setup";
    if (probeMissing) status = "check-probe";
    else if (view == View::Plant) status = thirsty ? "thirsty" : "happy";
    Serial.printf("soil=%d filtered=%.0f state=%s\n", reading, filtered, status);
  }
}
