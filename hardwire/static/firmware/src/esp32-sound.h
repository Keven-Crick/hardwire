// Ears and a voice for an ESP32-S3 without an SDK: an I2S microphone such as the INMP441 and an I2S amplifier such as the MAX98357A, which share the wires
// for both clocks. Channel 1 of the DMA unit fills one ring of blocks and empties another, in step. What it hears and says is up to parrot.h.
// Copyright (c) 2026 Keven Crick, MIT
#pragma once

#define I2S0 0x6000f000
#define DMA1 0x6003f0c0
enum { RATE = 8000, BLOCK = 64, BLOCKS = 16 }; // 8 ms in each block
#include "parrot.h"

typedef int32_t Pair[2]; // left and right
static Pair heard_sound[BLOCKS][BLOCK], said_sound[BLOCKS][BLOCK];
static Piece ears[BLOCKS], mouth[BLOCKS];

static void sound_start(int bclk, int lrc, int out, int in) {
  REG(CLOCKS) |= 1 << 4; // clock on, reset off
  REG(CLOCKS + 8) &= ~(1 << 4);
  for (int way = 0; way < 8; way += 4) {     // for sending, then for receiving
    REG(I2S0 + 0x3c - way) = 15 << 18 | 1;   // 160 MHz / (39 + 1/16) = 4.096 MHz
    REG(I2S0 + 0x34 - way) = 0x34000000 | 39;
    REG(I2S0 + 0x54 - way) = 1 << 16 | 3;    // two sides, and both count
  }
  REG(I2S0 + 0x2c) = 0x7f7fe01f | 7 << 7;    // an eighth of that for the bits, 32 of them for each side
  REG(I2S0 + 0x28) = 0x3f7fe01f | 7 << 7;
  REG(I2S0 + 0x64) = sizeof heard_sound[0];  // a piece is over after so many bytes
  uint32_t send = 0x0808b200, receive = 0x89408; // the usual format, and the ears follow the clock of the voice
  REG(I2S0 + 0x24) = send | 3, REG(I2S0 + 0x24) = send; // start over
  REG(I2S0 + 0x20) = receive | 3, REG(I2S0 + 0x20) = receive;

  for (int i = 0; i < BLOCKS; i++) {
    uint32_t size = sizeof heard_sound[0];
    ears[i] = (Piece){1u << 31 | size, heard_sound[i], &ears[(i + 1) % BLOCKS]};
    mouth[i] = (Piece){3u << 30 | size << 12 | size, said_sound[i], &mouth[(i + 1) % BLOCKS]};
  }
  REG(DMA_MISC) = DMA_CLOCK;
  REG(DMA1) = 1, REG(DMA1) = 0;
  REG(DMA1 + 0x60) = 1, REG(DMA1 + 0x60) = 0;
  REG(DMA1 + 0x48) = REG(DMA1 + 0xa8) = 3;   // it works for I2S0
  REG(DMA1 + 0x20) = ((uint32_t)ears & 0xfffff) | 1 << 22;
  REG(DMA1 + 0x80) = ((uint32_t)mouth & 0xfffff) | 1 << 21;

  output(bclk, 22), output(lrc, 24), output(out, 25);
  REG(IO_MUX + 4 + 4 * in) = 1 << 12 | 1 << 9;
  REG(GPIO + 0x154 + 4 * 25) = 1 << 7 | in;
  REG(I2S0 + 0x20) = receive | 1 << 8, REG(I2S0 + 0x24) = send | 1 << 8;
  REG(I2S0 + 0x20) = receive | 1 << 2, REG(I2S0 + 0x24) = send | 1 << 2;
}

// Takes what has come in since the last time, and gives as much to the loudspeaker, half a ring ahead. It has to be called at least every 50 ms.
static void sound(void) {
  static int next;
  for (; !(ears[next].head >> 31); next = (next + 1) % BLOCKS) { // the DMA unit has filled it
    Pair *to = said_sound[(next + BLOCKS / 2) % BLOCKS];
    for (int i = 0; i < BLOCK; i++) {
      int length = parrot_hears(heard_sound[next][i][0] >> 16);
      if (length) ets_printf("heard:%d.%d\n", length / 10, length % 10);
      to[i][0] = to[i][1] = parrot_says() * 65536;
    }
    ears[next].head = 1u << 31 | sizeof heard_sound[0];
  }
}
