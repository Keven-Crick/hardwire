// What a wiring plan means: where every pin is, what is connected to what, what a wire carries, and where things lie on the
// desk. Nothing in here draws, so the virtual boards, the 3D view and the build guide share it and can't disagree.
// catalogue.py reads pins and breadboards by the same rules, and circuit.py what they are joined to. wiring.py also completes a plan, and checks.py finds its mistakes.
import PARTS from './parts.json.js';

export const PITCH = 2.54;
const QWIIC = 'black red blue yellow'; // the wires of a Qwiic or STEMMA QT cable, from GND on
const CONTACTS = { QWIIC_GND: 'ground', QWIIC_3V3: 'power', QWIIC_SDA: 'i2c-sda', QWIIC_SCL: 'i2c-scl' }; // those of a socket for one in the same order, and what they do for a part that isn't a board
const MOUTH = 0.45; // mm from the edge of a part to the mouth of such a socket
const COLUMN = 'jihgf  edcba'; // one column of a breadboard from above, with its gap. Where column 1 is on the left, row a is at the bottom
const RAILS = { tp: 'top + rail', tn: 'top − rail', bp: 'bottom + rail', bn: 'bottom − rail' };

export const TYPES = Object.fromEntries(Object.entries(PARTS.types).map(([name, t]) => [name, plugIn({ ...PARTS.types[t.like], ...t })]));

// All that is known about a part. A module or board of the user's own brings its pins along in the plan, each as "name role".
export function typeOf(part) {
  const t = TYPES[part.type];
  if (!t.own) return t;
  const pins = (part.pins ?? []).map((pin) => pin.split(' ')).map(([name, role]) => [base(name), role]);
  return plugIn({ ...t, ...part, order: pins.map(([name]) => name), pins: Object.fromEntries(pins) }); // an object alone would put 1 before VCC
}

// Puts the contacts of its sockets for a Qwiic cable among the pins of a part. Inside they are the same as those of its header for power, ground and I2C, if it has some. As plug_in() in catalogue.py
function plugIn(t) {
  if (!t.pins || !(t.qwiic || (Array.isArray(t.rows) ? t.rows : Object.values(t.rows ?? {}).flat()).some((row) => row[5] === 'qwiic'))) return t;
  const first = (role) => Object.keys(t.pins).find((pin) => t.pins[pin] === role);
  const isBoard = t.kind === 'board';
  const own = { QWIIC_GND: first('ground'), QWIIC_3V3: isBoard ? Object.keys(t.gives ?? {}).find((pin) => t.gives[pin] === 3.3) : first('power'), QWIIC_SDA: isBoard ? 'SDA' : first('i2c-sda'), QWIIC_SCL: isBoard ? 'SCL' : first('i2c-scl') };
  const same = Object.fromEntries(Object.entries(own).filter(([, pin]) => pin in t.pins));
  const roles = isBoard ? { ...CONTACTS, QWIIC_3V3: 'supply', QWIIC_SDA: 'io', QWIIC_SCL: 'io' } : CONTACTS;
  return {
    ...t,
    ...(isBoard && !same.QWIIC_3V3 && { gives: { ...t.gives, QWIIC_3V3: 3.3 } }),
    order: t.order && [...t.order, ...Object.keys(CONTACTS)],
    pins: { ...t.pins, ...roles },
    same: { ...same, ...t.same },
    pullups: t.pullups ?? Object.keys(CONTACTS).slice(2).flatMap((pin) => [pin, same[pin] ?? []].flat()),
  };
}
export const isWatts = (name) => /^[\d.,/]+ ?m?W(atts?)?$/i.test(name ?? ''); // 3W says more about a resistor, and is no name for it
export const inside = (name) => name.replace(/^(?!Schottky|Zener)[A-Z](?=[a-z]+( [a-z]|$))/, (letter) => letter.toLowerCase()); // the name of a type within a sentence: loudspeaker, but DC motor
export const nameOf = ({ type, name }) => (isWatts(name) ? `${TYPES[type].name} ${name}` : (name ?? TYPES[type].name));
export const isPrint = (name) => /^(?![a-z]\d\d?$)(?=.*\d\d)[\w-]+$/i.test(name ?? ''); // BC548, but not D12
// The numbers on parts of this size: its own, and those of others that behave like it
const numbersOf = ({ type, size }) => [size, ...(TYPES[type].alike?.[size]?.split(' ') ?? [])].filter((one) => /\d/.test(one));
// Does a type stand for several chips? Then the size of a part says which one it is: a TL072 is of the type lm358
export const isFamily = ({ chip, settings } = {}) => !!chip && !!settings?.size?.includes(chip);
export const chipOf = (part) => (isFamily(TYPES[part.type]) ? sizeNamed(part) : TYPES[part.type].chip);
// What is printed on a chip: a TLC555 says so, but on a preamplifier it says NE5532
export const printOn = (part) => (isPrint(part.name) ? part.name : (chipOf(part) ?? nameOf(part)));
// The size of a part as people should read it. Of a transistor or a diode that is what is printed on it: a 1N4003, or a 1N4003 flyback diode, is like a 1N4007, but it isn't one
export function sizeNamed(part) {
  const { type, name, size } = part;
  if ((TYPES[type].kind !== 'small' && !isFamily(TYPES[type])) || !/^\S*\d\S*$/.test(size ?? '')) return size; // NPN EBC is nothing that is printed on one
  return isPrint(name) ? name : (name?.match(new RegExp(`(?<![a-z0-9])(?:${numbersOf(part).join('|')})(?!\\d)\\w*`, 'i'))?.[0] ?? size);
}
// The number in it that we know, or undefined: BC547 for a BC547B
const modelOf = (part) => numbersOf(part).find((one) => new RegExp(`^${one}(?!\\d)`, 'i').test(sizeNamed(part)));
// What can be printed on a part of the user's that is this one, or null if people don't know it by that. A BC547B is also a BC547. But a 1N4001 is no 1N4007: it behaves like one, and withstands 50 V
// instead of 1000. Whoever wants to use it anyway chooses it for the part, as its item.
export function printsOf(part) {
  const t = TYPES[part.type];
  const print = isPrint(part.name) ? part.name : sizeNamed(part);
  if ((t.kind !== 'small' && !isFamily(t)) || t.settings?.value || !print) return null;
  if (!print.includes(' ')) return [...new Set([print, modelOf(part) ?? print, ...(t.loses ? numbersOf(part) : []), ...(/^74/.test(print) ? ['SN', 'CD', 'MC', 'MM', 'TC', 'M'].map((maker) => maker + print) : [])])]; // an LM7805 is an L7805 of another maker, and an SN74HC08N a 74HC08
  const isSame = (size) => ['rows', 'higher'].every((what) => String(t[what]?.[size]) === String(t[what]?.[print])) && (!t.loses || usual({ type: part.type, size }, 'volts') === part.volts);
  return [...t.settings.size.filter((size) => size !== print && isSame(size)), ...(t.loses ? [] : [`${print.split(' ')[0]} ${t.name.split(' ').at(-1)}`])]; // NPN EBC without a name: a 2N3904, or any other NPN with these legs. There is no such word for a regulator
}
// How many watts a part of this name takes, such as 5W, 1/4 W or 250mW, or undefined. The same as watts_in() in names.py
export function wattsIn(name = '') {
  const [, whole, parts = 1, tenths = 0, milli] = name.match(/(?<![\w.,/])(\d+)(?:\/([1-9]\d*)|[.,](\d+))? ?(m?)W(?:atts?)?(?!\w)/i) ?? [];
  return (whole && Number(`${whole}.${tenths}`) / parts / (milli ? 1000 : 1)) || undefined;
}
// What a setting of a part is if the plan doesn't say it, or undefined
export function usual({ type, size }, setting) {
  const { settings } = TYPES[type];
  const value = settings[setting][0] ?? settings[setting].default;
  return typeof value === 'object' ? value[size ?? settings.size[0]] : value;
}
// The address of our own picture of a part, or null for a module, chip or board of the user's own. drawings.py finds it for a part that somebody owns.
// On that of a chip stands its number. So it isn't one of a TL082, although that is of the same type and size as a TL072
export function drawingOf(part) {
  const { own, dip, chip, looks = [] } = TYPES[part.type];
  const look = looks.map((name) => part[name]);
  return own || (dip && !printOn(part).toUpperCase().includes(look[0] ?? chip)) ? null : `/static/parts/${[part.type, ...look].join('-')}.webp`;
}
// What a board needs to run from the battery that is wired to it: [the name of the button, x, y, side, height, width], as in the catalogue, or null
export function starter(circuit, { id, type }) {
  const { buttons, starts, same } = TYPES[type];
  return starts && [same?.['BAT+'], 'BAT+'].some((pin) => pin && circuit.net(`${id}:${pin}`).length > 1) ? [starts, ...buttons[starts]] : null;
}

