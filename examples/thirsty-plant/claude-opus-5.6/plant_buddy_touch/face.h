#pragma once
#include <Arduino.h>

enum Mood { HAPPY, PECKISH, THIRSTY, YAY, LOST };  // LOST: no soil sensor

struct Look {
  Mood mood;
  float water;       // 0 to 1, moves smoothly
  const char *text;  // below the plant
  const char *small; // a smaller line below that
  float t;           // seconds since start
};

bool faceBegin(bool co5300);  // the board is sold with two kinds of screen
void faceBrightness(uint8_t level);
void faceDraw(const Look &look);
