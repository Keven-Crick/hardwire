// OLED driver: https://github.com/adafruit/Adafruit_SSD1306 (BSD-3-Clause).
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

constexpr int Knob = D1;
constexpr int Button = D2;
constexpr int Green = D3;
constexpr int Amber = D6;
constexpr int Red = D7;
constexpr int Buzzer = D10;
constexpr uint32_t HoldMs = 850;

struct Preset {
  const char *name;
  uint16_t seconds;
};

constexpr Preset Presets[] = {
  {"Demo", 5}, {"1 min", 60}, {"Tea", 180}, {"Soft egg", 360},
  {"Jammy egg", 480}, {"Hard egg", 660}, {"Pasta", 720}, {"20 min", 1200}
};
constexpr int PresetCount = sizeof(Presets) / sizeof(Presets[0]);

enum class Mode { Ready, Running, Paused, Done };
Mode mode = Mode::Ready;
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
bool displayReady;
bool rawPressed;
bool pressed;
bool holdHandled;
uint32_t rawChangedAt;
uint32_t pressedAt;
uint32_t startedAt;
uint32_t finishedAt;
uint32_t lastFrame;
uint32_t remaining;
uint32_t total;
int filteredKnob;
int selected = -1;
bool beeping;

void choosePreset() {
  int binWidth = 4096 / PresetCount;
  filteredKnob = (3 * filteredKnob + analogRead(Knob)) / 4;
  int candidate = filteredKnob / binWidth;
  // Hysteresis keeps the label steady when the knob sits on a boundary.
  if (selected < 0 || filteredKnob < selected * binWidth - 36 ||
      filteredKnob >= (selected + 1) * binWidth + 36) {
    selected = candidate;
    Serial.printf("Selected %s (%u s)\n", Presets[selected].name, Presets[selected].seconds);
  }
  remaining = uint32_t(Presets[selected].seconds) * 1000;
  total = remaining;
}

void shortPress(uint32_t now) {
  switch (mode) {
    case Mode::Ready:
      Serial.printf("Started %s (%u s)\n", Presets[selected].name, Presets[selected].seconds);
      startedAt = now;
      mode = Mode::Running;
      break;
    case Mode::Running:
      remaining -= now - startedAt;
      mode = Mode::Paused;
      Serial.printf("Paused with %lu ms left\n", static_cast<unsigned long>(remaining));
      break;
    case Mode::Paused:
      startedAt = now;
      mode = Mode::Running;
      Serial.println("Resumed");
      break;
    case Mode::Done:
      mode = Mode::Ready;
      Serial.println("Alarm acknowledged");
      break;
  }
}

void readButton(uint32_t now) {
  bool reading = digitalRead(Button) == LOW;
  if (reading != rawPressed) {
    rawPressed = reading;
    rawChangedAt = now;
  }
  if (pressed != rawPressed && now - rawChangedAt >= 25) {
    pressed = rawPressed;
    if (pressed) {
      pressedAt = now;
      holdHandled = false;
    } else if (!holdHandled) {
      shortPress(now);
    }
  }
  if (pressed && !holdHandled && now - pressedAt >= HoldMs) {
    holdHandled = true;
    mode = Mode::Ready;
    Serial.println("Timer reset");
  }
}

void drawMascot(uint32_t now) {
  int bob = mode == Mode::Paused ? 0 : (now / 280) % 2;
  if (mode == Mode::Done) {
    oled.fillRoundRect(8, 22 + bob, 24, 21, 9, WHITE);
    oled.fillCircle(16, 30 + bob, 1, BLACK);
    oled.fillCircle(24, 30 + bob, 1, BLACK);
    oled.fillTriangle(17, 34 + bob, 23, 34 + bob, 20, 37 + bob, BLACK);
    oled.drawLine(6, 43, 13, 47, WHITE);
    oled.drawLine(13, 47, 19, 43, WHITE);
    oled.drawLine(19, 43, 25, 47, WHITE);
    oled.drawLine(25, 47, 34, 43, WHITE);
    oled.drawLine(6, 43, 10, 53, WHITE);
    oled.drawLine(10, 53, 30, 53, WHITE);
    oled.drawLine(30, 53, 34, 43, WHITE);
    oled.drawPixel(5, 24 + bob, WHITE);
    oled.drawPixel(34, 19 + bob, WHITE);
    oled.drawPixel(37, 29 + bob, WHITE);
    return;
  }
  oled.fillRoundRect(6, 20 + bob, 28, 34, 12, WHITE);
  if (now % 2500 < 150 || mode == Mode::Paused) {
    oled.drawFastHLine(13, 34 + bob, 4, BLACK);
    oled.drawFastHLine(23, 34 + bob, 4, BLACK);
  } else {
    oled.fillCircle(15, 34 + bob, 2, BLACK);
    oled.fillCircle(25, 34 + bob, 2, BLACK);
  }
  oled.drawLine(18, 40 + bob, 20, 42 + bob, BLACK);
  oled.drawLine(20, 42 + bob, 22, 40 + bob, BLACK);
}

