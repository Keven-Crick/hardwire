// Two character displays, a clock display and a buzzer on the Arduino Uno (ATmega328P, 16 MHz). Plain C, no libraries.
//
//   LCD     HD44780 16x2, six wires    RS D7, E D8, D4-D7 on D9-D12, RW to GND
//   LCD     HD44780 20x4, I2C 0x27     SDA A4, SCL A5
//   Clock   TM1637, 4 digits           CLK D4, DIO D5
//   Buzzer  passive                    D6
//   Buttons A, B (to GND)              D2, D3
//   Knob    potentiometer              A0
//   Sensor  TMP36 temperature          A1
//
// Button A sets the clock a minute ahead, button B plays a tune.
// Serial, 115200 baud: prints "temp:23.4,knob:512,hz:0" ten times a second.

#include "uno.h"

#include <util/delay.h>

// ---- Character displays ------------------------------------------------------------------------

// Both take four bits at a time: the upper half of a byte first. They differ in how those bits travel.
typedef struct {
  void (*open)(void);
  void (*nibble)(uint8_t rs, uint8_t bits); // the four bits are bits 7 to 4
  void (*close)(void);
} Lcd;

static void nothing(void) {}

static void wires_nibble(uint8_t rs, uint8_t bits) {
  PORTB = (PORTB & ~0x1E) | (bits >> 3); // D9-D12 are PB1-PB4
  if (rs) PORTD |= _BV(PD7);
  else PORTD &= ~_BV(PD7);
  PORTB |= _BV(PB0); // the display reads its wires when E falls
  _delay_us(1);
  PORTB &= ~_BV(PB0);
  _delay_us(42);
}

// The backpack has eight outputs: D7-D4, backlight, E, RW, RS. At 100 kHz the bus is slow enough to need no delay.
static void bus_open(void) { twi_begin(0x27); }
static void bus_nibble(uint8_t rs, uint8_t bits) {
  bits |= 0x08 | rs;
  twi_send(bits | 0x04);
  twi_send(bits);
}

static const Lcd small = {nothing, wires_nibble, nothing}, large = {bus_open, bus_nibble, twi_end};

static void lcd_byte(const Lcd *lcd, uint8_t rs, uint8_t b) {
  lcd->open();
  lcd->nibble(rs, b & 0xF0);
  lcd->nibble(rs, b << 4);
  lcd->close();
}

static void lcd_start(const Lcd *lcd) {
  // Three times "8 bits", whatever state it is in, and then "4 bits".
  for (uint8_t i = 0; i < 4; i++) {
    lcd->open();
    lcd->nibble(0, i < 3 ? 0x30 : 0x20);
    lcd->close();
    _delay_ms(5);
  }
  lcd_byte(lcd, 0, 0x28); // two lines of memory, 5x8 dots
  lcd_byte(lcd, 0, 0x0C); // on, no cursor
  lcd_byte(lcd, 0, 0x06); // write to the right
  lcd_byte(lcd, 0, 0x01); // clear
  _delay_ms(2);
}

// Write a row from its start. Rows 2 and 3 of the large one continue rows 0 and 1 in memory.
static void lcd_row(const Lcd *lcd, uint8_t row, const char *s, uint8_t width) {
  lcd_byte(lcd, 0, 0x80 | (row & 1 ? 0x40 : 0) | (row & 2 ? 20 : 0));
  lcd->open();
  for (uint8_t i = 0; i < width; i++) {
    uint8_t c = *s ? *s++ : ' ';
    lcd->nibble(1, c & 0xF0);
    lcd->nibble(1, c << 4);
  }
  lcd->close();
}

// Characters 1 to 7 are ours: a thermometer, and bars one to five dots wide. Code 0 would end a string.
static const uint8_t thermometer[8] PROGMEM = {4, 10, 10, 14, 14, 31, 31, 14};
static const uint8_t disc[8] PROGMEM = {0, 14, 31, 31, 31, 14, 0, 0};

static void lcd_define(const Lcd *lcd) {
  lcd_byte(lcd, 0, 0x40 | 1 << 3);
  for (uint8_t i = 0; i < 8; i++) lcd_byte(lcd, 1, pgm_read_byte(&thermometer[i]));
  for (uint8_t bar = 1; bar <= 5; bar++)
    for (uint8_t i = 0; i < 8; i++) lcd_byte(lcd, 1, 0x1F & ~(0x1F >> bar));
  for (uint8_t i = 0; i < 8; i++) lcd_byte(lcd, 1, pgm_read_byte(&disc[i]));
}

// ---- Clock display -----------------------------------------------------------------------------

// Both wires have a resistor up to the supply, so "high" means letting go.
static void low(uint8_t pin) { DDRD |= _BV(pin); }
static void let_go(uint8_t pin) { DDRD &= ~_BV(pin); }
#define CLK PD4
#define DIO PD5
#define PAUSE() _delay_us(3)

static uint8_t clock_heard = 1; // did it answer the last time

static void clock_send(const uint8_t *bytes, uint8_t n) {
  low(DIO), PAUSE();
  while (n--) {
    uint8_t b = *bytes++;
    for (uint8_t i = 0; i < 8; i++, b >>= 1) {
      low(CLK);
      if (b & 1) let_go(DIO);
      else low(DIO);
      PAUSE(), let_go(CLK), PAUSE();
    }
    low(CLK), let_go(DIO), PAUSE(), let_go(CLK), PAUSE();
    clock_heard = !(PIND & _BV(DIO)); // it holds the wire low to say it got the byte
    low(CLK), low(DIO), PAUSE();
  }
  let_go(CLK), PAUSE(), let_go(DIO), PAUSE();
}