// Is there anything to wire? A printed case or a stand that comes as a module of the user's own has only pins without a function.
export const hasPins = (part) => Object.values(typeOf(part).pins ?? { GND: 'ground' }).some((role) => role !== 'none');
const wireId = (wire) => `${wire.from}-${wire.to}`;

export const partOf = (end) => end.slice(0, end.indexOf(':'));
export const pinOf = (end) => end.slice(end.indexOf(':') + 1);
// GND.2 -> GND: pins that share the name before the dot are one pin inside the part. P0.13 stays whole: pin 13 of port 0.
export const base = (pin) => pin.replace(/^(?![Pp]\d{1,2}\.\d{1,2}$)(.+)\.(\d{1,2}|[a-j])$/, '$1');
const node = (end) => `${partOf(end)}:${base(pinOf(end))}`;

// ---- Places --------------------------------------------------------------------------------

// Where each pixel of a NeoPixel part is, in the order of the data, and how big the part is.
export function pixelsOf(part) {
  if (part.size) {
    const [across, down] = part.size.split('x').map(Number);
    return { mm: [across * 10, down * 10], at: Array.from({ length: across * down }, (_, i) => [(i % across) * 10 + 5, Math.floor(i / across) * 10 + 5]) };
  }
  if (part.type === 'neopixel-ring') {
    const across = { 8: 32, 12: 37, 16: 44.5, 24: 65.5 }[part.count];
    const spot = (i) => (2 * Math.PI * i) / part.count;
    return { mm: [across, across], at: Array.from({ length: part.count }, (_, i) => [across / 2 + (across / 2 - 3.4) * Math.sin(spot(i)), across / 2 - (across / 2 - 3.4) * Math.cos(spot(i))]) };
  }
  const row = Math.min(part.count, 24); // a long strip lies in rows
  return { mm: [row * 7 + 8, (Math.ceil(part.count / row) - 1) * 14 + 10], at: Array.from({ length: part.count }, (_, i) => [(i % row) * 7 + 7.5, Math.floor(i / row) * 14 + 5]) };
}

// What a type says for the size of this part, if that makes a difference. If the plan names none, for the first one
const sized = (value, { type, size }) => (value && typeof value === 'object' && !Array.isArray(value) ? value[size ?? TYPES[type].settings.size[0]] : value);

// Its screw holes: [[x, y, diameter], ...] in mm
export const screwHoles = (part) => sized(typeOf(part).holes, part) ?? [];

// The glass of its display, if that is larger than its circuit board: [x0, y0, x1, y1] in mm
export const glassOf = (part) => sized(typeOf(part).glass, part);

// Its USB sockets: [[kind, x, y, side], ...], with the middle of each mouth in mm
export const socketsOf = (part) => sized(typeOf(part).usb_at, part) ?? [];

// The plug of the cable that it needs, or undefined. Some boards take one or the other
export const usbOf = (part) => sized(typeOf(part).usb, part);

// Does it take crocodile clips?
export const hasRings = (part) => (sized(typeOf(part).rows, part) ?? []).some(([, , , , , kind]) => kind === 'rings');

// What else somebody has to buy for a board of this size: [its name, more about it], or undefined
export const extraOf = (part) => sized(typeOf(part).buy, part);

// Width, depth and, if somebody knows it, height in mm: what the part says itself, or else its type
export const bodyOf = (part) => (typeOf(part).columns ? null : part.mm) ?? sized(typeOf(part).mm, part); // mm of a breadboard is what it becomes in the finished device

// Width and depth in mm
export function sizeOf(part) {
  const t = typeOf(part);
  if (t.mm) return bodyOf(part).slice(0, 2);
  if (!t.own) return pixelsOf(part).mm;
  const n = part.pins?.length ?? 0;
  if (t.dip) return [n >= 24 ? 17.78 : 10.16, Math.ceil(n / 2) * PITCH];
  if (t.kind === 'board') return [25.4, Math.ceil(n / 2) * PITCH + 8];
  return t.qwiic ? [Math.max(n * PITCH + 3, 25.4), 17.78] : [Math.max(n * PITCH + 3, 14), 16];
}

