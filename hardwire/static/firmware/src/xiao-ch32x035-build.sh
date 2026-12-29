#!/bin/sh
# Rebuilds the images for the XIAO CH32X035. Needs WCH's GCC, riscv32-wch-elf-gcc, on PATH: for its handlers (WCH-Interrupt-fast), and for the short instructions that
# only WCH's processors have (xw). WCH's Arduino core brings it along.
#   ELF=folder sh xiao-ch32x035-build.sh   also keeps the .elf files there
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for name in xiao-ch32x035-bench xiao-ch32x035-tft; do
  riscv32-wch-elf-gcc -march=rv32imac_zicsr_zifencei_xw -mabi=ilp32 -Os -std=gnu11 -Wall -Wextra -Wno-unused-function -ffreestanding -fno-tree-loop-distribute-patterns -ffunction-sections \
    -nostdlib -Wl,--gc-sections -Wl,--no-warn-rwx-segments -T ch32x035.ld -o "$tmp/$name.elf" $name.c -lgcc
  riscv32-wch-elf-objcopy -O binary "$tmp/$name.elf" ../$name.bin
  riscv32-wch-elf-size "$tmp/$name.elf"
  if [ -n "$ELF" ]; then cp "$tmp/$name.elf" "$ELF/"; fi
done
ls -l ../xiao-ch32x035-*.bin
