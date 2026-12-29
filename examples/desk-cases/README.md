# Six cases for the desk

Each file has two parts, side by side: an open tray and a faceplate. All sizes are in millimetres.

| File | Made for | Outside | Openings in the front | Cable slot | On the bed |
|---|---|---|---|---|---|
| `01-orbit.stl` | XIAO ESP32-S3, round display GC9A01, one 12 mm button | 76 x 54 x 24 | round, 34; round, 13 | 14 x 19 | 160 x 54 |
| `02-studio.stl` | Arduino Uno R3, OLED SSD1306, two knobs | 102 x 80 x 34 | 25 x 14; two round, 8 | 18 x 29 | 212 x 80 |
| `03-pocket.stl` | Raspberry Pi Pico 2, OLED SSD1306, one knob, buzzer | 94 x 60 x 28 | 25 x 14; round, 8; four round, 3 | 14 x 23 | 196 x 60 |
| `04-nova.stl` | ESP32-C6, a round display with 52 mm to see | 94 x 78 x 32 | round, 54 | 14 x 27 | 196 x 78 |
| `05-climate.stl` | BME280, OLED SSD1306 | 84 x 62 x 26 | 25 x 14; three slots, 3 x 22 | 14 x 21 | 176 x 62 |
| `06-play.stl` | a display with 46 x 34 to see, four 12 mm buttons | 128 x 72 x 30 | 48 x 36; four round, 13 | 14 x 25 | 264 x 72 |

**Nobody has printed one yet, and no slicer has opened them.** Measure your display, your buttons and your plug first. The openings leave 0.5 to 1.5 mm on each side of the sizes that the design assumes.

## Printing

- Leave the parts as they lie. Both are flat on the bed, and nothing hangs over, so they need no supports.
- 0.4 mm nozzle, 0.2 mm layers, four walls. Walls, floor and faceplate are 2.4 mm thick.
- If your bed is too short, split the file into its two parts in the slicer and move them. `06-play.stl` is 264 mm long.
- Screws: four M3 x 10. The holes in the corners of the tray are 2.5 mm wide and 12 mm deep, so cut a thread first. The ones in the faceplate are 3.6 mm.
- The faceplate goes on as it lies. Don't mirror it.
- There are no posts for the boards. Use stand-offs with glue, made of something that doesn't conduct.
- The slot for the cable begins 5 mm above the bed. Lift the board to it, or use a cable that bends.

## What has been checked

`source/verify_stl.py` reads the finished files: every edge has exactly two triangles, no triangle is empty, every surface looks outwards, both parts are closed and lie flat, no two openings are closer than 1.6 mm, and each layer of 0.2 mm is a closed outline. All six pass. Hardwire's own check says that they are closed, too. That proves the files, not the fit.

Run it in a copy of the folder, with the .stl files beside it. It needs Python 3.10 or later and nothing else.

## Changing them

`source/plates.py` has all sizes in one table and writes the files again. It needs `manifold3d` and `numpy`. `source/preview.py` draws the pictures and needs `Pillow`.

MIT licence, Keven Crick.
