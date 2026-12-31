# Fast graphics: smooth games and animation
When: games, 3D, racing, raycaster, smooth graphics, high FPS, frame rate, slow or flickering picture, tearing, animation, sprites, tile maps, platformer, DMA display, scanline, QSPI, tear-free, IMU tilt, arcade, watch face

The code of these sections is one kit for the Arduino cores. Each block is a file, and its first line has the name: `fast.h` and the frame of a game from pipeline, a `display.h` from esp32-displays or rp2-stm32-small, then what the game needs from engines and input-audio. A small OLED with one bit per pixel only needs `oled.h` from rp2-stm32-small.
find("board:<id>") has the controller, size, pins and traps of a display. Try the game on the virtual board first (sim:...) and look at it with screenshot.
"Measured" means on a real chip: a XIAO ESP32-S3 at 240 MHz or an ESP32-C3 at 160 MHz, arduino-esp32 3.3.11. The pictures were checked on virtual boards. What was only compiled says so.

## pipeline: Draw in bands, send by DMA, use both cores
**First the budget.** The bus sets the limit, not the chip. Pictures a second, at most = clock x data lines / (width x height x 16):

| Picture | 1 line, 40 MHz | 1 line, 80 MHz | 4 lines, 40 MHz | 4 lines, 80 MHz |
|---|---|---|---|---|
| 240 x 240 | 43 | 87 | 174 | 347 |
| 320 x 240 | 33 | 65 | 130 | 260 |
| 320 x 480 | 16 | 33 | 65 | 130 |
| 368 x 448 | 15 | 30 | 61 | 121 |
| 466 x 466 | 12 | 23 | 46 | 92 |

**Then the way.** Never send pixel by pixel, and keep no whole picture in memory. Draw a band of 20 rows into internal RAM. While DMA sends it, draw the next one into another buffer. So drawing costs no time at all, as long as it takes less time than sending. Your part is `band()`: it gets some rows and fills them, far things first, near things last.

**What makes band() fast,** measured with 240 x 240 pixels on one core of the S3:
- **-O3 instead of Arduino's -Os:** a road takes 1.9 ms instead of 4.2, a maze 1.6 instead of 3.6. `fast.h` switches it on for all that follows it.
- **Nothing twice:** what is the same for a picture, a row or a column is worked out once and kept in a table. A row of a dithered sky has only four different pixels. Working out four and repeating them cut the road from 5.6 to 1.9 ms.
- **Only additions in the inner loop:** fixed point, and a step from pixel to pixel instead of a division or a sine. The ESP32, S3, P4, RP2350 and STM32F4 have a unit for float. The S2, C3, C5, C6, H2, RP2040, AVR and most CH32 don't: there, use float only once per row or picture. Use double nowhere: write 0.5f and sinf().
- **Textures in RAM.** 64 KB of them in PSRAM were as fast on the S3. In flash they took 16 percent longer there and 20 percent on the C3.
- **The second core helps where there is much to work out:** a slanted world took 4.4 ms instead of 6.3, a road 1.4 instead of 1.9, a maze gained nothing.

**What is the limit?** Let band() return at once. If the rate stays the same, it's the bus: send fewer rows, use a faster clock or a display with four lines. If it rises, it's the drawing. Print the rate once a second, not for each picture.

**Send only what changes.** `show(200, 240)` draws and sends 40 rows, for a score or the hand of a watch. That also lets a chip with one core keep up on a large display.

```cpp
// fast.h: colors and fixed point
#pragma once
#pragma GCC optimize("O3")
#include <math.h>
#include <stdint.h>
#ifndef SWAP
#define SWAP 1  // the panel takes the high byte of a pixel first, but in memory the low one comes first
#endif

// A pixel of 16 bits. r, g, b: 0 to 255
constexpr uint16_t rgb(int r, int g, int b) {
  return SWAP ? (g & 0x1c) << 11 | (b & 0xf8) << 5 | (r & 0xf8) | g >> 5 : (r & 0xf8) << 8 | (g & 0xfc) << 3 | b >> 3;
}

// The same, with what doesn't fit into the bits spread over 4 x 4 pixels: a smooth sky instead of stripes
inline uint16_t dither(int r, int g, int b, int x, int y) {
  static const uint8_t STEP[4][4] = {{0, 8, 2, 10}, {12, 4, 14, 6}, {3, 11, 1, 9}, {15, 7, 13, 5}};
  const int s = STEP[y & 3][x & 3];
  r += s >> 1, g += s >> 2, b += s >> 1;
  return rgb(r > 255 ? 255 : r, g > 255 ? 255 : g, b > 255 ? 255 : b);
}

typedef int32_t fix;  // fixed point: 65536 is 1
constexpr fix toFix(float x) { return fix(x * 65536); }
inline fix mul(fix a, fix b) { return int64_t(a) * b >> 16; }

void band(uint16_t *px, int y, int rows);  // yours: draws the rows y to y + rows - 1, each W pixels wide
```

```cpp
// game.ino: the frame of every game. This one is a ball in front of an evening sky
#include "display.h"

float x = 60, y = 60, vx = 110, vy = 80;  // pixels, and pixels a second
constexpr int R = 20;

void band(uint16_t *px, int top, int rows) {  // both cores are in here at the same time, so it changes nothing but the pixels
  for (int r = top; r < top + rows; r++, px += W) {
    uint16_t sky[4];
    for (int i = 0; i < 4; i++) sky[i] = dither(30 + r * 180 / H, 40 + r * 70 / H, 110 - r * 40 / H, i, r);
    for (int c = 0; c < W; c++) px[c] = sky[c & 3];
    const int up = r - int(y), wide = R * R - up * up;
    if (wide < 0) continue;
    const int half = sqrtf(wide), to = min(int(x) + half, W - 1);
    for (int c = max(int(x) - half, 0); c <= to; c++) px[c] = rgb(255, 200, 60);
  }
}

void setup() {
  Serial.begin(115200);
  beginDisplay();
}

void loop() {
  static uint32_t last = micros(), since = last, pictures = 0;
  const uint32_t now = micros();
  const float dt = min<uint32_t>(now - last, 100000) * 1e-6f;  // seconds since the picture before: the game runs equally fast on every chip
  last = now;
  x += vx * dt, y += vy * dt;
  if (x < R || x > W - R) vx = x < R ? fabsf(vx) : -fabsf(vx);
  if (y < R || y > H - R) vy = y < R ? fabsf(vy) : -fabsf(vy);
  show();
  if (++pictures, now - since >= 1000000) Serial.println(pictures * 1e6f / (now - since)), since = now, pictures = 0;
}
```

## esp32-displays: ESP32, S3, C3 and C6 with an SPI or QSPI display
The numbers at the top come from find("board:<id>"), and what wake() has to say from the table below.

