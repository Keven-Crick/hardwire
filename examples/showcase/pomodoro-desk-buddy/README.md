# Focus • a blinking desk buddy

![Live Seeed XIAO ESP32-S3 frame, enlarged 2×](screen@2x.png)

> Make an OLED face on a XIAO ESP32-S3 that wakes at a button press, blinks through a Pomodoro and chimes for a break.

Open this folder in Hardwire and select the virtual **Seeed XIAO ESP32-S3**. Ask the agent to use `wiring.json`, install Adafruit SSD1306 with dependencies, then build and flash `Sketch` for `esp32:esp32:XIAO_ESP32S3:PSRAM=opi`. Keep the page open.

Press **start** to open the eyes and press again to pause. The timer alternates 25 minutes of focus and 5 minutes of rest in board time.

**Observed in Hardwire:** Start woke the face, the buzzer measured 879 Hz and the timer moved from 25:00 to 24:59. The full 25-minute transition was not timed.
