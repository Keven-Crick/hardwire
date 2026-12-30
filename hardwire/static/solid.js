// Solid bodies for a 3D printer. Nothing in here draws or needs a page.
//
// A body is made in steps. Each step adds or takes away everything over an area of the plan, from one height to another. In the end the
// plan is cut into triangles along every line of every step, so over one triangle there is only a column: full from here to there, empty,
// full again. The surface is where a full column meets an empty one. That is why it is always closed: each edge has exactly two faces.
// Where two bodies would only touch along a line, four faces would meet there, so a bit of plastic joins them.
//
// x goes right, y towards you and z up, in mm.

const SAME = 16; // heights at one point that differ by less than that many steps are one, because the place where two slopes cross is hardly ever on the grid
const GRID = 1024; // steps in a mm. Every corner lies on this grid, and a float32 holds such numbers exactly, so an STL file has no gaps
const JOINT = 0.45; // mm: how far the plastic reaches around a line where two bodies touch
const onGrid = (mm) => Math.round(mm * GRID);

// Twice the area of a triangle, above 0 if it turns from x to y. Exact, because all numbers are whole and below 2^20.
const area = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

// ---- Lines of a plan -----------------------------------------------------------------------

const sides = (r) => 4 * Math.ceil(Math.PI / Math.acos(1 - Math.min(1, 0.02 / r)) / 4); // of a circle that is nowhere off by more than 0.02 mm

export const circle = (x, y, r, n = sides(r)) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)]);

// A rectangle. r: radius of its corners, or of each: far left, far right, near right, near left
export function rect(x0, y0, x1, y1, r = 0, n = sides(Math.max(...[r].flat(), 0.1))) {
  const [a, b, c, d] = Array.isArray(r) ? r : [r, r, r, r];
  const corner = (x, y, dx, dy, r, from) => (r ? Array.from({ length: n / 4 + 1 }, (_, i) => ((t) => [x + dx * r + r * Math.cos(t), y + dy * r + r * Math.sin(t)])(((from + (90 * i) / (n / 4)) * Math.PI) / 180)) : [[x, y]]);
  return [...corner(x0, y0, 1, 1, a, 180), ...corner(x1, y0, -1, 1, b, 270), ...corner(x1, y1, -1, -1, c, 0), ...corner(x0, y1, 1, -1, d, 90)];
}

export const closed = (line) => [...line, line[0]];

// Cuts lines [ax, ay, bx, by, bits, fold] where they meet, until they only touch at their ends. A line that passes a point so closely that the grid can't tell them apart
// goes through it from then on. Two lines that lie on each other become one.
function untangle(lines) {
  for (let round = 0; round < 40; round++) {
    const cuts = lines.map(() => []);
    const [from, to] = [Math.min, Math.max].map((f) => lines.map(([ax, , bx]) => f(ax, bx)));
    const long = lines.map(([ax, ay, bx, by]) => Math.hypot(bx - ax, by - ay));
    // Does this line go through a point? twice: the area of the triangle that they make
    const on = (i, twice, x, y) => {
      if (Math.abs(twice) > 0.72 * long[i]) return false;
      const [ax, ay, bx, by] = lines[i];
      const along = (x - ax) * (bx - ax) + (y - ay) * (by - ay);
      return along > 0 && along < long[i] ** 2 && (x !== ax || y !== ay) && (x !== bx || y !== by);
    };
    let open = [];
    for (const i of [...lines.keys()].sort((i, j) => from[i] - from[j])) {
      const [ax, ay, bx, by] = lines[i];
      open = open.filter((j) => to[j] >= from[i] - 1);
      for (const j of open) {
        const [cx, cy, dx, dy] = lines[j];
        if (Math.max(ay, by) < Math.min(cy, dy) - 1 || Math.max(cy, dy) < Math.min(ay, by) - 1) continue;
        const [c, d] = [area(ax, ay, bx, by, cx, cy), area(ax, ay, bx, by, dx, dy)];
        const [a, b] = [area(cx, cy, dx, dy, ax, ay), area(cx, cy, dx, dy, bx, by)];
        let met = 0;
        if (on(i, c, cx, cy)) met = cuts[i].push([cx, cy]);
        if (on(i, d, dx, dy)) met = cuts[i].push([dx, dy]);
        if (on(j, a, ax, ay)) met = cuts[j].push([ax, ay]);
        if (on(j, b, bx, by)) met = cuts[j].push([bx, by]);
        if (met || c * d >= 0 || a * b >= 0) continue;
        const t = c / (c - d);
        const p = [Math.round(cx + t * (dx - cx)), Math.round(cy + t * (dy - cy))];
        cuts[i].push(p);
        cuts[j].push(p);
      }
      open.push(i);
    }
    const pieces = new Map();
    lines.forEach(([ax, ay, bx, by, bits, fold], i) => {
      const along = ([x, y]) => (x - ax) * (bx - ax) + (y - ay) * (by - ay);
      const points = [[ax, ay], ...cuts[i].sort((p, q) => along(p) - along(q)), [bx, by]];
      for (let k = 1; k < points.length; k++) {
        const [p, q] = [points[k - 1], points[k]].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
        if (p[0] === q[0] && p[1] === q[1]) continue;
        const key = `${p} ${q}`;
        const same = pieces.get(key);
        if (same) [same[4], same[5]] = [same[4] ^ bits, same[5] || fold];
        else pieces.set(key, [...p, ...q, bits, fold]);
      }
    });
    lines = [...pieces.values()].filter(([, , , , bits, fold]) => bits || fold); // twice the edge of the same area is no edge
    if (cuts.every((some) => !some.length)) return lines;
  }
  throw new Error('These lines can\u2019t be untangled.');
}

