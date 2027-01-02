# From a schematic, a photo or a drawing to a breadboard
When: schematic, circuit diagram, photo of a circuit, hand drawing, sketch, textbook circuit, breadboard layout, KiCad, LTspice, SPICE, netlist, kicad_sch, asc, cir, import

You read, Hardwire builds. Write down the parts and the nets, and `run("wiring", {"import_file": "..."})` finds a hole for each leg and each wire, compares the breadboard with what you wrote, and checks the circuit.
**A file beats its picture.** For a .kicad_sch or an .asc, import that file and skip the rest. If a picture comes from one of these programs, ask for the file.
Never make up in silence what you can't read. What is clear goes straight into the plan. If you are unsure about something that changes the circuit, ask, and until that is settled the plan is a draft.

## read: Read a picture

1. **Parts.** Go through the picture from left to right and list each symbol in a table: name, what it is, value, its pins, and whether you are certain. Count the symbols once more at the end. A part without a name gets one, and if two have the same name, the second one gets another. Write down what is drawn, also where it looks wrong to you.
2. **Nets.** For each line, list all pins that it joins, and give the net a name. Each pin is in one net only, and none is left over: one without a line gets a net of its own, such as NC1.
   - A dot joins. Two lines that cross without a dot don't, and neither do two where one makes a bow over the other. A line that ends at another one joins it.
   - The same name is the same net, wherever it stands: VCC, +5V, GND. All ground symbols are net 0. So is the minus of the supply, also if no symbol stands there: say that you took it so.
3. **Which way round.**
   - LED and diode: the current goes the way the triangle points. Its flat side is A, the bar is K.
   - Capacitor: the side with the + is plus, the curved or filled plate is minus. Of a hollow box in a cup, the box is plus and the cup minus. Two straight lines without a + are a ceramic one, and so is any below 1uF, also with a curved plate.
   - Transistor: the arrow is at E. Pointing out: NPN. Pointing in: PNP.
   - Battery: the long line is plus.
4. **Values.** 4k7 is 4.7k. 104 on a capacitor is 100nF, 10 alone beside an electrolytic one is 10uF. M is a million for a resistor, so write Meg. A value belongs to the symbol that it fits, which isn't always the nearest one: 1N4003 is a diode.
5. **Chips.** The numbers beside the lines are the numbers of the legs, and a symbol shows them in any order. Without numbers, take them from the datasheet of exactly this chip, and say so.
6. **Look again** at what changes the circuit: each crossing, each dot, each value that could be another one (1k or 1.1k, 47 or 4.7, n or u). Zoom in if you can.

Then show the user the table and mark what is uncertain.

**Is something uncertain that changes the circuit?** That is a line that may or may not join, a plus that could be on either side, a pin, or a value that could be several times as large. Then ask about just that, in one message, and wait for the answer. If nobody can answer now, make a draft: begin the title of the netlist with Draft, and begin your answer with the questions. A draft has what the drawing most likely shows, not what would work better, and your question names both. Don't call it ready and don't send anybody to the Build Guide with it. After the answer, take Draft out of the title and import it again.

Only what you can't read makes a draft. What the drawing leaves open, such as a value that isn't there, the type of a transistor or the colour of an LED, you choose yourself and say so. And a mistake in the drawing that you can read well is a matter for section check.

## netlist: Write it down and build it

Write the netlist as a file in the project folder, such as circuit.cir, and import it. One line for each part: its name, the nets at its pins, its value. The first line is the title. Write it exactly as it is drawn, mistakes too, because then the check finds them.

```
* NE555 blinker
V1 VCC 0 5
XU1 GND:0 TRIG:TC OUT:OUT RESET:VCC CONT:CV THRES:TC DISCH:DIS VCC:VCC NE555
R1 VCC DIS 1k
R2 DIS TC 47k
C1 TC 0 10uF electrolytic
C2 CV 0 10nF
R3 OUT A 330
D1 A 0 LED red
```

| Line | Pins in this order |
|---|---|
| R, C | either way round. Of an electrolytic C plus comes first, and the word electrolytic stands behind the value |
| D | A, K. With LED and a colour as its value, or the name of the diode. A zener diode needs its volts in it, such as BZX55C3V3 or Zener-5V1 |
| Q | C, B, E, and what is printed on it, such as 2N2222. Else NPN or PNP |
| M | D, G, S, and what is printed on it, such as IRLZ44N. If the drawing has a line to its body, that net comes fourth |
| F | a fuse, either way round, and its current, such as 500mA. Polyfuse-500mA for one that works again once it is cold |
| V | plus, minus, and the volts: a power supply |
| X | all legs of a chip **from leg 1 on**, each as name:net. A leg that isn't used gets a net of its own, such as NC1. Or only the legs that are used, each by its number and in any order, such as 8:VCC 1:0 3:OUT. Then write the last leg of the chip, too, so that it gets all of them |

