# Ink • two-knob plotter

![Live Arduino Uno frame, enlarged 2×](screen@2x.png)

> Turn two knobs into a tiny drawing machine on an Arduino Uno with an SSD1306 and a shake-to-clear button.

Open this folder in Hardwire and select the virtual **Arduino Uno**. Ask the agent to use `wiring.json`, install Adafruit SSD1306 with dependencies, then build and flash `Sketch` for `arduino:avr:uno`. Keep the page open.

Turn **x** and **y** to steer the hollow cursor. Hold **clear** to erase and reposition, then release to draw.

**Observed in Hardwire:** From center (64,26), the virtual knobs traced a knot and clear removed it. For this shot the inputs swept 4 horizontal and 5 vertical cycles together, not a picture stored in firmware.
