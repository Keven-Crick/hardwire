# 3D-printed enclosure: a case, stand, mount or clip for a board and its parts
When: enclosures, cases, housings, boxes, lids, 3D printing, 3D models, CAD, Sculta, build123d, OpenSCAD, STL, 3MF, GLB, screws, heat-set inserts, snap-fits, strain relief, mounts, DIN rail, brackets, stands, clips, bezels, knobs

**Sizes:** run("wiring", {"about": ["pico", "ssd1306"]}) gives them in mm, from the far left corner as seen from above: mm is width and depth, thick the circuit board if that isn't 1.6 (two numbers: measure it), glass the area of a display that is larger than its circuit board, usb_at the middle of each USB socket, which lies on the board, and the side it points to, holes the screw holes with their diameter, pads where wires are soldered to the back of a board, buttons what one presses at the edge of some, sd where an SD card goes in. What isn't there, such as a battery or a speaker, find out yourself:
- **Look first.** run("inventory_search", {"query": "speaker"}), then with its ids: what was found before is in specs and notes. Then run("lookup", {"query": "..."}); find("verb:lookup") has the rest. Best is the maker's drawing, then a STEP or KiCad model, then the drawing among the pictures of a listing, then its text. A PDF is only the maker's if you see that in it: a seller may have written it, so lookup calls it unverified_pdf. With part_id it is kept.
- **Exactly this variant:** the same part number, size and connector. If two sources differ, keep both, make room for the larger one and say so.
- **Design around what stays unsure** and isn't critical: a clip or a strip of foam that gives, slotted holes, 0.5 to 1 more room, and screw holes that end in plastic, so that no screw reaches a board or a battery. A healthy LiPo gets thicker with age: leave about a tenth of its thickness free, at least 0.5, and nothing sharp beside it. Below a circuit board the soldered ends of pins, USB-A sockets and power jacks are sharp and stick out by 1.5 to 2.5. One that is swollen or damaged gets no case: the user should stop using it.
- **Ask only for a size that has to mate** and that you can't find, such as the distance between two screw holes. A photo of the part on the work mat, which the grid button in the Hardware Explorer prints, is easier than calipers; a small test piece settles the last tenths.

**1. The quick way, a fitted box:** Hardwire builds a case around the parts of the wiring plan by itself: a base and a lid with screws, and openings for sockets, displays, buttons, sound, light, distance sensors and the cables of what stays outside: a soil sensor, a servo, a motor, a power supply, and what a relay switches. What else stays outside, only you know: name it, such as "outside": [{"part": "pump"}, {"part": "probe", "cable": 5}], with the width of its cable if that is thick. A LiPo charger such as the TP4056 lies at the wall across from the USB socket of the board, with an opening for its own. The user sees it in the 3D view, at Enclosure below the picture, and saves it there or opens it in a slicer. You can do the same by yourself, as long as a Hardwire page is open or this computer has Node.js 22.7 or newer: run("wiring", {"enclosure": {"bays": [{"id": "speaker", "w": 20, "d": 30, "h": 5, "vent": true}]}, "enclosure_preview": true}) changes it, here to keep a place free for a loudspeaker, checks it, and shows it to you from all sides and cut open. Mend what issues says, look again, and save it with run("wiring", {"enclosure_export": "case.3mf"}). run("wiring", {"about": []}) lists what else can be changed, such as pockets for magnets, openings in its back and its sides, and the screws. So first make sure that the plan has every part. A module, chip or board of your own needs its height too, as the third number of mm: [43, 21, 14]. So does a battery: {"id": "cell", "type": "battery", "mm": [34, 54, 10]} gets a place as large as that, often below the board. If you know how long its own cable is, give that too, as "cable_mm": 50, and for a loudspeaker in bays "cable": {"mm": 50, "part": "mcu", "at": [52, 74]} with the place of its socket on the board. Then issues says if it doesn't reach. Tell the user then to cut the wire ends there short and to put tape over them, so that nothing sharp touches the battery. If a board runs from it only after a press on a button at its edge (starts), the case has an opening there by itself. For another button add a cutout with its part, side and place. With "sd": true a finger reaches the SD card of the board from outside. If the user needs that card, ask whether it has to come out without opening the case.

