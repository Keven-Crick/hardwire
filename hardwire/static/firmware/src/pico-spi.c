// For the tests, not a demo: SPI without DMA, byte after byte, in the loop of the Pico SDK that most Arduino libraries end up in.
//
//   OLED    SSD1306 128x64             SCK GP18, MOSI GP19, CS GP17, DC GP20, RST GP21
//   Touch   XPT2046                    the same two wires, MISO GP16, CS GP22
//
// Serial on UART0 (GP0, GP1), 115200 baud: "x:2951,y:2833,pictures:7" each time that it has filled the OLED and asked where the finger is.

#include "pico.h"

#define SPI0 0x4003c000
enum { MISO = 16, OLED = 17, CLOCK = 18, DATA = 19, OLED_DC = 20, OLED_RST = 21, TOUCH = 22 };
enum { ACROSS = 0xd0, DOWN = 0x90 }; // what the touch chip can measure

// Sends and takes at the same time, as spi_write_read_blocking() does.
static void transfer(const uint8_t *out, uint8_t *in, int count) {
  int to_send = count, to_take = count;
  while (to_send || to_take) {
    if (to_send && REG(SPI0 + 0x0c) & 2 && to_take < to_send + 8) REG(SPI0 + 8) = *out++, to_send--;
    if (to_take && REG(SPI0 + 0x0c) & 4) *in++ = REG(SPI0 + 8), to_take--;
  }
}

static void send(uint8_t byte) {
  uint8_t back;
  transfer(&byte, &back, 1);
}

static void oled(int is_data, uint8_t byte) {
  put(OLED_DC, is_data);
  put(OLED, 0);
  send(byte);
  put(OLED, 1);
}

static int measure(uint8_t what) {
  uint8_t bytes[3] = {what, 0, 0};
  put(TOUCH, 0);
  transfer(bytes, bytes, 3);
  put(TOUCH, 1);
  return (bytes[1] << 8 | bytes[2]) >> 3;
}

static void tell(const char *name, int value) {
  char buf[12];
  decimal(buf, value);
  print(name), print(buf);
}

int main(void) {
  start();

  // The boot ROM is there, so nothing comes of this. TinyUSB does the same, and with it every Arduino program that has a USB port.
  uint32_t nowhere = 0;
  asm("" : "+r"(nowhere)); // else the compiler takes an address this low for a mistake
  for (int i = 0; i < 8; i++) REG(nowhere) = i;

  CLR(RESETS) = 1 << 16;
  while (!(REG(RESETS + 8) & 1 << 16)) {}
  output(OLED, 1), output(TOUCH, 1), output(OLED_DC, 0), output(OLED_RST, 0);
  pin(MISO, F_SPI, PAD_PULL_UP), pin(CLOCK, F_SPI, PAD_OUT), pin(DATA, F_SPI, PAD_OUT);
  REG(SPI0 + 0x10) = 2;
  REG(SPI0) = (MHZ / 2 - 1) << 8 | 7; // 1 MHz, 8 bits
  REG(SPI0 + 4) = 2;
  sleep_until(now() + 1000);
  put(OLED_RST, 1);

  static const uint8_t setup[] = {0x20, 0, 0x21, 0, 127, 0x22, 0, 7, 0xaf}; // row after row, over the whole glass, and on
  for (unsigned i = 0; i < sizeof setup; i++) oled(0, setup[i]);
  for (int pictures = 1;; pictures++) {
    for (int i = 0; i < 1024; i++) oled(1, 0xff);
    tell("x:", measure(ACROSS)), tell(",y:", measure(DOWN)), tell(",pictures:", pictures), print("\r\n");
  }
}
