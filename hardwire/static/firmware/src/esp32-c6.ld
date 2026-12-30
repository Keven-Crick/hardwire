/* The ESP32-C6 without an SDK. The boot ROM takes the program for a boot loader and copies all of it from flash to RAM.
   It keeps its own stack and variables in the RAM above 0x4086ad08. */
MEMORY {
  CODE (rx) : ORIGIN = 0x40800000, LENGTH = 32K
  DATA (rw) : ORIGIN = 0x40808000, LENGTH = 384K /* the same memory, behind CODE */
}
ENTRY(start)
stack_top = ORIGIN(DATA) + LENGTH(DATA);
ets_printf = 0x40000028; /* in the boot ROM */
ets_delay_us = 0x40000040;
ets_update_cpu_frequency = 0x40000048;
SECTIONS {
  .text : { *(.text.vectors) *(.text*) . = ALIGN(4); } > CODE
  .data : { *(.rodata*) *(.srodata*) *(.data*) __global_pointer$ = . + 0x400; *(.sdata*) . = ALIGN(4); } > DATA
  .bss (NOLOAD) : { . = ALIGN(16); bss_start = .; *(.sbss*) *(.bss*) *(COMMON) . = ALIGN(4); bss_end = .; } > DATA
  ASSERT(bss_end + 4K <= stack_top, "less than 4 KB is left for the stack")
}
