# Changelog

Release history for Hardwire. For earlier releases (`v1.1.26` and older), see [GitHub Releases](https://github.com/Keven-Crick/hardwire/releases).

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
