// A case for a build, to print in two parts: a base and a lid. The board lies on the base with its USB socket in the near wall. Whatever has to
// be seen, heard or pressed sits behind the lid. Nothing in here draws or needs a page, so the 3D view, the STL file and the tests all get
// the same shape.
//
// x goes right, y towards you and z up, in mm, from the far left corner of the room inside. The case stands on z = 0.
import { exactness, wallFor } from './bench.js';
import { arrange, base as nameOnly, Circuit, hasPins, holesAlong, holesOf, isHoled, partOf, PITCH, places as pinsOf, plugs as endsOf, sizeOf, starter, turned, TYPES } from './netlist.js';
import { Body, boxOf, circle, closed, rect, stl, volumeOf } from './solid.js';
import { threeMf } from './threemf.js';

const FLOOR = 2;
const LID = 2;
const BEVEL = 1.2; // of the outer edges, at 45 degrees. Nothing hangs over further than that, so nothing needs support
const ROUND = 3; // radius of the corners inside
const FENCE = 1.4; // thickness of what holds a part, if two lines of the nozzle aren't more
const APART = 2.4; // between two parts, if a fence with the usual air on both sides doesn't need more
const WIRES = 2; // between a part in the base and one in the lid, or the circuit board above it, and what they need to get past a battery
const RIM = 1.8; // how far the inner half of the base's wall reaches into the lid
const BESIDE = 8; // between base and lid on the bed of the printer. Each has room for a brim
const CORNER = 10; // from the corner of a bed whose size nobody knows
// The diameter of the hole for a screw itself, for its countersunk head, for its thread in plain plastic, and for an insert that is pressed in with a soldering iron. They are 0.2 mm wider than they should
// be, because a printer makes them smaller. And how deep that last hole has to be.
const SCREWS = { M3: [3.6, 6.4, 2.6, 4.2, 6], 'M2.5': [3, 5.4, 2.2, 4.2, 5], M2: [2.5, 4.6, 1.7, 3.4, 4] };
const CAPS = { M3: 6, 'M2.5': 5, M2: 4.2 }; // the same for a head that is a cylinder. It is as high as the thread is wide
const INSERTS = { M3: 4.6, 'M2.5': 4.6, M2: 3.6 }; // how wide the inserts are outside that those holes are for. Kits differ, and in a hole that is too wide one turns or falls out
const melts = (wide) => 0.87 * wide + 0.2; // the hole for one that is this wide: the smooth ring at its end just goes in, and its knurls sink into the plastic
const LENGTHS = [6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 30, 35, 40, 45, 50, 55, 60];
const BUSHES = { M3: [5, 4, 3], 'M2.5': [4, 3, 2.5], M2: [3, 2] }; // how long inserts are that kits have. The first is the usual one
const PROUD = 0.2; // how far the outside of the lid stands above a glass that is flush with it. So the case lies on that, and not on the edge of the glass
const LEVER = 12; // how far a screw can be from the walls at its corner of the case. Beyond that the lid can gape there
const PLAY = 0.1; // between a board that the screws go through and the posts above it. Its display has as much to the lid, so whoever presses on that doesn't press only on the glass
const POCKET = 2.4; // how much further in the wall reaches at a USB socket. It holds the sleeve of the plug, so the cable doesn't pull at the solder
const WEB = 1; // what stays of it around the socket itself, if the sleeve still gets near enough to that and the nozzle can print it. At a USB-C socket it can be thinner
const NEAR = 0.35; // that is: a USB-C plug is 6.65 long and its socket 6.2 deep, give or take 0.1 and 0.2, so one that stops further out may lose contact. The other kinds have at least 1.2 to spare, say the specifications of USB
const REACH = 12; // how far behind the wall a socket can be, or a button. Beyond that nothing gets there
const NOTCH = 18; // how wide the way to an SD card is, for a finger
const HOLD = 1.2; // of the wall that stays in front of a board whose USB plug is part of it. By the drawings of USB a socket touches a plug 3.9 deep, give or take 0.45, and on a Digispark the contacts for the data begin 2.05 behind its tip. So 6.4 mm of it have to come out, also when it pushes the board back
const GIVE = 0.9; // of what is around a plug: few are as wide as the standard allows, and the opening for one also goes through a post, up to 0.8 mm from the screw
const SKIN = 0.8; // what stays between a pocket and the outside
const BEND = 10; // what a cable needs besides the way to its plug, so that it can turn there and nothing pulls at it
const AERIAL = 10; // between the aerial of a board and metal beside the board, such as a battery. So says u-blox for its radio modules. Espressif recommends 15, if there is room
const SLOT = 1.7; // width of the slots for sound and air, and of what stays between them
const DENSITY = { PLA: 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21 }; // grams in a cubic cm

// The sleeve of a plug: the widest and highest that the standard allows, with some air, and the radius of its corners. a2 is two USB-A sockets, one above the other. For HDMI we have found no such limit, so those
// have room for more than usual plugs. Between two micro HDMI sockets side by side there isn't any for larger ones
const SLEEVES = { c: [12.9, 7.2, 2.6], micro: [11.4, 9, 2.4], mini: [12.2, 9.6, 2.4], a: [16.8, 8.8, 1.6], 'a-up': [8.8, 16.8, 1.6], b: [13.2, 12.2, 1.2], jack: [11.4, 11.4, 5.7], audio: [10.4, 10.4, 5.2],
  a2: [16.8, 16.7, 1.6], hdmi: [21.5, 12.5, 2], 'mini-hdmi': [16.8, 10, 2], 'micro-hdmi': [12, 8.5, 2] };
const isUsb = ({ kind }) => ['c', 'micro', 'mini', 'a', 'a-up', 'a2', 'b'].includes(kind);
const NAMES = { c: 'USB-C', micro: 'Micro-USB', mini: 'Mini-USB', a: 'USB-A', 'a-up': 'USB-A', a2: 'USB-A', b: 'USB-B', jack: 'power', audio: 'audio', net: 'network', hdmi: 'HDMI', 'mini-hdmi': 'mini HDMI', 'micro-hdmi': 'micro HDMI' };
const nameOfPort = ({ kind }, id) => (kind === 'plug' ? `the USB plug of ${id}` : `the ${NAMES[kind]} socket of ${id}`);

const SIDES = { far: [0, -1], near: [0, 1], left: [-1, 0], right: [1, 0] };
const TO_NEAR = { near: 0, right: 90, far: 180, left: 270 }; // degrees clockwise that bring a side to the near wall
const RANK = { window: 0, eye: 0, lamp: 1, mic: 2, key: 3, air: 3, speaker: 4 }; // from the far end to the near one, if there is a choice

// A part at its place. (x, y) is its middle, z the height of its underside.
class Place {
  constructor(part, turn = 0) {
    Object.assign(this, { part, turn, x: 0, y: 0, z: 0 });
  }

  // Where a point of the part is
  at(x, y) {
    const [dx, dy] = turned([x - this.part.w / 2, y - this.part.d / 2], this.turn);
    return [this.x + dx, this.y + dy];
  }

  // The same for a rectangle
  area([x0, y0, x1, y1]) {
    const [[a, b], [c, d]] = [this.at(x0, y0), this.at(x1, y1)];
    return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
  }

  // Everything that it is made of: [[x0, y0, x1, y1, from, to], ...]
  boxes() {
    return this.part.boxes.map(([x0, y0, z0, x1, y1, z1]) => [...this.area([x0, y0, x1, y1]), this.z + z0, this.z + z1]);
  }

  room() {
    return hull(this.part.boxes.map(([x0, y0, , x1, y1]) => this.area([x0, y0, x1, y1])));
  }

  // A line around its display, if that has no corners, as far away from it as `by` says
  around(by) {
    const { rim, round, w } = this.part;
    if (!rim) return round ? circle(...this.at(w / 2, round), round + by, 96) : null;
    const points = rim.map((at) => this.at(...at));
    const [x0, y0, x1, y1] = hull(points.map(([x, y]) => [x, y, x, y]));
    const middle = [(x0 + x1) / 2, (y0 + y1) / 2];
    return points.map((at) => at.map((n, k) => n + (by * (n - middle[k])) / Math.hypot(at[0] - middle[0], at[1] - middle[1])));
  }
}

// How high everything on a part is. With a board with holes its front counts: caps and knobs on it go through the lid
const topsOf = ({ part }) => (part.face ? [part.face - 0.9] : part.boxes.map((box) => box[5]));

const hull = (areas) => [0, 1, 2, 3].map((k) => Math[k < 2 ? 'min' : 'max'](...areas.map((a) => a[k])));
const grown = ([x0, y0, x1, y1], by) => [x0 - by, y0 - by, x1 + by, y1 + by];
const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const between = (low, high) => (n) => Math.max(low, Math.min(high, n));
// Do posts at these places carry something alone? Only if its middle lies between them, so from there no gap between two of them is as wide as half a turn
const isCarried = (feet, [x, y]) => {
  const ways = feet.map(([a, b]) => Math.atan2(b - y, a - x)).sort((a, b) => a - b);
  return ways.length > 2 && ways.every((way, i) => (ways[i + 1] ?? ways[0] + 2 * Math.PI) - way < 0.95 * Math.PI);
};
// Is a point inside of a line around something?
const isWithin = (line, [x, y]) => line.filter(([a, b], i) => {
  const [c, d] = line.at(i - 1);
  return b > y !== d > y && x < a + ((c - a) * (y - b)) / (d - b);
}).length % 2 === 1;
const mm = (n) => +n.toFixed(1);

// How far apart two things are, seen from above. Below 0 they meet. round: the radius of one that is a circle in its box
const distance = (a, b) => {
  const [p, q] = [a, b].map(({ box, round = 0 }) => grown(box, -round));
  return Math.hypot(...[0, 1].map((k) => Math.max(0, p[k] - q[k + 2], q[k] - p[k + 2]))) - (a.round ?? 0) - (b.round ?? 0);
};

// Does a surface go through a box? Each of its triangles is cut off at the six sides, and then something is left of one
function pierced(mesh, [x0, y0, x1, y1, z0, z1]) {
  const sides = [[0, 1, x0], [0, -1, x1], [1, 1, y0], [1, -1, y1], [2, 1, z0], [2, -1, z1]];
  for (let i = 0; i < mesh.length; i += 9) {
    if (sides.some(([k, way, at]) => way * (mesh[i + k] - at) <= 0 && way * (mesh[i + k + 3] - at) <= 0 && way * (mesh[i + k + 6] - at) <= 0)) continue; // all of it is beside the box
    let points = [0, 3, 6].map((k) => mesh.slice(i + k, i + k + 3));
    for (const [k, way, at] of sides) {
      points = points.flatMap((p, j) => {
        const q = points[(j + 1) % points.length];
        const [a, b] = [way * (p[k] - at), way * (q[k] - at)]; // above 0 is inside
        return [...(a > 0 ? [p] : []), ...(a > 0 !== b > 0 ? [p.map((n, axis) => n + (a / (a - b)) * (q[axis] - n))] : [])];
      });
    }
    if (points.length) return true;
  }
  return false;
}

// The four holes of a board that the screws of its case can go through, as they are in the part: one in each quarter, and all of them as far from its edges. null if it has no such holes
function cornerHoles({ w, d, holes }) {
  const [x, y] = holes.toSorted(([a, b], [u, v]) => Math.hypot(a, b) - Math.hypot(u, v))[0] ?? [];
  const four = [[x, y], [w - x, y], [w - x, d - y], [x, d - y]].map(([u, v]) => holes.find(([a, b]) => Math.hypot(a - u, b - v) < 0.5));
  return new Set(four.filter(Boolean)).size === 4 ? four : null;
}

// Slots across something w wide and d deep, as long as a round shape in it is wide there: [[how far from the middle, half the length], ...]
function slots(w, d) {
  const [n, r] = [Math.floor((w / 2 - SLOT / 2) / (2 * SLOT)), Math.min(w, d) / 2];
  return Array.from({ length: 2 * n + 1 }, (_, i) => {
    const off = (i - n) * 2 * SLOT;
    const s = Math.max(0, Math.abs(off) + SLOT / 2 - (w / 2 - r));
    return [off, d / 2 - r + Math.sqrt(Math.max(0, r * r - s * s))];
  }).filter(([, half]) => half > SLOT);
}

// The same as closed lines, with their middle at (x, y)
const grille = (x, y, w, d) => slots(w, d).map(([off, half]) => rect(x + off - SLOT / 2, y - half, x + off + SLOT / 2, y + half, SLOT / 2));

// Every order of n things. If there are too many, the given one and those where a single thing is moved.
function orders(n) {
  const given = Array.from({ length: n }, (_, i) => i);
  if (n > 6) return [given, ...given.flatMap((i) => given.filter((j) => j !== i).map((j) => given.toSpliced(i, 1).toSpliced(j, 0, i)))];
  return given.reduce((all, k) => all.flatMap((order) => Array.from({ length: k + 1 }, (_, i) => order.toSpliced(i, 0, k))), [[]]);
}

// Puts parts into rows behind each other, from the far wall on, so that they reach as little as possible towards you. The screws have the corners, so a row that is wider
// than the room between them keeps away from the wall. air: mm around a part, apart: mm between two of them, corner: mm that a screw needs, far and near: how far to keep away from these walls. near is
// null if the parts don't get there. One with a socket for the far wall is in the first row, between the screws, and exactly `lead` away from that wall. Without a way to do that there is no end
function inRows(places, wide, air, apart, corner, far, near) {
  const sizes = places.map((p) => {
    const [x0, y0, x1, y1] = p.room();
    return { w: x1 - x0, d: y1 - y0, rank: RANK[p.part.front[0]?.kind] ?? 0, lead: p.lead };
  });
  let best = null;
  for (const order of orders(places.length)) {
    const rows = [{ y: far - apart, end: 0 }]; // for the first k parts: where they end, and where their last row begins
    for (let k = 1; k <= order.length; k++) {
      let [w, d, docked] = [-apart, 0, 0]; // docked: where those end that are at the far wall
      for (let j = k - 1; j >= 0; j--) {
        const { w: across, d: down, lead } = sizes[order[j]];
        w += across + apart;
        if (lead === undefined) d = Math.max(d, down);
        else docked = Math.max(docked, lead + down);
        if (w > wide - 2 * air + 0.001) break;
        const broad = w > wide - 2 * corner;
        if (!rows[j] || (docked && (j || broad))) continue;
        const y = Math.max(Math.max(rows[j].y + apart, broad ? corner : air) + d, docked);
        const end = k === order.length && near !== null ? Math.max(y + (broad ? corner : near), rows[j].broad ? rows[j].y + corner : 0) : y;
        if (!rows[k] || end < rows[k].end) rows[k] = { y, end, from: j, w, d };
        if (rows[k].from === j) rows[k].broad = broad;
      }
    }
    let loss = 0; // mm that a natural order is worth
    order.forEach((a, i) => order.slice(i + 1).forEach((b) => (loss += 0.7 * Math.max(0, sizes[a].rank - sizes[b].rank))));
    const { end } = rows[order.length] ?? {};
    if (end !== undefined && (!best || end + loss < best.end + best.loss)) best = { end, loss, order, rows };
  }
  if (!best) return { end: Infinity, loss: 0 };
  // slack: room that is left over, shared out between the rows
  const place = (slack) => {
    const list = [];
    for (let k = best.order.length; k > 0; k = best.rows[k].from) list.unshift({ ...best.rows[k], some: best.order.slice(best.rows[k].from, k) });
    list.forEach(({ y, w, d, some }, i) => {
      let x = (wide - w) / 2;
      for (const k of some) {
        const p = places[k];
        const [x0, y0] = p.room();
        p.x += x - x0;
        p.y += (p.lead ?? y - d + (d - sizes[k].d) / 2 + (slack * (i + 1)) / (list.length + 1)) - y0;
        x += sizes[k].w + apart;
      }
    });
  };
  return { end: best.end, loss: best.loss, place };
}

// ---- The case ------------------------------------------------------------------------------

export const isBattery = ({ type }) => type === 'battery';

// Is it in the finished device? A breadboard is only for trying things out, unless the plan says what becomes of it, and what has no pins is a case or a stand itself
const isBuiltIn = (part) => (TYPES[part.type].kind !== 'breadboard' || isHoled(part)) && hasPins(part);

// Does it stay outside of the case, at the end of a cable? So do what works somewhere else, a power supply, and what the plan names
const isOutside = (part, { outside = [] } = {}) => outside.some((it) => it.part === part.id) || !!TYPES[part.type].outside;

// Which parts of a plan go into a case. None, if the board is sold in a case of its own. In a case that an agent made lie the parts that it names. A battery has a bay instead, see baysOf().
export function partsInside({ parts, enclosure }) {
  if (enclosure?.base) return parts.filter((part) => enclosure.parts[part.id]);
  return parts.some((part) => TYPES[part.type].cased) ? [] : parts.filter((part) => isBuiltIn(part) && !isBattery(part) && !isOutside(part, enclosure));
}

// Those that stay outside of it
export const partsOutside = ({ parts, enclosure }) => (enclosure?.base ? [] : parts.filter((part) => isBuiltIn(part) && isOutside(part, enclosure)));

// Does the plan call this bay a battery?
const isForBattery = ({ id }) => /bat|akku|li-?(po|ion)|cell|18650|21700/i.test(id);

