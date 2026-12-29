// For the tests, not a demo: the LED of the Pico W hangs on its wireless chip. So this switches the chip on and tells it to blink, ten times a second,
// over three wires that it moves by hand. Button A switches on the radio.

#include "pico.h"

enum { POWER = 23, DATA = 24, SELECT = 25, CLOCK = 29 };
enum { BUS, INSIDE, PACKETS };                  // parts of the chip
enum { CONTROL = 0x00, STATUS = 0x08, TEST = 0x14 }; // registers of the bus
enum { RADIO_ON = 2, SET = 263 };               // commands

// ---- The wires -------------------------------------------------------------------------------

static void tick(void) {
  put(CLOCK, 1);
  put(CLOCK, 0);
}
static void send(uint32_t word) {
  for (int i = 31; i >= 0; i--) put(DATA, word >> i & 1), tick();
}
static uint32_t receive(void) {
  uint32_t word = 0;
  for (int i = 0; i < 32; i++) word = word << 1 | (REG(SIO + 4) >> DATA & 1), tick();
  return word;
}

static uint32_t half_turn(uint32_t word) { return word << 16 | word >> 16; } // until CONTROL says otherwise, the lower half goes first

static void write(int part, int at, const uint32_t *words, int count, int is_new) {
  const uint32_t command = 3u << 30 | part << 28 | at << 11 | count * 4;
  put(SELECT, 0);
  send(is_new ? half_turn(command) : command);
  for (int i = 0; i < count; i++) send(is_new ? half_turn(words[i]) : words[i]);
  put(SELECT, 1);
}
static uint32_t read(int part, int at, int count, int is_new) { // -> the first word
  const uint32_t command = 1u << 30 | part << 28 | at << 11 | count * 4;
  put(SELECT, 0);
  send(is_new ? half_turn(command) : command);
  REG(PIN_OUTPUT + 4) = 1 << DATA; // the other side has the wire now
  tick();
  uint32_t first = receive();
  for (int i = 1; i < count; i++) receive();
  put(SELECT, 1);
  REG(PIN_OUTPUT) = 1 << DATA;
  return is_new ? half_turn(first) : first;
}

// ---- Commands --------------------------------------------------------------------------------

static void obey(int what, const uint32_t *data, int count) {
  static uint8_t number;
  static uint32_t packet[16];
  const int length = 28 + count * 4;
  const uint32_t head[] = {length | ~length << 16, number | 12 << 24, 0, what, count * 4, 2 | number << 16, 0};
  for (int i = 0; i < 7 + count; i++) packet[i] = i < 7 ? head[i] : data[i - 7];
  number++;
  write(PACKETS, 0, packet, length / 4, 0);

  uint32_t status;
  while (!((status = read(BUS, STATUS, 1, 0)) & 0x100)) {}
  read(PACKETS, 0, (status >> 9 & 0x7ff) / 4, 0);
}

int main(void) {
  start();
  output(POWER, 0);
  output(SELECT, 1);
  output(DATA, 0);
  output(CLOCK, 0);
  put(POWER, 1);
  sleep_until(now() + 1000);
  if (read(BUS, TEST, 1, 1) != 0xfeedbead) print("no chip\r\n"), stop();
  write(BUS, CONTROL, (uint32_t[]){0xb1}, 1, 1); // from now on whole words

  for (uint32_t t = now(), n = 0;; n++) {
    obey(SET, (uint32_t[]){0x6f697067, 0x0074756f, 1, n & 1}, 4); // "gpioout", which pins, and their levels
    if (tapped(KEY_A)) obey(RADIO_ON, 0, 0);
    sleep_until(t += 50000);
  }
}
