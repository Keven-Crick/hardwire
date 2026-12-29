#include <Arduino.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_GC9A01A.h>
#include <Preferences.h>
#include "face.h"

// Pin mapping matching wiring.json
static const int PIN_TFT_CS   = D3;
static const int PIN_TFT_DC   = D4;
static const int PIN_TFT_RST  = D5;
static const int PIN_SOIL     = D0;
static const int PIN_BUZZER   = D1;
static const int PIN_BUTTON   = D2;
static const int PIN_LED      = LED_BUILTIN; // GPIO21 on XIAO ESP32-S3, active LOW

// Capacitive soil sensor defaults (2.5V dry air ~3100, 1.25V water ~1550 on 12-bit 3.3V ADC)
static int calDryRaw = 3100;
static int calWetRaw = 1550;

// Moisture thresholds (%)
static const int THRESH_THIRSTY  = 25;
static const int THRESH_DRYING   = 45;
static const int THRESH_ECSTATIC = 75;

Adafruit_GC9A01A tft(PIN_TFT_CS, PIN_TFT_DC, PIN_TFT_RST);
GFXcanvas16 *canvas = nullptr;
Preferences prefs;

// State
static float smoothMoisture = 60.0f;
static int lastReportedPct = -1;
static PlantMood currentMood = PlantMood::HAPPY;
static PlantMood lastLoggedMood = PlantMood::HAPPY;

static bool snoozed = false;
static unsigned long pettedUntilMs = 0;
static unsigned long wateredUntilMs = 0;
static unsigned long lastChimeMs = 0;
static unsigned long nextBlinkMs = 0;
static unsigned long blinkEndMs = 0;
static unsigned long lastFrameMs = 0;
static unsigned long lastSensorMs = 0;
static unsigned long lastLogMs = 0;
static float animPhase = 0.0f;

// Button debounce
static bool lastBtnReading = HIGH;
static bool btnState = HIGH;
static unsigned long lastDebounceMs = 0;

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

// Non-blocking-friendly tiny cute chimes
static void playHappyChirp() {
  tone(PIN_BUZZER, 784, 70);  // G5
  delay(80);
  tone(PIN_BUZZER, 1047, 90); // C6
  delay(95);
  noTone(PIN_BUZZER);
}

static void playWateredJingle() {
  tone(PIN_BUZZER, 523, 70);  // C5
  delay(80);
  tone(PIN_BUZZER, 659, 70);  // E5
  delay(80);
  tone(PIN_BUZZER, 784, 70);  // G5
  delay(80);
  tone(PIN_BUZZER, 1047, 130); // C6
  delay(140);
  noTone(PIN_BUZZER);
}

static void playThirstyChirp() {
  tone(PIN_BUZZER, 587, 90);  // D5
  delay(105);
  tone(PIN_BUZZER, 440, 140); // A4
  delay(150);
  noTone(PIN_BUZZER);
}

static int readSoilRaw() {
  long sum = 0;
  for (int i = 0; i < 8; i++) {
    sum += analogRead(PIN_SOIL);
  }
  return (int)(sum / 8);
}

static int rawToPercent(int raw) {
  if (calDryRaw == calWetRaw) return 50;
  // Wetter = lower ADC value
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
  if (cmd == "cal dry") {
    calDryRaw = readSoilRaw();
    prefs.putInt("dry", calDryRaw);
    Serial.printf("Calibrated DRY = %d\n", calDryRaw);
  } else if (cmd == "cal wet") {
    calWetRaw = readSoilRaw();
    prefs.putInt("wet", calWetRaw);
    Serial.printf("Calibrated WET = %d\n", calWetRaw);
  } else if (cmd == "cal reset") {
    calDryRaw = 3100;
    calWetRaw = 1550;
    prefs.putInt("dry", calDryRaw);
    prefs.putInt("wet", calWetRaw);
    Serial.println("Calibration reset to defaults (dry=3100, wet=1550)");
  } else if (cmd == "status") {
    int raw = readSoilRaw();
    int pct = (int)lroundf(smoothMoisture);
    Serial.printf("STATUS raw=%d moisture=%d%% mood=%s snoozed=%d\n",
                  raw, pct, moodName(currentMood), snoozed ? 1 : 0);
  }
}