// The chargers in a case without a battery in the plan
function hungry({ parts, wires, enclosure }) {
  const circuit = new Circuit({ parts, wires });
  return parts.filter((part) => TYPES[part.type].pins?.['BAT+'] === 'contact' && !isOutside(part, enclosure) && circuit.net(`${part.id}:BAT+`).length < 2);
}

// The bays of a case -> { bays, homeless }. bays: those that the plan names, and one for each battery that says how large it is. cell: the battery that lies there. A battery that doesn't say it takes one of
// the others, best one that is called so. homeless: what has no place, as [{ id, field, message }, ...]: the other batteries or, if there are none in this case, the chargers, which stand for their own.
function baysOf(plan) {
  const { parts, enclosure = {} } = plan;
  const bays = (enclosure.bays ?? []).map((bay, i) => ({ ...bay, field: `enclosure.bays.${i}` }));
  const [batteries, chargers, homeless] = [parts.filter((part) => isBattery(part) && !isOutside(part, enclosure)), hungry(plan), []];
  for (const part of batteries) {
    const { id, mm } = part;
    const field = `parts.${parts.indexOf(part)}.mm`;
    const bay = bays.find((it) => !it.cell && isForBattery(it)) ?? (mm ? null : bays.find((it) => !it.cell && !it.vent));
    if (bay) bay.cell = id;
    else if (mm) bays.push({ id, cell: id, w: mm[0], d: mm[1], h: mm[2], field });
    else homeless.push({ id, field, message: `There is no place in this case for ${id}, because nobody knows how large it is. Say it with mm, such as [34, 54, 10]` });
  }
  if (!batteries.length && chargers.length > bays.length) {
    homeless.push(...chargers.map(({ id }) => ({ id, field: 'parts', message: `There is no place in this case for the battery of ${id}. Add it to the plan, as a part of the type battery that says with mm how large it is` })));
  }
  return { bays, homeless: homeless.slice(enclosure.space ? 1 : 0) }; // that is a place for one, too
}

// The batteries in a case from fit() -> { cells: [[part, place], ...], whole: the plan with all of them, as large as their bays }. In a bay that is called a battery and is left over lies one that the plan
// doesn't name. It belongs to a charger that has none, or else nobody knows where its wires go.
export function cellsIn(plan, { bays = [] }) {
  const [parts, chargers, wires] = [new Map(plan.parts.map((part) => [part.id, part])), hungry(plan), []];
  const cells = bays.filter(({ bay }) => bay.cell || isForBattery(bay)).map((place) => {
    const { bay: { id, cell }, part: { w, d, boxes: [[, , , , , h]] } } = place;
    const charger = !cell && chargers.shift();
    if (charger) wires.push({ from: `${id}:+`, to: `${charger.id}:BAT+` }, { from: `${id}:-`, to: `${charger.id}:BAT-` });
    const about = parts.get(cell) ?? { id, type: 'battery', ...(charger ? { volts: charger.volts } : { loose: true, note: 'The wiring plan doesn\u2019t say where its wires go' }) };
    const part = { ...about, mm: [Math.min(w, d), Math.max(w, d), h] };
    parts.set(part.id, part);
    return [part, { ...place, turn: (place.turn + (w > d ? 90 : 0)) % 360 }];
  });
  return { cells, whole: { ...plan, parts: [...parts.values()], wires: [...plan.wires, ...wires] } };
}

// What the plan says about its case.
// cables: those that leave it, as [{ id, wide }, ...]. id: the part at its end or, of a cable to something that isn't in the plan, the relay that switches that. wide: how wide it is in mm
// bays, homeless: see baysOf()
// pads: where a wire is soldered to the back of a board, as [part id, x, y]. What carries the board stays clear of it
// plugged: the sockets for a cable or a battery that are in use, as "part id, row". Their plugs need room
// dips: the boards whose sockets for plain wires are in use. If these open downwards, the wires go in there from below
// boards: the boards with holes, see soldering()
// switches: what somebody has to reach from outside: the button that a board needs to run from its battery, unless the plan has an opening there, and with sd its SD card
// leads: what brings a cable of its own that has to reach something in the case, as [{ id, field, long, ends: [[{ part, at, name }, ...], ...] }, ...]. Each wire of it has one end, at any of the pins that are joined there
export function wishes(plan) {
  const [circuit, outside] = [new Circuit(plan), partsOutside(plan)];
  const cables = plan.parts.flatMap((part) => {
    const { closes, lead } = TYPES[part.type];
    const isWired = (pin) => circuit.net(`${part.id}:${pin}`).length > 1;
    const isOut = outside.includes(part);
    if (!isOut && !(lead && closes && !closes.some((pair) => pair.every(isWired)))) return [];
    const wires = new Set(pinsOf(part).map(({ pin }) => nameOnly(pin)).filter(isWired)).size;
    const said = plan.enclosure?.outside?.find((it) => it.part === part.id)?.cable;
    return { id: part.id, wide: said ?? (isOut && closes ? null : lead) ?? 1.5 * (0.3 + Math.sqrt(wires / 0.75)) }; // as many wires in a bundle, each of them 1.5 wide
  });
  const pads = plan.parts.flatMap(({ id, type }) => Object.entries(TYPES[type].pads ?? {}).filter(([pin]) => circuit.net(`${id}:${pin}`).length > 1).map(([, at]) => [id, ...at]));
  const hasSockets = plan.parts.some(({ type }) => TYPES[type].cable || TYPES[type].plug || TYPES[type].sockets) || plan.wires.some((wire) => /:QWIIC/.test(`${wire.from} ${wire.to}`));
  const ends = hasSockets ? endsOf(plan).flat() : [];
  const plugged = [...new Set(ends.filter(({ cable }) => cable).map(({ part, row }) => `${part}, ${row}`))];
  const dips = plan.parts.filter(({ id, type }) => TYPES[type].sockets && ends.some(({ cable, part }) => !cable && part === id)).map(({ id }) => id);
  const switches = plan.parts.flatMap((part) => {
    const [button, x, y, face, z, wide] = starter(circuit, part) ?? [];
    const isThere = (it) => it.part === part.id && it.face === face && it.at && Math.hypot(it.at[0] - x, it.at[1] - y) < 5;
    if (!button || plan.enclosure?.cutouts?.some(isThere)) return [];
    return { name: `${button} of ${part.id}`, part: part.id, face, at: [x, y], z, press: true, ...(wide > 6 ? { w: wide, h: 5 } : { diameter: wide }) };
  });
  for (const { id, type } of plan.enclosure?.sd ? plan.parts : []) {
    const [x, y, face, z] = TYPES[type].sd ?? [];
    if (face) switches.push({ name: `the SD card of ${id}`, part: id, face, at: [x, y], z, card: true });
  }
  const leads = (plan.enclosure?.bays ?? []).flatMap(({ id, cable }, i) => (cable ? [{ id, field: `enclosure.bays.${i}.cable`, long: cable.mm, ends: [[{ ...cable, name: `its plug on ${cable.part}` }]] }] : []));
  plan.parts.forEach((part, i) => {
    if (!part.cable_mm) return;
    const beside = (pin) => circuit.net(`${part.id}:${pin}`).map((end) => end.split(':')).filter(([id]) => id !== part.id);
    const places = ([id, its]) => pinsOf(plan.parts.find((other) => other.id === id)).filter(({ pin }) => nameOnly(pin) === its).map(({ x, y }) => ({ part: id, at: [x, y], name: `${its} of ${id}` }));
    leads.push({ id: part.id, field: `parts.${i}.cable_mm`, long: part.cable_mm, ends: [...new Set(pinsOf(part).map(({ pin }) => nameOnly(pin)))].map((pin) => beside(pin).flatMap(places)) });
  });
  return { ring: /\bkey ?(chain|ring|fob)/i.test(plan.title ?? ''), ...plan.enclosure, ...baysOf(plan), cables, pads, plugged, dips, switches, leads, boards: soldering(plan) };
}

// ---- Boards with holes ---------------------------------------------------------------------

const HEADER = 2.54; // mm that the plastic of a pin header keeps between two boards
const SOLDER = 2; // how far the ends of the legs stick out on the other side, with the solder on them

// What is soldered to the boards with holes of a plan: [{ id, field, parts: [{ id, x, y, turn, legs: [[x, y], ...] }, ...] }, ...]. All parts of one lie as they do on its breadboard, and only that counts.
// x, y: the middle of each
function soldering({ parts }) {
  return parts.filter(isHoled).map((bread) => {
    const some = parts.filter((part) => part.on && partOf(part.on) === bread.id);
    const desk = arrange({ parts: [{ ...bread, at: [0, 0], turn: 0 }, ...some], wires: [] });
    const [w, d] = sizeOf(bread);
    const holes = new Map(pinsOf(bread).map(({ pin, x, y }) => [pin, [x - w / 2, y - d / 2]]));
    return {
      id: bread.id, field: `parts.${parts.indexOf(bread)}.mm`,
      parts: some.map((part) => {
        const { x, y, turn } = desk.get(part.id);
        return { id: part.id, x, y, turn, legs: [...holesOf(part).values()].map((hole) => holes.get(hole)) };
      }),
    };
  });
}

// The side of a part that looks where this one did before the part was turned
const sideOf = (side, turn) => Object.keys(SIDES).find((one) => `${SIDES[one]}` === `${turned(SIDES[side], turn)}`);

// A board with holes and everything on it as one shape. some: what soldering() says about each part, with its shape. inUse: the boxes of the plugs in the sockets of a part
// -> { shape, on: Map(part id -> { place: where it lies on the board, up: how high, shape }), problem: what the plan has to change }
function joined({ shape: board, id, field, parts: some }, inUse) {
  const { w, d, thick } = board;
  const [xs, ys] = [holesAlong(w), holesAlong(d)];
  const holesFor = (long) => Math.round(long / PITCH) + 1;
  // The parts can lie on it as on the breadboard, or a quarter turn further
  const ways = [0, 90].map((turn) => {
    const all = some.map((it) => {
      const [x, y] = turned([it.x, it.y], turn);
      return { ...it, place: Object.assign(new Place(it.shape, (it.turn + turn) % 360), { x, y }), legs: it.legs.map((leg) => turned(leg, turn)) };
    });
    const [x0, y0, x1, y1] = all.length ? hull(all.flatMap(({ legs }) => legs.map(([x, y]) => [x, y, x, y]))) : [0, 0, 0, 0];
    return { all, x0, y0, across: holesFor(x1 - x0), along: holesFor(y1 - y0) };
  });
  const fits = ({ across, along }) => across <= xs.length && along <= ys.length;
  const { all, x0, y0, across, along } = ways.find(fits) ?? ways[0];
  const needs = [across, along].map((n) => Math.ceil(2 * ((n - 1) * PITCH + 1.9)) / 2);
  const problem = ways.some(fits) ? null : { field, message: `What is soldered to ${id} needs a board of at least ${needs.join(' x ')} mm, and this one has ${mm(w)} x ${mm(d)}. Give it that size, or move its parts closer together on the breadboard` };

  // Which hole the first leg goes into: a socket has to be at the edge, or no plug gets there, and then as little as possible sticks out
  const bodies = all.map(({ place }) => place.room());
  const mouths = all.flatMap(({ place, shape }) => shape.edge.map((e) => [place.at(e.x, e.y), turned(SIDES[e.side], place.turn)]));
  const steps = (list, n) => Array.from({ length: Math.max(1, list.length - n + 1) }, (_, i) => (list.length < n ? list[0] + ((list.length - n) * PITCH) / 2 : list[i]));
  let best = null;
  for (const u of steps(xs, across)) {
    for (const v of steps(ys, along)) {
      const [dx, dy] = [u - x0, v - y0];
      const behind = mouths.reduce((sum, [[x, y], [a, b]], i) => sum + Math.max(0, (a ? (a > 0 ? w - x - dx : x + dx) : b > 0 ? d - y - dy : y + dy) - 1) * (i ? 3 : 9), 0);
      const beyond = bodies.reduce((sum, [a, b, c, e]) => sum + Math.max(0, -a - dx) + Math.max(0, -b - dy) + Math.max(0, c + dx - w) + Math.max(0, e + dy - d), 0);
      const [far, off] = [bodies.length ? hull(bodies) : [0, 0, 0, 0], (from, to, long) => Math.abs((from + to) / 2 - long / 2)];
      const cost = behind + 2 * beyond + 0.1 * (off(far[0] + dx, far[2] + dx, w) + off(far[1] + dy, far[3] + dy, d));
      if (!best || cost < best.cost - 1e-6) best = { cost, dx, dy };
    }
  }
  for (const it of all) {
    [it.place.x, it.place.y] = [it.place.x + best.dx, it.place.y + best.dy];
    it.legs = it.legs.map(([x, y]) => [x + best.dx, y + best.dy]);
    it.body = [...it.shape.boxes.filter(([a, b, low, c, e, high, isEnd]) => !isEnd && !(low < -1 && high < 0.3 && c - a < 1 && e - b < 1)), ...inUse(it.shape)]; // without its legs, which are cut off
    it.up = thick + Math.max(it.shape.thick ? HEADER : 0, ...it.body.map((box) => -box[2]));
    it.high = Math.max(0, ...it.body.map((box) => box[5]));
    it.face = it.shape.front.length ? Math.max(it.shape.modelHeight ?? 0, it.shape.front[0].z - (it.shape.front[0].sink ?? 0)) : it.high + 0.5; // how high it is up to the inside of the lid
    it.isLamp = !it.shape.thick && it.shape.front[0]?.kind === 'lamp'; // its legs are long, so it stands as high as the lid is
  }
  const face = Math.max(thick + 1, ...all.filter(({ isLamp }) => !isLamp).map(({ up, face }) => up + face), ...all.map(({ up, face }) => up + face));
  for (const it of all) if (it.isLamp) it.up = face - it.face;

  const lying = (it, [a, b, low, c, e, high]) => {
    const [u0, v0, u1, v1] = it.place.area([a, b, c, e]);
    return [u0, v0, (it.isLamp ? 0 : low) + it.up, u1, v1, high + it.up];
  };
  // The ends of the legs, one box for each row of them
  const ends = all.flatMap(({ legs }) => {
    const rows = [0, 1].map((k) => [...Map.groupBy(legs, (leg) => leg[k].toFixed(1)).values()]).sort((a, b) => a.length - b.length)[0];
    return rows.map((row) => hull(row.map(([x, y]) => grown([x, y, x, y], 0.9)))).map(([a, b, c, e]) => [a, b, -SOLDER, c, e, 0, true]);
  });
  const [boxes, names] = [[...board.boxes], board.boxes.map(() => id)];
  for (const it of all) {
    boxes.push(...it.body.map((box) => lying(it, box)));
    names.push(...it.body.map(() => it.id));
  }
  const main = all.find(({ shape }) => shape.kind === 'board');
  const point = (it, { x, y, z, ...more }) => {
    const [u, v] = it.place.at(x, y);
    return { ...more, id: it.id, x: u, y: v, z: z + it.up };
  };
  const front = all.flatMap((it) => it.shape.front.map(({ w, d, body, glass, ...f }) => ({
    ...point(it, f), ...(w && (it.place.turn % 180 ? { w: d, d: w } : { w, d })), ...(body && { body: it.place.area(body) }), ...(glass && { glass: glass.map((high) => high + it.shape.thick + it.up - thick) }),
  }))).sort((a, b) => (b.kind === 'window') - (a.kind === 'window'));
  const shape = {
    ...board, field, face, names: [...names, ...ends.map(() => id)], boxes: [...boxes, ...ends], low: Math.min(...[...boxes, ...ends].map((box) => box[2])), front,
    kind: main ? 'board' : 'holed', guessed: false, spots: all.flatMap(({ legs }) => legs), loud: null, plugs: [],
    edge: [...all].sort((a, b) => (b === main) - (a === main)).flatMap((it) => it.shape.edge.map((e) => ({ ...point(it, e), side: sideOf(e.side, it.place.turn) }))),
    aerials: all.flatMap((it) => it.shape.aerials.map((box) => [...it.place.area(box), ...box.slice(4)])),
  };
  return { shape, problem, on: new Map(all.map((it) => [it.id, it])) };
}

