// A case for a build, to print in two parts: a base and a lid. The board lies on the base with its USB socket in the near wall. Whatever has to
// be seen, heard or pressed sits behind the lid. Nothing in here draws or needs a page, so the 3D view, the STL file and the tests all get
// the same shape.
//
// x goes right, y towards you and z up, in mm, from the far left corner of the room inside. The case stands on z = 0.
import { exactness, wallFor } from './bench.js';
import { base as nameOnly, Circuit, hasPins, turned, TYPES } from './netlist.js';
import { Body, boxOf, circle, closed, rect, stl, volumeOf } from './solid.js';
import { threeMf } from './threemf.js';

const FLOOR = 2;
const LID = 2;
const BEVEL = 1.2; // of the outer edges, at 45 degrees. Nothing hangs over further than that, so nothing needs support
const ROUND = 3; // radius of the corners inside
const FENCE = 1.4; // thickness of what holds a part, if two lines of the nozzle aren't more
const APART = 2.4; // between two parts, if a fence with the usual air on both sides doesn't need more
const WIRES = 2; // between a part in the base and one in the lid
const RIM = 1.8; // how far the inner half of the base's wall reaches into the lid
const BESIDE = 8; // between base and lid on the bed of the printer. Each has room for a brim
const CORNER = 10; // from the corner of a bed whose size nobody knows
// Countersunk screws. The diameter of the hole for the screw itself, for its head, for its thread in plain plastic, and for an insert that is pressed in with a soldering
// iron. They are 0.2 mm wider than they should be, because a printer makes them smaller. And how deep that last hole has to be.
const SCREWS = { M3: [3.6, 6.4, 2.6, 4.2, 6], 'M2.5': [3, 5.4, 2.2, 4.2, 5], M2: [2.5, 4.6, 1.7, 3.4, 4] };
const LENGTHS = [6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 30, 35, 40, 45, 50, 55, 60];
const POCKET = 2.4; // how much further in the wall reaches at a USB socket. It holds the sleeve of the plug, so the cable doesn't pull at the solder
const WEB = 1; // what stays of it around the socket itself

// The sleeve of a plug: the widest and highest that the standard allows, with some air, and the radius of its corners
const SLEEVES = { c: [12.9, 7.2, 2.6], micro: [11.4, 9, 2.4], mini: [12.2, 9.6, 2.4], a: [16.8, 8.8, 1.6], 'a-up': [8.8, 16.8, 1.6], b: [13.2, 12.2, 1.2], jack: [11.4, 11.4, 5.7], audio: [10.4, 10.4, 5.2] };
const isUsb = ({ kind }) => ['c', 'micro', 'mini', 'a', 'a-up', 'b'].includes(kind);

const SIDES = { far: [0, -1], near: [0, 1], left: [-1, 0], right: [1, 0] };
const TO_NEAR = { near: 0, right: 90, far: 180, left: 270 }; // degrees clockwise that bring a side to the near wall
const RANK = { window: 0, lamp: 1, mic: 2, key: 3, air: 3, speaker: 4 }; // from the far end to the near one, if there is a choice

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
}

const hull = (areas) => [0, 1, 2, 3].map((k) => Math[k < 2 ? 'min' : 'max'](...areas.map((a) => a[k])));
const grown = ([x0, y0, x1, y1], by) => [x0 - by, y0 - by, x1 + by, y1 + by];
const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const between = (low, high) => (n) => Math.max(low, Math.min(high, n));

// Every order of n things. If there are too many, the given one and those where a single thing is moved.
function orders(n) {
  const given = Array.from({ length: n }, (_, i) => i);
  if (n > 6) return [given, ...given.flatMap((i) => given.filter((j) => j !== i).map((j) => given.toSpliced(i, 1).toSpliced(j, 0, i)))];
  return given.reduce((all, k) => all.flatMap((order) => Array.from({ length: k + 1 }, (_, i) => order.toSpliced(i, 0, k))), [[]]);
}

