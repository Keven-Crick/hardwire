// Blinks D13 and prints over the serial port, 115200 baud, without the Arduino core. The compiler brings its own start code for this chip.
#define F_CPU 16000000UL                            // _delay_ms() needs it. It has to be the real clock of the board
#include <avr/io.h>
#include <util/delay.h>

static void say(const char *text) {
    for (; *text; text++) {
        while (!(UCSR0A & 1 << UDRE0)) { }          // is there room for a byte?
        UDR0 = *text;
    }
}

int main(void) {
    UCSR0A = 1 << U2X0;                             // 8 cycles for each bit, which comes closer to 115200 than 16
    UBRR0 = 16;                                     // 16 MHz / 8 / (16 + 1) = 117647 baud, 2 % too fast
    UCSR0C = 1 << UCSZ01 | 1 << UCSZ00;             // 8 bits, no parity, 1 stop bit
    UCSR0B = 1 << TXEN0;                            // transmit
    DDRB |= 1 << PB5;                               // D13 is PB5: output
    for (;;) {
        PINB = 1 << PB5;                            // writing a 1 to PIN changes the level
        say("tick\r\n");
        _delay_ms(500);
    }
}
