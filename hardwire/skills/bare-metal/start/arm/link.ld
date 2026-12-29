/* Where everything goes. The code stays in flash. Variables are in RAM, and their start values are in flash behind the code. */
MEMORY {
  FLASH (rx) : ORIGIN = @FLASH@, LENGTH = @FLASH_SIZE@
  RAM (rwx)  : ORIGIN = @RAM@, LENGTH = @RAM_SIZE@
}
ENTRY(reset)
stack_top = ORIGIN(RAM) + LENGTH(RAM);     /* the stack grows down from the end of the RAM */
SECTIONS {
  .text : {
    KEEP(*(.boot2))                        /* RP2040: the first 256 bytes, which set up the flash */
    KEEP(*(.vectors))                      /* has to come first: the chip reads it after a reset */
    KEEP(*(.image_def))                    /* RP2350: has to be in the first 4 KB */
    *(.text*) *(.rodata*)
    . = ALIGN(4);
  } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : ALIGN(4) {
    data_start = .;
    *(.data*)
    . = ALIGN(4);
    data_end = .;
  } > RAM AT > FLASH
  data_load = LOADADDR(.data);             /* where reset() finds the start values */
  .bss (NOLOAD) : ALIGN(4) {
    bss_start = .;
    *(.bss*) *(COMMON)
    . = ALIGN(4);
    bss_end = .;
  } > RAM
  .noinit (NOLOAD) : ALIGN(4) { *(.noinit*) } > RAM      /* keeps its contents over a reset */
  end = .;                                 /* malloc() takes memory from here on */
  ASSERT(end + 1K <= stack_top, "less than 1 KB is left for the stack")
}
