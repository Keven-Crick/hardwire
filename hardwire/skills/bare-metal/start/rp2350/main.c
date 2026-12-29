// Blinks GPIO25 and prints to UART0: TX is GPIO0, 115200 baud.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))

// The boot ROM looks for these words in the first 4 KB. They say: a program for the Arm cores.
__attribute__((section(".image_def"), used)) const uint32_t image_def[] = {0xffffded3, 0x10210142, 0x000001ff, 0x00000000, 0xab123579};

static void say(const char *text) {
    for (; *text; text++) {
        while (REG(0x40070018) & 1 << 5) { }        // UARTFR.TXFF: wait while the FIFO is full
        REG(0x40070000) = *text;                    // UARTDR
    }
}

static void wait_ms(uint32_t ms) {
    for (uint32_t start = REG(0x400b0028); REG(0x400b0028) - start < ms * 1000;) { }        // TIMER0.TIMERAWL counts microseconds
}

int main(void) {
    REG(0x4004800c) = 47;                           // XOSC.STARTUP: 47 * 256 cycles of 12 MHz are 1 ms
    REG(0x40048000) = 0xfabaa0;                     // XOSC.CTRL: start the crystal. Until now an inaccurate oscillator gave the clock
    while (!(REG(0x40048004) & 1u << 31)) { }       // XOSC.STATUS: stable?
    REG(0x40010030) = 2;                            // CLOCKS.CLK_REF_CTRL: use the crystal
    REG(0x4001003c) = 0;                            // CLOCKS.CLK_SYS_CTRL: the system clock follows it: 12 MHz
    REG(0x40010048) = 1 << 11;                      // CLOCKS.CLK_PERI_CTRL: give the UART this clock too
    REG(0x4010801c) = 12;                           // TICKS.TIMER0_CYCLES: 12 cycles are 1 microsecond
    REG(0x40108018) = 1;                            // TICKS.TIMER0_CTRL: without this tick the timer stands still

    uint32_t parts = 1 << 6 | 1 << 9 | 1 << 23 | 1 << 26;    // IO_BANK0, PADS_BANK0, TIMER0, UART0 are held in reset
    REG(0x40023000) = parts;                        // RESETS.RESET, at its address + 0x3000: a 1 clears the bit
    while (~REG(0x40020008) & parts) { }            // RESETS.RESET_DONE

    REG(0x40070024) = 6;                            // UARTIBRD and UARTFBRD: 12 MHz / (16 * 115200) = 6 + 33/64
    REG(0x40070028) = 33;
    REG(0x4007002c) = 3 << 5 | 1 << 4;              // UARTLCR_H: 8 bits, FIFO on
    REG(0x40070030) = 3 << 8 | 1;                   // UARTCR: receive, transmit, on
    REG(0x40028004) = 2;                            // IO_BANK0.GPIO0_CTRL: function 2 is the UART
    REG(0x40038004) = 0x56;                         // PADS_BANK0.GPIO0: clears ISO, which cuts the pin off after every reset

    REG(0xd0000038) = 1 << 25;                      // SIO.GPIO_OE_SET: output
    REG(0x400280cc) = 5;                            // IO_BANK0.GPIO25_CTRL: function 5 is a plain pin
    REG(0x40038068) = 0x56;                         // PADS_BANK0.GPIO25: clears ISO
    for (;;) {
        REG(0xd0000028) = 1 << 25;                  // SIO.GPIO_OUT_XOR: the other level
        say("tick\r\n");
        wait_ms(500);
    }
}