**Its four screws:** mounting says where they are. board-holes: they go through the holes at the corners of the board and hold it, so the case is hardly larger than the board. That suits a handheld. corners: each has a post beside the board, which leaves room for plugs at its edges, such as those of I2C cables. auto, the default: board-holes, if the board has four such holes and nothing is in the way, else corners, and mounting_reason in the answer says why. If the user has only some screws, give their length as screw_length. If their heads are flat below, as in most kits with inserts, set screw_head to cap, or they press the plastic apart in the cone for a countersunk head. That one counts in the length, a cap head doesn't.

**A front that is level with the glass, as on a phone:** set flush to true. Then the display of the board goes through the lid instead of lying behind a window, and the case gets thinner. If a plug or the display itself doesn't allow that, issues says why. The glue below a display makes its height differ, so ask the user to measure from the circuit board to the front of the glass, and give that, such as "flush": 3.7. insert in the answer is how long the inserts can be then, often only 3. Just 0.8 of plastic stay in front of them, so tell the user to lay the lid with its face on something flat and hard, and to press them in with a tip that is too wide to go through them. Else the heat marks the front.

**Its wires are soldered.** The box has no room for a breadboard as it is, for the plugs of jumper wires, or for pin headers that come loose with a board. So tell the user that before they print it. Two boards have a socket on their back that the wires go into from below, the Waveshare AMOLED 1.75 and 2.41: that takes solid wire of 0.5 to 0.6 mm, bent right at the opening.

**What is on a breadboard can stay together,** soldered to a board with holes: give the breadboard the size of that, such as "mm": [40, 60, 1.6], and each part on it its "on". The box then holds all of it as one piece, the parts where they are on the breadboard, with posts below it and openings above them, and only the wires that leave it are left. That suits a few small parts, and also a whole project with its board, whose USB socket then goes to the edge. issues says how large it has to be at least, and which button is too short to reach through the lid.

**What else it needs** is in the shopping list of the build guide once the plan has an enclosure, also an empty one: its screws, inserts, wire and glue, and how many grams of plastic.

**What has an opening in the lid hangs there,** such as a display, a button, an LED or a sensor, unless it is on the board. Pegs or a fence only keep it from sliding. So tell the user to fix it with a drop of hot glue at its edge, or it falls out when they turn the lid over.

**2. A shape of its own:** a stand that leans back, a mount for a wall, a DIN rail or a bicycle, a housing that snaps shut, a clip, a bezel, a knob. Take this way if the user wants what the quick one can't make. You write the part as a short program, look at it from all sides and cut open, and show it around the real parts in the 3D view:
1. Start with find("skill:print3d-enclosure/sculta") if installed. This small Rust program draws a base and lid in a few lines. Or use find("skill:print3d-enclosure/build123d"): where the sizes come from, and tested code for walls, lids, snaps, screws, boards and cables.
2. find("skill:print3d-enclosure/tolerances") for every hole, gap, wall and snap.
3. find("skill:print3d-enclosure/check-and-render") before the user sees it.

**To draw with:** {cad}
**Printer:** {printer}
**Walls and room:** {walls}
**Slicer:** {slicer} Slice only if the user asks you to, and with their own settings for the printer: a slicer without them slices for some other one.

**What every shape needs**
- **USB:** the plug has to go in, not only the socket. A USB-C plug is up to 12.4 x 6.5 mm, so the opening is 13 x 7.2. Its metal is 6.65 long and the socket 6.2 deep. So nothing may stop what you hold it by more than 0.4 before the socket, also when the board has given way: whoever plugs in a cable pushes it back by all the room that it has.
- **Strain relief:** a ledge behind the far edge of the board takes the push of the plug, so that the solder joints don't. A cable that comes out of the case first goes around a post or through a cable tie.
- **Printing without support:** nothing leans out by more than 45 degrees, and a flat ceiling is at most 6 mm wide. A round hole in a side wall gets a pointed roof. The box lies with its open side up, the lid with its outside down.
- **Display:** the window shows the picture, not the whole glass, and its edge slopes outwards. **Button:** 0.3 mm of room around its cap. **Microphone:** a hole of 1 to 1.5 mm right above its port. **Speaker:** slots in front, closed behind. **Antenna:** at a wall, and metal such as a battery at least 10 mm away from it. Espressif recommends 15.

