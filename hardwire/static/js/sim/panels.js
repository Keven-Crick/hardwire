// Colour displays. One class for all controllers that take the commands of MIPI DCS, which is nearly every one there is. What differs between
// them is in the table.
//
// The memory of a controller is often larger than the glass, and each module has its glass mounted in its own way. So a wrong colour, a shifted
// or a mirrored picture come out here as on the real one: the program has to set up the controller for the module that it has.
import { Backlight, edges, numbers, seen } from './glass.js';
import { touchPanel } from './touch.js';

// ram: columns and rows of the memory. at: the column and row in which the glass begins. mirrored: the glass shows the memory as a mirror image.
// inverted: it needs inversion on for true colours. bgr: its colours are in the order blue, green, red. turns: the command whose second byte
// turns the glass around, 0x20 left and right, 0x40 top and bottom. swaps: the command whose second byte can say that the low byte of a pixel comes
// first. corner: the radius of its corners in pixels. id: the answer to 0x04, id4 to 0xd3.
// glows: no backlight, each pixel makes its own light. blocks: it only keeps whole blocks of 2x2 pixels, see keep(). flips: the lowest two bits of MADCTL
// turn the glass around, too. touch: the chip of its touch panel. bits: what COLMOD says, where that is not as usual.
const ROUND = { ram: [240, 240], mirrored: true, inverted: true, bgr: true, turns: 0xb6, corner: 120, id: 0x009a01 };
const SMALL = {
  id: 0x7c89f0,
  sizes: {
    '128x160': { ram: [128, 160] }, // black tab
    '80x160': { ram: [132, 162], at: [26, 1], bgr: true, inverted: true },
  },
};
export const PANELS = {
  st7735: SMALL,
  'st7735-large': SMALL,
  st7789: { ram: [240, 320], inverted: true, swaps: 0xb0, id: 0x858552, sizes: { '170x320': { at: [35, 0] }, '172x320': { at: [34, 0] }, '135x240': { at: [52, 40] } } },
  ili9341: { ram: [240, 320], mirrored: true, bgr: true, turns: 0xb6, touch: 'xpt2046', id4: 0x9341 },
  ili9342c: { ram: [320, 240], inverted: true, bgr: true, turns: 0xb6, id: 0xe30000 },
  gc9a01: ROUND,
  'gc9a01-touch': { ...ROUND, touch: 'cst816s' },
  gc9107: { ram: [128, 160], at: [0, 32], bgr: true, id: 0x009107 }, // as M5's library for the AtomS3 has it
  rm690b0: { glows: true, blocks: true, flips: true, sizes: { '450x600': { ram: [466, 600], at: [16, 0] } } },
  co5300: {
    glows: true, blocks: true, flips: true,
    sizes: {
      '368x448': { ram: [384, 448], at: [16, 0], corner: 60 },
      '466x466': { ram: [472, 466], at: [6, 0], corner: 233 },
    },
  },
  st77916: { ram: [360, 360], inverted: true, corner: 180, id: 0x0004fe },
  st77922: { ram: [320, 480], inverted: true, bits: { 1: 16, 2: 18, 3: 24 } },
};

// All that the table says about one display. glass: what is different on this board, in the same words.
export function panelOf({ type, size, glass }) {
  const { sizes, ...common } = PANELS[type];
  return { at: [0, 0], ...common, ...sizes?.[size], ...glass };
}

// Has it a touch panel that is wired up?
export const takesTouch = (spec) => spec.type in PANELS && !!panelOf(spec).touch && !!(spec.pins.T_CS || spec.pins.T_SDA);

const [MY, MX, MV, BGR] = [0x80, 0x40, 0x20, 0x08]; // bits of MADCTL

// Each 16-bit colour as a pixel of a canvas, which has red in its lowest byte.
const WIDE = Uint32Array.from({ length: 65536 }, (_, v) => {
  const [r, g, b] = [(v >> 11) & 31, (v >> 5) & 63, v & 31];
  return (0xff000000 | (((b << 3) | (b >> 2)) << 16) | (((g << 2) | (g >> 4)) << 8) | (r << 3) | (r >> 2)) >>> 0;
});
const swap = (v) => ((v & 0xff) << 8) | (v >> 8);

