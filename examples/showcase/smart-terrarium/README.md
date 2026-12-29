# Canopy • smart terrarium

![Live Seeed XIAO ESP32-S3 frame, enlarged 2×](screen@2x.png)

> Build an ESP32-C6 terrarium with a BME280, OLED sprout, relay and LED that vents hot or humid air without chattering, and show it live on a virtual XIAO ESP32-S3.

Open this folder in Hardwire and select the virtual **Seeed XIAO ESP32-S3**. Ask the agent to use `wiring.json`, install Adafruit SSD1306 and Adafruit BME280 Library with dependencies, then build and flash `Sketch` for `esp32:esp32:XIAO_ESP32S3:PSRAM=opi`. Keep the page open.

Raise **air** to 28 °C or 75% RH to turn the vent on. It stays on until both readings fall to 25 °C or less and 65% RH or less. No load is attached. Simulation only.

**C6 variant:** Use the same `Sketch` with `c6/wiring.json` instead of the top-level plan and target `esp32:esp32:esp32c6`. Hardwire uses QEMU for C6, which has serial but no virtual pins, I²C or display. The screenshot and interactive demo use S3.

**Observed in Hardwire:** C6 serial: `NO SENSOR VENT OFF`. S3 relay and LED: 22.5 °C/45% off → 29/72 on → 26/68 still on → 24/60 off → 24/80 on.
