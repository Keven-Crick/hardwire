// The parts of a virtual board on the page: its displays, lamps and controls, and the board itself with live pins.
// Everything drawn here is what the emulated chip did to its pins and buses.
import { drawBoard } from './board-art.js';
import { HALO, paintPixelPart, sizeWithHalo } from './displays.js';
import { attempt, fill, h, iconButton, s } from './dom.js';
import { icon } from './icons.js';
import { nameOf } from '../netlist.js';
import { boardOf, describe } from './plan.js';
import { PART_TYPES, ROLES } from './sim/bench.js';
import { CARDPUTER_KEYS, CARDPUTER_MODIFIERS, cardputerEventKeys } from './sim/keyboard.js';
import { panelOf, PANELS, takesTouch } from './sim/panels.js';
import { beeper, loudspeaker, microphone, Sounds } from './sound.js';

const COLORS = { red: '#ff5a4f', green: '#5fe08c', blue: '#5aa9ff', yellow: '#ffc94a', orange: '#ff9340', white: '#f2f4ff' };

export class BenchView {
  screens = h('div.bench-screens');
  element = h('div.bench');
  board = null;
  shown = []; // the parts and notes that are on the page now
  views = [];
  drawn = new Map(); // part id -> the frame that is on the page
  large = null; // the id of the display that has all the room
  turns = new Map(); // id of an e-paper -> how it is held, in quarter turns
  sounds = new Sounds(); // that the user has switched on
  ears = new Sounds(); // the same for virtual microphones that hear this computer's
  seen = false; // is the Virtual Screen on show

  constructor() {
    new ResizeObserver(() => this.large && this.fit()).observe(this.screens);
  }

  // Shows this board from now on, or none. Whoever isn't on show can't be heard, and doesn't listen.
  open(board) {
    this.sounds.keep([]);
    this.ears.keep([]);
    this.board = board;
    this.shown = [];
    if (board) this.update();
  }

  // Something other than the picture changed: other parts, or a control was moved, perhaps by an agent.
  update() {
    if (!this.seen || !this.board.running) this.ears.keep([]); // nobody would notice that the microphone of this computer is still on
    const parts = [...this.board.parts.values()].filter((part) => part.type.kind !== 'chip' && (!part.spec.quiet || part.frame));
    const notes = this.notes();
    const wanted = [this.board, ...parts, ...parts.map((part) => part.type.inputs), ...notes];
    if (wanted.length !== this.shown.length || wanted.some((item, i) => item !== this.shown[i])) {
      this.shown = wanted;
      this.build(parts, notes);
    }
    for (const view of this.views) view.set?.(view.part.value);
  }

  build(parts, notes) {
    this.drawn.clear();
    this.sounds.keep(parts.map(soundOf));
    this.ears.keep(parts.map(soundOf));
    this.views = parts.map((part) => ({ part, ...VIEWS[part.spec.type](part, this) }));
    const of = (kind) => this.views.filter((view) => (view.isWide ? 'screen' : view.part.type.kind) === kind).map((view) => view.element);
    const [screens, lamps, buttons, inputs, keyboards] = [of('screen'), of('lamp'), of('button'), of('input'), of('keyboard')];
    this.pins = drawPins(this.board);
    fill(this.screens, screens);
    fill(
      this.element,
      this.screens,
      h('div.bench-side', lamps.length + buttons.length > 0 && h('div.bench-row', lamps, buttons), inputs.length > 0 && h('div.bench-inputs', inputs)),
      keyboards.length > 0 && h('div.bench-keyboard', keyboards),
      this.pins.element,
      ...notes.map((text) => h('p.bench-note', icon('info', 14), h('span', text))),
    );
    this.element.dataset.screens = screens.length;
    this.fit();
    this.paint();
  }

  // Gives one display all the room, to judge a design, or shows everything again.
  enlarge(id) {
    this.large = this.large === id ? null : id;
    this.fit();
  }

  turn(id) {
    this.turns.set(id, ((this.turns.get(id) ?? 0) + 1) % 4);
    this.fit();
  }

