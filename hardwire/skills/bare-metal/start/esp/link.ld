/* Where everything goes. The boot ROM copies all of it from flash to RAM, so the program can't be larger than this.
   The ROM itself uses the RAM above DATA for its stack and variables. */
MEMORY {
  CODE (rx) : ORIGIN = @CODE@, LENGTH = @CODE_SIZE@
  DATA (rw) : ORIGIN = @DATA@, LENGTH = @DATA_SIZE@
}
ENTRY(start)
stack_top = ORIGIN(DATA) + LENGTH(DATA);   /* only used on RISC-V */

/* Functions in the boot ROM */
@ROM@
SECTIONS {
  .text : ALIGN(4) {
    *(.literal .text .literal.* .text.*)   /* .literal: constants of the Xtensa code, which have to be close to it */
    . = ALIGN(4);
  } > CODE
  .data : ALIGN(4) {
    *(.rodata*) *(.srodata*)               /* texts and constants too: Xtensa can't read single bytes from CODE */
    *(.data*)
    . = ALIGN(4);
    __global_pointer$ = . + 0x400;
    *(.sdata*)
    . = ALIGN(4);
  } > DATA
  .bss (NOLOAD) : ALIGN(4) {
    bss_start = .;
    *(.sbss*) *(.bss*) *(COMMON)
    . = ALIGN(4);
    bss_end = .;
  } > DATA
  .noinit (NOLOAD) : ALIGN(4) { *(.noinit*) } > DATA     /* keeps its contents over a reset */
  end = .;
  ASSERT(end + 4K <= stack_top, "less than 4 KB is left for the stack")
}