static void clock_show(uint8_t minutes, uint8_t seconds, uint8_t colon) {
  static const uint8_t digits[] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};
  uint8_t frame[] = {0xC0, digits[minutes / 10], digits[minutes % 10] | (colon ? 0x80 : 0), digits[seconds / 10], digits[seconds % 10]};
  clock_send((uint8_t[]){0x40}, 1);
  clock_send(frame, sizeof frame);
  clock_send((uint8_t[]){0x8B}, 1); // on, middle brightness
}

// ---- Buzzer ------------------------------------------------------------------------------------

// Timer 0 flips the pin by itself.
static void tone(uint16_t hz) {
  if (!hz) {
    TCCR0A = 0;
    return;
  }
  OCR0A = 125000UL / hz - 1;
  TCCR0A = _BV(COM0A0) | _BV(WGM01);
  TCCR0B = _BV(CS01) | _BV(CS00);
}

static const uint16_t tune[] PROGMEM = {523, 659, 784, 1047, 784, 1047, 1319, 0};

// ---- Main --------------------------------------------------------------------------------------

static char *two(char *out, uint8_t n) {
  *out++ = '0' + n / 10;
  *out++ = '0' + n % 10;
  *out = 0;
  return out;
}

int main(void) {
  DDRB = 0x1F;
  DDRD = _BV(PD6) | _BV(PD7);
  start();
  TWBR = 72; // 100 kHz, the most the backpack takes
  _delay_ms(40);
  lcd_start(&small), lcd_define(&small);
  lcd_start(&large), lcd_define(&large);
  puts_P_(PSTR("\r\nHardwire displays demo, ATmega328P at 16 MHz\r\n"));

  static const char ticker[] PROGMEM = "Two LCDs, one clock, no libraries. ";
  uint32_t next = 0, second = 1000, held[2] = {0, 0};
  uint32_t clock = 12 * 3600UL + 34 * 60;
  uint8_t slide = 0, beat = 0, note = 255, turn = 0;
  uint16_t hz = 0;
  char row[24], buf[12];

  for (;;) {
    uint32_t t = now();
    if ((int32_t)(t - next) < 0) {
      sleep_mode();
      continue;
    }
    next = t + 50;
    turn++;

    uint8_t hit;
    ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { hit = pressed, pressed = 0; }
    if (hit & 1) clock += 60, held[0] = t;
    if (hit & 2) note = 0, held[1] = t;
    if ((int32_t)(t - second) >= 0) second += 1000, clock++;
    clock %= 24 * 3600UL;
    uint8_t hours = clock / 3600, minutes = clock / 60 % 60, seconds = clock % 60;

    // A note lasts two rounds. A press of A clicks.
    if (note < 8) hz = pgm_read_word(&tune[note]), note += turn & 1;
    else hz = hit & 1 ? 1760 : 0;
    tone(hz);
    if (turn % 5 == 0) clock_show(hours, minutes, beat ^= 1);

    uint16_t knob = adc(0);
    int16_t temp = temperature();

    if (turn % 2 == 0) {
      // "T 23.4 C   12:34:56" and a bar with 80 steps
      memset(row, ' ', 16);
      row[0] = 1;
      char *end = fixed1(row + 1, temp);
      *end++ = 0xDF, *end = 'C';
      two(two(row + 8, hours) + 1, minutes)[0] = ':', row[10] = ':';
      two(row + 14, seconds);
      lcd_row(&small, 0, row, 16);
      uint8_t dots = ((uint32_t)knob * 80 + 511) / 1023;
      for (uint8_t i = 0; i < 16; i++, dots = dots > 5 ? dots - 5 : 0) row[i] = dots >= 5 ? 6 : dots ? 1 + dots : ' ';
      lcd_row(&small, 1, row, 16);
    }

    // The large one takes 9 ms per row, so one row per round.
    if (turn % 4 == 0) lcd_row(&large, 0, "  HARDWIRE DISPLAYS", 20);
    if (turn % 4 == 1) {
      strcpy_P(row, PSTR("Knob "));
      itoa(knob, row + 5, 10);
      strcat_P(row, PSTR("  "));
      uint16_t centivolts = (uint32_t)knob * 500 / 1023;
      itoa(centivolts / 100, buf, 10), strcat(row, buf), strcat_P(row, PSTR("."));
      two(buf, centivolts % 100), strcat(row, buf), strcat_P(row, PSTR(" V"));
      lcd_row(&large, 1, row, 20);
    }
    if (turn % 4 == 2) {
      strcpy_P(row, PSTR("A     B     Tone "));
      if (!(PIND & _BV(PD2)) || (held[0] && t - held[0] < 300)) row[2] = 7;
      if (!(PIND & _BV(PD3)) || (held[1] && t - held[1] < 300)) row[8] = 7;
      strcat_P(row, hz ? PSTR("on") : PSTR("off"));
      lcd_row(&large, 2, row, 20);
    }
    if (turn % 4 == 3) {
      for (uint8_t i = 0; i < 20; i++) row[i] = pgm_read_byte(&ticker[(slide + i) % (sizeof ticker - 1)]);
      row[20] = 0;
      slide = (slide + 1) % (sizeof ticker - 1);
      lcd_row(&large, 3, row, 20);
    }

    if (turn % 2 == 0) {
      fixed1(buf, temp);
      puts_P_(PSTR("temp:")), put_str(buf);
      puts_P_(PSTR(",knob:")), put_str(itoa(knob, buf, 10));
      puts_P_(PSTR(",hz:")), put_str(itoa(hz, buf, 10));
      puts_P_(clock_heard ? PSTR("\r\n") : PSTR(" (the clock display does not answer)\r\n"));
    }
  }
}
