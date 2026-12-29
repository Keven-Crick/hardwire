#include "face.h"

static const int PIN_SOIL = D0;
static const int PIN_BUZZ = D1;

// Capacitive probe v1.2: about 2500 mV in dry air, 1250 mV in water.
static const int DRY_MV = 2500;
static const int WET_MV = 1250;
static const int THIRSTY_BELOW = 32;
static const int HAPPY_ABOVE = 55;

static int moisturePct = 50;
static int lastMv = 0;
static Mood mood = MOOD_OK;
static uint32_t lastSample = 0;
static uint32_t lastDraw = 0;
static uint32_t lastChirp = 0;
static uint32_t lastPrint = 0;
static int chirpStep = 0;
static uint32_t chirpAt = 0;

static int readMoisture() {
  uint32_t sum = 0;
  analogReadMilliVolts(PIN_SOIL);
  for (int i = 0; i < 16; i++) {
    sum += analogReadMilliVolts(PIN_SOIL);
    delayMicroseconds(200);
  }
  lastMv = (int)(sum / 16);
  int pct = map(lastMv, DRY_MV, WET_MV, 0, 100);
  return constrain(pct, 0, 100);
}

static Mood moodFrom(int pct, Mood current) {
  if (current == MOOD_THIRSTY) {
    if (pct >= THIRSTY_BELOW + 8) return pct >= HAPPY_ABOVE ? MOOD_HAPPY : MOOD_OK;
    return MOOD_THIRSTY;
  }
  if (pct < THIRSTY_BELOW) return MOOD_THIRSTY;
  if (pct >= HAPPY_ABOVE) return MOOD_HAPPY;
  return MOOD_OK;
}

static const char *moodName(Mood m) {
  if (m == MOOD_HAPPY) return "happy";
  if (m == MOOD_OK) return "ok";
  return "thirsty";
}

static void startChirp(uint32_t now) {
  chirpStep = 1;
  chirpAt = now;
  tone(PIN_BUZZ, 880, 70);
}

static void serviceChirp(uint32_t now) {
  if (chirpStep == 0) return;
  if (chirpStep == 1 && now - chirpAt >= 90) {
    tone(PIN_BUZZ, 1175, 90);
    chirpStep = 2;
    chirpAt = now;
  } else if (chirpStep == 2 && now - chirpAt >= 120) {
    noTone(PIN_BUZZ);
    chirpStep = 0;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUZZ, OUTPUT);
  analogSetPinAttenuation(PIN_SOIL, ADC_11db);
  faceBegin();
  moisturePct = readMoisture();
  mood = moodFrom(moisturePct, MOOD_OK);
  Serial.printf("plant buddy ready  %d%%  %s  %d mV\n", moisturePct, moodName(mood), lastMv);
}

void loop() {
  uint32_t now = millis();

  if (now - lastSample >= 250) {
    lastSample = now;
    moisturePct = readMoisture();
    mood = moodFrom(moisturePct, mood);
  }

  if (now - lastDraw >= 80) {
    lastDraw = now;
    faceDraw(mood, moisturePct, now);
  }

  if (mood == MOOD_THIRSTY && chirpStep == 0 && now - lastChirp >= 7000) {
    lastChirp = now;
    startChirp(now);
    Serial.println("chirp");
  }
  serviceChirp(now);

  if (now - lastPrint >= 1000) {
    lastPrint = now;
    Serial.printf("moisture %d%%  %s  %d mV\n", moisturePct, moodName(mood), lastMv);
  }
}
