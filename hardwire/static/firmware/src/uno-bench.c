// Hardwire bench demo for the Arduino Uno (ATmega328P) and the Mega (ATmega2560), 16 MHz. Plain C, no Arduino core.
//
//   OLED    SSD1306 128x64, I2C 0x3C   SDA A4, SCL A5; on the Mega D20, D21
//   Ring    16 x WS2812                D6
//   Buttons A, B (to GND)              D2, D3
//   Knob    potentiometer              A0
//   Sensor  TMP36 temperature          A1
//   LED     PWM                        D9, plus the on-board LED on D13
//
// Serial, 115200 baud: prints "temp:23.4,knob:512,fps:33" ten times a second.
// Send help, mode, shape, or say <text>.

#include "font5x7.h"
#include "uno.h"

// D9, D13 and D6 on both boards
#ifdef __AVR_ATmega2560__
#define BRIGHTNESS OCR2B
#define LAMP PB7
#define RING_PORT PORTH
#define RING_PIN PH3
#define WRITE(level) "st %a[port], %[" level "] \n" // two cycles, because this port is out of reach for out
#define ONE_LESS ""
#define PLACE "e"(&RING_PORT)
#else
#define BRIGHTNESS OCR1A
#define LAMP PB5
#define RING_PORT PORTD
#define RING_PIN PD6
#define WRITE(level) "out %[port], %[" level "] \n"
#define ONE_LESS "nop \n"
#define PLACE "I"(_SFR_IO_ADDR(RING_PORT))
#endif

#define PIXELS 16
#define FRAME_MS 30

// ---- OLED ----------------------------------------------------------------------------------

static uint8_t fb[8][128];

// The byte after the address says whether commands (0x00) or pixels (0x40) follow.
static void oled_begin(uint8_t control) {
  twi_begin(0x3C);
  twi_send(control);
}

static const uint8_t oled_init[] PROGMEM = {
    0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20, 0x00, 0xA1,
    0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF};

// Send one rectangle of the frame buffer: columns x0..x1, pages p0..p1.
static void oled_push(uint8_t x0, uint8_t x1, uint8_t p0, uint8_t p1) {
  oled_begin(0x00);
  twi_send(0x21), twi_send(x0), twi_send(x1);
  twi_send(0x22), twi_send(p0), twi_send(p1);
  twi_end();
  oled_begin(0x40);
  for (uint8_t p = p0; p <= p1; p++)
    for (uint8_t x = x0; x <= x1; x++) twi_send(fb[p][x]);
  twi_end();
}

static uint8_t text(uint8_t x, uint8_t page, const char *s, uint8_t invert) {
  for (; *s && x < 123; s++, x += 6)
    for (uint8_t i = 0; i < 6; i++) {
      uint8_t bits = i < 5 ? pgm_read_byte(&font[*s - 32][i]) : 0;
      fb[page][x + i] = bits ^ invert;
    }
  return x;
}

// Double-size text, two pages tall.
static uint8_t text2(uint8_t x, uint8_t page, const char *s) {
  for (; *s && x < 119; s++, x += *s == '.' || s[-1] == '.' ? 9 : 12)
    for (uint8_t i = 0; i < 5; i++) {
      uint8_t bits = pgm_read_byte(&font[*s - 32][i]);
      uint16_t tall = 0;
      for (uint8_t b = 0; b < 8; b++)
        if (bits & (1 << b)) tall |= 3 << (b * 2);
      for (uint8_t k = 0; k < 2; k++) {
        fb[page][x + i * 2 + k] = tall;
        fb[page + 1][x + i * 2 + k] = tall >> 8;
      }
    }
  return x;
}

static void dot(uint8_t x, uint8_t y) {
  if (x < 64 && y < 56) fb[y >> 3][x] |= 1 << (y & 7);
}