// ---- The plan as triangles -----------------------------------------------------------------

// Triangles that have every line as an edge: first a Delaunay triangulation of the ends, then edges are turned until each line is there.
class Plan {
  constructor(lines) {
    const ids = new Map();
    [this.x, this.y] = [[], []];
    const add = (x, y) => (this.x.push(x), this.y.push(y) - 1);
    const id = (x, y) => {
      const key = x * 2 ** 22 + y;
      if (!ids.has(key)) ids.set(key, add(x, y));
      return ids.get(key);
    };
    const ends = lines.map(([ax, ay, bx, by]) => [id(ax, ay), id(bx, by)]);
    const n = ids.size;
    const [x0, x1, y0, y1] = [this.x, this.y].flatMap((all) => [all.reduce((a, b) => Math.min(a, b)) - 9999, all.reduce((a, b) => Math.max(a, b)) + 9999]);
    const far = [add(x0, y0), add(x1, y0), add(x1, y1), add(x0, y1)]; // a frame around everything
    this.n = n + 4;
    this.apex = new Map(); // a * n + b -> c, for each side a, b of a triangle a, b, c
    this.near = []; // point -> another one that it has an edge to
    this.#put(far[0], far[1], far[2]);
    this.#put(far[0], far[2], far[3]);
    this.last = [far[0], far[1], far[2]];
    for (let p = 0; p < n; p++) this.#insert(p);
    this.bits = new Map(); // the same key, the smaller point first -> areas that end at this edge
    ends.forEach(([a, b], i) => {
      this.#force(a, b);
      this.bits.set(Math.min(a, b) * this.n + Math.max(a, b), lines[i][4]);
    });
  }

  area(a, b, c) {
    return area(this.x[a], this.y[a], this.x[b], this.y[b], this.x[c], this.y[c]);
  }

  at(a, b) {
    return this.apex.get(a * this.n + b);
  }

