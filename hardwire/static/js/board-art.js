// Draws a board from above: outline, chip, headers, and one trace from the chip to every pin, which the bench
// lights up when that pin does something.
import { base, places, printed, sizeOf, socketsOf, TYPES } from '../netlist.js';
import { s } from './dom.js';

const PITCH = 16;
const EDGE = 12; // from the edge of the board to the middle of a pad

// w, h: size of the board. first: x of the first pad. end: x of the first column of the header at the end. chip: x, y, w, h. usb: the side of its USB socket, if that isn't the left one.
const SHAPES = {
  UNO: { w: 366, h: 178, r: 8, first: 60, chip: [176, 96, 152, 28] },
  MEGA: { w: 640, h: 214, r: 8, first: 60, end: 594, chip: [280, 65, 84, 84] },
  NANO: { w: 288, h: 150, r: 5, first: 32, chip: [122, 58, 34, 34] },
  PICO: { w: 350, h: 166, r: 8, first: 23, chip: [140, 62, 42, 42], usb: 'right' },
};

// The pins of a board where the real one has them, from the catalogue: { usb, top, bottom, end }. Each row is a list of { name, label }: what the chip calls a pin, and what is printed there. null is a
// gap. Rows run across here, so a board with its pins at the left and the right edge is laid on its left side. usb: the side that its socket is on then. end: columns at the right end, as a list of rows.
// shape: that of its drawing. If the USB socket is at the other end of that, or a column at the left end, the board is turned around.
function rowsOf(type, shape) {
  const part = { id: '', type };
  const pins = places(part).filter(({ x, pad }) => x !== undefined && !pad);
  const lines = [...Map.groupBy(pins, ({ row }) => row).values()];
  const isColumn = ([a, b]) => b && a.x === b.x;
  const stands = lines.filter(isColumn).flat().length > pins.length / 2;
  const side = socketsOf(part)[0]?.[3];
  const usb = (stands ? { far: 'left', near: 'right' } : { left: 'left', right: 'right' })[side]; // a socket at a long side isn't drawn: there are the pins
  const [w, d] = sizeOf(part);
  const [long, deep] = stands ? [d, w] : [w, d];
  const isAtLeft = ([a, b]) => b && (stands ? a.y === b.y && a.y < long / 2 : a.x === b.x && a.x < long / 2);
  const isTurned = shape ? usb !== (shape.usb ?? 'left') : lines.some(isAtLeft);
  const labelOf = ({ pin }) => {
    const [name, label] = [base(pin), printed(part, pin)];
    if (name === 'NC') return '';
    const says = label.length < 5 && pins.every((other) => base(other.pin) === name || printed(part, other.pin) !== label); // else it is too long, or the name of a whole socket
    return says ? label : name.replace(/^GPIO(?=\d)/, '');
  };
  const laid = lines.map((line) => line.map((spot) => {
    const [x, y] = stands ? [spot.y, w - spot.x] : [spot.x, spot.y];
    return { name: base(spot.pin), label: labelOf(spot), x: isTurned ? long - x : x, y: isTurned ? deep - y : y };
  }));

  const across = laid.filter((line) => !isColumn(line)).map((line) => line.toSorted((a, b) => a.x - b.x)).sort(([a], [b]) => a.y - b.y);
  const columns = laid.filter(isColumn).map((line) => line.toSorted((a, b) => a.y - b.y)).sort(([a], [b]) => a.x - b.x);
  // The lines above the widest gap between them are the upper row. If all are at one edge, they are one row.
  const gaps = across.slice(1).map(([pin], i) => pin.y - across[i][0].y);
  const widest = Math.max(0, ...gaps);
  const cut = widest > 2 ? gaps.indexOf(widest) + 1 : across[0][0].y < deep / 2 ? across.length : 0;
  const start = Math.min(...across.map(([pin]) => pin.x));
  const inRow = (some) =>
    some.sort(([a], [b]) => a.x - b.x).reduce((row, line) => {
      const before = row.at(-1)?.x;
      const free = before === undefined ? (line[0].x - start) / 2.54 : line[0].x > before ? Math.min(3, (line[0].x - before) / 2.54 - 1) : 1; // of a double row the one at the edge comes first
      return [...row, ...new Array(Math.max(0, Math.round(free))).fill(null), ...line];
    }, []);
  return { usb: isTurned ? { left: 'right', right: 'left' }[usb] : usb, top: inRow(across.slice(0, cut)), bottom: inRow(across.slice(cut).reverse()), end: columns[0]?.map((_, i) => columns.map((line) => line[i])) };
}