// Puts parts into rows behind each other, from the far wall on, so that they reach as little as possible towards you. The screws have the corners, so a row that is wider
// than the room between them keeps away from the wall. air: mm around a part, apart: mm between two of them, corner: mm that a screw needs, far and near: how far to keep away from these walls. near is
// null if the parts don't get there
function inRows(places, wide, air, apart, corner, far, near) {
  const sizes = places.map((p) => {
    const [x0, y0, x1, y1] = p.room();
    return { w: x1 - x0, d: y1 - y0, rank: RANK[p.part.front[0]?.kind] ?? 0 };
  });
  let best = null;
  for (const order of orders(places.length)) {
    const rows = [{ y: far - apart, end: 0 }]; // for the first k parts: where they end, and where their last row begins
    for (let k = 1; k <= order.length; k++) {
      let [w, d] = [-apart, 0];
      for (let j = k - 1; j >= 0; j--) {
        w += sizes[order[j]].w + apart;
        d = Math.max(d, sizes[order[j]].d);
        if (w > wide - 2 * air + 0.001) break;
        const broad = w > wide - 2 * corner;
        const y = Math.max(rows[j].y + apart, broad ? corner : air) + d;
        const end = k === order.length && near !== null ? Math.max(y + (broad ? corner : near), rows[j].broad ? rows[j].y + corner : 0) : y;
        if (!rows[k] || end < rows[k].end) rows[k] = { y, end, from: j, w, d };
        if (rows[k].from === j) rows[k].broad = broad;
      }
    }
    let loss = 0; // mm that a natural order is worth
    order.forEach((a, i) => order.slice(i + 1).forEach((b) => (loss += 0.7 * Math.max(0, sizes[a].rank - sizes[b].rank))));
    const { end } = rows.at(-1);
    if (!best || end + loss < best.end + best.loss) best = { end, loss, order, rows };
  }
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
        p.y += y - d + (d - sizes[k].d) / 2 + (slack * (i + 1)) / (list.length + 1) - y0;
        x += sizes[k].w + apart;
      }
    });
  };
  return { end: best.end, loss: best.loss, place };
}

// ---- The case ------------------------------------------------------------------------------

// Which parts of a plan go into a case. A breadboard is only for trying things out, and a power supply stays outside, as does what measures somewhere else. None, if the board is sold in a case of its own.
// In a case that an agent made lie the parts that it names.
export function partsInside({ parts, enclosure: { base, parts: named } = {} }) {
  if (base) return parts.filter(({ id }) => named[id]);
  return parts.some((part) => TYPES[part.type].cased) ? [] : parts.filter((part) => !['breadboard', 'power'].includes(TYPES[part.type].kind) && !TYPES[part.type].outside && hasPins(part));
}

// Those that stay outside of it, each at the end of a cable
export const partsOutside = ({ parts, enclosure }) => (enclosure?.base ? [] : parts.filter((part) => TYPES[part.type].outside));

// What the plan says about its case. cables: the parts at the end of one, and how many of its wires are in use
export function wishes(plan) {
  const circuit = new Circuit(plan);
  const cables = partsOutside(plan).map(({ id, type }) => ({ id, wires: Object.keys(TYPES[type].pins).filter((pin) => circuit.net(`${id}:${pin}`).length > 1).length }));
  return { ring: /\bkey ?(chain|ring|fob)/i.test(plan.title ?? ''), ...plan.enclosure, cables };
}