void setup() {
  Serial.begin(115200);
  delay(200);

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, HIGH); // active LOW -> off

  analogReadResolution(12);
  analogSetPinAttenuation(PIN_SOIL, ADC_11db);

  prefs.begin("sprout", false);
  calDryRaw = prefs.getInt("dry", 3100);
  calWetRaw = prefs.getInt("wet", 1550);

  SPI.begin(D8, -1, D10, PIN_TFT_CS);
  tft.begin(40000000);
  tft.setRotation(0);

  canvas = new GFXcanvas16(240, 240);

  // Initial reading
  int raw = readSoilRaw();
  smoothMoisture = (float)rawToPercent(raw);
  currentMood = classifyMood((int)lroundf(smoothMoisture));
  lastLoggedMood = currentMood;

  nextBlinkMs = millis() + 2500;

  Serial.println("SPROUT_READY");
  Serial.printf("Sprout online! raw=%d moisture=%d%% mood=%s (dry=%d wet=%d)\n",
                raw, (int)lroundf(smoothMoisture), moodName(currentMood), calDryRaw, calWetRaw);

  playHappyChirp();

  // Draw initial frame immediately
  if (canvas) {
    FaceState st{
      currentMood,
      (int)lroundf(smoothMoisture),
      snoozed,
      false,
      0.0f,
      false
    };
    drawPlantFace(*canvas, st);
    tft.drawRGBBitmap(0, 0, canvas->getBuffer(), 240, 240);
  }
}

void loop() {
  unsigned long now = millis();
  handleSerialCommands();

  // 1. Poll button (debounced)
  bool reading = digitalRead(PIN_BUTTON);
  if (reading != lastBtnReading) {
    lastDebounceMs = now;
    lastBtnReading = reading;
  }
  if ((now - lastDebounceMs) > 35 && reading != btnState) {
    btnState = reading;
    if (btnState == LOW) {
      // Button pressed!
      if (currentMood == PlantMood::THIRSTY && !snoozed) {
        snoozed = true;
        Serial.println("BUTTON: snoozed thirsty chime");
      } else {
        Serial.println("BUTTON: petted Sprout!");
      }
      pettedUntilMs = now + 2200;
      playHappyChirp();
    }
  }

  // 2. Read soil sensor every 150 ms
  if (now - lastSensorMs >= 150) {
    lastSensorMs = now;
    int raw = readSoilRaw();
    int instantPct = rawToPercent(raw);

    // Detect sudden watering jump!
    if (instantPct - (int)smoothMoisture >= 20 && smoothMoisture < 50.0f) {
      wateredUntilMs = now + 4000;
      snoozed = false;
      Serial.printf("WATERED! moisture jumped to %d%%\n", instantPct);
      playWateredJingle();
    }

    // Smooth response (fast enough to feel lively, smooth enough to filter noise)
    smoothMoisture = smoothMoisture * 0.65f + (float)instantPct * 0.35f;
    int pct = (int)lroundf(smoothMoisture);

    if (pct >= THRESH_DRYING) {
      snoozed = false; // reset snooze once hydrated again
    }

    PlantMood nextMood = classifyMood(pct);
    if (nextMood != currentMood) {
      currentMood = nextMood;
      if (currentMood == PlantMood::THIRSTY && !snoozed) {
        lastChimeMs = now;
        playThirstyChirp();
      }
    }

    // Log when mood changes or moisture shifts noticeably
    if (currentMood != lastLoggedMood || abs(pct - lastReportedPct) >= 5 || (now - lastLogMs > 5000)) {
      lastLoggedMood = currentMood;
      lastReportedPct = pct;
      lastLogMs = now;
      Serial.printf("MOISTURE raw=%d pct=%d%% mood=%s\n", raw, pct, moodName(currentMood));
    }
  }

  // 3. Periodic thirsty chime (every 15 seconds while thirsty and not snoozed)
  if (currentMood == PlantMood::THIRSTY && !snoozed && (now - lastChimeMs >= 15000)) {
    lastChimeMs = now;
    playThirstyChirp();
  }

  // 4. Onboard yellow LED (active LOW): blinks gently when thirsty, off otherwise
  if (currentMood == PlantMood::THIRSTY) {
    bool ledOn = ((now / 600) % 2) == 0;
    digitalWrite(PIN_LED, ledOn ? LOW : HIGH);
  } else {
    digitalWrite(PIN_LED, HIGH);
  }

  // 5. Blink timer
  bool blinking = false;
  if (now >= nextBlinkMs) {
    blinkEndMs = now + 140;
    nextBlinkMs = now + 2600 + (now % 2200);
  }
  if (now < blinkEndMs) {
    blinking = true;
  }

  // 6. Render frame (~15 FPS)
  if (canvas && (now - lastFrameMs >= 65)) {
    lastFrameMs = now;
    animPhase += 0.22f;
    if (animPhase > 628.318f) animPhase -= 628.318f;

    FaceState st{
      currentMood,
      (int)lroundf(smoothMoisture),
      snoozed,
      blinking,
      animPhase,
      now < wateredUntilMs
    };
    drawPlantFace(*canvas, st);
    tft.drawRGBBitmap(0, 0, canvas->getBuffer(), 240, 240);
  }
}
