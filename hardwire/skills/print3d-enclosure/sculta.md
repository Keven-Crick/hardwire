# Sculta: a desk case with a lid that lifts off

Start with the actual plug, board and display. Measure their edges, hole centres and heights. This example uses Sculta 0.6.0, a small Rust tool with B-rep export. It assumes a SuperMini on a carrier with four holes, not screw holes in the SuperMini itself. Tape the display to the underside of the lid around its window. Check clearance for the header and wires.

Use mm. The origin is the middle of the base on the bed. X goes right, Y toward the far edge, Z up. In enclosure.parts, [x, y, z] puts the centre of the underside of a board there. The USB-C plug enters at positive Y. Allow for the plastic around the plug, not just the metal.

**base.sculta**: round the corners before hollowing the box. Start each post inside the floor so the two join. The four 2 mm pilot holes stop above the bottom. Size them for your screws. For heat-set inserts use the maker's bore and depth and widen the posts to leave enough plastic.

```sculta
units("mm")
base = box(70,46,20,z0=0) | bevel(vertical,4,segs=8) | shell(2.4,open_top=true)
  | cut(box(14,8,9,at=(-16,22,10)))
  | add(cyl(3,5),at=[(-29,-7,4),(-29,16,4),(-3,-7,4),(-3,16,4)])
  | cut(cyl(1,5),at=[(-29,-7,5),(-29,16,5),(-3,-7,5),(-3,16,5)])
```

**lid.sculta**: print outside down. Hardwire turns the lid over about Y, so put the OLED window at negative X here for a display at positive X in the case. The round hole is for a button and the slots let air through. The lip has 0.3 mm to spare on each side. It locates the lid but won't hold it shut upside down.

```sculta
units("mm")
_lip = box(64.6,40.6,4,z0=1.8) | bevel(vertical,1.6,segs=8) | cut(box(61.4,37.4,8,z0=0))
lid = box(70,46,2.4,z0=0) | bevel(vertical,4,segs=8) | add(_lip)
  | cut(box(24,14,10,at=(-15,0,2)))
  | cut(cyl(4,10,at=(15,10,2)))
  | cut(box(17,2,10),at=[(15,-12,2),(15,-8,2),(15,-4,2),(15,0,2)])
```

Without a terminal, find("sculta") and use run("sculta:eval", ...) once per block. Put the block in code and the three matching filenames in out. With a terminal, run these lines in the project folder:

```sh
T="{dir}"
sculta lint base.sculta
sculta lint lid.sculta
sculta eval base.sculta -o base.stl -o base.3mf --render base.png
sculta eval lid.sculta -o lid.stl -o lid.3mf --render lid.png
python3 "$T/stl.py" base.stl lid.stl --strict --bed=220x220x250
python3 "$T/pack3mf.py" base.stl lid.stl --out=case.3mf --bed=220x220
python3 "$T/render.py" base.stl lid.stl --out=case.png
```

Look for WT=ok for each solid and no lint findings. If Sculta reports SCULTA_BOOLEAN_APPROXIMATE, make the cutter go clean through the wall or overlap the solids before joining. Don't switch off strict checks. A closed mesh isn't a fit test. Check all ten views including the three cuts, especially the bridge above the plug. Try the lip and one screw hole on a scrap first.

For a wiring plan with mcu and oled, use the closed height, not the sum of both print heights:

```text
run("wiring", {"enclosure": {"base": "base.stl", "lid": "lid.stl", "high": 22.4, "parts": {"mcu": [-16, 9, 8], "oled": [15, 0, 15]}}})
```
