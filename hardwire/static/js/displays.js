// Paints what a display or a NeoPixel part shows onto a canvas. The Virtual Screen shows these canvases, and the 3D view puts
// those of the displays on its models. Agents also get it in words.
import { pixelsOf } from '../netlist.js';

export function paint(canvas, part, look) {
  if (look.image) paintPixels(canvas, look);
  else if (look.dots) paintCharacters(canvas, part, look);
  else if (look.segments) paintDigits(canvas, part, look);
}

// A model can miss a single dot in a picture, and some can't see pictures at all.
export function inWords({ text, image, w, h, note }) {
  if (note) return text ? note : `${inWords({ text, image, w, h })}. ${note}`;
  if (text !== undefined) return text;
  const at = (i) => `#${image.slice(i * 4, i * 4 + 3).reduce((hex, v) => hex + v.toString(16).padStart(2, '0'), '')}`;
  const pixels = new Uint32Array(image.buffer);
  const uses = new Map(); // color -> how many pixels have it
  for (const color of pixels) uses.set(color, (uses.get(color) ?? 0) + 1);
  const [ground, count] = [...uses].reduce((a, b) => (b[1] > a[1] ? b : a));
  const size = `${w}x${h} pixels, ${count === pixels.length ? 'all of them' : 'background'} ${at(pixels.indexOf(ground))}`;
  if (count === pixels.length) return size;
  let [left, top, right, bottom] = [w, h, 0, 0];
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] === ground) continue;
    [left, right] = [Math.min(left, i % w), Math.max(right, i % w)];
    [top, bottom] = [Math.min(top, Math.floor(i / w)), Math.floor(i / w)];
  }
  return `${size}. ${pixels.length - count} differ from it, all between x ${left}, y ${top} and x ${right}, y ${bottom}`;
}

// Sizing a canvas clears it, so only do it when the size is new. A canvas has whole pixels, and would never be as large as 131.99.
function context(canvas, w, h) {
  const [width, height] = [Math.round(w), Math.round(h)];
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  return canvas.getContext('2d');
}

function paintPixels(canvas, { image, w, h }) {
  context(canvas, w, h).putImageData(new ImageData(image, w, h), 0, 0);
}

// ---- Character LCD -------------------------------------------------------------------------

const DOT = 5; // from one dot to the next, one of it the gap
const CELL = { w: 6 * DOT, h: 9 * DOT };
const EDGE = 18;

// Background with and without the backlight, then dots that are on.
const GLASS = {
  green: { lit: ['#b4cf2f', '#9dbb25'], dark: ['#4d5a1c', '#434f18'], ink: '#16220a', darkInk: '#1d2809', ghost: 'rgb(0 0 0 / 7%)' },
  blue: { lit: ['#2453e6', '#1b41cc'], dark: ['#0d1b52', '#0b1646'], ink: '#eef4ff', darkInk: '#4a5da6', ghost: 'rgb(0 0 0 / 14%)' },
};

const lcdSize = (cols, rows) => ({ w: cols * CELL.w - DOT + EDGE * 2, h: rows * CELL.h - DOT + EDGE * 2 });

// contrast: how dark the dots are that are on, and those that are off
function paintCharacters(canvas, { color }, { dots, cols, rows, light, contrast: [dark, pale] = [1, 0] }) {
  const { w, h } = lcdSize(cols, rows);
  const c = context(canvas, w, h);
  const glass = GLASS[color];
  const back = c.createLinearGradient(0, 0, 0, h);
  (light ? glass.lit : glass.dark).forEach((stop, i) => back.addColorStop(i, stop));
  c.fillStyle = back;
  c.fillRect(0, 0, w, h);

  const on = new Path2D();
  const off = new Path2D();
  dots.forEach((bits, i) => {
    const cell = i >> 3;
    const x = EDGE + (cell % cols) * CELL.w;
    const y = EDGE + Math.floor(cell / cols) * CELL.h + (i & 7) * DOT;
    for (let k = 0; k < 5; k++) ((bits >> (4 - k)) & 1 ? on : off).rect(x + k * DOT, y, DOT - 1, DOT - 1);
  });
  c.fillStyle = glass.ghost;
  c.fill(off);
  if (dark < 1) c.fill(on);
  c.fillStyle = light ? glass.ink : glass.darkInk;
  for (const [some, share] of [[off, pale], [on, dark]]) {
    c.globalAlpha = share;
    c.fill(some);
  }
  c.globalAlpha = 1;
}

// ---- Digits --------------------------------------------------------------------------------

const W = 50; // one digit
const H = 92;
const T = 10; // thickness of a segment
const GAP = 24; // between digits
const PAD = 20;
const COLON = 16; // extra room for it

const LIGHT = { red: [255, 56, 44], green: [70, 255, 130], blue: [80, 160, 255], white: [238, 242, 255], yellow: [255, 200, 60] };