  fit() {
    const large = this.views.find((view) => view.fit && view.part.id === this.large);
    this.element.classList.toggle('one-large', !!large);
    for (const view of this.views) view.element.classList.toggle('large', view === large);
    this.element.style.setProperty('--usual', `${large?.fit(null) ?? 0}px`); // in a low window it scrolls, because it must not get smaller
    const { width, height } = this.screens.getBoundingClientRect();
    for (const view of this.views) view.fit?.(view === large ? [width, height] : null);
  }

  // What this board can't show, so that nobody looks for a mistake in the program instead.
  notes() {
    const { missing, wired, fits, plan, empty } = this.board;
    const other = wired && !fits && boardOf(wired);
    return [
      missing.length > 0 && `Not emulated, so the program won’t find it: ${missing.join(', ')}.`,
      !plan && wired && `The wiring plan is for ${other ? nameOf(other) : 'another board'}. This one has ${empty ? 'no external parts' : 'the standard parts'}.`,
    ].filter(Boolean);
  }

  // Called when the board shows something new, at most once per frame of the page.
  paint() {
    const { tick } = this.board;
    for (const { part, draw, follow } of this.views) {
      follow?.();
      if (!draw || this.drawn.get(part.id) === part.frame) continue;
      this.drawn.set(part.id, part.frame);
      if (part.look) draw(part.look);
    }
    if (tick) this.pins.paint(tick);
  }
}

const pinsOf = (part) => [...new Set(Object.values(part.spec.pins))].filter((end) => end && end !== 'VCC' && end !== 'GND' && !end.startsWith('@'));
const viaOf = (part) => [...new Set(Object.values(part.spec.pins).filter((end) => end?.startsWith('@')).map((end) => end.slice(1).split(':')[0]))];
const where = (part) => (part.spec.dead ? 'no power' : pinsOf(part).join(' ') || (viaOf(part).length ? `via ${viaOf(part).join(', ')}` : 'not wired'));

function caption(part, ...more) {
  const pins = pinsOf(part);
  return h('figcaption', { title: `${describe(part.spec)}. ${pins.length ? `On ${pins.join(', ')}.` : ''}` }, h('b', part.name), h('span', pins.length > 5 ? `${pins.length} pins` : where(part)), more);
}

// ---- One view per type ---------------------------------------------------------------------

// How wide those displays are on the page that are drawings. The others have pixels.
const WIDTH = { lcd1602: 326, 'lcd1602-i2c': 326, lcd2004: 326, 'lcd2004-i2c': 326, '7seg-1': 76, '7seg-4': 216, tm1637: 196 };
const RIM = 7; // around the picture
const CAPTION = 34;

// How large each pixel is: a whole number of those of the user's screen if that is near what we want, because then they are all alike.
function scaleOf(wanted, least) {
  const whole = Math.floor(wanted * devicePixelRatio + 0.01) / devicePixelRatio;
  return whole > least * wanted ? whole : wanted;
}

function screen(part, bench) {
  const { canvas, spec } = part;
  const isDrawn = spec.type in WIDTH;
  const isPaper = !!part.type.stays;
  const { corner = 0 } = spec.type in PANELS ? panelOf(spec) : {};
  if (!part.look && !isDrawn) [canvas.width, canvas.height] = spec.shape ?? spec.size.split('x').map(Number);
  const finger = h('i.finger', { hidden: true });
  const picture = h('div.picture', canvas, finger);
  const glass = h('div.glass', picture);
  const more = iconButton('maximize', 'Show it large', () => bench.enlarge(part.id));
  const turn = isPaper && iconButton('rotate', 'Hold it the other way', () => bench.turn(part.id)); // its controller can't turn the picture
  const element = h(`figure.screen-part${isPaper ? '.paper' : ''}`, { dataset: { type: spec.type } }, glass, caption(part, turn, more));
  if (takesTouch(spec)) touch(picture, (place) => bench.board.touch(part.id, place));

  let room = null;
  let shape = '';
  // -> how high it is at its usual size, with its caption
  const fit = (space = room) => {
    room = space;
    const turns = bench.turns.get(part.id) ?? 0;
    const { width, height } = canvas;
    const [w, d] = turns & 1 ? [height, width] : [width, height]; // as it is held
    const long = Math.max(w, d);
    const usual = scaleOf(isDrawn ? WIDTH[spec.type] / w : (long > 340 ? 400 : 320) / long, 0.7);
    const k = room ? scaleOf(Math.min((room[0] - 2 * RIM) / w, (room[1] - 2 * RIM - CAPTION) / d), 0.85) : usual;
    shape = `${width}x${height}`;
    glass.style.width = `${w * k + 2 * RIM}px`;
    if (isPaper) {
      picture.style.aspectRatio = `${w} / ${d}`;
      canvas.style.width = `${(100 * width) / w}%`;
      canvas.style.rotate = `${90 * turns}deg`;
    }
    canvas.style.imageRendering = Number.isInteger(k * devicePixelRatio) ? 'pixelated' : '';
    const round = (r, w, d) => (corner ? `${(100 * r) / w}% / ${(100 * r) / d}%` : '');
    canvas.style.borderRadius = round(corner, width, height);
    glass.style.borderRadius = round(corner * k + RIM, width * k + 2 * RIM, height * k + 2 * RIM);
    more.title = more.ariaLabel = room ? 'Show everything' : 'Show it large';
    more.replaceChildren(icon(room ? 'minimize' : 'maximize'));
    return usual * d + 2 * RIM + CAPTION;
  };
  let place = null;
  return {
    element,
    fit,
    draw: () => shape !== `${canvas.width}x${canvas.height}` && fit(), // the program has turned its picture
    follow() {
      if (place === part.finger) return;
      place = part.finger;
      finger.hidden = !place;
      if (place) [finger.style.left, finger.style.top] = place.map((share) => `${share * 100}%`);
    },
  };
}

