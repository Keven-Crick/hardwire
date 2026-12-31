# Changelog

Release history for Hardwire. For earlier releases (`v1.1.26` and older), see [GitHub Releases](https://github.com/Keven-Crick/hardwire/releases).

## [v1.1.28](https://github.com/Keven-Crick/hardwire/releases/tag/v1.1.28) (2026-12-31): Heltec WiFi LoRa 32 V4 board card, XIAO ESP32-C5 USB warning, and in-repo changelog

### What's better for you
- **New board: Heltec WiFi LoRa 32 V4.** Your agent now knows its pins, build settings, how to switch its radio amplifier cleanly across V4.2 and V4.3, and how to keep Heltec's factory program from sending on 868 MHz when you plug it in. (Verified by compiling real firmware for the board, not yet tested on physical hardware.)
- **Safer Seeed XIAO ESP32-C5 sketches when porting from XIAO C6:** The XIAO ESP32-C5 board card now warns your agent not to copy XIAO C6's `GPIO14` antenna-switch code, since `GPIO14` belongs to the C5's USB port.
- **In-repo release notes:** Added `CHANGELOG.md` at the root of the repository so plain-English release notes live right beside the code.

**How to update:** Run `hardwire update` in your terminal, press the in-app **Update** button, or run `git pull` if you run from a source checkout.

**Desktop AppImages:** Both Ubuntu 22.04 AppImages (`amd64` and `aarch64`), their `.zsync` files, and `SHA256SUMS` are unchanged from `v1.1.13` because the AppImage is a thin desktop tray launcher that installs the latest tagged Hardwire release via `uv` and updates to `v1.1.28` when you click **Update** (or run `hardwire update`).

<details>
<summary>Technical details for developers</summary>

#### Changes since `v1.1.27`
- **Heltec WiFi LoRa 32 V4 board manifest (`0c46b92`, `aedb83f`, `hardwire/boards/esp32-s3.json`):**
  - Added `heltec-lora32-v4` (`ESP32-S3R2`, 16 MB flash, 2 MB PSRAM, native `303a:1001` USB, `"sim": null`, `128x64` SSD1315/SSD1306 I2C OLED) for V4.2 and V4.3 (`863` to `928 MHz` model), including Arduino (`PSRAM=enabled`, `CDCOnBoot=cdc`) and PlatformIO (`-DARDUINO_USB_CDC_ON_BOOT=1`) settings, `GPIO36` active-low OLED power clarification, `V4 R8` (`ESP32-S3R8`) distinction, and 868 MHz factory auto-TX warning (hold `PRG` while plugging in).
  - Documented SX1262 `DIO2` TX/RX RF-path switching separately from FEM mode pins (`GPIO5` on V4.3 KCT8103L for TX PA / RX LNA vs bypass; `GPIO46` on V4.2 GC1109 for TX full PA vs bypass), `GPIO7`+`GPIO2` power and V4.2/V4.3 detection, and verified RadioLib 8.0.0 setup lines.
- **Seeed XIAO ESP32-C5 `GPIO14` USB trap (`0c46b92`, `hardwire/boards/esp32-c5.json`):**
  - Added a warning on `xiao-esp32-c5` not to drive `GPIO14` from XIAO ESP32-C6 antenna-switch examples because `GPIO14` is part of the C5 USB port.
- **In-repo changelog (`d416d6f`, `CHANGELOG.md`):**
  - Added `CHANGELOG.md` starting from `v1.1.27` and updated it with this `v1.1.28` entry in the release commit.

#### Tested scope
- Verified on Linux `x86_64` with schema validation (138 boards loaded), board and update unit tests (`test_boards`, `test_wrong_images`, `test_waveshare_amoled`, `test_esp32_c3_supermini`, `test_the_two_tools`, `test_an_elf_file`, `test_from_source_to_board`, `test_a_new_version`), KiCad Python and Node.js suites (`tests/test_kicad.py` and `tests/test_kicad.mjs`: 24 cases / 311 components + 45 fail-closed controls PASS), and real firmware builds for `heltec-lora32-v4` with Arduino-ESP32 `3.3.11`, RadioLib `8.0.0`, and PlatformIO `9.0.0`. Full 4 Python + 5 Node.js runtime suites also passed on the unchanged `v1.1.27` Python/JS runtime baseline, with byte-identical MCP `tools/list` (`2357` compact chars, zero new dependencies, zero `hardwire/chat.py` changes).
- Compile-only verification for `heltec-lora32-v4`: not yet tested on physical Heltec WiFi LoRa 32 V4 hardware.

</details>

## [v1.1.27](https://github.com/Keven-Crick/hardwire/releases/tag/v1.1.27) (2026-12-31): Stock ESPHome SEN66 and SEN0466 fixes, fault switches, and named slider labels

Big thanks to `@MartyEarthy` for sharing real ESPHome `2026.12.2` frame captures and testing the SEN66 recovery check!

### What's better for you
- **Stock ESPHome `SEN0466` carbon monoxide sensor works out of the box in Virtual Screen:** The example virtual sensor now handles ESPHome's combined gas and temperature read (`0x88`), alarm setup acknowledgment (`0x89`), and exact checksum math so stock ESPHome configs run without edits. (Reminder: a DIY CO monitor never replaces a certified carbon monoxide alarm.)
- **Stock ESPHome `SEN66` air-quality recovery check works cleanly:** The example virtual SEN66 now answers ESPHome's idle-only VOC tuning probe (`0x60D0`) when stopped and stays quiet while measuring, matching real sensor behavior.
- **One-click sensor fault switches for testing firmware recovery:** Both the SEN66 and SEN0466 virtual examples now include a **Fault** slider so you can inject bad checksums, bad CRC-8, not-ready states, diagnostic status flags, unavailable readings, or all-`0xFF` bus glitches and verify your firmware recovers cleanly.
- **Readable names on discrete Virtual Screen sliders:** Custom virtual sensors can now attach short labels (like `OK`, `Not ready`, or `Bad CRC`) to stepped sliders, showing clear names in the Virtual Screen and letting AI agents set them by name or number.

**How to update:** Run `hardwire update` in your terminal, press the in-app **Update** button, or run `git pull` if you run from a source checkout.

<details>
<summary>Technical details for developers</summary>

#### Changes since `v1.1.26`
- **Stock ESPHome `2026.12.2` protocol fixes (`7aa2cea2`, `hardwire/skills/sensor-driver.md`, `tests/sim.test.mjs`):**
  - Updated the `DFRobot SEN0466` custom I2C example to support `0x88` combined CO + thermistor ADC frames, `0x89` alarm setup ack, and exact DFRobot `FucCheckSum()` / ESPHome `frame_checksum()` summation over bytes `1..6` (excluding byte 7).
  - Updated the `Sensirion SEN66` custom I2C example to support the idle-only `0x60D0` VOC Algorithm Tuning Parameters probe (returns 6 CRC-8-protected words while idle, empty while measuring, and clears queued replies on tuning writes with payload bytes).
  - Added direct ES-module execution tests in `tests/sim.test.mjs` loading the shipped `sensor-driver.md` examples and verifying exact frames, non-zero byte-7 checksum exclusion, and idle/measuring/reset state transitions.
- **Named discrete slider labels and fault-injection switches (`f80c8e61`, `hardwire/static/js/sim/i2c-chip.js`, `hardwire/static/js/bench-view.js`, `hardwire/static/js/virtual.js`, `hardwire/skills/sensor-driver.md`, `tests/sim.test.mjs`):**
  - Added optional sanitized `labels` arrays (up to 16 entries, 32 chars each) in `cleanInputs()`, displayed in `bench-view.js` slider readouts and accepted case-insensitively by `VirtualBoard` `simulate` input calls (alongside numeric values, with empty-string rejection).
  - Added `Fault` controls to the `SEN66` example (`0..4`: `OK`, `Not ready`, `Status` `0x00200AD0`, `Unavailable` sentinels, `Bad CRC`) and `SEN0466` example (`0..3`: `OK`, `Bad checksum`, `Unavailable`, `All 0xFF`) with full fault and recovery tests in `tests/sim.test.mjs`.

#### Desktop AppImages
Both Ubuntu 22.04 AppImages (`amd64` and `aarch64`), their `.zsync` files, and `SHA256SUMS` are unchanged from `v1.1.13` and re-attached on the `v1.1.27` GitHub Release for convenience.

#### Tested scope
- Verified on Linux `x86_64` across all 4 Python test suites (`tests/test_core.py` 46 OK, `tests/test_inventory_concurrency.py` 10 OK, `tests/test_kicad.py` 24 cases + 45 fail-closed controls PASS, `tests/test_wiring.py` 32 OK) and all 5 Node.js test suites (`tests/sim.test.mjs`, `tests/test_analog_mna.mjs`, `tests/test_logic.mjs` 72 negative controls, `tests/logic-worker.mjs`, `tests/test_kicad.mjs`), with byte-identical MCP `tools/list` (`2357` compact chars, zero new dependencies, zero `hardwire/chat.py` changes).
- Virtual/simulated verification only: protocol frames were checked against ESPHome `2026.12.2` captures from `@MartyEarthy` and automated test suites, not physical `SEN66` or `SEN0466` hardware on the bench.

</details>
