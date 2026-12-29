#pragma once
#include <Arduino.h>

struct Tone { uint16_t hz, ms; };  // 0 Hz is a pause, 0 ms the end
extern const Tone SAD[], GLAD[], BLIP[];

bool soundBegin();          // call after Wire.begin
void play(const Tone *s);   // returns at once
