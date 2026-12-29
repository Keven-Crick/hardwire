#include <Arduino.h>
#include <Wire.h>
#include <Arduino_GFX_Library.h>
#include <Preferences.h>
#include "face_amoled.h"

// Waveshare ESP32-S3-Touch-AMOLED-1.8 pins
static const int PIN_I2C_SDA   = 15;
static const int PIN_I2C_SCL   = 14;
static const int PIN_LCD_CS    = 12;
static const int PIN_LCD_SCK   = 11;
static const int PIN_LCD_D0    = 4;
static const int PIN_LCD_D1    = 5;
static const int PIN_LCD_D2    = 6;
static const int PIN_LCD_D3    = 7;
static const int PIN_BOOT_BTN  = 0;
static const int PIN_SOIL_ADC  = 17; // Free pad on Waveshare 1.8" AMOLED for future soil sensor

// I2C addresses
static const uint8_t ADDR_TCA9554 = 0x20;
static const uint8_t ADDR_CST820  = 0x15; // May 2026+ revision (CO5300)
static const uint8_t ADDR_FT3168  = 0x38; // Earlier revision (SH8601)

// Display & canvas
static Arduino_DataBus *bus = nullptr;
static Arduino_OLED *display = nullptr;
static Arduino_Canvas *canvas = nullptr;
static uint8_t touchAddr = 0;
static bool isCO5300 = true;

// Soil calibration defaults (capacitive v1.2: ~2.5V dry, ~1.25V wet)
static Preferences prefs;
static int calDryRaw = 3100;
static int calWetRaw = 1550;

// Mood thresholds
static const int THRESH_THIRSTY  = 25;
static const int THRESH_DRYING   = 45;
static const int THRESH_ECSTATIC = 75;

// State — starts in interactive touch demo mode since soil sensor isn't connected yet
static bool demoMode = true;
static float smoothMoisture = 62.0f;
static int demoTargetPct = 62;
static int lastRawAdc = 0;
static PlantMood currentMood = PlantMood::HAPPY;
static PlantMood lastLoggedMood = PlantMood::HAPPY;
static int lastReportedPct = -1;

static unsigned long pettedUntilMs = 0;
static unsigned long wateredUntilMs = 0;
static unsigned long nextBlinkMs = 0;
static unsigned long blinkEndMs = 0;
static unsigned long lastFrameMs = 0;
static unsigned long lastSensorMs = 0;
static unsigned long lastLogMs = 0;
static unsigned long lastTapMs = 0;
static float animPhase = 0.0f;

// Touch tracking
static bool wasTouching = false;
static bool draggingSlider = false;

// Boot button debounce
static bool lastBootReading = HIGH;
static bool bootState = HIGH;
static unsigned long lastBootDebounceMs = 0;

static const char *moodName(PlantMood m) {
  switch (m) {
    case PlantMood::THIRSTY:  return "THIRSTY";
    case PlantMood::DRYING:   return "DRYING";
    case PlantMood::HAPPY:    return "HAPPY";
    case PlantMood::ECSTATIC: return "ECSTATIC";
    case PlantMood::PETTED:   return "PETTED";
  }
  return "UNKNOWN";
}

