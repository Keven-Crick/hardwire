// The work mat: a sheet of paper with a millimetre grid, to lay parts on before you take their picture. It is printed at its true size.
//
// All numbers are millimetres on the paper. They count from the zero of the rulers, which is the top left corner of the grid.
import { button, h, segmented } from './js/dom.js';
import { remember, remembered } from './js/store.js';
import { s } from './js/svg.js';

const PAPERS = {
  a4: { name: 'A4', width: 210, height: 297, down: 230 },
  letter: { name: 'US Letter', width: 215.9, height: 279.4, down: 210 },
};
const ACROSS = 170; // the grid is that wide on both, enough for a breadboard with 830 holes, and as high as down says
const INCH = 25.4;
const USES_LETTER = /-(BZ|CA|CL|CO|CR|GT|MX|NI|PA|PH|PR|SV|US|VE)$/; // the countries in Unicode's CLDR

// A corner mark is 7 by 7 squares of 2 mm: a black ring, a white ring, and nine squares in the middle, black where there is a 1. No two are alike,
// so a photo shows which corner is which. Each looks the same upside down, so the middle of its ink is the middle of the mark.
const MARKS = { A: '111111111', B: '111101111', C: '010111010', D: '101101101' };
const BESIDE = 3; // the middle of a mark is that far beside the grid, and that far above or below it
const ABOVE = 15;

const BOLD = { 'font-weight': 700 };
const END = { 'text-anchor': 'end' };
const text = (x, y, size, words, props) => s('text', { x, y, 'font-size': size, ...props }, words);
const lines = (width, paths) => s('path', { d: paths.join(''), stroke: '#000', 'stroke-width': width });
const box = (x, y, width, height) => `M${x} ${y}h${width}v${height}h${-width}z`;

function mark(name, x, y) {
  const middle = [...MARKS[name]].map((on, i) => (on === '1' ? box(2 * (i % 3) - 3, 2 * Math.floor(i / 3) - 3, 2, 2) : ''));
  return s('path', { transform: `translate(${x} ${y})`, d: `M-7-7H7V7H-7zM-5-5V5H5V-5z${middle.join('')}` });
}

// A line at every step, a longer one at every fifth, and a number at every tenth. at(along, out): the point that far along an edge of the grid and
// that far outside. drop: from there down to the line that the number stands on
function ruler(length, step, at, anchor, drop) {
  const steps = Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => +(i * step).toFixed(2));
  const numbers = steps.filter((_, i) => i % 10 === 0).map((along, i) => {
    const [x, y] = at(along, 4.2);
    return text(x, y + drop, 2.6, step === 1 ? along : i, { 'text-anchor': anchor });
  });
  return [lines(0.15, steps.map((along, i) => `M${at(along, 0)}L${at(along, i % 10 ? (i % 5 ? 1.4 : 2.2) : 3.2)}`)), ...numbers];
}

// Blocks in black and white by turns. From the outer edge of one end to that of the other it is exactly as long as it says.
function bar(y, height, blocks, size, words) {
  const length = blocks * size;
  const black = Array.from({ length: Math.ceil(blocks / 2) }, (_, i) => box(2 * i * size, 0, size, height));
  const frame = [box(0, 0, length, 0.2), box(0, height - 0.2, length, 0.2), box(0, -0.6, 0.25, height + 1.2), box(length - 0.25, -0.6, 0.25, height + 1.2)];
  return s('g', { transform: `translate(10 ${y})` }, s('path', { d: [...black, ...frame].join('') }), text(length + 1.5, height / 2 + 0.95, 2.6, words, BOLD));
}