// A board without a drawing of its own: as long as its headers, with the chip in the middle
function plain(bench, { usb, top, bottom, end }) {
  const count = Math.max(top.length, bottom.length);
  const long = Math.max(200, (count - 1) * PITCH + 40);
  const [w, h] = [end ? long + 36 : long, 150];
  const isRight = usb === 'right';
  const at = isRight || end ? long / 2 - 34 - bench.print.length * 9 : long / 2 + 34; // of its name, where no traces are
  return {
    shape: { w, h, r: 7, first: (long - (count - 1) * PITCH) / 2, end: w - EDGE, chip: [long / 2 - 22, h / 2 - 22, 44, 44] },
    art: ({ glow, metal }) => ({
      lights: bench.led ? [glow(bench.light ?? 'green', isRight ? 24 : w - 24, h / 2)] : [],
      nodes: [...(usb ? [box(isRight ? w - 25 : -9, h / 2 - 15, 34, 30, 2, { fill: metal })] : []), print(at, h / 2 + 5, bench.print, 13)],
    }),
  };
}

let drawings = 0;

// Returns the drawing, where each pin is, and the pieces that light up. type: what the board is called in the catalogue
export function drawBoard(bench, type) {
  const rows = rowsOf(type, SHAPES[bench.print]);
  const { shape, art: draw } = SHAPES[bench.print] ? { shape: SHAPES[bench.print], art: ART[bench.print] } : plain(bench, rows);
  const { w, h, r, first } = shape;
  const [cx, cy, cw, ch] = shape.chip;
  const id = `board-${++drawings}`;
  const pins = new Map(); // name -> { trace, pads: [{ element, x, y }] }
  const traces = s('g', { class: 'traces' });
  const pads = s('g', { class: 'pads' });

  // A pad with its name. words: where that goes. Returns the pin if it still needs a trace.
  const place = ({ name, label }, x, y, words) => {
    const isPin = bench.pins.includes(name);
    const face = s('rect', { x: x - 4.5, y: y - 4.5, width: 9, height: 9, rx: 2 });
    const element = isPin ? s('g', { class: 'pad' }, s('circle', { class: 'halo', cx: x, cy: y, r: 11, fill: `url(#${id}-amber)` }), face) : s('g', { class: 'pad power' }, face);
    pads.append(element, s('text', words, label));
    if (!isPin) return null;
    const isNew = !pins.has(name);
    if (isNew) pins.set(name, { trace: null, pads: [] });
    pins.get(name).pads.push({ element, x, y });
    return isNew ? pins.get(name) : null;
  };
  const lead = (pin, d) => traces.append((pin.trace = s('path', { class: 'trace', d })));

  for (const [row, top] of [[rows.top, true], [rows.bottom, false]]) {
    const y = top ? EDGE : h - EDGE;
    const signals = [];
    row.forEach((it, i) => {
      if (!it) return;
      const x = first + i * PITCH;
      const pin = place(it, x, y, { transform: `translate(${x + 2.7} ${top ? y + 9 : y - 9}) rotate(-90)`, 'text-anchor': top ? 'end' : 'start' });
      if (pin) signals.push({ pin, x });
    });
    const edge = top ? cy : cy + ch;
    const slot = (i) => cx + 5 + ((cw - 10) * (i + 0.5)) / signals.length;
    const lanes = laneOrder(signals.map(({ x }, i) => [x, slot(i)]));
    signals.forEach(({ pin, x }, i) => {
      const lane = edge + (top ? -1 : 1) * (4 + 2.3 * lanes[i]);
      lead(pin, route(x, y + (top ? 5 : -5), slot(i), edge, lane, 2));
    });
  }

  // A header at the end, with one column or two. The traces of the second one go through between the pads of the first, and all of them turn beside the header,
  // out of the way of the others.
  if (rows.end) {
    const [step, between, edge] = [(h - 2 * EDGE) / (rows.end.length - 1), shape.end + PITCH / 2, cx + cw];
    const signals = [];
    rows.end.forEach((pair, row) =>
      pair.forEach((it, column) => {
        const [x, y] = [shape.end + column * PITCH, EDGE + row * step];
        const pin = place(it, x, y, { x: x + (column ? 7 : -7), y: y + 2.3, 'text-anchor': column ? 'start' : 'end' });
        if (pin) signals.push(column ? { pin, y: y + step / 2, x: between, before: `M${x - 5} ${y}H${between}V${y + step / 2}` } : { pin, y, x: x - 5, before: '' });
      }),
    );
    const slot = (i) => cy + 5 + ((ch - 10) * (i + 0.5)) / signals.length;
    const lanes = laneOrder(signals.map(({ y }, i) => [y, slot(i)]));
    const last = shape.end - 24;
    signals.forEach(({ pin, x, y, before }, i) => lead(pin, before + sideways(route(y, x, slot(i), edge, last - 2.3 * (Math.max(...lanes) - lanes[i]), 2))));
  }

  const glow = (name, x, y) => {
    const light = s('circle', { class: 'light', cx: x, cy: y, r: 13, fill: `url(#${id}-${name})` });
    return [light, s('g', {}, s('rect', { class: 'part', x: x - 3, y: y - 1.8, width: 6, height: 3.6, rx: 0.8 }), light)];
  };
  const art = draw({ w, h, glow, metal: `url(#${id}-metal)`, chip: bench.chip, light: bench.light });
  const svg = s(
    'svg',
    { class: 'board-art', viewBox: `-12 0 ${w + 24} ${h}`, width: w + 24, height: h, role: 'img', 'aria-label': `${bench.name}, seen from above` },
    s(
      'defs',
      {},
      s('linearGradient', { id: `${id}-metal`, x1: 0, y1: 0, x2: 0, y2: 1 }, stop(0, '#4b4f56'), stop(0.12, '#2b2e33'), stop(0.88, '#1d1f23'), stop(1, '#34373c')),
      s('radialGradient', { id: `${id}-green` }, stop(0, '#d6ffe4'), stop(0.18, '#5fcf8a'), stop(1, '#5fcf8a', 0)),
      s('radialGradient', { id: `${id}-amber` }, stop(0, '#fff1d0'), stop(0.18, '#f5c97a'), stop(1, '#f5c97a', 0)),
      s('radialGradient', { id: `${id}-white` }, stop(0, '#ffffff'), stop(0.2, '#fff6dc'), stop(1, '#fff6dc', 0)),
      s('radialGradient', { id: `${id}-blue` }, stop(0, '#dce8ff'), stop(0.18, '#6c9dff'), stop(1, '#6c9dff', 0)),
    ),
    s('rect', { class: 'pcb', x: 0.5, y: 0.5, width: w - 1, height: h - 1, rx: r }),
    traces,
    ...art.nodes,
    s('rect', { class: 'chip', x: cx, y: cy, width: cw, height: ch, rx: 2.5 }),
    s('circle', { class: 'chip-dot', cx: cx + 5, cy: cy + 5, r: 1.4 }),
    s('text', { class: 'chip-name', x: cx + cw / 2, y: cy + ch / 2 + 2.6, 'text-anchor': 'middle' }, art.chipName ?? bench.chip),
    pads,
    ...art.lights.map(([, group]) => group),
  );
  svg.style.maxWidth = `${w > 400 ? w + 24 : Math.min(420, 1.35 * (w + 24))}px`; // a small board stays smaller than the others
  return { svg, pins, width: w + 24, lights: { led: art.lights[0]?.[0] ?? s('circle', {}), serial: art.lights[1]?.[0] } };
}

