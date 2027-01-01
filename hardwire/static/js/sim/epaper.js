// E-paper displays with an SSD1680 or an SSD1681.
//
// In such a glass float black and white grains, in some also red ones. A voltage pulls one kind to the front, and there they stay, even without power.
// A change takes a list of pulses, the waveform. The controller has some of its own, and many programs send theirs. They are carried out here pulse by
// pulse, so the flashes, the time and the shades of grey are those of a real one. A program with a wrong waveform gets a wrong picture here too.
import { numbers } from './glass.js';

// columns, rows: of the memory. first: the column in which the glass begins. full: how long its own waveform for a whole new picture takes, in ms.
export const PAPERS = {
  ssd1680: { columns: 176, rows: 296, first: 8, full: 3270 },
  ssd1681: { columns: 200, rows: 200, first: 0, full: 2270 },
};
const [WARM, SMALL, COLORED] = [1460, 360, 14350]; // its others: when it is warm, for small changes, and for a glass with a colour
const [ON, OFF, LOAD] = [96, 140, 5]; // ms to switch the voltages on, to switch them off, and to look up a waveform

// The voltages, by the grains that they bring to the front. On a glass without a colour the third one is a weak pull towards black.
const [NONE, BLACK, WHITE, COLOR] = [0, 1, 2, 3];
// How many ms a voltage needs to bring two thirds of the grains to the front. The first is from a waveform for four greys: there 60 ms turn white into
// light grey, and 160 ms into dark grey. It pulls a little beyond the end, so that they all arrive at some time. After a short refresh for small changes a
// few are still missing, and one sees a trace of the old picture.
const [FAST, WEAK, SLOW] = [150, 450, 1500];
const BEYOND = 0.05;

const PAPER = [222, 221, 211];
const INK = [36, 36, 40];
const COLORS = { red: [176, 38, 36], yellow: [214, 168, 28] };

// ---- Waveforms -----------------------------------------------------------------------------

// ms: how long it takes. pulses(): each as [ms, voltage for case 0, 1, 2, 3]. The case of a pixel is what its bits in the two memories say.
const listed = (pulses) => ({ ms: pulses.reduce((sum, [ms]) => sum + ms, 0), pulses: () => pulses.values() });
const NOTHING = listed([]);

// For a whole new picture: its negative, then all black and all white a few times, then the picture.
function whole(ms) {
  const turns = Math.round((ms - 1300) / 900);
  const flash = [[450, BLACK, BLACK], [450, WHITE, WHITE]];
  return [[300, WHITE, BLACK], ...Array(turns).fill(flash).flat(), [ms - 300 - 900 * turns, BLACK, WHITE]];
}

const both = ([ms, black, white]) => [ms, black, white, black, white]; // the second memory doesn't matter
const plain = (ms) => listed(whole(ms).map(both));
const colored = listed([...whole(4900).map(([ms, black, white]) => [ms, black, white, white, white]), [COLORED - 4900, NONE, NONE, COLOR, COLOR]]);
const small = listed([[SMALL, NONE, WHITE, BLACK, NONE]]); // the second memory has the old picture, and only what differs from it gets a pulse

// One that a program has sent: 12 groups of four phases, A to D. Each phase has a length in frames, a pair of them can repeat, and so can the group.
function sent(table) {
  const groups = Array.from({ length: 12 }, (_, group) => {
    const [a, b, againAB, c, d, againCD, again] = table.subarray(60 + 7 * group);
    const frame = 40 / ((table[144 + (group >> 1)] >> (group & 1 ? 0 : 4)) & 15 || 1); // ms
    const phase = (length, n) => [length * frame, ...[0, 1, 2, 3].map((which) => (table[12 * which + group] >> (6 - 2 * n)) & 3)];
    return { again, pairs: [[againAB, phase(a, 0), phase(b, 1)], [againCD, phase(c, 2), phase(d, 3)]] };
  });
  return {
    ms: groups.reduce((sum, { again, pairs }) => sum + (again + 1) * pairs.reduce((all, [more, [one], [two]]) => all + (more + 1) * (one + two), 0), 0),
    *pulses() {
      for (const { again, pairs } of groups) {
        for (let i = 0; i <= again; i++) for (const [more, one, two] of pairs) for (let k = 0; k <= more && one[0] + two[0]; k++) yield* [one, two];
      }
    },
  };
}

