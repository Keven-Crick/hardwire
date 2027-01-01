// Monochrome OLEDs with an SSD1306 or one of its relatives, on I2C or SPI.
import { numbers } from './glass.js';

// Commands that are followed by other bytes, and how many.
const BASIC = { 0x81: 1, 0xa8: 1, 0xad: 1, 0xd3: 1, 0xd5: 1, 0xd9: 1, 0xda: 1, 0xdb: 1 };
const FULL = { ...BASIC, 0x20: 1, 0x21: 2, 0x22: 2, 0x26: 6, 0x27: 6, 0x29: 5, 0x2a: 5, 0x8d: 1, 0xa3: 2, 0xfd: 1 };

// columns: how many the memory has. at: the one in which the glass begins.
export const OLEDS = {
  ssd1306: { columns: 128, at: 0, args: FULL },
  sh1106: { columns: 132, at: 2, args: BASIC }, // can only write page by page
};

const [WHITE, BLUE, YELLOW, GREEN] = [[214, 232, 255], [84, 170, 255], [255, 214, 64], [110, 255, 140]];

export class Oled {
  used = false; // has the firmware talked to it yet
  dirty = false;
  isOn = true;
  onpicture = () => {}; // a whole picture has come in

  constructor({ type, size, address, color }) {
    Object.assign(this, OLEDS[type]);
    [this.width, this.height] = numbers(size);
    this.itsAddress = Number(address);
    this.colorAt = (y) => (color === 'white' ? WHITE : color === 'green' ? GREEN : color === 'yellow-blue' && y < 16 ? YELLOW : BLUE); // two strips of glass
    this.ram = new Uint8Array(this.columns * 8);
    this.reset();
  }

  // Without power it doesn't answer.
  get address() {
    return this.isOn ? this.itsAddress : null;
  }

  // And then it forgets its picture and all that the firmware has set.
  power(isOn) {
    if (isOn === this.isOn) return;
    this.isOn = isOn;
    this.ram.fill(0);
    this.reset();
  }

  // OFF: a transistor gives it power only while this pin is low.
  attach(board, { SDA, SCL, SCK, MOSI, CS, DC, RST, OFF }) {
    board.watch(RST, (level) => level || this.reset());
    if (OFF) {
      const tell = () => this.power(board.strong(OFF) === false); // a pin that nobody drives leaves it off
      board.watchDrive(OFF, tell);
      tell();
    }
    if (SDA) {
      board.pull(SDA, true);
      board.pull(SCL, true);
      board.i2c(SDA, SCL, this);
      return;
    }
    const dc = board.end(DC);
    board.spi({ SCK, MOSI, CS }, { write: (byte) => this.isOn && (dc.line ? this.pixels(byte) : this.command(byte)) });
  }

  reset() {
    this.on = this.invert = this.allOn = this.remap = this.flip = false;
    this.contrast = 0x7f;
    this.startLine = this.offset = this.col = this.page = 0;
    this.mode = 2; // 0 horizontal, 1 vertical, 2 page addressing
    this.cols = [0, 127];
    this.pages = [0, 7];
    this.control = this.pending = null;
    this.dirty = this.used;
  }

  // An I2C write starts with a control byte that says whether commands or pixels follow.
  start() {
    this.used = true;
    this.control = null;
  }

  write(byte) {
    if (this.control === null) {
      this.control = byte;
      return;
    }
    if (this.control & 0x40) this.pixels(byte);
    else this.command(byte);
    if (this.control & 0x80) this.control = null;
  }

  pixels(byte) {
    const { cols, pages, columns } = this;
    if (this.col < columns) this.ram[this.page * columns + this.col] = byte;
    this.dirty = true;
    if (this.mode === 2) {
      if (++this.col === this.at + this.width && this.page === (this.height >> 3) - 1) this.onpicture();
      this.col %= columns;
    } else if (this.mode === 0) {
      if (this.col++ < cols[1]) return;
      this.col = cols[0];
      if (this.page++ < pages[1]) return;
      this.page = pages[0];
      this.onpicture();
    } else {
      if (this.page++ < pages[1]) return;
      this.page = pages[0];
      if (this.col++ < cols[1]) return;
      this.col = cols[0];
      this.onpicture();
    }
  }

  command(byte) {
    this.used = true;
    if (this.pending) {
      const { op, args } = this.pending;
      args.push(byte);
      if (args.length < this.args[op]) return;
      this.pending = null;
      this.apply(op, args);
    } else if (this.args[byte]) {
      this.pending = { op: byte, args: [] };
    } else {
      this.apply(byte, []);
    }
  }

  apply(op, args) {
    this.dirty = true;
    if (op <= 0x0f) this.col = (this.col & 0xf0) | op;
    else if (op <= 0x1f) this.col = (this.col & 0x0f) | ((op & 15) << 4);
    else if (op >= 0x40 && op <= 0x7f) this.startLine = op & 63;
    else if (op >= 0xb0 && op <= 0xb7) this.page = op & 7;
    else if (op === 0x20 && args.length) this.mode = Math.min(args[0] & 3, 2);
    else if (op === 0x21) [this.cols, this.col] = [args.map((v) => v & 127), args[0] & 127];
    else if (op === 0x22) [this.pages, this.page] = [args.map((v) => v & 7), args[0] & 7];
    else if (op === 0x81) this.contrast = args[0];
    else if (op === 0xa0 || op === 0xa1) this.remap = op === 0xa1;
    else if (op === 0xa4 || op === 0xa5) this.allOn = op === 0xa5;
    else if (op === 0xa6 || op === 0xa7) this.invert = op === 0xa7;
    else if (op === 0xae || op === 0xaf) this.on = op === 0xaf;
    else if (op >= 0xc0 && op <= 0xcf) this.flip = op >= 0xc8;
    else if (op === 0xd3) this.offset = args[0] & 63;
  }

  // The glass, held so that the picture is upright. Remap and flip together turn it by half a turn, which is what
  // you would do with the module. One without the other gives a mirror image, and then it shows one.
  look() {
    if (!this.dirty) return undefined;
    this.dirty = false;
    const { width, height, ram, columns } = this;
    const image = new Uint8ClampedArray(width * height * 4);
    const isMirrored = this.remap !== this.flip;
    const level = 0.45 + (0.55 * this.contrast) / 255;
    for (let y = 0, i = 0; y < height; y++) {
      const row = (y + this.startLine + this.offset) & 63;
      const [r, g, b] = this.colorAt(y);
      for (let x = 0; x < width; x++, i += 4) {
        const bit = (ram[(row >> 3) * columns + this.at + (isMirrored ? width - 1 - x : x)] >> (row & 7)) & 1;
        if (this.on && (this.allOn || !!bit !== this.invert)) {
          image[i] = r * level;
          image[i + 1] = g * level;
          image[i + 2] = b * level;
        }
        image[i + 3] = 255;
      }
    }
    return { image, w: width, h: height };
  }
}
