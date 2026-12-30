#!/bin/sh
# Rebuilds the demo images. Needs avr-gcc with avr-libc, arm-none-eabi-gcc, riscv32-esp-elf-gcc, xtensa-esp32s3-elf-gcc and python3 on PATH.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for demo in uno-bench uno-displays mega-bench; do
  case $demo in mega-*) chip=atmega2560 file=uno-${demo#mega-}.c ;; *) chip=atmega328p file=$demo.c ;; esac
  avr-gcc -mmcu=$chip -Os -std=gnu11 -Wall -Wextra -o "$tmp/$demo.elf" $file
  avr-objcopy -O ihex -R .eeprom "$tmp/$demo.elf" ../$demo.hex
  avr-size "$tmp/$demo.elf"
done

for demo in pico-bench pico-displays pico-face pico-weather pico-parrot pico-spi pico-w-led pico2-bench pico2-keep; do
  case $demo in
    pico2-*) file=$demo.c; [ -f $file ] || file=pico-${demo#pico2-}.c # most are those of the Pico
      chip="-mcpu=cortex-m33 -DRP2350 -T pico2.ld $file" ;;
    *) chip="-mcpu=cortex-m0plus -T pico.ld pico-boot2.S $demo.c" ;;
  esac
  arm-none-eabi-gcc -mthumb -O2 -std=gnu11 -Wall -Wextra -Wno-unused-function -ffreestanding -fno-tree-loop-distribute-patterns -nostdlib -Wl,--no-warn-rwx-segments $chip \
    -o "$tmp/$demo.elf" -lgcc
  arm-none-eabi-objcopy -O binary "$tmp/$demo.elf" "$tmp/$demo.bin"
  arm-none-eabi-size "$tmp/$demo.elf"

  python3 - "$tmp/$demo.bin" ../$demo.uf2 <<'EOF'
import struct, sys
image = bytearray(open(sys.argv[1], "rb").read())
is_rp2350 = "pico2" in sys.argv[2]

# The boot ROM of the RP2040 only runs a second stage whose last word is the CRC-32 of the 252 bytes before it.
crc = 0xFFFFFFFF
for byte in image[:252]:
    crc ^= byte << 24
    for _ in range(8):
        crc = (crc << 1 ^ (0x04C11DB7 if crc >> 31 else 0)) & 0xFFFFFFFF
if not is_rp2350:
    image[252:256] = struct.pack("<I", crc)

blocks = [image[at:at + 256].ljust(256, b"\0") for at in range(0, len(image), 256)]
with open(sys.argv[2], "wb") as out:
    for n, block in enumerate(blocks):
        head = struct.pack("<8I", 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + n * 256, 256, n, len(blocks), 0xE48BFF59 if is_rp2350 else 0xE48BFF56)
        out.write(head + block.ljust(476, b"\0") + struct.pack("<I", 0x0AB16F30))
EOF
done

# The boot ROM of an ESP32 takes an image that begins with a list of what goes where.
for name in esp32-c3-face xiao-esp32-c3-face esp32-c6-face xiao-esp32-c6-face esp32-s3-face xiao-esp32-s3-face esp32-s3-parrot; do
  case $name in xiao*) kind=-DXIAO ;; *parrot) kind=-DPARROT ;; *) kind= ;; esac
  case $name in
    *c3*) chip=esp32-c3 id=5 tools=riscv32-esp-elf target='-march=rv32imc_zicsr -mabi=ilp32' ;;
    *c6*) chip=esp32-c6 id=13 tools=riscv32-esp-elf target='-march=rv32imac_zicsr -mabi=ilp32 -DC6' ;;
    *s3*) chip=esp32-s3 id=9 tools=xtensa-esp32s3-elf target=-mlongcalls ;;
  esac
  $tools-gcc $target -O2 -std=gnu11 -Wall -Wextra -ffreestanding -fno-tree-loop-distribute-patterns \
    -nostdlib -Wl,--no-warn-rwx-segments $kind -T $chip.ld -o "$tmp/$name.elf" esp32-face.c -lgcc
  $tools-size "$tmp/$name.elf"

  python3 - "$tmp/$name.elf" "../$name.bin" $id <<'EOF'
import hashlib, struct, sys
elf = open(sys.argv[1], "rb").read()
entry, table = struct.unpack_from("<II", elf, 24)
size, count = struct.unpack_from("<HH", elf, 42)
parts = []
for i in range(count):
    kind, at, _, address, length = struct.unpack_from("<5I", elf, table + i * size)
    if kind == 1 and length:
        parts.append((address, elf[at:at + length].ljust(length + 3 & ~3, b"\0")))
image = struct.pack("<4BI", 0xE9, len(parts), 2, 0x20, entry) + struct.pack("<4BHBHH4xB", 0xEE, 0, 0, 0, int(sys.argv[3]), 0, 0, 0xFFFF, 1) # flash: two lines, 40 MHz, 4 MB; which chip; with a hash
check = 0xEF
for address, data in parts:
    image += struct.pack("<II", address, len(data)) + data
    for byte in data:
        check ^= byte
image = image.ljust((len(image) // 16 + 1) * 16 - 1, b"\0") + bytes([check])
open(sys.argv[2], "wb").write(image + hashlib.sha256(image).digest())
EOF
done
ls -l ../*.hex ../*.uf2 ../*.bin
