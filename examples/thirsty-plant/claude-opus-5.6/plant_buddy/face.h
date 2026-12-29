#pragma once
#include <Arduino.h>

enum Mood { HAPPY, PECKISH, THIRSTY, YAY, LOST };  // LOST: the sensor can't be right

struct Look {
  Mood mood;
  float water;       // 0 to 1, moves smoothly
  const char *text;  // at the bottom of the screen
  float t;           // seconds since start
};

bool faceBegin();
void faceDraw(const Look &look);