void drawScreen(uint32_t now, uint32_t left) {
  if (!displayReady) return;
  oled.clearDisplay();
  oled.setTextColor(WHITE);
  oled.setTextSize(1);
  oled.setCursor(1, 1);
  oled.print("EGG WATCH");
  oled.setCursor(90, 1);
  switch (mode) {
    case Mode::Ready:   oled.print("READY"); break;
    case Mode::Running: oled.print("GO"); break;
    case Mode::Paused:  oled.print("PAUSED"); break;
    case Mode::Done:    oled.print("DONE!"); break;
  }
  oled.drawFastHLine(0, 12, 128, WHITE);
  drawMascot(now);

  oled.setCursor(45, 17);
  oled.print(mode == Mode::Done ? "Time's up!" : Presets[selected].name);
  unsigned seconds = (left + 999) / 1000;
  char timeText[8];
  snprintf(timeText, sizeof(timeText), "%02u:%02u", seconds / 60, seconds % 60);
  oled.setTextSize(2);
  oled.setCursor(44, 28);
  oled.print(timeText);
  oled.drawRect(45, 47, 80, 5, WHITE);
  int barWidth = 78 * (total - left) / total;
  if (barWidth) oled.fillRect(46, 48, barWidth, 3, WHITE);

  oled.setTextSize(1);
  oled.setCursor(1, 56);
  switch (mode) {
    case Mode::Ready:   oled.print("Turn / Tap to start"); break;
    case Mode::Running: oled.print("Tap pause / Hold stop"); break;
    case Mode::Paused:  oled.print("Tap go / Hold stop"); break;
    case Mode::Done:    oled.print("Tap to clear"); break;
  }
  oled.display();
}

void updateIndicators(uint32_t now, uint32_t left) {
  bool finalStretch = mode == Mode::Running && left <= min(total / 4, uint32_t(30000));
  uint32_t sinceDone = now - finishedAt;
  digitalWrite(Green, mode == Mode::Running && !finalStretch);
  digitalWrite(Amber, finalStretch || mode == Mode::Paused);
  digitalWrite(Red, mode == Mode::Done && sinceDone % 600 < 300);
  bool alarm = mode == Mode::Done && sinceDone < 12000 && sinceDone % 2000 < 750;
  bool sound = alarm && sinceDone % 250 < 125;
  if (sound != beeping) {
    beeping = sound;
    if (sound) tone(Buzzer, 2600);
    else noTone(Buzzer);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(Button, INPUT_PULLUP);
  pinMode(Green, OUTPUT);
  pinMode(Amber, OUTPUT);
  pinMode(Red, OUTPUT);
  pinMode(Buzzer, OUTPUT);
  analogReadResolution(12);
  filteredKnob = analogRead(Knob);
  Wire.begin(D4, D5);
  displayReady = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C, false, false);
  Serial.println(displayReady ? "Egg Watch ready" : "Egg Watch: OLED initialization failed");
  choosePreset();
}

void loop() {
  uint32_t now = millis();
  if (mode == Mode::Running && now - startedAt >= remaining) {
    remaining = 0;
    finishedAt = now;
    mode = Mode::Done;
    Serial.println("DONE: the egg hatched");
  }
  readButton(now);
  if (now - lastFrame >= 50) {
    lastFrame = now;
    if (mode == Mode::Ready) choosePreset();
    uint32_t left = mode == Mode::Running ? remaining - (now - startedAt) : remaining;
    drawScreen(now, left);
  }
  uint32_t left = mode == Mode::Running ? remaining - (now - startedAt) : remaining;
  updateIndicators(now, left);
  delay(4);
}