const stop = (offset, color, opacity = 1) => s('stop', { offset, 'stop-color': color, 'stop-opacity': opacity });
const box = (x, y, width, height, rx = 1.5, more = {}) => s('rect', { class: 'part', x, y, width, height, rx, ...more });
const hole = (cx, cy) => s('circle', { class: 'hole', cx, cy, r: 4 });
const print = (x, y, text, size = 6) => s('text', { class: 'print', x, y, 'font-size': size }, text);
const knob = (x, y, size = 12) => s('g', {}, box(x - size / 2, y - size / 2, size, size), s('circle', { class: 'cap', cx: x, cy: y, r: size / 3.4 }));

const ART = {
  UNO: ({ w, glow, metal }) => ({
    chipName: 'ATMEGA328P-PU',
    lights: [glow('green', 116, 56), glow('amber', 116, 68), glow('green', 340, 66)],
    nodes: [
      box(-10, 38, 54, 42, 2, { fill: metal }),
      box(-6, 116, 50, 34, 3),
      box(8, 122, 34, 22, 2),
      knob(66, 58),
      ...Array.from({ length: 14 }, (_, i) => [box(181 + i * 10.6, 92, 3.4, 4, 0), box(181 + i * 10.6, 124, 3.4, 4, 0)]).flat(),
      box(120, 104, 24, 11, 5),
      ...[0, 1, 2].flatMap((x) => [0, 1].map((y) => s('circle', { class: 'hole small', cx: 338 + y * 8, cy: 92 + x * 8, r: 1.8 }))),
      print(100, 58.5, 'L'),
      print(98, 70.5, 'TX'),
      print(326, 68.5, 'ON'),
      print(66, 104, 'UNO', 15),
      hole(w - 9, 148),
    ],
  }),
  MEGA: ({ glow, metal }) => ({
    chipName: 'ATMEGA2560',
    lights: [glow('green', 146, 88), glow('amber', 146, 100), glow('green', 208, 88)],
    nodes: [
      box(-10, 46, 54, 42, 2, { fill: metal }),
      box(-6, 146, 50, 36, 3),
      box(8, 152, 34, 24, 2),
      knob(66, 116),
      box(84, 82, 20, 20),
      box(204, 116, 24, 11, 5),
      print(130, 90.5, 'L'),
      print(128, 102.5, 'TX'),
      print(194, 90.5, 'ON'),
      print(100, 142, 'MEGA', 17),
      hole(84, 178),
    ],
  }),
  NANO: ({ h, glow, metal, chip, light = 'green' }) => ({
    chipName: chip.replace('ATmega', ''),
    lights: [glow(light, 226, h / 2 - 9), glow('amber', 226, h / 2 + 9)],
    nodes: [box(-9, h / 2 - 15, 34, 30, 2, { fill: metal }), knob(196, h / 2), print(212, h / 2 - 6.6, 'L'), print(209, h / 2 + 11.4, 'TX'), print(52, h / 2 + 5, 'NANO', 13)],
  }),
  PICO: ({ w, h, glow, metal }) => ({
    lights: [glow('green', w - 44, 50)],
    nodes: [
      box(w - 25, h / 2 - 16, 35, 32, 2, { fill: metal }),
      box(196, h / 2 - 19, 20, 16),
      box(196, h / 2 + 4, 13, 9, 1),
      box(116, h / 2 - 5, 9, 11, 1),
      knob(w - 74, h / 2 + 4, 14),
      print(w - 91, h / 2 + 20, 'BOOTSEL', 5.4),
      box(232, h / 2 + 2, 14, 14, 1),
      ...[-12, 0, 12].map((y) => s('circle', { class: 'hole small', cx: 11, cy: h / 2 + y, r: 2.6 })),
      print(34, h / 2 + 5, 'PICO', 15),
    ],
  }),
};

