# Six things to try without a board

Start an agent in one of these folders, choose its virtual board and let it flash the program in `Sketch`, with the parts wired as in `wiring.json`. Keep the page open. For a version of your own, give your agent the sentence in `PROMPT.txt`, in an empty folder.

Their pictures and sentences are in the [list of all examples](../README.md).

The terrarium also builds for the ESP32-C6. That one has no display in Hardwire, only its serial output. Its page has more about it.

## What ran

All seven programs build without a warning, with Arduino CLI and these versions: arduino:avr 1.8.8, rp2040:rp2040 6.5.0 and esp32:esp32 3.3.11 or 3.3.12, with Adafruit GFX 2.0.1, BusIO 1.17.4, SSD1306 2.5.18, GC9A01A 1.2.0, BME280 2.3.0 and Unified Sensor 1.2.0.

The six in the table then ran on the virtual boards of Hardwire. Their knobs were turned and their buttons pressed through the wiring plans, and the pages say what was seen. The pictures are the pixels of the virtual displays, twice as large. The tones were measured by the virtual buzzer. The oscilloscope draws a wave that it makes up itself: it measures nothing.

**Nobody has built any of this with real parts yet.** Don't connect a load to the relay of the terrarium before you have checked it yourself.

The programs are under the MIT licence, like Hardwire. The cores and libraries aren't in these folders and have licences of their own.
