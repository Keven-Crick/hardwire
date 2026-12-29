MEMORY {
  FLASH (rx) : ORIGIN = 0x10000000, LENGTH = 4096K
  RAM (rwx)  : ORIGIN = 0x20000000, LENGTH = 512K
}

SECTIONS {
  .text : { KEEP(*(.vectors)) KEEP(*(.definition)) *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { _data_start = .; *(.data*) *(.ram) . = ALIGN(4); _data_end = .; } > RAM AT > FLASH
  _data_load = LOADADDR(.data);
  .bss (NOLOAD) : { _bss_start = .; *(.bss*) *(COMMON) . = ALIGN(4); _bss_end = .; } > RAM
  _stack_top = ORIGIN(RAM) + LENGTH(RAM);
}