// A press or a drag on the picture is a finger on the glass.
function touch(picture, tell) {
  const place = (event) => {
    const { left, top, width, height } = picture.getBoundingClientRect();
    return [(event.clientX - left) / width, (event.clientY - top) / height].map((share) => Math.min(Math.max(share, 0), 0.9999));
  };
  const lift = () => {
    if (picture.dataset.touch !== 'on') return;
    picture.dataset.touch = 'off';
    tell(null);
  };
  picture.dataset.touch = 'off';
  picture.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    picture.setPointerCapture(event.pointerId);
    picture.dataset.touch = 'on';
    tell(place(event));
  });
  picture.addEventListener('pointermove', (event) => picture.dataset.touch === 'on' && tell(place(event)));
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) picture.addEventListener(end, lift);
}

function button(part, { board }) {
  const press = (down) => part.value !== down && board.set(part.id, down);
  const { stays } = part.type;
  const letter = part.id.length <= 2 ? part.id.toUpperCase() : '';
  const key = (event, down) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) press(down);
  };
  const element = h(
    'button.key',
    stays
      ? { type: 'button', onclick: () => press(!part.value) }
      : {
          type: 'button',
          onpointerdown: (event) => {
            element.setPointerCapture(event.pointerId);
            press(true);
          },
          onpointerup: () => press(false),
          onpointercancel: () => press(false),
          onblur: () => press(false),
          onkeydown: (event) => key(event, true),
          onkeyup: (event) => key(event, false),
        },
    h('i', letter),
  );
  if (!letter) element.ariaLabel = part.name;
  return { element: h('figure.key-part', element, caption(part)), set: (value) => (element.ariaPressed = String(value)) };
}

// One number that can be set. id: the part, or one of the things that a sensor measures.
function range(id, { name, min, max, step, unit, labels }, label, board) {
  const value = h('output');
  const input = h('input', { type: 'range', min, max, step, 'aria-label': name, oninput: () => board.set(id, +input.value) });
  const digits = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return {
    element: h('label.slider-part', label, value, input),
    set: (now) => {
      input.value = now;
      input.style.setProperty('--at', `${((now - min) / (max - min)) * 100}%`);
      const picked = labels?.[Math.round((now - min) / step)];
      value.textContent = picked ?? (unit ? `${now.toFixed(digits)} ${unit}` : min === 0 && max === 1 && step === 1 ? (now ? 'High' : 'Low') : now.toFixed(digits));
    },
  };
}

const slider = (part, { board }) => range(part.id, { ...part.type, name: part.name }, h('span', { title: describe(part.spec) }, part.name, h('small', where(part))), board);

