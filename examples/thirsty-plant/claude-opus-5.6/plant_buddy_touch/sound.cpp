// Little melodies on the board's loudspeaker (codec ES8311, amplifier switched by GPIO46).
#include "sound.h"
#include <ESP_I2S.h>
#include <Wire.h>

const Tone SAD[] = {{1568, 150}, {0, 40}, {1319, 150}, {0, 40}, {1047, 320}, {0, 0}};
const Tone GLAD[] = {{1047, 100}, {1319, 100}, {1568, 100}, {2093, 260}, {0, 0}};
const Tone BLIP[] = {{1760, 70}, {0, 0}};

static const int RATE = 24000, AMP = 46;
static const float LOUD = 9000;  // up to 32767
static const uint8_t CODEC = 0x18;
static I2SClass i2s;
static QueueHandle_t songs;

static bool codec(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(CODEC);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

static void tones(const Tone *s) {
  static int16_t buf[2 * 240];
  for (; s->ms; s++) {
    int total = s->ms * RATE / 1000;
    float phase = 0, step = 2 * PI * s->hz / RATE;
    for (int done = 0; done < total;) {
      int n = min(240, total - done);
      for (int i = 0; i < n; i++, done++) {
        // soft start, fading like a little bell
        float env = min(1.0f, done / 120.0f) * min(1.0f, (total - done) / 240.0f) * (1 - 0.6f * done / total);
        int16_t v = s->hz ? LOUD * env * (sinf(phase) + 0.2f * sinf(2 * phase)) : 0;
        phase += step;
        if (phase > 2 * PI) phase -= 2 * PI;
        buf[2 * i] = buf[2 * i + 1] = v;
      }
      i2s.write((uint8_t *)buf, n * 4);
    }
  }
}

static void quiet(int ms) {
  static const int16_t zero[2 * 240] = {};
  for (int i = 0; i < ms / 10; i++) i2s.write((const uint8_t *)zero, sizeof zero);
}

static void player(void *) {
  const Tone *s;
  for (;;) {
    xQueueReceive(songs, &s, portMAX_DELAY);
    digitalWrite(AMP, HIGH);
    quiet(40);
    tones(s);
    quiet(100);  // let the last note out before the amplifier goes off
    digitalWrite(AMP, LOW);
  }
}

bool soundBegin() {
  pinMode(AMP, OUTPUT);
  digitalWrite(AMP, LOW);
  i2s.setPins(9 /*BCLK*/, 45 /*LRCK*/, 8 /*to the codec*/, -1, 16 /*MCLK*/);
  if (!i2s.begin(I2S_MODE_STD, RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO)) return false;
  // Slave, 16 bit, MCLK = 256 x RATE
  static const uint8_t setup[][2] = {
      {0x0D, 0xFA}, {0x44, 0x08}, {0x44, 0x08}, {0x01, 0x30}, {0x02, 0x00}, {0x03, 0x10}, {0x16, 0x24},
      {0x04, 0x10}, {0x05, 0x00}, {0x0B, 0x00}, {0x0C, 0x00}, {0x10, 0x1F}, {0x11, 0x7F}, {0x00, 0x80},
      {0x01, 0x3F}, {0x06, 0x03}, {0x13, 0x10}, {0x1B, 0x0A}, {0x1C, 0x6A}, {0x44, 0x58}, {0x09, 0x0C},
      {0x0E, 0x02}, {0x12, 0x00}, {0x14, 0x1A}, {0x0D, 0x01}, {0x37, 0x08}, {0x45, 0x00}, {0x07, 0x00},
      {0x08, 0xFF}, {0x32, 0xBF}};
  bool ok = true;
  for (auto &r : setup) ok &= codec(r[0], r[1]);
  songs = xQueueCreate(2, sizeof(const Tone *));
  xTaskCreatePinnedToCore(player, "player", 4096, nullptr, 5, nullptr, 0);
  return ok;
}

void play(const Tone *s) {
  if (songs) xQueueSend(songs, &s, 0);
}
