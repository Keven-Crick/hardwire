// Records what happens on up to 8 pins, for a Raspberry Pi Pico and for every ESP32. The pins only listen.
//
// Send it a line with FIRST COUNT MS SECONDS, for example: 2 4 500 10. It takes GPIO0 to 31.
// It then waits up to 10 seconds until something changes on GPIO2 to GPIO5, and records these 4 pins for 500 ms.
// The answer is a line of text, the recording, and SNIFF-END. bus.py reads it.
//
// Each change takes 4 bytes: the time since the last one in clock cycles (24 bits), and the levels of the pins (8 bits).
#include <Arduino.h>

#define BAUD 921600                     // only for boards with a USB serial chip. A native USB port ignores it

#if defined(ARDUINO_ARCH_RP2040)
#include <hardware/structs/sio.h>
#include <hardware/structs/systick.h>
#define FAST(name) __not_in_flash_func(name)
static inline uint32_t levels() { return sio_hw->gpio_in; }
static inline uint32_t clock_now() { return ~systick_hw->cvr; }        // SysTick counts down, with 24 bits
static void quiet(bool on) {
  if (on) noInterrupts(); else interrupts();
}
#else
#include <hal/wdt_hal.h>
#include <soc/gpio_reg.h>
#include <soc/timer_group_struct.h>
#define FAST(name) IRAM_ATTR name
static inline uint32_t levels() { return REG_READ(GPIO_IN_REG); }
static inline uint32_t clock_now() { return ESP.getCycleCount(); }
static void quiet(bool on) {            // without interrupts for longer than 300 ms, the interrupt watchdog would restart the chip
  wdt_hal_context_t dog = {};
  dog.inst = WDT_MWDT1;
  dog.mwdt_dev = &TIMERG1;
  if (!on) portENABLE_INTERRUPTS();
  wdt_hal_write_protect_disable(&dog);
  if (on) wdt_hal_disable(&dog); else wdt_hal_enable(&dog);
  wdt_hal_write_protect_enable(&dog);
  if (on) portDISABLE_INTERRUPTS();
}
#endif

#define ROUND 300000u                   // after so many looks without a change an event is written anyway, before the 24 bits of the time run over
#define WATCH(now, last, left) for (left = ROUND; (now = levels() & mask) == last && --left;)

static uint32_t *events, most, look_cycles, look_count;

// Looks at the pins again and again, and writes down each change -> number of events, or 0 if nothing changed for a second
static uint32_t __attribute__((optimize("O2"))) FAST(record)(uint32_t first, uint32_t mask, uint32_t cycles, uint32_t patience) {
  uint32_t *to = events, *end = events + most, now, left, passed, then = clock_now(), length = 0, last = levels() & mask;
  *to = last >> first;
  for (uint32_t waited = 0;;) {         // for the first change
    WATCH(now, last, left);
    passed = (clock_now() - then) & 0xFFFFFF;
    then += passed;
    look_cycles = passed;
    look_count = ROUND - left;
    if (now != last) break;
    if ((waited += passed) > patience) return 0;
  }
  passed = 0;
  for (;;) {
    *++to = passed << 8 | now >> first;
    last = now;
    length += passed;
    if (to == end || length > cycles) return to - events;
    WATCH(now, last, left);
    uint32_t t = clock_now();
    passed = (t - then) & 0xFFFFFF;
    then = t;
  }
}

void setup() {
  Serial.begin(BAUD);
#if defined(ARDUINO_ARCH_RP2040)
  systick_hw->rvr = 0xFFFFFF;
  systick_hw->csr |= 5;                 // on, with the clock of the CPU
#endif
  most = 50000;                         // or as many as there is memory for
  while (!(events = (uint32_t *)malloc((most + 1) * 4))) most -= 1000;
}

void loop() {
  if (!Serial.available()) return;
  int first = Serial.parseInt(), count = Serial.parseInt(), ms = Serial.parseInt(), seconds = Serial.parseInt();
  while (Serial.available()) Serial.read();
  if (first < 0 || count < 1 || count > 8 || first + count > 32 || ms < 1 || ms > 3000) {
    Serial.println("Send FIRST COUNT MS SECONDS. COUNT is 1 to 8 and MS is 1 to 3000, for example: 2 4 500 10\nSNIFF-END");
    return;
  }
  for (int pin = first; pin < first + count; pin++) pinMode(pin, INPUT);
  uint32_t hz = F_CPU, n = 0;
  for (uint32_t start = millis(); !n && millis() - start <= seconds * 1000u;) {
    quiet(true);
    n = record(first, ((1u << count) - 1) << first, hz / 1000 * ms, hz);
    quiet(false);
    delay(2);                           // let the rest of the system work
  }
  uint32_t look_ns = look_count ? (uint64_t)look_cycles * 1000 / (hz / 1000000) / look_count : 0;
  Serial.printf("SNIFF first=%d count=%d hz=%lu look_ns=%lu events=%lu full=%d\n", first, count, (unsigned long)hz, (unsigned long)look_ns, (unsigned long)n, n == most);
  for (uint32_t i = 0; n && i <= n; i += 64) Serial.write((uint8_t *)(events + i), 4 * min((uint32_t)64, n + 1 - i));
  Serial.println("\nSNIFF-END");
}