// A sensor with several of them. What is wired to something else has no slider.
function sensor(part, { board }) {
  const { volts } = board.bench;
  const all = board.inputs.filter(([id]) => id.startsWith(`${part.id}.`)).map(([id, input]) => [id.slice(part.id.length + 1), range(id, { ...input, max: input.unit === 'V' ? Math.min(volts, input.max) : input.max }, h('span', input.name), board)]);
  return {
    element: h('div.sensor-part', h('header', { title: describe(part.spec) }, part.name, h('small', where(part))), all.map(([, one]) => one.element)),
    set: (values) => all.forEach(([name, one]) => one.set(values[name])),
  };
}

const lamp = (part, body, draw) => ({ element: h('figure.lamp-part', body, caption(part)), draw });

function led(part) {
  const bulb = h('i.led', { style: { '--led': COLORS[part.spec.color] ?? COLORS.white } });
  return lamp(part, bulb, ({ level, rgb }) => {
    if (rgb) bulb.style.setProperty('--led', `rgb(${rgb.map((v) => Math.round(255 * v ** 0.45)).join(' ')})`);
    bulb.style.setProperty('--on', (rgb ? Math.max(...rgb) : level) ** 0.5);
  });
}

// Drawn to scale, 2.15 pixels to the millimetre, with room around it for the glow.
function pixels(part) {
  const [w, height] = sizeWithHalo(part.spec);
  const canvas = h('canvas', { style: { width: `${w * 2.15}px`, 'aspect-ratio': `${w} / ${height}`, margin: `${-HALO * 2.15}px` } });
  const dark = new Uint8Array(3 * 1024);
  paintPixelPart(canvas, part.spec, dark);
  return { ...lamp(part, h('div.pixels', canvas), ({ colors }) => paintPixelPart(canvas, part.spec, colors)), isWide: w > 100 };
}

function sg90(part) {
  const text = h('b', part.report());
  return lamp(part, h('div.state-lamp', text), () => (text.textContent = part.report()));
}

function relay(part) {
  const text = h('b', 'Open');
  return lamp(part, h('div.state-lamp', icon('power', 20), text), ({ level }) => {
    text.textContent = level ? 'Closed' : 'Open';
    text.parentElement.dataset.on = level;
  });
}

function dcMotor(part) {
  const rotor = s(
    'g',
    { class: 'motor-rotor' },
    s('circle', { cx: 0, cy: 0, r: 12, class: 'motor-rim' }),
    s('line', { x1: 0, y1: -11, x2: 0, y2: 11, class: 'motor-spoke' }),
    s('line', { x1: -9.5, y1: 5.5, x2: 9.5, y2: -5.5, class: 'motor-spoke' }),
    s('line', { x1: -9.5, y1: -5.5, x2: 9.5, y2: 5.5, class: 'motor-spoke' }),
    s('circle', { cx: 0, cy: -8.5, r: 2.2, class: 'motor-mark' }),
    s('circle', { cx: 0, cy: 0, r: 3.4, class: 'motor-hub' }),
  );
  const wheel = s('svg', { class: 'motor-wheel', viewBox: '-15 -15 30 30', width: 30, height: 30, 'aria-hidden': 'true' }, rotor);
  const text = h('b', 'COAST 0%');
  const body = h('div.state-lamp.motor-lamp', { dataset: { mode: 'coast' } }, wheel, text);
  return lamp(part, body, ({ mode, duty, angle }) => {
    body.dataset.mode = mode;
    body.dataset.on = +(mode === 'fwd' || mode === 'rev');
    rotor.setAttribute('transform', `rotate(${angle ?? 0})`);
    text.textContent = mode === 'fwd' || mode === 'rev' ? `${mode.toUpperCase()} ${Math.round(duty * 100)}%` : `${mode.toUpperCase()} 0%`;
  });
}

function drv8833(part) {
  const fmt = (ch) => (ch.mode === 'fwd' || ch.mode === 'rev' ? `${ch.mode.toUpperCase()} ${Math.round(ch.duty * 100)}%` : ch.mode.toUpperCase());
  const text = h('b', 'A: COAST · B: COAST');
  const body = h('div.state-lamp.driver-lamp', text);
  return lamp(part, body, ({ sleep, a, b }) => {
    body.dataset.sleep = +!!sleep;
    body.dataset.on = +(!sleep && (a.mode === 'fwd' || a.mode === 'rev' || b.mode === 'fwd' || b.mode === 'rev'));
    text.textContent = sleep ? 'SLEEP' : `A: ${fmt(a)} · B: ${fmt(b)}`;
  });
}