```cpp
// display.h: for any ESP32. Bands go out by DMA while the next one is drawn, on both cores if there are two
#pragma once
#include <Arduino.h>
#include <driver/spi_master.h>
#include "fast.h"

constexpr int W = 240, H = 240, X0 = 0, Y0 = 0;  // the picture, and where it begins in the memory of the panel
constexpr int ROWS = 20, BANDS = 3;              // rows of a band: W * ROWS * 2 must not be above 32768. And how many buffers
constexpr int PIN_CLK = 12, PIN_CS = 10, PIN_DC = 14, PIN_RST = -1, PIN_TE = -1;  // -1: there is none
constexpr int PIN_DATA[] = {11, -1, -1, -1};     // QSPI: all four, and PIN_DC = -1
constexpr int CLOCK = 40000000;
constexpr float SENDING = W * H * 16e3f / (PIN_DC < 0 ? 4 : 1) / CLOCK;  // ms for a picture

static spi_device_handle_t lcd;
static uint16_t *buf[BANDS];
static TaskHandle_t first, second;
static SemaphoreHandle_t pulse;
static volatile bool edge;
static struct { uint16_t *px; int y, rows; } half;

// A command with up to 16 bytes. With QSPI it follows 0x02, in the middle one of three bytes
static void tell(uint8_t command, std::initializer_list<uint8_t> more = {}) {
  uint8_t out[16] = {command};
  spi_transaction_t t = {};
  if (PIN_DC < 0) t.cmd = 0x02, t.addr = command << 8;
  else t.length = 8, t.tx_buffer = out, digitalWrite(PIN_DC, LOW), spi_device_polling_transmit(lcd, &t), digitalWrite(PIN_DC, HIGH);
  std::copy(more.begin(), more.end(), out);
  t.length = more.size() * 8, t.tx_buffer = t.length ? out : nullptr;  // the driver refuses a buffer with nothing in it
  if (PIN_DC < 0 || t.length) spi_device_polling_transmit(lcd, &t);
}

// What the panel has to hear first. This is for an ST7789, others are in the table below
static void wake() {
  tell(0x11), delay(120);
  tell(0x3a, {0x55}), tell(0x36, {0}), tell(0x21), tell(0x29);
}

static void helper(void *) {
  for (;;) ulTaskNotifyTake(pdTRUE, portMAX_DELAY), band(half.px, half.y, half.rows), xTaskNotifyGive(first);
}

// Two cores draw a band together: each takes half of its rows
static void both(uint16_t *px, int y, int rows) {
  if (SOC_CPU_CORES_NUM < 2) return band(px, y, rows);
  const int top = rows / 2;
  half = {px + top * W, y + top, rows - top}, xTaskNotifyGive(second);
  band(px, y, top), ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
}

static void IRAM_ATTR onPulse() {
  BaseType_t isUrgent = pdFALSE;
  if (digitalRead(PIN_TE) == edge) xSemaphoreGiveFromISR(pulse, &isUrgent);
  portYIELD_FROM_ISR(isUrgent);
}

// TE is high while the panel pauses, for 1 ms or more. Then it reads its rows within about 15 ms. Rows that can stay in front of it begin with the
// pause. If they are too slow for that, they follow it
static void waitForPanel(int from, int to) {
  edge = SENDING * (to - from) < H + 15 * to;
  xSemaphoreTake(pulse, 0), xSemaphoreTake(pulse, pdMS_TO_TICKS(40));
  if (!edge) delayMicroseconds(from * 15000 / H);
}

void beginDisplay() {
  if (PIN_DC >= 0) pinMode(PIN_DC, OUTPUT);
  if (PIN_RST >= 0) pinMode(PIN_RST, OUTPUT), digitalWrite(PIN_RST, LOW), delay(10), digitalWrite(PIN_RST, HIGH), delay(120);
  spi_bus_config_t bus = {};
  bus.sclk_io_num = PIN_CLK, bus.data0_io_num = PIN_DATA[0], bus.data1_io_num = PIN_DATA[1], bus.data2_io_num = PIN_DATA[2], bus.data3_io_num = PIN_DATA[3];
  bus.data4_io_num = bus.data5_io_num = bus.data6_io_num = bus.data7_io_num = -1, bus.max_transfer_sz = W * ROWS * 2;
  spi_device_interface_config_t device = {};
  device.clock_speed_hz = CLOCK, device.spics_io_num = PIN_CS, device.queue_size = BANDS, device.flags = SPI_DEVICE_HALFDUPLEX;
  if (PIN_DC < 0) device.command_bits = 8, device.address_bits = 24;
  ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO));
  ESP_ERROR_CHECK(spi_bus_add_device(SPI2_HOST, &device, &lcd));
  for (auto &b : buf) b = (uint16_t *)heap_caps_malloc(W * ROWS * 2, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
  if (SOC_CPU_CORES_NUM > 1) first = xTaskGetCurrentTaskHandle(), xTaskCreatePinnedToCore(helper, "helper", 4096, nullptr, 1, &second, !xPortGetCoreID());
  wake();
  if (PIN_TE >= 0) pulse = xSemaphoreCreateBinary(), tell(0x35, {0}), pinMode(PIN_TE, INPUT), attachInterrupt(PIN_TE, onPulse, CHANGE);
}

// Draws the rows from .. to - 1 and sends them. Call it from the task that called beginDisplay()
void show(int from = 0, int to = H) {
  static spi_transaction_t t[BANDS], *done;
  static int i = 0, sent = 0;  // the buffer to draw into, and how many bands are on their way
  for (int y = from; y < to; y += ROWS, i = (i + 1) % BANDS) {
    const int rows = min(ROWS, to - y);
    both(buf[i], y, rows);
    for (; sent > (y == from ? 0 : BANDS - 2); sent--) spi_device_get_trans_result(lcd, &done, portMAX_DELAY);
    if (y == from) {
      const int x1 = X0 + W - 1, y0 = Y0 + from, y1 = Y0 + to - 1;
      if (PIN_TE >= 0) waitForPanel(from, to);
      tell(0x2a, {uint8_t(X0 >> 8), uint8_t(X0), uint8_t(x1 >> 8), uint8_t(x1)});
      tell(0x2b, {uint8_t(y0 >> 8), uint8_t(y0), uint8_t(y1 >> 8), uint8_t(y1)});
      if (PIN_DC >= 0) tell(0x2c);
    }
    t[i] = {}, t[i].tx_buffer = buf[i], t[i].length = W * rows * 16;
    if (PIN_DC < 0) t[i].cmd = 0x32, t[i].addr = y == from ? 0x2c00 : 0x3c00, t[i].flags = SPI_TRANS_MODE_QIO;  // begin, or go on
    if (spi_device_queue_trans(lcd, &t[i], portMAX_DELAY) == ESP_OK) sent++;
  }
}
```

On the S2, C5, H2 and P4 this was only compiled.

**What to change for other panels,** in `wake()` after `tell(0x11), delay(120)`. Shortest cycle: of the clock, as its data sheet says.