// A case for a plan with boards with holes. Everything on such a board goes into it as one piece, and is at its own place again in what comes out
function unsoldered(shapes, { boards, ...wants }) {
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const loud = (wants.bays ?? []).some(({ vent }) => vent);
  const inUse = ({ id, loud: plug, plugs = [] }) => [...(loud && plug ? [plug] : []), ...plugs.filter(({ row }) => wants.plugged?.includes(`${id}, ${row}`)).map(({ box }) => box)];
  const groups = new Map(boards.filter(({ id }) => byId.has(id)).map((it) => [it.id, joined({ ...it, shape: byId.get(it.id), parts: it.parts.filter(({ id }) => byId.has(id)).map((part) => ({ ...part, shape: byId.get(part.id) })) }, inUse)]));
  const homes = new Map([...groups].flatMap(([board, { on }]) => [...on].map(([id, it]) => [id, { ...it, board }])));
  // What counts from a part on such a board counts from the board
  const moved = (it) => {
    const home = homes.get(it.part);
    if (!home) return it;
    const { board, place, up, shape } = home;
    const isFlat = !SIDES[it.face];
    const turnedSize = place.turn % 180 && isFlat && it.w !== undefined ? { w: it.d ?? it.h, [it.d === undefined ? 'h' : 'd']: it.w } : {};
    return { ...it, ...turnedSize, part: board, at: place.at(...(it.at ?? [shape.w / 2, shape.d / 2])), ...(SIDES[it.face] && { face: sideOf(it.face, place.turn) }), ...(it.z !== undefined && { z: it.z + up }) };
  };
  const fields = ['bays', 'pockets', 'cutouts'].filter((kind) => wants[kind]).map((kind) => [kind, wants[kind].map((it, i) => moved({ field: `enclosure.${kind}.${i}`, ...it }))]);
  const made = fit(shapes.filter(({ id }) => !homes.has(id)).map((shape) => groups.get(shape.id)?.shape ?? shape), {
    ...wants, ...Object.fromEntries(fields), switches: (wants.switches ?? []).map(moved), pads: (wants.pads ?? []).filter(([id]) => !homes.has(id)), dips: (wants.dips ?? []).filter((id) => !homes.has(id)),
  });
  for (const [id, { problem, on }] of groups) {
    const carrier = made.places.get(id);
    if (problem) made.lost.push(problem);
    const put = (shape, turn, x, y, z) => made.places.set(shape.id, Object.assign(new Place(shape, turn % 360), { x, y, z, carrier }, carrier.over && { over: carrier.over }));
    put(byId.get(id), carrier.turn, carrier.x, carrier.y, carrier.z);
    for (const { shape, place, up, isLamp, face, high } of on.values()) {
      const z = isLamp ? made.inside - face - 0.1 : carrier.z + up;
      put(shape, carrier.turn + place.turn, ...carrier.at(place.x, place.y), z);
      const short = made.size[2] - z - high;
      if (shape.front[0]?.sink && short > 0.2) made.lost.push({ check: 'height', field: 'parts', message: `${shape.id} ends ${mm(short)} mm below the outside of the lid, because something else on ${id} is higher. Take one that is at least ${mm(high + short + 0.5)} mm high, or nobody gets to it`, level: 'warning' });
    }
  }
  return made;
}

// ---- The case itself -----------------------------------------------------------------------

