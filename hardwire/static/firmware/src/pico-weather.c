// A weather station on e-paper, for the Raspberry Pi Pico (RP2040, 125 MHz). Bare metal: no SDK, no boot ROM calls.
//
//   Display SSD1680 250x122, SPI1      SCK GP10, MOSI GP11, CS GP9, DC GP8, RST GP12, BUSY GP13
//   Climate BME280, I2C at 0x76        SDA GP4, SCL GP5
//   Battery ADS1115, I2C at 0x48       the same two pins. Its input A0 gets half of the battery's voltage from two equal resistors
//   Tilt    MPU-6050, I2C at 0x68      the same two pins
//   Button  to GND                     GP14
//
// It works without the battery meter and the tilt sensor too. With the tilt sensor it notices when it hangs upside down, and turns its picture. The button
// changes between Celsius and Fahrenheit. Only what has changed is drawn anew. After many small changes the whole paper is refreshed once.
// Serial on UART0 (GP0, GP1), 115200 baud: "temp:22.5", "humidity:45", "pressure:1013" and "battery:3.912" once a second.

#include "pico.h"

enum { SDA = 4, SCL = 5, BUSY = 13, BME280 = 0x76, ADS1115 = 0x48, MPU6050 = 0x68 };

// ---- I2C, with the pins moved by hand ----------------------------------------------------------

// Nobody drives a wire high. The chip pulls it low or lets go, and a resistor does the rest.
static void wire(int n, int high) { REG(SIO + (high ? 0x28 : 0x24)) = 1 << n; }
static int is_high(int n) { return REG(SIO + 4) >> n & 1; }
static void half(void) { // of a bit, about 1.5 us
  for (int i = 0; i < 48; i++) asm volatile("nop");
}

static void bus_start(void) {
  put(SDA, 0), put(SCL, 0);
  wire(SDA, 1), wire(SCL, 1);
  pin(SDA, F_SIO, PAD_PULL_UP);
  pin(SCL, F_SIO, PAD_PULL_UP);
}

static int clock_bit(int high) {
  wire(SDA, high), half();
  wire(SCL, 1), half();
  int in = is_high(SDA);
  wire(SCL, 0);
  return in;
}
static int send_byte(int byte) { // 1 if somebody has taken it
  for (int i = 7; i >= 0; i--) clock_bit(byte >> i & 1);
  return !clock_bit(1);
}
static int take_byte(int more) {
  int byte = 0;
  for (int i = 0; i < 8; i++) byte = byte << 1 | clock_bit(1);
  clock_bit(!more);
  return byte;
}
static int begin(int address, int reads) {
  wire(SDA, 1), half();
  wire(SCL, 1), half();
  wire(SDA, 0), half();
  wire(SCL, 0);
  return send_byte(address << 1 | reads);
}
static void end(void) {
  wire(SDA, 0), half();
  wire(SCL, 1), half();
  wire(SDA, 1), half();
}

// Both give 1 if the chip is there.
static int put_registers(int address, int first, const uint8_t *bytes, int n) {
  int isThere = begin(address, 0) && send_byte(first);
  while (isThere && n--) send_byte(*bytes++);
  end();
  return isThere;
}
static int get_registers(int address, int first, uint8_t *bytes, int n) {
  int isThere = begin(address, 0) && send_byte(first) && begin(address, 1);
  while (isThere && n--) *bytes++ = take_byte(n);
  end();
  return isThere;
}

// ---- Sensors -----------------------------------------------------------------------------------

static struct {
  int celsius, humidity, pressure; // in hundredths of a degree, tenths of a percent, Pa
  int battery;                     // in mV, or -1
  int isTurned;                    // it hangs upside down
} air;
static uint8_t trim[26], trim2[7]; // what the maker has measured on this very BME280

static int word(const uint8_t *at) { return at[0] | at[1] << 8; }
static int number(const uint8_t *at) { return (int16_t)word(at); }

static int climate_start(void) {
  int isThere = get_registers(BME280, 0x88, trim, 26) && get_registers(BME280, 0xe1, trim2, 7);
  put_registers(BME280, 0xf2, (uint8_t[]){1}, 1);    // measure the humidity once,
  put_registers(BME280, 0xf4, (uint8_t[]){0x27}, 1); // temperature and pressure too, again and again
  return isThere;
}

