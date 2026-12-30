// M5Stack Cardputer 56-key matrix behind a 74HC138 3-to-8 active-low decoder.
// Address inputs: GPIO8 (A0), GPIO9 (A1), GPIO11 (A2) select active-low output Y0..Y7.
// Active-low pull-up column inputs: GPIO13, GPIO15, GPIO3, GPIO4, GPIO5, GPIO6, GPIO7.
// Exact 4x14 coordinate mapping matches M5Stack/M5Cardputer IOMatrix.cpp and Keyboard.h.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const ROWS = [
  [
    ['`', '`', '~', 'esc'], ['1', '1', '!', 'f1'], ['2', '2', '@', 'f2'], ['3', '3', '#', 'f3'],
    ['4', '4', '$', 'f4'], ['5', '5', '%', 'f5'], ['6', '6', '^', 'f6'], ['7', '7', '&', 'f7'],
    ['8', '8', '*', 'f8'], ['9', '9', '(', 'f9'], ['0', '0', ')', 'f10'], ['-', '-', '_', 'f11'],
    ['=', '=', '+', 'f12'], ['del', 'del', '', 'delete'],
  ],
  [
    ['tab', 'tab', '', ''], ['q', 'q', 'Q', ''], ['w', 'w', 'W', ''], ['e', 'e', 'E', ''],
    ['r', 'r', 'R', ''], ['t', 't', 'T', ''], ['y', 'y', 'Y', ''], ['u', 'u', 'U', ''],
    ['i', 'i', 'I', ''], ['o', 'o', 'O', ''], ['p', 'p', 'P', ''], ['[', '[', '{', ''],
    [']', ']', '}', ''], ['\\', '\\', '|', ''],
  ],
  [
    ['fn', 'fn', '', ''], ['shift', 'Aa', '', ''], ['a', 'a', 'A', ''], ['s', 's', 'S', ''],
    ['d', 'd', 'D', ''], ['f', 'f', 'F', ''], ['g', 'g', 'G', ''], ['h', 'h', 'H', ''],
    ['j', 'j', 'J', ''], ['k', 'k', 'K', ''], ['l', 'l', 'L', ''], [';', ';', ':', 'up'],
    ["'", "'", '"', ''], ['enter', 'ok', '', ''],
  ],
  [
    ['ctrl', 'ctrl', '', ''], ['opt', 'opt', '', ''], ['alt', 'alt', '', ''], ['z', 'z', 'Z', ''],
    ['x', 'x', 'X', ''], ['c', 'c', 'C', ''], ['v', 'v', 'V', ''], ['b', 'b', 'B', ''],
    ['n', 'n', 'N', ''], ['m', 'm', 'M', ''], [',', ',', '<', 'left'], ['.', '.', '>', 'down'],
    ['/', '/', '?', 'right'], ['space', 'spc', '', ''],
  ],
];

// Each key sits at visual (row, col), wired to 74HC138 output `sel` and column input `colPin` (0..6).
// Forward decode in M5Cardputer IOMatrix.cpp:
//   x = (sel > 3) ? 2 * colPin : 2 * colPin + 1
//   y = 3 - ((sel > 3) ? (sel - 4) : sel)
export const CARDPUTER_KEYS = ROWS.map((keys, row) =>
  keys.map(([id, label, shift, fn], col) => ({
    id,
    label,
    shift,
    fn,
    row,
    col,
    sel: (col & 1) ? 3 - row : 7 - row,
    colIdx: col >> 1,
  })),
);

export const CARDPUTER_MODIFIERS = new Set(['fn', 'shift', 'ctrl', 'opt', 'alt']);

const BY_ID = new Map();
const SHIFTED = new Map();
const FN_CHORDS = new Map();
for (const row of CARDPUTER_KEYS) {
  for (const key of row) {
    BY_ID.set(key.id, key);
    if (key.shift) SHIFTED.set(key.shift, key.id);
    if (key.fn) FN_CHORDS.set(key.fn, ['fn', key.id]);
  }
}

const ALIASES = {
  backspace: ['del'],
  bksp: ['del'],
  ok: ['enter'],
  return: ['enter'],
  ret: ['enter'],
  aa: ['shift'],
  control: ['ctrl'],
  backtick: ['`'],
  grave: ['`'],
  backslash: ['\\'],
  slash: ['/'],
  comma: [','],
  period: ['.'],
  dot: ['.'],
  semicolon: [';'],
  quote: ["'"],
  apostrophe: ["'"],
  minus: ['-'],
  dash: ['-'],
  equals: ['='],
  equal: ['='],
  plus: ['shift', '='],
  escape: ['fn', '`'],
  arrowup: ['fn', ';'],
  arrowleft: ['fn', ','],
  arrowdown: ['fn', '.'],
  arrowright: ['fn', '/'],
};