// What pulses do to a share of grains: it becomes share * way[0] + way[1].
function pull(way, to, ms, slowness) {
  const rest = Math.exp(-ms / slowness);
  way[0] *= rest;
  way[1] = way[1] * rest + to * (1 - rest);
}

// ---- The display ---------------------------------------------------------------------------

export class Paper {
  dirty = true;
  onpicture = () => {}; // a new picture is complete
  isOn = true;
  isOld = true; // what it shows was there before the program started
  job = null; // what it is busy with. It takes nothing meanwhile
  running = null; // the pulses that are still to come
  at = 0; // up to when they have been carried out
  shown = 0; // when somebody last looked

  // The glass stands upright. With a size such as 250x122 it lies on its side, as setRotation(1) of GxEPD2 draws.
  constructor({ type, size, color }) {
    Object.assign(this, PAPERS[type]);
    const [w, h] = numbers(size);
    this.isLying = w > h;
    [this.width, this.height] = [Math.min(w, h), Math.max(w, h)];
    this.color = COLORS[color];
    const count = w * h;
    this.white = new Float32Array(count).fill(1); // the share of white grains in front, for each pixel. The rest is black
    this.colored = this.color ? new Float32Array(count) : null; // and of those with a colour, which cover the others
    this.cases = new Uint8Array(count);
    this.bytes = this.columns / 8;
    this.planes = [new Uint8Array(this.bytes * this.rows), new Uint8Array(this.bytes * this.rows)]; // the picture, and red or the old picture
    this.defaults();
  }

  attach(board, { SCK, MOSI, CS, DC, RST, BUSY }) {
    this.board = board;
    this.busy = BUSY;
    board.drive(BUSY, false);
    const [dc, rst] = [board.end(DC), board.end(RST)];
    board.spi({ SCK, MOSI, CS }, { write: (byte) => !this.isOn || rst.line === false || (dc.line ? this.data(byte) : this.command(byte)) });
    board.watch(RST, (level) => level || this.stop());
  }

  // Whatever it is doing ends here, also in the middle of a new picture.
  stop() {
    this.advance(this.board.nanos);
    this.running = this.job = null;
    this.board.drive(this.busy, false);
    this.defaults();
  }

  // Without power it forgets what the program has sent, but what is on the glass stays there.
  power(isOn) {
    if (isOn === this.isOn) return;
    this.isOn = isOn;
    this.stop();
    for (const plane of this.planes) plane.fill(0);
  }

  // The one that was here before the program started over has kept its picture.
  keep(before) {
    if (before?.white?.length === this.white.length && !before.colored === !this.colored) [this.white, this.colored] = [before.white, before.colored];
  }

  defaults() {
    Object.assign(this, {
      op: 0, args: [], entry: 3, x: [0, this.bytes - 1], y: [0, this.rows - 1], cx: 0, cy: 0, last: this.rows - 1, isFlipped: false, uses: 0, isNarrow: false, steps: 0xff, swaps: false,
      isPowered: false, degrees: 127, wave: NOTHING, table: new Uint8Array(153),
    });
  }

  // ---- What the program sends --------------------------------------------------------------

  command(op) {
    if (this.job) return;
    this.op = op;
    this.args = [];
    if (op === 0x12) {
      this.defaults();
      this.wait(1);
    } else if (op === 0x20) this.activate();
  }

