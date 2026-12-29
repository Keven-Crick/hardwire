#pragma once

#include <Arduino.h>

enum Mood { MOOD_HAPPY, MOOD_OK, MOOD_THIRSTY };

void faceBegin();
void faceDraw(Mood mood, int percent, uint32_t now);
