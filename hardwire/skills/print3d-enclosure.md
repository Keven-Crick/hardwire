# 3D-printed enclosure: a case for a board and its parts
When: enclosures, cases, housings, boxes, lids, 3D printing, 3D models, STL, 3MF, GLB, screws, heat-set inserts, strain relief, mounts, brackets, stands, knobs

**Sizes:** run("wiring", {"about": ["pico", "ssd1306"]}) gives them in mm, from the far left corner as seen from above: mm is width and depth, usb_at the middle of each USB socket and the side it points to, holes the screw holes with their diameter. Ask the user to measure what isn't there, such as a battery.

**The quick way:** Hardwire builds a case around the parts of the wiring plan by itself: a base and a lid with screws, and openings for sockets, displays, buttons, sound, light and the cable of a soil sensor, which stays outside. The user sees it in the 3D view, at Enclosure below the picture, and saves it there with Export .3mf or Export .stl, or opens it in a slicer; you can't do that for them. run("wiring", {"enclosure": {"space": [30, 40, 6]}}) changes it, here to keep a place free for a battery, and run("wiring", {"about": []}) lists what else can be changed. So first make sure that the plan has every part. Design a shape of your own only if the user wants one that this can't make.

**A shape of its own:** find("sculta") says whether that program is here. It makes parts from a short text and shows them. Without it, use a CAD program that the user has, or write the .stl with a script. Then show it around the parts, so that the user and you see whether they fit: run("wiring", {"enclosure": {"base": "base.stl", "lid": "lid.stl", "high": 12, "parts": {"mcu": [0, 0, 3.6]}}}). parts says where each part lies in it, and run("wiring", {"about": []}) explains the fields.

{printer} They allow for holes that print 0.2 mm too small.

| | Goes through | Its head | Straight into plastic | Heat-set insert |
|---|---|---|---|---|
| M2 | 2.5 | 4.2 | 1.7, 4 deep | 3.4 |
| M2.5 | 3.0 | 5.0 | 2.2, 5 deep | 4.2 |
| M3 | 3.6 | 6.0 | 2.6, 6 deep | 4.2 |

- **Screws:** the hole for an insert is 1 mm deeper than the insert, with 1.6 mm of plastic around it. Straight into plastic a screw holds only a few times.
- **Walls and room:** {walls}
- **USB:** the plug has to go in, not only the socket. A USB-C plug is up to 12.4 x 6.5 mm, so the opening is 13 x 7.2.
- **Strain relief:** a ledge behind the far edge of the board takes the push of the plug, so that the solder joints don't. A cable that comes out of the case first goes around a post or through a cable tie.
- **Printing without support:** nothing leans out by more than 45 degrees, and a flat ceiling is at most 6 mm wide. A round hole in a side wall gets a pointed roof. The box lies with its open side up, the lid with its outside down.
- **Display:** the window shows the picture, not the whole glass, and its edge slopes outwards. **Button:** 0.3 mm of room around its cap. **Microphone:** a hole of 1 to 1.5 mm right above its port. **Speaker:** slots in front, closed behind. **Antenna:** at a wall, 10 mm away from metal and battery.

**Slicer:** {slicer} Slice only if the user asks you to, and with their own settings for the printer: a slicer without them slices for some other one.

**Before you say that it is ready**
1. run("script", {"name": "print3d-enclosure/stl.py", "args": ["case.stl"]}) says whether the surface is closed, how large it is, and what hangs in the air.
2. Is every opening on the side where its socket is, and does the lid go on with the parts inside?
3. Say which sizes you know and which you assume, and that nobody has printed it yet.
