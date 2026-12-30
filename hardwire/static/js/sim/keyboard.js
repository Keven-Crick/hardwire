// M5Stack Cardputer 56-key keyboards:
// - Cardputer (M5StampS3): 74HC138 3-to-8 active-low decoder (GPIO8/9/11 -> GPIO13/15/3..7).
// - Cardputer-Adv (Stamp-S3A): TCA8418 I2C 7x8 keypad controller (0x34 on GPIO8/9, active-low INT on GPIO11).
// Exact 4x14 coordinate mappings match M5Stack/M5Cardputer IOMatrix.cpp, TCA8418.cpp and Keyboard.h.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { I2cChip } from './i2c-chip.js';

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

// Each key sits at visual (row, col).
// Cardputer 74HC138 forward decode in M5Cardputer IOMatrix.cpp:
//   x = (sel > 3) ? 2 * colPin : 2 * colPin + 1
//   y = 3 - ((sel > 3) ? (sel - 4) : sel)
// Cardputer-Adv TCA8418 forward decode in M5Cardputer TCA8418.cpp:
//   col = tcaRow * 2 + (tcaCol > 3 ? 1 : 0), row = (tcaCol + 4) % 4
//   event = (pressed ? 0x80 : 0) | (1 + tcaRow * 10 + tcaCol)
export const CARDPUTER_KEYS = ROWS.map((keys, row) =>
  keys.map(([id, label, shift, fn], col) => {
    const tcaRow = col >> 1;
    const tcaCol = row + (col & 1 ? 4 : 0);
    return {
      id,
      label,
      shift,
      fn,
      row,
      col,
      sel: col & 1 ? 3 - row : 7 - row,
      colIdx: col >> 1,
      tcaRow,
      tcaCol,
      tcaCode: 1 + tcaRow * 10 + tcaCol,
    };
  }),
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

const REG_CFG = 0x01;
const REG_INT_STAT = 0x02;
const REG_KEY_LCK_EC = 0x03;
const REG_KEY_EVENT_A = 0x04;
const REG_KEY_EVENT_J = 0x0d;
const REG_GPIO_INT_STAT_1 = 0x11;
const REG_GPIO_INT_STAT_3 = 0x13;
const REG_GPIO_DAT_STAT_3 = 0x16;
const REG_KP_GPIO_1 = 0x1d;
const REG_KP_GPIO_2 = 0x1e;
const CFG_AI = 0x80;
const CFG_OVR_FLOW_M = 0x20;
const STAT_K_INT = 0x01;
const STAT_OVR_FLOW_INT = 0x08;
const TCA8418_FIFO_MAX = 10;

// Hardware-faithful TI TCA8418 I2C keypad controller (Cardputer-Adv 7x8 matrix at 0x34).
// Queues press (bit 7 = 1) and release (bit 7 = 0) key codes into a 10-entry FIFO, asserts open-drain INT low while
// unacknowledged events are pending, and keeps K_INT asserted across INT_STAT writes until the FIFO drains.
export class Tca8418Keyboard extends I2cChip {
  constructor({ address = 0x34 } = {}) {
    super();
    this.address = Number(address);
    this.fifo = [];
    this.held = new Set();
    this.intLow = false;
  }

  attach(board, { SDA, SCL, INT }) {
    this.board = board;
    this.intPin = INT;
    board.pull(SDA, true);
    board.pull(SCL, true);
    if (INT) board.pull(INT, true);
    board.i2c(SDA, SCL, this);
    this.syncInt();
  }

  write(byte) {
    if (this.head) this.at = byte & 0xff;
    else {
      this.put(this.at, byte & 0xff);
      if (this.values[REG_CFG] & CFG_AI) this.at = (this.at + 1) & 0xff;
    }
    this.head = false;
  }

  read() {
    const value = this.get(this.at) & 0xff;
    if (this.values[REG_CFG] & CFG_AI) this.at = (this.at + 1) & 0xff;
    return value;
  }

  get(register) {
    if (register === REG_KEY_LCK_EC) return (this.values[REG_KEY_LCK_EC] & 0x70) | (this.fifo.length & 0x0f);
    if (register === REG_KEY_EVENT_A) return this.fifo.length ? this.fifo.shift() : 0;
    if (register > REG_KEY_EVENT_A && register <= REG_KEY_EVENT_J) return this.fifo[register - REG_KEY_EVENT_A] ?? 0;
    if (register >= REG_GPIO_INT_STAT_1 && register <= REG_GPIO_INT_STAT_3) {
      const value = this.values[register];
      this.values[register] = 0;
      return value;
    }
    return this.values[register];
  }

  put(register, byte) {
    if (register === REG_CFG) {
      this.values[REG_CFG] = byte;
      this.syncInt();
      return;
    }
    if (register === REG_INT_STAT) {
      this.values[REG_INT_STAT] &= ~byte;
      if (this.fifo.length) this.values[REG_INT_STAT] |= STAT_K_INT;
      this.syncInt();
      return;
    }
    if (register === REG_KEY_LCK_EC) {
      this.values[REG_KEY_LCK_EC] = byte & 0x70;
      return;
    }
    if ((register >= REG_KEY_EVENT_A && register <= REG_KEY_EVENT_J) || (register >= REG_GPIO_INT_STAT_1 && register <= REG_GPIO_DAT_STAT_3)) return;
    this.values[register] = byte;
  }

  syncInt() {
    if (!this.intPin) return;
    const mask = (this.values[REG_CFG] & 0x0f) | 0x10;
    const low = (this.values[REG_INT_STAT] & mask) !== 0;
    if (low !== this.intLow) {
      this.intLow = low;
      this.board?.drive(this.intPin, low ? false : null);
    }
  }

  pushEvent(eventByte) {
    if (this.fifo.length >= TCA8418_FIFO_MAX) {
      this.values[REG_INT_STAT] |= STAT_OVR_FLOW_INT;
      if (this.values[REG_CFG] & CFG_OVR_FLOW_M) {
        this.fifo.shift();
        this.fifo.push(eventByte);
      }
    } else {
      this.fifo.push(eventByte);
    }
    this.values[REG_INT_STAT] |= STAT_K_INT;
    this.syncInt();
  }

  isMatrixKey(key) {
    return !!(this.values[REG_KP_GPIO_1] & (1 << key.tcaRow)) && !!(this.values[REG_KP_GPIO_2] & (1 << key.tcaCol));
  }

  set(keys) {
    const ids = parseCardputerKeys(keys);
    const next = new Set(ids);
    // Release non-modifiers before modifiers and press modifiers before non-modifiers so chords never tear.
    const released = [...this.held].filter((id) => !next.has(id)).sort((a, b) => +CARDPUTER_MODIFIERS.has(a) - +CARDPUTER_MODIFIERS.has(b));
    const pressed = ids.filter((id) => !this.held.has(id)).sort((a, b) => +CARDPUTER_MODIFIERS.has(b) - +CARDPUTER_MODIFIERS.has(a));
    this.held = next;
    for (const id of released) {
      const key = BY_ID.get(id);
      if (key && this.isMatrixKey(key)) this.pushEvent(key.tcaCode);
    }
    for (const id of pressed) {
      const key = BY_ID.get(id);
      if (key && this.isMatrixKey(key)) this.pushEvent(0x80 | key.tcaCode);
    }
  }
}