// The formulas of the datasheet, in whole numbers.
static void climate(void) {
  uint8_t in[8];
  if (!get_registers(BME280, 0xf7, in, 8)) return;
  int64_t p = in[0] << 12 | in[1] << 4 | in[2] >> 4, t = in[3] << 12 | in[4] << 4 | in[5] >> 4, h = in[6] << 8 | in[7];
#define T(n) (n == 1 ? word(trim) : number(trim + 2 * n - 2))
#define P(n) (n == 1 ? word(trim + 6) : number(trim + 4 + 2 * n))
  int64_t d = t - 16 * T(1), fine = (d * T(2) >> 14) + ((d * d >> 17) * T(3) >> 17);
  air.celsius = fine * 5 >> 8;

  int64_t a = fine / 2 - 64000, b = ((a * a * P(6) >> 15) + a * P(5) * 2) / 4 + ((int64_t)P(4) << 16);
  int64_t c = ((int64_t)P(1) << 20) + (P(1) * ((P(3) * a * a >> 19) + P(2) * a) >> 14);
  if (!c) return;
  int64_t q = ((((1048576 - p) << 12) - b) * 6250 << 16) / c >> 8;
  air.pressure = q + ((P(9) * q * q >> 31) + (q * P(8) >> 15) + P(7)) / 16;

  int h1 = trim[25], h2 = number(trim2), h3 = trim2[2], h4 = (int8_t)trim2[3] * 16 | (trim2[4] & 15), h5 = (int8_t)trim2[5] * 16 | trim2[4] >> 4, h6 = (int8_t)trim2[6];
  a = fine - 76800;
  int64_t x = (h << 14) - ((int64_t)h4 << 20) - h5 * a, k = (1 << 26) + h6 * a + (h6 * a >> 13) * (h3 * a >> 13);
  int64_t v = x * h2 * (k >> 10) >> 36; // in 1024ths of a percent
  v -= v * v * h1 >> 29;
  air.humidity = v < 0 ? 0 : v > 102400 ? 1000 : v * 10 >> 10;
}

// Reads what it has measured since the last call, and starts the next measurement: A0 against ground, up to 4.096 V.
static void battery(void) {
  uint8_t in[2];
  static int isMeasured;
  if (!isMeasured) air.battery = -1;
  else if (get_registers(ADS1115, 0, in, 2)) air.battery = (int16_t)(in[0] << 8 | in[1]) / 8 * 2;
  isMeasured = put_registers(ADS1115, 1, (uint8_t[]){0xc3, 0x83}, 2);
}

static void tilt(void) {
  uint8_t in[6];
  static int isAwake;
  if (!isAwake) isAwake = put_registers(MPU6050, 0x6b, (uint8_t[]){0}, 1);
  if (!isAwake || !get_registers(MPU6050, 0x3b, in, 6)) return;
  int z = (int16_t)(in[4] << 8 | in[5]); // 16384 is the pull of the earth
  if (z < -8000) air.isTurned = 1;
  if (z > 8000) air.isTurned = 0;
}

// ---- Paper --------------------------------------------------------------------------------------

// The memory of the display has 250 rows of 122 pixels. The picture lies across. A bit that is set is white.
enum { W = 250, H = 122, STRIDE = 16, SIZE = W * STRIDE };
static uint8_t picture[SIZE], shown[SIZE];
static int changes; // how many small ones there were since the last whole refresh
static int isDrawing;

static void command(uint8_t op, const uint8_t *args, int n) { tft_command(op, args, n); }
#define COMMAND(op, ...) command(op, (uint8_t[]){__VA_ARGS__}, sizeof (uint8_t[]){__VA_ARGS__})

static void paper_start(void) {
  output(CS, 0);
  output(DC, 1);
  output(RST, 0);
  pin(BUSY, F_SIO, PAD_OUT);
  pin(SCK, F_SPI, PAD_OUT);
  pin(MOSI, F_SPI, PAD_OUT);
  REG(SPI1 + 0x10) = 8; // 15.6 MHz
  spi_width(8);
  sleep_until(now() + 10000);
  put(RST, 1);
  sleep_until(now() + 10000);
  command(0x12, 0, 0); // everything as after power on
  while (is_high(BUSY)) sleep_until(now() + 1000);
  COMMAND(0x01, W - 1, 0, 0);       // rows
  COMMAND(0x11, 3);                 // bytes go to the right, then down
  COMMAND(0x44, 0, STRIDE - 1);
  COMMAND(0x45, 0, 0, W - 1, 0);
  COMMAND(0x3c, 0x05);              // the rim follows the white
  COMMAND(0x21, 0, 0x80);           // the glass has the columns from 8 on
  COMMAND(0x18, 0x80);              // its own temperature sensor chooses the waveform
}