// parts: the shape of each, from Model in parts3d.js. bench: the user's printer, see bench.js. The rest is what wishes() found. lane: mm to keep free along the far wall, because no wall had room for the
// cables. collared: keep clear of the collars around the heads of the screws, because something was in their way. refused: { why the screws can't go through the board, wanted: does the plan insist on it },
// if that was tried. stuck: why the display of the board can't be flush with the lid, if that was. aside: { out, most }, if the key that the board needs to run from its battery was too far behind its wall.
// out: the way that it looks. With one that looks left or right the board lies at that wall. If it is across from the main socket, the other parts were between it and the wall. Then they lie beside the board
// and not behind it, and most is how long the room can be. null: that didn't help. below: whether a battery may lie below a board without a screen, once that is settled. draft: only the facts, without surfaces
export function fit(parts, wants = {}) {
  if (wants.boards?.length) return unsoldered(parts, wants);
  const { bench, screws: thread = 'M3', screw_head: heads = 'countersunk', screw_length: wished, inserts = true, mounting = 'auto', refused, space, ring = false, cables = [], homeless = [], pads = [], plugged = [], dips = [], switches: asked = [], sd = false, flush = false, stuck, lane = 0, collared = false, aside = false, below, draft } = wants;
  const { lid: loose, room: usual, thin, nozzle } = exactness(bench);
  const [wall, air, fence] = [wallFor(wants.wall ?? 2.4, bench), wants.room ?? usual, Math.max(FENCE, thin)];
  const frail = (mm) => mm < 1.5 * nozzle - 0.001; // a slicer leaves out a wall that is thinner than one line, and into less than one and a half it presses two
  const lost = []; // what the plan wants and doesn't get: [{ field, message, level }, ...]
  const take = (kind, anchors) =>
    (wants[kind] ?? []).map((it, i) => ({ field: `enclosure.${kind}.${i}`, ...it })).filter(({ id, field, part }) => {
      const known = !part || anchors.some((other) => other.id === part);
      if (!known) lost.push({ field, message: `${part} isn\u2019t in this case, so ${id} has no place to count from` });
      return known;
    });
  const bays = take('bays', parts);
  const [pockets, cutouts] = ['pockets', 'cutouts'].map((kind) => take(kind, [...parts, ...bays]));
  for (const { field, message } of homeless) lost.push({ field, message, level: 'warning' });
  const stout = Math.max(fence, ...bays.map((bay) => bay.wall ?? 0)); // the thickest fence
  const apart = Math.max(APART, 2 * usual + stout);
  const [shaft, cone, tapped, melted] = SCREWS[thread].map((wide) => wide / 2);
  const bore = Number(thread.slice(1)); // how wide the thread is
  const cap = heads === 'cap';
  const head = cap ? CAPS[thread] / 2 : cone;
  const start = cap ? bore + 0.2 : 0; // where the length of a screw counts from: below a cap head, which lies a bit deeper than the outside. A countersunk head is a part of it
  const own = inserts === true ? 0 : +inserts; // how wide the user's inserts are, if the plan says so
  const [grip, need] = [own ? melts(own) / 2 : inserts ? melted : tapped, SCREWS[thread][4]];
  if (own && own < bore + 0.5) lost.push({ check: 'screws', field: 'enclosure.inserts', message: `An insert for ${thread} is wider than ${mm(own)} mm. This is how wide it is outside, not its thread` });
  const post = Math.max(2 * grip + 3.4, 2 * cone + 1.2); // the side of what a screw goes into
  const collar = frail(post / 2 - head) ? head + thin : 0; // the radius of a collar around a head that lies above the floor, if its post is too thin there. It has room for two lines
  const flank = Math.max(post / 2, collared ? collar : 0); // how far a post reaches into the room from the middle of its screw
  const loud = bays.some(({ vent }) => vent); // is there a loudspeaker? Then its plug is in the socket of the board
  const all = parts.map((part) => {
    const inUse = [...(loud && part.loud ? [part.loud] : []), ...(part.plugs ?? []).filter(({ row }) => plugged.includes(`${part.id}, ${row}`)).map(({ box }) => box)];
    return new Place(inUse.length ? { ...part, boxes: [...part.boxes, ...inUse], low: Math.min(part.low, ...inUse.map((box) => box[2])) } : part);
  });
  const board = all.find(({ part }) => part.kind === 'board');
  // An SD card that goes in far behind the edge of the board stays out of reach, whatever the case looks like
  const switches = asked.filter(({ card, part, at: [x, y], face }) => {
    const { w, d } = all.find((p) => p.part.id === part)?.part ?? {};
    const inset = card ? { far: y, near: d - y, left: x, right: w - x }[face] : 0;
    if (inset > 6) lost.push({ field: 'enclosure.sd', message: `The SD card of ${part} goes in ${mm(inset)} mm behind the edge of the board, so nobody gets there from outside. To change it, the case has to be opened`, accepted: [false] });
    return !(inset > 6);
  });
  if (sd && !asked.some(({ card }) => card)) lost.push({ field: 'enclosure.sd', message: 'No board in this case has a slot for an SD card that Hardwire knows the place of', accepted: [false] });
  const shown = all.filter((p) => p !== board && p.part.front.length);
  const ported = all.filter((p) => p.part.kind !== 'board' && p.part.edge.length); // what has a socket of its own, such as a charger
  const hidden = [...ported, ...all.filter((p) => p !== board && !p.part.front.length && !ported.includes(p))];
  const hollow = ({ id, w, d, h, wall = 0 }, turn = 0) => new Place({ id, kind: 'space', w, d, thick: Math.min(3, h), low: 0, round: 0, boxes: [[0, 0, 0, w, d, h]], holes: [], edge: [], front: [], spots: [], fence: Math.max(fence, wall) }, turn);
  if (space) hidden.push(hollow({ w: space[0], d: space[1], h: space[2] }));

  // Turns a part so that its first socket looks at the near wall, or at the far one: way 1 or -1. gap: how far the edge of its circuit board stays away from there. pocket: how much further in that wall
  // reaches around the plugs
  const dock = (p, way) => {
    const edge = way > 0 ? 3 : 1;
    p.turn = (TO_NEAR[p.part.edge[0]?.side ?? 'near'] + (way > 0 ? 0 : 180)) % 360;
    const pcb = p.area([0, 0, p.part.w, p.part.d])[edge];
    const beyond = (area) => way * (area[edge] - pcb); // how far something sticks out over that edge
    const mine = p.part.edge.map((e) => ({ ...e, p, at: p.at(e.x, e.y), out: turned(SIDES[e.side], p.turn) }));
    const mouths = mine.filter((s) => s.out[1] === way).map((s) => way * (s.at[1] - pcb));
    const plugs = mine.filter((s) => s.out[1] === way && isUsb(s));
    // does something else reach out there, such as a display that is larger than the board?
    const crowded = plugs.some((s) => p.boxes().some((box) => beyond(box) > 0.4 && Math.abs(box[0] + box[2] - 2 * s.at[0]) < box[2] - box[0] + SLEEVES[s.kind][0] + 3.2));
    const pocket = plugs.length && Math.max(...mouths) < 3 && !crowded ? POCKET : 0;
    for (const s of mine) s.deep = !!pocket && plugs.includes(s);
    sockets.push(...mine);
    if (mine.some((s) => s.kind === 'plug')) lap = wall - HOLD - 0.2;
    return { pocket, gap: lap ? -lap : Math.max(pocket + 0.4, ...(pocket ? [] : mouths.map((m) => m - wall + 0.2)), beyond(p.room()) + 0.4), pcb };
  };

  // The board: its first socket goes to the near wall. What else has one lies at the far wall
  let [deep, gap, sockets, pocket, recess, rear] = [0, 0, [], 0, 0, 0];
  let lap = 0; // how far the edge of the board goes into the wall, if its USB plug is part of it
  if (board) {
    const it = dock(board, 1);
    // A plug at its left or right side, or a card, has to get past the screw in that corner of the case. So the board stays as far away from the near wall, and from the far one (rear), as that takes
    const cards = switches.filter(({ card, part }) => card && part === board.part.id).map(({ at, face }) => ({ out: turned(SIDES[face], board.turn), at: board.at(...at), half: 6.75 + air }));
    const beside = [...sockets.map((s) => ({ ...s, half: (SLEEVES[s.kind]?.[0] ?? s.w) / 2 })), ...cards].filter(({ out }) => out[0] && mounting === 'corners');
    const past = (away) => Math.max(...beside.map(({ at, half }) => post + half - away(at[1])));
    [gap, pocket, rear] = [Math.max(it.gap, past((y) => it.pcb - y)), it.pocket, Math.max(0, past((y) => y - board.room()[1]))];
    deep = it.pcb - board.room()[1] + gap;
  }
  for (const p of ported) {
    const it = dock(p, -1);
    p.lead = it.gap - (it.pcb - p.room()[1]);
    recess = Math.max(recess, it.pocket);
  }
  const far = Math.max(air, lane);
  const clear = (s) => Math.max(s.h + 0.7, SLEEVES[s.kind]?.[1] ?? 0) / 2; // of the opening for a socket

  // With flush, the display of the board goes through the lid. level: how high the outside of the lid is then, above the underside of the board. glass: all of the board that goes through it, as [x0, y0, x1, y1]
  const behind = (why) => fit(parts, { ...wants, flush: false, stuck: why, lane: 0, collared: false });
  if (stuck) lost.push({ field: 'enclosure.flush', message: `${stuck}. So the display lies behind a window`, accepted: [false] });
  let [level, glass] = [0, null];
  if (flush) {
    const { id, thick, boxes } = board?.part ?? {};
    const picture = board?.part.front.find((f) => f.kind === 'window');
    if (!picture) return behind('Only the display of a board can be flush with the lid, and this case has no board with one');
    const { x, y, w, d, glass: heights = [picture.z - thick] } = picture;
    level = thick + (flush === true ? heights[0] : flush) + PROUD;
    const high = boxes.filter((b) => b[5] > level - LID - PLAY);
    const over = high.filter(([x0, y0, , x1, y1]) => meets([x0, y0, x1, y1], [x - w / 2, y - d / 2, x + w / 2, y + d / 2]));
    if (!over.length) return behind(`The display of ${id} ends deeper than the inside of the lid`);
    glass = hull(over.map(([x0, y0, , x1, y1]) => [x0, y0, x1, y1]));
    if (high.some(([x0, y0, , x1, y1]) => x0 < glass[0] - 0.05 || y0 < glass[1] - 0.05 || x1 > glass[2] + 0.05 || y1 > glass[3] + 0.05)) return behind(`Something beside the display of ${id} is too high for a lid that is level with it`);
    const plug = sockets.find((s) => s.p === board && s.z + clear(s) > level - BEVEL - 0.4);
    if (plug) return behind(`A plug in the ${NAMES[plug.kind]} socket of ${id} is thicker than a lid that is level with its display`);
    if (flush === true && heights.length > 1) lost.push({ check: 'height', field: 'enclosure.flush', message: `The maker of ${id} gives two heights for its glass above the circuit board: ${heights.map(mm).join(' and ')} mm. This case is for ${mm(heights[0])}. Measure it before you print, and give what you find as flush`, level: 'warning' });
  }
  // below: without those that have the copper of the board between them and what lies below it
  const aerials = (below) => board?.part.aerials.filter((it) => !(below && it[4])).map((it) => board.area(it)) ?? [];
  // Those that metal in this area is too close to. Above and below the board it only has to keep out of their own area, because around that the copper of the board is closer to them anyway
  const near = (area) => {
    const beside = board && !meets(area, board.area([0, 0, board.part.w, board.part.d]));
    return aerials(!beside && !(area[5] > board?.z)).filter((aerial) => meets(area, beside ? grown(aerial, AERIAL - 0.01) : aerial)); // exactly that far away is enough, whatever the last digit says
  };

  // Where on a circuit board a round post of this radius touches nothing but the board itself, tried every `step` mm. isFree(area): does nothing else lie there? wires: where some are soldered to it. The
  // sheet of a board can be smaller than its display, and round
  const bare = (p, r, isFree, wires = [], step = 0.5) => {
    const { sheet: [x0, y0, x1, y1], outline, spots, holes, edge } = p.part;
    const [w, found] = [x1 - x0, []];
    for (let x = x0 + r + 0.2; x <= x1 - r - 0.2; x += step) {
      for (let y = y0 + r + 0.2; y <= y1 - r - 0.2; y += step) {
        if (p === board && p.part.round && Math.hypot(x - x0 - w / 2, y - y0 - w / 2) > w / 2 - r - 0.2) continue; // one can be longer towards its USB socket
        if (outline && !circle(x, y, r + 0.2, 12).every((at) => isWithin(outline, at))) continue; // a corner that is cut off
        const [u, v] = p.at(x, y);
        const near = (list, by) => list.some(([a, b, c = 0]) => (a - x) ** 2 + (b - y) ** 2 < (r + by + c) ** 2);
        if (near(spots, 1.1) || near(wires, 1.8) || near(holes, 1) || edge.some((e) => Math.abs(e.x - x) < (SIDES[e.side][0] ? 8 : e.w / 2 + 1) + r && Math.abs(e.y - y) < (SIDES[e.side][0] ? e.w / 2 + 1 : 8) + r)) continue;
        if (isFree([u - r - air, v - r - air, u + r + air, v + r + air])) found.push([x, y]);
      }
    }
    return found;
  };

  // The fence around a part, or around a slice of it, the area of what is as high as the fence: two pieces at each of its corners. side: where the part can't get past it, 0 left, 1 far, 2 right, 3 near.
  // tries: its area, and those of shorter ones
  const palings = (p, slice) => {
    const [x0, y0, x1, y1] = grown(slice ?? (p.part.modelHeight ? p.room() : p.area([0, 0, p.part.w, p.part.d])), air);
    const [a, b, by] = [Math.min(5, (x1 - x0) / 3), Math.min(5, (y1 - y0) / 3), p.part.fence ?? fence];
    const line = slice ? null : p.part.outline?.map((at) => p.at(...at));
    const begin = (k, side, way) => way * Math.min(...line.filter((at) => Math.abs(at[k] - side) < air + 0.3).map((at) => way * at[1 - k])); // of an edge whose corner is cut off
    return [[x0, 1], [x1, -1]].flatMap(([x, sx]) => [[y0, 1], [y1, -1]].flatMap(([y, sy]) => [[a, -by], [-by, b]].map(([dx, dy]) => {
      const [u, v, lap] = line ? [dx > 0 ? begin(1, y, sx) : x, dy > 0 ? begin(0, x, sy) : y, 0] : [x, y, by];
      const tries = [1, 0.7, 0.4].map((share) => hull([[u - (dx > 0 ? sx * lap : 0), v - (dy > 0 ? sy * lap : 0)], [u + sx * (dx > 0 ? share * dx : dx), v + sy * (dy > 0 ? share * dy : dy)]].map(([m, n]) => [m, n, m, n])));
      return { side: dx > 0 ? (sy > 0 ? 1 : 3) : sx > 0 ? 0 : 2, tries };
    })));
  };

  // The screws can go through the holes of the board. Then they hold it, too, and the case is hardly larger than the board. Else each has a post in a corner of the case, and the board lies between them
  const inCorners = (why) => fit(parts, { ...wants, lane: 0, collared: false, mounting: 'corners', refused: { why, wanted: mounting === 'board-holes' } });
  const bolted = mounting !== 'corners' && board ? cornerHoles(board.part) : null;
  if (mounting !== 'corners' && !bolted) return inCorners(board ? `${board.part.id} doesn\u2019t have four screw holes that form a rectangle at its corners` : 'There is no board in this case that the screws could go through');
  if (refused?.wanted) lost.push({ check: 'screws', field: 'enclosure.mounting', message: `${refused.why}. So the screws are in the corners of the case`, accepted: ['auto', 'corners'] });
  let stand = post / 2 + flank; // how far from the walls the post of a screw ends
  if (bolted) {
    const [x0, y0, x1] = board.room();
    const end = board.area([0, 0, board.part.w, board.part.d])[3] + gap;
    stand = flank + Math.max(...bolted.map((hole) => board.at(...hole)).map(([x, y]) => Math.max(Math.min(x - x0, x1 - x) + air, Math.min(y - y0 + far, end - y))));
  }
  const corner = stand + air;

  const above = board?.part.front.length ? apart + deep : 0; // a board with a screen of its own needs room in the lid, too
  const turn = above ? (360 - board.turn) % 360 : 0; // how the finished case lies in front of you, so that a screen of the board is upright
  const seen = (360 - turn) % 360; // turns what you see into what is here
  const isBeside = !!(aside && aside.out[1]);
  const edge = bolted ? air : corner; // from a wall at the side to the board
  const strip = isBeside ? edge + board.room()[2] - board.room()[0] + apart - air : 0; // what the board takes of the width, if the others lie beside it
  const isLeft = aside && (aside.out[0] || -turned([1, 0], turn)[1]) < 0; // at which wall the board lies: that of its key, or else so that the others are below its screen as you see it

  // Bays. One that has a place in the plan keeps it, and the others lie in rows with the rest of the base. But nobody sees what is under a board with a screen of its own. As many as have room there go
  // there, and the board lies higher, so the case gets thicker instead of longer.
  const cells = bays.map((bay) => Object.assign(hollow(bay, all.find(({ part }) => part.id === bay.part)?.turn ?? seen), { bay })); // it turns with the part that it counts from
  const fixed = cells.filter(({ bay }) => bay.at || bay.part);
  const rest = cells.filter((p) => !fixed.includes(p));
  const under = [];
  // How high a part has to lie so that a bay fits below each of its pieces: [[area, height], ...], the highest first. Between the bay and a circuit board or its pins there is room for wires. They go around
  // whatever else hangs from the board, so that only has to stay clear of the bay: of a battery by a tenth of its height, because it gets that much thicker with age. The soldered ends of pins and sockets are
  // sharp, so they count as wider, by as much as bay and board can move
  const hanging = (p, { bay, part }) => {
    const high = part.boxes[0][5];
    const clear = bay.vent ? PLAY : Math.max(0.5, 0.1 * high);
    const wired = ([x0, y0, low, x1, y1, , isEnd]) => !isEnd && (low > -0.01 || p.part.spots.some(([x, y]) => x > x0 && x < x1 && y > y0 && y < y1));
    return p.part.boxes.map((box) => [grown(p.area([box[0], box[1], box[3], box[4]]), box[6] ? 2 * air : 0), FLOOR + high + (wired(box) ? WIRES : clear) - box[2]]).sort(([, a], [, b]) => b - a);
  };
  const heightOver = (pieces, area) => pieces.find(([piece]) => meets(piece, area))?.[1] ?? -Infinity;
  // In front of the slot for an SD card on the back of the board nothing may lie, with its fence, or no finger gets there
  const notches = switches.filter(({ part, card, z }) => card && z < 0 && part === board?.part.id).map(({ at, face }) => {
    const [[x, y], [dx, dy]] = [board.at(...at), turned(SIDES[face], board.turn)];
    const [a, b] = [dy, dx].map((n) => Math.abs(n) * (NOTCH / 2) + air + stout);
    return hull([0, 40].map((far) => [x + far * dx - a, y + far * dy - b, x + far * dx + a, y + far * dy + b]));
  });
  const isLone = board && rest.length === 1 && (rest[0].bay.cell || isForBattery(rest[0].bay));
  // Below a board without a screen it lies only if the case takes less room than with the battery behind the board, and nothing else suffers, such as a magnet that has no place in the floor then. Only the
  // finished cases say that: a has it below, b behind
  if (isLone && !above && below === undefined) {
    const [a, b] = [true, false].map((below) => {
      const made = fit(parts, { ...wants, below, draft: true });
      return { room: made.size.reduce((m, n) => m * n), harm: checked(made).issues.reduce((sum, { level }) => sum + (level === 'warning' ? 1 : 100), 0) };
    });
    return fit(parts, { ...wants, below: a.room < b.room && a.harm <= b.harm });
  }
  const lone = isLone && (above || below) ? rest.pop() : null; // a battery. It gets the best place there is, see below
  if (above && rest.length) {
    const { w, d, holes, feet } = board.part;
    const [x0, y0, x1, y1] = board.area([0, 0, w, d]);
    const round = (hole) => (bolted?.includes(hole) ? flank : Math.max(hole[2] + 0.9, feet.find(([x, y]) => x === hole[0] && y === hole[1])?.[3] ?? 0)); // the post at a hole
    const foot = Math.max(3, ...holes.map((hole) => Math.max(Math.min(hole[0], w - hole[0]), Math.min(hole[1], d - hole[1])) + round(hole))) + air + stout; // what carries the board at its corners
    const aerial = Math.max(0, ...aerials().map(([, from, , to]) => (from - y0 < AERIAL ? to - y0 : 0))); // how far one reaches from the far end
    for (let n = rest.length; n && !under.length; n--) {
      const some = rest.slice(0, n);
      if (some.some((p) => p.room()[2] - p.room()[0] > x1 - x0 - 2 * air)) continue;
      const row = [aerial + air, air].map((from) => inRows(some, x1 - x0, air, apart, foot, from, air)).find(({ end }) => end <= y1 - y0);
      if (!row) continue;
      const spare = y1 - y0 - row.end;
      // They share the room that is left over, but only as far as the board doesn't have to lie higher for it, such as where a socket hangs below it. If one would lie on the aerial then, and not at the far
      // end, they stay there
      const lift = (slack) => {
        row.place(slack);
        const areas = some.map((p) => p.room().map((n, k) => n + (k % 2 ? y0 : x0)));
        return [Math.max(...some.map((p, i) => heightOver(hanging(board, p), areas[i]))), areas.filter((area) => near(area).length || notches.some((it) => meets(it, area))).length, slack];
      };
      const tries = [1, 0.8, 0.6, 0.4, 0.2, 0].map((share) => lift(share * spare));
      if (tries.at(-1)[1] < tries[0][1]) tries.reverse();
      const [[, , slack]] = tries.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      row.place(slack);
      under.push(...rest.splice(0, n));
    }
  }
  hidden.push(...rest);

  // The room inside: the size that takes the least plastic. A bay that counts from the middle of it can need more. some: what lies in the base besides the board. w, l: what it has to be at least
  const off = ({ bay }, k) => (bay?.at && !bay.part ? Math.abs(turned(bay.at, seen)[k]) : 0);
  const bores = cables.map(({ wide }) => Math.max(2.1, wide / 2 + 0.2)); // radius of the opening for each
  const [cable, reach] = [Math.max(0, ...bores), bores.reduce((sum, r) => sum + r + 1.8, 0)]; // of the widest, and half of the wall that all of them take
  const docks = ported.reduce((sum, p) => sum + p.room()[2] - p.room()[0] + apart, 0); // of the far wall, for those that have to be there. The cables find a place beside them
  const ahead = isBeside ? 0 : above; // what is between those in the lid and the near wall
  const face = (p) => p.part.face ?? Math.max(p.part.modelHeight ?? 0, p.part.front[0].z - (p.part.front[0].sink ?? 0)); // the height of a part up to the inside of the lid
  const slim = (wide, long) => 1 + 0.12 * Math.max(0, long / wide - 2.2); // nobody likes a case that is much longer than wide
  const roomFor = (some, w = 0, l = 0) => {
    const [widths, depths] = [[...shown, ...some, ...fixed], fixed].map((list, k) => list.map((p) => (k || fixed.includes(p) ? 0 : strip) + p.room()[k + 2] - p.room()[k] + 2 * (air + off(p, k))));
    const least = Math.ceil(2 * Math.max(w, ...widths, 2 * stand + 6, docks && strip + docks - apart + 2 * corner, lane && 2 * (stand + reach) + 1 + (docks && docks + 2 * reach), board ? board.room()[2] - board.room()[0] + 2 * edge : 0)) / 2;
    let best = null;
    for (let wide = least; wide <= least + (isBeside ? 80 : 40); wide += 2) {
      const rows = [inRows(shown, wide - strip, air, apart, corner, Math.max(far, recess && recess + air), ahead ? null : pocket + air), inRows(some, wide - strip, air, apart, corner, far, board && !isBeside ? null : air)];
      const long = Math.ceil(2 * Math.max(l, shown.length ? rows[0].end + ahead : 0, some.length ? rows[1].end + (board && !isBeside ? apart + deep : 0) : 0, board ? deep + Math.max(far, rear) : 0, 2 * stand + 6, ...depths)) / 2;
      const cost = (wide + 2 * wall) * (long + 2 * wall) * slim(wide, long) + (rows[0].loss + rows[1].loss) * wide + (isBeside && long > aside.most ? 1e6 : 0);
      if (!best || cost < best.cost) best = { cost, wide, long, rows };
    }
    return best;
  };
  let best = roomFor(hidden);
  if (lone) {
    const { w, d, thick, sheet: [p0, q0, p1, q1], holes, feet, boxes, round, low } = board.part;
    const [x0, y0, x1, y1] = board.area([0, 0, w, d]);
    const middle = (board.room()[0] + board.room()[2]) / 2;
    const square = ([x, y], r) => grown([x, y, x, y], r);

    // What can carry the board, for each of its quarters: [[box around the places for posts, half of what one of them needs], ...]. In the middle of a side a post counts for both quarters
    const onBack = boxes.filter(([, , from]) => from < -0.05).map(([a, b, from, c, e]) => [board.area([a, b, c, e]), from]);
    const isFree = (area, h = 0) => !onBack.some(([it, from]) => from < -h - 0.05 && meets(area, it));
    const posts = [...holes.filter(([, , r]) => r > 0.9).map(([x, y, r]) => [x, y, r + 0.35, 0]), ...feet.map(([x, y, h, r = 1.4]) => [x, y, r + air, h])].filter(([x, y, r, h]) => isFree(square(board.at(x, y), r), h));
    const places = bare(board, 1.4, isFree, pads.filter(([id]) => id === board.part.id).map(([, ...at]) => at), 1);
    const quarters = [[p0, q0], [p1, q0], [p0, q1], [p1, q1]].map(([u, v]) => {
      const isHere = ([x, y]) => Math.abs(x - u) < 0.55 * (p1 - p0) && Math.abs(y - v) < 0.55 * (q1 - q0);
      const some = places.filter(isHere).map(([x, y]) => square(board.at(x, y), 0));
      return [...posts.filter(isHere).map(([x, y, r]) => [square(board.at(x, y), 0), r]), ...(some.length ? [[hull(some), 1.4 + air]] : [])];
    });
    const held = ([a, b, c, e]) => quarters.filter((posts) => posts.some(([box, r]) => a - r >= box[0] || b - r >= box[1] || c + r <= box[2] || e + r <= box[3])).length; // those that have one if a battery lies there
    // And what keeps it from sliding: on each side a piece of its fence, or the far wall. Whoever plugs in a cable pushes the board towards that. A round one has its fence in the lid
    const pieces = palings(board).map(({ side, tries }) => ({ side, tries: tries.filter((it) => isFree(it)) }));
    const isStopped = (area, hasWall) => bolted || round || [0, 1, 2].every((side) => (side === 1 && hasWall) || pieces.some((it) => it.side === side && it.tries.some((piece) => !meets(piece, area))));

    // Where it can't lie: on a screw through the board, in front of a socket on its back, and of the key that it needs to run from the battery
    const mine = sockets.filter((s) => s.p === board);
    const ways = [...mine.filter((s) => s.z < 0 && s.out[1] < 1).map((s) => [s, s.out, (SLEEVES[s.kind]?.[0] ?? s.w) / 2]), ...switches.filter(({ part, card }) => part === board.part.id && !card).map(({ at: [x, y], face }) => [{ x, y }, turned(SIDES[face], board.turn), 2])];
    const barred = [...notches, ...(bolted ?? []).map((hole) => square(board.at(...hole), flank + air)), ...ways.map(([at, [dx, dy], r]) => {
      const [x, y] = board.at(at.x, at.y);
      return grown(hull([r, 40].map((far) => square([x + far * dx, y + far * dy], 0))), r);
    })];

    // How much plastic a case takes, in mm3. high: how high it is. crown: from the underside of the board to the outside of the lid, ground: how high the board lies with nothing below it, hung: what has to be
    // free above a battery that isn't below the board
    const plastic = (wide, long, high) => ((FLOOR + LID) * (wide + 2 * wall) * (long + 2 * wall) + 2 * wall * (wide + long + 2 * wall) * high) * slim(wide, long);
    const crown = level || LID + Math.max(...topsOf(board).map((high) => high + 1), ...mine.map((s) => s.z + Math.max(clear(s) + 0.8, need + SKIN - LID)), bolted ? thick + PLAY + need + SKIN - LID : 0);
    const ground = Math.max(FLOOR + 2.5, FLOOR + 0.6 - low, ...mine.map((s) => FLOOR + 0.3 + clear(s) - s.z));
    const hung = FLOOR + lone.part.boxes[0][5] + LID + (shown.length ? WIRES + Math.max(...shown.map((p) => face(p) - p.part.low)) : 1);
    const behind = roomFor([...hidden, lone]);
    let least = { cost: above ? plastic(behind.wide, behind.long, Math.max(ground + crown, hung)) : Infinity }; // without a screen that is settled, see above

    const tight = bolted || aside || fixed.length; // then it stays within the outline of the board
    const end = y1 + gap; // the near wall
    for (const it of [lone, Object.assign(hollow({ ...lone.bay, w: lone.bay.d, d: lone.bay.w }, lone.turn), { bay: lone.bay })]) {
      const [a, b] = [0, 1].map((k) => it.room()[k + 2] - it.room()[k]);
      const above = hanging(board, it).filter(([, high]) => high > ground);
      for (let off = -Math.floor(x1 - x0) / 2; off <= (x1 - x0) / 2; off += 0.5) {
        const x = middle - a / 2 + off;
        const spread = a + 2 * Math.abs(off); // it, and as much room on the other side, because the board lies in the middle
        if (tight && (x < x0 + air || x + a > x1 - air)) continue;
        for (let y = (tight ? y1 : end - pocket) - air - b; y >= (tight ? y0 + air : y0 - b / 2); y -= 0.5) {
          const area = [x, y, x + a, y + b];
          const high = Math.max(crown + Math.max(ground, heightOver(above, area)), y < y0 - 1 && shown.length ? hung : 0);
          if (plastic(best.wide, best.long, high) >= least.cost) continue;
          for (const wide of [air, corner].map((side) => Math.max(best.wide, spread + 2 * side))) {
            const broad = spread > wide - 2 * corner + 0.001; // it gets to the posts of the screws
            const long = Math.max(best.long, (hidden.length ? best.rows[1].end + apart : broad ? Math.max(corner, far) : far) + end - y);
            const cost = plastic(wide, long, high) + 5 * Math.hypot(off, y + b / 2 - (y0 + y1) / 2); // of two that are as good, the one nearer to the middle
            if (cost >= least.cost || (broad && y + b > end - corner) || (tight && (wide > best.wide || long > best.long)) || barred.some((it) => meets(it, area))) continue;
            const ends = a > b ? [(wide - a) / 2 + off, (wide - a) / 2 - off] : [y - end + long, end - pocket - y - b]; // its wires come out at one of its short sides
            if (Math.max(...ends) < WIRES || !isStopped(area, long - end + y0 < air + 1)) continue;
            if (below && (held(area) < 3 || near(area).length)) continue; // there it has to be as good as behind the board
            // With too few posts somebody has to put foam below the board, or it presses on the battery. That is worth it if the case gets much smaller. On an aerial a battery costs range, and nothing helps
            // against that. So it only lies there if the case would be twice as large otherwise
            const dear = cost * (1 + 0.3 * Math.max(0, 3 - held(area)) + (near(area).length ? 1 : 0));
            if (dear < least.cost) least = { cost: dear, wide, long, part: it.part, x: x + a / 2 - x0, y: y + b / 2 - y0 };
          }
        }
      }
    }
    if (least.part) {
      under.push(Object.assign(lone, { part: least.part, x: least.x, y: least.y }));
      best = roomFor(hidden, least.wide, least.long);
    } else {
      hidden.push(lone);
      best = behind;
    }
  }
  const { wide: W, rows } = best;
  let { long: L } = best;
  const put = (row, some, slack) => {
    row.place(slack);
    if (isLeft) for (const p of some) p.x += strip;
  };
  if (hidden.length) put(rows[1], hidden, 0);
  if (board) {
    const [x0, , x1] = board.room();
    board.x = !aside ? (W - x0 - x1) / 2 : isLeft ? edge - x0 : W - edge - x1;
    board.y = L - gap - board.area([0, 0, board.part.w, board.part.d])[3];
    // A battery behind the board stays away from its aerial. The case gets that much longer
    const spaces = hidden.filter(({ part }) => part.kind === 'space').map((p) => p.room());
    const short = isBeside ? 0 : Math.ceil(2 * Math.max(0, ...spaces.flatMap((area) => near(area).map((aerial) => area[3] + AERIAL - aerial[1])))) / 2;
    L += short;
    board.y += short;
    const [x, y] = board.area([0, 0, board.part.w, board.part.d]);
    for (const p of under) [p.x, p.y] = [p.x + x, p.y + y];
  }
  for (const s of sockets) s.at = s.p.at(s.x, s.y);
  if (shown.length) put(rows[0], shown, L - rows[0].end - ahead);
  // Where the plan puts something. at: from the middle of the case as you see it or, with part, from the far left corner of that part. Without at it is the middle of that part.
  const anchor = (id) => [...all, ...cells].find((p) => p.part.id === id);
  const spot = ({ part, at }) => {
    if (part) return anchor(part).at(...(at ?? [anchor(part).part.w / 2, anchor(part).part.d / 2]));
    const [dx, dy] = turned(at ?? [0, 0], seen);
    return [W / 2 + dx, L / 2 + dy];
  };
  for (const p of fixed) [p.x, p.y] = spot(p.bay);

  // Heights. What is in the base stands clear of the floor, and a wire still fits between it and what hangs above it.
  const inBase = [...(board ? [board] : []), ...hidden, ...under, ...fixed];
  const spare = ({ below, id }) => (below && dips.includes(id) ? WIRES : 0.6); // below the lowest thing on its back. Where that is a socket that opens downwards, its wires have to get in
  for (const p of inBase) p.z = FLOOR + (p.part.kind === 'space' ? 0 : Math.max(2.5, spare(p.part) - p.part.low));
  for (const p of inBase.filter(({ part }) => part.kind !== 'space')) {
    p.over = cells.find((q) => p.boxes().some((b) => meets(b, q.room()))); // a bay that it lies above
    p.z = Math.max(p.z, ...cells.map((q) => heightOver(hanging(p, q), q.room())));
  }
  const main = sockets.find((s) => s.out[1] === 1) ?? sockets[0];
  if (bolted && cap) board.z = Math.max(board.z, start + 2);
  for (const s of sockets) s.p.z = Math.max(s.p.z, FLOOR + 0.3 + Math.max(clear(s), s === main ? cable : 0) - s.z); // a cable goes through the wall as high as the main one
  // Base and lid meet at the middle of the main socket. So those of the other parts are as high as that
  const others = sockets.filter((s) => s.p !== board && s !== main);
  const align = () => others.forEach((s) => (s.p.z = main.p.z + main.z - s.z));
  if (others.length) main.p.z = Math.max(main.p.z + main.z, ...others.map((s) => s.p.z + s.z)) - main.z;
  align();
  // The wires of what lies behind a battery go past it to the board. If it is as wide as the case, they go over it, without pressing on it
  const past = ({ part }, [x0, , x1]) => (part.kind === 'space' && hidden.some((p) => p.part.kind !== 'space') && Math.max(x0, W - x1) < WIRES ? WIRES : 0);
  let inside = Math.max(FLOOR + 8, ...inBase.filter((p) => !level || p !== board).flatMap((p) => (p.part.face ? [p.z + p.part.face + 0.1] : p.boxes().map((b) => b[5] + 1 + past(p, b)))), ...shown.map((p) => FLOOR + face(p) - p.part.low + 1), ...(level ? [] : sockets.map((s) => s.p.z + s.z + clear(s) + 0.8)));
  for (const p of shown) {
    for (const [x0, y0, x1, y1, from] of p.boxes()) {
      for (const q of inBase) for (const b of q.boxes()) if (meets(grown([x0, y0, x1, y1], 1), b)) inside = Math.max(inside, b[5] + WIRES + face(p) - from);
    }
  }
  if (main && !level) inside = Math.max(inside, main.p.z + main.z + Math.max(bolted ? 0 : need + SKIN - LID, cables.length && cable + 0.8)); // the screws need that much, or a cable
  else if (!main && cables.length) inside = Math.max(inside, FLOOR + 0.3 + cable + 5);
  if (bolted && !level) inside = Math.max(inside, board.z + board.part.thick + PLAY + need + SKIN - LID);
  inside = Math.ceil(inside * 10) / 10; // height of the lid's inside
  if (level && main && main.z + cable > level - BEVEL - 0.4) return behind('A cable is thicker than a lid that is level with the display');
  if (level) {
    board.z = Math.ceil(10 * Math.max(board.z, inside + LID - level) - 0.001) / 10; // its glass says how high the lid is, so where something else needs more room, the board lies higher
    inside = board.z + level - LID;
    align();
  }
  const top = inside + LID;
  const joined = inside + 0.5; // what hangs from the lid reaches that far into it, and stays below its bevel
  const seam = main ? main.p.z + main.z : inside - 5; // through the middle of the socket: then neither half of its hole has a roof to print
  const split = level ? Math.min(seam, top - SKIN - need) : seam;
  const [lower, upper] = bolted ? [board.z, board.z + board.part.thick + PLAY] : [split, split]; // how high the post of a screw is in the base, and from where on it is in the lid. The board can lie between them
  const depth = Math.min(12, top - SKIN - upper); // of the hole for a screw in the lid
  const bush = BUSHES[thread].find((long, i) => (i ? long + (long > BUSHES[thread].at(-1) ? 0.5 : 0) : need) <= depth + 0.001); // how long an insert can be. With 0.5 behind it there is room for the plastic that it pushes ahead
  if (!bush) return inCorners(`A front that is level with the display of ${board.part.id} lies only ${mm(depth + SKIN)} mm above the board, and an insert ${thread} needs ${mm(BUSHES[thread].at(-1) + SKIN)}`);
  for (const p of shown) p.z = inside - face(p) - 0.1;

  // Is nothing of a part in the way here?
  const taken = [...inBase, ...shown].filter(({ part }) => part.kind !== 'space').flatMap((p) => p.boxes());
  const free = (where, from, to) => !taken.some((b) => b[4] < to && b[5] > from && meets(where, b));
  // A piece of a wall, or of the room behind it: [x0, y0, x1, y1]. out: which way the wall looks. mid, half: its middle along the wall, and half its length. from, to: from
  // the inside of the wall, outwards
  const piece = ([dx, dy], mid, half, from, to) => {
    const [inner, way] = dx ? [dx > 0 ? W : 0, dx] : [dy > 0 ? L : 0, dy];
    const [a, b] = [inner + way * from, inner + way * to].sort((m, n) => m - n);
    return dx ? [a, mid - half, b, mid + half] : [mid - half, a, mid + half, b];
  };

  // Everything that needs a place of its own, for checked(): { of, own, id, name, field, box: as from boxes(), round, within: a box that it has to stay in, open, shell }. own: the part that it
  // belongs to. open: it is only a hole. shell: it is made for the parts, so it matters only to what the plan wants besides them. bolt: it is the post of a screw that goes through the board
  const rooms = [...inBase, ...shown].flatMap((p) => {
    const [id, within] = [p.part.id, [0, 0, W, L + (p === board ? lap : 0), FLOOR, shown.includes(p) || (level && p === board) || p.part.face ? Infinity : inside]]; // caps and knobs stick out of the lid
    return p.boxes().map((box, i) => ({ of: p, id, name: p.part.names?.[i] ?? id ?? 'the space', field: p.bay?.field, box, within }));
  });
  // Screws go through a board, but stay clear of what is on it. So whoever reads that they don't has to know what that is
  for (const it of bolted ? rooms.filter(({ of, box }) => of === board && (box[4] < board.z - 0.01 || box[5] > board.z + board.part.thick + 0.01)) : []) {
    const isScreen = it.box[4] > board.z && board.part.front.some((f) => f.kind === 'window' && meets(it.box, grown(board.area([f.x, f.y, f.x, f.y]), 0.01)));
    it.name = `the ${isScreen ? 'display of' : 'parts on'} ${board.part.id}`;
  }
  const corners = [[0, 0, 2], [W, 0, 3], [W, L, 0], [0, L, 1]]; // and which corner of a post there is round
  const screws = corners.map(([x, y]) => (bolted ? bolted.map((hole) => board.at(...hole)).toSorted(([a, b], [u, v]) => Math.hypot(a - x, b - y) - Math.hypot(u - x, v - y))[0] : [x ? x - post / 2 : post / 2, y ? y - post / 2 : post / 2]));
  const posts = corners.map(([x, y], i) => (bolted ? [screws[i][0] + (x ? -post : post) / 2, screws[i][1] + (y ? -post : post) / 2] : [x ? x - post : post, y ? y - post : post])); // how far they reach into the room, each from its corner
  // The openings in the lid for what has to be seen, heard or pressed. One for a picture gets wider towards the outside, at 45 degrees, so that it can be seen from the side. That begins at the glass, even
  // if it lies deeper: then the lid has a frame there, which leans outwards from 1.2 mm beside the picture on. beside: how far a place is from the picture
  const views = (above ? [board, ...shown] : shown).flatMap((p) =>
    p.part.front.map((f) => {
      const [[x, y], [w, d]] = [p.at(f.x, f.y), p.turn % 180 ? [f.d, f.w] : [f.w, f.d]];
      const [across, down] = f.r ? [f.r, f.r] : [w / 2, d / 2];
      const view = { p, f, x, y, w, d, wider: 0, round: f.r ?? 0, box: [x - across, y - down, x + across, y + down] };
      if (f.kind !== 'window') return view;
      if (level && p === board) {
        const box = grown(p.area(glass), air);
        const round = p.part.round && Math.abs(glass[2] - glass[0] - 2 * p.part.round) < 0.1 ? p.part.round + air : 0;
        const middle = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
        const whole = p.part.rim ? p.around(air) : round ? circle(...middle, round, 96) : rect(...box, air);
        return { ...view, x: middle[0], y: middle[1], round, box, whole };
      }
      const pane = p.z + Math.max(f.z, p.part.modelHeight ?? 0) + 0.1;
      const beside = f.r ? (u, v) => Math.hypot(u - x, v - y) - f.r - 0.2 : (u, v) => Math.hypot(Math.max(0, Math.abs(u - x) - w / 2 + 0.2), Math.max(0, Math.abs(v - y) - d / 2 + 0.2)) - 0.4;
      const edge = Math.min(x - across, W - x - across, y - down, L - y - down) - 0.2 + wall - BEVEL - 0.8;
      const framed = pane < inside - 0.2;
      const tall = rooms.filter(({ of }) => framed && of !== p).map((it) => [distance(view, it), it.box[5]]).filter(([off, high]) => high + air > pane + off - 1.4); // what the frame would touch
      // it stays away from the outer edge, the screws and what stands beside the frame
      const wider = Math.max(0.4, Math.min(top - pane - 0.8, edge, ...screws.map(([u, v]) => beside(u, v) - grip - 0.8), ...tall.map(([off]) => off - 1.4 - air)));
      return { ...view, glass: pane, beside, framed, wider };
    }),
  );
  const names = corners.map(([x, y]) => {
    const [dx, dy] = turned([x - W / 2, y - L / 2], turn);
    return `the screw at the ${dy < 0 ? 'far' : 'near'} ${dx < 0 ? 'left' : 'right'}`;
  });
  for (const [i, corner] of corners.entries()) {
    const [[x, y], [a, b], by] = [corner, posts[i], bolted ? air : 0];
    for (const [from, to] of bolted ? [[0, lower], [upper, top]] : [[0, top]]) rooms.push({ of: corner, name: names[i], bolt: !!bolted, box: [x ? a - by : -wall, y ? b - by : -wall, x ? W + wall : a + by, y ? L + wall : b + by, from, to] });
  }
  // How far a place is from the outside of the walls
  const inset = (x, y) => {
    const [dx, dy] = [Math.min(x + wall, W + wall - x), Math.min(y + wall, L + wall - y)];
    const r = ROUND + wall;
    return dx < r && dy < r ? r - Math.hypot(r - dx, r - dy) : Math.min(dx, dy);
  };
  // A post in a corner of the case is where it has to be. A hole of a board is where it is, so can it take a screw?
  if (bolted) {
    const [wide, needs] = [2 * Math.min(...bolted.map(([, , r]) => r)), (name) => Number(name.slice(1)) + 0.1];
    const fits = Object.keys(SCREWS).filter((name) => wide > needs(name) - 0.001);
    if (!fits.includes(thread)) lost.push({ check: 'screws', field: fits.length ? 'enclosure.screws' : 'enclosure.mounting', message: `${thread} doesn\u2019t go through the holes of ${board.part.id}: they are ${mm(wide)} mm wide, and it needs ${mm(needs(thread))}`, accepted: fits.length ? fits : ['auto', 'corners'] });
    const [aways, skins] = [screws.map(([x, y], i) => Math.max(Math.abs(x - corners[i][0]), Math.abs(y - corners[i][1]))), screws.map(([x, y]) => inset(x, y) - BEVEL - head)];
    const [away, skin] = [Math.max(...aways), Math.min(...skins)];
    if (away > LEVER) lost.push({ check: 'screws', field: 'enclosure.mounting', message: `${names[aways.indexOf(away)]} is ${mm(away)} mm away from its corner of the case, and beyond ${LEVER} mm the lid can gape there`, level: 'warning' });
    const edge = level && Math.min(...screws.map(([x, y]) => distance({ box: [x, y, x, y] }, { box: grown(board.area(glass), air) }))) - grip;
    if (level && edge < 1.2) lost.push({ check: 'screws', field: 'enclosure.flush', message: `Only ${mm(Math.max(0, edge))} mm of plastic stay between a screw and the opening for the display of ${board.part.id}, and it needs 1.2` });
    if (skin < SKIN) lost.push({ check: 'screws', field: 'enclosure.wall', message: `Only ${Math.floor(10 * Math.max(0, skin)) / 10} mm of plastic stay beside the head of ${names[skins.indexOf(skin)]}, and it needs ${SKIN}. Walls of ${Math.ceil(10 * (wall + SKIN - skin)) / 10} mm have that` });
  }
  for (const { p, f, box, round, wider } of views) rooms.push({ of: p, name: `the opening for ${f.id ?? p.part.id}`, open: true, shell: true, round: round && round + wider, box: [...grown(box, wider), inside, top] });
  taken.push(...[...hidden, ...under, ...fixed].filter(({ part }) => part.kind === 'space').flatMap((p) => p.boxes()));
  for (const p of [...inBase, ...shown]) {
    for (const [x, y, r] of p.part.holes.filter((hole) => hole[2] > 0.9 && !bolted?.includes(hole))) {
      const [[u, v], by, [from, to]] = [p.at(x, y), r + 0.35, shown.includes(p) ? [p.z + p.part.thick, top] : [0, p.z]];
      const area = [u - by, v - by, u + by, v + by];
      if (free(area, from + 0.1, to - 0.1)) rooms.push({ of: p, name: `the peg for ${p.part.id}`, shell: true, round: by, box: [...area, from, to] });
    }
  }

  // Openings that the plan wants. Those in a wall are made like the ones for sockets
  const [holes, doors] = [[], []];
  const vents = bays.filter(({ vent }) => vent).map(({ id, field, w, d }) => ({ name: `the slots below ${id}`, field, face: 'base', part: id, w: w - 3, h: d - 3, vent: true }));
  for (const cutout of [...cutouts, ...vents, ...switches.filter(({ part, card }) => anchor(part) && !card)]) {
    const { id, name = id, field, face, part, diameter, w = diameter, h = diameter, vent, press, floor = 0, z } = cutout;
    const [[x, y], own] = [spot(cutout), part && anchor(part)];
    const [flat, way] = [face === 'base' || face === 'lid', own ? own.turn : seen];
    const [a, b] = flat && way % 180 ? [h, w] : [w, h];
    if (vent && !slots(a, b).length) lost.push({ field, message: `${id ?? part} is too small for slots` });
    else if (flat) {
      const [area, from, to] = [[x - a / 2, y - b / 2, x + a / 2, y + b / 2], ...(face === 'base' ? [0, FLOOR] : [inside, top])];
      holes.push({ face, floor, lines: vent ? grille(x, y, a, b) : [diameter ? circle(x, y, diameter / 2) : rect(...area, Math.min(0.5, a / 3, b / 3))] });
      rooms.push({ of: cutout, own, id, name, field, open: true, round: vent || !diameter ? 0 : diameter / 2, box: [...area, from, to], within: [0, 0, W, L, 0, top] });
      taken.push([...area, from - 1, to + 1]); // so that no post stands on it
    } else {
      const out = turned(SIDES[face], way);
      const [u, v] = own ? [x, y] : piece(out, out[0] ? y : x, 0, 0, 0);
      const height = z === undefined ? seam : z + (own?.z ?? 0);
      for (const [off, half] of vent ? slots(w, h) : [[0, h / 2]]) {
        const size = vent ? [SLOT, 2 * half, SLOT / 2] : [w, h, diameter ? w / 2 : Math.min(0.5, w / 3, h / 3)];
        doors.push({ part: own, id, name, field, press, out, at: out[0] ? [u, v + off] : [u + off, v], w: size[0], own: size, height, floor });
      }
    }
  }

  // Where something is along its wall, and how far behind it
  const along = ([x, y], out) => (out[0] ? [y, out[0] > 0 ? W - x : x] : [x, out[1] > 0 ? L - y : y]);
  // A finger gets to an SD card on the back of a board through a notch in wall and floor, up to its slot. One on the front has a window in the wall. Both are as wide as what stands beside them allows
  for (const { name, part, face, at: [x, y], z } of switches.filter(({ part, card }) => card && anchor(part))) {
    const own = anchor(part);
    const [out, at, card] = [turned(SIDES[face], own.turn), own.at(x, y), own.z + z];
    const [mid, away] = along(at, out);
    const [low, high] = z < 0 ? [-1, card + 3.5] : [card < FLOOR + 6.5 ? FLOOR : card - 5.5, Math.min(card + 5.5, inside)];
    const area = (from, to, past, more = 0) => piece(out, (from + to) / 2, (to - from) / 2, -away - past, wall + more); // past: how much further it goes than to the slot
    const beside = sockets.filter((s) => `${s.out}` === `${out}`).map((s) => [along(s.at, out)[0], (SLEEVES[s.kind]?.[0] ?? s.w) / 2]).map(([at, by]) => [at - by, at + by]); // the openings for plugs there
    const inWay = ([by, past], room) => rooms.find(({ of, open, box }) => of !== own && !open && meets(grown(area(mid - by, mid + by, past), room), box) && box[4] < card + 1 && box[5] > low);
    const least = [6.25, 0]; // the card alone is 11 mm wide
    const [by, past] = [NOTCH / 2, 8.25, 7.5, 6.75].flatMap((by) => [[by, 1.5], [by, 0]]).find((it) => !inWay(it, air) && beside.every(([a, b]) => a - mid > it[0] + 1.2 || mid - b > it[0] + 1.2)) ?? least;
    const other = by === least[0] && inWay(least, 0);
    // Where hardly any plastic would stay between it and the opening for a plug, the two become one
    const [from, to] = beside.reduce(([from, to], [a, b]) => [from > b - 0.5 && from < b + 1.2 ? b - 0.5 : from, to < a + 0.5 && to > a - 1.2 ? a + 0.5 : to], [mid - by, mid + by]);
    doors.push({ part: own, name, press: true, card, out, at: out[0] ? [at[0], (from + to) / 2] : [(from + to) / 2, at[1]], w: to - from, own: [to - from, high - low, 2], height: (low + high) / 2, most: z < 0 ? 20 : 5, blocked: !!other });
    if (other) {
      lost.push({ field: 'enclosure.sd', message: `${other.name} lies in front of the SD card of ${part}, so the case is closed there. Give it another place, or nobody gets to the card from outside`, level: 'warning' });
      continue;
    }
    taken.push([...area(from, to, past), z < 0 ? -1 : card - 1, card + 1]); // so that nothing stands in its way
    if (z > 0) continue;
    holes.push({ face: 'base', floor: 0, lines: [rect(...area(from, to, past, 6), 4)] });
    rooms.push({ of: own, name, open: true, shell: true, box: [...area(from, to, past), 0, FLOOR] });
  }

  // Openings for cables, all in one wall, as near to its middle as they can be without a part or a socket behind them. They lie at the seam, so that a cable with a plug on it
  // can be laid in before the lid goes on.
  const exits = [];
  if (cables.length) {
    const found = ['left', 'far', 'right', 'near'].flatMap((side) => {
      const out = turned(SIDES[side], 360 - turn); // as you see it
      const [long, k] = out[0] ? [L, 1] : [W, 0];
      const busy = [...sockets, ...doors].filter((s) => s.out[k ^ 1] === out[k ^ 1]).map((s) => [s.at[k], Math.max(s.w, SLEEVES[s.kind]?.[0] ?? 0) / 2 + 2 + reach]);
      const clear = (mid) => free(piece(out, mid, reach, -7, 0), 0, seam + cable + 0.6) && !busy.some(([at, by]) => Math.abs(at - mid) < by);
      for (let off = 0; off <= long / 2 - stand - reach; off += 0.5) for (const mid of [long / 2 - off, long / 2 + off]) if (clear(mid)) return [{ out, mid }];
      return [];
    })[0];
    if (!found && lane && aside) return fit(parts, { ...wants, lane: 0, aside: null });
    if (!found && lane && bolted) return inCorners('There is no wall with room for the cables');
    if (!found && lane && below) return fit(parts, { ...wants, lane: 0, below: false });
    if (!found && lane) throw new Error('There is no wall with room for the cables.');
    if (!found) return fit(parts, { ...wants, lane: 8 });
    cables.forEach(({ id }, i) => exits.push({ id, r: bores[i], out: found.out, at: piece(found.out, found.mid + bores.slice(0, i).reduce((sum, r) => sum + 2 * (r + 1.8), bores[i] + 1.8) - reach, 0, 0, 0).slice(0, 2) }));
  }

  // All that goes through a wall. height: of its middle, own: width, height and the radius of its corners, mid: its middle along the wall, away: from it to the wall, most: how far that can be, blocked: does something lie in front of it
  const gates = [
    ...sockets.map((s) => ({ ...s, part: s.p, name: nameOfPort(s, s.id ?? s.p.part.id), height: s.p.z + s.z, own: [s.w + 0.7, s.h + 0.7, Math.min(s.r + 0.35, (s.h + 0.7) / 2)], sleeve: SLEEVES[s.kind] })),
    ...exits.map((e) => ({ ...e, name: `the cable of ${e.id}`, height: seam, own: [2 * e.r, 2 * e.r, e.r] })),
    ...doors,
  ].map((gate) => {
    const [mid, away] = along(gate.at, gate.out);
    return { most: REACH, ...gate, mid, away };
  });
  const missed = gates.find(({ press, part, away, most, blocked }) => press && part === board && (blocked || away > most));
  const isPlaced = [...bays, ...pockets, ...cutouts].some(({ at, part }) => at && !part); // the plan counts from the middle of the case, so what lies there stays there
  if (missed && aside !== null && !isPlaced) return fit(parts, { ...wants, lane: 0, aside: aside ? null : { out: missed.out, most: L - missed.away + missed.most } });
  const reached = gates.filter(({ away, most, blocked }) => away <= most && !blocked);
  for (const gate of reached) {
    const { part, id, name, field, out, mid, away, height, own: [w, h], sleeve, deep } = gate;
    if (deep) rooms.push({ of: gate, own: part, name: `the wall around ${name}`, shell: true, box: [...piece(out, mid, sleeve[0] / 2 + 1.6, -POCKET, wall), 0, inside] });
    if (sleeve) {
      const [a, b] = sleeve.map((n) => n / 2 - 0.25); // without the air
      rooms.push({ of: gate, own: part, name: `the plug in ${name}`, open: true, plug: true, box: [...piece(out, mid, a, -away, wall + 20), height - b, height + b] });
    } else {
      const box = [...piece(out, mid, w / 2, 0, wall), Math.min(seam, height - h / 2), Math.max(seam, height + h / 2)];
      const within = out[0] ? [-Infinity, 0, Infinity, L, FLOOR, inside] : [0, -Infinity, W, Infinity, FLOOR, inside];
      rooms.push({ of: gate, own: part, id: field && id, name, field, open: true, shell: !field, box, within: field && within });
    }
  }

  // Pockets. One without a place in the plan gets the free one that is nearest to the middle of the case, away from the aerials if there is one
  const nook = (r, from, to) => {
    const [across, along] = [W, L].map((long) => Math.floor(long / 2 - r));
    const bad = aerials().flatMap((it) => [it, grown(it, AERIAL)]);
    let best = null;
    for (let i = -across; i <= across; i++) {
      for (let j = -along; j <= along; j++) {
        const [x, y] = [W / 2 + i, L / 2 + j];
        const area = grown([x, y, x, y], r);
        const far = Math.hypot(i, j) + 1e3 * bad.filter((it) => meets(area, it)).length;
        if (best && far >= best.far) continue;
        if (!rooms.some(({ box }) => box[4] < to + 0.2 && box[5] > from - 0.2 && meets(area, box))) best = { far, at: [x, y] };
      }
    }
    return best?.at;
  };
  const wells = [];
  for (const it of pockets) {
    const { id, field, diameter, depth, floor = SKIN, face = 'base' } = it;
    const [r, high] = [diameter / 2 + 0.1, Math.max(face === 'base' ? FLOOR : LID, floor + depth)]; // a printer makes a hole smaller
    const [from, to] = face === 'base' ? [0, high] : [top - high, top];
    const at = it.at || it.part ? spot(it) : nook(r + fence, from, to);
    if (!at) {
      lost.push({ field, message: `There is no free place in the ${face} for ${id}, ${diameter} mm wide and ${depth} mm deep` });
      continue;
    }
    const area = grown([...at, ...at], r + fence);
    rooms.push({ of: it, id, name: id, field, round: r + fence, box: [...area, from, to], within: [-fence, -fence, W + fence, L + fence, 0, top] });
    taken.push([...area, from - 1, to + 1]);
    wells.push({ at, r, face, floor, high });
  }
  for (const { id, field, box } of rooms.filter((it) => it.of.bay || /pockets/.test(it.field))) {
    for (const aerial of near(box)) {
      const where = meets(box, aerial) ? `${id} and the antenna of ${board.part.id} are on top of each other` : `${id} is only ${mm(distance({ box }, { box: aerial }))} mm away from the antenna of ${board.part.id}`;
      lost.push({ field, message: `${where}. A battery or other metal there costs range. Beside the board keep it ${AERIAL} mm away, and below the board out of the area of the antenna`, level: 'warning' });
    }
  }

  // Screws come from below, so none of them can be seen from the front. As much of the thread has to be in the lid as it is wide. For that a screw that is too short lies deeper in the base, as long as
  // 2 mm of plastic stay above its head.
  const [hold, deepest] = [upper + Math.min(bore, depth - 0.6), lower - (cap ? start : head - shaft) - 2]; // how far up it has to reach, and how deep its head can lie
  const lengths = LENGTHS.filter((l) => start + l <= upper + depth - 0.3);
  const long = wished ?? ((inserts && lengths.find((l) => start + l >= upper + need - 2)) || lengths.at(-1)); // in plain plastic a longer one holds better
  const sunk = between(0, deepest)(hold - start - long);
  const rise = collar && Math.min(seam, sunk + (cap ? start + 0.75 * nozzle : head - shaft)); // where the collar ends: the head and its seat are below that
  if (rise > FLOOR) {
    const areas = screws.map(([x, y]) => [x - collar, y - collar, x + collar, y + collar]);
    if (!collared && !areas.every((area) => free(grown(area, air), FLOOR, rise))) return fit(parts, { ...wants, collared: true });
    rooms.push(...areas.map((area, i) => ({ of: corners[i], name: names[i], bolt: !!bolted, round: collar, box: [...area, 0, rise] })));
  }
  taken.push(...rooms.filter(({ plug, of }) => plug && !of.deep).map(({ box }) => box)); // where no pocket in the wall makes room for a plug, nothing may stand in its way
  // The tip of a pencil has to get from the opening for a button to the button. What is in the way of an SD card is settled above
  for (const { name, part, out, mid, away, height } of reached.filter(({ press, card }) => press && !card)) {
    const way = [...piece(out, mid, 1, -away, 0), height - 1, height + 1];
    const other = rooms.find(({ of, open, box }) => of !== part && !open && meets(box, way) && box[4] < way[5] && box[5] > way[4]);
    if (other) lost.push({ check: 'plugs', field: 'enclosure', message: `${other.name} lies between the wall and ${name}, so nobody gets there from outside`, level: 'warning' });
    taken.push(way);
  }
  const made = {
    places: new Map(all.map((p) => [p.part.id, p])), seam, inside,
    size: [W + 2 * wall, L + 2 * wall, top], room: [W, L],
    screws: { at: screws, thread, heads, long, start, insert: inserts ? bush : 0, wide: own || (inserts ? INSERTS[thread] : 0), shaft: shaft - 0.3, head: head - 0.2, sunk, from: upper, hold, end: upper + depth, good: [0, deepest].map((by) => lengths.filter((l) => start + l + by >= hold - 0.01)).find((some) => some.length) },
    exits: new Map(exits.map((e) => [e.id, e])), wall, loose, air, turn, rooms, gates, lost, missing: homeless.map(({ id }) => id), bays: cells, leads: wants.leads, mounting: bolted ? 'board-holes' : 'corners', why: refused?.why,
  };
  // If the plan leaves it open, they go through the board only if nothing speaks against it
  const against = bolted && mounting === 'auto' && checked(made).issues.find(({ check }) => check === 'screws');
  if (against) return inCorners(against.message);
  if (draft) return made;

  // ---- Shapes

  const outline = (by) => rect(by - wall, by - wall, W + wall - by, L + wall - by, ROUND + wall - by, 40);
  // A board can have square corners. With screws through its holes they are close to those of the room, so these are less round
  const gapTo = ([x0, y0, x1, y1]) => Math.min(x0, y0, W - x1, L - y1);
  const round = bolted ? Math.min(ROUND, 2 * gapTo(board.room())) : ROUND;
  const inner = (by) => rect(by, by, W - by, L - by, round - by, 40);
  const slope = (x, y) => between(0, BEVEL)(BEVEL - inset(x, y));
  const half = (wall + loose) / 2; // where the rim of the base begins, from outside. So the edge of the lid, in front of it, is as thick as the rim
  // The rim, or the groove in the lid for it, which has `by` mm of air. Around corners that are hardly round it would be too thin. So with screws through the board it ends beside their posts, and there
  // both halves have whole walls
  const rim = (by) => {
    if (!bolted) return [outline(half - by), inner(by)];
    const [[[a, b], [c, d], [e, f], [g, h]], out] = [posts, wall - half + by];
    return [rect(a - by, -out, c + by, by), rect(W - by, d - by, W + out, f + by), rect(g - by, L - by, e + by, L + out), rect(-out, b - by, by, h + by)];
  };
  const base = new Body().add([outline(0)], slope, seam, [closed(outline(BEVEL))]).cut([inner(0)], FLOOR, top).add(rim(0), seam - 1, seam + RIM);
  const lid = new Body().add([outline(0)], seam, (x, y) => top - slope(x, y), [closed(outline(BEVEL))]).cut([inner(0)], 0, inside);

  // The post around a screw is one with the walls at its corner. Beyond the seam those are the walls of the other half, so there it keeps some air to them
  corners.forEach(([x, y, k], i) => {
    const [a, b] = posts[i];
    const area = (by) => rect(x ? a : by, y ? b : by, x ? W - by : a, y ? L - by : b, [0, 1, 2, 3].map((j) => (j === k ? post / 2 : by && j === (k + 2) % 4 ? Math.max(0, round - by) : 0)));
    base.add([area(0)], FLOOR - 1, Math.min(seam, lower));
    if (rise > FLOOR) base.add([circle(...screws[i], collar)], FLOOR - 1, rise);
    lid.add([area(0)], Math.max(seam, upper), joined);
    if (lower > seam) base.add([area(loose)], seam, lower);
    if (upper < seam) lid.add([area(loose)], upper, seam);
  });
  lid.cut(rim(loose), 0, seam + RIM + loose); // the rim of the base goes in here

  // What holds a part: posts below it, or pegs through its own holes, and fences around its corners. ways: where a wire leaves it, so that no piece of the fence may stand there
  const pieces = (p, from, to, slice, ways = []) =>
    palings(p, slice).flatMap(({ tries }) => {
      // Where something of the part sticks out over its edge, such as a radio, a shorter piece holds it as well. One that leans against a wall can be as thin as it has to, because it is a part of that
      const area = tries.map(([u0, v0, u1, v1]) => [...[u0, v0].map((n) => Math.max(0, n)), Math.min(W, u1), Math.min(L, v1)]).find(([u0, v0, u1, v1], i) => u1 - u0 > 0.05 && v1 - v0 > 0.05 && free(grown([u0, v0, u1, v1], i ? air / 2 : 0), from, to) && !ways.some((way) => meets(way, [u0, v0, u1, v1])));
      return area ? [area] : [];
    });
  const fences = (body, p, from, to, slice, ways) => {
    for (const area of pieces(p, from, to, slice, ways)) body.add([rect(...area)], from, to);
  };
  // The usual fence can miss a part without a circuit board: a strip of LEDs is thinner than it hangs above that, and the body of a TMP36 lies in front of the middle of its legs
  const misses = (p, from) => {
    const all = pieces(p, from, joined);
    const by = air + 0.2;
    const isStopped = ([dx, dy]) =>
      p.boxes().some(([a, b, c, e, , high]) => {
        const moved = [a + dx * by, b + dy * by, c + dx * by, e + dy * by];
        return high > from && (all.some((it) => meets(it, moved)) || moved[0] < 0 || moved[1] < 0 || moved[2] > W || moved[3] > L);
      });
    return !Object.values(SIDES).every(isStopped);
  };
  // Then the fence goes around the body itself, such as each row of a strip. What is small beside that are legs, or pads for wires
  const clasp = (p) => {
    const { boxes, joints } = p.part;
    const sizes = boxes.map(([a, b, , c, e]) => (c - a) * (e - b));
    const body = boxes.filter((_, i) => sizes[i] > Math.max(...sizes) / 20);
    const isThin = Math.max(...body.map((box) => box[5])) < 1;
    // From its pad a wire goes over the nearest edge
    const ways = joints.flatMap(([x, y]) => body.filter(([a, b, , c, e]) => x > a && x < c && y > b && y < e).map(([a, b, , c, e]) => {
      const [far, dx, dy] = [[x - a, -1, 0], [y - b, 0, -1], [c - x, 1, 0], [e - y, 0, 1]].sort((m, n) => m[0] - n[0])[0];
      return p.area(grown(hull([[x, y, x, y], [x + dx * (far + 4), y + dy * (far + 4), x + dx * (far + 4), y + dy * (far + 4)]]), 0.9));
    }));
    for (const [a, b, low, c, e] of body) fences(lid, p, Math.max(p.z + (isThin ? low : 1), inside - 5), joined, p.area([a, b, c, e]), ways);
  };
  // Posts with a peg through each mounting hole, as wide as there is room for. The pegs reach a bit further than the board, so they can be pressed flat with a warm
  // iron. Says where they are, on the part.
  const pegs = (body, p, from, to, ...tip) =>
    p.part.holes.filter((hole) => {
      if (bolted?.includes(hole)) return true; // a screw holds it there
      const [x, y, r] = hole;
      const [u, v] = p.at(x, y);
      const by = r > 0.9 && [0.9, 0.6, 0.35].find((by) => free([u - r - by, v - r - by, u + r + by, v + r + by], from + 0.1, to - 0.1)); // a thinner peg would break
      if (by) body.add([circle(u, v, r + by)], from, to).add([circle(u, v, r - 0.3)], ...tip);
      return by;
    });
  // The place nearest to each corner of a circuit board, in its own quarter, where a round post of this radius can stand. Not where a peg is already
  const perches = (p, r, from, to, pegs = [], wires = []) => {
    const [x0, y0, x1, y1] = p.part.sheet;
    const [w, d] = [x1 - x0, y1 - y0];
    const places = bare(p, r, (area) => free(area, from, to), wires);
    const far = Math.hypot(w, d) * 0.45;
    const found = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].filter(([a, b]) => !pegs.some(([x, y]) => Math.hypot(x - a, y - b) < Math.min(9, far))).map(([a, b]) => places.filter(([x, y]) => Math.abs(x - a) < w / 2 && Math.abs(y - b) < d / 2).map(([x, y]) => [Math.hypot(x - a, y - b), x, y]).sort((m, n) => m[0] - n[0])[0]).filter((s) => s && s[0] < far);
    return [...new Map(found.map(([, x, y]) => [`${x} ${y}`, p.at(x, y)])).values()];
  };
  for (const p of inBase) {
    const { thick, kind } = p.part;
    if (kind === 'space') {
      fences(base, p, FLOOR - 1, Math.min(p.z + thick, seam)); // nothing may press on a battery
      continue;
    }
    const held = pegs(base, p, FLOOR - 1, p.z, FLOOR - 1, p.z + thick + 1.2);
    const stood = p.part.feet.filter(([x, y, h, r = 1.4]) => {
      const [u, v] = p.at(x, y);
      const isFree = free(grown([u, v, u, v], r + air), FLOOR, p.z - h - 0.05);
      if (isFree) base.add([circle(u, v, r)], FLOOR - 1, p.z - h);
      return isFree;
    });
    const [x0, y0, x1, y1] = p.part.sheet;
    const legs = isCarried(stood, [(x0 + x1) / 2, (y0 + y1) / 2]) ? [] : perches(p, 1.4, FLOOR, p.z - 0.05, [...held, ...stood], pads.filter(([id]) => id === p.part.id).map(([, ...at]) => at));
    for (const [x, y] of legs) base.add([circle(x, y, 1.4)], FLOOR - 1, p.z);
    const posts = held.length + stood.length + legs.length;
    if (p.over && posts < 3) lost.push({ field: p.over.bay.field, message: `${p.part.id} lies above ${p.over.part.id}, and too few posts carry it there: ${posts}. Put foam between them, or give ${p.over.part.id} a place beside it, in bays with at`, level: 'warning' });
    if (held.length < 2) fences(base, p, FLOOR - 1, Math.min(p.z + thick + 1, seam));
    if (p === board && held.length < 2 && !level && seam < p.z) { // the base ends below it, because its USB socket is on its back. So the lid goes around its display, also if something else makes the case higher
      const low = Math.max(...p.boxes().map((box) => box[5])) - 2;
      if (p.around(0)) lid.add([p.around(air + fence), p.around(air)], low, joined);
      else fences(lid, p, low, joined, hull(p.boxes().filter((box) => box[5] > low)));
    }
    if (p === board && ((above && !level) || bolted)) continue;
    // from above, posts of the lid keep it down
    const stops = perches(p, 1.4, p.z + thick + 0.05, inside);
    for (const [x, y] of stops) lid.add([circle(x, y, 1.4)], p.z + thick + 0.25, joined);
    if (p === board && level && stops.length < 2) lost.push({ field: 'enclosure.flush', message: `Nothing of the lid lies over ${p.part.id}, because its glass is as large as the board. Fix it to the posts below it, such as with a drop of hot glue on each, or it falls out at the front`, level: 'warning' });
  }
  for (const p of shown) {
    const { thick, round, w, d } = p.part;
    if (pegs(lid, p, p.z + thick, joined, p.z - 1.2, joined).length > 1 || p.part.front.some(({ sink, body }) => sink && !body)) continue; // what sticks into its own opening needs no fence
    if (round && !p.part.modelHeight) {
      const from = Math.max(p.z + 0.3, inside - 5);
      lid.add([circle(...p.at(w / 2, round), round + air + fence), circle(...p.at(w / 2, round), round + air)], from, joined);
      if (d > 2 * round) lid.cut([rect(...p.area([w / 2 - round / 2, 1.5 * round, w / 2 + round / 2, d + air]))], from - 1, inside); // for the part of it that isn't round
    } else {
      const from = p.part.face ? p.z : Math.max(p.z + (thick ? 0 : 1), inside - 5);
      const isLoose = !thick && !p.part.face && !p.part.modelHeight && !p.part.front.some(({ kind }) => kind === 'key'); // a button or the shaft of a knob is held by its hole
      if (isLoose && misses(p, from)) clasp(p);
      else fences(lid, p, from, joined);
    }
    if (!p.part.face) continue;
    // A board with holes lies between posts of both halves, because somebody presses on what is soldered to it
    for (const [x, y] of perches(p, 1.4, p.z + thick + 0.05, inside)) lid.add([circle(x, y, 1.4)], p.z + thick, joined);
    const [r, legs] = [2, 1.4].map((r) => [r, perches(p, r, FLOOR, p.z - 0.05)]).reduce((a, b) => (b[1].length > a[1].length ? b : a));
    for (const [x, y] of legs) base.add([circle(x, y, r)], FLOOR - 1, p.z - 0.2);
    if (legs.length < 2 && p.part.front.some(({ kind }) => kind === 'key')) lost.push({ field: p.part.field, message: `There is no room for posts below ${p.part.id}, and somebody presses on it. Put foam below it, or fix it in the lid with hot glue`, level: 'warning' });
  }

  // ---- Openings

  // In the walls. from, to: distances from the inside of the wall, outwards. An opening is open up to the seam, and its round corners are only at the far side of it, so neither the base nor the lid has to
  // be printed over nothing.
  const openings = reached.map(({ kind, part, out, mid, away, height, own, sleeve, deep, card, floor = 0 }) => {
    const [x0, , x1] = kind === 'plug' ? part.area([0, 0, part.part.w, part.part.d]) : [];
    const body = kind === 'plug' && [x1 - x0 + 0.7, ...own.slice(1)]; // the edge of the board beside its own plug
    const upright = !!out[0]; // the wall goes from the far end to the near one
    const strip = (from, to, half) => rect(...piece(out, mid, half, from, to));
    const cut = ([w, h, r], from, to) => {
      const [x0, y0, x1, y1] = piece(out, mid, 0, from, to);
      const folds = [-1, 1].flatMap((side) => Array.from({ length: 7 }, (_, i) => side * (w / 2 - r + r * Math.sin((i * Math.PI) / 12)))).map((s) => (upright ? [[x0, mid + s], [x1, mid + s]] : [[mid + s, y0], [mid + s, y1]]));
      const round = (x, y) => ((s) => (s > 0 ? r - Math.sqrt(Math.max(0, r * r - s * s)) : 0))(Math.abs((upright ? y : x) - mid) - (w / 2 - r));
      if (height - h / 2 < seam) base.cut([strip(from, to, w / 2)], (x, y) => Math.min(seam, height - h / 2 + round(x, y)), seam + RIM + 1, folds);
      if (height + h / 2 > seam) lid.cut([strip(from, to, w / 2)], 0, (x, y) => Math.max(seam, height + h / 2 - round(x, y)), folds);
    };
    return { strip, cut, kind, own, sleeve, body, away, deep, card, floor };
  });
  // The wall around them has no rim, and at a USB socket it is thicker
  for (const { strip, own, sleeve, body, deep } of openings) {
    const [from, side] = [deep ? -POCKET : 0, (body || sleeve || own)[0] / 2 + 1.6];
    if (deep) base.add([strip(from, 0, side)], FLOOR - 1, seam);
    base.cut([strip(from, wall, side + loose)], seam, seam + RIM + 1);
    lid.add([strip(from, wall, side)], seam, inside);
  }
  // The sleeve of a plug goes into the wall until it is near enough to the socket. What the wall has further in is as narrow as the socket itself. Whoever plugs in a cable pushes the board back by as much air
  // as it has. With USB-C the sleeve still has to be near enough then, because such a plug has little to spare
  for (const { cut, kind, own, sleeve, body, away, deep, card, floor } of openings) {
    if (body) {
      cut(body, -0.5, wall - HOLD);
      cut(own, wall - HOLD, wall + 1);
      continue;
    }
    const [inner, outer] = [deep || card ? -POCKET : 0, floor ? wall - floor : wall + 1]; // a card also goes past the thicker wall around a plug beside it
    const reach = NEAR - away;
    const web = kind === 'c' ? between(0, WEB)(reach - air - inner) : reach < inner + WEB ? 0 : WEB;
    const seat = !sleeve || reach >= wall ? outer : frail(web) ? inner - 0.5 : inner + web; // where the narrow part ends
    if (seat > inner) cut(own, inner - 0.5, seat);
    if (seat < outer) cut(sleeve, seat, outer);
  }

  // In the lid, for what is behind it
  for (const { p, f, x, y, w, d, glass, beside, framed, wider, whole } of views) {
    if (f.body) lid.cut([rect(...grown(p.area(f.body), 0.25), 0.4)], seam, inside + f.sink);
    if (whole) lid.cut([whole], Math.min(seam, upper) - 1, top + 1);
    else if (f.kind === 'window') {
      const pane = (by) => (f.r ? circle(x, y, f.r + 0.2 + by, 96) : rect(x - w / 2 - 0.2 - by, y - d / 2 - 0.2 - by, x + w / 2 + 0.2 + by, y + d / 2 + 0.2 + by, 0.4 + by, 32));
      if (framed) lid.add([pane(wider + 1.2)], (u, v) => between(glass, inside)(glass + beside(u, v) - 1.2), joined, [closed(pane(1.2))]);
      lid.cut([pane(0)], seam, top + 1).cut([pane(wider)], (u, v) => between(top - wider, top)(top - wider + beside(u, v)), top + 1, [closed(pane(0))]);
    } else if (f.r) {
      // A microphone on the board itself lies far below the lid. A tube leads to it, or it would hear mostly what is in the case
      const low = p.z + f.z + 0.3;
      if (f.kind === 'mic' && low < inside) lid.add([circle(x, y, f.r + fence)], low, joined);
      lid.cut([circle(x, y, f.r)], seam, top + 1);
    } else if (f.kind === 'mic') {
      for (let i = 0; i < 7; i++) lid.cut([circle(x + (i && 2.3 * Math.cos((i * Math.PI) / 3)), y + (i && 2.3 * Math.sin((i * Math.PI) / 3)), 0.7, 20)], seam, top + 1);
    } else lid.cut(grille(x, y, w, d), seam, top + 1);
  }

  // In floor and lid, for what the plan wants. A pocket that is deeper than they are thick has a wall of its own around it
  for (const { at, r, face, floor, high } of wells) {
    if (face === 'base') {
      if (high > FLOOR) base.add([circle(...at, r + fence)], FLOOR - 1, high);
      base.cut([circle(...at, r)], floor, high);
    } else {
      if (high > LID) lid.add([circle(...at, r + fence)], top - high, joined);
      lid.cut([circle(...at, r)], top - high, top - floor);
    }
  }
  for (const { face, floor, lines } of holes) {
    if (face === 'base') base.cut(lines, floor || -1, FLOOR);
    else lid.cut(lines, inside, floor ? top - floor : top + 1);
  }

  for (const [x, y] of screws) {
    if (cap) {
      // Its seat is flat, but a printer can't draw a ring in the air. So the first layers above the head leave a slot across it, and the next ones a square hole: then every line there goes straight from one
      // side to the other. The corners of the slot are 0.3 mm beyond the head, so its lines begin and end on something
      const [seat, half] = [sunk + start, Math.sqrt((head + 0.3) ** 2 - shaft ** 2)];
      base.cut([circle(x, y, head, 40)], -1, seat).cut([rect(x - shaft, y - half, x + shaft, y + half)], seat, seat + 0.75 * nozzle).cut([rect(x - shaft, y - shaft, x + shaft, y + shaft)], seat, lower + 1);
    } else {
      base.cut([circle(x, y, shaft, 40)], -1, lower + 1);
      base.cut([circle(x, y, head, 40)], -1, (u, v) => sunk + between(0, head - shaft)(head - Math.hypot(u - x, v - y)), [closed(circle(x, y, shaft, 40))]);
    }
    lid.cut([circle(x, y, grip)], 0, upper + depth);
  }
  if (ring) {
    const c = ROUND - (ROUND + wall + 3.2) / Math.SQRT2; // beyond the far left corner
    base.add([circle(c, c, 4.9)], 0, Math.min(5, seam)).cut([circle(c, c, 2.5)], -1, Math.min(5, seam) + 1);
  }

  return { ...made, base: base.mesh(), lid: lid.mesh() };
}

