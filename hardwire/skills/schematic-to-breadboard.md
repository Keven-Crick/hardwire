# From a schematic, a photo or a drawing to a breadboard
When: schematic, circuit diagram, photo of a circuit, hand drawing, sketch, textbook circuit, breadboard layout, KiCad, LTspice, SPICE, netlist, kicad_sch, asc, cir, import

You read, Hardwire builds. Write down the parts and the nets, and `run("wiring", {"import_file": "..."})` finds a hole for each leg and each wire, compares the breadboard with what you wrote, and checks the circuit.
**A file beats its picture.** For a .kicad_sch or an .asc, import that file and skip the rest. If a picture comes from one of these programs, ask for the file.
Never make up in silence what you can't read. Say it, and go on with an assumption that you name.

## read: Read a picture

1. **Parts.** Go through the picture from left to right and list each symbol in a table: name, what it is, value, its pins, and whether you are certain. Count the symbols once more at the end. A part without a name gets one.
2. **Nets.** For each line, list all pins that it joins, and give the net a name. Each pin is in one net only, and none is left over: one without a line gets a net of its own, such as NC1.
   - A dot joins. Two lines that cross without a dot don't. A line that ends at another one joins it.
   - The same name is the same net, wherever it stands: VCC, +5V, GND. All ground symbols are net 0.
3. **Which way round.**
   - LED and diode: the current goes the way the triangle points. Its flat side is A, the bar is K.
   - Capacitor: the side with the + is plus, the curved plate is minus. Two straight lines without a + are a ceramic one.
   - Transistor: the arrow is at E. Pointing out: NPN. Pointing in: PNP.
   - Battery: the long line is plus.
4. **Values.** 4k7 is 4.7k. 104 on a capacitor is 100nF, 10 alone beside an electrolytic one is 10uF. M is a million for a resistor, so write Meg.
5. **Chips.** The numbers beside the lines are the numbers of the legs, and a symbol shows them in any order. Without numbers, take them from the datasheet of exactly this chip, and say so.
6. **Look again** at what changes the circuit: each crossing, each dot, each value that could be another one (1k or 1.1k, 47 or 4.7, n or u). Zoom in if you can.

Then show the user the table. Mark what is uncertain and ask about it in one message, but only about what changes the circuit. If nobody can answer now, go on with your assumption.

## netlist: Write it down and build it

Write the netlist as a file in the project folder, such as circuit.cir, and import it. One line for each part: its name, the nets at its pins, its value. The first line is the title.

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
| D | A, K. With LED and a colour as its value, or the name of the diode |
| Q | C, B, E, and what is printed on it, such as 2N2222. Else NPN or PNP |
| M | D, G, S, and what is printed on it, such as IRLZ44N |
| V | plus, minus, and the volts: a power supply |
| X | all legs of a chip **from leg 1 on**, each as name:net. A leg that isn't used gets a net of its own, such as NC1 |

X also takes any part that Hardwire knows, by its type, with its pins by name in any order and its settings behind it. find("part:") lists the types, and find("part:ssd1306") the pins:

```
XMCU 3V3:3V3 GND:0 D2:BTN D4:SDA D5:SCL xiao-esp32-c3
XOLED VCC:3V3 GND:0 SDA:SDA SCL:SCL ssd1306 size=128x64
XS1 BTN 0 button
XRV1 GND:0 OUT:POT VCC:3V3 potentiometer value=10k
XBAT +:VCC -:0 battery size=9V
```

Then `run("wiring", {"import_file": "circuit.cir"})`.

## check: Before anybody builds it

- **problems** is what is wrong with the circuit: an LED the wrong way round, one without a resistor, 5 V at a 3.3 V pin. Look at the picture again first. If you misread it, correct the file and import it again. If the drawing itself is wrong, tell the user what, why, and how you would change it. Don't change it without a word.
- **equivalence** compares the breadboard with your netlist, hole by hole. ok means that Hardwire has built what you wrote. It doesn't mean that you have read the picture correctly, so never say that the picture is verified.
- **review_items** is what nobody can know from a drawing. Give each of them to the user.
- Compare your table with the plan once more: as many parts as symbols, and every value.
- Small changes afterwards go with add and remove of wiring. An import replaces the whole plan, and with it such changes.
- Tell the user what to do first: open the Build Guide, put the parts in and then the wires, and connect the power at the very end.

## photo: Look over a real breadboard in a photo (advice only)

A user shows a photo of what they have built so far and asks whether it looks right. Read the plan with run("wiring") and compare.

**This is advice, never a proof.** A photo hides what is under a part, where a leg really sits, and a loose contact. So say "this looks off" or "I can't see that", never "this is correct" or "you can switch it on". Ask for a sharp photo from straight above, in daylight, with the numbers of the columns in view.

Look for what people get wrong most often, in this order:

1. **Power first.** Is + on the red rail and - on the blue one? Are both halves of the board supplied? On many long breadboards the rails are split in the middle: a gap in the printed line means that a bridge is missing.
2. **Chips.** The notch or the dot has to be where the plan has it, and the chip has to stand across the gap.
3. **Which way round.** The stripe of an electrolytic capacitor is its minus. The ring of a diode is K. The flat side and the short leg of an LED are C. The flat side of a transistor looks where the plan says.
4. **Off by one.** Count the columns from the nearest printed number, for each leg and each end of a wire. This is the most common mistake, and the hardest to see.
5. **Missing or extra wires.** Go through the wires of the plan one after the other, and name those that you can't find.
6. Two legs of one part in the same strip, or bare legs that touch each other.

Answer with a short list: what looks off and where (hole and part), how certain you are, and what to measure: without power, with a multimeter on continuity, between two named holes. If something at the power looks off, say first: don't connect it yet.