// ---- Sound ---------------------------------------------------------------------------------

const soundOf = (part) => `${part.spec.type} ${part.id}`;

// A button that switches the sound of a part on and off. make: see sound.js. refresh() shows whether it is on, for one that can also go off by itself.
function soundSwitch(spec, part, sounds, make, title, ...children) {
  const show = () => (element.ariaPressed = String(sounds.isOn(soundOf(part))));
  const onclick = () => {
    const done = sounds.toggle(soundOf(part), make);
    show();
    attempt(() => done).then(show);
  };
  const element = h(spec, { type: 'button', title, ariaLabel: title, onclick }, ...children);
  element.refresh = show;
  show();
  return element;
}

// How far a sound reaches on a meter, which goes from -50 dB to the loudest.
const loudness = (level) => Math.max(0, 1 + Math.log10(level || 1e-9) / 2.5);
const meter = () => h('i.loudness');
const HEAR = 'Let me hear it';

// They say what one would hear, and a click plays it.
function buzzer(part, bench) {
  const text = h('b', 'Silent');
  const body = soundSwitch('button.state-lamp', part, bench.sounds, beeper, HEAR, icon('speaker', 20), text);
  const view = lamp(part, body, ({ hz, level }) => {
    text.textContent = hz ? `${hz} Hz` : level ? 'On' : 'Silent';
    body.dataset.on = +!!(hz || level);
  });
  return { ...view, follow: () => bench.sounds.play(soundOf(part), bench.board.running ? (part.look?.hz ?? 0) : 0) };
}

function speaker(part, bench) {
  const [text, bar] = [h('b', 'Silent'), meter()];
  const body = soundSwitch('button.state-lamp', part, bench.sounds, loudspeaker, HEAR, icon('speaker', 20), h('span', text, bar));
  part.onsound = ({ sound, rate }) => bench.sounds.play(soundOf(part), sound, rate, bench.board.tick?.pace ?? 1);
  return lamp(part, body, ({ level, hz }) => {
    const reach = loudness(level);
    text.textContent = !reach ? 'Silent' : hz ? `${hz} Hz` : 'Sound';
    body.dataset.on = +!!reach;
    bar.style.setProperty('--level', reach);
  });
}

// It hears a test tone, and the room around this computer if you let it.
function ear(part, bench) {
  const { board } = bench;
  const bar = meter();
  const room = soundSwitch('button.icon-button', part, bench.ears, () => microphone((sound, rate) => board.hear(part.id, sound, rate)), 'Use the microphone of this computer', icon('mic'));
  const tone = range(part.id, { ...part.type, name: 'Test tone' }, h('span', 'Test tone'), board);
  return {
    element: h('div.sensor-part', h('header', { title: describe(part.spec) }, part.name, h('small', where(part)), room), bar, tone.element),
    set: (value) => (tone.set(value), room.refresh()),
    draw: ({ level }) => bar.style.setProperty('--level', loudness(level)),
  };
}