| Controller | Shortest cycle | CLOCK | Start |
|---|---|---|---|
| ST7789 | 16 ns | 40 MHz | as above |
| ILI9341 | 100 ns | 40 MHz is common, far beyond its data sheet | `tell(0x3a, {0x55}), tell(0x36, {0x48}), tell(0x29)` |
| GC9A01, round | 10 ns | 80 MHz | its long table from Arduino_GFX, then `tell(0x36, {0x48}), tell(0x21), tell(0x29)` |
| CO5300, AMOLED | 20 ns | 40 MHz | `tell(0xc4, {0x80}), tell(0x3a, {0x55}), tell(0x53, {0x20}), tell(0x51, {0xd0}), tell(0x29)`. 0x51 is the brightness |
| SH8601, AMOLED | 20 ns | 40 MHz | the same without 0xc4 |
| RM690B0, AMOLED | 20 ns | 40 MHz | its table from Arduino_GFX |
| ST77922 | 16 ns | 40 MHz | the table of the board's maker. 16 bits are `tell(0x3a, {1})` here |

- **Clock:** the ESP32 chips divide 80 MHz by a whole number, so after 80 comes 40. On the S3, S2, C3 and C6 any pin can do 80 MHz. For more than 40, the first ESP32 needs GPIO14, 13 and 15 as clock, data and CS, or 18, 23 and 5 with SPI3_HOST ([Espressif](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/peripherals/spi_master.html)). An ST7789 at 80 MHz is beyond its data sheet: if single pixels are wrong, go back to 40.
- **AMOLED with CO5300 or RM690B0:** X0, W, and the rows of every `show()` have to be even. With a CO5300 the picture begins at X0 = 16 on the Waveshare 1.8, and at 6 on those with 466 x 466.
- **Red and blue swapped:** switch bit 0x08 of command 0x36. **Colors like a negative:** 0x20 instead of 0x21, or the other way round. **Shifted, or noise at an edge:** X0 and Y0.
- **Buffers stay in internal RAM.** If beginDisplay() can't get them, make ROWS smaller.