static void edge(int8_t x0, int8_t y0, int8_t x1, int8_t y1) {
  int8_t dx = abs(x1 - x0), dy = -abs(y1 - y0);
  int8_t sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  int16_t err = dx + dy;
  for (;;) {
    dot(x0, y0);
    if (x0 == x1 && y0 == y1) return;
    int16_t e2 = 2 * err;
    if (e2 >= dy) err += dy, x0 += sx;
    if (e2 <= dx) err += dx, y0 += sy;
  }
}

// ---- Wireframes ------------------------------------------------------------------------------

static const uint8_t quarter[65] PROGMEM = {
    0,   3,   6,   9,   12,  16,  19,  22,  25,  28,  31,  34,  37,  40,  43,  46,  49,
    51,  54,  57,  60,  63,  65,  68,  71,  73,  76,  78,  81,  83,  85,  88,  90,  92,
    94,  96,  98,  100, 102, 104, 106, 107, 109, 111, 112, 113, 115, 116, 117, 118, 120,
    121, 122, 122, 123, 124, 125, 125, 126, 126, 126, 127, 127, 127, 127};

static int8_t sine(uint8_t a) {
  uint8_t i = a & 63;
  int8_t v = pgm_read_byte(&quarter[a & 64 ? 64 - i : i]);
  return a & 128 ? -v : v;
}
#define cosine(a) sine((uint8_t)((a) + 64))

typedef struct {
  uint8_t points, edges;
  const int8_t (*point)[3];
  const uint8_t (*edge)[2];
} Shape;

static const int8_t cube_p[][3] PROGMEM = {{-34, -34, -34}, {34, -34, -34}, {34, 34, -34}, {-34, 34, -34},
                                           {-34, -34, 34},  {34, -34, 34},  {34, 34, 34},  {-34, 34, 34}};
static const uint8_t cube_e[][2] PROGMEM = {{0, 1}, {1, 2}, {2, 3}, {3, 0}, {4, 5}, {5, 6},
                                            {6, 7}, {7, 4}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};
static const int8_t octa_p[][3] PROGMEM = {{56, 0, 0}, {-56, 0, 0}, {0, 56, 0}, {0, -56, 0}, {0, 0, 56}, {0, 0, -56}};
static const uint8_t octa_e[][2] PROGMEM = {{0, 2}, {0, 3}, {0, 4}, {0, 5}, {1, 2}, {1, 3},
                                            {1, 4}, {1, 5}, {2, 4}, {4, 3}, {3, 5}, {5, 2}};
#define G 52
#define S 32
static const int8_t icosa_p[][3] PROGMEM = {{-S, G, 0},  {S, G, 0},  {-S, -G, 0}, {S, -G, 0}, {0, -S, G},  {0, S, G},
                                            {0, -S, -G}, {0, S, -G}, {G, 0, -S},  {G, 0, S},  {-G, 0, -S}, {-G, 0, S}};
static const uint8_t icosa_e[][2] PROGMEM = {
    {0, 1}, {0, 5}, {0, 7}, {0, 10}, {0, 11}, {1, 5}, {1, 7}, {1, 8}, {1, 9}, {2, 3},
    {2, 4}, {2, 6}, {2, 10}, {2, 11}, {3, 4}, {3, 6}, {3, 8}, {3, 9}, {4, 5}, {4, 9},
    {4, 11}, {5, 9}, {5, 11}, {6, 7}, {6, 8}, {6, 10}, {7, 8}, {7, 10}, {8, 9}, {10, 11}};
static const Shape shapes[] = {{8, 12, cube_p, cube_e}, {12, 30, icosa_p, icosa_e}, {6, 12, octa_p, octa_e}};

