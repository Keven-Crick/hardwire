// What a processor core and the page say to each other, and the memory that both of them see.
//
// A core is a C file that includes this one and adds the instructions of its processor: rv32.c, xtensa.c, arm.c. build-core.sh makes a .wasm file
// from it. On the other side is cpu.js, the same for every core.
//
// No address of any chip is in here. The page says with map() what is plain memory: RAM, ROM, and flash as the cache shows it, and where the registers
// of the units are. Most registers only keep what is written to them. For one that does something, and for every other address, the core asks the page.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
#pragma once

typedef unsigned char u8;
typedef signed char i8;
typedef unsigned short u16;
typedef short i16;
typedef unsigned int u32;
typedef int i32;
typedef unsigned long long u64;
typedef long long i64;

#define EXPORT __attribute__((visibility("default")))
#define IMPORT(name) __attribute__((import_module("page"), import_name(name)))
#define COLD __attribute__((noinline, cold))
#define INLINE static inline __attribute__((always_inline))
#define likely(x) __builtin_expect(!!(x), 1)
#define unlikely(x) __builtin_expect(!!(x), 0)

#ifndef CORES
#define CORES 2 // the most that a chip has
#endif

// ---- What a core has to have ---------------------------------------------------------------

EXPORT void start(u32 core, u32 pc);             // a reset: it goes on at pc. Its registers start over, memory stays as it is
EXPORT void lines(u32 core, u32 levels);         // its 32 interrupt lines. Which of them count, and in which order, is its own business
EXPORT u32 get(u32 core, u32 reg);               // for debugging. The numbers are those of the core
EXPORT void set(u32 core, u32 reg, u32 value);
static void go(u32 core);                        // runs until clock.left is 0 or less, or until it sleeps, see `turns`
static u32 nap(u32 core);                        // it sleeps: cycles until a timer of its own wakes it. NEVER if it has none
static void outdated(void);                      // instructions that it has read are different now

// ---- Registers -----------------------------------------------------------------------------

// size is 1, 2 or 4 bytes. Where nothing answers, the page sets clock.fault. Both can change clock.left, so a core that keeps it in a local
// variable has to write it back before the call and take it again after.
IMPORT("load") u32 page_load(u32 address, u32 size);
IMPORT("store") void page_store(u32 address, u32 value, u32 size);

// ---- Time ----------------------------------------------------------------------------------

// Time is counted in cycles of the CPU. The page turns them into nanoseconds, because only it knows how fast the clock runs.
//
// The cores take turns: each one runs through the same stretch of time. Where in it a core is, says budget - left. The page can end the stretch
// earlier, also from inside load and store, when a write to a register has started something that is due soon.
//
// cpu.js sees this as an array of words.
static struct {
  i32 left;    // cycles until go() has to return
  i32 budget;  // what `left` was at the start of the stretch
  u32 cycles;  // since power on, at the start of the stretch
  u32 core;    // whose turn it is
  u32 asleep;  // every core waits for an interrupt, so run() can pass a long stretch at once
  u32 fault;   // nothing answers at the address that the page was asked for
} clock;

static struct {
  u32 on;      // the page has started it, and it isn't stalled
  u32 asleep;  // it waits for an interrupt, see wake()
  i32 ahead;   // cycles that it went beyond the end of the last stretch
} turns[CORES];

#define NEVER 0xffffffffu

// Cores that both run have to hear from each other often enough: how long a turn is then.
#ifndef TURN
#define TURN 240
#endif

EXPORT void *at_clock(void) { return &clock; }

// It stops, or goes on where it was.
EXPORT void stall(u32 core, u32 is_on) {
  turns[core].on = !is_on;
  if (!is_on && !turns[core].asleep) clock.asleep = 0;
}

// The cycles that this core has seen since power on. They go on while it sleeps.
INLINE u32 cycles_now(void) { return clock.cycles + (u32)(clock.budget - clock.left); }

// Ends the stretch as soon as the core gets to a place where it can stop.
static void cut(void) {
  if (clock.left > 0) clock.budget -= clock.left, clock.left = 0;
}

// A core goes on after it has slept. If another one has caused that, it does so at this moment, and gets its turn soon.
static void wake(u32 core) {
  turns[core].asleep = clock.asleep = 0;
  if (core == clock.core) return;
  turns[core].ahead = clock.budget - clock.left;
  cut();
}

// The page has cut the stretch short for something that is done by now. It goes on, for this many cycles, unless another core waits for its turn.
EXPORT void extend(i32 cycles) {
  for (u32 n = 0; n < CORES; n++)
    if (n != clock.core && turns[n].on && !turns[n].asleep) return;
  if (cycles > clock.left) clock.budget += cycles - clock.left, clock.left = cycles;
}

