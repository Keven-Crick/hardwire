// For the tests, not a demo: both processors of the Pico 2, and a number in the flash that outlasts a restart.
//
// Core 0 sends the number to core 1, which sends it back with 1 added. Core 0 stores that and starts the chip over, until it is 3.
// Serial on UART0 (GP0, GP1), 115200 baud: prints "starts:1" and so on.

#include "pico.h"

#define STORE 0x100000 // in the flash, far behind the program
#define PSM 0x40018000
#define FIFO_STATE 0xd0000050
#define FIFO_WRITE 0xd0000054
#define FIFO_READ 0xd0000058

// ---- The two processors ----------------------------------------------------------------------

static void send(uint32_t value) {
  while (!(REG(FIFO_STATE) & 2)) {}
  REG(FIFO_WRITE) = value;
  asm("sev");
}
static uint32_t receive(void) {
  while (!(REG(FIFO_STATE) & 1)) asm("wfe");
  return REG(FIFO_READ);
}

static void second(void) {
  for (;;) send(receive() + 1);
}

// Core 1 starts over and says so with a 0, as in the Pico SDK. Then it waits in the boot ROM for these words, and answers each one with the same.
static void start_second(void) {
  SET(PSM + 4) = 1 << 24;
  while (!(REG(PSM + 4) & 1 << 24)) {}
  CLR(PSM + 4) = 1 << 24;
  (void)receive();
  static uint32_t stack[128];
  const uint32_t words[] = {0, 0, 1, (uint32_t)vectors, (uint32_t)(stack + 128), (uint32_t)second};
  for (int i = 0; i < 6;) {
    if (!words[i]) {
      while (REG(FIFO_STATE) & 1) (void)REG(FIFO_READ);
      asm("sev");
    }
    send(words[i]);
    i = receive() == words[i] ? i + 1 : 0;
  }
}

// ---- The flash -------------------------------------------------------------------------------

// A function of the boot ROM, by its two letters.
static void *rom(char a, char b) {
  uint32_t at = 0x16;
  asm("" : "+r"(at)); // else the compiler takes an address this low for a mistake
  void *(*find)(uint32_t, uint32_t) = (void *)(uint32_t)*(uint16_t *)at;
  return find(a | b << 8, 4);
}

// Runs in RAM, because nothing can be read from the flash meanwhile.
__attribute__((section(".ram"), noinline, long_call)) static void store(const uint32_t *page, void (*const call[6])()) {
  asm("cpsid i");
  call[0]();
  call[1]();
  call[2](STORE, 4096, 65536, 0xd8);
  call[3](STORE, page, 256);
  call[4]();
  call[5]();
  asm("cpsie i");
}

int main(void) {
  start();
  start_second();
  uint32_t starts = REG(0x10000000 + STORE);
  send(starts == 0xffffffff ? 0 : starts);
  starts = receive();

  static uint32_t page[64];
  static void (*call[6])();
  static const char names[6][3] = {"IF", "EX", "RE", "RP", "FC", "CX"}; // connect, leave the fast mode, erase, write, empty the cache, fast mode
  for (int i = 0; i < 6; i++) call[i] = rom(names[i][0], names[i][1]);
  page[0] = starts;
  store(page, call);

  char text[12];
  decimal(text, REG(0x10000000 + STORE));
  print("starts:"), print(text), print("\r\n");
  while (REG(UART0 + 0x18) & 1 << 3) {} // until it is sent
  if (starts < 3) {
    REG(PSM + 8) = 0x1fffff3; // the watchdog restarts everything but the oscillators
    REG(0x400d8000) = 1u << 31;
  }
  stop();
}
