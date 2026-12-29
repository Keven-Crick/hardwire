// The boot ROM of the RP2040 copies the first 256 bytes of the flash to RAM, checks their sum and runs them. Their job is to set up
// the flash controller, so that the flash can be read like memory. This is the slow and safe way that every flash chip knows: command 03h.
    .syntax unified
    .cpu cortex-m0plus
    .thumb
    .section .boot2, "ax"
    ldr   r3, =0x18000000       // SSI, the flash controller
    movs  r0, #0
    str   r0, [r3, #0x08]       // SSIENR: off while it is set up
    movs  r1, #4
    str   r1, [r3, #0x14]       // BAUDR: flash clock = system clock / 4
    ldr   r1, =0x001f0300       // CTRLR0: send command and address, then read 32 bits
    str   r1, [r3]
    str   r0, [r3, #0x04]       // CTRLR1: one word each time
    ldr   r1, =0x03000218       // SPI_CTRLR0: command 03h with 8 bits, address with 24 bits, one data line
    movs  r2, #0xf4
    str   r1, [r3, r2]
    movs  r1, #1
    str   r1, [r3, #0x08]       // SSIENR: on
    ldr   r0, =0x10000100       // the program starts behind these 256 bytes with its table of functions
    ldr   r1, =0xe000ed08       // VTOR
    str   r0, [r1]
    ldm   r0!, {r1, r2}         // the stack pointer and the first function
    msr   msp, r1
    bx    r2
    .ltorg
    .org  252
    .word BOOT2_SUM             // project.py works it out: CRC-32 of the 252 bytes, polynomial 04C11DB7, start FFFFFFFF, nothing reversed
