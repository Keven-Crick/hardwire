// The finished device in 3D: the printed case with its screws, where each part sits in it, and the wires that join them. The shape comes from enclosure.js.
// The case can be opened: then its lid, the parts and the base hang above each other, in the order in which they are put together.
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, Vector3 } from './vendor/three.js';
import { boxOf } from './solid.js';
import { gramsOf, onBed, printFile, soldered } from './enclosure.js';
import { turned } from './netlist.js';
import { spun, Surface } from './parts3d.js';

const SHARP = Math.cos((32 * Math.PI) / 180); // where two faces meet at more than that, there is an edge

const PRESSED = 0.5; // mm that a button gives way
export const PIECE = 'piece '; // how the id of a piece begins that is no part of the plan

export class Case {
  group = new Group();
  places = new Map(); // part id -> { part, x, y, up, turn, over }. up: height of its underside, over: does it hang in the lid
  open = 0; // from 0 to 1
  #own = [];
  #live = []; // what follows a virtual board
  #layers = []; // [thing, how far it moves up when the case opens]

  // models: a boxed Model for each part. fit: from fit() or given() in enclosure.js. cells: the batteries, as [[Model, place], ...]
  constructor(models, fit, cells = []) {
    this.fit = fit;
    const { places, size: [w, d, h], room, base, lid, beside, pieces = [], screws, seam, inside, turn } = fit;
    this.size = [w, d, h];
    this.turn = turn;
    this.middle = [room[0] / 2, room[1] / 2];
    // Heights of the layers when it is open. Each gets clear of the one below.
    const far = 9 + 0.1 * Math.max(w, d);
    const down = screws ? screws.start + screws.long + 3 : 0;
    const [board, front] = [down + Math.max(far, seam), down + seam + 2.4 * far];
    const above = beside ? 0 : front + far + (inside - seam);
    for (const [{ part }, place] of [...models.map((model) => [model, places.get(model.part.id)]), ...cells]) {
      const { carrier = place } = place; // the board with holes that it is soldered to
      const over = carrier.part.front.length > 0 && carrier.part.kind !== 'board';
      const [x, y] = this.#onDesk(place.x, place.y);
      this.places.set(part.id, { part, x, y, up: place.z, turn: (place.turn + turn) % 360, over, lift: over ? front : board, ...(carrier.part.id !== part.id && { on: carrier.part.id }) });
    }
    this.halves = [this.#half(base, '#737983', down)];
    if (lid) this.halves.push(this.#half(lid, '#b2b6bf', above));
    for (const piece of pieces) {
      const { press, inside: isInside, mesh } = piece;
      const [, , low, , , top] = boxOf(mesh);
      // The cap of a button hangs above the lid, where one sees it, and what is in the case at the height of the boards. What is on top goes up with the lid, and a foot stays below
      this.halves.push(this.#piece(piece, press ? Math.max(above, front) + far : isInside ? board : low + top > 2 * seam ? above : down));
    }
    if (screws) {
      const [metal, bolt] = [this.#keep(new Surface({ color: '#d3d5d8', roughness: 0.26, metalness: 1 })), this.#keep(boltOf(screws))];
      for (const [x, y] of screws.at) {
        const screw = new Mesh(bolt, metal);
        screw.castShadow = screw.receiveShadow = true;
        screw.position.set(x, (screws.sunk || 0) + screws.start, y);
        this.#layers.push([screw, 0]);
      }
    }
    const all = new Group();
    all.add(...this.#layers.map(([thing]) => thing));
    all.position.set(-this.middle[0], 0, -this.middle[1]);
    this.group.add(all);
    this.group.rotation.y = (-turn * Math.PI) / 180;
  }

  #keep(thing) {
    this.#own.push(thing);
    return thing;
  }

  // A place in the case as one on the desk
  #onDesk(x, y) {
    return turned([x - this.middle[0], y - this.middle[1]], this.turn);
  }

  #half(mesh, color, lift, inside = false) {
    const { surface, edges } = surfaceOf(mesh);
    const half = new Group();
    const body = new Mesh(this.#keep(surface), this.#keep(new Surface({ color, roughness: 0.62, kind: 'PRINTED' })));
    const lines = new LineSegments(this.#keep(edges), this.#keep(new LineBasicMaterial({ color: '#e6e7ee', transparent: true, opacity: 0.34, depthWrite: false })));
    lines.raycast = () => {};
    body.receiveShadow = true;
    half.add(body, lines);
    this.#layers.push([half, lift]);
    return { mesh, body, lines, color, inside };
  }

  // One more piece of a case that an agent made. While a virtual board runs, a cap goes down with its button, and the lamp behind a piece shines through it
  #piece({ name, mesh, color = '#8a8f99', inside, press, light }, lift) {
    const half = this.#half(mesh, color, lift, inside);
    const { body } = half;
    body.userData.part = press ?? PIECE + name;
    body.castShadow = true;
    half.lines.visible = false;
    if (press) this.#live.push((of) => changed(body.position, 'y', of(press)?.pressed ? -PRESSED : 0));
    if (light) {
      body.material.emissiveIntensity = 0;
      this.#live.push((of) => {
        const { level = 0, color: shade = '#ffffff' } = of(light) ?? {};
        const isNew = changed(body.userData, 'shade', shade);
        if (isNew) body.material.emissive.set(shade);
        return changed(body.material, 'emissiveIntensity', level) || isNew;
      });
    }
    return half;
  }

  // Shows what the virtual board does right now. of(id): its state of that part. True if anything looks different
  update(of) {
    return this.#live.reduce((isNew, show) => show(of) || isNew, false);
  }

  // Can one look through it?
  clear(yes) {
    for (const { body, lines, color, inside } of this.halves) {
      if (inside) continue; // one looks for it there
      const { material } = body;
      Object.assign(material, yes ? { kind: 'CLEAR', transparent: true, opacity: 0.1, depthWrite: false, side: DoubleSide, roughness: 0.2 } : { kind: 'PRINTED', transparent: false, opacity: 1, depthWrite: true, side: 0, roughness: 0.62 });
      material.color.set(yes ? '#dfe6f5' : color);
      material.needsUpdate = true;
      body.castShadow = !yes;
      body.renderOrder = yes ? 2 : 0;
      lines.visible = yes;
    }
  }

  // Opens or closes it. open: from 0 to 1
  spread(open) {
    this.open = open;
    for (const [thing, lift] of this.#layers) thing.position.y = lift * open;
  }

  // How high a part is
  heightOf({ up, lift }, open = this.open) {
    return up + lift * open;
  }

  // The opening for the cable of a part that stays outside: its middle on the inside of the wall, the way out, and its radius
  exit(id) {
    const { at, out, r } = this.fit.exits.get(id);
    const [[x, y], [dx, dy]] = [this.#onDesk(...at), turned(out, this.turn)];
    return { at: new Vector3(x, this.fit.seam + this.#layers[0][1] * this.open, y), out: new Vector3(dx, 0, dy), r };
  }

  // Everything of it that can be hit
  get bodies() {
    return this.halves.map((half) => half.body);
  }

  // The wires, as pairs of pins: [[{ part, pin }, { part, pin }], ...]. placed: part id -> its Model
  wires(plan, placed, on) {
    const at = new Vector3();
    return soldered(plan, [...placed].flatMap(([part, { pins, group, boxed }]) => pins.map(({ pin, x, y, up, pad, cable, row }) => ({ part, pin, pad, row: cable && row, outside: !boxed, ...group.localToWorld(at.set(x, up, y)) }))), on);
  }

  // How far a wire may go up or down from a height above a part before it meets the case
  slack({ up }, height, down) {
    const { inside, seam } = this.fit;
    const wide = this.open * (inside + seam);
    return Math.max(1.5, 1.2 * (down ? up + height - 3 : inside - up - height - 1) + wide);
  }

  file(...how) {
    return printFile(this.fit, ...how);
  }

  onBed(...how) {
    return onBed(this.fit, ...how);
  }

  get grams() {
    return gramsOf(this.fit);
  }

  dispose() {
    this.group.removeFromParent();
    for (const thing of this.#own) thing.dispose();
  }
}

function changed(thing, key, to) {
  const isNew = thing[key] !== to;
  thing[key] = to;
  return isNew;
}

// A screw that stands on its head, with a socket in it for a hex key. Its length begins at 0. shaft, head: radius
function boltOf({ thread, heads, long, shaft, head }) {
  const pitch = { M3: 0.5, 'M2.5': 0.45, M2: 0.4 }[thread];
  const [from, key] = [heads === 'cap' ? 0.2 : head - shaft + 0.2, 0.62 * shaft];
  const low = heads === 'cap' ? -Number(thread.slice(1)) : 0; // its lowest point
  const turns = Math.floor((long - from - 0.6) / pitch);
  const ridges = Array.from({ length: turns }, (_, i) => [[shaft, from + (i + 0.5) * pitch], [0.82 * shaft, from + (i + 1) * pitch]]).flat();
  return spun([[0, low + 1.2], [key, low + 1.2], [key, low], [head - 0.1, low], [head, low + 0.15], ...(low ? [[head, 0], [shaft, 0]] : []), [0.82 * shaft, from], ...ridges, [0.6 * shaft, long - 0.1], [0, long - 0.1]], 24);
}

// What a graphics card needs to draw a body from solid.js: soft light on what is round, and a line along every sharp edge
function surfaceOf(mesh) {
  const position = new Float32Array(mesh.length);
  const flat = new Float32Array(mesh.length); // for each corner the direction that its face looks in, longer for a larger face
  const places = new Map(); // where a corner can be -> the number of that place
  const spots = new Uint32Array(mesh.length / 3); // for each corner the number of its place
  const looks = new Int16Array(mesh.length / 9); // for each face roughly where it looks, as one number. 0 if it has no area
  for (let i = 0; i < mesh.length; i += 9) {
    const [a, b, c] = [i, i + 3, i + 6].map((k) => [mesh[k], mesh[k + 2], mesh[k + 1]]); // here y is up
    const [u, v] = [b, c].map((p) => p.map((n, k) => n - a[k]));
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const long = Math.hypot(...face);
    looks[i / 9] = face.reduce((all, n) => 17 * all + Math.round((8 * n) / long), 0);
    [a, b, c].forEach((p, k) => {
      position.set(p, i + 3 * k);
      flat.set(face, i + 3 * k);
      const name = p.join();
      if (!places.has(name)) places.set(name, places.size);
      spots[i / 3 + k] = places.get(name);
    });
  }
  const share = ([x, y, z], [u, v, w]) => (x * u + y * v + z * w) / (Math.hypot(x, y, z) * Math.hypot(u, v, w)); // cosine between two directions
  const wayOf = (i) => flat.subarray(3 * i, 3 * i + 3);
  const normal = new Float32Array(mesh.length);
  for (const corners of Map.groupBy(spots.keys(), (i) => spots[i]).values()) {
    // Faces that look nearly the same way count as one. So it takes no longer where thousands of them meet.
    const ways = [...Map.groupBy(corners, (i) => looks[Math.floor(i / 3)]).values()].map((some) => ({ some, sum: some.reduce((sum, i) => sum.map((n, k) => n + flat[3 * i + k]), [0, 0, 0]) }));
    for (const { some, sum } of ways) {
      const light = ways.reduce((all, other) => (share(sum, other.sum) > SHARP ? all.map((n, k) => n + other.sum[k]) : all), [0, 0, 0]);
      for (const i of some) normal.set(light, 3 * i);
    }
  }
  const lines = [];
  const halves = new Map(); // edge -> one of its faces
  spots.forEach((spot, i) => {
    const next = i % 3 === 2 ? i - 2 : i + 1;
    const other = halves.get(spots[next] * places.size + spot);
    if (other === undefined) halves.set(spot * places.size + spots[next], i);
    else if (share(wayOf(i), wayOf(other)) < SHARP) lines.push(...position.subarray(3 * i, 3 * i + 3), ...position.subarray(3 * next, 3 * next + 3));
  });
  const surface = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(position, 3)).setAttribute('normal', new Float32BufferAttribute(normal, 3));
  surface.normalizeNormals();
  return { surface, edges: new BufferGeometry().setAttribute('position', new Float32BufferAttribute(lines, 3)) };
}
