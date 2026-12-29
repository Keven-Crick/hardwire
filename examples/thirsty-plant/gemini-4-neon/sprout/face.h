#pragma once

#include <Arduino.h>
#include <Adafruit_GFX.h>

enum class PlantMood : uint8_t {
  THIRSTY = 0,     // < 25%
  DRYING = 1,      // 25% - 44%
  HAPPY = 2,       // 45% - 74%
  ECSTATIC = 3,    // >= 75% or freshly watered
  PETTED = 4       // button pressed!
};

struct FaceState {
  PlantMood mood;
  int moisturePct;     // 0..100
  bool snoozed;        // alert chime muted
  bool blinking;       // eyes briefly closed
  float phase;         // 0..2*PI animation phase
  bool justWatered;    // sparkle celebration
};

void drawPlantFace(GFXcanvas16 &gfx, const FaceState &st);
