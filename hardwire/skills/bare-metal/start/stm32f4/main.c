// Blinks PD12 and prints to USART2: TX is PA2, 115200 baud. The chip runs at 16 MHz from its own oscillator, as after every reset.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))
#define LED 12                                      // PD12 is a LED of the Discovery board. Black Pill: PC13, Nucleo: PA5

static void say(const char *text) {
    for (; *text; text++) {
        while (!(REG(0x40004400) & 1 << 7)) { }     // USART2.SR.TXE: is there room for a byte?
        REG(0x40004404) = *text;                    // USART2.DR
    }
}

static void wait_ms(uint32_t ms) {
    REG(0xE000E014) = 16000 - 1;                    // SYST_RVR: one round is 1 ms at 16 MHz
    REG(0xE000E018) = 0;                            // SYST_CVR: start a new round
    REG(0xE000E010) = 1 << 2 | 1;                   // SYST_CSR: on, with the clock of the CPU
    while (ms) if (REG(0xE000E010) & 1 << 16) ms--; // COUNTFLAG: set after each round, cleared by reading
}

int main(void) {
    REG(0x40023830) |= 1 << 0 | 1 << 3;             // RCC.AHB1ENR: clock for port A and port D. Without it their registers read as 0
    REG(0x40023840) |= 1 << 17;                     // RCC.APB1ENR: clock for USART2
    (void)REG(0x40023840);                          // a clock needs two cycles to start; reading it back is long enough

    REG(0x40020000) = (REG(0x40020000) & ~(3u << 4)) | 2 << 4;      // GPIOA.MODER: PA2 belongs to a peripheral
    REG(0x40020020) = (REG(0x40020020) & ~(15u << 8)) | 7 << 8;     // GPIOA.AFRL: number 7 is USART2
    REG(0x40004408) = 139;                          // USART2.BRR: 16 MHz / 115200
    REG(0x4000440c) = 1 << 13 | 1 << 3;             // USART2.CR1: on, transmit

    REG(0x40020c00) = (REG(0x40020c00) & ~(3u << 2 * LED)) | 1u << 2 * LED;     // GPIOD.MODER: output
    for (;;) {
        REG(0x40020c14) ^= 1 << LED;                // GPIOD.ODR: the other level
        say("tick\r\n");
        wait_ms(500);
    }
}
