"""Start with a small program that needs no SDK, or with a ready-made helper, and build it.

    project.py                               what there is to start from
    project.py new NAME FOLDER               put it into a folder of your project
    project.py build CHIP FOLDER [FLAG...]   compile and link all .c and .S files of the folder, with its link.ld

build writes firmware.elf, firmware.map and the image for the flash into the folder. It prints the commands it uses, so that you can take
them into a Makefile. A FLAG goes to the compiler, for example -O2, -DSPEED=9600 or -lm.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
import pathlib
import re
import shlex
import struct
import subprocess
import sys
import tempfile

from elf import Elf, size
from tools import compiler, locate, need, usage

START = pathlib.Path(__file__).with_name("start")
SUPER_WDT = """    REG(%s) = %s;                  // the super watchdog can't be switched off, but it can feed itself
    REG(%s) |= 1u << %d;
"""


def arm(cpu, irqs, flash, flash_size, ram, ram_size):
    return {"parts": ["arm"], "flags": "-mthumb -mcpu=cortex-" + cpu, "flash": int(flash, 16), "fill": {"IRQS": irqs, "FLASH": flash, "FLASH_SIZE": flash_size, "RAM": ram, "RAM_SIZE": ram_size}}


def esp(flags, code, code_size, data, data_size, rtc_wdt, main_wdt, super_wdt, gpio, io_mux, function, plain, rom):
    names = ("ets_printf", "ets_delay_us", "uart_tx_wait_idle", "intr_matrix_set", "ets_isr_attach", "ets_isr_unmask")
    return {"parts": ["esp"], "flags": flags, "image": "bin", "fill": {
        "CODE": code, "CODE_SIZE": code_size, "DATA": data, "DATA_SIZE": data_size, "RTC_WDT": rtc_wdt[0], "RTC_WDT_KEY": rtc_wdt[1], "MAIN_WDT": main_wdt[0], "MAIN_WDT_KEY": main_wdt[1],
        "SUPER_WDT": SUPER_WDT % super_wdt if super_wdt else "", "GPIO": gpio, "IO_MUX_GPIO2": io_mux, "GPIO_FUNCTION": function, "PLAIN": plain,
        "OUT_SEL_GPIO2": "0x%08x" % (int(gpio, 16) + (0x538 if gpio == "0x3ff44000" else 0x55C)), "ROM": "".join("%s = 0x%08x;\n" % row for row in zip(names, rom))}}


# The memory of the ESP32 chips is what their own boot loader and programs use, see the linker scripts in ESP-IDF.
CHIPS = {
    "atmega328p": {"about": "Arduino Uno and Nano", "parts": [], "flags": "-mmcu=atmega328p", "image": "hex"},
    "rp2040": {"about": "Raspberry Pi Pico", **arm("m0plus", "32", "0x10000000", "2M", "0x20000000", "256K"), "image": "uf2", "family": 0xE48BFF56},
    "rp2350": {"about": "Raspberry Pi Pico 2, Arm cores", **arm("m33 -mfloat-abi=softfp -mfpu=fpv5-sp-d16", "52", "0x10000000", "4M", "0x20000000", "512K"), "image": "uf2", "family": 0xE48BFF59},
    "stm32f4": {"about": "STM32F401 to F446", **arm("m4 -mfloat-abi=hard -mfpu=fpv4-sp-d16", "97", "0x08000000", "256K", "0x20000000", "64K"), "image": "bin"},
    "nrf52840": {"about": "nRF52840 without a boot loader. With one, change FLASH in link.ld", **arm("m4 -mfloat-abi=hard -mfpu=fpv4-sp-d16", "48", "0x00000000", "1M", "0x20000000", "256K"), "image": "bin"},
    "esp32": {"about": "ESP32", "at": "0x1000", **esp("-mlongcalls", "0x40080400", "63K", "0x3ffb0000", "176K", ("0x3ff4808c", "0x3ff480a4"), ("0x3ff5f048", "0x3ff5f064"), None,
              "0x3ff44000", "0x3ff49040", "2", "256", (0x40007D54, 0x40008534, 0x40009278, 0x4000681C, 0x400067EC, 0x40006808))},
    "esp32-s3": {"about": "ESP32-S3", "at": "0x0", **esp("-mlongcalls", "0x40378000", "128K", "0x3fca8000", "184K", ("0x60008098", "0x600080b0"), ("0x6001f048", "0x6001f064"), ("0x600080b8", "0x8F1D312A", "0x600080b4", 31),
                 "0x60004000", "0x6000900c", "1", "256", (0x400005D0, 0x40000600, 0x4000069C, 0x40001B54, 0x40001B78, 0x40001B90))},
    "esp32-c3": {"about": "ESP32-C3", "at": "0x0", **esp("-march=rv32imc_zicsr_zifencei", "0x40380000", "128K", "0x3fca0000", "160K", ("0x60008090", "0x600080a8"), ("0x6001f048", "0x6001f064"), ("0x600080b0", "0x8F1D312A", "0x600080ac", 31),
                 "0x60004000", "0x6000900c", "1", "128", (0x40000040, 0x40000050, 0x40000084, 0x400005F4, 0x40000604, 0x4000060C))},
    "esp32-c6": {"about": "ESP32-C6", "at": "0x0", **esp("-march=rv32imac_zicsr_zifencei", "0x40800000", "128K", "0x40820000", "256K", ("0x600b1c00", "0x600b1c18"), ("0x60008048", "0x60008064"), ("0x600b1c20", "0x50D83AA1", "0x600b1c1c", 18),
                 "0x60091000", "0x6009000c", "1", "128", (0x40000028, 0x40000040, 0x40000078, 0x40000730, 0x4000073C, 0x40000744))},
}
HELPERS = {
    "hardfault": "hardfault.c for any Cortex-M: says where a hard fault happened, and why",
    "sniffer": "an Arduino sketch for a Pico or any ESP32: records what happens on up to 8 pins. bus.py reads the recording",
}


def new(name, folder):
    if name in CHIPS:
        fill = CHIPS[name].get("fill", {})
        files = {p.name: p for part in (*CHIPS[name]["parts"], name) for p in sorted(START.glob(part + "/*"))}
    elif name in HELPERS:
        fill, files = {}, {p.name if p.suffix != ".ino" else folder.resolve().name + ".ino": p for p in sorted(START.glob(name + "/*"))}       # a sketch has the name of its folder
    else:
        usage(__doc__, "There is no %r. There are: %s" % (name, ", ".join([*CHIPS, *HELPERS])))
    there = [f for f in files if (folder / f).exists()]
    if there:
        sys.exit("Nothing was written, because %s has %s already." % (folder, ", ".join(there)))
    folder.mkdir(parents=True, exist_ok=True)
    for f, source in files.items():
        text = re.sub(r"@([A-Z][A-Z0-9_]+)@", lambda m: fill[m[1]], source.read_text(encoding="utf-8"))
        (folder / f).write_text(text, encoding="utf-8")
        print("wrote %s" % (folder / f))
    if name in CHIPS:
        print("Build it with: project.py build %s %s" % (name, folder))


def run(argv, folder):
    print("$ " + shlex.join(str(a) for a in argv))
    p = subprocess.run(argv, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    if p.stdout.strip():
        print(p.stdout.strip())
    if p.returncode:
        sys.exit("%s stopped with an error, see above." % pathlib.Path(argv[0]).name)


def build(chip, folder, flags):
    if chip not in CHIPS:
        usage(__doc__, "There is no chip %r. There are: %s" % (chip, ", ".join(CHIPS)))
    sources = sorted(p.name for p in folder.glob("*") if p.suffix in (".c", ".S"))
    if not sources:
        sys.exit("There is no .c or .S file in %s. Start with: project.py new %s %s" % (folder, chip, folder))
    c, objcopy = CHIPS[chip], need(chip, "objcopy")
    gcc, libraries = compiler(chip, c["flags"].split())
    flags = [*c["flags"].split(), "-Os", "-g", "-Wall", "-Wextra", "-ffunction-sections", "-fdata-sections", *flags]
    own = ["-T", "link.ld", *(["-nostartfiles", "--specs=nosys.specs"] if libraries else ["-nostdlib", "-fno-tree-loop-distribute-patterns"])] if (folder / "link.ld").exists() else []
    if not libraries:
        print("This compiler has no libraries for the %s: memcpy, printf and 64-bit division are missing. One that has them: https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads" % chip)
    with tempfile.TemporaryDirectory(prefix="hardwire-") as tmp:
        raw = pathlib.Path(tmp, "raw.bin")
        if "boot2.S" in sources:                    # once without the sum, to work it out
            run([gcc, "-c", "-DBOOT2_SUM=0", "boot2.S", "-o", raw.with_suffix(".o")], folder)
            run([objcopy, "-O", "binary", "-j", ".boot2", raw.with_suffix(".o"), raw], folder)
            flags.append("-DBOOT2_SUM=0x%08x" % boot2_sum(raw.read_bytes()[:252]))
        run([gcc, *flags, *own, "-Wl,--gc-sections", "-Wl,-Map=firmware.map", "-o", "firmware.elf", *sources], folder)
        image = "firmware." + c["image"]
        if c["parts"] == ["esp"]:
            esptool = locate("esptool", "esptool.py") or sys.exit("The image for an ESP32 needs esptool: python3 -m pip install esptool")
            run([esptool, "--chip", chip.replace("-", ""), "elf2image", "-fm", "dio", "-o", image, "firmware.elf"], folder)
        elif c["image"] == "uf2":
            run([objcopy, "-O", "binary", "firmware.elf", raw], folder)
            (folder / image).write_bytes(uf2(raw.read_bytes(), c["flash"], c["family"]))
        elif c["image"] == "hex":
            run([objcopy, "-O", "ihex", "-R", ".eeprom", "firmware.elf", image], folder)
        else:
            run([objcopy, "-O", "binary", "firmware.elf", image], folder)
    size(Elf(folder / "firmware.elf"))
    at = c.get("at") or "0x%08x" % c["flash"] if c["image"] == "bin" else None
    print('Flash it with: flash {"path": "%s"%s}' % ((folder / image).as_posix(), ', "offset": "%s"' % at if at else ""))


def boot2_sum(data):
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte << 24
        for _ in range(8):
            crc = (crc << 1 ^ 0x04C11DB7 if crc >> 31 else crc << 1) & 0xFFFFFFFF
    return crc


def uf2(data, base, family):
    """The format for the USB drive of a Raspberry Pi chip: blocks of 512 bytes, each with 256 bytes and the address where they belong."""
    block = lambda flags, address, i, count, family, body: struct.pack("<8I", 0x0A324655, 0x9E5D5157, flags, address, 256, i, count, family) + body.ljust(476, b"\0") + struct.pack("<I", 0x0AB16F30)
    parts = [data[at:at + 256] for at in range(0, len(data), 256)]
    first = block(0xA000, 0x10FFFF00, 0, 2, 0xE48BFF57, b"\xef" * 256 + struct.pack("<I", 0x9957E304)) if family == 0xE48BFF59 else b""       # against a bug in the first RP2350 (E10)
    return first + b"".join(block(0x2000, base + 256 * i, i, len(parts), family, part) for i, part in enumerate(parts))


def main(args):
    if not args:
        print(__doc__.split("\n\nCopyright")[0] + "\n\nPrograms without an SDK. Each blinks a pin and prints:")
        print("\n".join("    %-12s %s" % (n, c["about"]) for n, c in CHIPS.items()) + "\nHelpers:")
        print("\n".join("    %-12s %s" % h for h in HELPERS.items()))
    elif args[0] == "new" and len(args) == 3:
        new(args[1], pathlib.Path(args[2]))
    elif args[0] == "build" and len(args) >= 3:
        build(args[1], pathlib.Path(args[2]), args[3:])
    else:
        usage(__doc__, "Give new NAME FOLDER or build CHIP FOLDER.")


if __name__ == "__main__":
    main(sys.argv[1:])