function resolveToken(raw) {
  if (raw === ' ') return ['space'];
  if (BY_ID.has(raw)) return [raw];
  if (SHIFTED.has(raw)) return ['shift', SHIFTED.get(raw)];
  const low = raw.toLowerCase();
  if (BY_ID.has(low)) return [low];
  if (ALIASES[low]) return ALIASES[low];
  if (FN_CHORDS.has(low)) return FN_CHORDS.get(low);
  throw new Error(`Unknown Cardputer key "${raw}". Use a key such as a, shift+a, enter, del, space, tab, fn+; or up.`);
}

// Accepts [], '', false, 'none', a key or chord string ('a', 'shift+a', 'fn+;', 'A', '+'), or an array of key names.
export function parseCardputerKeys(value) {
  if (value === false || value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string') throw new Error(`Cardputer key names must be strings, not ${item}.`);
      for (const id of parseCardputerKeys(item)) if (!out.includes(id)) out.push(id);
    }
    return out;
  }
  if (typeof value !== 'string') throw new Error(`Cardputer keyboard takes key names such as "a", "shift+a" or "", not ${value}.`);
  if (value === '' || value.toLowerCase() === 'none') return [];
  if (value === ' ') return ['space'];
  if (value === '+') return ['shift', '='];

  let parts;
  if (value.length > 2 && value.endsWith('++')) {
    parts = [...value.slice(0, -2).split('+'), '+'];
  } else if (value.includes('+')) {
    parts = value.split('+');
  } else {
    parts = [value];
  }
  const out = [];
  for (const part of parts) {
    if (!part) throw new Error(`Invalid Cardputer key chord "${value}".`);
    for (const id of resolveToken(part)) if (!out.includes(id)) out.push(id);
  }
  return out;
}

// Turns a text string into a sequence of physical key chords (using Shift for uppercase/symbols).
export function cardputerTextSteps(text) {
  if (typeof text !== 'string') throw new Error(`Cardputer text must be a string, not ${text}.`);
  const steps = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r') {
      if (text[i + 1] === '\n') continue;
      steps.push(['enter']);
    } else if (ch === '\n') {
      steps.push(['enter']);
    } else if (ch === '\t') {
      steps.push(['tab']);
    } else if (ch === '\b') {
      steps.push(['del']);
    } else if (ch === ' ') {
      steps.push(['space']);
    } else if (BY_ID.has(ch) && ch.length === 1) {
      steps.push([ch]);
    } else if (SHIFTED.has(ch)) {
      steps.push(['shift', SHIFTED.get(ch)]);
    } else {
      throw new Error(`Unsupported Cardputer character ${JSON.stringify(ch)}.`);
    }
  }
  return steps;
}

// Maps a browser KeyboardEvent on the focused Cardputer keyboard deck to physical key id(s).
export function cardputerEventKeys(event) {
  const { key, shiftKey } = event;
  const special = {
    Shift: ['shift'],
    Control: ['ctrl'],
    Alt: ['alt'],
    Meta: ['opt'],
    Enter: ['enter'],
    Backspace: ['del'],
    Delete: ['fn', 'del'],
    Tab: ['tab'],
    ' ': ['space'],
    Escape: ['fn', '`'],
    ArrowUp: ['fn', ';'],
    ArrowLeft: ['fn', ','],
    ArrowDown: ['fn', '.'],
    ArrowRight: ['fn', '/'],
  };
  if (special[key]) return special[key];
  if (/^F([1-9]|1[0-2])$/.test(key)) return FN_CHORDS.get(key.toLowerCase());
  if (key.length === 1) {
    if (BY_ID.has(key)) return [key];
    if (SHIFTED.has(key)) {
      const base = SHIFTED.get(key);
      return shiftKey ? [base] : ['shift', base];
    }
  }
  return null;
}

const COL_PINS = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6'];

// Hardware-faithful 74HC138 + 56-key switch matrix.
// Watches A0/A1/A2 output address lines and pulls matching column inputs LOW while a pressed key bridges them.
export class CardputerKeyboard {
  rows = new Uint8Array(8);
  driven = Array(7).fill(null);

  attach(board, pins) {
    const addr = [pins.A0, pins.A1, pins.A2];
    const cols = COL_PINS.map((name) => pins[name]);
    this.sync = () => {
      const sel = (board.level(addr[0]) ? 1 : 0) | (board.level(addr[1]) ? 2 : 0) | (board.level(addr[2]) ? 4 : 0);
      const mask = this.rows[sel];
      for (let j = 0; j < 7; j++) {
        const next = mask & (1 << j) ? false : null;
        if (next !== this.driven[j]) {
          this.driven[j] = next;
          board.drive(cols[j], next);
        }
      }
    };
    for (const pin of addr) board.watch(pin, this.sync);
    this.sync();
  }

  set(keys) {
    const ids = parseCardputerKeys(keys);
    this.rows.fill(0);
    for (const id of ids) {
      const key = BY_ID.get(id);
      if (key) this.rows[key.sel] |= 1 << key.colIdx;
    }
    this.sync?.();
  }
}
