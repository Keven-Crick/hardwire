#pragma once

#include <Arduino.h>
#include <Arduino_GFX_Library.h>

enum class PlantMood : uint8_t {
  THIRSTY = 0,     // < 25%
  DRYING = 1,      // 25% - 44%
  HAPPY = 2,       // 45% - 74%
  ECSTATIC = 3,    // >= 75% or freshly watered
  PETTED = 4       // face tapped!
};

struct AmoledFaceState {
  PlantMood mood;
  int moisturePct;     // 0..100
  int rawAdc;          // raw ADC reading on GPIO17
  bool demoMode;       // true = touch slider demo, false = GPIO17 soil sensor
  bool blinking;
  float phase;
  bool justWatered;
};

void drawAmoledSprout(Arduino_Canvas &gfx, const AmoledFaceState &st);