  data(byte) {
    if (this.job) return;
    const { op, args } = this;
    if (op === 0x24 || op === 0x26) return this.store(this.planes[op === 0x24 ? 0 : 1], byte);
    if (args.length === this.table.length) return; // no command has more, but with DC on the wrong pin whole pictures end up here
    args.push(byte);
    const n = args.length;
    if (op === 0x01 && n === 2) this.last = ((byte & 1) << 8) | args[0];
    else if (op === 0x01 && n === 3) this.isFlipped = !!(byte & 1);
    else if (op === 0x10 && byte & 3) this.wait(Infinity); // deep sleep, until a reset
    else if (op === 0x11) this.entry = byte;
    else if (op === 0x1a && n === 1) this.degrees = (byte << 24) >> 24;
    else if (op === 0x21 && n === 1) this.uses = byte;
    else if (op === 0x21 && n === 2) this.isNarrow = !!(byte & 0x80);
    else if (op === 0x22) this.steps = byte;
    else if (op === 0x32 && n <= this.table.length) [this.table[n - 1], this.wave] = [byte, null];
    else if (op === 0x37 && n === 6) this.swaps = !!(byte & 0x40);
    else if (op === 0x44 && n === 2) this.x = args.map((v) => v & 63);
    else if (op === 0x45 && n === 4) this.y = [args[0] | ((args[1] & 1) << 8), args[2] | ((args[3] & 1) << 8)];
    else if (op === 0x46 || op === 0x47) this.fill(this.planes[op === 0x47 ? 0 : 1], byte);
    else if (op === 0x4e) this.cx = byte & 63;
    else if (op === 0x4f && n === 2) this.cy = args[0] | ((byte & 1) << 8);
  }

  // Eight pixels. Then the address goes on, to the next one in the row or in the column, and from the end of the window back to its start.
  store(plane, byte) {
    const { entry, x, y } = this;
    if (this.cx < this.bytes && this.cy < this.rows) plane[this.cy * this.bytes + this.cx] = byte;
    const [endsX, endsY] = [this.cx === x[1], this.cy === y[1]];
    const [isX, isY] = entry & 4 ? [endsY, true] : [true, endsX];
    if (isX) this.cx = endsX ? x[0] : (this.cx + (entry & 1 ? 1 : -1)) & 63;
    if (isY) this.cy = endsY ? y[0] : (this.cy + (entry & 2 ? 1 : -1)) & 511;
  }

  // A chequerboard, or all alike if its squares are as large as the memory.
  fill(plane, byte) {
    const high = [8, 16, 32, 64, 128, 256][(byte >> 4) & 7] ?? Infinity;
    const wide = [1, 2, 4, 8, 16][byte & 7] ?? Infinity;
    plane.forEach((_, i) => (plane[i] = -((byte >> 7) ^ ((Math.floor(i / this.bytes / high) + Math.floor((i % this.bytes) / wide)) & 1))));
    this.wait(5);
  }

  wait(ms, done) {
    const { board, busy } = this;
    const job = (this.job = {});
    board.drive(busy, true);
    if (ms === Infinity) return;
    board.later(ms * 1e6, () => {
      if (this.job !== job) return; // there was a reset
      this.job = null;
      done?.();
      board.drive(busy, false);
    });
  }

  // Does what the bits of 0x22 say, from the top one down: switch the voltages on, measure the temperature, look up the waveform for it, carry it out,
  // and switch them off again.
  activate() {
    const { steps, board } = this;
    let ms = 1;
    if (steps & 0x40) [this.isPowered, ms] = [true, ms + ON];
    if (steps & 0x20) this.degrees = 22;
    if (steps & 0x10) [this.wave, ms] = [steps & 8 ? small : this.color ? colored : plain(this.degrees > 60 ? WARM : this.full), ms + LOAD];
    if (steps & 0x04) {
      const wave = (this.wave ??= sent(this.table));
      if (this.isPowered) {
        this.isOld = false;
        this.sort();
        [this.running, this.at, this.until] = [wave.pulses(), board.nanos + ms * 1e6, 0];
      }
      ms += wave.ms;
    }
    if (steps & 0x02) [this.isPowered, ms] = [false, ms + OFF];
    this.wait(ms, () => {
      if (!(steps & 0x04)) return;
      this.advance(board.nanos);
      this.running = null;
      if (steps & 8 && this.swaps) this.planes.reverse();
      this.dirty = true;
      this.onpicture();
    });
  }