function keyboard(part, { board }) {
  const latched = new Set();
  const pointer = new Set();
  const phys = new Map();
  const modTimers = new Map();
  let latchTimer = null;
  const buttons = new Map();

  const sync = () => {
    const next = [...new Set([...latched, ...pointer, ...[...phys.values()].flat()])];
    if (next.length !== part.value.length || next.some((k, i) => k !== part.value[i])) board.set(part.id, next);
  };

  const hint = h('span.kbd-hint', 'Click keys or focus here to type');
  const deck = h(
    'div.kbd-deck',
    {
      tabIndex: 0,
      role: 'group',
      'aria-label': 'Cardputer 56-key keyboard',
      onfocus: () => {
        deck.dataset.focus = '1';
        hint.textContent = 'Typing active (Esc = Fn+`)';
      },
      onblur: () => {
        delete deck.dataset.focus;
        hint.textContent = 'Click keys or focus here to type';
        for (const t of modTimers.values()) clearTimeout(t);
        modTimers.clear();
        if (phys.size) {
          phys.clear();
          sync();
        }
      },
      onkeydown: (event) => {
        const keys = cardputerEventKeys(event);
        if (!keys) return;
        event.preventDefault();
        if (event.repeat) return;
        if (modTimers.has(event.code)) {
          clearTimeout(modTimers.get(event.code));
          modTimers.delete(event.code);
        }
        phys.set(event.code, keys);
        sync();
      },
      onkeyup: (event) => {
        const held = phys.get(event.code);
        if (!held) return;
        event.preventDefault();
        // Hold modifiers briefly on release so a simultaneous Shift+key / Fn+key up never tears mid-scan.
        if (held.every((k) => CARDPUTER_MODIFIERS.has(k))) {
          const code = event.code;
          clearTimeout(modTimers.get(code));
          modTimers.set(code, setTimeout(() => {
            modTimers.delete(code);
            phys.delete(code);
            sync();
          }, 25));
          return;
        }
        phys.delete(event.code);
        sync();
      },
    },
    CARDPUTER_KEYS.map((row) =>
      h(
        'div.kbd-row',
        row.map((key) => {
          const isMod = CARDPUTER_MODIFIERS.has(key.id);
          const isSpecial = key.id === 'del' || key.id === 'tab' || key.id === 'enter' || key.id === 'space';
          const baseName = key.id === 'del' ? 'del (Backspace)' : key.id === 'enter' ? 'ok (Enter)' : key.id === 'shift' ? 'Aa (Shift)' : key.id === 'space' ? 'Space' : key.id;
          const title = [baseName, key.shift && key.shift !== key.label.toUpperCase() ? `Shift: ${key.shift}` : '', key.fn ? `Fn: ${key.fn}` : ''].filter(Boolean).join(' · ');
          const sub = { up: '↑', left: '←', down: '↓', right: '→', esc: 'esc' }[key.fn] ?? (key.shift && key.shift !== key.label.toUpperCase() ? key.shift : '');
          const btn = h(
            'button.kbd-key',
            {
              type: 'button',
              tabIndex: -1,
              title,
              'aria-label': key.id,
              'aria-pressed': 'false',
              dataset: { key: key.id, ...(isMod && { mod: '1' }), ...(isSpecial && { special: '1' }) },
              onpointerdown: (event) => {
                if (event.button) return;
                event.preventDefault();
                deck.focus({ preventScroll: true });
                clearTimeout(latchTimer);
                latchTimer = null;
                if (isMod) {
                  if (latched.has(key.id)) latched.delete(key.id);
                  else latched.add(key.id);
                  sync();
                  return;
                }
                btn.setPointerCapture(event.pointerId);
                pointer.add(key.id);
                sync();
              },
              onpointerup: () => {
                if (isMod || !pointer.has(key.id)) return;
                pointer.delete(key.id);
                sync();
                if (latched.size) {
                  clearTimeout(latchTimer);
                  latchTimer = setTimeout(() => {
                    latchTimer = null;
                    latched.clear();
                    sync();
                  }, 25);
                }
              },
              onpointercancel: () => {
                if (isMod || !pointer.has(key.id)) return;
                pointer.delete(key.id);
                sync();
              },
            },
            sub && h('small', sub),
            h('span', key.label),
          );
          buttons.set(key.id, btn);
          return btn;
        }),
      ),
    ),
  );

  return {
    element: h('figure.kbd-part', deck, caption(part, hint)),
    set: (pressed) => {
      const active = new Set(Array.isArray(pressed) ? pressed : []);
      for (const [id, btn] of buttons) {
        btn.ariaPressed = String(active.has(id));
        btn.dataset.latched = latched.has(id) ? '1' : '0';
      }
    },
  };
}

const VIEWS = {
  ...Object.fromEntries(Object.entries(PART_TYPES).filter(([, { kind }]) => kind === 'screen').map(([type]) => [type, screen])),
  'neopixel-ring': pixels, 'neopixel-strip': pixels, 'neopixel-matrix': pixels,
  led, 'rgb-led': led, relay, 'bare-relay': relay, sg90, drv8833, 'dc-motor': dcMotor, buzzer, button, switch: button, 'cardputer-keyboard': keyboard, 'tca8418-keyboard': keyboard,
  potentiometer: slider, trimmer: slider, phototransistor: slider, 'light-sensor': slider, tmp36: slider, 'soil-moisture': slider,
  bme280: sensor, 'bme280-6pin': sensor, bmp280: sensor, sht40: sensor, mpu6050: sensor, ads1115: sensor, vl53l0x: sensor, hcsr04: sensor,
  module: sensor, chip: sensor,
  speaker: buzzer, max98357a: speaker, inmp441: ear, 'pdm-mic': ear,
};