// parts: the shape of each, from Model in parts3d.js. bench: the user's printer, see bench.js. The rest is what wishes() found. lane: mm to keep free along the far wall, because no wall had room for the cables
export function fit(parts, wants = {}) {
  const { bench, screws: thread = 'M3', inserts = true, space, ring = false, cables = [], lane = 0 } = wants;
  const { lid: loose, room: usual, thin } = exactness(bench);
  const [wall, air, fence] = [wallFor(wants.wall ?? 2.4, bench), wants.room ?? usual, Math.max(FENCE, thin)];
  const apart = Math.max(APART, 2 * usual + fence);
  const [shaft, head, tapped, melted] = SCREWS[thread].map((wide) => wide / 2);
  const [grip, need] = [inserts ? melted : tapped, SCREWS[thread][4]];
  const post = Math.max(2 * grip + 3.4, 2 * head + 1.2); // the side of what a screw goes into
  const corner = post + air;
  const all = parts.map((part) => new Place(part));
  const board = all.find(({ part }) => part.kind === 'board');
  const shown = all.filter((p) => p !== board && p.part.front.length);
  const hidden = all.filter((p) => p !== board && !p.part.front.length);
  if (space) {
    const [w, d, h] = space;
    hidden.push(new Place({ kind: 'space', w, d, thick: Math.min(3, h), low: 0, round: 0, boxes: [[0, 0, 0, w, d, h]], holes: [], edge: [], front: [], spots: [] }));
  }

  // The board: its first socket goes to the near wall. How far its edge stays away from there: `gap`
  let [deep, gap, sockets, pocket] = [0, 0, [], 0];
  if (board) {
    board.turn = TO_NEAR[board.part.edge[0]?.side ?? 'near'];
    const pcb = board.area([0, 0, board.part.w, board.part.d]);
    sockets = board.part.edge.map((e) => ({ ...e, at: board.at(e.x, e.y), out: turned(SIDES[e.side], board.turn) }));
    const mouths = sockets.filter((s) => s.out[1] === 1).map((s) => s.at[1] - pcb[3]); // how far they stick out
    const plugs = sockets.filter((s) => s.out[1] === 1 && isUsb(s));
    // does something else reach out there, such as a display that is larger than the board?
    const crowded = plugs.some((s) => board.boxes().some(([x0, , x1, y1]) => y1 > pcb[3] + 0.4 && Math.abs(x0 + x1 - 2 * s.at[0]) < x1 - x0 + SLEEVES[s.kind][0] + 3.2));
    pocket = plugs.length && Math.max(...mouths) < 3 && !crowded ? POCKET : 0;
    gap = Math.max(pocket + 0.4, ...(pocket ? [] : mouths.map((m) => m - wall + 0.2)), board.room()[3] - pcb[3] + 0.4);
    deep = pcb[3] - board.room()[1] + gap;
  }

  // The room inside: the size that takes the least plastic
  const widths = [...shown, ...hidden].map((p) => p.room()[2] - p.room()[0] + 2 * air);
  const cable = Math.max(2.1, ...cables.map(({ wires }) => 0.75 * (0.3 + Math.sqrt(wires / 0.75)) + 0.2)); // radius of the opening for one
  const reach = cables.length * (cable + 1.8); // half of the wall that all of them take
  const far = Math.max(air, lane);
  const least = Math.ceil(2 * Math.max(...widths, 2 * post + 6, lane && 2 * (post + reach) + 1, board ? board.room()[2] - board.room()[0] + 2 * corner : 0)) / 2;
  const above = board?.part.front.length ? apart + deep : 0; // a board with a screen of its own needs room in the lid, too
  let best = null;
  for (let wide = least; wide <= least + 40; wide += 2) {
    const rows = [inRows(shown, wide, air, apart, corner, far, above ? null : pocket + air), inRows(hidden, wide, air, apart, corner, far, board ? null : air)];
    const long = Math.ceil(2 * Math.max(shown.length ? rows[0].end + above : 0, hidden.length ? rows[1].end + (board ? apart + deep : 0) : 0, board ? deep + far : 0, 2 * post + 6)) / 2;
    const cost = (wide + 2 * wall) * (long + 2 * wall) * (1 + 0.12 * Math.max(0, long / wide - 2.2)) + (rows[0].loss + rows[1].loss) * wide;
    if (!best || cost < best.cost) best = { cost, wide, long, rows };
  }
  const { wide: W, long: L, rows } = best;
  if (shown.length) rows[0].place(L - rows[0].end - above);
  if (hidden.length) rows[1].place(0);
  if (board) {
    const [x0, , x1] = board.room();
    board.x = (W - x0 - x1) / 2;
    board.y = L - gap - board.area([0, 0, board.part.w, board.part.d])[3];
    for (const s of sockets) s.at = board.at(s.x, s.y);
  }

  // Heights. What is in the base stands clear of the floor, and a wire still fits between it and what hangs above it.
  const inBase = board ? [board, ...hidden] : hidden;
  for (const p of inBase) p.z = FLOOR + (p.part.kind === 'space' ? 0 : Math.max(2.5, 0.6 - p.part.low));
  const main = sockets.find((s) => s.out[1] === 1);
  const clear = (s) => Math.max(s.h + 0.7, SLEEVES[s.kind]?.[1] ?? 0) / 2; // of the opening for a socket
  if (board) board.z = Math.max(board.z, ...sockets.map((s) => FLOOR + 0.3 + clear(s) - s.z));
  const face = (p) => Math.max(p.part.modelHeight ?? 0, p.part.front[0].z - (p.part.front[0].sink ?? 0)); // the height of a part up to the inside of the lid
  let inside = Math.max(FLOOR + 8, ...inBase.flatMap((p) => p.boxes().map((b) => b[5] + 1)), ...shown.map((p) => FLOOR + face(p) - p.part.low + 1), ...sockets.map((s) => board.z + s.z + clear(s) + 0.8));
  for (const p of shown) {
    for (const [x0, y0, x1, y1, from] of p.boxes()) {
      for (const q of inBase) for (const b of q.boxes()) if (meets(grown([x0, y0, x1, y1], 1), b)) inside = Math.max(inside, b[5] + WIRES + face(p) - from);
    }
  }
  if (main) inside = Math.max(inside, board.z + main.z + Math.max(need + 0.8 - LID, cables.length && cable + 0.8)); // the screws need that much, or a cable
  inside = Math.ceil(inside * 10) / 10; // height of the lid's inside
  const top = inside + LID;
  const joined = inside + 0.5; // what hangs from the lid reaches that far into it, and stays below its bevel
  const seam = main ? board.z + main.z : inside - 5; // through the middle of the socket: then neither half of its hole has a roof to print
  for (const p of shown) p.z = inside - face(p) - 0.1;
  const turn = above ? (360 - board.turn) % 360 : 0; // how the finished case lies in front of you, so that a screen of the board is upright

  // Is nothing of a part in the way here?
  const taken = [...inBase, ...shown].flatMap((p) => p.boxes());
  const free = (where, from, to) => !taken.some((b) => b[4] < to && b[5] > from && meets(where, b));
  // A piece of a wall, or of the room behind it: [x0, y0, x1, y1]. out: which way the wall looks. mid, half: its middle along the wall, and half its length. from, to: from
  // the inside of the wall, outwards
  const piece = ([dx, dy], mid, half, from, to) => {
    const [inner, way] = dx ? [dx > 0 ? W : 0, dx] : [dy > 0 ? L : 0, dy];
    const [a, b] = [inner + way * from, inner + way * to].sort((m, n) => m - n);
    return dx ? [a, mid - half, b, mid + half] : [mid - half, a, mid + half, b];
  };

  // Openings for cables, all in one wall, as near to its middle as they can be without a part or a socket behind them. They lie at the seam, so that a cable with a plug on it
  // can be laid in before the lid goes on.
  const exits = [];
  if (cables.length) {
    const found = ['left', 'far', 'right', 'near'].flatMap((side) => {
      const out = turned(SIDES[side], 360 - turn); // as you see it
      const [long, k] = out[0] ? [L, 1] : [W, 0];
      const busy = sockets.filter((s) => s.out[k ^ 1] === out[k ^ 1]).map((s) => [s.at[k], Math.max(s.w, SLEEVES[s.kind]?.[0] ?? 0) / 2 + 2 + reach]);
      const clear = (mid) => free(piece(out, mid, reach, -7, 0), 0, seam + cable + 0.6) && !busy.some(([at, by]) => Math.abs(at - mid) < by);
      for (let off = 0; off <= long / 2 - post - reach; off += 0.5) for (const mid of [long / 2 - off, long / 2 + off]) if (clear(mid)) return [{ out, mid }];
      return [];
    })[0];
    if (!found && lane) throw new Error('There is no wall with room for the cables.');
    if (!found) return fit(parts, { ...wants, lane: 8 });
    cables.forEach(({ id }, i) => exits.push({ id, out: found.out, at: piece(found.out, found.mid + (2 * i + 1) * (cable + 1.8) - reach, 0, 0, 0).slice(0, 2) }));
  }

  // ---- Shapes

  const outline = (by) => rect(by - wall, by - wall, W + wall - by, L + wall - by, ROUND + wall - by, 40);
  const inner = (by) => rect(by, by, W - by, L - by, ROUND - by, 40);
  const slope = (x, y) => {
    const [dx, dy] = [Math.min(x + wall, W + wall - x), Math.min(y + wall, L + wall - y)];
    const r = ROUND + wall;
    return between(0, BEVEL)(BEVEL - (dx < r && dy < r ? r - Math.hypot(r - dx, r - dy) : Math.min(dx, dy)));
  };
  const half = wall / 2 + 0.1; // where the rim of the base begins, from outside
  const base = new Body().add([outline(0)], slope, seam, [closed(outline(BEVEL))]).cut([inner(0)], FLOOR, top).add([outline(half), inner(0)], seam - 1, seam + RIM);
  const lid = new Body().add([outline(0)], seam, (x, y) => top - slope(x, y), [closed(outline(BEVEL))]).cut([inner(0)], 0, inside);

  const corners = [[0, 0, 2], [W, 0, 3], [W, L, 0], [0, L, 1]]; // and which corner of a post there is round
  const posts = corners.map(([x, y, k]) => {
    const [a, b] = [x ? x - post : 0, y ? y - post : 0];
    return rect(a, b, a + post, b + post, [0, 1, 2, 3].map((i) => (i === k ? post / 2 : 0)));
  });
  const screws = corners.map(([x, y]) => [x ? x - post / 2 : post / 2, y ? y - post / 2 : post / 2]);
  for (const area of posts) {
    base.add([area], FLOOR - 1, seam);
    lid.add([area], seam, joined);
  }
  lid.cut([outline(half - loose), inner(loose)], 0, seam + RIM + loose); // the rim of the base goes in here

  // What holds a part: posts below it, or pegs through its own holes, and fences around its corners
  const fences = (body, p, from, to) => {
    const [x0, y0, x1, y1] = grown(p.part.modelHeight ? p.room() : p.area([0, 0, p.part.w, p.part.d]), air);
    const [a, b] = [Math.min(5, (x1 - x0) / 3), Math.min(5, (y1 - y0) / 3)];
    for (const [x, sx] of [[x0, 1], [x1, -1]]) {
      for (const [y, sy] of [[y0, 1], [y1, -1]]) {
        for (const [dx, dy] of [[a, -fence], [-fence, b]]) {
          const ends = [[x - (dx > 0 ? sx * fence : 0), x + sx * dx], [y - (dy > 0 ? sy * fence : 0), y + sy * dy]].map((e) => e.sort((m, n) => m - n));
          const [[u0, u1], [v0, v1]] = [ends[0].map(between(0, W)), ends[1].map(between(0, L))];
          if (u1 - u0 > 0.5 && v1 - v0 > 0.5 && free([u0, v0, u1, v1], from, to)) body.add([rect(u0, v0, u1, v1)], from, to);
        }
      }
    }
  };
  // Posts with a peg through each mounting hole, as wide as there is room for. The pegs reach a bit further than the board, so they can be pressed flat with a warm
  // iron. Says where they are, on the part.
  const pegs = (body, p, from, to, ...tip) =>
    p.part.holes.filter(([x, y, r]) => {
      const [u, v] = p.at(x, y);
      const by = r > 0.9 && [0.9, 0.6, 0.35].find((by) => free([u - r - by, v - r - by, u + r + by, v + r + by], from + 0.1, to - 0.1)); // a thinner peg would break
      if (by) body.add([circle(u, v, r + by)], from, to).add([circle(u, v, r - 0.3)], ...tip);
      return by;
    });
  // The place nearest to each corner of a part where a round post of this radius touches nothing but the board itself. Not where a peg is already.
  const perches = (p, r, from, to, pegs = []) => {
    const { w, d, spots, holes, edge } = p.part;
    const bare = [];
    for (let x = r + 0.2; x <= w - r - 0.2; x += 0.5) {
      for (let y = r + 0.2; y <= d - r - 0.2; y += 0.5) {
        const [u, v] = p.at(x, y);
        const near = (list, by) => list.some(([a, b, c = 0]) => Math.hypot(a - x, b - y) < r + by + c);
        if (near(spots, 1.1) || near(holes, 1) || edge.some((e) => Math.abs(e.x - x) < (SIDES[e.side][0] ? 8 : e.w / 2 + 1) + r && Math.abs(e.y - y) < (SIDES[e.side][0] ? e.w / 2 + 1 : 8) + r)) continue;
        if (free([u - r - air, v - r - air, u + r + air, v + r + air], from, to)) bare.push([x, y]);
      }
    }
    const far = Math.hypot(w, d) * 0.45;
    const found = [[0, 0], [w, 0], [0, d], [w, d]].filter(([a, b]) => !pegs.some(([x, y]) => Math.hypot(x - a, y - b) < Math.min(9, far))).map(([a, b]) => bare.map(([x, y]) => [Math.hypot(x - a, y - b), x, y]).sort((m, n) => m[0] - n[0])[0]).filter((s) => s && s[0] < far);
    return [...new Map(found.map(([, x, y]) => [`${x} ${y}`, p.at(x, y)])).values()];
  };
  for (const p of inBase) {
    const { thick, kind } = p.part;
    if (kind === 'space') {
      fences(base, p, FLOOR - 1, Math.min(p.z + thick, seam)); // nothing may press on a battery
      continue;
    }
    const held = pegs(base, p, FLOOR - 1, p.z, FLOOR - 1, p.z + thick + 1.2);
    for (const [x, y] of perches(p, 1.4, FLOOR, p.z - 0.05, held)) base.add([circle(x, y, 1.4)], FLOOR - 1, p.z);
    if (held.length < 2) fences(base, p, FLOOR - 1, Math.min(p.z + thick + 1, seam));
    if (p === board && above) continue;
    // from above, posts of the lid keep it down
    for (const [x, y] of perches(p, 1.4, p.z + thick + 0.05, inside)) lid.add([circle(x, y, 1.4)], p.z + thick + 0.25, joined);
  }
  for (const p of shown) {
    const { thick, round, w, d } = p.part;
    if (pegs(lid, p, p.z + thick, joined, p.z - 1.2, joined).length > 1) continue;
    if (round && !p.part.modelHeight) {
      const from = Math.max(p.z + 0.3, inside - 5);
      lid.add([circle(...p.at(w / 2, round), round + air + fence), circle(...p.at(w / 2, round), round + air)], from, joined);
      if (d > 2 * round) lid.cut([rect(...p.area([w / 2 - round / 2, 1.5 * round, w / 2 + round / 2, d + air]))], from - 1, inside); // for the part of it that isn't round
    } else fences(lid, p, Math.max(p.z + (thick ? 0 : 1), inside - 5), joined);
  }

  // ---- Openings

  // For the sockets of the board and for cables. from, to: distances from the inside of the wall, outwards. An opening is open up to the seam, and its round corners are only at
  // the far side of it, so neither the base nor the lid has to be printed over nothing.
  const plain = { w: 2 * cable - 0.7, h: 2 * cable - 0.7, r: cable, z: seam - (board?.z ?? 0) };
  const openings = [...sockets, ...exits.map((e) => ({ ...e, ...plain }))].flatMap(({ at: [x, y], out, kind, z, w, h, r }) => {
    const upright = !!out[0]; // the wall goes from the far end to the near one
    const [mid, away] = upright ? [y, out[0] > 0 ? W - x : x] : [x, out[1] > 0 ? L - y : y]; // away: from the socket to the wall
    if (away > 12) return []; // no plug gets there
    const [height, own, sleeve] = [(board?.z ?? 0) + z, [w + 0.7, h + 0.7, Math.min(r + 0.35, (h + 0.7) / 2)], SLEEVES[kind]];
    const strip = (from, to, half) => rect(...piece(out, mid, half, from, to));
    const cut = ([w, h, r], from, to) => {
      const [x0, y0, x1, y1] = piece(out, mid, 0, from, to);
      const folds = [-1, 1].flatMap((side) => Array.from({ length: 7 }, (_, i) => side * (w / 2 - r + r * Math.sin((i * Math.PI) / 12)))).map((s) => (upright ? [[x0, mid + s], [x1, mid + s]] : [[mid + s, y0], [mid + s, y1]]));
      const round = (x, y) => ((s) => (s > 0 ? r - Math.sqrt(Math.max(0, r * r - s * s)) : 0))(Math.abs((upright ? y : x) - mid) - (w / 2 - r));
      if (height - h / 2 < seam) base.cut([strip(from, to, w / 2)], (x, y) => Math.min(seam, height - h / 2 + round(x, y)), seam + RIM + 1, folds);
      if (height + h / 2 > seam) lid.cut([strip(from, to, w / 2)], 0, (x, y) => Math.max(seam, height + h / 2 - round(x, y)), folds);
    };
    return [{ strip, cut, own, sleeve, away, deep: pocket && out[1] === 1 && isUsb({ kind }) }];
  });
  // The wall around them has no rim, and at a USB socket it is thicker
  for (const { strip, own, sleeve, deep } of openings) {
    const [from, side] = [deep ? -POCKET : 0, (sleeve ?? own)[0] / 2 + 1.6];
    if (deep) base.add([strip(from, 0, side)], FLOOR - 1, seam);
    base.cut([strip(from, wall, side + loose)], seam, seam + RIM + 1);
    lid.add([strip(from, wall, side)], seam, inside);
  }
  for (const { cut, own, sleeve, away, deep } of openings) {
    if (deep) {
      cut(away > POCKET + 0.6 ? sleeve : own, -POCKET - 0.5, WEB - POCKET);
      cut(sleeve, WEB - POCKET, wall + 1);
    } else cut(away > 0.6 && sleeve ? sleeve : own, -0.5, wall + 1);
  }

  // In the lid, for what is behind it
  for (const p of above ? [board, ...shown] : shown) {
    for (const f of p.part.front) {
      const [x, y] = p.at(f.x, f.y);
      const [w, d] = p.turn % 180 ? [f.d, f.w] : [f.w, f.d];
      if (f.sink) lid.cut([rect(...grown(p.area(f.body), 0.25), 0.4)], seam, inside + f.sink);
      if (f.kind === 'window') {
        // A frame that gets wider towards the outside, at 45 degrees, so that the picture can be seen from the side. It begins at the glass, even if that lies deeper.
        const glass = p.z + Math.max(f.z, p.part.modelHeight ?? 0) + 0.1;
        const pane = (by) => (f.r ? circle(x, y, f.r + 0.2 + by, 96) : rect(x - w / 2 - 0.2 - by, y - d / 2 - 0.2 - by, x + w / 2 + 0.2 + by, y + d / 2 + 0.2 + by, 0.4 + by, 32));
        const beside = f.r ? (u, v) => Math.hypot(u - x, v - y) - f.r - 0.2 : (u, v) => Math.hypot(Math.max(0, Math.abs(u - x) - w / 2 + 0.2), Math.max(0, Math.abs(v - y) - d / 2 + 0.2)) - 0.4;
        const [across, down] = f.r ? [f.r, f.r] : [w / 2, d / 2];
        const edge = Math.min(x - across, W - x - across, y - down, L - y - down) - 0.2 + wall - BEVEL - 0.8;
        const wider = Math.max(0.4, Math.min(top - glass - 0.8, edge, ...screws.map(([u, v]) => beside(u, v) - grip - 0.8))); // it stays away from the outer edge and the screws
        if (glass < inside - 0.2) lid.add([pane(wider + 1.2)], (u, v) => between(glass, inside)(glass + beside(u, v) - 1.2), joined, [closed(pane(1.2))]);
        lid.cut([pane(0)], seam, top + 1).cut([pane(wider)], (u, v) => between(top - wider, top)(top - wider + beside(u, v)), top + 1, [closed(pane(0))]);
      } else if (f.r) lid.cut([circle(x, y, f.r)], seam, top + 1);
      else if (f.kind === 'mic') {
        for (let i = 0; i < 7; i++) lid.cut([circle(x + (i && 2.3 * Math.cos((i * Math.PI) / 3)), y + (i && 2.3 * Math.sin((i * Math.PI) / 3)), 0.7, 20)], seam, top + 1);
      } else {
        // slots, as long as the round shape behind them is wide there
        const [wide, step] = [1.7, 3.4];
        const n = Math.floor((w / 2 - wide / 2) / step);
        const r = Math.min(w, d) / 2;
        for (let i = -n; i <= n; i++) {
          const s = Math.max(0, Math.abs(i * step) + wide / 2 - (w / 2 - r));
          const half = d / 2 - r + Math.sqrt(Math.max(0, r * r - s * s));
          if (half > wide) lid.cut([rect(x + i * step - wide / 2, y - half, x + i * step + wide / 2, y + half, wide / 2)], seam, top + 1);
        }
      }
    }
  }

  // Screws come from below, so none of them can be seen from the front
  const depth = Math.min(12, top - 0.8 - seam);
  const lengths = LENGTHS.filter((l) => l <= seam + depth - 0.3);
  const long = (inserts && lengths.find((l) => l >= seam + need - 2)) || lengths.at(-1); // in plain plastic a longer one holds better
  for (const [x, y] of screws) {
    base.cut([circle(x, y, shaft, 40)], -1, seam + 1);
    base.cut([circle(x, y, head, 40)], -1, (u, v) => between(0, head - shaft)(head - Math.hypot(u - x, v - y)), [closed(circle(x, y, shaft, 40))]);
    lid.cut([circle(x, y, grip)], 0, seam + depth);
  }
  if (ring) {
    const c = ROUND - (ROUND + wall + 3.2) / Math.SQRT2; // beyond the far left corner
    base.add([circle(c, c, 4.9)], 0, Math.min(5, seam)).cut([circle(c, c, 2.5)], -1, Math.min(5, seam) + 1);
  }

  return {
    base: base.mesh(), lid: lid.mesh(), places: new Map(all.map((p) => [p.part.id, p])), seam, inside,
    size: [W + 2 * wall, L + 2 * wall, top], room: [W, L],
    screws: { at: screws, thread, long, insert: inserts ? need - 1 : 0, shaft: shaft - 0.3, head: head - 0.2 },
    exits: new Map(exits.map((e) => [e.id, e])), wall, loose, air, turn,
  };
}

