// Plant buddy for the Waveshare ESP32-S3-Touch-AMOLED-1.8: tells you when your plant is thirsty.
//   Tap: show the water level; if it is thirsty, also no chirps for 12 hours
//   Hold for 2 seconds just after watering: learn what "well watered" is
//   Tap while no soil sensor is connected: a demo of all moods
// The BOOT button does the same as a finger.
#include <Preferences.h>
#include <Wire.h>
#include <driver/gpio.h>
#include "face.h"
#include "sound.h"

const int SOIL = 17, BUTTON = 0, SDA_PIN = 15, SCL_PIN = 14;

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
bool thirsty = false, lost = true, seen = false, hushed = false;
uint8_t touchChip = 0;                // its I2C address
uint32_t lastTouch = 0;
int demo = -1;                        // which mood the demo shows
uint32_t demoStart = 0;
uint32_t lastChirp = 0, hushStart = 0, yayStart = 0, noteStart = 0, noteFor = 0;
bool yay = false;
char note[24] = "";

float readSoil() {
  uint32_t sum = 0;
  for (int i = 0; i < 32; i++) sum += analogReadMilliVolts(SOIL);
  return sum / 32.0f;
}

// With a weak pull to ground a loose pin drops to 0 V, a sensor holds its voltage.
bool sensorThere() {
  gpio_pulldown_en((gpio_num_t)SOIL);
  delay(12);
  float v = readSoil();
  gpio_pulldown_dis((gpio_num_t)SOIL);
  delay(3);
  return v > 450;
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
  static uint32_t lastLook = 0;
  if (millis() - last < 500) return;
  last = millis();
  if (lost || millis() - lastLook > 5000) {
    lastLook = millis();
    bool was = lost;
    lost = !sensorThere();
    if (lost != was) Serial.println(lost ? "sensor gone" : "sensor found");
    if (was && !lost) {
      mv = readSoil();
      seen = true;
      demo = -1;
      noteFor = 0;
      play(GLAD);
    }
  }
  if (lost) { dryCount = 0; thirsty = hushed = yay = false; return; }
  mv += (readSoil() - mv) * 0.3f;
  float water = waterOf(mv);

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

void startDemo() {
  demo = 0;
  demoStart = millis();
  play(BLIP);
  Serial.println("demo");
}

void stepDemo() {  // happy, soon, thirsty, thank you: 5 seconds each
  if (demo < 0 || millis() - demoStart < 5000) return;
  demoStart = millis();
  if (++demo > YAY) demo = -1;
  else if (demo == THIRSTY) play(SAD);
  else if (demo == YAY) play(GLAD);
}

bool pressed() {
  static bool touched = false;
  static uint32_t last = 0;
  if (touchChip && millis() - last > 20) {
    last = millis();
    touched = false;  // a chip that doesn't answer is asleep: no finger
    Wire.beginTransmission(touchChip);
    Wire.write(0x02);  // number of fingers, on both kinds of chip
    if (Wire.endTransmission() == 0 && Wire.requestFrom(touchChip, (uint8_t)1) == 1) {
      int n = Wire.read() & 0x0F;
      touched = n > 0 && n < 6;
    }
  }
  bool any = touched || digitalRead(BUTTON) == LOW;
  if (any) lastTouch = millis();
  return any;
}

void checkButton() {
  static bool was = false, done = false;
  static uint32_t since = 0;
  static uint32_t change = 0;
  bool down = pressed();
  if (down != was && millis() - change > 30) {
    change = millis();
    was = down;
    if (down) { since = millis(); done = false; }
    else if (!done && lost) startDemo();
    else if (!done) {
      char s[24];
      snprintf(s, sizeof s, "Water %d%%", (int)lroundf(waterOf(mv) * 100));
      say(s, 4000);
      if (thirsty) { hushed = true; hushStart = millis(); }
      play(BLIP);
      Serial.printf("tap: %s\n", s);
    }
  }
  if (was && down && !done && !lost && millis() - since > 2000) {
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

bool answers(uint8_t address) {
  Wire.beginTransmission(address);
  return Wire.endTransmission() == 0;
}

uint8_t expander(uint8_t reg) {
  Wire.beginTransmission(0x20);
  Wire.write(reg);
  Wire.endTransmission();
  return Wire.requestFrom(0x20, 1) == 1 ? Wire.read() : 0xFF;
}

void expander(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(0x20);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

void resetScreen() {  // pins 0 to 2 of the expander: screen reset, screen power, touch reset
  if (!answers(0x20)) { Serial.println("no expander"); return; }
  uint8_t out = expander(0x01);
  expander(0x01, out & ~0x07);
  expander(0x03, expander(0x03) & ~0x07);
  delay(20);
  expander(0x01, out | 0x07);
  delay(200);
}

void dimWhenQuiet() {  // bright when it needs you or you touch it, softer otherwise
  static int level = -1;
  bool awake = millis() - lastTouch < 60000 || thirsty || yay || demo >= 0;
  int want = awake ? 200 : 70;
  if (want != level) faceBrightness(level = want);
}

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON, INPUT_PULLUP);
  Wire.begin(SDA_PIN, SCL_PIN, 400000);
  resetScreen();
  // The kind of touch chip tells the kind of screen.
  touchChip = answers(0x38) ? 0x38 : answers(0x15) ? 0x15 : 0;
  if (touchChip == 0x15) {  // keep it from falling asleep
    Wire.beginTransmission(touchChip);
    Wire.write(0xFE);
    Wire.write(0x01);
    Wire.endTransmission();
  }
  Serial.printf("touch chip: 0x%02x, screen: %s\n", touchChip, touchChip == 0x38 ? "SH8601" : "CO5300");
  store.begin("plant", false);
  wetMv = store.getFloat("wet", wetMv);
  Serial.println(faceBegin(touchChip != 0x38) ? "display ok" : "display failed");
  Serial.println(soundBegin() ? "sound ok" : "sound failed");
  Serial.println("plant buddy ready");
}

void loop() {
  static uint32_t lastLog = 0, frames = 0;
  checkButton();
  checkSoil();
  stepDemo();
  dimWhenQuiet();
  while (Serial.available()) if (Serial.read() == 'd' && lost) startDemo();
  if (yay && millis() - yayStart > 6000) yay = false;
  if (noteFor && millis() - noteStart > noteFor) noteFor = 0;

  static const float DEMO_WATER[] = {0.85f, 0.38f, 0.12f, 0.95f};
  float water = demo >= 0 ? DEMO_WATER[demo] : lost ? 0 : waterOf(mv);
  shown += (water - shown) * 0.08f;
  Look look;
  look.water = shown;
  look.t = millis() / 1000.0f;
  static const char *const SAYS[] = {"All good", "Soon...", "Water me!", "Thank you!"};
  look.small = "";
  if (demo >= 0) { look.mood = (Mood)demo; look.small = "demo"; }
  else if (lost) look.mood = LOST;
  else if (yay) look.mood = YAY;
  else if (thirsty) look.mood = THIRSTY;
  else look.mood = water < PECKISH_BELOW ? PECKISH : HAPPY;
  if (look.mood != LOST) look.text = SAYS[look.mood];
  else {
    look.text = seen ? "Check sensor" : "No sensor yet";
    look.small = "tap me for a demo";
  }
  if (noteFor) look.text = note;
  faceDraw(look);
  frames++;

  if (millis() - lastLog > 5000) {
    Serial.printf("sensor %s, soil %.0f mV, water %d%%, %s, %.1f fps\n", lost ? "no" : "yes", mv, (int)lroundf(water * 100), look.text,
                  frames * 1000.0f / (millis() - lastLog));
    lastLog = millis();
    frames = 0;
  }
}