function draw({ name, width, height, down }) {
  const grid = (isTenth) => {
    const at = (length) => Array.from({ length: length + 1 }, (_, i) => i).filter((i) => (i % 10 === 0) === isTenth);
    return [...at(ACROSS).map((x) => `M${x} 0v${down}`), ...at(down).map((y) => `M0 ${y}h${ACROSS}`)];
  };
  const [right, foot] = [ACROSS + BESIDE, down + ABOVE];
  const [across, along] = [ACROSS + 2 * BESIDE, down + 2 * ABOVE];
  return s(
    'svg',
    { class: 'mat', viewBox: `0 0 ${width} ${height}`, width: `${width}mm`, height: `${height}mm`, role: 'img', 'aria-label': `Work mat, ${name}` },
    s(
      'g',
      { transform: `translate(${((width - ACROSS) / 2).toFixed(2)} ${((height - down) / 2).toFixed(2)})` }, // in the middle, at least 10 mm from every edge
      lines(0.06, grid(false)),
      lines(0.25, grid(true)),
      ...ruler(ACROSS, 1, (along, out) => [along, -out], 'middle', 0),
      ...ruler(down, 1, (along, out) => [-out, along], 'end', 0.95),
      ...ruler(ACROSS, INCH / 10, (along, out) => [along, down + out], 'middle', 1.9),
      ...ruler(down, INCH / 10, (along, out) => [ACROSS + out, along], 'start', 0.95),
      text(1.8, -4.2, 2.2, 'mm'),
      text(-4.2, 3.9, 2.2, 'mm', END),
      text(1.8, down + 6.1, 2.2, 'in, tenths'),
      text(ACROSS + 4.2, 3.9, 2.2, 'in'),

      mark('A', -BESIDE, -ABOVE),
      mark('B', right, -ABOVE),
      mark('C', right, foot),
      mark('D', -BESIDE, foot),
      text(-10, -3.4, 2.6, 'A', BOLD),
      text(ACROSS + 10, -3.4, 2.6, 'B', { ...BOLD, ...END }),
      text(ACROSS + 10, down + 5.6, 2.6, 'C', { ...BOLD, ...END }),
      text(-10, down + 5.6, 2.6, 'D', BOLD),

      text(10, -18.4, 4.4, 'Hardwire', BOLD),
      text(31.5, -18.4, 2.9, `Work mat, ${name}`),
      text(10, -13.2, 2.5, 'Place components flat on the grid for visual identification and rough reference;'),
      text(10, -9.6, 2.5, 'check datasheets for exact mounting tolerances.'),

      text(10, down + 10.3, 2.7, 'Print at 100% / Actual Size (no Fit to Page). Verify this bar measures 100 mm before using.', BOLD),
      bar(down + 12.4, 2.4, 10, 10, '100 mm'),
      bar(down + 16.6, 1.6, 2, INCH, '2 in'),
      text(10, down + 21.8, 2.2, `Middle of each corner mark in mm: A (0, 0), B (${across}, 0), C (${across}, ${along}), D (0, ${along}). Zero of the grid: (${BESIDE}, ${ABOVE}).`),
    ),
  );
}

const sheet = h('main');
const page = new CSSStyleSheet(); // for the size of the paper, so that it is said only once
const papers = segmented('Paper', Object.entries(PAPERS).map(([id, { name }]) => [id, name]), show);

function show(id) {
  const paper = PAPERS[id];
  papers.select(id);
  remember('workmat.paper', id);
  document.title = `Hardwire work mat, ${paper.name}`; // and the name of the PDF
  page.replaceSync(`@page { size: ${paper.width}mm ${paper.height}mm; margin: 0; }`);
  sheet.replaceChildren(draw(paper));
}

document.adoptedStyleSheets = [page];
document.body.append(
  h(
    'header.mat-bar',
    h('h1', 'Work mat'),
    papers,
    h('p', 'In the print window, choose the same paper and 100% or “Actual size”, never “Fit to page”.'),
    button('Print / Save PDF', () => print(), { kind: 'primary', name: 'print' }),
  ),
  sheet,
);
show(remembered('workmat.paper', USES_LETTER.test(navigator.language) ? 'letter' : 'a4'));