  // ---- The glass ---------------------------------------------------------------------------

  // Puts each pixel into its case. Those beyond the last row that the program wants get no voltage, which is case 4.
  sort() {
    const { planes, uses, width, height, bytes, last, cases, isFlipped } = this;
    const [now, other] = [uses & 15, uses >> 4].map((use, i) => (use & 4 ? () => 0 : use & 8 ? (at) => ~planes[i][at] : (at) => planes[i][at]));
    const first = this.isNarrow ? 0 : this.first;
    for (let y = 0, i = 0; y < height; y++) {
      const line = (isFlipped ? last - y : y) * bytes;
      for (let x = first; x < first + width; x++, i++) {
        const [at, bit] = [line + (x >> 3), 7 - (x & 7)];
        cases[i] = y > last ? 4 : (((other(at) >> bit) & 1) << 1) | ((now(at) >> bit) & 1);
      }
    }
  }

  // Carries out the pulses up to this moment. They do the same to all pixels of a case.
  advance(at) {
    if (!this.running || at <= this.at) return;
    const [white, colored] = [0, 1].map(() => Array.from({ length: 5 }, () => [1, 0]));
    while (this.at < at) {
      if (this.at >= this.until) {
        const { value, done } = this.running.next();
        if (done) {
          this.running = null;
          break;
        }
        this.pulse = value;
        this.until = this.at + value[0] * 1e6;
      }
      const end = Math.min(at, this.until);
      const ms = (end - this.at) / 1e6;
      this.at = end;
      for (let which = 0; which < 4; which++) {
        const voltage = this.pulse[1 + which];
        if (voltage === NONE) continue;
        if (voltage === COLOR && this.color) pull(colored[which], 1, ms, SLOW);
        else {
          pull(white[which], voltage === WHITE ? 1 + BEYOND : -BEYOND, ms, voltage === COLOR ? WEAK : FAST);
          pull(colored[which], 0, ms, FAST);
        }
      }
    }
    const { cases } = this;
    for (let i = 0; i < cases.length; i++) {
      const [rest, more] = white[cases[i]];
      this.white[i] = Math.max(0, Math.min(1, this.white[i] * rest + more));
      if (!this.colored) continue;
      const [left, new_] = colored[cases[i]];
      this.colored[i] = this.colored[i] * left + new_;
    }
  }

  look(at) {
    if (this.running && at - this.shown > 40e6) {
      this.advance(at);
      this.dirty = true;
    }
    if (!this.dirty) return undefined;
    this.dirty = false;
    this.shown = at;
    const { width, height, white, colored, color } = this;
    // The size of the picture, and the way on the glass from one of its pixels to the next one, to the right and below.
    const [w, h, from, right, down] = this.isLying ? [height, width, width - 1, width, -1] : [width, height, 0, 1, width];
    const image = new Uint8ClampedArray(w * h * 4);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0, p = from + y * down; x < w; x++, p += right, i += 4) {
        const [bright, covered] = [white[p], colored ? colored[p] : 0];
        for (let c = 0; c < 3; c++) {
          const grey = INK[c] + (PAPER[c] - INK[c]) * bright;
          image[i + c] = covered ? grey + (color[c] - grey) * covered : grey;
        }
        image[i + 3] = 255;
      }
    }
    return { image, w, h, note: this.running ? 'It is changing at this moment' : this.isOld ? 'The program has not used it yet, this was there before' : undefined };
  }
}
