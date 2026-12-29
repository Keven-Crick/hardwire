// The Arduino Uno, and the Mega, without the Arduino core: a 1 ms clock, buttons, serial port, analog inputs, I2C. Shared by the demos.
#pragma once
#define F_CPU 16000000UL
#include <avr/interrupt.h>
#include <avr/io.h>
#include <avr/pgmspace.h>
#include <avr/sleep.h>
#include <stdlib.h>
#include <string.h>
#include <util/atomic.h>

// Where the Mega differs: the buttons on D2 and D3 are at other pins of the chip, and the LED on D9 needs timer 2, so timer 3 is the clock.
#ifdef __AVR_ATmega2560__
#define CHIP "2560"
#define CLOCK_vect TIMER3_COMPA_vect
#define KEY_A_vect INT4_vect
#define KEY_B_vect INT5_vect
#define RECEIVE_vect USART0_RX_vect
#else
#define CHIP "328P"
#define CLOCK_vect TIMER2_COMPA_vect
#define KEY_A_vect INT0_vect
#define KEY_B_vect INT1_vect
#define RECEIVE_vect USART_RX_vect
#endif

static volatile uint32_t ms;
static volatile uint8_t pressed; // bit 0 = A, bit 1 = B
static char line[24];
static volatile uint8_t line_len, line_ready;

ISR(CLOCK_vect) { ms++; }

// Buttons: falling edge, ignoring contact bounce for 120 ms.
static void button(uint8_t bit) {
  static uint32_t last[2];
  if (ms - last[bit] > 120) {
    pressed |= 1 << bit;
    last[bit] = ms;
  }
}
ISR(KEY_A_vect) { button(0); }
ISR(KEY_B_vect) { button(1); }

ISR(RECEIVE_vect) {
  char c = UDR0;
  if (line_ready) return;
  if (c == '\n' || c == '\r') {
    line[line_len] = 0;
    line_ready = line_len > 0;
    line_len = 0;
  } else if (line_len < sizeof line - 1) {
    line[line_len++] = c;
  }
}

static uint32_t now(void) {
  uint32_t t;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { t = ms; }
  return t;
}

static void put(char c) {
  while (!(UCSR0A & _BV(UDRE0))) {}
  UDR0 = c;
}
static void puts_P_(const char *s) {
  for (char c; (c = pgm_read_byte(s)); s++) put(c);
}
static void put_str(const char *s) {
  while (*s) put(*s++);
}

static uint16_t adc(uint8_t channel) {
  ADMUX = _BV(REFS0) | channel;
  ADCSRA |= _BV(ADSC);
  while (ADCSRA & _BV(ADSC)) {}
  return ADC;
}

// TMP36 on A1 in tenths of a degree: 10 mV per degree, 0.5 V at 0.
static int16_t temperature(void) { return (int16_t)((uint32_t)adc(1) * 5000 / 1024) - 500; }

static void twi(uint8_t ctrl) {
  TWCR = _BV(TWINT) | _BV(TWEN) | ctrl;
  while (!(TWCR & _BV(TWINT))) {}
}
static void twi_begin(uint8_t address) {
  twi(_BV(TWSTA));
  TWDR = address << 1;
  twi(0);
}
static void twi_send(uint8_t b) {
  TWDR = b;
  twi(0);
}
static void twi_end(void) {
  TWCR = _BV(TWINT) | _BV(TWEN) | _BV(TWSTO);
  while (TWCR & _BV(TWSTO)) {}
}

static char *fixed1(char *out, int16_t tenths) {
  if (tenths < 0) *out++ = '-', tenths = -tenths;
  itoa(tenths / 10, out, 10);
  out += strlen(out);
  *out++ = '.';
  *out++ = '0' + tenths % 10;
  *out = 0;
  return out;
}

// Buttons A and B on D2 and D3, the clock, 115200 baud and the analog inputs.
static void start(void) {
#ifdef __AVR_ATmega2560__
  PORTE = _BV(PE4) | _BV(PE5); // button pull-ups
  EICRB = _BV(ISC41) | _BV(ISC51);
  EIMSK = _BV(INT4) | _BV(INT5);
  TCCR3B = _BV(WGM32) | _BV(CS31) | _BV(CS30), OCR3A = 249, TIMSK3 = _BV(OCIE3A); // 1 ms tick
#else
  PORTD = _BV(PD2) | _BV(PD3);
  EICRA = _BV(ISC01) | _BV(ISC11);
  EIMSK = _BV(INT0) | _BV(INT1);
  TCCR2A = _BV(WGM21), TCCR2B = _BV(CS22), OCR2A = 249, TIMSK2 = _BV(OCIE2A);
#endif
  ADCSRA = _BV(ADEN) | 7;
  UBRR0 = 16, UCSR0A = _BV(U2X0); // 115200 baud
  UCSR0B = _BV(RXEN0) | _BV(TXEN0) | _BV(RXCIE0);
  sei();
}