static void draw_shape(const Shape *s, uint8_t ax, uint8_t ay) {
  int8_t px[12], py[12];
  int8_t sx = sine(ax), cx = cosine(ax), sy = sine(ay), cy = cosine(ay);
  for (uint8_t i = 0; i < s->points; i++) {
    int8_t x = pgm_read_byte(&s->point[i][0]);
    int8_t y = pgm_read_byte(&s->point[i][1]);
    int8_t z = pgm_read_byte(&s->point[i][2]);
    int16_t x1 = (x * cy + z * sy) >> 7, z1 = (z * cy - x * sy) >> 7;
    int16_t y1 = (y * cx - z1 * sx) >> 7, z2 = (z1 * cx + y * sx) >> 7;
    int16_t depth = z2 + 190;
    px[i] = 32 + x1 * 92 / depth;
    py[i] = 28 + y1 * 92 / depth;
  }
  for (uint8_t p = 0; p < 7; p++) memset(fb[p], 0, 64);
  for (uint8_t i = 0; i < s->edges; i++) {
    uint8_t a = pgm_read_byte(&s->edge[i][0]), b = pgm_read_byte(&s->edge[i][1]);
    edge(px[a], py[a], px[b], py[b]);
  }
}

// ---- LED ring --------------------------------------------------------------------------------

static uint8_t ring[PIXELS * 3]; // green, red, blue

// One WS2812 bit is 20 cycles: high for 6 (a 0) or 13 (a 1), then low.
static void ring_show(void) {
  const uint8_t *p = ring;
  uint16_t n = sizeof ring;
  uint8_t hi = RING_PORT | _BV(RING_PIN), lo = RING_PORT & ~_BV(RING_PIN), byte, bits;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    asm volatile(
        "1: ld   %[byte], %a[p]+   \n"
        "   ldi  %[bits], 8        \n"
        "2:                        \n" WRITE("hi")
        "   nop\n nop\n nop        \n" ONE_LESS
        "   sbrs %[byte], 7        \n" WRITE("lo")
        "   lsl  %[byte]           \n"
        "   nop\n nop\n nop\n nop\n nop \n" WRITE("lo")
        "   nop\n nop              \n" ONE_LESS
        "   dec  %[bits]           \n"
        "   brne 2b                \n"
        "   sbiw %[n], 1           \n"
        "   brne 1b                \n"
        : [p] "+e"(p), [n] "+w"(n), [byte] "=&r"(byte), [bits] "=&d"(bits)
        : [port] PLACE, [hi] "r"(hi), [lo] "r"(lo));
  }
}

static void ring_set(uint8_t i, uint8_t r, uint8_t g, uint8_t b) {
  ring[i * 3] = g, ring[i * 3 + 1] = r, ring[i * 3 + 2] = b;
}

// Colour wheel: 0..255 goes red, green, blue and back to red.
static void ring_hue(uint8_t i, uint8_t hue, uint8_t level) {
  uint8_t third = hue / 85, f = (hue % 85) * 3;
  uint8_t up = (uint16_t)f * level >> 8, down = (uint16_t)(255 - f) * level >> 8;
  if (third == 0) ring_set(i, down, up, 0);
  else if (third == 1) ring_set(i, 0, down, up);
  else ring_set(i, up, 0, down);
}

static void ring_draw(uint8_t mode, uint8_t phase, uint16_t knob) {
  uint8_t head = phase >> 4;
  for (uint8_t i = 0; i < PIXELS; i++) {
    if (mode == 0) ring_hue(i, phase + i * 16, 150);
    else if (mode == 1) {
      uint8_t behind = (head - i) & (PIXELS - 1);
      uint8_t level = behind < 7 ? 200 >> behind : 0;
      ring_set(i, level >> 2, level, level >> 1);
    } else if (mode == 2) {
      if (i < (knob + 32) >> 6) ring_hue(i, 85 - i * 5, 170);
      else ring_set(i, 2, 2, 3);
    } else ring_set(i, 0, 0, 0);
  }
  ring_show();
}

// ---- Main ------------------------------------------------------------------------------------