// A case that an agent made, with the same facts as from fit(), but without screws. files: what surfaceIn() found in base and lid. Those of its other pieces are in more, by name. parts, high, pieces: as in wiring.schema.json
export function given(shapes, { parts, high, pieces = {} }, { base, lid, more = {} }) {
  const [x0, y0, z0, x1, y1, z1] = boxOf(base);
  const moved = (mesh, way) => Array.from({ length: mesh.length / 3 }, (_, i) => way(mesh[3 * i], mesh[3 * i + 1], mesh[3 * i + 2])).flat();
  // The middle of all that lies between two heights. Where base and lid meet, an eye for a key ring or a foot is not in the way.
  const middle = (mesh, from, to) => {
    const [a, b, , c, d] = boxOf(moved(mesh, (x, y, z) => (z >= from && z <= to ? [x, y, z] : [])));
    return [(a + c) / 2, (b + d) / 2];
  };
  const box = lid && boxOf(lid);
  const beside = !!lid && box[2] < z0 + 1 && !high; // it lies on its face, and nobody knows how far down it goes
  if (lid && box[2] < z0 + 1) {
    const [[ax, ay], [bx, by]] = [middle(base, z1 - 0.5, z1), middle(lid, box[2], box[2] + 0.5)];
    lid = moved(lid, (x, y, z) => (beside ? [x - box[0] + x1 + 10, y - by + ay, z - box[2] + z0] : [ax + bx - x, y - by + ay, box[2] - z + z0 + high]));
  }
  const top = lid && !beside ? boxOf(lid)[5] : z1;
  const printed = Object.keys(pieces).filter((name) => !pieces[name].inside).map((name) => boxOf(more[name]));
  const [floor, highest] = [Math.min(z0, ...printed.map((box) => box[2])), Math.max(top, ...printed.map((box) => box[5]))]; // with its feet and the caps of its buttons
  const home = (mesh) => mesh && moved(mesh, (x, y, z) => [x - x0, y - y0, z - floor]);
  const places = shapes.map((shape) => {
    const [x, y, z, turn = 0] = parts[shape.id];
    return [shape.id, Object.assign(new Place(shape, turn), { x: x - x0, y: -y - y0, z: z - floor })];
  });
  const room = [x1 - x0, y1 - y0];
  const rooms = places.flatMap(([name, of]) => of.boxes().map((box) => ({ of, name, field: `enclosure.parts.${name}`, box })));
  return { base: home(base), lid: home(lid), beside, pieces: Object.entries(pieces).map(([name, does]) => ({ ...does, name, mesh: home(more[name]) })), places: new Map(places), seam: z1 - floor, inside: top - floor - 1, size: [...room, highest - floor], room, exits: new Map(), turn: 0, rooms };
}

