// A parrot that repeats what it hears, for the Raspberry Pi Pico (RP2040, 125 MHz). Bare metal: no SDK, no boot ROM calls.
//
//   Microphone INMP441 and amplifier MAX98357A share two wires      BCLK (SCK) GP18, LRC (WS) GP19
//   Amplifier  DIN GP20                                             Microphone  SD GP21, L/R to GND
//
// Say something. When you are done, it says the same, but higher. Serial on UART0 (GP0, GP1), 115200 baud: "heard:1.2", in seconds.

#include "pico.h"

#define RATE 8000
#include "parrot.h"

#define PIO1 0x50300000
enum { BCLK = 18, LRC = 19, DIN = 20, SD = 21, F_PIO1 = 7 };

// ---- I2S in both directions --------------------------------------------------------------------

enum { RING_BITS = 12, WORDS = 1 << (RING_BITS - 2) }; // each ring holds 64 ms: words for left and right in turn
static int32_t in[WORDS] __attribute__((aligned(1 << RING_BITS))), out[WORDS] __attribute__((aligned(1 << RING_BITS)));

// A bit is four steps of the state machine: low while the next bit goes out, high while one comes in. LRC says whose word it is, one bit ahead.
static void sound_start(void) {
  static const uint16_t program[] = {
      0x7101, // 0: out pins, 1    LRC 1, BCLK 0 [1]   the right word
      0x5801, // 1: in pins, 1     LRC 1, BCLK 1
      0x1840, // 2: jmp x--, 0     LRC 1, BCLK 1
      0x6101, // 3: out pins, 1    LRC 0, BCLK 0 [1]   and its last bit
      0x4801, // 4: in pins, 1     LRC 0, BCLK 1
      0xe83e, // 5: set x, 30      LRC 0, BCLK 1
      0x6101, // 6: out pins, 1    LRC 0, BCLK 0 [1]   the left word
      0x4801, // 7: in pins, 1     LRC 0, BCLK 1
      0x0846, // 8: jmp x--, 6     LRC 0, BCLK 1
      0x7101, // 9: out pins, 1    LRC 1, BCLK 0 [1]
      0x5801, // 10: in pins, 1    LRC 1, BCLK 1
      0xf83e, // 11: set x, 30     LRC 1, BCLK 1
  };
  CLR(RESETS) = 1 << 11;
  while (!(REG(RESETS + 8) & 1 << 11)) {}
  for (int i = 0; i < 12; i++) REG(PIO1 + 0x48 + 4 * i) = program[i];
  REG(PIO1 + 0xc8) = 61 << 16 | 9 << 8;                                            // 125 MHz / 61.035 = 256 steps for each pair of samples
  REG(PIO1 + 0xcc) = 11 << 12;                                                     // wrap 11 -> 0
  REG(PIO1 + 0xd0) = 1 << 17 | 1 << 16;                                            // 32 bits at a time, the top one first
  REG(PIO1 + 0xdc) = 2u << 29 | 3 << 26 | 1 << 20 | SD << 15 | BCLK << 10 | BCLK << 5 | DIN;
  REG(PIO1 + 0xd8) = 0xe087;                                                       // set pindirs, 7: three outputs in a row
  REG(PIO1 + 0xd8) = 0xe03e;                                                       // set x, 30
  REG(PIO1 + 0xd8) = 0x0006;                                                       // jmp 6: begin with the left word
  for (int n = BCLK; n <= SD; n++) pin(n, F_PIO1, PAD_OUT);

  // DMA channel 1 feeds it and channel 2 empties it, each round and round in its ring.
  REG(DMA + 0x40) = (uint32_t)out;
  REG(DMA + 0x44) = PIO1 + 0x10;
  REG(DMA + 0x48) = 0xffffffff;
  REG(DMA + 0x4c) = 1 | 2 << 2 | 1 << 4 | RING_BITS << 6 | 1 << 11 | 8 << 15 | 1 << 21;
  REG(DMA + 0x80) = PIO1 + 0x20;
  REG(DMA + 0x84) = (uint32_t)in;
  REG(DMA + 0x88) = 0xffffffff;
  REG(DMA + 0x8c) = 1 | 2 << 2 | 1 << 5 | RING_BITS << 6 | 1 << 10 | 2 << 11 | 12 << 15 | 1 << 21;
  SET(PIO1) = 1;
}

// ---- Life --------------------------------------------------------------------------------------

// What has come in since the last time, and as much for the ears of the others.
static void sound(void) {
  static int heard;
  int until = (REG(DMA + 0x84) - (uint32_t)in) / 8;
  for (; heard != until; heard = (heard + 1) % (WORDS / 2)) {
    int length = parrot_hears(in[2 * heard] >> 16);
    if (length) {
      char text[16];
      tenths(text, length), print("heard:"), print(text), print("\r\n");
    }
    int later = (heard + WORDS / 4) % (WORDS / 2) * 2; // half a ring ahead of the DMA
    out[later] = out[later + 1] = parrot_says() * 65536;
  }
}

int main(void) {
  start();
  print("\r\nHardwire parrot, RP2040 at 125 MHz\r\n");
  sound_start();
  for (uint32_t next = now();;) {
    sleep_until(next += 16000);
    sound();
  }
}