static void store(uint8_t plane, const uint8_t *from) {
  COMMAND(0x4e, 0);
  COMMAND(0x4f, 0, 0);
  command(plane, from, SIZE);
}

// Shows the picture. The paper is busy for a while then.
static void refresh(void) {
  int isWhole = changes % 40 == 0;
  store(0x24, picture);
  if (isWhole) store(0x26, picture);
  COMMAND(0x22, isWhole ? 0xf7 : 0xff);
  command(0x20, 0, 0);
  for (int i = 0; i < SIZE; i++) shown[i] = picture[i];
  changes++;
  isDrawing = 1;
}

// 1 if it can take the next picture. It has to know the old one to see what changes.
static int is_ready(void) {
  if (is_high(BUSY)) return 0;
  if (isDrawing) store(0x26, shown);
  isDrawing = 0;
  return 1;
}

// ---- Drawing -----------------------------------------------------------------------------------

// A place is in sixteenths of a pixel from here on, unless it says so.
static void dot(int x, int y, int black) { // in pixels
  if ((unsigned)x >= W || (unsigned)y >= H) return;
  if (air.isTurned) x = W - 1 - x, y = H - 1 - y;
  uint8_t *at = &picture[x * STRIDE + ((H - 1 - y) >> 3)], bit = 0x80 >> ((H - 1 - y) & 7);
  if (black) *at &= ~bit;
  else *at |= bit;
}
static void box(int x, int y, int w, int h, int black) { // in pixels
  for (int j = y; j < y + h; j++)
    for (int i = x; i < x + w; i++) dot(i, j, black);
}
static void disc(int cx, int cy, int r, int black) {
  for (int y = (cy - r) >> 4; y <= (cy + r) >> 4; y++)
    for (int x = (cx - r) >> 4; x <= (cx + r) >> 4; x++) {
      int dx = x * 16 + 8 - cx, dy = y * 16 + 8 - cy;
      if (dx * dx + dy * dy <= r * r) dot(x, y, black);
    }
}
static void line_to(int x, int y, int x1, int y1, int r) {
  int dx = x1 - x, dy = y1 - y, far = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy), n = far / 12 + 1;
  for (int i = 0; i <= n; i++) disc(x + dx * i / n, y + dy * i / n, r, 1);
}
// Angles are 64ths of a turn, clockwise from the right.
static void arc(int cx, int cy, int radius, int from, int to, int r) {
  int step = 2000 / (radius + 16) + 1;
  for (int a = from * 16; a <= to * 16; a += step) disc(cx + (radius * COS(a) >> 14), cy + (radius * SIN(a) >> 14), r, 1);
}

// Digits and signs as a pen draws them, in a box of 40 by 64. First how wide it is, then strokes: 1 and two points, or 2, a middle, a radius and two angles.
enum { END, LINE, ARC };
static const uint8_t signs[][24] = {
    {40, ARC, 20, 20, 20, 32, 64, LINE, 40, 20, 40, 44, ARC, 20, 44, 20, 0, 32, LINE, 0, 44, 0, 20},
    {24, LINE, 6, 14, 22, 0, LINE, 22, 0, 22, 64},
    {40, ARC, 20, 20, 20, 33, 70, LINE, 37, 31, 0, 64, LINE, 0, 64, 40, 64},
    {40, ARC, 20, 16, 16, 36, 80, ARC, 20, 47, 17, 48, 92},
    {40, LINE, 26, 0, 0, 44, LINE, 0, 44, 40, 44, LINE, 30, 28, 30, 64},
    {40, LINE, 36, 0, 8, 0, LINE, 8, 0, 5, 29, ARC, 20, 44, 20, 41, 90},
    {40, ARC, 20, 44, 20, 0, 64, LINE, 2, 36, 24, 0},
    {40, LINE, 0, 0, 40, 0, LINE, 40, 0, 14, 64},
    {40, ARC, 20, 15, 15, 0, 64, ARC, 20, 46, 18, 0, 64},
    {40, ARC, 20, 20, 20, 0, 64, LINE, 38, 28, 16, 64},
    {4, LINE, 2, 64, 2, 64},                                                                 // .
    {30, LINE, 2, 34, 28, 34},                                                               // -
    {44, ARC, 9, 12, 9, 0, 64, LINE, 38, 0, 6, 64, ARC, 35, 52, 9, 0, 64},                   // %
    {20, ARC, 10, 10, 10, 0, 64},                                                            // o, the sign for degrees
    {38, ARC, 20, 20, 20, 32, 58, LINE, 0, 20, 0, 44, ARC, 20, 44, 20, 6, 32},               // C
    {34, LINE, 0, 0, 0, 64, LINE, 0, 0, 34, 0, LINE, 0, 30, 28, 30},                         // F
};

