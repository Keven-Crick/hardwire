// The 3D model of every part, drawn by code at true size: one unit is one millimetre. Positions are those of parts.json: x goes
// right and y towards you, from the far left corner of the part; `up` is the height above the desk or the breadboard.
// To give a new type a look of its own, add it to ART. Without one it gets a plain circuit board with its name on it.
import {
  AdditiveBlending, Box3, BoxGeometry, BufferGeometry, CanvasTexture, CircleGeometry, Color, CylinderGeometry, DoubleSide, ExtrudeGeometry, Float32BufferAttribute, Group, InstancedMesh, LatheGeometry, Matrix4,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, NearestFilter, Path, PlaneGeometry, RepeatWrapping, RoundedBoxGeometry, Shape, SphereGeometry, Sprite, SpriteMaterial, SRGBColorSpace, Vector2,
  mergeGeometries,
} from './vendor/three.js';
import { base, bodyOf, glassOf, holesAlong, isHoled, nameOf, pixelsOf, places, printed, printOn, screwHoles, sizeOf, socketsOf, turned, typeOf } from './netlist.js';

const THICK = 1.6; // of a circuit board, if the catalogue says nothing else
const CHAMFER = 0.14; // of its edges
const PIN = 0.64;

// ---- Surfaces ------------------------------------------------------------------------------

// Takes light as MeshStandardMaterial does, and adds two things that make a close-up look real. One is a finish: the grain of moulded plastic, the strokes on brushed
// metal, the threads of a 3D print. It is worked out from the place on the part in mm, so it needs no picture and is as fine on a wire as on a case. The other is a shadow
// that knows how large the lamp is: sharp where a thing touches, softer the higher it stands.
export class Surface extends MeshStandardMaterial {
  static dice = { value: 0 }; // from 0 to 1: another number gives the grain in soft shadows another pattern

  // finish: strokes per mm along x, y and z, and how deep they are in mm. relief: a picture of heights in the layout of `map`. steep: how much a step from black to white
  // between two of its pixels rises. kind: PRINTED for a 3D print, CLEAR for something to look through
  constructor(given) {
    const { finish = [1, 1, 1, 0], relief = null, steep = 1, kind = '', ...look } = given;
    super({ vertexColors: true, dithering: true, ...look });
    this.defaultAttributeValues = { color: [1, 1, 1] }; // of a shape without colours. A surface of its own for those would take one more shader, and each costs time when the view opens
    this.given = given;
    this.extra = { finish: { value: finish }, relief: { value: relief }, steep: { value: steep }, turn: Surface.dice };
    this.kind = kind;
  }

  get #kinds() {
    return [this.extra.relief.value && 'RELIEF', this.kind].filter(Boolean).map((name) => `#define ${name}\n`).join('');
  }

  onBeforeCompile(shader) {
    Object.assign(shader.uniforms, this.extra);
    const after = (code, chunk, more) => code.replace(`#include <${chunk}>`, (found) => `${found}\n${more}`);
    shader.vertexShader = after(after(shader.vertexShader, 'common', 'varying vec3 vPlace;\nvarying vec3 vFace;'), 'begin_vertex', PLACE);
    shader.fragmentShader = this.#kinds + after(after(after(shader.fragmentShader, 'common', FINISHES), 'shadowmap_pars_fragment', SOFT_SHADOW), 'normal_fragment_maps', FINISH);
  }

  customProgramCacheKey() {
    return `surface ${this.#kinds}`;
  }
}

const PLACE = `
  vPlace = position;
  vFace = normal;
  #ifdef USE_INSTANCING
    vPlace += instanceMatrix[3].xyz; // or all of them would have the same grain
  #endif`;

const FINISHES = `
  varying vec3 vPlace;
  varying vec3 vFace;
  uniform mat3 normalMatrix;
  uniform vec4 finish;
  uniform sampler2D relief;
  uniform float steep;
  float dice(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  // How steep a landscape of random heights is, with a new height at each whole number
  vec3 slopeAt(vec3 at) {
    vec3 i = floor(at), w = fract(at), u = w * w * (3.0 - 2.0 * w);
    float a = dice(i), b = dice(i + vec3(1, 0, 0)), c = dice(i + vec3(0, 1, 0)), d = dice(i + vec3(1, 1, 0));
    float e = dice(i + vec3(0, 0, 1)), f = dice(i + vec3(1, 0, 1)), g = dice(i + vec3(0, 1, 1)), h = dice(i + 1.0);
    return 6.0 * w * (1.0 - w) * vec3(
      mix(mix(b - a, d - c, u.y), mix(f - e, h - g, u.y), u.z),
      mix(mix(c - a, d - b, u.x), mix(g - e, h - f, u.x), u.z),
      mix(mix(e - a, f - b, u.x), mix(g - c, h - d, u.x), u.y));
  }`;

// What is finer than a pixel is left out, or it would sparkle
const FINISH = `
  vec3 across = fwidth(vPlace);
  vec3 slope = vec3(0.0);
  float strokes = 1.0 - smoothstep(0.3, 1.0, max(max(across.x * finish.x, across.y * finish.y), across.z * finish.z));
  if (finish.w * strokes > 0.0) slope += slopeAt(vPlace * finish.xyz) * finish.xyz * finish.w * strokes;
  #ifdef RELIEF
    vec2 texel = 1.0 / vec2(textureSize(relief, 0));
    slope.xz += steep * vec2(
      texture(relief, vMapUv + vec2(texel.x, 0.0)).r - texture(relief, vMapUv - vec2(texel.x, 0.0)).r,
      texture(relief, vMapUv - vec2(0.0, texel.y)).r - texture(relief, vMapUv + vec2(0.0, texel.y)).r);
  #endif
  #ifdef PRINTED
    float threads = 1.0 - smoothstep(0.25, 0.8, max(across.y / 0.2, (across.x + across.z) / 0.6));
    float wall = 1.0 - smoothstep(0.5, 0.9, abs(vFace.y));
    slope.y += (1.0 - 2.0 * fract(vPlace.y / 0.2)) * 0.7 * wall * threads;
    slope.xz += (1.0 - 2.0 * fract((vPlace.x + vPlace.z) / 0.6)) * 0.1 * (1.0 - wall) * threads;
    roughnessFactor += 0.1 * (1.0 - threads);
  #endif
  slope = normalMatrix * slope;
  normal = normalize(normal - slope + dot(slope, normal) * normal);
  #ifdef CLEAR
    diffuseColor.a = mix(diffuseColor.a, 0.8, pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 3.0));
  #endif`;

// spread, the radius of the light's shadow: how much wider the soft edge gets with depth. First it looks how far above a place its shadow comes from, then how much of the lamp
// can be seen past that. With so few samples there is grain in it, which is gone as soon as a still view has been exposed some times.
const SOFT_SHADOW = `
  #ifdef USE_SHADOWMAP
    uniform float turn;
    const vec2 SPOTS[8] = vec2[8](${Array.from({ length: 8 }, (_, i) => `vec2(${[Math.cos, Math.sin].map((f) => (Math.sqrt((i + 0.5) / 8) * f(i * 2.3999632)).toFixed(6))})`)}); // spread evenly over a disc
    float softShadow(sampler2D map, vec2 size, float strength, float bias, float spread, vec4 coord) {
      vec3 at = coord.xyz / coord.w;
      if (at.x < 0.0 || at.x > 1.0 || at.y < 0.0 || at.y > 1.0 || at.z > 1.0) return 1.0;
      // how depth changes along the map on this surface, so that it casts no shadow on itself
      vec3 dx = dFdx(at), dy = dFdy(at);
      float area = dx.x * dy.y - dx.y * dy.x;
      vec2 tilt = abs(area) < 1e-14 ? vec2(0.0) : clamp(vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / area, -2.0, 2.0);
      float start = 6.2831853 * fract(turn + 52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      mat2 spin = mat2(cos(start), sin(start), -sin(start), cos(start)); // another pattern for each pixel
      float texel = 1.0 / size.x;
      float reach = max(spread * 0.12, 2.0 * texel);
      float depth = 0.0, found = 0.0;
      for (int i = 0; i < 5; i++) {
        vec2 aside = spin * SPOTS[i] * 1.265 * reach;
        float there = textureLod(map, at.xy + aside, 0.0).r;
        if (there < at.z + dot(tilt, aside) + bias) {
          depth += there;
          found += 1.0;
        }
      }
      if (found == 0.0) return 1.0;
      float wide = clamp(spread * (at.z - depth / found), 1.4 * texel, reach);
      float lit = 0.0;
      for (int i = 0; i < 8; i++) {
        vec2 aside = spin * SPOTS[i] * wide;
        lit += step(at.z + dot(tilt, aside) + bias, textureLod(map, at.xy + aside, 0.0).r);
      }
      return mix(1.0, lit / 8.0, strength);
    }
    #define getShadow softShadow
  #endif`;

const GRAIN = [8, 8, 8, 0.008]; // of plastic from a mould
const BRUSHED = [0.35, 15, 15, 0.0018]; // of sheet metal
const LACQUER = [0.7, 0.7, 0.7, 0.016]; // the mask of a circuit board is never quite flat

const paints = new Map(); // one material for each look, shared by all parts
function paint(color, roughness = 0.5, metalness = 0, more = {}) {
  const key = `${color} ${roughness} ${metalness} ${JSON.stringify(more)}`;
  if (!paints.has(key)) paints.set(key, new Surface({ color, roughness, metalness, ...more }));
  return paints.get(key);
}
const gold = () => paint('#f0c26a', 0.24, 1);
const steel = () => paint('#d0d2d5', 0.3, 1, { finish: BRUSHED });
const tin = () => paint('#dcdee0', 0.32, 1);
const lid = () => paint('#cbcdd0', 0.33, 1, { finish: BRUSHED }); // of a radio
const plastic = (color = '#101113') => paint(color, 0.5, 0, { finish: GRAIN });
const hollow = () => paint('#040405', 0.95); // the dark inside of a socket

// ---- Pictures ------------------------------------------------------------------------------

const FONT = '"JetBrains Mono", ui-monospace, Menlo, monospace';
const SANS = 'Inter, "Helvetica Neue", Arial, sans-serif';

// What is on a circuit board besides print: its colour, how rough it is, whether it is metal, and how high it stands, all from 0 to 1
const PLATE = { color: '#ecbd62', rough: 0.3, metal: 1, high: 0.5 };
const SOLDER = { color: '#d8dadd', rough: 0.3, metal: 1, high: 0.6 };
const DRILLED = { color: '#070605', rough: 0.95, metal: 0, high: 0 };

function paper(wide, high) {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.round(wide), Math.round(high)];
  const ctx = canvas.getContext('2d');
  ctx.lineCap = ctx.lineJoin = 'round';
  return ctx;
}

function textureOf({ canvas }, colorSpace = SRGBColorSpace) {
  return Object.assign(new CanvasTexture(canvas), { colorSpace, anisotropy: 16 });
}

// Pens that draw in mm, on several layers at once. layers: [{ ctx, px: pixels in a mm, of: what this layer shows for a colour }, ...]
function pens(layers) {
  const mm = (color, f) => {
    for (const { ctx, px, of } of layers) {
      ctx.save();
      ctx.scale(px, px);
      ctx.beginPath();
      f(ctx, of(color));
      ctx.restore();
    }
  };
  const fill = (color, f) => mm(color, (ctx, style) => (f(ctx), (ctx.fillStyle = style), ctx.fill()));
  const stroke = (color, line, f) => mm(color, (ctx, style) => (f(ctx), (ctx.strokeStyle = style), (ctx.lineWidth = line), ctx.stroke()));
  const along = (points) => (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  return {
    box: (x, y, w, d, color, r = 0) => fill(color, (ctx) => ctx.roundRect(x, y, w, d, r)),
    frame: (x, y, w, d, color, line = 0.18, r = 0) => stroke(color, line, (ctx) => ctx.roundRect(x, y, w, d, r)),
    disc: (x, y, r, color) => fill(color, (ctx) => ctx.arc(x, y, r, 0, 7)),
    line: (points, color, line = 0.18) => stroke(color, line, along(points)),
    shape: (points, color) => fill(color, (ctx) => (along(points)(ctx), ctx.closePath())),
    patch: (it, color) => fill(color, (ctx) => patch(ctx, it)),
    // a small hollow: its near right edge catches the light
    dent(x, y, r) {
      fill('#08090a', (ctx) => ctx.arc(x, y, r, 0, 7));
      stroke('#4a4c50', r * 0.2, (ctx) => ctx.arc(x, y, r * 0.86, -0.3, 1.9));
    },
    text(string, x, y, size, { color = '#e9ebee', align = 'center', turn = 0, weight = 600, room, font = FONT } = {}) {
      for (const { ctx, px, of } of layers) {
        ctx.save();
        ctx.translate(x * px, y * px);
        ctx.rotate((turn * Math.PI) / 180);
        ctx.font = `${weight} ${size * px}px ${font}`;
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.fontVariantLigatures = 'none';
        ctx.fillStyle = of(color);
        ctx.fillText(string, 0, 0, room && room * px); // a longer one is set tighter
        ctx.restore();
      }
    },
  };
}

// A rectangle around its middle, turned clockwise
function patch(ctx, { x, y, w, d, turn = 0 }) {
  ctx.translate(x, y);
  ctx.rotate((turn * Math.PI) / 180);
  ctx.rect(-w / 2, -d / 2, w, d);
}

// The same, and that much more on each side, as [x0, y0, x1, y1]
function roomOf({ x, y, w, d, turn = 0 }, more) {
  const [c, s] = [Math.cos, Math.sin].map((f) => Math.abs(f((turn * Math.PI) / 180)) / 2);
  const [a, b] = [w * c + d * s + more, w * s + d * c + more];
  return [x - a, y - b, x + a, y + b];
}

const colorOf = (color) => color.color ?? color;

function picture(w, d, draw) {
  const px = Math.min(48, 2048 / Math.max(w, d));
  const ctx = paper(w * px, d * px);
  draw(pens([{ ctx, px, of: colorOf }]));
  return textureOf(ctx);
}

// Where a drawing leaves marks, as [[x0, y0, x1, y1], ...]
function marksOf(draw) {
  const found = [];
  const add = (x, y, w, d) => found.push([x, y, x + w, y + d]);
  const line = (points) => points.slice(1).forEach(([x, y], i) => add(Math.min(x, points[i][0]), Math.min(y, points[i][1]), Math.abs(x - points[i][0]), Math.abs(y - points[i][1])));
  draw({
    box: add,
    frame: (x, y, w, d) => line([[x, y], [x + w, y], [x + w, y + d], [x, y + d], [x, y]]),
    disc: (x, y, r) => add(x - r, y - r, 2 * r, 2 * r),
    line,
    shape: line,
    text(string, x, y, size, { align = 'center', turn = 0, room = Infinity } = {}) {
      const long = Math.min(room, string.length * size * 0.6);
      const from = { left: 0, center: -long / 2, right: -long }[align];
      if (turn % 180) add(x - size / 2, y + (turn < 0 ? -from - long : from), size, long);
      else add(x + (turn ? -from - long : from), y - size / 2, long, size);
    },
  });
  return found;
}

const mix = (a, b, share) => `#${new Color(a).lerp(new Color(b), share).getHexString()}`;

// A colour with that many times its light, in the same hue. Black has hardly any, so a bit is added, and what is nearly white gets darker instead.
function brighter(color, times) {
  const it = new Color(color);
  return `#${it.multiplyScalar(it.g > 0.5 ? 1 / times : times).addScalar(it.g > 0.5 ? 0 : 0.022 * (times - 1)).getHexString()}`;
}

// The same numbers from 0 to 1 every time, so a board looks the same whenever it is drawn
function diceFor(words) {
  let seed = [...words].reduce((all, letter) => Math.imul(all ^ letter.charCodeAt(), 16777619), 2166136261);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pictures and shapes that many parts share: made when the first one needs them
const shared = new Map();
function once(name, make) {
  if (!shared.has(name)) shared.set(name, make());
  return shared.get(name);
}

// A soft round light
const haloOf = () =>
  once('halo', () => {
    const ctx = paper(64, 64);
    const light = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (const [at, share] of [[0, 90], [0.12, 52], [0.3, 20], [0.6, 5], [1, 0]]) light.addColorStop(at, `rgb(255 255 255 / ${share}%)`);
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 64, 64);
    return textureOf(ctx);
  });

// The same surface for a shape that is drawn in many places at once. That takes another shader, and three.js looks for it again whenever a surface changes between the two.
const forMany = (surface) => once(`many ${surface.uuid}`, () => new Surface(surface.given));

// The cloth of glass in a circuit board, which shows through its mask: threads that go over and under each other
const clothOf = () =>
  once('cloth', () => {
    const ctx = paper(32, 32);
    for (const [x, y, up] of [[0, 0, 1], [16, 0, 0], [0, 16, 0], [16, 16, 1]]) {
      const round = up ? ctx.createLinearGradient(x, 0, x + 16, 0) : ctx.createLinearGradient(0, y, 0, y + 16);
      for (const [at, light] of [[0, 0], [0.5, 255], [1, 0]]) round.addColorStop(at, `rgb(${light} ${light} ${light})`);
      ctx.fillStyle = round;
      ctx.fillRect(x, y, 16, 16);
    }
    return ctx;
  });

// The cut edge of a circuit board: layers of glass and resin between two skins of mask
const edgeOf = () =>
  once('edge', () => {
    const ctx = paper(256, 64);
    const dice = diceFor('edge');
    ctx.fillStyle = '#8d7f56';
    ctx.fillRect(0, 0, 256, 64);
    for (let y = 0; y < 64; y += 3) {
      ctx.fillStyle = `rgb(${dice() < 0.5 ? '70 58 30' : '190 176 128'} / ${10 + 24 * dice()}%)`;
      ctx.fillRect(0, y, 256, 1 + 2 * dice());
    }
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgb(230 218 180 / ${6 + 14 * dice()}%)`;
      ctx.fillRect(256 * dice(), 64 * dice(), 3 + 9 * dice(), 1);
    }
    const map = Object.assign(textureOf(ctx), { wrapS: RepeatWrapping, wrapT: RepeatWrapping });
    map.repeat.set(1 / 7, 1 / THICK);
    return new Surface({ map, roughness: 0.88 });
  });

// A stain of shade under a thing that stands on something, from drawing(ctx) in mm. Its edge is as soft as the thing is high. room: [x0, y0, x1, y1] that it stays in
function stain(ctx, px, high, shade, drawing, [x0, y0, x1, y1]) {
  const far = 1e4; // the thing itself is drawn out of sight, and only its shadow falls into the picture
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 * px, y0 * px, (x1 - x0) * px, (y1 - y0) * px);
  ctx.clip();
  Object.assign(ctx, { shadowColor: shade, shadowBlur: 2 * high * px, shadowOffsetX: far, fillStyle: '#000' });
  ctx.translate(-far, 0);
  ctx.scale(px, px);
  ctx.beginPath();
  drawing(ctx);
  ctx.fill();
  ctx.restore();
}

// The shade between a thing and the desk. drawing(ctx) draws its outline, w and d are its size, high is how far above the desk it ends.
export function shadeOnDesk(w, d, high, drawing) {
  const far = 6 + 1.4 * high;
  const px = Math.min(6, 512 / Math.max(w + 2 * far, d + 2 * far));
  const ctx = paper((w + 2 * far) * px, (d + 2 * far) * px);
  for (const [soft, share] of [[0.7, 62], [1.6 + 0.16 * high, 42], [2.6 + 0.4 * high, 34]]) stain(ctx, px, soft, `rgb(0 0 0 / ${share}%)`, (pen) => (pen.translate(far, far), drawing(pen)), [0, 0, w + 2 * far, d + 2 * far]);
  const mesh = new Mesh(new PlaneGeometry(w + 2 * far, d + 2 * far).rotateX(-Math.PI / 2).translate(w / 2, 0.02, d / 2), new MeshBasicMaterial({ map: textureOf(ctx), transparent: true, depthWrite: false }));
  mesh.raycast = () => {};
  mesh.userData.light = true; // it takes up no room
  mesh.renderOrder = -0.5; // on the desk, under everything else
  return mesh;
}

// How bright a lamp looks at a given share of its power. Eyes see 10 % as much more than a tenth.
const seen = (share) => Math.min(1, share) ** 0.45;
// ---- Shapes --------------------------------------------------------------------------------

// Adds a rectangle with round corners to a shape or path. (x, y) is its lower left corner.
function roundRect(shape, x, y, w, h, r) {
  const { PI } = Math;
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y).absarc(x + w - r, y + r, r, -PI / 2, 0, false);
  shape.lineTo(x + w, y + h - r).absarc(x + w - r, y + h - r, r, 0, PI / 2, false);
  shape.lineTo(x + r, y + h).absarc(x + r, y + h - r, r, PI / 2, PI, false);
  shape.lineTo(x, y + r).absarc(x + r, y + r, r, PI, 1.5 * PI, false);
  return shape;
}

// What is turned on a lathe: [[radius, height], ...] from below. Each step has an edge of its own.
export const spun = (points, sides = 32) => mergeGeometries(points.slice(1).map((p, i) => new LatheGeometry([new Vector2(...points[i]), new Vector2(...p)], sides)));

// A block with flat sides: [[width, depth, height], ...] from below. cut: how much is taken off its upright edges
function hewn(levels, cut = 0) {
  const rings = levels.map(([w, d, y]) =>
    [[1, 1], [1, -1], [-1, -1], [-1, 1]].flatMap(([sx, sz]) => {
      const [x, z] = [(sx * w) / 2, (sz * d) / 2];
      const ends = [[x - sx * cut, y, z], [x, y, z - sz * cut]];
      return cut ? (sx === sz ? ends : ends.reverse()) : [[x, y, z]];
    }),
  );
  const [n, faces] = [rings[0].length, []];
  rings.slice(1).forEach((upper, k) => upper.forEach((b, i) => faces.push([rings[k][i], rings[k][(i + 1) % n], upper[(i + 1) % n]], [rings[k][i], upper[(i + 1) % n], b])));
  for (let i = 1; i < n - 1; i++) faces.push([rings.at(-1)[0], rings.at(-1)[i], rings.at(-1)[i + 1]], [rings[0][0], rings[0][i + 1], rings[0][i]]);
  const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(faces.flat(2), 3)).setAttribute('uv', new Float32BufferAttribute(new Float32Array(faces.length * 6), 2));
  geometry.computeVertexNormals();
  return geometry;
}

// A strip of sheet metal or solder as seen from its side, that wide. Its middle is at z = 0.
const folded = (points, wide) => new ExtrudeGeometry(new Shape(points.map(([x, y]) => new Vector2(x, y))), { depth: wide, bevelEnabled: false }).translate(0, 0, -wide / 2);

// A plate with round corners. bevel: of its upper and lower edge
const slab = (w, d, h, r, bevel = 0, bevelSegments = 2) =>
  soften(new ExtrudeGeometry(roundRect(new Shape(), bevel - w / 2, bevel - d / 2, w - 2 * bevel, d - 2 * bevel, Math.max(0.01, r - bevel)), { depth: h - 2 * bevel, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments, curveSegments: 8 }).rotateX(-Math.PI / 2).translate(0, bevel, 0));

// Soft light on what is round: corners at the same place share their light if their faces look nearly the same way
function soften(geometry) {
  const { position, normal } = geometry.attributes;
  const soft = new Float32Array(normal.array.length);
  const nameOfPlace = (i) => [position.getX(i), position.getY(i), position.getZ(i)].map((n) => Math.round(n * 2000)).join();
  for (const corners of Map.groupBy(Array(position.count).keys(), nameOfPlace).values()) {
    const looks = corners.map((i) => [normal.getX(i), normal.getY(i), normal.getZ(i)]);
    corners.forEach((corner, i) => {
      const sum = looks.filter((other) => other[0] * looks[i][0] + other[1] * looks[i][1] + other[2] * looks[i][2] > 0.8).reduce((all, other) => all.map((n, k) => n + other[k]), [0, 0, 0]);
      soft.set(sum, 3 * corner);
    });
  }
  geometry.setAttribute('normal', new Float32BufferAttribute(soft, 3)).normalizeNormals();
  return geometry;
}

// Less light where a thing stands on something, and on what looks down: a grey for each corner, which its colour is multiplied with
function shaded(geometry, share = 0.5) {
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const { position, normal } = geometry.attributes;
  const light = new Float32Array(3 * position.count);
  for (let i = 0; i < position.count; i++) light.fill((1 - share * (1 - (position.getY(i) - min.y) / (max.y - min.y || 1))) * (normal.getY(i) < -0.5 ? 0.5 : 1), 3 * i, 3 * i + 3);
  return geometry.setAttribute('color', new Float32BufferAttribute(light, 3));
}

// The same as once(), for a shape. A model that goes doesn't take it along.
const form = (name, make) =>
  once(name, () => {
    const geometry = shaded(make());
    geometry.userData.shared = true;
    return geometry;
  });

const PIN_SHAPE = (long) => form(`pin ${long}`, () => soften(hewn([[0.26, 0.26, 0], [PIN, PIN, 0.45], [PIN, PIN, long - 0.45], [0.26, 0.26, long]], 0.09)).translate(0, -long / 2, 0));
const STRIP_SHAPE = () => form('strip', () => hewn([[2.4, 2.4, 0], [2.54, 2.54, 0.12], [2.54, 2.54, 2.38], [2.4, 2.4, 2.5]], 0.42).translate(0, -1.25, 0)); // of a pin header, each touching the next
// How far down the ends of what is soldered through a board reach from its front: those of pins, and those of larger things, such as a power jack or a USB-A socket. In Arduino's model of the Uno R4 WiFi that is
// 3.2 and 3.4, in KiCad's models up to 3.8
const [PINS, TABS] = [3.2, 4];
const around = (spots) => spots.map(({ x, y }) => [x - 0.3, y - 0.3, x + 0.3, y + 0.3]); // the pins alone, because the solder around them is flat
const JOINT_SHAPE = () => form('joint', () => new LatheGeometry([[0.98, 0], [0.74, 0.1], [0.55, 0.3], [0.45, 0.58], [0.4, 0.9], [0.3, 1.02], [0, 1.04]].map((p) => new Vector2(...p)), 20)); // solder that has crept up a pin

// The plug at the end of a jumper wire, standing on its mouth: [[shape, surface], ...]. Through the window in one of its sides shows the metal that holds the pin.
export const PLUG = 14; // mm: how long it is
export const jumperPlug = () => [
  [
    form('plug', () => {
      const front = new Shape([[-1.25, 0], [1.25, 0], [1.25, PLUG], [-1.25, PLUG]].map((p) => new Vector2(...p)));
      front.holes.push(new Path([[-0.72, 5], [-0.72, 8.8], [0.72, 8.8], [0.72, 5]].map((p) => new Vector2(...p))));
      const window = new ExtrudeGeometry(front, { depth: 0.5, bevelSize: 0.1, bevelThickness: 0.12, bevelOffset: -0.1, bevelSegments: 1 }).translate(0, 0, 0.63);
      const catches = folded([[0, 0], [0.42, 0.1], [0.36, 1.1], [0, 1.2]], 0.8).rotateY(-Math.PI / 2).translate(0, 5, 0.72);
      return mergeGeometries([hewn([[2.3, 1.7, 0], [2.5, 1.9, 0.1], [2.5, 1.9, PLUG - 0.1], [2.3, 1.7, PLUG]], 0.12).translate(0, 0, -0.3), window, catches]);
    }),
    forMany(plastic()),
  ],
  [form('crimp', () => mergeGeometries([new BoxGeometry(1.2, 3.4, 0.1).translate(0, 6.9, 0.68), new RoundedBoxGeometry(0.8, 1.7, 0.3, 1, 0.12).translate(0, 7.7, 0.78)].map((g) => (g.index ? g.toNonIndexed() : g)))), forMany(gold())],
  [form('throat', () => new BoxGeometry(1.72, 0.02, 1.62).translate(0, PLUG + 0.005, 0)), forMany(hollow())],
];

// A crocodile clip that holds the edge of a board: [[shape, surface, has it the colour of its wire], ...]. It looks along y, from the ring that its jaws are in, and z is up. Between the jaws lies a board of THICK mm
export const CLIP = 38; // mm: how long it is from there
export const crocodileClip = () => [
  [
    form('jaws', () => {
      const jaw = [[-1.6, 0], [-1.6, 0.7], [6, 2.1], [12, 3.3], [12, 2.4], [7.6, 1.5], [6.4, 0.06]];
      const teeth = [-1.1, 0, 1.1, 2.2].map((y) => [[y - 0.4, 0.02], [y + 0.4, 0.02], [y, -0.5]]);
      const half = mergeGeometries([folded(jaw, 3.6), ...teeth.flatMap((tooth) => [-1.3, 1.3].map((x) => folded(tooth, 0.5).translate(0, 0, x)))].map((g) => (g.index ? g.toNonIndexed() : g)));
      const upper = half.applyMatrix4(new Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1)); // from (along, up, across) to (across, along, up)
      return mergeGeometries([upper, upper.clone().rotateY(Math.PI).translate(0, 0, -THICK)]);
    }),
    forMany(tin()),
  ],
  [form('boot', () => soften(new LatheGeometry([[0, 8.6], [2.9, 8.6], [3.5, 9.4], [3.9, 13], [3.9, 21], [3.4, 27], [2.1, 32], [1.3, 34], [1.2, CLIP - 0.2], [0, CLIP]].map((p) => new Vector2(...p)), 32)).scale(0.95, 1, 1.05).translate(0, 0, -THICK / 2)), forMany(paint('#ffffff', 0.45, 0, { finish: GRAIN })), true],
];

// The end of a wire that is soldered on: strands under a drop of solder
export const bareWire = () => [[form('bare', () => new LatheGeometry([[0.62, -0.1], [0.52, 0.12], [0.36, 0.4], [0.27, 0.75], [0.25, 1.6]].map((p) => new Vector2(...p)), 14)), forMany(tin())]];

// Room that a case has to leave for these, whatever they are drawn as
const STRIP_ROOM = () => new CylinderGeometry(1.42, 1.42, 2.5, 8).rotateY(Math.PI / 8);
const DROP_ROOM = (high) => new SphereGeometry(0.85, 12, 8, 0, 7, 0, Math.PI / 2).scale(1, high, 1);

// Splits a row of pins where there is a gap
function runs(row) {
  const out = [];
  for (const s of row) {
    const last = out.at(-1)?.at(-1);
    if (last && Math.hypot(s.x - last.x, s.y - last.y) < 2.7) out.at(-1).push(s);
    else out.push([s]);
  }
  return out;
}

// How far a point is from a line between two others
function toLine([x, y], [ax, ay], [bx, by]) {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

// What never changes once the page is open: surfaces, pictures and shapes that parts share
export function disposeShared() {
  for (const thing of [...paints.values(), ...shared.values()]) {
    thing.map?.dispose();
    thing.dispose?.();
  }
  paints.clear();
  shared.clear();
}

// ---- The model of one part -----------------------------------------------------------------

export class Model {
  group = new Group();
  pins = []; // { pin, x, y, up, way }: where a wire is plugged in, and which way it leaves
  pads = false; // wires are soldered on
  edge = []; // { kind, x, y, side, up, w, h, r }: sockets that a plug goes into from the side. (x, y) is the middle of the mouth
  front = []; // { kind, x, y, w, d or r, up, sink?, body?, glass? }: what has to be seen, heard or pressed from above, or has to see. sink: how far it goes into the lid. body: what of it does, if it is more than the opening. glass: how high
  // its glass can be above the board, the likeliest first, if its maker isn't sure. Then `up` is above all of them
  aerials = []; // [x0, y0, x1, y1, high]: where the board sends and receives. Its case keeps batteries and magnets away from there. high: the copper of the board is below it, so what lies below that does no harm
  feet = []; // [x, y, h, r]: what it can stand on in a case, such as the head of a screw or a socket on its back. h: how far that reaches down from its underside, r: radius of the post below it, if that isn't the usual one
  #ends = []; // what sticks out below its circuit board, see through()
  loud = null; // [x0, y0, from, x1, y1, to]: the plug of a loudspeaker and its wires, if one is in the case
  plugs = []; // { row, box }: the same for the plug in a socket of this row, if the plan uses it
  round = 0; // radius, if it is round
  rim = null; // [x, y] of points around its display, if that is neither round nor a rectangle
  outline = null; // the same for its circuit board, if corners of that are cut off
  covered = false; // a display of its own lies over its pins, so in a case the wires come out below it
  proud = []; // [x0, y0, from, x1, y1, to] of what sticks out of a case, such as the cap of a knob. Wires and names on the desk keep clear of it too
  #pieces = []; // what is in `bulk`, or an object to measure
  #solids = [];
  #joints = []; // see join()
  #own = []; // what only this model uses, to be freed with it
  #live = [];
  #feet = []; // what stands on the circuit board: { x, y, w, d, turn, high }. It shades the board around it
  #lands = []; // where something is soldered to it: { x, y, w, d, turn }
  #prints = []; // pictures that lie on it: { x, y, w, d, turn }
  #marks = []; // printed next to things: { word, x, y, w, d }, on the side that is free
  #grains = [];
  #board = null; // what pcb() was told

  // plugged: it stands in a breadboard, so its pins point down. boxed: it is built into a case, with the wires soldered on, so there are no loose pin headers
  constructor(part, plugged, boxed = false) {
    this.part = part;
    this.type = typeOf(part);
    this.plugged = plugged;
    this.boxed = boxed;
    this.joins = boxed && isHoled(part); // the board with holes that a breadboard becomes: the parts on it are soldered to it
    [this.w, this.d, this.sheet] = this.joins ? part.mm : sizeOf(part);
    this.holes = screwHoles(part);
    const all = places(part).filter((s) => s.x !== undefined);
    this.spots = all.filter((s) => !s.pad && !s.qwiic);
    this.contacts = all.filter((s) => s.pad); // of its socket for a battery
    this.qwiic = all.filter((s) => s.qwiic); // of its socket for a Qwiic cable
    const thick = [this.sheet ?? this.type.thick ?? THICK].flat();
    this.thick = Math.max(...thick); // of its circuit board
    this.unsure = this.thick - Math.min(...thick); // how much thinner it can be
    this.lift(plugged ? 2.5 : 1.8);
    (this.joins ? holed : (ART[part.type] ?? ART.module))(this);
    this.bulk = this.#pieces.map((piece) => (Array.isArray(piece) ? piece : this.#measured(piece))); // [x0, y0, from, x1, y1, to] of everything solid
    if (boxed) this.shape = this.#facts();
    this.#solder();
    if (this.#board) this.#paintBoard(this.#board);
    this.#join();
    if (!plugged && !boxed) this.#shade();
    this.group.traverse((o) => (o.userData.part = part.id));
  }

  // Shows what the virtual board does right now: its state of this part, and of the pins of the board. True if that looks different.
  update(mine, pins) {
    let changed = false;
    for (const show of this.#live) changed = show(mine, pins) || changed;
    return changed;
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (o.isMesh && !o.geometry.userData.shared) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    for (const thing of this.#own) thing.dispose();
  }

  // What the wires and parts of the plan make of it in a case. pins: where wires are soldered on, if it is a board with holes. drops: [x, y, up, way], where a leg is, way: 1 or -1, where that looks.
  // stems: [x, y, how far up, is it a pin header], what of a leg is between the board and its part. rows: the sockets that hold the plug of a cable
  join({ pins, drops = [], stems = [], rows = [] }) {
    if (pins) this.pins = pins;
    for (const mesh of this.#joints) {
      mesh.removeFromParent();
      (mesh.isInstancedMesh ? mesh : mesh.geometry).dispose();
    }
    this.#joints = [];
    if (drops.length) {
      const mesh = new InstancedMesh(...bareWire()[0], drops.length);
      drops.forEach(([x, y, up, way], i) => mesh.setMatrixAt(i, new Matrix4().makeScale(1, way, way).setPosition(x, up, y)));
      this.#joints.push(mesh);
    }
    for (const isHeader of [true, false]) {
      const some = stems.filter((stem) => stem[3] === isHeader);
      const shapes = isHeader ? [[STRIP_SHAPE(), plastic(), 2.5]] : [[form('stem', () => new CylinderGeometry(0.28, 0.28, 1, 10)), tin(), 1]];
      for (const [shape, material, high] of some.length ? shapes : []) {
        const mesh = new InstancedMesh(shape, forMany(material), some.length);
        some.forEach(([x, y, long], i) => mesh.setMatrixAt(i, new Matrix4().makeScale(1, long / high, 1).setPosition(x, this.top + long / 2, y)));
        this.#joints.push(mesh);
      }
    }
    for (const row of rows) {
      const [first, ...more] = this.pins.filter((p) => p.row === row);
      const [u, v] = first.way;
      const [x, y] = ['x', 'y'].map((k) => [first, ...more].reduce((sum, p) => sum + p[k], 0) / (1 + more.length));
      const room = this.plugs.find((plug) => plug.row === row)?.box;
      if (!u && !v && !room) continue;
      const shape = u || v ? new RoundedBoxGeometry(1.5 * (1 + more.length) - 0.6, 2.5, 3.4, 2, 0.25).rotateY(Math.atan2(u, v)).translate(x + 0.7 * u, first.up, y + 0.7 * v) : new RoundedBoxGeometry(room[3] - room[0] - 0.4, room[5] - room[2] - 0.2, room[4] - room[1] - 0.4, 2, 0.25).translate((room[0] + room[3]) / 2, (room[2] + room[5]) / 2, (room[1] + room[4]) / 2);
      this.#joints.push(new Mesh(shape, plastic('#f4f1e6')));
    }
    for (const mesh of this.#joints) {
      mesh.userData.part = this.part.id;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  // How high the underside of its circuit board lies
  lift(floor) {
    [this.floor, this.top] = [floor, floor + this.thick];
  }

  own(thing) {
    this.#own.push(thing);
    return thing;
  }

  // What enclosure.js needs to know to build a case around it. Heights count from the underside of the circuit board, or of the body if there is none.
  #facts() {
    const { w, d, part, type, round } = this;
    const under = this.board ? this.floor : type.cased ? 0 : this.top;
    const lying = (box) => box.map((n, i) => (i % 3 === 2 ? n - under : n));
    const [x0, y0, , x1, y1] = this.board ? this.#measured(this.board).map((n) => Math.round(100 * n) / 100) : [0, 0, 0, w, d];
    const boxes = [...this.bulk.map(lying), ...this.#ends];
    if (part.model_mm) {
      const [width, depth, height] = part.model_mm.size;
      boxes.push([(w - width) / 2, (d - depth) / 2, 0, (w + width) / 2, (d + depth) / 2, height]);
    }
    if (type.own && part.mm?.[2]) boxes.push([0, 0, 0, w, d, part.mm[2]]); // nobody knows its shape, so all of that stays free
    return {
      id: part.id, kind: type.kind, below: this.pins.some(({ below }) => below), guessed: !!type.own && !part.model_mm && !part.mm?.[2], w, d, under, round, rim: this.rim, sheet: [x0, y0, x1, y1], outline: this.outline, boxes, modelHeight: part.model_mm?.size[2], holes: this.board ? this.holes.map(([x, y, wide]) => [x, y, wide / 2]) : [], thick: this.board ? this.thick : 0, low: Math.min(0, ...boxes.map((b) => b[2])),
      edge: this.edge.map(({ up, ...more }) => ({ ...more, z: up - under })), front: this.front.map(({ up, ...more }) => ({ ...more, z: up - under })), aerials: this.aerials, feet: this.feet, loud: this.loud && lying(this.loud), plugs: this.plugs.map(({ row, box }) => ({ row, box: lying(box) })), spots: this.spots.map(({ x, y }) => [x, y]), joints: this.pads ? this.pins.map(({ x, y }) => [x, y]) : [],
    };
  }

  // One mesh for each material, so a board of a hundred pieces costs a few draw calls
  #join() {
    for (const [material, solids] of Map.groupBy(this.#solids, ([, m]) => m)) {
      const plain = solids.map(([g]) => {
        const flat = g.index ? g.toNonIndexed() : g;
        for (const name of Object.keys(flat.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(name)) flat.deleteAttribute(name);
        return flat;
      });
      this.#show(mergeGeometries(plain), material);
      solids.forEach(([g], i) => (g.dispose(), plain[i].dispose()));
    }
    this.#solids = [];
  }

  mesh(geometry, material, shadow = true) {
    const mesh = this.#show(geometry, material, shadow);
    if (shadow) this.#pieces.push(mesh);
    return mesh;
  }

  #show(geometry, material, shadow = true) {
    const mesh = new Mesh(geometry.attributes.color ? geometry : shaded(geometry, 0), material);
    mesh.castShadow = mesh.receiveShadow = shadow;
    this.group.add(mesh);
    return mesh;
  }

  // ---- Solids. x and y are the middle, up is the underside

  // More detail on something that is there already. A case doesn't have to know about it.
  trim(geometry, material, x, y, up, turn = 0, share) {
    if (turn) geometry.rotateY((-turn * Math.PI) / 180);
    this.#solids.push([shaded(geometry, share).translate(x, up, y), material]);
    return this;
  }

  // Something that a case leaves room for and wires go around. If it stands on the board, it shades that.
  solid(geometry, material, x, y, up, turn = 0, share) {
    this.#stand(geometry, x, y, up, turn);
    return this.trim(geometry, material, x, y, up, turn, share).#measure(geometry);
  }

  // Only the room for it, because it is drawn in more detail
  claim(geometry, x, y, up, turn = 0) {
    this.#stand(geometry, x, y, up, turn);
    return this.#measure(geometry.rotateY((-turn * Math.PI) / 180).translate(x, up, y));
  }

  #measure(geometry, x = 0, y = 0, up = 0) {
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    this.#pieces.push([min.x + x, min.z + y, min.y + up, max.x + x, max.z + y, max.y + up]);
    return this;
  }

  #measured(mesh) {
    const { min, max } = new Box3().setFromObject(mesh);
    return [min.x, min.z, min.y, max.x, max.z, max.y];
  }

  #stand(geometry, x, y, up, turn = 0) {
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    const low = up + min.y - this.top;
    if (low < -0.7 || low > 0.2) return;
    const [dx, dy] = [(min.x + max.x) / 2, (min.z + max.z) / 2];
    const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    this.#feet.push({ x: x + dx * c - dy * s, y: y + dx * s + dy * c, w: max.x - min.x, d: max.z - min.z, high: max.y - min.y, turn });
  }

  box(x, y, w, d, h, material = plastic(), { up = this.top, round = 0.2, turn = 0 } = {}) {
    const geometry = round ? new RoundedBoxGeometry(w, h, d, 2, Math.min(round, w / 2.01, h / 2.01, d / 2.01)) : new BoxGeometry(w, h, d);
    return this.solid(geometry, material, x, y, up + h / 2, turn);
  }

  rod(x, y, r, h, material = plastic(), { up = this.top, r2 = r, sides = 32 } = {}) {
    const edge = Math.min(0.14, r2 * 0.2, h * 0.25);
    return this.solid(spun([[r, 0], [r2, h - edge], [r2 - edge, h], [0, h]], sides), material, x, y, up);
  }

  // A plate with round corners, as seen from above. bevel: of its upper and lower edge
  plate(x, y, w, d, h, r, material = plastic(), { up = this.top, bevel = 0 } = {}) {
    const outline = roundRect(new Shape(), x - w / 2 + bevel, bevel - y - d / 2, w - 2 * bevel, d - 2 * bevel, r - bevel);
    return this.solid(soften(new ExtrudeGeometry(outline, { depth: h - 2 * bevel, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 12 }).rotateX(-Math.PI / 2)), material, 0, 0, up + bevel);
  }

  // A flat picture that lies on something. rough: of its ink. metal: is it one
  decal(x, y, w, d, up, draw, turn = 0, { rough = 0.55, metal = 0 } = {}) {
    const map = this.own(picture(w, d, draw));
    const material = this.own(new Surface({ map, transparent: true, roughness: rough, metalness: metal, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
    const mesh = this.mesh(new PlaneGeometry(w, d).rotateX(-Math.PI / 2), material, false);
    if (up === this.top) this.#prints.push({ x, y, w, d, turn });
    mesh.position.set(x, up + 0.01, y);
    mesh.rotation.y = (-turn * Math.PI) / 180;
    mesh.receiveShadow = true;
    return mesh;
  }

  // The shade on the desk below it
  #shade() {
    const outline = this.#board?.shape.extractPoints(12);
    const low = this.board ? [] : this.bulk.filter((box) => box[2] < 3);
    const high = this.board ? this.top : Math.min(9, Math.max(1, ...low.map((box) => box[5])));
    const mesh = shadeOnDesk(this.w, this.d, high, (ctx) => {
      for (const line of outline ? [outline.shape, ...outline.holes] : []) line.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, -y) : ctx.moveTo(x, -y)));
      for (const [x0, y0, , x1, y1] of low) {
        if (this.round && x1 - x0 > 2 * this.round - 0.1) (ctx.moveTo(x1, this.round), ctx.arc(this.w / 2, this.round, this.round, 0, 2 * Math.PI));
        else ctx.rect(x0, y0, x1 - x0, y1 - y0);
      }
    });
    this.own(mesh.material.map);
    this.own(mesh.material);
    this.group.add(mesh);
  }

  // ---- The circuit board with its print

  // chip: [x, y, half its width] that the copper lines run to. silk(ink) draws more print. size: of the names beside the pins, smaller on a narrow board.
  // labels: 'all' names the bare pins of a board with sockets too. edge: a double row nearer to the edge than this has no room for names outside.
  // outside: the names are between the pins and the edge. gloss: how rough its mask is.
  pcb(color, { radius = 1.2, chip, silk, outline, print = mix(color, '#ffffff', 0.94), labels = true, size = 1.22, edge = 6, outside = false, gloss = 0.36, w = this.w, d = this.d } = {}) {
    const shape = outline ?? roundRect(new Shape(), 0, -d, w, d, radius);
    for (const [x, y, wide] of this.holes) shape.holes.push(new Path().absarc(x, -y, wide / 2, 0, 2 * Math.PI, true));
    const geometry = new ExtrudeGeometry(shape, { depth: this.thick - 2 * CHAMFER, bevelThickness: CHAMFER, bevelSize: CHAMFER, bevelOffset: -CHAMFER, bevelSegments: 1, curveSegments: 20 });
    this.board = this.mesh(geometry.rotateX(-Math.PI / 2).translate(0, this.floor + CHAMFER, 0), edgeOf());
    this.#board = { shape, color, chip, silk, print, labels, size, edge, outside, gloss, w, d };
    for (const [x, y, wide] of this.holes) this.trim(new CylinderGeometry(wide / 2 - 0.01, wide / 2 - 0.01, this.thick - 0.1, 32, 1, true), paint('#e2b862', 0.35, 1, { side: DoubleSide }), x, y, this.floor + this.thick / 2, 0, 0.6);
    return this;
  }

  // Its pictures: colour, then roughness and metal and how much light gets there, then heights. They are painted last, when everything that stands on the board is known.
  #paintBoard({ color, chip, silk, print, labels, size, edge, outside, gloss, w, d }) {
    const px = Math.min(40, 4096 / Math.max(w, d), Math.sqrt(7e6 / (w * d)));
    const layer = (share, of) => ({ ctx: paper(w * px * share, d * px * share), px: px * share, of });
    const byte = (n) => Math.round(255 * n);
    const look = layer(1, colorOf);
    const body = layer(0.5, ({ rough = 0.6, metal = 0 }) => `rgb(255 ${byte(rough)} ${byte(metal)})`); // the channels in which three.js expects them
    const relief = layer(0.5, ({ high = 0.8 }) => `rgb(${byte(high)} ${byte(high)} ${byte(high)})`);
    const ink = pens([look, body, relief]);

    const mask = (times, high) => ({ color: brighter(color, times), rough: gloss, high }); // copper below it makes it lighter
    const [bare, plane, line, gap] = [mask(1, 0.3), mask(1.22, 0.55), mask(1.5, 0.6), mask(0.72, 0.3)];
    ink.box(0, 0, w, d, bare);
    for (const [{ ctx, px }, share] of [[look, 0.07], [relief, 0.045]]) {
      const zoom = (0.9 * px) / 32; // four threads in 0.9 mm
      Object.assign(ctx, { globalAlpha: share, globalCompositeOperation: 'soft-light', fillStyle: ctx.createPattern(clothOf().canvas, 'repeat') });
      ctx.save();
      ctx.scale(zoom, zoom);
      ctx.fillRect(0, 0, (w * px) / zoom, (d * px) / zoom);
      ctx.restore();
      Object.assign(ctx, { globalAlpha: 1, globalCompositeOperation: 'source-over' });
    }

    const names = labels ? (pen) => this.#labels(pen, { color: print, size, edge, outside, all: labels === 'all', onEnd: labels === 'on end' }) : () => {};
    const legend = (pen) => (silk?.(pen), names(pen));
    const spots = labels ? this.spots : [];
    if (chip) {
      const lines = this.#copper(chip);
      ink.box(0.5, 0.5, w - 1, d - 1, plane);
      for (const one of lines) ink.line(one, gap, 0.62);
      for (const one of lines) ink.line(one, line, 0.26);
      const taken = [...marksOf(legend), ...spots.map(({ x, y }) => [x - 1.1, y - 1.1, x + 1.1, y + 1.1]), ...this.holes.map(([x, y, wide]) => [x - wide, y - wide, x + wide, y + wide]), ...[...this.#lands, ...this.#prints].map((it) => roomOf(it, 0.15)), ...this.#feet.map((foot) => roomOf(foot, 0.2))];
      for (const [x, y] of this.#vias(lines, taken)) {
        ink.disc(x, y, 0.52, gap);
        ink.disc(x, y, 0.36, { ...line, high: 0.66 });
        ink.disc(x, y, 0.14, { ...gap, high: 0.36 });
        taken.push([x - 0.4, y - 0.4, x + 0.4, y + 0.4]);
      }
      for (const [word, x, y] of this.#names(taken)) ink.text(word, x, y, 0.82, { color: print, font: SANS });
    }
    for (const { x, y } of spots) (ink.disc(x, y, 1.16, gap), ink.disc(x, y, 0.95, PLATE), ink.disc(x, y, 0.5, DRILLED));
    for (const [x, y, wide] of this.holes) (ink.disc(x, y, wide / 2 + 0.98, gap), ink.disc(x, y, wide / 2 + 0.8, PLATE));
    legend(ink);
    for (const land of this.#lands) ink.patch(land, SOLDER);

    // Less light gets to the board beside a tall thing. In red alone, because the other two channels say something else
    body.ctx.globalCompositeOperation = 'multiply';
    for (const foot of this.#feet) {
      const soft = Math.min(1.7, 0.22 + 0.24 * foot.high);
      stain(body.ctx, body.px, soft, 'rgb(40 255 255 / 85%)', (ctx) => patch(ctx, foot), roomOf(foot, 4 * soft));
      stain(look.ctx, look.px, 0.12, 'rgb(0 0 0 / 60%)', (ctx) => patch(ctx, foot), roomOf(foot, 0.5)); // the dark line where it stands
    }

    const picture = (layer, space) => {
      const texture = this.own(textureOf(layer.ctx, space));
      texture.repeat.set(1 / w, 1 / d);
      texture.offset.set(0, 1);
      return texture;
    };
    const [map, surface] = [picture(look), picture(body, '')];
    this.board.material = [this.own(new Surface({ map, aoMap: surface, roughnessMap: surface, metalnessMap: surface, roughness: 1, metalness: 1, finish: LACQUER, relief: picture(relief, ''), steep: 0.035 * relief.px })), edgeOf()]; // 0.07 mm from the lowest to the highest
  }

  // Fine lines from the pins to the chip, each with one 45 degree piece. Neighbours run side by side, so none of them cross.
  #copper([cx, cy, half]) {
    const lines = [];
    const sides = Map.groupBy(this.spots, (s) => (this.#inColumn(s) ? (s.x < cx ? 'left' : 'right') : s.y < cy ? 'far' : 'near'));
    for (const [side, spots] of sides) {
      const across = side === 'left' || side === 'right';
      const [a, b] = across ? ['y', 'x'] : ['x', 'y']; // along the row, and from the row to the chip
      const [ca, cb] = across ? [cy, cx] : [cx, cy];
      const near = Math.min(...spots.map((s) => Math.abs(cb - s[b]))); // of a double row only the pins on the side of the chip
      const row = spots.filter((s) => Math.abs(cb - s[b]) < near + 1).toSorted((p, q) => p[a] - q[a]);
      row.forEach((s, i) => {
        const goal = ca + half * 0.9 * ((2 * (i + 0.5)) / row.length - 1);
        const way = Math.sign(cb - s[b]);
        const slant = Math.min(Math.abs(goal - s[a]), Math.abs(cb - s[b]) - half - 1.5);
        if (slant < 0) return;
        const line = [[s[a], s[b]], [s[a], s[b] + way * 1.4], [s[a] + Math.sign(goal - s[a]) * slant, s[b] + way * (1.4 + slant)], [s[a] + Math.sign(goal - s[a]) * slant, cb - way * half]];
        lines.push(across ? line.map(([p, q]) => [q, p]) : line);
      });
    }
    return lines;
  }

  // Small holes that join the sides of the board, wherever nothing else is: along its edge and here and there: [[x, y], ...]
  #vias(lines, taken) {
    const { w, d } = this.#board;
    const dice = diceFor(this.part.type);
    const found = [];
    const free = (x, y) =>
      taken.every(([x0, y0, x1, y1]) => x < x0 - 0.55 || x > x1 + 0.55 || y < y0 - 0.55 || y > y1 + 0.55) && found.every(([a, b]) => Math.hypot(a - x, b - y) > 1.3) && lines.every((line) => line.slice(1).every((p, i) => toLine([x, y], line[i], p) > 0.75));
    const consider = (x, y) => x > 0.9 && y > 0.9 && x < w - 0.9 && y < d - 0.9 && free(x, y) && found.push([x, y]);
    for (let at = 1.4; at < w; at += 2.9) for (const y of [1.05, d - 1.05]) consider(at + 0.6 * dice(), y);
    for (let at = 1.4; at < d; at += 2.9) for (const x of [1.05, w - 1.05]) consider(x, at + 0.6 * dice());
    for (let i = Math.min(260, (w * d) / 7); i > 0; i--) consider(Math.round((w * dice()) / 0.635) * 0.635, Math.round((d * dice()) / 0.635) * 0.635);
    return found;
  }

  // C12, R3: the names of small parts, each on a side where there is room: [[word, x, y], ...]
  #names(taken) {
    return this.#marks.flatMap(({ word, x, y, w, d }) => {
      const long = word.length * 0.5 + 0.1;
      for (const [u, v] of [[x, y - d / 2 - 0.75], [x, y + d / 2 + 0.75], [x + w / 2 + 0.35 + long / 2, y], [x - w / 2 - 0.35 - long / 2, y]]) {
        const box = [u - long / 2, v - 0.42, u + long / 2, v + 0.42];
        if (box[0] < 0.4 || box[1] < 0.4 || box[2] > this.w - 0.4 || box[3] > this.d - 0.4 || taken.some((t) => t[0] < box[2] && t[2] > box[0] && t[1] < box[3] && t[3] > box[1])) continue;
        taken.push(box);
        return [[word, u, v]];
      }
      return [];
    });
  }

  // Does its row run towards you? Of a double row the long way counts.
  #inColumn(s) {
    const long = (a, b) => runs(this.spots.filter((o) => Math.abs(o[a] - s[a]) < 0.01).toSorted((p, q) => p[b] - q[b])).find((run) => run.includes(s)).length;
    return long('x', 'y') > 1 && long('x', 'y') >= long('y', 'x');
  }

  // The print beside each pin, on the side away from the edge, or from the other row of a double one
  #labels(ink, { color, size, edge, outside, all, onEnd }) {
    const gap = this.type.sockets ? 1.75 : size < 1 ? 1.36 : 1.65;
    const tall = this.#feet.filter(({ high }) => high > 3).map((foot) => roomOf(foot, 0.2));
    const at = (x, y, column) => this.spots.find((o) => Math.abs(o.x - x) < 0.1 && Math.abs(o.y - y) < 0.1 && this.#inColumn(o) === column);
    const rows = Map.groupBy(this.spots.filter((s) => all || !s.bare), (s) => (this.#inColumn(s) ? `x${s.x}` : `y${s.y}`));
    for (const [key, spots] of rows) {
      const column = key[0] === 'x';
      const words = spots.map((s) => printed(this.part, s.pin).replace(/^NC$/, '')); // the two that lead nowhere on a NodeMCU have another word
      const long = Math.max(...words.map((t) => t.length)) * size * 0.6 > 2.45;
      const fromEdge = ({ x, y }) => (column ? Math.min(x, this.w - x) : Math.min(y, this.d - y));
      spots.forEach((s, i) => {
        const { x, y } = s;
        const other = column ? (at(x - 2.54, y, true) ?? at(x + 2.54, y, true)) : (at(x, y - 2.54, false) ?? at(x, y + 2.54, false)); // the other row of a double one
        const inside = other && Math.min(fromEdge(s), fromEdge(other)) < edge;
        if (s.bare && this.spots.some((o) => !o.bare && base(o.pin) === base(s.pin) && Math.hypot(o.x - x, o.y - y) < 6)) return; // a socket with the same name beside it
        if (column) {
          if (inside) {
            // both names on one side, in the order of the pins
            if (fromEdge(s) < fromEdge(other)) return;
            words[i] = [s, other].sort((a, b) => a.x - b.x).map((p) => printed(this.part, p.pin)).join(' ');
          }
          const right = other && !inside ? x > other.x : x < this.w / 2 !== outside;
          if (onEnd) return void ink.text(words[i], x + (right ? 1 : -1) * (gap + size * 0.25), y, size, { color, turn: -90 });
          const from = x + (right ? gap : -gap);
          if (at(x + (right ? 2.54 : -2.54), y, false)) return void ink.text(words[i], x + (right ? 0.72 : -0.72), y + (y < this.d / 2 ? 1.27 : -1.27), size, { color, align: right ? 'left' : 'right' }); // a row across the end begins beside it
          const cut = this.holes.find(([hx, hy, wide]) => Math.abs(hy - y) < wide / 2 + size * 0.36 && (hx - from) * (right ? 1 : -1) > -wide / 2 && Math.abs(hx - from) < wide / 2 + words[i].length * size * 0.6);
          const width = words[i].length * size * 0.6;
          const beside = tall.filter(([, y0, , y1]) => y > y0 && y < y1).map(([x0, , x1]) => (right ? x0 - from : from - x1)).filter((n) => n > 0.6 * width && n < width - 0.1); // it ends before what would hide the rest of it
          ink.text(words[i], from, cut ? cut[1] + (cut[1] < this.d / 2 ? -1 : 1) * (cut[2] / 2 + 0.45) : y, size, { color, align: right ? 'left' : 'right', room: size < 1 ? size * 1.8 : beside.length ? Math.min(...beside) : undefined }); // 1.8: three letters
        } else if (inside) {
          ink.text(words[i], x, Math.max(y, other.y) + (y < other.y ? 2.5 : 3.8), 1, { color, room: 2.3 }); // below each other
        } else if (spots.length === 2) {
          ink.text(words[i], x + (i ? gap : -gap), y, size, { color, align: i ? 'left' : 'right' });
        } else {
          const near = other ? y > other.y : y < this.d / 2;
          if (long) ink.text(words[i], x, y + (near ? gap : -gap), size, { color, turn: -90, align: near ? 'right' : 'left' });
          else ink.text(words[i], x, y + (near ? 1 : -1) * (gap + (s.short ? 0.25 : 0.6)), size, { color });
        }
      });
    }
  }

  // ---- Pins

  // Nothing is printed beside pins that people count. So on the desk a card with their numbers and names lies around them, like those that people print for it
  card() {
    const [half, long] = [this.spots.length / 2, 7.4]; // how far it reaches away from them
    const colors = { '5V': '#b3261e', '3V3': '#a85a00', GND: '#16181b' };
    for (const [row, way] of [[this.spots.slice(half), -1], [this.spots.slice(0, half), 1]]) {
      const [x0, w] = [row[0].x - 1.9, row.at(-1).x - row[0].x + 3.8];
      const edge = row[0].y + 1.35 * way;
      const mesh = this.decal(x0 + w / 2, edge + (way * long) / 2, w, long, this.top + 2.4, (ink) => {
        ink.box(0, 0, w, long, '#dcdfdb', 0.5);
        row.forEach((s, i) => {
          const [name, x, near, far] = [base(s.pin), s.x - x0, ...(way < 0 ? [long - 0.5, long - 2.1] : [0.5, 2.1])];
          if (i % 2) ink.box(x - 1.27, 0, 2.54, long, '#cfd3ce');
          ink.text(String(2 * i + (way < 0 ? 2 : 1)), x, near, 1, { color: '#5f656c', turn: -90, align: way < 0 ? 'left' : 'right', weight: 500 });
          ink.text(name, x, far, 1.3, { color: colors[name] ?? '#1f4e8c', turn: -90, align: way < 0 ? 'left' : 'right', weight: 700 });
        });
      });
      mesh.userData.part = this.part.id;
    }
  }

  // Header pins at every place of the part: up from the desk, or down into a breadboard. fixed: they come soldered on, so they stay in a case
  header(spots = this.spots, fixed = this.type.kind === 'board' && !this.type.own && this.type.solder !== 'headers') {
    if (this.boxed && !fixed) {
      this.many(JOINT_SHAPE(), tin(), spots, this.top, DROP_ROOM(0.7));
      this.many(JOINT_SHAPE(), tin(), spots, this.floor, DROP_ROOM(0.7).rotateX(Math.PI), true);
      for (const s of spots) this.pins.push({ ...s, up: this.top + 0.4, way: [0, 0] });
      return this;
    }
    const down = this.plugged || (this.boxed && this.type.down);
    const long = this.boxed ? 11.6 : 7.5;
    if (!down) this.through(PINS, ...around(spots));
    if (this.plugged) {
      for (const s of spots) if (s.short) this.pins.push({ ...s, pad: true, up: this.top + 0.1, way: [0, 0] }); // no pins at this end, so a wire is soldered to it
      spots = spots.filter((s) => !s.short);
    }
    this.many(STRIP_SHAPE(), plastic(), spots, down ? this.floor - 1.25 : this.top + 1.25, STRIP_ROOM());
    this.many(PIN_SHAPE(down ? long : 8.6), gold(), spots, down ? this.top + 0.45 - long / 2 : this.top + 4.2);
    if (down) this.many(JOINT_SHAPE(), tin(), spots, this.top, DROP_ROOM(0.8));
    for (const s of spots) this.pins.push({ ...s, up: down ? this.top + 0.6 : this.top + 2.5, way: [0, 0] });
    return this;
  }

  // Where something is soldered through the circuit board: [x0, y0, x1, y1], ... long: how far the ends reach down from its front. Nobody sees them, but they are sharp, so in a case neither a battery nor a post touches them. true: no wire is soldered there
  through(long, ...areas) {
    this.#ends.push(...areas.map(([x0, y0, x1, y1]) => [Math.max(0, Math.min(x0, x1)), Math.max(0, Math.min(y0, y1)), this.thick - long, Math.min(this.w, Math.max(x0, x1)), Math.min(this.d, Math.max(y0, y1)), 0, true]));
    return this;
  }

  // Sockets as on an Uno
  sockets() {
    const [open, bare] = [false, true].map((yes) => this.spots.filter((s) => s.bare === yes));
    if (bare.length) this.header(bare, true);
    for (const [, row] of Map.groupBy(open, (s) => (this.#inColumn(s) ? `x${s.x} ${s.y < this.d * 0.55 + 6}` : `y${s.y} ${s.x < this.w * 0.63}`))) {
      for (const run of runs(row)) {
        const [a, b] = [run[0], run.at(-1)];
        const [x, y, w, d] = [(a.x + b.x) / 2, (a.y + b.y) / 2, b.x - a.x + 2.5, b.y - a.y + 2.5];
        this.through(PINS, ...around(run));
        const block = roundRect(new Shape(), x - w / 2, -y - d / 2, w, d, 0.15);
        for (const s of run) block.holes.push(new Path([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]].map(([u, v]) => new Vector2(s.x + u, v - s.y))));
        this.claim(new BoxGeometry(w, 8.5, d), x, y, this.top + 4.25).trim(new ExtrudeGeometry(block, { depth: 8.5, bevelEnabled: false, curveSegments: 3 }).rotateX(-Math.PI / 2), plastic(), 0, 0, this.top, 0, 0.35);
      }
    }
    // the two springs that hold a wire, some way down
    this.many(form('spring', () => mergeGeometries([-0.34, 0.34].map((x) => new BoxGeometry(0.16, 4, 0.7).translate(x, -3.2, 0)))), gold(), open, this.top + 8.5, new BoxGeometry(1, 0.1, 1));
    for (const s of open) this.pins.push({ ...s, up: this.top + 8.5, way: [0, 0] });
    return this;
  }

  // Sockets above and long pins below, as on a MKR: it stands on them, or in a breadboard
  stack() {
    const low = this.plugged ? -2.9 : 0;
    this.many(STRIP_SHAPE(), plastic(), this.spots, this.floor - 1.25, STRIP_ROOM());
    this.many(PIN_SHAPE(this.floor - low), gold(), this.spots, (this.floor + low) / 2);
    return this.sockets();
  }

  // Bare legs, bent outwards if the part lies on the desk, because they come out below it. Of more than two in a row, those in between come out towards you, else their ends would lie on each other
  legs(material = tin()) {
    for (const s of this.spots) {
      if (this.plugged) {
        this.box(s.x, s.y, 0.55, 0.55, 6, material, { up: -4, round: 0.1 });
        this.pins.push({ ...s, up: 0.4, way: [0, 0] });
        continue;
      }
      if (this.boxed) {
        this.box(s.x, s.y, 0.55, 0.55, 2.6, material, { up: this.top - 2.4, round: 0 }); // cut short
        this.pins.push({ ...s, up: this.top - 2.2, way: [0, 0] });
        continue;
      }
      const [dx, dy] = [s.x - this.w / 2, s.y - this.d / 2];
      const way = Math.sign(dx || 1);
      const isLast = !this.spots.some((o) => Math.abs(o.y - s.y) < 0.2 && (o.x - s.x) * way > 0.2);
      const sideways = isLast && (this.w / 2 - Math.abs(dx) < this.d / 2 - Math.abs(dy) || Math.abs(dy) < 0.2);
      const [ex, ey] = sideways ? [way * (Math.max(this.w / 2, Math.abs(dx)) + 3.5), dy] : [dx, Math.sign(dy || 1) * (this.d / 2 + 3.5)];
      const end = { x: this.w / 2 + ex, y: this.d / 2 + ey };
      this.box((s.x + end.x) / 2, (s.y + end.y) / 2, Math.abs(end.x - s.x) + 0.55, Math.abs(end.y - s.y) + 0.55, 0.5, material, { up: 0.2, round: 0.12 });
      this.box(end.x, end.y, 0.55, 0.55, 4, material, { up: 0.2, round: 0.12 });
      this.pins.push({ pin: s.pin, ...end, up: 0.8, way: [0, 0] });
    }
    return this;
  }

  // Pads that a wire is soldered to: { pin: [x, y] }
  solder(pads, w = 2, d = 1.5) {
    this.pads = true;
    for (const [pin, [x, y]] of Object.entries(pads)) {
      this.box(x, y, w, d, 0.12, gold(), { round: 0 }).trim(new SphereGeometry(0.62, 20, 8, 0, 2 * Math.PI, 0, Math.PI / 2).scale(1, 0.75, 1), tin(), x, y, this.top + 0.1, 0, 0.3);
      this.pins.push({ pin, x, y, up: this.top + 0.1, way: [0, 0] });
    }
    return this;
  }

  // Pads on the back of a board: { pin: [x, y] }. In a case their wires come out below it. On a desk nobody sees them there, so they come out from under its near edge
  back(pads = this.type.pads) {
    const all = Object.entries(pads);
    const lie = all.every(([, [x]]) => Math.abs(x - all[0][1][0]) < 0.1); // one behind the other, so each of them is wide
    all.forEach(([pin, [x, y]], i) => {
      const [w, d] = lie ? [2.5, 1.1] : [1.1, 2.5];
      this.trim(new BoxGeometry(w, 0.06, d), gold(), x, y, this.floor - 0.03);
      if (this.boxed) this.trim(new SphereGeometry(0.5, 20, 8, 0, 2 * Math.PI, Math.PI / 2, Math.PI / 2).scale(w / 1.2, 1.3, d / 1.2), tin(), x, y, this.floor - 0.05, 0, 0.3);
      this.pins.push({ pin, pad: true, low: true, ...(this.boxed ? { x, y, up: this.floor - 0.7, way: [0, 0] } : { x: this.w / 2 + 2.54 * (i - (all.length - 1) / 2), y: this.d, up: this.floor - 0.9, way: [0, 1] }) });
    });
    return this;
  }

  // The same shape in many places. room: what a case has to leave free for each, if that isn't the shape itself, or null. over: upside down
  many(geometry, material, spots, up, room = geometry, over = false) {
    const mesh = new InstancedMesh(geometry.attributes.color ? geometry : shaded(geometry), forMany(material), spots.length);
    const at = new Matrix4();
    spots.forEach(({ x, y, turn = 0 }, i) => mesh.setMatrixAt(i, (over ? at.makeRotationX(Math.PI) : at.makeRotationY((-turn * Math.PI) / 180)).setPosition(x, up, y)));
    if (room) for (const { x, y } of spots) (this.#stand(room, x, y, up), this.#measure(room, x, y, up));
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  // ---- Pieces that many boards have

  // A chip with legs on two or four sides, or without any
  chip(x, y, w, d = w, { h = 1, turn = 0, legs = 4, text, color = EPOXY, up = this.top } = {}) {
    const n = Math.max(2, Math.round(d / 1.1));
    const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const at = (px, py) => [x + px * c - py * s, y + px * s + py * c];
    const land = (px, py, pw, pd) => Math.abs(up - this.top) < 0.2 && this.#lands.push({ x: at(px, py)[0], y: at(px, py)[1], w: pw, d: pd, turn });
    if (legs) {
      const foot = Math.min(0.85, 0.35 + h * 0.3);
      const leg = [[-0.2, 0.42 * h + 0.16], [0.14, 0.42 * h + 0.16], [0.36, 0.16], [0.8, 0.15], [0.98, 0.02], [0.3, 0.02], [0.05, 0.42 * h], [-0.2, 0.42 * h]];
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) / n - 0.5) * (d - 0.8);
        const u = ((i + 0.5) / n - 0.5) * (w - 0.8);
        this.claim(new BoxGeometry(w + 1.6, 0.22, 0.42), ...at(0, t), up + 0.11, turn);
        if (legs === 4) this.claim(new BoxGeometry(0.42, 0.22, d + 1.6), ...at(u, 0), up + 0.11, turn);
        const sides = [[w / 2, t, 0], [-w / 2, t, 180], ...(legs === 4 ? [[u, d / 2, 90], [u, -d / 2, 270]] : [])];
        for (const [px, py, side] of sides) {
          this.trim(folded(leg, 0.36), tin(), ...at(px, py), up, turn + side, 0.35);
          const out = foot * 0.66;
          land(px + out * Math.sign(px) * +!(side % 180), py + out * Math.sign(py) * +!!(side % 180), side % 180 ? 0.52 : 1.1, side % 180 ? 1.1 : 0.52);
        }
      }
    } else if (Math.min(w, d) > 1.8 && h < 2) {
      // metal ends that just show below it, in a line of solder
      const row = (long) => Array.from({ length: Math.max(2, Math.floor((long - 0.7) / 0.5)) }, (_, i, all = Math.max(2, Math.floor((long - 0.7) / 0.5))) => (i - (all - 1) / 2) * 0.5);
      const end = [[0, 0.24], [0.05, 0.22], [0.09, 0.1], [0.24, 0.02], [0, 0.02]];
      for (const t of row(d)) for (const way of [1, -1]) (this.trim(folded(end, 0.26), tin(), ...at((way * w) / 2, t), up, turn + (way < 0 ? 180 : 0), 0.3), land(way * (w / 2 + 0.12), t, 0.5, 0.3));
      for (const t of row(w)) for (const way of [1, -1]) (this.trim(folded(end, 0.26), tin(), ...at(t, (way * d) / 2), up, turn + (way < 0 ? 270 : 90), 0.3), land(t, way * (d / 2 + 0.12), 0.3, 0.5));
    }
    this.claim(new RoundedBoxGeometry(w, h, d, 2, Math.min(0.18, h / 2.01)), x, y, up + 0.08 + h / 2, turn);
    const seam = h * 0.45;
    const edge = Math.min(0.12, w * 0.06, h * 0.2);
    const body = legs ? [[w - 0.16, d - 0.16, 0], [w, d, seam], [w - 0.18, d - 0.18, h - edge], [w - 0.18 - 2 * edge, d - 0.18 - 2 * edge, h]] : [[w, d, 0], [w, d, h - edge], [w - 2 * edge, d - 2 * edge, h]];
    this.trim(hewn(body, 0.06), paint(color, 0.58, 0, { finish: GRAIN }), x, y, up + 0.08, turn, 0.4);
    if (Math.min(w, d) > 1.8) {
      const face = [w - 0.5, d - 0.5];
      this.decal(x, y, ...face, up + h + 0.08, (ink) => {
        const tiny = Math.min(...face) < 3;
        ink.dent(tiny ? 0.42 : 0.8, tiny ? 0.42 : 0.8, tiny ? 0.18 : 0.34);
        if (text) etch(ink, text, ...face);
      }, turn, { rough: 0.7 });
    }
    this.#marks.push({ word: `U${this.#marks.filter(({ word }) => word[0] === 'U').length + 1}`, x, y, w: w + (legs ? 2 : 0.4), d: d + (legs === 4 ? 2 : 0.4) });
    return this;
  }

  // Resistors and capacitors the size of a grain: [[x, y, turned?], ...]
  grains(...list) {
    for (const [x, y, turned] of list) {
      const [w, d] = turned ? [0.8, 1.6] : [1.6, 0.8];
      const isCapacitor = (x * 7 + y * 3) % 2 < 1;
      this.claim(new BoxGeometry(w, 0.55, d), x, y, this.top + 0.275).claim(new BoxGeometry(turned ? 0.84 : 0.8, 0.6, turned ? 0.8 : 0.84), x, y, this.top + 0.3);
      this.#grains.push({ x, y, turn: turned ? 90 : 0, isCapacitor });
      for (const way of [-1, 1]) this.#lands.push({ x: x + (turned ? 0 : way * 0.82), y: y + (turned ? way * 0.82 : 0), w: turned ? 0.95 : 0.85, d: turned ? 0.85 : 0.95 });
      const letter = isCapacitor ? 'C' : 'R';
      this.#marks.push({ word: letter + (this.#marks.filter(({ word }) => word[0] === letter).length + 1), x, y, w: w + 0.9, d: d + 0.5 });
    }
    return this;
  }

  // Draws all of them at once
  #solder() {
    const some = this.#grains;
    if (!some.length) return;
    const end = () => mergeGeometries([-1, 1].flatMap((way) => [new RoundedBoxGeometry(0.36, 0.5, 0.82, 1, 0.07).translate(way * 0.64, 0.27, 0), folded([[0, 0.02], [0.4, 0.02], [0.2, 0.07], [0.08, 0.18], [0, 0.34]], 0.78).rotateY(way < 0 ? Math.PI : 0).translate(way * 0.8, 0, 0)].map((g) => (g.index ? g.toNonIndexed() : g))));
    this.many(form('ends', end), tin(), some, this.top);
    const [capacitors, resistors] = [some.filter((g) => g.isCapacitor), some.filter((g) => !g.isCapacitor)];
    if (capacitors.length) this.many(form('capacitor', () => new RoundedBoxGeometry(0.96, 0.46, 0.76, 1, 0.05).translate(0, 0.27, 0)), paint('#a98a63', 0.42), capacitors, this.top);
    if (!resistors.length) return;
    this.many(form('resistor', () => new BoxGeometry(0.98, 0.3, 0.76).translate(0, 0.2, 0)), paint('#e4e5e2', 0.5), resistors, this.top);
    this.many(form('film', () => new RoundedBoxGeometry(0.94, 0.1, 0.72, 1, 0.03).translate(0, 0.38, 0)), paint('#0e0f11', 0.32), resistors, this.top);
  }

  // A larger capacitor made of ceramics, with metal ends
  ceramic(x, y, w, d, h, color = '#a98a63') {
    const [long, turn] = w > d ? [w, 0] : [d, 90];
    const wide = Math.min(w, d);
    this.claim(new BoxGeometry(w, h, d), x, y, this.top + h / 2);
    const tip = Math.min(0.6, long * 0.2);
    this.trim(new RoundedBoxGeometry(long - 1.6 * tip, h - 0.06, wide - 0.06, 1, 0.1), paint(color, 0.42), x, y, this.top + h / 2, turn);
    for (const way of [-1, 1]) {
      const [dx, dy] = turn ? [0, way] : [way, 0];
      this.trim(new RoundedBoxGeometry(tip, h, wide, 2, 0.12), tin(), x + (dx * (long - tip)) / 2, y + (dy * (long - tip)) / 2, this.top + h / 2, turn);
      this.trim(folded([[0, 0.02], [0.45, 0.02], [0.2, 0.12], [0.06, 0.36], [0, h * 0.7]], wide * 0.9), tin(), x + (dx * long) / 2, y + (dy * long) / 2, this.top, turn + (way < 0 ? 180 : 0), 0.3);
      this.#lands.push({ x: x + (dx * long) / 2, y: y + (dy * long) / 2, w: turn ? wide : 0.9, d: turn ? 0.9 : wide });
    }
    return this;
  }

  // A crystal in a flat can: ceramics with a metal lid that says how fast it swings
  quartz(x, y, w, d, h, speed = '12.000', metal = steel()) {
    this.claim(new BoxGeometry(w, h, d), x, y, this.top + h / 2);
    this.trim(hewn([[w, d, 0], [w, d, h * 0.6]], 0.15), paint('#8f8468', 0.7), x, y, this.top).trim(hewn([[w - 0.24, d - 0.24, 0], [w - 0.24, d - 0.24, h * 0.32], [w - 0.4, d - 0.4, h * 0.4]], 0.2), metal, x, y, this.top + h * 0.6);
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.#lands.push({ x: x + sx * (w / 2 - 0.35), y: y + sy * (d / 2 - 0.2), w: 0.9, d: 0.9 });
    if (Math.min(w, d) > 1.8) this.decal(x, y, w - 0.5, d - 0.5, this.top + h, (ink) => ink.text(speed, (w - 0.5) / 2, (d - 0.5) / 2, Math.min(0.62, (w - 0.8) / (speed.length * 0.6)), { color: '#4b4e54', font: SANS }), 0, { rough: 0.7 });
    return this;
  }

  // A voltage regulator: three legs at one of its longer sides, and at the other one a wide tab that takes the heat away
  regulator(x, y, w, d, h = 1.7, isTurned = false) {
    const [long, wide, turn] = w > d ? [w, d, 180 * isTurned] : [d, w, 90 + 180 * isTurned];
    this.claim(new BoxGeometry(w, h, d), x, y, this.top + h / 2).trim(hewn([[long - 0.2, wide - 0.2, 0], [long, wide, 0.45 * h], [long - 0.3, wide - 0.3, h - 0.05]], 0.06), paint(EPOXY, 0.58, 0, { finish: GRAIN }), x, y, this.top + 0.05, turn, 0.4);
    const leg = [[-0.2, 0.5 * h], [0.2, 0.5 * h], [0.5, 0.2], [1.35, 0.18], [1.35, 0.02], [0.38, 0.02], [0.1, 0.38 * h], [-0.2, 0.38 * h]];
    for (const [along, broad, way] of [[-0.35, 0.11, 1], [0, 0.11, 1], [0.35, 0.11, 1], [0, 0.46, -1]]) {
      const at = (out) => turned([along * long, way * (wide / 2 + out)], turn);
      this.trim(folded(leg, broad * long), tin(), x + at(0)[0], y + at(0)[1], this.top, turn + 90 * way, 0.3);
      this.#lands.push({ x: x + at(0.9)[0], y: y + at(0.9)[1], w: broad * long + 0.5, d: 1.5, turn });
    }
    this.decal(x, y, long - 0.4, wide - 0.4, this.top + h, (ink) => etch(ink, 'AMS1117', long - 0.4, wide - 0.4), turn, { rough: 0.7 });
    return this;
  }

  // A diode or something like it: a black block with a band at one end, and with metal that is folded around both ends
  diode(x, y, w, d, h) {
    const [long, wide, turn] = w > d ? [w, d, 0] : [d, w, 90];
    this.claim(new BoxGeometry(w, h, d), x, y, this.top + h / 2).trim(hewn([[long - 0.5, wide - 0.2, 0], [long - 0.4, wide, 0.5 * h], [long - 0.7, wide - 0.25, h - 0.05]], 0.06), paint(EPOXY, 0.58, 0, { finish: GRAIN }), x, y, this.top + 0.05, turn, 0.4);
    const leg = [[-0.3, 0.52 * h], [0, 0.52 * h], [0.12, 0.44 * h], [0.12, 0.02], [-0.3, 0.02]];
    for (const way of [-1, 1]) {
      const at = (along) => turned([way * along, 0], turn);
      this.trim(folded(leg, 0.62 * wide), tin(), x + at(long / 2 - 0.2)[0], y + at(long / 2 - 0.2)[1], this.top, turn + (way < 0 ? 180 : 0), 0.3);
      this.#lands.push({ x: x + at(long / 2 + 0.1)[0], y: y + at(long / 2 + 0.1)[1], w: 1.3, d: 0.62 * wide + 0.4, turn });
    }
    this.decal(x, y, long - 0.8, wide - 0.3, this.top + h, (ink) => ink.box(0.25, 0, 0.45, wide - 0.3, '#b9bcc0'), turn, { rough: 0.6 });
    return this;
  }

  // A lamp of three colours with its own chip, in a white bowl
  rgb(x, y, wide = 3.5, h = 1.4) {
    this.claim(new BoxGeometry(wide, h, wide), x, y, this.top + h / 2);
    this.trim(hewn([[wide, wide, 0], [wide, wide, h - 0.1], [wide - 0.2, wide - 0.2, h]], 0.12), paint('#eceae2', 0.5), x, y, this.top);
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      this.trim(new BoxGeometry(0.3, 0.5, 0.8), tin(), x + (sx * wide) / 2, y + sy * wide * 0.28, this.top + 0.25);
      this.#lands.push({ x: x + sx * (wide / 2 + 0.25), y: y + sy * wide * 0.28, w: 0.9, d: 1 });
    }
    this.decal(x, y, wide - 0.5, wide - 0.5, this.top + h, (ink) => bowl(ink, (wide - 0.5) / 2), 0, { rough: 0.16 });
    return this;
  }

  // A radio module: board, printed aerial, metal lid. pitch: of its pads. rim: how much of its board the lid leaves free at both sides. If that is a lot, the pads can be seen there, as on an ESP-12
  radio(x, y, w, d, text, aerial = 6, turn = 0, { pitch = 1.27, rim = 1 } = {}) {
    const a = (turn * Math.PI) / 180;
    const at = (down, aside = 0) => [x - down * Math.sin(a) + aside * Math.cos(a), y + down * Math.cos(a) + aside * Math.sin(a)]; // a place that far from its middle
    this.box(x, y, w, d, 0.8, paint('#121315', 0.4, 0, { finish: LACQUER }), { round: 0.05, turn });
    // half holes along three of its edges, each with its solder
    const joint = [[-0.32, 0.8], [0.02, 0.8], [0.06, 0.45], [0.2, 0.16], [0.5, 0.02], [-0.32, 0.02]];
    const ends = (long) => Array.from({ length: Math.floor((long - 1.2) / pitch) + 1 }, (_, i, all = Math.floor((long - 1.2) / pitch)) => (i - all / 2) * pitch);
    for (const t of ends(d - aerial - 1)) for (const way of [-1, 1]) this.trim(folded(joint, 0.72), tin(), ...at(aerial / 2 + 0.3 + t, (way * w) / 2), this.top, turn + (way < 0 ? 180 : 0), 0.3);
    for (const t of ends(w - 3)) this.trim(folded(joint, 0.72), tin(), ...at(d / 2, t), this.top, turn + 90, 0.3);
    if (aerial) {
      this.aerial(...at((aerial - d) / 2), ...(turn % 180 ? [aerial, w] : [w, aerial])).decal(...at((aerial - d) / 2), w, aerial, this.top + 0.8, (ink) => {
        const points = [[1.6, aerial - 0.1], [1.6, 1]];
        for (let i = 0; i < 6; i++) points.push([3.2 + i * 2.3, 1], [3.2 + i * 2.3, aerial - 1.6], [4.35 + i * 2.3, aerial - 1.6], [4.35 + i * 2.3, 1]);
        ink.line(points.filter(([px]) => px < w - 1), '#c08a3e', 0.6);
        ink.line([[3.2, aerial - 0.1], [3.2, aerial - 1.6]], '#c08a3e', 0.6);
      }, turn, { rough: 0.34, metal: 0.85 });
    }
    if (rim > 1.5) {
      this.decal(x, y, w, d, this.top + 0.8, (ink) => {
        const pads = [...ends(d - aerial - 1).flatMap((t) => [0.75, w - 0.75].map((u) => [u, (d + aerial) / 2 + 0.3 + t, 1.5, 1.1])), ...ends(w - 3).map((t) => [w / 2 + t, d - 0.65, 1.1, 1.3])];
        for (const [u, v, wide, high] of pads) (ink.box(u - wide / 2, v - high / 2, wide, high, '#dba94a'), ink.disc(u, v, 0.28, '#0d0d0e'));
      }, turn, { rough: 0.34, metal: 0.85 });
    }
    const [wide, deep] = [w - 2 * rim, d - aerial - 1.6];
    this.can(...at((aerial - 0.8) / 2), wide, deep, 2.4, this.top + 0.8, turn, (ink) => stamp(ink, text, wide, deep));
    return this;
  }

  // Where an aerial is, whether printed, a chip or a piece of metal. (x, y) is its middle
  aerial(x, y, w, d, high = false) {
    this.aerials.push([x - w / 2, y - d / 2, x + w / 2, y + d / 2, high]);
    return this;
  }

  // A lid of sheet metal over radio parts, with something burnt into it by a laser
  can(x, y, w, d, h, up, turn = 0, mark) {
    this.claim(new BoxGeometry(w, h, d), x, y, up + h / 2, turn);
    const sheet = roundRect(new Shape(), 0.24 - w / 2, 0.24 - d / 2, w - 0.48, d - 0.48, 0.45);
    this.trim(soften(new ExtrudeGeometry(sheet, { depth: h - 0.48, bevelSize: 0.24, bevelThickness: 0.24, bevelSegments: 4, curveSegments: 6 }).rotateX(-Math.PI / 2)), lid(), x, y, up + 0.24, turn, 0.42);
    if (mark) this.decal(x, y, w - 0.8, d - 0.8, up + h, mark, turn, { rough: 0.62, metal: 0.25 });
    return this;
  }

  // A socket for USB or HDMI at the edge of the board. (x, y) is the middle of its mouth, side is where that points. back: it is on the other side of the board. tint: the colour inside, such as blue for
  // USB 3. Nobody knows how high the front of some boards lies. There it is drawn in the middle of what can be, and a plug gets in either way
  usb(kind, x, y, side, back = false, tint) {
    const [w, h, long, r, tongue] = { c: [8.94, 3.2, 7.3, 1.5, [6.6, 0.7, 5.4]], micro: [7.5, 2.7, 5.4, 0.7, [4, 0.6, 3.4]], mini: [7.7, 3.9, 8.6, 0.8, [4.6, 1, 6]], b: [12, 10.9, 16, 0.4, [5.6, 5.4, 9]], a: [13.1, 5.8, 14, 0.3, [11, 1.9, 9]], 'a-up': [5.8, 13.1, 14, 0.3, [1.9, 11, 9]],
      a2: [14.6, 16, 17, 0.3, [11, 1.9, 9]], hdmi: [14.5, 6.2, 11.8, 0.5, [10.4, 1.3, 7.5]], 'mini-hdmi': [10.9, 3.3, 7.5, 0.4, [8, 0.7, 5]], 'micro-hdmi': [7.2, 3.3, 8, 0.4, [4.4, 0.6, 5.2]] }[kind];
    const tall = ['a', 'a-up', 'a2', 'b'].includes(kind);
    const floors = kind === 'a2' ? [-3.9, 3.9] : [0]; // the middle of each, if there is one above the other
    const turn = { near: 0, right: -90, far: 180, left: 90 }[side];
    const middle = back ? this.floor - h / 2 : this.top + h / 2 - this.unsure / 2;
    this.claim(new BoxGeometry(w, h, long).translate(0, 0, -long / 2), x, y, middle, turn);
    // what lies on the board takes up room in a case. What sticks out goes into the wall
    const [x0, y0, z0, x1, y1, z1] = this.#pieces.pop();
    this.#pieces.push([Math.max(0, x0), Math.max(0, y0), z0, Math.min(this.w, x1), Math.min(this.d, y1), z1]);
    // where the tabs and pins of the larger ones are soldered: how far behind the mouth, and how far to each side
    const legs = !back && { a: [8.7, 15, 8.3], a2: [8.7, 15, 8.3], 'a-up': [10, 20.3, 4.9], b: [8.2, 15.7, 7.8] }[kind];
    if (legs) {
      const [from, to, half] = legs;
      const [dx, dy] = { near: [0, 1], right: [1, 0], far: [0, -1], left: [-1, 0] }[side];
      this.through(TABS, [x - from * dx - half * dy, y - from * dy - half * dx, x - to * dx + half * dy, y - to * dy + half * dx]);
    }

    // here z points out of the socket, and its mouth is at 0
    const add = (geometry, material, share = 0.25) => this.trim(geometry, material, x, y, middle, turn, share);
    const mouth = (hole, by) => {
      const [a, b, c] = [w / 2 - by, h / 2 - by, Math.max(0.1, r - by)];
      if (!/^micro|hdmi/.test(kind)) return roundRect(hole, -a, -b, 2 * a, 2 * b, c);
      const low = back ? -1 : 1; // the side towards the board is narrower
      return hole.setFromPoints([[1.2 - a, -b], [a - 1.2, -b], [a - 0.25, 0.75 - b], [a, 1.1 - b], [a, b - 0.4], [a - 0.4, b], [0.4 - a, b], [-a, b - 0.4], [-a, 1.1 - b], [0.25 - a, 0.75 - b]].map(([u, v]) => new Vector2(low * u, low * v)));
    };
    const [sheet, lip] = [tall ? 0.4 : 0.3, 0.09];
    const shell = mouth(new Shape(), 0);
    shell.holes.push(...(floors[1] ? floors.map((up) => roundRect(new Path(), -6.4, up - 2.75, 12.8, 5.5, 0.2)) : [mouth(new Path(), sheet)]));
    add(soften(new ExtrudeGeometry(shell, { depth: long - 2 * lip, bevelThickness: lip, bevelSize: lip, bevelOffset: -lip, bevelSegments: 2, curveSegments: 12 }).translate(0, 0, lip - long)), steel(), 0.3);
    add(new BoxGeometry(w - 0.5, h - 0.5, 0.3).translate(0, 0, -long + 0.3), hollow());
    if (floors[1]) add(new BoxGeometry(w - 0.2, h - 0.2, 0.3).translate(0, 0, 0.13 - long), steel(), 0.3); // in the maker's drawing its back is closed
    const [tw, th, tl] = tongue;
    const tx = kind === 'a-up' ? 1 : 0;
    for (const ty of floors.map((up) => up + ({ a: 1, a2: 1, b: -0.6 }[kind] ?? 0))) {
      add(new RoundedBoxGeometry(tw, th, tl, 1, 0.12).translate(tx, ty, -tl / 2 - 1), plastic(tint ?? (tall ? '#e3e4e2' : '#0c0d0e')), 0);
      // the contacts on it
      const n = { c: 12, micro: 5, mini: 5, hdmi: 10, 'mini-hdmi': 19, 'micro-hdmi': 10 }[kind] ?? 4;
      const pitch = { c: 0.5, hdmi: 1, 'mini-hdmi': 0.4, 'micro-hdmi': 0.4 }[kind] ?? (tall ? 2.2 : 0.65);
      for (let i = 0; i < n; i++) for (const over of kind === 'c' ? [1, -1] : [1]) {
        const at = (i - (n - 1) / 2) * pitch;
        if (kind === 'a-up') add(new BoxGeometry(0.06, 1, tl - 1.4).translate(tx - tw / 2 - 0.02, at, -tl / 2 - 1), gold(), 0);
        else add(new BoxGeometry(pitch * 0.5, 0.05, tl - 0.9).translate(tx + at, ty + over * (th / 2 + 0.01), -tl / 2 - 1.1), gold(), 0);
      }
    }
    if (kind === 'c') add(new BoxGeometry(tw - 0.5, 0.16, 0.12).translate(0, 0, -1), steel(), 0); // the plate in the middle of its tongue
    // stamped into the sheet: what grips the plug
    const sink = paint('#54565a', 0.5, 1);
    const [gx, gz, gl] = { c: [2.2, 2.4, 1.5], micro: [1.5, 1.7, 1.2], mini: [1.7, 2.6, 2], a: [2.9, 5.4, 4.2], a2: [2.9, 5.4, 4.2], hdmi: [3.4, 2.4, 5], 'mini-hdmi': [2.8, 1.6, 3], 'micro-hdmi': [1.7, 1.8, 3] }[kind] ?? [];
    if (gx) for (const way of [-1, 1]) add(new BoxGeometry(0.8, 0.03, gl).translate(way * gx, (back ? -1 : 1) * (h / 2 - 0.005), -gz - gl / 2), sink, 0);
    // tabs that are soldered into the board
    if (!back) {
      for (const way of [-1, 1]) for (const along of tall ? [long * 0.55] : [long * 0.25, long * 0.78]) {
        if (kind !== 'c' && !tall && along > long / 2) continue;
        const [px, py] = turned([way * (kind === 'c' ? 4.37 : w / 2 + 0.1), -along], (turn + 360) % 360);
        const wide = kind === 'c' ? 0.6 : 1; // these are narrow
        this.trim(hewn([[1.5 * wide, 1.3, 0], [0.9 * wide, 0.9, 0.22], [0.5 * wide, 0.6, 0.55]], 0.2), tin(), x + px, y + py, this.top, turn, 0.3).#lands.push({ x: x + px, y: y + py, w: 1.9 * wide, d: 1.9, turn });
      }
    }
    return this.socket({ kind, x, y, side, up: middle, w, h, r });
  }

  // Something that a plug goes into from the side
  socket(facts) {
    this.edge.push(facts);
    return this;
  }

  // Something that has to be seen, heard or pressed through the front of a case
  window(facts) {
    this.front.push(facts);
    return this;
  }

  // All USB sockets of a board, where parts.json has them
  ports(back) {
    for (const [kind, x, y, side] of socketsOf(this.part)) this.usb(kind, x ?? this.w / 2, y, side, back);
    return this;
  }

  // A small push button on a board
  push(x, y, color = '#131416', size = 4, turn = 0) {
    const [w, d] = [size, size * 0.8];
    this.claim(new BoxGeometry(w, 1.4, d), x, y, this.top + 0.7, turn).claim(new CylinderGeometry(size * 0.27, size * 0.27, 0.8, 32), x, y, this.top + 1.75);
    this.trim(hewn([[w - 0.1, d - 0.1, 0], [w - 0.1, d - 0.1, 0.9]], 0.2), plastic(), x, y, this.top, turn);
    this.trim(soften(new ExtrudeGeometry(roundRect(new Shape(), 0.1 - w / 2, 0.1 - d / 2, w - 0.2, d - 0.2, 0.3), { depth: 0.35, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 2, curveSegments: 4 }).rotateX(-Math.PI / 2)), steel(), x, y, this.top + 0.95, turn, 0.3);
    this.trim(new CylinderGeometry(size * 0.33, size * 0.33, 0.02, 32), hollow(), x, y, this.top + 1.41, 0, 0);
    this.trim(spun([[size * 0.27, 0], [size * 0.27, 0.62], [size * 0.22, 0.74], [0, 0.74]]), plastic(color), x, y, this.top + 1.4, 0, 0.35);
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const [foot, land] = [0, 0.45].map((out) => turned([sx * (w / 2 + out), sy * d * 0.28], turn));
      this.trim(folded([[-0.2, 0.3], [0.1, 0.3], [0.2, 0.16], [0.62, 0.15], [0.8, 0.02], [0, 0.02]], 0.6), tin(), x + foot[0], y + foot[1], this.top, turn + (sx < 0 ? 180 : 0), 0.3);
      this.#lands.push({ x: x + land[0], y: y + land[1], w: 1, d: 0.85, turn });
    }
    return this;
  }

  // A crystal in an upright can
  crystal(x, y, turn = 0) {
    this.claim(new BoxGeometry(10.5, 3.4, 4.4), x, y, this.top + 1.7, turn);
    const oval = (w, d, h, bevel) => soften(new ExtrudeGeometry(roundRect(new Shape(), bevel - w / 2, bevel - d / 2, w - 2 * bevel, d - 2 * bevel, d / 2 - bevel - 0.01), { depth: h - 2 * bevel, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 12 }).rotateX(-Math.PI / 2).translate(0, bevel, 0));
    this.trim(oval(10.5, 4.4, 0.5, 0.1), steel(), x, y, this.top, turn).trim(oval(9.9, 3.8, 3.1, 0.35), steel(), x, y, this.top + 0.3, turn, 0.4);
    this.decal(x, y, 8, 3, this.top + 3.4, (ink) => ink.text('16.000', 4, 1.5, 1.25, { color: '#44474d', font: SANS }), turn, { rough: 0.7 });
    return this;
  }

  // A capacitor in a can of aluminium
  electrolytic(x, y, r, h, stripe = '#17181b') {
    this.claim(new BoxGeometry(r * 2 + 0.3, 0.8, r * 2 + 0.3), x, y, this.top + 0.4).claim(new CylinderGeometry(r, r, h, 32), x, y, this.top + 0.6 + h / 2);
    this.trim(hewn([[2 * r + 0.3, 2 * r + 0.3, 0], [2 * r + 0.3, 2 * r + 0.3, 0.8]], 0.7), plastic(), x, y, this.top);
    this.trim(soften(spun([[r - 0.08, 0], [r - 0.08, 0.5], [r - 0.28, 0.75], [r - 0.28, 0.95], [r, 1.25], [r, h - 0.4], [r - 0.12, h - 0.12], [r - 0.4, h], [0, h]], 48)), paint('#d3d5d8', 0.28, 1), x, y, this.top + 0.6, 0, 0.35);
    this.decal(x, y, r * 2, r * 2, this.top + h + 0.6, (ink) => {
      const edge = (a) => [r + 0.86 * r * Math.cos(a), r + 0.86 * r * Math.sin(a)];
      ink.shape(Array.from({ length: 25 }, (_, i) => edge(Math.PI * (1.2 + (0.6 * i) / 24))), stripe);
      for (const a of [0.5, 2.6, 4.71]) ink.line([[r, r], [r + 0.6 * r * Math.cos(a), r + 0.6 * r * Math.sin(a)]], 'rgb(60 63 68 / 60%)', 0.12); // where it opens before it bursts
      ink.text('100', r, r * 1.42, r * 0.36, { color: '#25272b', font: SANS });
    }, 0, { rough: 0.6 });
    return this;
  }

  // A lamp on a board. on(mine, pins) gives its brightness from 0 to 1, or that of its red, green and blue.
  lamp(x, y, color, on) {
    this.claim(new BoxGeometry(1.7, 0.5, 0.9), x, y, this.top + 0.25);
    this.trim(new BoxGeometry(1.6, 0.22, 0.8), paint('#dfe0d8', 0.6), x, y, this.top + 0.12);
    for (const way of [-1, 1]) {
      this.trim(new RoundedBoxGeometry(0.34, 0.3, 0.84, 1, 0.05), gold(), x + way * 0.7, y, this.top + 0.15);
      this.#lands.push({ x: x + way * 0.85, y, w: 0.85, d: 0.95 });
    }
    const material = this.own(new Surface({ color: mix(color, '#e6e8e2', 0.62), emissive: color, emissiveIntensity: 0, roughness: 0.22 }));
    this.mesh(new RoundedBoxGeometry(1, 0.42, 0.8, 2, 0.12).translate(x, this.top + 0.42, y), material, false);
    const glow = this.glow(x, y, this.top + 0.75, 9, color);
    let was = [0];
    return this.live((mine, pins) => {
      const now = pins ? [on(mine, pins)].flat().map(seen) : was.map(() => 0);
      if (now.every((n, i) => Math.abs(n - (was[i] ?? 0)) < 0.02)) return false;
      const level = Math.max(...now);
      const tint = now.length > 1 && level ? new Color(...now.map((n) => n / level)) : undefined;
      if (tint) material.emissive.copy(tint);
      material.emissiveIntensity = level * 3;
      glow(level, tint);
      was = now;
      return true;
    });
  }

  // Light in the air around a lamp and on what it stands on: glow(brightness, colour?)
  glow(x, y, up, size, color) {
    const look = { map: haloOf(), color, blending: AdditiveBlending, transparent: true, depthWrite: false, opacity: 0 };
    const air = new Sprite(this.own(new SpriteMaterial(look)));
    air.position.set(x, up, y);
    air.scale.setScalar(size);
    const ground = new Mesh(new PlaneGeometry(1.6 * size, 1.6 * size).rotateX(-Math.PI / 2).translate(x, Math.min(up, this.top) + 0.03, y), this.own(new MeshBasicMaterial(look)));
    ground.raycast = () => {};
    for (const light of [air, ground]) {
      light.visible = false;
      light.userData.light = true;
      this.group.add(light);
    }
    return (level, tint) => {
      for (const [light, share] of [[air, 0.8], [ground, 0.55]]) {
        light.material.opacity = share * level;
        if (tint) light.material.color.copy(tint);
        light.visible = level > 0.01;
      }
    };
  }

  live(show) {
    this.#live.push(show);
    return this;
  }

  // How much room it takes up in the scene. Light and shade don't count, and what is hidden behind a model of the user's own doesn't either.
  room() {
    const box = new Box3();
    for (const child of this.group.children) child.traverseVisible((o) => o.isMesh && !o.userData.light && box.expandByObject(o));
    return box;
  }

  // A display. Shows the picture of the virtual board as soon as there is one, before that `idle` or dark glass. paper: it doesn't shine, and keeps its last picture
  // without power. deep: how far below `up` the picture lies. free: what of the glass a case leaves free, if that is more than the picture, such as { y, d } with a touch key below it
  screen(x, y, w, d, up, { idle, sharp = true, round = false, paper: printed = false, deep = 0, glass, spare = 0, free } = {}) {
    this.window({ kind: 'window', x, y, w, d, up: up + spare, ...(round && { r: w / 2 }), ...(glass && { glass }), ...free });
    const at = up - deep;
    const flat = (over) => (round ? new CircleGeometry(w / 2, 96) : new PlaneGeometry(w, d)).rotateX(-Math.PI / 2).translate(x, at + over, y);
    const still = () => this.own(picture(w, d, idle));
    const dark = this.own(printed ? new Surface({ map: still(), roughness: 0.8 }) : new MeshBasicMaterial(idle ? { map: still(), color: '#9a9a9a' } : { color: '#030304' }));
    const lit = this.own(printed ? new Surface({ roughness: 0.8 }) : dots(new MeshBasicMaterial({ toneMapped: false })));
    const mesh = this.mesh(flat(0.03), dark, false);
    mesh.receiveShadow = printed;
    // glass that adds nothing but its reflections
    if (!printed) this.mesh(flat(0.06), paint('#000000', 0.07, 0, { transparent: true, depthWrite: false, blending: AdditiveBlending }), false).renderOrder = 1;
    const spill = printed ? null : this.#spill(x, y, w, d, at, round);
    let frame;
    return this.live((mine) => {
      const canvas = mine?.canvas;
      if (!canvas) {
        if (printed) return false;
        const was = mesh.material;
        mesh.material = dark;
        spill(null);
        frame = undefined;
        return was !== dark;
      }
      if (mesh.material === lit && mine.frame === frame && lit.map.image === canvas) return false; // a board that was started again counts from 1
      const isTurned = canvas.width > canvas.height !== w > d && canvas.width !== canvas.height; // the program draws sideways: so does the glass
      if (lit.map?.image !== canvas || lit.map.userData.size !== canvas.width * 1e4 + canvas.height) {
        lit.map?.dispose();
        lit.map = this.own(new CanvasTexture(canvas));
        lit.map.userData.size = canvas.width * 1e4 + canvas.height;
        lit.map.colorSpace = SRGBColorSpace;
        lit.map.anisotropy = 16;
        if (sharp) lit.map.magFilter = NearestFilter;
        if (isTurned) {
          lit.map.center.set(0.5, 0.5);
          lit.map.rotation = Math.PI / 2;
        }
        lit.needsUpdate = true;
      }
      lit.map.needsUpdate = true;
      frame = mine.frame;
      mesh.material = lit;
      spill?.(canvas, isTurned);
      return true;
    });
  }

  // The light that a display throws on its frame and into the air: its own picture, very blurred. spill(canvas or null, is it turned)
  #spill(x, y, w, d, up, round) {
    const [far, n] = [0.22 * Math.min(w, d) + 2, 32];
    const ctx = paper(n, n);
    const map = this.own(textureOf(ctx));
    const mesh = this.mesh(new PlaneGeometry(w + 2 * far, d + 2 * far).rotateX(-Math.PI / 2).translate(x, up + 0.12, y), this.own(new MeshBasicMaterial({ map, transparent: true, opacity: 0.34, depthWrite: false, blending: AdditiveBlending })), false);
    mesh.raycast = () => {};
    mesh.userData.light = true;
    mesh.renderOrder = 2;
    mesh.visible = false;
    const [a, b] = [(n * far) / (w + 2 * far), (n * far) / (d + 2 * far)]; // where the picture begins in there
    return (canvas, isTurned) => {
      mesh.visible = !!canvas;
      if (!canvas) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, n, n);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1 / 9;
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
        ctx.setTransform(1, 0, 0, 1, dx * a * 0.55, dy * b * 0.55);
        if (isTurned) {
          ctx.translate(n / 2, n / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.drawImage(canvas, b - n / 2, a - n / 2, n - 2 * b, n - 2 * a);
        } else ctx.drawImage(canvas, a, b, n - 2 * a, n - 2 * b);
      }
      // hardly any on the display itself, or a bright picture would turn white
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.92;
      ctx.beginPath();
      if (round) ctx.arc(n / 2, n / 2, n / 2 - a, 0, 7);
      else ctx.rect(a, b, n - 2 * a, n - 2 * b);
      ctx.fill();
      ctx.globalAlpha = 1;
      map.needsUpdate = true;
    };
  }

  // WS2812 pixels at the given places, turned so that each looks to the middle if round is set
  pixels(at, round = false) {
    const n = at.length;
    const [x0, y0, x1, y1] = [...[0, 1].map((k) => Math.min(...at.map((p) => p[k])) - 2.8), ...[0, 1].map((k) => Math.max(...at.map((p) => p[k])) + 2.8)];
    this.window({ kind: 'window', x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, d: y1 - y0, up: this.top + 1.55, ...(round && { r: this.w / 2 - 0.9 }) });
    if (round) this.round = this.w / 2;
    const spots = at.map(([x, y], i) => ({ x, y, turn: round ? (360 * i) / n : 0 }));
    this.many(form('pixel', () => hewn([[5, 5, 0], [5, 5, 1.38], [4.8, 4.8, 1.5]], 0.14)), paint('#eeece4', 0.48), spots, this.top, null);
    this.many(form('pixel legs', () => mergeGeometries([[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => folded([[-0.1, 0.7], [0.08, 0.7], [0.12, 0.12], [0.7, 0.1], [0.85, 0.02], [-0.1, 0.02]], 1).rotateY(sx < 0 ? Math.PI : 0).translate(sx * 2.5, 0, sy * 1.6)))), tin(), spots, this.top, null);
    const lens = this.own(new MeshBasicMaterial({ map: once('bowl', () => picture(3.8, 3.8, (ink) => bowl(ink, 1.9))), transparent: true, toneMapped: false }));
    const eyes = new InstancedMesh(new PlaneGeometry(3.8, 3.8).rotateX(-Math.PI / 2), lens, n);
    const air = this.own(new MeshBasicMaterial({ map: haloOf(), blending: AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false }));
    const glows = new InstancedMesh(new PlaneGeometry(17, 17).rotateX(-Math.PI / 2), air, n);
    const place = new Matrix4();
    const off = new Color('#a3a49c');
    const none = new Color(0);
    spots.forEach(({ x, y, turn }, i) => {
      eyes.setMatrixAt(i, place.makeRotationY((-turn * Math.PI) / 180).setPosition(x, this.top + 1.52, y));
      glows.setMatrixAt(i, place.makeTranslation(x, this.top + 2.2 + (i % 7) * 0.01, y));
      eyes.setColorAt(i, off);
      glows.setColorAt(i, none);
    });
    glows.renderOrder = 2;
    glows.userData.light = true;
    this.group.add(eyes, glows);
    let was = '';
    const color = new Color();
    return this.live((mine) => {
      const colors = mine?.colors;
      const now = colors ? colors.join() : '';
      if (now === was) return false;
      was = now;
      for (let i = 0; i < n; i++) {
        const [r, g, b] = colors ? [0, 1, 2].map((k) => seen((colors[i * 3 + k] ?? 0) / 255)) : [0, 0, 0];
        color.setRGB(r, g, b, SRGBColorSpace);
        glows.setColorAt(i, color);
        const most = Math.max(r, g, b);
        eyes.setColorAt(i, most > 0.02 ? color.lerp(new Color(1, 1, 1), 0.35 * most) : off);
      }
      eyes.instanceColor.needsUpdate = glows.instanceColor.needsUpdate = true;
      return true;
    });
  }
}

// ---- What is written on things -------------------------------------------------------------

const EPOXY = '#131416';

// What a laser has written on a chip: its name, and in small when and where it was made
function etch(ink, text, w, d) {
  const color = '#a5a8ad';
  const small = Math.min(0.62, d * 0.1);
  const size = Math.min(1.35, (w * 0.84) / (text.length * 0.62), d * 0.34);
  const isLarge = d > 3 && w > 3;
  ink.text(text, w / 2, d * (isLarge ? 0.46 : 0.55), size, { color, font: SANS });
  if (!isLarge) return;
  const lot = diceFor(text);
  const code = () => String.fromCharCode(65 + 26 * lot()) + Math.floor(100 + 900 * lot());
  ink.text(`${code()}  ${24 + Math.floor(2 * lot())}${10 + Math.floor(42 * lot())}`, w / 2, d * 0.46 + size * 0.62 + small, small, { color: '#8e9197', font: SANS, weight: 500 });
  if (d > 5) ink.text(code() + code(), w / 2, d * 0.46 + size * 0.62 + small * 2.5, small, { color: '#8e9197', font: SANS, weight: 500 });
}

// A code for machines: n by n squares, with a full line at two of its edges
function squares(ink, x, y, cell, n, words, color) {
  const dice = diceFor(words);
  for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) if (!i || k === n - 1 || (k === 0 ? i % 2 : i === n - 1 ? k % 2 : dice() < 0.5)) ink.box(x + i * cell, y + k * cell, cell, cell, color);
}

// What a laser has written on the lid of a radio module
function stamp(ink, text, w, d) {
  const color = '#54575d';
  const [cx, size] = [w / 2 - 0.4, Math.min(1.45, (w - 2) / (text.length * 0.6))];
  const line = (words, y, high) => ink.text(words, cx, y, Math.min(high, (w - 2) / (words.length * 0.56)), { color, font: SANS, weight: 500 });
  ink.text(text, cx, 1.9, size, { color, font: SANS });
  if (d < 7) return;
  line(`FCC ID: 2AC7Z-${text.replace('ESP32', 'ESP').replaceAll('-', '')}`, 1.9 + size * 1.25, 0.72);
  const [cell, n] = [0.2, 14];
  const [x0, y0] = [cx - w * 0.3, d - 0.8 - n * cell - 0.7];
  squares(ink, x0, y0, cell, n, text, color);
  ink.text('CE', x0 + n * cell + 2, y0 + 1.4, 1.5, { color, font: SANS, weight: 500 });
  ink.disc(x0 + n * cell + 4.6, y0 + 1.4, 0.2, color);
}

// Looking into a lamp: a round bowl with clear resin, and in it three lights and the chip that drives them, with wires as fine as a hair
function bowl(ink, r) {
  ink.disc(r, r, r * 0.98, '#b9b7ac');
  ink.disc(r, r, r * 0.92, '#dcdacd');
  ink.disc(r, r, r * 0.7, '#e9e7da');
  ink.box(r * 0.52, r * 0.62, r * 0.42, r * 0.56, '#4b4f58', 0.03);
  for (const [x, y, color] of [[1.36, 0.6, '#b9a26a'], [1.42, 1, '#c9c3a0'], [1.34, 1.4, '#a9b4b4']]) {
    ink.box(r * x - r * 0.1, r * y - r * 0.09, r * 0.2, r * 0.18, color);
    ink.line([[r * 0.9, r * (0.7 + 0.2 * y)], [r * 1.14, r * (0.35 + 0.62 * y)], [r * x, r * y]], '#e3bd62', 0.035);
  }
}

// From nearby a display shows its dots, with dark lines between them
function dots(material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', (found) => `${found}
      #ifdef USE_MAP
        vec2 dot2 = vMapUv * vec2(textureSize(map, 0));
        vec2 fine = fwidth(dot2);
        vec2 off = abs(fract(dot2) - 0.5);
        vec2 grid = 1.0 - smoothstep(0.42 - fine, 0.42 + fine, off);
        diffuseColor.rgb *= mix(1.0, grid.x * grid.y, 0.8 * (1.0 - smoothstep(0.12, 0.4, max(fine.x, fine.y))));
      #endif`);
  };
  return material;
}

// ---- How each type looks -------------------------------------------------------------------

const pinIs = (pin) => (mine, pins) => pins.get(pin)?.duty ?? pins.get(pin)?.level ?? 0;
const always = () => 1;
const never = () => 0; // shows charging or USB traffic, which a virtual board doesn't have
// Between the supply and a pin: shines while that is driven low, and is dark while it only listens
const pinLow = (pin) => (mine, pins) => (/input|pull|adc/.test(pins.get(pin)?.role ?? 'input') ? 0 : 1 - pinIs(pin)(mine, pins));
const pinsLow = (...names) => (mine, pins) => names.map((pin) => pinLow(pin)(mine, pins)); // for a lamp of three colours

const corners = (m, x, y = x) => [[x, y], [m.w - x, y], [x, m.d - y], [m.w - x, m.d - y]];

const grid = (xs, ys) => xs.flatMap((x) => ys.map((y) => ({ x, y })));
const ICSP = grid([63.63, 66.17], [22.86, 25.4, 27.94]);
const forUsb = (m) => m.through(PINS, ...around(grid([15.8, 18.3, 20.9], [5.8, 8.4]))).through(TABS, [14.9, 26, 22.6, 28.4]); // the same pins for the chip that does USB on an Uno and a Mega, and its crystal

const CHALK = '#eef1f3'; // the print of a board
const inductor = () => paint('#85888c', 0.6, 0.3);

// The corner of an outline, as a line of points around (x, y)
const arcOf = (x, y, from, to, r = 3) => Array.from({ length: 9 }, (_, i) => [x + r * Math.cos(from + ((to - from) * i) / 8), y + r * Math.sin(from + ((to - from) * i) / 8)]);

// Holes that a plan doesn't use: a gold ring and a dark middle
const rings = (ink, spots, r = 0.85) => spots.forEach(({ x, y }) => (ink.disc(x, y, r, PLATE), ink.disc(x, y, r * 0.55, DRILLED)));

// Dark letters on a white field
function field(ink, text, x, y, size, color) {
  const w = (text.length + 0.9) * size * 0.6;
  ink.box(x - w / 2, y - size * 0.75, w, size * 1.5, CHALK);
  ink.text(text, x, y, size, { color, weight: 700 });
}

// The header of a debugger: ten pins 1.27 mm apart
function debug(m, x, y, across) {
  const [short, long] = [[-0.635, 0.635], [-2.54, -1.27, 0, 1.27, 2.54]];
  m.box(x, y, across ? 6.4 : 3.4, across ? 3.4 : 6.4, 2);
  m.many(new BoxGeometry(0.4, 4.6, 0.4), gold(), (across ? grid(long, short) : grid(short, long)).map((s) => ({ x: x + s.x, y: y + s.y })), m.top + 2.4);
}

// A slide switch. Its lever moves along the longer side.
function slider(m, x, y, w, d, color = '#17181a') {
  const [long, wide, turn] = w > d ? [w, d, 0] : [d, w, 90];
  m.claim(new BoxGeometry(w, 2.8, d), x, y, m.top + 1.4).trim(slab(long - 0.2, wide - 0.2, 0.7, 0.3), plastic(), x, y, m.top, turn).trim(slab(long, wide, 2.3, 0.35, 0.15), steel(), x, y, m.top + 0.5, turn, 0.3);
  m.trim(new BoxGeometry(0.66 * long, 0.04, 0.54 * wide), hollow(), x, y, m.top + 2.8, turn, 0);
  m.box(x + (w > d ? w * 0.16 : 0), y + (w > d ? 0 : d * 0.16), w > d ? w * 0.28 : w * 0.5, w > d ? d * 0.5 : d * 0.28, 1.8, plastic(color), { up: m.top + 2.7 });
}

// A network socket at the near or the right edge. middle: how far along that edge, lip: how far it sticks out there
function network(m, middle, side = 'near', deep = 21.3, lip = 2.25) {
  const near = side === 'near';
  const at = (along, out) => (near ? [middle + along, m.d + out] : [m.w + out, middle + along]); // out: beyond the edge
  const size = (w, d) => (near ? [w, d] : [d, w]);
  const room = (along, out, w, d, h, up) => m.claim(new BoxGeometry(size(w, d)[0], h, size(w, d)[1]), ...at(along, out), up + h / 2);
  room(0, lip - deep / 2, 16, deep, 13.4, m.top);
  const [[u, v], [a, b]] = [at(0, lip - 0.75 - deep / 2), size(9.6, deep / 2 + 0.75)]; // its tabs are at its sides, and the pins for its lights behind it
  m.through(TABS, [u - a, v - b, u + a, v + b]);
  room(0, lip - 0.03, 11.8, 0.2, 8, m.top + 3.4);
  const [x, y] = at(0, lip);
  m.socket({ kind: 'net', x, y, side, up: m.top + 6.7, w: 16, h: 13.4, r: 0.3 });
  // here z points out of the socket, and its mouth is at 0
  const add = (geometry, material, share = 0.25) => m.trim(geometry, material, x, y, m.top, near ? 0 : -90, share);
  const shell = roundRect(new Shape(), -8, 0, 16, 13.4, 0.3);
  shell.holes.push(new Path([[-5.9, 3.4], [5.9, 3.4], [5.9, 9.4], [3.1, 9.4], [3.1, 10.8], [-3.1, 10.8], [-3.1, 9.4], [-5.9, 9.4]].map((p) => new Vector2(...p)))); // with room for the catch of the plug
  add(new ExtrudeGeometry(shell, { depth: deep - 0.7, bevelThickness: 0.15, bevelSize: 0.15, bevelOffset: -0.15, bevelSegments: 1 }).translate(0, 0, 0.55 - deep), steel());
  add(new BoxGeometry(15.9, 13.3, 0.5).translate(0, 6.7, 0.25 - deep), steel());
  add(new BoxGeometry(12.4, 8, 0.2).translate(0, 7.1, -9), hollow(), 0);
  for (let i = 0; i < 8; i++) add(new BoxGeometry(0.45, 0.2, 7).rotateX(0.5).translate((i - 3.5) * 1.02, 5.6, -5.4), gold(), 0);
  for (const [along, color] of [[-6.95, '#7fe0a0'], [6.95, '#f0c860']]) {
    room(along < 0 ? -6.3 : 6.3, lip + 0.01, 2.6, 0.2, 1.8, m.top + 1);
    add(new RoundedBoxGeometry(1.8, 1.8, 0.2, 1, 0.08).translate(along * 0.93, 1.9, 0.02), paint(color, 0.25), 0);
  }
}

// A glass that is larger than its circuit board. h: how thick, r: the radius of its corners
function larger(m, h, r, up, bevel = 0) {
  const [x0, y0, x1, y1] = glassOf(m.part);
  m.plate((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, h, r, GLASS(), { up, bevel });
}

// Header pins that a plan doesn't use, such as those for a programmer
function spare(m, spots) {
  m.many(STRIP_SHAPE(), plastic(), spots, m.top + 1.25, STRIP_ROOM());
  m.many(PIN_SHAPE(8.6), gold(), spots, m.top + 4.2);
  m.through(PINS, ...around(spots));
}

// A row of pins that can't be seen from above, such as those behind a display, drawn bent outwards: a strip with their names, and the pins behind it. The spots are
// where the strip lies, way is where the pins point, and back is how much further the strip reaches towards the board.
function bent(m, spots, way, back = 0) {
  const words = spots.map((s) => (base(s.pin) === 'NC' ? '' : printed(m.part, s.pin)));
  const longest = Math.max(...words.map((t) => t.length)) * 0.72;
  const thick = Math.max(2.6, longest + 0.6); // of the strip, in the direction of the pins. A thicker one reaches further out
  const [a, b] = [spots[0], spots.at(-1)];
  const [x, y] = [(a.x + b.x) / 2 + way[0] * (thick / 2 - 1.3), (a.y + b.y) / 2 + way[1] * (thick / 2 - 1.3)];
  const long = Math.hypot(b.x - a.x, b.y - a.y) + 2.54;
  const [w, d] = way[0] ? [thick, long] : [long, thick];
  m.box(x - (way[0] * back) / 2, y - (way[1] * back) / 2, w + Math.abs(way[0]) * back, d + Math.abs(way[1]) * back, 2.5, plastic(), { up: 0.6, round: 0.15 });
  m.decal(x, y, w, d, 3.1, (ink) => spots.forEach((s, i) => ink.text(words[i], way[0] ? w / 2 : s.x - x + w / 2, way[0] ? s.y - y + d / 2 : d / 2, 1.2, { turn: way[1] && longest > 2.4 ? -90 : 0 })));
  for (const s of spots) {
    const at = (out) => [s.x + way[0] * (thick - 1.3 + out), s.y + way[1] * (thick - 1.3 + out)];
    m.box(...at(2.35), way[0] ? 5 : PIN, way[1] ? 5 : PIN, PIN, gold(), { up: 1.5, round: 0 });
    const [px, py] = at(0.05);
    m.pins.push({ ...s, x: px, y: py, up: 1.82, way });
  }
}

// The two rows of a board that is hidden behind its own display
function besideDisplay(m) {
  m.covered = true; // in a case its wires come out below it
  if (m.plugged || m.boxed) return void m.header();
  const [left, , right] = glassOf(m.part) ?? [0, 0, m.w]; // beside a glass that is larger, or nobody could read the names
  for (const [edge, out, back] of [[left, -1, -left], [right, 1, right - m.w]]) bent(m, m.spots.filter((s) => !s.short && s.x < m.w / 2 === out < 0).map((s) => ({ ...s, x: edge + out * 1.35 })), [out, 0], back);
  for (const row of Map.groupBy(m.spots.filter((s) => s.short), (s) => s.row).values()) bent(m, row.map((s) => ({ ...s, y: -1.35 })), [0, -1]);
}

const PLUGGED = 5.5; // how far a plug and the bend of its wires stick out of a socket for a cable. JST: 2 mm of a PH plug and 3 of a GH plug, and then the wires

// The plug in a socket for a Qwiic cable. It comes that way, to one of the edges, or from above. up: how high the middle of the mouth is. JST SH: 5 x 3, and 2 mm of it stick out
function qwiic(m, [u, v], up, contacts = m.qwiic) {
  const [x, y] = ['x', 'y'].map((k) => (contacts[0][k] + contacts[3][k]) / 2);
  const sides = [[x, u, 2.5], [y, v, u ? 2.5 : 1.5], [up, u || v ? 0 : 1, 1.5]].map(([at, way, half]) => (way ? [at + Math.min(0, way) * PLUGGED, at + Math.max(0, way) * PLUGGED] : [at - half, at + half]));
  m.plugs.push({ row: contacts[0].row, box: [0, 1].flatMap((end) => sides.map((side) => side[end])) });
  for (const s of contacts) m.pins.push({ ...s, x: s.x + (m.boxed ? 0.5 * u : 0), y: s.y + (m.boxed ? 0.5 * v : 0), up, way: [u, v] });
}

// The sockets for such cables of a sensor, a display or a board of the user's own, each at the edge where its row is, on the front or on the back. SM04B-SRSS-TB of JST: 6 wide, 4.25 deep and 2.95 high
function qwiicSockets(m, { back = false, material = SOCKET() } = {}) {
  const high = back && m.plugged ? 2.4 : 2.95; // a breadboard has no room for more
  for (const contacts of Map.groupBy(m.qwiic, (s) => s.row).values()) {
    const [a, b] = [contacts[0], contacts[3]];
    const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const [u, v] = a.x === b.x ? [Math.sign(x - m.w / 2), 0] : [0, Math.sign(y - m.d / 2)];
    const under = back ? m.floor - high : m.top;
    m.box(x - 2.15 * u, y - 2.15 * v, u ? 4.25 : 6, u ? 6 : 4.25, high, material, { up: under }).box(x - 0.02 * u, y - 0.02 * v, u ? 0.1 : 5, u ? 5 : 0.1, 1.7, paint('#050506', 0.9), { up: under + (high - 1.7) / 2, round: 0 });
    qwiic(m, [u, v], under + high / 2, contacts);
  }
  return m;
}

// Sockets for cables on the back, at the right and the near edge. names: printed beside each row of pins. ends: how much longer one is than its pins. plug: the same for its plug, and how high that is
function backSockets(m, names, { ends = 4.45, deep = 5.4, high = 3.4, plug = [3.05, 3.3] } = {}) {
  m.covered = true;
  names.forEach((name, row) => {
    const pins = m.spots.filter((s) => s.row === row);
    const [a, b] = [pins[0], pins.at(-1)];
    const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const long = Math.hypot(b.x - a.x, b.y - a.y) + ends;
    const [way, turn] = a.x === b.x ? [[1, 0], 90] : [[0, 1], 0];
    const inside = deep / 2 + 0.1;
    m.box(x - way[0] * inside, y - way[1] * inside, long, deep, high, plastic('#e3dcc8'), { up: m.floor - high, turn }).box(x, y, long - 2.2, 0.2, high - 1.2, paint('#1a1917', 0.9), { up: m.floor - high + 0.6, round: 0, turn });
    const beside = plug[0] / 2;
    m.plugs.push({ row, box: way[0] ? [x, a.y - beside, m.floor - plug[1], x + PLUGGED, b.y + beside, m.floor] : [a.x - beside, y, m.floor - plug[1], b.x + beside, y + PLUGGED, m.floor] });
    if (name && !m.boxed) m.decal(way[0] ? x + 4.6 : x - long / 2 - 4, way[0] ? y - long / 2 - 1.5 : y + 3.4, 7.6, 2.6, 0, (ink) => ink.text(name, 3.8, 1.3, 2.2, { color: '#8a9099' }));
    for (const s of pins) m.pins.push({ ...s, up: m.floor - high / 2, way });
  });
}

// A module with a cable that plugs into a socket on its back. On the desk the free end of the cable is drawn as a strip with the names. In a case the wires begin at that
// socket. (x, y) is its middle, pitch the distance of its pins.
function cabled(m, [x, y, w, d], pitch, high) {
  const way = m.spots[0].x === m.spots[1].x ? [1, 0] : [0, m.spots[0].y < 0 ? -1 : 1];
  if (!m.boxed) {
    bent(m, m.spots, way);
    return;
  }
  m.box(x, y, w, d, high, plastic('#ecebe6'), { up: m.floor - high });
  m.spots.forEach((s, i) => {
    const along = (i - (m.spots.length - 1) / 2) * pitch;
    m.pins.push({ ...s, x: x + (w > d ? along : 0), y: y + (w > d ? 0 : along), up: m.floor, way: [0, 0] });
  });
}

// Rings that spread above a place while it makes a sound. loud(mine): from 0 to 1
function sound(m, x, y, r, up, loud) {
  const waves = [0, 1, 2].map((i) => {
    const material = m.own(new MeshBasicMaterial({ color: '#e6e7ee', transparent: true, opacity: 0, depthWrite: false, side: DoubleSide }));
    const wave = m.mesh(new CylinderGeometry(r, r, 0.7, 48, 1, true), material, false);
    wave.position.set(x, up, y);
    wave.visible = false;
    return { wave, material, i };
  });
  let was = 0;
  return m.live((mine) => {
    const now = loud(mine);
    if (!now && !was) return false;
    was = now;
    for (const { wave, material, i } of waves) {
      const t = (performance.now() / 900 + i / 3) % 1;
      wave.visible = now > 0;
      wave.scale.set(1 + t * 1.4, 1, 1 + t * 1.4);
      material.opacity = (0.12 + 0.22 * now) * (1 - t);
    }
    return true;
  });
}

// What all boards of the Uno's shape share: outline, headers, power jack and reset button
function arduino(m, { color = '#0c6170', chip, reset = '#b3262e', titles = oldTitles, print }) {
  const right = m.w - 2.54;
  const outline = new Shape([[0, 0], [right - 1.5, 0], [right, 1.5], [right, 12.7], [m.w, 15.24], [m.w, 49.5], [right, 52.1], [right, m.d], [0, m.d]].map(([x, y]) => new Vector2(x, -y)));
  m.pcb(color, { outline, chip, silk: (ink) => (titles(ink, color), print(ink, color)) }).sockets();
  // the socket for a power supply: a block with a round opening, a pin in that, and behind it a barrel
  m.claim(new BoxGeometry(14, 10.8, 9), 5.2, 45.7, m.top + 5.4).claim(new CylinderGeometry(3.1, 3.1, 0.3, 32).rotateZ(Math.PI / 2), -1.75, 45.7, m.top + 6.4).claim(new CylinderGeometry(0.9, 0.9, 1.2, 16).rotateZ(Math.PI / 2), -1.6, 45.7, m.top + 6.4);
  const add = (geometry, material, share) => m.trim(geometry, material, -1.8, 45.7, m.top, 90, share); // here z points out of it, and its mouth is at 0
  const front = roundRect(new Shape(), -4.5, 0, 9, 10.8, 0.4);
  front.holes.push(new Path().absarc(0, 6.4, 3.1, 0, 2 * Math.PI, true));
  add(new ExtrudeGeometry(front, { depth: 3.2, bevelThickness: 0.15, bevelSize: 0.15, bevelOffset: -0.15, bevelSegments: 1, curveSegments: 32 }).translate(0, 0, -3.35), plastic(), 0.3);
  const barrel = new Shape([[-4.35, 0], [4.35, 0]].map((p) => new Vector2(...p))).lineTo(4.35, 6.4).absarc(0, 6.4, 4.35, 0, Math.PI, false);
  add(soften(new ExtrudeGeometry(barrel, { depth: 10.4, bevelThickness: 0.12, bevelSize: 0.12, bevelOffset: -0.12, bevelSegments: 1, curveSegments: 24 }).translate(0, 0, -13.9)), plastic(), 0.3);
  add(new CylinderGeometry(3.08, 3.08, 0.05, 40).rotateX(Math.PI / 2).translate(0, 6.4, -3.3), hollow(), 0);
  add(spun([[1, 0], [1, 2.2], [0.75, 2.6], [0, 2.7]], 24).rotateX(Math.PI / 2).translate(0, 6.4, -3.3), steel(), 0);
  m.socket({ kind: 'jack', x: -1.8, y: 45.7, side: 'left', up: m.top + 6.4, w: 7, h: 7, r: 3.5 });
  m.through(TABS, [4.3, 42.6, 7.1, 47.5], [10.3, 42.6, 13.1, 47.5], [6.2, 48, 11.2, 51.6]).push(5.9, 4.1, reset, 5.2); // the tabs of the power jack
}

const oldTitles = (ink) => (ink.text('POWER', 37, 44.2, 1.25), ink.text('ICSP', 64.9, 30.8, 1.2));
const newTitles = (digital, x, spi) => (ink, color) => {
  field(ink, digital, x, 9.1, 1.25, color);
  field(ink, 'POWER', 43.7, 44.4, 1.25, color);
  field(ink, 'ANALOG IN', 55.3, 44.4, 1.25, color);
  ink.text('SPI', 64.9, spi, 1.2);
};

function uno(m) {
  arduino(m, {
    chip: [47.6, 36.4, 10],
    print(ink) {
      ink.text('UNO', 46.5, 23.6, 6.4, { weight: 700 });
      ink.text('L', 26.2, 11.6, 1.3);
      ink.text('TX', 25.8, 15.2, 1.3);
      ink.text('RX', 25.8, 17.8, 1.3);
      ink.text('ON', 57, 14.2, 1.3);
      ink.text('DIGITAL (PWM ~)', 45, 7.9, 1.25);
      ink.text('ANALOG IN', 57, 44.2, 1.25);
    },
  });
  m.ports();
  spare(m, ICSP);
  const rows = Array.from({ length: 14 }, (_, i) => i * 2.54);
  for (const x of rows) for (const y of [32.6, 40.2]) m.claim(new BoxGeometry(1.2, 3.2, 0.5), 31.1 + x, y, m.top + 1.6);
  m.claim(new BoxGeometry(35.4, 3.4, 6.8), 47.6, 36.4, m.top + 2.7).trim(slab(35.6, 9.8, 1.5, 0.2, 0.1), plastic(), 47.6, 36.4, m.top); // it sits in a socket
  twoRows(m, 47.6, 36.4, m.top + 1.4, 6.8, 35, 3, 3.8, rows.map((x) => x - 16.51), 270);
  forUsb(m).through(TABS, ...[33.1, 40.8].map((y) => [28.9, y - 0.9, 63.8, y + 0.9]));
  m.decal(47.6, 36.4, 34, 6, m.top + 4.4, (ink) => {
    ink.dent(0, 3, 1);
    ink.dent(1.9, 4.8, 0.4);
    ink.text('ATMEGA328P-PU', 17, 2.3, 1.7, { color: '#a5a8ad', font: SANS });
    ink.text('20AU  2548  PH', 17, 4.4, 1.1, { color: '#8e9197', font: SANS, weight: 500 });
  }, 0, { rough: 0.7 });
  m.crystal(20.5, 24.6, 90).chip(18.4, 14.6, 5, 5, { text: '16U2' }).regulator(18.6, 34, 6.5, 3.5, 1.7).electrolytic(17.2, 45.4, 3.1, 5.2).electrolytic(24, 45.4, 3.1, 5.2);
  m.lamp(29, 11.6, '#ffb454', pinIs('D13')).lamp(29, 15.2, '#ffb454', pinIs('D1')).lamp(29, 17.8, '#ffb454', pinIs('D0')).lamp(60.4, 14.2, '#5fe08a', always);
  m.grains([31.6, 27.4], [34, 27.4], [25.6, 29.4, 1], [27.6, 29.4, 1], [53, 12.6], [55, 27.6, 1], [22.6, 38.4]);
}

// Its ICSP header is the only place with SPI, so those pins are in the plan
function leonardo(m) {
  arduino(m, {
    chip: [47, 36.9, 5.4],
    print(ink) {
      ink.text('LEONARDO', 43, 21.6, 4, { weight: 700 });
      ['ON', 'L', 'TX', 'RX'].forEach((word, i) => ink.text(word, 7, 36.8 - i * 3.8, 1.2, { align: 'left' }));
      ink.text('DIGITAL (PWM ~)', 45, 7.9, 1.25);
      ink.text('ANALOG IN', 57, 44.2, 1.25);
    },
  });
  m.ports().chip(47, 36.9, 10, 10, { text: 'MEGA32U4' }).chip(20.9, 19.1, 3, 4, { legs: 2 });
  m.lamp(4.3, 36.8, '#5fe08a', always).lamp(4.3, 33, '#ffb454', pinIs('D13')).lamp(4.3, 29.2, '#ffb454', never).lamp(4.3, 25.4, '#ffb454', never);
  m.regulator(17.8, 36.1, 3.6, 6.5, 1.7).box(12.5, 9.5, 7, 3, 1, plastic('#2f4d3a')).ceramic(12.5, 24.7, 3.4, 2.6, 1.6).quartz(48.8, 24.9, 3.2, 2.5, 0.9).diode(59.1, 26.9, 2.6, 4.4, 2);
  m.ceramic(18.3, 45.6, 2.4, 3.6, 1.9).diode(21.4, 45.6, 2.6, 4.6, 2.2).ceramic(24.7, 45.6, 2.4, 3.6, 1.9);
  m.grains([26, 31.6, 1], [28, 31.6, 1], [39.4, 30.4, 1], [54.8, 30.4, 1], [39.4, 42.6, 1], [57, 21.4, 1], [30, 36], [33, 36]);
}

function mega(m) {
  arduino(m, {
    chip: [50.9, 25, 7.6],
    print(ink) {
      ink.text('MEGA', 78, 27, 6.4, { weight: 700 });
      ink.text('2560', 78, 33.4, 4.4, { weight: 700 });
      [['L', 11.4], ['TX', 16.8], ['RX', 19.1]].forEach(([word, y]) => ink.text(word, 25, y, 1.3));
      ink.text('ON', 73.4, 16.6, 1.3);
      ink.text('PWM', 45, 7.9, 1.25);
      ink.text('COMMUNICATION', 77.5, 7.9, 1.25);
      ink.text('ANALOG IN', 73.6, 44.2, 1.25);
      ink.text('DIGITAL', 87.2, 40, 1.25, { turn: -90 });
    },
  });
  forUsb(m).ports();
  spare(m, [...ICSP, ...grid([15.76, 18.3, 20.84], [8.1, 10.64])]); // the second one is drawn nearer, because it covers two names
  m.chip(50.9, 25, 14, 14, { text: 'ATMEGA2560' }).chip(19.7, 18.5, 5, 5, { text: '16U2' }).box(18.5, 27.3, 11.6, 4.7, 3.4, steel(), { round: 1.65 });
  m.electrolytic(18.3, 44.3, 3.1, 5.2).electrolytic(25.3, 44.3, 3.1, 5.2).regulator(8, 35.7, 4.4, 7.6, 1.8).box(4.1, 26.7, 3, 6.4, 1.2, plastic('#2f4d3a')).box(35.4, 38.6, 3.4, 4.4, 1.2);
  m.lamp(27.7, 11.4, '#ffb454', pinIs('D13')).lamp(27.7, 16.8, '#ffb454', pinIs('D1')).lamp(27.7, 19.1, '#ffb454', pinIs('D0')).lamp(76.3, 16.6, '#5fe08a', always);
  m.grains([18, 36], [18, 33.4], [21, 36], [39.4, 25, 1], [41.6, 14.6], [44, 14.6], [59, 14.6], [62, 34.6, 1], [80.4, 16.6], [28.4, 27, 1], [28.4, 31, 1]);
}

// UNO R4 in its frame, k times as big, with the name of the model below
function badge(ink, x, y, k, model, color) {
  ink.frame(x, y, 13.6 * k, 8.8 * k, CHALK, 0.35 * k);
  ink.box(x, y, 8 * k, 4.4 * k, CHALK);
  ink.text('UNO', x + 4 * k, y + 2.3 * k, 3 * k, { color, weight: 700 });
  ink.text('R4', x + 10.8 * k, y + 2.3 * k, 3 * k, { weight: 700 });
  ink.text(model, x + 6.8 * k, y + 6.6 * k, 2.7 * k, { weight: 700 });
}

function unoMinima(m) {
  arduino(m, {
    color: '#0a3f66', chip: [43.4, 22, 5.6], reset: '#c9ccd1', titles: newTitles('DIGITAL - PWM~', 50.6, 20.4),
    print(ink, color) {
      for (let i = 0; i < 12; i++) ink.line([[9.2 + i * 1.45, 11.6 + ((i * 7) % 5) * 1.45], [9.2 + i * 1.45, 47.8 - ((i * 5) % 4) * 1.45]], '#d5dee4', 0.2);
      for (let i = 0; i < 24; i++) ink.line([[7.8 + ((i * 3) % 4) * 1.45, 13 + i * 1.45], [25.2 - ((i * 5) % 4) * 1.45, 13 + i * 1.45]], '#d5dee4', 0.2);
      ink.text('RESET', 5.9, 8, 1.2);
      [['L', 10.7], ['TX', 16.4], ['RX', 18.9]].forEach(([word, y]) => (ink.box(23.4, y - 0.9, 3, 1.8, color), ink.text(word, 26.2, y, 1.2, { align: 'right' })));
      ink.text('ON', 55.6, 16.4, 1.2);
      ink.text('ARDUINO', 36, 35.4, 2.7, { weight: 700 });
      badge(ink, 46, 30.4, 1, 'MINIMA', color);
    },
  });
  m.ports().chip(43.4, 22, 10, 10, { h: 1.4, text: 'RA4M1' }).chip(9, 33, 3, 3, { legs: 0 }).box(4.2, 35.8, 4, 4, 2.6, inductor(), { round: 0.4 });
  spare(m, ICSP);
  debug(m, 61.6, 12.6);
  m.through(PINS, [59.9, 9.4, 63.4, 15.9]);
  m.lamp(27.7, 10.7, '#ffb454', pinIs('D13')).lamp(27.7, 16.4, '#ffb454', never).lamp(27.7, 18.9, '#ffb454', never).lamp(58.5, 16.4, '#5fe08a', always);
  m.grains([4.6, 22.4], [10, 24.4], [10, 26.8], [5, 28.6], [5, 31], [11.8, 36.6, 1], [13.6, 36.6, 1], [9.8, 36.6, 1], [9.6, 14.6], [38.6, 12.6], [41.4, 12.6], [35, 19.4, 1], [35, 23, 1], [51.4, 19.4, 1], [51.4, 23, 1]);
}

function unoWifi(m) {
  arduino(m, {
    color: '#0a3f66', chip: [53.5, 17, 5.6], reset: '#c9ccd1', titles: newTitles('DIGITAL (PWM~)', 51.8, 20.6),
    print(ink, color) {
      ink.text('RESET', 5.9, 8, 1.2);
      [['L', 11], ['TX', 16.5], ['RX', 18.9]].forEach(([word, y]) => ink.text(word, 24.9, y, 1.2, { align: 'right' }));
      ink.text('ON', 62.6, 13.9, 1.2);
      ink.text('ARDUINO', 35.6, 14.6, 2.1, { weight: 700 });
      badge(ink, 31.4, 17.2, 0.62, 'WIFI', color);
      ['OFF', 'GND', 'VRTC'].forEach((word, i) => ink.text(word, 17.78 + i * 2.54, 49, 1.22, { turn: -90, align: 'left' }));
    },
  });
  m.ports().radio(10.2, 31.4, 15.4, 20.4, 'ESP32-S3-MINI-1', 5.4, -90).chip(53.5, 17, 10, 10, { h: 1.4, text: 'RA4M1' });
  m.chip(18.4, 20.1, 3.7, 2.4, { legs: 2 }).chip(26.4, 30.7, 4, 4, { legs: 0 }).box(29.2, 35.7, 4, 4, 2.6, inductor(), { round: 0.4 }).box(26.4, 42.2, 5.5, 4, 1.7).ceramic(9, 20.7, 3, 4.4, 1, '#d9b13a');
  m.many(new RoundedBoxGeometry(1.7, 0.6, 0.85, 1, 0.1).rotateY(0.6), plastic('#f3f0e6'), grid(Array.from({ length: 12 }, (_, i) => 34.1 + i * 2.13), Array.from({ length: 8 }, (_, i) => 26.7 + i * 2.13)), m.top + 0.3); // the LED matrix
  m.box(66.2, 39, 4.4, 6.2, 2.9, plastic('#e8e0cb')).box(68.35, 39, 0.2, 4.6, 1.5, paint('#1a1917', 0.9), { up: m.top + 0.7, round: 0 });
  qwiic(m, [1, 0], m.top + 1.5);
  spare(m, [...ICSP, ...grid([16.26, 18.8, 21.34], [10.16, 12.7])]);
  m.lamp(26.4, 11, '#ffb454', pinIs('D13')).lamp(26.4, 16.5, '#ffb454', never).lamp(26.4, 18.9, '#ffb454', never).lamp(65, 13.9, '#5fe08a', always);
  m.grains([9.4, 14.6, 1], [12.6, 14.6, 1], [12.6, 11, 1], [30, 26.6], [30, 28.6], [23, 29, 1], [23, 32.6, 1], [23, 36.4], [23, 38.4], [44.8, 14, 1], [44.8, 18, 1], [61.6, 18.6, 1], [62.6, 33.4], [66.6, 33.4]);
}

function zero(m) {
  arduino(m, {
    color: '#0a4a6e', chip: [49.1, 20.7, 4.4], reset: '#c9ccd1', titles: newTitles('DIGITAL (PWM~)', 35.1, 30.6),
    print(ink, color) {
      ink.text('RESET', 1.4, 4.3, 1.1, { turn: -90 });
      ink.text('NATIVE USB', 6.6, 14.9, 0.95, { turn: -90 });
      ink.text('PROGRAMMING', 6.6, 31.6, 0.95, { turn: -90 });
      ['RX', 'TX', 'L', 'ON', 'DEBUG'].forEach((word, i) => ink.text(word, 9.8, 19 + i * 2.05, 1.15, { align: 'right' }));
      ink.text('ARDUINO', 36, 13.6, 2.2, { weight: 700 });
      ink.box(42.6, 11.5, 12.4, 4.2, CHALK, 2.1);
      ink.text('ZERO', 48.8, 13.7, 3.3, { color, weight: 700 });
      ink.text('JTAG', 22.9, 13.4, 1);
      rings(ink, grid([64.27, 65.54], [32.8, 34.07, 35.34, 36.61, 37.88]), 0.5);
      ink.text('SWD', 64.9, 39.6, 1.1);
    },
  });
  m.ports().chip(49.1, 20.7, 7, 7, { text: 'SAMD21' }).chip(28.1, 21.9, 7, 7, { legs: 0, text: 'EDBG' });
  debug(m, 22.9, 10.5, true);
  m.through(PINS, [19.1, 9, 25.5, 11.7]);
  m.electrolytic(37.5, 30.9, 3.2, 5.2).electrolytic(54.1, 38.4, 3.2, 5.2).electrolytic(18.8, 44.6, 3.2, 5.2).box(37.6, 39, 5.8, 5.8, 3).rod(37.6, 39, 1.9, 0.2, inductor(), { up: m.top + 2.95 }).regulator(45.5, 38.8, 6.4, 3.6, 1.7);
  m.quartz(28.1, 30.9, 5, 3.2, 1.1).box(53.8, 30, 6, 2, 1.6, gold(), { round: 0.6 }).ceramic(9.6, 10.4, 5.6, 3.2, 0.9, '#d9b13a').ceramic(3.6, 22.4, 5, 3.2, 0.9, '#d9b13a');
  ['#ffb454', '#ffb454', '#ffb454', '#5fe08a', '#5fe08a'].forEach((color, i) => m.lamp(11.6, 19 + i * 2.05, color, [never, never, pinIs('D13'), always, never][i]));
  m.grains([15.4, 12, 1], [15.4, 16, 1], [18, 19.4], [18, 22], [18, 25], [8, 36.4], [11, 36.4], [26.4, 38, 1], [30, 36.4], [30, 41, 1], [41.6, 19.4, 1], [57, 18, 1], [57, 24, 1], [47, 27.4], [50, 27.4]);
}

// Its names are printed on both sides, but those of 12, 4 and 3 with a wrong ~
function micro(m) {
  m.pcb('#0a413c', {
    radius: 0.5, size: 0.95, chip: [8.7, 21.8, 4.4],
    silk(ink) {
      ink.box(4.9, 5.4, 2.3, 7.4, CHALK);
      ink.text('MICRO', 6.05, 9.1, 1.9, { turn: 90, color: '#0a413c', weight: 700 });
      ink.text('ARDUINO', 8.4, 9.1, 1.5, { turn: 90, weight: 700 });
      ink.text('L', 6.4, 14.6, 1);
      ink.text('TX', 10.9, 34.2, 1);
      ink.text('RX', 10.9, 36.2, 1);
      ink.text('SPI', 6.4, 39.6, 1);
      ink.text('RST', 11.2, 39.6, 1);
      grid([5.3, 7.5], [41.6, 43.9, 46.2]).forEach(({ x, y }) => ink.disc(x, y, 0.75, SOLDER));
    },
  }).header();
  m.ports().chip(8.7, 21.8, 6.4, 6.4, { turn: 45, legs: 0, text: 'MEGA32U4' }).push(11.4, 44.4, '#c9ccd1', 5.2);
  m.quartz(12.4, 29.9, 2.5, 3.2, 0.9).ceramic(5.8, 33.4, 2.4, 4, 1.8, '#c08a5a');
  m.lamp(8.6, 14.6, '#ffb454', pinIs('D13')).lamp(12.9, 34.2, '#ffb454', never).lamp(12.9, 36.2, '#ffb454', pinLow('D17'));
  m.grains([5.6, 28.6], [5.6, 30, 0], [9, 28.4, 1], [9.4, 31, 1], [4.8, 16.8], [12.6, 16.4]);
}

function nano(m) {
  m.pcb('#0d3f5c', { size: 1.1, chip: [9, 21, 4.6], silk: (ink) => (ink.text('NANO', 9, 28.4, 1.6, { weight: 700 }), ink.text('RST', 9, 34.1, 1)) }).header();
  m.ports().chip(9, 20.6, 6.2, 6.2, { turn: 45, text: 'MEGA328P' }).push(9, 31.6, '#e8e9ea', 3.6);
  m.lamp(5.6, 36.4, '#ffb454', pinIs('D1')).lamp(7.9, 36.4, '#ffb454', pinIs('D0')).lamp(10.2, 36.4, '#5fe08a', always).lamp(12.5, 36.4, '#ffb454', pinIs('D13'));
  m.grains([5, 13.4, 1], [13, 13.4, 1], [6.2, 27.6], [12, 27.2], [9, 12.6]);
  const icsp = grid([6.46, 9, 11.54], [40.2, 42.74]);
  m.many(STRIP_SHAPE(), plastic(), icsp, m.top + 1.25, null);
  m.many(PIN_SHAPE(7), gold(), icsp, m.top + 2.6, new BoxGeometry(PIN, 7, PIN));
}

// The Feathers with USB-C. Places are from Adafruit's board files. What would lie on the names beside the pins is drawn further in, and the radio module narrower.
function featherC(m) {
  const isS3 = m.part.type === 'feather-esp32-s3';
  m.pcb('#15171b', {
    radius: 2.5, size: 0.95, chip: isS3 ? [11.4, 30, 5] : [11.43, 34.4, 4],
    silk(ink) {
      for (const x of [2.54, 20.32]) (ink.disc(x, 2.54, 2.45, CHALK), ink.disc(x, 2.54, 2.25, PLATE));
      ink.text(isS3 ? '#13' : '13', 17.5, 3.6, 1);
      ink.text(isS3 ? 'Chg' : 'CHG', 5.6, 3.6, 1);
      ink.text(isS3 ? 'Reset' : 'RESET', 6.5, isS3 ? 8.4 : 9.6, 0.95);
      if (isS3) (ink.text('Boot', 5.9, 18.9, 0.95), ink.text('I2C', 11.4, 20.1, 1), ink.text('Neo', 10.4, 29.2, 0.95));
      else {
        ink.line([[3.9, 20.6], [16.8, 20.6], [16.8, 26], [3.9, 26], [3.9, 20.6]], CHALK, 0.14);
        for (const [word, x, y, size, turn] of [['SWD', 5.6, 23.3, 1, 90], ['Adafruit', 11.4, 29.7, 1.3], ['Feather', 16.9, 34, 1.5, 90], ['RP2040', 11.4, 39, 1.1], ['8MB', 10.4, 42, 1], ['BOOTSEL', 15.2, 46.6, 0.95], ['I2C', 8.3, 45.4, 1]]) ink.text(word, x, y, size, { weight: 700, turn });
      }
    },
  }).header();
  m.ports();
  forCell(m, SOCKET());
  m.lamp(17.5, 1.7, '#ff5a5a', pinIs('D13')).lamp(5.5, 1.7, '#ffb454', never).push(isS3 ? 5.7 : 6.4, isS3 ? 10.8 : 11.8, '#1f2125', 3.2);
  if (isS3) {
    m.radio(11.43, 40.6, 13.5, 20.3, 'ESP32-S3-MINI-1', 5.4, 180).push(5.7, 21, '#1f2125', 3.2).rgb(8.1, 29.2, 1.5, 0.7);
    m.box(11.43, 22.35, 6, 2.9, 4.2, SOCKET()).box(11.43, 22.35, 5, 1.7, 0.1, paint('#050506', 0.9), { up: m.top + 4.2, round: 0 }).many(new BoxGeometry(0.3, 3, 0.3), gold(), m.qwiic, m.top + 2.4, null);
    qwiic(m, [0, 0], m.top + 4.2);
    m.chip(9.5, 10.4, 1.4, 2.6, { legs: 2 }).diode(12, 11.5, 1.8, 3.6, 1.1).chip(10.2, 15.5, 1.5, 2.8, { legs: 2 }).chip(16.3, 18.1, 1.5, 2.8, { legs: 2 }).chip(17.3, 22.2, 1.8, 2.6, { legs: 0, h: 0.7 }).chip(5.9, 25.5, 1.5, 2.8, { legs: 2 }).box(11.9, 26.9, 3.2, 1.6, 0.6, plastic('#17181a'));
    m.ceramic(13.1, 15.9, 1.25, 2, 1.1).ceramic(12.9, 18.5, 2, 1.25, 1.1).ceramic(15.9, 28.1, 1.25, 2, 1.1).ceramic(17.6, 28.1, 1.25, 2, 1.1).ceramic(5.9, 17.2, 2, 1.25, 1.1).ceramic(9.4, 12.9, 2, 1.25, 1.1).ceramic(15.4, 21.9, 1.25, 2, 1.1).ceramic(8.5, 26, 1.25, 2, 1.1);
    m.many(new BoxGeometry(0.4, 0.05, 0.6), gold(), grid([15, 15.65, 16.3, 16.95], [24.1, 25.9]), m.top + 0.03, null); // there is no sensor here
    m.grains([8.9, 18.6, 1], [4.7, 28.8, 1], [5.5, 14.2], [5.5, 15.5], [5.7, 6, 1], [8.6, 8.2], [15.9, 15.7], [17.3, 5.2, 1], [6.3, 28.8, 1], [20.2, 5.9]);
    return;
  }
  m.rgb(6, 17.8, 3.4, 1.3).chip(11.43, 34.4, 7, 7, { legs: 0, h: 0.85, text: 'RP2040' }).chip(14, 42, 4, 4, { legs: 0, h: 0.8 }).quartz(16.2, 28.3, 2.5, 2, 0.7);
  m.box(15.3, 49, 4, 3.3, 2, steel()).box(15.3, 51.1, 1.7, 1, 1, plastic('#8b8e94'), { up: m.top + 0.5 }); // the button BOOTSEL, pressed from the edge
  m.box(8.3, 48.2, 6, 4.3, 2.9, SOCKET()).box(8.3, 50.33, 5, 0.1, 1.7, paint('#050506', 0.9), { up: m.top + 0.7, round: 0 });
  qwiic(m, [0, 1], m.top + 1.5);
  m.chip(9.8, 11.4, 1.4, 2.6, { legs: 2 }).diode(12.6, 12, 1.8, 3.6, 1.1).chip(15.5, 18.5, 1.5, 2.8, { legs: 2 }).chip(11, 16.5, 1.5, 2.8, { legs: 2 }).diode(17.3, 43.3, 1.3, 2.4, 0.9);
  m.many(new BoxGeometry(0.76, 0.05, 2.3), gold(), grid([7.76, 9.03, 10.3, 11.57, 12.84], [21.9, 24.7]), m.top + 0.03, null); // for a debugger
  m.ceramic(9.6, 14.2, 2, 1.25, 1.1).ceramic(13.9, 15.3, 1.25, 2, 1.1).ceramic(17, 15.8, 2, 1.25, 1.1).ceramic(7.8, 43.8, 2, 1.25, 1.1);
  m.grains([5, 14.9, 1], [5.7, 5.9, 1], [11.2, 19.2], [13, 45], [17.7, 19.2, 1], [20.2, 5.9], [12.9, 28.4], [12.9, 27.2], [9.5, 27.6], [17.9, 24.2, 1], [18, 28.2, 1], [12.3, 7.7], [9.3, 8.4], [6.1, 8], [17.9, 5.9], [7.7, 39.4], [7.7, 40.9], [7.7, 42.4], [5.5, 38.3, 1], [5.7, 32.4, 1], [16.9, 39.4], [16.1, 45]);
}

// Both Nano 33 have their names on the back only. The radio module is drawn narrower to leave room for them here.
function nano33(m) {
  const iot = m.part.type === 'nano-33-iot';
  m.pcb('#1c3a5e', { radius: 0.6, size: 0.95, chip: iot && [10.2, 22.6, 4], silk: (ink) => ink.text('RST', 8.9, 13.4, 1) }).header();
  m.ports().push(8.9, 11, '#eceded', 3.4).diode(12, 7.8, 2.4, 3.5, 1.1).chip(6.6, 16, 5.2, 2.6, { legs: 0, h: 0.8 });
  m.lamp(3.6, 1.6, '#ffb454', pinIs('D13')).lamp(14.2, 1.6, '#5fe08a', always);
  if (iot) m.chip(10.2, 22.6, 7, 7, { legs: 0, text: 'SAMD21' }).chip(5.9, 9.8, 2.4, 2.4, { legs: 0 }).chip(12.4, 28.4, 2.5, 2, { legs: 0, h: 0.8 }).quartz(5.6, 28.2, 3.2, 1.6, 0.9);
  else m.chip(12, 22, 3.4, 3.6, { legs: 0 }).ceramic(12, 13.6, 2.6, 3.8, 1.8, '#c08a5a').rgb(12.2, 27.2, 1.6, 0.8).box(8.6, 25.6, 2.6, 2.6, 0.5, gold());
  m.box(9.2, 37.2, 8, 14, 0.8, plastic(iot ? '#1a1c1f' : '#1f6a3c'), { round: 0.05 }).box(9.2, 35.4, 7.4, 9.8, 2.2, lid(), { up: m.top + 0.8, round: 0.3 });
  if (iot) m.box(9.2, 42.4, 7.7, 3, 0.9, plastic('#e6e7e8'), { up: m.top + 0.8, round: 0.1 }); // its aerial is a metal sheet
  m.aerial(9.2, 42.3, 8, 3.8);
  m.decal(9.2, 35.4, 6.6, 8.6, m.top + 3, (ink) => (ink.box(0, 0, 6.6, 8.6, CHALK, 0.3), ink.text('u-blox', 3.3, 1.8, 1.3, { color: '#23262b', weight: 700 }), ink.text(iot ? 'NINA-W102' : 'NINA-B306', 3.3, 6.9, 1, { color: '#23262b' })));
  m.grains([6.4, 7, 1], [5.4, 19.6, 1], [5.4, 22.6, 1], [5.4, 25.4, 1]);
}

// Places are from Arduino's 3D model. What would lie on the names beside the pins is drawn further in, and the radio module narrower.
function nanoS3(m) {
  m.pcb('#0c4a63', {
    radius: 0.6, size: 0.86, chip: [10.4, 18, 3],
    silk(ink) {
      for (const [x, y] of [[0.15, 35.58], [15.24, 30.5]]) ink.box(x, y, 2.39, 2.5, CHALK); // ground has a white field there instead of a name
      ink.text('RST', 8.9, 13.1, 0.9);
      for (const [word, y] of [['NANO', 22.1], ['ESP32', 23.5], ['ARDUINO', 25.1]]) ink.text(word, 8.9, y, 1.05, { weight: 700 });
    },
  }).header();
  m.ports().push(8.89, 10.5, '#eceded', 3.5).chip(10.6, 18, 5.6, 5, { legs: 0, h: 0.6 }).diode(11.6, 14.2, 3.2, 1.9, 1.1).chip(9.1, 7.3, 1.3, 2.7, { legs: 2 }).chip(5.5, 14.2, 2, 1.6, { legs: 0, h: 0.8 }).box(6, 17.2, 1.6, 2, 1, inductor()).quartz(7.4, 27, 3.2, 1.6, 0.8);
  m.lamp(3.5, 1.5, '#ffd75e', pinIs('D13')).lamp(14.3, 1.5, '#5fe08a', always).lamp(12.4, 10.6, '#e9eae6', pinsLow('B0', 'B1', 'BLUE'));
  m.box(8.89, 35.9, 8.6, 14.2, 0.6, plastic('#1f6a3c'), { round: 0.05 }).box(8.89, 34.2, 8.2, 10, 1.4, lid(), { up: m.top + 0.6, round: 0.3 }).aerial(8.89, 41.3, 10.4, 3.6);
  m.decal(8.89, 34.2, 7.2, 8.8, m.top + 2, (ink) => (ink.box(0, 0, 7.2, 8.8, CHALK, 0.3), ink.disc(1.5, 1.7, 0.8, '#e02c2c'), ink.text('u-blox', 4.5, 1.7, 1.15, { color: '#23262b', weight: 700 }), ink.text('NORA-W106', 3.6, 7.5, 1, { color: '#23262b' })));
  m.ceramic(12, 7.6, 1.25, 1.9, 1.1).grains([5.3, 9.6], [5.3, 11], [8.5, 15.4, 1], [12, 27], [5.6, 7.4]);
}

// The next two: places are from Arduino's board files, colours and print from its photos. What would lie on the names beside the pins is drawn further in, and the radio module narrower.
const nanoGround = (ink) => [[0.15, 35.58], [15.24, 30.5]].forEach(([x, y]) => ink.box(x, y, 2.39, 2.5, CHALK)); // it has a white field there instead of a name

function nanoEvery(m) {
  m.pcb('#1a4468', {
    radius: 0.6, size: 0.95, chip: [8.9, 31.7, 5],
    silk(ink) {
      nanoGround(ink);
      for (const [word, x, y] of [['RST', 9.2, 13.9], ['TX', 10.5, 24.05], ['RX', 10.5, 25.6]]) ink.text(word, x, y, 0.9);
    },
  }).header();
  m.ports().push(8.89, 11.1, '#eceded', 3.5).chip(8.89, 31.7, 6.1, 6.1, { turn: 45, text: 'MEGA4809' }).chip(9.6, 20.5, 4, 4, { legs: 0, h: 0.85, text: 'SAMD11' }).box(6.8, 16.1, 3.8, 3, 1.6, plastic('#1d1f22'));
  m.diode(12, 7.9, 1.6, 2.8, 1).chip(8.9, 7.2, 1.3, 2.9, { legs: 2, turn: 90 }).chip(6.2, 20.3, 1.4, 1.9, { legs: 2, turn: 90 }).chip(6.2, 38.3, 1.25, 2, { legs: 2, turn: 45, h: 0.8 }).chip(11.6, 38.3, 1.25, 2, { legs: 2, turn: 135, h: 0.8 });
  m.ceramic(5.9, 6.9, 1.25, 2, 1).ceramic(12.1, 14.2, 1.25, 2, 1.1).ceramic(8.9, 41.4, 2, 1.25, 1.1);
  m.lamp(3.3, 1.9, '#ffb454', pinIs('D13')).lamp(14.5, 1.9, '#5fe08a', always).lamp(8.5, 24.05, '#ffb454', never).lamp(8.5, 25.6, '#ffb454', never);
  m.grains([5.7, 10.5], [5.7, 11.8], [5.9, 23.6, 1], [5.9, 25, 1], [12.5, 18.6], [12.5, 20], [8.9, 37.8, 1], [6.6, 40.6, 1], [11.2, 40.6, 1]);
}

function nanoConnect(m) {
  m.pcb('#1f3d5e', { radius: 0.6, size: 0.95, chip: [10, 22.8, 4.6], silk: (ink) => (nanoGround(ink), ink.text('RST', 9, 13, 0.8)) }).header();
  m.ports().push(8.9, 10.5, '#eceded', 3.5).chip(10, 22.8, 6.2, 6.6, { legs: 0, h: 0.85, text: 'RP2040' }).chip(10.4, 16.2, 5.2, 4.8, { legs: 0, h: 0.6 });
  m.box(12, 10.3, 2.2, 3.6, 1, plastic('#22402f')).rod(12, 10.3, 0.45, 0.02, gold(), { up: m.top + 1 }).rod(12, 10.3, 0.2, 0.03, paint('#08090a', 0.9), { up: m.top + 1 }); // the microphone
  m.diode(5.6, 7.7, 1.6, 2.8, 1).chip(9.3, 6.2, 1.3, 2.9, { legs: 2, turn: 90 }).chip(5.8, 13.9, 2, 1.5, { legs: 0, h: 0.8 }).box(6.2, 16.6, 1.8, 1.8, 1, inductor()).chip(5.7, 23.8, 1.8, 2.8, { legs: 0, h: 0.85 }).chip(6.3, 27.2, 2.6, 1.6, { legs: 0, h: 0.6 }).quartz(12, 27.2, 1.2, 1.5, 0.8);
  m.ceramic(7, 9, 1, 1.9, 1).ceramic(5.5, 10.9, 1.6, 0.8, 0.8).ceramic(5.5, 12.1, 1.6, 0.8, 0.8).ceramic(5.7, 18.5, 1.6, 0.8, 0.8).rgb(12.1, 6.6, 1, 0.5);
  m.lamp(3.3, 1.9, '#5fe08a', always).lamp(14.5, 1.9, '#ffb454', pinIs('D13'));
  m.box(8.89, 35.2, 8, 14, 0.8, plastic('#1a1c1f'), { round: 0.05 }).box(8.89, 33.5, 7.4, 9.8, 2, lid(), { up: m.top + 0.8, round: 0.3 }).box(8.89, 40.6, 7.7, 3, 0.9, paint('#e2cdb6', 0.5), { up: m.top + 0.8, round: 0.1 }).aerial(8.89, 40.6, 7.7, 3); // its aerial is a metal sheet
  m.decal(8.89, 33.5, 6.6, 8.6, m.top + 2.8, (ink) => (ink.box(0, 0, 6.6, 8.6, CHALK, 0.3), ink.text('u-blox', 3.3, 1.8, 1.3, { color: '#23262b', weight: 700 }), ink.text('NINA-W102', 3.3, 6.9, 1, { color: '#23262b' })));
  m.grains([5.7, 19.9], [5.7, 21.1], [8.7, 27.2, 1], [10.2, 27.2, 1]);
}

// Places are from Arduino's board file, heights from its 3D model. Here its names are on the front, so the chip is drawn smaller than 10 x 10, and some pieces further in.
function nanoR4(m) {
  m.pcb('#0e2f47', {
    radius: 0.6, size: 0.95, chip: [8.89, 27, 5.2],
    silk(ink) {
      nanoGround(ink);
      rings(ink, [{ x: 3.81, y: 41.89 }, { x: 13.97, y: 41.89 }]); // the second I2C bus. A third hole, for the battery of its clock, would be on the name GND
    },
  }).header();
  m.ports().push(8.89, 10.8, '#eceded', 3.6).chip(8.89, 27, 7.6, 7.6, { h: 1.6, text: 'R7FA4M1' }).quartz(8.3, 35.2, 3.2, 2.5, 0.8, '16.000').chip(12.1, 35.3, 1.3, 2.9, { legs: 2 });
  m.diode(11.4, 13.6, 3, 1.9, 1).chip(8.9, 16.9, 1.3, 2.9, { legs: 2 }).chip(12.1, 16.9, 1.4, 2.9, { legs: 2, turn: 90 }).box(5.8, 16.8, 2.4, 2.1, 1, inductor()).chip(5.5, 13.5, 2, 1.5, { legs: 0, h: 0.85 });
  m.ceramic(5.2, 9.7, 1.6, 0.8, 0.8).ceramic(5.2, 11.1, 1.6, 0.8, 0.8).ceramic(7.3, 13.7, 0.8, 1.6, 0.8).ceramic(8.6, 13.7, 0.8, 1.6, 0.8).ceramic(12.3, 20.3, 1.6, 0.8, 0.8).ceramic(5.2, 20.3, 1.6, 0.8, 0.8, '#3a3d42').ceramic(7.1, 20.3, 1.6, 0.8, 0.8, '#3a3d42');
  m.rgb(12.3, 8.6, 1, 0.5).lamp(3.3, 1.9, '#ffb454', never).lamp(14.5, 1.9, '#5fe08a', always);
  m.box(8.9, 40.3, 6, 4.95, 2.95, plastic('#e8e0cb')).box(8.9, 42.7, 4.8, 0.2, 1.6, paint('#1a1917', 0.9), { up: m.top + 0.7, round: 0 });
  qwiic(m, [0, 1], m.top + 1.5);
  m.grains([5.2, 34.4], [5.2, 35.8], [9, 20.1, 1], [10.3, 20.1, 1]);
}

// Its names are printed on the back only. Some pieces are drawn further in to leave room for them here.
function mkr(m) {
  if (!m.plugged) m.lift(8.6);
  m.pcb('#0c4a63', {
    radius: 1.4, size: 1, chip: [12.9, 26.4, 4.2],
    silk(ink) {
      ink.text('ON', 19, 3.9, 1);
      ink.text('CHRG', 6.1, 3.9, 1);
      ink.text('RST', 12.6, 20.7, 1);
      ink.text('L', 21, 18.6, 1.1);
      ink.text('MKR WiFi 1010', 12.4, 43.4, 1.1, { weight: 700 });
    },
  }).stack();
  m.ports().push(12.6, 17.8, '#eceded', 3.6).chip(12.9, 26.4, 7, 7, { text: 'SAMD21' }).chip(5, 7.8, 4.4, 4.4, { legs: 0 }).box(17.6, 14.2, 4, 4, 2, inductor(), { round: 0.4 });
  m.box(3.5, 15.4, 5.8, 7.9, 5.8, plastic('#e8e0cb')).box(1, 15.4, 1, 6, 3.8, paint('#1a1917', 0.9), { up: m.top + 1, round: 0 }); // for a battery. Its plug comes from the left
  m.plugs.push({ row: m.contacts[0].row, box: [-4.4, 12.4, m.top + 0.4, 0.6, 18.4, m.top + 5.4] });
  for (const s of m.contacts) m.pins.push({ ...s, x: m.boxed ? -1.6 : 0.4, up: m.top + 2.9, way: [-1, 0] });
  m.box(22.6, 9.1, 4.2, 7, 2.9, plastic('#e8e0cb')).box(24.65, 9.1, 0.2, 5.4, 1.5, paint('#1a1917', 0.9), { up: m.top + 0.7, round: 0 }); // for I2C
  m.box(12.2, 52.3, 9, 14.4, 0.8, plastic('#1a1c1f'), { round: 0.05 }).box(12.2, 50, 8.4, 9, 2.2, lid(), { up: m.top + 0.8, round: 0.3 }).box(12.2, 57.2, 8.6, 3.6, 0.9, plastic('#e6e7e8'), { up: m.top + 0.8, round: 0.1 }).aerial(12.2, 57.2, 8.6, 3.6);
  m.decal(12.2, 50, 7.4, 7.8, m.top + 3, (ink) => (ink.box(0, 0, 7.4, 7.8, CHALK, 0.3), ink.text('u-blox', 3.7, 1.8, 1.4, { color: '#23262b', weight: 700 }), ink.text('NINA-W102', 3.7, 6.2, 1.1, { color: '#23262b' })));
  m.chip(13.6, 33.4, 3.5, 1.7, { legs: 0, h: 0.8 }).rgb(12.6, 38.8, 3, 0.8).quartz(7.6, 33.6, 1.7, 3.6, 0.8).chip(9.4, 20.8, 1.5, 2.8, { legs: 2 });
  m.lamp(19, 1.9, '#5fe08a', always).lamp(6.1, 1.9, '#ffb454', never).lamp(23, 18.6, '#ffb454', pinIs('D6'));
  m.grains([10.2, 8, 1], [14, 8, 1], [16, 8, 1], [10.2, 12, 1], [12.4, 12, 1], [8, 38.8, 1], [16.4, 38.8, 1]);
}

// The socket for a battery on a Feather. Its plug comes from the right
function forCell(m, material) {
  const y = (m.contacts[0].y + m.contacts[1].y) / 2;
  m.box(18.55, y, 7.5, 8, 5.6, material).box(22.25, y, 0.2, 5.6, 3.4, paint('#050506', 0.9), { up: m.top + 1.2, round: 0 });
  m.plugs.push({ row: m.contacts[0].row, box: [22.3, y - 3, m.top + 0.4, 27.3, y + 3, m.top + 5.4] });
  for (const s of m.contacts) m.pins.push({ ...s, x: m.boxed ? 24.5 : 22.5, up: m.top + 2.9, way: [1, 0] });
}

function feather(m) {
  m.pcb('#0b52b8', {
    radius: 2.5, size: 0.95, chip: [11.4, 40, 5],
    silk(ink) {
      rings(ink, [{ x: 2.6, y: 48.2 }, { x: 20.3, y: 48.2 }], 1.7);
      ink.text('CHG', 5.6, 4.2, 1);
      ink.text('D3', 17.3, 4.4, 1);
      ink.text('Reset', 7, 8.3, 1);
      ink.text('UserSw', 8.8, 31.2, 0.95, { turn: 90 });
      ink.text('Adafruit', 14, 33.4, 1.5, { weight: 700 });
      ink.text('Conn', 17.5, 47, 0.9);
    },
  }).header();
  m.ports().push(6.8, 11.2, '#1f2125', 3.2).push(6.6, 30, '#1f2125', 3.2);
  forCell(m, plastic('#222428'));
  m.box(11.4, 24.7, 12, 5, 4.6, plastic()).box(11.4, 24.7, 10.8, 3.4, 0.1, paint('#050506', 0.9), { up: m.top + 4.6, round: 0 }).many(new BoxGeometry(0.4, 4, 0.4), gold(), grid([8.86, 10.13, 11.4, 12.67, 13.94], [24.07, 25.34]), m.top + 2.9);
  m.rgb(6.8, 19.2, 3.4, 1.2).claim(new CylinderGeometry(1.2, 1.2, 0.1, 32), 6.8, 19.2, m.top + 1.25);
  m.box(11.4, 42.5, 10.2, 15.4, 0.8, plastic('#1c5fa0'), { round: 0.05 }).box(11.4, 41, 9.4, 10.8, 1.6, lid(), { up: m.top + 0.8, round: 0.3 }).box(11.1, 49, 7.8, 1.2, 0.6, plastic('#17181a'), { up: m.top + 0.8 }).aerial(11.4, 48.3, 10.2, 3.8);
  m.decal(11.4, 41, 8.6, 10, m.top + 2.4, (ink) => (ink.text('MDBT50Q', 4.3, 4.4, 1.3, { color: '#4d5157' }), ink.text('nRF52840', 4.3, 6.4, 1.1, { color: '#6a6e75' })));
  m.chip(9.6, 15.4, 1.5, 2.8, { legs: 2 }).chip(13.4, 19, 1.5, 2.8, { legs: 2 }).chip(10.2, 10.4, 1.4, 2.6, { legs: 2 }).diode(13, 10.6, 1.8, 3, 1.1).quartz(16.2, 29.6, 1.5, 3.2, 0.8);
  m.lamp(5.8, 2.1, '#ffd75e', never).lamp(17.2, 2.4, '#ff5a5a', pinIs('D3')).lamp(17.5, 45.7, '#4b8dff', pinIs('D4'));
  m.grains([13, 15.4, 1], [15.6, 19.4, 1], [10.2, 19.4, 1], [12.4, 30.2, 1], [14, 30.2, 1]);
}

function pico(m) {
  const wireless = m.part.type.endsWith('w');
  m.pcb('#0b5a38', {
    radius: 0.8, size: 1, chip: [10.5, 25.6, 4.6],
    silk: (ink) => ink.text(nameOf(m.part).replace('Raspberry Pi ', ''), 10.5, wireless ? 32.4 : 38.6, 1.7, { weight: 700 }),
  }).header();
  m.ports().chip(10.5, 25.6, 7, 7, { legs: 0, text: m.type.chip }).chip(10.5, 17.4, 4, 3, { legs: 2, h: 0.8 });
  m.push(7.6, 11.6, '#f0f1f2', 3.6).box(13.6, 12.2, 2.6, 2.6, 0.9).box(12.6, 7.6, 2.4, 2.2, 1.2, plastic('#2b2d31')).grains([10.6, 11, 1], [6.4, 17.4, 1], [14.6, 17.4, 1], [6.6, 21.2], [14.4, 21.2]);
  if (wireless) m.box(10.5, 40, 9.2, 9, 1.8, lid(), { round: 0.3 }).aerial(10.5, 46.5, 14, 9); // its data sheet calls this the keep-out area
  else m.quartz(10.5, 34, 3.2, 2.5, 0.8).many(new CylinderGeometry(0.9, 0.9, 0.1, 20), gold(), [7.96, 10.5, 13.04].map((x) => ({ x, y: 47.4 })), m.top + 0.05);
  m.lamp(6.4, 6.6, '#5fe08a', pinIs('GP25'));
}

function esp32(m) {
  m.pcb('#15171a', { size: 1.1, chip: [13.95, 13, 8], silk: (ink) => (ink.text('EN', 7.2, 39.6, 1.2), ink.text('BOOT', 20.7, 39.6, 1.2)) }).header();
  m.radio(13.95, 12.75 - m.type.over[1], 18, 25.5, 'ESP32-WROOM-32').ports().chip(13.95, 33.6, 5, 5, { legs: 0, text: 'CP2102' });
  m.push(7.2, 42.6).push(20.7, 42.6).regulator(8.4, 25.6, 6.5, 3.5, 1.7).lamp(20, 25, '#ff5a5a', always).grains([13.6, 23], [16, 23], [9.4, 32, 1], [18.6, 32, 1], [9.4, 35.4, 1], [18.6, 35.4, 1]);
}

// ESP32 DevKit V1 with 30 pins. Outline and rows are from a drawing in real size by R. Mischianti, the holes are the middle of six models and drawings, and all else is from a straight photo, measured against those
function devkitV1(m) {
  m.pcb('#15171a', { radius: 1.1, size: 1.1, labels: 'on end', chip: [14.1, 17.5, 8], silk: (ink) => (ink.text('EN', 8.7, 48.4, 1.3, { turn: -90 }), ink.text('BOOT', 19.6, 48.2, 1.3, { turn: -90 })) }).header();
  m.radio(14.1, 13.6, 18, 25.5, 'ESP-WROOM-32').ports().chip(20.1, 39.8, 5, 5, { legs: 0, text: 'CP2102' }).regulator(9.6, 39.6, 3.5, 6.5, 1.7, true);
  m.push(5.85, 48.3, '#131416', 3.4, 90).push(22.35, 48.3, '#131416', 3.4, 90).box(7.8, 34.3, 3.5, 2.6, 1.9, plastic('#d98f2b'), { round: 0.15 }).box(6.5, 34.3, 0.6, 2.62, 1.92, plastic('#8a4a12'), { round: 0.1 });
  m.chip(14.4, 34.2, 1.4, 2.8, { legs: 2 }).chip(20.5, 34.2, 1.4, 2.8, { legs: 2 }).lamp(9.5, 30.2, '#ff5a5a', always).lamp(19, 30.2, '#4b8dff', pinIs('GPIO2'));
  m.grains([11.4, 30.2, 1], [12.9, 30.2, 1], [14.4, 30.2, 1], [15.9, 30.2, 1], [17.4, 30.2, 1], [6.9, 29.2], [6.9, 31.2], [22, 29.2], [22, 31.2], [11.7, 34.3, 1], [23.1, 34.3, 1], [13.6, 37.3], [13.6, 39.6], [13.6, 41.9], [6.6, 44.4], [10.2, 44.4], [18.6, 44.4], [22.2, 44.4]);
}

// ESP32-CAM. Its radio module is on the back, between the pins, and the camera lies on the SD slot. The rows are from a seller's drawing, and all else on the front is from a straight photo, measured against those.
// How high the lens stands is not from a drawing: the camera is loose, so that differs
function espCam(m) {
  if (!m.plugged && !m.boxed) m.lift(3.4);
  m.pcb('#131417', {
    radius: 1.8, size: 0.95, labels: 'on end', outside: true,
    silk: (ink) => (ink.text('ESP32-CAM', 13.3, 38.6, 2.5), ink.line([[0.2, 34.6], [26.8, 34.6]], '#3a3d42', 0.12)),
  }).header();
  m.box(13.05, 7.5, 15.3, 14.9, 1.9, steel(), { round: 0.25 }).box(5.2, 4.6, 0.9, 2.2, 0.9, steel(), { round: 0.1 }).box(21, 4.6, 0.9, 2.2, 0.9, steel(), { round: 0.1 });
  m.box(13.65, 24.5, 15.6, 2.6, 1.5, plastic('#17181b'), { round: 0.2 }).box(13.65, 27.2, 17.2, 3.1, 1.3, plastic('#e9e2d8'), { round: 0.15 });
  const lens = m.top + 1.9;
  m.box(13.1, 7.9, 8.2, 8.2, 2.9, plastic('#101113'), { up: lens, round: 0.2 }).rod(13.1, 7.9, 3.75, 2.3, plastic('#141518'), { up: lens + 2.9 }).rod(13.1, 7.9, 1.5, 0.12, paint('#0b1020', 0.06, 0.1), { up: lens + 5.2 });
  m.window({ kind: 'eye', x: 13.1, y: 7.9, r: 4, up: lens + 5.2, sink: 1.4 });
  ribbon(m, 13.5, 17.6, 6.2, 11.4, lens + 0.06);
  m.box(24.9, 30, 3.5, 3.5, 0.9, plastic('#f4f2ea'), { round: 0.1 }).rod(24.9, 30, 1.3, 0.04, paint('#f7c53a', 0.5), { up: m.top + 0.9 }).window({ kind: 'lamp', x: 24.9, y: 30, r: 2.2, up: m.top + 1 });
  const [flash, isOn] = [m.glow(24.9, 30, m.top + 1.4, 24, '#fff3c4'), pinIs('GPIO4')];
  let was = 0;
  m.live((mine, pins) => {
    const now = pins ? seen(isOn(mine, pins)) : 0;
    if (Math.abs(now - was) < 0.02) return false;
    flash((was = now));
    return true;
  });
  m.chip(2.95, 26.4, 1.4, 2.8, { legs: 2 }).chip(25.3, 26, 1.4, 2.8, { legs: 2 }).chip(8, 20.4, 1.4, 2.8, { legs: 2 }).box(5.2, 20.2, 1.5, 2.6, 1.3, plastic('#b98a4a'), { round: 0.12 });
  m.grains([2.3, 29.2, 1], [3.9, 29.2, 1], [7.6, 31.2, 1], [8.9, 31.2, 1], [10.2, 31.2, 1], [11.5, 31.2, 1], [12.8, 31.2, 1], [16, 31.2, 1], [17.6, 17.2, 1], [19.2, 17.2, 1], [22.2, 17.2], [22.2, 18.4], [22.2, 19.6], [18.6, 20.4, 1], [20, 20.4, 1]);
  const high = m.plugged ? 2.4 : 3.2; // a breadboard leaves no more room below it
  onBack(m, 13.5, 27.2, 18, 25.5, 0.8, plastic('#141518'));
  onBack(m, 13.5, 24.2, 16, 17.9, high, lid());
  m.aerial(13.5, 37.2, 18, 6);
  onBack(m, 5.4, 3.6, 3.4, 3.4, 1.8, steel()); // the reset button
  onBack(m, 11.5, 5.4, 6.5, 3.5, 1.7, CHIP()); // its regulator
  onBack(m, 20.5, 6.4, 5.3, 5.3, 1.8, CHIP()); // the PSRAM
}

// The two DevKitC-1 boards have the same plan. The module is drawn narrower to leave room for the names.
function devkit(m, { module, down, keys }) {
  m.pcb('#131518', {
    size: 0.95, chip: [12.7, 16, 7], silk: (ink) => (keys.forEach((name, i) => ink.text(name, [6.6, 18.8][i], down + 12.8, 1.15)), ['UART', 'USB'].forEach((name, i) => ink.text(name, m.type.usb_at[i][1], m.d - 8.6, 1.1)), ink.text('RGB', 12.7, down - 2.9, 1.05)),
  }).header();
  m.radio(12.7, 12.75 - m.type.over[1], 16.4, 25.5, module).ports();
  m.rgb(12.7, down).push(6.6, down + 9.8).push(18.8, down + 9.8).chip(12.7, down + 7.4, 4.4, 4.4, { legs: 0 }).diode(18.4, down - 1.6, 4, 2.6, 1.5);
  m.lamp(7, down - 1.6, '#ff5a5a', always).grains([8, down + 3.4], [17.6, down + 3.4], [12.7, down + 3.4], [9.4, down + 7, 1], [16, down + 7, 1]);
}

// The smaller Espressif boards: the module sticks out over the far edge. The buttons are drawn further in to leave room for the names.
// usb: the print at its sockets, keys: [print, x, y], rgb: [x, y], its print and where that is
function devkitm(m, { module, wide = 13.2, long = 16.6, size, usb = [], keys, rgb, print, ldo, bridge }) {
  const cx = m.w / 2;
  m.pcb('#131518', {
    size, chip: [cx, long - 7.6, wide / 2 - 0.4],
    silk(ink) {
      for (const [name, x, y] of keys) ink.text(name, x, y - 3, 1.1);
      usb.forEach((name, i) => ink.text(name, m.type.usb_at[i][1], m.d - 8.6, 1.1));
      ink.text(...print, 1);
    },
  }).header();
  m.radio(cx, long / 2 - m.type.over[1], wide, long, module, 5).ports();
  for (const [, x, y] of keys) m.push(x, y, '#17181a', 3.2);
  if (ldo) m.claim(new BoxGeometry(7, 0.3, 3), ...ldo, m.top + 0.15).regulator(...ldo, 3.5, 6.5, 1.7);
  return m.rgb(...rgb).chip(...bridge, 5, 5, { legs: 0, text: 'CP2102N' });
}

// The ESP32-C3 DevKitM-1 and the two ESP8684 boards. down: how much further away from the far edge everything behind the module is
const devkitSmall = (module, rgb, down = 0, more = {}) => (m) =>
  devkitm(m, { module, keys: [['Boot', 7, 35.6], ['RST', 18.3, 35.6]], rgb: [17.8, 17.4 + down], print: [rgb, 17.6, 21 + down], ldo: [10.6, 17.4 + down], bridge: [10.3, 25.6 + down], ...more })
    .chip(17.8, 25 + down, 1.4, 2.8, { legs: 2 }).chip(17.8, 29.2 + down, 1.4, 2.8, { legs: 2 }).lamp(6.8, 21.4 + down, '#ff5a5a', always)
    .grains([6.4, 13.6 + down], [6.4, 24.4 + down, 1], [6.4, 27.4 + down, 1], [14.4, 23 + down, 1], [14.4, 27.6 + down, 1], [10.4, 30.4 + down], [13.4, 30.4 + down]);

// The DevKitC-1 boards from 2025 on, with a jumper for measuring the current. All but the module has its place from the near edge. rgb: the pin of its light
function devkitNew(m, { module, rgb, ldo }) {
  const y = m.d - 53.6;
  devkitm(m, { module, wide: 16.4, long: 25.5, size: 0.95, usb: ['UART', 'USB'], keys: [['RESET', 8, y + 41.2], ['BOOT', 17.6, y + 41.2]], rgb: [8, y + 34.4], print: [`RGB@IO${rgb}`, 8.8, y + 31.6], ldo: ldo && [16.6, y + 25.4], bridge: [16, y + 34] });
  return m.box(8, y + 26.4, 5, 6.6, 3.2).box(8, y + 23.4, 3.4, 2.4, 2.4, plastic('#2a2c30'), { up: m.top + 0.6 }).grains([5.8, y + 38, 1], [12.4, y + 31.4, 1], [12.4, y + 34, 1], [12.4, y + 36.6, 1], [12.7, y + 41.2, 1], [12.7, y + 44.6], [12, y + 28.4, 1]);
}

// The sign of Espressif: three waves in a disc
function espressif(ink, x, y, k, ground, color) {
  ink.disc(x, y, 2.3 * k, color);
  for (const r of [1.9, 1.35, 0.8]) (ink.disc(x - 0.5 * k, y + 0.5 * k, r * k, ground), ink.disc(x - 0.7 * k, y + 0.7 * k, (r - 0.28) * k, color));
}

// Its radio module sticks out over the left edge, and there are sockets at the right one, too
function coreBoard(m) {
  const ground = '#131518';
  if (!m.plugged && !m.boxed) m.lift(2.4);
  m.pcb(ground, {
    radius: 3,
    silk(ink) {
      for (const [x, y] of m.holes) ink.disc(x, y, 2.6, PLATE);
      ['ESP32-S31', 'Function-Core Board', 'V1.0'].forEach((line, i) => ink.text(line, 29.4, 11.8 + i * 2.4, 1.7, { align: 'left' }));
      for (const [word, x, y, size, turn] of [['BOOT', 24.7, 11.4, 1.5], ['RST', 24.1, 16.4, 1.5], ['SPK', 2.6, 7, 1.1], ['USB-UART', 25.4, 49.2, 1.3, -90], ['USB-DBG', 50.2, 49.6, 1.3, -90]]) ink.text(word, x, y, size, { turn });
      espressif(ink, 55.6, 49.8, 1.35, ground, PLATE);
    },
  }).header();
  m.radio(9.1, 34.7, 22, 30.2, 'ESP32-S31-WROOM-3', 6, -90).ports();
  network(m, 26.8, 'right', 16);
  m.push(20.3, 11.4, '#17181a', 3.8).push(20.3, 16.4, '#17181a', 3.8);
  m.box(2.2, 12.4, 4.2, 8.4, 4.2, plastic('#ecebe6')).box(0.05, 12.4, 0.2, 6, 2.6, paint('#1a1917', 0.9), { up: m.top + 0.8, round: 0 }); // for a loudspeaker
  m.rgb(2.4, 20.2, 3.5, 1.5).chip(9.6, 18.6, 4, 4, { legs: 0 }).rod(14.7, 18.4, 2.1, 1.1, steel()).rod(14.7, 18.4, 0.35, 0.05, paint('#050506', 0.9), { up: m.top + 1.1 });
  // The room for the parts on its back, from Espressif's drawing of that side
  small(m, [0.8, 10.9, 8.9, 15.1, 1.2], [0.3, 19.1, 5.2, 22.8, 1.1], [7.5, 15.8, 16.3, 21.1, 0.9], [25.3, 19.2, 35.8, 30.2, 1.2], [23, 28.8, 33.8, 33.2, 0.6], [36.8, 21.2, 41.2, 31.3, 0.9], [42.5, 23.7, 45.4, 30.7, 0.7],
    [39.2, 12.5, 47.9, 20.7, 1.9], [33.7, 37.7, 43.9, 41.6, 1.5], [36.8, 48.7, 38.3, 51.7, 0.7], [11.6, 41.1, 25.1, 54.3, 1.7]);
  m.chip(41.6, 27, 6.6, 15, { legs: 2, h: 3.4, text: 'G24P02S' }).chip(30.6, 24, 3.4, 3.4, { legs: 0 }).ceramic(40, 40.6, 2.4, 5, 1.8).ceramic(43.4, 40.6, 2.4, 5, 1.8);
  spare(m, grid([7.4, 9.94], [51.9]));
  m.through(PINS, ...around(grid([7.8, 10.2], [53]))); // there they are in Espressif's photo of the back
  m.box(8.67, 51.9, 4.9, 2.4, 6, plastic(), { up: m.top + 2.5 }).chip(16.6, 49.8, 3, 3, { legs: 0 }).box(13.2, 50, 2.6, 2.6, 1.4, inductor()).lamp(17.4, 53.2, '#ff5a5a', always);
  m.grains([6.4, 16.4, 1], [6.4, 19.6, 1], [9.6, 14.6], [12.4, 14.6], [27, 21, 1], [27, 24, 1], [30, 28, 1], [32, 28, 1], [34.6, 24, 1], [34.6, 27, 1], [21, 49, 1], [23, 49, 1], [21, 52, 1], [31.4, 45], [34, 45], [43.7, 45], [36, 40, 1]);
}

// Its 40 pins, holes and outline are those of a Raspberry Pi, with a wider part at the right
function functionBoard(m) {
  const right = 82.5;
  const later = m.part.type === 'esp32-p4x-function-ev';
  if (!m.plugged && !m.boxed) m.lift(2.4);
  m.pcb('#131518', {
    outline: new Shape([[1.5, 0], [right - 1.5, 0], [right, 1.5], [right, 19], [right + 1.5, 20.5], [m.w - 1.5, 20.5], [m.w, 22], [m.w, m.d - 1.5], [m.w - 1.5, m.d], [1.5, m.d], [0, m.d - 1.5], [0, 1.5]].map(([x, y]) => new Vector2(x, -y))),
    silk(ink) {
      for (const [x, y] of m.holes) ink.disc(x, y, 2.6, PLATE);
      [later ? 'ESP32-P4X' : 'ESP32-P4', 'Function_EV_Board', later ? 'V1.6' : 'V1.5.2'].forEach((line, i) => ink.text(line, 41, 41 + i * 2.7, 1.9, { align: 'left' }));
      for (const [word, x, y, size, turn] of [['RST', 46.2, 15.6, 1.8], ['BOOT', 46.2, 36.8, 1.8], ['MIC', 53.5, 14.3, 1.6], ['OFF', 27.7, 51.6, 1.6], ['ON', 37.3, 51.6, 1.6], ['PROG_C6', 67.7, 11.2, 1], ['SPK', 77.4, 21.6, 1.5], ['MIPI DISPLAY', 7.8, 19.5, 1.4, -90], ['MIPI CAMERA', 4.4, 40.7, 1.4, -90], ['HOST', 10, 58.6, 1.1], ['DEVICE', 25.4, 64.4, 1.1], ['USB Serial/JTAG', 40.4, 64.4, 1.1], ['USB FS', 55.4, 64.4, 1.1]]) ink.text(word, x, y, size, { turn });
      espressif(ink, 36.6, 17.4, 1, '#131518', CHALK);
    },
  }).header();
  m.radio(79.6, 9.6, 13.2, 16.6, 'ESP32-C6-MINI-1', 5, 90).chip(24.1, 32.4, 10.4, 10.4, { legs: 0, text: later ? 'ESP32-P4X' : 'ESP32-P4' }).chip(65.7, 22.5, 3.5, 3.5, { legs: 0 }).chip(67.8, 29.4, 3.2, 4.8, { legs: 2 }).chip(71.4, 48.5, 4.6, 4.6, { legs: 0 }).chip(18, 14, 4.4, 5, { legs: 2 });
  for (const [x, y] of [[4.1, 19.5], [9.5, 40.7]]) m.box(x, y, 3.4, 22, 2.4, plastic('#e8e0cb')).box(x, y, 1.2, 19.4, 0.1, paint('#1a1917', 0.9), { up: m.top + 2.4, round: 0 });
  m.push(46.2, 20.6, '#17181a', 4.6).push(46.2, 31.1, '#17181a', 4.6).rod(53.5, 18, 1.9, 1.2, steel()).rod(53.5, 18, 0.35, 0.05, paint('#050506', 0.9), { up: m.top + 1.2 });
  slider(m, 32.3, 56.6, 13, 6.6);
  m.through(TABS, [25.9, 54.9, 38.7, 58.3]); // its three pins
  spare(m, grid([66.4, 68.94], [3, 5.54, 8.08]));
  m.box(84.5, 26.5, 6, 8, 4.4, plastic('#ecebe6')).box(87.55, 26.5, 0.2, 5.6, 2.8, paint('#1a1917', 0.9), { up: m.top + 0.8, round: 0 });
  m.ports();
  network(m, 73.4);
  m.quartz(34.7, 30.7, 3, 3.4, 0.9).quartz(78.6, 49.6, 3, 3.4, 0.9).diode(61.7, 33.3, 5.4, 2.6, 2).diode(15.2, 56.5, 5.4, 2.6, 2).diode(21.2, 56.5, 5.4, 2.6, 2).chip(32, 44, 1.6, 2.9, { legs: 2 }).chip(51.8, 29.4, 1.6, 2.9, { legs: 2 }).chip(45.7, 56.4, 1.6, 2.9, { legs: 2 });
  m.lamp(50.2, 57, '#ff5a5a', always);
  // On its back, from Espressif's drawing of that side: the slot for the SD card, which reaches over the edge, four transistors, and the room for small parts. The four circles there are only printed
  onBack(m, 81.3, 40.75, 15.8, 14.7, 1.9, steel());
  small(m, [18.9, 19.7, 32.4, 46.3, 0.9], [59.7, 36.9, 63.7, 40.7, 1.1], [57.7, 37.7, 59.6, 39.8, 0.5], [65.1, 32.2, 72, 45.6, 1.7], [65.6, 50.7, 75.2, 59.7, 1.7], [78, 58.2, 79, 60.4, 0.9], [41.5, 37.2, 43.6, 38.3, 0.5],
    [5.7, 31.5, 8.9, 39.8, 1.7], [30, 51.8, 33.1, 54.5, 1.7], [45.3, 61.6, 53.2, 66.2, 1.2], [33.8, 60.5, 42.2, 65.7, 1.2], [20.3, 59.6, 28.6, 65.7, 1.2], [8.2, 59.2, 11.9, 60.3, 1.1]);
  m.grains(...[21, 23, 25, 27, 29].flatMap((x) => [[x, 21, 1], [x, 23.6, 1]]), ...[34, 36, 38, 40].flatMap((y) => [[36.4, y], [38.8, y]]), [22, 41.6, 1], [24, 41.6, 1], [26, 41.6, 1], [61.6, 23, 1], [70, 22, 1], [72, 22, 1], [62, 29, 1], [64, 29, 1], [66, 46, 1], [66, 49, 1], [71, 44, 1], [73, 44, 1], [84, 60.6, 1]);
}

// ---- Raspberry Pi: computers whose header has pins that people count. Places are from the maker's drawing of each board and, where that leaves something out, from its photos. Heights are from the drawings of
// the 3 B and the 5. What is on the back of the larger ones isn't drawn there, so a case leaves as much room below all of it as the slot for the card needs.

// What they all have: the lid over the radio, a large chip, and a card in its slot, because none of them starts without one
function raspberry(m, { soc: [x, y, size, h], radio, aerial, blue, silk, words = [m.type.name, 40, 9.1] }) {
  m.lift(2.4);
  m.pcb('#0d6a3e', { radius: 3, labels: false, chip: [x, y, size / 2], silk: (ink) => (ink.text(words[0], words[1], words[2], 1.7), silk(ink)) }).header();
  socketsOf(m.part).forEach((socket, i) => m.usb(...socket, false, socket[0] !== 'a2' ? undefined : blue && i === 1 ? '#2b63c9' : '#17181b'));
  const mark = (ink) => (ink.text(m.type.chip, size / 2 - 0.4, size * 0.42, size * 0.1, { color: '#5b5e64', font: SANS }), ink.disc(1.2, 1.2, 0.35, '#5b5e64'));
  if (h) m.can(x, y, size, size, h, m.top, 0, mark);
  else m.chip(x, y, size, size, { h: 1.3, legs: 0, text: m.type.chip });
  m.can(...radio, 1.6, m.top).aerial(...aerial);
  if (m.d < 50) return m.box(7.4, 13.1, 11.4, 12, 1.4, steel()).box(-0.3, 13.1, 4, 11, 0.8, plastic('#17181b'), { up: m.top + 0.3, round: 0.1 });
  small(m, [7.5, 7.5, 64, 48.5, 1.6]);
  return onBack(m, 7.4, 28, 12.4, 14, 1.6, steel()).box(-0.2, 28, 3, 11, 0.8, plastic('#17181b'), { up: m.floor - 1.3, round: 0.1 });
}

// A socket for the flat cable of a camera or a display, with the bar at its left edge that holds the cable
const flatCable = (m, x, y, w, d, h, bar = '#26282c') => m.box(x + 0.5, y, w - 1, d - 1.2, h - 0.5, plastic('#dcd6c6')).box(x - w / 2 + 0.7, y, 1.4, d, h, plastic(bar));

// A socket for headphones at the near edge
function headphones(m, x) {
  const end = m.d + 2.5;
  m.box(x, m.d - 6.25, 7, 12.5, 6, plastic(), { round: 0.3 }).trim(new CylinderGeometry(3, 3, 2.5, 32).rotateX(Math.PI / 2), plastic(), x, m.d + 1.25, m.top + 3, 0, 0.3);
  return m.trim(new CylinderGeometry(1.75, 1.75, 0.04, 32).rotateX(Math.PI / 2), hollow(), x, end, m.top + 3, 0, 0).socket({ kind: 'audio', x, y: end, side: 'near', up: m.top + 3, w: 6, h: 6, r: 3 });
}

const overNetwork = (m, y) => spare(m, grid([60.23, 62.77], [y - 1.27, y + 1.27])); // four pins for a board that takes its power from the network cable

function pi3(m) {
  raspberry(m, {
    soc: [27, 24.5, 14, 1.6], radio: [11.9, 13.2, 10.5, 13.2], aerial: [1.4, 8.1, 2.8, 3.8],
    silk(ink) {
      for (const [word, x, y, turn] of [['PWR IN', 10.6, 49.6], ['HDMI', 32, 43.4], ['DISPLAY', 7.2, 29, -90], ['CAMERA', 42.2, 43.5, -90], ['A/V', 48.4, 52.4, -90], ['USB', 75, 17.9], ['USB', 75, 35.9], ['ETHERNET', 77, 55]]) ink.text(word, x, y, 1.2, { turn });
      rings(ink, [{ x: 60.2, y: 16 }, { x: 62.8, y: 16 }]);
    },
  }).usb('hdmi', 32, 57.4, 'near');
  network(m, 45.7, 'right', 21.4, 2);
  headphones(m, 53.5);
  overNetwork(m, 9.6);
  flatCable(m, 3.5, 28, 4, 22.4, 5.5);
  flatCable(m, 45.5, 44.5, 4, 22.4, 5.5);
  m.chip(62.1, 28.4, 9, 9, { legs: 0, text: 'LAN7515' }).chip(12.9, 41.2, 5, 5, { legs: 0, text: 'MXL7704' }).box(8.3, 41, 2.6, 3, 1.4, inductor()).box(17.6, 41, 2.6, 3, 1.4, inductor()).diode(18.6, 52.2, 3.6, 5.4, 2.3).ceramic(51.4, 20, 4, 1.9, 1.6);
  m.lamp(1, 44.6, '#5fe08a', never).lamp(1, 48, '#ff5a5a', always);
  m.grains([40, 17], [42.6, 17], [40, 20, 1], [45.6, 15], [47.6, 22, 1], [44, 26], [41, 29], [56.6, 9.6, 1], [54, 9.6, 1], [8.6, 36.8], [13, 36.8], [17.4, 36.8], [8.6, 46.2], [17.4, 46.2], [54.6, 37, 1], [57, 37, 1], [59.4, 37, 1], [30, 36.6, 1], [33, 36.6, 1], [36, 36.6, 1]);
}

function pi4(m) {
  raspberry(m, {
    soc: [29.3, 23.5, 15, 1.6], radio: [12, 13.4, 10.4, 12.6], aerial: [2.7, 12.5, 5.4, 11], blue: true,
    silk(ink) {
      for (const [word, x, y, turn] of [['POWER IN', 17.2, 52, -90], ['HDMI0', 21, 52.4, -90], ['HDMI1', 34.2, 52.4, -90], ['DISPLAY', 7.4, 26.4, -90], ['CAMERA', 43.2, 43.6, -90], ['A/V', 49.7, 52.4, -90], ['RUN', 9.5, 33.7], ['GLOBAL_EN', 15, 33.7], ['ETHERNET', 76, 1.3], ['USB 3', 75, 37.9], ['USB 2', 75, 55]]) ink.text(word, x, y, 1.1, { turn });
      rings(ink, [9.47, 12.01, 14.55].map((x) => ({ x, y: 35.5 })));
    },
  }).usb('micro-hdmi', 26, 57.5, 'near').usb('micro-hdmi', 39.5, 57.5, 'near');
  network(m, 10.26, 'right', 21.3, 3);
  headphones(m, 54);
  overNetwork(m, 9.65);
  flatCable(m, 3.5, 28, 4, 22.4, 5.5);
  flatCable(m, 47, 44.5, 4, 22.4, 5.5);
  m.chip(44.8, 23.5, 11.5, 15, { legs: 0, text: 'LPDDR4' }).chip(58.5, 18, 6, 6, { legs: 0, text: 'BCM54213' }).chip(59.5, 32, 8, 8, { legs: 0, text: 'VL805' }).chip(9.9, 43.8, 5, 5, { legs: 0, text: 'MXL7704' });
  m.box(67.7, 22.6, 4.3, 7.3, 2.8, plastic('#1d1e21')).box(14.9, 39.9, 4, 4, 1.8, inductor()).box(5.5, 46.8, 2, 2.5, 1.4, inductor()).box(14.1, 46.8, 2, 2.5, 1.4, inductor()).diode(20, 47.5, 3.6, 4.4, 2.3).quartz(61.5, 38.8, 3, 2.2, 0.8);
  m.lamp(1, 44.4, '#5fe08a', never).lamp(1, 48.6, '#ff5a5a', always);
  m.grains([50.5, 13.6], [54, 13.6], [52.4, 23.6, 1], [52.4, 26.4, 1], [57, 24.4, 1], [59.4, 24.4, 1], [36.6, 33.6], [30, 33.6], [33, 33.6], [8.6, 39.4], [19, 41, 1], [21.4, 41, 1], [56.6, 39.6, 1], [54.2, 39.6, 1], [58.6, 42.6], [62, 42.6], [66, 42.7, 1], [32.6, 49, 1], [32.6, 52, 1], [18.6, 9], [20.6, 12, 1]);
}

function pi5(m) {
  raspberry(m, {
    soc: [33.1, 33.2, 17, 1.8], radio: [12.4, 13.7, 10.5, 13.1], aerial: [2.7, 13, 5.4, 11], blue: true, words: [m.type.name, 33, 9.2],
    silk(ink) {
      for (const [word, x, y, turn] of [['HDMI0', 24.6, 47.6], ['HDMI1', 38.8, 47.6], ['BAT', 19, 48.6], ['UART', 32.3, 49.4], ['PCIe', 5.6, 26, -90], ['CAM/DISP 1', 46, 46, -90], ['CAM/DISP 0', 52.4, 46, -90], ['PoE', 61.5, 42.7], ['FAN', 64, 4, -90], ['USB 2', 75, 17.9], ['USB 3', 75, 35.7], ['ETHERNET', 77, 55]]) ink.text(word, x, y, 1.1, { turn });
      for (const [x, y] of [[3.5, 46.5], [61.5, 9.5]]) ink.disc(x, y, 1.5, '#07080a'); // two holes for a cooler
    },
  }).usb('micro-hdmi', 25.8, 57.7, 'near').usb('micro-hdmi', 39.2, 57.7, 'near');
  network(m, 45.8, 'right', 21.2, 3);
  overNetwork(m, 46.5);
  const brown = '#7a5c42';
  flatCable(m, 48.7, 47.5, 3, 15.5, 4.1, brown);
  flatCable(m, 55, 47.5, 3, 15.5, 4.1, brown);
  flatCable(m, 2.7, 26, 3, 10.5, 4.1, brown);
  for (const [x, y, w, d] of [[19, 51.2, 4, 2.9], [32.3, 52.1, 5.3, 3.2], [66.7, 4, 3, 6]]) m.box(x, y, w, d, 4.3, plastic('#ece7da')).box(x, y, w - 0.9, d - 0.9, 0.05, hollow(), { up: m.top + 4.3, round: 0 }); // for the battery of its clock, its serial port and a fan
  m.box(1.6, 37.6, 2.6, 4.5, 3.2, steel()).box(0, 37.6, 0.8, 2, 1.9, plastic(), { up: m.top + 0.7 }); // POWER
  m.chip(33.15, 16.95, 14.5, 10.1, { legs: 0, text: 'LPDDR4X' }).chip(58.4, 21, 12, 12, { legs: 0, text: 'RP1' }).chip(64, 32.5, 6, 6, { turn: 45, legs: 0, text: 'BCM54213' }).chip(11.2, 40.8, 6, 6, { legs: 0, text: 'DA9091' });
  m.box(67.5, 12, 4.3, 7.3, 2.8, plastic('#1d1e21')).ceramic(6.6, 34, 2, 2.8, 1.4).ceramic(9.1, 34, 2, 2.8, 1.4).ceramic(13.3, 34, 2, 2.8, 1.4).ceramic(15.8, 34, 2, 2.8, 1.4).quartz(61, 38.6, 2, 2.6, 0.8);
  for (const [x, y] of [[5.4, 38.7], [5.4, 42.1], [17, 38.7], [17, 42.1], [8.3, 46.6], [11.8, 46.6], [14.3, 46.6]]) m.box(x, y, 1.9, 1.3, 1, inductor());
  m.lamp(1, 42.7, '#5fe08a', always);
  m.grains([20.6, 24, 1], [20.6, 28, 1], [45, 24, 1], [45, 28, 1], [45, 33, 1], [49, 31], [52, 34], [43, 44.6, 1], [54, 29.6], [57.4, 29.6], [47.6, 13, 1], [49.6, 13, 1], [57.6, 8, 1], [21, 43, 1]);
}

function piZero(m) {
  raspberry(m, {
    soc: [27.35, 15.95, 15], radio: [43.8, 16.4, 12.2, 12.2], aerial: [29.3, 27.3, 10, 5.4], words: ['GPIO', 38.7, 7.3],
    silk(ink) {
      for (const [word, x, y, turn] of [['HDMI', 19.6, 26.6, -90], ['USB', 36.6, 24.4], ['PWR IN', 49, 26.2, -90], ['CAMERA', 60.4, 15, -90]]) ink.text(word, x, y, 1.1, { turn });
    },
  }).usb('mini-hdmi', 12.4, 30.6, 'near');
  m.box(63.2, 15, 3.4, 16.2, 2, plastic('#ecebe6')).box(65.6, 15, 1.4, 15.8, 1.2, plastic('#1b1c1f'), { up: m.top + 0.3 }); // for a camera
  m.chip(55.5, 16.5, 3, 4, { legs: 2, h: 0.8 }).box(52.9, 22.1, 4, 4, 1.8, inductor()).box(57.1, 12.8, 2.5, 2, 1, inductor()).quartz(15, 13.8, 2.4, 3.3, 0.8).diode(21.7, 26.8, 1.8, 2.8, 1.1);
  m.lamp(60.2, 22.1, '#5fe08a', never);
  m.grains([14.6, 9, 1], [16.6, 9, 1], [18, 12, 1], [18, 15, 1], [18, 18, 1], [51.6, 9], [54.6, 9], [52, 12.6, 1], [52, 16.6, 1], [57.6, 20.4, 1], [59.4, 17.6, 1], [47.6, 26.8, 1], [30.6, 25.2], [34, 25.2], [4.6, 21.4], [7.6, 21.4]);
}

// Its USB plug is part of the circuit board: a tongue at the far edge with four contacts on its front. In a case that goes through the wall, so it counts as a socket. Places are from the board file of its maker
function digispark(m) {
  const [[kind, x, tip, side]] = socketsOf(m.part);
  const [mask, wide] = ['#15171a', 12];
  m.pcb(mask, { radius: 0.3, size: 1.05, chip: [14.9, 8.3, 3.4], silk: (ink) => (ink.text('Digispark', 14.4, 1.6, 1.15, { weight: 700 }), ink.text('PWR', 1.9, 12.3, 0.8)) }).header();
  const tongue = (high, material, up) => m.trim(new BoxGeometry(wide, high, -tip), material, x, tip / 2, up, 0, 0);
  tongue(m.thick - 0.1, edgeOf(), m.floor + m.thick / 2);
  for (const up of [m.floor + 0.03, m.top - 0.03]) tongue(0.06, paint(mask, 0.36), up);
  for (const [at, w, long] of [[-3.5, 1.5, 7.5], [-1, 1, 6.5], [1, 1, 6.5], [3.5, 1.5, 7.5]]) m.trim(new BoxGeometry(w, 0.05, long), gold(), x + at, -0.45 - long / 2, m.top + 0.02, 0, 0);
  m.box(8.9, 6.9, 6.4, 6, 2.3, plastic(EPOXY)).box(8.9, 3.3, 5.2, 1.2, 0.5, steel()).chip(15.2, 8.3, 5.3, 5.3, { h: 1.7, turn: 90, legs: 2, text: 'ATTINY85' });
  m.lamp(2, 10.7, '#5fe08a', always).lamp(11.8, 11.9, '#ff5a5a', pinIs('P1')).grains([8.3, 11.4], [6, 11.4, 1], [14, 3.6], [16.8, 3.6]);
  m.socket({ kind, x, y: tip, side, up: m.floor + m.thick / 2, w: wide, h: m.thick, r: 0.2 });
}

// All XIAO boards have the same outline, lid and USB socket. Their names are on the back only, so the lid is drawn narrower to leave room for them here.
function xiao(m) {
  const print = (...words) => (ink) => words.forEach(([word, x, y]) => ink.text(word, x, y, 0.95));
  const socket = (x, y) => m.box(x, y, 2.6, 2.6, 0.4, plastic('#e3e5e7'), { round: 0.1 }).rod(x, y, 1, 1, gold()).trim(new CylinderGeometry(0.72, 0.72, 0.02, 24), hollow(), x, y, m.top + 1, 0, 0).trim(new CylinderGeometry(0.22, 0.22, 0.5, 12), gold(), x, y, m.top + 0.8); // of an aerial
  const own = {
    'xiao-esp32-c6': [print(['R', 1.5, 0.95], ['B', 16.3, 0.95]), () => (socket(4.9, 19.65), m.box(11.7, 19.5, 5.2, 1.8, 1, plastic('#8d8a86')).aerial(11.7, 19.5, 5.2, 1.8).push(3.4, 0.9, '#eceded', 2.1).push(14.4, 0.9, '#eceded', 2.1).lamp(3.6, 4.2, '#ff5a5a', never).lamp(14.2, 4.2, '#ffb454', pinLow('GPIO15')))],
    'xiao-esp32-s3': [print(['R', 1.5, 0.95], ['B', 16.3, 0.95]), () => (socket(4.9, 19.65), m.box(11, 19.6, 7, 2.3, 1).push(3.4, 0.9, '#2a2c30', 2.1).push(14.4, 0.9, '#2a2c30', 2.1).lamp(3.6, 4.2, '#ff5a5a', never).lamp(14.2, 4.2, '#ffb454', pinLow('GPIO21')))],
    'xiao-esp32-c3': [print(['B', 1.9, 19.9], ['R', 15.9, 19.9]), () => (socket(8.9, 19.5), m.push(4.6, 19.6, '#eceded', 2.6).push(13.2, 19.6, '#eceded', 2.6).lamp(14.5, 0.9, '#ff5a5a', never))],
    'xiao-esp32-c5': [print(), () => (socket(8.9, 19.5), m.push(4.6, 19.6, '#eceded', 2.6).push(13.2, 19.6, '#eceded', 2.6).lamp(3.3, 1.2, '#ff5a5a', never).lamp(14.5, 1.2, '#ffb454', pinLow('GPIO27')))],
    'xiao-nrf52840': [print(), () => m.push(3.4, 0.9, '#eceded', 2.1).box(6.4, 19.6, 3.2, 1.6, 1, plastic('#2f6fd0')).aerial(6.4, 19.6, 3.2, 1.6).box(14.2, 4.2, 1.5, 1.2, 0.6, plastic('#e9eae6')).lamp(14.5, 0.9, '#ff5a5a', never)],
    'xiao-ch32x035': [print(['R', 1.5, 19.9], ['B', 16.3, 19.9]), () => m.push(4.7, 19.5, '#eceded', 2.6).push(12.8, 19.5, '#eceded', 2.6).box(8.75, 19.5, 2, 2, 0.8, plastic('#f1f1ee')).lamp(3.1, 1.5, '#ff5a5a', never).lamp(14.7, 1.5, '#5fe08a', pinLow('LED'))],
    'xiao-samd21': [print(['RST', 2.9, 0.95]), () => (m.many(new CylinderGeometry(0.5, 0.5, 0.05, 24), gold(), grid([3.7], [2.5, 4.4]), m.top + 0.03, null), m.lamp(14.2, 4.2, '#5fe08a', always).lamp(14.5, 1, '#ffb454', never))], // two bare pads are its reset
    'xiao-rp2040': [print(['R', 1.5, 19.9], ['B', 16.3, 19.9]), () => m.push(4.8, 19.5, '#1f2125', 2.6).push(13, 19.5, '#1f2125', 2.6).rgb(8.9, 19.5, 2, 0.8).lamp(14.2, 4.2, '#ff5a5a', always).lamp(14.5, 1, '#e8ecf0', pinsLow('RED', 'GREEN', 'BLUE'))],
    'xiao-rp2350': [print(['R', 1.5, 19.9], ['B', 16.3, 19.9]), () => m.can(8.9, 19.2, 3.2, 3.2, 1.8, m.top).push(4.5, 19.7, '#1f2125', 2.1).push(13.3, 19.7, '#1f2125', 2.1).rgb(14.5, 1.1, 1.5, 0.6).lamp(3.3, 1.2, '#ffb454', pinLow('LED'))],
    'xiao-nrf54l15': [print(), () => (socket(4.5, 19.35), m.box(13, 19.7, 5.2, 2, 1.1, plastic('#8d8a86')).aerial(13, 19.7, 5.2, 2).push(6.1, 16, '#17181b', 2.6).push(11.7, 16, '#17181b', 2.6).lamp(2.9, 1.1, '#ff5a5a', never).lamp(14.9, 1.1, '#5fe08a', never))],
  }[m.part.type];
  const edges = (ink) => m.spots.forEach(({ x, y }) => ink.box(x < m.w / 2 ? -1 : x, y - 0.8, 1 + m.w - Math.max(x, m.w - x), 1.6, PLATE)); // its pins are half holes, too
  m.pcb('#121417', { radius: 2, size: 0.82, silk: (ink) => (edges(ink), own[0](ink)) }).header().back();
  for (const { x, y } of m.spots) m.trim(new BoxGeometry(0.06, m.thick - 0.3, 1.3), gold(), x < m.w / 2 ? 0 : m.w, y, m.floor + m.thick / 2, 0, 0.2);
  const isShort = m.part.type === 'xiao-nrf54l15'; // its buttons are below the lid and not beside the USB socket
  m.ports().can(8.9, isShort ? 9.9 : 12.4, 8.4, isShort ? 8.4 : 11.2, 1.8, m.top, 0, (ink) => {
    const color = '#4a4d53';
    ink.text('seeed', 3.8, 1.5, 1.7, { color, font: SANS, weight: 700 });
    ink.text('studio', 3.8, 2.75, 0.8, { color, font: SANS });
    ink.text(nameOf(m.part).replace('ESP32-', 'ESP32'), 3.8, 4.3, 0.86, { color, font: SANS });
    if (!['CH32X035', 'RP2040', 'RP2350', 'ATSAMD21G18'].includes(m.type.chip)) ink.text(`FCC ID: Z4T-XIAO${m.type.chip.replaceAll('-', '')}`, 3.8, 5.4, 0.47, { color, font: SANS, weight: 500 });
    if (isShort) return;
    ink.text('CE', 5.6, 7.7, 1.2, { color, font: SANS, weight: 500 });
    squares(ink, 1.2, 6.5, 0.2, 13, m.part.type, color);
  });
  own[1]();
}

function cores3(m) {
  m.box(27, 27, 54, 54, 14.6, paint('#2a2c30', 0.55), { up: 0.6, round: 3.2 });
  m.top = 15.2;
  m.box(27, 27, 50.4, 50.4, 0.7, paint('#060708', 0.16), { up: 14.8, round: 0.3 });
  m.screen(27, 21.6, 40.8, 30.6, 15.5, { sharp: false });
  m.decal(27, 45.6, 40, 8, 15.5, (ink) => (ink.text('CORE S3', 20, 4, 2.2, { color: '#5b6067' })));
  m.rod(27, 3.6, 0.9, 0.15, paint('#1c2430', 0.1), { up: 15.42 });
  for (const [x, y, w, d, color] of [[53.6, 36, 1.4, 10.6, '#b3262e'], [30, 53.6, 10.6, 1.4, '#3a3d42'], [18, 53.6, 10.6, 1.4, '#2f6fb5']]) {
    m.box(x, y, w, d, 6, plastic(color), { up: 4.4, round: 0.3 });
    m.box(x + (w < d ? 0.4 : 0), y + (w < d ? 0 : 0.4), w < d ? 1 : 8.6, w < d ? 8.6 : 1, 4, paint('#040405', 0.9), { up: 5.4, round: 0.1 });
  }
  for (const s of m.spots) {
    const way = s.x === 54 ? [1, 0] : [0, 1];
    m.box(s.x, s.y, way[0] ? 2 : 0.6, way[1] ? 2 : 0.6, 0.6, gold(), { up: 7.1, round: 0 });
    m.pins.push({ ...s, up: 7.4, way });
  }
}

function bluepill(m) {
  m.pcb('#12468f', {
    size: 1.1, outside: true, chip: [11.45, 25.5, 4.8], silk: (ink) => (ink.text('BLUE PILL', 11.45, 17.4, 1.5, { weight: 700 }), ink.text('PC13', 7.4, 47, 1), ink.text('PWR', 15.5, 47, 1)),
  }).header();
  m.ports().chip(11.45, 25.5, 7, 7, { turn: 45, text: 'STM32F103' }).crystal(11.45, 34.6).push(11.45, 40, '#e8e9ea', 3.4);
  spare(m, grid([8.91, 11.45, 13.99], [10.6, 13.14]));
  m.box(10.18, 10.6, 4.9, 2.4, 6, plastic('#e0b52c'), { up: m.top + 2.5 }).box(10.18, 13.14, 4.9, 2.4, 6, plastic('#e0b52c'), { up: m.top + 2.5 });
  m.lamp(7.4, 45, '#5fe08a', pinLow('PC13')).lamp(15.5, 45, '#ff5a5a', always).grains([7.6, 20], [15.4, 20], [7.6, 31.6, 1], [15.4, 31, 1]);
  const swd = [7.64, 10.18, 12.72, 15.26];
  for (const x of swd) m.box(x, m.d + 2.4, PIN, 7, PIN, gold(), { up: m.top + 1, round: 0 });
  m.box(11.45, m.d - 1.4, 10.1, 2.4, 2.4);
}

function blackpill(m) {
  m.pcb('#131518', {
    size: 0.95, chip: [10.4, 26.3, 4.6],
    silk(ink) {
      ink.text('BOOT0', 7.9, 18.1, 0.95);
      ink.text('NRST', 12.9, 18.1, 0.95);
      ink.text('KEY', 8.5, 38.3, 0.95);
      ink.text('PWR', 9.3, 43.7, 0.9);
      ink.text('C13', 11.5, 43.7, 0.9);
      ink.text('SWD', 10.4, 48, 1.1);
    },
  }).header();
  m.ports().chip(10.4, 26.3, 7, 7, { turn: 45, legs: 0, text: 'F411' });
  m.push(7.9, 15.1, '#e8e9ea', 3.6).push(12.9, 15.1, '#e8e9ea', 3.6).push(8.5, 41, '#e8e9ea', 3.6);
  m.quartz(13, 35.6, 3.2, 2.5, 0.8).box(8.7, 35.4, 3.2, 1.5, 0.8, plastic('#d9dbdd'), { round: 0.2 }).chip(12.6, 41.3, 1.6, 2.9, { legs: 2 });
  m.lamp(7.4, 43.7, '#ff5a5a', always).lamp(13.4, 43.7, '#4b8dff', pinLow('PC13')).grains([7.2, 20.2], [13.6, 20.2], [6.6, 32.4, 1], [14.6, 31.6, 1], [15, 11.2, 1]);
  m.many(new CylinderGeometry(0.7, 0.7, 0.1, 20), gold(), grid([6.59, 9.13, 11.67, 14.21], [45.8]), m.top + 0.05);
}

// The photo in UM1472 shows only solder on this side of its two long headers, so their pins point down. The small parts on its back are where the drawing there shows them: first the solder bridges, then the ends of
// other pins
function discovery(m) {
  m.pcb('#0f6b41', {
    radius: 0.6, chip: [32.7, 48.6, 8.4],
    silk(ink) {
      ink.text('STM32F4 DISCOVERY', 32.8, 27.6, 1.9, { weight: 700 });
      ink.text('SWD', 3.4, 17.7, 1.7, { turn: -90 });
      ink.text('COM', 20.4, 7.5, 1.1);
      ink.text('PWR', 38.6, 12.4, 1.1);
      ink.text('Idd', 17.6, 47, 1.3);
      ink.text('User', 21, 70.4, 1.5);
      ink.text('Reset', 45, 70.4, 1.5);
    },
  }).header();
  spare(m, [...grid([6.33], [11.3, 13.84, 16.38, 18.92, 21.46, 24]), ...grid([17.6], [41.4, 43.94]), ...grid([47.3], [16.95, 19.49, 22.03, 24.57])]);
  for (const [x, y] of [[17.6, 42.67], [47.3, 18.22], [47.3, 23.3]]) m.box(x, y, 2.4, 4.9, 6, plastic(), { up: m.top + 2.5 });
  m.ports().chip(31.3, 19.9, 7, 7, { text: 'ST-LINK' }).chip(32.7, 48.6, 14, 14, { text: 'STM32F407' });
  small(m, [53.9, 15.9, 57.3, 26.6, 0.6], [38.2, 15.8, 41.6, 26.6, 0.6], [32.3, 20.3, 36.3, 26.9, 0.6], [32.9, 26.3, 38.3, 34.2, 0.6], [29.2, 26.3, 30.4, 28.5, 0.6], [21.6, 25.4, 22.9, 27.6, 0.6], [13.1, 42.1, 14.5, 44.3, 0.6],
    [44.8, 44.3, 46.2, 46.4, 0.6], [19, 47.8, 20.4, 50, 0.6], [18.2, 58.2, 19.5, 60.4, 0.6]);
  small(m, [58.7, 2.3, 60.7, 6.9, 1.5], [5.3, 2.3, 7.3, 6.9, 1.5], [5.3, 10.3, 7.3, 25, 1.5], [46.3, 15.9, 48.3, 25.5, 1.5], [19.3, 14.5, 20.9, 21.1, 1.5], [27.3, 32.5, 33.9, 34.1, 1.5], [16.6, 40.2, 18.6, 44.8, 1.5],
    [15.2, 86.4, 17.9, 94.5, 1.5], [17.4, 94.2, 20, 96.6, 1.5], [31.8, 93.4, 42, 96.5, 1.5]);
  m.crystal(20.2, 17.9, 90).crystal(30.6, 33.3).chip(33.5, 65.9, 3, 5, { legs: 0, h: 0.9 }).chip(27.05, 76.7, 5, 5).quartz(47.5, 88.4, 3.8, 4.7, 1.1);
  for (const [x, color] of [[21, '#2f7fd0'], [45, '#1d1e21']]) m.box(x, 65.2, 6.2, 6.2, 3.4).rod(x, 65.2, 1.9, 1.6, plastic(color), { up: m.top + 3.35 });
  m.box(19.55, 90.2, 8.4, 15.4, 7, plastic(), { round: 0.3 }).solid(new CylinderGeometry(3.3, 3.3, 3.6, 32).rotateX(Math.PI / 2), plastic(), 19.55, 99.6, m.top + 3.6).socket({ kind: 'audio', x: 19.55, y: 101.4, side: 'near', up: m.top + 3.6, w: 6.6, h: 6.6, r: 3.3 }); // headphones
  m.lamp(33.5, 61.7, '#ff9838', pinIs('PD13')).lamp(29.4, 65.9, '#5fe08a', pinIs('PD12')).lamp(37.65, 65.9, '#ff5a5a', pinIs('PD14')).lamp(33.5, 70.1, '#4b8dff', pinIs('PD15'));
  m.lamp(16.5, 7.5, '#ff5a5a', always).lamp(41.6, 12.4, '#ff5a5a', always);
  m.grains([25, 9, 1], [27, 9, 1], [40, 9, 1], [44, 9], [24.4, 14, 1], [38.4, 18, 1], [38.4, 22, 1], [22, 30.4], [40, 30.6], [43, 33.4, 1], [20, 53.6], [20, 56], [45, 47, 1], [47, 47, 1], [45, 53, 1], [36, 76, 1], [38, 76, 1], [41, 79, 1], [30, 84], [33, 84], [44, 74.6]);
}

const GREEN = '#0d7038';

function ch32v003(m) {
  m.pcb(GREEN, {
    radius: 0.6, size: 1.1, edge: 4, chip: [19.6, 29.5, 3.6],
    silk(ink) {
      ink.text('OFF ON', 7.5, 8.9, 1.2);
      ink.text('RST', 32.1, 8.4, 1.2);
      ink.text('LED2', 36.4, 9.8, 1.1);
      ink.text('LED1', 36.4, 15.2, 1.1);
      ink.text('PWR', 20.8, 17, 1.1, { turn: -90 });
      ink.text(m.type.chip, 28.6, 42.8, 1.5);
    },
  }).header();
  slider(m, 7.5, 5.1, 8.6, 3.8);
  m.through(TABS, [1.4, 3.6, 13.6, 6.6]);
  m.ports().box(32.1, 5.1, 6.1, 3.65, 2.2, steel()).box(32.1, 5.1, 2.6, 1.5, 0.6, plastic('#e6dc9a'), { up: m.top + 2.1 }).chip(19.6, 29.5, 4.4, 6.5, { legs: 2, text: 'V003' });
  m.quartz(17.9, 36.2, 3.2, 2.5, 0.8).ceramic(9, 13.4, 3.4, 2.2, 1.7, '#c08a5a').chip(8.8, 16.9, 1.4, 2.8, { legs: 2 }).box(10.3, 10.6, 1.8, 1, 0.7, plastic('#3a6b4c'));
  m.lamp(33.3, 11.5, '#4b8dff', never).lamp(33.3, 13.6, '#4b8dff', never).lamp(18.3, 17, '#ff5a5a', always); // dark until a wire joins them to a pin
  m.grains([19.4, 11.4, 1], [21, 11.4, 1], [28.2, 9.6], [28.2, 11.5], [28.2, 13.6], [14.6, 17, 1], [16.4, 17, 1], [13.6, 30.6, 1], [15.2, 30.6, 1], [21.6, 36.2, 1], [15.6, 39.6, 1], [17.4, 39.6, 1], [19.2, 39.6, 1]);
}

function ch32v203(m) {
  m.pcb(GREEN, {
    radius: 1.6, size: 1, chip: [18.1, 28.2, 4.4],
    silk(ink) {
      rings(ink, [{ x: 4, y: 8.7 }], 2.4);
      ink.text('GND', 4, 4.8, 1.1);
      ink.text('OFF ON', 33.8, 5.9, 1.1);
      ['D1', 'D2', 'D3'].forEach((word, i) => ink.text(word, 44.2, 7.8 + i * 2.4, 0.9));
      ink.text('RST', 41.9, 48.6, 1.1);
      ink.text(m.type.chip, 25, 37.8, 1.3);
    },
  }).header();
  slider(m, 33.8, 2.7, 8.6, 3.6);
  m.through(TABS, [27.7, 1.2, 39.9, 4.2], [28.7, 22.7, 31.7, 30.6]); // that switch and the crystal
  m.ports().push(41.9, 51.8, '#17181a', 4).chip(18.1, 28.2, 7, 7, { text: 'V203' });
  m.crystal(29.6, 25.1, 90).quartz(29.6, 34, 1.5, 3.2, 0.8).chip(29.5, 13.4, 1.4, 2.8, { legs: 2 }).ceramic(26.6, 15.4, 2.2, 3.2, 1.6, '#c08a5a').box(30.9, 7.8, 1.8, 1, 0.7, plastic('#3a6b4c'));
  m.lamp(41.6, 7.8, '#ff5a5a', always).lamp(41.6, 10.2, '#4b8dff', never).lamp(41.6, 12.6, '#4b8dff', never);
  m.grains([37.4, 7.8], [37.4, 10.2], [37.4, 12.6], [24.6, 22.4, 1], [24.6, 25.4, 1], [24.6, 28.4, 1], [24.6, 31.4, 1], [15, 34.8], [18, 34.8], [38, 46.6, 1], [15.4, 21.4], [21, 21.4]);
}

// The far part is a programmer of its own, joined by two bridges. Next to the sockets the outer pins carry the same names.
function ch32v307(m) {
  const logo = PLATE;
  m.pcb('#17181b', {
    radius: 0.8, size: 1, edge: 5, labels: 'all', chip: [37, 57.7, 8.4],
    silk(ink) {
      for (const [from, to] of [[0, 16.2], [20.8, 53.8], [56.8, m.w]]) ink.box(from, 19.8, to - from, 0.8, '#000000');
      ['TX_0', 'RX_0', '3V3', 'GND', 'DIO0', 'CLK0'].forEach((word, i) => ink.text(word, 10.6, 3.33 + i * 2.54, 1, { align: 'left' }));
      for (const [word, x, y, size] of [['OFF', 60.6, 6.4, 1], ['ON', 65.6, 6.4, 1], ['IAP', 54.6, 3.9, 1.1], ['PWR', 45, 12, 1.1], ['CON', 45, 15.2, 1.1], ['USER', 28.8, 30.2, 1.4], ['RESET', 45.3, 30.2, 1.4], ['LED1', 33.6, 32.4, 1.1], ['LED2', 33.6, 34.6, 1.1], ['PWR', 15.4, 92, 1.1]]) ink.text(word, x, y, size);
      ink.text('WCH', 65, 11.6, 4.4, { color: logo, weight: 700 });
      ink.text('http://wch.cn', 65, 16.8, 1.3, { color: logo });
      ink.text('CH32F&Vx0xV-R1-1v1', 64.4, 22.6, 1);
    },
  }).sockets();
  spare(m, grid([5.22, 7.76], [3.33, 5.87, 8.41, 10.95, 13.49, 16.03]));
  for (let i = 0; i < 6; i++) m.box(6.49, 3.33 + i * 2.54, 4.9, 2.4, 6, plastic(), { up: m.top + 2.5 }); // jumpers
  slider(m, 64.9, 3.2, 8.6, 3.6);
  m.through(TABS, [58.8, 1.7, 71, 4.7], [23.8, 22, 33.6, 29.5], [40.4, 22, 50.2, 29.5]); // that switch and the two buttons
  m.ports().push(51.1, 3.9, '#17181a', 3.6).chip(24.6, 9.6, 4.4, 6.5, { legs: 2, text: 'LINK' }).chip(37, 57.7, 14, 14, { text: 'CH32V307' });
  for (const x of [28.8, 45.3]) m.box(x, 25.8, 6.2, 6.2, 3.4, steel()).rod(x, 25.8, 1.8, 1.5, plastic('#5d6066'), { up: m.top + 3.35 });
  network(m, 37);
  m.box(35.7, 43, 3.2, 2.5, 0.8, gold()).box(43, 43.6, 3.2, 1.5, 0.8, steel()).claim(new BoxGeometry(3, 0.3, 1.6), 22.3, 80.6, m.top + 0.15).regulator(22.3, 83.6, 6.5, 3.5, 1.7).ceramic(20.6, 90.2, 2.4, 3.2, 1.8, '#c08a5a').ceramic(24, 90.2, 2.4, 3.2, 1.8, '#c08a5a').quartz(14.9, 13.6, 2.4, 3.2, 0.8);
  m.lamp(48.4, 12, '#ff5a5a', always).lamp(48.4, 15.2, '#4b8dff', never).lamp(37.7, 32.4, '#4b8dff', never).lamp(37.7, 34.6, '#4b8dff', never).lamp(15.4, 90, '#ff5a5a', always);
  m.grains([18, 5.4], [18, 7.4], [18, 9.4], [18, 11.4], [30, 6, 1], [31.6, 6, 1], [40.6, 15, 1], [52, 11.6], [52, 15], [35, 38.6, 1], [37, 38.6, 1], [44, 39, 1], [46, 39, 1], [26.6, 48.4], [48.6, 48.4], [26.6, 66.8], [48.4, 67.4], [31, 76.6, 1], [34, 76.6, 1], [41, 76.6, 1], [44, 76.6, 1], [49.6, 90, 1], [58.6, 88, 1]);
}

// Both Nordic boards. The big chip is their debugger. The rows of holes outside the sockets carry the same pins.
function nordic(m) {
  const old = m.part.type === 'nrf52840-dk';
  const { keys, leds, nfc, flash } = old
    ? { keys: [[13.9, 105.8], [13.9, 116], [4.6, 105.8], [4.6, 116]], leds: [[54.6, 111.4], [54.6, 117.7], [50.2, 111.4], [50.2, 117.7]], nfc: 124.8, flash: 113.8 }
    : { keys: [[13.9, 110.6], [13.9, 120.8], [4.6, 110.6], [4.6, 120.8]], leds: [[57.2, 124.5], [57.2, 129.7], [52.8, 124.5], [52.8, 129.7]], nfc: 102.6, flash: 116 };
  const lights = old ? [13, 14, 15, 16] : [28, 29, 30, 31];
  const up = (from, n) => Array.from({ length: n }, (_, i) => from + i * 2.54);
  const [low, chin] = [m.d - 2.8, [10, 12.7, 43, 45.8]];
  if (!m.plugged && !m.boxed) m.lift(5.2);
  m.pcb('#0f4590', {
    size: 1.1,
    outline: new Shape([[0, 0], [m.w, 0], [m.w, low - 1], [m.w - 1, low], [chin[3], low], [chin[2], m.d], [chin[1], m.d], [chin[0], low], [0, low]].map(([x, y]) => new Vector2(x, -y))),
    silk(ink) {
      rings(ink, [...grid([1.27, 3.81], [...up(27.94, 8), ...up(50.8, 6)]), ...grid([59.69, 62.23], [...up(18.8, 10), ...up(45.72, 8), ...up(68.58, 8)])], 0.8);
      ink.frame(27.9, 105, 19.4, 22.4, CHALK);
      for (let i = 0; i < 10; i++) for (const x of [33.2, 37.2]) ink.box(x, 73.4 + i * 1.27, 2.2, 0.75, SOLDER);
      for (const [word, x, y, size, turn] of [
        ['Power', 3.4, 12, 1.1], ['VEXT', 8.2, 20.6, 1.1, 90], ['nRF power source', 35, 23, 1, -90], ['TRACE', 41, 79.2, 1.2, 90], ['(ARDUINO D0)', 45.4, 63.5, 0.95], ['(A0)', 16.2, 50.8, 1], ['Debug out', 58.6, 7.2, 1], ['nRF USB', ...(old ? [7, 90.2] : [56.2, 109.2]), 1.2, 90],
        [old ? 'IF BOOT/RESET' : 'RESET', 9.4, old ? 78 : 74.4, 1.1, 90], ['NFC', 10.6, nfc, 1.2, 90], ['Debug in', ...(old ? [27.9, 88.2] : [59.1, 100.8]), 1], ['NORDIC', 33.6, 130, 2.6], ['SEMICONDUCTOR', 33.6, 132.2, 0.9], ['www.nordicsemi.com', 28.4, 135.2, 1.15],
      ]) ink.text(word, x, y, size, { turn, weight: size > 2 ? 700 : 600 });
      keys.forEach(([x, y], i) => ink.text(`Button ${i + 1}`, x + 4.6, y, 1.2, { turn: 90 }));
      leds.forEach(([x, y], i) => ink.text(`LED${i + 1}`, x, y + 1.9, 1));
      ink.text(m.type.name.replace(' ', '-'), 1.4, old ? 131.4 : 130.6, 1.7, { align: 'left', weight: 700 });
    },
  }).sockets();
  spare(m, [...grid([45.72], up(18.8, 12)), ...grid([30.48, 33.02, 35.56], [63.63, 66.17])]);
  m.ports();
  // On its back is only the holder for a coin cell, says Nordic's list of parts. Its place is from there, too, and its size from the drawing of KLS
  onBack(m, 31.8, old ? 11.6 : 12.8, 28.55, 16, 5.2, plastic('#ecebe6'));
  slider(m, 5.3, 6.2, 3.8, 9, '#eceded');
  slider(m, 38.4, 23, 3.4, 9.6, '#eceded');
  slider(m, ...(old ? [58.2, 104.2, 3.4, 8.6] : [5.4, 88.8, 3.4, 5.4]), '#eceded');
  m.box(4.2, 20.4, 4.2, 4, 2, plastic('#c8742c')).box(13, 3, 4.6, 5, 3.6, plastic('#ecebe6'));
  for (const x of [20, 43.4, 51]) m.box(x, 7.4, 4.9, 2.4, 2.6).box(x - 1.27, 3.4, PIN, 8, PIN, gold(), { up: m.top + 1, round: 0 }).box(x + 1.27, 3.4, PIN, 8, PIN, gold(), { up: m.top + 1, round: 0 }); // they lie on the board
  debug(m, 58.6, 4.4, true);
  debug(m, ...(old ? [27.9, 83] : [59.1, 96.6]));
  for (const [x, y] of [...keys, [4.8, old ? 78 : 74.4]]) m.box(x, y, 6.2, 6.2, 2.6, steel()).rod(x, y, 1.75, 1.2, plastic(), { up: m.top + 2.55 });
  m.chip(25.6, 43.6, 14, 14, { h: 1.4, text: 'DEBUGGER' }).chip(37.6, 115.4, 7, 7, { legs: 0, h: 0.9, text: m.type.chip }).chip(22.4, flash, 4, 5.4, { legs: 2, h: 0.8 }).box(7.2, nfc, 4, 4.4, 1.8, plastic('#ecebe6')).rod(38.3, 127.4, 1.1, 1.4, gold());
  leds.forEach(([x, y], i) => m.lamp(x, y, '#5fe08a', pinLow(`P0.${lights[i]}`)));
  m.lamp(20.2, 32.6, '#5fe08a', always);
  m.grains(...[20, 24, 28, 32].flatMap((y) => [[14, y, 1], [16.4, y, 1]]), [24, 13], [27, 13], [30, 13], [24, 16], [27, 16], [41.6, 34, 1], [41.6, 38, 1], [36, 34, 1], [36, 47, 1], [15.4, 60, 1], [17.4, 60, 1], [20, 70, 1], [22, 70, 1], [20, 76, 1], [44, 72, 1], [46, 72, 1], [31, 110], [31, 112], [31, 118], [44, 110, 1], [44, 114, 1], [44, 118, 1], [36, 122], [39, 122]);
}

// The outer pins of a large Nucleo go through the board, and ST says that it also fits on a breadboard with them, but not how long they are. In a model by PCBKit they end 7.2 mm below it, so here they have 8.
// Their places are from the drawings in UM1724 and UM2505
function morpho(m) {
  const outer = grid([3.25, 5.79, 64.21, 66.75], Array.from({ length: 19 }, (_, i) => 31.74 + i * 2.54));
  spare(m, outer);
  m.many(PIN_SHAPE(8), gold(), outer, m.floor - 4);
  m.many(JOINT_SHAPE(), tin(), outer, m.floor, null, true);
}

// The small parts on its back are where the drawing in UM1724 shows them: first the solder bridges, then the ends of other pins
function nucleo(m) {
  if (!m.plugged && !m.boxed) m.lift(8);
  m.pcb('#e6e8ea', {
    radius: 2, chip: [35, 55, 7], print: '#1d2f7a',
    silk(ink) {
      ink.text('NUCLEO', 35, 70, 4, { color: '#1d2f7a', weight: 700 });
      ink.text(m.type.chip.replace('STM32', ''), 35, 74.6, 3, { color: '#1d2f7a' });
      ink.text('USER', 25.6, 34, 1.3, { color: '#1d2f7a' });
      ink.text('RESET', 43.6, 34, 1.3, { color: '#1d2f7a' });
      for (const [x, w] of [[0, 14], [19, 32], [56, 14]]) ink.box(x, 24, w, 0.9, '#0a0b0c');
    },
  }).sockets();
  morpho(m);
  small(m, [17.7, 1.7, 20.5, 10.9, 0.6], [24, 1.7, 26.9, 10.9, 0.6], [18.3, 14.5, 21.1, 15.9, 0.6], [34.9, 18.1, 40, 21.2, 0.6], [45.1, 16.9, 46.4, 20, 0.6], [17.7, 32.3, 20.5, 33.7, 0.6], [46.2, 43.7, 49.1, 61, 0.6],
    [41.7, 43.7, 45.3, 63.5, 0.6], [38.1, 50.7, 39.5, 53.4, 0.6], [42.3, 65.3, 45.3, 73.1, 0.6], [26, 46.3, 31.1, 49, 0.6], [30.5, 62.2, 35.8, 70.6, 0.6], [21.5, 63.4, 24.3, 70.6, 0.6]);
  small(m, [2.2, 2.7, 4.2, 7.3, 1.5], [65.7, 2.7, 67.7, 7.3, 1.5], [7.4, 7.8, 9.4, 22.6, 1.5], [11.2, 18.6, 13.2, 23.2, 1.5], [2.2, 18.1, 4.2, 22.6, 1.5], [21.3, 1.5, 23.3, 11, 1.5], [24.6, 13.1, 26.2, 19.9, 1.5],
    [32.1, 1.5, 36.7, 3.5, 1.5], [42.2, 33.8, 49.3, 35.8, 1.5], [32.1, 40.3, 36.7, 42.3, 1.5], [27.2, 72.2, 33.9, 73.8, 1.5]);
  m.ports().chip(33, 13.6, 7, 7, { text: 'ST-LINK' }).chip(35, 55, 10, 10, { turn: 45, text: 'STM32' });
  m.box(25.6, 29.4, 6, 6, 3.4, steel()).rod(25.6, 29.4, 2.2, 1.4, plastic('#1f63c6'), { up: m.top + 3.3 }).box(43.6, 29.4, 6, 6, 3.4, steel()).rod(43.6, 29.4, 2.2, 1.4, plastic(), { up: m.top + 3.3 });
  m.lamp(52, 30, '#5fe08a', pinIs('D13')).lamp(60, 6, '#ff5a5a', always).regulator(46, 15, 5, 3.4, 1.5).grains([26, 10, 1], [26, 14, 1], [40, 18], [28, 46], [42, 46], [28, 64], [42, 64], [30, 48.4, 1]);
}

// Those with an STM32G4. Places are from the drawing and the photos in UM2505. On the back are only solder bridges and the ends of pins
function nucleoG4(m) {
  const shunt = (x, y, w, d) => m.box(x, y, w, d, 6, plastic(), { up: m.top + 2.5 });
  if (!m.plugged && !m.boxed) m.lift(8);
  m.pcb('#eceef1', {
    radius: 2, chip: [32.5, 58.6, 7], print: '#1c4a94',
    silk(ink) {
      const color = '#1c4a94';
      rings(ink, grid([11.2, 13.74, 16.28, 18.82], [2.3]));
      for (const [word, x, y, size] of [['USER', 26.8, 33.8, 1.3], ['RESET', 43.3, 33.8, 1.3], ['DEBUG', 10.4, 24, 1.1], ['IDD', 30.6, 43.8, 1.1], ['VREF', 42.5, 39.2, 1.2], ['BOOT0', 18.2, 63.3, 1.1], ['COM', 58.9, 6.6, 1], ['5V_CHGR', 64.2, 13.9, 1], ['E5V', 64.2, 16.4, 1], ['5V_VIN', 64.2, 19, 1], ['5V_STLK', 64.2, 21.5, 1]]) ink.text(word, x, y, size, { color });
      ink.box(27.2, 72.4, 25.6, 5.4, CHALK);
      ink.frame(27.2, 72.4, 25.6, 5.4, color);
      ink.text(m.type.name.replace('STM32 ', '').replace(' ', '-').toUpperCase(), 40, 75.1, 2, { color: '#23262b', weight: 700 });
    },
  }).sockets();
  morpho(m);
  spare(m, [...grid([3.25, 66.75], [3.8, 6.34]), ...grid([24.7, 27.24], [2.3]), ...grid([56.5, 59.04], [13.9, 16.44, 18.98, 21.52]), ...grid([10.87], [31.8, 34.34]), ...grid([33.1, 35.64, 39.9, 42.44, 44.98], [41.4]), ...grid([18.2], [58.3, 60.84])]);
  shunt(57.77, 21.52, 5, 2.4); // it takes its 5 V from USB
  shunt(10.87, 33.07, 2.4, 5);
  shunt(34.37, 41.4, 5, 2.4);
  shunt(43.71, 41.4, 5, 2.4);
  m.box(10.4, 16.4, 4.6, 12.4, 2).many(new BoxGeometry(0.4, 4.6, 0.4), gold(), grid([9.77, 11.03], Array.from({ length: 7 }, (_, i) => 12.59 + i * 1.27)), m.top + 2.4);
  m.ports().chip(29.7, 14, 10, 10, { legs: 0, h: 1.2, text: 'STLINK-V3E' }).chip(32.5, 58.6, 10, 10, { text: m.type.chip }).regulator(22.8, 39, 3.6, 6.7).chip(32.7, 37.4, 3, 3, { legs: 0, h: 0.9 });
  m.box(26.8, 29.1, 6, 6, 3.4, steel()).rod(26.8, 29.1, 2.2, 1.4, plastic('#1f63c6'), { up: m.top + 3.3 }).box(43.3, 29.1, 6, 6, 3.4, steel()).rod(43.3, 29.1, 2.2, 1.4, plastic(), { up: m.top + 3.3 });
  m.rgb(58.9, 3.8, 2.8, 1.2).lamp(36.4, 29.9, '#5fe08a', pinIs('D13')).lamp(62.4, 11.3, '#5fe08a', always).lamp(47.4, 2.7, '#ff5a5a', never);
  m.quartz(29.6, 23, 2.5, 2, 0.8, '25.000').quartz(28.1, 69.1, 3.2, 1.5, 0.8, '32.768').quartz(34.5, 69, 2, 2.5, 0.8, '24.000').ceramic(21.7, 9.7, 3.2, 1.7, 1.6).ceramic(40.2, 12.7, 3.2, 1.7, 1.6);
  for (const [x, y, turn] of [[46.4, 61.8, 0], [51.5, 58.8, 0], [48, 37.1, 0], [48.1, 10, 90], [46, 19.7, 90], [16.1, 7.6, 0], [18.4, 14.5, 0]]) m.chip(x, y, 1.4, 2.8, { legs: 2, turn });
  for (const y of [16.8, 18.7, 20.7]) m.diode(49.8, y, 2.6, 1.4, 1);
  m.grains([15.3, 14.4, 1], [15.3, 17.2, 1], [22.4, 12.4], [22.4, 15], [22.4, 17.6], [36.6, 13], [36.6, 16], [36.6, 18.8], [24.4, 21], [26.8, 21.2, 1], [33.4, 21, 1], [36.4, 27.2, 1], [33.8, 26.6, 1], [33.8, 29.4, 1], [17.4, 37, 1], [20.5, 44], [36.4, 37.8, 1], [24, 55.6], [24, 64], [25.2, 67], [38, 67.6], [43.4, 54.4, 1], [43.4, 57.4, 1], [46.6, 57.2], [46.6, 59.2], [49.2, 62], [51.6, 62.6], [50.8, 36.8, 1], [50.8, 39.4, 1]);
  small(m, [52, 28, 54.5, 42, 0.6], [47, 27.5, 49.5, 30.5, 0.6], [12.8, 36, 15.2, 39.5, 0.6], [13.5, 43, 16, 48, 0.6], [37, 35, 39.5, 39.5, 0.6], [17, 42, 25, 46.5, 0.6], [47.2, 52.5, 49.7, 57.5, 0.6], [41.8, 51.5, 45.4, 56.5, 0.6], [33, 50, 40, 69, 0.6], [24, 62, 33, 69, 0.6],
    [21, 50.5, 24.8, 56, 0.6], [26.3, 57, 31, 60, 0.6], [20, 58, 24, 68.5, 0.6], [14.5, 73.5, 22, 80.5, 0.6], [52.5, 66.5, 55, 71.5, 0.6]);
  small(m, [55.2, 12.6, 60.3, 22.8, 1.5], [23.4, 1, 28.5, 3.6, 1.5], [2, 2.5, 4.5, 7.6, 1.5], [65.5, 2.5, 68, 7.6, 1.5], [9.6, 30.5, 12.1, 35.6, 1.5], [31.8, 40.1, 46.3, 42.7, 1.5], [16.9, 57, 19.5, 62.1, 1.5], [31, 0.3, 39, 4.5, 1]);
}

// The small ones go where a Nano was, and their pins come soldered on. Places are from the drawing in UM1956 and from ST's photos in UM2397. On the older one the names are turned by 90 degrees, and on the newer one the solder
// of the pins hides them. Here they are beside the pins and upright, so some pieces are further in or missing
function nucleo32(m) {
  const isNew = m.part.type === 'nucleo-g431kb';
  m.pcb('#eceef1', {
    radius: 0.3, size: 0.92, chip: isNew ? [9.27, 35.3, 5.4] : [9.29, 31.6, 4], print: '#1c4a94',
    silk(ink) {
      const color = '#1c4a94';
      rings(ink, [...grid([16.87], [1.44, 3.98, 6.52]), { x: 14.33, y: 3.98 }, ...(isNew ? [] : [{ x: 14.33, y: 6.52 }])]);
      ink.text('NUCLEO', 9.27, isNew ? 24 : 26, 1.9, { color, weight: 700 });
      ink.text(m.type.chip.replace('STM32', ''), 9.27, isNew ? 26.4 : 28, 1.4, { color });
      ink.text('RESET', 9.27, isNew ? 43 : 45.5, 0.9, { color });
    },
  }).header();
  m.ports().rgb(1.85, 3.6, 2.7, 1.2);
  m.box(9.3, 48.35, 7.6, 3.5, 1.7, steel()).box(9.3, 50.6, 2.1, 1.2, 1.1, plastic('#7a4a36'), { up: m.top + 0.3 }); // its key sticks out
  if (isNew) {
    m.chip(9.27, 35.3, 7, 7, { text: 'STM32G431' }).chip(1.9, 48, 1.3, 2.9, { legs: 2 }).quartz(6.4, 14.9, 2, 2.5, 0.8, '25.000').quartz(7.4, 45.1, 1.6, 2, 0.8, '24.000');
    m.lamp(11, 45.5, '#5fe08a', pinIs('D13')).lamp(14.4, 47.7, '#5fe08a', always).lamp(4.3, 48, '#ff5a5a', never);
    m.grains([6.1, 7.2], [5.9, 9.2], [8, 9.6, 1], [5.4, 11.4, 1], [12.9, 8.9, 1], [11.5, 8.9, 1], [8.3, 12.2], [10.4, 12.2], [12.5, 12.2], [10.4, 15.7], [12.5, 15.7], [12.7, 21.6], [10.6, 28.9], [12.7, 28.9], [5.8, 29.3], [7.9, 29.3], [5.9, 41.4], [12.9, 42.4, 1], [5.4, 43.6, 1]);
    for (const [x, y, w, d, h] of [[9.34, 12.8, 10, 10, 1.2], [10.3, 38.3, 6.5, 3.5, 1.8], [10.1, 45.9, 2.7, 5.3, 2.2], [13.4, 46.9, 3, 3, 0.9], [10.4, 24.4, 2.9, 1.6, 1.1], [6.8, 30.5, 2.9, 1.6, 1.1]]) onBack(m, x, y, w, d, h, CHIP());
    onBack(m, 4.9, 47, 2.6, 6.2, 3, plastic());
  } else {
    m.diode(6.8, 6, 3.6, 1.6, 1).diode(6.8, 8, 3.6, 1.6, 1).chip(10.8, 9.7, 1.4, 2.8, { legs: 2, turn: 90 }).chip(9.34, 18.5, 3.9, 4.9, { legs: 2, turn: 90 }).chip(9.29, 31.6, 5, 5, { legs: 0, h: 0.6, text: 'L432KC' }).chip(12, 42.3, 3, 3, { legs: 0, h: 0.9 }).quartz(7.3, 41.4, 3.2, 1.5, 0.8, '32.768');
    m.lamp(14.35, 47.9, '#5fe08a', pinIs('D13')).lamp(4.43, 47.9, '#ff5a5a', always);
    m.grains(...[5.4, 6.9, 8.4, 9.9, 11.4, 12.9].flatMap((x) => [[x, 13.3, 1], [x, 38.8, 1]]), ...[5.4, 13.1].flatMap((x) => [[x, 17, 1], [x, 20.2, 1], [x, 23.6, 1]]), [7.2, 23.6, 1], [11.6, 23.6, 1], [13.1, 9.9, 1], [11.6, 6.4, 1], [6.1, 43.5], [8.5, 43.5]);
    for (const [x, y, w, d, h] of [[9.27, 16.8, 7, 7, 1.6], [11.8, 32.6, 4.5, 3, 2], [10.9, 38.5, 6.7, 3.6, 1.8], [5.9, 44.9, 4.7, 2.6, 2.2], [9.8, 23.9, 3.4, 2.6, 0.9]]) onBack(m, x, y, w, d, h, CHIP());
    onBack(m, 14, 46.7, 2.6, 5, 3, plastic());
  }
}

// A battery at the socket on the back of a board: its wires leave the plug at (x, y). On a desk nobody sees that, so there they come out from under an edge, from (u, v) on, that way
function battery(m, x, y, [u, v, way], contacts = m.contacts) {
  const [a, b] = contacts;
  contacts.forEach((s, i) => {
    const side = i - 0.5;
    const at = m.boxed ? { x: x + side * (b.x - a.x), y: y + side * (b.y - a.y), way: [0, 0] } : { x: u + (way[0] ? 0 : 2 * side), y: v + (way[0] ? 2 * side : 0), way };
    m.pins.push({ ...s, ...at, up: m.floor - 0.9, low: true });
  });
}

// Something on the back of a board. A case keeps batteries away from it
const onBack = (m, x, y, w, d, h, material) => m.box(x, y, w, d, h, material, { up: m.floor - h });
const SOCKET = () => plastic('#e3dcc8');
// Such a socket for a cable also carries the board, where nothing else does. The post for it ends a bit lower, because its height isn't that exact
const socketOnBack = (m, x, y, w, d, high) => (m.feet.push([x, y, high + 0.2]), onBack(m, x, y, w, d, high, SOCKET()));
const CHIP = () => paint(EPOXY, 0.58);
const CLEAR = () => paint('#e6eef1', 0.08, 0, { transparent: true, opacity: 0.38 }); // plastic that one can look through
// The room for small parts there, which are too small to draw: [x0, y0, x1, y1, how high]
const small = (m, ...areas) => areas.forEach(([x0, y0, x1, y1, h]) => m.claim(new BoxGeometry(x1 - x0, h, y1 - y0), (x0 + x1) / 2, (y0 + y1) / 2, m.floor - h / 2));

// The Cheap Yellow Display. Its radio and its sockets are on the back, so it lies on them. Places are from the maker's picture of that side. The heights of the buttons and of the socket for a loudspeaker are
// from a CAD model of its users, and the others from data sheets
function cyd(m) {
  m.lift(5);
  m.pcb('#dfa51c', { radius: 3, labels: false });
  m.box(42.95, 25, 69.2, 49.6, 3.2, paint('#c9ccd1', 0.34, 0.7), { round: 0.3 }).box(42.55, 25, 66.4, 46.8, 0.4, paint('#07080a', 0.16), { up: m.top + 3.1, round: 0.1 });
  m.screen(40.15, 25, 57.6, 43.2, m.top + 3.5, { sharp: false });
  m.box(3.9, 24.7, 7.8, 19.2, 0.1, plastic('#141518'), { round: 0 }).aerial(3.9, 24.7, 7.8, 19.2).box(4, 39.2, 2.6, 4, 0.9, plastic('#c9793a')); // the aerial, and the light sensor
  m.decal(3.9, 24.7, 7.6, 19, m.top + 0.1, (ink) => ink.text('ESP32-WROOM-32', 3.8, 9.5, 1.5, { turn: -90, color: '#8d9198' }));
  m.ports(true).box(47.5, 42.8, 15, 14, 1.9, steel(), { up: m.floor - 1.9 }).box(49, 50.4, 11, 3, 0.8, plastic(), { up: m.floor - 1.5 });
  onBack(m, 12.9, 25, 25.5, 18, 0.8, plastic('#141518')); // the ESP32-WROOM-32
  onBack(m, 15.3, 25, 18, 16, 3.1, lid());
  onBack(m, 59.2, 2, 7.3, 3.6, 4.7, SOCKET()); // SPEAK. Its plug comes from below
  m.loud = [56.7, 0.3, m.floor - 8.5, 61.7, 3.7, m.floor - 4.7];
  for (const x of [9.2, 12.9]) onBack(onBack(m, x, 4.7, 3.4, 5.8, 3.7, steel()), x, 4.7, 1.4, 2.8, 4.7, plastic()); // RST and BOOT
  onBack(m, 30.5, 38.8, 5, 5, 1.6, plastic('#f1efe8')); // the light
  for (const [x, y, w, d, h] of [[68.9, 42, 6.2, 10, 1.75], [37.2, 4.4, 5.3, 5.9, 1.75], [68, 24, 4.7, 3.5, 1.5], [68, 15.5, 4.7, 3.8, 1.5], [21, 5.6, 5.8, 5, 1.2]]) onBack(m, x, y, w, d, h, CHIP()); // USB, sound, two regulators, touch
  backSockets(m, ['P1', 'CN1', 'P3']);
}

// Places and heights are from the maker's 3D model. A frame of clear plastic carries the display, and the board lies 2 mm below that
// Two versions of the same board. The one with a touch panel has a larger glass on its display, and on that, below the picture, a circle that is a touch key. The glass is from LilyGO's 3D model, the circle from
// its pictures, and that it is a key from its example CapacitiveTouch
function tdisplay(m) {
  if (!m.plugged && !m.boxed) m.lift(3.8);
  m.pcb('#121417', { radius: 1, labels: false });
  m.claim(new BoxGeometry(25.5, 4.8, 56.2), 12.75, 28.1, m.top + 2.75);
  for (const [x, y, w, d, from, to] of [[12.75, 27, 25.5, 54, 2, 3.65], [12.75, 2.1, 25.5, 4.2, 0.35, 5.15], [12.75, 55.15, 25.5, 2.1, 3.2, 5.15], [4, 55.15, 8, 2.1, 0.35, 3.2], [21.5, 55.15, 8, 2.1, 0.35, 3.2], [12.75, 12, 17.5, 16, 0.35, 2]]) {
    m.trim(new RoundedBoxGeometry(w, to - from, d, 2, 0.2), CLEAR(), x, y, m.top + (from + to) / 2);
  }
  m.decal(12.75, 2.1, 14.8, 3.9, m.top + 5.15, (ink) => (ink.box(0, 0, 14.8, 3.9, '#a7abb0'), ink.text('LILYGO', 7.4, 2.05, 2.9, { color: '#17191c', weight: 700 })));
  m.box(12.75, 29.2, 25.94, 49.87, 1.53, paint('#08090b', 0.16), { up: m.top + 3.65, round: 0.2 });
  if (glassOf(m.part)) {
    larger(m, 1.4, 7, m.top + 5.18, 0.4);
    m.decal(12.75, 52.5, 4, 4, m.top + 6.58, (ink) => ink.line(Array.from({ length: 49 }, (_, i) => [2 + 1.65 * Math.cos((i * Math.PI) / 24), 2 + 1.65 * Math.sin((i * Math.PI) / 24)]), '#b8922f', 0.2));
    m.screen(12.75, 27.24, 22.7, 42.7, m.top + 6.58, { sharp: false, free: { y: 30.7, d: 49.6 } });
  } else {
    m.screen(12.75, 27.24, 22.7, 42.7, m.top + 5.2, { sharp: false });
    ribbon(m, 12.75, 53.1, 19, 1.8, m.top + 5.19);
  }
  m.ports().aerial(12.75, 3.3, 15.5, 6.6).push(3.95, 58.4, '#e8e9ea', 3.4).push(21.9, 58.4, '#e8e9ea', 3.4).box(-0.2, 50.5, 1.2, 3.4, 1.2, plastic('#2a2c30'), { up: m.floor - 1.7 });
  const [high, cable] = m.plugged ? [2.4, 2.4] : [3.5, 2.8]; // a breadboard has no room for them: there it would stand on its sockets
  socketOnBack(m, 12.85, 57.8, 7, 5.1, high).claim(new BoxGeometry(4.5, high - 0.2, 2.5), 12.85, 54, m.floor - high / 2); // with a plug in it
  battery(m, 12.85, 52.4, [20.6, m.d, [0, 1]]);
  onBack(m, 4.2, 57.7, 6.3, 5.6, cable, SOCKET());
  qwiic(m, [0, 1], m.floor - cable / 2);
  onBack(m, 1.6, 50.4, 2.4, 4.6, 1.8, steel()); // the button at the edge
  onBack(m, 12.05, 18.7, 7, 7, 0.85, CHIP());
  onBack(m, 12.75, 35, 5.2, 4.8, 2, CHIP()); // its flash
  m.claim(new BoxGeometry(23.5, 1.5, 16), 12.4, 45.4, m.floor - 0.75).claim(new BoxGeometry(5.4, 1.2, 3.2), 15.4, 9.6, m.floor - 0.6); // small parts
  besideDisplay(m);
}

// The edge of both boards by Heltec. Their far corners are cut off
const HELTEC = [[7.62, 0], [17.78, 0], [21.59, 3.81], [25.4, 3.81], [25.4, 49.53], [23.24, 51.69], [17.97, 51.69], [16.7, 50.42], [8.7, 50.42], [7.43, 51.69], [2.16, 51.69], [0, 49.53], [0, 3.81], [3.81, 3.81]];

// Its display lies on a clear frame above the front. Places and heights are from the maker's 3D models and its drawing, and what those lack, such as the coil, is from its photo
function heltec(m) {
  if (!m.plugged && !m.boxed) m.lift(3.7);
  m.outline = HELTEC;
  m.pcb('#e4e7ea', {
    outline: new Shape(m.outline.map(([x, y]) => new Vector2(x, -y))), labels: false,
    silk: (ink) => [['RST', 17.95, 45.4, 1.3], ['PRG', 7.5, 45.4, 1.3], ['V3', 8.7, 2.7, 1.6]].forEach(([word, x, y, size]) => ink.text(word, x, y, size, { color: '#17191c', weight: 700, turn: -90 })),
  });
  m.ports().push(20.6, 48.26, '#2a2c30', 3.4).push(4.8, 48.26, '#2a2c30', 3.4);
  const screws = grid([5.7, 19.7], [5.71, 34.91]);
  for (const { x, y } of screws) m.trim(spun([[0.95, 0], [0.95, 3], [0, 3]]), steel(), x, y, m.top);
  m.box(12.7, 20.31, 18.6, 33, 3.5, CLEAR());
  pane(m, 12.4, 20.31, 18.2, 26.7, 1.5, { up: m.top + 3.5 }).screen(10.76, 20.31, 10.87, 21.74, m.top + 5);
  ribbon(m, 22.2, 20.5, 1.5, 11.6, m.top + 3.52, true);
  m.trim(new BoxGeometry(0.15, 3.5, 11.6), paint('#8a5218', 0.3), 22.95, 20.5, m.top + 1.77); // it goes down to the board there
  for (let i = 0; i < 6; i++) m.trim(spun([[1.9, 0], [2.35, 0], [2.35, 0.45], [1.9, 0.45], [1.9, 0]], 40), paint('#c8793f', 0.25, 1), 6.9, 39.9, m.top + 0.5 + 0.62 * i); // the antenna for Wi-Fi: a coil of copper wire
  m.claim(new CylinderGeometry(2.35, 2.35, 4.1, 32), 6.9, 39.9, m.top + 2.05).aerial(6.9, 39.9, 4.7, 4.7);
  m.box(12.7, 1.5, 3, 3, 0.5, steel()).rod(12.7, 1.5, 1, 1.25, gold()); // for that of the radio
  m.lamp(21.3, 43, '#eef3ff', pinIs('GPIO35')).lamp(19, 43, '#ff9a3c', never).chip(18.9, 38.9, 1.4, 2.6, { legs: 2, turn: 90 }).diode(8.9, 43.5, 2.4, 1.3, 1).chip(11, 39.3, 1.4, 2.6, { legs: 2, turn: 90 });
  m.grains([15.4, 42.6, 1], [13.6, 42.6, 1], [11.8, 42.6, 1], [5.6, 44.2], [21.3, 40.6]);
  const high = m.plugged ? 2.4 : 3.4; // as with the board above, a breadboard has no room for its socket
  socketOnBack(m, 12.7, 46.91, 7.5, 4.2, high).claim(new BoxGeometry(4.5, high - 0.2, 2.5), 12.7, 43.55, m.floor - high / 2); // with a plug in it
  battery(m, 12.7, 41.9, [20.6, m.d, [0, 1]]);
  onBack(m, 12.7, 40.01, 5, 5, 0.92, CHIP());
  onBack(m, 12.7, 27.77, 7, 7, 0.92, CHIP());
  for (const { x, y } of screws) m.rod(x, y, 1.75, 1.3, steel(), { up: m.floor - 1.3 }).feet.push([x, y, 1.3]); // they hold the frame of the display
  // small parts. Some of them are at other places on V3 than on V3.7, so this is the room for both
  small(m, [3.4, 36.7, 22, 50.5, 1.25], [3.4, 24.5, 22, 34.5, 1.1], [13.6, 17.4, 17.4, 21.6, 0.9], [18.6, 14.6, 20.2, 21, 0.5], [4.6, 19.2, 6.4, 20.4, 0.8], [4, 8.1, 6.2, 9.1, 0.5], [16.8, 0.9, 19, 3.4, 0.4]);
  besideDisplay(m);
}

// Its display hangs below a cover of smoky plastic. The antenna for Wi-Fi is a film on two sides of that
function heltec4(m) {
  if (!m.plugged && !m.boxed) m.lift(3.9);
  m.outline = HELTEC;
  m.pcb('#17191c', {
    outline: new Shape(m.outline.map(([x, y]) => new Vector2(x, -y))), labels: false,
    silk(ink) {
      ink.box(11.2, 38.15, 2.9, 3.1, CHALK);
      ink.text('V4', 12.65, 39.7, 2, { color: '#17191c', weight: 700, turn: -90 });
      ink.text('PRG', 2.3, 49.9, 1.2, { turn: -135 });
      ink.text('RST', 23.1, 49.9, 1.2, { turn: -45 });
      ink.text('Designed & Produced by HelTec AutoMation', 22.55, 14.9, 0.95, { turn: -90, room: 21.4 });
    },
  });
  m.ports().push(4.75, 48.25, '#eceeea', 3.4).push(20.65, 48.25, '#eceeea', 3.4);
  const smoke = paint('#3b3e43', 0.12, 0, { transparent: true, opacity: 0.6 });
  m.claim(new BoxGeometry(18.6, 5.5, 33), 12.7, 20.31, m.top + 2.75);
  m.trim(slab(17.8, 26.4, 1, 0.4), plastic('#08090a'), 12.7, 20.31, m.top + 2.9).trim(new BoxGeometry(13.6, 0.18, 26), GLASS(), 11.8, 20.31, m.top + 3.99);
  m.screen(11.34, 20.27, 10.87, 21.74, m.top + 5.5, { deep: 1.4 });
  m.trim(slab(18.6, 33, 2.3, 1.5, 0.2), smoke, 12.7, 20.31, m.top + 3.2);
  const film = plastic('#0b0c0d');
  m.trim(new BoxGeometry(0.1, 2, 19.3), film, 3.37, 27.15, m.top + 4.35).trim(new BoxGeometry(11.1, 2, 0.1), film, 8.95, 36.84, m.top + 4.35).aerial(8.95, 27.15, 11.1, 19.3, true);
  for (const { x, y } of grid([5.7, 19.7], [5.81, 34.81])) {
    m.trim(spun([[2.1, 0], [2.1, 3.2], [0, 3.2]]), smoke, x, y, m.top).trim(spun([[1.7, 0], [1.7, 0.2], [0, 0.2]]), plastic('#0d0e10'), x, y, m.top + 5.35);
    for (const [w, d] of [[2, 0.5], [0.5, 2]]) m.trim(new BoxGeometry(w, 0.04, d), hollow(), x, y, m.top + 5.56);
    m.feet.push([x, y, 0]); // the nut of each screw ends level with the back
  }
  m.box(12.7, 1.5, 3, 3, 0.5, steel()).rod(12.7, 1.5, 1, 1.25, gold()); // for the antenna of the radio
  m.lamp(21.3, 43.1, '#eef3ff', pinIs('GPIO35')).lamp(19.9, 43.1, '#ff9a3c', never).chip(6.6, 38.35, 1.4, 2.8, { legs: 2 }).chip(18.6, 39.35, 1.4, 2.8, { legs: 2 }).chip(5.4, 42.35, 1.4, 2.8, { legs: 2 });
  m.grains([10.3, 43, 1], [12, 43.1, 1], [13.5, 43.1, 1], [15.4, 42.3, 1], [7.95, 43.7, 1], [4.9, 44.5]);
  const [high, dark] = [m.plugged ? 2.4 : 3.4, paint('#1a1917', 0.9)]; // a breadboard has no room for these sockets
  for (const [x, u, contacts] of [[8.1, 4.4, m.contacts.slice(0, 2)], [17.3, 21, m.contacts.slice(2)]]) {
    socketOnBack(m, x, 48, 7.6, 5.2, high).box(x, 50.6, 5.4, 0.2, high - 1.2, dark, { up: m.floor - high + 0.6, round: 0 });
    m.plugs.push({ row: contacts[0].row, box: [x - 2.25, 50.6, m.floor - 3.4, x + 2.25, 54.6, m.floor] }); // the plug ends level with the board, and there its wires turn
    battery(m, x, 52.4, [u, m.d, [0, 1]], contacts);
  }
  onBack(m, 12.7, 11.15, 15, 5.3, m.plugged ? 2.4 : 3.6, SOCKET()).box(12.7, 8.5, 11, 0.2, 1.4, dark, { up: m.floor - 2.1, round: 0 }); // for a GNSS module
  onBack(m, 17.7, 25.2, 7, 7, 0.8, CHIP());
  onBack(m, 12.7, 43.9, 3, 3, 1, CHIP());
  onBack(m, 9.65, 34.8, 3, 3, 1.26, gold());
  small(m, [3.8, 37.1, 20.4, 46, 1.15], [11.1, 29.4, 19.6, 32.8, 0.6], [6.3, 25.1, 14.2, 30.5, 0.85], [12.1, 14.2, 17.4, 19.5, 1.15], [21.2, 22.9, 22.2, 24.5, 0.3], [3.5, 11.1, 4, 12.1, 0.3]);
  besideDisplay(m);
}

const FOAM = () => paint('#131315', 1);
// Threads on the back, at its holes or elsewhere. In a case the board stands on them
const standoffs = (m, r, h, places = m.holes, material = m.w < 40 ? gold() : steel()) => places.forEach(([x, y]) => m.rod(x, y, r, h, material, { up: m.floor - h }).feet.push([x, y, h, r - 0.25]));

// Everything but the display is on the back, the USB socket too. A sheet of clear plastic carries the display 2.75 mm above the board. Places and heights are from the maker's 3D model
function waveshareSmall(m) {
  if (!m.plugged && !m.boxed) m.lift(3.4);
  m.pcb('#121417', { radius: 3, labels: false }).ports(true).aerial(10.16, 1.4, 7.2, 2.2);
  m.plate(10.16, 18.18, 19.3, 35.9, 2.75, 3, CLEAR()).plate(10.16, 18.18, 19.4, 36.3, 1.55, 3, GLASS(), { up: m.top + 2.75 });
  m.screen(10.16, 17.2, 17.39, 32.35, m.top + 4.3, { sharp: false });
  standoffs(m, 1.75, 2.5);
  onBack(m, 9.8, 25.8, 11.4, 5.5, 2.6, steel()); // the SD card
  onBack(m, 9.7, 11.4, 5.4, 5.4, 0.9, CHIP());
  for (const [x, y] of [[14.85, 11.8], [7.1, 18.3]]) onBack(m, x, y, 2.9, 1.6, 1.3, CHIP()); // a transistor, and its regulator, which is only in a photo
  onBack(m, 10, 1.4, 7.3, 2.1, 1, plastic('#b8282b')); // the aerial
  for (const [x, out] of [[1.25, -1], [m.w - 1.25, 1]]) onBack(m, x, 29.3, 2.5, 4.5, 1.8, steel()).box(x + out * 1.8, 29.3, 1.4, 2.2, 1.2, plastic(), { up: m.floor - 1.5 });
  besideDisplay(m);
}

// The glass is larger than the board. The double row of sockets on the back is drawn in front of the glass, opening towards you. Places and heights are from the maker's 3D model of April 2026, or from its photos
// where a part is larger there. In those the double row is only 3.8 mm high, not 5.2, and the socket for a loudspeaker 3.3, not 4.4. A case has room for the higher ones. The display lies on two strips of foam,
// which are 2 mm thick in the photos and 1.5 in the model
function waveshareWide(m) {
  m.lift(5.7);
  m.pcb('#15467c', { radius: 1, labels: false }).ports(true);
  for (const y of [6, 54]) m.box(51.25, y, 100.7, 9.3, 2, FOAM(), { round: 0 });
  m.box(51.7, 30, 103.4, 60.5, 3.35, steel(), { up: m.top + 2, round: 0.3 });
  larger(m, 0.7, 2.5, m.top + 5.35);
  m.screen(49, 30, 94.4, 56.96, m.top + 6.05, { sharp: false, glass: [6.05, 5.55], spare: 0.2 });
  standoffs(m, 2.75, 4);
  m.box(42.8, 29.8, 21.4, 17.4, 2.5, lid(), { up: m.floor - 2.5 }).box(52.2, 7.3, 16.1, 15, 1.9, steel(), { up: m.floor - 1.9 }).box(8.5, 15.55, 16.6, 13.2, 2.5, lid(), { up: m.floor - 2.5 }).aerial(2.9, 15.55, 5.4, 13.2);
  for (const [x, y, w, d, h] of [[80.25, 3.45, 5.8, 4.8, 4.4], [74.3, 56.25, 7, 5.6, 3.9], [12.25, 56.1, 4.4, 5.5, 3.1], [59.6, 30, 6.3, 18.8, 3.2], [25.4, 30, 5.8, 11.1, 2]]) onBack(m, x, y, w, d, h, SOCKET()); // SPK, BAT, RTC, the display and a camera
  m.plugs.push({ row: m.contacts[0].row, box: [72.05, 50.95, m.floor - 3.4, 76.55, 53.45, m.floor] });
  battery(m, 74.3, 50.65, [81, m.d, [0, 1]]);
  for (const [x, y, size, h] of [[87, 49.15, 7.3, 2.8], [66, 13.7, 4.5, 2], [55.5, 45.5, 4.5, 2]]) onBack(m, x, y, size, size, h, inductor());
  onBack(m, 64.5, 9.4, 5.7, 2.6, 2.2, CHIP()); // a diode
  for (const x of [23, 31.35, 39.7]) onBack(m, x, 1.75, 4.7, 4.3, 1.9, steel()); // POWER, BOOT and RESET
  small(m, [64.8, 1.3, 75.6, 18.4, 1.15], [72.1, 12.2, 93.1, 45.2, 1.15], [85.5, 0.7, 92.6, 4.2, 1], [85.5, 55.6, 92.6, 59.1, 1], [19.7, 5.5, 41.8, 22.1, 1.1], [44.7, 40.9, 62.7, 48.2, 1.1], [45.5, 16.1, 60, 19.1, 1.1],
    [12.1, 6.7, 16.7, 7.8, 0.55], [15.1, 50.5, 17.8, 52.9, 1.1], [92.8, 46.9, 95.4, 49.9, 1.1], [96.4, 45, 102.3, 49.5, 0.5], [96.4, 14, 100.9, 15, 0.35], [96.4, 31.5, 98.1, 32.5, 0.35], [18.2, 52.5, 69.5, 53.1, 0.5], [18.2, 58.4, 69.5, 59.1, 0.5]); // the last two are the solder legs of the double row
  m.covered = true;
  const [x, y] = [(m.spots[0].x + m.spots[19].x) / 2, m.d + 7.6];
  if (m.boxed) {
    m.box(x, 55.77, 51.3, 5.2, 5.2, plastic(), { up: m.floor - 5.2 });
    for (const s of m.spots) m.pins.push({ ...s, y: s.row ? 58.75 : 52.8, up: m.floor - 0.5, way: [0, 0] }); // on its solder legs, beside it
    return;
  }
  m.box(x, y, 50.8, 7.4, 5.1, plastic(), { up: 0.5 });
  m.decal(x, y, 50.8, 7.4, 5.6, (ink) => m.spots.forEach((s) => ink.text(printed(m.part, s.pin), s.x - x + 25.4, s.row ? 5.5 : 1.9, 1.2, { turn: -90, room: 3.4 })));
  for (const s of m.spots) {
    const up = s.row ? 1.8 : 4.3;
    m.box(s.x, y + 3.7, 1, 0.1, 1, paint('#dda743', 0.5, 0.6), { up: up - 0.5, round: 0 });
    m.pins.push({ ...s, y: y + 3.7, up, way: [0, 1] });
  }
}

// Places and heights are from the maker's 3D model. In a photo the glass lies about as high as there. The holder of the coin cell isn't in that model, so its height is an estimate
function waveshareLarge(m) {
  m.lift(7);
  m.pcb('#15467c', { radius: 1, labels: false }).ports(true);
  m.box(82, 48.5, 162, 95, 1.5, FOAM(), { round: 0 }).box(82, 48.5, 164, 97, 3.8, steel(), { up: m.top + 1.5, round: 0.3 });
  larger(m, 1.9, 1.5, m.top + 5.3);
  m.screen(80.2, 46.65, 154.58, 86.42, m.top + 7.2, { sharp: false });
  standoffs(m, 2.6, 6);
  m.box(106.2, 50.2, 22, 19, 3, lid(), { up: m.floor - 3 }).box(79.3, 87, 16.6, 15.5, 1.9, steel(), { up: m.floor - 1.9 }).box(31, 12, 13.2, 16.6, 2.4, lid(), { up: m.floor - 2.4 }).aerial(30.7, 2.6, 13.2, 5.2);
  for (const [x, y, w, d, h] of [[130.5, 4.6, 8, 7.9, 6.5], [56.4, 5.4, 7.7, 5.2, 3.3], [15.8, 3, 6.4, 4, 4.5], [81.8, 24.9, 19.9, 6, 2], [79.7, 45, 19.2, 6, 2], [126.2, 36.6, 6.8, 4.3, 2.1]]) onBack(m, x, y, w, d, h, SOCKET()); // SPK, BAT, C6-UART, a camera, the display
  m.plugs.push({ row: m.contacts[0].row, box: [54.15, 8, m.floor - 3.1, 58.65, 10.5, m.floor] });
  battery(m, 56.4, 10.8, [65, 0, [0, -1]]);
  for (const [x, y, w, d, h] of [[17.5, 36.3, 6.8, 7.3, 2.8], [133.2, 73.8, 5.1, 9.8, 2.2], [84.6, 61, 2.6, 5.1, 2.2], [76.1, 68.9, 5.1, 2.6, 2.2], [125.8, 56.6, 4.4, 4, 2], [68.5, 68.9, 4, 4.4, 2]]) onBack(m, x, y, w, d, h, inductor());
  for (const [x, y] of [[126.3, 75.3], [139.4, 64]]) onBack(m, x, y, 5, 5, 1.75, CHIP());
  for (const y of [11.3, 20.1]) onBack(m, 160.4, y, 4, 5.2, 3.3, steel()); // RESET and BOOT
  onBack(m, 147.2, 11, 15.3, 16, 4.5, plastic()); // the coin cell of the clock
  onBack(m, 144.3, 73.4, 5, 7.5, 5, plastic('#eceae4')); // two switches for the ends of the buses
  onBack(m, 1.2, 15.1, 5.4, 9.3, 2, steel()); // ON and OFF
  backSockets(m, ['I2C', 'UART', 'CAN', 'RS485', '', ''], { ends: 7.9, deep: 8.7, high: 6.5, plug: [3.8, 5.5] });
}

// Everything but the display is on the back, so it lies on that. Places and heights are from the maker's drawing. In that the glue below the display is 1 mm thick, and in the specification, which is newer, 0.5. Two
// photos fit the 0.5 better, so that is how it's drawn. A lid that lies over the glass still has room for the other
function es3c35p(m) {
  const x = m.w / 2, y = m.d / 2;
  m.covered = true;
  m.lift(5);
  m.pcb('#171921', { radius: 3, silk: (ink) => {
    ink.text('ES3C35P', x, 4, 1.7, { weight: 700 });
    ink.text('MIC', 41.4, 3.9, 1.2);
  } }).usb('c', x, m.d + 0.36, 'near', true);
  m.rod(44.7, 3.9, 0.75, 0.08, plastic('#060709')).aerial(24.05, 3.25, 14.7, 5.5); // the hole through which it hears. The aerial is on the back
  m.plate(x, y, 53.4, 82, 2.7, 0.8, tin());
  m.plate(x, y, m.w, 83, 1, 0.6, GLASS(), { up: m.top + 2.7 }).claim(new BoxGeometry(m.w, 1.7, 83), x, y, m.top + 3.55);
  m.top += 3.7;
  m.screen(x, 48.12, 49.3, 73.95, m.top, { sharp: false, glass: [3.7, 4.2], spare: 0.7 }); // not in the middle of its glass: the border at the USB socket is wider
  m.window({ kind: 'mic', x: 44.7, y: 3.9, r: 1, up: m.floor + m.thick });
  for (const at of [18.59, 38.29, 84.59]) onBack(m, 2.61, at, 4.21, 11.83, 3.39, SOCKET()); // IO, I2C and UART. Their plugs come from the left
  for (const [row, at] of [18.59, 38.29, 84.59].entries()) m.plugs.push({ row, box: [0.5 - PLUGGED, at - 3.4, m.floor - 3.3, 0.5, at + 3.4, m.floor] });
  for (const s of m.spots) m.pins.push({ ...s, up: m.floor - 1.7, way: [-1, 0] });
  onBack(m, 5.17, 60.73, 4.21, 9.35, 3.41, SOCKET()).claim(new BoxGeometry(2.5, 3.2, 4.4), 8.52, 60.73, m.floor - 1.75); // BAT, with a plug in it
  battery(m, 10.1, 60.73, [0, 71.5, [-1, 0]]);
  onBack(m, 51.92, 74.37, 3.59, 7.27, 4.7, SOCKET()); // SPEAKER. Its plug comes from below
  m.loud = [50.2, 71.9, m.floor - 8.5, 53.6, 76.8, m.floor - 4.7];
  onBack(m, 44.64, 30.89, 14.66, 15.35, 1.89, steel()); // the SD card
  onBack(m, 27.29, 45.76, 27.83, 7.13, 1.99, SOCKET()); // the display
  for (const [x, y, w, d, h] of [[23.22, 21.38, 7, 7, 0.85], [23.76, 29.45, 5.5, 5.3, 1.89], [44.17, 74.4, 3.9, 5, 1.75]]) onBack(m, x, y, w, d, h, CHIP()); // the ESP32-S3, its flash and the amplifier
  onBack(m, 5.24, 47.44, 5, 5, 1.6, plastic('#f1efe8')); // the light
  for (const at of [13.56, 40.99]) onBack(m, at, 98.24, 4.2, 3.2, 1.85, steel()); // BOOT and RESET
}

// Its glass is larger than its board, and clear plastic lies between them. All of that, and what is on the back, is from the maker's drawing. That has neither the antenna nor the larger chips, so those are from its photo, and their heights from data sheets
function largeAmoled(m) {
  const [x, y] = [m.w / 2, m.d / 2];
  m.covered = true;
  m.lift(5.5);
  m.pcb('#18406a', { outline: roundRect(new Shape(), x - 21.5, -y - 28.5, 43, 57, 2), labels: false }).usb('c', m.w, y, 'right', true);
  m.box(x, y, 42, 56, 0.5, FOAM(), { round: 0 }).plate(x, y, 43, 57, 2, 1, CLEAR(), { up: m.top + 0.5 }).box(x, y, 42, 57, 1.6, CHIP(), { up: m.top + 2.5 }).plate(x, y, m.w, m.d, 0.7, 1, GLASS(), { up: m.top + 4.1 });
  m.top = 11.5;
  m.screen(x, 30.38, 37.22, 49.65, m.top, { sharp: false });
  for (const at of [18.75, 42.8]) onBack(m, 41.3, at, 5, 6.4, 3.05, SOCKET()); // I2C and UART
  onBack(m, 36.9, 50.2, 4.7, 7.4, 3.6, SOCKET());
  m.plugs.push({ row: m.contacts[0].row, box: [32.05, 47.95, m.floor - 3.4, 34.55, 52.45, m.floor] });
  battery(m, 31.75, 50.2, [34, m.d, [0, 1]]);
  onBack(m, 39.2, 11, 3.7, 4.3, 3.05, SOCKET()); // for the coin cell of the clock
  standoffs(m, 1.7, 3.5, [4.11, 40.61].flatMap((u) => [[u, 5.28], [u, 56.28]]));
  for (const at of [13.86, 22.36, 30.86]) onBack(m, at, 57.7, 4.5, 2.1, 1.8, steel()); // its buttons
  onBack(m, 24.2, 14.9, 7, 7, 0.9, CHIP());
  onBack(m, 31.8, 19.1, 5.3, 5.3, 2, CHIP()); // its flash
  onBack(m, 22.5, 29.4, 8.6, 5.1, 1.4, CHIP()); // the display
  for (const [u, v, w, d] of [[22.7, 42.2, 4.4, 5], [30.1, 30, 1.6, 2.9], [32.8, 27.3, 1.6, 2.9], [33, 30.4, 1.6, 2.9]]) onBack(m, u, v, w, d, 1.3, CHIP()); // more pins, and three transistors
  onBack(m, 29.4, 3.3, 7, 2.1, 1, plastic('#b8282b')).aerial(28.8, 3.3, 8.2, 2.2);
  onBack(m, 6.61, 30.75, 5.08, 43.8, 5.5, plastic());
  for (const s of m.spots) {
    m.box(s.x, s.y, 1.2, 1.2, 0.05, paint('#08090a', 0.9), { up: m.floor - 5.51, round: 0 });
    m.pins.push({ ...s, up: m.floor - 5.5, way: [-1, 0], below: true });
  }
}

// Its glass lies on clear plastic. Places and heights are from the maker's 3D model. Only its flash is flat there, and a photo shows that it is in the usual package, 2 mm high
function roundAmoled(m) {
  const r = m.round = m.w / 2;
  m.covered = true;
  m.lift(4.6);
  m.pcb('#18406a', { outline: new Shape().absarc(r, -r, 21.75, 0, 2 * Math.PI), labels: false }).usb('c', r, m.d, 'near', true).aerial(14.6, 4.7, 7.3, 5);
  m.rod(r, r, 22.2, 3.9, CLEAR(), { sides: 96 }).rod(r, r, 17, 3.9, CHIP()).rod(r, r, r, 1.1, GLASS(), { up: m.top + 3.9, sides: 96 });
  m.top = 10.8;
  m.screen(r, r, 36.75, 36.75, m.top, { sharp: false, round: true });
  standoffs(m, 1.75, 4, [7.25, 38.75].flatMap((u) => [[u, 11.4], [u, 34.6]]));
  onBack(m, 32.1, 11, 7.7, 5.2, 3.6, SOCKET());
  m.plugs.push({ row: m.contacts[0].row, box: [29.85, 13.6, m.floor - 3.4, 34.35, 16.1, m.floor] });
  battery(m, 32.1, 16.4, [41.9, 10, [1, 0]]);
  onBack(m, 38.8, 30.2, 4, 3.4, 3.4, SOCKET()); // for the coin cell of the clock
  for (const [u, turn] of [[11.3, 45], [34.7, -45]]) m.box(u, 38.5, 6, 4.3, 3.05, SOCKET(), { up: m.floor - 3.05, turn }); // I2C and UART
  for (const v of [15.5, 30.5]) onBack(m, 5.8, v, 4.7, 5.2, 3.3, steel()); // its buttons
  m.box(16.3, 21.6, 7, 7, 1, CHIP(), { up: m.floor - 1, turn: 45 });
  onBack(m, 20.8, 30.8, 5.3, 5.3, 2, CHIP()); // its flash
  onBack(m, 23.1, 9.7, 8.8, 4.2, 1.2, CHIP()); // the display
  onBack(m, 11.5, 12.4, 3, 3, 1.3, steel()); // for an external antenna
  onBack(m, 27.4, 34.7, 3, 3, 1.3, CHIP());
  onBack(m, 36.8, 16.6, 2.4, 2.4, 1, inductor());
  m.box(14.5, 4.4, 7, 2, 1, plastic('#b8282b'), { up: m.floor - 1, turn: 22 }); // its own
  small(m, [28.4, 22.8, 33.9, 27.6, 1.1], [38.1, 13.6, 42.8, 18, 0.9], [9.8, 27.7, 14.3, 32.2, 1], [23.9, 20.7, 26.7, 24, 0.9], [16.8, 13.9, 19.1, 16.2, 0.35], [12.6, 15, 15.6, 16.6, 0.55], [14.6, 41.5, 17, 43.4, 0.5],
    [28.9, 41.5, 31.2, 43.4, 0.5], [9.1, 16.2, 11.5, 17.6, 0.35], [18.8, 27, 22.8, 27.7, 0.35], [26.4, 32, 30.2, 32.7, 0.35], [21.4, 16.5, 24, 17.6, 0.55], [22.5, 12.9, 25.3, 13.7, 0.35], [16.8, 34.3, 18.1, 35.1, 0.35],
    [23.5, 34.3, 24.8, 35.1, 0.35], [20.5, 37.7, 21.4, 38.7, 1.45], [24.6, 37.7, 25.4, 38.7, 1.45], [36.2, 14.1, 37.3, 14.8, 0.55], [29.7, 34.2, 30.2, 35, 0.35], [26.6, 24.9, 27, 25.7, 0.35],
    ...[4.5, 8, 37, 40.5].map((x) => [x, 18.4, x + 1, 27.6, 0.4])); // the last ones are the legs of its pins, on both sides of their plastic
  for (const x of [6.745, 39.255]) onBack(m, x, r, 2.54, 8.89, 1.5, plastic());
  for (const s of m.spots) {
    m.box(s.x, s.y, 0.4, 0.4, 3, gold(), { up: m.floor - 4.5, round: 0 });
    m.pins.push({ ...s, up: m.floor - 4.5, way: [s.x < r ? -1 : 1, 0] });
  }
}

// Its display lies on clear plastic. Places and heights are from the maker's 3D model of 2026. In that of 2025 the plastic is 0.75 mm thinner, so there are two versions. Only its power chip is from a photo. Its sockets for a battery and a loudspeaker open downwards
function roundAmoledLarge(m) {
  const r = m.round = m.w / 2;
  m.covered = true;
  m.lift(6);
  m.pcb('#18406a', { outline: new Shape().absarc(r, -r, 23, 0, 2 * Math.PI), labels: false }).ports(true).aerial(45.3, 24, 2.4, 6);
  m.rod(r, r, 22.8, 4.4, CLEAR(), { sides: 96 }).rod(r, r, 17, 4.4, CHIP()).rod(r, r, r, 2.05, GLASS(), { up: m.top + 4.4, sides: 96 });
  m.top += 6.45;
  m.screen(r, r, 43.76, 43.76, m.top, { sharp: false, round: true, glass: [6.45, 5.7], spare: 0.2 });
  standoffs(m, 1.75, 3.5, [[24.48, 3.98], [10.73, 39.18], [38.23, 39.18]], gold());
  for (const u of [17.67, 30.97]) onBack(m, u, 6.46, 7.65, 4.2, 4.8, SOCKET()); // BAT and SPK
  m.plugs.push({ row: m.contacts[0].row, box: [15.4, 5, m.floor - 4.8 - PLUGGED, 19.95, 8, m.floor - 4.8] });
  m.loud = [28.7, 5, m.floor - 4.8 - PLUGGED, 33.25, 8, m.floor - 4.8];
  battery(m, 17.67, 6.46, [17.67, 0.9, [0, -1]]);
  for (const way of [-1, 1]) { // PWR and BOOT, 34 degrees to each side of the middle
    const [cos, sin] = [Math.cos(0.5934), way * Math.sin(0.5934)];
    m.box(r + 20.1 * cos, r + 20.1 * sin, 2.4, 3.97, 1.8, steel(), { up: m.floor - 1.8, turn: way * 34 }).box(r + 21.6 * cos, r + 21.6 * sin, 0.8, 1.9, 1, plastic(), { up: m.floor - 1.4, turn: way * 34 });
  }
  onBack(m, 24.48, 43.16, 20.85, 2.4, 5.8, plastic('#131416'));
  for (const s of m.spots) {
    m.box(s.x, s.y, 1.2, 1.2, 0.05, paint('#08090a', 0.9), { up: m.floor - 5.81, round: 0 });
    m.pins.push({ ...s, up: m.floor - 5.8, way: [0, 1], below: true });
  }
  for (const [u, v, w, d, h] of [[32.92, 22.8, 7.2, 7.2, 0.9], [31.76, 32.35, 3.9, 5.1, 1.3], [17.08, 25.4, 5, 5, 0.9], [17.66, 17.07, 4.1, 4.1, 0.9], [25.5, 24.48, 2.7, 3.2, 0.9], [31, 37.7, 2.7, 2.7, 0.5], [24.28, 11.17, 2.8, 3.3, 0.9], [37.36, 9.59, 3, 3, 1.3]]) onBack(m, u, v, w, d, h, CHIP());
  for (const [u, v] of [[21.08, 22.6], [16.6, 31.26]]) onBack(m, u, v, 2.3, 2.4, 1, inductor());
  for (const [u, v] of [[39, 28.84], [10.91, 32.04]]) onBack(m, u, v, 3, 3, 1.25, steel()); // for external antennas
  for (const [v, turn] of [[13.52, 34], [36.22, -34]]) m.box(7, v, 2.7, 3.5, 1.1, steel(), { up: m.floor - 1.1, turn }); // the microphones
  onBack(m, 45.3, 24, 2, 5.4, 0.5, plastic('#b8282b')); // its own antenna
  small(m, [7.9, 10.5, 12.6, 18.9, 0.35], [15.7, 33.1, 21, 38.1, 0.4], [32.2, 14.1, 39.8, 17.5, 0.8], [37.3, 19.6, 40.3, 25.6, 0.55], [28.4, 36.6, 35.5, 38.8, 0.5], [20.6, 14.7, 21.6, 28.6, 0.35], [37, 6.4, 40.3, 9.9, 0.35],
    [21.2, 10.4, 27.4, 12, 0.55], [16.3, 20.8, 25, 22, 0.85], [22.9, 14.8, 28.6, 16.5, 0.35], [3.2, 30.6, 7.9, 32.7, 0.35], [10.8, 20, 20, 20.9, 0.85], [36.6, 32.3, 39.3, 34.4, 0.35], [18.4, 30.3, 20.9, 32, 0.4],
    [13.6, 14.7, 14.3, 20.9, 0.35], [14, 30.4, 14.9, 34.8, 0.85], [41, 18, 41.9, 22.5, 0.35], [11.2, 23.4, 12, 26.2, 0.35], [23.9, 6.8, 25, 7.4, 0.55], [33.3, 27.3, 33.7, 28, 0.35]);
}

// Places and heights on its back are from the maker's 3D model. The sound chip, the coil and the microphone aren't there in that, so they are from its photo
function roundLcd(m) {
  const [x, y] = [24.04, 23.98]; // the middle of its display, which is round, but wider towards the USB socket. There it ends in a straight edge, `flat` to each side, where its own cable is folded
  const drop = (r, flat, near, [a, b, c]) => new Shape().absarc(x, -y, r, Math.PI, 0, true).bezierCurveTo(x + r, -y - a, x + flat + b, c - near, x + flat, -near).lineTo(x - flat, -near).bezierCurveTo(x - flat - b, c - near, x - r, -y - a, x - r, -y);
  m.covered = true;
  m.round = m.w / 2;
  m.lift(4);
  m.pcb('#18406a', { outline: drop(23.94, 5.5, 49.75, [16, 5, 1.5]), labels: false }).ports(true).aerial(24.12, 2.4, 8, 4.8);
  const glass = drop(x, 6, 50.48, [15.5, 7.5, 5]);
  m.rim = glass.getPoints(24).map((p) => [p.x, -p.y]);
  m.solid(soften(new ExtrudeGeometry(glass, { depth: 2.9, bevelEnabled: false, curveSegments: 48 }).rotateX(-Math.PI / 2)), GLASS(), 0, 0, m.top);
  m.top = 8.5;
  m.screen(x, y, 45.68, 45.68, m.top, { sharp: false, round: true });
  standoffs(m, 2, 4, [[39.77, 9.88], [39.77, 38.88], [2.77, 23.98]]);
  onBack(m, 38.15, 16.96, 7.65, 5.2, 2.9, SOCKET());
  m.plugs.push({ row: m.contacts[0].row, box: [35.9, 19.56, m.floor - 3.1, 40.4, 22.06, m.floor] });
  battery(m, 38.15, 22.36, [47.3, 19, [1, 0]]);
  // I2C and UART stand at an angle, each with its mouth at the edge of the board
  for (const [row, name, side, mu, mv] of [[0, 'I2C', 1, 36.85, 45.43], [1, 'UART', -1, 11.56, 45.25]]) {
    const [turn, sin, cos] = [-38 * side, 0.616 * side, 0.788];
    const at = (along, out) => [mu + along * cos + out * sin, mv - along * sin + out * cos]; // from the middle of its mouth: to the right, and out of it
    m.box(...at(0, -2.15), 6, 4.3, 3.05, SOCKET(), { up: m.floor - 3.05, turn });
    const plug = [[-2.5, 0], [2.5, 0], [-2.5, PLUGGED], [2.5, PLUGGED]].map((p) => at(...p));
    const [us, vs] = [0, 1].map((k) => plug.map((p) => p[k]));
    m.plugs.push({ row, box: [Math.min(...us), Math.min(...vs), m.floor - 3.1, Math.max(...us), Math.max(...vs), m.floor] });
    if (!m.boxed) m.decal(...at(6 * side, 3.4), 7.6, 2.6, 0, (ink) => ink.text(name, 3.8, 1.3, 2.2, { color: '#8a9099' }));
    m.spots.filter((s) => s.row === row).forEach((s, i) => {
      const [u, v] = at(i - 1.5, m.boxed ? 1 : 0);
      m.pins.push({ ...s, x: u, y: v, up: m.floor - 1.5, way: [sin, cos] });
    });
  }
  m.box(4.73, 32.06, 5.7, 10.25, 3, SOCKET(), { up: m.floor - 3, turn: -21 }); // SPK. Its plug comes from the left
  m.loud = [-4.3, 29.9, m.floor - 3.1, 3.3, 38.2, m.floor];
  onBack(m, 25.08, 37.51, 5.2, 4.35, 3.05, SOCKET()); // for the coin cell of the clock
  m.box(9.56, 16.49, 11.25, 11.35, 1.35, steel(), { up: m.floor - 1.35, turn: 27 }); // the SD card
  for (const [u, v, turn] of [[44.45, 14.32, -25], [46.62, 23.98, 0], [44.73, 33.64, 25]]) { // PWR, BOOT and RST. Each sticks out over the edge
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    m.box(u, v, 2.9, 4.55, 1.8, steel(), { up: m.floor - 1.8, turn }).box(u + 1.8 * cos, v + 1.8 * sin, 0.8, 2, 1.1, plastic(), { up: m.floor - 1.5, turn });
  }
  for (const [u, v, w, d, h] of [[24.03, 12.56, 7, 7, 1], [21.67, 19.39, 6.2, 5, 1.75], [29.27, 25.95, 5.1, 6.4, 1.35], [22.1, 31.4, 6.4, 6.5, 1.2], [12.67, 30.89, 5.8, 9.8, 1.75], [34.44, 8.86, 3.1, 3.15, 0.9], [36.3, 32.75, 10.2, 3, 1.3], [35.54, 36.86, 3, 3, 1.3], [30.2, 43.27, 1.7, 3.75, 1.2]]) onBack(m, u, v, w, d, h, CHIP()); // the ESP32-S3, its flash, the expander, two for sound, the charger and transistors
  onBack(m, 34.9, 11.7, 2.5, 2, 1.2, inductor());
  onBack(m, 18.57, 38.53, 3.4, 3.5, 2.05, steel()); // how loud it is
  onBack(m, 14.27, 5.61, 3, 3, 1.25, steel()); // for an external antenna
  m.box(7.92, 39.78, 3.5, 2.65, 1, steel(), { up: m.floor - 1, turn: 42 }); // the microphone. It hears at the back
  onBack(m, 24.12, 1.6, 6.5, 2, 1, plastic('#b8282b')); // its own
  small(m, [26.6, 16.2, 33.2, 21.7, 0.55], [32.2, 10.7, 36.3, 19.6, 1], [17, 24.1, 18.7, 35.7, 0.85], [17, 8.5, 19.1, 15.6, 1], [27.6, 30.5, 30.7, 34.5, 1.1], [20.8, 5.9, 25.7, 8.3, 0.55], [33.5, 29, 40.7, 30.3, 1.1],
    [22.1, 22.6, 24.8, 25.9, 0.9], [10.1, 36.9, 12.4, 39.2, 0.35], [33, 6.3, 38.5, 7.2, 0.85], [15.9, 46.9, 18.2, 49, 0.5], [30, 47, 32.3, 49, 0.5], [17.8, 41.2, 18.6, 45.4, 0.35], [32.6, 22.4, 33.2, 27.2, 0.3],
    [25.6, 22.4, 26, 27.4, 0.35], [13.4, 24.2, 16.1, 24.9, 0.55], [6.5, 24.7, 7.3, 26, 0.35], [28.6, 11.8, 29.3, 12.2, 0.35], [29.9, 40.4, 30.6, 40.8, 0.35], [20.4, 35.3, 21.1, 35.7, 0.35]);
}

// Sold in a case, like a watch without its strap. No pin comes out of it.
function amoled(m) {
  const [x, y] = [m.w / 2, m.d / 2];
  m.plate(x, y, m.w, m.d, 14.2, 7.4, paint('#212327', 0.6), { up: 0.2, bevel: 1.4 }).plate(x, y, 33.8, 42.2, 1.2, 6.2, paint('#060708', 0.12), { up: 13.8, bevel: 0.5 });
  m.top = 15;
  m.screen(x, y, 28.7, 34.94, m.top, { sharp: false });
  for (const at of [13, 34.4]) m.box(m.w, at, 1, 4.2, 2.4, plastic('#2b2d32'), { up: 6.2 });
  m.box(m.w - 0.05, y + 1.1, 0.2, 9, 3.2, paint('#050506', 0.9), { up: 5.8, round: 0 });
  m.pads = true;
  for (const s of m.spots) m.pins.push({ ...s, y: 0, up: 3.2, way: [0, -1] }); // the pads are inside, near the far edge
  m.contacts.forEach((s, i) => m.pins.push({ ...s, x: 0, y: 26.3 - 2 * i, up: 3.2, way: [-1, 0] })); // and so is the socket for a battery, near the left one
}

// The same, but round and of metal. Sizes are from the maker's drawing and 3D model, and the places of the pads inside from its photo
function roundInMetal(m) {
  const r = m.round = m.w / 2;
  const metal = () => paint('#b4b7bc', 0.36, 1);
  const side = [[0, 0], [r - 7, 0], [r - 3.4, 0.9], [r - 1.1, 3.2], [r, 6.6], [r, 8.5], [r - 0.6, 11.4], [r - 1.7, 13.7], [25.1, 15], [24.6, 15], [24.6, 14], [0, 14]];
  m.claim(new CylinderGeometry(r, r, 15, 64), r, r, 7.7).trim(soften(spun(side, 96)), metal(), r, r, 0.2);
  m.rod(r, r, 24.48, 0.9, GLASS(), { up: 14.2, sides: 96 });
  m.top = 15.1;
  m.screen(r, r, 43.76, 43.76, m.top, { sharp: false, round: true });
  for (const way of [-1, 1]) m.box(r + 27.1 * Math.cos(0.695), r + 27.1 * way * Math.sin(0.695), 1.8, 7, 2.6, metal(), { up: 6.4, turn: way * 39.8 }); // PWR and BOOT
  m.box(r, m.d - 0.1, 9.2, 0.4, 3.4, paint('#050506', 0.9), { up: 5.9, round: 0 });
  m.pads = true;
  for (const s of [...m.spots, ...m.contacts]) { // the pads and the socket for a battery are inside, so their wires come out at the edge beside them
    const far = Math.hypot(s.x - r, s.y - r);
    const way = [(s.x - r) / far, (s.y - r) / far];
    m.pins.push({ ...s, x: r + r * way[0], y: r + r * way[1], up: 7.5, way });
  }
}

// The same with one row of sockets, from M5Stack's drawing. up: how high those of the far end and of the port lie
function stickPlus(m) {
  const [skin, hole] = [paint('#f09a08', 0.6), paint('#08090a', 0.9)];
  m.plate(12, 24, 24, 48, 13.3, 3, skin, { up: 0.2, bevel: 0.5 });
  m.top = 13.5;
  m.box(12, 15.9, 16.2, 26.3, 0.1, GLASS(), { round: 0 }).screen(12, 15.9, 14.86, 24.91, m.top + 0.1, { sharp: false });
  m.plate(12, 37.6, 15, 8.8, 0.5, 1.2, skin).decal(12, 37.6, 12, 7, m.top + 0.5, (ink) => ink.text('M5', 6, 3.6, 5, { color: '#c27a04', font: SANS }));
  m.box(24.05, 15.7, 0.5, 4.9, 7.3, skin, { up: 3.6 }).box(-0.05, 38.5, 0.5, 5.1, 6, skin, { up: 5 });
  m.box(12, 48, 9, 0.1, 3.2, hole, { up: 8.8, round: 0 }).box(12, 0, 22, 0.1, 3.2, hole, { up: 0.25, round: 0 });
  m.box(12, 45.6, 10.5, 5.4, 5.2, plastic('#ecebe6'), { up: 2.4 }).box(12, 48.32, 8.8, 0.1, 3.2, hole, { up: 3.8, round: 0 });
  for (const s of m.spots) {
    const up = [1.85, 5.2][s.row];
    m.pins.push({ ...s, up, way: [0, s.y ? 1 : -1] });
    if (!s.y) m.box(s.x, -0.06, 1.5, 0.06, 1.5, paint('#3a3c40', 0.7), { up: up - 0.75, round: 0 }).box(s.x, -0.1, 0.9, 0.06, 0.9, hole, { up: up - 0.45, round: 0 });
  }
}

// At the far end is a double row of sockets, at the near one the USB socket and below it the one for a cable
function sticks3(m) {
  const hole = paint('#08090a', 0.9);
  m.plate(12, 24, 24, 48, 14.6, 3.6, paint('#3b3d41', 0.62), { up: 0.2, bevel: 0.6 });
  m.top = 14.8;
  m.box(12, 16.4, 15.9, 26.1, 0.1, GLASS(), { round: 0 }).screen(12, 16.4, 14.86, 24.91, m.top + 0.1, { sharp: false });
  m.plate(12, 35.6, 11.6, 2.4, 0.9, 1.15, plastic('#1f86e8')).box(-0.05, 40.4, 0.5, 4.6, 2.2, plastic('#26282c'), { up: 5.6 });
  m.box(12, 48, 9, 0.1, 3.2, hole, { up: 8.4, round: 0 }).box(12, 0, 20.6, 0.1, 5.1, hole, { up: 0.3, round: 0 });
  m.box(12, 45.6, 10, 5.4, 5.2, plastic('#ecebe6'), { up: 0.3 }).box(12, 48.32, 7.4, 0.1, 3.6, hole, { up: 1.2, round: 0 });
  for (const s of m.spots) m.pins.push({ ...s, up: [4.1, 1.6, 3][s.row], way: [0, s.y ? 1 : -1] });
}

// What is in a wall of a device that comes in a case. side: which wall, along: where on that, from its far or its left end, up: how high. Each is the middle of the thing
const WALLS = { near: (m, at) => [at, m.d, 0], far: (m, at) => [at, 0, 180], left: (m, at) => [0, at, 90], right: (m, at) => [m.w, at, -90] };
// An opening, a button or a socket with round corners. out: how far it sticks out
function inWall(m, side, along, up, w, h, r, material, out = 0.06) {
  const [x, y, turn] = WALLS[side](m, along);
  return m.trim(new ExtrudeGeometry(roundRect(new Shape(), -w / 2, -h / 2, w, h, r), { depth: out, bevelEnabled: false, curveSegments: 8 }), material, x, y, up, turn, 0.15);
}
// Print
function onWall(m, side, along, up, w, h, draw) {
  const [x, y, turn] = WALLS[side](m, along);
  const print = new Surface({ map: m.own(picture(w, h, draw)), transparent: true, roughness: 0.6, depthWrite: false });
  return m.mesh(new PlaneGeometry(w, h).translate(0, 0, 0.04).rotateY((-turn * Math.PI) / 180).translate(x, up, y), m.own(print), false);
}
function usbIn(m, side, along, up) {
  inWall(m, side, along, up, 9.2, 3.5, 1.7, steel(), 0.12);
  inWall(m, side, along, up, 8.5, 2.8, 1.35, hollow(), 0.16);
  inWall(m, side, along, up, 6.6, 0.7, 0.2, plastic('#222326'), 0.2);
}
// Its port for a Grove cable, which is the row with a cable in the catalogue. low: how high its underside lies
function grove(m, side, low) {
  const [port, k] = [m.spots.filter((s) => s.cable), side === 'near' ? 'x' : 'y'];
  const middle = port.reduce((sum, s) => sum + s[k], 0) / port.length;
  inWall(m, side, middle, low + 2.6, 10.4, 5.2, 0.4, plastic('#e4e5e3'), 0.35);
  inWall(m, side, middle, low + 2.8, 8.6, 3.8, 0.3, plastic('#8b8d90'), 0.38);
  for (const s of port) {
    inWall(m, side, s[k], low + 2.8, 0.6, 0.6, 0.1, tin(), 0.5);
    m.pins.push({ ...s, up: low + 2.8, way: side === 'near' ? [0, 1] : [-1, 0] });
  }
}

// Its two rows of sockets are on its back, so their wires come out at the edge beside them. Sizes and places are from the maker's 3D model, and colours from its photos
function atoms3(m) {
  const white = plastic('#e9eaeb');
  m.plate(12, 12, 24, 24, 12.7, 3, white, { up: 0.2, bevel: 0.6 }).plate(12, 12, 24.04, 24.04, 0.1, 3.02, plastic('#a9abae'), { up: 5.3 });
  m.top = 12.9;
  m.box(12, 12, 17, 17, 0.1, GLASS(), { round: 0 }).screen(12, 12, 15.21, 15.21, m.top + 0.1, { sharp: false });
  inWall(m, 'left', 7.5, 6.35, 6.2, 8.9, 1, plastic('#77797c'));
  inWall(m, 'left', 7.5, 6.35, 5, 7.7, 0.7, white, 0.3); // RESET
  onWall(m, 'near', 12, 10.9, 17.6, 2.1, (ink) => { // the tape below its display, which shows through a slot
    ink.box(0, 0, 17.6, 2.1, '#141517');
    for (let x = -1; x < 17; x += 2.6) ink.shape([[x, 2.1], [x + 1.3, 2.1], [x + 2.5, 0], [x + 1.2, 0]], '#e9c81e');
  });
  usbIn(m, 'near', 12, 7.6);
  grove(m, 'near', 0.3);
  for (const s of m.spots) if (!s.cable) m.pins.push({ ...s, x: s.x < 12 ? 0 : 24, up: 1.6, way: [s.x < 12 ? -1 : 1, 0] });
}

// The keys of a Cardputer, row by row. Behind each is what it gives with shift
const KEYS = ['esc 1! 2@ 3# 4$ 5% 6^ 7& 8* 9( 0) -_ =+ del', 'tab Q W E R T Y U I O P [{ ]} \\|', 'fn Aa A S D F G H J K L ;: \'" ok', 'ctrl opt alt Z X C V B N M ,< .> /? ␣'].map((row) => row.split(' '));
const KEY_COLORS = { esc: '#ee6a35', fn: '#ee6a35', Aa: '#2f66ad', opt: '#36b98b', del: '#17181a', ok: '#17181a', tab: '#c3c5c8', ctrl: '#c3c5c8', alt: '#c3c5c8' };

// Both of them. Sizes and places are from the maker's 3D models, and colours, print and the places at the far side from its photos. The Adv has a double row of sockets there, and one for headphones
function cardputer(m) {
  const isAdv = m.part.type === 'm5stack-cardputer-adv';
  const [shell, light, black] = [plastic('#b9bbbe'), plastic('#dcdde0'), paint('#08090a', 0.9)];
  m.plate(42, 27, 83.4, 53.4, isAdv ? 8.8 : 7.8, 2.8, isAdv ? plastic('#54575b') : shell, { up: 0.2, bevel: 0.6 });
  if (!isAdv) m.plate(42, 27, 83.6, 53.6, 1, 2.8, paint('#8f9c86', 0.6), { up: 8 }); // its circuit board shows between the halves of its case
  m.plate(42, 27, 84, 54, 7, 3, shell, { up: 9, bevel: 0.3 });
  // The higher part at the far side, with an opening for the display, and the slope in front of it
  const high = new Shape().moveTo(0, -18).lineTo(84, -18).lineTo(84, -3).absarc(81, -3, 3, 0, Math.PI / 2).lineTo(3, 0).absarc(3, -3, 3, Math.PI / 2, Math.PI).lineTo(0, -18);
  high.holes.push(roundRect(new Path(), 20.9, -17.7, 25.2, 14.8, 0.8));
  m.solid(soften(new ExtrudeGeometry(high, { depth: 5.1, bevelSize: 0.25, bevelThickness: 0.25, bevelOffset: -0.25, bevelSegments: 2, curveSegments: 10 }).rotateX(-Math.PI / 2)), shell, 0, 0, 14.25);
  m.solid(new ExtrudeGeometry(new Shape([[-17.9, 14], [-17.9, 19.6], [-18, 19.6], [-21.6, 16], [-21.6, 14]].map((p) => new Vector2(...p))), { depth: 84, bevelEnabled: false }).rotateY(Math.PI / 2), shell, 0, 0, 0);
  m.top = 19.6;
  m.box(33.5, 10.3, 25.2, 14.8, 1, GLASS(), { up: 17.3, round: 0 }).screen(33.6, 10.4, 24.4, 14.3, 18.35, { sharp: false }); // in the real one it lies deeper, and who looks from the side doesn't see all of it
  for (const x of [13, 54.5]) m.rod(x, 17.6, 2.6, 3.62, shell, { up: 16 }).rod(x, 17.6, 1.9, 0.15, steel(), { up: 19.6 }).rod(x, 17.6, 0.9, 0.03, black, { up: 19.75, sides: 6 });
  m.decal(10.1, 8.9, 17, 13.8, m.top, (ink) => {
    ink.box(0, 0, 17, 13.8, '#eceded', 1);
    for (const [x, y, color] of [[1, 1.2, '#2f9fd0'], [16, 1.2, '#ee6a35'], [1, 9.6, '#ee6a35'], [16, 9.6, '#2f9fd0']]) ink.line([[x, y + (y < 5 ? 1.6 : -1.6)], [x, y], [x + (x < 5 ? 1.6 : -1.6), y]], color, 0.35);
    const [small, large] = [{ color: '#2a2c2f', font: SANS, weight: 500 }, { color: '#17181a', font: SANS, weight: 800 }];
    if (isAdv) (ink.text('CARDPUTER', 8.5, 3.4, 2, small), ink.text('ADV', 8.5, 7.2, 4.4, large));
    else (ink.text('CARD', 8.5, 3.9, 4, large), ink.text('COMPUTER', 8.5, 7.5, 2.1, small));
    ink.text('MIC', 8.5, 12, 1.5, small);
  });
  m.decal(52.2, 5, 9.4, 6, m.top, (ink) => ink.text('M5', 4.7, 3, 6, { color: '#b4b7ba', font: SANS, weight: 700 }));
  // The module with its chip, which has its pins printed on it
  m.box(69.8, 10.5, 23.6, 17.8, 1.3, plastic('#17181a'), { up: 18.7, round: 0.3 }).decal(69.8, 10.4, 21.8, 16.2, 20, (ink) => {
    ink.box(0, 0, 21.8, 16.2, '#eceef0', 0.6);
    ink.text('STAMP', 1.6, 8.6, 1.9, { color: '#17181a', turn: -90, font: SANS });
    ink.text(isAdv ? 'S3A' : 'S3', 3.9, 8.6, 3, { color: '#d8452c', turn: -90, font: SANS, weight: 800 });
    ink.box(6.2, 3.6, 3, 7.8, '#17181a', 0.5);
    ink.text('BTN', 7.7, 7.5, 1.6, { turn: -90, font: SANS });
    for (let i = 0; i < 6; i++) ink.box(10.4 + 1.5 * i, 3.8 + 0.5 * (i % 2), 0.6, 7 - 0.9 * (i % 3), '#6c7076', 0.2);
    for (let i = 0; i < 15; i++) ink.disc(1.5 + 1.34 * i, 14.6, 0.55, i < 10 ? '#2aa5dc' : ['#17181a', '#36b98b', '#d8452c', '#e9c81e', '#8e59b5'][i - 10]);
    for (let i = 0; i < 12; i++) ink.disc(5.5 + 1.34 * i, 1.6, 0.55, ['#e9c81e', '#8e59b5', '#36b98b', '#2aa5dc', '#d8452c'][i % 5]);
  });
  // Its 56 keys, and above each row a strip that says what they are
  m.claim(new BoxGeometry(80, 1.1, 25.4), 42, 38.25, 16.55).decal(42, 34.5, 80.8, 26.1, 16, (ink) =>
    KEYS.forEach((row, j) => {
      const y = 1.8 + 7.5 * j;
      ink.box(0, y - 1.75, 80.8, 3.5, '#e6e7e9', 0.5);
      row.forEach((key, i) => {
        const [x, fill] = [2.7 + 5.8 * i, KEY_COLORS[key]];
        if (fill) return (ink.box(x - 2.5, y - 1.6, 5, 3.2, fill, 0.3), ink.text(key, x, y, 1.8, { color: fill === '#c3c5c8' ? '#26282b' : '#ffffff', font: SANS }));
        const way = ',.;/'.indexOf(key[0]); // these are its arrows too
        if (way >= 0) ink.shape([0, 1, 2].map((k) => [Math.PI, Math.PI / 2, -Math.PI / 2, 0][way] + (k * 2 * Math.PI) / 3).map((a) => [x + 1.7 * Math.cos(a), y + 1.7 * Math.sin(a)]), '#ee6a35');
        ink.text(key[0], x - (key[1] ? 0.5 : 0), y, 2.4, { color: '#26282b', font: SANS });
        if (key[1]) ink.text(key[1], x + 1.2, y - 0.5, 1.6, { color: '#2f66ad', font: SANS });
      });
    }),
  );
  for (let i = 0; i < 56; i++) m.trim(new RoundedBoxGeometry(3.8, 1.1, 2.3, 2, 0.5), plastic('#1a1b1d'), 4.3 + 5.8 * (i % 14), 27 + 7.5 * Math.floor(i / 14), 16.5);

  grove(m, 'left', 9);
  inWall(m, 'left', 19.1, 10.3, 4.6, 2.2, 0.2, black);
  inWall(m, 'left', 18.1, 10.3, 1.9, 1.5, 0.2, light, 0.4); // at 5VOUT
  onWall(m, 'left', 11.75, 14.5, 18.4, 5.4, (ink) => { // what is in the port, and which way to slide the switch
    [['G', '#17181a'], ['5V', '#d8452c'], ['G2', '#efb612'], ['G1', '#c3c5c8']].forEach(([name, fill], i) => (ink.box(0.2 + 2.5 * i, 0.2, 2.5, 2.3, fill), ink.text(name, 1.45 + 2.5 * i, 1.4, 1.5, { color: i < 2 ? '#ffffff' : '#17181a', font: SANS })));
    ink.text('PORT.A', 13, 1.35, 1.3, { color: '#d8452c', font: SANS });
    const [takes, gives, right, left] = isAdv ? [15, 14.5, 12.2, 17.8] : [14.5, 15.6, 16.6, 13.1]; // the middle of both words, and where the arrow to each side begins
    ink.text('5VIN', takes, 3.1, 1.4, { color: '#26282b', font: SANS });
    ink.text('5VOUT', gives, 4.65, 1.4, { color: '#26282b', font: SANS });
    ink.shape([[right, 2.5], [right + 0.8, 3.1], [right, 3.7]], '#26282b');
    ink.shape([[left, 4.05], [left - 0.8, 4.65], [left, 5.25]], '#26282b');
  });
  usbIn(m, 'right', 10.5, 17.6);
  for (const [n, up] of [[4, 14.1], [5, 12.5], [4, 10.9]]) for (let i = 0; i < n; i++) inWall(m, 'right', 10.3 + 1.85 * (i - (n - 1) / 2), up, 0.9, 0.9, 0.44, black); // in front of its loudspeaker
  for (const x of [62.4, 14.5]) inWall(m, 'far', x, 12.3, 5.2, 7.2, 1.2, light, 0.6); // G0 and RST
  inWall(m, 'far', 50.7, 12.5, 4.8, 3, 1.45, black);
  inWall(m, 'far', 51.6, 12.5, 2.2, 2.2, 1.05, plastic('#3a3c40'), 0.5); // ON and OFF
  inWall(m, 'far', 28.9, 10, 12.6, 1.3, 0.2, black); // the SD card
  if (!isAdv) return;
  inWall(m, 'right', 10.5, 5.4, 5.4, 5.4, 2.65, plastic('#1a1b1d'), 0.1);
  inWall(m, 'right', 10.5, 5.4, 3.6, 3.6, 1.75, hollow(), 0.14);
  inWall(m, 'far', 42, 5.05, 18.2, 5.1, 0.2, plastic(), 0.1);
  for (const s of m.spots) {
    if (s.cable) continue;
    const up = s.row ? 3.8 : 6.3;
    inWall(m, 'far', s.x, up, 1, 1, 0.1, hollow(), 0.14);
    m.pins.push({ ...s, up, way: [0, -1] });
  }
}

// The names are printed on the front of the 4.0 and 4.1, and on the back of the 3.2
function teensy(m) {
  const kind = m.part.type;
  const row = (y) => [3.81, 6.35, 8.89, 11.43, 13.97].map((x) => ({ x, y })); // VBAT, 3V3, GND, PROGRAM, ON/OFF
  const holes = { teensy40: row(33.02), teensy32: row(33.02), teensy41: [...row(45.72), ...grid([4.6], [7.57, 10.11, 12.65, 15.19, 17.73]), ...grid([10.07, 12.07, 14.07], [14.24, 16.24])] }[kind];
  const old = kind === 'teensy32';
  m.pcb(old ? '#0f3528' : '#19412d', { radius: 0.4, size: 0.95, chip: [8.9, { teensy40: 17, teensy41: 29.5, teensy32: 21.6 }[kind], 5], silk: (ink) => rings(ink, holes, 0.72) }).header();
  m.ports();
  const led = (x, y) => m.lamp(x, y, '#ffb454', pinIs('D13'));
  const button = (x, y) => m.push(x, y, '#ead9a4', 3.7);
  if (old) {
    m.chip(8.9, 21.6, 8.4, 8.4, { h: 1.3, text: 'MK20DX256' }).chip(5.8, 7.2, 3.4, 3.4, { legs: 0 }).chip(10.8, 7.2, 3.2, 3.2, { legs: 0 }).quartz(5.6, 13.2, 2.7, 3.5, 0.9).chip(4.9, 29.9, 2, 2, { legs: 0 });
    button(8.9, 30);
    led(12.8, 29.9).grains([9, 11.4], [9, 13.4], [12, 11.4], [12, 13.4], [12, 15.2]);
    return;
  }
  const chip = (y) => m.chip(8.9, y, 10, 10, { legs: 0, h: 1.2, color: '#20253a', text: 'MIMXRT1062' });
  if (kind === 'teensy40') {
    chip(17).chip(12, 8.6, 3.6, 3.6, { legs: 0 }).chip(8, 8.4, 1.5, 2.7, { legs: 2, h: 0.9 }).chip(4.7, 6, 2, 2, { legs: 0 }).chip(5.6, 24, 3, 3, { legs: 0, h: 0.8 });
    m.box(5.5, 27.4, 3, 3, 1.4, inductor()).quartz(12.2, 24.4, 3.2, 2.4, 0.8).quartz(12.6, 28.6, 1.5, 3.2, 0.8);
    button(9.1, 29.9);
    led(5.2, 30.9).grains([9.2, 24.2, 1], [4.8, 9.6]);
  } else {
    chip(29.5).chip(12.1, 9.4, 3.5, 3.5, { legs: 0 }).chip(12, 20.4, 3.8, 3.8, { legs: 0 }).chip(7.9, 8.6, 1.5, 2.6, { legs: 2, h: 0.9 }).chip(7.9, 12.9, 2.2, 2.2, { legs: 0 }).chip(7.9, 17.2, 2.2, 4, { legs: 2, h: 1.2 });
    m.ceramic(6.3, 21.8, 4.5, 2, 1.6, '#d6b45c').box(5.7, 37, 3, 3, 1.4, inductor()).quartz(12.2, 37.6, 3.2, 2.4, 0.8).quartz(13, 42.2, 1.5, 3.2, 0.8).chip(5.8, 41.6, 3.8, 3.8, { legs: 0 });
    button(10, 42.6);
    led(9, 38.8);
    m.box(8.9, 54.6, 9.9, 10.8, 1.5, steel(), { round: 0.15 }).box(8.9, 60.2, 9, 0.8, 0.3, gold(), { round: 0 }); // the SD card goes in from the near end
  }
}

const GLASS = () => paint('#040506', 0.07);

function oled(m) {
  if (m.part.size === '128x32') {
    m.pcb('#12305c', { chip: [22, 6, 3] }).header();
    pane(m, 19.8, 6, 30, 11.5, 1.5).screen(17.9, 4.7, 22.4, 5.6, m.top + 1.5);
    return;
  }
  m.pcb('#0f2f66', { chip: [13.65, 26, 3] }).header();
  pane(m, 13.65, 13.6, 26.7, 19.3, 1.5).screen(13.65, 11.5, 21.74, 10.87, m.top + 1.5);
  ribbon(m, 13.65, 25.3, 12, 3.4, m.top, false);
}

// The larger OLED. Its ribbon goes around the near edge, through a notch.
function sh1106(m) {
  const outline = new Shape([[0, 0], [m.w, 0], [m.w, m.d], [24.7, m.d], [24.7, m.d - 3], [10.7, m.d - 3], [10.7, m.d], [0, m.d]].map(([x, y]) => new Vector2(x, -y)));
  m.pcb('#0f2f66', { outline }).header();
  pane(m, 17.7, 16.75, 34.5, 23, 1.5).screen(17.7, 14.7, 29.42, 14.7, m.top + 1.5);
  m.box(17.7, 25.4, 13, 5.4, 0.12, plastic('#7d4616'), { up: m.top + 1.5, round: 0 }).box(17.7, 29.3, 13, 2.6, 1.5, paint('#7d4616', 0.3), { round: 0.6 });
  ribbon(m, 17.7, 25.4, 13, 5.4, m.top + 1.62, false);
}

// 0.96 inch. The ribbon of the glass is at its left.
function st7735(m) {
  m.pcb('#12305c', { silk: (ink) => ink.text('0.96 80x160 IPS', 15, 21.6, 1.5) }).header();
  m.box(14.9, 12, 27.95, 13.5, 1.6, paint('#dcdedf', 0.45), { round: 0.2 }).box(16.4, 12, 24.4, 13, 0.1, GLASS(), { up: m.top + 1.58, round: 0 }).box(2.4, 12, 3, 11, 0.1, plastic('#7d4616'), { up: m.top + 1.58, round: 0 });
  ribbon(m, 2.4, 12, 3, 11, m.top + 1.68, true);
  m.screen(16.4, 12, 21.7, 10.8, m.top + 1.68, { sharp: false });
}

// 1.8 inch, with the holes for an SD card at the far edge
function st7735Large(m) {
  m.pcb('#9b1c20', { silk: (ink) => (rings(ink, [0, 1, 2, 3].map((i) => ({ x: 13.44 + i * 2.54, y: 2.5 }))), ink.text('SD', 24.4, 2.5, 1.3)) }).header();
  m.box(17.25, 29, 34, 46, 2.6, paint('#e4e5e4', 0.42), { round: 0.3 }).box(17.25, 26, 32.4, 38.6, 0.2, GLASS(), { up: m.top + 2.5, round: 0.08 }).box(17.25, 48.6, 18, 5.6, 0.2, plastic('#7d4616'), { up: m.top + 2.5, round: 0 });
  ribbon(m, 17.25, 48.6, 18, 5.6, m.top + 2.7, false);
  m.screen(17.25, 24.9, 28.03, 35.04, m.top + 2.7, { sharp: false });
}

// Round, 1.28 inch
function gc9a01(m) {
  const r = m.w / 2;
  const side = Math.sqrt(r * r - 11.5 * 11.5); // from its middle to where the part with the pins begins
  const outline = new Shape().absarc(r, -r, r, Math.atan2(-side, 11.5), Math.PI + Math.atan2(side, 11.5), false);
  outline.lineTo(r - 11.5, 2 - m.d).absarc(r - 9.5, 2 - m.d, 2, Math.PI, 1.5 * Math.PI, false).lineTo(r + 9.5, -m.d).absarc(r + 9.5, 2 - m.d, 2, 1.5 * Math.PI, 2 * Math.PI, false);
  m.pcb('#1c3f73', { outline, size: 1.05 }).header();
  const chin = new Shape([[-7.8, 14], [7.8, 14], [6.2, 20.3], [-6.2, 20.3]].map(([x, y]) => new Vector2(r + x, -r - y)));
  m.rod(r, r, 17.8, 1.6, GLASS(), { sides: 96 }).solid(new ExtrudeGeometry(chin, { depth: 1.6, bevelEnabled: false }).rotateX(-Math.PI / 2), GLASS(), 0, 0, m.top);
  m.screen(r, r, 32.4, 32.4, m.top + 1.6, { sharp: false, round: true });
}

// The same with touch: a larger glass, and a socket for a cable on the back
function roundTouch(m) {
  if (!m.boxed) m.lift(4.2);
  const r = m.w / 2;
  const side = Math.sqrt(18.5 * 18.5 - 8.7 * 8.7);
  const outline = new Shape().absarc(r, -r, 18.5, Math.atan2(-side, 8.7), Math.PI + Math.atan2(side, 8.7), false);
  outline.lineTo(r - 7.1, -m.d).lineTo(r + 7.1, -m.d);
  m.pcb('#15467c', { outline, labels: false });
  m.rod(r, r, r, 2.6, GLASS(), { up: m.top + 0.4, sides: 96 }).box(r, r, 26, 26, 0.5, plastic(), { round: 0 }).box(r, 38.2, 14, 2.8, 1.5, plastic('#8a5a24'), { round: 0.3 });
  m.screen(r, r, 32.4, 32.4, m.top + 3, { sharp: false, round: true });
  standoffs(m, 1.75, 2.4);
  m.round = r;
  cabled(m, [r, 12.6, 19, 6], 1.25, 3.6);
}

// Paper that is printed on with electricity. It stays white until then. Its glass, its picture, its ribbon and the socket for its cable as [left, far, right, near], when it
// lies on its side
const PAPER = {
  65: [[2.5, 0.4, 61.7, 29.6], [5.67, 3, 54.22, 26.71], [61.7, 8.2, 67.2, 22.6], [21.6, 0, 42.6, 6]],
  89.5: [[5.2, 0.3, 84.2, 37.1], [14.05, 4.2, 80.94, 33.25], [-0.4, 10.5, 5.2, 27], [83.5, 9.5, 89.5, 30]],
  48: [[4.9, 0.2, 42.9, 32.6], [12.7, 2.4, 40.3, 30], [-0.5, 8.9, 4.9, 22.9], [42, 6.4, 48, 27]],
};

function epaper(m) {
  if (!m.boxed) m.lift(5);
  const upright = m.d > m.w; // then it is the same, turned clockwise
  const [glass, view, tail, socket] = PAPER[Math.max(m.w, m.d)];
  // the paper is glued onto a larger glass. What sticks out of that carries the chip that drives it, beside the ribbon
  const [sheet, bare] = tail[0] > glass[0] ? [[glass[0], glass[1], view[2] + 1.3, glass[3]], [view[2] + 1.3, glass[1], glass[2], glass[3]]] : [[view[0] - 1.3, glass[1], glass[2], glass[3]], [glass[0], glass[1], view[0] - 1.3, glass[3]]];
  const lying = ([x0, y0, x1, y1]) => (([a, b, c, d]) => [(a + c) / 2, (b + d) / 2, c - a, d - b])(upright ? [m.w - y1, x0, m.w - y0, x1] : [x0, y0, x1, y1]);
  const layer = (area, h, up, material) => (([x, y, w, d]) => m.trim(new RoundedBoxGeometry(w, h, d, 1, 0.08), material, x, y, up + h / 2))(lying(area));
  m.pcb('#1c5a8c', { radius: 2, labels: false });
  const [x, y, w, d] = lying(glass);
  const [u, v, across, along] = lying(tail);
  m.claim(new BoxGeometry(w, 1.1, d), x, y, m.top + 0.55).claim(new BoxGeometry(across, 0.3, along), u, v, m.top + 0.35);
  layer(glass, 0.6, m.top, paint('#87918d', 0.06)).trim(new BoxGeometry(across, 0.12, along), plastic('#7d4616'), u, v, m.top + 0.42);
  layer(sheet, 1.1, m.top, paint('#e2e2da', 0.62));
  ribbon(m, u, v, across, along, m.top + 0.48, !upright);
  const [bx, by, bw, bd] = lying(bare);
  const long = 0.62 * Math.max(bw, bd);
  m.decal(bx, by, bw, bd, m.top + 0.6, (ink) => {
    const at = (s, t) => (upright ? [bw * s, bd * t] : [bw * t, bd * s]); // s: along the edge, t: across it
    for (let i = 0; i < 60; i++) for (const [from, to] of [[0.02, 0.4], [0.6, 0.98]]) ink.line([at((i + 0.5) / 60, from < 0.5 ? from : to), at(0.5 + ((i + 0.5) / 60 - 0.5) * 0.6, from < 0.5 ? to : from)], '#626c69', 0.07);
  }, 0, { rough: 0.1, metal: 0.6 });
  m.trim(new BoxGeometry(upright ? long : 1, 0.3, upright ? 1 : long), paint('#15171b', 0.12, 0.4), bx, by, m.top + 0.75);
  const [px, py, pw, pd] = lying(view);
  m.screen(px, py, pw, pd, m.top + 1.1, { paper: true, idle: (ink) => ink.box(0, 0, pw, pd, '#dad9cf') });
  cabled(m, lying(socket), 2, 5);
}

function st7789(m) {
  const [w, d, y, glass] = m.part.size === '240x320' ? [30.6, 40.8, 27.9, [36, 51.8]] : [27.7, 27.7, 20.3, [31.5, 35.1]];
  m.pcb('#14161a').header();
  pane(m, m.w / 2, m.d / 2, ...glass, 1.6).screen(m.w / 2, y, w, d, m.top + 1.6, { sharp: false });
}

// Displays with touch: glass from side to side, the pins at the near edge, and the holes for an SD card at the far one. glass, picture: width, depth and how far down its middle is
function touchscreen(m, { glass: [gw, gd, gy], picture: [w, d, y] }) {
  const x = m.w / 2;
  m.pcb('#9b1c20', { silk: (ink) => (rings(ink, [-1.5, -0.5, 0.5, 1.5].map((i) => ({ x: x + i * 2.54, y: 2.4 }))), ink.text('SD', x + 7, 2.4, 1.4)) }).header();
  m.box(x, gy, gw, gd, 3.9, paint('#e4e5e4', 0.42), { round: 0.3 }).box(x, gy, gw - 0.4, gd - 0.4, 0.2, GLASS(), { up: m.top + 3.8, round: 0.08 });
  m.screen(x, y, w, d, m.top + 4, { sharp: false });
}

// Character displays: columns and rows of cells of 5 x 8 dots, in a frame of sheet metal that is bent around the edge of the board
function lcd(m) {
  const big = m.part.size === '20x4';
  const [cols, rows] = m.part.size.split('x').map(Number);
  const [w, d, y] = big ? [76, 25.4, 30] : [64.5, 15.3, 18.6];
  const [bw, bd] = big ? [96.6, 40] : [71.4, 24.6];
  const [ground, cell] = m.part.color === 'green' ? ['#7d9a1c', '#738f19'] : ['#1233a8', '#0f2c96'];
  m.pcb('#0c4a30', { radius: 0.6, labels: !m.part.type.endsWith('i2c') });
  const black = paint('#0c0d0f', 0.4, 0.2, { finish: BRUSHED });
  m.claim(new RoundedBoxGeometry(bw, 7, bd, 2, 0.5), m.w / 2, y, m.top + 3.5).claim(new BoxGeometry(w + 1.6, 0.3, d + 1.6), m.w / 2, y, m.top + 7);
  const frame = roundRect(new Shape(), 0.5 - bw / 2, 0.5 - bd / 2, bw - 1, bd - 1, 0.6);
  frame.holes.push(roundRect(new Path(), -w / 2 - 0.4, -d / 2 - 0.4, w + 0.8, d + 0.8, 0.3));
  m.trim(soften(new ExtrudeGeometry(frame, { depth: 6.1, bevelSize: 0.5, bevelThickness: 0.5, bevelSegments: 4, curveSegments: 6 }).rotateX(-Math.PI / 2)), black, m.w / 2, y, m.top + 0.4, 0, 0.3);
  for (const u of [-0.42, -0.15, 0.15, 0.42]) for (const v of [-1, 1]) m.trim(new BoxGeometry(2, 0.3, 1.6).rotateY(0.5), black, m.w / 2 + u * bw, y + v * (bd / 2 + 0.5), m.top + 0.2); // its tabs, twisted so that it stays
  // how it looks with power and nothing written on it; proportions of the picture that the virtual display gives
  const [cw, ch] = [w / (cols * 30 + 31), d / (rows * 45 + 31)];
  m.trim(new BoxGeometry(w + 0.8, 0.1, d + 0.8), paint('#05070c', 0.2), m.w / 2, y, m.top + 6.3).screen(m.w / 2, y, w, d, m.top + 7.2, {
    sharp: false, deep: 0.8,
    idle(ink) {
      ink.box(0, 0, w, d, ground);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) ink.box((18 + c * 30) * cw, (18 + r * 45) * ch, 25 * cw, 40 * ch, cell);
    },
  });
  if (!m.part.type.endsWith('i2c')) {
    m.header();
    return;
  }
  m.box(m.spots[0].x + 21, m.spots[1].y + 1.3, 38, 17, 1.4, plastic('#14161a'), { up: m.floor - 1.5, round: 0.2 });
  for (const s of m.spots) {
    m.box(-3.4, s.y, 8.4, PIN, PIN, gold(), { up: m.floor - 0.4, round: 0.1 }).box(-0.2, s.y, 2.5, 2.5, 2.5, plastic(), { up: m.floor - 1.3, round: 0.3 });
    m.pins.push({ ...s, x: -1.6, up: m.floor, way: [-1, 0] });
  }
  m.decal(4.6, m.spots[1].y + 1.3, 5.6, 11, m.top, (ink) => m.spots.forEach((s, i) => ink.text(s.pin, 0.3, 1.7 + i * 2.54, 1.22, { align: 'left' })));
}

const SEGMENTS = { a: [[1.5, 0], [8.5, 0]], b: [[9.1, 0.8], [9.1, 7.2]], c: [[9.1, 8.8], [9.1, 15.2]], d: [[1.5, 16], [8.5, 16]], e: [[0.9, 8.8], [0.9, 15.2]], f: [[0.9, 0.8], [0.9, 7.2]], g: [[1.5, 8], [8.5, 8]] };

// Digits that are off: milky eights behind a dark face, slanted a little
function digits(ink, w, d, n, colon) {
  const s = (d * 0.7) / 16;
  const milk = '#74726b';
  ink.box(0, 0, w, d, '#1c1c1f');
  for (let i = 0; i < n; i++) {
    const left = (w * (i + 0.5)) / n - 5 * s;
    const top = d * 0.15;
    const at = ([x, y]) => [left + (x + (16 - y) * 0.09) * s, top + y * s];
    for (const line of Object.values(SEGMENTS)) ink.line(line.map(at), milk, 1.5 * s);
    ink.disc(left + 11.4 * s, top + 16 * s, 0.85 * s, milk);
  }
  if (colon) for (const y of [0.38, 0.62]) ink.disc(w / 2 + 0.4, d * y, 0.85 * s, milk);
}

function sevenSegments(m) {
  m.top = m.plugged ? 0.6 : 1.4;
  m.legs().box(m.w / 2, m.d / 2, m.w, m.d, 7.8, plastic('#1a1b1e'), { round: 0.25 });
  m.screen(m.w / 2, m.d / 2, m.w - 0.6, m.d - 0.6, m.top + 7.8, { sharp: false, idle: (ink) => digits(ink, m.w - 0.6, m.d - 0.6, m.part.type === '7seg-1' ? 1 : 4) });
}

function clockDisplay(m) {
  m.pcb('#14161a').header();
  m.box(24.4, 12, 30.2, 14, 7, plastic('#1a1b1e'), { round: 0.25 }).screen(24.4, 12, 29.6, 13.4, m.top + 7, { sharp: false, idle: (ink) => digits(ink, 29.6, 13.4, 4, true) });
}

function bme280(m) {
  m.pcb('#15171b', { chip: [m.w / 2, 5, 1.6] }).header();
  m.box(m.w / 2 - 1, 4, 2.5, 2.5, 0.95, steel(), { round: 0.2 }).rod(m.w / 2 - 1.6, 3.5, 0.2, 0.02, paint('#0a0a0b', 0.9), { up: m.top + 0.95 }).grains([3, 3.4, 1], [3, 6.2, 1], [9.6, 6.4]).window({ kind: 'air', x: m.w / 2 - 1, y: 4.4, w: 9, d: 6, up: m.top + 1 });
}

// The small boards of Adafruit with sockets for STEMMA QT cables. Places are from its board files, colours from its photos. Its name is smaller if there are pins at the far edge, too
function stemma(m, text, more) {
  const isFull = m.spots.some((s) => s.y < 5);
  m.pcb('#15171b', { radius: 2.54, chip: [12.7, 8.89, 1.6], silk: (ink) => ink.text(text, 12.7, isFull ? 0.95 : 2.6, isFull ? 1.05 : 1.9, { weight: 700 }) }).header();
  qwiicSockets(m).chip(7.9, 8.9, 1.6, 2.9, { legs: 2 }).lamp(3.6, 4.9, '#5fe08a', always).grains([17.2, 7.6, 1], [17.2, 9.4, 1]);
  more(m);
}

// The metal can of a BME280 or BMP280, with the hole that the air comes in through. (x, y) is its middle
function can280(m, x, y) {
  m.box(x, y, 2.5, 2.5, 0.95, steel(), { round: 0.2 }).rod(x - 0.6, y - 0.5, 0.2, 0.02, paint('#0a0a0b', 0.9), { up: m.top + 0.95 }).window({ kind: 'air', x, y, w: 9, d: 6, up: m.top + 1 });
}

// The BME280 of SparkFun, from its board file and a photo
function bme280Qwiic(m) {
  m.pcb('#b5121b', { chip: [12.7, 12.7, 1.6], silk: (ink) => (ink.text('sparkfun', 12.7, 3, 2.4, { weight: 700 }), ink.text('BME280', 12.7, 6.4, 1.5, { weight: 700 })) }).header();
  qwiicSockets(m, { material: plastic('#1d1e21') }).lamp(3.2, 19.8, '#ff5a5a', always).grains([7.6, 16.5, 1], [9.2, 16.5, 1], [16.5, 11.3, 1], [16.5, 14.6, 1], [19.1, 18.4], [9, 9.7]);
  can280(m, 12.7, 12.7);
}

// The OLEDs of Adafruit with sockets for STEMMA QT cables on their back. In its board files they are seen from there
function oledStemma(m) {
  const arc = (x, y, from, to) => Array.from({ length: 13 }, (_, i) => ((from + ((to - from) * i) / 12) * Math.PI) / 180).map((a) => [x + 2.54 * Math.cos(a), y + 2.54 * Math.sin(a)]);
  const around = [...arc(2.54, 2.54, 180, 270), ...arc(26.67, 2.54, 270, 360), ...arc(26.67, 29.21, 0, 180), [24.13, 26.67], [5.08, 26.67], ...arc(2.54, 29.21, 0, 180)];
  m.pcb('#0d63a8', { outline: new Shape(around.map(([x, y]) => new Vector2(x, -y))), labels: false, silk: (ink) => namesBeside(m, ink, -1.7) }).header();
  pane(m, 14.6, 14.25, 26.7, 19.3, 1.5).screen(14.6, 12.15, 21.74, 10.87, m.top + 1.5);
  ribbon(m, 14.6, 25.2, 12, 2.9, m.top, false);
  qwiicSockets(m, { back: true });
}

function oledStemmaSmall(m) {
  m.pcb('#0f4fa0', { radius: 2.54, labels: false, silk: (ink) => (ink.text('0.91" OLED Display', 16.5, 2.6, 1.7, { weight: 700 }), namesBeside(m, ink, 1.8)) }).header();
  pane(m, 15.4, 10.6, 30, 11.5, 1.5).screen(13.5, 9.3, 22.4, 5.6, m.top + 1.5);
  ribbon(m, 31.6, 11.6, 2.6, 7.6, m.top, true);
  qwiicSockets(m, { back: true });
}

// The names of a row of pins between that and the edge, because on the other side the glass would cover them
const namesBeside = (m, ink, by) => m.spots.forEach((s) => (ink.disc(s.x, s.y, 0.95, PLATE), ink.disc(s.x, s.y, 0.5, DRILLED), ink.text(printed(m.part, s.pin), s.x, s.y + by, 1, { weight: 700 })));

function breakout(m, color, text, size, more) {
  m.pcb(color, { chip: [m.w / 2, m.d * 0.58, size * 0.7] }).header();
  m.chip(m.w / 2, m.d * 0.58, size, size, { text, legs: size < 3.5 ? 2 : 0 });
  more?.(m);
}

// A TO-92: a round body with a flat side, which looks towards you. lines: what is printed there, each as [text, how far from its top, size]
function to92(m, lines) {
  const up = (m.top = m.plugged ? 3 : 1.2);
  const outline = new Shape().absarc(0, 0, 2.4, (200 * Math.PI) / 180, (340 * Math.PI) / 180, true);
  const [x, y] = [m.w / 2, m.d / 2];
  m.legs().claim(new ExtrudeGeometry(outline, { depth: 4.8, bevelEnabled: false, curveSegments: 24 }).rotateX(-Math.PI / 2), x, y, up);
  m.trim(soften(new ExtrudeGeometry(outline, { depth: 4.5, bevelSize: 0.15, bevelThickness: 0.15, bevelOffset: -0.15, bevelSegments: 2, curveSegments: 24 }).rotateX(-Math.PI / 2)), paint(EPOXY, 0.58, 0, { finish: GRAIN }), x, y, up + 0.15, 0, 0.3);
  front(m, 3.6, 3.4, [x, y + 0.835, up + 2.5], (ink) => lines.forEach(([line, at, size]) => ink.text(line, 1.8, at, Math.min(size, 5.4 / line.length), { color: '#9a9ea5', font: SANS })));
}

// A picture on an upright face that looks towards you. at: its middle, as [x, y, up]
function front(m, w, h, [x, y, up], draw) {
  m.mesh(new PlaneGeometry(w, h).translate(x, up, y), m.own(new Surface({ map: m.own(picture(w, h, draw)), transparent: true, roughness: 0.7, depthWrite: false })), false);
}

function tmp36(m) {
  to92(m, [['TMP36', 0.9, 0.95], ['GT9Z', 1.95, 0.72], ['#2548', 2.8, 0.6]]);
  m.window({ kind: 'air', x: m.w / 2, y: m.d / 2, w: 9, d: 7, up: m.top + 4.8 });
}

// What tells a part from others that look the same, such as 2N3904 or 104. One picture from scripts/pictures.mjs stands for all of them, so there it is left out
const mark = (m, text) => (m.part.unmarked ? '' : text);
// What is printed on one of these: its size, or of a size that only says NPN or PNP and the order of its legs, the name
const markOf = (m) => mark(m, m.part.size.includes(' ') ? (m.part.name ?? m.part.size.split(' ')[0]) : m.part.size);

function transistor(m) {
  to92(m, [[markOf(m), 1.1, 0.95], ['K51', 2.3, 0.72]]);
}

// A TO-220, upright on its legs. The metal tab with its hole stands behind the plastic
function to220(m, mark, batch) {
  const up = (m.top = m.plugged ? 4 : 2.2);
  const x = m.w / 2;
  m.legs();
  for (const s of m.spots) m.trim(new BoxGeometry(1.25, up - 0.6, 0.5), tin(), s.x, s.y, 0.6 + (up - 0.6) / 2);
  const tab = roundRect(new Shape(), -5.1, 0, 10.2, 15.3, 0.3);
  tab.holes.push(new Path().absarc(0, 12.6, 1.85, 0, 2 * Math.PI, true));
  m.claim(new BoxGeometry(10.2, 15.3, 1.3), x, 0.65, up + 7.65).trim(new ExtrudeGeometry(tab, { depth: 1.3, bevelEnabled: false, curveSegments: 32 }), steel(), x, 0, up, 0, 0.25);
  m.claim(new BoxGeometry(10, 9, 3.2), x, 2.9, up + 4.5).trim(new RoundedBoxGeometry(10, 9, 3.2, 1, 0.25), paint(EPOXY, 0.58, 0, { finish: GRAIN }), x, 2.9, up + 4.5, 0, 0.3);
  front(m, 9, 6, [x, 4.515, up + 4.8], (ink) => [[mark, 1.9, 1.7], [batch, 4, 1.1]].forEach(([line, at, size]) => ink.text(line, 4.5, at, Math.min(size, 13.5 / line.length), { color: '#9a9ea5', font: SANS })));
}

function lightSensor(m) {
  m.pcb('#14161a', { chip: [7.5, 6, 2] }).header();
  m.window({ kind: 'lamp', x: 7.5, y: 5, r: 2.9, up: m.top + 2 });
  // a disc of ceramics with a winding track that lets more through in the light, between two combs of metal, all under clear resin
  m.rod(7.5, 5, 2.6, 2, paint('#cdbfa3', 0.4)).decal(7.5, 5, 4.9, 4.9, m.top + 2, (ink) => {
    ink.disc(2.45, 2.45, 2.4, '#c4c0b2');
    const rows = [0.95, 1.45, 1.95, 2.45, 2.95, 3.45, 3.95];
    const half = (y) => Math.sqrt(2.05 ** 2 - (y - 2.45) ** 2) - 0.15;
    ink.line(rows.flatMap((y, i) => (([a, b]) => (i % 2 ? [b, a] : [a, b]))([-1, 1].map((way) => [2.45 + way * Math.min(half(y), half(rows[i + (i % 2 ? (way < 0 ? 1 : -1) : (way < 0 ? -1 : 1))] ?? y)), y]))), '#a5401a', 0.24);
  }, 0, { rough: 0.08 });
}

// It lies as it goes into the earth: the socket at the far end, its point towards you
function soilProbe(m) {
  m.lift(0.3);
  const { w, d } = m;
  const outline = new Shape([[0, 0], [w, 0], [w, 16.8], [w - 1.4, 18.2], [w - 1.4, 19.8], [w, 21.2], [w, d - 14.4]].map(([x, y]) => new Vector2(x, -y)));
  outline.quadraticCurveTo(w, 12.2 - d, w - 2, 10.2 - d).lineTo(w / 2, -d).lineTo(2, 10.2 - d).quadraticCurveTo(0, 12.2 - d, 0, 14.4 - d);
  for (const [x, y] of [[0, 21.2], [1.4, 19.8], [1.4, 18.2], [0, 16.8]]) outline.lineTo(x, -y);
  const small = [[3.6, 9.3], [6.4, 10], [5.2, 18.6], [7.6, 18.6], [11.2, 18.6], [18.4, 18.8], [20.5, 14], [18.3, 14], [18.1, 9.8], [20.5, 9.8]];
  const [copper, seam] = [{ color: '#26282d', rough: 0.34, high: 0.6 }, { color: '#0c0d0f', rough: 0.4, high: 0.25 }];
  m.pcb('#17181b', {
    outline, labels: false, gloss: 0.38,
    silk(ink) {
      // the copper in the earth shines through as two loops around each other
      const loop = (by) => [[by, 24 + by], [by, d - 14 - by * 0.4], [w / 2, d - 2.4 - by * 1.4], [w - by, d - 14 - by * 0.4], [w - by, 24 + by], [by, 24 + by]];
      ink.shape(loop(0.9), copper);
      for (const by of [3.1, 6.4]) ink.line(loop(by), seam, 0.7);
      ['Capacitive Soil', 'Moisture Sensor v1.2'].forEach((words, i) => ink.text(words, 8.6 + i * 6.6, 84, 4.6, { turn: -90, align: 'left', weight: 500, font: SANS }));
      for (const [x, y] of small) ink.frame(x - 0.85, y - 1.45, 1.7, 2.9, CHALK, 0.14);
      for (const s of m.spots) ink.text(printed(m.part, s.pin), s.x, 6.2, 1.05, { turn: -90 });
    },
  });
  m.chip(12.8, 11.4, 3.9, 4.9, { legs: 2, text: 'TLC555' }).chip(4.9, 14, 1.4, 2.8, { legs: 2 }).grains(...small.map(([x, y]) => [x, y, 1]));
  m.box(13.8, 18.6, 1.5, 3.4, 1.4, paint('#a01d20', 0.12, 0, { transparent: true, opacity: 0.9 }), { round: 0.7 }); // a diode in a tube of glass
  for (const y of [17.1, 20.1]) m.trim(new CylinderGeometry(0.72, 0.72, 0.5, 20).rotateX(Math.PI / 2), tin(), 13.8, y, m.top + 0.72);
  nylon(m, m.spots[1].x, 0.3, 3);
  m.pads = true;
  for (const s of m.spots) m.pins.push({ ...s, up: m.top + 2.3, way: [0, -1] });
}

function servo(m) {
  m.pads = true; // the three leads come straight out of the housing
  const blue = paint('#1058c8', 0.32), rim = paint('#093788', 0.38), white = paint('#f6f5e9', 0.4);
  m.box(16, 6, 23, 12, 21.5, blue, { up: 0, round: 0.6 }).box(16, 6, 23.1, 12.1, 0.45, rim, { up: 3 });
  const tabs = roundRect(new Shape(), 0, -12, 32, 12, 1);
  for (const x of [2.25, 29.75]) tabs.holes.push(new Path().absarc(x, -6, 1.1, 0, Math.PI * 2));
  m.solid(new ExtrudeGeometry(tabs, { depth: 1.5, bevelEnabled: false }).rotateX(-Math.PI / 2), blue, 0, 0, 16);
  m.rod(10.5, 6, 6, 4, blue, { up: 21.5 }).rod(16, 6, 3, 3.8, blue, { up: 21.5 });
  m.rod(10.5, 6, 3.6, 0.8, rim, { up: 25.5 }).rod(10.5, 6, 3, 3, white, { up: 26.3 }).rod(10.5, 6, 1.4, 0.6, steel(), { up: 29.3 });
  for (const s of m.spots) {
    m.box(29.3, s.y, 3.6, 1.8, 1.8, paint({ SIG: '#ec811e', VCC: '#bf2322', GND: '#653b26' }[s.pin]), { up: 1, round: 0.7 });
    m.pins.push({ ...s, up: 1.9, way: [1, 0] });
  }
  const arm = roundRect(new Shape(), -1.9, 1, 3.8, 14, 1.8);
  for (let y = 5; y <= 13; y += 2) arm.holes.push(new Path().absarc(0, y, 0.6, 0, Math.PI * 2));
  const horn = m.mesh(new ExtrudeGeometry(arm, { depth: 1.3, bevelSize: 0.12, bevelThickness: 0.12 }).rotateX(-Math.PI / 2), white);
  horn.position.set(10.5, 27.8, 6);
  m.proud.push([-4.7, -9.2, 27.6, 25.7, 8, 29.4]); // clearance for the whole sweep
  m.live((mine) => {
    const turn = ((90 - (mine?.angle ?? 90)) * Math.PI) / 180;
    if (horn.rotation.y === turn) return false;
    horn.rotation.y = turn;
    return true;
  });
}

// N20 brushed DC micro metal gearmotor with a spinning wheel/hub on its D-shaft.
function dcMotor(m) {
  m.top = 0;
  m.pads = true;
  const brass = paint('#c79d42', 0.32, 0.85, { finish: BRUSHED });
  const can = paint('#c8ccd2', 0.35, 0.9, { finish: BRUSHED });
  const cap = plastic('#1b1d21');
  // Back endcap, brushed steel motor can, and N20 rectangular brass gearbox.
  m.box(1.2, 6, 2.4, 11.4, 9.6, cap, { up: 0.2, round: 0.8 });
  m.box(8.8, 6, 13.2, 11.6, 10, can, { up: 0, round: 2.2 });
  m.box(20.4, 6, 10, 12, 10, brass, { up: 0, round: 0.3 });
  m.box(15.6, 6, 0.8, 12.1, 10.1, steel(), { up: 0, round: 0.1 });
  m.box(25.2, 6, 0.8, 12.1, 10.1, steel(), { up: 0, round: 0.1 });
  for (const [gx, gy] of [[18.5, 4.4], [21.5, 7.6]]) m.rod(gx, gy, 1.9, 0.6, brass, { up: 10 });
  // Two soldered motor leads out the back cap.
  for (const [pin, y, color] of [['+', 4, '#dc3440'], ['-', 8, '#2c2e33']]) {
    m.solid(new CylinderGeometry(0.45, 0.45, 3, 12).rotateZ(Math.PI / 2), plastic(color), -1.2, y, 5);
    m.pins.push({ pin, x: -2.6, y, up: 5, way: [-1, 0] });
  }
  // Rotating steel D-shaft and small spoked wheel hub.
  const wheel = new Group();
  wheel.position.set(29.2, 5, 6);
  m.group.add(wheel);
  const addPart = (geo, mat) => {
    const mesh = new Mesh(shaded(geo, 0.2), mat);
    mesh.castShadow = mesh.receiveShadow = true;
    wheel.add(mesh);
  };
  addPart(new CylinderGeometry(1.5, 1.5, 7.5, 24).rotateZ(Math.PI / 2).translate(-1.2, 0, 0), steel());
  addPart(new CylinderGeometry(6.8, 6.8, 2.4, 32).rotateZ(Math.PI / 2), plastic('#1d1f24'));
  addPart(new CylinderGeometry(4.8, 4.8, 2.55, 24).rotateZ(Math.PI / 2), paint('#e5e7eb', 0.4));
  addPart(new BoxGeometry(2.7, 9.2, 1.2), paint('#2f8f4a', 0.4));
  addPart(new BoxGeometry(2.7, 1.2, 9.2), paint('#2f8f4a', 0.4));
  m.proud.push([25.6, -1.2, 0, 32.8, 13.2, 12.2]);
  m.live((mine) => {
    const turn = ((mine?.angle ?? 0) * Math.PI) / 180;
    if (wheel.rotation.x === turn) return false;
    wheel.rotation.x = turn;
    return true;
  });
}

// TI DRV8833 dual H-bridge breakout (two 6-pin rows across a breadboard gap).
function drv8833(m) {
  m.pcb('#4d1c6e', {
    size: 0.7,
    chip: [9, 10.5, 3.0],
    silk: (ink) => ink.text('DRV8833', 9, 1.9, 1.35, { weight: 700 }),
  }).header();
  m.chip(9, 10.5, 4.4, 5.2, { legs: 2, text: 'DRV8833' });
  m.grains([9, 5.2, 1], [9, 15.6, 1]);
  m.lamp(9, 18.8, '#5fe08a', (mine) => (mine?.sleep ? 0 : 1));
}

// Places are from its maker's size drawing. Most of its names are printed on the back only. They are drawn here, so the print of its buttons and lamps has moved a bit
function superminiC3(m) {
  m.pcb('#14161a', {
    radius: 0.4, size: 0.74, chip: [9.65, 14.55, 3],
    silk(ink) {
      ink.text('BOOT', 5.98, 11, 0.7);
      ink.text('RST', 11.4, 11, 0.7);
      ink.text('PWR', 6.7, 6.6, 0.6);
      ink.text('IO8', 13.4, 12, 0.6);
    },
  }).header().ports();
  m.box(8.92, 21.33, 6.1, 2.05, 1, plastic('#c4484c')).aerial(8.92, 21.33, 6.1, 2.05);
  m.chip(9.65, 14.55, 5, 5, { turn: 45, legs: 0, text: 'ESP32-C3' }).quartz(5.4, 17.7, 3.2, 2.2, 0.7, '40.000').chip(5.3, 13, 2.9, 1.5, { legs: 0 });
  m.push(5.98, 8.75, '#1f2125', 4).push(11.7, 8.75, '#1f2125', 4).lamp(4.8, 6.6, '#ff5a5a', always).lamp(13.4, 11, '#4b8dff', pinLow('GPIO8'));
  m.grains([12.9, 17.6, 1], [13.9, 14.2, 1], [8, 19.2], [11.8, 19]);
}

// The same with an S3. Places are from its maker's size drawing, too, and what is beside its pins is drawn further in, to leave room for their names
function superminiS3(m) {
  m.pcb('#14161a', {
    radius: 0.4, size: 0.74, chip: [8.97, 15.45, 3.4],
    silk(ink) {
      ink.text('BOOT', 5.5, 7.1, 0.7);
      ink.text('RESET', 12.1, 7.1, 0.7);
      ink.text('48', 13.1, 20.2, 0.7);
    },
  }).header().back().ports();
  m.box(6.9, 22.3, 6.1, 2.1, 1, plastic('#b8282b')).aerial(6.9, 22.3, 6.1, 2.1);
  m.chip(8.97, 15.45, 7, 7, { turn: 45, legs: 0, text: 'ESP32-S3' }).quartz(8.8, 8.7, 1.8, 1.5, 0.6).chip(5, 11.5, 1.6, 2.9, { legs: 2, turn: 90 }).chip(12.7, 11.4, 1.6, 2.9, { legs: 2 });
  m.push(5.5, 8.7, '#1f2125', 2.6).push(12.1, 8.7, '#1f2125', 2.6).rgb(13.1, 18.4, 1.7, 0.8);
  m.lamp(3.5, 5.5, '#ff5a5a', pinIs('GPIO48')).lamp(14.5, 5.5, '#4b8dff', never); // the red one is on the wire of the RGB light, and the blue one belongs to the charger
  m.grains([5.2, 18.4, 1], [8.9, 11, 0]);
}

// Waveshare's Zero boards. Places and heights are from the maker's 3D models, and what is beside the pins is drawn further in, to leave room for their names
function zeroRp2040(m) {
  m.pcb('#12498f', {
    radius: 1, size: 0.8, chip: [9, 12, 3],
    silk(ink) {
      ink.text('RP2040-Zero', 9, 10, 1.05, { weight: 700 });
      ink.text('BOOT', 5.6, 13.5, 0.75);
      ink.text('RESET', 12.4, 13.5, 0.75);
    },
  }).header().ports();
  m.chip(9, 12.2, 3, 2, { legs: 0, h: 0.6 }).rgb(9, 15.5, 1.6, 1).push(5.6, 15.5, '#eceded', 2.6).push(12.4, 15.5, '#eceded', 2.6).grains([6.2, 7.9, 1], [8, 7.9, 1], [10, 7.9, 1], [11.8, 7.9, 1]);
  onBack(m, 9, 12.1, 7, 7, 0.85, CHIP());
  onBack(m, 9, 18.74, 3.95, 3.1, 1, steel());
  onBack(m, 9, 3.14, 2.6, 3, 0.7, CHIP());
}

function zeroS3(m) {
  m.pcb('#12498f', {
    radius: 1, size: 0.8, chip: [9, 15.8, 3.4],
    silk(ink) {
      ink.text('BOOT', 6.2, 10.5, 0.65);
      ink.text('RESET', 11.2, 10.5, 0.65);
      for (const [name, y] of [['16', 19.3], ['15', 20.8], ['14', 22.3]]) (ink.disc(13.3, y, 0.55, PLATE), ink.text(name, 12.4, y, 0.75, { align: 'right' }));
    },
  }).header().ports();
  m.box(7, 22.3, 7, 2, 1, plastic('#b8282b')).aerial(7, 22.3, 7, 2);
  m.chip(9, 15.8, 7, 7, { turn: 45, legs: 0, text: 'ESP32-S3' }).rgb(8.85, 8.6, 1.5, 1).push(5.6, 8.6, '#1f2125', 2.6).push(12.1, 8.6, '#1f2125', 2.6).quartz(4.9, 12.5, 1.6, 2, 0.6).chip(13, 12.4, 1.4, 2.4, { legs: 2, turn: 90 });
  m.grains([5, 18.6, 1], [13.6, 17.3, 1]);
}

// TP4056 USB-C 1S LiPo charger breakout with DW01A + FS8205A protection.
function tp4056(m) {
  m.pcb('#12468f', {
    size: 0.82,
    labels: false,
    silk: (ink) => {
      ink.text('TP4056', 8.65, 9.4, 1.55, { weight: 700 });
      ink.text('IN+', 2.2, 5.2, 0.9);
      ink.text('IN-', 15.1, 5.2, 0.9);
      ['OUT+', 'B+', 'B-', 'OUT-'].forEach((t, i) => ink.text(t, 2.2 + i * 4.3, 21.8, 0.85));
    },
  }).ports();
  m.solder(Object.fromEntries(m.spots.map((s) => [s.pin, [s.x, s.y]])), 2.2, 1.9);
  m.chip(5.8, 15.2, 3.9, 4.9, { legs: 2, text: '4056' });
  m.chip(12.4, 16.8, 2.6, 3.4, { legs: 2 });
  m.chip(12.4, 12.2, 1.6, 2.8, { legs: 2 });
  m.lamp(5.2, 7.2, '#ff5a5a', never).lamp(12.1, 7.2, '#4b8dff', always);
  m.grains([5.8, 19.4], [9.4, 19.4]);
}

function knob(m) {
  m.top = 0.8;
  const can = [[7.9, 0], [7.9, 0.5], [7.7, 0.7], [7.7, 4.4], [7.3, 4.9], [3.9, 5], [3.9, 5.3], [0, 5.3]];
  m.legs().claim(new CylinderGeometry(8, 8, 5, 48), 8, 8, m.top + 2.5).claim(new BoxGeometry(13, 1.6, 4.6), 8, 15.6, m.top + 0.8).claim(new CylinderGeometry(3.4, 3.4, 3, 32), 8, 8, 7.3);
  m.trim(soften(spun(can, 64)), steel(), 8, 8, m.top).trim(slab(13, 4.8, 1.6, 0.4, 0.1), paint('#5b3518', 0.6), 8, 15.5, m.top).trim(spun([[3.4, 0], [3.4, 2.7], [3.1, 3]], 32), tin(), 8, 8, 5.8);
  for (const s of m.spots) m.trim(spun([[0.9, 0], [0.9, 0.35], [0.45, 0.5], [0, 0.5]], 20), steel(), s.x, 15.6, m.top + 1.6); // rivets
  m.window({ kind: 'key', x: 8, y: 8, r: 3.8, up: 5.8 });
  const cap = new Group(); // the part that turns, from 7 o'clock to 5 o'clock
  cap.position.set(8, 0, 8);
  m.group.add(cap);
  m.proud.push([1.2, 1.2, 8, 14.8, 14.8, 17]);
  const ridge = (i) => folded([[5.8, 0], [6.75, 0], [6.55, 6.8], [6.1, 7.4], [5.6, 7.4]], 0.85).rotateY((i * Math.PI) / 12);
  for (const [geometry, material] of [
    [mergeGeometries([soften(spun([[6.1, 0], [6.1, 0.2], [5.7, 8], [5.5, 8.6], [5.1, 8.9], [4.7, 8.9], [4.5, 8.75], [0, 8.75]], 72)).toNonIndexed(), ...Array.from({ length: 24 }, (_, i) => ridge(i))]).translate(0, 8, 0), paint('#17181b', 0.44, 0, { finish: GRAIN })],
    [new RoundedBoxGeometry(0.75, 0.3, 4.6, 1, 0.12).translate(0, 16.75, -2.5), paint('#f2f3f1', 0.4)],
  ]) {
    const mesh = new Mesh(shaded(geometry, 0.35), material);
    mesh.castShadow = mesh.receiveShadow = true;
    cap.add(mesh);
  }
  let was = 50;
  m.live((mine) => {
    const now = mine?.value ?? 50;
    if (now === was) return false;
    was = now;
    cap.rotation.y = (0.5 - now / 100) * 1.5 * Math.PI;
    return true;
  });
}

// What is printed on a resistor of this size: two digits, and how many zeros follow. 10k is 103
function codeOf(value) {
  const [, number, unit = ''] = /^([\d.]+)([a-z]?)/i.exec(value ?? '10k') ?? [null, '10', 'k'];
  const ohms = Math.round(number * ({ k: 1e3, m: 1e6 }[unit.toLowerCase()] ?? 1));
  const zeros = Math.max(String(ohms).length - 2, 0);
  return ohms < 10 ? `${ohms}R` : `${String(ohms).slice(0, 2)}${zeros}`;
}

// A blue box that stands on the breadboard. One is turned at a dial of white plastic, the other one at a small screw of brass at the corner over leg 1
function trimmer(m) {
  const isTall = m.part.size === '3296W';
  const [high, [x, y], r] = isTall ? [10.03, [1.27, 1.27], 1.1] : [4.88, [m.w / 2, m.d - 3.84], 2.35];
  const up = (m.top = m.plugged ? 0.5 : 0.9);
  const blue = paint('#1b5fae', 0.42);
  m.legs().claim(new BoxGeometry(m.w, high, m.d), m.w / 2, m.d / 2, up + high / 2);
  m.trim(new RoundedBoxGeometry(m.w, high - 0.3, m.d, 2, 0.22), blue, m.w / 2, m.d / 2, up + (high + 0.3) / 2);
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) m.trim(new BoxGeometry(1.1, 0.6, 1.1), blue, 0.6 + a * (m.w - 1.2), 0.6 + b * (m.d - 1.2), up + 0.3); // it stands on four feet
  if (isTall) front(m, 9, 9, [m.w / 2, m.d + 0.02, up + high / 2], (ink) => [['W', 2.2, 1.9], [mark(m, codeOf(m.part.value)), 4.6, 2.2], ['3296', 6.9, 1.5]].forEach(([line, at, size]) => ink.text(line, 4.5, at, size, { color: '#e9edf2', font: SANS })));
  else front(m, 6.4, 4, [m.w / 2, m.d + 0.02, up + high / 2], (ink) => ink.text(mark(m, `P${codeOf(m.part.value)}`), 3.2, 2.1, 1.7, { color: '#e9edf2', font: SANS }));
  const turn = new Group();
  turn.position.set(x, up + high, y);
  m.group.add(turn);
  m.proud.push([x - r, y - r, up + high, x + r, y + r, up + high + (isTall ? 1.52 : 0.2)]);
  const parts = isTall
    ? [[new CylinderGeometry(r, r, 1.5, 28).translate(0, 0.76, 0), paint('#d2a94e', 0.3, 0.9)], [new BoxGeometry(2.3, 0.5, 0.56).translate(0, 1.28, 0), paint('#3a2f14', 0.8)]]
    : [[new CylinderGeometry(r, r, 0.25, 36).translate(0, 0.02, 0), paint('#eceae4', 0.5)], ...[0, Math.PI / 2].map((way) => [new BoxGeometry(2.77, 0.12, 0.64).rotateY(way).translate(0, 0.1, 0), paint('#55524b', 0.8)]), [new BoxGeometry(0.5, 0.1, 0.9).translate(0, 0.11, -1.75), paint('#55524b', 0.8)]]; // a cross, and a mark that says where it is
  for (const [geometry, material] of parts) {
    const mesh = new Mesh(shaded(geometry, 0.35), material);
    mesh.castShadow = mesh.receiveShadow = true;
    turn.add(mesh);
  }
  let was = 50;
  m.live((mine) => {
    const now = mine?.value ?? 50;
    if (now === was) return false;
    was = now;
    turn.rotation.y = (0.5 - now / 100) * (isTall ? 50 : 1.5) * Math.PI; // 25 turns, or 270 degrees
    return true;
  });
}

function button(m) {
  const big = m.part.size === '12mm';
  const color = { black: '#17181b', red: '#c02029', yellow: '#e3ad17', green: '#1f8f4c', blue: '#1d5fbd', white: '#ecece8' }[m.part.color];
  m.top = m.plugged ? 0.4 : 0.8;
  const [r, h, up] = big ? [5.6, 4.4, m.top + 4] : [1.75, 1.7, m.top + 3.7];
  m.legs().claim(new BoxGeometry(m.w, 3.5, m.d), m.w / 2, m.d / 2, m.top + 1.75).claim(new BoxGeometry(m.w - 0.3, 0.35, m.d - 0.3), m.w / 2, m.d / 2, m.top + 3.575);
  m.trim(hewn([[m.w - 0.1, m.d - 0.1, 0], [m.w, m.d, 0.4], [m.w, m.d, 3.3], [m.w - 0.3, m.d - 0.3, 3.45]], 0.3), plastic(), m.w / 2, m.d / 2, m.top).trim(slab(m.w - 0.3, m.d - 0.3, 0.36, 0.5, 0.1), steel(), m.w / 2, m.d / 2, m.top + 3.4, 0, 0.1);
  m.trim(new CylinderGeometry(r + 0.3, r + 0.3, 0.02, 48), hollow(), m.w / 2, m.d / 2, m.top + 3.77, 0, 0);
  for (const [x, y] of corners(m, big ? 1.6 : 0.95)) {
    const wide = big ? 0.7 : 0.45;
    m.claim(new CylinderGeometry(wide, wide, 0.25, 32), x, y, m.top + 3.825).trim(spun([[wide, 0], [0.8 * wide, 0.18], [0.4 * wide, 0.25], [0, 0.25]], 20), plastic(), x, y, m.top + 3.7); // melted over the sheet, so that it holds
  }
  const dish = big ? [[r - 0.7, h], [r - 1.2, h - 0.12], [0, h - 0.2]] : [[r - 0.3, h], [0, h]];
  const cap = m.mesh(shaded(soften(spun([[r, 0], [r, h - 0.4], [r - 0.12, h - 0.12], ...dish], 56)), 0.3), plastic(color));
  cap.position.set(m.w / 2, up, m.d / 2);
  m.window({ kind: 'key', x: m.w / 2, y: m.d / 2, r: r + 0.35, up: m.top + 3.75, sink: 1.2, body: [0, 0, m.w, m.d] });
  let was = false;
  m.live((mine) => {
    if (!!mine?.pressed === was) return false;
    was = !!mine?.pressed;
    cap.position.y = up - (was ? h * 0.4 : 0);
    return true;
  });
}

function slideSwitch(m) {
  m.top = m.plugged ? 0.4 : 0.8;
  m.legs().claim(new BoxGeometry(m.w, 3.4, m.d), m.w / 2, m.d / 2, m.top + 1.7).claim(new BoxGeometry(5.6, 0.1, 2), m.w / 2, m.d / 2, m.top + 3.43);
  m.trim(slab(m.w, m.d, 3.4, 0.35, 0.2), steel(), m.w / 2, m.d / 2, m.top, 0, 0.35).trim(new BoxGeometry(5.6, 0.04, 2), hollow(), m.w / 2, m.d / 2, m.top + 3.4, 0, 0);
  for (const x of [1.1, m.w - 1.1]) m.trim(new BoxGeometry(0.9, 0.04, 0.5), paint('#4d4f53', 0.5, 1), x, m.d / 2, m.top + 3.4, 0, 0); // where the sheet is pressed in
  const lever = m.mesh(new RoundedBoxGeometry(2, 3.6, 1.8, 2, 0.2), plastic());
  m.window({ kind: 'key', x: m.w / 2, y: m.d / 2, r: 2.9, up: m.top + 3.4, sink: 1.2, body: [0, 0, m.w, m.d] });
  let was;
  const show = (mine) => {
    if (!!mine?.pressed === was) return false;
    was = !!mine?.pressed;
    lever.position.set(m.w / 2 + (was ? 1.6 : -1.6), m.top + 4.4, m.d / 2);
    return true;
  };
  show();
  m.live(show);
}

const LIGHTS = { red: '#ff3b3b', green: '#3dff7c', blue: '#4b8dff', yellow: '#ffd53d', orange: '#ff9838', white: '#fdf6e3' };

// Clear resin around two wires. On the shorter one sits the light, in a bowl.
function bulb(m) {
  const own = LIGHTS[m.part.color];
  const up = m.plugged ? 2.4 : 1.2;
  const [x, y] = [m.w / 2, m.d / 2];
  m.top = up;
  m.window({ kind: 'lamp', x, y, r: 2.7, up: up + 1.02 });
  const resin = m.own(new Surface({ color: own && own !== LIGHTS.white ? mix(own, '#000000', 0.12) : '#e8ecef', emissive: own ?? '#000000', emissiveIntensity: 0, roughness: 0.06, transparent: true, opacity: own && own !== LIGHTS.white ? 0.7 : 0.34, depthWrite: false }));
  m.legs();
  const profile = [[2.9, 0], [2.9, 0.85], [2.75, 1], [2.5, 1.05], [2.5, 6], ...Array.from({ length: 12 }, (_, i) => [2.5 * Math.cos(((i + 1) * Math.PI) / 24), 6 + 2.5 * Math.sin(((i + 1) * Math.PI) / 24)])];
  m.mesh(shaded(soften(spun(profile, 48)).translate(x, up, y), 0.15), resin).renderOrder = 1;
  m.claim(new BoxGeometry(0.5, 4, 0.5), x - 0.7, y, up + 2.4).claim(new BoxGeometry(0.9, 4.4, 0.5), x + 0.7, y, up + 2.6);
  m.trim(new BoxGeometry(0.5, 4, 0.5), tin(), x - 0.75, y, up + 2.4).trim(new BoxGeometry(0.5, 3, 0.5), tin(), x + 0.75, y, up + 1.9);
  if (m.part.type === 'phototransistor') m.trim(new BoxGeometry(1.3, 0.25, 1.3), tin(), x + 0.45, y, up + 3.5).trim(new BoxGeometry(0.75, 0.12, 0.75), paint('#1b2233', 0.25), x + 0.45, y, up + 3.68); // a plate with the dark chip that sees the light
  else m.trim(spun([[0.5, 0], [0.95, 0.9], [0.8, 0.9], [0.35, 0.3], [0, 0.3]], 24), tin(), x + 0.55, y, up + 3.4).trim(new BoxGeometry(0.4, 0.12, 0.4), paint('#e9d27a', 0.4), x + 0.55, y, up + 3.76); // one that gives light has it in a small mirror
  const glow = m.glow(x, y, up + 5, 34, own ?? '#ffffff');
  const color = new Color(own ?? 0);
  let was = '';
  m.live((mine) => {
    const rgb = mine?.colors;
    const level = rgb ? Math.max(...rgb) / 255 : (mine?.level ?? 0);
    const now = `${level} ${rgb ?? ''}`;
    if (now === was) return false;
    was = now;
    if (rgb) color.setRGB(...[...rgb].map((v) => seen(v / 255)), SRGBColorSpace);
    resin.emissive.copy(color);
    resin.emissiveIntensity = 2.2 * seen(level);
    glow(0.85 * seen(level), color);
    return true;
  });
}

function ring(m) {
  const { at } = pixelsOf(m.part);
  const r = m.w / 2;
  const outline = new Shape().absarc(r, -r, r, 0, 2 * Math.PI, false);
  outline.holes.push(new Path().absarc(r, -r, r - 6.8, 0, 2 * Math.PI, true));
  m.pcb('#141518', { outline, labels: false });
  const spot = (degrees, radius) => [r + radius * Math.sin((degrees * Math.PI) / 180), r - radius * Math.cos((degrees * Math.PI) / 180)];
  // a tab on the inside for the wires, where there is room
  const [step, tab] = [r > 20 ? 9 : 13, r - 8.4];
  const names = ['DOUT', 'DIN', 'GND', 'VCC'];
  const pads = Object.fromEntries(names.map((pin, i) => [pin, spot(180 + (i - 1.5) * step * (20 / tab), tab)]));
  const xs = Object.values(pads).map(([x]) => x);
  m.box(r, r + tab - 0.6, Math.max(...xs) - Math.min(...xs) + 3, 4.6, THICK, paint('#141518', 0.5), { up: m.floor, round: 0.2 });
  m.solder(pads, 1.7, 1.9).pixels(at, true);
  m.decal(r, r + tab - 2.2, Math.max(...xs) - Math.min(...xs) + 4, 1.3, m.top, (ink) => names.forEach((pin) => ink.text(pin === 'DOUT' ? 'DO' : pin === 'DIN' ? 'DI' : pin === 'VCC' ? '5V' : 'G', pads[pin][0] - Math.min(...xs) + 2, 0.65, 1.05)));
}

function strip(m) {
  const { at } = pixelsOf(m.part);
  const rows = Map.groupBy(at, ([, y]) => y);
  m.top = 0.9;
  for (const [y, row] of rows) m.box((row[0][0] + row.at(-1)[0]) / 2, y, row.at(-1)[0] - row[0][0] + (row.length === at.length || y === at.at(-1)[1] ? 15 : 8), 10, 0.5, paint('#e8e9ea', 0.5), { up: 0.4, round: 0.1 });
  const [ex, ey] = at.at(-1);
  m.solder({ VCC: [1.7, 2], DIN: [1.7, 5], GND: [1.7, 8], DOUT: [ex + 5.9, ey] }, 2.2, 1.7).pixels(at);
  m.decal(4, 5, 1.4, 9, m.top, (ink) => ['5V', 'DI', 'G'].forEach((t, i) => ink.text(t, 0.7, 1.5 + i * 3, 0.95, { color: '#24262a' })));
  at.slice(1).forEach(([x, y], i) => y === at[i][1] && m.box(x - 3.5, y - 3.8, 1, 0.35, 0.03, paint('#24262a'), { round: 0 }));
}

function matrix(m) {
  const { at } = pixelsOf(m.part);
  m.top = 1;
  const foil = paint('#121316', 0.42, 0, { finish: LACQUER });
  m.box(m.w / 2, m.d / 2, m.w, m.d, 0.6, foil, { up: 0.4, round: 0.2 });
  const y = m.d / 2;
  m.box(-2.6, y, 6, 11, 0.6, foil, { up: 0.4, round: 0.2 }).box(m.w + 2.6, m.d - 5, 6, 5, 0.6, foil, { up: 0.4, round: 0.2 });
  m.solder({ VCC: [-3.6, y - 3], DIN: [-3.6, y], GND: [-3.6, y + 3], DOUT: [m.w + 3.6, m.d - 5] }, 2.2, 1.7).pixels(at);
}

// Drawn with its names up. The chip is on the other side and hears through the hole in the middle.
function microphone(m) {
  const [r, cut] = [7, 0.9];
  const a = 2 * Math.asin(cut / 2 / r); // a notch at the far and at the near end
  const outline = new Shape().absarc(r, -r, r, a - Math.PI / 2, Math.PI / 2 - a, false).absarc(r, 0, cut, -a / 2, Math.PI + a / 2, true);
  outline.absarc(r, -r, r, Math.PI / 2 + a, 1.5 * Math.PI - a, false).absarc(r, -2 * r, cut, Math.PI - a / 2, a / 2, true);
  m.pcb('#0f1012', {
    outline, labels: false,
    silk(ink) {
      for (const [from, to] of [[-52, 52], [128, 232]]) ink.line(Array.from({ length: 25 }, (_, i) => ((t) => [r + 6.35 * Math.cos(t), r + 6.35 * Math.sin(t)])(((from + ((to - from) * i) / 24) * Math.PI) / 180)), PLATE, 0.24);
      rings(ink, m.spots);
      m.spots.forEach((s, i) => ink.text(printed(m.part, s.pin), s.x, i < 3 ? 5.05 : 8.95, 1.2, { turn: i < 3 ? 180 : 0, room: 2.4 })); // one row is upside down on the real one, too
      ink.box(3.7, 6.5, 2.1, 1, CHALK, 0.5);
      ink.line([[3.5, 6], [3, 6.4], [3, 7.6], [3.5, 8]], CHALK, 0.22);
      ink.disc(r, r, 0.85, PLATE);
      ink.disc(r, r, 0.5, '#000000');
    },
  }).header();
  m.box(r, r, 3.8, 4.7, 1, lid(), { up: m.floor - 1 }).box(4.5, 3.2, 1.6, 0.8, 0.6, tin(), { up: m.floor - 0.6 });
  m.round = r;
  m.window({ kind: 'mic', x: r, y: r, w: 6, d: 5, up: m.top + 0.6 });
}

// The blue of Adafruit's boards, with rings around the screw holes, and the names of the pins by turns above and below them. first: where the first one is, -1 for above
function adafruit(m, pins, first, silk) {
  return m.pcb('#1f5fb4', {
    radius: 2.54, labels: false,
    silk(ink) {
      for (const [x, y] of m.holes) (ink.disc(x, y, 2.15, CHALK), ink.disc(x, y, 1.95, PLATE));
      for (const s of m.spots) ink.disc(s.x, s.y, 0.95, PLATE);
      pins.forEach((s, i) => ink.text(printed(m.part, s.pin), s.x, s.y + first * (i % 2 ? -1.75 : 1.75), 1.15));
      silk(ink);
    },
  });
}

// It hears through the hole in the lid of its chip
function pdmMicrophone(m) {
  adafruit(m, m.spots, 1, (ink) => {
    ['PDM', 'Mic'].forEach((line, i) => ink.text(line, 7, 1.3 + i * 1.7, 1.5, { weight: 700 }));
    ink.disc(9.75, 5.7, 1, CHALK);
    ink.disc(9.75, 5.7, 0.82, '#1f5fb4');
    ink.text('A', 9.75, 5.72, 1.2);
  }).header();
  m.box(6.95, 5.75, 3, 4, 1.1, lid(), { round: 0.15 }).rod(6.95, 6.35, 0.33, 0.05, paint('#000000', 0.9), { up: m.top + 1.1 }).grains([2, 6.7, 1], [4.1, 6.4, 1], [10.3, 7.4]);
  m.window({ kind: 'mic', x: 6.95, y: 6.35, w: 6, d: 5, up: m.top + 1.2 });
}

// The amplifier for a loudspeaker, as Adafruit makes it. In a case the wires of the speaker are soldered in, without the green terminal.
function amplifier(m) {
  adafruit(m, m.spots.slice(0, 7), -1, (ink) => {
    ['MAX', '98357A', 'I2S Amp'].forEach((line, i) => ink.text(line, 0.7, 9.9 + i * 1.6, 1.25, { align: 'left', weight: 700 }));
    for (const [sign, x] of [['\u2212', 4.2], ['+', 13.5]]) (ink.disc(x, 5.6, 0.95, CHALK), ink.disc(x, 5.6, 0.78, '#1f5fb4'), ink.text(sign, x, 5.62, 1.7, { weight: 700 }));
  }).header(m.spots.slice(0, 7));
  m.chip(8.9, 11.4, 3, 3, { legs: 0, h: 0.8 }).grains([2.6, 8.1], [6.35, 8.1], [11.4, 8.1], [15.1, 8.1], [12.7, 10.9, 1], [14.7, 10.9, 1], [13.7, 13.7]);
  const [minus, plus] = m.spots.slice(7);
  if (m.boxed) {
    m.header([minus, plus]);
    return;
  }
  const at = [(minus.x + plus.x) / 2, 3.9, 7.4, 6.6, 7.4];
  terminal(m, [minus, plus], at, -1);
  m.claim(new BoxGeometry(at[2], at[4], at[3]), at[0], at[1], m.top + at[4] / 2);
  for (const s of [minus, plus]) m.pins.push({ ...s, y: 0.6, up: m.top + 2.5, way: [0, -1] });
}

// A small loudspeaker in a closed box, with two wires
function speaker(m) {
  m.top = 0;
  const [x, y] = [m.w / 2, m.d / 2];
  const oval = (shape, w, d) => roundRect(shape, x - w / 2, -y - d / 2, w, d, d / 2);
  const flat = (shape, depth) => new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 24 }).rotateX(-Math.PI / 2);
  const hoop = (w, d, wide, depth) => {
    const shape = oval(new Shape(), w, d);
    shape.holes.push(oval(new Path(), w - 2 * wide, d - 2 * wide));
    return flat(shape, depth);
  };
  m.plate(x, y, m.w, m.d, 6.4, 3, plastic('#1b1c1f')).solid(hoop(26.8, 18, 1.1, 0.4), plastic('#26282c'), 0, 0, 6.4).solid(hoop(24, 15.2, 1.4, 0.3), paint('#34363b', 0.85), 0, 0, 6.4); // the soft ring that the cone moves in
  const cone = [m.mesh(flat(oval(new Shape(), 21, 12.2), 0.1).translate(0, 6.4, 0), paint('#0c0d0f', 0.95)), m.mesh(new SphereGeometry(5.6, 40, 10, 0, 2 * Math.PI, 0, Math.PI / 2).scale(1, 0.09, 1).translate(x, 6.48, y), paint('#141518', 0.8))];
  m.window({ kind: 'speaker', x, y, w: 25, d: 16.4, up: 6.9 });
  const loud = (mine) => mine?.level ?? 0; // it shows what its amplifier does
  let was = 0;
  sound(m, x, y, 9, 7.4, loud).live((mine) => {
    const now = loud(mine);
    if (!now && !was) return false;
    was = now;
    for (const mesh of cone) mesh.position.y = 0.35 * Math.sqrt(now) * (1 + Math.sin(performance.now() / 11));
    return true;
  });
  m.pads = true;
  for (const [pin, y, color] of [['+', 4, '#dc3440'], ['-', 5.4, '#2c2e33']]) {
    if (m.boxed) {
      m.pins.push({ pin, x: m.w - 1.4, y, up: 0, way: [0, 0] }); // bent down, behind it
      continue;
    }
    m.solid(new CylinderGeometry(0.5, 0.5, 3, 12).rotateZ(Math.PI / 2), plastic(color), m.w + 1, y, 3.2);
    m.pins.push({ pin, x: m.w + 2.4, y, up: 3.2, way: [1, 0] });
  }
}

function buzzer(m) {
  m.top = m.plugged ? 0.4 : 0.8;
  m.window({ kind: 'speaker', x: 6, y: 6, w: 10.4, d: 10.4, up: m.top + 9.5 });
  m.round = 6;
  m.legs().claim(new CylinderGeometry(6, 6, 9.4, 48), 6, 6, m.top + 4.7).claim(new CylinderGeometry(1.1, 1.1, 0.1, 32), 6, 6, m.top + 9.41);
  m.trim(soften(spun([[5.6, 0], [5.8, 0.1], [5.8, 1.4], [6, 1.6], [6, 8.8], [5.85, 9.2], [5.45, 9.4], [1.35, 9.4], [1.15, 9.25], [1.15, 7.6], [0, 7.6]], 72)), plastic(), 6, 6, m.top, 0, 0.3).trim(new CylinderGeometry(1.14, 1.14, 0.02, 32), hollow(), 6, 6, m.top + 7.65, 0, 0);
  m.decal(6, 6, 11, 11, m.top + 9.41, (ink) => ink.text('+', 2.2, 5.5, 2.4, { color: '#b4b8be' }));
  sound(m, 6, 6, 6.2, m.top + 7, (mine) => +(mine?.hz > 0));
}

// The blue cube alone. It stands on its legs, and a wire is soldered to each of them, from the side that is next to it. In a case they are cut short, as legs() does it
function bareRelay(m) {
  const up = (m.top = 3.6);
  const blue = paint('#1a55b8', 0.36, 0, { finish: GRAIN });
  m.claim(new BoxGeometry(m.w, 15.3, m.d), m.w / 2, m.d / 2, up + 7.65);
  m.trim(slab(m.w - 0.2, m.d - 0.2, 0.9, 0.7), blue, m.w / 2, m.d / 2, up, 0, 0.3).trim(slab(m.w, m.d, 14.4, 0.9, 0.35, 3), blue, m.w / 2, m.d / 2, up + 0.9, 0, 0.2);
  m.pads = true;
  for (const s of m.spots) {
    const [long, [u, v]] = [m.boxed ? 2.4 : up, s.pin === 'COM' ? [-1, 0] : [0, Math.sign(s.y - m.d / 2)]];
    m.solid(s.pin.startsWith('COIL') ? new CylinderGeometry(0.3, 0.3, long, 16) : new BoxGeometry(...(s.pin === 'COM' ? [0.4, long, 1.1] : [1, long, 0.4])), tin(), s.x, s.y, up - long / 2);
    m.pins.push({ ...s, ...(m.boxed ? { up: up - 2.2, way: [0, 0] } : { x: s.x + 0.9 * u, y: s.y + 0.9 * v, up: 1.4, way: [u, v] }) });
  }
  m.decal(m.w / 2, m.d / 2, m.w - 1, m.d - 1, up + 15.3, (ink) => {
    const [cx, color] = [(m.w - 1) / 2, '#dfe8f7'];
    [[mark(m, `SRD-${String(m.part.volts ?? 5).padStart(2, '0')}VDC-SL-C`), 4, 1.7], ['10A 250VAC   10A 125VAC', 7.4, 1.05], ['10A 30VDC   10A 28VDC', 9.2, 1.05]].forEach(([line, y, size]) => ink.text(line, cx, y, size, { color, font: SANS }));
    ink.disc(1.5, 1.5, 0.5, '#123f8c');
  });
}

function relay(m) {
  m.pcb('#123063', { chip: [13, 38, 5], labels: false });
  m.header(m.spots.slice(0, 3));
  m.decal(13, 43.3, 9, 1.6, m.top, (ink) => ['VCC', 'GND', 'IN'].forEach((t, i) => ink.text(t, 1.96 + i * 2.54, 0.8, 1.2)));
  const screws = m.spots.slice(3);
  const blue = paint('#1a55b8', 0.36, 0, { finish: GRAIN });
  m.claim(new BoxGeometry(15.6, 15.4, 19), 13, 22, m.top + 7.7).trim(slab(15.4, 18.8, 0.9, 0.7), blue, 13, 22, m.top, 0, 0.3).trim(slab(15.6, 19, 14.5, 0.9, 0.35, 3), blue, 13, 22, m.top + 0.9, 0, 0.2);
  m.decal(13, 22, 15, 18.4, m.top + 15.4, (ink) => {
    ink.disc(1.7, 1.7, 0.62, '#123f8c');
    [[mark(m, 'SRD-05VDC-SL-C'), 6, 1.35], ['10A 250VAC   10A 125VAC', 8.4, 0.95], ['10A 30VDC   10A 28VDC', 10, 0.95]].forEach(([line, y, size]) => ink.text(line, 7.5, y, size, { color: '#dfe8f7', font: SANS }));
    ink.frame(4.6, 12, 5.8, 3, '#dfe8f7', 0.16);
    ink.line([[4.6, 13.5], [2.6, 13.5]], '#dfe8f7', 0.16);
    ink.line([[10.4, 13.5], [12.4, 13.5]], '#dfe8f7', 0.16);
    ink.line([[6.4, 12], [8.6, 15]], '#dfe8f7', 0.16);
  });
  m.claim(new BoxGeometry(16, 9.6, 8), 13, 6, m.top + 4.8);
  terminal(m, screws, [13, 6, 16, 8, 9.6], -1);
  m.decal(13, 9.2, 15, 1.4, m.top + 9.6, (ink) => ['NO', 'COM', 'NC'].forEach((t, i) => ink.text(t, 2.42 + i * 5.08, 0.7, 1.3))); // on the board the relay would hide them
  for (const s of screws) {
    m.claim(new CylinderGeometry(1.7, 1.7, 0.3, 32), s.x, 6.2, m.top + 9.55).claim(new BoxGeometry(2.8, 0.1, 0.5), s.x, 6.2, m.top + 9.71).claim(new BoxGeometry(3.4, 4, 0.4), s.x, 2, m.top + 3.4);
    m.pins.push({ ...s, y: 1.8, up: m.top + 3.4, way: [0, -1] });
  }
  m.chip(9, 36.4, 4.6, 6.4, { h: 2.6, legs: 2 }).grains([17, 35], [17, 38], [14, 40.4]);
  m.lamp(20.6, 35, '#ff5a5a', always).lamp(20.6, 38.6, '#5fe08a', (mine) => mine?.level ?? 0);
}

const BANDS = ['#111214', '#6d3f1e', '#c3272f', '#dd7a22', '#e0c02a', '#2f8f4a', '#2b62b8', '#7a4aa3', '#7e8288', '#eceded'];

// The wires at both ends of a small round part. up: how high its middle lies
function legsOf(m, up, gap = 0) {
  const [a, b] = m.spots;
  const long = b.x - a.x - gap;
  for (const x of gap ? [a.x + long / 4, b.x - long / 4] : [(a.x + b.x) / 2]) m.solid(new CylinderGeometry(0.28, 0.28, gap ? long / 2 : long, 10).rotateZ(-Math.PI / 2), tin(), x, a.y, up);
  for (const s of [a, b]) {
    m.rod(s.x, s.y, 0.28, m.plugged ? up + 4 : up + 1.6, tin(), { up: m.plugged ? -4 : 0.2, sides: 10 });
    m.pins.push({ ...s, up: m.plugged ? 0.4 : 0.8, way: [0, 0] });
  }
}

// A diode: a round body with a ring at the end called K. half: of its length
function ringed(m, r, half, body, ring) {
  const up = r + (m.plugged ? 1.35 : 0.35);
  const [x, y] = [(m.spots[0].x + m.spots[1].x) / 2, m.spots[0].y];
  const lying = (g) => g.rotateZ(-Math.PI / 2);
  m.solid(lying(new LatheGeometry([[0, -half], [r - 0.2, -half], [r, 0.2 - half], [r, half - 0.2], [r - 0.2, half], [0, half]].map(([out, v]) => new Vector2(out, v)), 32)), body, x, y, up);
  m.solid(lying(new CylinderGeometry(r + 0.02, r + 0.02, 0.7, 32, 1, true)), ring, x + half - 0.9, y, up);
  legsOf(m, up);
}
const inGlass = (m) => ringed(m, 0.9, 1.95, paint('#a8501e', 0.1, 0, { transparent: true, opacity: 0.82 }), paint('#111214', 0.4));

// A tube of glass with a cap of metal at each end. In between is the thin wire that melts
function fuse(m) {
  if (m.part.size === 'polyfuse') return disc(m, m.part.value, '#e0a526', 3.7);
  const up = 1.8 + (m.plugged ? 1.35 : 0.35);
  const [x, y] = [(m.spots[0].x + m.spots[1].x) / 2, m.spots[0].y];
  const lying = (r, long, ...more) => new CylinderGeometry(r, r, long, 32, ...more).rotateZ(-Math.PI / 2);
  for (const side of [-1, 1]) m.solid(lying(1.8, 2.6), tin(), x + 3.7 * side, y, up);
  m.solid(lying(0.09, 5), paint('#8d9299', 0.4, 1), x, y, up).solid(lying(1.62, 5, 1, true), paint('#dce8ee', 0.05, 0, { transparent: true, opacity: 0.3 }), x, y, up);
  legsOf(m, up, 10);
}

function resistor(m) {
  const [, number, unit] = m.part.value.match(/^([\d.]+)([a-zA-Z]*)$/);
  const ohms = +number * ({ k: 1e3, m: 1e6 }[unit[0]?.toLowerCase()] ?? 1);
  const power = Math.max(-2, Math.floor(Math.log10(ohms || 1)) - 1);
  const two = Math.round(ohms / 10 ** power);
  const bands = [BANDS[Math.floor(two / 10) % 10], BANDS[two % 10], power < 0 ? '#c9a24a' : BANDS[power], '#c9a24a'];
  const up = m.plugged ? 2.6 : 1.6;
  const [a, b] = m.spots;
  const profile = [[0, -3.3], [0.9, -3.2], [1.25, -2.7], [1.2, -2], [1, -1.6], [1, 1.6], [1.2, 2], [1.25, 2.7], [0.9, 3.2], [0, 3.3]].map(([r, x]) => new Vector2(r, x));
  const lying = (g) => g.rotateZ(-Math.PI / 2);
  m.solid(lying(new LatheGeometry(profile, 24)), paint('#c9b48c', 0.55), (a.x + b.x) / 2, a.y, up);
  [-2.4, -0.9, 0.3, 2.3].forEach((x, i) => m.solid(lying(new CylinderGeometry(i % 3 ? 1.03 : 1.25, i % 3 ? 1.03 : 1.25, 0.6, 24, 1, true)), paint(bands[i], 0.5), (a.x + b.x) / 2 + x, a.y, up));
  legsOf(m, up);
}

// An electrolytic one: a can in a printed sleeve. Its top is scored, so that it opens there before it bursts.
function capacitor(m) {
  m.top = m.plugged ? 0.6 : 1;
  m.legs().claim(new CylinderGeometry(4, 4, 11.4, 48), 4, 4, m.top + 5.7).claim(new CylinderGeometry(3.5, 3.5, 0.1, 48), 4, 4, m.top + 11.41).claim(new CylinderGeometry(4.04, 4.04, 11, 12, 1, true, Math.PI / 2 - 0.4, 0.8), 4, 4, m.top + 5.7);
  const sleeve = [[3.4, 0], [3.9, 0.15], [4, 0.5], [4, 1.2], [3.74, 1.55], [3.74, 1.75], [4, 2.1], [4, 10.9], [3.85, 11.25], [3.4, 11.4], [3.3, 11.34]];
  m.trim(soften(spun(sleeve, 64)), paint('#14224c', 0.26), 4, 4, m.top, 0, 0.35).trim(new CylinderGeometry(3.32, 3.32, 0.02, 48), paint('#d3d5d8', 0.36, 1, { finish: BRUSHED }), 4, 4, m.top + 11.33, 0, 0);
  m.decal(4, 4, 6.4, 6.4, m.top + 11.34, (ink) => [0.5, 2.594, 4.689].forEach((a) => ink.line([[3.2, 3.2], [3.2 + 2.6 * Math.cos(a), 3.2 + 2.6 * Math.sin(a)]], 'rgb(52 55 60 / 70%)', 0.16)));
  const [around, high] = [2 * Math.PI * 4.015, 8.6];
  const print = picture(around, high, (ink) => {
    const pale = '#c9d0de';
    ink.box(0.75 * around - 1.6, 0, 3.2, high, pale);
    for (const y of [1.6, 4.3, 7]) ink.box(0.75 * around - 0.75, y - 0.22, 1.5, 0.44, '#14224c');
    ink.text(mark(m, m.part.value.replace(/u/i, '\u00b5')), 0.5 * around, 3.4, 1.9, { color: pale, font: SANS });
    ink.text(mark(m, '16V  105\u00b0C'), 0.5 * around, 5.7, 1.2, { color: pale, font: SANS });
  });
  const label = m.own(new Surface({ map: m.own(print), transparent: true, roughness: 0.3, depthWrite: false }));
  m.mesh(new CylinderGeometry(4.015, 4.015, high, 64, 1, true, -Math.PI, 2 * Math.PI).translate(4, m.top + 6.5, 4), label, false).receiveShadow = true;
}

// What is printed on a ceramic capacitor counts picofarads: two digits, and how many zeros follow
function picofarads(value) {
  const [, number, unit] = value.match(/^([\d.]+)([a-zA-Z]*)$/);
  const pico = +number * ({ n: 1e3, u: 1e6, m: 1e9 }[unit[0]?.toLowerCase()] ?? 1);
  const zeros = Math.max(0, Math.floor(Math.log10(pico || 1)) - 1);
  return pico < 100 ? `${pico}` : `${Math.round(pico / 10 ** zeros)}${zeros}`;
}

// A disc, upright, in resin that has run down its legs a little: a ceramic capacitor, or a polyfuse
function disc(m, print, color, r = 3.2) {
  const up = (m.top = m.plugged ? 1.7 : 1.2);
  const [x, y, more] = [m.w / 2, m.d / 2, r - 3.2];
  const resin = paint(color, 0.42);
  m.legs();
  for (const s of m.spots) m.trim(new CylinderGeometry(0.28, 0.28, up + 1.4, 10), tin(), s.x, s.y, 0.2 + (up + 1.4) / 2).trim(soften(spun([[0.3, 0], [0.5, 0.7], [0.75, 1.5], [0, 1.7]], 20)), resin, s.x, s.y, up, 0, 0);
  m.claim(new BoxGeometry(2 * r, 2 * r, 2.6), x, y, up + r);
  m.trim(soften(spun([[0, -1.3], [1.9 + more, -1.25], [2.6 + more, -1], [3.05 + more, -0.55], [r, 0], [3.05 + more, 0.55], [2.6 + more, 1], [1.9 + more, 1.25], [0, 1.3]], 48)).rotateX(Math.PI / 2), resin, x, y, up + r, 0, 0.3);
  front(m, 4, 2, [x, y + 1.32, up + r], (ink) => ink.text(mark(m, print), 2, 1, Math.min(1.7, 6.2 / print.length), { color: '#2a180b', font: SANS, weight: 600 }));
}

function shifter(m) {
  m.pcb('#9b1c20', { chip: [m.w / 2, m.d / 2, 3] }).header();
  for (const x of [2.8, 5.8, 9.5, 12.5]) m.chip(x, m.d / 2, 1.4, 2.4, { h: 1, legs: 2 });
}

function supply(m) {
  m.top = 0.4;
  m.box(17, 10, 34, 20, 14, plastic('#17181b'), { round: 1.6 }).claim(new BoxGeometry(12, 8, 4), 17, 21.4, m.top + 4);
  terminal(m, m.spots, [17, 21.4, 12, 4, 8], 1);
  m.decal(17, 10, 30, 16, 14.4, (ink) => (ink.text(`${m.part.volts} V`, 15, 6.4, 5, { weight: 700, color: '#d7d9dd', font: SANS }), ink.text('DC POWER', 15, 11.6, 1.9, { color: '#7d828a', font: SANS })));
  for (const s of m.spots) {
    m.decal(s.x, 24.6, 3, 2, 0.05, (ink) => ink.text(s.pin === '-' ? '\u2212' : s.pin, 1.5, 1, 1.9, { color: '#8a9099' }));
    m.claim(new CylinderGeometry(1.5, 1.5, 0.3, 32), s.x, 21.4, 8.45).pins.push({ ...s, y: 23.4, up: 3.4, way: [0, 1] });
  }
}

// A battery, as large as the plan or its bay in the case says, with its two wires at the far end. A LiPo is a soft pouch, folded there over the small circuit board that guards it, with yellow tape around
// that. A block of 9 V has a clip there. Round cells with metal ends lie in a holder, every other one the other way round, and any other pack is wrapped in blue foil
function cell(m) {
  const { size, volts, mm, loose } = m.part;
  const [w, d, h] = bodyOf(m.part);
  const end = Math.min(5, 0.16 * d);
  let high = 0.7 * h; // of what the wires come out of. Lower than the rest, so that they have room below the lid of a case
  m.top = 0;
  m.pads = true;
  if (/18650|AA/.test(size)) {
    high = 0.5 * h;
    m.box(w / 2, d / 2, w, d, high, plastic(), { round: 0.6 });
    const n = Math.max(1, Math.round(w / h));
    const r0 = 0.46 * Math.min(h, w / n);
    for (let i = 0; i < n; i++) {
      const [x, way] = [((i + 0.5) * w) / n, i % 2 ? 1 : -1];
      const rod = (r, long, material, y = 0) => m.solid(new CylinderGeometry(r, r, long, 40).rotateX(Math.PI / 2), material, x, d / 2 + y, h - r0);
      rod(r0, d - 2 * end, paint(size.includes('AA') ? '#3c67a8' : '#2f6f52', 0.36));
      rod(0.86 * r0, d - 2 * end + 0.3, tin());
      rod(0.3 * r0, 1.2, tin(), way * (d / 2 - end + 0.6));
    }
  } else {
    const [wrap, tip, color] = { '9V': [paint('#2b2e35', 0.36, 0.4), plastic(), '#e4e6ea'], pack: [paint('#27508c', 0.3), paint('#27508c', 0.3), '#e4e6ea'] }[size] ?? [paint('#b4b8bd', 0.4, 0.75), paint('#c08a1e', 0.34), '#26292e'];
    m.box(w / 2, (d + end) / 2, w, d - end, h, wrap, { round: Math.min(2.4, 0.4 * h) }).box(w / 2, end / 2 + 0.3, w - 1, end, high, tip, { round: 0.4 });
    if (size === '9V') m.box(w / 2, end + 6, w + 0.2, 6, h + 0.1, paint('#b5342c', 0.4), { round: 0.4 });
    const [wide, deep] = [w - 4, Math.min(16, d - end - 4)];
    if (wide > 4 && deep > 4) m.decal(w / 2, (d + end) / 2, wide, deep, h, (ink) => {
      const large = Math.min(5, 0.17 * w);
      if (volts) ink.text(`${volts} V`, wide / 2, (mm ? 0.3 : 0.5) * deep, large, { weight: 700, color, font: SANS });
      if (mm) ink.text(`${mm.map((n) => +n.toFixed(1)).join(' \u00d7 ')} mm`, wide / 2, 0.75 * deep, 0.5 * large, { color, font: SANS });
    });
  }
  if (loose) return;
  for (const [pin, x, color] of [['+', w / 2 - 2, '#dc3440'], ['-', w / 2 + 2, '#2c2e33']]) {
    if (!m.boxed) m.solid(new CylinderGeometry(0.6, 0.6, 5, 16).rotateX(Math.PI / 2), plastic(color), x, -2, 0.5 * high);
    m.pins.push({ pin, x, ...(m.boxed ? { y: end / 2, up: high, way: [0, 0] } : { y: -4.2, up: 0.5 * high, way: [0, -1] }) });
  }
}

// Its holes are real ones, with the springs in them that hold a wire
// What a breadboard becomes when everything is soldered: a board with a hole every 2.54 mm
function holed(m) {
  m.pcb('#1f6b45', { labels: false, radius: 0.4 });
  const [xs, ys] = [m.w, m.d].map((long) => holesAlong(long));
  const all = ys.flatMap((y) => xs.map((x) => ({ x, y })));
  const ring = form('hole', () => new CylinderGeometry(0.95, 0.95, 0.03, 20));
  for (const up of [m.top, m.floor]) m.many(ring, gold(), all, up, null);
  m.many(form('drill', () => new CylinderGeometry(0.5, 0.5, 0.05, 14)), paint('#15171a', 0.9), all, m.top, null);
  m.many(form('drill', () => new CylinderGeometry(0.5, 0.5, 0.05, 14)), paint('#15171a', 0.9), all, m.floor, null);
}

function breadboard(m) {
  const { columns, hole, rails } = m.type;
  m.top = 8.5;
  m.claim(new BoxGeometry(m.w, 8.5, m.d), m.w / 2, m.d / 2, 4.25);
  const white = paint('#e4e3dc', 0.46, 0, { finish: [5, 5, 5, 0.006] });
  const middle = hole[1] + 5.5 * 2.54; // of the groove between both halves
  const cuts = [0, ...(rails ? [8.4] : []), middle - 1.35, middle + 1.35, ...(rails ? [46.3] : []), m.d]; // it is put together from strips
  cuts.slice(1).forEach((to, i) => {
    const from = cuts[i];
    if (from < middle && to > middle) {
      m.trim(new BoxGeometry(m.w - 0.3, 5.2, to - from + 0.4), white, m.w / 2, middle, 2.6, 0, 0.1);
      return;
    }
    const block = roundRect(new Shape(), 0, -to, m.w, to - from, 0.5);
    for (const { x, y } of m.spots) if (y > from && y < to) block.holes.push(new Path([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]].map(([u, v]) => new Vector2(x + u, v - y))));
    m.trim(new ExtrudeGeometry(block, { depth: 8.1, bevelSize: 0.16, bevelOffset: -0.16, bevelThickness: 0.2, bevelSegments: 1, curveSegments: 4 }).rotateX(-Math.PI / 2), white, 0, 0, 0.2, 0, 0.16);
  });
  m.many(form('clip', () => mergeGeometries([-0.3, 0.3].map((x) => new BoxGeometry(0.14, 3, 0.8).translate(x, -3.1, 0)))), tin(), m.spots, 8.5, null).raycast = () => {};
  m.decal(m.w / 2, m.d / 2, m.w - 0.6, m.d - 0.6, 8.5, (ink) => {
    const color = '#6d7077';
    const ends = [Math.min, Math.max].map((end, i) => end(...m.spots.filter(({ pin }) => pin.startsWith('tp')).map(({ x }) => x)) + (i ? 0.7 : -1.3)); // of the line along a rail. That of minus is above its holes, that of plus below
    (rails ?? []).forEach((y, i) => {
      const [sign, color] = i % 2 ? ['\u2212', '#2a55b4'] : ['+', '#c4242e'];
      ink.box(ends[0], y + (i % 2 ? -1.75 : 1.05), ends[1] - ends[0], 0.32, color, 0.16);
      for (const x of [ends[0] - 1.6, ends[1] + 1.6]) ink.text(sign, x, y - 0.3, 1.9, { color });
    });
    for (let c = 1; c <= columns; c++) {
      if (c !== 1 && c % 5) continue;
      for (const y of [hole[1] - 2.1, hole[1] + 11 * 2.54 + 2.1]) ink.text(String(c), hole[0] + (c - 1) * 2.54 - 0.3, y - 0.3, 1.25, { color, font: SANS });
    }
    for (const { pin, y } of m.spots.filter(({ pin }) => /^1[tb]/.test(pin))) for (const x of [hole[0] - 2.1, hole[0] + (columns - 1) * 2.54 + 2.1]) ink.text(pin.at(-1), x - 0.3, y - 0.3, 1.25, { color, font: SANS });
  });
  for (const s of m.spots) m.pins.push({ ...s, up: 8.5, way: [0, 0] });
}

// The body of a chip and its two rows of legs. (x, y) is its middle, out: how far the legs are from it, along: the place of each in its row. turn: 0 if the rows run towards you
function twoRows(m, x, y, up, w, d, h, out, along, turn = 0, body = hewn([[w - 0.5, d - 0.5, 0], [w, d, 0.47 * h], [w, d, 0.55 * h], [w - 0.45, d - 0.45, h]], 0.05)) {
  // each leg comes out of its side, bends down and gets narrow
  const leg = [[w / 2 - out - 0.3, 1.5], [-0.3, 1.5], [-0.15, 1.35], [-0.15, -0.2], [0.15, -0.2], [0.15, 1.5], [-0.12, 1.8], [w / 2 - out - 0.3, 1.8]];
  for (const at of along) for (const way of [-1, 1]) {
    const [dx, dy] = turned([way * out, at], turn);
    m.trim(folded(leg, 1.3), tin(), x + dx, y + dy, up, turn + (way < 0 ? 180 : 0), 0.3);
  }
  m.trim(body, paint(EPOXY, 0.6, 0, { finish: GRAIN }), x, y, up, turn, 0.35);
}

// A chip with two rows of legs, its notch at the top
function dip(m) {
  const up = m.plugged ? 1 : 1.6;
  const [left, right] = [m.spots[0].x, m.spots.at(-1).x];
  const [w, d] = [right - left - 1.3, m.d - 0.4];
  m.top = up;
  m.legs();
  for (const s of m.spots) {
    const way = s.x < m.w / 2 ? -1 : 1;
    m.claim(new BoxGeometry(1.1, 0.3, 1.3), s.x - 0.45 * way, s.y, up + 1.65).claim(new BoxGeometry(0.3, 1.8, 1.3), s.x, s.y, up + 0.7);
  }
  m.claim(new BoxGeometry(w, 3.2, d), m.w / 2, m.d / 2, up + 1.6);
  twoRows(m, m.w / 2, m.d / 2, up, w, d, 3.2, (right - left) / 2, [...new Set(m.spots.map((s) => s.y - m.d / 2))], 0, hewn([[w - 0.5, d - 0.5, 0], [w, d, 1.5], [w, d, 1.76]], 0.05));
  // the upper half of its body, with the notch. The bevel below it is hidden in the other half
  const upper = new Shape([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [1.3, d / 2]].map((p) => new Vector2(...p))).absarc(0, d / 2, 1.3, 0, -Math.PI, true).lineTo(-w / 2, d / 2);
  m.trim(soften(new ExtrudeGeometry(upper, { depth: 0.05, bevelThickness: 1.4, bevelSize: 0.22, bevelOffset: -0.22, bevelSegments: 1, curveSegments: 20 }).rotateX(-Math.PI / 2)), paint(EPOXY, 0.6, 0, { finish: GRAIN }), m.w / 2, m.d / 2, up + 1.75, 0, 0.35);
  m.trim(new CylinderGeometry(1.5, 1.5, 0.04, 32, 1, false, -Math.PI / 2, Math.PI), paint('#5d6168', 0.8), m.w / 2, (m.d - d) / 2 + 0.1, up + 1.81, 0, 0);
  const name = printOn(m.part);
  m.decal(m.w / 2, m.d / 2, w - 0.5, d - 0.5, up + 3.2, (ink) => {
    const [cx, cy] = [(w - 0.5) / 2, (d - 0.5) / 2];
    ink.disc(1.1, 1.3, 0.42, '#a5a8ad'); // at pin 1
    const size = Math.min(1.7, (m.d - 3.4) / (name.length * 0.62), w * 0.36);
    ink.text(name, cx + 0.5 * size, cy + 0.6, size, { color: '#a5a8ad', turn: 90, font: SANS }); // upright when the notch is on the left
    ink.text('26K4  A17', cx - 0.75 * size, cy + 0.6, 0.62 * size, { color: '#8e9197', turn: 90, font: SANS, weight: 500 });
  }, 0, { rough: 0.7 });
}

// Anything of the user's own: a circuit board with its name
function plain(m) {
  const own = m.type.kind === 'board';
  const name = nameOf(m.part);
  m.pcb(own ? '#15171a' : '#17304a', {
    chip: [m.w / 2, m.d * 0.55, 3],
    silk: (ink) => ink.text(name, m.w / 2, own ? m.d * 0.78 : m.d - 2, Math.min(1.6, (m.w - (own ? 12 : 2)) / (name.length * 0.6)), { weight: 700 }),
  }).header();
  m.chip(m.w / 2, m.d * (own ? 0.5 : 0.58), own ? 7 : 4, own ? 7 : 4, { legs: own ? 4 : 0 });
  qwiicSockets(m);
  if (own) m.ports();
}

// A display without its picture: a frame, and on it a sheet of glass, whose edge catches the light
function pane(m, x, y, w, d, h, { up = m.top, r = 0.5, frame = '#0c0d0f' } = {}) {
  const glass = Math.min(0.8, h / 2);
  m.claim(new BoxGeometry(w, h, d), x, y, up + h / 2);
  return m.trim(slab(w - 0.3, d - 0.3, h - glass, 0.6 * r), plastic(frame), x, y, up).trim(slab(w, d, glass, r, 0.12), GLASS(), x, y, up + h - glass, 0, 0.2);
}

// A ribbon with fine copper lines in amber film. The lines go along its longer side, or towards you if along is false.
function ribbon(m, x, y, w, d, up, along = w > d) {
  m.decal(x, y, w, d, up, (ink) => {
    ink.box(0, 0, w, d, '#7d4616');
    for (let t = 0.35; t < (along ? d : w) - 0.2; t += 0.42) ink.line(along ? [[0, t], [w, t]] : [[t, 0], [t, d]], '#b9762c', 0.2);
  }, 0, { rough: 0.3 });
}

// A socket of white nylon for a cable, with its plug in it, as seen from the board: the wires leave towards the far edge. (x, y) is the middle of the socket, n how many wires
function nylon(m, x, y, n) {
  const [socket, plug] = [paint('#e9e6db', 0.42), paint('#f3f1e8', 0.38)];
  m.claim(new BoxGeometry(9.9, 5, 7.2), x, y, m.top + 2.5).claim(new BoxGeometry(7.6, 3.9, 4.6), x, y - 5.2, m.top + 2.35);
  const wall = (w, d, h, u, v, up = 0) => m.trim(new RoundedBoxGeometry(w, h, d, 1, 0.12), socket, x + u, y + v, m.top + up + h / 2, 0, 0.3);
  wall(9.9, 7.2, 1, 0, 0);
  wall(9.9, 1, 5, 0, 3.1);
  for (const way of [-1, 1]) {
    wall(1, 7.2, 5, way * 4.45, 0);
    wall(3, 6.6, 0.8, way * 3.4, -0.2, 4.2);
    m.trim(folded([[0, 0], [1.3, 0], [1.3, 0.35], [0.4, 0.5], [0.2, 2.2], [0, 2.2]], 1.8), tin(), x + way * 4.95, y + 1.2, m.top, way < 0 ? 180 : 0); // holds it to the board
  }
  // the plug: a block with a rib for each wire, and dark holes that these go into
  m.trim(slab(7.6, 9.4, 3.5, 0.3, 0.15), plug, x, y - 2.7, m.top + 0.5, 0, 0.2);
  for (let i = 0; i < n; i++) {
    const at = x + (i - (n - 1) / 2) * 2;
    m.trim(new RoundedBoxGeometry(1.1, 0.5, 5, 1, 0.12), plug, at, y - 4.4, m.top + 4.05, 0, 0);
    m.trim(new BoxGeometry(0.7, 0.04, 1.6), hollow(), at, y - 1, m.top + 4, 0, 0).trim(new BoxGeometry(1.6, 1.6, 0.06), hollow(), at, y - 7.4, m.top + 2.3, 0, 0);
  }
}

// A block of green plastic, clipped together from a piece with a screw for each wire. The wires go in at the far side, or at the near one if way is 1, and the screws are reached from
// above. at: its middle, width, depth and height
function terminal(m, spots, [x, y, w, d, h], way, up = m.top) {
  const green = paint('#127340', 0.4, 0, { finish: GRAIN });
  const pitch = spots[1].x - spots[0].x;
  const [low, thick, edge] = [0.64 * h, 1.4, 0.25]; // the part with the openings and its wall, and how much is taken off the edges on top
  const wide = Math.min(3.4, 0.66 * pitch);
  const well = Math.min(1.75, pitch / 2 - 2 * edge - 0.05, d / 2 - 2 * edge - 0.05); // radius of the hole over a screw
  spots.forEach((s, i) => {
    const [from, to] = [i ? s.x - pitch / 2 : x - w / 2, i < spots.length - 1 ? s.x + pitch / 2 : x + w / 2].map((end) => way * (end - s.x)).sort((a, b) => a - b);
    const add = (geometry, material, over, share) => m.trim(geometry, material, s.x, y, up + over, way > 0 ? 0 : 180, share); // here z points to where the wire comes from
    const wall = roundRect(new Shape(), from, 0, to - from, low, 0.05);
    wall.holes.push(roundRect(new Path(), -wide / 2, 0.16 * h, wide, 0.44 * h, 0.2));
    add(new ExtrudeGeometry(wall, { depth: thick, bevelEnabled: false }).translate(0, 0, d / 2 - thick), green, 0, 0.3);
    add(new BoxGeometry(to - from, low, d - thick).translate((from + to) / 2, low / 2, -thick / 2), green, 0, 0.3);
    const top = roundRect(new Shape(), from, -d / 2, to - from, d, 0.05);
    top.holes.push(new Path().absarc(0, 0, well, 0, 2 * Math.PI, true));
    add(new ExtrudeGeometry(top, { depth: h - low - edge, bevelThickness: edge, bevelSize: edge, bevelOffset: -edge, bevelSegments: 1, curveSegments: 24 }).rotateX(-Math.PI / 2), green, low, 0.2);
    add(spun([[well - 0.12, 0], [well - 0.12, 0.5], [well - 0.4, 0.75], [0, 0.8]], 28), steel(), low, 0.3);
    add(new BoxGeometry(1.7 * well, 0.3, 0.4).rotateY(0.4 + i), hollow(), low + 0.67, 0);
    add(new BoxGeometry(wide, 0.44 * h, 0.06).translate(0, 0, d / 2 - thick + 0.05), hollow(), 0.38 * h, 0);
    add(new BoxGeometry(wide - 0.5, 0.5, 0.5).translate(0, 0, d / 2 - thick + 0.2), tin(), 0.5 * h, 0); // what the screw presses onto the wire
  });
}

// An ESP-12 module, as on both sizes of a NodeMCU, with its blue LED beside the aerial. x: its middle. Its far end is that of the board
function esp12(m, x) {
  const { floor } = m;
  m.radio(x, 12, 16, 24, 'ESP8266MOD', 7.5, 0, { pitch: 2, rim: 1.85 }).lift(floor + 0.8);
  m.lamp(x + 6.2, 6.5, '#4b8dff', pinLow('D4')).lift(floor);
}

// NodeMCU. V2 is from the board file of its makers. Nobody has published a drawing of V3, so that one is from two straight photos, measured against its pins and holes: two footprints of its users have
// the same distances between these
function nodemcu(m) {
  const isWide = m.part.size === 'V3';
  const yellow = (x, y, w, d, h) => m.box(x, y, w, d, h, plastic('#d98f2b'), { round: 0.15 }).box(x, y - d / 2 + 0.35, w + 0.02, 0.6, h + 0.02, plastic('#8a4a12'), { round: 0.1 });
  if (isWide) {
    m.pcb('#15171a', {
      radius: 1.5, size: 1.5, chip: [15.2, 16, 8],
      silk(ink) {
        ink.text('Ver 0.1', 26.4, 6.2, 1.2);
        ink.text('LoLin', 12.9, 50.9, 1.4);
        for (const [word, x] of [['RST', 9.8], ['FLASH', 20.6]]) ink.text(word, x, 54, 1.3, { turn: 90 });
      },
    }).header();
    m.ports().push(7.2, 54, '#131416', 3.5, 90).push(23.2, 54, '#131416', 3.5, 90).chip(12.3, 45.4, 3.9, 10, { turn: 90, legs: 2, h: 1.5, text: 'CH340G' }).regulator(19, 32.3, 3.5, 6.5, 1.7, true);
    m.quartz(10.4, 38.3, 3.4, 2.6, 0.9, '12.000', lid()).chip(22, 38.6, 1.4, 2.8, { turn: 90, legs: 2 }).chip(22, 45.8, 1.4, 2.8, { turn: 90, legs: 2 }).diode(3, 49.1, 2.7, 1.4, 1).diode(3, 51.3, 2.7, 1.4, 1);
    yellow(8.5, 32, 2.9, 4.4, 2.1);
    yellow(12.4, 33.2, 1.6, 3.2, 1.7);
    m.grains([3.9, 6.3], [3.9, 8.7], [8.2, 27, 1], [11.5, 27, 1], [16.3, 27], [21.4, 27], [7.2, 38.2, 1], [13.6, 38.2, 1], [17.9, 38.3], [22, 42.2], [19.3, 49.1], [19.3, 51.1]);
  } else {
    m.pcb('#15171a', { radius: 2.29, size: 1.1, labels: 'on end', chip: [12.7, 16, 8], silk: (ink) => (ink.text('RST', 6.5, 41.6, 1.2), ink.text('FLASH', 18.9, 41.6, 1.2)) }).header();
    m.ports().push(6.48, 45.21, '#131416', 3.5, 90).push(18.92, 45.21, '#131416', 3.5, 90).chip(13.89, 38.58, 5, 5, { legs: 0, text: 'CP2102' }).regulator(14, 28.35, 3.6, 6.6, 1.7, true);
    m.chip(20.03, 37.8, 1.35, 2.7, { turn: 90, legs: 2 }).chip(20.03, 29.6, 1.35, 2.7, { turn: 90, legs: 2 }).diode(4.9, 38.5, 1.3, 2.5, 0.9).lamp(8.6, 36.25, '#4b8dff', pinLow('D0'));
    yellow(5.4, 28.35, 2.8, 3.5, 2.1);
    yellow(8.5, 29.9, 1.25, 2.4, 1.6);
    m.grains(...[4.42, 6.08, 7.73, 9.39, 11.04, 12.7, 14.36, 16.01, 17.67, 19.32, 20.98].map((x) => [x, 33.65, 1]), [7.78, 38.96, 1], [9.42, 38.96, 1]);
  }
  esp12(m, m.w / 2);
}

// LOLIN (WEMOS) D1 mini. With USB-C it is version 4.0.0, from its maker's drawing, with Micro-USB it is 3.1.0, from a straight photo that is measured against its pins. Many copies have a module in a metal
// can instead of the bare chip. The one with USB-C only has words beside its pins on the back. They are drawn on the front here, so some pieces are further in to leave room for them
function d1mini(m) {
  const isC = m.part.size === 'USB-C';
  const [far, near] = [(x, from) => arcOf(x, 4, from, from + Math.PI / 2, 4), (x, from) => arcOf(x, 33.3, from, from + Math.PI / 2, 1)];
  const outline = [...far(4, Math.PI), ...far(21.4, 1.5 * Math.PI), ...near(24.4, 0), ...near(2.9, Math.PI / 2), [1.9, 27.5], [0, 26.6]];
  const field = (ink, word, x, y, w) => (ink.box(x - w / 2, y - 0.85, w, 1.7, '#9db4d0', 0.1), ink.text(word, x, y, 1.4, { color: '#1b365e', weight: 700 }));
  m.pcb(isC ? '#1a365f' : '#183f74', {
    outline: new Shape(outline.map(([x, y]) => new Vector2(x, -y))), size: isC ? 1.02 : 1.15, labels: 'on end', chip: isC ? [15.4, 13.5, 2.6] : [12.4, 12.8, 3.4],
    silk(ink) {
      const aerial = [[6.9, 5.2], [6.9, 0.7], [11.7, 0.7], [11.7, 3.3], [14.1, 3.3], [14.1, 0.7], [16.4, 0.7], [16.4, 3.3], [18.8, 3.3], [18.8, 0.7], [21.2, 0.7], [21.2, 4.8]];
      if (isC) {
        ink.shape([...far(4, Math.PI), ...far(21.4, 1.5 * Math.PI), [25.4, 5], [0, 5]], '#286b87');
        ink.line(aerial.map(([x, y]) => [x - 1.6, y]), '#34789a', 0.8);
        field(ink, 'RST', 5.7, 26.8, 3);
        field(ink, 'I2C', 19.9, 26.8, 2.8);
      } else {
        ink.shape([...far(4, Math.PI), ...far(21.4, 1.5 * Math.PI), [25.4, 5.3], [0, 5.3]], '#0c4a72');
        ink.line(aerial, PLATE, 0.7);
        ink.line([[9.3, 0.7], [9.3, 5.2]], PLATE, 0.6);
        ink.text('D1 mini', 17.7, 15.1, 1.15, { weight: 700 });
        ink.text('4MB', 15.1, 17, 1);
        ink.text('RESET', 7.7, 28.1, 1.1);
        ink.text('USB', 20.1, 27.6, 1.1);
      }
    },
  }).header().ports().aerial(12.7, 2.6, 16, 5.2);
  m.box(3.5, 30.7, 2.6, 5, 1.9, steel(), { round: 0.1 }).box(1.4, 30.7, 1.6, 1.8, 1.1, plastic('#2b2d31'), { up: m.top + 0.4, round: 0.1 }); // one presses it from the side
  if (isC) {
    m.chip(15.4, 13.5, 5, 5, { legs: 0, text: 'ESP8266EX' }).chip(6.9, 13.2, 3.9, 4.9, { turn: 90, legs: 2, h: 1.5 }).chip(16.6, 21.7, 3.9, 9.6, { turn: 90, legs: 2, h: 1.5, text: 'CH340C' }).chip(5.2, 23.5, 1.5, 2.8, { turn: 90, legs: 2 }).chip(9.3, 20.5, 1.3, 2, { turn: 90, legs: 2, h: 0.9 });
    m.quartz(20.2, 13.3, 2.5, 3.2, 0.8, '26.000', lid()).lamp(18.4, 32.6, '#4b8dff', pinLow('D4'));
    m.box(22.9, 30.7, 4.8, 6, 2.9, plastic('#e6e2da')).box(25.26, 30.7, 0.2, 4.4, 1.5, paint('#1a1917', 0.9), { up: m.top + 0.7, round: 0 }); // for I2C
    m.grains([11.6, 7.5], [5, 20.4], [10.2, 14.2], [10.2, 16.9], [17.2, 8.1], [19.5, 8.1], [17.2, 9.9], [19.5, 9.9], [20.3, 16.6], [8.2, 23.8, 1], [10.2, 23.8, 1], [6.4, 30.4, 1], [7.7, 18.6], [10.4, 10.2]);
  } else {
    m.chip(12.4, 12.8, 5, 5, { legs: 0, turn: 45, text: 'ESP8266EX' }).chip(18, 22.1, 5.3, 5.3, { turn: 90, legs: 2, h: 1.7, text: '25Q32' }).chip(6.1, 21.1, 1.6, 2.9, { turn: 90, legs: 2 }).chip(9.4, 22.5, 1.3, 2, { turn: 90, legs: 2, h: 0.9 });
    m.box(18.2, 9.7, 3.2, 2.5, 0.8, lid(), { turn: 40, round: 0.15 }).diode(10.8, 25.6, 3.2, 1.6, 1.1).lamp(8.8, 18.8, '#4b8dff', pinLow('D4'));
    m.grains([6.8, 6.7], [6.5, 9.2], [6.5, 11.4], [13, 6, 1], [14.8, 6, 1], [9.5, 6.3, 1], [6.2, 17.7], [9, 16.7], [11, 17.6, 1], [11, 20.2, 1], [13.1, 19.1, 1], [14.4, 21.5, 1], [5.9, 25.7], [18.5, 16.9, 1]);
    onBack(m, 9.5, 22.1, 6, 10, 1.6, CHIP()); // CH340C
  }
}

// BBC micro:bit V2. Outline, LEDs, buttons, rings and what is on its back are from the maker's assembly drawing, the shape of the gold and the colours from its pictures. Other boards have another colour at the corner.
// In a breakout it lies in the one of SparkFun, which is from that one's board file. How high it lies there is from the drawing of a similar connector
const RINGS = [['0', 4.21], ['1', 14.37], ['2', 25.8], ['3V', 37.23], ['GND', 47.39]];
const NOTCH = [[1.9, 42], [1.5, 41.89], [1.21, 41.59], [0.93, 41.35], [0.57, 41.26]]; // the right half of what holds a crocodile clip below each ring

function microbit(m) {
  const isIn = m.part.size === 'breakout';
  const left = isIn ? 8.49 : 0;
  const mask = { color: '#15171a', rough: 0.36, high: 0.3 };
  const corner = arcOf(3, 3, Math.PI, 1.5 * Math.PI);
  const print = (ink) => {
    for (const points of [[...corner, [11.7, 0], [0, 11.6]], [[11.7, 0], [17.8, 0], [11.7, 6.07]], [[17.8, 0], [20.6, 0], [17.8, 2.7]], [[5.97, 25.8], [5.97, 29.1], [2.66, 29.1]], [[45.8, 13.5], [49.1, 13.5], [45.8, 16.8]]]) ink.shape(points, '#0076c4');
    for (const [word, x, y] of [['A', 5.05, 28.2], ['B', 46.75, 14.45]]) ink.text(word, x, y, 1.7, { color: mask.color, font: SANS, weight: 800 });
    ink.box(35, 7.9, 0.9, 1.6, '#e2405c', 0.45);
    ink.line([[34.7, 9.1], [34.9, 9.75], [35.45, 9.95], [36, 9.75], [36.2, 9.1]], '#e2405c', 0.2);
  };
  const gold = (ink) => {
    for (const [word, x] of RINGS) {
      ink.disc(x, 35.14, 3.05, mask);
      ink.disc(x, 35.14, 2.49, PLATE);
      ink.box(x - 2.45, 35.14, 4.9, 7, PLATE);
      ink.text(word, x, 38.9, word.length > 2 ? 1.8 : 2.2, { color: '#17181a', font: SANS, weight: 800 });
      if (isIn) ink.disc(x, 35.14, 2, DRILLED);
    }
    for (let x = 1.035; x < 51; x += 1.27) if (RINGS.every(([, at]) => Math.abs(at - x) > 2.6)) ink.box(x - 0.5, 36.7, 1, 5.3, PLATE);
    ink.box(21.46, 5.54, 8.68, 4.88, PLATE, 2.44);
    ink.box(22.46, 6.54, 6.68, 2.88, mask, 1.44);
    for (const x of [23.98, 27.62]) ink.disc(x, 7.98, 0.5, PLATE);
    ink.disc(33.95, 10.16, 0.45, PLATE); // the microphone is behind it
    ink.disc(33.95, 10.16, 0.25, DRILLED);
  };
  if (isIn) {
    const outline = [[1.27, 35.25], [67.31, 35.25], [68.58, 36.52], [68.58, 51.76], [67.31, 53.03], [63.5, 53.03], [62.23, 54.3], [62.23, 58.11], [6.35, 58.11], [6.35, 54.3], [5.08, 53.03], [1.27, 53.03], [0, 51.76], [0, 36.52]];
    m.pcb('#a3242b', { outline: new Shape(outline.map(([x, y]) => new Vector2(x, -y))), size: 1.05, silk: (ink) => ink.text('micro:bit Breakout', 34.3, 49.6, 1.6) }).header();
    m.box(34.29, 41.9, 56.8, 10.6, 8.9, plastic());
    for (const x of [4.4, 64.18]) m.box(x, 46.68, 4.2, 6, 2.9, plastic());
  } else {
    if (!m.boxed) m.lift(5.6); // on its socket for a battery
    const notches = RINGS.toReversed().flatMap(([, x], i) => [...(i ? NOTCH : [[1.47, 41.87], ...NOTCH.slice(2)]), ...(i < 4 ? NOTCH : [[1.47, 41.87], ...NOTCH.slice(2)]).toReversed().map(([dx, y]) => [-dx, y])].map(([dx, y]) => [x + dx, y]));
    const outline = [...corner, ...arcOf(48.6, 3, 1.5 * Math.PI, 2 * Math.PI), ...arcOf(48.6, 39, 0, 1.28), ...notches, ...arcOf(3, 39, Math.PI - 1.28, Math.PI)];
    m.pcb(mask.color, { outline: new Shape(outline.map(([x, y]) => new Vector2(x, -y))), labels: false, silk: (ink) => (print(ink), gold(ink)) });
    for (const s of m.spots) m.pins.push(m.boxed ? { ...s, y: 39.4, up: m.top + 0.1, way: [0, 0] } : { ...s, up: m.top, way: [0, 1] });
  }
  const under = m.floor;
  if (isIn) {
    m.lift(m.top + 3.2);
    m.plate(left + 25.8, 21, 51.6, 42, m.thick, 3, paint(mask.color, mask.rough, 0, { finish: LACQUER }), { up: m.floor, bevel: 0 });
    m.decal(left + 25.8, 21, 51.6, 42, m.top, print);
    m.decal(left + 25.8, 21, 51.6, 42, m.top + 0.01, gold, 0, { rough: 0.3, metal: 0.9 });
  }
  m.ports(true).aerial(left + 45, 4.8, 11, 8);
  m.window({ kind: 'window', x: left + 25.8, y: 18, w: 17.6, d: 26, up: m.top + 0.6 }); // the LEDs, the touch logo above them and the microphone
  const lights = grid([17.8, 21.8, 25.8, 29.8, 33.8], [14, 18, 22, 26, 30]).map(({ x, y }) => ({ x: left + x, y }));
  m.many(new BoxGeometry(0.8, 0.3, 1.6), tin(), lights, m.top + 0.15);
  m.many(new RoundedBoxGeometry(0.76, 0.42, 0.9, 1, 0.1), paint('#eeede4', 0.3), lights, m.top + 0.35, null);
  for (const x of [left + 5.86, left + 45.74]) {
    m.box(x, 21.05, 6, 6, 3.2, plastic()).box(x, 21.05, 5.7, 5.7, 0.35, steel(), { up: m.top + 3.2, round: 0.1 });
    m.trim(spun([[1.75, 0], [1.75, 0.85], [1.6, 1], [0, 1]]), plastic(), x, 21.05, m.top + 3.55).window({ kind: 'key', x, y: 21.05, r: 4.2, up: m.top + 3.55 }); // a lid can come down to the metal, because it is open above the cap
  }
  // on its back: the socket for a battery, reset, the loudspeaker, both chips and what is small
  const below = (x, y, w, d, h, material, turn = 0) => m.box(left + x, y, w, d, h, material, { up: m.floor - h, turn });
  below(6.98, 4.2, 7.9, 7.5, 5.5, SOCKET()).box(left + 6.98, 0.42, 6, 0.2, 3.8, paint('#1a1917', 0.9), { up: m.floor - 4.8, round: 0 });
  below(16.27, 3.14, 6, 6, 3.55, steel()).trim(new CylinderGeometry(1.75, 1.75, 1, 32), plastic(), left + 16.27, 3.14, m.floor - 4.05).claim(new BoxGeometry(3.5, 1, 3.5), left + 16.27, 3.14, m.floor - 4.05);
  below(25.8, 20.26, 8, 8, 3, plastic('#2b2d31'), 45);
  below(39.59, 16.85, 7, 7, 0.9, CHIP(), 45);
  below(10.8, 17.74, 5, 5, 0.9, CHIP(), 45);
  small(m, ...[[2.5, 0.4, 33.5, 11, 1.3], [36.5, 7, 48, 11, 1.3], [4, 11, 48.5, 22, 1.3], [2, 15, 13.5, 30, 1.3], [32, 22, 49.5, 32.5, 1.3]].map(([x0, y0, x1, y1, h]) => [left + x0, y0, left + x1, y1, h]));
  m.plugs.push({ row: m.contacts[0].row, box: [left + 3.98, -4.5, m.floor - 5.4, left + 9.98, 0.5, m.floor - 0.4] });
  for (const s of m.contacts) m.pins.push({ ...s, y: m.boxed ? -1.6 : 0.4, up: m.floor - 2.9, way: [0, -1] });
  m.lift(under);
}

// HC-SR04: a blue board with two 16 mm ultrasonic transducers, T (transmitter) and R (receiver), and a 4-pin header at the front edge.
// Its eyes are cans of 16 x 12 mm (data sheet of the TCT40-16), and their places are from photos of its back. In a case they end level with the outside, so that they don't hear the lid. On other versions of
// it they are up to 0.7 mm closer together, so their openings are 1 mm wider
function hcsr04(m) {
  m.pcb('#1d4fa3', { chip: [22.5, 12.5, 5] }).header();
  const silver = paint('#c9ccd1', 0.35, 0.8), mesh = paint('#8d9198', 0.6, 0.5);
  for (const [x, mark] of [[9.5, 'T'], [35.5, 'R']]) {
    m.rod(x, 10, 8, 12, silver, { up: m.top }).rod(x, 10, 7.2, 0.3, mesh, { up: m.top + 12 });
    m.decal(x, 10, 6, 6, m.top + 12.31, (ink) => ink.text(mark, 3, 3.2, 3.2, { color: '#3a3d42' }));
    m.window({ kind: 'eye', x, y: 10, r: 8.5, up: m.top + 12, sink: 1.8 });
  }
  for (const [x, y, w, d] of [[40.5, 10, 8.7, 6.2], [22.5, 10, 8.7, 6.2], [3.9, 10.3, 6.2, 9.9]]) onBack(m, x, y, w, d, 1.75, CHIP());
}

const ART = {
  uno, leonardo, mega, 'uno-r4-minima': unoMinima, 'uno-r4-wifi': unoWifi, zero, micro, nano, 'nano-old': nano, 'nano-every': nanoEvery, 'nano-r4': nanoR4, digispark, 'nano-rp2040-connect': nanoConnect, 'nano-33-ble': nano33, 'nano-33-iot': nano33, 'nano-esp32': nanoS3, teensy40: teensy, teensy41: teensy, teensy32: teensy, pico, pico2: pico, 'pico-w': pico, 'pico2-w': pico, 'esp32-devkitc': esp32, 'esp32-devkit-v1': devkitV1, 'esp32-cam': espCam,
  'esp32-s3-devkitc-1': (m) => devkit(m, { module: 'ESP32-S3-WROOM-1', down: 34, keys: ['BOOT', 'RST'] }),
  'esp32-c6-devkitc-1': (m) => devkit(m, { module: 'ESP32-C6-WROOM-1', down: 27.6, keys: ['RST', 'BOOT'] }),
  'esp32-c5-devkitc-1': (m) => devkitNew(m, { module: 'ESP32-C5-WROOM-1', rgb: 27 }).box(14.2, 24.8, 3.4, 3.4, 1.6, inductor(), { round: 0.4 }).chip(18, 25.6, 1.6, 2.8, { legs: 2 }).lamp(17.6, 21.6, '#ff5a5a', always),
  'esp32-c61-devkitc-1': (m) => devkitNew(m, { module: 'ESP32-C61-WROOM-1', rgb: 8, ldo: true }).lamp(12.4, 21, '#ff5a5a', always),
  'esp32-h4-devkitc-1': (m) => devkitNew(m, { module: 'ESP32-H4', rgb: 38, ldo: true }).chip(12.7, 28.4, 4, 4, { legs: 0 }).lamp(17.4, 22.4, '#ff5a5a', always).grains([8, 23, 1], [8, 26, 1], [8, 29, 1], [17.4, 26, 1], [17.4, 29, 1], [11, 33.4], [14, 33.4]),
  'esp32-c3-devkitm-1': devkitSmall('ESP32-C3-MINI-1', 'RGB@IO8'), 'esp32-c3-supermini': superminiC3, 'esp32-s3-supermini': superminiS3, 'esp8684-devkitm-1': devkitSmall('ESP8684-MINI-1', 'RGB'), 'esp8684-devkitc-02': devkitSmall('ESP8684-WROOM-02C', 'RGB', 1.6, { wide: 16.4, long: 20 }),
  'esp32-h2-devkitm-1'(m) {
    devkitm(m, { module: 'ESP32-H2-MINI-1', usb: ['UART', 'USB'], keys: [['RESET', 8.2, 34.4], ['BOOT', 17.4, 34.4]], rgb: [8.2, 26.4], print: ['RGB@IO8', 9.2, 23.6], ldo: [16.6, 18.6], bridge: [15.6, 27.2] });
    spare(m, grid([8.4, 10.94], [18.6]));
    m.box(9.67, 18.6, 4.9, 2.4, 6, plastic(), { up: m.top + 2.5 }).lamp(12.4, 14, '#ff5a5a', always).grains([7, 14, 1], [9, 14, 1], [7.4, 21.8], [10, 21.8], [12, 25.4, 1], [12, 28.4, 1], [19.4, 24.4, 1], [19.4, 28, 1], [12.8, 34.4, 1]);
  },
  'esp32-s2-saola-1': (m) =>
    devkitm(m, { module: 'ESP32-S2-WROVER', wide: 18, long: 30, size: 1.05, keys: [['BOOT', 7.4, 50.6], ['RST', 20.4, 50.6]], rgb: [8, 40.4], print: ['RGB@IO18', 8.9, 43.7], ldo: [13.6, 31], bridge: [14.6, 39] })
      .chip(20.6, 36, 1.4, 2.8, { legs: 2 }).chip(20.6, 42.4, 1.4, 2.8, { legs: 2 }).lamp(7.6, 30.4, '#ff5a5a', always).grains([7.4, 33.4], [7.4, 35.4], [19.4, 29, 1], [19.4, 32, 1], [11.6, 36.4, 1], [18.2, 39, 1], [13, 43.6], [16, 43.6]),
  'raspberry-pi-3': pi3, 'raspberry-pi-4': pi4, 'raspberry-pi-5': pi5, 'raspberry-pi-zero-2-w': piZero,
  'esp32-p4-function-ev': functionBoard, 'esp32-p4x-function-ev': functionBoard, 'esp32-s31-function-coreboard-1': coreBoard, 'feather-nrf52840': feather, 'feather-rp2040': featherC, 'feather-esp32-s3': featherC, 'mkr-wifi-1010': mkr, 'ch32v003-evt': ch32v003, 'ch32v203-evt': ch32v203, 'ch32v307-evt': ch32v307, 'nrf52840-dk': nordic, 'nrf5340-dk': nordic, 'microbit-v2': microbit, nodemcu, 'd1-mini': d1mini,
  'xiao-esp32-c6': xiao, 'xiao-esp32-s3': xiao, 'xiao-esp32-c3': xiao, 'xiao-esp32-c5': xiao, 'xiao-nrf52840': xiao, 'xiao-ch32x035': xiao, 'xiao-samd21': xiao, 'xiao-rp2040': xiao, 'xiao-rp2350': xiao, 'xiao-nrf54l15': xiao, 'm5stack-cores3': cores3, 'm5stack-sticks3': sticks3, 'm5stack-stickc-plus2': stickPlus, 'm5stack-atoms3': atoms3, 'm5stack-cardputer': cardputer, 'm5stack-cardputer-adv': cardputer, cyd, 'lilygo-t-display-s3': tdisplay, 'heltec-lora32-v3': heltec, 'heltec-lora32-v4': heltec4,
  'waveshare-rp2040-zero': zeroRp2040, 'waveshare-s3-zero': zeroS3, 'waveshare-c6-lcd-1-47': waveshareSmall, 'waveshare-p4-touch-lcd-4-3': waveshareWide, 'waveshare-p4-touch-lcd-7b': waveshareLarge, 'waveshare-s3-amoled-1-43': roundAmoled,
  'hosyond-es3c35p': es3c35p, 'waveshare-s3-lcd-1-85': roundLcd, 'waveshare-s3-amoled-1-75': roundAmoledLarge, 'waveshare-s3-amoled-1-75c': roundInMetal,
  'waveshare-s3-amoled-2-41': largeAmoled, 'waveshare-s3-amoled-1-8': amoled, bluepill, blackpill, 'stm32f4-discovery': discovery, 'nucleo-f411re': nucleo, 'nucleo-l476rg': nucleo, 'nucleo-g431rb': nucleoG4, 'nucleo-g474re': nucleoG4, 'nucleo-l432kc': nucleo32, 'nucleo-g431kb': nucleo32,
  ssd1306: oled, sh1106, st7735, 'st7735-large': st7735Large, st7789, ili9341: (m) => touchscreen(m, { glass: [50, 69.2, 41], picture: [43.2, 57.6, 38.1] }), gc9a01, 'gc9a01-touch': roundTouch, ssd1680: epaper, ssd1681: epaper, inmp441: microphone, 'pdm-mic': pdmMicrophone, max98357a: amplifier, speaker, lcd1602: lcd, lcd2004: lcd, 'lcd1602-i2c': lcd, 'lcd2004-i2c': lcd, '7seg-1': sevenSegments, '7seg-4': sevenSegments, tm1637: clockDisplay,
  bme280, 'bme280-6pin': bme280, 'bme280-qwiic': bme280Qwiic, 'ssd1306-stemma-qt': oledStemma, 'ssd1306-small-stemma-qt': oledStemmaSmall,
  bmp280: bme280,
  'bme280-stemma-qt': (m) => stemma(m, 'BME280', () => can280(m, 12.7, 8.9)),
  'bmp280-stemma-qt': (m) => stemma(m, 'BMP280', () => can280(m, 12.7, 8.9)),
  'sht40-stemma-qt': (m) => stemma(m, 'SHT40', () => m.chip(12.7, 8.9, 1.5, 1.5, { h: 0.5, legs: 0 }).window({ kind: 'air', x: 12.7, y: 8.9, w: 9, d: 6, up: m.top + 1 })),
  'mpu6050-stemma-qt': (m) => stemma(m, 'MPU-6050', () => m.chip(12.7, 8.9, 4, 4, { legs: 0, text: 'MPU6050' })),
  'ads1115-stemma-qt': (m) => stemma(m, 'ADS1115', () => m.chip(12.9, 8.9, 3, 3, { text: 'ADS1115', legs: 2 })),
  'vl53l0x-stemma-qt': (m) => stemma(m, 'VL53L0X', () => m.chip(12.7, 8.9, 4.4, 2.4, { legs: 0 }).window({ kind: 'eye', x: 12.7, y: 8.9, r: 3, up: m.top + 1 })),
  sht40: (m) => breakout(m, '#1b1d22', 'SHT40', 1.5, () => m.window({ kind: 'air', x: m.w / 2, y: m.d * 0.58, w: 9, d: 6, up: m.top + 1 })),
  mpu6050: (m) => breakout(m, '#143f8a', 'MPU6050', 4, () => m.lamp(3.4, 8, '#5fe08a', always).grains([7, 7.4, 1], [14.4, 7.4, 1], [6.6, 11.6], [14.6, 12])),
  ads1115: (m) => breakout(m, '#143f8a', 'ADS1115', 3, () => m.grains([9.4, 9, 1], [18.6, 9, 1], [9.4, 12.4], [18.6, 12.4])),
  // its laser and its receiver are 3 mm apart and look out in cones of 35 and 25 degrees (data sheet), which the hole in a lid stays clear of
  vl53l0x: (m) => breakout(m, '#5b2c6f', 'VL53L0X', 3, () => m.grains([10.5, 6.4, 1], [14.5, 6.4, 1]).window({ kind: 'eye', x: m.w / 2, y: m.d * 0.58, r: 3, up: m.top + 1 })),
  hcsr04: hcsr04,
  tmp36, 'light-sensor': lightSensor, 'soil-moisture': soilProbe, potentiometer: knob, trimmer, sg90: servo, 'dc-motor': dcMotor, drv8833, button, switch: slideSwitch, led: bulb, 'rgb-led': bulb, phototransistor: bulb,
  'neopixel-ring': ring, 'neopixel-strip': strip, 'neopixel-matrix': matrix, buzzer, relay, 'bare-relay': bareRelay, resistor, fuse, capacitor, 'capacitor-ceramic': (m) => disc(m, picofarads(m.part.value), '#b9783a'), diode: (m) => (m.part.size === '1N4148' ? inGlass(m) : ringed(m, 1.35, 2.6, paint(EPOXY, 0.45), paint('#cfd2d6', 0.5))), zener: inGlass,
  transistor, mosfet: (m) => to220(m, markOf(m), 'N  526K'), regulator: (m) => to220(m, markOf(m), 'CHN 526'), lm317: (m) => to220(m, 'LM317T', 'CHN 526'), 'level-shifter': shifter, supply, battery: cell, tp4056, breadboard, 'breadboard-mini': breadboard, 'breadboard-full': breadboard,
  module: plain, chip: dip, ne555: dip, lm358: dip, '74hc00': dip, '74hc02': dip, '74hc04': dip, '74ahct125': dip, '74hc595': dip, board: plain,
};