X also takes any part that Hardwire knows, by its type, with its pins by name in any order and its settings behind it. find("part:") lists the types, and find("part:ssd1306") the pins:

```
XMCU 3V3:3V3 GND:0 D2:BTN D4:SDA D5:SCL xiao-esp32-c3
XOLED VCC:3V3 GND:0 SDA:SDA SCL:SCL ssd1306 size=128x64
XS1 BTN 0 button
XRV1 GND:0 OUT:POT VCC:3V3 potentiometer value=10k
XBAT +:VCC -:0 battery size=9V
XK1 COIL1:VCC COIL2:SW COM:12V NO:FAN bare-relay volts=5
```

A potentiometer can stand anywhere in a circuit: OUT is its tap, GND its leg 1 and VCC its leg 3, also if sound goes in there. An end that isn't used stays out of the line.

Of a voltage regulator, an op-amp or a logic chip, write what is printed on it: L7805, LD1117V33, LM317, LM358, MCP6002, TL072, NE5532, 74AHCT125 or 74HC00, 02, 04, 08, 14, 32 and 86. Only the legs that are used, by their names:

```
XU2 IN:VIN GND:0 OUT:5V L7805
XU3 IN1+:SIG IN1-:FB OUT1:OUT VCC:5V GND:0 LM358
XU4 1A:A 1B:B 1Y:Y VCC:5V GND:0 74HC08
```

**A Raspberry Pi** is one of these parts, too: raspberry-pi-3, raspberry-pi-4, raspberry-pi-5 or raspberry-pi-zero-2-w. Their headers are all the same, so if the drawing doesn't say which one it is, take the 4 and say so. Each pin has two numbers: PIN11 is the eleventh of the header, and programs call the same pin GPIO17. A number alone can mean either. The other lines mostly tell which: in the header 2 and 4 are 5 V, 6 and 9 are GND. If they don't, ask. One line of such a netlist: `XPI PIN1:3V3 PIN6:0 PIN11:BTN raspberry-pi-4`

For a part that Hardwire doesn't know, the last word says where it goes:

- its own name, in one word: into the breadboard, with its legs in one row. That is for a Hall sensor or a thermistor in a case
- chip: across the gap, with two rows of legs
- module or board: beside the breadboard, with wires

Behind that goes what else you know: name, logic (volts of its signals), takes (volts at its supply pin) and ma. With logic the check finds 5 V at a pin of a board for 3.3 V, and at one of a module or chip whose name says that it is a signal, such as SDA, TX, DIN, IN1 or SIG. Of its other pins review_items says how many volts reach them:

```
XPH 3V3:3V3 A0:SOIL A1:LIGHT GND:0 board name="Particle Photon 2" logic=3.3
XQ1 C:3V3 E:LIGHT phototransistor
R1 LIGHT 0 10k
XS2 VCC:3V3 GND:0 DO:SOIL module name="Soil sensor" takes=3-5.5 ma=20
```

**Mains and anything above 60 V never go onto a breadboard.** Call such nets LINE and NEUT, or by their volts, such as +170V. Then Hardwire leaves out what is connected to them, of a relay only the contacts, and review_items says which parts these are. Tell the user that in your first sentence, and don't explain how to wire that side.

The type relay is a module with a driver, and bare-relay is the blue cube alone, with nothing but a coil and contacts. Every line can end with note="...", a short sentence of 120 characters at most. The Build Guide shows it beside the part, such as what you chose yourself or what isn't in the drawing.

Then `run("wiring", {"import_file": "circuit.cir"})`. Where each part sits is Hardwire's job, so don't import variants of the same circuit to get a nicer layout.

## check: Before anybody builds it