static bool i2cPing(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

static void resetDisplayAndTouchViaExpander() {
  if (!i2cPing(ADDR_TCA9554)) return;
  // Configure pins 0, 1, 2 as outputs (0 = output in config reg 0x03)
  Wire.beginTransmission(ADDR_TCA9554);
  Wire.write(0x03);
  Wire.write(0xF8);
  Wire.endTransmission();

  // Drive pins 0, 1, 2 low for 20 ms
  Wire.beginTransmission(ADDR_TCA9554);
  Wire.write(0x01);
  Wire.write(0x00);
  Wire.endTransmission();
  delay(20);

  // Drive pins 0, 1, 2 high (screen reset, screen power, touch reset)
  Wire.beginTransmission(ADDR_TCA9554);
  Wire.write(0x01);
  Wire.write(0x07);
  Wire.endTransmission();
  delay(120);
}

static bool readTouch(int &x, int &y) {
  if (touchAddr == 0) return false;
  Wire.beginTransmission(touchAddr);
  Wire.write(0x02);
  if (Wire.endTransmission(false) != 0) return false;

  uint8_t n = Wire.requestFrom(touchAddr, (uint8_t)5);
  if (n < 5) return false;

  uint8_t pts = Wire.read() & 0x0F;
  uint8_t xh  = Wire.read();
  uint8_t xl  = Wire.read();
  uint8_t yh  = Wire.read();
  uint8_t yl  = Wire.read();

  if (pts == 0) return false;
  x = ((int)(xh & 0x0F) << 8) | xl;
  y = ((int)(yh & 0x0F) << 8) | yl;
  x = constrain(x, 0, 367);
  y = constrain(y, 0, 447);
  return true;
}

static int readSoilRaw() {
  long sum = 0;
  for (int i = 0; i < 8; i++) {
    sum += analogRead(PIN_SOIL_ADC);
  }
  return (int)(sum / 8);
}

static int rawToPercent(int raw) {
  if (calDryRaw == calWetRaw) return 50;
  long pct = (long)(calDryRaw - raw) * 100L / (long)(calDryRaw - calWetRaw);
  return (int)constrain(pct, 0L, 100L);
}

static PlantMood classifyMood(int pct) {
  if (millis() < pettedUntilMs) return PlantMood::PETTED;
  if (millis() < wateredUntilMs) return PlantMood::ECSTATIC;
  if (pct < THRESH_THIRSTY) return PlantMood::THIRSTY;
  if (pct < THRESH_DRYING) return PlantMood::DRYING;
  if (pct >= THRESH_ECSTATIC) return PlantMood::ECSTATIC;
  return PlantMood::HAPPY;
}

static void handleSerialCommands() {
  if (!Serial.available()) return;
  String cmd = Serial.readStringUntil('\n');
  cmd.trim();
  cmd.toLowerCase();

  if (cmd == "mode demo") {
    demoMode = true;
    Serial.println("MODE: demo (touch slider)");
  } else if (cmd == "mode sensor") {
    demoMode = false;
    Serial.println("MODE: sensor (GPIO17)");
  } else if (cmd.startsWith("set ")) {
    demoMode = true;
    int val = constrain(cmd.substring(4).toInt(), 0, 100);
    if (val - (int)smoothMoisture >= 20 && smoothMoisture < 50.0f) {
      wateredUntilMs = millis() + 3500;
    }
    demoTargetPct = val;
    Serial.printf("DEMO moisture set to %d%%\n", demoTargetPct);
  } else if (cmd == "cal dry") {
    calDryRaw = readSoilRaw();
    prefs.putInt("dry", calDryRaw);
    Serial.printf("Calibrated DRY = %d\n", calDryRaw);
  } else if (cmd == "cal wet") {
    calWetRaw = readSoilRaw();
    prefs.putInt("wet", calWetRaw);
    Serial.printf("Calibrated WET = %d\n", calWetRaw);
  } else if (cmd == "status") {
    Serial.printf("STATUS mode=%s moisture=%d%% mood=%s raw=%d display=%s touch=0x%02X\n",
                  demoMode ? "demo" : "sensor",
                  (int)lroundf(smoothMoisture),
                  moodName(currentMood),
                  lastRawAdc,
                  isCO5300 ? "CO5300" : "SH8601",
                  touchAddr);
  }
}

void setup() {
  Serial.begin(115200);
  delay(400);

  pinMode(PIN_BOOT_BTN, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_SOIL_ADC, ADC_11db);

  prefs.begin("sprout_amoled", false);
  calDryRaw = prefs.getInt("dry", 3100);
  calWetRaw = prefs.getInt("wet", 1550);

  // Must pass (15, 14) on Waveshare ESP32-S3-Touch-AMOLED-1.8
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);

  // Reset display & touch cleanly via TCA9554 expander if present
  resetDisplayAndTouchViaExpander();

  // Detect board revision via touch chip address
  if (i2cPing(ADDR_CST820)) {
    touchAddr = ADDR_CST820;
    isCO5300 = true;
  } else if (i2cPing(ADDR_FT3168)) {
    touchAddr = ADDR_FT3168;
    isCO5300 = false;
  } else {
    // Fallback to CO5300 (May 2026+ revision)
    touchAddr = 0;
    isCO5300 = true;
  }

  bus = new Arduino_ESP32QSPI(PIN_LCD_CS, PIN_LCD_SCK,
                              PIN_LCD_D0, PIN_LCD_D1, PIN_LCD_D2, PIN_LCD_D3);
  if (isCO5300) {
    display = new Arduino_CO5300(bus, GFX_NOT_DEFINED, 0, 368, 448, 16, 0, 0, 0);
  } else {
    display = new Arduino_SH8601(bus, GFX_NOT_DEFINED, 0, 368, 448);
  }

  canvas = new Arduino_Canvas(368, 448, display);
  bool ok = canvas->begin();
  display->setBrightness(220);

  nextBlinkMs = millis() + 2600;
  currentMood = classifyMood((int)lroundf(smoothMoisture));
  lastLoggedMood = currentMood;

  Serial.println("SPROUT_AMOLED_READY");
  Serial.printf("Display=%s canvas_ok=%d touch=0x%02X mode=demo moisture=%d%% mood=%s\n",
                isCO5300 ? "CO5300" : "SH8601",
                ok ? 1 : 0,
                touchAddr,
                (int)lroundf(smoothMoisture),
                moodName(currentMood));

  if (ok) {
    AmoledFaceState st{
      currentMood,
      (int)lroundf(smoothMoisture),
      lastRawAdc,
      demoMode,
      false,
      0.0f,
      false
    };
    drawAmoledSprout(*canvas, st);
    canvas->flush();
  }
}