const flat = (y) => [[T / 2 + 1.2, y], [T + 1.2, y - T / 2], [W - T - 1.2, y - T / 2], [W - T / 2 - 1.2, y], [W - T - 1.2, y + T / 2], [T + 1.2, y + T / 2]];
const tall = (x, a, b) => [[x, a + 1.2], [x + T / 2, a + T / 2 + 1.2], [x + T / 2, b - T / 2 - 1.2], [x, b - 1.2], [x - T / 2, b - T / 2 - 1.2], [x - T / 2, a + T / 2 + 1.2]];
const [TOP, MID, END] = [T / 2, H / 2, H - T / 2];
const SHAPES = [flat(TOP), tall(W - T / 2, TOP, MID), tall(W - T / 2, MID, END), flat(END), tall(T / 2, MID, END), tall(T / 2, TOP, MID), flat(MID)];

function paintDigits(canvas, { type, color }, { segments }) {
  const isClock = type === 'tm1637';
  const count = segments.length / 8;
  const width = PAD * 2 + count * (W + GAP) - GAP + H * 0.1 + (isClock ? COLON : 12);
  const c = context(canvas, width, H + PAD * 2);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = '#0a0707';
  c.fillRect(0, 0, canvas.width, canvas.height);
  const [r, g, b] = LIGHT[color];
  const shine = (level) => (level < 0.02 ? 'rgb(255 255 255 / 4.5%)' : `rgb(${r} ${g} ${b} / ${Math.min(1, 0.12 + 0.88 * Math.sqrt(level))})`);
  const round = (x, y, level) => {
    c.fillStyle = shine(level);
    c.beginPath();
    c.arc(x, y, T / 2, 0, 7);
    c.fill();
  };
  for (let digit = 0; digit < count; digit++) {
    const x = PAD + digit * (W + GAP) + (isClock && digit > 1 ? COLON : 0);
    c.setTransform(1, 0, -0.1, 1, x + H * 0.1, PAD); // digits lean a little
    SHAPES.forEach((shape, i) => {
      c.fillStyle = shine(segments[digit * 8 + i]);
      c.beginPath();
      shape.forEach(([px, py]) => c.lineTo(px, py));
      c.fill();
    });
    if (!isClock) round(W + T, H - T / 2, segments[digit * 8 + 7]);
  }
  if (!isClock) return;
  c.setTransform(1, 0, -0.1, 1, PAD + 2 * (W + GAP) - GAP / 2 + COLON / 2 + H * 0.1, PAD);
  round(0, H * 0.32, segments[15]);
  round(0, H * 0.68, segments[15]);
}

// ---- NeoPixels -----------------------------------------------------------------------------

const MM = 5; // pixels of the canvas per millimetre
export const HALO = 8; // millimetres around the part, for its glow

export const sizeWithHalo = (part) => pixelsOf(part).mm.map((side) => side + HALO * 2);

// The value sent to a pixel is an amount of light. Screens expect a brightness, which rises faster at the dark end.
const seen = (value) => Math.round(255 * Math.sqrt(value / 255));

export function paintPixelPart(canvas, part, colors) {
  const { mm, at } = pixelsOf(part);
  const [w, h] = mm;
  const c = context(canvas, (w + HALO * 2) * MM, (h + HALO * 2) * MM);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.setTransform(MM, 0, 0, MM, HALO * MM, HALO * MM);

  c.beginPath();
  if (part.type === 'neopixel-ring') {
    c.arc(w / 2, w / 2, w / 2, 0, 7);
    c.moveTo(w - 7, w / 2);
    c.arc(w / 2, w / 2, w / 2 - 7, 0, 7, true);
  } else c.roundRect(0, 0, w, h, 1.5);
  c.fillStyle = '#0c0d0f';
  c.fill('evenodd');
  c.strokeStyle = 'rgb(255 255 255 / 11%)';
  c.lineWidth = 0.35;
  c.stroke();

  c.fillStyle = '#1b1d20';
  c.beginPath();
  for (const [x, y] of at) c.roundRect(x - 2.4, y - 2.4, 4.8, 4.8, 0.7);
  c.fill();

  at.forEach(([x, y], i) => {
    const [r, g, b] = colors.subarray(i * 3, i * 3 + 3);
    const peak = Math.max(r, g, b);
    if (!peak) return;
    const color = `${seen(r)} ${seen(g)} ${seen(b)}`;
    const on = Math.sqrt(peak / 255);
    const disc = (radius, stops) => {
      const light = c.createRadialGradient(x, y, 0, x, y, radius);
      for (const [place, stop] of stops) light.addColorStop(place, stop);
      c.fillStyle = light;
      c.beginPath();
      c.arc(x, y, radius, 0, 7);
      c.fill();
    };
    c.globalCompositeOperation = 'lighter'; // light adds up
    disc(HALO + 1.5, [[0, `rgb(${color} / ${0.5 * on})`], [0.35, `rgb(${color} / ${0.2 * on})`], [1, `rgb(${color} / 0)`]]);
    c.globalCompositeOperation = 'source-over';
    disc(2.4, [[0, `color-mix(in srgb, white ${Math.round(45 * on)}%, rgb(${color}))`], [0.75, `rgb(${color})`], [1, `rgb(${color} / 80%)`]]);
  });
}
