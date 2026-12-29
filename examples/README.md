# Examples

Three larger ones, each made by an agent, with what the user wrote and what came out:

| | |
|---|---|
| [**Thirsty plant**](thirsty-plant/) | Three AI models got the same vague sentence and each built a gadget that tells you when a plant needs water. Also on a real board |
| [**What I own**](what-i-own/) | A pile of orders, lists and photos becomes a list of parts, and from these an agent builds a small night sky for the desk and an egg timer for the kitchen |
| [**Pocket synth**](pocket-synth/) | A synthesizer on a Pico 2 that you can hear in the page |

[Desk station](desk-station/) is only a wiring plan, to look at in 3D: a weather station with an ESP32-S3, two displays, a sensor and a ring of LEDs.

And below, six small projects and six cases. **None of these has been built with real parts yet, and none of the cases has been printed.** If you do either, please
[tell me how it went](https://github.com/Keven-Crick/hardwire/issues).

## Six small projects

Each began as one sentence. Its program runs on a virtual board, so you can try all six without any hardware. The pictures are what the program really draws on
the virtual display.

| On its display | The sentence | Virtual board | Parts | Files |
|---|---|---|---|---|
| <img src="showcase/two-knob-plotter/screen@2x.png" width="200" alt="A knot of curved lines, drawn with two knobs"> | [**Ink**](showcase/two-knob-plotter/README.md)<br>Turn two knobs into a tiny drawing machine on an Arduino Uno with an SSD1306 and a shake-to-clear button. | Arduino Uno | OLED 128x64 (SSD1306), 2 knobs, 1 button, breadboard | [sentence](showcase/two-knob-plotter/PROMPT.txt) · [wiring, 14 wires](showcase/two-knob-plotter/wiring.json) · [program](showcase/two-knob-plotter/Sketch/Sketch.ino) |
| <img src="showcase/mini-arcade-snake/screen@2x.png" width="200" alt="A snake of dots on its way to a small fruit, score 1"> | [**Coil**](showcase/mini-arcade-snake/README.md)<br>Build a wraparound snake game on a Pico with four direction buttons, a crunchy score beep and a tiny OLED. | Raspberry Pi Pico | OLED 128x64 (SSD1306), 4 buttons, buzzer | [sentence](showcase/mini-arcade-snake/PROMPT.txt) · [wiring, 14 wires](showcase/mini-arcade-snake/wiring.json) · [program](showcase/mini-arcade-snake/Sketch/Sketch.ino) |
| <img src="showcase/morse-beatbox/screen@2x.png" width="200" alt="Three dots, three dashes, three dots. The fourth is framed: HOLD, HITS 3"> | [**Key Club**](showcase/morse-beatbox/README.md)<br>Teach me SOS on a Pico 2 with one key, two LEDs, a pitch-dropping buzzer and an OLED rhythm track. | Raspberry Pi Pico 2 | OLED 128x64 (SSD1306), 1 button, buzzer, 2 LEDs with resistors | [sentence](showcase/morse-beatbox/PROMPT.txt) · [wiring, 14 wires](showcase/morse-beatbox/wiring.json) · [program](showcase/morse-beatbox/Sketch/Sketch.ino) |
| <img src="showcase/pocket-oscilloscope/screen@2x.png" width="160" alt="A round screen with a green wave on a grid, 436 Hz"> | [**Orbit 01**](showcase/pocket-oscilloscope/README.md)<br>Give me a round Pico 2 oscilloscope with a golden sweep marker and a knob that bends an animated synthetic wave from 100 to 900 Hz. | Raspberry Pi Pico 2 | round display 240x240 (GC9A01), 1 knob, breadboard | [sentence](showcase/pocket-oscilloscope/PROMPT.txt) · [wiring, 13 wires](showcase/pocket-oscilloscope/wiring.json) · [program](showcase/pocket-oscilloscope/Sketch/Sketch.ino) |
| <img src="showcase/pomodoro-desk-buddy/screen@2x.png" width="200" alt="A face with two large eyes above 24:59"> | [**Focus**](showcase/pomodoro-desk-buddy/README.md)<br>Make an OLED face on a XIAO ESP32-S3 that wakes at a button press, blinks through a Pomodoro and chimes for a break. | Seeed XIAO ESP32-S3 | OLED 128x64 (SSD1306), 1 button, buzzer, breadboard | [sentence](showcase/pomodoro-desk-buddy/PROMPT.txt) · [wiring, 9 wires](showcase/pomodoro-desk-buddy/wiring.json) · [program](showcase/pomodoro-desk-buddy/Sketch/Sketch.ino) |
| <img src="showcase/smart-terrarium/screen@2x.png" width="200" alt="29.0 degrees, 72 percent, a sprout, VENT ON"> | [**Canopy**](showcase/smart-terrarium/README.md)<br>Build an ESP32-C6 terrarium with a BME280, OLED sprout, relay and LED that vents hot or humid air without chattering, and show it live on a virtual XIAO ESP32-S3. | Seeed XIAO ESP32-S3 | OLED 128x64 (SSD1306), climate sensor (BME280), relay, LED with a resistor, breadboard | [sentence](showcase/smart-terrarium/PROMPT.txt) · [wiring, 18 wires](showcase/smart-terrarium/wiring.json) · [wiring for the C6](showcase/smart-terrarium/c6/wiring.json) · [program](showcase/smart-terrarium/Sketch/Sketch.ino) |

**To run one:** start an agent in its folder, with the virtual board from the table, and let it flash the program in `Sketch`. **To get your own version:** give your agent the sentence in an empty folder. It will come up with something else.

## Six cases

Six cases for the desk, each an open tray and a faceplate that screws on. They are designs of their own, not drawn around these six projects. So compare the openings before you print. Hardwire can also draw a case around your own circuit, in the tab *3D Wiring*.

| | File | Made for | Outside, in mm | Openings in the front | Closest project, and what is missing for it |
|---|---|---|---|---|---|
| <img src="desk-cases/01-orbit.png" width="200" alt="Tray and faceplate from above, one large and one small round hole"> | [01-orbit.stl](desk-cases/01-orbit.stl) | XIAO ESP32-S3, round display GC9A01 | 76 x 54 x 24 | round, 34; button, 13 | Orbit 01, which has a Pico 2 and a knob |
| <img src="desk-cases/02-studio.png" width="200" alt="Tray and faceplate from above, one rectangular and two round holes"> | [02-studio.stl](desk-cases/02-studio.stl) | Arduino Uno R3, OLED SSD1306 | 102 x 80 x 34 | 25 x 14; two knobs, 8 | Ink. No hole for its clear button |
| <img src="desk-cases/03-pocket.png" width="200" alt="Tray and faceplate from above, a rectangle, a round hole and four small ones"> | [03-pocket.stl](desk-cases/03-pocket.stl) | Pico 2, OLED SSD1306, buzzer | 94 x 60 x 28 | 25 x 14; one knob, 8; four for the sound, 3 | Key Club. No holes for its two LEDs, and the one for the knob is too small for a 12 mm button |
| <img src="desk-cases/04-nova.png" width="200" alt="Tray and faceplate from above, one large round hole"> | [04-nova.stl](desk-cases/04-nova.stl) | ESP32-C6, a large round display | 94 x 78 x 32 | round, 54 | none of the six |
| <img src="desk-cases/05-climate.png" width="200" alt="Tray and faceplate from above, a rectangle and three slots"> | [05-climate.stl](desk-cases/05-climate.stl) | BME280, OLED SSD1306 | 84 x 62 x 26 | 25 x 14; three slots for air, 3 x 22 | Canopy. No holes for its LED and the cable of the relay |
| <img src="desk-cases/06-play.png" width="200" alt="Tray and faceplate from above, a large rectangle and four round holes"> | [06-play.stl](desk-cases/06-play.stl) | a display and four buttons | 128 x 72 x 30 | 48 x 36; four buttons, 13 | Coil. Its OLED is smaller than the window |

How to print and screw them together is in [desk-cases](desk-cases/README.md).

## What has been checked

- **The programs** build without a warning and were run on the virtual boards: knobs turned, buttons pressed, displays, tones and serial output compared with what the pages say. All six did what they should. The terrarium for the C6 was only built. An earlier version of it ran there, with serial output only.
- **The wiring plans** pass Hardwire's own check without a remark.
- **The cases** are closed surfaces, two bodies each, flat on the bed and without overhangs, by the check in `desk-cases/source` and by the one in Hardwire. No slicer has opened them yet.