- **problems** is what is wrong with the circuit: an LED the wrong way round, one without a resistor, 5 V at a 3.3 V pin. Look at the picture again first. If you misread it, correct the file and import it again. If the drawing itself is wrong, **the plan stays as it is drawn**: it is the user's circuit, and perhaps it is meant that way. Keep three things apart in your answer: what is drawn, what happens then, and what you would change, with the line of the netlist before and after. If it can hurt somebody or destroy something, such as an electrolytic capacitor the wrong way round, begin with that and say: don't connect the power until this is settled. Change it only after a yes, and import it again. Work out the current of each LED, too: a resistor can be there and still be far too small.
- **equivalence** compares the breadboard with your netlist, hole by hole. ok means that Hardwire has built what you wrote. Otherwise differences says what it has changed or left out, such as a bead that is only a wire, and you pass that on. ok doesn't mean that you have read the picture correctly, so never say that the picture is verified.
- **review_items** is what nobody can know from a drawing. Look up in the datasheets what you can, such as how many volts a part takes, and tell the user what you found. Give them all others as they are. **Those with unresolved come first:** there the plan assumes something that nobody has said, or lacks something. They stay in it, and the build guide warns of them until they are settled. Once you know better, give the part its right setting with add, and its line goes. For all others send unresolved with the lines that are still open, or null if there are none.
- Compare your table with the plan once more: as many parts as symbols, and every value.
- Small changes afterwards go with add and remove of wiring. An import replaces the whole plan, and with it such changes.
- Unless it is a draft or waits for a yes, tell the user what to do first: open the Build Guide, put the parts in and then the wires, and connect the power at the very end.

## photo: Look over a real breadboard in a photo (advice only)

A user shows a photo of what they have built so far and asks whether it looks right. Read the plan with run("wiring") and compare.

**Check my build** in the 3D view sends two pictures and the step that the user is at. Its text also lists everything that has to be there by then, with the hole of each leg and each end of a wire. Go by that list: it is exact, and the plan doesn't say into which holes the wires go. user-build-step-N is the real photo. expected-step-N-reference shows how it should look: the plan at that step, drawn in 3D from straight above, with an outline around what this step is about. What later steps add is missing in it on purpose, but a part beside the breadboard can lie there before it has its wires. Compare only holes, directions and what is joined with what: real parts look different, and a wire can have any colour. Begin with this step, then go through everything before it. If you can't open one of the pictures, say so and don't guess.

**Look, don't measure.** The user stands there with a wire in hand, so answer within a few minutes. Take in the whole photo, then enlarge at most eight pieces of it: this step, the power, and whatever looks different. Then answer. What these don't show is uncertain, and that is a good answer, too: say it, and ask for a nearer photo of just that place.

**This is advice, never a proof.** A photo hides what is under a part, where a leg really sits, and a loose contact. So say "this looks off" or "I can't see that", never "this is correct", "this is safe" or "you can switch it on", also if you find nothing. Keep what you see apart from what you only assume:

- **Hidden:** legs under a part, or a wire behind another one. Name them, and don't count them as right.
- **The angle:** seen from the side, a leg seems to be in the hole next to its own, and a tall plug on a board seems to sit on the pin beside its own. You are certain only where you see the foot of it go in. Else name both.
- **Colour bands:** in warm or weak light, brown, red and orange look the same. Don't read a value out of bands that aren't clear. Have the user measure it.

If one of these matters for your answer, ask for another photo: sharp, from straight above, in daylight, with the numbers of the columns in view, or nearer to that place.

Look for what people get wrong most often, in this order:

1. **Power first.** Is + on the red rail and - on the blue one? Are both halves of the board supplied? On many long breadboards the rails are split in the middle: a gap in the printed line means that a bridge is missing.
2. **Chips.** The notch or the dot has to be where the plan has it, and the chip has to stand across the gap.
3. **Which way round.** The stripe of an electrolytic capacitor is its minus. The ring of a diode is K. The flat side and the short leg of an LED are C. The flat side of a transistor looks where the plan says.
4. **Off by one.** Count the columns from the nearest printed number, for each leg and each end of a wire. This is the most common mistake, and the hardest to see. Another hole of the same strip is no mistake: a to e of one column are joined, and so are f to j, and each rail.
5. **Missing or extra wires.** Go through the wires of the plan one after the other, and name those that you can't find.
6. Two legs of one part in the same strip, or bare legs that touch each other.

Answer so briefly that somebody can read it at the bench: what looks off and where (hole and part), how certain you are, what you can't see, and the most important things to measure, six at most: without power, with a multimeter on continuity, between two named holes. Leave out what looks right. You can be wrong, so before somebody moves a part or a wire, have them count its column from the nearest printed number, or read the name beside the pin. If something at the power looks off, say first: don't connect it yet.