// x, y: its upper left corner in pixels. height in pixels, pen: half its width in sixteenths. Returns where the next one begins.
static int sign(int x, int y, int height, int pen, char c) {
  const uint8_t *at = signs[c >= '0' && c <= '9' ? c - '0' : c == '.' ? 10 : c == '-' ? 11 : c == '%' ? 12 : c == 'o' ? 13 : c == 'C' ? 14 : 15], *last = at + 24;
  int width = *at++;
#define X(i) (x * 16 + at[i] * height / 4)
#define Y(i) (y * 16 + at[i] * height / 4)
  while (at < last && *at) {
    if (*at == LINE) line_to(X(1), Y(2), X(3), Y(4), pen), at += 5;
    else arc(X(1), Y(2), at[3] * height / 4, at[4], at[5], pen), at += 6;
  }
  return x + (width * height + 32) / 64 + (pen * 2 + height * 2) / 16 + 1;
}
static int number_at(int x, int y, int height, int pen, const char *s) {
  while (*s) x = sign(x, y, height, pen, *s++);
  return x;
}
static int words(int x, int y, const char *s, int black) {
  for (; *s; s++, x += 6)
    for (int i = 0; i < 35; i++)
      if (font[*s - 32][i / 7] >> i % 7 & 1) dot(x + i / 7, y + i % 7, black);
  return x;
}

// ---- The station --------------------------------------------------------------------------------

static void cloud(int x, int y) {
  for (int pass = 0; pass < 2; pass++) {
    int thin = pass * 36;
    disc(x - 208, y + 48, 144 - thin, !pass), disc(x - 32, y - 48, 208 - thin, !pass), disc(x + 176, y + 32, 160 - thin, !pass);
    int d = pass * 2;
    box((x - 208) / 16, y / 16 + d, 24, 12 - 2 * d, !pass);
  }
}

// What a barometer says: sun, sun and clouds, clouds, rain.
static void outlook(int x, int y, int hpa) {
  if (hpa >= 1008) {
    int isAlone = hpa >= 1018, cx = x + (isAlone ? 0 : 192), cy = y - (isAlone ? 0 : 128), r = isAlone ? 144 : 112;
    arc(cx, cy, r, 0, 64, 20);
    for (int a = 0; a < 1024; a += 128) line_to(cx + ((r + 88) * COS(a) >> 14), cy + ((r + 88) * SIN(a) >> 14), cx + ((r + 152) * COS(a) >> 14), cy + ((r + 152) * SIN(a) >> 14), 20);
    if (isAlone) return;
  }
  cloud(x, y + (hpa < 998 ? -48 : 32));
  if (hpa < 998)
    for (int i = -1; i < 2; i++) line_to(x + i * 160 + 32, y + 200, x + i * 160 - 32, y + 312, 18);
}

enum { POINTS = 32 };
static int past[POINTS]; // the temperature, the newest one last

