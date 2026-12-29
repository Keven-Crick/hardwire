# Key Club • Morse beatbox

![Live Raspberry Pi Pico 2 frame, enlarged 2×](screen@2x.png)

> Teach me SOS on a Pico 2 with one key, two LEDs, a pitch-dropping buzzer and an OLED rhythm track.

Open this folder in Hardwire and select the virtual **Raspberry Pi Pico 2**. Ask the agent to use `wiring.json`, install Adafruit SSD1306 with dependencies, then build and flash `Sketch` for `rp2040:rp2040:rpipico2`. Keep the page open.

Tap three times, hold three times, then tap three times. **Yellow** follows the key. Release before 250 ms for a dot or after the pitch drops for a dash. **Green** rewards a match; a low buzz means try that beat again.

**Observed in Hardwire:** Three taps and one hold advanced hits from 0 to 4. The green LED lit, and the buzzer measured 740 Hz, 370 Hz and a 988 Hz confirmation.
