# A pocket synthesizer

Codex made this from one request, in four and a half minutes and with a single build, on the virtual Raspberry Pi Pico 2. The program, its test and the
wiring plan are as it left them. This was the request:

> I have a Raspberry Pi Pico 2 and a 3D printer. Build me a pocket synthesizer: a knob picks the note, a button switches between three sounds, a small
> OLED shows the name of the note and its wave, and it plays through an I2S amplifier with a small loudspeaker. Try it on the virtual board and make sure
> that the pitch is right. I would like to print a case for it, too.

It measured the pitch at the virtual loudspeaker: 131 Hz for a C3, 440 Hz for the A4 and 523 Hz for a C5.

**To try it:** start a new agent in this folder, with the virtual Raspberry Pi Pico 2 as its board, and let it flash the program in `PocketSynth`. It needs the
Arduino core `rp2040:rp2040` and the library Adafruit SSD1306, and gets what is missing. Then turn the knob, and click on the loudspeaker to hear it. In the
3D view, *Enclosure* shows the case around it.

Nobody has built it with real parts or printed the case yet.

The [I2S library](https://github.com/earlephilhower/arduino-pico/tree/master/libraries/I2S) that it uses is under the LGPL-2.1 or later. It isn't part of this
folder.
