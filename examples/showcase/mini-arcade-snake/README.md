# Coil • pocket arcade

![Live Raspberry Pi Pico frame, enlarged 2×](screen@2x.png)

> Build a wraparound snake game on a Pico with four direction buttons, a crunchy score beep and a tiny OLED.

Open this folder in Hardwire and select the virtual **Raspberry Pi Pico**. Ask the agent to use `wiring.json`, install Adafruit SSD1306 with dependencies, then build and flash `Sketch` for `rp2040:rp2040:rpipico`. Keep the page open.

Press **right** and let the first fruit come to you. Turn with **up**, **down**, **left** and **right**. The edges wrap; hitting your tail ends the round. Tap again to restart.

**Observed in Hardwire:** Right took the score from 0 to 1. The virtual buzzer measured 523 Hz at launch and 880 Hz on the first bite.