// Bits per pixel -> how many bytes make up one, or several, and what they are.
const FORMATS = {
  3: { bytes: 1, colors: (v) => [v >> 3, v].map((c) => 0xff000000 | (c & 1 ? 0xff0000 : 0) | (c & 2 ? 0xff00 : 0) | (c & 4 ? 0xff : 0)) },
  12: { bytes: 3, colors: (v) => [v >> 12, v].map((c) => 0xff000000 | ((c & 0x00f) * 0x110000) | ((c & 0x0f0) * 0x110) | (((c >> 8) & 15) * 0x11)) },
  16: { bytes: 2, colors: (v) => [WIDE[v]] },
  18: { bytes: 3, colors: (v) => [0xff000000 | ((v & 0xfc) << 16) | ((v & 0xc0) << 10) | (v & 0xfc00) | ((v & 0xc000) >> 6) | ((v >> 16) & 0xfc) | ((v >> 22) & 3)] },
  24: { bytes: 3, colors: (v) => [0xff000000 | ((v & 0xff) << 16) | (v & 0xff00) | ((v >> 16) & 0xff)] },
};
const BITS = { 1: 3, 3: 12, 5: 16, 6: 18, 7: 24 }; // what COLMOD says

export class Panel {
  used = false; // has the program talked to it yet
  dirty = false;
  isOn = true;
  onpicture = () => {}; // a whole picture has come in, or the last piece of one
  held = null; // since when a picture is only half there

  constructor(spec) {
    Object.assign(this, panelOf(spec));
    if (takesTouch(spec)) this.fingers = touchPanel(this.touch, numbers(spec.size));
    [this.width, this.height] = numbers(spec.size);
    this.memory = new Uint32Array(this.ram[0] * this.ram[1]);
    this.reset();
  }

  // Without power it is dark, and it forgets its picture and all that the program has set. Its touch panel feels nothing then and doesn't answer.
  power(isOn) {
    if (isOn === this.isOn) return;
    this.isOn = isOn;
    this.memory.fill(0);
    this.reset();
    if (!this.fingers) return;
    if (!isOn) this.fingers.set(null);
    [this.fingers.address, this.lent] = [this.lent ?? null, this.fingers.address];
  }