  #put(a, b, c) {
    const { apex, near, n } = this;
    apex.set(a * n + b, c).set(b * n + c, a).set(c * n + a, b);
    [near[a], near[b], near[c]] = [b, c, a];
  }

  #drop(a, b, c) {
    for (const key of [a * this.n + b, b * this.n + c, c * this.n + a]) this.apex.delete(key);
  }

  #insert(p) {
    let [a, b, c] = this.last;
    for (;;) {
      // walk to the triangle that p lies in
      const side = [[a, b], [b, c], [c, a]].find(([q, r]) => this.area(q, r, p) < 0);
      if (!side) break;
      [b, a] = side;
      c = this.at(a, b);
    }
    const edge = [[a, b, c], [b, c, a], [c, a, b]].find(([q, r]) => this.area(q, r, p) === 0);
    this.#drop(a, b, c);
    if (edge) {
      [a, b, c] = edge;
      const d = this.at(b, a);
      this.#drop(b, a, d);
      for (const [q, r] of [[b, c], [c, a], [a, d], [d, b]]) this.#put(q, r, p);
      for (const [q, r] of [[b, c], [c, a], [a, d], [d, b]]) this.#settle(p, q, r);
    } else {
      for (const [q, r] of [[a, b], [b, c], [c, a]]) this.#put(q, r, p);
      for (const [q, r] of [[a, b], [b, c], [c, a]]) this.#settle(p, q, r);
    }
    this.last = [p, this.near[p], this.at(p, this.near[p])];
  }

  // Turns the edge a, b if the point behind it is too close to p
  #settle(p, a, b) {
    const q = this.at(b, a);
    if (q === undefined || !this.#inCircle(a, b, p, q) || this.area(p, a, q) <= 0 || this.area(p, q, b) <= 0) return;
    this.#drop(a, b, p);
    this.#drop(b, a, q);
    this.#put(p, a, q);
    this.#put(p, q, b);
    this.#settle(p, a, q);
    this.#settle(p, q, b);
  }

  #inCircle(a, b, c, d) {
    const [ax, ay, bx, by, cx, cy] = [a, b, c].flatMap((p) => [this.x[p] - this.x[d], this.y[p] - this.y[d]]);
    return (ax * ax + ay * ay) * (bx * cy - cx * by) + (bx * bx + by * by) * (cx * ay - ax * cy) + (cx * cx + cy * cy) * (ax * by - bx * ay) > 0;
  }

  // Makes a, b an edge. No other point lies on it.
  #force(a, b) {
    if (this.at(a, b) !== undefined || this.at(b, a) !== undefined) return;
    let p = this.near[a];
    let q = this.at(a, p);
    while (this.area(a, b, p) >= 0 || this.area(a, b, q) <= 0) [p, q] = [q, this.at(a, q)]; // around a, until b is in front
    const crossed = [];
    for (;;) {
      crossed.push([p, q]);
      const next = this.at(q, p);
      if (next === b) break;
      if (this.area(a, b, next) > 0) q = next;
      else p = next;
    }
    while (crossed.length) {
      const [p, q] = crossed.shift();
      const [r, s] = [this.at(p, q), this.at(q, p)];
      if (this.area(p, s, r) <= 0 || this.area(s, q, r) <= 0) {
        crossed.push([p, q]); // it can't be turned yet
        continue;
      }
      this.#drop(p, q, r);
      this.#drop(q, p, s);
      this.#put(p, s, r);
      this.#put(s, q, r);
      const [left, right] = [this.area(a, b, r), this.area(a, b, s)];
      if (r !== a && r !== b && s !== a && s !== b && left * right < 0) crossed.push([r, s]);
    }
  }

  // [[a, b, c, areas that it is in], ...]
  triangles() {
    const { n, apex, bits } = this;
    const found = new Map();
    const start = [n - 4, this.near[n - 4]]; // at the frame, outside of everything
    const all = [];
    const visit = (a, b, inside) => {
      const c = apex.get(a * n + b);
      if (c === undefined || found.has(a * n + b)) return;
      for (const [p, q] of [[a, b], [b, c], [c, a]]) found.set(p * n + q, all.length);
      all.push([a, b, c, inside]);
    };
    visit(...start, 0n);
    for (let i = 0; i < all.length; i++) {
      const [a, b, c, inside] = all[i];
      for (const [p, q] of [[a, b], [b, c], [c, a]]) visit(q, p, inside ^ (bits.get(Math.min(p, q) * n + Math.max(p, q)) ?? 0n));
    }
    this.of = (a, b) => found.get(a * n + b);
    return all;
  }
}

// A slope as flat pieces: exact at the corners of its area and of its folds, and straight in between. So wherever another step cuts it, it stays as steep as it was,
// and two slopes cross along straight lines. -> { at: how high it is at a place, folds: lines where two pieces meet at an angle }
function flatten(lines, height) {
  const plan = new Plan(untangle(lines));
  const { x, y } = plan;
  const z = x.map((_, p) => height(x[p], y[p]));
  const pieces = plan.triangles();
  const beside = (p, q, u, v) => area(x[p], y[p], x[q], y[q], u, v);
  const over = ([a, b, c], u, v) => (z[a] * beside(b, c, u, v) + z[b] * beside(c, a, u, v) + z[c] * beside(a, b, u, v)) / plan.area(a, b, c);
  const folds = pieces.flatMap(([a, b, c, inside]) =>
    [[a, b], [b, c], [c, a]].flatMap(([p, q]) => {
      const next = inside && p < q && plan.at(q, p); // the third corner of the piece behind this edge
      return next && Math.abs(z[next] - over([a, b, c], x[next], y[next])) > 2 ? [[x[p], y[p], x[q], y[q], 0n, true]] : [];
    }),
  );
  const known = new Map();
  const at = (u, v) => {
    const key = u * 2 ** 22 + v;
    if (!known.has(key)) known.set(key, Math.round(over(pieces.find(([a, b, c]) => beside(a, b, u, v) >= 0 && beside(b, c, u, v) >= 0 && beside(c, a, u, v) >= 0), u, v)));
    return known.get(key);
  };
  return { at, folds };
}