static void draw(int isFahrenheit) {
  char text[16];
  for (int i = 0; i < SIZE; i++) picture[i] = 0xff;
  box(0, 0, W, 15, 1);
  words(8, 4, "WEATHER STATION", 0);
  if (air.battery >= 0) {
    int x = 216, share = (air.battery - 3000) / 58; // of 20, from 3.0 to 4.2 V
    tenths(text, (air.battery + 50) / 100);
    words(words(x - 32, 4, text, 0) + 1, 4, "V", 0);
    box(x, 3, 24, 9, 0), box(x + 1, 4, 22, 7, 1), box(x + 24, 6, 2, 3, 0);
    box(x + 2, 5, share < 0 ? 0 : share > 20 ? 20 : share, 5, 0);
  }

  int degrees = isFahrenheit ? air.celsius * 9 / 5 + 3200 : air.celsius;
  if (degrees > -995 && degrees < 9995) tenths(text, (degrees + (degrees < 0 ? -5 : 5)) / 10);
  else decimal(text, (degrees + (degrees < 0 ? -50 : 50)) / 100);
  int x = number_at(12, 27, 42, 56, text);
  number_at(x + 1, 26, 15, 18, isFahrenheit ? "oF" : "oC");
  outlook(209 * 16, 43 * 16, (air.pressure + 50) / 100);

  // three small fields below
  words(10, 82, "HUMIDITY", 1), words(88, 82, "PRESSURE", 1), words(178, 82, "LATELY", 1);
  box(78, 82, 1, 34, 1), box(168, 82, 1, 34, 1);
  decimal(text, (air.humidity + 5) / 10);
  sign(number_at(11, 97, 17, 20, text) + 2, 97, 17, 20, '%');
  decimal(text, (air.pressure + 50) / 100);
  words(number_at(89, 97, 17, 20, text) + 1, 108, "hPa", 1);
  int low = past[0], high = past[0];
  for (int i = 1; i < POINTS; i++) {
    if (past[i] < low) low = past[i];
    if (past[i] > high) high = past[i];
  }
  int range = high - low < 200 ? 200 : high - low, middle = (high + low) / 2;
#define AT(i) (178 + 2 * (i)) * 16, 105 * 16 - (past[i] - middle) * 256 / range
  for (int i = 1; i < POINTS; i++) line_to(AT(i - 1), AT(i), 12);
  disc(AT(POINTS - 1), 44, 1);
}

int main(void) {
  start();
  print("\r\nHardwire weather station, RP2040 at 125 MHz\r\n");
  bus_start();
  paper_start();
  if (!climate_start()) print("There is no BME280 at 0x76.\r\n");
  battery();
  sleep_until(now() + 50000); // the first measurement

  char text[16];
  int isFahrenheit = 0, hasMoved = 0;
  uint32_t next = now(), second = next, step = next;
  climate();
  for (int i = 0; i < POINTS; i++) past[i] = air.celsius;

  for (;;) {
    climate(), battery(), tilt();
    if (tapped(KEY_A)) isFahrenheit = !isFahrenheit;
    past[POINTS - 1] = air.celsius;
    if ((int32_t)(now() - step) >= 0) {
      step += 2000000;
      hasMoved = 1; // the line of the last minute
      for (int i = 1; i < POINTS; i++) past[i - 1] = past[i];
    }
    static int drawn[3];
    int all[] = {(air.celsius + 10000) / 10, air.humidity / 10 * 2000 + air.pressure / 100, (air.battery / 100 * 2 + isFahrenheit) * 2 + air.isTurned}, isNew = 0;
    for (int i = 0; i < 3; i++) isNew |= all[i] != drawn[i];
    if ((isNew || hasMoved) && is_ready()) {
      for (int i = 0; i < 3; i++) drawn[i] = all[i];
      hasMoved = 0;
      draw(isFahrenheit);
      int isSame = changes > 0;
      for (int i = 0; i < SIZE && isSame; i++) isSame = picture[i] == shown[i];
      if (!isSame) refresh();
    }
    if ((int32_t)(now() - second) >= 0) {
      second += 1000000;
      tenths(text, (air.celsius + (air.celsius < 0 ? -5 : 5)) / 10), print("temp:"), print(text);
      decimal(text, (air.humidity + 5) / 10), print(" humidity:"), print(text);
      decimal(text, (air.pressure + 50) / 100), print(" pressure:"), print(text);
      if (air.battery >= 0) {
        char *point = decimal(text, air.battery / 1000);
        decimal(point, 1000 + air.battery % 1000), *point = '.'; // in place of the 1, which has kept the zeros behind it
        print(" battery:"), print(text);
      }
      print("\r\n");
    }
    sleep_until(next += 100000);
    if ((int32_t)(now() - next) > 100000) next = now();
  }
}