**Before you say that it is ready,** say which sizes you know and which you assume, and that nobody has printed it yet.

## build123d: Parametric CAD with build123d, or with OpenSCAD
**First the sizes, in a file of their own.** So you and the user always see what is known. source is a kind that lookup knows (manufacturer_datasheet, seller_listing, unverified_pdf, gallery_image, measured, assumed), given (the user said it) or listing (Hardwire's part list). Tell the user everything that is assumed or unknown.
```json
{"units": "mm",
 "sizes": {
  "board": {"value": [17.8, 21.0, 1.2], "source": "listing", "from": "Hardwire's part list, xiao-esp32-s3"},
  "cable": {"value": 3.8, "source": "measured", "from": "the user, with a caliper"},
  "screw": {"value": 4, "source": "given", "from": "the user: M4 into the wall"},
  "plug": {"value": [12.4, 6.5], "source": "assumed", "from": "the thickest that USB-C allows"}},
 "unknowns": ["how far the soldered wires stick out below the board"]}
```
**Then the program.** This one makes a housing for the wall, with a lid that snaps on. It ran with build123d 0.13 and 0.15. Take from it what you need:
```python
import json
from build123d import *

size = {name: row["value"] for name, row in json.load(open("spec.json"))["sizes"].items()}
BOARD, PLUG = size["board"], size["plug"]
W, D, H, WALL, FLOOR, AIR, ROUND = 34, 40, 19, 2.4, 2.4, 0.2, 5         # the room inside, then walls, floor, gap of the lid, corners
TOP, REST, MCU = FLOOR + H, FLOOR + 4, Pos(0, -8)                       # where the lid goes on, how high the board lies, and its middle
SNAPS = [Rot(0, 0, turn) * Pos(W / 2, -6) for turn in (0, 180)]         # what both parts need is written once

def block(w, d, z0, z1):
    return Pos(0, 0, z0) * extrude(Rectangle(w, d), z1 - z0)

def outline(by):                                    # of the housing, by mm further in
    return RectangleRounded(W + 2 * (WALL - by), D + 2 * (WALL - by), ROUND - by)

def cradle(w, d, thick, high, free, air=0.4, rim=1.6, ledge=1.7):       # corners for a board without screw holes. free: open for its plug
    posts = block(w + 2 * (air + rim), d + 2 * (air + rim), 0, high + thick + 1.2) - block(w + 2 * air, d + 2 * air, high, 99)
    return posts - block(free, 99, -1, 99) - block(99, d - 2 * ledge, -1, 99)

def boss(high, hole=4.2, deep=6, wall=1.6):         # for a heat-set insert M3, with a slope that leads it in
    return extrude(Circle(hole / 2 + wall), high) - Pos(0, 0, high - deep) * extrude(Circle(hole / 2), deep) - Pos(0, 0, high - 0.25) * Cone(hole / 2, hole / 2 + 0.5, 0.5)

def teardrop(hole, long):                           # a hole along X that needs no support
    r = hole / 2
    return extrude(Plane.YZ * (Circle(r) + Polygon((-r * 0.707, r * 0.707), (r * 0.707, r * 0.707), (0, r * 1.414), align=None)), long / 2, both=True)

def hook(long, wide, thick=1.6, over=0.9):          # hangs down from z = 0 with its nose to +X: steep where it goes in, 45 degrees where it comes out
    end = -long - over
    side = Polygon((-thick, 0), (0, 0), (0, -long), (over, end), (over, end - 0.4), (-0.3, end - 0.4 - 2 * over), (-thick, end - 0.4 - 2 * over), align=None)
    return extrude(Plane.XZ * side, wide / 2, both=True)

def gusset(long, high, thick=2.4):                  # stiffens the corner between the floor and a wall at x = 0
    return extrude(Plane.XZ * Polygon((-0.1, -0.1), (long, -0.1), (-0.1, high), align=None), thick / 2, both=True)

def meet(a, b):                                     # mm3 that two bodies share
    both = a & b
    return sum(solid.volume for solid in both.solids()) if both else 0

# first everything that is added, then everything that is cut. Else a wall fills a hole again
base = extrude(outline(0), TOP) - Pos(0, 0, FLOOR) * extrude(outline(WALL), H + 1)
base += MCU * Pos(0, 0, FLOOR - 0.1) * cradle(*BOARD, REST - FLOOR + 0.1, PLUG[0] + 0.6)
base += Pos(0, D / 2 + WALL + 6) * extrude(RectangleRounded(20, 16, 3), FLOOR)
for side in (-1, 1):
    base += Pos(8 * side, D / 2 + WALL, FLOOR) * Rot(0, 0, 90) * gusset(9, 12)
    base += Pos(12.3 * side, D / 2 - 3.5, FLOOR - 0.1) * boss(10)
base -= Pos(0, D / 2 + WALL + 8) * extrude(Circle(size["screw"] / 2 + 0.3), 9, both=True)
base -= Pos(0, -D / 2 - WALL / 2, REST + 2.7) * extrude(Plane.XZ * SlotOverall(PLUG[0] + 0.6, PLUG[1] + 0.7), WALL, both=True)      # its socket is 2.7 above it
base -= Pos(-W / 2 - WALL / 2, 6, 14) * teardrop(size["cable"] + 0.4, 2 * WALL)
for snap in SNAPS:
    base -= snap * block(2.2, 8, TOP - 17.6, TOP - 14.1)

# a plate, and below it a ring that goes into the housing
lid = Pos(0, 0, TOP) * extrude(outline(0), 2) + Pos(0, 0, TOP - 3) * extrude(outline(WALL + AIR) - outline(WALL + AIR + 1.6), 3.1)
for snap in SNAPS:
    lid += snap * Pos(-AIR, 0, TOP + 0.1) * hook(14.1, 7)

board = MCU * block(BOARD[0], BOARD[1], REST, REST + BOARD[2])
for name, part in (("base", base), ("lid", lid)):
    assert len(part.solids()) == 1, "%s is in %d pieces" % (name, len(part.solids()))
    assert meet(part, board) < 0.01, "%s and the board meet" % name
assert meet(base, lid) < 0.01, "base and lid meet"
export_stl(base, "base.stl", tolerance=0.01, angular_tolerance=0.2)
export_stl(Pos(0, 0, TOP + 2) * Rot(0, 180, 0) * lid, "lid.stl", tolerance=0.01, angular_tolerance=0.2)         # its outside goes down on the bed
```
- **Draw each part where it sits in the finished thing,** and turn it only for the file, with Rot. Never with mirror: that makes a part that doesn't fit.
- **Keep places free:** a block for each board, plug, cable and battery, and an assert that no part of the housing meets it. That finds most mistakes.
- **A side that leans:** loft([outline at the bottom, outline at the top], ruled=True), and the same further in for the room. For a stand, let the side lean that stands on the desk. Then the front with the display stays flat on the bed.
- **A board in a cradle** can still lift. Let a finger of the lid end 0.2 above a corner of it that has no parts.
- **A display with screw holes** lies on posts, each with a peg of 1.8 mm for a hole of 2.1. A warm iron presses the pegs flat.
- **A cable that leaves** lies in a groove 0.3 wider than it is, and turns a corner before it goes out. Then no pull reaches the solder joints. Its plug needs a hole, too.
- **It breaks:** Polygon needs align=None, or it moves its middle to 0. extrude goes where the sketch looks: down if the corners of a Polygon go with the clock, and towards -Y on Plane.XZ. With both=True it goes both ways. No radius may reach 0, such as ROUND - by. Bodies that only touch stay two, so let them overlap by 0.1. fillet comes last; if it fails, take a smaller radius or chamfer.

**OpenSCAD** does the same with less. `openscad -o base.stl -D 'part="base"' case.scad`, and once more for the lid:
```openscad
part = "base"; wall = 2.4; air = 0.2; $fn = 64;
room = [40, 30, 16];
module outline(by) { offset(r = 4 - by) square([room.x + 2 * wall - 8, room.y + 2 * wall - 8], center = true); }
module usb(w = 13, h = 7.2) { rotate([90, 0, 0]) linear_extrude(3 * wall, center = true) hull() for (x = [-1, 1]) translate([x * (w - h) / 2, 0]) circle(d = h); }
if (part == "base") difference() {
  linear_extrude(room.z + wall) outline(0);
  translate([0, 0, wall]) linear_extrude(room.z + 1) outline(wall);
  translate([0, -room.y / 2 - wall / 2, wall + 7]) usb();
}
if (part == "lid") {
  linear_extrude(wall) outline(0);
  linear_extrude(wall + 4) difference() { outline(wall + air); outline(wall + air + 1.6); }
}
```
**Without either of them,** plain Python makes everything that has only right angles:
```python
import itertools, struct

def save(name, add, cut=()):                        # boxes (x0, y0, z0, x1, y1, z1): all of add, without those of cut
    grid = [sorted({box[k] for box in (*add, *cut) for k in (axis, axis + 3)}) for axis in range(3)]
    within = lambda cell, boxes: any(all(box[k] <= grid[k][cell[k]] < box[k + 3] for k in range(3)) for box in boxes)
    full = {cell for cell in itertools.product(*(range(len(line) - 1) for line in grid)) if within(cell, add) and not within(cell, cut)}
    faces = []
    for cell, axis, side in itertools.product(sorted(full), range(3), (0, 1)):
        if tuple(n + (2 * side - 1) * (k == axis) for k, n in enumerate(cell)) not in full:      # nothing beside it: here is the surface
            steps = [{axis: side, (axis + 1) % 3: u, (axis + 2) % 3: v} for u, v in ((0, 0), (1, 0), (1, 1), (0, 1))]
            a, b, c, d = [[grid[k][cell[k] + step[k]] for k in range(3)] for step in (steps if side else steps[::-1])]
            faces += [(a, b, c), (a, c, d)]
    with open(name, "wb") as file:
        file.write(bytes(80) + struct.pack("<I", len(faces)) + b"".join(struct.pack("<12fH", 0, 0, 0, *a, *b, *c, 0) for a, b, c in faces))

save("base.stl", [(0, 0, 0, 44.8, 34.8, 18)], [(2.4, 2.4, 2.4, 42.4, 32.4, 19), (15.9, -1, 8, 28.9, 3, 19)])       # the opening for USB reaches up to the lid
save("lid.stl", [(0, 0, 0, 44.8, 34.8, 2.4), (2.6, 2.6, 2.3, 42.2, 32.2, 6)], [(4.2, 4.2, 2.4, 40.6, 30.6, 7)])
```

## tolerances: Clearances, fasteners, snap-fits and what can be printed
In mm, for a 0.4 mm nozzle and PLA. A round hole prints about 0.2 too small. This table allows for that already:

| | Goes through | Cylinder head | Countersunk head | Straight into plastic | Heat-set insert |
|---|---|---|---|---|---|
| M2 | 2.5 | 4.2 | 4.6 | 1.7, 4 deep | 3.4 |
| M2.5 | 3.0 | 5.0 | 5.4 | 2.2, 5 deep | 4.2 |
| M3 | 3.6 | 6.0 | 6.4 | 2.6, 6 deep | 4.2 |
| M4 | 4.7 | 7.6 | 8.4 | 3.5, 8 deep | 5.9 |

The hole for an insert is 1 deeper than the insert, with 1.6 of plastic around it, or 2 for M4. Kits differ in how wide their inserts are outside: these holes are for 3.6 (M2) and 4.6 (M2.5 and M3). For others take 0.87 x that width + 0.2, so 3.7 for an M3 insert that is 4 wide, which would fall out of 4.2. The case of the wiring plan does that with "inserts": 4. Straight into plastic a screw holds only a few times.

Room between two parts. A round hole needs 0.2 more in its diameter:

| Fit | Room on each side | For |
|---|---|---|
| Press | 0 to 0.05 | a magnet, a pin that stays |
| Snug | 0.1 to 0.15 | a lid that clamps, a pin that finds its place |
| Slides | 0.2 to 0.3 | a lid that comes off, a snap, a drawer |
| Loose | 0.35 to 0.45 | a board in its frame, a hinge |

**Add to that** 0.05 for PETG, 0.1 for ABS and ASA, 0.15 for TPU; 0.05 for a 0.6 mm nozzle and 0.1 for 0.8. Over 100 mm, PLA shrinks by about 0.3, PETG by 0.4, ASA by 0.6 and ABS by 0.8. Two printed parts shrink alike, so this counts only for what isn't printed, such as a long board. A slicer can correct it, so ask whether the user's does.

**Walls** are whole lines of the nozzle: at least 2, for a case 4 to 6, and 4 all around a screw or in an arm that carries something. The slicer needs as many perimeters.

**Layers** come apart more easily than lines break. Lay an arm, a hook or a clip on its side, so that the force runs along the layers. If it has to stand, make it long and thin.

**Snaps:** a tongue stretches by 150 x thickness x how far it gives way / length^2 percent. PLA takes about 2, PETG, ABS and ASA 4, and half of that if the tongue stands on the bed. So 1.6 thick, 14 long and 0.7 aside is 0.9, which is fine even for PLA that stands. The nose catches by at least 0.5. Give the lid a notch for a fingernail.

**The first layer** spreads by about 0.2. Bevel the lower edge by 0.4 if it goes into something.

**Openings for plugs:** USB-C 13 x 7.2, Micro-USB 11.4 x 9, USB-A 16.8 x 8.8, round power plug 11.4. **Where it goes:** a DIN rail is 35 wide with lips 1 thick, handlebars are 22.2, 25.4 or 31.8, screens have M4 holes 75 or 100 apart, a tripod has a 1/4 inch thread.

**Unsure whether it fits?** Before hours of printing, offer the user a piece that takes ten minutes: only the corner with the snap, or three holes that differ by 0.1.

## check-and-render: Check it, look at it cut open, show it in the 3D view
`stl.py base.stl` here means run("script", {"name": "print3d-enclosure/stl.py", "args": ["base.stl"]}). Paths are relative to the folder of the chat. All three scripts read .stl and .3mf files.

**1. Can it be printed?** `stl.py base.stl lid.stl --bed=220x220x250 --strict`, with the bed of the user's printer. It ends with an error if a part isn't closed, is inside out, falls apart or is too large. It also says how much hangs in the air. If that is more than the openings that you drew, look for a mistake.

**2. Look at it.** `render.py base.stl lid.stl --out=case.png` draws every part from six sides, from a corner and cut open three times. You get the picture with the answer; if not, open the file. Go through this list, and mend the drawing until every answer is yes:
- Is every opening there, on the side where its socket, display or button is, and not mirrored? Beside the name of each picture stands where the axes go, such as -X> for to the right.
- Is there nothing that you didn't draw, such as a splinter, a loose piece, a wall across an opening, or anything red?
- Does it lie on the green line with a flat side, the way it gets printed?
- In the cuts: is the orange of walls, floor and screw posts as thick as it should be, without a gap? They go through the middle. `--cut=12,8,5` moves them to x 12, y 8 and z 5, such as through a post.
- Is there room for the board, the plug, the wires and the way in?

**3. One file for the slicer.** `pack3mf.py base.stl lid.stl clip.stl --out=case.3mf --bed=220x220` lays the parts beside each other on the bed. Each is an object with its name. It says how much of each part touches the bed: near 0 means that it stands on an edge.

**4. Show it around the real parts.** run("wiring", {"enclosure": {"base": "base.stl", "lid": "lid.stl", "high": 23.4, "parts": {"mcu": [0, -8, 6.4, 180]}}}) puts it into the 3D view, where the user turns it, looks through it and opens it in a slicer. high is the height of the closed case: the lid is then turned over and put on. parts says where the middle of the underside of each part lies in base, and by how much it is turned clockwise: 180, because the USB socket of this board is at its far edge. run("wiring", {"about": []}) explains the rest. More pieces, such as the cap of a button, feet or a clip, go into pieces by name, each drawn where it sits: "pieces": {"cap": {"file": "cap.stl", "press": "button", "over": true}}. The user sees them in place, and Export puts all of them on the bed.

**Small parts on a board with holes:** here the breadboard needs its mm, too, and a place in parts. What you put right on it or under it is then shown soldered to it, and only the wires that leave the board are left. Keep 2.5 free on its other side for the solder.

**5. Say what you know:** which sizes are measured, given or from a list, which are assumed, what is still unknown, and that nobody has printed it yet.