void loop() {
  unsigned long now = millis();
  handleSerialCommands();

  // 1. Poll BOOT button (short press cycles demo moods: 10% -> 35% -> 62% -> 88%)
  bool bootRead = digitalRead(PIN_BOOT_BTN);
  if (bootRead != lastBootReading) {
    lastBootDebounceMs = now;
    lastBootReading = bootRead;
  }
  if ((now - lastBootDebounceMs) > 35 && bootRead != bootState) {
    bootState = bootRead;
    if (bootState == LOW) {
      demoMode = true;
      if (demoTargetPct < 25) demoTargetPct = 35;
      else if (demoTargetPct < 45) demoTargetPct = 62;
      else if (demoTargetPct < 75) {
        demoTargetPct = 88;
        wateredUntilMs = now + 3500;
      } else {
        demoTargetPct = 10;
      }
      Serial.printf("BOOT_BTN: demo moisture -> %d%%\n", demoTargetPct);
    }
  }

  // 2. Poll touchscreen
  int tx = 0, ty = 0;
  bool touching = readTouch(tx, ty);
  if (touching) {
    if (!wasTouching) {
      // Fresh tap
      if (ty <= 56 && tx >= 70 && tx <= 298 && (now - lastTapMs > 300)) {
        // Toggle DEMO / SENSOR mode
        demoMode = !demoMode;
        lastTapMs = now;
        Serial.printf("TOUCH: switched to %s mode\n", demoMode ? "DEMO" : "SENSOR");
      } else if (demoMode && ty >= 365) {
        draggingSlider = true;
      } else if (ty >= 60 && ty <= 355 && (now - lastTapMs > 300)) {
        // Pet Sprout!
        pettedUntilMs = now + 2200;
        lastTapMs = now;
        Serial.println("TOUCH: petted Sprout!");
      }
    }
    if (demoMode && (draggingSlider || ty >= 365)) {
      int newPct = constrain(((tx - 34) * 100) / 300, 0, 100);
      if (newPct - (int)smoothMoisture >= 25 && smoothMoisture < 45.0f) {
        wateredUntilMs = now + 3500;
      }
      demoTargetPct = newPct;
    }
  } else {
    draggingSlider = false;
  }
  wasTouching = touching;

  // 3. Update moisture (demo slider or GPIO17 soil sensor)
  if (now - lastSensorMs >= 100) {
    lastSensorMs = now;
    int targetPct = demoTargetPct;

    if (!demoMode) {
      lastRawAdc = readSoilRaw();
      targetPct = rawToPercent(lastRawAdc);
      if (targetPct - (int)smoothMoisture >= 20 && smoothMoisture < 50.0f) {
        wateredUntilMs = now + 4000;
      }
    }

    smoothMoisture = smoothMoisture * 0.7f + (float)targetPct * 0.3f;
    int pct = (int)lroundf(smoothMoisture);
    currentMood = classifyMood(pct);

    if (currentMood != lastLoggedMood || abs(pct - lastReportedPct) >= 5 || (now - lastLogMs > 6000)) {
      lastLoggedMood = currentMood;
      lastReportedPct = pct;
      lastLogMs = now;
      Serial.printf("MOISTURE mode=%s pct=%d%% mood=%s\n",
                    demoMode ? "demo" : "sensor", pct, moodName(currentMood));
    }
  }

  // 4. Blink timer
  bool blinking = false;
  if (now >= nextBlinkMs) {
    blinkEndMs = now + 150;
    nextBlinkMs = now + 2600 + (now % 2200);
  }
  if (now < blinkEndMs) {
    blinking = true;
  }

  // 5. Render frame (~20 FPS)
  if (canvas && (now - lastFrameMs >= 50)) {
    lastFrameMs = now;
    animPhase += 0.20f;
    if (animPhase > 628.318f) animPhase -= 628.318f;

    AmoledFaceState st{
      currentMood,
      (int)lroundf(smoothMoisture),
      lastRawAdc,
      demoMode,
      blinking,
      animPhase,
      now < wateredUntilMs
    };
    drawAmoledSprout(*canvas, st);
    canvas->flush();
  }
}