**No tearing: set PIN_TE,** if the board connects that pin. The panel then says when it pauses between two pictures. `show()` waits for it as the [data sheet of the ST7789](https://files.waveshare.com/upload/a/ae/ST7789_Datasheet.pdf) says in 8.15: whoever sends faster than the panel reads starts with the pause and stays in front, whoever is slower starts after it and stays behind. On virtual panels that read their rows 60 times a second no picture was torn, a real one hasn't been tried. It has two conditions:
- The rate is that of the panel, or a half or a third of it. If a picture takes just a little longer than 1/60 s, 30 are left. 368 x 448 pixels on four lines at 40 MHz take 17 ms, so leave out a strip: `show(40, H)` for each picture, and `show(0, 40)` when the score changes. Then it runs with 60.
- The rows go the way that the panel reads. Don't turn the picture by 90 degrees with bit 0x20 of command 0x36: hold the board the other way, or draw it turned.

**Measured,** pictures a second. The bus ran with its pins unconnected:

| Picture | Bus | At most | Nothing drawn | Road | Slanted world |
|---|---|---|---|---|---|
| S3, 240 x 240 | 1 line, 80 MHz | 86.8 | 84.5 | 84.4 | 84.3 |
| S3, 320 x 240 | 1 line, 80 MHz | 65.1 | 63.9 | 63.8 | 63.8 |
| S3, 368 x 448 | 4 lines, 40 MHz | 60.7 | 58.8 | 58.7 | 55.5 |
| S3, 320 x 480 | 4 lines, 80 MHz | 130.2 | 121.8 | 121.6 | 82.7 |
| C3, 240 x 240 | 80 Mbit/s | 86.8 | 85.1 | 85.0 | 76.0 |

**Every other display,** on 8 lines, RGB or MIPI-DSI: let Arduino_GFX send the bands. The games stay the same. Nobody draws while it sends, so it's the slower way:

```cpp
// display.h: for every display that Arduino_GFX knows
#pragma once
#include <Arduino_GFX_Library.h>
#include "fast.h"

constexpr int W = 320, H = 170, ROWS = 2046 / W;  // of more than 4092 bytes, version 1.7.0 spoils a few pixels on 8 lines: it reuses its buffer too early
extern Arduino_GFX *gfx;                          // yours, as the card of the board or its maker's example has it
static uint16_t buf[W * ROWS];

void beginDisplay() { gfx->begin(); }

// Draws the rows from .. to - 1 and sends them
void show(int from = 0, int to = H) {
  for (int y = from; y < to; y += ROWS) {
    const int rows = min(ROWS, to - y);
    band(buf, y, rows);
    gfx->draw16bitBeRGBBitmap(0, y, buf, W, rows);
  }
}
```

## engines: Racing, mazes, slanted worlds, tiles and sprites
The first line of each file says what runs once per picture, before show(), and what fills the rows inside band().

```cpp
// sprites.h: pictures with 16 colors in any size, and numbers
#pragma once
#include "display.h"

struct Sprite {
  int16_t w, h;            // w: an even number
  const uint8_t *px;       // two pixels in a byte, the left one in the upper four bits. 0 is transparent
  const uint16_t *colors;  // 16 from rgb()
};

// Draws what is in the rows y0 to y0 + rows - 1 and above the row `below`. x, y: its upper left corner, w, h: its size on the display
void draw(uint16_t *px, int y0, int rows, const Sprite &s, int x, int y, int w, int h, int below = H) {
  if (w < 1 || h < 1) return;
  const int bottom = min(min(y + h, y0 + rows), below), left = max(x, 0), right = min(x + w, W);
  const fix du = (s.w << 16) / w, dv = (s.h << 16) / h;
  for (int r = max(y, y0); r < bottom; r++) {
    const uint8_t *from = s.px + ((r - y) * dv >> 16) * (s.w / 2);
    uint16_t *to = px + (r - y0) * W;
    fix u = (left - x) * du;
    for (int c = left; c < right; c++, u += du) {
      const int two = from[u >> 17], one = u & 0x10000 ? two & 15 : two >> 4;
      if (one) to[c] = s.colors[one];
    }
  }
}

// A number for the score. x: its right edge. A digit has 3 x 5 squares of `size` pixels
void number(uint16_t *px, int y0, int rows, unsigned value, int x, int y, int size, uint16_t color) {
  static const uint16_t DIGITS[] = {0x7b6f, 0x2c97, 0x73e7, 0x73cf, 0x5bc9, 0x79cf, 0x79ef, 0x7249, 0x7bef, 0x7bcf};
  do {
    x -= 4 * size;
    for (int r = max(y, y0); r < min(y + 5 * size, y0 + rows); r++)
      for (int c = 0; c < 3 * size; c++)
        if (DIGITS[value % 10] >> (14 - (r - y) / size * 3 - c / size) & 1 && x + c >= 0 && x + c < W) px[(r - y0) * W + x + c] = color;
  } while (value /= 10);
}
```

**A road with curves and hills,** as in OutRun. layRoad() goes along the track from near to far and notes the middle and the width of the road for each row. What is near hides what is far, also for the trees.

```cpp
// road.h: layRoad() once per picture, then road() and beside() in band()
#pragma once
#include "sprites.h"

constexpr int PIECES = 1024, SEEN = 100;                 // of the track in all (a power of 2), and as far as one can see
constexpr float LONG = 0.5f, EYE = 1, FOCUS = W * 0.6f;  // length of a piece, height of the eye. 1 is half the width of the road
struct Piece { float curve, height; } track[PIECES];     // curve: about -0.01 to 0.01
struct Row { int16_t mid, half; uint8_t kind; } row[H];  // kind: 0 sky, 1 and 2 stripes
struct Seen { float mid, scale; int16_t y, below; } seen[SEEN];  // where to put what stands beside a piece
float at = 0, side = 0;                                  // the car: pieces along the track, and -1 to 1 across the road

void layRoad() {
  const int here = int(at);
  const float part = at - here;
  const Piece &a = track[here % PIECES], &b = track[(here + 1) % PIECES];
  const float eye = EYE + a.height + (b.height - a.height) * part;
  float x = -side, bend = -a.curve * part, y0 = 0, m0 = 0, h0 = 0;
  int below = H;                                         // from here down all rows are done
  for (int n = 1; n < SEEN; n++) {
    const Piece &p = track[(here + n) % PIECES];
    const float scale = FOCUS / ((n - part) * LONG + 0.01f), y1 = H * 0.5f + (eye - p.height) * scale, m1 = W * 0.5f + x * scale;
    for (int y = below - 1; y >= 0 && y >= y1; y--) {
      const float k = n > 1 ? (y0 - y) / (y0 - y1) : 1;
      row[y] = {int16_t(m0 + (m1 - m0) * k), int16_t(h0 + (scale - h0) * k), uint8_t(1 + ((here + n) / 4 & 1))};
      below = y;
    }
    seen[n] = {m1, scale, int16_t(y1 > 2 * H ? 2 * H : y1), int16_t(below)};
    y0 = y1, m0 = m1, h0 = scale, bend += p.curve, x += bend;
  }
  while (below--) row[below].kind = 0;
}

static void span(uint16_t *px, int from, int to, uint16_t color) {
  for (from = max(from, 0), to = min(to, W); from < to; from++) px[from] = color;
}

void road(uint16_t *px, int y, int rows) {
  for (; rows--; y++, px += W) {
    const Row &r = row[y];
    if (!r.kind) {
      const int k = y * 256 / (H / 2);
      uint16_t sky[4];
      for (int x = 0; x < 4; x++) sky[x] = dither(40 + k / 2, 90 + k / 2, 200 + k / 6, x, y);
      for (int x = 0; x < W; x++) px[x] = sky[x & 3];
      continue;
    }
    const bool isLight = r.kind == 1;
    span(px, 0, W, isLight ? rgb(30, 140, 50) : rgb(24, 120, 42));
    span(px, r.mid - r.half * 9 / 8, r.mid + r.half * 9 / 8, isLight ? rgb(240, 240, 240) : rgb(210, 40, 40));
    span(px, r.mid - r.half, r.mid + r.half, isLight ? rgb(96, 96, 100) : rgb(88, 88, 92));
    if (isLight) span(px, r.mid - r.half / 40, r.mid + r.half / 40 + 1, rgb(240, 240, 240));
  }
}

// Something beside the road, n pieces ahead. x as for the car, wide and high in the same measure
void beside(uint16_t *px, int y, int rows, const Sprite &s, int n, float x, float wide, float high) {
  const Seen &p = seen[n];
  const int w = wide * p.scale, h = high * p.scale;
  draw(px, y, rows, s, int(p.mid + x * p.scale) - w / 2, p.y - h, w, h, p.below);
}
```

```cpp
// racing.ino: a whole game. Two buttons to GND steer. For tilt take tilt / 25 from the section input-audio as steer
#include "road.h"

constexpr int LEFT_PIN = 5, RIGHT_PIN = 6;
const uint16_t COLORS[16] = {0, rgb(20, 90, 30), rgb(40, 130, 50), rgb(110, 70, 30), rgb(210, 30, 40), rgb(30, 30, 40), rgb(130, 200, 230), rgb(255, 210, 60)};
const uint8_t TREE[] = {  // 8 x 8: each hexadecimal digit is a pixel
  0x00, 0x01, 0x20, 0x00,  0x00, 0x11, 0x22, 0x00,  0x00, 0x12, 0x12, 0x00,  0x01, 0x11, 0x22, 0x20,
  0x01, 0x21, 0x12, 0x20,  0x11, 0x12, 0x12, 0x22,  0x00, 0x03, 0x30, 0x00,  0x00, 0x03, 0x30, 0x00};
const uint8_t CAR[] = {   // 16 x 8, from behind
  0x00, 0x00, 0x44, 0x44, 0x44, 0x44, 0x00, 0x00,  0x00, 0x04, 0x66, 0x66, 0x66, 0x66, 0x40, 0x00,
  0x00, 0x44, 0x66, 0x66, 0x66, 0x66, 0x44, 0x00,  0x04, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x40,
  0x47, 0x74, 0x44, 0x44, 0x44, 0x44, 0x47, 0x74,  0x44, 0x44, 0x45, 0x55, 0x55, 0x54, 0x44, 0x44,
  0x55, 0x54, 0x44, 0x44, 0x44, 0x44, 0x45, 0x55,  0x55, 0x50, 0x00, 0x00, 0x00, 0x00, 0x05, 0x55};
const Sprite tree = {8, 8, TREE, COLORS}, car = {16, 8, CAR, COLORS};
float speed = 0;          // pieces a second

void band(uint16_t *px, int y, int rows) {
  road(px, y, rows);
  for (int n = SEEN - 1; n > 1; n--) {
    const int piece = (int(at) + n) % PIECES;
    if (piece % 8 == 0) beside(px, y, rows, tree, n, piece % 16 ? -1.7f : 1.7f, 1, 1.5f);
  }
  draw(px, y, rows, car, W * 3 / 10, H * 3 / 4, W * 4 / 10, H / 5);
  number(px, y, rows, speed * 5, W * 6 / 10, H / 24, W / 60, rgb(255, 255, 255));  // in the middle, because corners can be round
}

void setup() {
  for (int i = 0; i < PIECES; i++) track[i] = {0.008f * sinf(i * 6.2832f * 3 / PIECES), 2.2f * sinf(i * 6.2832f * 9 / PIECES)};  // whole waves: the end fits the start
  pinMode(LEFT_PIN, INPUT_PULLUP), pinMode(RIGHT_PIN, INPUT_PULLUP);
  beginDisplay();
}

void loop() {
  static uint32_t last = micros();
  const uint32_t now = micros();
  const float dt = min<uint32_t>(now - last, 100000) * 1e-6f, steer = !digitalRead(RIGHT_PIN) - !digitalRead(LEFT_PIN);
  last = now;
  speed += ((fabsf(side) > 1 ? 8 : 40) - speed) * 0.6f * dt;                   // up to 40, and 8 on the grass
  side += (steer * 1.6f - track[int(at)].curve * speed * 3) * dt;              // a curve pushes outwards
  side = constrain(side, -2.0f, 2.0f);
  at += speed * dt;
  if (at >= PIECES) at -= PIECES;
  layRoad();
  show();
}
```

**A maze with walls,** as in Wolfenstein 3D. For each column, look() goes along a ray from field to field until it meets a wall. Hide what stands in the maze where `far[column]` is nearer than it.

```cpp
// maze.h: look() once per picture, then walls() in band()
#pragma once
#include "display.h"

constexpr int MAZE = 16, STONE = 64;  // fields of the map on each side, pixels of a texture on each side. Both a power of 2
extern const char maze[];             // MAZE * MAZE characters: a space is free, the others are walls. All around there have to be walls
extern const uint16_t *stones[];      // the texture for each kind of wall, '0' first. Column after column, not row after row
struct Column { const uint16_t *from; int16_t top, high; } column[W];
float far[W];                         // how far away the wall is

void look(float px, float py, float angle) {  // where one stands, in fields, and which way one looks
  const float dx = cosf(angle), dy = sinf(angle);
  for (int c = 0; c < W; c++) {
    const float k = (2 * c - W) * (0.66f / W), rx = dx - dy * k, ry = dy + dx * k;
    const float sx = fabsf(1 / rx), sy = fabsf(1 / ry);  // from one line of the map to the next
    int mx = int(px), my = int(py), isSide;
    float tx = (rx < 0 ? px - mx : mx + 1 - px) * sx, ty = (ry < 0 ? py - my : my + 1 - py) * sy;
    do {
      isSide = ty < tx;
      if (isSide) ty += sy, my += ry < 0 ? -1 : 1;
      else tx += sx, mx += rx < 0 ? -1 : 1;
    } while (maze[my * MAZE + mx] == ' ');
    const float d = isSide ? ty - sy : tx - sx, at = isSide ? px + d * rx : py + d * ry;  // straight ahead, so walls stay flat
    const int high = min(int(H / d), 32 * H);
    far[c] = d;
    column[c] = {stones[maze[my * MAZE + mx] - '0'] + int((at - int(at)) * STONE) * STONE, int16_t((H - high) / 2), int16_t(high)};
  }
}

void walls(uint16_t *px, int y, int rows, uint16_t ceiling, uint16_t floor) {
  for (int c = 0; c < W; c++) {  // column by column, so a texture is read in order
    const Column &a = column[c];
    const fix step = (STONE << 16) / a.high;
    const int top = min(max(a.top - y, 0), rows), bottom = min(max(a.top + a.high - y, 0), rows);
    uint16_t *to = px + c;
    int r = 0;
    for (; r < top; r++, to += W) *to = ceiling;
    for (fix v = (y + r - a.top) * step; r < bottom; r++, to += W, v += step) *to = a.from[v >> 16 & (STONE - 1)];
    for (; r < rows; r++, to += W) *to = floor;
  }
}
```

**A flat world seen at a slant,** as in Super Mario Kart (Mode 7).

```cpp
// ground.h: ground() in band()
#pragma once
#include "display.h"

extern const uint8_t world[256 * 256];   // its picture, a byte for each pixel. It repeats at the edges
extern const uint16_t worldColors[256];  // what the bytes mean, from rgb()
constexpr int HORIZON = H / 3;           // the first row of the ground

// x, y: where one is, in pixels of the world. high: how far above it. angle: where one looks
void ground(uint16_t *px, int row, int rows, float x, float y, float high, float angle) {
  const float dx = cosf(angle), dy = sinf(angle);
  for (; rows--; row++, px += W) {
    if (row < HORIZON) continue;         // the sky is yours
    const float across = high / (row - HORIZON + 1), ahead = across * W * 0.6f;  // how wide a pixel is here, and how far away this row
    const fix du = toFix(-dy * across), dv = toFix(dx * across);
    fix u = toFix(fmodf(x + dx * ahead + dy * across * W / 2, 256)), v = toFix(fmodf(y + dy * ahead - dx * across * W / 2, 256));
    for (int c = 0; c < W; c++, u += du, v += dv) px[c] = worldColors[world[(v >> 8 & 0xff00) | (u >> 16 & 0xff)]];
  }
}
```

**A world of tiles,** for platform games and everything seen from above.

```cpp
// tiles.h: tiles() in band()
#pragma once
#include "display.h"

constexpr int TILE = 16, LEVEL_W = 64, LEVEL_H = 16;  // pixels of a tile on each side, and tiles of the level. All powers of 2: at its end it begins anew
extern const char level[];                            // LEVEL_W * LEVEL_H characters: a space leaves what is behind it, the others are tiles
extern const uint16_t *pictures[];                    // TILE * TILE pixels for each tile, '0' first, row after row

// left, top: the pixel of the level that is in the upper left corner
void tiles(uint16_t *px, int y, int rows, int left, int top) {
  for (; rows--; y++, px += W) {
    const int v = (y + top) & (LEVEL_H * TILE - 1), u = left & (LEVEL_W * TILE - 1);
    const char *line = level + v / TILE * LEVEL_W;
    for (int x = -(u % TILE), c = u / TILE; x < W; x += TILE, c++) {
      const char tile = line[c & (LEVEL_W - 1)];
      const int a = max(x, 0), b = min(x + TILE, W);
      if (tile != ' ') memcpy(px + a, pictures[tile - '0'] + v % TILE * TILE + a - x, (b - a) * 2);
    }
  }
}
```

## rp2-stm32-small: Pico, STM32, and AVR or CH32 with an OLED
**Pico and Pico 2:** choose 125 MHz as CPU speed (`freq=125` in the FQBN of arduino-pico). Half of that, 62.5 MHz, is the most that [the RP2040 allows](https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf) for SPI. At the usual speeds it's less: 24 MHz on a Pico at 200, and 37.5 on a Pico 2 at 150. `spi_get_baudrate(LCD_SPI)` says what it really is. A virtual Pico draws the ball from pipeline 68 times a second, with 240 x 240 pixels.

```cpp
// display.h: for a Raspberry Pi Pico or Pico 2. Both cores draw a band while DMA sends the one before
#pragma once
#define SWAP 0  // SPI sends 16 bits at once here, the high byte first
#include <Arduino.h>
#include <hardware/clocks.h>
#include <hardware/dma.h>
#include <hardware/spi.h>
#include <initializer_list>
#include "fast.h"

constexpr int W = 240, H = 240, X0 = 0, Y0 = 0, ROWS = 20;
constexpr int PIN_CLK = 10, PIN_DATA = 11, PIN_CS = 9, PIN_DC = 8, PIN_RST = 12;  // 10 and 11 belong to spi1, 18 and 19 to spi0
#define LCD_SPI spi1

static uint16_t buf[2][W * ROWS];
static int channel;
static struct { uint16_t *px; int y, rows; } half;
static volatile bool isHalfThere = false;

static void finish() {
  dma_channel_wait_for_finish_blocking(channel);
  while (spi_is_busy(LCD_SPI)) tight_loop_contents();  // the last pixels are still on their way
}

static void tell(uint8_t command, std::initializer_list<uint8_t> more = {}) {
  spi_set_format(LCD_SPI, 8, SPI_CPOL_0, SPI_CPHA_0, SPI_MSB_FIRST);
  gpio_put(PIN_DC, 0), spi_write_blocking(LCD_SPI, &command, 1), gpio_put(PIN_DC, 1);
  if (more.size()) spi_write_blocking(LCD_SPI, more.begin(), more.size());
}

void loop1() {  // the second core. Started in this way, it also pauses when the first one writes to the flash, for example a high score
  if (isHalfThere) band(half.px, half.y, half.rows), __dmb(), isHalfThere = false;
}

static void both(uint16_t *px, int y, int rows) {
  const int top = rows / 2;
  half = {px + top * W, y + top, rows - top}, __dmb(), isHalfThere = true;
  band(px, y, top);
  while (isHalfThere) tight_loop_contents();
}

void beginDisplay() {  // before Serial1.begin(), because it changes the clock of the UART, too
  const uint32_t hz = clock_get_hz(clk_sys);
  if (hz <= 133000000) clock_configure(clk_peri, 0, CLOCKS_CLK_PERI_CTRL_AUXSRC_VALUE_CLK_SYS, hz, hz);  // a change of the CPU speed has left it at 48 MHz
  spi_init(LCD_SPI, 62500000);
  gpio_set_function(PIN_CLK, GPIO_FUNC_SPI), gpio_set_function(PIN_DATA, GPIO_FUNC_SPI);
  for (int pin : {PIN_CS, PIN_DC, PIN_RST}) gpio_init(pin), gpio_set_dir(pin, GPIO_OUT), gpio_put(pin, 1);
  gpio_put(PIN_RST, 0), delay(10), gpio_put(PIN_RST, 1), gpio_put(PIN_CS, 0);  // nothing else is on this bus
  channel = dma_claim_unused_channel(true);
  dma_channel_config c = dma_channel_get_default_config(channel);
  channel_config_set_transfer_data_size(&c, DMA_SIZE_16);
  channel_config_set_dreq(&c, spi_get_dreq(LCD_SPI, true));
  dma_channel_configure(channel, &c, &spi_get_hw(LCD_SPI)->dr, nullptr, W * ROWS, false);
  delay(120), tell(0x11), delay(120);
  tell(0x3a, {0x55}), tell(0x36, {0}), tell(0x21), tell(0x29);  // for an ST7789. Others: see esp32-displays
}

// Draws the rows from .. to - 1 and sends them
void show(int from = 0, int to = H) {
  static int i = 0;
  for (int y = from; y < to; y += ROWS, i ^= 1) {
    const int rows = min(ROWS, to - y);
    both(buf[i], y, rows);
    finish();
    if (y == from) {
      const int x1 = X0 + W - 1, y0 = Y0 + from, y1 = Y0 + to - 1;
      tell(0x2a, {uint8_t(X0 >> 8), uint8_t(X0), uint8_t(x1 >> 8), uint8_t(x1)});
      tell(0x2b, {uint8_t(y0 >> 8), uint8_t(y0), uint8_t(y1 >> 8), uint8_t(y1)});
      tell(0x2c);
      spi_set_format(LCD_SPI, 16, SPI_CPOL_0, SPI_CPHA_0, SPI_MSB_FIRST);
    }
    dma_channel_transfer_from_buffer_now(channel, buf[i], W * rows);
  }
}
```

**The interpolator** works out where the next texture pixel is while the core draws the one before. It makes the inner loop of `ground()` nearly twice as fast on a Pico, from 23.6 to 12.2 cycles for a pixel, and 14.3 to 9.2 on a Pico 2 (virtual boards, with the same picture). Call beginStream() once on each core, for example in setup() and setup1():

```cpp
// stream.h: the inner loop of ground() for RP2040 and RP2350
#pragma once
#include <hardware/interp.h>
#include "display.h"

static void beginStream(const uint8_t *world) {  // 256 x 256 bytes
  interp_config c = interp_default_config();
  interp_config_set_add_raw(&c, true);
  interp_config_set_shift(&c, 16), interp_config_set_mask(&c, 0, 7);  // the whole part of u: bits 0 to 7 of the address
  interp_set_config(interp0, 0, &c);
  interp_config_set_shift(&c, 8), interp_config_set_mask(&c, 8, 15);  // of v: bits 8 to 15
  interp_set_config(interp0, 1, &c);
  interp0->base[2] = (uintptr_t)world;
}

static void stream(uint16_t *px, int n, fix u, fix v, fix du, fix dv, const uint16_t *colors) {
  interp0->accum[0] = u, interp0->accum[1] = v, interp0->base[0] = du, interp0->base[1] = dv;
  while (n--) *px++ = colors[*(const uint8_t *)interp0->pop[2]];
}
```

**STM32F4,** only compiled, for an F411 and an F407. Other families have other DMA streams and channels: the table of DMA requests in the reference manual has them.

```cpp
// display.h: for an STM32F4 with the Arduino core. DMA sends one band while the next one is drawn
#pragma once
#include <Arduino.h>
#include <initializer_list>
#include "fast.h"

constexpr int W = 240, H = 240, X0 = 0, Y0 = 0, ROWS = 20;
constexpr uint32_t PIN_CS = PA4, PIN_DC = PA3, PIN_RST = PA2;  // the clock is on PA5, the data on PA7: SPI1

static uint16_t buf[2][W * ROWS];
static SPI_HandleTypeDef spi;
static DMA_HandleTypeDef dma;
static volatile bool isBusy = false;
extern "C" void DMA2_Stream3_IRQHandler() { HAL_DMA_IRQHandler(&dma); }
extern "C" void HAL_SPI_TxCpltCallback(SPI_HandleTypeDef *) { isBusy = false; }

static void tell(uint8_t command, std::initializer_list<uint8_t> more = {}) {
  digitalWrite(PIN_DC, LOW), HAL_SPI_Transmit(&spi, &command, 1, 100), digitalWrite(PIN_DC, HIGH);
  if (more.size()) HAL_SPI_Transmit(&spi, (uint8_t *)more.begin(), more.size(), 100);
}

void beginDisplay() {
  for (uint32_t pin : {PIN_CS, PIN_DC, PIN_RST}) pinMode(pin, OUTPUT), digitalWrite(pin, HIGH);
  digitalWrite(PIN_RST, LOW), delay(10), digitalWrite(PIN_RST, HIGH), digitalWrite(PIN_CS, LOW);
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_SPI1_CLK_ENABLE();
  __HAL_RCC_DMA2_CLK_ENABLE();
  GPIO_InitTypeDef pins = {};
  pins.Pin = GPIO_PIN_5 | GPIO_PIN_7, pins.Mode = GPIO_MODE_AF_PP, pins.Speed = GPIO_SPEED_FREQ_VERY_HIGH, pins.Alternate = GPIO_AF5_SPI1;
  HAL_GPIO_Init(GPIOA, &pins);

  spi.Instance = SPI1;
  spi.Init.Mode = SPI_MODE_MASTER, spi.Init.Direction = SPI_DIRECTION_2LINES, spi.Init.DataSize = SPI_DATASIZE_8BIT;
  spi.Init.NSS = SPI_NSS_SOFT, spi.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_2;  // half the clock of its bus, APB2
  HAL_SPI_Init(&spi);
  dma.Instance = DMA2_Stream3, dma.Init.Channel = DMA_CHANNEL_3;
  dma.Init.Direction = DMA_MEMORY_TO_PERIPH, dma.Init.MemInc = DMA_MINC_ENABLE, dma.Init.Mode = DMA_NORMAL, dma.Init.Priority = DMA_PRIORITY_HIGH;
  HAL_DMA_Init(&dma);
  __HAL_LINKDMA(&spi, hdmatx, dma);
  HAL_NVIC_SetPriority(DMA2_Stream3_IRQn, 5, 0), HAL_NVIC_EnableIRQ(DMA2_Stream3_IRQn);

  delay(120), tell(0x11), delay(120);
  tell(0x3a, {0x55}), tell(0x36, {0}), tell(0x21), tell(0x29);  // for an ST7789. Others: see esp32-displays
}

// Draws the rows from .. to - 1 and sends them
void show(int from = 0, int to = H) {
  static int i = 0;
  for (int y = from; y < to; y += ROWS, i ^= 1) {
    const int rows = min(ROWS, to - y);
    band(buf[i], y, rows);
    while (isBusy) {}
    if (y == from) {
      const int x1 = X0 + W - 1, y0 = Y0 + from, y1 = Y0 + to - 1;
      tell(0x2a, {uint8_t(X0 >> 8), uint8_t(X0), uint8_t(x1 >> 8), uint8_t(x1)});
      tell(0x2b, {uint8_t(y0 >> 8), uint8_t(y0), uint8_t(y1 >> 8), uint8_t(y1)});
      tell(0x2c);
    }
    isBusy = true;
    HAL_SPI_Transmit_DMA(&spi, (uint8_t *)buf[i], W * rows * 2);
  }
}
```

**AVR and CH32: an OLED with one bit per pixel.** A whole picture would take half of an Uno's 2 KB of RAM. This draws its eight strips one after the other into 128 bytes, and sends only those that have changed. On a virtual Uno a whole picture took 25 ms, so it kept 30 a second. An SSD1306 on SPI takes 10 MHz instead of 0.4, so there the sending hardly counts. The CH32V003, V203 and X035 were only compiled.
- int has 16 bits on an AVR: a product above 32767 overflows, so write `long(a) * b`.
- Tables and pictures stay in the flash with PROGMEM and pgm_read_byte().

```cpp
// oled.h: an SSD1306 or SH1106 with 128 x 64 pixels on I2C
#pragma once
#include <Arduino.h>
#include <Wire.h>

const uint8_t OLED = 0x3c, LEFT = 0;  // SH1106: LEFT = 2, and in START 0xad, 0x8b instead of 0x8d, 0x14
const uint8_t START[] PROGMEM = {0xae, 0xd5, 0x80, 0xa8, 0x3f, 0xd3, 0, 0x40, 0x8d, 0x14, 0x20, 2, 0xa1, 0xc8, 0xda, 0x12, 0x81, 0xcf, 0xd9, 0xf1, 0xdb, 0x40, 0xa4, 0xa6, 0xaf};

void page(uint8_t *out, uint8_t p);   // yours: draws the rows p * 8 to p * 8 + 7. A byte is a column of 8 pixels, bit 0 on top

static void tell(uint8_t c) { Wire.beginTransmission(OLED), Wire.write(0), Wire.write(c), Wire.endTransmission(); }

void beginOled() {
  Wire.begin(), Wire.setClock(400000);
  for (uint8_t i = 0; i < sizeof START; i++) tell(pgm_read_byte(START + i));
}

void show() {
  static uint8_t out[128];
  static uint16_t was[8];
  for (uint8_t p = 0; p < 8; p++) {
    memset(out, 0, 128), page(out, p);
    uint16_t sum = p + 1;
    for (uint8_t x = 0; x < 128; x++) sum = sum * 31 + out[x];
    if (sum == was[p]) continue;
    was[p] = sum;
    tell(0xb0 | p), tell(LEFT), tell(0x10);
    for (uint8_t x = 0; x < 128; x += 16) Wire.beginTransmission(OLED), Wire.write(0x40), Wire.write(out + x, 16), Wire.endTransmission();
  }
}

// A picture from the flash, 8 pixels high and w columns wide, with its upper left corner at x, y
void stamp(uint8_t *out, uint8_t p, const uint8_t *px, uint8_t w, int x, int y) {
  const int down = y - p * 8;
  if (down < -7 || down > 7) return;
  for (uint8_t i = 0; i < w; i++) {
    if (x + i < 0 || x + i > 127) continue;
    const uint8_t b = pgm_read_byte(px + i);
    out[x + i] |= down < 0 ? b >> -down : b << down;
  }
}

// The pixels from .. to - 1 of row y
void line(uint8_t *out, uint8_t p, int y, int from, int to) {
  if (y >> 3 != p) return;
  for (from = max(from, 0), to = min(to, 128); from < to; from++) out[from] |= 1 << (y & 7);
}
```

```cpp
// oled-game.ino: a ball that jumps along a line
#include "oled.h"

const uint8_t BALL[] PROGMEM = {0x3c, 0x7e, 0xff, 0xff, 0xff, 0xff, 0x7e, 0x3c};
int x = 0, y = 0, up = 0;

void page(uint8_t *out, uint8_t p) { line(out, p, 63, 0, 128), stamp(out, p, BALL, 8, x, y); }

void setup() { beginOled(); }

void loop() {
  static uint32_t next = micros();
  if (int32_t(micros() - next) < 0) return;  // loop() never waits, so buttons and sound go on
  next += 33333;                             // 30 pictures a second
  x = (x + 2) % 128, up++, y += up;
  if (y > 55) y = 55, up = -9;
  show();
}
```

## input-audio: Steer by tilt or buttons, and sound that never waits
One rule for all: nothing in loop() waits. Read each input once per picture, right before the picture is drawn. No delay(), no pulseIn().

**Buttons** between a pin and GND. A contact bounces for less time than a picture takes, so reading once per picture is all the debouncing that they need:

```cpp
// buttons.h
#pragma once
#include <Arduino.h>

const uint8_t BUTTONS[] = {5, 6};
uint8_t held = 0, hit = 0;  // a bit for each: is down, and has just gone down

void beginButtons() { for (uint8_t pin : BUTTONS) pinMode(pin, INPUT_PULLUP); }

void readButtons() {
  uint8_t now = 0;
  for (uint8_t i = 0; i < sizeof BUTTONS; i++) now |= !digitalRead(BUTTONS[i]) << i;
  hit = now & ~held, held = now;
}
```

**A touch panel:** its INT pin says that there is something new. Only then ask the chip over I2C.

**Tilt:** the acceleration says where down is, but every bump disturbs it. The gyroscope is quick and smooth, but it drifts. Together they are quick and steady. A reading takes 0.45 ms at 400 kHz. Both were tried on a virtual board: the MPU-6050 is one of its parts, the QMI8658 was made for this from its data sheet.

```cpp
// tilt.h: how far the board is tilted to one side, from a QMI8658 or an MPU-6050 on I2C
#pragma once
#include <Arduino.h>
#include <Wire.h>

constexpr bool IS_QMI = true;                  // false: MPU-6050
constexpr uint8_t IMU = IS_QMI ? 0x6b : 0x68;  // or 0x6a and 0x69
float tilt = 0;                                // in degrees

static void put(uint8_t reg, uint8_t value) { Wire.beginTransmission(IMU), Wire.write(reg), Wire.write(value), Wire.endTransmission(); }

void beginTilt() {                             // after Wire.begin() and Wire.setClock(400000)
  if (IS_QMI) put(0x02, 0x40), put(0x03, 0x16), put(0x04, 0x46), put(0x08, 3);  // register numbers count up, 4 g, 256 degrees a second, both on
  else put(0x6b, 0), put(0x1a, 3);             // awake, without the fastest shaking
}

void readTilt(float dt) {                      // once per picture. dt: seconds since the last time
  int16_t v[7];                                // acceleration x, y, z, then turning x, y, z. The MPU-6050 has its temperature in between
  const int count = IS_QMI ? 6 : 7;
  Wire.beginTransmission(IMU), Wire.write(IS_QMI ? 0x35 : 0x3b), Wire.endTransmission(false);
  if (Wire.requestFrom(IMU, uint8_t(count * 2)) < count * 2) return;
  for (int i = 0; i < count; i++) {
    const int a = Wire.read(), b = Wire.read();
    v[i] = int16_t(IS_QMI ? b << 8 | a : a << 8 | b);
  }
  const float slope = atan2f(v[1], v[2]) * 57.3f, turn = v[count - 3] / (IS_QMI ? 128.0f : 131.0f);  // around x. Around y: v[0], and -v[count - 2]
  const float k = 0.5f / (0.5f + dt);          // for half a second it believes the gyroscope, in the long run the acceleration
  tilt = k * (tilt + turn * dt) + (1 - k) * slope;
}
```

**A buzzer:** `tone(pin, hz, ms)` returns at once on all these cores. On an ESP32 the tones wait in a queue, so keep them short.

**A loudspeaker** at an I2S amplifier such as the MAX98357A: a task of its own feeds it. A codec such as the ES8311 also needs MCLK and its settings over I2C, from the example of the board's maker.

```cpp
// sound.h: four voices for an ESP32 with I2S
#pragma once
#include <Arduino.h>
#include <driver/i2s_std.h>

constexpr int RATE = 22050, PIECE = 128;  // samples a second, and in one go: 6 ms
static struct Voice { volatile uint32_t step; volatile int32_t size, fade; volatile bool isNoise; } voice[4];
static i2s_chan_handle_t speaker;

// Returns at once. size: 0 to 1, together not above 1. fade: 0 goes on for ever, 0.02 is a short note. Noise is for crashes and tyres
void play(int v, float hz, float size = 0.2f, float fade = 0.02f, bool isNoise = false) {
  voice[v].step = uint32_t(hz * (4294967296.0f / RATE));
  voice[v].fade = int32_t(fade * 32768);
  voice[v].isNoise = isNoise;
  voice[v].size = int32_t(size * 32767);
}

static void feed(void *) {
  static int16_t out[PIECE * 2];
  uint32_t at[4] = {}, dice = 1;
  for (;;) {
    for (int i = 0; i < PIECE; i++) {
      int32_t sum = 0;
      for (int v = 0; v < 4; v++) {
        const uint32_t was = at[v];
        at[v] += voice[v].step;
        if (voice[v].isNoise && at[v] < was) dice = dice >> 1 ^ (dice & 1 ? 0xb4bcd35c : 0);
        sum += (voice[v].isNoise ? dice & 1 : at[v] >> 31) ? voice[v].size : -voice[v].size;
      }
      out[2 * i] = out[2 * i + 1] = int16_t(constrain(sum, -32768, 32767));
    }
    for (Voice &v : voice) if (v.fade) v.size = max<int32_t>(0, v.size - (v.size * v.fade >> 15) - 1);
    size_t written;
    i2s_channel_write(speaker, out, sizeof out, &written, portMAX_DELAY);  // waits here until there is room
  }
}

void beginSound(int bclk, int ws, int data, int mclk = -1) {
  i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  channel.dma_desc_num = 4, channel.dma_frame_num = PIECE, channel.auto_clear = true;
  i2s_new_channel(&channel, &speaker, nullptr);
  i2s_std_config_t config = {};
  config.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(RATE);
  config.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO);
  config.gpio_cfg = {gpio_num_t(mclk), gpio_num_t(bclk), gpio_num_t(ws), gpio_num_t(data), I2S_GPIO_UNUSED, {}};
  i2s_channel_init_std_mode(speaker, &config);
  i2s_channel_enable(speaker);
  xTaskCreatePinnedToCore(feed, "sound", 3072, nullptr, 5, nullptr, 0);
}

// One note after the other, each ms long: half tones from 440 Hz, PAUSE for silence. Call it once per picture
constexpr int8_t PAUSE = 127;
void tune(const int8_t *notes, int count, uint32_t ms) {
  static uint32_t next = 0;
  static int i = 0;
  if (int32_t(millis() - next) < 0) return;
  next = millis() + ms;
  const int8_t note = notes[i++ % count];
  if (note != PAUSE) play(0, 440 * powf(2, note / 12.0f));
}
```

An engine that follows the speed: `play(1, 40 + speed * 3, 0.1f, 0)` once per picture.