// Does everything in a case have a place, and can it be put together and printed? This only compares boxes and circles. A post for a screw counts from the floor to the lid, so what stays clear of it also
// goes in from above. bed: as for onBed()
// -> { mounting: board-holes or corners, mounting_reason: why it isn't board-holes, if the plan didn't say so, checks: { name of a check: ok, warning, error or unknown },
// issues: [{ check, field, message, level, accepted }, ...], errors first }
export function checked(made, bed = null) {
  const { rooms, lost = [], gates = [], leads = [], bays = [], places, screws, size, turn, lid, beside, pieces = [], mounting, why } = made;
  const issues = lost.map((it) => ({ check: 'interference', level: 'error', ...it }));
  const wrong = (check, field, message, level = 'error', accepted = []) => issues.push({ check, field, message: message.replace(/^the /, 'The '), level, ...(accepted.length ? { accepted } : {}) });

  const worst = new Map(); // what is wrong with what -> where it is worst
  const note = (key, by, more) => by > (worst.get(key)?.by ?? 0) && worst.set(key, { by, ...more });
  for (const [i, a] of rooms.entries()) {
    for (let k = i + 1; k < rooms.length; k++) {
      const b = rooms[k];
      if (a.of === b.of || a.own === b.of || b.own === a.of || ((a.shell || b.shell) && !a.field && !b.field)) continue;
      if (a.plug && b.plug && a.own === b.own) continue; // how far apart the sockets of a board are, its maker has decided. If two cables don't fit side by side, people use one at a time
      const share = [[0, 2], [1, 3], [4, 5]].map(([low, high]) => Math.min(a.box[high], b.box[high]) - Math.max(a.box[low], b.box[low]));
      if (Math.min(...share) <= (a.plug || b.plug ? GIVE : 0.05) || ((a.round || b.round) && distance(a, b) > -0.05)) continue;
      note(`${a.name}, ${b.name}`, share[0] * share[1] * share[2], { a, b, share });
    }
    if (!a.within) continue;
    const [x0, y0, x1, y1, from, to] = a.box.map((n, k) => ([2, 3, 5].includes(k) ? n - a.within[k] : a.within[k] - n)); // how far it reaches beyond that
    for (const [by, way] of [[x0, 'left'], [y0, 'far'], [x1, 'right'], [y1, 'near']]) {
      const side = Object.keys(SIDES).find((one) => `${SIDES[one]}` === `${turned(SIDES[way], turn)}`); // as you see it
      if (by > 0.05) note(`${a.name}, room`, by, { a, check: 'interference', message: `${a.name} reaches ${mm(by)} mm too far to the ${side} side` });
    }
    if (from > 0.05) note(`${a.name}, height`, from, { a, check: 'height', message: `${a.name} is ${mm(from)} mm too low. There is room from ${mm(a.within[4])} mm above the table on` });
    if (to > 0.05) note(`${a.name}, height`, to, { a, check: 'height', message: `${a.name} is ${mm(to)} mm too high. There is room up to ${mm(a.within[5])} mm above the table` });
  }
  // Where the walls of a case are that an agent made, only its surface says
  const walls = [['base', made.base], ...(lid && !beside ? [['lid', lid]] : []), ...pieces.filter(({ inside }) => !inside).map(({ name, mesh, press }) => [name, mesh, press])];
  for (const [half, mesh, press] of screws ? [] : walls) {
    for (const a of rooms.filter(({ name, box }) => name !== press && pierced(mesh, box.map((n, k) => n + ([0, 1, 4].includes(k) ? 0.1 : -0.1))))) {
      note(`${a.name}, ${half}`, 1, { a, check: 'interference', message: `${half} goes through ${a.name}. That is right only for a peg in one of its holes`, level: 'warning' });
    }
  }
  for (const { a, b, share, check, message, level } of worst.values()) {
    if (message) wrong(check, a.field ?? 'parts', message, level);
    else wrong(a.bolt || b.bolt ? 'screws' : a.plug || b.plug ? 'plugs' : 'interference', a.field ?? b.field ?? (a.bolt || b.bolt ? 'enclosure.mounting' : 'parts'), `${a.name} and ${b.name} are in each other\u2019s way: they share ${share.map(mm).join(' x ')} mm`, a.open && b.open ? 'warning' : 'error');
  }

  for (const [id, { part }] of screws ? made.places : []) {
    if (part?.guessed) wrong('height', 'parts', `Nobody has said how high ${id} is, so there may be no room for it. Its height is the third number of mm`, 'warning');
  }

  const plugged = gates.some((gate) => isUsb(gate) && gate.away <= REACH);
  for (const gate of gates.filter(({ away, most, blocked }) => away > most && !blocked)) {
    const { name, field, away, most } = gate;
    wrong('plugs', field ?? 'enclosure', `${name} is ${mm(away)} mm behind the wall, so it has no opening. Nothing gets further than ${most} mm`, field || (isUsb(gate) && !plugged) ? 'error' : 'warning');
  }

  // Nobody has said on which side of a part its cable leaves, so the way counts from its middle
  for (const { id, field, long, ends } of leads) {
    const from = bays.find(({ bay }) => (bay.cell ?? bay.id) === id) ?? places.get(id);
    const ways = ends.flatMap((some) => some.filter(({ part }) => from && places.has(part)).map(({ part, at, name }) => {
      const [x, y] = places.get(part).at(...at);
      return { name, far: Math.hypot(x - from.x, y - from.y) };
    }).sort((a, b) => a.far - b.far).slice(0, 1));
    const { name, far } = ways.sort((a, b) => b.far - a.far)[0] ?? { far: 0 };
    if (long < far + BEND) wrong('plugs', field, `The cable of ${id} is ${mm(long)} mm long, but from the middle of ${id} to ${name} it is ${mm(far)} mm, and it needs some ${BEND} more for a bend. Put them nearer to each other, or take a longer one`, 'warning');
  }

  if (screws) {
    const { thread, long, start, sunk, from, hold, end, good } = screws;
    const tip = start + long; // how far it reaches, if its head lies no deeper than it has to
    if (tip > end - 0.3) wrong('screws', 'enclosure.screw_length', `${thread} x ${long} is too long: its hole ends after ${mm(end - start)} mm, and after ${mm(size[2] - start)} mm it would come out of the lid`, 'error', good);
    if (tip + sunk < hold - 0.01) wrong('screws', 'enclosure.screw_length', `${thread} x ${long} is too short: ${mm(Math.max(0, tip + sunk - from))} mm of it reach into the lid, and it needs ${mm(hold - from)}`, 'error', good);
  }

  if (bed && !onBed(made, 'both', bed).fits) {
    const all = onBed(made).bodies.map(({ name }) => name);
    const alone = all.length > 1 && all.every((which) => onBed(made, which, bed).fits);
    wrong('bed', 'enclosure', `The printer has no room for ${alone ? `${all.length > 2 ? 'all pieces' : all.join(' and ')} together. Print one after the other` : 'this case'}: it prints up to ${bed.join(' x ')} mm`, alone ? 'warning' : 'error');
  }

  const state = (name) => ['error', 'warning'].find((level) => issues.some((it) => it.check === name && it.level === level)) ?? 'ok';
  const names = ['interference', ...(screws ? ['height', 'plugs', 'screws'] : [])];
  return { ...(mounting && { mounting }), ...(why && { mounting_reason: why }), checks: { ...Object.fromEntries(names.map((name) => [name, state(name)])), bed: bed ? state('bed') : 'unknown' }, issues: issues.sort((a, b) => (a.level === 'warning') - (b.level === 'warning')) };
}

