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

- **Heltec WiFi LoRa 32 V4 (`heltec-lora32-v4`):** Covers the `863` to `928 MHz` `ESP32-S3R2` model (V4.2 and V4.3; 16 MB flash, 2 MB PSRAM, native `303a:1001` USB, `128x64` SSD1315/SSD1306 I2C OLED, no virtual simulator). Includes Arduino (`PSRAM=enabled`, `CDCOnBoot=cdc`) and PlatformIO (`-DARDUINO_USB_CDC_ON_BOOT=1`) settings, `GPIO36` active-low OLED power control, `V4 R8` (`ESP32-S3R8`) distinction, 868 MHz factory auto-TX warning (hold `PRG` while plugging in), SX1262 `DIO2` TX/RX switching separated from FEM mode pins (`GPIO5` on V4.3 KCT8103L for TX PA and RX LNA vs bypass; `GPIO46` on V4.2 GC1109 for TX full PA vs bypass), `GPIO7`+`GPIO2` power and V4.2/V4.3 detection, and RadioLib 8.0.0 setup lines.
- **Seeed XIAO ESP32-C5 (`xiao-esp32-c5`):** Added a warning not to drive `GPIO14` from XIAO ESP32-C6 antenna-switch examples because `GPIO14` is part of the C5 USB port.
- **Verification scope:** Compile-only verification with Arduino-ESP32 `3.3.11`, RadioLib `8.0.0`, and PlatformIO `9.0.0` (not yet tested on physical Heltec WiFi LoRa 32 V4 hardware).

</details>

## [v1.1.27](https://github.com/Keven-Crick/hardwire/releases/tag/v1.1.27) (2026-12-31): Stock ESPHome SEN66 and SEN0466 fixes, fault switches, and named slider labels

Big thanks to `@MartyEarthy` for sharing real ESPHome `2026.12.2` frame captures and testing the SEN66 recovery check!

### What's better for you
- **Stock ESPHome `SEN0466` carbon monoxide sensor works out of the box in Virtual Screen:** The example virtual sensor now handles ESPHome's combined gas and temperature read (`0x88`), alarm setup acknowledgment (`0x89`), and exact checksum math so stock ESPHome configs run without edits. (Reminder: a DIY CO monitor never replaces a certified carbon monoxide alarm.)
- **Stock ESPHome `SEN66` air-quality recovery check works cleanly:** The example virtual SEN66 now answers ESPHome's idle-only VOC tuning probe (`0x60D0`) when stopped and stays quiet while measuring, matching real sensor behavior.
- **One-click sensor fault switches for testing firmware recovery:** Both the SEN66 and SEN0466 virtual examples now include a **Fault** slider so you can inject bad checksums, bad CRC-8, not-ready states, diagnostic status flags, unavailable readings, or all-`0xFF` bus glitches and verify your firmware recovers cleanly.
- **Readable names on discrete Virtual Screen sliders:** Custom virtual sensors can now attach short labels (like `OK`, `Not ready`, or `Bad CRC`) to stepped sliders, showing clear names in the Virtual Screen and letting AI agents set them by name or number.

**How to update:** Run `hardwire update` in your terminal, press the in-app **Update** button, or run `git pull` if you run from a source checkout.

**Desktop AppImages:** Both Ubuntu 22.04 AppImages (`amd64` and `aarch64`), their `.zsync` files, and `SHA256SUMS` are unchanged from `v1.1.13` because the AppImage is a thin desktop tray launcher that installs the latest tagged Hardwire release via `uv` and updates when you click **Update** (or run `hardwire update`).

<details>
<summary>Technical details for developers</summary>

- **DFRobot `SEN0466` virtual sensor example:** Supports `0x88` combined CO + thermistor ADC frames, `0x89` alarm setup ack, and exact DFRobot `FucCheckSum()` / ESPHome `frame_checksum()` summation over bytes `1..6` (excluding byte 7), plus a `Fault` control (`0..3`: `OK`, `Bad checksum`, `Unavailable`, `All 0xFF`).
- **Sensirion `SEN66` virtual sensor example:** Supports the idle-only `0x60D0` VOC Algorithm Tuning Parameters probe (returns 6 CRC-8-protected words while idle, stays quiet while measuring, and clears queued replies on tuning writes with payload bytes), plus a `Fault` control (`0..4`: `OK`, `Not ready`, `Status` `0x00200AD0`, `Unavailable` sentinels, `Bad CRC`).
- **Named discrete slider labels:** Custom I2C sensor `inputs` descriptors accept an optional `labels` array (up to 16 labels, 32 characters each), rendered directly in Virtual Screen slider readouts and accepted case-insensitively by `simulate` input calls alongside numeric values.
- **Verification scope:** Virtual/simulated verification only, checked against ESPHome `2026.12.2` frame captures from `@MartyEarthy` (not physical `SEN66` or `SEN0466` hardware).

</details>
