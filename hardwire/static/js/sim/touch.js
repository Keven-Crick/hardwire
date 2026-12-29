// Touch panels. set([x, y]) puts a finger on the glass, or moves it, and set(null) lifts it. x and y are pixels of the glass as seen from the front,
// with the first row of the display on top. A touch panel doesn't turn with the picture, so a program has to turn what it reads.
import { I2cChip } from './i2c-chip.js';

// ---- XPT2046: resistive, on SPI --------------------------------------------------------------

// It measures voltages, 12 bits each. Which ones belong to the edges of the glass differs from module to module, so programs calibrate it.
const [ACROSS, DOWN] = [[3850, 270], [200, 3700]];

class Xpt2046 {
  finger = null;
  out = 0; // 16 bits that it sends next
  power = 0; // the last two bits of a command. An odd number switches T_IRQ off

  constructor(size) {
    this.size = size;
  }

  attach(board, { T_CLK, T_CS, T_DIN, T_DO, T_IRQ }) {
    board.pull(T_IRQ, true);
    this.tell = () => board.drive(T_IRQ, this.finger && !(this.power & 1) ? false : null);
    board.spi({ SCK: T_CLK, MOSI: T_DIN, MISO: T_DO, CS: T_CS }, this);
  }

  set(finger) {
    this.finger = finger;
    this.tell();
  }

  select() {
    this.out = 0;
  }

  // A byte with its top bit set asks for a measurement. The answer follows one clock later, and the next question can come with its last bits.
  write(byte) {
    if (!(byte & 0x80)) return;
    const value = this.measure((byte >> 4) & 7);
    this.out = byte & 8 ? (value >> 4) << 7 : value << 3;
    this.power = byte & 3;
    this.tell();
  }

  read() {
    const byte = this.out >> 8;
    this.out = (this.out << 8) & 0xff00;
    return byte;
  }

  measure(channel) {
    const { finger, size } = this;
    const along = ([from, to], axis) => Math.round(from + ((to - from) * finger[axis]) / (size[axis] - 1));
    if (channel === 5) return finger ? along(ACROSS, 0) : 0;
    if (channel === 1) return finger ? along(DOWN, 1) : 4095;
    if (channel === 3) return finger ? 900 : 0; // the pressure, measured in two places
    if (channel === 4) return finger ? 2600 : 4095;
    return 0;
  }
}

// ---- Capacitive, on I2C -----------------------------------------------------------------------

// FocalTech and Hynitron use the same registers: a gesture, the number of fingers, and for each one what it does and where it is.
// ids: what it says about itself, register by register. mode: the register in which 0 makes INT stay low as long as the finger is there.
const CAPACITIVE = {
  ft3168: { address: 0x38, mode: 0xa4, ids: { 0xa4: 1 } },
  ft6336: { address: 0x38, mode: 0xa4, ids: { 0x80: 22, 0x88: 14, 0xa1: 0x30, 0xa3: 0x64, 0xa4: 1, 0xa6: 2, 0xa8: 0x11 } },
  cst816s: { address: 0x15, gestures: true, ids: { 0xa7: 0xb4, 0xa9: 1, 0xed: 10, 0xee: 1, 0xfa: 0x60 } },
  cst820: { address: 0x15, gestures: true, ids: { 0xa7: 0xb7, 0xa9: 1, 0xed: 10, 0xee: 1, 0xfa: 0x60 } },
};
const [EVERY, PULSE] = [10e6, 1e6]; // ns between two reports, and how long INT is low
const [DOWN_NOW, GONE, STILL] = [0x00, 0x40, 0x80];
const GESTURES = { up: 1, down: 2, left: 3, right: 4, click: 5, long: 12 };

// It reports a finger when it comes and when it goes, and again and again in between.
class Capacitive extends I2cChip {
  finger = null;
  turn = 0; // counts the times that a finger came or went

  constructor(chip) {
    super();
    Object.assign(this, CAPACITIVE[chip]);
    for (const [register, value] of Object.entries(this.ids)) this.values[register] = value;
  }

  attach(board, { T_SDA, T_SCL, T_INT, T_RST }) {
    this.board = board;
    this.pin = T_INT;
    for (const end of [T_SDA, T_SCL, T_INT, T_RST]) board.pull(end, true);
    board.i2c(T_SDA, T_SCL, this);
  }

  set(finger) {
    const was = this.finger;
    this.finger = finger;
    if (!finger === !was) return; // it has moved, and the next report says so
    this.report(finger, was);
    this.signal(++this.turn);
  }

  signal(turn) {
    const { board, pin } = this;
    const holds = !!this.mode && this.values[this.mode] === 0;
    board.drive(pin, this.finger || !holds ? false : null);
    if (!holds) board.later(PULSE, () => board.drive(pin, null));
    if (!this.finger) return;
    board.later(EVERY, () => {
      if (turn !== this.turn) return;
      this.report(this.finger, this.finger);
      this.signal(turn);
    });
  }

  report(finger, was) {
    const { values } = this;
    const [x, y] = finger ?? was;
    values[1] = this.gestures ? this.gesture(finger, was) : 0;
    values[2] = finger ? 1 : 0;
    values[3] = (finger ? (was ? STILL : DOWN_NOW) : GONE) | (x >> 8);
    values[4] = x & 0xff;
    values[5] = y >> 8;
    values[6] = y & 0xff;
  }

  // Said once, when the finger is gone, or while it stays for a second without moving.
  gesture(finger, was) {
    const now = this.board.nanos;
    if (finger && !was) this.from = { finger, now };
    const { from } = this;
    const [dx, dy] = (finger ?? was).map((v, i) => v - from.finger[i]);
    const far = Math.max(Math.abs(dx), Math.abs(dy));
    if (far < 30) return now - from.now > 1e9 ? GESTURES.long : finger ? 0 : GESTURES.click;
    if (finger) return 0;
    return Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? GESTURES.left : GESTURES.right) : dy < 0 ? GESTURES.up : GESTURES.down;
  }
}

// size: columns and rows of the glass
export const touchPanel = (chip, size) => (chip === 'xpt2046' ? new Xpt2046(size) : new Capacitive(chip));
