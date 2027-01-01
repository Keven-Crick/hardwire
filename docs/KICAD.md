# From a schematic to a breadboard, and back to KiCad

## From a schematic to a breadboard

Drop a schematic on **3D Wiring** or **Build Guide**, or press the arrow above them. Hardwire gives each leg and each wire a hole, and the Build Guide leads you through them. An agent does the same with `run("wiring", {"import_file": "blinker.kicad_sch"})`. All of this happens on your computer, without an AI.

| File | What Hardwire reads |
|---|---|
| `.kicad_sch` | KiCad 6 and newer: sheets in sheets, chips of several units, hidden power pins, names and power symbols. Drop all sheets of a project together |
| `.asc` | LTspice: resistors, capacitors, coils, diodes, LEDs, transistors, MOSFETs, sources, the NE555 and op-amps. Drop the `.asy` files of other symbols with it. Without one, the pins of a symbol are where wires end, and somebody has to name them |
| `.cir`, `.ckt`, `.net`, `.sp`, `.spice` | a netlist for SPICE: R, C, L, D, Q, M, V and X. A line can end with `name="..."` and `note="..."`, which the Build Guide shows |
| `.png`, `.jpg`, `.webp` | a photo or a drawing. It goes to your agent, who writes such a netlist from it and tells you what it couldn't read. If that changes the circuit, it asks you, and the plan is called a draft until you have answered. An AI can still misread a picture, so compare its list with the drawing |

**Three answers come back with the plan.**

* `equivalence`: is the breadboard the same circuit as the file? Hardwire works that out a second time from the finished plan alone, through its holes, strips, rails and wires, and compares each net. A plan that joins anything else is never saved. `pin_mismatches` names each pin of the file that isn't in the plan, also one with nothing but +5V at it. This says nothing about a picture from which somebody has read the netlist.
* `problems`: what is wrong with the circuit, such as an LED the wrong way round, one without a resistor or with one that is far too small, or 5 V at a pin for 3.3 V. A mistake in the schematic is still one on the breadboard.
* `review_items`: what the file doesn't say. A symbol that Hardwire doesn't know keeps the legs of its symbol, and you check them in the datasheet. So does a board with a pin that Hardwire's model of it doesn't have, and the pin is named. Nobody has checked the voltages at such parts, so the last item says which of them get how many volts. A value that can't be read, a power supply without volts, a case that goes into no breadboard: each is named, and none is guessed in silence.

**What becomes what.** Boards and modules that Hardwire knows become these, with their 3D models, also from the symbols of KiCad, Espressif and Seeed, whose names are a little longer: `GPIO26_ADC0`, `GND_3` or `BCM17` for GPIO17. Two pins that are one inside of a board, such as SDA and A4 of an Uno, become one net. A plain connector with 2 x 20 pins becomes a Raspberry Pi if its name says so, or if its grounds and supplies are where a Raspberry Pi has them. Fuses, ferrite beads, closed jumpers and resistors of 0 ohms become plain wires. A net such as +5V that nothing feeds gets a power supply. A signal such as `3V3_EN`, `VBUS_SENSE` or `VSYNC` doesn't. Parts that are marked as not fitted stay out.

**What it can't do.** A plan takes 76 parts beside its breadboards. Hardwire doesn't follow a bus from one sheet to another, and names it. Negative supplies are only named.

**Mains stays off the breadboard.** What is connected to mains or to more than 60 V isn't in the plan, and a note names these parts. Of a relay module only the contacts stay open. Hardwire knows it from the names of the wires, such as `LINE` and `NEUT`, `L` and `N` or `+170V`, from a source, from what a plug is called, and from the pins of an AC/DC module. If nothing in the file says it, Hardwire can't know it, so check that yourself. Of a source whose volts nobody can read, such as one in a file of its own, a note says so.

## From a breadboard to KiCad

Open **Build Guide → Export KiCad (.kicad_sch)**. The arrow beside it saves the companion `.net` instead. The files are generated locally. Correct wiring errors first; warnings remain in the guide. Open the schematic in KiCad 8 or 9. Each matching label joins a net, including connections previously made by a breadboard. A cross marks an unused pin. Independent grounds and voltage domains stay separate.

**Before PCB layout:** check the module variant, pad numbers, pin direction, connector orientation and voltage against the actual part. Assign matching footprints, run ERC and use Update PCB from Schematic. These are embedded symbols, not a linked KiCad library. Do not replace them with similarly named library symbols without checking every pin. No footprints, board routing or manufacturing approval are implied.

* Exported numbers are one-based physical contact order from Hardwire `places` (declared rows, or pin order for wired parts); DIP chips and Pico boards count back up the second side, and the header of a Raspberry Pi counts from side to side. A signal name like GPIO17 is not a footprint pad number. Internally common pads share the logical name and net; duplicate pads of one regulator output are passive taps. NC contacts remain isolated. Board GPIOs are bidirectional. Address and variant settings are fields, not net names. The hidden field `Part` keeps what KiCad has no word for, so that an exported schematic comes back from above as it was.
* Firmware board IDs without catalog geometry are not built-in wiring types. Use `type: "board"` with the actual `name`, ordered `pins` and any `gives`. Example: `{"id":"port","type":"board","name":"M5Stack StickC Plus2 port","pins":["GPIO32 io","GPIO33 io"]}` models **only** the two listed signals. Never infer a full connector or package from firmware defaults.
* JavaScript API: `exportKiCad(plan, problems)` from `hardwire/static/kicad.js` returns `{schematic, netlist, warnings}`. Use `wiring.complete` and `wiring.check` as the guide does; automatic placement (`on: "bb"`) requires completion. Explicit raw positions, aliases and default settings are also supported. JS checks endpoints and refused shorts but is not a replacement for electrical review. UUIDs are deterministic for a given plan; a modified plan regenerates IDs. Export once to start a design, not to synchronize edits back into a routed board.
