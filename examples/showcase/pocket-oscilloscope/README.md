# Orbit 01 • pocket oscilloscope

![Live Raspberry Pi Pico 2 frame, enlarged 2×](screen@2x.png)

> Give me a round Pico 2 oscilloscope with a golden sweep marker and a knob that bends an animated synthetic wave from 100 to 900 Hz.

Open this folder in Hardwire and select the virtual **Raspberry Pi Pico 2**. Ask the agent to use `wiring.json`, install Adafruit GC9A01A with dependencies, then build and flash `Sketch` for `rp2040:rp2040:rpipico2`. Keep the page open.

Turn **rate** to squeeze more cycles onto the GC9A01. Each square spans one millisecond. The readout is the fundamental of an internally generated wave with a third harmonic, not an external measurement.

**Observed in Hardwire:** At 42% and 72% the serial readout changed from 436 to 676 Hz and the display changed with it.