// ---- Routing -------------------------------------------------------------------------------

// Lines run down from x1, along a lane, and down to x2. Within lines that go the same way, the one that travels
// farthest takes the lane nearest its end. Then none of them cross.
function laneOrder(lines) {
  const lanes = new Array(lines.length);
  for (const goesRight of [true, false]) {
    lines
      .map(([x1, x2], i) => ({ i, x1, far: Math.abs(x2 - x1), mine: x2 >= x1 === goesRight }))
      .filter((line) => line.mine)
      .sort((a, b) => (goesRight ? a.x1 - b.x1 : b.x1 - a.x1))
      .forEach((line, k) => (lanes[line.i] = k));
  }
  return lanes;
}

// A route with right and down exchanged.
const sideways = (path) => path.replace(/([\d.-]+) ([\d.-]+)/g, '$2 $1').replace(/[HV]/g, (letter) => (letter === 'H' ? 'V' : 'H'));

// Down (or up), along, and down again, with round corners.
function route(x1, y1, x2, y2, lane, radius) {
  const across = Math.sign(x2 - x1);
  const r = Math.min(radius, Math.abs(x2 - x1) / 2, Math.abs(lane - y1), Math.abs(y2 - lane));
  if (Math.abs(x2 - x1) < 0.5 || r < 0.5) return `M${x1} ${y1}V${lane}H${x2}V${y2}`;
  const [d1, d2] = [Math.sign(lane - y1), Math.sign(y2 - lane)];
  return `M${x1} ${y1}V${lane - d1 * r}Q${x1} ${lane} ${x1 + across * r} ${lane}H${x2 - across * r}Q${x2} ${lane} ${x2} ${lane + d2 * r}V${y2}`;
}
