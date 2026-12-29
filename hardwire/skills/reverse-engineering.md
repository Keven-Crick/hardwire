# Reverse engineering: firmware and undocumented hardware
When: reverse engineering, firmware, flash dumps, boot loader, partitions, settings in flash, REA, Ghidra, decompile, disassemble, functions without source, ROM, undocumented registers, radio tuner, antenna, PHY calibration

How to find out what a program does without its source: from the bytes in the flash to functions with names, and to the registers that they use.
REA (https://github.com/morluto/rea) does most of it. find("rea") says whether it is on this computer and what it can decompile with. rea:inspect_artifact {"path": "dump.bin"} here means run("rea:inspect_artifact", {"path": "dump.bin"}).
`firmware.py regs esp32-c6 app.elf` means run("script", {"name": "bare-metal/firmware.py", "args": ["regs", "esp32-c6", "app.elf"]}). This script works without REA too.

## flash: What is in the flash?
1. dump {"path": "dump.bin"} copies it. For locked chips and other programmers see find("skill:bare-metal/dump").
2. rea:inspect_artifact {"path": "dump.bin", "detail": "summary"}. For an ESP32 it says which chip it is, and which version and SDK the boot loader and every program have. boot_selection is the program that starts. `"checksum": "invalid"`: the copy is bad, or the program itself is damaged. Dump again and compare.
3. rea:open_binary {"path": "dump.bin"}, then rea:extract_artifact {"output_root": "parts"}: a file for each partition, in a new folder.
4. rea:inspect_esp_nvs {"path": "dump.bin", "partition_offset": 36864, "partition_bytes": 20480} reads the settings: name, type, value. Step 2 gives the two numbers, under next_probe.

**What does a setting do?** Dump, change it in the app of the device, dump again, and compare the two lists of step 4.

**Other files**

| You have | Do this |
|---|---|
| .uf2 of a Pico | Steps 2 and 3 work too. You get a .bin; its name is the address |
| .bin of a Cortex-M | rea:inspect_firmware_vector_table {"path": "dump.bin", "architecture": "armv7e-m", "base_address": "0x08000000", "max_entries": 48}: where the program starts, and its interrupt handlers. Entry 16 belongs to interrupt 0. RP2040: armv6-m, 0x10000000, "vector_table_offset": 256, for an Arduino sketch 12288 |
| Update file of a router or a camera | rea:inspect_firmware_regions {"path": "update.bin"} says what begins where. rea:extract_firmware {"path": "update.bin", "output_directory": "out"} takes it apart and unpacks file systems. If a program for that is missing, such as 7z or sasquatch, extraction_gaps names it. The first call needs Binwalk 3.1 and its path in REA_BINWALK_COMMAND, the second Unblob 26.6 and REA_UNBLOB_COMMAND, both on Linux. They are no use for an ESP32 |
| .hex of an Uno | In a terminal `avr-objdump -D -m avr5 dump.hex` shows the machine code. `tools.py uno` says where that program is. There is no C and there are no names for an AVR |
| No idea | rea:inspect_firmware_architecture_candidates {"path": "x.bin"} guesses the processor, and for a Cortex-M the address. Compressed data stays unknown |

## names: From bytes to functions with names
REA can't decompile the image of an ESP32 as it is. firmware.py makes an ELF file from it:
1. `firmware.py elf esp32-c6 dump.bin app.elf` takes the program that starts. For another one add the name of its partition, for the boot loader the address 0x0 (ESP32 and S2: 0x1000).
2. Now the functions are called fn_42000070 and so on. Most of them belong to the SDK, and those you can build yourself. Build any sketch for the same chip that uses the same parts, such as Wi-Fi. Then `firmware.py names app.elf ID` finds its functions in app.elf. ID is the id of the artifact.

The same works for a Pico, a Pico 2, an STM32F4 and an nRF52840: `firmware.py elf rp2040 dump.uf2 app.elf`. Such a program copies some functions to RAM when it starts. Step 1 prints from where to where, such as `copies 0x100104c0 to RAM, 0x200000c0 to 0x20001278`, and app.elf has them at their address in RAM. An Arduino sketch for a Pico begins at 0x10003000, behind a small program that takes care of updates.

**The SDK should have the same version.** Step 1 prints it. The Arduino core 3.3 has ESP-IDF 5.5, 3.2 has 5.4, 3.1 has 5.3, 3.0 has 5.1 and 2.0 has 4.4. We tried it with a web server as the unknown program and a Wi-Fi scanner as the known one, on ESP32, S3, C3 and C6. With the same version 89 to 92 % of the functions got their name, and at most 3 of about 5,000 names were wrong. With another version it was 10 %.

**Code in the boot ROM.** Programs call it all the time. If the file of the chip maker is in the folder before step 1, its code goes into app.elf too: esp32c6_rev0_rom.elf from https://github.com/espressif/esp-rom-elfs/releases.

**What has an update changed?** Make old.elf from the dump before it and new.elf from the one after it. `firmware.py names new.elf old.elf` gives equal functions the same name, and `elf.py diff old.elf new.elf` lists the others. With two versions of a small program it listed 18 of 1,600 functions, and everything that we had changed was among them.

`elf.py at app.elf 0x420000d2` says which function an address belongs to.

## code: Read a function
1. rea:open_binary {"path": "app.elf", "provider_id": "ghidra"}. For a Cortex-M REA takes no ELF file, so open the dump itself: {"path": "dump.bin", "format": "raw-binary", "architecture": "arm", "architecture_variant": "armv7e-m", "base_address": "0x08000000", "provider_id": "ghidra"}. RP2040: armv6-m, 0x10000000 and "vector_table_address": "0x10000100". RP2350: armv8-m.main and 0x10000000. There you see addresses only; `elf.py at app.elf ADDRESS` tells the names.
2. Begin with a text that the program prints. rea:search_strings {"pattern": "turn %"} gives its address, rea:xrefs {"address": "0x42030120"} the places that use it, and rea:procedure_pseudo_code {"procedure": "0x420000d2"} the function around such a place, as C. The first question takes some minutes, because Ghidra reads the whole program first.
3. From there go on with rea:procedure_callers and rea:procedure_callees {"procedure": "0x420000d2"}. rea:read_bytes {"address": "0x42030120", "length": 16} shows tables.

This came out of a dump of our own test program:
```c
iVar1 = _DAT_ram_50000000;
_DAT_ram_50000000 = _DAT_ram_50000000 + 1;
Print::printf(Serial0,"\nturn %d\n",iVar1);
HardwareSerial::flush();
if (iVar1 == 0) {
  fn_42000070(0);
}
```
The source: `int t = turn++; Serial.printf("\nturn %d\n", t); Serial.flush(); if (t == 0) update(nullptr);`. `_DAT_ram_50000000` is the variable at 0x50000000.

**Take care**
- A Cortex-M calls a function at 0x2000..., but REA doesn't find it in the dump: the start code copies it to RAM. Save that part of the dump as ram.bin, in the example of the section names 0x11b8 bytes from 0x104c0 on. Then open it as in step 1, with "base_address": "0x200000c0" and "entry_point": "0x2000011c", the address of the function.
- What the compiler has left out isn't there. A small function may be built into the one that calls it.
- `(**(code **)(_DAT_ram_4087fa04 + 0x60))(...)` calls through a table of functions. xrefs doesn't see such calls.
- Ghidra leaves out an access to a register that looks useless to it: a write that the next one to the same address replaces, a read whose value nobody uses, a write before an endless loop. An unlock sequence loses its key this way. rea:procedure_assembly {"procedure": "0x420000d2"} shows every access, and `firmware.py regs esp32-c6 app.elf NAME` lists the registers of a function.
- A line such as `gp = 0x4080cb04;` at the start of a function means nothing. Ghidra adds it.
- `&DAT_ram_3c030120` can be a text: Ghidra shows texts of less than 5 characters as an address. rea:read_bytes shows what is there.
- `name is ambiguous`: the boot ROM has a function and a jump to it. Take one of the addresses that REA lists.
- A function that ends too early or begins in the middle: compare it with rea:procedure_assembly.
- Give what you have understood a name: rea:set_address_name {"address": "0x42000070", "name": "update"}. It is kept until you close the file, so write it down in the project too.

## registers: Which registers does it use?
`firmware.py regs esp32-c6 app.elf` compares every address in the code with our register file. Three lines from a web server:
```text
TIMG0                 4 registers  enable_timer_group0_for_calibration, esp_task_wdt_impl_timer_allocate, rtc_clk_cal
I2C_ANA_MST *        36 registers  i2c_clk_sel, phy_i2c_init2, phy_i2c_master_cmd_mem_init, phy_i2c_master_mem_txcap and 4 more
0x600a7... *         31 registers  agc_reg_init_new, bb_reg_init_new, btbb_wifi_bb_cfg2, chan14_mic_cfg and 14 more
```
A star means: not in our file. I2C_ANA_MST is at least in the headers of the SDK. For 0x600a7... there is no name anywhere.

A word at the end shows single registers: a block (`TIMG0`), an address, a part of the name of a function (`ant_`), or `unknown` for all with a star:
```text
0x600a711c rw unknown *      ant_dft_cfg_rom (ROM), ant_wifirx_cfg_rom (ROM), phy_ant_init (ROM)
```
It also takes your own builds: `firmware.py regs esp32-c6 ID unknown` shows where the closed libraries of the SDK use registers that aren't documented.

**What does an unknown register do?**
1. The names of its functions say most. The one above chooses the antenna.
2. rea:procedure_pseudo_code shows which bits. `_DAT_ram_600a711c = (param_1 & 1) << 0xb | _DAT_ram_600a711c & 0xfffff7ff` writes bit 11 and leaves the others.
3. On your board: read it, call one function of the SDK, read it again. With a debug probe debug does that, otherwise print `*(volatile uint32_t *)0x600a711c`. Change one thing at a time. A block without its clock reads as 0, so for the radio switch Wi-Fi on first.

**Not in the list** doesn't mean not used. Many drivers get the address of their block from a table while they run, for example those for GPIO and I2C in ESP-IDF. Such uses can't be seen in the code of a single function.

## radio: Tuner, antenna and calibration of an ESP32
Espressif doesn't document the radio. But its functions have names, in libphy.a of the SDK and in the boot ROM. After the steps of the section names they have them in a dump too.

| Look for | What it is |
|---|---|
| chip_v7_set_chan | Sets a channel: switches the radio off, sets the frequency (set_channel_rfpll_freq, write_rfpll_sdm), adapts the rest to the channel, switches it on |
| ant_dft_cfg, ant_wifirx_cfg, phy_ant_init | Choice of the antenna |
| rom_chip_i2c_readReg, rom_chip_i2c_writeReg | Analog registers. They have no address: the CPU reaches them over a small bus inside the chip, through I2C_ANA_MST. The arguments are block, host, register, value |
| phy_init_data | Start values of the radio, 128 bytes in the program (C5: 256). Some devices have them in the partition phy_init, between two marks PHYINIT |
| cal_data, cal_mac, cal_version | What the chip has measured about itself: in the settings, namespace phy. See rea:inspect_esp_nvs in the section flash |

**Example: the divider of the C6.** Open esp32c6_rev0_rom.elf with rea:open_binary and ask for rom_rfpll_set_freq. In short, and with better names, it says:
```c
// param_1 is mhz, param_3 khz, param_4 out. param_2 is the crystal: 1 for 26 MHz, 2 for 32 MHz, else 40 MHz
n = ((khz << 20) / 1000 + mhz * 0x100000) / (3 * crystal) - 0x1000000;
out[4] = n >> 27 & 1, out[3] = n >> 19, out[2] = n >> 11, out[1] = n >> 3, out[0] = n & 7;
```
So the tuner runs at 3 * crystal * N, and N - 16 is stored with 20 bits behind the point. For 2412 MHz N is 20.1, and out is 1, 51, 51, 8, 0. write_rfpll_sdm puts out[3] to out[0] into the registers 3 to 6 of the analog block 0x63. We called this function in the ROM of a virtual C6 with 24 combinations of frequency and crystal, and the formula gave the same bytes each time.

**Antenna.** `firmware.py regs esp32-c6 app.elf ant_` lists the registers. For a board with an antenna switch you don't need them: esp_phy_set_ant_gpio() names the pins of the switch, and esp_phy_set_ant() chooses (esp_phy.h).

**Calibration.** At its first start the chip measures itself and stores 1,904 bytes, with its MAC address and the version of the format. It measures again if one of the two doesn't fit, so the data of another board has no effect. esp_phy_erase_cal_data_in_nvs() makes it measure at the next start. To see which bytes are measured, compare the cal_data of two boards.

A function called ram_... in a program replaces the one in the ROM: there it is ram_rfpll_set_freq. Names and registers differ from chip to chip; on S3 and C3 it is called rfpll_set_freq. To receive outside the Wi-Fi channels see find("skill:bare-metal/radio").
