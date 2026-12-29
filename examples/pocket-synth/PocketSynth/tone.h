#pragma once
#include <stdint.h>
#include <math.h>

constexpr unsigned rate = 32000;
inline double hz(int note) { return 440.0 * exp2((note - 21) / 12.0); }
inline uint32_t increment(int note) { return uint32_t(hz(note)*4294967296.0/rate + 0.5); }

struct Waves {
  int16_t table[3][1024];
  void init() {
    for (int i=0; i<1024; ++i) {
      table[0][i] = lround(3600 * sin(i*6.283185307179586/1024));
      table[1][i] = (256 - abs(((i+256)%1024)-512))*15;
      table[2][i] = i<512 ? 2200 : -2200;
    }
  }
  int16_t sample(unsigned voice, uint32_t phase) const {
    return table[voice][phase >> 22];
  }
};