// The wires of the finished device: [[pin, pin], ...]. What a breadboard joined is soldered together, each net with as little wire as possible.
// on: Map(part -> the board with holes that it is soldered to). What that board joins needs no wire.
// pins: where every pin is, [{ part, pin, x, y, z, outside: is its part beside the case, pad: is it on the back of a board, row: of a socket for a cable }, ...]. A wire that the plan leads to a pad ends there, and a pad gets no other one if another pin will do.
// The same goes for a contact of a socket for a Qwiic cable, also if its wire went over a breadboard.
export function soldered(plan, pins, on = new Map()) {
  const c = new Circuit(plan);
  const wires = [];
  const nameIn = ({ part, pin }) => c.parts.get(part).type.same?.[nameOnly(pin)] ?? nameOnly(pin); // pins with the same name are joined in the part, and so are those that are the same
  const asked = new Set(plan.wires.flatMap(({ from, to }) => [`${from} ${to}`, `${to} ${from}`]));
  const toPad = (a, b) => (a.pad || b.pad ? (asked.has(`${a.part}:${a.pin} ${b.part}:${b.pin}`) ? -1e3 : 1e3) : 0);
  const ended = new Set(plan.wires.flatMap(({ from, to }) => [from, to]));
  const nets = [...Map.groupBy(pins, ({ part, pin }) => c.net(`${part}:${pin}`)).values()];
  const onHoled = ({ part }) => isHoled(c.parts.get(part).part);
  const boardOf = (at) => on.get(at.part) ?? (onHoled(at) ? at.part : null);
  const cable = ({ part, row }) => `${part} ${row}`;
  const busy = new Map(); // socket for a cable -> how many nets of a board with holes it has. One cable with all of them is better than two
  for (const net of nets) if (net.some(onHoled)) for (const socket of new Set(net.filter(({ row }) => row !== undefined).map(cable))) busy.set(socket, (busy.get(socket) ?? 0) + 1);
  const toCable = (a, b) => (onHoled(a) !== onHoled(b) ? -1e3 * (busy.get(cable(onHoled(a) ? b : a)) ?? 0) : 0);
  for (const net of nets) {
    const rest = [...Map.groupBy(net, (at) => boardOf(at) ?? `${at.part}:${nameIn(at)}`)].map(([, some]) => {
      const own = some.filter(onHoled); // a wire ends in a hole of it, not at the part beside that
      return own.length ? own : some;
    });
    const joined = rest.splice(Math.max(0, rest.findIndex(([{ part }]) => c.kind(`${part}:`) === 'board')), 1)[0];
    const used = new Map(); // pin -> how many wires it has
    const toQwiic = (a, b) => (!a.pin.startsWith('QWIIC') ? 0 : used.has(a) || !ended.has(`${a.part}:${a.pin}`) ? 1e3 : asked.has(`${a.part}:${a.pin} ${b.part}:${b.pin}`) ? -2e3 : -1e3);
    while (rest.length) {
      let best = null;
      rest.forEach((some, i) => {
        for (const b of some) {
          for (const a of joined) {
            const long = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) + 12 * (used.get(a) ?? 0) + (a.outside && b.outside ? 1e4 : 0) + toPad(a, b) + toCable(a, b) + toQwiic(a, b) + toQwiic(b, a); // each cable goes into the case
            if (!best || long < best.long) best = { long, a, b, i };
          }
        }
      });
      for (const pin of [best.a, best.b]) used.set(pin, (used.get(pin) ?? 0) + 1);
      wires.push([best.a, best.b]);
      joined.push(...rest.splice(best.i, 1)[0]);
    }
  }
  return wires;
}

