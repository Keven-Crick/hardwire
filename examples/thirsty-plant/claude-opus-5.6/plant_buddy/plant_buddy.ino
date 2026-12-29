// Plant buddy: a little face that tells you when your plant is thirsty.
//   Button, short press: show the water level; if it is thirsty, also no chirps for 12 hours
//   Button, held for 2 seconds just after watering: learn what "well watered" is
#include <Preferences.h>
#include "face.h"

const int SOIL = D0, BUTTON = D1, BUZZER = D7;

// Change these to suit your plant.
const float THIRSTY_BELOW = 0.30f;    // asks for water below this
const float WATERED_ABOVE = 0.45f;    // is happy again above this
const float PECKISH_BELOW = 0.45f;    // looks less cheerful below this
const uint32_t CHIRP_EVERY = 2UL * 3600 * 1000;
const uint32_t HUSH_FOR = 12UL * 3600 * 1000;

const float DRY_MV = 2500;            // the sensor in dry air
float wetMv = 1400;                   // the sensor in wet soil, learned with the button

Preferences store;
float mv = 0, shown = 0;
bool thirsty = false, lost = false, hushed = false;
uint32_t lastChirp = 0, hushStart = 0, yayStart = 0, noteStart = 0, noteFor = 0;
bool yay = false;
char note[24] = "";

struct Tone { uint16_t hz, ms; };
const Tone SAD[] = {{1568, 130}, {0, 50}, {1319, 130}, {0, 50}, {1047, 260}, {0, 0}};
const Tone GLAD[] = {{1047, 90}, {1319, 90}, {1568, 90}, {2093, 220}, {0, 0}};
const Tone BLIP[] = {{1760, 50}, {0, 0}};
const Tone *song = nullptr;
uint32_t songNext = 0;

void play(const Tone *s) { song = s; songNext = millis(); }

void playStep() {  // melodies run beside the animation
  if (!song || (int32_t)(millis() - songNext) < 0) return;
  if (song->ms == 0) { noTone(BUZZER); song = nullptr; return; }
  if (song->hz) tone(BUZZER, song->hz); else noTone(BUZZER);
  songNext = millis() + song->ms;
  song++;
}

float readSoil() {
  uint32_t sum = 0;
  for (int i = 0; i < 32; i++) sum += analogReadMilliVolts(SOIL);
  return sum / 32.0f;
}

float waterOf(float v) { return constrain((DRY_MV - v) / (DRY_MV - wetMv), 0.0f, 1.0f); }

void say(const char *s, uint32_t ms) {
  strlcpy(note, s, sizeof note);
  noteStart = millis();
  noteFor = ms;
}

void checkSoil() {
  static uint32_t last = 0;
  static int dryCount = 0;
  if (millis() - last < 500) return;
  last = millis();
  mv += (readSoil() - mv) * 0.3f;
  float water = waterOf(mv);
  lost = mv < 700 || mv > 3000;  // no soil and no air reads like this: a loose wire
  if (lost) { dryCount = 0; return; }

  dryCount = water < THIRSTY_BELOW ? dryCount + 1 : 0;
  if (!thirsty && dryCount >= 6) {  // dry for 3 seconds, not just a wobble
    thirsty = true;
    if (!hushed) play(SAD);
    lastChirp = millis();
    Serial.println("thirsty");
  } else if (thirsty && water > WATERED_ABOVE) {
    thirsty = hushed = false;
    yay = true;
    noteFor = 0;
    yayStart = millis();
    play(GLAD);
    Serial.println("watered");
  }
  if (hushed && millis() - hushStart > HUSH_FOR) hushed = false;
  if (thirsty && !hushed && millis() - lastChirp > CHIRP_EVERY) {
    play(SAD);
    lastChirp = millis();
  }
}

void checkButton() {
  static bool was = false, done = false;
  static uint32_t since = 0;
  static uint32_t change = 0;
  bool down = digitalRead(BUTTON) == LOW;
  if (down != was && millis() - change > 30) {
    change = millis();
    was = down;
    if (down) { since = millis(); done = false; }
    else if (!done) {
      char s[24];
      if (lost) strlcpy(s, "Check sensor", sizeof s);
      else snprintf(s, sizeof s, "Water %d%%", (int)lroundf(waterOf(mv) * 100));
      say(s, 4000);
      if (thirsty) { hushed = true; hushStart = millis(); }
      play(BLIP);
      Serial.printf("button: %s\n", s);
    }
  }
  if (was && down && !done && millis() - since > 2000) {
    done = true;
    float v = readSoil();
    if (v > 700 && v < DRY_MV - 500) {
      wetMv = v;
      store.putFloat("wet", wetMv);
      say("Got it!", 3000);
      play(GLAD);
      Serial.printf("learned wet: %.0f mV\n", wetMv);
    } else {
      say("Water me first", 3000);
      play(SAD);
      Serial.printf("not learned: %.0f mV\n", v);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(BUZZER, OUTPUT);  // no current through the buzzer while it is quiet
  digitalWrite(BUZZER, LOW);
  store.begin("plant", false);
  wetMv = store.getFloat("wet", wetMv);
  mv = readSoil();
  shown = waterOf(mv);
  if (!faceBegin()) Serial.println("display: no memory for the picture");
  Serial.println("plant buddy ready");
}

void loop() {
  static uint32_t lastLog = 0, frames = 0;
  checkButton();
  checkSoil();
  playStep();
  if (yay && millis() - yayStart > 6000) yay = false;
  if (noteFor && millis() - noteStart > noteFor) noteFor = 0;

  float water = waterOf(mv);
  shown += (water - shown) * 0.08f;
  Look look;
  look.water = shown;
  look.t = millis() / 1000.0f;
  if (lost) { look.mood = LOST; look.text = "Check sensor"; }
  else if (yay) { look.mood = YAY; look.text = "Thank you!"; }
  else if (thirsty) { look.mood = THIRSTY; look.text = "Water me!"; }
  else if (water < PECKISH_BELOW) { look.mood = PECKISH; look.text = "Soon..."; }
  else { look.mood = HAPPY; look.text = "All good"; }
  if (noteFor) look.text = note;
  faceDraw(look);
  frames++;

  if (millis() - lastLog > 5000) {
    Serial.printf("soil %.0f mV, water %d%%, %s, %.1f fps\n", mv, (int)lroundf(water * 100), look.text,
                  frames * 1000.0f / (millis() - lastLog));
    lastLog = millis();
    frames = 0;
  }
}