  // Without a wire the light of most modules is on.
  attach(board, pins) {
    if (!this.glows) this.backlight = new Backlight(board, pins.BL ?? 'VCC');
    for (const wire of [pins.RST, pins.PWR]) board.watch(wire, (level) => level || this.reset());
    const [dc, rst, power, { CS }] = [board.end(pins.DC), board.end(pins.RST), board.end(pins.PWR), pins];
    const isOff = () => !this.isOn || rst.line === false || power.line === false;
    const panel = this;
    const link = {
      write: (byte) => isOff() || (dc.line ? this.data(byte) : this.command(byte)),
      block: (bytes) => isOff() || (dc.line ? this.block(bytes) : bytes.forEach((byte) => this.command(byte))),
      read: () => this.read(),
      get answer() {
        return panel.answer;
      },
    };
    if (pins.WR) board.parallel({ WR: pins.WR, CS, D: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => pins[`D${i}`]) }, link);
    else if (pins.D3) board.spi({ SCK: pins.SCK, CS, MOSI: pins.D0, MISO: pins.D1, D2: pins.D2, D3: pins.D3 }, this.headed(isOff));
    else board.spi({ SCK: pins.SCK, MOSI: pins.MOSI, MISO: pins.MISO, CS }, link);
    this.fingers?.attach(board, pins);
  }

  // On four data lines no wire tells commands from data. There each transfer begins with four bytes, and the third is the command. What it is
  // about follows on one line, or on four if the first byte says so.
  headed(isOff) {
    let count = 0;
    const link = {
      lines: 1,
      select: () => ([count, link.lines] = [0, 1]),
      write: (byte) => {
        if (isOff()) return;
        if (count > 3) return this.data(byte);
        if (count === 0) link.fast = byte === 0x32;
        if (count === 2) this.command(byte);
        if (++count === 4 && link.fast) link.lines = 4;
      },
      block: (bytes) => {
        if (isOff()) return;
        let i = 0;
        while (count < 4 && i < bytes.length) link.write(bytes[i++]);
        if (i < bytes.length) this.block(i ? bytes.subarray(i) : bytes);
      },
      read: () => (count > 3 ? this.read() : null),
    };
    return link;
  }

  reset() {
    const [columns, rows] = this.ram;
    this.on = false;
    this.asleep = true;
    this.invert = false;
    this.turned = 0;
    this.level = 255;
    this.isLittle = false;
    this.op = 0;
    this.args = [];
    this.answer = null;
    this.isDrawing = false;
    this.have = this.word = 0; // bytes of the pixel that is coming in
    this.x = [0, columns - 1]; // the window that is being drawn, and where in it the next pixel goes
    this.y = [0, rows - 1];
    this.keep();
    this.cx = this.cy = 0;
    this.scroll = [0, rows, 0]; // the first row of the part that scrolls, how many it has, and which one it begins with
    this.format = FORMATS[16];
    this.direct(0);
    this.dirty = this.used;
  }

  // ---- What the program sends --------------------------------------------------------------

  command(op) {
    this.used = this.dirty = true;
    this.op = op;
    this.args.length = this.have = 0;
    this.answer = ANSWERS[op]?.(this) ?? null;
    this.isDrawing = op === 0x2c || op === 0x3c;
    if (op === 0x2c || op === 0x2e) [this.cx, this.cy] = [this.x[0], this.y[0]];
    else if (op === 0x01) this.reset();
    else if (op === 0x10 || op === 0x11) this.asleep = op === 0x10;
    else if (op === 0x20 || op === 0x21) this.invert = op === 0x21;
    else if (op === 0x28 || op === 0x29) this.on = op === 0x29;
  }

  data(byte) {
    if (this.isDrawing) {
      this.word = (this.word << 8) | byte;
      if (++this.have < this.format.bytes) return;
      const word = this.word & 0xffffff;
      this.have = this.word = 0;
      if (this.format === FORMATS[16]) this.plot(WIDE[this.isLittle ? swap(word) : word]);
      else for (const color of this.format.colors(word)) this.plot(color);
      return;
    }
    const { args, op } = this;
    if (args.length > 5) return; // none of these commands has more, but with DC on the wrong pin whole pictures end up here
    args.push(byte);
    const n = args.length;
    if ((op === 0x2a || op === 0x2b) && n === 4) this.window(op === 0x2a ? 'x' : 'y');
    else if (op === 0x36 && n === 1) this.direct(byte);
    else if (op === 0x3a && n === 1) this.format = FORMATS[(this.bits ?? BITS)[byte & 7] ?? 16];
    else if (op === 0x33 && n === 6) this.scroll = [(args[0] << 8) | args[1], (args[2] << 8) | args[3], this.scroll[2]];
    else if (op === 0x37 && n === 2) this.scroll[2] = (args[0] << 8) | args[1];
    else if (op === 0x51 && n === 1) this.level = byte;
    else if (op === this.swaps && n === 2) this.isLittle = !!(byte & 8);
    else if (op === this.turns && n === 2) {
      this.turned = byte & 0x60;
      this.direct(this.madctl);
    }
    else return;
    this.dirty = true;
  }

  window(axis) {
    const [a, b, c, d] = this.args;
    this[axis] = [(a << 8) | b, (c << 8) | d];
    this.keep();
  }

  // Which part of the window gets into the memory. A CO5300 only takes whole blocks of 2x2 pixels that begin at an even column and row, and forgets the
  // rest, as photos in Arduino_GFX's issue 798 show. So a line that is one pixel thin never appears. A program that draws all of a picture in its own
  // memory first doesn't notice.
  keep() {
    const { x, y, blocks } = this;
    this.kept = [x, y].flatMap(([first, last]) => (blocks ? [(first + 1) & ~1, ((last + 1) & ~1) - 1] : [first, last]));
  }

  // Many bytes at once. Pixels of 16 bits go straight into the memory, row by row.
  block(bytes) {
    let i = 0;
    while (i < bytes.length && (!this.isDrawing || this.have || this.format !== FORMATS[16])) this.data(bytes[i++]);
    const { memory, dx } = this;
    const [high, low] = this.isLittle ? [1, 0] : [0, 1];
    for (let left = (bytes.length - i) >> 1; left > 0; ) {
      const run = Math.max(1, Math.min(left, this.x[1] - this.cx + 1));
      const [x0, x1, y0, y1] = this.kept;
      const first = Math.max(0, x0 - this.cx); // of these pixels, those from the first to the last one get into the memory
      const last = this.cy >= y0 && this.cy <= y1 && this.cy < this.lines ? Math.min(run, x1 + 1 - this.cx, this.across - this.cx) : 0;
      let to = this.base + (this.cx + first) * dx + this.cy * this.dy;
      for (let from = i + first * 2, end = i + last * 2; from < end; from += 2, to += dx) memory[to] = WIDE[(bytes[from + high] << 8) | bytes[from + low]];
      i += run * 2;
      left -= run;
      this.#go(run);
    }
    if (i < bytes.length) this.data(bytes[i]);
  }

  plot(color) {
    const { cx, cy, kept: [x0, x1, y0, y1] } = this;
    if (cx < this.across && cy < this.lines && cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) this.memory[this.base + cx * this.dx + cy * this.dy] = color;
    this.#go(1);
  }

  #go(pixels) {
    this.dirty = true;
    this.cx += pixels;
    if (this.cx <= this.x[1]) return;
    this.cx = this.x[0];
    if (this.cy++ < this.y[1]) return;
    this.cy = this.y[0];
    const [wide, high] = [this.x[1] - this.x[0] + 1, this.y[1] - this.y[0] + 1];
    if (2 * wide * high > this.width * this.height || (this.y[1] >= this.last && 2 * wide > this.across)) this.onpicture();
  }

  // MADCTL says how the x and y of the program map to the memory. Kept as the place of its (0, 0) and the steps from there along x and y. last is the
  // lowest line of the program that the glass shows.
  direct(madctl) {
    const [columns, rows] = this.ram;
    this.madctl = madctl;
    const [col, row] = [madctl & MX ? -1 : 1, madctl & MY ? -columns : columns];
    this.base = (madctl & MX ? columns - 1 : 0) + (madctl & MY ? (rows - 1) * columns : 0);
    [this.dx, this.dy, this.across, this.lines] = madctl & MV ? [row, col, rows, columns] : [col, row, columns, rows];
    const axis = madctl & MV ? 0 : 1;
    const line = this.layout()[axis ? 'rows' : 'cols'].at(-1);
    this.last = madctl & (axis ? MY : MX) ? this.ram[axis] - 1 - line : line;
  }

  // The next byte that it answers, or null. Pixels are read as three bytes.
  read() {
    const { answer } = this;
    if (this.op === 0x2e && !answer.length) {
      const inside = this.cx < this.across && this.cy < this.lines;
      const v = inside ? this.memory[this.base + this.cx * this.dx + this.cy * this.dy] : 0;
      answer.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff);
      this.#go(1);
    }
    return answer?.shift() ?? null;
  }

  // ---- What there is to see ----------------------------------------------------------------

  // Which columns and rows of the memory the glass shows, in the order of the picture. The picture is held so that it is upright for the program.
  // If the program has set up the controller so that the glass gives a mirror image, this is one too.
  layout() {
    const { ram, at, madctl, turned } = this;
    const back = [turned & 0x20 || (this.flips && madctl & 2), turned & 0x40 || (this.flips && madctl & 1)].map(Boolean);
    const [cols, rows] = [this.width, this.height].map((n, axis) => {
      const first = back[axis] ? ram[axis] - at[axis] - n : at[axis];
      const isDown = madctl & (axis ? MY : MX);
      return Int32Array.from({ length: n }, (_, i) => first + (isDown ? n - 1 - i : i));
    });
    const isTurned = !!(madctl & MV);
    const flips = [madctl & MX, madctl & MY, isTurned, ...back, this.mirrored].filter(Boolean).length;
    if (flips & 1) (isTurned ? rows : cols).reverse();
    return { cols, rows, isTurned, back };
  }

  // Puts a finger on the picture, at a share of its width and height, or lifts it (null).
  set(place) {
    if (!place) return this.fingers?.set(null);
    const { ram, at, width, height, mirrored, touchMirror } = this;
    const { cols, rows, isTurned, back } = this.layout();
    const [col, row] = [cols, rows].map((list, axis) => list[Math.max(0, Math.min(list.length - 1, Math.floor(place[isTurned ? 1 - axis : axis] * list.length)))]);
    const x = (back[0] ? ram[0] - 1 - col : col) - at[0];
    const y = (back[1] ? ram[1] - 1 - row : row) - at[1];
    const fx = !!mirrored !== !!touchMirror?.[0] ? width - 1 - x : x;
    const fy = touchMirror?.[1] ? height - 1 - y : y;
    this.fingers?.set([fx, fy]);
  }

  // Rows of the memory after hardware scrolling.
  #scrolled(row) {
    const [top, count, start] = this.scroll;
    return count > 0 && row >= top && row < top + count ? top + ((((row - 2 * top + start) % count) + count) % count) : row;
  }

  look(at) {
    const isLit = this.backlight?.changed(at);
    if (!this.dirty && !isLit) return undefined;
    // A picture that is still coming in is shown when it is complete, or in pieces if that takes long.
    if (this.isDrawing && (this.cx !== this.x[0] || this.cy !== this.y[0])) {
      this.held ??= at;
      if (at - this.held < 50e6 && at >= this.held) return undefined;
    }
    this.held = null;
    this.dirty = false;

    const { memory } = this;
    const { cols, rows, isTurned } = this.layout();
    const lines = rows.map((row) => this.#scrolled(row) * this.ram[0]);
    const [along, across] = isTurned ? [lines, cols] : [cols, lines];
    const [w, h] = [along.length, across.length];
    const pixels = new Uint32Array(w * h);
    const rim = this.corner && edges(w, h, this.corner);
    if (rim) pixels.fill(0xff000000);
    const light = !this.isOn ? 0 : this.backlight ? this.backlight.level : seen(this.level / 255);
    const isDark = !this.on || this.asleep || !light;
    // Inversion and brightness apply to each colour alike, so there is one table for all.
    const isInverted = this.invert !== !!this.inverted;
    const shade = Uint8Array.from({ length: 256 }, (_, v) => (isDark ? 0 : Math.round((isInverted ? 255 - v : v) * light)));
    const [red, blue] = !!(this.madctl & BGR) === !!this.bgr ? [0, 16] : [16, 0];
    for (let y = 0; y < h; y++) {
      const [line, edge] = [across[y], rim ? rim[y] : 0];
      for (let x = edge, i = y * w + edge; x < w - edge; x++, i++) {
        const v = memory[line + along[x]];
        pixels[i] = 0xff000000 | (shade[(v >> 16) & 0xff] << blue) | (shade[(v >> 8) & 0xff] << 8) | (shade[v & 0xff] << red);
      }
    }
    return { image: new Uint8ClampedArray(pixels.buffer), w, h };
  }
}

const bytes = (value, count) => Array.from({ length: count }, (_, i) => (value >>> (8 * (count - 1 - i))) & 0xff);

// Commands that ask for something. Before an answer of more than eight bits, one clock passes; before some others a whole byte.
const ANSWERS = {
  0x04: ({ id = 0 }) => bytes(id << 7, 4),
  0x0a: (p) => bytes((p.asleep ? 0x08 : 0x98) | (p.on ? 0x04 : 0), 1),
  0x0b: (p) => [p.madctl],
  0x0c: () => [0x55],
  0x0f: () => [0xc0],
  0x2e: () => [0], // one byte that means nothing comes before the pixels
  0xd3: ({ id4 = 0 }) => [0, ...bytes(id4, 3)],
  0xda: ({ id = 0 }) => [(id >> 16) & 0xff],
  0xdb: ({ id = 0 }) => [(id >> 8) & 0xff],
  0xdc: ({ id = 0 }) => [id & 0xff],
};