// [{ pin, x, y, row, bare, screw, ring, cable, pad }] in mm from the far left corner, as seen from above. Pins that share a name are numbered: GND.1, GND.2.
// row counts the rows of parts.json. bare: a pin that sticks out, on a board that otherwise has sockets. screw: a terminal on top, not a pin. ring: takes a crocodile clip. cable: what fits
// there if jumper wires don't.
// pad: only for what the plan leads there, mostly a battery. It is a pad on the back of a board that has pins, too, or a contact of its socket for a battery.
// short: a row across the end of a board. On a breadboard it has no pins, so wires are soldered to it. qwiic: a contact of a socket for a Qwiic cable.
// Pads that take a soldered wire have no place here; the 3D model says where they are.
export function places(part) {
  const t = typeOf(part);
  if (t.columns) {
    const [x, y] = t.hole;
    const spots = [];
    for (let c = 0; c < t.columns; c++) {
      [...COLUMN].forEach((letter, i) => letter !== ' ' && spots.push({ pin: `${c + 1}${i < 5 ? 't' : 'b'}.${letter}`, x: x + c * PITCH, y: y + i * PITCH }));
    }
    const groups = Math.floor((t.columns + 1) / 6); // of five holes each, with a gap between them, in the middle of the board
    (t.rails ?? []).forEach((ry, r) => {
      for (let i = 0; i < 5 * groups; i++) spots.push({ pin: `${Object.keys(RAILS)[r]}.${i + 1}`, x: x + ((t.columns + 1) / 2 - 3 * groups + i + Math.floor(i / 5)) * PITCH, y: ry });
    });
    return spots;
  }
  let rows = sized(t.rows, part);
  if (!rows && t.own) {
    const names = t.order.slice(0, part.pins?.length ?? 0);
    const [w, d] = sizeOf(part);
    const half = t.kind === 'board' || t.dip ? Math.ceil(names.length / 2) : names.length;
    const right = t.dip ? names.slice(half).reverse() : names.slice(half); // a chip is counted around
    const across = Math.round((w - PITCH) / PITCH) * PITCH;
    rows =
      half < names.length
        ? [[(w - across) / 2, (d - (half - 1) * PITCH) / 2, 'down', names.slice(0, half).join(' ')], [(w + across) / 2, (d - (half - 1) * PITCH) / 2, 'down', right.join(' ')]]
        : names.length ? [[(w - (half - 1) * PITCH) / 2, 1.7, 'right', names.join(' ')]] : [];
    const [many, there] = [t.qwiic ?? 0, Object.keys(CONTACTS)];
    if (t.kind === 'board') for (let i = 1; i <= many; i++) rows.push([(w * i) / (many + 1) - 1.5, d - MOUTH, 'right', there.join(' '), 1, 'qwiic']);
    else rows.push(...[[MOUTH, d / 2 - 1.5, 'down', there.join(' '), 1, 'qwiic'], [w - MOUTH, d / 2 - 1.5, 'down', there.toReversed().join(' '), 1, 'qwiic']].slice(0, many));
  }
  if (!rows) return Object.keys(t.pins).map((pin) => ({ pin }));
  const colorOf = (names, i, kind) => (kind === 'qwiic' ? QWIIC : t.cable_colors)?.split(' ').at(/^(QWIIC_)?GND/.test(names) ? i : -1 - i);
  const spots = rows.flatMap(([x, y, way, names, step = PITCH, kind], row) =>
    names.split(' ').map((pin, i) => ({ pin, x: x + (way === 'right' ? i * step : 0), y: y + (way === 'down' ? i * step : 0), row, bare: kind === 'pins', screw: kind === 'screws', ring: kind === 'rings', pad: kind === 'battery', short: kind === 'short', qwiic: kind === 'qwiic', cable: kind === 'battery' ? `${t.plug} cable, 2 wires with loose ends` : kind === 'qwiic' ? 'Qwiic cable with loose ends' : step === PITCH ? undefined : t.cable, color: kind === 'battery' || step === PITCH ? undefined : colorOf(names, i, kind) })),
  );
  const total = Map.groupBy(spots, (s) => s.pin);
  const pads = Object.keys(t.pads ?? {}).map((pin) => ({ pin, pad: true }));
  return [...spots.map((s) => (total.get(s.pin).length > 1 ? { ...s, pin: `${s.pin}.${total.get(s.pin).indexOf(s) + 1}` } : s)), ...pads];
}

// Turns a step on the desk clockwise by a number of degrees
export function turned([dx, dy], degrees) {
  for (let i = 0; i < (degrees ?? 0) / 90; i++) [dx, dy] = [-dy, dx];
  return [dx, dy];
}

// Is it a breadboard that becomes a board with holes in the finished device? Then mm says how large that is
export const isHoled = (part) => !!typeOf(part).columns && !!part.mm;

// Where the holes of a board with holes are, along one of its sides
export function holesAlong(long) {
  const n = Math.max(1, Math.floor((long - 1.9) / PITCH) + 1);
  return Array.from({ length: n }, (_, i) => long / 2 + (i - (n - 1) / 2) * PITCH);
}

// Map(pin -> hole) for a part that is plugged into a breadboard. Screw terminals, rings, pads and a row across its end stay out of it.
export function holesOf(part) {
  const [, column, letter] = pinOf(part.on).match(/^(\d+)[tb]\.([a-j])$/);
  const spots = places(part).filter((s) => !s.screw && !s.ring && !s.pad && !s.qwiic && !s.short);
  return new Map(
    spots.map(({ pin, x, y }) => {
      const [dx, dy] = turned([(x - spots[0].x) / PITCH, (y - spots[0].y) / PITCH], part.turn);
      const i = COLUMN.indexOf(letter) + Math.round(dy);
      return [pin, `${+column + Math.round(dx)}${i < 5 ? 't' : 'b'}.${COLUMN[i]}`];
    }),
  );
}

// ---- The circuit ---------------------------------------------------------------------------

// Map(pin -> what it is for)
function rolesOf(part) {
  const t = typeOf(part);
  const swap = part.common === 'anode' ? { anode: 'cathode', cathode: 'anode' } : {};
  if (t.pins) return new Map((t.order ?? Object.keys(t.pins)).map((pin) => [base(pin), swap[t.pins[pin]] ?? t.pins[pin]]));
  const role = (pin) => (t.columns ? 'contact' : ({ GND: 'ground', NC: 'none' }[pin] ?? (t.gives?.[pin] ? 'supply' : t.takes?.[pin] ? 'power' : t.other?.[pin] ? 'in' : 'io')));
  return new Map(places(part).map(({ pin }) => [base(pin), role(t.same?.[pin] ?? base(pin))]));
}

const thousandths = (volts) => Math.round(1000 * volts) / 1000;

// The id of the cable with a plug at each end that this wire is part of, such as air:QWIIC.1-mcu:QWIIC, or undefined. The plan has the four wires of one
export const cableOf = ({ from, to }) => ([from, to].every((end) => base(pinOf(end)) in CONTACTS) ? [from, to].map((end) => end.replace(/QWIIC_\w+/, 'QWIIC')).sort().join('-') : undefined);