// ---- The board with its pins ---------------------------------------------------------------

function drawPins(board) {
  const { bench } = board;
  const art = drawBoard(bench, board.type);
  const users = new Map(); // pin -> what is wired to it
  for (const { spec, name, frame } of board.parts.values()) {
    if (spec.quiet && !frame) continue;
    for (const [its, end] of Object.entries(spec.pins)) if (art.pins.has(end)) users.set(end, [...(users.get(end) ?? []), `${name}${/^\d$/.test(its) ? '' : ` ${its}`}`]);
  }
  const note = h('p.pin-note', { ariaLive: 'off' });
  const element = h('div.bench-board', art.svg, note);
  let over = null;
  let last = null;
  let told = 0; // when the note was written

  const tell = () => {
    if (!over || !last) return note.replaceChildren(`${bench.chip}. Point at a pin to see what it does.`);
    told = last.seconds;
    const i = bench.pins.indexOf(over);
    const role = ROLES[last.role[i]];
    const now = last.rhythm[over] ?? (['i2c', 'spi', 'uart', 'i2s', 'adc', 'pio'].includes(role) ? '' : last.level[i] ? 'high' : 'low');
    // In the circuit of a wiring plan, the pin has a voltage and perhaps a current.
    const { nodes, branches } = board.signals.meter ?? {};
    const volts = nodes?.[board.netlist.pins[over]]?.v;
    const ma = Math.abs(branches?.[`${board.netlist.board}:${over}`]?.i_ma ?? 0);
    const amounts = [volts !== undefined && `${(Math.round(volts * 100) / 100).toFixed(2)} V`, ma >= 0.05 && `${ma.toFixed(1)} mA`];
    note.replaceChildren(h('b', over), ` ${[role.length < 5 ? role.toUpperCase() : role, now, ...amounts, users.get(over)?.join(', ')].filter(Boolean).join(' · ')}`);
  };
  for (const [name, { pads }] of art.pins) {
    for (const { element: pad } of pads) {
      pad.addEventListener('pointerenter', () => ((over = name), tell()));
      pad.addEventListener('pointerleave', () => ((over = null), tell()));
    }
  }
  tell();

  // What a pin shows: its level or what it is for, and over that its glow.
  const shown = new Map();
  const show = (name, state, glow) => {
    const now = `${state} ${glow.toFixed(2)}`;
    if (shown.get(name) === now) return;
    shown.set(name, now);
    const { trace, pads } = art.pins.get(name);
    for (const part of [trace, ...pads.map((pad) => pad.element)]) {
      part.dataset.state = state;
      part.style.setProperty('--glow', glow.toFixed(2));
    }
  };
  return {
    element,
    paint(tick) {
      if (tick === last) return;
      last = tick;
      const { pins, serial } = board.signals;
      bench.pins.forEach((name, i) => {
        if (!art.pins.has(name)) return;
        const role = ROLES[tick.role[i]];
        const { glow, share } = pins[i];
        const [high, low] = glow === 1 ? ['idle', 'idle'] : ['output', 'pwm', 'pio'].includes(role) ? ['high', 'low'] : ['pulled', 'idle']; // one that never rests has no level to show
        const state = role in tick.traffic ? 'bus' : role === 'adc' ? 'analog' : tick.level[i] ? high : low;
        show(name, state, role === 'pwm' ? glow * (0.25 + 0.75 * share ** 0.5) : glow); // PWM as bright as an LED on it looks, but never so dark that it seems to be off
      });
      art.lights.led.style.opacity = pins[bench.pins.indexOf(bench.led)]?.share ** 0.5;
      if (art.lights.serial) art.lights.serial.style.opacity = 0.9 * serial;
      if (over && Math.abs(tick.seconds - told) > 0.25) tell(); // slowly enough to read. After a reset, time starts at zero again
    },
  };
}
