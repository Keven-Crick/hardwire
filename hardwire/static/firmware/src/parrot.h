// A parrot: it listens, and when you are done, it says the same, only higher. For any chip that has RATE defined, how many samples there are in a second.
// The program gives parrot_hears() each sample of a microphone, and gets each one for the loudspeaker from parrot_says(). Copyright (c) 2026 Keven Crick, MIT
#pragma once
#include <stdint.h>

enum { LISTENS, HEARS, SPEAKS, RESTS };
enum { ROOM = 5 * RATE, BEFORE = RATE / 10, QUIET = RATE * 2 / 5, FASTER = 384 }; // five seconds; what came just before it noticed; silence that ends a sentence; 1.5 times
static int16_t voice[ROOM];
static struct { int state, first, length, silence, place, loudest, rest, level; } parrot; // level: how loud it is at the moment, up to 32767

static void parrot_level(int size) {
  int level = parrot.level;
  level = size > level ? size : level - (level >> 8) - 1;
  parrot.level = level < 0 ? 0 : level;
}

// Returns how long a sentence was, in tenths of a second, once it is over. Otherwise 0.
static int parrot_hears(int sample) {
  static int middle, at, noise = 200;
  sample -= middle >> 10, middle += sample; // without what is always there
  if (parrot.state != LISTENS && parrot.state != HEARS) return 0;
  int size = sample < 0 ? -sample : sample;
  parrot_level(size);
  voice[at] = sample > 32767 ? 32767 : sample < -32768 ? -32768 : sample;
  at = at + 1 < ROOM ? at + 1 : 0;
  int isLoud = parrot.level > noise * 3 + 300;
  if (parrot.state == LISTENS) {
    noise += parrot.level > noise ? 1 : -1; // it gets used to a noise
    if (noise < 0) noise = 0;
    if (!isLoud) return 0;
    parrot.state = HEARS, parrot.first = (at + ROOM - BEFORE) % ROOM, parrot.length = BEFORE, parrot.silence = parrot.loudest = 0;
  }
  parrot.length++;
  if (size > parrot.loudest) parrot.loudest = size;
  parrot.silence = isLoud ? 0 : parrot.silence + 1;
  if (parrot.silence < QUIET && parrot.length < ROOM - 1) return 0;
  parrot.length -= parrot.silence > QUIET / 8 ? parrot.silence - QUIET / 8 : 0;
  parrot.state = SPEAKS, parrot.place = parrot.level = 0;
  return parrot.length * 10 / RATE;
}

static int parrot_says(void) {
  if (parrot.state == RESTS && !--parrot.rest) parrot.state = LISTENS;
  if (parrot.state != SPEAKS) return 0;
  int i = parrot.place >> 8, part = parrot.place & 255;
  parrot.place += FASTER;
  if (i + 1 >= parrot.length) {
    parrot.state = RESTS, parrot.rest = RATE / 2, parrot.level = 0; // until its own voice has faded away
    return 0;
  }
  int a = voice[(parrot.first + i) % ROOM], b = voice[(parrot.first + i + 1) % ROOM];
  int sample = (a + ((b - a) * part >> 8)) * 24000 / (parrot.loudest + 1);
  parrot_level(sample < 0 ? -sample : sample);
  return sample;
}