// A plan as a circuit. A net is all pins that copper joins. Its pins are written as in the plan, without a place: mcu:GND.
export class Circuit {
  #up = new Map();
  #nets = new Map();
  #levels = new Map();

  constructor(plan) {
    this.plan = plan;
    this.parts = new Map(plan.parts.map((part) => [part.id, { part, type: typeOf(part), roles: rolesOf(part) }]));
    const copper = plan.parts.filter(({ on }) => on).flatMap((part) => [...holesOf(part)].map(([pin, hole]) => [`${part.id}:${base(pin)}`, `${partOf(part.on)}:${base(hole)}`]));
    copper.push(...plan.wires.map(({ from, to }) => [node(from), node(to)]));
    this.#feedFromOutside(copper);
    const feet = this.#standing(copper);
    for (const [id, { part, type, roles }] of this.parts) {
      const foot = Math.min(...[...roles].filter(([, role]) => role === 'ground').map(([pin]) => feet.get(`${id}:${pin}`) ?? 0), Infinity);
      for (const [pin, role] of roles) {
        const n = `${id}:${pin}`;
        const volts = role === 'ground' ? (feet.get(n) ?? 0) : role === 'supply' && (type.gives[pin] ?? part.volts) !== undefined ? thousandths((part.volts ?? [type.gives[pin]].flat()[0]) + (Number.isFinite(foot) ? foot : 0)) : null;
        if (volts !== null) this.#levels.set(n, { volts, from: n });
      }
    }
    for (const pair of copper) this.#join(...pair);
    for (const [id, { type }] of this.parts) for (const [pin, other] of Object.entries(type.same ?? {})) if (this.#up.has(`${id}:${pin}`)) this.#join(`${id}:${pin}`, `${id}:${other}`);
    const fuses = plan.parts.filter(({ type }) => type === 'fuse').map(({ id }) => [`${id}:1`, `${id}:2`]);
    for (const _ of fuses) { // until it blows, what is on one side of a fuse is on the other one, too, also through several in a row. But they stay two nets, as in circuit.py
      for (const ends of fuses) {
        const level = this.level(ends[0]) ?? this.level(ends[1]);
        if (level) for (const net of ends.map((end) => this.#root(end))) if (!this.#levels.has(net)) this.#levels.set(net, level);
      }
    }
    this.#nets = Map.groupBy(this.#up.keys(), (n) => this.#root(n));
  }

  // A pin that gives the 5 V of USB and takes a supply as well, such as VIN of an ESP32 DevKit V1. As fed_from_outside() in circuit.py
  #feedFromOutside(copper) {
    const both = [...this.parts].flatMap(([id, { type, roles }]) => [...roles].filter(([pin, role]) => role === 'supply' && type.takes?.[pin]).map(([pin]) => [id, pin]));
    if (!both.length) return;
    const up = new Map();
    const root = (n) => (up.has(n) ? root(up.get(n)) : n);
    const diodes = [...this.parts].filter(([, { part, type }]) => sized(type.drops, part)).map(([id]) => id);
    for (const [a, b] of [...copper, ...[...this.parts].flatMap(([id, { type }]) => (type.closes ?? []).map((pair) => pair.map((pin) => `${id}:${pin}`)))]) if (root(a) !== root(b)) up.set(root(a), root(b));
    for (const [id, pin] of both) {
      const near = new Set([root(`${id}:${pin}`)]);
      for (const net of near) for (const diode of diodes) if (root(`${diode}:K`) === net) near.add(root(`${diode}:A`)); // a Set goes on to what comes in meanwhile
      const comes = ([other, { part, roles }]) => other !== id && [...roles].some(([its, role]) => (role === 'supply' || ['battery', 'supply'].includes(part.type)) && near.has(root(`${other}:${its}`)));
      if ([...this.parts].some(comes)) this.parts.get(id).roles.set(pin, 'power');
    }
  }

  // Where batteries and power supplies stand that don't stand on ground: Map(a minus or a ground -> the volts there). As standing() in circuit.py, where it is explained
  #standing(copper) {
    const cells = new Map([...this.parts].filter(([, { part }]) => ['battery', 'supply'].includes(part.type)));
    const [up, over, feet] = [new Map(), new Map(), new Map()];
    if (!cells.size) return feet;
    const climb = (n) => { // [the one that stands for its group, how many volts n is above that]
      let volts = 0;
      for (; up.has(n); n = up.get(n)) volts += over.get(n);
      return [n, volts];
    };
    const join = (a, b, volts = 0) => { // b is so many volts above a
      const [[top, low], [other, high]] = [climb(a), climb(b)];
      if (top === other) return;
      up.set(top, other);
      over.set(top, high - low - volts);
    };
    const wired = new Set(copper.flat());
    for (const pair of copper) join(...pair);
    for (const [id, { type }] of this.parts) for (const [a, b] of Object.entries(type.same ?? {})) join(`${id}:${a}`, `${id}:${b}`);
    const isCell = (n) => cells.has(partOf(n));
    const isBoard = (n) => this.kind(n) === 'board';
    const grounds = [...this.parts].filter(([id]) => !cells.has(id)).flatMap(([id, { roles }]) => [...roles].filter(([, role]) => role === 'ground').map(([pin]) => `${id}:${pin}`));
    const ends = [...[...cells.keys()].map((id) => `${id}:-`), ...grounds];
    const pins = [...wired].filter((n) => this.kind(n) !== 'breadboard').map((n) => climb(n)[0]);
    const meet = new Map(ends.map((n) => [n, pins.filter((net) => net === climb(n)[0]).length]));
    for (const [id, { part, type }] of cells) join(`${id}:-`, `${id}:+`, part.volts ?? [type.gives['+']].flat()[0]);
    const contacts = [...this.parts].flatMap(([id, { part, type }]) => (['switch', 'button', 'fuse'].includes(part.type) ? type.closes.map((pair) => pair.map((pin) => `${id}:${pin}`)) : [])).filter((pair) => pair.every((n) => wired.has(n)));
    const lows = new Set([...cells.keys()].map((id) => climb(`${id}:-`)[0]));
    const isLow = (pair) => pair.some((n) => lows.has(climb(n)[0]));
    const moved = new Set();
    for (const [a, b] of [...contacts.filter(isLow), ...contacts.filter((pair) => !isLow(pair))]) {
      if (moved.has(partOf(a)) || climb(a)[0] === climb(b)[0]) continue;
      moved.add(partOf(a));
      join(a, b);
    }
    const typeAt = (n) => this.parts.get(partOf(n)).type;
    const rank = (n) => (isCell(n) ? 0 : isBoard(n) ? 3 : typeAt(n).gives ? 2 : Number(!typeAt(n).dip));
    const high = (n) => climb(n)[1];
    for (const group of Map.groupBy(ends, (n) => climb(n)[0]).values()) {
      if (!group.some(isCell)) continue;
      const [zero] = group.toSorted((a, b) => rank(b) - rank(a) || meet.get(b) - meet.get(a) || high(a) - high(b));
      for (const n of group) {
        const volts = thousandths(high(n) - high(zero));
        if (isCell(n) ? volts : volts < 0 && !isBoard(n)) feet.set(n, volts);
      }
    }
    return feet;
  }

  #root(n) {
    for (let up; (up = this.#up.get(n) ?? n) !== n; ) n = up;
    return n;
  }

  #join(a, b) {
    for (const n of [a, b]) if (!this.#up.has(n)) this.#up.set(n, n);
    [a, b] = [this.#root(a), this.#root(b)];
    const [la, lb] = [this.#levels.get(a), this.#levels.get(b)];
    if (a === b || (la && lb && la.volts !== lb.volts)) return; // a short circuit stays apart; circuit.py reports it
    this.#up.set(a, b);
    if (la) this.#levels.set(b, la);
  }

  role(n) {
    return this.parts.get(partOf(n)).roles.get(pinOf(n));
  }

  // How many mA a transistor or a diode of this size carries, and what is printed on it if we know that one. Otherwise the number is only that of many others.
  rating(id, size) {
    const { part, type } = this.parts.get(id);
    const model = modelOf({ ...part, size });
    return { carries: type.carries?.[model] ?? type.carries?.[size], print: model && sizeNamed({ ...part, size }) };
  }

  kind(n) {
    return this.parts.get(partOf(n)).type.kind;
  }

  // Every pin on the net of this one, itself included
  net(end) {
    return this.#nets.get(this.#root(node(end))) ?? [node(end)];
  }

  // { volts, from } if a supply or ground is on this net, else undefined
  level(end) {
    return this.#levels.get(this.#root(node(end)));
  }

  // What is behind the contacts and the diodes on this net: [[a pin there, volts that are lost on the way], ...]. down: where a current goes from here, else where it comes from
  #behind(end, down) {
    return this.net(end).flatMap((n) => {
      const { part, type: { closes = [], drops: volts } } = this.parts.get(partOf(n));
      const drops = sized(volts, part);
      const ways = [...closes.flatMap(([a, b]) => [[a, b, 0], [b, a, 0]]), ...(drops ? [down ? ['A', 'K', drops] : ['K', 'A', drops]] : [])];
      return ways.filter(([here]) => here === pinOf(n)).map(([, there, lost]) => [`${partOf(n)}:${there}`, lost]);
    });
  }

  // The same if a part gets its power over this net, but only through contacts, as those of a switch, a button or a relay, or through a diode
  switched(end) {
    if (this.net(end).some((n) => this.role(n) === 'io')) return undefined;
    const feeds = (at, been) => this.net(at).some((n) => this.role(n) === 'power') || this.#behind(at, true).some(([next]) => !been.includes(this.#root(next)) && !this.level(next) && feeds(next, [...been, this.#root(next)]));
    const comes = (at, been) => {
      for (const [next, lost] of this.#behind(at, false)) {
        const level = this.level(next) ?? (been.includes(this.#root(next)) ? undefined : comes(next, [...been, this.#root(next)]));
        if (level?.volts > lost) return { ...level, volts: thousandths(level.volts - lost) };
      }
    };
    const here = [this.#root(node(end))];
    return feeds(end, here) ? comes(end, here) : undefined;
  }

  // The same as net(), and on through resistors, diodes and level shifters up to the next supply or ground. A fuse is no end
  reach(end) {
    const seen = new Set(this.net(end));
    for (const n of seen) {
      const { part, type } = this.parts.get(partOf(n));
      if (part.type !== 'fuse' && this.level(n)) continue;
      for (const pair of ['resistor', 'fuse'].includes(part.type) ? [['1', '2']] : type.drops ? [['A', 'K']] : (type.links ?? [])) {
        if (pair.includes(pinOf(n))) for (const m of this.net(`${part.id}:${pair[+(pair[0] === pinOf(n))]}`)) seen.add(m);
      }
    }
    return [...seen];
  }

  // Is this an output of an H-bridge, for a motor or a speaker? It has the volts of its supply, whatever the signals of this part have
  bridges(n) {
    return this.role(n) === 'contact' && !!this.parts.get(partOf(n)).type.bridge;
  }

  // Voltage of a high signal at this pin, or undefined while its part has no power
  logic(n) {
    const { type, roles } = this.parts.get(partOf(n));
    if ((type.logic || type.levels?.[pinOf(n)]) && !this.bridges(n)) return type.levels?.[pinOf(n)] ?? type.logic;
    if (type.track) return Math.max(...type.track.map((pin) => this.level(`${partOf(n)}:${pin}`)?.volts ?? 0)) || undefined; // up to the higher one of its ends
    const feeds = [...roles.keys()].filter((pin) => roles.get(pin) === 'power');
    const feed = `${partOf(n)}:${this.bridges(n) ? type.bridge : (feeds.find((pin) => pinOf(n).startsWith(pin)) ?? feeds[0])}`;
    return (this.level(feed) ?? this.switched(feed))?.volts;
  }
}

const RANK = { io: 0, supply: 1, ground: 1, out: 2, analog: 2, 'uart-tx': 2 };

// Map(part id -> { pin: [ends that carry the same signal] }). Pins of the board come first, then those that give a signal.
// Breadboards, resistors, diodes and level shifters only pass a signal on, so they aren't in it.
export function wiredTo(plan) {
  const c = new Circuit(plan);
  const passes = (n) => ['breadboard', 'small'].includes(c.kind(n));
  const rank = (n) => (c.kind(n) === 'board' ? 0 : 10) + (RANK[c.role(n)] ?? 3);
  return new Map(
    [...c.parts].map(([id, { roles }]) => [
      id,
      Object.fromEntries(
        [...roles.keys()].map((pin) => {
          const me = `${id}:${pin}`;
          return [pin, c.reach(me).filter((n) => n !== me && !passes(n)).sort((a, b) => rank(a) - rank(b))];
        }),
      ),
    ]),
  );
}

// ---- What a wire carries -------------------------------------------------------------------

// In order of what says most about a wire: [the role of a pin on it, in words, usual colour]
const CARRIES = [
  ['i2c-sda', 'I2C data', 'blue'],
  ['i2c-scl', 'I2C clock', 'yellow'],
  ['spi-sck', 'SPI clock', 'yellow'],
  ['spi-mosi', 'SPI data, from the board', 'green'],
  ['spi-miso', 'SPI data, to the board', 'white'],
  ['spi-cs', 'SPI select', 'gray'],
  ['i2s-sck', 'I2S clock', 'yellow'],
  ['i2s-ws', 'I2S left or right', 'purple'],
  ['uart-rx', 'serial data, from the board', 'green'],
  ['uart-tx', 'serial data, to the board', 'white'],
  ['analog', 'analog voltage'],
  ['out', 'signal, to the board'],
  ['in', 'signal, from the board'],
  ['anode', 'LED'],
  ['cathode', 'LED'],
  ['contact', 'switch'],
];
const OTHERS = ['green', 'white', 'blue', 'yellow', 'gray', 'brown', 'purple']; // red, orange and black are for power

// How the colours of jumper wires look on a screen
export const WIRE_COLORS = { black: '#2c2e33', brown: '#7b4a2b', red: '#dc3440', orange: '#ec8a2c', yellow: '#ecc92f', green: '#2fae63', blue: '#3a86e0', purple: '#9163c4', gray: '#8d9299', white: '#eceef0' };

const SIDE = { board: 0, breadboard: 1 };

// For each wire of a plan: { id, from, to, flip, note, carries, volts, color, gpio, pullups, also }. flip: it reads better from `to` to
// `from`, because that is the side of the board. gpio: the pin of the board that has this signal. also: the other pins that get it.
// note: that of the plan, and with the first wire that feeds a board what its card says about this inlet, such as a jumper to move
// spots: from plugs(). A wire that is part of a cable has the colour that it has there
export function describe(plan, spots = []) {
  const c = new Circuit(plan);
  const supplies = [...new Set(plan.wires.map((w) => c.level(w.from)?.volts).filter((volts) => volts > 0))].sort((a, b) => b - a);
  const signals = plan.wires.map(({ from, to, color }, i) => {
    const level = c.level(from) ?? c.level(to) ?? c.switched(from);
    const all = c.reach(from);
    const users = all.filter((n) => !['board', 'breadboard', 'small'].includes(c.kind(n)) && !['power', 'ground', 'none'].includes(c.role(n)));
    const [role, words, usual] = (!level && CARRIES.find(([r]) => users.some((n) => c.role(n) === r))) || [];
    const normal = level ? (level.volts === 0 ? 'black' : level.volts < 0 ? 'blue' : supplies.length > 1 && level.volts === supplies.at(-1) ? 'orange' : 'red') : usual;
    return { level, all, users, role, words, fixed: color ?? spots[i]?.find((s) => s.color)?.color ?? normal };
  });
  // Signals without a usual colour take turns. Each skips those of other wires to the same part, as long as one is left
  const [colors, taken] = [new Map(), new Map(plan.parts.map(({ id }) => [id, new Set()]))];
  const take = (users, color) => users.forEach((n) => taken.get(partOf(n)).add(color));
  for (const { users, fixed } of signals) if (fixed) take(users, fixed);
  for (const { all, users, fixed } of signals) {
    const key = all.toSorted()[0];
    if (fixed || colors.has(key)) continue;
    const turns = OTHERS.map((_, k) => OTHERS[(colors.size + k) % OTHERS.length]);
    colors.set(key, turns.find((color) => !users.some((n) => taken.get(partOf(n)).has(color))) ?? turns[0]);
    take(users, colors.get(key));
  }
  const fed = new Set();
  return plan.wires.map((wire, i) => {
    const { from, to } = wire;
    const inlet = [from, to].map(node).find((n) => c.kind(n) === 'board' && c.role(n) === 'power' && !fed.has(n));
    fed.add(inlet);
    const note = [wire.note, inlet && c.parts.get(partOf(inlet)).type.notes?.[pinOf(inlet)]].filter(Boolean).join('. ') || undefined;
    const { level, all, users, role, words, fixed } = signals[i];
    const bridge = users.find((n) => c.bridges(n)); // it says the volts of a motor, and the motor says what the wire is for
    const chief = users.find((n) => c.role(n) === role && n !== bridge) ?? bridge;
    const pin = all.find((n) => c.role(n) === 'io');
    const inner = (n) => (c.kind(n) === 'board' ? n : `${partOf(n)}:${c.parts.get(partOf(n)).type.same?.[pinOf(n)] ?? pinOf(n)}`); // SDA in the header of a sensor and in its sockets is one pin
    const others = Map.groupBy([...users, pin].filter((n) => n && ![node(from), node(to)].some((end) => inner(end) === inner(n))), inner);
    return {
      id: wireId(wire),
      from,
      to,
      flip: (SIDE[c.kind(from)] ?? 2) > (SIDE[c.kind(to)] ?? 2),
      note,
      color: fixed ?? colors.get(all.toSorted()[0]),
      carries: level ? (level.volts ? 'power' : 'ground') : role === 'contact' ? inside(c.parts.get(partOf(chief)).type.name) : ((pin ? words : words?.split(',')[0]) ?? 'signal'),
      volts: level?.volts ?? (role === 'analog' ? c.logic(chief) : ((pin && c.logic(pin)) ?? (chief && c.logic(bridge ?? chief)))),
      gpio: level ? undefined : pin,
      pullups: role?.startsWith('i2c') ? all.filter((n) => c.parts.get(partOf(n)).type.pullups?.includes(pinOf(n))) : [],
      also: level ? [] : [...others.values()].map(([n]) => n),
    };
  });
}

// The part or wire that a problem is about, as its id, or undefined if it is about the file
export function placeOf(plan, { field }) {
  const [, kind, index] = field.match(/^(wires|parts)\.(\d+)/) ?? [];
  return kind && (kind === 'wires' ? wireId(plan.wires[index]) : plan.parts[index].id);
}

export const isError = (problem) => problem.level !== 'warning';
export const askToFix = (problems) => `${problems.some(isError) ? 'Fix the wiring plan' : 'Help me with these points of the wiring plan, one after the other'}:\n${problems.map((p) => `- ${p.field}: ${p.message}`).join('\n')}`;

// What is printed next to a pin on the real part
export function printed(part, pin) {
  const t = typeOf(part);
  const labels = (t.labels && t.settings?.size && sized(t.labels, part)) ?? t.labels; // some sizes have other words there
  const label = labels?.[pin] ?? labels?.[base(pin)];
  return label ?? (t.short && t.prefix ? base(pin).replace(new RegExp(`^${t.prefix}(?=.*\\d)`), t.short === true ? '' : t.short) : base(pin));
}

// The number of a pin on a header whose pins are counted across, such as 11 for GPIO17 of a Raspberry Pi, or undefined. A pin that is there more than once needs its place, such as GND.5
export function numberOf(part, pin) {
  const all = typeOf(part).numbers ? places(part).map((s) => s.pin) : [];
  const [i, half] = [all.indexOf(pin), all.length / 2];
  return i < 0 ? undefined : 2 * (i % half) + (i < half ? 1 : 2);
}

// bb:12t.c -> c12, bb:tp.3 -> top + rail: how a breadboard names its holes
export function holeName(pin) {
  const [, column, letter] = pin.match(/^(\d+)[tb]\.([a-j])$/) ?? [];
  return column ? letter + column : (RAILS[base(pin)] ?? `column ${parseInt(pin, 10)}`);
}

// How to say where a wire goes: { part, pin, print, number, hole }. print is there if the part has another word next to that pin, number if there is none and people have to count, hole if
// the wire goes into a breadboard. spot is from plugs().
export function ending(parts, end, spot) {
  const part = parts.get(partOf(end));
  const pin = base(pinOf(end));
  if (TYPES[part.type].columns) return { part: nameOf(part), pin: holeName(spot.pin), hole: holeName(spot.pin) };
  const number = spot.part === part.id ? numberOf(part, spot.pin) : undefined;
  const print = number ? pin : printed(part, spot.part === part.id ? spot.pin : pin);
  const plain = pin.replace(/^[A-Z]+(?=\d)/, ''); // 8 for GPIO8 needs no mention
  return { part: nameOf(part), pin, print: print === pin || print === plain ? undefined : print, number, hole: spot.part === part.id ? undefined : holeName(spot.pin) };
}

// ---- The desk ------------------------------------------------------------------------------

// A model may overhang the pins. Leave room for it without moving those pins.
export const footprint = (part) => sizeOf(part).map((n, i) => Math.max(n, part.model_mm?.size[i] ?? 0));

const GAP = 13; // mm between parts, so that wires and names have room. Twice as much where plugs stick out at the side, and four times as much where crocodile clips do
const gapOf = (part) => (hasRings(part) ? 4 : TYPES[part.type].sideways || typeOf(part).pins?.QWIIC_GND ? 2 : 1) * GAP;

// Where every part lies: Map(id -> { part, x, y, w, d, turn, on }). x and y are its middle in mm, right and towards you; w and d
// its size as it lies. A part without a place of its own goes where its wires are shortest.
export function arrange(plan) {
  const desk = new Map();
  const byId = new Map(plan.parts.map((p) => [p.id, p]));
  const put = (part, x, y, turn = part.turn ?? 0) => {
    const [w, d] = turned(footprint(part), turn).map(Math.abs);
    desk.set(part.id, { part, x, y, w, d, turn, on: part.on ? partOf(part.on) : null });
  };
  const plugIn = (id) => {
    for (const part of plan.parts) {
      if (!part.on || partOf(part.on) !== id) continue;
      const bread = desk.get(id);
      const turn = ((part.turn ?? 0) + bread.turn) % 360;
      const hole = spotOf(bread, places(bread.part).find((p) => p.pin === pinOf(part.on)));
      const [w, d] = sizeOf(part);
      const { x, y } = places(part)[0];
      const [dx, dy] = turned([x - w / 2, y - d / 2], turn);
      put(part, hole.x - dx, hole.y - dy, turn);
    }
  };
  const add = (part, x, y) => {
    put(part, x, y);
    if (TYPES[part.type].columns) plugIn(part.id);
  };

  const free = plan.parts.filter((p) => !p.on && !p.at);
  for (const part of plan.parts) if (part.at && !part.on) add(part, ...part.at);
  // breadboards first, then boards, then whatever has most wires to what is there already
  const order = { breadboard: 0, board: 1 };
  const links = (part) => plan.wires.flatMap(({ from, to }) => (partOf(from) === part.id ? [[from, to]] : partOf(to) === part.id ? [[to, from]] : []));
  while (free.length) {
    const score = (p) => (order[TYPES[p.type].kind] ?? 2) * 1000 - links(p).filter(([, other]) => desk.has(partOf(other))).length;
    const part = free.splice(free.indexOf(free.reduce((a, b) => (score(b) < score(a) ? b : a))), 1)[0];
    add(part, ...spotFor(part, links(part), desk));
  }
  return new Map([...byId.keys()].map((id) => [id, desk.get(id)]));
}

// The place on the desk of a pin of a part that lies there
const spotOf = ({ part, x, y, turn }, pin) => {
  if (pin?.x === undefined) return { x, y };
  const [w, d] = sizeOf(part);
  const [dx, dy] = turned([pin.x - w / 2, pin.y - d / 2], turn);
  return { x: x + dx, y: y + dy };
};
const middle = (spots) => ({ x: spots.reduce((sum, s) => sum + s.x, 0) / spots.length, y: spots.reduce((sum, s) => sum + s.y, 0) / spots.length });
const away = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const PLUG = [13, 30]; // mm that the plug of a USB cable needs in front of its socket: across, and along with the start of the cable
const SIDES = { far: [0, -1], near: [0, 1], left: [-1, 0], right: [1, 0] };

// A box of a part that lies there. (x, y) is its middle, from the far left corner of the part.
const boxOf = (o, x, y, w, d) => {
  const [bw, bd] = turned([w, d], o.turn).map(Math.abs);
  return { ...spotOf(o, { x, y }), w: bw, d: bd };
};
// What a part covers: its own size, and a radio module that sticks out over its far edge
const covers = (o) => {
  const [a, b] = TYPES[o.part.type].over ?? [];
  return b ? [o, boxOf(o, sizeOf(o.part)[0] / 2, -b / 2, a, b)] : [o];
};
// The room in front of its USB sockets
const cables = (o) =>
  socketsOf(o.part).map(([, x, y, side]) => {
    const [[across, along], [dx, dy]] = [PLUG, SIDES[side]];
    return boxOf(o, (x ?? sizeOf(o.part)[0] / 2) + (dx * along) / 2, y + (dy * along) / 2, dx ? along : across, dy ? along : across);
  });

function spotFor(part, links, desk) {
  if (!desk.size) return [0, 0];
  const there = [...desk.values()].map((o) => ({ ...o, gap: Math.max(gapOf(part), gapOf(o.part)) }));
  const [w, d] = turned(footprint(part), part.turn).map(Math.abs);
  const pins = Map.groupBy(places(part), (p) => base(p.pin));
  const pulls = links
    .filter(([, other]) => desk.has(partOf(other)))
    .map(([mine, other]) => {
      const o = desk.get(partOf(other));
      const same = places(o.part).filter((p) => p.pin === pinOf(other) || base(p.pin) === base(pinOf(other)));
      return { pin: middle((pins.get(base(pinOf(mine))) ?? [{}]).map((p) => spotOf({ part, x: 0, y: 0, turn: part.turn ?? 0 }, p))), to: middle(same.map((p) => spotOf(o, p))) };
    });
  const all = middle(there);
  for (const o of desk.values()) if (o.on) there.push(...cables(o).map((room) => ({ ...room, gap: 0 }))); // the cable of a board on a breadboard
  let best = null;
  const consider = (x, y) => {
    if (there.some((o) => Math.abs(x - o.x) < (w + o.w) / 2 + o.gap - 0.01 && Math.abs(y - o.y) < (d + o.d) / 2 + o.gap - 0.01)) return;
    const wires = pulls.reduce((sum, { pin, to }) => sum + away({ x: x + pin.x, y: y + pin.y }, to), 0) / (pulls.length || 1);
    const cost = wires + 0.35 * Math.hypot(x - all.x, 1.25 * (y - all.y)); // a desk is wider than deep
    if (!best || cost < best.cost) best = { cost, x, y };
  };
  for (const o of there) {
    const [dx, dy] = [(w + o.w) / 2 + o.gap, (d + o.d) / 2 + o.gap];
    for (let t = -1; t <= 1.001; t += 0.1) {
      for (const side of [-1, 1]) {
        consider(o.x + side * dx, o.y + t * dy);
        consider(o.x + t * dx, o.y + side * dy);
      }
    }
  }
  return [best.x, best.y];
}

// The parts whose two sockets for Qwiic cables change places: inside they are the same, and the number in the plan only says which wires belong to one cable. So each cable goes into the nearer one
function swapped(plan, desk) {
  const [those, parts] = [new Set(), [...desk.values()].filter(({ part }) => typeOf(part).same?.QWIIC_GND || typeOf(part).qwiic).map((o) => [o.part.id, places(o.part).map((p) => ({ ...spotOf(o, p), pin: p.pin }))])];
  const pairs = parts.filter(([, spots]) => spots.some(({ pin }) => pin === 'QWIIC_GND.2')).map(([id]) => id);
  if (!pairs.length) return those;
  const known = new Map(parts);
  const at = (end) => {
    const o = desk.get(partOf(end));
    const pin = inSocket(end, those);
    const some = (known.get(o.part.id) ?? places(o.part).map((p) => ({ ...spotOf(o, p), pin: p.pin }))).filter((p) => p.pin === pin || base(p.pin) === pin);
    return middle(some.length ? some : [o]);
  };
  const wires = plan.wires.filter(({ from, to }) => [from, to].some((end) => base(pinOf(end)) === 'QWIIC_GND')); // one of each cable says enough
  const long = () => wires.reduce((sum, { from, to }) => sum + away(at(from), at(to)), 0);
  const turn = (id) => those.delete(id) || those.add(id);
  for (let isShorter = true; isShorter; ) {
    isShorter = false;
    for (const id of pairs) {
      const before = long();
      turn(id);
      if (long() < before - 0.01) isShorter = true;
      else turn(id);
    }
  }
  return those;
}
// The pin that this end is at, if its part is one of those
const inSocket = (end, those) => (those.has(partOf(end)) ? pinOf(end).replace(/^(QWIIC_\w+\.)([12])$/, (_, name, n) => name + (3 - n)) : pinOf(end));

// For each wire the two places where it is plugged in: [{ end, part, pin, x, y, row, bare, screw, ring, cable }, ...]. A wire to a part on a breadboard goes into
// a free hole of the same strip, so part is then the breadboard and pin the hole. x and y are missing for a solder pad.
export function plugs(plan, lying = null) {
  const desk = lying ?? arrange(plan);
  const taken = new Set(); // holes and pins that hold something
  const holes = new Map();
  for (const part of plan.parts) {
    if (!part.on) continue;
    holes.set(part.id, holesOf(part));
    for (const hole of holes.get(part.id).values()) taken.add(`${partOf(part.on)}:${hole}`);
  }
  const turnedRound = lying ? swapped(plan, desk) : new Set();
  const seated = [...desk.values()].filter((o) => o.on);
  const [bodies, rooms] = [seated.flatMap(covers), seated.flatMap(cables)];
  const under = (s, boxes) => boxes.some((o) => Math.abs(s.x - o.x) < o.w / 2 + 0.6 && Math.abs(s.y - o.y) < o.d / 2 + 0.6);
  // The strips that a wire to this end can use: the one that it names, or those that this pin and its twins are plugged into. Beside a breadboard, a pin and its twins count as one strip.
  const stripsOf = (end) => {
    const { part, on } = desk.get(partOf(end));
    const strips = on ? [...holes.get(part.id)].filter(([pin]) => base(pin) === base(pinOf(end))).map(([, hole]) => `${on}:${base(hole)}`) : [];
    return strips.length ? strips : [`${part.id}:${base(pinOf(end))}`];
  };
  const stripOf = (s) => `${s.part}:${base(s.pin)}`;
  const waiting = plan.wires.flatMap((wire) => [stripsOf(wire.from), stripsOf(wire.to)]); // for each end that has no place yet
  const options = (end) => {
    const { part } = desk.get(partOf(end));
    const strips = stripsOf(end);
    const home = desk.get(partOf(strips[0])); // the part itself, or the breadboard that this pin is in
    const spots = places(home.part)
      .map((p) => ({ end, part: home.part.id, pin: p.pin, row: p.row, bare: p.bare, screw: p.screw, ring: p.ring, cable: p.cable, color: p.color, qwiic: p.qwiic, pad: p.pad || (p.short && !!home.on), ...(p.x === undefined ? {} : spotOf(home, p)) }))
      .filter((s) => strips.includes(stripOf(s)));
    const free = spots.filter((s) => !taken.has(`${s.part}:${s.pin}`));
    const all = TYPES[home.part.type].columns ? free.filter((s) => !under(s, bodies)) : free;
    // A strip keeps its last open holes for the wires that can't go anywhere else
    const roomy = strips.filter((strip) => all.filter((s) => stripOf(s) === strip).length > waiting.filter((some) => some.every((one) => one === strip)).length);
    const spare = all.filter((s) => roomy.includes(stripOf(s)));
    const open = spare.length ? spare : all;
    const named = open.filter((s) => (home.part !== part ? base(s.pin) === base(holes.get(part.id).get(pinOf(end)) ?? '') : s.pin === inSocket(end, turnedRound))); // GND.2 or hole 5t.c: what the plan names, if there is room
    const easy = (some) => some.filter((s) => !under(s, rooms)); // not in front of a USB socket
    return [easy(named), named, easy(open), open, free, spots].find((some) => some.length);
  };
  const where = (spot) => (spot.x === undefined ? desk.get(spot.part) : spot);
  const take = (spots, to) => {
    const nearest = spots.reduce((a, b) => (away(where(b), to) < away(where(a), to) ? b : a));
    taken.add(`${nearest.part}:${nearest.pin}`);
    waiting.shift();
    return nearest;
  };
  return plan.wires.map((wire) => {
    const a = take(options(wire.from), middle(options(wire.to).map(where))); // before the other end chooses, because that can be in the same strip
    return [a, take(options(wire.to), where(a))];
  });
}