// A case that an agent made, with the same facts as from fit(), but without screws. files: what surfaceIn() found in base and lid. parts, high: as in wiring.schema.json
export function given(shapes, { parts, high }, { base, lid }) {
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
  const home = (mesh) => mesh && moved(mesh, (x, y, z) => [x - x0, y - y0, z - z0]);
  const places = shapes.map((shape) => {
    const [x, y, z, turn = 0] = parts[shape.id];
    return [shape.id, Object.assign(new Place(shape, turn), { x: x - x0, y: -y - y0, z: z - z0 })];
  });
  const room = [x1 - x0, y1 - y0];
  return { base: home(base), lid: home(lid), beside, places: new Map(places), seam: z1 - z0, inside: top - z0 - 1, size: [...room, top - z0], room, exits: new Map(), turn: 0 };
}

// The wires of the finished device: [[pin, pin], ...]. What a breadboard joined is soldered together, each net with as little wire as possible.
// pins: where every pin is, [{ part, pin, x, y, z, outside: is its part beside the case }, ...]
export function soldered(plan, pins) {
  const c = new Circuit(plan);
  const wires = [];
  for (const net of Map.groupBy(pins, ({ part, pin }) => c.net(`${part}:${pin}`)).values()) {
    const rest = [...Map.groupBy(net, ({ part, pin }) => `${part}:${nameOnly(pin)}`).values()]; // pins with the same name are joined in the part
    const joined = rest.splice(Math.max(0, rest.findIndex(([{ part }]) => c.kind(`${part}:`) === 'board')), 1)[0];
    const used = new Map(); // pin -> how many wires it has
    while (rest.length) {
      let best = null;
      rest.forEach((some, i) => {
        for (const b of some) {
          for (const a of joined) {
            const long = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) + 12 * (used.get(a) ?? 0) + (a.outside && b.outside ? 1e4 : 0); // each cable goes into the case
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
export function onBed({ base, lid, beside }, which = 'both', bed = null) {
  const bodies = [{ name: 'base', mesh: base }, { name: 'lid', mesh: lid, over: !beside }].filter(({ name, mesh }) => mesh && (which === 'both' || which === name));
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

// A file for the printer or its slicer: format stl, or 3mf with base and lid as two objects, in the middle of the bed or, if nobody knows how large that is, near its corner
export function printFile(fit, title, which = 'both', format = 'stl', bed = null) {
  const { bodies, size: [w, d], fits } = onBed(fit, which, bed);
  if (format === '3mf') return fits ? threeMf(bodies, title, (bed[0] - w) / 2, (bed[1] + d) / 2) : threeMf(bodies, title, CORNER, CORNER + d);
  return stl(bodies, `Hardwire case, ${which === 'both' ? 'base and lid' : which}, in mm: ${title}`);
}

// Grams of PLA. Walls this thin are printed solid.
export const gramsOf = ({ base, lid }) => ((volumeOf(base) + (lid ? volumeOf(lid) : 0)) * 1.24) / 1000;