// ---- Bodies --------------------------------------------------------------------------------

const sum = (heights) => heights.reduce((a, b) => a + b);

export class Body {
  #steps = [];
  #lines = [];

  // area: closed lines. What is inside an odd number of them belongs to it. from, to: a height, or a function of x and y for a slope.
  // folds: lines along which a slope changes
  add(area, from, to, folds) {
    return this.#step(false, area, from, to, folds);
  }

  cut(area, from, to, folds) {
    return this.#step(true, area, from, to, folds);
  }

  #step(cut, area, from, to, folds = []) {
    const drawn = (some, bits) => some.flatMap((line) => line.slice(1).map((p, i) => [...line[i].map(onGrid), ...p.map(onGrid), bits, !bits]));
    const edge = drawn(area.map(closed), 1n << BigInt(this.#steps.length));
    this.#lines.push(...edge);
    const height = (h) => {
      if (typeof h !== 'function') return ((z) => () => z)(onGrid(h));
      const { at, folds: found } = flatten([...edge, ...drawn(folds, 0n)], (x, y) => onGrid(h(x / GRID, y / GRID)));
      this.#lines.push(...found);
      return at;
    };
    this.#steps.push({ cut, from: height(from), to: height(to) });
    return this;
  }

  // The surface: x, y, z of one corner after the other, three for each triangle. Seen from outside they go around against the clock.
  mesh(round = 0) {
    if (round > 30) throw new Error('This body can\u2019t be made: its slopes and edges cross too often.');
    const plan = new Plan(untangle(this.#lines));
    const { x, y } = plan;
    const triangles = plan.triangles();
    const steps = new Map(); // areas -> their steps
    const stepsOf = (inside) => {
      if (!steps.has(inside)) steps.set(inside, this.#steps.filter((_, i) => (inside >> BigInt(i)) & 1n));
      return steps.get(inside);
    };
    const around = x.map(() => 0n); // point -> areas that reach it
    for (const [a, b, c, inside] of triangles) for (const p of [a, b, c]) around[p] |= inside;
    // point -> Map(a height there -> the lowest of those that are nearly the same, each compared with the next one)
    const known = around.map((inside, p) => {
      const same = new Map();
      let [low, last] = [0, -Infinity];
      for (const z of stepsOf(inside).flatMap(({ from, to }) => [from(x[p], y[p]), to(x[p], y[p])]).sort((m, n) => m - n)) {
        if (z - last >= SAME) low = z;
        same.set(z, low);
        last = z;
      }
      return same;
    });
    const height = (h, p) => known[p].get(h(x[p], y[p]));
    const crossings = []; // lines of the plan along which one slope goes through another
    // Below 0 if the first slope lies under the second one. Each is given by its heights at these points: the corners of a triangle or the ends of an edge.
    const order = (points, a, b) => {
      const apart = a.map((z, i) => z - b[i]);
      if (Math.min(...apart) < 0 && Math.max(...apart) > 0) {
        const ends = points.flatMap((p, i) => {
          const [q, share] = [points[(i + 1) % points.length], apart[i] / (apart[i] - apart[(i + 1) % points.length])];
          return !apart[i] ? [[x[p], y[p]]] : share > 0 && share < 1 ? [[x[p] + share * (x[q] - x[p]), y[p] + share * (y[q] - y[p])].map(Math.round)] : [];
        });
        const [one, two = one] = ends;
        crossings.push(...(one[0] === two[0] && one[1] === two[1] ? points.map((p) => [x[p], y[p], ...one]) : [[...one, ...two]]));
      }
      return sum(apart);
    };
    // The same with a line more wherever slopes cross
    const again = () => {
      for (const line of crossings) this.#lines.push([...line, 0n, true]);
      return this.mesh(round + 1);
    };
    const levels = []; // point -> heights at which something begins or ends there
    const columns = triangles.map(([a, b, c, inside]) => {
      if (!inside) return [];
      const under = (one, other) => order([a, b, c], one, other);
      let column = []; // [[from, to], ...], each as three heights, one for each corner
      for (const { cut, from, to } of stepsOf(inside)) {
        let [low, high] = [from, to].map((h) => [a, b, c].map((p) => height(h, p)));
        if (under(low, high) >= 0) continue;
        if (cut) {
          column = column.flatMap(([l, h]) => (under(high, l) <= 0 || under(low, h) >= 0 ? [[l, h]] : [...(under(l, low) < 0 ? [[l, low]] : []), ...(under(high, h) < 0 ? [[high, h]] : [])]));
          continue;
        }
        const others = column.filter(([l, h]) => {
          if (under(h, low) < 0 || under(l, high) > 0) return true;
          if (under(l, low) < 0) low = l;
          if (under(h, high) > 0) high = h;
          return false;
        });
        column = [...others, [low, high]];
      }
      for (const heights of column.flat()) [a, b, c].forEach((p, i) => (levels[p] ??= new Set()).add(heights[i]));
      return column;
    });
    if (crossings.length) return again();
    levels.forEach((some, p) => (levels[p] = [...some].sort((a, b) => a - b)));

    const out = [];
    const face = (p, q, r) => {
      for (const [i, z] of [p, r, q]) out.push(x[i] / GRID, y[i] / GRID, z / GRID); // y points towards you, so what turns from x to y goes with the clock
    };
    const walls = new Map(); // point and height -> how many walls meet along the upright line that starts there
    const touching = []; // the other lines where more than two faces meet: [[one end, the other one, their heights], ...]
    const wall = (a, b, low, high) => {
      const [left, right] = [a, b].map((p, i) => levels[p].filter((z) => z >= low[i] && z <= high[i]));
      for (const [p, zs] of [[a, left], [b, right]]) for (const z of zs.slice(0, -1)) walls.set(p * 2 ** 20 + z, (walls.get(p * 2 ** 20 + z) ?? 0) + 1);
      for (let i = 0, j = 0; i < left.length - 1 || j < right.length - 1; ) {
        if (j === right.length - 1 || (i < left.length - 1 && left[i + 1] - low[0] <= right[j + 1] - low[1])) face([a, left[i]], [b, right[j]], [a, left[++i]]);
        else face([a, left[i]], [b, right[j]], [b, right[++j]]);
      }
    };
    triangles.forEach(([a, b, c], i) => {
      for (const [low, high] of columns[i]) {
        face([a, high[0]], [b, high[1]], [c, high[2]]);
        face([a, low[0]], [c, low[2]], [b, low[1]]);
      }
      for (const [k, [p, q]] of [[a, b], [b, c], [c, a]].entries()) {
        const j = plan.of(q, p);
        if (j === undefined || j < i || (!columns[i].length && !columns[j].length)) continue;
        // both columns along the edge that they share
        const other = triangles[j];
        const mine = columns[i].map((ends) => ends.map((h) => [h[k], h[(k + 1) % 3]]));
        const theirs = columns[j].map((ends) => ends.map((h) => [h[other.indexOf(p)], h[other.indexOf(q)]]));
        const marks = [...mine, ...theirs].flat().sort((one, other) => order([p, q], one, other));
        for (let m = 0, below = 0; m < marks.length; ) {
          const [low, first] = [marks[m], m];
          while (m < marks.length && sum(marks[m]) === sum(low)) m++;
          const high = marks[m]; // the next height at which something begins or ends
          const full = (some) => some.some(([l, h]) => sum(l) <= sum(low) && sum(h) >= sum(high));
          const alone = high ? full(mine) - full(theirs) : 0; // which side alone is full up to there: 1 is mine, -1 theirs
          if (alone > 0) wall(p, q, low, high);
          if (alone < 0) wall(q, p, [low[1], low[0]], [high[1], high[0]]);
          if (m - first + Math.abs(below) + Math.abs(alone) > 2) touching.push([p, q, low]);
          below = alone;
        }
      }
    });
    if (crossings.length) return again();
    const thin = [...walls].filter(([, n]) => n > 2).map(([key]) => [Math.floor(key / 2 ** 20), key % 2 ** 20]);
    if (!thin.length && !touching.length) return out;
    for (const [p, z] of thin) this.add([circle(x[p] / GRID, y[p] / GRID, JOINT, 12)], z / GRID, levels[p][levels[p].indexOf(z) + 1] / GRID);
    for (const [p, q, [from, to]] of touching) {
      const [ax, ay, dx, dy, z, rise] = [x[p], y[p], x[q] - x[p], y[q] - y[p], from, to - from].map((n) => n / GRID);
      const long = Math.hypot(dx, dy);
      const [u, v] = [(JOINT * dx) / long, (JOINT * dy) / long];
      const height = (by) => (rise ? (x, y) => z + by + (rise * ((x - ax) * dx + (y - ay) * dy)) / long ** 2 : z + by);
      this.add([[[-u + v, -v - u], [dx + u + v, dy + v - u], [dx + u - v, dy + v + u], [-u - v, -v + u]].map(([x, y]) => [ax + x, ay + y])], height(-JOINT), height(JOINT));
    }
    return this.mesh(round + 1);
  }
}

// ---- Files ---------------------------------------------------------------------------------

// Where the corners of a body go in a file: there y points away from you, and its lowest point is at 0. over: is it turned upside down, turn: is it turned by 90 degrees, x, y: where its far left corner goes
export function placer({ mesh, over = false, turn = false, x = 0, y = 0 }) {
  const [x0, y0, z0, x1, , z1] = boxOf(mesh);
  return (i) => {
    const [right, down, up] = [over ? x1 - mesh[i] : mesh[i] - x0, mesh[i + 1] - y0, over ? z1 - mesh[i + 2] : mesh[i + 2] - z0];
    return turn ? [x + down, y + right - (x1 - x0), up] : [x + right, y - down, up];
  };
}

// A binary STL file. bodies: [{ mesh, and how it lies, as for placer() }, ...]
export function stl(bodies, title) {
  const count = bodies.reduce((n, { mesh }) => n + mesh.length / 9, 0);
  const file = new DataView(new ArrayBuffer(84 + 50 * count));
  [...title.replace(/[^\x20-\x7e]/g, '').slice(0, 79)].forEach((letter, i) => file.setUint8(i, letter.charCodeAt()));
  file.setUint32(80, count, true);
  let at = 84;
  for (const body of bodies) {
    const place = placer(body);
    for (let i = 0; i < body.mesh.length; i += 9) {
      const [a, b, c] = [place(i), place(i + 3), place(i + 6)];
      const [u, v] = [b, c].map((p) => p.map((n, k) => n - a[k]));
      const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const long = Math.hypot(...normal) || 1;
      for (const n of [...normal.map((n) => n / long), ...a, ...b, ...c]) {
        file.setFloat32(at, n, true);
        at += 4;
      }
      at += 2;
    }
  }
  return file.buffer;
}

// The surface in an STL file, binary or text, in the same form as from mesh()
export function surfaceIn(file, most = Infinity) {
  const view = new DataView(file);
  const count = file.byteLength >= 84 ? view.getUint32(80, true) : -1;
  const numbers = [];
  const broken = new Error('It is not a whole STL file.');
  const large = new Error(`It has more than ${most} triangles.`);
  if (file.byteLength === 84 + 50 * count) {
    if (count > most) throw large;
    for (let at = 96; at < file.byteLength; at += 50) {
      for (let i = 0; i < 36; i += 4) numbers.push(view.getFloat32(at + i, true));
    }
  } else {
    const text = new TextDecoder().decode(file);
    const point = String.raw`([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)\s+`.repeat(3);
    const facet = new RegExp(String.raw`facet\s+normal\s+${point}outer\s+loop\s+${(String.raw`vertex\s+` + point).repeat(3)}endloop\s+endfacet\s+`, 'iy');
    let at = 0;
    const take = (pattern) => {
      pattern.lastIndex = at;
      const match = pattern.exec(text);
      if (match) at = pattern.lastIndex;
      return match;
    };
    while (at < text.length) {
      if (!take(/\s*solid\b[^\r\n]*[\r\n]\s*/iy)) throw broken;
      for (let face; (face = take(facet)); ) {
        if (numbers.length >= 9 * most) throw large;
        for (let i = 4; i <= 12; i++) numbers.push(Number(face[i]));
      }
      if (!take(/endsolid\b[^\r\n]*\s*/iy)) throw broken;
    }
  }
  if (!numbers.length || !numbers.every(Number.isFinite)) throw broken;
  for (let i = 1; i < numbers.length; i += 3) numbers[i] *= -1; // in the file y points away from you
  return numbers;
}

// [x, y, z of the lowest corner, x, y, z of the highest one]
export function boxOf(mesh) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  mesh.forEach((n, i) => {
    const k = i % 3;
    if (n < box[k]) box[k] = n;
    if (n > box[k + 3]) box[k + 3] = n;
  });
  return box;
}

// How much plastic is in it, in cubic mm
export function volumeOf(mesh) {
  let six = 0;
  for (let i = 0; i < mesh.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = mesh.slice(i, i + 9);
    six -= ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return six / 6;
}
