// Chips on I2C that switch other things on a board: a power supply, or outputs for which the processor has no pins left. On some boards the display stays dark
// or in reset until the program has set them up.
import { I2cChip } from './i2c-chip.js';

// starts: what is in its registers after power on, such as the number by which a program recognises the chip. wires: which bit of which register sets each wire
// on the board. input: the register whose same bit makes this pin an input, and then a resistor in the chip pulls it high. volts: the register that sets how
// bright a light on it is. It counts in steps of 0.1 V from 0.5 V on, and the lamps begin to glow at 2.2 V.
export class I2cSwitches extends I2cChip {
  constructor({ address, starts, wires = {} }) {
    super();
    this.address = Number(address);
    this.wires = Object.entries(wires);
    for (const [register, value] of Object.entries(starts)) this.values[register] = value;
  }

  attach(board, { SDA, SCL }) {
    board.pull(SDA, true);
    board.pull(SCL, true);
    board.i2c(SDA, SCL, this);
    this.board = board;
    this.tell();
  }

  put(register, byte) {
    super.put(register, byte);
    this.tell();
  }

  tell() {
    const { board, values } = this;
    for (const [name, { register, bit, input, volts }] of this.wires) {
      const isHigh = ((values[register] | (input === undefined ? 0 : values[input])) >> bit) & 1;
      board.feed(name, !!isHigh, volts && { share: Math.min(Math.max((values[volts] - 17) / 11, 0), 1) });
    }
  }
}
