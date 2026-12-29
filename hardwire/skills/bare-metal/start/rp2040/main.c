// Blinks GPIO25 and prints to UART0: TX is GPIO0, 115200 baud.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))

static void say(const char *text) {
    for (; *text; text++) {
        while (REG(0x40034018) & 1 << 5) { }        // UARTFR.TXFF: wait while the FIFO is full
        REG(0x40034000) = *text;                    // UARTDR
    }
}

static void wait_ms(uint32_t ms) {
    for (uint32_t start = REG(0x40054028); REG(0x40054028) - start < ms * 1000;) { }        // TIMER.TIMERAWL counts microseconds
}

int main(void) {
    REG(0x4002400c) = 47;                           // XOSC.STARTUP: 47 * 256 cycles of 12 MHz are 1 ms
    REG(0x40024000) = 0xfabaa0;                     // XOSC.CTRL: start the crystal. Until now an inaccurate oscillator gave the clock
    while (!(REG(0x40024004) & 1u << 31)) { }       // XOSC.STATUS: stable?
    REG(0x40008030) = 2;                            // CLOCKS.CLK_REF_CTRL: use the crystal. The system clock follows: 12 MHz
    REG(0x40008048) = 1 << 11;                      // CLOCKS.CLK_PERI_CTRL: give the UART this clock too
    REG(0x4005802c) = 1 << 9 | 12;                  // WATCHDOG.TICK: 12 cycles are 1 microsecond for the timer

    uint32_t parts = 1 << 5 | 1 << 8 | 1 << 21 | 1 << 22;    // IO_BANK0, PADS_BANK0, TIMER, UART0 are held in reset
    REG(0x4000f000) = parts;                        // RESETS.RESET, at its address + 0x3000: a 1 clears the bit
    while (~REG(0x4000c008) & parts) { }            // RESETS.RESET_DONE

    REG(0x40034024) = 6;                            // UARTIBRD and UARTFBRD: 12 MHz / (16 * 115200) = 6 + 33/64
    REG(0x40034028) = 33;
    REG(0x4003402c) = 3 << 5 | 1 << 4;              // UARTLCR_H: 8 bits, FIFO on
    REG(0x40034030) = 3 << 8 | 1;                   // UARTCR: receive, transmit, on
    REG(0x40014004) = 2;                            // IO_BANK0.GPIO0_CTRL: function 2 is the UART

    REG(0x400140cc) = 5;                            // IO_BANK0.GPIO25_CTRL: function 5 is a plain pin
    REG(0xd0000024) = 1 << 25;                      // SIO.GPIO_OE_SET: output
    for (;;) {
        REG(0xd000001c) = 1 << 25;                  // SIO.GPIO_OUT_XOR: the other level
        say("tick\r\n");
        wait_ms(500);
    }
}
