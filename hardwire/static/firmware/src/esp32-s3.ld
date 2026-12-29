/* The ESP32-S3 without an SDK. The boot ROM takes the program for a boot loader and copies all of it from flash to RAM.
   It keeps its own stack and variables in the RAM above DATA. */
MEMORY {
  CODE (rx) : ORIGIN = 0x40378000, LENGTH = 32K
  DATA (rw) : ORIGIN = 0x3fc90000, LENGTH = 284K /* the same memory, behind CODE */
}
ENTRY(start)
ets_printf = 0x4004423c; /* in the boot ROM */
ets_delay_us = 0x40041a68;
ets_update_cpu_frequency = 0x40041a84;
ets_isr_attach = 0x4004353c;
ets_isr_unmask = 0x40043558;
intr_matrix_set = 0x4004356c;
rom_i2c_writeReg = 0x40035880;
SECTIONS {
  .text : { *(.literal .text .literal.* .text.*) . = ALIGN(4); } > CODE
  .data : { *(.rodata*) *(.data*) . = ALIGN(4); } > DATA /* constants too: single bytes can't be read from CODE */
  .bss (NOLOAD) : { . = ALIGN(16); bss_start = .; *(.bss*) *(COMMON) . = ALIGN(4); bss_end = .; } > DATA
}