int main(void) {
  start();
#ifdef __AVR_ATmega2560__
  DDRB = _BV(PB7);
  DDRH = _BV(PH6) | _BV(PH3);
  TCCR2A = _BV(COM2B1) | _BV(WGM21) | _BV(WGM20), TCCR2B = _BV(CS22); // 976 Hz PWM
#else
  DDRB = _BV(PB1) | _BV(PB5);
  DDRD = _BV(PD6);
  TCCR1A = _BV(COM1A1) | _BV(WGM10), TCCR1B = _BV(WGM12) | _BV(CS11) | _BV(CS10);
#endif
  TWBR = 12; // 400 kHz
  oled_begin(0x00);
  for (uint8_t i = 0; i < sizeof oled_init; i++) twi_send(pgm_read_byte(&oled_init[i]));
  twi_end();
  text(74, 0, "HARDWIRE", 0);
  oled_push(0, 127, 0, 7);

  puts_P_(PSTR("\r\nHardwire bench demo, ATmega" CHIP " at 16 MHz\r\n"));

  char say[22] = "ATMEGA" CHIP "    16 MHZ", buf[12];
  uint8_t shape = 0, mode = 0, frames = 0, fps = 0, say_dirty = 1;
  uint16_t ax = 0, ay = 0, phase = 0;
  uint32_t next = 0, report = 0, second = 1000;

  for (;;) {
    uint32_t t = now();
    if ((int32_t)(t - next) < 0) {
      sleep_mode();
      continue;
    }
    next = t + FRAME_MS;

    uint16_t knob = adc(0);
    int16_t temp = temperature();
    BRIGHTNESS = (uint32_t)(knob >> 2) * (knob >> 2) / 255;
    if (t % 1000 < 60) PORTB |= _BV(LAMP);
    else PORTB &= ~_BV(LAMP);

    uint8_t hit;
    ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { hit = pressed, pressed = 0; }
    if (line_ready) {
      if (!strncmp_P(line, PSTR("say "), 4)) {
        memset(say, ' ', 20);
        memcpy(say, line + 4, strnlen(line + 4, 20));
        say_dirty = 1;
      } else if (!strcmp_P(line, PSTR("mode"))) hit |= 2;
      else if (!strcmp_P(line, PSTR("shape"))) hit |= 1;
      else puts_P_(PSTR("commands: help, mode, shape, say <text>\r\n"));
      line_ready = 0;
    }
    if (hit & 1) shape = (shape + 1) % 3;
    if (hit & 2) mode = (mode + 1) % 4;

    uint8_t speed = 1 + (knob >> 7);
    ax += speed * 40, ay += speed * 64, phase += 2 + (knob >> 8);
    draw_shape(&shapes[shape], ax >> 6, ay >> 6);
    oled_push(0, 63, 0, 6);
    ring_draw(mode, phase, knob);
    frames++;

    if ((int32_t)(t - report) >= 0) {
      report = t + 100;
      fixed1(buf, temp);
      for (uint8_t p = 2; p < 7; p++) memset(&fb[p][68], 0, 60);
      uint8_t x = text2(70, 2, buf);
      fb[2][x] = fb[2][x + 3] = 6, fb[2][x + 1] = fb[2][x + 2] = 9; // degree sign
      for (uint8_t i = 0; i < 52; i++)
        fb[5][72 + i] = i < knob / 20 ? 0x7E : i == 51 ? 0x7E : 0x42;
      oled_push(68, 127, 2, 5);

      puts_P_(PSTR("temp:")), put_str(buf);
      puts_P_(PSTR(",knob:")), put_str(itoa(knob, buf, 10));
      puts_P_(PSTR(",fps:")), put_str(itoa(fps, buf, 10));
      puts_P_(PSTR("\r\n"));
    }
    if ((int32_t)(t - second) >= 0) second += 1000, fps = frames, frames = 0;
    if (say_dirty) {
      say_dirty = 0;
      memset(fb[7], 0xFF, 128);
      text(4, 7, say, 0xFF);
      oled_push(0, 127, 7, 7);
    }
  }
}
