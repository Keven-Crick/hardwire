/* The CH32X035G8U6 without an SDK. The flash is at 0x08000000, and the chip shows it at 0 as well, where it starts. */
MEMORY {
  FLASH (rx) : ORIGIN = 0x00000000, LENGTH = 62K
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 20K
}
ENTRY(start)
stack_top = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .text : { KEEP(*(.start)) . = ALIGN(64); KEEP(*(.vectors)) *(.text*) *(.rodata*) *(.srodata*) . = ALIGN(4); } > FLASH
  .data : { data_start = .; *(.data*) __global_pointer$ = . + 0x400; *(.sdata*) . = ALIGN(4); data_end = .; } > RAM AT > FLASH
  data_from = LOADADDR(.data);
  .bss (NOLOAD) : { . = ALIGN(4); bss_start = .; *(.sbss*) *(.bss*) *(COMMON) . = ALIGN(4); bss_end = .; } > RAM
  ASSERT(bss_end + 2K <= stack_top, "less than 2 KB is left for the stack")
}
