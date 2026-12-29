// Blinks P0.13 and prints to UARTE0: TX is P0.06, 115200 baud, as on the nRF52840-DK.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))
#define LED 13
#define TX 6

static void say(const char *text) {
    static char line[64];                           // the UARTE fetches the bytes by itself, and only from RAM. The text is in flash
    uint32_t n = 0;
    for (; text[n] && n < sizeof line; n++) line[n] = text[n];
    REG(0x40002120) = 0;                            // UARTE0.EVENTS_ENDTX
    REG(0x40002544) = (uint32_t)line;               // UARTE0.TXD.PTR
    REG(0x40002548) = n;                            // UARTE0.TXD.MAXCNT
    REG(0x40002008) = 1;                            // UARTE0.TASKS_STARTTX
    while (!REG(0x40002120)) { }
}

static void wait_ms(uint32_t ms) {
    REG(0xE000E014) = 64000 - 1;                    // SYST_RVR: one round is 1 ms at 64 MHz
    REG(0xE000E018) = 0;                            // SYST_CVR: start a new round
    REG(0xE000E010) = 1 << 2 | 1;                   // SYST_CSR: on, with the clock of the CPU
    while (ms) if (REG(0xE000E010) & 1 << 16) ms--; // COUNTFLAG: set after each round, cleared by reading
}

int main(void) {
    REG(0x50000508) = 1 << TX;                      // P0.OUTSET: a serial line is high when nothing is sent
    REG(0x50000518) = 1 << TX | 1 << LED;           // P0.DIRSET: outputs
    REG(0x4000250c) = TX;                           // UARTE0.PSEL.TXD: any pin can be any signal
    REG(0x40002524) = 0x01D60000;                   // UARTE0.BAUDRATE: 115200
    REG(0x40002500) = 8;                            // UARTE0.ENABLE: 8 means on
    for (;;) {
        REG(0x50000504) ^= 1 << LED;                // P0.OUT: the other level
        say("tick\r\n");
        wait_ms(500);
    }
}