// How a case lies on the printer's bed: the base on its floor and the lid on its face, beside each other. If there is no room for that, behind each other or turned by 90 degrees, so that nobody has to
// move them in the slicer. which: both, base or lid. bed: width, depth and height in mm of what the printer can print, if that is known.
// -> { bodies: as for stl(), size: width, depth and height of all of it, fits: is there room for it? null if nobody knows }
export function onBed({ base, lid, beside, pieces = [] }, which = 'both', bed = null) {
  const more = pieces.filter(({ inside }) => !inside).map(({ name, mesh, over }) => ({ name, mesh, over }));
  const bodies = [{ name: 'base', mesh: base }, { name: 'lid', mesh: lid, over: !beside }, ...more].filter(({ name, mesh }) => mesh && (which === 'both' || which === name));
  if (bodies.length > 2) return onShelves(bodies, bed);
  const boxes = bodies.map(({ mesh }) => boxOf(mesh)).map(([x0, y0, z0, x1, y1, z1]) => [x1 - x0, y1 - y0, z1 - z0]);
  const high = Math.max(...boxes.map(([, , h]) => h));
  // along: do they follow each other from left to right (0), or away from you (1)
  const ways = [[0, false], [1, false], [0, true], [1, true]].map(([along, turn]) => {
    const flat = boxes.map(([w, d]) => (turn ? [d, w] : [w, d]));
    const size = [0, 1].map((k) => (k === along ? flat.reduce((sum, box) => sum + box[k] + BESIDE, -BESIDE) : Math.max(...flat.map((box) => box[k]))));
    return { along, turn, flat, size };
  });
  const good = bed && ways.find(({ size: [w, d] }) => w <= bed[0] && d <= bed[1] && high <= bed[2]);
  const { along, turn, flat, size } = good || ways[0];
  let next = 0;
  for (const [i, body] of bodies.entries()) {
    Object.assign(body, { turn, x: along ? 0 : next, y: along ? -next : 0 });
    next += flat[i][along] + BESIDE;
  }
  return { bodies, size: [...size, high], fits: bed && !!good };
}

// The same for more than two: the deepest first, in rows from left to right
function onShelves(bodies, bed) {
  const boxes = new Map(bodies.map((body) => [body, boxOf(body.mesh)]));
  const [wide, deep, high] = [0, 1, 2].map((k) => (body) => boxes.get(body)[k + 3] - boxes.get(body)[k]);
  const tries = [false, true].map((turn) => {
    const [w, d] = turn ? [deep, wide] : [wide, deep];
    const most = Math.max(bed?.[0] ?? 200, ...(bed ? [] : bodies.map(w)));
    const at = new Map();
    let [x, y, row, right] = [0, 0, 0, 0];
    for (const body of bodies.toSorted((a, b) => d(b) - d(a))) {
      if (x > 0 && x + w(body) > most) [x, y, row] = [0, y + row + BESIDE, 0];
      at.set(body, { turn, x, y: -y });
      right = Math.max(right, x + w(body));
      x += w(body) + BESIDE;
      row = Math.max(row, d(body));
    }
    return { at, size: [right, y + row, Math.max(...bodies.map(high))] };
  });
  const good = bed && tries.find(({ size }) => size.every((n, k) => n <= bed[k]));
  const { at, size } = good || tries[0];
  for (const body of bodies) Object.assign(body, at.get(body));
  return { bodies, size, fits: bed && !!good };
}

// A file for the printer or its slicer: format stl, or 3mf with each piece as an object of its own, in the middle of the bed or, if nobody knows how large that is, near its corner
export function printFile(fit, title, which = 'both', format = 'stl', bed = null) {
  const { bodies, size: [w, d], fits } = onBed(fit, which, bed);
  if (format === '3mf') return fits ? threeMf(bodies, title, (bed[0] - w) / 2, (bed[1] + d) / 2) : threeMf(bodies, title, CORNER, CORNER + d);
  return stl(bodies, `Hardwire case, ${which === 'both' ? bodies.map(({ name }) => name).join(' and ') : which}, in mm: ${title}`);
}

// Grams of plastic. Walls this thin are printed solid.
export const gramsOf = (fit, filament = 'PLA') => (onBed(fit).bodies.reduce((sum, { mesh }) => sum + volumeOf(mesh), 0) * DENSITY[filament]) / 1000;

// What a printed case needs besides the parts of its plan. The menu beside the case and the shopping list both have it from here. made: from fit() or given(). bench: see bench.js
// -> { size, grams, filament } and, if it is from fit(), { screws, wires, hung, sockets, covers, holed, outside }. wires: how many somebody has to solder. The rest are ids of parts: what hangs in the lid, what has a
// socket on its back that wires go into from below, what lies above a battery, what becomes a board with holes, and whose cable comes out
export function extrasOf(plan, made, bench) {
  const { size: [w, d, h], turn, places, exits, screws } = made;
  const filament = bench?.filament ?? 'PLA';
  const about = { size: turn % 180 ? [d, w, h] : [w, d, h], grams: Math.ceil(gramsOf(made, filament)), filament };
  if (!screws) return about;
  const { cells, whole } = cellsIn(plan, made);
  const lying = cells.map(([{ id }]) => id);
  const those = (test) => [...places].filter(([, place]) => test(place)).map(([id]) => id);

  // All wires of the finished device, without those that a part brings along, such as the cable of a servo or the plug of a battery. How many there are doesn't depend on where the pins are
  const circuit = new Circuit(whole);
  const netOf = ({ part, pin }) => circuit.net(`${part}:${pin}`);
  const pins = whole.parts.filter(isBuiltIn).flatMap((part) => pinsOf(part).map(({ pin }) => ({ part: part.id, pin, x: 0, y: 0, z: 0 })));
  const on = new Map([...places].flatMap(([id, { carrier }]) => (carrier && carrier.part.id !== id ? [[id, carrier.part.id]] : []))); // what is soldered to a board with holes
  const plugged = endsOf(plan).filter((ends) => ends.some(({ part, cable }) => cable || circuit.parts.get(part).type.own_wires)).map(([end]) => netOf(end));
  const own = Map.groupBy([...plugged, ...whole.wires.slice(plan.wires.length).map(({ from }) => circuit.net(from))], (net) => net); // the last ones are those of a battery that only has a bay
  const wires = [...Map.groupBy(soldered(whole, pins, on), ([end]) => netOf(end))].reduce((sum, [net, all]) => sum + Math.max(0, all.length - (own.get(net)?.length ?? 0)), 0);
  return {
    ...about,
    screws,
    wires,
    hung: those(({ part, carrier }) => part.front.length > 0 && part.kind !== 'board' && (!carrier || carrier.part.id === part.id)),
    sockets: those(({ part }) => part.below),
    covers: those(({ over }) => over && lying.includes(over.bay.cell ?? over.bay.id)),
    holed: plan.parts.filter((part) => isHoled(part) && places.has(part.id)).map(({ id }) => id),
    outside: [...exits.keys()],
  };
}