// Lets this many cycles pass, or fewer, and returns how many it were. If every core sleeps, they pass at once.
EXPORT u32 run(i32 cycles) {
  i32 end = cycles, at[CORES];
  u32 awake = 0, last = 0;
  for (u32 n = 0; n < CORES; n++) {
    at[n] = 0;
    awake += turns[n].on && !turns[n].asleep;
    if (turns[n].on && turns[n].asleep && nap(n) < (u32)end) end = nap(n);
  }
  if (!clock.asleep) {
    if (awake > 1 && end > TURN) end = TURN;
    for (u32 n = 0; n < CORES; n++) {
      if (!turns[n].on || turns[n].asleep) continue;
      clock.core = n;
      clock.budget = end;
      clock.left = end - turns[n].ahead;
      if (clock.left > 0) go(n);
      at[n] = clock.budget - clock.left;
      end = clock.budget;
      if ((u32)at[n] > last) last = at[n];
    }
    clock.asleep = 1;
    for (u32 n = 0; n < CORES; n++) clock.asleep &= !turns[n].on || turns[n].asleep;
    if (clock.asleep && last < (u32)end) end = last; // the page decides how long they sleep
    for (u32 n = 0; n < CORES; n++) turns[n].ahead = turns[n].on && !turns[n].asleep && at[n] > end ? at[n] - end : 0;
  }
  clock.budget = clock.left = 0;
  clock.cycles += end;
  for (u32 n = 0; n < CORES; n++)
    if (turns[n].on && turns[n].asleep && !nap(n)) wake(n);
  return end;
}

// ---- Memory --------------------------------------------------------------------------------

enum { READ = 1, WRITE = 2, RUN = 4, WHOLE = 8, UNIT = 16 }; // WHOLE: only whole words. UNIT: registers

#define PAGE 12 // bits of an address within a page: 4 KB
#define PAGES (1u << (32 - PAGE))
#define CHUNK 6 // the same for a piece of code: 64 bytes

static u32 pages[PAGES];  // where each page is in the memory of this module, plus what may be done there. 0: ask the page
static u32 reads[PAGES];  // what to add to an address to get to its place, if every load may go there. 0: call load_slowly()
static u32 writes[PAGES]; // the same for stores, except that somebody has to look at `code` too
static u8 code[0x8000000 >> CHUNK]; // per piece of this module's memory: from which of its eight parts have instructions been taken

EXPORT void *at_pages(void) { return pages; }

INLINE void *place_of(u32 page, u32 at) { return (void *)((page & ~0xfffu) | (at & 0xfff)); }

// Before something in memory changes. to: a place in this module's memory.
EXPORT void changes(u32 to, u32 size) {
  for (u32 i = to >> 3; i <= (to + size - 1) >> 3; i++) {
    if (!code[i >> 3]) i |= 7;
    else if (code[i >> 3] >> (i & 7) & 1) {
      outdated();
      return;
    }
  }
}

// From now on, these addresses are at `to` in this module's memory. rights: 0 if there is no memory any more.
EXPORT void map(u32 address, u32 size, u32 to, u32 rights) {
  for (u32 n = address >> PAGE, end = n + (size >> PAGE); n < end; n++, to += 1 << PAGE) {
    if (pages[n] & RUN) changes(pages[n] & ~0xfffu, 1 << PAGE);
    u32 add = to - (n << PAGE);
    pages[n] = rights ? to | rights : 0;
    reads[n] = (rights & (READ | WHOLE)) == READ ? add : 0;
    writes[n] = (rights & (WRITE | WHOLE)) == WRITE ? add : 0;
  }
}

// Where instructions come from, or 0. Whoever keeps what it reads here has to call took() for it.
INLINE const void *code_at(u32 pc) {
  u32 page = pages[pc >> PAGE];
  return page & RUN ? place_of(page, pc) : 0;
}

INLINE void took(const void *from) { code[(u32)from >> CHUNK] |= 1u << ((u32)from >> 3 & 7); }

// How long a core waits for the bus with the registers, above the usual cycle.
#ifndef LOAD_WAITS
#define LOAD_WAITS 5
#define STORE_WAITS 2
#endif

// All registers of the chip, one after the other, and for each one what is special about it.
static const u32 *registers;
static const u16 *hooks;
enum { ON_READ = 0x8000, ON_WRITE = 0x4000 }; // the page wants to know. The other bits are its own

EXPORT void registers_at(const u32 *first, const u16 *their_hooks) { registers = first, hooks = their_hooks; }

// Everything that `reads` and `writes` don't settle. Sets clock.fault if it can't be done.
static COLD u32 load_slowly(u32 at, u32 size) {
  u32 page = pages[at >> PAGE];
  const void *p = place_of(page, at);
  if (!page || page & UNIT) {
    clock.left -= LOAD_WAITS;
    if (!page || hooks[(const u32 *)((u32)p & ~3u) - registers] & ON_READ) return page_load(at, size);
    return size == 4 ? *(const u32 *)p : size == 2 ? *(const u16 *)p : *(const u8 *)p;
  }
  if (page & READ && (size == 4 || !(page & WHOLE))) return size == 4 ? *(const u32 *)p : size == 2 ? *(const u16 *)p : *(const u8 *)p;
  clock.fault = 1;
  return 0;
}

static COLD void store_slowly(u32 at, u32 value, u32 size) {
  u32 page = pages[at >> PAGE];
  void *p = place_of(page, at);
  if (!page || page & UNIT) {
    clock.left -= STORE_WAITS;
    if (!page || hooks[(const u32 *)((u32)p & ~3u) - registers] & ON_WRITE) return page_store(at, value, size);
  } else if (!(page & WRITE) || (size < 4 && page & WHOLE)) {
    clock.fault = 1;
    return;
  } else if (code[(u32)p >> CHUNK]) changes((u32)p, size);
  if (size == 4) *(u32 *)p = value;
  else if (size == 2) *(u16 *)p = value;
  else *(u8 *)p = value;
}

// For the debugger, which only looks at memory. The page knows its registers itself.
EXPORT u32 peek(u32 at) {
  u32 page = pages[at >> PAGE];
  return page ? *(const u32 *)place_of(page, at & ~3u) : 0;
}
