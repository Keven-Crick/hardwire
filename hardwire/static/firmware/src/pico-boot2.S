// Second-stage boot loader. The RP2040 boot ROM copies the first 256 bytes of flash to RAM and runs them.
// This one sets the flash interface to plain serial reads (command 03h, which every SPI flash has),
// then starts the program whose vector table is at 0x10000100. Register values: RP2040 datasheet, 4.10.

.syntax unified
.cpu cortex-m0plus
.thumb
.section .boot2, "ax"
.thumb_func
.global boot2
boot2:
  ldr  r3, =0x18000000                      // SSI
  movs r1, #0
  str  r1, [r3, #0x08]                      // off while it changes
  movs r1, #4
  str  r1, [r3, #0x14]                      // clock divider
  ldr  r1, =(31 << 16 | 3 << 8)             // 32-bit frames, send a command then read
  str  r1, [r3, #0x00]
  ldr  r1, =(0x03 << 24 | 2 << 8 | 6 << 2)  // 8-bit command 03h, 24-bit address
  movs r0, #0xf4
  str  r1, [r3, r0]
  movs r1, #0
  str  r1, [r3, #0x04]                      // one frame per read
  movs r1, #1
  str  r1, [r3, #0x08]                      // on

  ldr  r0, =0x10000100
  ldr  r1, =0xe000ed08                      // VTOR
  str  r0, [r1]
  ldmia r0!, {r1, r2}
  msr  msp, r1
  bx   r2
.pool
