// The wiring in 3D: the parts on a desk, every wire between them, what each one carries, and what is wrong with it. While a
// virtual board runs, displays, lamps and wires show what it does. It can also show the finished device in a case to print, and saves
// that for a printer, as a 3MF or STL file, or opens it in the user's slicer. And it can show how to build it, one part or wire at a time,
// in the order of the build guide. It draws only when something has changed.
import {
  AdditiveBlending, Box3, CanvasTexture, Color, BufferGeometry, CubicBezierCurve3, DirectionalLight, DoubleSide, Float32BufferAttribute, GLTFLoader, InstancedMesh, LatheGeometry, LoadingManager, Matrix4, Mesh, MeshBasicMaterial,
  NearestFilter, NormalBlending, OrbitControls, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, RepeatWrapping, Scene, SphereGeometry, SRGBColorSpace,
  TextureLoader, Vector2, Vector3, WebGLRenderer, mergeGeometries,
} from './vendor/three.js';
import { aboutAll, aboutOf, beforeWires, buildSteps, inWords, keepTicks, seatOf, ticksKey, ticksOf } from './build_guide.js';
import { api, download, fileAt } from './js/api.js';
import { attempt, button, fill, h, iconButton, notify, openDialog, openMenu, segmented, takeDrops } from './js/dom.js';
import { icon } from './js/icons.js';
import { beside } from './js/paths.js';
import { remember, remembered, set, state, watch } from './js/store.js';
import { Case, PIECE } from './case3d.js';
import { cellsIn, extrasOf, fit, given, isBattery, partsInside, partsOutside, wishes } from './enclosure.js';
import { arrange, askToFix, base, cableOf, chipOf, Circuit, describe, ending, footprint, holeName, holesAlong, holesOf, isError, nameOf, numberOf, partOf, pinOf, placeOf, plugs, sizeNamed, turned, typeOf, WIRE_COLORS } from './netlist.js';
import { bareWire, CLIP, crocodileClip, disposeShared, jumperPlug, Model, PLUG, Surface } from './parts3d.js';
import { boxOf, surfaceIn } from './solid.js';

const BREAD = 8.5; // mm: height of a breadboard
const UP = new Vector3(0, 1, 0);
const ACES_FILMIC = 4; // our build of three.js has this tone mapping, and shadow maps that hold plain depth, but not their names
const PLAIN_DEPTH = 0;
const LAMP = 0.2; // how large the soft box is for its distance
const EXPOSURES = 16; // of a still view
const SLOW = 150; // ms for a picture. After two in a row that took longer, a still view is exposed only once, and one that moves gets fewer pixels
const ROUGH = 0.5; // of the pixels along each side
const EXPECTED = [1600, 1000]; // pixels of the picture that a photo is compared with
const LENS = 0.8; // mm: its radius close up, where it blurs the background. From afar it is nearly closed, so that everything can be read
const VIEWS = {
  angle: new Vector3(-0.16, 1.12, 0.72).normalize(),
  top: new Vector3(0, 1, 0.0001).normalize(),
  side: new Vector3(-0.3, 0.22, 1).normalize(),
  macro: new Vector3(0.12, 1, 0.42).normalize(),
};
const CASE_VIEWS = { translucent: new Vector3(-0.42, 0.8, 0.86).normalize(), solid: new Vector3(-0.42, 0.8, 0.86).normalize(), exploded: new Vector3(-0.7, 0.34, 0.92).normalize() };
const CABLE = 26; // mm of cable between a case and what lies beside it
const FALL = 34; // mm that a new part comes down from
const ABOVE_HOLE = new Vector3(0, 1.5, -1.5); // from a hole to its name, so that this doesn't lie on the ring around it
const still = matchMedia('(prefers-reduced-motion: reduce)');
// Controls that take a number: lowest, highest, unit
const RANGES = { potentiometer: [0, 100, ' %'], trimmer: [0, 100, ' %'], phototransistor: [0, 100, ' %'], 'light-sensor': [0, 100, ' %'], tmp36: [-40, 125, ' \u00b0C'], 'soil-moisture': [0, 100, ' %'] };

export function mountWiring3D(element, host) {
  try {
    return new Desk(element, host);
  } catch (error) {
    if (!/webgl/i.test(error.message)) throw error;
    element.replaceChildren(
      h('div.empty', icon('cube', 28), h('strong', 'This browser can\u2019t show 3D'), h('p', 'WebGL is switched off or not supported. The build guide has the same wiring as a list.'), button('Open the build guide', () => host.open('guide'))),
    );
    return { set() {}, show() {}, highlight() {}, dispose: () => element.replaceChildren() };
  }
}

export class Desk {
  plan = null;
  models = new Map(); // what a part looks like -> its Model, kept while the plan changes around it
  placed = new Map(); // part id -> Model
  wires = [];
  tips = {}; // what is at the ends of the wires: plugs, crocodile clips and bare metal
  marks = []; // { at, element }: warning signs in the picture
  felt = []; // problems that only show while the circuit runs
  hovered = null;
  selected = null;
  visible = false;
  touched = false; // has the user moved the camera
  share = 1; // of the pixels along each side that the picture has now
  drawn = 0; // when the last picture was, if the next one follows at once
  late = 2; // how many pictures in a row took too long. It begins as if two had, so that a slow computer shows the first one sooner
  moves = false; // has the camera moved since the last picture
  exposed = -1; // how often the picture on the screen was exposed. The first time doesn't count: as long as something moves, nobody needs to keep it
  motions = []; // what is moving: { step, long, wait, from }
  case = null;
  files = null; // of a case that an agent made: { plan, names, found }
  steps = []; // how to build it, from buildSteps() in build_guide.js. Empty in a case
  step = null; // the one of them that is on show, or null while the build steps are off
  left = null; // the part or wire that it was about when they were switched off
  later = new Set(); // ids of the parts and wires that come after it, and are out of sight
  lines = []; // what is drawn around the part or wire of this step
  bright = 1; // how clearly, from 0 to 1

  constructor(element, host) {
    this.element = element;
    this.host = host;
    this.canvas = h('canvas', { tabIndex: 0, role: 'img', 'aria-label': 'The wiring in 3D. The build guide has the same as a list.' });
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.title = h('strong.clip');
    this.facts = h('span.clip');
    this.views = segmented('Camera', [['angle', 'ISO'], ['top', 'TOP'], ['side', 'SIDE'], ['macro', 'MACRO']], (view) => this.fly(view));
    const views = { angle: 'Angled overview', top: 'Overhead', side: 'Side elevation', macro: 'Inspect the selected part or board' };
    for (const b of this.views.children) b.ariaLabel = b.title = `${b.textContent}: ${views[b.value]}`;
    this.toggle = button('Build steps', () => (this.step ? this.leave() : this.start()), { kind: 'ghost', name: 'list', title: 'Build it one part or wire at a time' });
    this.head = h('header', h('div', this.title, this.facts), h('div.wiring3d-tools', h('div.wiring3d-mode', this.toggle), this.views, iconButton('maximize', 'Show everything', () => this.showAll())));
    this.tip = h('div.tip', { hidden: true });
    this.tags = [h('span.wiring3d-tag', { hidden: true }), h('span.wiring3d-tag', { hidden: true })];
    this.signs = h('div.wiring3d-signs');
    this.trouble = h('details.wiring3d-trouble', { hidden: true });
    this.casings = segmented('Enclosure', [['off', 'Off'], ['translucent', 'Translucent'], ['solid', 'Solid'], ['exploded', 'Exploded']], (casing) => this.encase(casing));
    this.eye = iconButton('key', 'An eye for a key ring', () => this.shapeCase({ ring: !wishes(this.plan).ring }));
    this.more = iconButton('down', 'What to print, and what else you need', () => this.offer(), { ariaHasPopup: 'menu' });
    this.size = h('b');
    this.room = h('span.pill');
    this.print = h('small');
    this.slice = button('', () => this.toSlicer(this.slicer), { name: 'open' });
    const files = [['3mf', 'For a slicer: base, lid and other pieces as objects of their own, as they lie on the printer'], ['stl', 'All of it in one piece, for programs that don\u2019t know .3mf']];
    this.save = h(
      'div.wiring3d-save',
      { hidden: true },
      h('div.wiring3d-size', this.size, this.room, this.print),
      this.eye,
      this.slice,
      h('div.wiring3d-export', files.map(([format, title]) => button(`Export .${format}`, () => this.export(this.printed.length > 1 ? 'both' : 'base', format), { name: format === '3mf' && 'download', title })), this.more),
    );
    this.bar = h('div.wiring3d-case', { hidden: true }, this.save, h('div.wiring3d-casings', h('span.wiring3d-label', 'Enclosure'), this.casings));
    this.casings.select('off');
    this.tally = h('b');
    this.tick = h('input.check', { type: 'checkbox', onchange: () => this.tickOff(this.tick.checked) });
    this.say = h('div.wiring3d-say', { ariaLive: 'polite' });
    this.back = button('Prev', () => this.walk(-1), { title: 'The step before this one: left arrow key' });
    this.next = button('Next', () => this.walk(1), { title: 'The step after this one: right arrow key' });
    this.finish = button('', () => (this.tickOff(true), this.walk(1)), { kind: 'primary' });
    const askers = host.ask && [
      button('Check my build', () => this.checkBuild(), { kind: 'ghost', name: 'scan', title: 'Compares a photo of it with the plan' }),
      button(h('span', 'Ask', ifWide(' about this step')), () => this.askAboutStep(), { kind: 'ghost', name: 'message', title: 'Puts it into the message box. Add your question there, typed or spoken' }),
    ];
    this.guide = h('div.wiring3d-steps', { hidden: true, role: 'group', 'aria-label': 'Build steps' }, h('div', this.tally, h('label', this.tick, 'Done'), askers), this.say, h('div', this.back, this.next, this.finish));
    this.empty = h(
      'div.empty',
      { hidden: true },
      icon('cable', 28),
      h('strong', 'Nothing is wired yet'),
      h('p', 'Tell the agent what you want to build. Its parts and wires appear here as it plans them.'),
      host.ask && button('Plan the wiring', () => host.ask('Plan the wiring for this project: which parts it needs and what is wired to what. Save it with the wiring verb.')),
    );
    element.classList.add('wiring3d');
    element.replaceChildren(this.canvas, this.signs, ...this.tags, this.head, this.trouble, this.bar, this.guide, this.tip, this.empty);
    this.setUpScene();
    this.setUpPointer();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(element);
    const ends = [watch('settings slicers', () => this.useBench()), watch('ticks', () => this.hearTicks())];
    this.unwatch = () => ends.forEach((end) => end());
  }

  // ---- What the shell calls ----------------------------------------------------------------

  set({ session, wiring, problems = [], path, example = false }) {
    const other = session?.id !== this.session;
    this.session = session?.id;
    this.example = example;
    const key = ticksKey({ path, wiring });
    if (other || key !== this.ticks) { // that is another build
      if (this.step) this.leave();
      this.left = null;
    }
    this.ticks = key;
    if (wiring || other || !problems.length) {
      const text = JSON.stringify(wiring);
      if (text !== this.text) {
        this.felt = this.problems = []; // those of the plan before name its parts and wires by number
        this.build(wiring, other);
      }
      this.text = text;
    } // else the file has a mistake: the last good picture stays
    this.title.textContent = wiring?.title ?? this.plan?.title ?? 'Wiring';
    const failed = [...this.placed.values()].flatMap((model) => model.failed ?? []);
    this.facts.replaceChildren(...(example ? [h('span.pill', 'Demo'), ' '] : []), this.plan ? `${count(this.plan.parts.length, 'part')}, ${inHand(this.plan.wires)}` : '', ...failed);
    this.showTrouble(problems, !!wiring);
    this.empty.hidden = !!this.plan || problems.length > 0;
    this.head.hidden = !this.plan;
    this.showBars();
    this.draw();
  }

  show(visible) {
    this.visible = visible;
    clearInterval(this.watch);
    if (!visible) {
      this.letGo();
      return;
    }
    this.watch = setInterval(() => this.live() && this.wake(), 250); // notices when a virtual board starts
    this.resize();
    if (this.step && document.activeElement?.role === 'tab') this.takeKeys(); // somebody who builds comes back with a click on it
  }

  // The step that is about this part or wire
  stepFor(id) {
    return this.steps.find(({ about, wires }) => about === id || wires?.some((wire) => wire.id === id));
  }

  highlight(id) {
    const step = this.step && this.stepFor(id);
    if (step) return this.goTo(step);
    this.selected = this.plan && id ? id : (this.step?.about ?? null);
    if (this.case && id && !this.placed.has(id) && !this.wires.some((wire) => wire.id === id)) return this.encase('off'); // it is only there on the desk
    this.light();
  }

  // step: the part or wire of the step that the guide wants to have on show. check: and then compared with a photo
  reveal({ step, check }) {
    this.start(step);
    if (check) this.checkBuild();
  }

  dispose() {
    this.show(false);
    removeEventListener('keydown', this.keys);
    cancelAnimationFrame(this.queued);
    this.observer.disconnect();
    this.unwatch();
    this.controls.dispose();
    this.files = null; // what still loads comes too late
    this.build(null);
    for (const thing of [this.film.geometry, this.film.material.map, this.film.material, this.ground.geometry, this.ground.material.map, this.ground.material.alphaMap, this.ground.material, this.studio, this.key.shadow]) thing.dispose();
    for (const material of Object.values(this.coats)) material.dispose();
    disposeShared();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.element.classList.remove('wiring3d');
    this.element.replaceChildren();
  }

  // ---- Scene -------------------------------------------------------------------------------

  setUpScene() {
    const { renderer } = this;
    renderer.setClearColor('#000000');
    renderer.toneMapping = ACES_FILMIC;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PLAIN_DEPTH;
    renderer.shadowMap.autoUpdate = false; // only when something moved
    renderer.shadowMap.needsUpdate = true;
    this.scene = new Scene();
    this.reflect();
    this.key = new DirectionalLight('#fff4e6', 2.6);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0003;
    this.key.shadow.normalBias = 0.06;
    this.scene.add(this.key, this.key.target);
    this.ground = makeGround();
    this.film = makeFilm();
    this.scene.add(this.ground, this.film);
    this.camera = new PerspectiveCamera(30, 1, 10, 6000);
    this.camera.position.copy(VIEWS.angle).multiplyScalar(400);
    this.controls = new OrbitControls(this.camera, this.canvas);
    Object.assign(this.controls, { enableDamping: !still.matches, dampingFactor: 0.14, maxPolarAngle: 1.5, minDistance: 50, maxDistance: 3000, screenSpacePanning: false, zoomToCursor: true });
    this.controls.addEventListener('change', () => {
      this.moves = true;
      this.draw();
    });
    this.controls.addEventListener('start', () => {
      this.touched = true;
      this.flight = null;
      this.views.select(null);
    });
    this.coats = { glow: new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }) }; // materials of the wires
    // Two looks come and go with the pointer. One of each stays in the scene, out of sight, or their shaders would have to be compiled again every time.
    for (const look of [this.coats.glow, this.coat('black', 'dim')]) {
      const spare = new Mesh(this.film.geometry, look);
      spare.visible = false;
      this.scene.add(spare);
    }
    this.canvas.addEventListener('webglcontextlost', () => this.unload());
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.reflect();
      renderer.shadowMap.needsUpdate = true;
      this.draw();
    });
    this.view = 'angle';
    this.views.select('angle');
  }

  // Lets three.js forget what the graphics card had, because that has lost its memory. Whatever is still in the scene goes there again with the next picture.
  unload() {
    const things = new Set([this.studio, this.key.shadow.map, this.key.shadow.map?.depthTexture]);
    this.scene.traverse((o) => {
      if (o.isInstancedMesh) things.add(o);
      for (const thing of [o.geometry, o.material].flat()) if (thing) for (const one of [thing, ...Object.values(thing), thing.extra?.relief.value]) if (one?.isTexture || one === thing) things.add(one);
    });
    for (const thing of things) thing?.dispose();
    this.key.shadow.map = null;
  }

  // Takes the picture of the studio that surfaces reflect
  reflect() {
    const maker = new PMREMGenerator(this.renderer);
    const room = makeStudio();
    this.studio = maker.fromScene(room, 0, 0.1, 100);
    this.scene.environment = this.studio.texture;
    room.traverse((o) => (o.geometry?.dispose(), o.material?.map?.dispose(), o.material?.dispose()));
    maker.dispose();
  }

  // state: '', dim, lit or live. A guide lies over everything, as a line that somebody drew on the picture
  coat(color, state = '', isGuide = false) {
    if (isGuide) return (this.coats[`${color}${state} guide`] ??= new MeshBasicMaterial({ color: color === 'black' ? '#9aa0ab' : WIRE_COLORS[color], transparent: true, opacity: { '': 0.7, dim: 0.16 }[state] ?? 1, depthTest: false, depthWrite: false, toneMapped: false }));
    return (this.coats[color + state] ??= {
      '': () => new Surface({ color: WIRE_COLORS[color], roughness: 0.38 }),
      dim: () => new Surface({ color: WIRE_COLORS[color], roughness: 0.38, transparent: true, opacity: 0.16, depthWrite: false }),
      lit: () => new Surface({ color: WIRE_COLORS[color], roughness: 0.38, emissive: color === 'black' ? '#6a6e78' : WIRE_COLORS[color], emissiveIntensity: 0.75 }),
      live: () => new Surface({ color: WIRE_COLORS[color], roughness: 0.38, emissive: WIRE_COLORS[color], emissiveIntensity: 0.42 }),
    }[state]());
  }

  build(plan, other = false) {
    const before = this.models;
    const [now, at] = [this.step, this.steps.indexOf(this.step)];
    const was = other ? null : { parts: new Map([...this.placed].map(([id, { group }]) => [id, { at: group.position.clone(), turn: group.quaternion.clone() }])), wires: new Map(this.wires.map(({ id, ends: [a, b] }) => [id, [a.point, b.point]])) };
    this.motions = [];
    this.clearWires();
    this.models = new Map();
    this.placed = new Map();
    this.hovered = null; // the next move of the pointer finds out again
    this.plan = plan;
    this.circuit = plan && new Circuit(plan);
    const first = !this.case;
    this.case?.dispose();
    this.case = null;
    const inside = plan && this.casing !== 'off' ? partsInside(plan) : [];
    const files = inside.length && plan.enclosure?.base ? this.filesOf(plan) : {}; // until they are here, everything stays on the desk
    const open = +(this.casing === 'exploded');
    if (inside.length && files) {
      this.fill((shapes) => (files.base ? given(shapes, plan.enclosure, files) : fit(shapes, { ...wishes(plan), bench: state.settings.bench })), open, before);
      this.case.clear(this.casing === 'translucent');
      this.scene.add(this.case.group);
    } else if (plan) {
      const desk = arrange(plan);
      for (const [id, place] of desk) this.placed.set(id, this.put(this.modelFor(place.part, place.on ? 'plugged' : '', before), place));
      const spots = plugs(plan, desk);
      this.layWires(describe(plan, spots), spots);
      this.layNames();
    }
    this.steps = plan && !this.case ? buildSteps(plan, this.wires) : [];
    if (now) this.step = this.steps.find(({ id }) => id === now.id) ?? this.steps.find(({ about }) => about === now.about) ?? this.steps[Math.min(at, this.steps.length - 1)] ?? null; // the agent can change the plan while somebody builds
    this.showCase();
    for (const model of before.values()) if (![...this.models.values()].includes(model)) this.remove(model);
    if (this.case) this.solder();
    if (!this.placed.has(this.selected) && !this.wires.some((w) => w.id === this.selected)) this.selected = this.step?.about ?? null;
    this.cover();
    this.light();
    if (plan) {
      this.renderer.compile(this.scene, this.camera); // in the background: frame() waits for it
      const { group } = this.case ?? {};
      if (!group || !first) {
        this.settle();
        if (other || !this.touched) this.fly(this.view, !other && before.size > 0);
        this.unfold(was);
        return;
      }
      // the parts fly into the open case, and it closes when the last wire is in
      const closed = this.sight();
      this.openTo(1);
      this.settle();
      this.fly(this.view, !other);
      const opened = this.sight();
      this.move((t) => group.scale.setScalar(Math.max(0.001, t)), 460);
      const late = this.unfold(was, 0.5);
      if (open) return;
      this.move((t) => {
        if (!t) return;
        this.openTo(1 - t);
        if (this.touched) return;
        this.camera.position.lerpVectors(opened.position, closed.position, t);
        this.controls.target.lerpVectors(opened.target, closed.target, t);
      }, 720, late);
    } else this.touched = false;
  }

  // Makes the case, and puts everything into it or beside it. shell: what enclosure.js makes around the shapes of the parts
  fill(shell, open = 0, before = new Map()) {
    const { plan } = this;
    const models = partsInside(plan).map((part) => this.modelFor(part, 'boxed', before));
    const made = shell(models.map((model) => model.shape));
    const { cells, whole } = cellsIn(plan, made);
    const batteries = cells.map(([part, place]) => [this.modelFor(part, 'boxed', before), place]);
    this.circuit = new Circuit(whole);
    this.case = new Case(models, made, batteries);
    this.case.spread(open);
    for (const model of models) {
      const place = this.case.places.get(model.part.id);
      const board = models.find((one) => one.joins && one !== model && (made.screws ? place.on === one.part.id : isOver(place, this.case.places.get(one.part.id), one)));
      if (board) {
        const under = this.case.places.get(board.part.id);
        Object.assign(place, { on: board.part.id, behind: place.up < under.up, lift: under.lift }); // it moves with its board
      }
      this.placed.set(model.part.id, this.put(model, place));
    }
    this.layBeside(partsOutside(plan).map((part) => this.modelFor(part, 'beside', before)));
    for (const [model] of batteries) this.layCell(model);
  }

  // A battery fits into its bay either way round. It lies so that its wires are short
  layCell(model) {
    const place = this.case.places.get(model.part.id);
    const put = (turn) => this.put(model, Object.assign(place, { turn: turn % 360 }));
    const long = () => {
      const mine = this.case.wires(this.circuit.plan, this.placed).filter((ends) => ends.some(({ part }) => part === model.part.id));
      return mine.reduce((sum, [a, b]) => sum + Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), 0);
    };
    this.placed.set(model.part.id, put(place.turn));
    const one = long();
    put(place.turn + 180);
    if (long() > one - 1) put(place.turn + 180);
  }

  // state: plugged into a breadboard, boxed in a case, beside it, or '' on the desk
  modelFor(part, state, before) {
    const key = JSON.stringify({ ...part, on: 0, state, at: 0, turn: 0, note: 0, model: part.model && [this.session, part.model] }); // the same name is another file in another chat
    const kept = before.get(key);
    const model = kept && !kept.failed ? kept : new Model(part, state === 'plugged', state === 'boxed');
    if (model !== kept) {
      model.at = new Map(model.pins.map((p) => [p.pin, p]));
      model.narrow = 0.44 * Math.min(...model.pins.slice(1).map((p, i) => Math.hypot(p.x - model.pins[i].x, p.y - model.pins[i].y, p.up - model.pins[i].up)), 2); // half as thick as a wire can be, so that those side by side don't touch
      if (!state) model.group.add((model.name = nameOnDesk([nameOf(part), model.type.kind !== 'board' && chipOf(part)], model.w)));
      if (!state && model.type.numbers) model.card();
      if (part.model && (part.model_mm || state !== 'boxed')) model.ready = this.loadOwn(model);
    }
    this.models.set(key, model);
    return model;
  }

  // Puts a model where it belongs. place: on the desk from arrange(), in the case, or beside it
  put(model, place) {
    const { part, type } = model;
    model.place = place;
    const driver = type.driver && this.circuit.net(`${part.id}:+`).find((n) => this.circuit.parts.get(partOf(n)).part.type === type.driver);
    model.source = driver ? partOf(driver) : part.id; // the part whose state it shows: a loudspeaker does what its amplifier says
    const up = model.boxed ? this.case.heightOf(place) - model.shape.under : place.on ? BREAD : 0;
    model.over = !!place.over;
    model.turn = (-place.turn * Math.PI) / 180;
    model.group.rotation.set(place.behind ? Math.PI : 0, model.turn, 0, 'YXZ');
    model.group.scale.setScalar(1);
    model.group.visible = true;
    model.group.position.set(0, 0, 0).sub(new Vector3(model.w / 2, place.behind ? Math.max(...model.bulk.map((box) => box[5])) + model.shape.under : 0, model.d / 2).applyEuler(model.group.rotation));
    model.group.position.add(new Vector3(place.x, up, place.y));
    this.scene.add(model.group);
    model.group.updateMatrixWorld(true);
    model.rest = model.group.matrixWorld.clone(); // where it lies in the end, while it may still be on its way there
    model.body = model.room();
    model.space = model.body.clone(); // and its name, once that has a place
    // each pin as a line in the room, for the pointer to find
    model.sticks = (model.type.columns ? [] : model.pins).map(({ pin, x, y, up, way, bare, pad }) => {
      const long = model.plugged || model.boxed || model.pads || pad || (model.type.sockets && !bare) ? 0 : 6;
      const tip = new Vector3(x + way[0] * long, up + (way[0] || way[1] ? 0 : long), y + way[1] * long);
      return { id: `${part.id}:${pin}`, from: model.group.localToWorld(new Vector3(x, up, y)), to: model.group.localToWorld(tip) };
    });
    return model;
  }

  // Puts the name of each part on the desk where it can be read: in front of it, else beside or behind it. If there is no such place, it is left out: whoever points at the part sees it.
  layNames() {
    const models = [...this.placed.values()].filter((model) => model.name);
    if (!this.wide || !models.length) return; // where the camera goes depends on the size of the picture
    const boxes = standingOn([...this.placed.values()], this.wires.flatMap((wire) => wire.ends));
    const all = hullOf(boxes);
    for (const { space, body } of models) space.copy(body);
    for (let round = 0; round < 2; round++) {
      const eye = this.sight('angle').position; // it moves a bit to have the names in the picture, so they are placed once more
      const behind = (x, y, z) => [eye.x + ((x - eye.x) * eye.y) / (eye.y - y), eye.z + ((z - eye.z) * eye.y) / (eye.y - y)]; // where one sees the desk past a point
      const around = ([u0, v0], [u1, v1]) => [Math.min(u0, u1) - 1, Math.min(v0, v1) - 1, Math.max(u0, u1) + 1, Math.max(v0, v1) + 1];
      // what hides the desk: a thing from its foot up to where one sees the desk past its top, and each piece of a wire
      const shades = boxes.map(([left, far, right, near, top]) => [around([left, far], [right, near]), around(behind(left, top, far), behind(right, top, near))]);
      for (const { points } of this.wires) {
        const seen = points.map(({ x, y, z }) => behind(x, y, z));
        for (let i = 1; i < seen.length; i++) shades.push(Array(2).fill(around(seen[i - 1], seen[i])));
      }
      for (const { name, part, turn, rest, space, body } of models) {
        const { width: w, height: d } = name.geometry.parameters;
        const [left, far, right, near] = hullOf(boxes.filter((box) => box[5] === part.id));
        const [x, z] = [(left + right) / 2, (far + near) / 2];
        let best = { price: Infinity };
        for (const away of [2, 8, 15, 25]) {
          const [front, back, west, east] = [near + d / 2 + away, far - d / 2 - away, left - w / 2 - away, right + w / 2 + away];
          const places = [[x, front, 1], [left + w / 2, front, 1], [right - w / 2, front, 1], [west, near - d / 2], [east, near - d / 2], [west, z], [east, z], [west, far + d / 2], [east, far + d / 2], [x, back, -1], [left + w / 2, back, -1], [right - w / 2, back, -1]];
          places.forEach(([x, z, way], i) => {
            const row = z - 10 * Math.floor(z / 10) - 5; // how far it is from a row of dots. Those would look like accents on its letters
            const at = z + (Math.abs(row) < 2.3 ? (way ?? (Math.sign(row) || 1)) * 2.3 - row : 0);
            const box = [x - w / 2, at - d / 2, x + w / 2, at + d / 2];
            const beyond = box.reduce((sum, edge, k) => sum + Math.max(0, k < 2 ? all[k] - edge : edge - all[k]), 0); // everything would get smaller to have it in the picture
            const hidden = hiddenShare(box, shades);
            const price = 0.03 * i + 0.02 * away + 0.015 * beyond + 10 * hidden;
            if (price < best.price) best = { price, hidden, box, x, z: at };
          });
        }
        space.copy(body);
        name.visible = best.hidden < 0.12;
        if (!name.visible) continue;
        shades.push([best.box, best.box]);
        name.position.set(best.x, 0.05, best.z).applyMatrix4(rest.clone().invert());
        name.rotation.y = -turn;
        const [x0, z0, x1, z1] = best.box;
        space.expandByPoint(HERE.set(x0, 0, z0)).expandByPoint(HERE.set(x1, 0, z1));
      }
    }
  }

  // What stays outside of the case lies side by side in front of the openings for its cables, with those of its pins towards them that have a wire
  layBeside(models) {
    const exits = models.map((model) => this.case.exit(model.part.id));
    const lying = models.map((model, i) => {
      const wired = model.pins.filter(({ pin }) => this.circuit.net(`${model.part.id}:${pin}`).length > 1);
      const some = wired.length ? wired : model.pins;
      const pins = ['x', 'y'].map((k, n) => some.reduce((sum, p) => sum + p[k], 0) / some.length - [model.w, model.d][n] / 2);
      const away = (turn) => turned(pins, turn)[0] * exits[i].out.x + turned(pins, turn)[1] * exits[i].out.z;
      const turn = [0, 90, 180, 270].reduce((a, b) => (away(b) < away(a) - 0.1 ? b : a));
      const [x, y] = turned(footprint(model.part), turn).map(Math.abs);
      return { model, turn, x, y };
    });
    const row = lying.reduce((sum, { x, y }, i) => sum + (exits[i].out.x ? y : x) + 14, -14);
    let next = -row / 2;
    lying.forEach(({ model, turn, x, y }, i) => {
      const { at, out } = exits[i];
      const [wide, deep] = out.x ? [y, x] : [x, y]; // along the wall, and away from it
      const middle = exits.reduce((sum, e) => sum + (out.x ? e.at.z : e.at.x), 0) / exits.length + next + wide / 2;
      const far = CABLE + deep / 2;
      this.placed.set(model.part.id, this.put(model, { part: model.part, x: out.x ? at.x + out.x * far : middle, y: out.x ? middle : at.z + out.z * far, turn }));
      next += wide + 14;
    });
  }

  remove(model) {
    model.name?.geometry.dispose();
    model.name?.material.map.dispose();
    model.name?.material.dispose();
    model.dispose();
  }

  // The room that everything takes up
  space() {
    const box = new Box3();
    for (const model of this.placed.values()) box.union(model.space);
    return this.case ? box.expandByObject(this.case.group) : box;
  }

  // Light and floor for the size of what is there now
  settle() {
    const box = this.space();
    const middle = box.getCenter(new Vector3());
    const r = box.getSize(new Vector3()).length() / 2;
    this.key.position.copy(middle).add(new Vector3(-0.95, 1.3, -0.35).multiplyScalar(r * 1.5));
    this.key.target.position.copy(middle);
    Object.assign(this.key.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: r * 4.6 }); // as far as the shadow of something high can fall
    this.key.shadow.camera.updateProjectionMatrix();
    this.key.shadow.radius = (LAMP * (4.6 * r - 1)) / (2 * r); // how wide the edge of a shadow gets for each step in depth, both from 0 to 1
    this.renderer.shadowMap.needsUpdate = true;
    const size = r * 4.4;
    this.ground.scale.setScalar(size);
    this.ground.position.copy(middle).setY(-0.02);
    this.ground.material.map.repeat.setScalar(size / 10);
    this.ground.material.map.offset.set((middle.x - size / 2) / 10, -(middle.z + size / 2) / 10);
  }

  // ---- What moves --------------------------------------------------------------------------

  // Calls step(t) with t from 0 to 1 while `long` ms pass, after a wait. Nobody misses it: while the view can't be seen, it waits. even: it doesn't slow down towards its end
  move(step, long, wait = 0, even = false) {
    step(still.matches ? 1 : 0);
    if (!still.matches) this.motions.push({ step, long, wait, even, from: null });
  }

  moveOn(now) {
    let left = 0;
    for (const motion of this.motions) {
      motion.from ??= now + motion.wait;
      const t = Math.min(1, Math.max(0, (now - motion.from) / motion.long));
      if (t) motion.step(motion.even ? t : 1 - (1 - t) ** 3);
      if (t < 1) this.motions[left++] = motion;
    }
    this.motions.length = left;
    this.renderer.shadowMap.needsUpdate = true;
    this.stale = true;
  }

  // Shows how the picture came about. Parts that were there glide to their new place, new ones come down one after the other, and then the new wires grow
  // from end to end. was: where everything has been, or null if this is another plan. Says how long that takes.
  unfold(was, pace = 1) {
    let [n, late] = [0, 0];
    for (const [id, model] of this.placed) {
      if (this.later.has(id)) continue;
      const { group } = model;
      const [to, turn, old] = [group.position.clone(), group.quaternion.clone(), was?.parts.get(id)];
      if (old) {
        if (old.at.distanceTo(to) < 0.01 && old.turn.angleTo(turn) < 0.01) continue;
        this.move((t) => (group.position.lerpVectors(old.at, to, t), group.quaternion.slerpQuaternions(old.turn, turn, t)), 460);
        late = Math.max(late, 380);
        continue;
      }
      const wait = Math.min(110, 1100 / this.placed.size) * n++;
      this.land(model, wait);
      late = Math.max(late, wait + 440);
    }
    n = 0;
    const apart = this.wires.length && Math.min(70, 1800 / this.wires.length) * pace;
    const old = (wire) => was?.wires.get(wire.id);
    const fresh = this.wires.filter((wire) => !this.later.has(wire.id) && (!old(wire) || wire.ends.some((end, i) => end.point.distanceTo(old(wire)[i]) > 0.01)));
    for (const wire of fresh) this.grow(wire, late + apart * n++);
    this.wake();
    return late + apart * n + 380; // ms until everything is there
  }

  // A part comes down to its place, and grows as it comes
  land({ group, w, d }, wait) {
    const [to, middle] = [group.position.clone(), new Vector3(w / 2, 0, d / 2).applyQuaternion(group.quaternion)];
    this.move((t) => {
      const size = Math.max(0.001, Math.min(1, 2.4 * t));
      group.visible = t > 0;
      group.scale.setScalar(size);
      group.position.copy(to).addScaledVector(middle, 1 - size).setY(to.y + FALL * (1 - t));
    }, 520, wait);
  }

  // A wire grows from end to end
  grow(wire, wait) {
    const { geometry } = wire.mesh;
    this.move((t) => {
      wire.mesh.visible = t > 0;
      geometry.setDrawRange(0, 6 * SIDES * Math.ceil(geometry.userData.rings * t));
      this.setTip(wire, 0, t > 0);
      this.setTip(wire, 1, t > 0.97);
    }, 380, wait);
  }

  // ---- Build steps -------------------------------------------------------------------------

  // about: the part or wire to begin with. Without one it goes on where somebody has left it, or with the first step that isn't done yet
  start(about = this.selected ?? this.left) {
    if (this.casing !== 'off') this.encase('off'); // that is for later
    const done = ticksOf(this.ticks);
    const step = this.stepFor(about) ?? this.steps.find(({ id }) => !done.includes(id)) ?? this.steps.at(-1);
    if (!step) return;
    this.trouble.open = false; // or it would cover half of the picture
    this.goTo(step);
  }

  leave() {
    Object.assign(this, { left: this.step.about, step: null, selected: null, hovered: null });
    this.cover();
    this.showBars();
    this.light();
    this.showAll();
    this.host.select(null);
  }

  walk(by) {
    const step = this.steps[this.steps.indexOf(this.step) + by];
    if (step) this.goTo(step);
  }

  // What was done before this step stays as it is, what comes later is out of sight, and what the step is about comes to its place
  goTo(step) {
    const [before, isThere] = [this.step, this.step && !this.later.has(step.about)];
    Object.assign(this, { step, selected: step.about, hovered: null });
    if (step === before) return this.light(); // it is there, or on its way
    this.cover();
    this.showBars();
    this.tellStep();
    this.say.scrollTop = 0;
    this.light();
    if (this.wide) this.glideTo(this.sightOfStep());
    if (!isThere) step.part ? this.land(this.placed.get(step.about), 240) : step.wires.forEach((wire) => this.grow(wire, 240));
    this.beat(isThere ? 240 : 700);
    this.host.select(step.about);
  }

  // Puts everything where it belongs, and hides what comes after the current step. Nothing is built again for that, or the wires would find other ways
  cover() {
    const at = this.step ? this.steps.indexOf(this.step) + 1 : this.steps.length;
    const [before, after] = [this.steps.slice(0, at), this.steps.slice(at)].map((some) => new Set(some.flatMap(({ about, wires }) => wires?.map(({ id }) => id) ?? about)));
    this.later = after.difference(before);
    this.motions = [];
    this.bright = 1;
    for (const [id, { group, rest }] of this.placed) {
      rest.decompose(group.position, group.quaternion, group.scale);
      group.visible = !this.later.has(id);
    }
    for (const wire of this.wires) {
      wire.mesh.visible = !this.later.has(wire.id);
      wire.mesh.geometry.setDrawRange(0, Infinity);
      for (const k of [0, 1]) this.setTip(wire, k, wire.mesh.visible);
    }
    const plugged = this.wires.filter(({ id }) => !this.later.has(id)).flatMap(({ ends }) => ends.map(({ spot }) => spot)).filter((spot) => spot.qwiic);
    for (const model of this.case ? [] : this.placed.values()) if (model.qwiic.length) model.join({ rows: new Set(plugged.filter(({ part }) => part === model.part.id).map(({ row }) => row)) }); // the plugs of Qwiic cables come with these
    for (const { id, element } of this.marks) element.hidden = this.later.has(id);
    this.renderer.shadowMap.needsUpdate = true;
  }

  // The line around the current step comes up three times and then stays, so that the picture can rest
  beat(wait) {
    this.move((t) => {
      this.bright = 0.5 - 0.5 * Math.cos(5 * Math.PI * t);
      for (const { material } of this.lines) material.opacity = this.bright;
    }, 2600, wait, true);
  }

  tellStep() {
    const [at, last] = [this.steps.indexOf(this.step), this.steps.length - 1];
    fill(this.tally, ifWide('Step '), `${at + 1} / ${last + 1}`);
    const [sentence, ...more] = this.aboutStep(this.step);
    fill(this.say, sentence, (this.step.wires ?? [{ id: this.step.about }]).flatMap(({ id }) => this.wrongWith(id)), more); // if it is long it scrolls, and what is wrong has to be in sight
    this.back.disabled = !at;
    this.next.disabled = at === last;
    this.finish.textContent = at === last ? 'Mark done' : 'Mark done & Next';
    if ([this.back, this.next].some((b) => b.disabled && b === document.activeElement)) this.takeKeys(); // it was just pressed
    this.showTick();
  }

  takeKeys() {
    this.canvas.focus({ preventScroll: true });
  }

  // A step was ticked, here or in the guide. So what is open now counts more than where somebody has left
  hearTicks() {
    this.left = null;
    this.showTick();
  }

  showTick() {
    this.tick.checked = !!this.step && ticksOf(this.ticks).includes(this.step.id);
  }

  tickOff(isDone) {
    const ids = new Set(ticksOf(this.ticks));
    ids[isDone ? 'add' : 'delete'](this.step.id);
    keepTicks(this.ticks, [...ids]);
  }

  // Each place that the current step is about, as in endsOf(), with its name: the holes that a part goes into, or the two ends of a wire
  get places() {
    const { part, wire } = this.step;
    if (wire) return this.endsOf(wire).map((end) => ({ ...end, name: cableOf(wire) ? 'socket' : (end.hole ?? end.pin) }));
    const bread = this.placed.get(partOf(part.on));
    return [...holesOf(part).values()].filter((hole) => bread.at.has(hole)).map((hole) => {
      const { x, y, up } = bread.at.get(hole);
      const at = new Vector3(x, up, y).applyMatrix4(bread.rest);
      return { stand: new Matrix4().setPosition(at), at: at.clone().add(ABOVE_HOLE), name: holeName(hole) };
    });
  }

  // The bar for the case and the one for the build steps lie in the same place
  showBars() {
    this.toggle.hidden = !this.plan?.wires.length && !this.plan?.parts.some(({ on }) => on);
    this.toggle.ariaPressed = String(!!this.step);
    this.bar.hidden = !this.plan || !!this.step || !partsInside(this.plan).length;
    this.guide.hidden = !this.step;
  }

  // ---- The case ----------------------------------------------------------------------------

  // Changes the wishes in the plan. An agent does it the same way, so both have the same case. A demo has no file, so there it's only for now.
  shapeCase(change) {
    if (this.example) this.build({ ...this.plan, enclosure: { ...this.plan.enclosure, ...change } });
    else attempt(() => this.host.run('wiring', { enclosure: change }));
  }

  // What is in the .stl files of a case that an agent made: { base, lid }, or null until they are here. Then the picture is built again. With a new plan there can be other
  // files under the same names, so they are read again, while the picture still shows the old ones.
  filesOf(plan) {
    const { base, lid, pieces = {} } = plan.enclosure;
    const files = Object.entries(pieces).map(([name, { file }]) => [name, file]);
    const names = JSON.stringify([this.session, base, lid, files]);
    if (this.files?.plan !== plan) {
      const mine = (this.files = { plan, names, found: this.files?.names === names ? this.files.found : null });
      const read = async (path) => surfaceIn((await download(fileAt(this.session, path))).buffer);
      Promise.all([read(base), lid && read(lid), ...files.map(([, file]) => read(file))]).then(
        ([base, lid, ...more]) => {
          if (this.files !== mine) return; // another plan has come
          mine.found = { base, lid, more: Object.fromEntries(files.map(([name], i) => [name, more[i]])) };
          this.build(this.plan);
          this.showTrouble(...this.wrong);
        },
        (error) => {
          if (this.files !== mine) return;
          this.encase('off');
          this.facts.append(` \u00b7 This case can\u2019t be shown: ${error.message}`);
        },
      );
    }
    return this.files.found;
  }

  get casing() {
    return this.host.casing ?? state.casing;
  }

  encase(casing) {
    if (casing === this.casing) return;
    const before = this.case;
    set({ casing });
    this.casings.select(casing);
    if (casing === 'off') this.files = null; // next time they can be others
    if (!before || casing === 'off') {
      if (!before !== (casing === 'off')) this.touched = false; // the desk and the case have nothing in common
      this.build(this.plan);
      this.showTrouble(...this.wrong);
      return;
    }
    // the same case: it only opens, closes or gets another look
    before.clear(casing === 'translucent');
    const [from, to] = [before.open, +(casing === 'exploded')];
    if (from !== to) {
      this.openTo(to);
      this.settle();
      if (!this.touched) this.fly(this.view);
      this.motions = [];
      this.move((t) => this.openTo(from + (to - from) * t), 720);
    }
    this.draw();
  }

  // Opens or closes the case, with everything in it
  openTo(open) {
    this.case.spread(open);
    for (const model of this.placed.values()) this.put(model, model.place);
    for (const wire of this.wires) wire.ends = wire.ends.map(({ spot }) => this.plugAt(spot));
    if (Number.isInteger(open) && this.wires.some(({ ways }) => !ways[open])) this.waysInCase(this.wires.map(({ ends }) => ends)).forEach((way, i) => (this.wires[i].ways[open] = way));
    for (const wire of this.wires) {
      this.lead(wire, wire.ways[open] ?? new Between(wire.ways[0], wire.ways[1], open));
      wire.mesh.visible = true;
      for (const k of [0, 1]) this.setTip(wire, k);
    }
    this.light();
  }

  // The wires of the finished device
  solder() {
    const { plan } = this.circuit; // with the batteries that have a place in the case
    const on = new Map([...this.placed].flatMap(([id, { place }]) => (place.on && this.case ? [[id, place.on]] : [])));
    for (const model of this.placed.values()) if (model.joins) this.join(model, plan, on);
    const mine = this.case.wires(plan, this.placed, on);
    for (const model of this.placed.values()) {
      if (model.joins) continue;
      const rows = mine.flat().filter(({ part }) => part === model.part.id && model.boxed).map(({ pin }) => model.at.get(pin)).filter((pin) => pin.cable).map(({ row }) => row);
      model.join({ rows: new Set(rows) });
    }
    const told = describe({ ...plan, wires: [...plan.wires, ...mine.map(([a, b]) => ({ from: `${a.part}:${a.pin}`, to: `${b.part}:${b.pin}` }))] }).slice(plan.wires.length); // on the same nets as before
    this.layWires(told, mine);
  }

  // The parts on a board with holes are soldered to it, and what comes from elsewhere ends in the row of holes that is nearest to there, side by side as in its cable
  join(model, plan, on) {
    const { id } = model.part;
    const [legs, stems, ends] = [[], [], new Map()];
    const closed = (one) => new Vector3(0, -one.place.lift * this.case.open, 0); // an open case must not change where they are soldered on
    const here = (other, x, up, y) => model.group.worldToLocal(other.group.localToWorld(new Vector3(x, up, y)).add(closed(other)).sub(closed(model)));
    for (const other of this.placed.values()) {
      if (on.get(other.part.id) !== id) continue;
      const isHeader = other.shape.thick > 0;
      for (const { x, y, up } of other.pins) {
        const at = here(other, x, up, y);
        const long = here(other, x, isHeader ? other.floor : Math.max(up, other.top), y).y - model.top; // none if it stands right on the board
        if (!other.place.behind && long > 0.3) stems.push([at.x, at.z, long, isHeader]);
        legs.push(other.place.behind ? [at.x, at.z, model.top, 1] : [at.x, at.z, model.floor, -1]);
      }
    }
    for (const { from, to } of plan.wires) {
      for (const [mine, other] of [[from, to], [to, from]]) {
        const far = this.placed.get(partOf(other));
        if (partOf(mine) !== id || !far || on.get(partOf(other)) === id) continue;
        const pin = far.at.get(pinOf(other)) ?? far.pins.find((p) => base(p.pin) === base(pinOf(other)));
        if (pin) ends.set(pinOf(mine), here(far, pin.x, pin.up, pin.y));
      }
    }
    const middle = [...ends.values()].reduce((sum, at) => sum.add(at), new Vector3()).divideScalar(ends.size || 1);
    const [xs, ys] = [holesAlong(model.w), holesAlong(model.d)];
    const isSide = Math.abs(middle.x - model.w / 2) - model.w / 2 > Math.abs(middle.z - model.d / 2) - model.d / 2; // is its cable beside it, or in front of or behind it
    const [row, edge] = isSide ? [ys, middle.x < 0 ? xs[0] : xs.at(-1)] : [xs, middle.z < 0 ? ys[0] : ys.at(-1)];
    const order = [...ends].sort(([, a], [, b]) => (isSide ? a.z - b.z : a.x - b.x));
    const first = Math.max(0, Math.round((row.length - order.length) / 2));
    const pins = order.map(([pin], i) => {
      const along = row[Math.min(row.length - 1, first + i)];
      return { pin, x: isSide ? edge : along, y: isSide ? along : edge, up: model.floor, way: [0, 0], low: true };
    });
    model.join({ pins, drops: legs, stems });
    model.at = new Map(pins.map((p) => [p.pin, p]));
    model.narrow = 2;
  }

  // The settings or the slicers have changed. The case is made again only if another nozzle or filament gives it another shape.
  useBench() {
    const { nozzle_mm: nozzle, filament } = state.settings.bench;
    const made = `${nozzle} ${filament}`;
    const isOther = made !== this.made;
    this.made = made;
    if (isOther && this.case) this.build(this.plan);
    else this.showCase();
  }

  get slicer() {
    return state.slicers.find(({ id }) => id === remembered('slicer')) ?? state.slicers[0];
  }

  // Its size, whether the user's printer has room for it, and what can be done with it
  showCase() {
    this.save.hidden = !this.case;
    if (!this.case) return;
    const { fit, size } = this.case;
    const { nozzle_mm: nozzle, filament } = state.settings.bench;
    this.eye.hidden = !fit.screws || !this.host.run; // a case that an agent made is as it is
    this.eye.ariaPressed = String(wishes(this.plan).ring);
    this.size.textContent = `${times(size.map(Math.round))} mm`;
    const [mood, word, advice] = this.bedRoom();
    this.room.hidden = !word;
    this.room.dataset.state = mood;
    this.room.textContent = word;
    const printer = [filament, nozzle && `a ${nozzle} mm nozzle`].filter(Boolean).join(' and ');
    const isMade = fit.screws && printer && !advice;
    this.print.textContent = advice ?? (isMade ? `Walls ${short(fit.wall)} mm, lid gap ${short(fit.loose)} mm` : '');
    this.print.title = isMade ? `For ${printer}, as you have it under My Bench in the settings` : '';
    this.print.dataset.state = advice ? mood : '';
    this.slice.hidden = !this.slicer;
    this.slice.disabled = !this.session;
    this.slice.title = this.session ? 'Keeps the .3mf file in the folder of this chat, and opens it there' : 'Start a chat first. The file goes into its folder';
    if (this.slicer) this.slice.lastChild.textContent = `Open in ${this.slicer.name}`;
  }

  // Is there room for the case on the bed of the user's printer? -> [mood, in short, what to do about it], or [] if nobody knows how large the bed is
  bedRoom() {
    const { bed_mm: bed } = state.settings.bench;
    if (!bed) return [];
    if (this.case.onBed('both', bed).fits) return ['ok', 'Fits your bed'];
    const alone = this.printed.map((which) => this.case.onBed(which, bed));
    if (alone.every(({ fits }) => fits)) return ['warn', `Needs ${alone.length > 2 ? 'more than one plate' : 'two plates'}`, `${alone.length > 2 ? 'Its pieces' : 'Base and lid'} don\u2019t fit on ${times(bed.slice(0, 2))} mm together. Print one after the other`];
    const [w, d, h] = alone.find(({ fits }) => !fits).size.map(Math.ceil);
    return ['bad', 'Larger than your bed', `${times([w, d, h])} mm on ${times(bed)}. Cut it in two in your slicer, or take smaller parts`];
  }

  // The names of what gets printed: base, lid and the other pieces
  get printed() {
    return this.case.onBed().bodies.map(({ name }) => name);
  }

  offer() {
    const { lid, pieces = [], places, missing } = this.case.fit;
    const { screws, grams, filament, ...those } = extrasOf(this.plan, this.case.fit, state.settings.bench);
    const [hung, sockets, covers, holed, outside, homeless] = [those.hung, those.sockets, those.covers, those.holed, those.outside, missing].map((ids = []) => ids.map((id) => this.circuit.parts.get(id).part)); // a case that an agent made says none of it
    const names = (parts) => parts.map(nameOf).join(', ');
    const batteries = [...new Set(homeless.map((part) => (isBattery(part) && part.name) || 'your battery'))].join(' and '); // a charger stands for its own
    const shut = screws && !this.plan.enclosure?.sd ? [...places.keys()].map((id) => this.circuit.parts.get(id)).filter((it) => it?.type.sd).map(({ part }) => part) : []; // boards whose SD card the case covers
    const inside = [...places.keys()].map((id) => this.circuit.parts.get(id)).filter((it) => it && this.placed.has(it.part.id));
    const held = ({ part }) => this.case.places.get(part.id).on; // is it soldered to a board with holes?
    const loose = inside.filter((it) => it.type.solder === 'headers' && !held(it)).map(({ part }) => part); // what comes with pin headers that one can leave off
    const [w, d] = this.case.onBed('both', state.settings.bench.bed_mm).size.map(Math.ceil);
    const alone = (which, label, detail) => ['3mf', 'stl'].map((format) => ({ label: `${label} as .${format}`, detail, icon: icon('download', 14), pick: () => this.export(which, format) }));
    openMenu(this.more, [
      { heading: `${screws ? 'Prints without supports, about' : 'About'} ${grams} g of ${filament}, ${times([w, d])} mm on the bed` },
      ...(lid ? [...alone('base', 'Only the base', 'Its floor lies on the bed'), ...alone('lid', 'Only the lid', 'Its face lies on the bed')] : pieces.some(({ inside }) => !inside) ? alone('base', 'Only the base', 'Its floor lies on the bed') : []),
      ...pieces.filter(({ inside }) => !inside).flatMap(({ name, over }) => alone(name, `Only the ${name}`, over ? 'Its top lies on the bed' : 'It lies on the bed as it does in the case')),
      ...(this.session ? state.slicers : []).filter(({ id }) => id !== this.slicer.id).map((slicer) => ({ label: `Open in ${slicer.name}`, detail: 'Then the button does that, too', icon: icon('open', 14), pick: () => this.toSlicer(slicer) })),
      !state.slicers.length && this.host.run && { heading: 'Install OrcaSlicer, Bambu Studio, PrusaSlicer, Cura or SuperSlicer, and a button here opens the case in it' },
      screws && { heading: `You also need 4 ${screws.heads === 'cap' ? 'cap head' : 'countersunk'} screws ${screws.thread} \u00d7 ${screws.long}${screws.insert ? ` and 4 inserts ${screws.thread} \u00d7 ${screws.insert}, ${screws.wide} mm wide outside` : ''}` },
      screws && this.wires.length > 0 && { heading: `Inside is room for ${this.wires.every(cableOf) ? 'these cables' : 'soldered wires'}, not for a breadboard or the plugs of jumper wires${loose.length ? `. Leave the pin headers of ${loose.length > 3 ? 'all its parts' : names(loose)} off` : ''}${sockets.length ? `. Into the socket on the back of ${names(sockets)} goes solid wire of 0.5 to 0.6 mm, bent right at the opening` : ''}` },
      holed.length && { heading: `${holed.map((part) => `${nameOf(part)} becomes a board with holes of ${times(part.mm.slice(0, 2))} mm`).join(', ')}. Solder its parts to it where they are on the breadboard` },
      hung.length && { heading: `In the lid: ${hung.length > 4 ? count(hung.length, 'part') : names(hung)}. Fix each there with a drop of hot glue at its edge, or it falls out when you turn the lid over` },
      covers.length && { heading: `The battery lies below ${names(covers)}. Cut the wire ends there short and put tape over them, so that nothing sharp touches it` },
      shut.length && { heading: `The SD card of ${names(shut)} is inside. To change it you have to open the case, or ask your agent for a way to it from outside` },
      homeless.length && { heading: `There is no place in this case for ${batteries}. Tell your agent how large it is, so that it can keep one free` },
      outside.length && { heading: `${outside.length > 1 ? 'Cables' : 'Cable'} of ${names(outside)}: lay ${outside.length > 1 ? 'each' : 'it'} into its notch before you close the lid. A cable tie around it, inside, keeps it from being pulled out` },
    ].filter(Boolean), { align: 'end' });
  }

  // which: both, base or lid. format: 3mf or stl -> { name, blob }
  fileOf(which, format) {
    const title = this.plan.title ?? 'Build';
    const name = `${slug(title) || 'build'}-${which === 'both' ? 'case' : slug(which)}.${format}`;
    return { name, blob: new Blob([this.case.file(title, which, format, state.settings.bench.bed_mm)], { type: `model/${format}` }) };
  }

  export(which, format) {
    const { name, blob } = this.fileOf(which, format);
    save(name, blob);
  }

  // The whole case, or one half at a time if the bed of the user's printer has no room for both
  toSlicer(slicer) {
    remember('slicer', slicer.id);
    this.showCase();
    const { bed_mm: bed } = state.settings.bench;
    const open = (which) => attempt(() => this.openIn(slicer, which));
    if (!bed || this.printed.length < 2 || this.case.onBed('both', bed).fits) return open('both');
    openMenu(this.slice, this.printed.map((which) => ({ label: `Open the ${which}`, detail: `In ${slicer.name}, on a plate of its own`, icon: icon('open', 14), pick: () => open(which) })));
  }

  async openIn({ id, name }, which) {
    this.slice.disabled = true;
    this.slice.lastChild.textContent = `Opening ${name}\u2026`;
    try {
      const file = this.fileOf(which, '3mf');
      const { path } = await api.openInSlicer(this.session, id, file.name, file.blob);
      notify(`${name} opens ${path.split(/[\\/]/).at(-1)}. It is in the folder of this chat.`);
    } finally {
      this.showCase();
    }
  }

  // ---- Wires -------------------------------------------------------------------------------

  // told: what each wire is, from describe(). spots: its two ends
  layWires(told, spots) {
    const ends = spots.map((pair) => pair.map((spot) => this.plugAt(spot)));
    const curves = this.case ? this.waysInCase(ends) : waysOnDesk(told, ends, [...this.placed.values()]);
    const stands = { plug: [], clip: [], bare: [] };
    this.wires = told.map((wire, i) => {
      const thick = Math.min(!this.case ? 0.68 : ends[i].every(({ spot }) => this.placed.get(spot.part).boxed) ? 0.45 : 0.58, ...ends[i].map(({ spot }) => this.placed.get(spot.part).narrow));
      const mesh = new Mesh(new BufferGeometry(), this.coat(wire.color));
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      const tips = ends[i].map((end) => (end.tip ? { kind: end.tip, index: stands[end.tip].push([end.stand, WIRE_COLORS[wire.color]]) - 1 } : null));
      return this.lead({ ...wire, pin: wire.gpio && pinOf(wire.gpio), ways: this.case && { [this.case.open]: curves[i] }, ends: ends[i], thick, mesh, tips, get note() { return [wire.note, this.isGuide && GUIDE].filter(Boolean).join(' '); } }, curves[i]);
    });
    const many = (some) => ([shape, surface, isColored]) => {
      const mesh = new InstancedMesh(shape, surface, some.length);
      some.forEach(([stand, color], i) => {
        mesh.setMatrixAt(i, stand);
        if (isColored) mesh.setColorAt(i, new Color(color));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false; // they move with their wires
      this.scene.add(mesh);
      return mesh;
    };
    this.tips = { plug: jumperPlug().map(many(stands.plug)), clip: crocodileClip().map(many(stands.clip)), bare: bareWire().map(many(stands.bare)) };
  }

  // Lays a wire along its way. While that moves, only the corners of its skin do.
  lead(wire, curve) {
    const { mesh } = wire;
    Object.assign(wire, { curve, points: curve.getPoints(28) });
    if (curve instanceof Between) return tube(curve, mesh.geometry.userData.r, mesh.geometry).setDrawRange(0, Infinity);
    wire.isGuide = !!curve.isGuide;
    mesh.geometry.dispose();
    mesh.geometry = tube(curve, wire.isGuide ? 0.22 : wire.thick, null, wire.isGuide);
    mesh.renderOrder = wire.isGuide ? 3 : 0;
    return wire;
  }

  // Shows or hides what is at one end of a wire, at the place where that end is now
  setTip(wire, k, shown = true) {
    if (!wire.tips[k]) return;
    const { kind, index } = wire.tips[k];
    for (const mesh of this.tips[kind]) {
      mesh.setMatrixAt(index, shown ? wire.ends[k].stand : NOWHERE);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // Where a wire is plugged in or soldered on, where it leaves that and which way, and how the plug stands there
  plugAt(spot) {
    const model = this.placed.get(spot.part);
    const { x, y, up, way, pad, low, below, cable, row } = model.at.get(spot.pin);
    if (model.boxed) {
      if (cable && (way[0] || way[1])) { // its plug is in a socket that looks to the side
        const out = new Vector3(way[0], 0, way[1]).applyAxisAngle(UP, model.turn);
        const point = model.group.localToWorld(new Vector3(x + 1.4 * way[0], up, y + 1.4 * way[1]));
        return { spot, point, way: out, leaves: point.clone().addScaledVector(out, 2), tip: null, stand: standing(point, out, FRONT), socket: `${spot.part} ${row}` };
      }
      const board = this.placed.get(model.place.on);
      if (board) { // soldered through a board with holes: a wire goes on at the other side of that, where the leg comes out
        const { behind } = model.place;
        const point = model.group.localToWorld(new Vector3(x, up, y)).setY(board.group.position.y + (behind ? board.top + 0.4 : board.floor - 0.4));
        const out = UP.clone().multiplyScalar(behind ? 1 : -1);
        return { spot, point, way: out, leaves: point.clone().add(out), tip: 'bare', stand: standing(point, out, FRONT) };
      }
      const down = low || model.over || model.covered; // what hangs in the lid has its wires below, and so have a board behind its own display and what is on the back of one
      const point = model.group.localToWorld(new Vector3(x, below ? up + 1 : down && model.board ? model.floor - 0.4 : up, y)); // below: into a socket that opens downwards
      const out = UP.clone().multiplyScalar(down ? -1 : 1);
      const socket = !below && down && model.board && model.bulk.find(([x0, y0, from, x1, y1, to]) => Math.min(x - x0, x1 - x, y - y0, y1 - y) > 1.5 && from < model.floor - 0.4 && to > model.floor - 0.4); // for a cable: the wire comes out of it
      return { spot, point, way: out, leaves: point.clone().addScaledVector(out, socket ? model.floor - 0.4 - socket[2] : below ? 2 : 1), tip: 'bare', stand: standing(point, out, FRONT) };
    }
    const flat = way[0] || way[1];
    const world = (u, v) => new Vector3(u, 0, v).applyAxisAngle(UP, model.turn);
    const out = flat ? world(...way) : UP.clone();
    const point = model.group.localToWorld(new Vector3(x, up, y));
    if (spot.ring) return { spot, point, way: out, leaves: point.clone().addScaledVector(out, CLIP - 0.8), tip: 'clip', stand: standing(point, out, UP) };
    if (model.pads || pad || spot.screw || spot.cable) return { spot, point, way: out, leaves: point.clone().addScaledVector(out, flat ? -0.9 : 1), tip: flat ? null : 'bare', stand: standing(point, out, FRONT) }; // no plug fits there
    // the window of a plug looks away from its neighbours and from the middle of the part
    const next = !flat && !model.type.columns && model.pins.find((p) => p.pin !== spot.pin && Math.hypot(p.x - x, p.y - y) < 2.7);
    const [u, v] = next ? [y - next.y, next.x - x] : [0, 0];
    const inwards = u * (x - model.w / 2) + v * (y - model.d / 2) < 0;
    const face = flat ? UP : next ? world(inwards ? -u : u, inwards ? -v : v).normalize() : FRONT;
    return { spot, point, way: out, leaves: point.clone().addScaledVector(out, PLUG - 0.8), tip: 'plug', stand: standing(point, out, face) };
  }

  // The ways of all wires if there is a case, as it is now: open or closed
  waysInCase(ends) {
    const isInside = ({ spot }) => this.placed.get(spot.part).boxed;
    const plugs = ends.map(([a, b]) => (isInside(a) === isInside(b) ? null : isInside(a) ? b : a)); // the ends outside of those that go through the wall
    const cable = (plug) => plugs.filter((other) => other?.spot.part === plug.spot.part).map(({ point }) => point);
    const wires = ends.map(([a, b], i) => (plugs[i] ? this.wayOut(a, b, plugs[i], cable(plugs[i]), swayOf(i)) : isInside(a) ? { a, b, plain: this.wayInside(a, b, swayOf(i)) } : null));
    const look = (step) => new AirInCase([...this.placed.values()].filter(({ boxed }) => boxed), wires.filter(Boolean), this.case, step).ways();
    const dashed = (ways) => ways.filter(({ isGuide }) => isGuide).length;
    let inside = look(this.case.open ? 1 : 0.5);
    if (this.case.open && dashed(inside)) inside = [inside, look(0.5)].sort((a, b) => dashed(a) - dashed(b))[0]; // some gaps are narrower than the larger steps, such as the one between a battery and the board above it
    return this.bundled(ends, wires.map((wire, i) => {
      if (!wire) return arch(...ends[i], 14 + 0.2 * ends[i][0].leaves.distanceTo(ends[i][1].leaves), 0); // both parts lie beside the case
      const way = inside.shift();
      return wire.beyond ? wire.beyond(way) : way;
    }));
  }

  // The wires of one cable, from a socket to a board with holes or to another socket, go side by side
  bundled(ends, ways) {
    const cables = Map.groupBy(ends.keys(), (i) => {
      const [from, to] = ends[i][0].socket ? ends[i] : ends[i].toReversed();
      if (from.socket && to.socket) return [from.socket, to.socket].sort().join();
      return from.socket && this.placed.get(to.spot.part).joins ? `${from.socket} ${to.spot.part}` : null;
    });
    cables.delete(null);
    for (const all of cables.values()) {
      const at = (i) => ends[i][0].leaves;
      const middle = all.reduce((sum, i) => sum.add(at(i)), new Vector3()).divideScalar(all.length);
      const lead = all.reduce((a, b) => (at(a).distanceTo(middle) <= at(b).distanceTo(middle) ? a : b));
      if (ways[lead].isGuide) continue;
      const points = ways[lead].getPoints(80);
      if (ends[lead].every(({ socket }) => socket)) {
        const isBack = all.map((i) => ends[i][0].socket !== ends[lead][0].socket);
        const sides = [0, 1].map((k) => all.map((i, n) => ends[i][isBack[n] ? 1 - k : k]));
        const [from, to] = sides.map((side, k) => middleOf(side).sub(ends[lead][k].leaves));
        sideBySide(new Way(points.map((point, k) => point.clone().add(from.clone().lerp(to, k / 80)))), sides, isBack).forEach((way, n) => (ways[all[n]] = way));
        continue;
      }
      for (const i of all) {
        if (i === lead) continue;
        const [from, to] = [0, 1].map((k) => ends[i][k].leaves.clone().sub(ends[lead][k].leaves));
        ways[i] = new Way(points.map((point, k) => point.clone().add(from.clone().lerp(to, k / 80))));
      }
    }
    return ways;
  }

  // In a case a wire keeps clear of its floor and its lid. sway: from 0 to 1, a little different for each wire, so that neighbours don't touch
  wayInside(a, b, sway) {
    const gap = a.leaves.distanceTo(b.leaves);
    const side = new Vector3().subVectors(b.leaves, a.leaves).setY(0).normalize().cross(UP).multiplyScalar((sway - 0.5) * Math.min(7, gap * 0.3));
    const bend = (end) => this.rising(end, gap, sway).add(side);
    return new CubicBezierCurve3(a.leaves, bend(a), bend(b), b.leaves);
  }

  // Where a wire that has to go this far bends after it has left its pin
  rising({ leaves, way, spot }, gap, sway) {
    const place = this.case.places.get(spot.part);
    return leaves.clone().addScaledVector(way, Math.min(2 + 2 * sway + 0.42 * gap, this.case.slack(place, leaves.y - this.case.heightOf(place), way.y < 0)));
  }

  // From a pin in the case through the opening for a cable to a part beside it, for AirInCase: only what lies in the case has to look for its way. beyond(way): that with the rest. plug: the end that is there. cable:
  // where all wires to that part end
  wayOut(a, b, plug, cable, sway) {
    const pin = plug === a ? b : a;
    const { at, out, r } = this.case.exit(plug.spot.part);
    // The wires of a cable stay beside each other as they are plugged in there, only so close together that they fit through the opening. One that ends further away lies above the others
    const middle = cable.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(cable.length);
    const along = new Vector3().crossVectors(UP, out);
    const beside = (point) => [along, out].map((way) => point.clone().sub(middle).dot(way));
    const tight = Math.min(0.6, (r - 0.7) / Math.max(...cable.map((point) => Math.hypot(...beside(point)))));
    const [across, further] = beside(plug.point);
    at.addScaledVector(along, tight * across).addScaledVector(UP, tight * further);
    const [from, to] = [-1, this.case.fit.wall + 1].map((far) => at.clone().addScaledVector(out, far));
    const inside = pin.leaves.distanceTo(from);
    const bend = Math.min(CABLE, 0.45 * plug.leaves.distanceTo(to));
    const rest = new CubicBezierCurve3(to, to.clone().addScaledVector(out, bend), plug.leaves.clone().addScaledVector(plug.way, bend), plug.leaves);
    return {
      a: pin,
      b: { leaves: from, way: out.clone().negate() },
      plain: new CubicBezierCurve3(pin.leaves, this.rising(pin, inside, sway), from.clone().addScaledVector(out, -Math.min(12, 0.45 * inside)), from),
      beyond(way) {
        const points = [way, rest].flatMap((curve) => curve.getPoints(Math.ceil(curve.getLength())));
        return new Way(plug === b ? points : points.reverse(), way.isGuide);
      },
    };
  }

  clearWires() {
    for (const { mesh } of this.wires) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    for (const mesh of Object.values(this.tips).flat()) {
      mesh.removeFromParent();
      mesh.dispose(); // their shapes and surfaces are shared
    }
    this.wires = [];
    this.tips = {};
    this.clearGlow();
  }

  clearGlow() {
    for (const mesh of this.glow ?? []) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.glow = [];
  }

  addGlow(geometry, look, order = 3) {
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, ...look }));
    mesh.renderOrder = order;
    this.scene.add(mesh);
    this.glow.push(mesh);
    return mesh;
  }

  // Light around a wire: soft for the one in focus, a plain coloured band for one with a mistake
  shine(wire, color, layers, blending) {
    for (const [radius, opacity] of layers) this.addGlow(tube(wire.curve, radius), { color, opacity, blending });
  }

  // Draws a line around what the current step is about, and a ring around every hole and pin that it goes into. Each has black edges, so that it can be seen on a white breadboard and on a black
  // desk. The holes lie below the part or the plug, so their rings show through everything.
  outline(places) {
    const { part, wires = [] } = this.step;
    const body = part && this.placed.get(part.id).body;
    const frame = part && [{ stand: new Matrix4().setPosition(body.getCenter(new Vector3()).setY(BREAD + 0.1)), size: body.getSize(new Vector3()).divideScalar(2).addScalar(0.5) }];
    this.lines = [['#000000', 0.62, 1.66, 1], ['#e6e7ee', 0.78, 1.34, 0.62]].flatMap(([color, from, to, wide], i) => {
      if (places.length && !wires.some(cableOf)) this.addGlow(rings(places, from, to), { color, depthTest: false }, 4 + i);
      const around = part ? [rings(frame, from, to)] : wires.map((wire) => tube(wire.curve, wire.thick + wide));
      if (!part) for (const { index } of around) index.array.reverse(); // inside out: what shows is its far side, and the wire lies in front of that
      return around.map((shape) => this.addGlow(shape, { color, opacity: this.bright }, 1 + i));
    });
  }

  // Lights up what the pointer is on, else what is selected, and dims the rest. While the build steps are on, nothing is dimmed, and the current one has its outline.
  light() {
    const { step } = this;
    const isNow = (w) => !!step?.wires?.includes(w);
    const focus = this.hovered ?? (step && step.about === this.selected ? null : this.selected);
    const wire = this.wires.find((w) => w.id === focus);
    const part = !wire && this.placed.get(focus);
    const pin = !wire && !part && focus?.includes(':') ? focus : null;
    const net = pin && new Set(this.circuit.net(pin));
    this.clearGlow();
    for (const w of this.wires) {
      const mine = wire ? w === wire : part ? [w.from, w.to].some((end) => partOf(end) === focus) : net ? net.has(`${partOf(w.from)}:${base(pinOf(w.from))}`) : null;
      w.state = mine ? 'lit' : mine === null || step ? '' : 'dim';
      w.mesh.material = this.coat(w.color, w.state || (w.high ? 'live' : ''), w.isGuide);
      w.mesh.castShadow = w.state !== 'dim' && !w.isGuide;
      if (w.level && !isNow(w) && !this.later.has(w.id)) this.shine(w, w.level === 'error' ? '#ff6b7a' : '#f5c97a', [[1.9, w.state === 'dim' ? 0.16 : 0.42]], NormalBlending);
    }
    if (wire) this.shine(wire, wire.color === 'black' ? '#9aa0ab' : WIRE_COLORS[wire.color], [[1.6, 0.3], [3, 0.12]], AdditiveBlending);
    const places = step ? this.places : [];
    if (step) this.outline(places);
    const isOther = wire && !isNow(wire);
    const named = isOther ? this.endsOf(wire).map(({ pin, at }) => ({ at, name: pin })) : [...new Set([places[0], places.at(-1)])].filter(Boolean).sort((a, b) => a.at.x - b.at.x);
    this.tags.forEach((tag, i) => {
      tag.hidden = !named[i];
      if (!named[i]) return;
      tag.textContent = named[i].name;
      tag.at = named[i].at;
      tag.dataset.side = isOther || i ? '' : 'left';
    });
    if (!this.hovered) this.explain(wire || part ? focus : null, wire ? wire.curve.getPoint(0.5) : part && this.above(part));
    this.draw();
  }

  // Both ends of a wire: { stand, at, pin, hole }. stand: how a thing stands there, at: where its name goes, above the plug
  endsOf(wire) {
    return wire.ends.map(({ spot, stand, leaves, way }, i) => ({ stand, at: leaves.clone().addScaledVector(way, 2), ...ending(this.partsById, i ? wire.to : wire.from, spot) }));
  }

  get partsById() {
    return new Map(this.circuit.plan.parts.map((part) => [part.id, part]));
  }

  // ---- Drawing -----------------------------------------------------------------------------

  draw() {
    this.stale = true;
    this.wake();
  }

  wake() {
    if (this.visible && !this.queued) this.queued = requestAnimationFrame((now) => this.frame(now));
  }

  frame(now) {
    this.queued = 0;
    if (!this.visible || !this.wide) return;
    if (!this.renderer.info.programs.every(isReady)) return this.wake(); // to draw now would hold up the whole page until the shaders are compiled
    if (this.flight) this.glide(now);
    if (this.motions.length) this.moveOn(now);
    this.controls.update(); // calls draw() while the camera still moves
    const live = this.live();
    if (live || this.wasLive) {
      this.stale = this.showLive(live) || this.stale;
      this.watchCircuit(live?.circuit);
    }
    this.tellMoment(live);
    this.wasLive = !!live;
    if (live || this.flight || this.motions.length) this.wake();
    // Each picture waits for the one before, so the time between two tells how long one takes, or at most would take with all its pixels.
    if (this.drawn) this.late = (now - this.drawn) / this.share ** 2 > SLOW ? this.late + 1 : 0;
    this.drawn = 0;
    const slow = this.late > 1;
    if (this.stale) this.exposed = -1;
    this.stale = false;
    if (slow ? this.exposed >= 0 && this.share === 1 : this.exposed === EXPOSURES) return;
    const share = slow && (this.moves || this.motions.length) ? ROUGH : 1;
    this.moves = false;
    if (share !== this.share) this.sharpen(share);
    this.expose();
    this.drawn = now;
    this.wake();
    if (this.exposed > 0) return; // nothing has moved
    for (const { at, element } of this.marks) this.pin(element, at);
    for (const tag of this.tags) if (!tag.hidden) this.pin(tag, tag.at);
    if (this.tip.at && !this.tip.hidden) this.placeTip(...this.onScreen(this.tip.at));
  }

  // One picture of everything, as soon as all of it is there, for somebody who doesn't look at the 3D view itself -> a canvas with it. aim() says how large it gets and where the camera stands
  async photo(exposures = EXPOSURES, aim = () => (this.resize(), this.fly(this.view, false))) {
    await Promise.all([...this.placed.values()].map(({ ready }) => ready));
    while (!this.renderer.info.programs.every(isReady)) await new Promise((done) => setTimeout(done, 50));
    aim(); // from here on nothing waits, so no frame of the page comes in between
    for (const { step } of this.motions.splice(0)) step(1); // nobody sees how the parts come down and the wires grow
    this.renderer.shadowMap.needsUpdate = true;
    this.controls.update();
    this.exposed = -1;
    for (let i = 0; i < exposures; i++) this.expose();
    const gl = this.renderer.getContext(); // the browser empties the picture once it is on the screen, so its pixels are read at once, from the bottom to the top
    const [wide, high] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const [dots, picture] = [new Uint8Array(4 * wide * high), new ImageData(wide, high)];
    gl.readPixels(0, 0, wide, high, gl.RGBA, gl.UNSIGNED_BYTE, dots);
    for (let y = 0; y < high; y++) picture.data.set(dots.subarray(4 * wide * (high - 1 - y), 4 * wide * (high - y)), 4 * wide * y);
    for (let i = 3; i < picture.data.length; i += 4) picture.data[i] = 255;
    if (picture.data.every((value, i) => i % 4 === 3 || value === picture.data[i % 4])) throw new Error('its picture was empty');
    const paper = h('canvas', { width: wide, height: high });
    paper.getContext('2d').putImageData(picture, 0, 0);
    return paper;
  }

  // What it should look like after the current step, from straight above as a photo of it should be, with the names of the holes -> a canvas. The view on the screen stays as it is
  async expected() {
    const { share } = this;
    const done = this.steps.slice(0, this.steps.indexOf(this.step) + 1);
    const used = new Set(done.flatMap(({ part, wires }) => (part ? [part.id, partOf(part.on)] : wires.flatMap(({ from, to }) => [partOf(from), partOf(to)]))));
    const room = [...used].reduce((box, id) => box.union(this.placed.get(id).body), new Box3()).expandByVector(new Vector3(8, 0, 8)); // as near as possible, so what isn't connected yet can be cut off
    let before;
    try {
      const paper = await this.photo(1, () => { // a single exposure is sharp everywhere, and a slow computer has it soon
        before = this.flight?.to ?? [this.camera.position.clone(), this.controls.target.clone()];
        this.resize(...EXPECTED);
        this.sharpen(1 / Math.min(2, devicePixelRatio)); // so many pixels on every screen
        this.glideTo(this.fitting(this.side('top'), room, { left: -1, right: 1, bottom: -1, top: 1 }), false);
      });
      const ink = Object.assign(paper.getContext('2d'), { font: '700 22px monospace', textBaseline: 'middle' });
      for (const tag of this.tags) {
        if (tag.hidden) continue;
        const [x, y] = this.onScreen(tag.at);
        const wide = ink.measureText(tag.textContent).width + 16;
        const left = x - (tag.dataset.side ? wide - 14 : 14);
        ink.fillStyle = '#000';
        ink.fillRect(left, y - 46, wide, 30);
        ink.fillStyle = '#fff';
        ink.fillText(tag.textContent, left + 8, y - 30);
      }
      return paper;
    } finally {
      this.resize();
      this.sharpen(share);
      if (before) this.glideTo({ position: before[0], target: before[1] }, false);
    }
  }

  // Draws the picture. While nothing changes, it is exposed again and again, each time through another place of the lens and with other samples of the shadows, and all that is
  // laid on top of each other. So edges and shadows get as smooth as in a photo, and what is nearer or farther away than the middle a bit softer, but no moving picture waits for it.
  expose() {
    const { camera, renderer, film, wide, high } = this;
    const n = Math.max(0, this.exposed++);
    const far = camera.position.distanceTo(this.controls.target);
    const px = high / (2 * Math.tan((camera.fov * Math.PI) / 360) * far); // how many pixels a mm has where it is sharp
    const lens = LENS * Math.max(0.12, 1 - far / 260);
    const r = Math.sqrt(n / EXPOSURES); // a spiral that covers a round lens evenly
    const angle = n * 2.3999632;
    const u = lens * r * Math.cos(angle);
    const v = lens * r * Math.sin(angle);
    HERE.copy(camera.position);
    camera.position.addScaledVector(AHEAD.setFromMatrixColumn(camera.matrixWorld, 0), u).addScaledVector(AHEAD.setFromMatrixColumn(camera.matrixWorld, 1), v);
    camera.setViewOffset(wide, high, 0.5 * r * Math.sin(5 * angle) - u * px, 0.5 * r * Math.cos(7 * angle) + v * px, wide, high);
    Surface.dice.value = (n * 0.618034) % 1;
    film.visible = n > 0;
    film.material.opacity = n / (n + 1);
    renderer.render(this.scene, camera);
    if (this.exposed > 0) renderer.copyFramebufferToTexture(film.material.map);
    camera.position.copy(HERE);
    camera.clearViewOffset();
    camera.updateMatrixWorld();
  }

  // What the virtual board does right now. Nothing has power while somebody still builds
  live() {
    return this.step ? null : this.host.live();
  }

  // True if anything looks different now
  showLive(live) {
    let changed = false;
    for (const model of this.placed.values()) changed = model.update(live?.parts.get(model.source), live?.pins ?? null) || changed;
    changed = this.case?.update((id) => live?.parts.get(id)) || changed;
    for (const wire of this.wires) {
      const pin = wire.pin && live?.pins.get(wire.pin);
      const high = !!pin && (pin.duty ?? pin.level) > 0.5;
      if (high === !!wire.high) continue;
      wire.high = high;
      if (!wire.state) wire.mesh.material = this.coat(wire.color, high ? 'live' : '', wire.isGuide);
      changed = true;
    }
    return changed;
  }

  // What is wrong with the circuit shows only while it runs, such as too much current through an LED
  watchCircuit(circuit) {
    const felt = (circuit?.warnings ?? [])
      .map(({ code, part, message }) => ({ field: `parts.${this.plan.parts.findIndex(({ id }) => id === part)}`, message, level: code === 'SHORT_CIRCUIT' ? 'error' : 'warning' }))
      .filter((problem) => placeOf(this.plan, problem));
    if (JSON.stringify(felt) !== JSON.stringify(this.felt)) {
      this.felt = felt;
      this.showTrouble(...this.wrong);
      if (this.hovered) this.explain(this.hovered);
    }
  }

  resize(w = this.element.clientWidth, height = this.element.clientHeight) {
    if (!w || !height) return;
    const first = !this.wide;
    if (w !== this.wide || height !== this.high || devicePixelRatio !== this.ratio) {
      [this.wide, this.high, this.ratio] = [w, height, devicePixelRatio];
      this.sharpen(this.share);
      this.camera.aspect = w / height;
      this.camera.updateProjectionMatrix();
      if (this.plan && (first || !this.touched)) {
        this.layNames();
        this.fly(this.view, false);
      }
    }
    this.draw();
  }

  // Makes the picture as large as its pane, with that share of the pixels along each side. three.js gets whole pixels and no ratio: with one it rounds the canvas down, but what it draws
  // in there to the nearest. At a display scale of 150 % that was often one pixel more, and each exposure stretched those before it
  sharpen(share) {
    const { renderer, film, wide, high } = this;
    const scale = share * Math.min(2, devicePixelRatio);
    this.share = share;
    renderer.setSize(Math.round(wide * scale), Math.round(high * scale), false);
    film.material.map.dispose();
    film.material.map = filmFor(this.canvas);
  }

  // [x, y] of a place in the picture, in pixels
  onScreen(at) {
    const { x, y } = HERE.copy(at).project(this.camera);
    return [((x + 1) / 2) * this.wide, ((1 - y) / 2) * this.high];
  }

  pin(element, at) {
    const [x, y] = this.onScreen(at);
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  // Moves the camera so that everything fits, seen from this side. While the build steps are on, it goes to the current one.
  fly(view, smooth = true) {
    this.view = view;
    this.views.select(view);
    this.touched = false;
    if (this.plan && this.wide) this.glideTo(this.step ? this.sightOfStep() : this.sight(), smooth);
  }

  showAll() {
    this.fly(this.view === 'macro' ? 'angle' : this.view);
    if (this.step && this.wide) this.glideTo(this.sight());
  }

  glideTo({ position, target }, smooth = true) {
    this.flight = smooth && !still.matches ? { start: null, from: [this.camera.position.clone(), this.controls.target.clone()], to: [position, target] } : null; // one that waits, because nobody saw this tab, is out of date
    if (!this.flight) {
      this.camera.position.copy(position);
      this.controls.target.copy(target);
    }
    this.draw();
  }

  glide(now) {
    const { from, to } = this.flight;
    this.flight.start ??= now; // what was built just before this can have taken a while
    const t = Math.min(1, (now - this.flight.start) / 480);
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    this.camera.position.lerpVectors(from[0], to[0], eased);
    this.controls.target.lerpVectors(from[1], to[1], eased);
    if (t === 1) this.flight = null;
  }

  // Where the camera has to be to see everything, from the side that was chosen
  sight(view = this.view) {
    const focus = view === 'macro' && (this.placed.get(this.selected) ?? [...this.placed.values()].find((m) => m.type.kind === 'board') ?? this.placed.values().next().value);
    return this.fitting(this.side(view), focus?.body);
  }

  // The same for the current step, with some holes around it to count by. Somebody who has turned the view goes on looking from that side
  sightOfStep() {
    const { part, wires } = this.step;
    const room = part ? this.placed.get(part.id).body.clone() : new Box3().setFromPoints(wires.flatMap(({ points }) => points));
    const around = this.view === 'macro' ? 4 : 16;
    return this.fitting(this.touched ? this.camera.position.clone().sub(this.controls.target).normalize() : this.side(), room.expandByVector(new Vector3(around, 0, around)));
  }

  // Which way the camera lies from what it looks at
  side(view = this.view) {
    const direction = (this.case && view === 'angle' ? CASE_VIEWS[this.casing] : VIEWS[view]).clone();
    return this.high > this.wide * 1.2 ? direction.setY(direction.y * 1.9).normalize() : direction; // a tall pane shows more from above
  }

  // The part of the picture that nothing lies on, from -1 to 1
  get free() {
    const { offsetHeight: low } = this.step ? this.guide : this.bar;
    return { left: -1 + 36 / this.wide, right: 1 - 36 / this.wide, bottom: -1 + (low ? 2 * low + 48 : 84) / this.high, top: 1 - 124 / this.high };
  }

  fitting(direction, focus, free = this.free) {
    const points = [];
    const boxes = focus ? [focus] : [...this.placed.values()].map((model) => model.space);
    if (!focus && this.case) boxes.push(new Box3().setFromObject(this.case.group));
    for (const { min, max } of boxes) {
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) points.push(new Vector3(x, y, z));
    }
    if (!focus) for (const wire of this.wires) points.push(wire.points[7], wire.points[14], wire.points[21]);
    const camera = this.camera.clone();
    const target = new Box3().setFromPoints(points).getCenter(new Vector3());
    let far = 500;
    for (let i = 0; i < 6; i++) {
      camera.position.copy(target).addScaledVector(direction, far);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      const seen = points.map((p) => p.clone().project(camera));
      const [xs, ys] = [seen.map((p) => p.x), seen.map((p) => p.y)];
      const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const grow = Math.max((right - left) / (free.right - free.left), (top - bottom) / (free.top - free.bottom));
      const tan = Math.tan((camera.fov * Math.PI) / 360);
      const side = (left + right) / 2 - ((free.left + free.right) / 2) * grow;
      const high = (bottom + top) / 2 - ((free.bottom + free.top) / 2) * grow;
      target.addScaledVector(new Vector3().setFromMatrixColumn(camera.matrix, 0), side * far * tan * camera.aspect);
      target.addScaledVector(new Vector3().setFromMatrixColumn(camera.matrix, 1), high * far * tan);
      far = Math.min(2900, Math.max(60, far * grow));
    }
    return { position: target.clone().addScaledVector(direction, far), target };
  }

  // ---- Pointer -----------------------------------------------------------------------------

  setUpPointer() {
    const { canvas } = this;
    this.ray = new Raycaster();
    let down = null;
    const at = (event) => this.placeIn(event);
    // First the controls of a running virtual board, then the camera, which gets every press that isn't on one of them.
    canvas.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button || !this.take(...at(event))) return;
      event.stopImmediatePropagation();
      canvas.setPointerCapture(event.pointerId);
    }, { capture: true });
    canvas.addEventListener('pointermove', (event) => {
      if (this.held) return this.drag(...at(event));
      if (!event.buttons && event.pointerType !== 'touch') this.point(...at(event));
    });
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(end, () => this.letGo());
    canvas.addEventListener('pointerleave', () => this.point(null));
    canvas.addEventListener('pointerdown', (event) => {
      down = event.isPrimary ? at(event) : null;
      this.point(null);
    });
    canvas.addEventListener('pointerup', (event) => {
      const [x, y] = at(event);
      const from = down;
      down = null;
      if (!from || Math.hypot(x - from[0], y - from[1]) > 6) return;
      const found = this.pick(x, y, event.pointerType === 'touch' ? 18 : 8);
      const id = found && !found.id.includes(':') ? found.id : found?.wire ? found.id : null;
      this.choose(id === this.selected ? null : id);
    });
    canvas.addEventListener('keydown', (event) => event.key === 'Escape' && this.choose(null));
    // The arrow keys belong to what has the focus, such as a tab or the message box, if that isn't in here
    this.keys = (event) => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      const isFree = event.target === document.body || this.element.contains(event.target);
      if (!by || !this.step || !this.visible || !isFree || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      this.walk(by);
    };
    addEventListener('keydown', this.keys);
  }

  // The place just above the middle of a part
  above(model) {
    return model.group.localToWorld(new Vector3(model.w / 2, 0, model.d / 2)).setY(model.space.max.y + 2);
  }

  // Where in the picture this event is
  placeIn(event) {
    const box = this.canvas.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  // What the virtual board says about a part that can be used with the pointer, else undefined
  control(id) {
    const type = this.placed.get(id)?.part.type;
    return this.host.set && (type === 'button' || type === 'switch' || type in RANGES) ? this.live()?.parts.get(id) : undefined;
  }

  take(x, y) {
    const id = this.plan && this.pick(x, y, 8)?.id;
    const now = id && this.control(id);
    if (!now) return false;
    const { type } = this.placed.get(id).part;
    this.held = { id, type, x, y, value: now.value };
    if (type === 'button') this.host.set(id, true);
    else if (type === 'switch') this.host.set(id, !now.pressed);
    return true;
  }

  // Right or up is more
  drag(x, y) {
    const { id, type, value } = this.held;
    if (!(type in RANGES)) return;
    const [low, high] = RANGES[type];
    const next = value + ((x - this.held.x + this.held.y - y) * (high - low)) / 220;
    this.host.set(id, Math.round(Math.max(low, Math.min(high, next)) * 10) / 10);
    this.explain(id);
    this.placeTip(x, y);
  }

  letGo() {
    const { id, type } = this.held ?? {};
    this.held = null;
    if (type === 'button') this.host.set(id, false);
  }

  choose(id) {
    this.selected = id ?? this.step?.about ?? null;
    this.light();
    this.host.select(this.selected);
  }

  point(x, y) {
    const found = x === null || !this.plan ? null : this.pick(x, y, 8);
    this.canvas.style.cursor = found ? 'pointer' : '';
    this.hover(found?.id ?? null, x, y);
  }

  hover(id, x, y) {
    if (id !== this.hovered) {
      this.hovered = id;
      this.light();
      if (id) this.explain(id);
    }
    if (id) this.placeTip(x, y);
  }

  // What is at this place of the picture: { id, wire? }. Wires and pins are thin, so they count within some pixels.
  pick(x, y, reach) {
    let near = null;
    const consider = (id, wire, a, b, d, t) => {
      if (d < (near?.d ?? reach)) near = { d, id, wire, far: wire?.isGuide ? 0 : a.clone().lerp(b, t).distanceTo(this.camera.position) }; // a guide lies over everything
    };
    for (const w of this.wires) {
      if (this.later.has(w.id)) continue;
      const line = w.points.map((p) => this.onScreen(p));
      for (let i = 1; i < line.length; i++) consider(w.id, w, w.points[i - 1], w.points[i], ...toSegment([x, y], line[i - 1], line[i]));
    }
    const models = [...this.placed.values()].filter(({ part }) => !this.later.has(part.id));
    for (const model of models) for (const { id, from, to } of model.sticks) consider(id, null, from, to, ...toSegment([x, y], this.onScreen(from), this.onScreen(to)));
    this.ray.setFromCamera(new Vector2((x / this.wide) * 2 - 1, 1 - (y / this.high) * 2), this.camera);
    const shell = this.case?.halves.filter(({ inside }) => inside || this.casing !== 'translucent').map(({ body }) => body) ?? []; // what is behind it can't be seen
    const hit = this.ray.intersectObjects([...models.map((m) => m.group), ...shell], true).find((found) => found.object.isMesh);
    const use = hit && near?.d > 2.5 && this.control(hit.object.userData.part); // a knob under the pointer counts more than a wire beside it
    if (near && !use && !(hit && hit.distance < near.far - (hit.object.userData.part ? 4 : 0.5))) return near; // nothing stands in front of it
    if (!hit) return null;
    const id = hit.object.userData.part;
    const model = this.placed.get(id);
    if (!model?.type.columns) return id ? { id } : null;
    const p = model.group.worldToLocal(hit.point.clone());
    const hole = model.pins.find((s) => Math.abs(s.x - p.x) < 1.27 && Math.abs(s.y - p.z) < 1.27);
    return { id: hole ? `${id}:${hole.pin}` : id };
  }

  // ---- Words -------------------------------------------------------------------------------

  // Fills the tip for a wire, a pin or a part. at: a place in the picture that it belongs to; without it, it follows the pointer.
  explain(id, at = null) {
    this.tip.at = at;
    this.tip.about = id;
    this.tip.hidden = !id;
    this.moment = null;
    if (!id) return;
    const wire = this.wires.find((w) => w.id === id);
    const lines = wire ? this.aboutWire(wire) : this.placed.has(id) ? this.aboutPart(id) : id.startsWith(PIECE) ? [h('strong', id.slice(PIECE.length))] : this.placed.has(partOf(id)) ? this.aboutPin(id) : [h('strong', this.circuit.parts.has(id) ? nameOf(this.circuit.parts.get(id).part) : id)];
    if (!wire) lines.push((this.moment = { element: h('p.wiring3d-now', { hidden: true }) }).element);
    this.tip.replaceChildren(...lines, ...this.wrongWith(id));
    this.tellMoment(this.live());
  }

  wrongWith(id) {
    return this.problems.filter((p) => placeOf(this.plan, p) === id).map((p) => h('p.wiring3d-wrong', { dataset: { level: isError(p) ? 'error' : 'warning' } }, icon('warn', 13), h('span', p.message)));
  }

  // Which breadboard a hole is on, if there are several. Then its own name isn't enough
  on(bread) {
    return [...this.placed.values()].filter(({ type }) => type.columns).length > 1 ? ` of breadboard ${bread}` : '';
  }

  // What to do in the current step: one plain sentence, in this.sentence, with every hole and pin by the name that is printed there, and below it what else one should know
  aboutStep({ part, wire, wires }) {
    const mark = (text) => h('b.mono', text);
    const named = (pin) => [/^\d+$/.test(pin) && 'pin ', mark(pin)];
    if (part) {
      const { way, legs } = seatOf(part);
      const { notes } = typeOf(part);
      const bread = partOf(part.on);
      const sign = (pin) => notes?.[pin]?.split('. ').find((line) => /^The .*\b(leg|side|ring)\b/.test(line)); // tells it from the others, such as the long leg of an LED
      const some = legs.length > 4 ? [legs[0], legs.at(-1)] : legs; // the first and the last one say where it goes and which way round
      const isEven = legs.length === 2 && legs.every(({ pin }) => /^\d$/.test(pin)); // such as a resistor: its legs are the same
      const list = some.map(({ pin, hole }, i) => [i > 0 && (i < some.length - 1 ? ', ' : ' and '), named(pin), sign(pin) && ` (t${sign(pin).slice(1)})`, i ? ' in ' : ' in hole ', mark(hole)]);
      this.sentence = h('span', 'Put the ', h('b', inWords(part)), isEven ? [' with one leg into hole ', mark(legs[0].hole), ' and the other into ', mark(legs[1].hole), this.on(bread)] : [' into ', this.on(bread) ? `breadboard ${bread}` : 'the breadboard', way && `, with its ${way[0].toLowerCase()}${way.slice(1)}`, ': ', list], '.');
      return [h('p', this.sentence), (typeOf(part).kind === 'board' ? [part.note] : aboutOf(part)).map((line) => line && h('p', line))]; // the notes about a board come with the first wire
    }
    const sides = [wire.from, wire.to].map((end, i) => ({ ...ending(this.partsById, end, wire.ends[i].spot), owner: inWords(this.partsById.get(partOf(end))), bread: wire.ends[i].spot.part, isPlug: wire.ends[i].spot.qwiic }));
    const [from, to] = wire.flip ? sides.toReversed() : sides;
    const say = ({ pin, print, number, hole, owner, bread, isPlug }, known) =>
      isPlug ? `the Qwiic socket of the ${owner}` : hole ? [/^\w\d+$/.test(hole) ? 'hole ' : 'the ', mark(hole), bread !== known && this.on(bread), hole !== pin && [' (', /^\d+$/.test(pin) && 'pin ', `${pin} of the ${owner})`]] : [named(pin), print && ` (printed ${print})`, number && [' (', mark(`pin ${number}`), ')'], ` of the ${owner}`];
    const isCable = !!cableOf(wire);
    this.sentence = isCable
      ? h('span', 'Plug a ', h('b', 'Qwiic cable'), ` into the socket of the ${from.owner} and into that of the ${to.owner}.`)
      : h('span', wire.color === 'orange' ? 'Plug an ' : 'Plug a ', h('b', `${wire.color} wire`), ' from ', say(from), to.hole ? ' into ' : ' to ', say(to, from.bread), '.');
    return [
      h('p', wires.map(({ color }) => h('i', { style: { background: WIRE_COLORS[color] } })), this.sentence, !isCable && [' ', h('span.pill', this.carriedBy(wire))]),
      isCable && h('p', 'The plug goes in only one way round. If a part has two sockets, they are the same inside.'),
      [...new Set(wires.map(({ note }) => note))].filter(Boolean).map((note) => h('p', note)),
      this.step === this.steps.find((step) => step.wire) && beforeWires(this.plan).map((line) => h('p', line)),
      aboutAll(this.step.meets.filter((one) => !one.on)).map((line) => h('p', line)), // those in a breadboard had a step of their own
      this.step === this.steps.find(({ phase }) => phase === 'source') && h('p', 'This brings the power, so it comes last. Compare all the other wires with the plan first.'),
      this.step === this.steps.at(-1) && h('p', 'This is the last one. The end of the build guide says what to check before you switch it on.'),
    ];
  }

  // What a wire carries, in words: Ground, or I2C data, 3.3 V
  carriedBy({ carries, volts: v }) {
    return capital(carries) + (v === undefined || carries === 'ground' ? '' : `, ${carries === 'analog voltage' ? '0 to ' : ''}${volts(v)}`);
  }

  // What an agent has to know about the current step: of which build it is, what to do in it, and what that is called in the plan
  forAgent(sentence) {
    const { part, wires } = this.step;
    const title = this.plan.title ? ` \u201c${this.plan.title}\u201d` : '';
    const named = part ? `${part.id} (${part.type})` : wires.map((one) => `the wire from ${one.from} to ${one.to} (${this.carriedBy(one)})`).join(', ');
    return `I\u2019m building${title} and I\u2019m at step ${this.steps.indexOf(this.step) + 1} of ${this.steps.length}: ${sentence}\nIn the wiring plan it is ${named}.`;
  }

  // What has to be there after the current step, in a few words and with the hole of every leg and wire: 3. green LED: A in j4, C in j5; 4. black wire: top - rail to h5
  soFar() {
    const end = (wire, i) => {
      const { spot } = wire.ends[i];
      const { part, pin, print, number, hole } = ending(this.partsById, i ? wire.to : wire.from, spot);
      const also = print ? ` (printed ${print})` : number ? ` (pin ${number})` : '';
      return spot.qwiic ? part : hole ? `${hole}${this.on(spot.part)}` : `${pin}${also} of ${part}`;
    };
    return this.steps.slice(0, this.steps.indexOf(this.step) + 1).map(({ part, wire }, i) => {
      const { way, legs } = part ? seatOf(part) : {};
      const what = part
        ? `${inWords(part)}${this.on(partOf(part.on))}: ${[way, ...legs.map(({ pin, hole }) => `${pin} in ${hole}`)].filter(Boolean).join(', ')}`
        : `${cableOf(wire) ? 'Qwiic cable' : `${wire.color} wire`}: ${end(wire, 0)} to ${end(wire, 1)}`;
      return `${i + 1}. ${what}`;
    }).join('; ');
  }

  // Puts the current step into the message box. Its sentence is written as a voice should say it. The user adds the question there, typed or spoken, and sends it.
  askAboutStep() {
    const { part, wire, wires = [] } = this.step;
    const netOf = (end) => this.circuit.net(end).filter((n) => n !== end && this.circuit.kind(n) !== 'breadboard').join(', ');
    const pins = part ? [...new Set(seatOf(part).legs.map(({ pin }) => `${part.id}:${pin}`))] : [];
    const facts = [
      this.forAgent(spoken(this.sentence.textContent)),
      wires.length === 1 && netOf(wire.from) && `On its net: ${netOf(wire.from)}.`,
      ...pins.map((pin) => netOf(pin) && `${pin} is joined with ${netOf(pin)}.`),
    ];
    this.host.ask(`${facts.filter(Boolean).join(' ')}\n\nMy question: `);
  }

  // Somebody has done the current step and wants to know whether it is right. An agent who can see gets their photo, and with it the same from the plan. They send both themselves
  checkBuild() {
    const n = this.steps.indexOf(this.step) + 1;
    const [about, soFar] = [this.forAgent(this.sentence.textContent), this.soFar()];
    const sentence = h('p', this.sentence.cloneNode(true));
    const files = { photo: null, plan: null };
    openDialog('build-check', 'Check my build', (dialog, close) => {
      const send = async () => {
        const both = [files.photo, files.plan];
        close();
        if (!(await this.host.ask(checkOf(about, soFar, files), both))) for (const file of both) save(file.name, file); // for an agent in another program, who gets the files from the user
      };
      const ask = button('Ask the agent', () => attempt(send), { kind: 'primary', disabled: true, title: 'Puts both pictures into the message box, with what to look for. You send it' });
      const take = (what, file) => {
        files[what] = file;
        ask.disabled = !files.photo || !files.plan;
        if (what === 'photo') ask.focus();
      };
      const drawn = h('div.photo-box', h('p', 'Drawing it'));
      dialog.append(
        h(
          'div.sheet-body',
          h('figure', h('figcaption', 'Your photo'), photoBox(dialog, `user-build-step-${n}`, (photo) => take('photo', photo))),
          h('figure', h('figcaption', `The plan at step ${n} of ${this.steps.length}`), drawn),
          sentence,
          h('p.aside', 'This is advice, not a test. A photo can\u2019t show a loose contact or what is under a part, and nobody can tell from it that the build is safe to switch on.'),
        ),
        h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost' }), ask),
      );
      const draw = async () => {
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done))); // the dialog is there first
        const paper = await this.expected();
        const plan = new File([await new Promise((done) => paper.toBlob(done))], `expected-step-${n}-reference.png`, { type: 'image/png' });
        fill(drawn, paper);
        take('plan', plan);
      };
      draw().catch(({ message }) => fill(drawn, h('p', `The 3D view can\u2019t draw it: ${message}`)));
    });
  }

  aboutWire(wire) {
    const sides = [wire.from, wire.to].map((end, i) => ending(this.partsById, end, wire.ends[i].spot));
    const [from, to] = wire.flip ? sides.toReversed() : sides;
    const side = (end) => h('span', h('span', h('b.mono', end.pin), end.print && ` printed ${end.print}`, end.number && ` pin ${end.number}`), h('span', end.part), end.hole && end.hole !== end.pin && h('small', `hole ${end.hole}`));
    this.moment = { wire, element: h('span.pill', { hidden: true }) };
    return [
      h('div.wiring3d-ends', side(from), icon('arrow', 16), side(to)),
      h('div.wiring3d-signal', h('i', { style: { background: WIRE_COLORS[wire.color] } }), h('b', capital(wire.carries)), wire.volts !== undefined && wire.carries !== 'ground' && h('span.pill', `${wire.carries === 'analog voltage' ? '0 to ' : ''}${volts(wire.volts)}`), this.moment.element),
      wire.also.length > 0 && h('div.wiring3d-also', h('small', 'Also on this signal'), wire.also.map((end) => h('span', h('b.mono', pinOf(end)), ` of ${partOf(end)}`))),
      wire.pullups.length > 0 && h('p', `Pulled up by ${wire.pullups.map(partOf).join(' and ')}, so it needs no resistor`),
      wire.note && h('p', wire.note),
    ].filter(Boolean);
  }

  // What a multimeter would show there: the volts at a wire or a pin, the milliamps through a part. Nothing where nobody calculates it, as on a bus.
  measure(id, { branches, nodes }) {
    if (this.placed.has(id)) {
      const { i_ma: ma, v } = branches[id] ?? {};
      const isStrip = this.placed.get(id).type.ma_each; // nobody adds up what its light takes
      return ma === undefined ? '' : [!isStrip && `${rounded(Math.abs(ma), Math.abs(ma) < 1 ? 2 : 1)} mA now`, v !== undefined && `${rounded(Math.abs(v), 2)} V across it`].filter(Boolean).join(', ');
    }
    const wire = this.wires.find((w) => w.id === id);
    const net = this.circuit.net(wire?.from ?? id).find((end) => end in nodes); // a net has the name of one of the pins on it
    return net ? `${rounded(nodes[net].v, 2)} V${wire ? '' : ' now'}` : '';
  }

  // What is there right now, on a wire in the colours that the pins of the virtual board have. It goes on changing while the pointer rests there.
  tellMoment(live) {
    if (!this.moment) return;
    const { wire, element } = this.moment;
    const { role, level, duty, glow } = (wire?.pin && live?.pins.get(wire.pin)) || {};
    const isBus = ['i2c', 'spi', 'uart', 'i2s'].includes(role); // the levels on it are not emulated
    const still = isBus ? 'quiet' : level ? 'high' : 'low';
    const busy = role === 'pwm' || wire?.carries === 'LED' ? `${Math.round(duty * 100)} % on` : 'active';
    const words = !role || role === 'adc' ? '' : glow ? busy : still;
    const all = [words, live?.circuit && this.measure(this.tip.about, live.circuit)].filter(Boolean).join(' \u00b7 ');
    if (element.textContent === all) return;
    element.textContent = all;
    element.hidden = !all;
    element.dataset.state = glow ? 'busy' : words;
  }

  aboutPart(id) {
    const { part, type } = this.placed.get(id);
    const facts = [...new Set([chipOf(part), !nameOf(part).includes(sizeNamed(part)) && sizeNamed(part)]), part.count && count(part.count, 'pixel'), part.value, part.volts && part.size !== `${part.volts}V` && volts(part.volts), part.address && `I2C ${part.address}`].filter(Boolean);
    const mine = this.wires.filter((w) => [w.from, w.to].some((end) => partOf(end) === id));
    return [
      h('strong', nameOf(part)),
      h('p', h('span.mono', id), facts.length > 0 && ` \u00b7 ${facts.join(' \u00b7 ')}`),
      type.kind !== 'board' && type.kind !== 'breadboard' && mine.length > 0 && h('p', count(mine.length, 'wire')),
      this.control(id) && h('p.wiring3d-use', part.type in RANGES ? `Now ${this.control(id).value}${RANGES[part.type][2]}. Drag to change it.` : part.type === 'switch' ? 'Click to flip it' : 'Hold to press it'),
      part.note && h('p', part.note),
    ].filter(Boolean);
  }

  aboutPin(end) {
    const [id, pin] = [partOf(end), pinOf(end)];
    const { part, type } = this.placed.get(id);
    const role = this.circuit.role(`${id}:${base(pin)}`);
    const others = this.circuit.net(end).filter((n) => n !== `${id}:${base(pin)}` && this.circuit.kind(n) !== 'breadboard');
    const level = this.circuit.level(end);
    const names = Object.entries(type.also ?? {}).filter(([, own]) => own === base(pin)).map(([other]) => other);
    const strip = type.columns && (/^\d/.test(pin) ? `Its strip: column ${parseInt(pin, 10)}, ${pin.includes('t') ? 'f to j' : 'a to e'}` : 'The whole rail is one strip');
    return [
      h('strong.mono', type.columns ? holeName(pin) : base(pin)),
      h('p', numberOf(part, pin) && `Pin ${numberOf(part, pin)} of `, nameOf(part), names.length > 0 && `, also called ${names.join(', ')}`),
      strip && h('p', strip),
      (level || ['power', 'supply'].includes(role)) && h('p', level?.volts === 0 ? 'Ground' : role === 'supply' ? `Gives ${volts(level.volts)}` : level ? `Gets ${volts(level.volts)}` : 'Power'),
      type.careful?.[base(pin)] && h('p', capital(type.careful[base(pin)])),
      (type.notes?.[base(pin)] ?? type.other?.[base(pin)]) && h('p', capital(type.notes?.[base(pin)] ?? type.other[base(pin)])),
      h('p', others.length ? `Wired to ${others.slice(0, 6).map(said).join(', ')}${others.length > 6 ? ` and ${others.length - 6} more` : ''}` : 'Nothing is wired to it'),
    ].filter(Boolean);
  }

  placeTip(x, y) {
    const { offsetWidth: w, offsetHeight: height } = this.tip;
    if (this.wide < 520) {
      this.tip.style.transform = `translate(14px, ${this.head.offsetHeight + 24}px)`; // small pane: below the title, so it hides nothing
      return;
    }
    const left = x + 16 + w > this.wide - 8 ? x - w - 16 : x + 16;
    const top = y + 14 + height > this.high - 8 ? y - height - 14 : y + 14;
    this.tip.style.transform = `translate(${Math.max(8, Math.min(left, this.wide - w - 8))}px, ${Math.max(8, top)}px)`;
  }

  // ---- Problems ----------------------------------------------------------------------------

  showTrouble(ofPlan, drawn) {
    this.wrong = [ofPlan, drawn];
    const said = new Set(ofPlan.map((p) => drawn && placeOf(this.plan, p)));
    const problems = [...ofPlan, ...this.felt.filter((p) => !said.has(placeOf(this.plan, p)))]; // what the plan has said already is enough
    this.problems = drawn ? problems : [];
    for (const wire of this.wires) wire.level = undefined;
    const places = new Map(); // where a sign goes -> the problems there
    for (const p of this.problems) {
      const id = placeOf(this.plan, p);
      const wire = this.wires.find((w) => w.id === id);
      if (!wire && !this.placed.has(id)) continue; // about the file, or about something that isn't in the case
      const level = isError(p) ? 'error' : 'warning';
      if (wire && wire.level !== 'error') wire.level = level;
      const at = wire ? wire.curve.getPoint(0.5) : this.above(this.placed.get(id));
      if (!places.has(id)) places.set(id, { id, at, level, say: [] });
      places.get(id).say.push(p.message);
      if (level === 'error') places.get(id).level = level;
    }
    this.marks = [...places.values()].map(({ id, at, level, say }) => ({
      id,
      at,
      element: h(
        'button.wiring3d-sign',
        { type: 'button', hidden: this.later.has(id), dataset: { level }, 'aria-label': say.join(' '), onclick: () => this.choose(id), onpointerenter: (event) => this.hover(id, ...this.placeIn(event)), onpointerleave: () => this.hover(null) },
        '!',
      ),
    }));
    this.signs.replaceChildren(...this.marks.map((mark) => mark.element));
    const errors = problems.filter(isError).length;
    this.trouble.hidden = !problems.length;
    if (!this.plan) this.trouble.open = true; // there is nothing else to see
    this.trouble.dataset.level = errors ? 'error' : 'warning';
    fill(
      this.trouble,
      h('summary', icon('warn', 14), !drawn ? 'wiring.json has a mistake' : [errors && `${count(errors, 'mistake')} to fix`, problems.length > errors && `${count(problems.length - errors, 'thing')} to know`].filter(Boolean).join(', '), icon('chevron', 14)),
      h('ul', problems.map((p) => {
        const id = drawn && placeOf(this.plan, p);
        return h('li', { dataset: { level: isError(p) ? 'error' : 'warning' } }, id ? h('button', { type: 'button', onclick: () => (this.step ? this.highlight(id) : this.choose(id)) }, p.message) : h('p', !drawn && h('code', p.field), !drawn && ' ', p.message));
      })),
      this.host.ask && button('Ask the agent to fix it', () => this.host.ask(askToFix(problems)), { name: 'message' }),
    );
    if (this.step) this.tellStep();
    if (this.plan) this.light();
  }

  // ---- Models of the user's own ------------------------------------------------------------

  // Shows the model that the plan names in place of our own drawing. Wires still end where the pins of this type are.
  async loadOwn(model) {
    const { part, group } = model;
    const placed = () => this.placed.get(part.id) === model; // the plan or the chat can change while it loads
    try {
      let scene;
      if (part.model.endsWith('.stl')) {
        const { buffer } = await download(fileAt(this.session, part.model));
        if (!placed()) return;
        scene = stlPart(buffer, part.model_mm);
      } else {
        ({ scene } = await loaderFor(this.session, part.model).loadAsync(part.model));
        if (!placed()) return;
        scene.scale.setScalar(1000); // glTF is in metres
      }
      const box = new Box3().setFromObject(scene);
      const middle = box.getCenter(new Vector3());
      scene.position.set(model.w / 2 - middle.x, (model.shape?.under ?? 0) - box.min.y, model.d / 2 - middle.z);
      const { min, max } = box.translate(scene.position);
      scene.traverse((o) => {
        o.userData.part = part.id;
        if (o.isMesh) o.castShadow = o.receiveShadow = true;
        for (const thing of [o.geometry, o.material].flat().filter(Boolean)) {
          model.own(thing);
          for (const map of Object.values(thing)) if (map?.isTexture) model.own(map);
        }
      });
      for (const child of group.children) child.visible = child === model.name;
      group.add(scene);
      Object.assign(model, { bulk: [[min.x, min.z, min.y, max.x, max.z, max.y]], proud: [] });
      model.body = box.applyMatrix4(model.rest);
      model.space.copy(model.body);
      this.layNames();
      this.settle();
      if (!this.touched) this.fly(this.view);
      this.draw();
    } catch (error) {
      model.failed = ` \u00b7 ${part.model} can\u2019t be shown: ${error.message}`;
      if (placed()) this.facts.append(model.failed);
    }
  }
}

// Check the file again: it may have changed since the case was sized. Move it near zero before rounding to the graphics card's precision.
function stlPart(buffer, measured) {
  if (buffer.byteLength > (24 << 20)) throw new Error('It is larger than 24 MiB.');
  const mesh = surfaceIn(buffer, 500000);
  const box = boxOf(mesh);
  if (!measured || measured.size.some((n, i) => n !== box[i + 3] - box[i] || !(n > 0 && n <= 1000))) throw new Error('The size has changed. Open the plan again.');
  for (let i = 0; i < mesh.length; i += 3) {
    const y = mesh[i + 1] - box[1];
    mesh[i] -= box[0];
    mesh[i + 1] = mesh[i + 2] - box[2]; // in the scene y is up
    mesh[i + 2] = y;
  }
  const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(mesh, 3));
  geometry.computeVertexNormals();
  return new Mesh(geometry, new Surface({ color: '#f69542', roughness: 0.48, side: DoubleSide }));
}

const slug = (text) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function loaderFor(session, model) {
  const manager = new LoadingManager();
  manager.setURLModifier((file) => (/^(blob|data):/.test(file) ? file : fileAt(session, file === model ? file : beside(model, file.slice(model.lastIndexOf('/') + 1))))); // the files beside a .gltf are named relative to it
  const loader = new GLTFLoader(manager);
  // The page may not fetch() blob: and data: addresses, so pictures go through <img> and embedded data is unpacked here.
  loader.register((parser) => {
    parser.textureLoader = new TextureLoader(manager);
    return {
      name: 'HARDWIRE_embedded',
      loadBufferView(index) {
        const { buffer, byteOffset = 0, byteLength } = parser.json.bufferViews[index];
        const { uri = '' } = parser.json.buffers[buffer];
        return uri.startsWith('data:') ? Promise.resolve(Uint8Array.fromBase64(uri.slice(uri.indexOf(',') + 1)).buffer.slice(byteOffset, byteOffset + byteLength)) : null;
      },
    };
  });
  return loader;
}

// ---- Ways for wires ------------------------------------------------------------------------

const FRONT = new Vector3(0, 0, 1);
const NOWHERE = new Matrix4().makeScale(0, 0, 0);
const [HERE, AHEAD, BESIDE, ACROSS] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()]; // for sums in between, so that nothing is left for the garbage collector
// Does the middle of a part in a case lie over or under this board?
const isOver = (place, board, { w, d }) => {
  const [x, y] = turned([place.x - board.x, place.y - board.y], -board.turn);
  return Math.abs(x) < w / 2 && Math.abs(y) < d / 2;
};

const swayOf = (i) => (i * 0.618) % 1;

// How a thing stands that has its foot at a place, points that way and faces there
const standing = (point, way, face) => new Matrix4().makeBasis(new Vector3().crossVectors(way, face), way, face).setPosition(point);

// A bow through the air. Five points hold it: it leaves the first one towards the second, and comes to the last one from the one before.
class Bow extends Object.getPrototypeOf(CubicBezierCurve3) {
  constructor(points) {
    super();
    this.points = points;
  }

  getPoint(t, to = new Vector3()) {
    const p = this.points;
    const s = 1 - t;
    const a = s * s * s * s; // no lists in here: a plan can ask for a million points
    const b = 4 * t * s * s * s;
    const c = 6 * t * t * s * s;
    const d = 4 * t * t * t * s;
    const e = t * t * t * t;
    return to.set(a * p[0].x + b * p[1].x + c * p[2].x + d * p[3].x + e * p[4].x, a * p[0].y + b * p[1].y + c * p[2].y + d * p[3].y + e * p[4].y, a * p[0].z + b * p[1].z + c * p[2].z + d * p[3].z + e * p[4].z);
  }
}

// From one end to the other. rise: how far it goes straight out before it turns, aside: how far it swings to the side, ahead: what an end that lies flat goes straight on, as a
// share of the usual, lean: how much of its rise is at the first end rather than at the last one
function arch(a, b, rise, aside, ahead = 1, lean = 0) {
  const [from, to] = [a, b].map(({ leaves, way }, k) => leaves.clone().addScaledVector(way, (k ? 1 - lean : 1 + lean) * (way.y ? 0.86 * rise : ahead * Math.min(22, 7 + 0.4 * rise))));
  const middle = from.clone().lerp(to, 0.5).addScaledVector(new Vector3().subVectors(b.leaves, a.leaves).setY(0).normalize().cross(UP), 2 * aside);
  middle.y += 0.7 * rise * [a, b].filter(({ way }) => !way.y).length; // what leaves sideways has to climb first
  return new Bow([a.leaves, from, middle, to, b.leaves]);
}

// Everything on the desk as seen from above, a plug together with the part that it is plugged into: [[left, far, right, near, top, id of the part], ...]
function standingOn(models, ends) {
  const boxes = models.flatMap(({ bulk, proud, rest, part }) =>
    [...bulk, ...proud].map(([x0, y0, , x1, y1, top]) => {
      const [a, b] = [new Vector3(x0, top, y0), new Vector3(x1, top, y1)].map((p) => p.applyMatrix4(rest));
      return [Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z), a.y, part.id];
    }),
  );
  const plugs = ends.filter(({ tip }) => tip === 'plug' || tip === 'clip').map(({ point: a, leaves: b, spot, tip }) => {
    const [beside, above] = tip === 'clip' ? [4, 4.2] : [1.2, 0.9];
    return [Math.min(a.x, b.x) - beside, Math.min(a.z, b.z) - beside, Math.max(a.x, b.x) + beside, Math.max(a.z, b.z) + beside, b.y + above, spot.part];
  });
  return [...boxes, ...plugs];
}

const hullOf = (boxes) => [0, 1, 2, 3].map((k) => boxes.reduce((most, box) => Math[k < 2 ? 'min' : 'max'](most, box[k]), k < 2 ? Infinity : -Infinity));

// How much of a name is hidden, from 0 to 1. shades: from [left, far, right, near] to the same further up, and what lies between them is hidden
function hiddenShare([x0, z0, x1, z1], shades) {
  const some = shades.filter(([a, b]) => Math.min(a[0], b[0]) < x1 && Math.max(a[2], b[2]) > x0 && Math.min(a[1], b[1]) < z1 && Math.max(a[3], b[3]) > z0);
  let [hidden, all] = [0, 0];
  for (let x = x0 + 1.5; x < x1 - 1; x++) for (const z of [0.3, 0.5, 0.7].map((share) => z0 + share * (z1 - z0))) {
    all++;
    hidden += some.some(([a, b]) => isBetween(a, b, x, z));
  }
  return hidden / all;
}

// Is a point in one of the rectangles on the way from a to b?
function isBetween(a, b, x, z) {
  let [from, to] = [0, 1];
  for (const [inside, more] of [[x - a[0], a[0] - b[0]], [a[2] - x, b[2] - a[2]], [z - a[1], a[1] - b[1]], [a[3] - z, b[3] - a[3]]]) {
    if (!more && inside < 0) return false;
    if (more > 0) from = Math.max(from, -inside / more);
    if (more < 0) to = Math.min(to, -inside / more);
  }
  return from <= to;
}

const NEAR = 1.75; // mm between the middles of two wires. Each is nearly 1.4 thick
const CELL = 3; // mm
const SHELVES = 1 << 15;
const cellOf = (x) => Math.floor(x / CELL);
const shelfOf = (u, v, w) => (Math.imul(u, 73856093) ^ Math.imul(v, 19349663) ^ Math.imul(w, 83492791)) & (SHELVES - 1); // some cubes of air share one

// The air over the desk: how high things stand at each place, and which wires go through it
class Air {
  #tops; // for each square mm of the desk
  #shelves = Array(SHELVES).fill(null); // for each cube of air the points of wires that are near to it: [x, y, z, number of the wire, x, y, ...]
  #taken = new Map(); // number of a wire -> the shelves that it is on

  // boxes: from standingOn()
  constructor(boxes) {
    const all = hullOf(boxes);
    [this.x0, this.z0] = [Math.floor(all[0]), Math.floor(all[1])];
    [this.wide, this.deep] = [Math.ceil(all[2]) - this.x0, Math.ceil(all[3]) - this.z0];
    this.#tops = new Float32Array(this.wide * this.deep);
    for (const [x0, z0, x1, z1, top] of boxes) {
      for (let z = Math.floor(z0) - this.z0; z < Math.ceil(z1) - this.z0; z++) for (let i = z * this.wide + Math.floor(x0) - this.x0; i < z * this.wide + Math.ceil(x1) - this.x0; i++) this.#tops[i] = Math.max(this.#tops[i], top);
    }
  }

  topAt(x, z) {
    const u = Math.floor(x) - this.x0;
    const v = Math.floor(z) - this.z0;
    return u < 0 || v < 0 || u >= this.wide || v >= this.deep ? 0 : this.#tops[v * this.wide + u];
  }

  // Lets a wire through. Each of its points goes on every shelf that it is near to, so nextWire() has to look at one shelf only.
  fill(curve, wire) {
    const taken = this.#taken.get(wire) ?? new Set();
    const steps = stepsOf(curve);
    for (let i = 0; i <= steps; i++) {
      const { x, y, z } = curve.getPoint(i / steps, HERE);
      for (let u = cellOf(x - NEAR); u <= cellOf(x + NEAR); u++) for (let v = cellOf(y - NEAR); v <= cellOf(y + NEAR); v++) for (let w = cellOf(z - NEAR); w <= cellOf(z + NEAR); w++) {
        const shelf = shelfOf(u, v, w);
        (this.#shelves[shelf] ??= []).push(x, y, z, wire);
        taken.add(shelf);
      }
    }
    this.#taken.set(wire, taken);
  }

  empty(wire) {
    for (const shelf of this.#taken.get(wire) ?? []) this.#shelves[shelf] = this.#shelves[shelf].filter((_, i, all) => all[i - (i % 4) + 3] !== wire);
    this.#taken.delete(wire);
  }

  // How far the next wire is, up to NEAR. That one is then in `who`.
  nextWire(x, y, z) {
    const all = this.#shelves[shelfOf(cellOf(x), cellOf(y), cellOf(z))];
    if (!all) return NEAR;
    let near = NEAR * NEAR;
    for (let i = 0; i < all.length; i += 4) {
      const far = (all[i] - x) ** 2 + (all[i + 1] - y) ** 2 + (all[i + 2] - z) ** 2;
      if (far >= near) continue;
      near = far;
      this.who = all[i + 3];
    }
    return Math.sqrt(near);
  }
}

const RISES = [1, 1.15, 1.35, 1.6, 1.9, 2.3, 2.8, 3.4, 4.2]; // times what a wire of that length does by itself
const ASIDES = [0, 0.05, -0.05, 0.1, -0.1, 0.17, -0.17, 0.26, -0.26, 0.38, -0.38]; // of the way between both ends
const AHEADS = [1, 0.6, 0.35, 0.2, 0.08]; // the last ones are for a plug right in front of something: there the wire is bent up at once
const LEANS = [0, 0.3, -0.3];
const STIFF = 0.17; // 1/mm: a bow with a radius of 6 mm. A wire doesn't like to bend more than that

// Points on a bow are at most 1 mm apart if it has that many
const stepsOf = ({ points }) => Math.min(400, Math.ceil(points.reduce((long, p, i) => long + (i && p.distanceTo(points[i - 1])), 0)));

const isAtEnd = (at, { points }) => Math.min(at.distanceToSquared(points[0]), at.distanceToSquared(points[4])) < 10;

// One of the wires of a cable. They lie side by side, and turn around the middle of the cable until each is where its contact is at the other end
class InCable extends Object.getPrototypeOf(CubicBezierCurve3) {
  // middle: the way of the cable, frames: two directions across it at each step, far: from its middle, from, by: where it is at the first end and how far it turns, in radians, isBack: it goes the other way
  constructor(middle, frames, { far, from, by, isBack }) {
    super();
    Object.assign(this, { middle, frames, far, from, by, isBack, points: middle.points });
  }

  getPoint(t, to = new Vector3()) {
    const s = this.isBack ? 1 - t : t;
    const { normals, binormals } = this.frames;
    const i = Math.min(normals.length - 2, Math.floor(s * (normals.length - 1)));
    const [share, angle] = [s * (normals.length - 1) - i, this.from + this.by * s * s * (3 - 2 * s)];
    this.middle.getPointAt(s, to);
    for (const [some, size] of [[normals, Math.cos(angle)], [binormals, Math.sin(angle)]]) to.addScaledVector(some[i], this.far * size * (1 - share)).addScaledVector(some[i + 1], this.far * size * share);
    return to;
  }
}

const middleOf = (ends) => ends.reduce((sum, { leaves }) => sum.add(leaves), new Vector3()).divideScalar(ends.length);

// The curve of each wire in a cable whose middle goes this way. sides: where all of them begin and where they end. isBack: for each, whether it is named from its other end
function sideBySide(middle, sides, isBack) {
  const frames = middle.computeFrenetFrames(40, false);
  const beside = (k, { leaves }) => {
    const off = leaves.clone().sub(middleOf(sides[k]));
    return [Math.atan2(off.dot(frames.binormals.at(-k)), off.dot(frames.normals.at(-k))), off.length()];
  };
  const turn = beside(1, sides[1][0])[0] - beside(0, sides[0][0])[0];
  const by = Math.atan2(Math.sin(turn), Math.cos(turn)); // the same for all, so that none goes through another
  return sides[0].map((end, i) => {
    const [from, far] = beside(0, end);
    return new InCable(middle, frames, { from, far, by, isBack: isBack[i] });
  });
}

// The ways of all wires over the desk. Those of a cable with two plugs have one way together
function waysOnDesk(told, ends, models) {
  const groups = [...Map.groupBy(told.keys(), (i) => cableOf(told[i]) ?? i).values()].map((some) => some.map((i) => [i, ends[i][0].spot.part !== ends[some[0]][0].spot.part])); // the wires that go together, and whether one is named from its other end
  const sides = groups.map((some) => [0, 1].map((k) => some.map(([i, isBack]) => ends[i][isBack ? 1 - k : k])));
  const lines = sides.map((pair) => (pair[0].length > 1 ? pair.map((all) => ({ ...all[0], leaves: middleOf(all), half: 1.5 })) : pair.map(([one]) => one)));
  const spread = (n, curve) => (groups[n].length > 1 ? sideBySide(curve, sides[n], groups[n].map(([, isBack]) => isBack)) : [curve]);
  const curves = [];
  waysOverDesk(lines, models, ends.flat(), spread).forEach((some, n) => groups[n].forEach(([i], j) => (curves[i] = some[j])));
  return curves;
}

// Finds a way for every wire that goes through nothing. Short ones choose first and stay low, longer ones go over them. What still touches something looks again, and so does the other wire.
// plugs: all ends, also those of each wire in a cable. spread(i, curve): the wires of this cable, or the wire itself -> their curves for each of them
function waysOverDesk(ends, models, plugs, spread) {
  if (!ends.length) return [];
  const air = new Air(standingOn(models, plugs));

  // All ways that a wire could take, the plainest first
  const waysFor = (i, leans) => {
    const [a, b] = ends[i];
    const gap = a.leaves.distanceTo(b.leaves);
    const aheads = a.way.y && b.way.y ? [1] : AHEADS;
    return RISES.flatMap((more) => ASIDES.flatMap((aside) => aheads.flatMap((ahead) => leans.map((lean) => {
      const [rise, swing] = [more * (11 + 0.13 * gap) * (0.93 + 0.14 * swayOf(i)), aside * Math.min(gap, 90)];
      return { rise, swing, ahead, lean, plain: 0.05 * rise + 0.05 * Math.abs(swing) + 0.4 * (1 - ahead) + Math.abs(lean) };
    })))).sort((one, other) => one.plain - other.plain);
  };

  // What a way costs, in no unit: a lot for touching something, less for a tight bend, a little for being long, high or in front of a part. This is what it costs by itself, and how
  // much it goes through parts or the desk. Both stay the same when other wires move. It stops counting at `enough`.
  const judge = (way, i, enough) => {
    const curve = arch(...ends[i], way.rise, way.swing + 3 * (swayOf(i) - 0.5), way.ahead, way.lean);
    const steps = stepsOf(curve);
    let own = way.plain;
    let through = 0;
    for (let k = 0; k <= steps && own + through < enough; k++) {
      const { x, y, z } = curve.getPoint(k / steps, HERE);
      if (k > 1) {
        // how much it bends, from this point and the two before it
        const long = HERE.distanceTo(AHEAD);
        const bend = Math.sqrt((x - 2 * AHEAD.x + BESIDE.x) ** 2 + (y - 2 * AHEAD.y + BESIDE.y) ** 2 + (z - 2 * AHEAD.z + BESIDE.z) ** 2) / (long * long);
        if (bend > STIFF) own += 5 * long * (bend - STIFF);
      }
      BESIDE.copy(AHEAD);
      AHEAD.copy(HERE);
      const top = air.topAt(x, z);
      own += top > 2.5 ? 0.02 : 0.012;
      const low = Math.max(isAtEnd(HERE, curve) ? 0 : top + 1.2 - y, 0.8 - y) + (isAtEnd(HERE, curve) ? 0 : (ends[i][0].half ?? 0)); // how much too deep it is, over a part or over the desk
      if (low > 0) through += 1.5 + 0.3 * low;
    }
    Object.assign(way, { curve, steps, own, through });
  };

  // What it costs with the other wires around it. Most ways are given up, so it looks here and there first, and stops once this one is no better than the best.
  const touched = new Set();
  const priceOf = ({ curve, steps, own, through }, dear, best) => {
    let price = own + dear * through;
    touched.clear();
    if (through) touched.add(THING);
    for (const from of [0, 2, 1, 3]) for (let k = from; k <= steps && price < best; k += 4) {
      const { x, y, z } = curve.getPoint(k / steps, HERE);
      const next = air.nextWire(x, y, z);
      if (next === NEAR) continue;
      price += dear * (isAtEnd(HERE, curve) ? 0.5 : 2) * (1.2 - next / NEAR);
      touched.add(air.who);
    }
    return price;
  };

  // Gives a wire the best way there is now
  const ways = ends.map(() => null); // { curve, touches: the other wires that it touches, or THING }
  const judged = []; // number of a wire that had to look again -> all its ways
  const choose = (i, round) => {
    air.empty(i);
    const dear = 3 ** round; // touching something costs more each time, so in the end a wire rather takes a detour or a tight bend
    let best = { price: Infinity };
    for (const way of round ? (judged[i] ??= waysFor(i, LEANS)) : waysFor(i, [0])) { // it only leans if it didn't find a free way at first
      if (way.plain >= best.price) break; // and so are all that follow
      if (!way.curve) judge(way, i, round ? Infinity : best.price);
      if (way.own + dear * way.through >= best.price) continue;
      const price = priceOf(way, dear, best.price);
      if (price < best.price) best = { curve: way.curve, price, touches: [...touched] };
    }
    ways[i] = best;
    best.curves = spread(i, best.curve);
    for (const curve of best.curves) air.fill(curve, i);
  };

  const order = [...ends.keys()].sort((i, j) => ends[i][0].leaves.distanceTo(ends[i][1].leaves) - ends[j][0].leaves.distanceTo(ends[j][1].leaves));
  let looking = order;
  for (let round = 0; round < ROUNDS && looking.length; round++) {
    for (const i of looking) choose(i, round);
    const again = new Set(looking.flatMap((i) => (ways[i].touches.length ? [i, ...ways[i].touches] : [])));
    looking = order.filter((i) => again.has(i));
  }
  return ways.map(({ curves }) => curves);
}
const THING = -1; // among the numbers of wires: a part, or the desk
const ROUNDS = 4; // how often a wire may look for a better way

// ---- Ways in a case -------------------------------------------------------------------------

const GUIDE = 'No free way was found for it in this case, so the dashed line only shows what it joins.';
const CLEAR = 0.6; // mm from the middle of a wire to everything else in a case. The wire is 0.9 thick
const AT_PIN = 1.7; // mm around a pin where its wire may touch the part that it is soldered to
const DETOUR = 10; // mm that a wire may go beyond all parts
const MOST = 4e7; // places on the grid of a case. They take 80 MB, and are enough for one of 250 x 250 x 300 mm
const CASE = 255; // among the numbers of parts: the case, or more than one of them
const BENDS = 12; // how often each point of a way looks for a place where the wire bends less
const NEXT_X = [1, -1, 0, 0, 1, 1, -1, -1]; // from a square to the eight around it
const NEXT_Z = [0, 0, 1, -1, 1, -1, 1, -1];
const HURRY = 1.5; // more than 1: a wire takes a way that is nearly the shortest one, and finds it sooner
const THERE = new Vector3();

// A wire that has found its way: points about 1 mm apart
class Way extends Object.getPrototypeOf(CubicBezierCurve3) {
  constructor(points, isGuide = false) {
    super();
    Object.assign(this, { points, isGuide });
  }

  getPoint(t, to = new Vector3()) {
    const at = t * (this.points.length - 1);
    const i = Math.min(this.points.length - 2, Math.floor(at));
    return to.lerpVectors(this.points[i], this.points[i + 1], at - i);
  }
}

// A wire while its case opens or closes. open: from 0 to 1
class Between extends Object.getPrototypeOf(CubicBezierCurve3) {
  constructor(closed, wide, open) {
    super();
    Object.assign(this, { closed, wide, open });
  }

  getPoint(t, to = new Vector3()) {
    return this.closed.getPoint(t, to).lerp(this.wide.getPoint(t, THERE), this.open);
  }
}

// The air in a case, open or closed: what is solid at each height over each square mm of it. A wire is only a line here, so everything else counts as CLEAR larger than it is.
// Places are counted in squares from the far left corner, and in heights. There are few lists in the loops, because it all has to be done before the next picture.
class AirInCase {
  #wires;
  #isOwn; // did we make this case? Then no part sticks out of it, and no pin is in its plastic
  #solid; // for each square and height: 0 is air, else the number of the part that is there, or CASE
  #busy; // the same for wires: 1 where another one would touch one of them
  #tops; // for each square: from this height on there is only air
  #blocks = []; // of the parts: [left, far, low, right, near, high, number of the part]
  #faces = []; // of base and lid: [x, height, z of one corner after the other]
  #numbers = new Map(); // part id -> its number
  // The air over each square, in runs from below: run n goes from height #low[n] to #top[n] over square #square[n]. #first[s]: the first run over square s
  #low = [];
  #top = [];
  #square = [];
  #first;
  #rooms = []; // for each search in vain: 1 for every run that it could reach

  // wires: [{ a, b, plain }, ...], where a and b are the ends of a wire and plain is its way if nothing is there. step: mm between two heights. An open case is so high that larger ones save time
  constructor(models, wires, { fit, turn, middle, halves, open }, step) {
    const lifts = halves.map(({ body }) => body.parent.position.y);
    const [w, d] = turned(fit.room, turn).map((mm) => (open ? Infinity : Math.abs(mm) / 2)); // as long as it is closed, no wire leaves it
    const room = new Box3(new Vector3(-w, 0, -d), new Vector3(w, open || !fit.lid || fit.beside ? Infinity : fit.inside, d));
    const box = new Box3().setFromPoints(wires.flatMap(({ a, b }) => [a.leaves, b.leaves]));
    for (const { body } of models) box.union(body);
    this.#isOwn = !!fit.screws;
    if (!this.#isOwn) room.union(box);
    const { min, max } = box.expandByScalar(DETOUR).intersect(room);
    this.step = step;
    [this.x0, this.z0] = [min.x, min.z];
    const size = [max.x - min.x, max.z - min.z, max.y / this.step].map((n) => Math.floor(n) + 1);
    // An agent can put parts under its case, or very far apart. Then there is no air to look at, and all wires are guides.
    [this.wide, this.deep, this.high] = size.every((n) => n > 0) && size[0] * size[1] * size[2] <= MOST ? size : [0, 0, 0];
    this.#wires = wires;
    this.#solid = new Uint8Array(this.wide * this.deep * this.high);
    this.#busy = new Uint8Array(this.#solid.length);
    this.#tops = new Int32Array(this.wide * this.deep);
    models.forEach(({ part, bulk, proud, rest }, i) => {
      const who = Math.min(i + 1, CASE);
      this.#numbers.set(part.id, who);
      for (const [x0, y0, from, x1, y1, to] of [...bulk, ...proud]) {
        const { min, max } = new Box3().setFromPoints([new Vector3(x0, from, y0), new Vector3(x1, to, y1)].map((p) => p.applyMatrix4(rest)));
        const block = [min.x - this.x0, min.z - this.z0, min.y / this.step, max.x - this.x0, max.z - this.z0, max.y / this.step, who];
        this.#blocks.push(block);
        const [left, far, low, right, near, high] = block;
        for (let v = Math.max(0, Math.ceil(far - CLEAR)); v <= near + CLEAR && v < this.deep; v++) this.#fill(v, left, right, low, high, who);
      }
    });
    const [[xx, xz], [yx, yz]] = [turned([1, 0], turn), turned([0, 1], turn)];
    halves.forEach(({ mesh }, i) => {
      const at = new Float32Array(mesh.length);
      for (let k = 0; k < mesh.length; k += 3) {
        const x = mesh[k] - middle[0];
        const y = mesh[k + 1] - middle[1];
        at[k] = xx * x + yx * y - this.x0;
        at[k + 1] = (mesh[k + 2] + lifts[i]) / this.step;
        at[k + 2] = xz * x + yz * y - this.z0;
      }
      for (let k = 0; k < at.length; k += 9) this.#wall(at, k);
      this.#faces.push(at);
    });
    const [solid, tops, square, low, top, high] = [this.#solid, this.#tops, this.#square, this.#low, this.#top, this.high];
    const first = (this.#first = new Int32Array(this.wide * this.deep + 1));
    for (let s = 0; s < this.wide * this.deep; s++) {
      for (let at = s * high, h = 0; h < high; h++) {
        if (solid[at + h]) continue;
        square.push(s);
        low.push(h);
        while (h + 1 < tops[s] && !solid[at + h + 1]) h++;
        if (h + 1 >= tops[s]) h = high - 1;
        top.push(h);
      }
      first[s + 1] = low.length;
    }
  }

  // Marks what is nearer than CLEAR to a thing, in one row of squares
  #fill(v, left, right, low, top, who) {
    const { wide, high } = this;
    const solid = this.#solid;
    const from = Math.max(0, Math.floor(low - CLEAR / this.step) + 1);
    const to = Math.min(high, Math.ceil(top + CLEAR / this.step));
    const last = Math.min(wide - 1, Math.floor(right + CLEAR));
    for (let u = Math.max(0, Math.ceil(left - CLEAR)); u <= last; u++) {
      const at = (v * wide + u) * high;
      if (to > this.#tops[v * wide + u]) this.#tops[v * wide + u] = to;
      for (let k = at + from; k < at + to; k++) solid[k] = solid[k] && solid[k] !== who ? CASE : who;
    }
  }

  // Marks one face of the case. What is behind it stays air, but no wire gets there.
  #wall(m, i) {
    const { wide, high } = this;
    if (Math.max(m[i + 1], m[i + 4], m[i + 7]) <= 0 || Math.min(m[i + 1], m[i + 4], m[i + 7]) > high + CLEAR / this.step || Math.max(m[i], m[i + 3], m[i + 6]) < -CLEAR || Math.min(m[i], m[i + 3], m[i + 6]) > wide) return; // outside of the room
    const last = Math.min(this.deep - 1, Math.max(m[i + 2], m[i + 5], m[i + 8]) + CLEAR);
    for (let v = Math.max(0, Math.ceil(Math.min(m[i + 2], m[i + 5], m[i + 8]) - CLEAR)); v <= last; v++) {
      // where the piece of it is that is near to this row
      let left = Infinity;
      let right = -Infinity;
      let low = Infinity;
      let top = -Infinity;
      for (let p = i; p < i + 9; p += 3) {
        const q = p === i + 6 ? i : p + 3;
        const way = m[q + 2] - m[p + 2];
        const off = v - m[p + 2];
        let from = 0;
        let to = 1;
        if (way) {
          const reach = CLEAR / Math.abs(way);
          from = off / way - reach;
          to = from + 2 * reach;
        } else if (Math.abs(off) > CLEAR) continue;
        if (from < 0) from = 0;
        if (to > 1) to = 1;
        if (from > to) continue;
        for (let k = 0; k < 2; k++) {
          const share = k ? to : from;
          const x = m[p] + share * (m[q] - m[p]);
          const y = m[p + 1] + share * (m[q + 1] - m[p + 1]);
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < low) low = y;
          if (y > top) top = y;
        }
      }
      if (left <= right) this.#fill(v, left, right, low, top, CASE);
    }
  }

  // The way of each wire, as a curve. The plain one is good enough if nothing is there. Then the others look for one around everything, the short ones first.
  // If there is none, it is a guide: a straight line that only shows what it joins.
  ways() {
    const wires = this.#wires;
    const guide = ({ a, b }) => new Way([a.leaves, b.leaves], true);
    const ways = wires.map((wire) => {
      const { a, b, plain } = wire;
      if (!this.#isOwn && (this.#isInPlastic(a.leaves) || this.#isInPlastic(b.leaves))) return guide(wire);
      const points = plain.getPoints(Math.max(24, Math.ceil(plain.getLength() / 1.5)));
      const isFree = this.#beside(a, b, () => points.every((p, i) => !i || this.#isFree(points[i - 1], p)));
      if (isFree) this.#mark(points);
      return isFree ? plain : null;
    });
    const long = ({ a, b }) => a.leaves.distanceTo(b.leaves);
    for (const i of [...ways.keys()].filter((i) => !ways[i]).sort((i, j) => long(wires[i]) - long(wires[j]))) {
      const { a, b } = wires[i];
      const points = this.#beside(a, b, () => this.#round(this.#find(a, b)));
      if (points) this.#mark(points);
      ways[i] = points ? new Way(points) : guide(wires[i]);
    }
    return ways;
  }

  // Is a place in the plastic of the case? Only its surface is marked, so a wire from there would go on inside of it. Straight up from such a place one leaves more bodies than one gets into. This
  // looks a hair beside it, so as not to run along an edge.
  #isInPlastic(at) {
    const [x, y, z] = [at.x - this.x0 + 0.0007, at.y / this.step, at.z - this.z0 + 0.0004];
    let left = 0;
    for (const m of this.#faces) for (let i = 0; i < m.length; i += 9) {
      if (m[i] > x === m[i + 3] > x && m[i] > x === m[i + 6] > x) continue; // most of them lie beside it
      const u = (m[i + 3] - x) * (m[i + 8] - z) - (m[i + 6] - x) * (m[i + 5] - z);
      const v = (m[i + 6] - x) * (m[i + 2] - z) - (m[i] - x) * (m[i + 8] - z);
      const w = (m[i] - x) * (m[i + 5] - z) - (m[i + 3] - x) * (m[i + 2] - z);
      const isOver = Math.min(u, v, w) >= 0 || Math.max(u, v, w) <= 0;
      if (isOver && (u * m[i + 1] + v * m[i + 4] + w * m[i + 7]) / (u + v + w) > y) left += Math.sign(u + v + w);
    }
    return left !== 0;
  }

  // Does something while the parts at both ends count as air right beside those pins
  #beside(a, b, act) {
    const { wide, high, step } = this;
    const cut = [];
    for (const { leaves, spot } of [a, b]) {
      const who = this.#numbers.get(spot?.part);
      if (!who || who === CASE) continue;
      const [x, y, z] = [leaves.x - this.x0, leaves.y / step, leaves.z - this.z0];
      for (let v = Math.max(0, Math.ceil(z - AT_PIN)); v <= z + AT_PIN && v < this.deep; v++) for (let u = Math.max(0, Math.ceil(x - AT_PIN)); u <= x + AT_PIN && u < wide; u++) for (let h = Math.max(0, Math.ceil(y - AT_PIN / step)); h <= y + AT_PIN / step && h < high; h++) {
        const k = (v * wide + u) * high + h;
        if (this.#solid[k] !== who || (u - x) ** 2 + (v - z) ** 2 + ((h - y) * step) ** 2 > AT_PIN ** 2) continue;
        this.#solid[k] = 0;
        cut.push(k, who);
      }
    }
    const found = act();
    for (let i = 0; i < cut.length; i += 2) this.#solid[cut[i]] = cut[i + 1];
    return found;
  }

  // Lets the wires that come later keep away from this one
  #mark(points) {
    const by = Math.round(1 / this.step);
    for (const p of points) {
      const [u, v, h] = [p.x - this.x0, p.z - this.z0, p.y / this.step].map(Math.round);
      for (let n = Math.max(0, v - 1); n <= v + 1 && n < this.deep; n++) for (let m = Math.max(0, u - 1); m <= u + 1 && m < this.wide; m++) for (let k = Math.max(0, h - by); k <= h + by && k < this.high; k++) this.#busy[(n * this.wide + m) * this.high + k] = 1;
    }
  }

  #isBusy({ x, y, z }) {
    return this.#busy[(Math.round(z - this.z0) * this.wide + Math.round(x - this.x0)) * this.high + Math.round(y / this.step)];
  }

  // Is there only air around the straight way from p to q? more: does the next square on each side count as well. It goes from square to square, and each lies between the middles of four columns of air.
  #isFree(p, q, more = 0) {
    const { wide, deep, high } = this;
    const solid = this.#solid;
    const x = tidy(p.x - this.x0);
    const y = p.y / this.step;
    const z = tidy(p.z - this.z0);
    const dx = tidy(q.x - p.x);
    const dy = (q.y - p.y) / this.step;
    const dz = tidy(q.z - p.z);
    const spare = more / this.step;
    let u = dx < 0 ? Math.ceil(x) - 1 : Math.floor(x);
    let v = dz < 0 ? Math.ceil(z) - 1 : Math.floor(z);
    let nextU = dx ? (u + (dx > 0 ? 1 : 0) - x) / dx : Infinity; // how far along it leaves this square
    let nextV = dz ? (v + (dz > 0 ? 1 : 0) - z) / dz : Infinity;
    for (let t = 0; ; ) {
      const end = Math.min(nextU, nextV, 1);
      const low = Math.floor(tidy(y + (dy < 0 ? end : t) * dy)) - spare;
      const top = Math.ceil(tidy(y + (dy < 0 ? t : end) * dy)) + spare;
      const right = (dx ? u + 1 : Math.ceil(x)) + more;
      const near = (dz ? v + 1 : Math.ceil(z)) + more;
      if (low < 0 || top >= high || u < more || v < more || right >= wide || near >= deep) return false;
      for (let n = v - more; n <= near; n++) for (let m = u - more; m <= right; m++) for (let k = (n * wide + m) * high + low, last = k + top - low; k <= last; k++) if (solid[k]) return false;
      if (!(end < 1)) return true;
      if (nextU === end) (u += dx < 0 ? -1 : 1), (nextU += 1 / Math.abs(dx));
      if (nextV === end) (v += dz < 0 ? -1 : 1), (nextV += 1 / Math.abs(dz));
      t = end;
    }
  }

  #at(square, height) {
    return new Vector3((square % this.wide) + this.x0, height * this.step, Math.floor(square / this.wide) + this.z0);
  }

  // Where a wire from this end comes into the air: Map(run -> { height, to: the place, cost: of the way there })
  #mouths({ leaves, way, spot }) {
    const [x, y, z] = [leaves.x - this.x0, leaves.y / this.step, leaves.z - this.z0];
    const reach = AT_PIN + 1;
    const found = [];
    for (let v = Math.max(0, Math.ceil(z - reach)); v <= z + reach && v < this.deep; v++) for (let u = Math.max(0, Math.ceil(x - reach)); u <= x + reach && u < this.wide; u++) {
      const s = v * this.wide + u;
      for (let run = this.#first[s]; run < this.#first[s + 1]; run++) {
        const height = Math.max(this.#low[run], Math.min(this.#top[run], Math.round(y)));
        const to = this.#at(s, height);
        const long = to.distanceTo(leaves);
        if (long < reach) found.push([run, { height, to, cost: 1.5 * long - AHEAD.subVectors(to, leaves).dot(way) }]);
      }
    }
    const free = found.filter(([, { to }]) => this.#isFree(leaves, to));
    if (free.length || !found.length) return new Map(free);
    // Right beside a wall or a chip it hasn't that much room. Then it is enough if nothing is in its way.
    const who = this.#numbers.get(spot?.part);
    const up = reach / this.step;
    const isLeg = ([left, far, low, right, near, high, part]) => part === who && left < x + 0.3 && right > x - 0.3 && far < z + 0.3 && near > z - 0.3 && low < y + 0.6 && high > y - 0.6; // that it is soldered to
    const blocks = this.#blocks.filter((block) => block[0] < x + reach && block[3] > x - reach && block[1] < z + reach && block[4] > z - reach && block[2] < y + up && block[5] > y - up && !isLeg(block));
    const faces = [];
    for (const m of this.#faces) for (let i = 0; i < m.length; i += 9) {
      if (Math.min(m[i], m[i + 3], m[i + 6]) > x + reach || Math.max(m[i], m[i + 3], m[i + 6]) < x - reach || Math.min(m[i + 2], m[i + 5], m[i + 8]) > z + reach || Math.max(m[i + 2], m[i + 5], m[i + 8]) < z - reach) continue;
      faces.push([m, i]);
    }
    const open = new Map();
    for (const [run, mouth] of found.sort(([, one], [, other]) => one.cost - other.cost)) {
      const to = [mouth.to.x - this.x0, mouth.height, mouth.to.z - this.z0];
      if (blocks.some((block) => isThrough([x, y, z], to, block)) || faces.some(([m, i]) => isCut([x, y, z], to, m, i))) continue;
      if (open.set(run, mouth).size === 8) break;
    }
    return open;
  }

  // The shortest way through the air from one end to the other that isn't too close to anything, as points, or null if there is none. It goes from run to run, so there are few places to look at.
  #find(a, b) {
    const { wide, deep, high, step } = this;
    const [solid, busy, low, top, square, first] = [this.#solid, this.#busy, this.#low, this.#top, this.#square, this.#first];
    const [from, to] = [a, b].map((end) => {
      const on = end.leaves.clone().add(end.way); // it leaves a pin straight, if there is room
      const leaves = this.#isFree(end.leaves, on) ? on : end.leaves;
      return { pin: end.leaves, leaves, mouths: this.#mouths({ ...end, leaves }) };
    });
    if (!from.mouths.size || !to.mouths.size) return null;
    // Nothing leads out of such a room. So a wire that would have to leave one needn't look everywhere again.
    const isIn = (room, { mouths }) => [...mouths.keys()].every((run) => room[run]);
    const isOut = (room, { mouths }) => ![...mouths.keys()].some((run) => room[run]);
    if (this.#rooms.some((room) => (isIn(room, from) && isOut(room, to)) || (isOut(room, from) && isIn(room, to)))) return null;
    const isTurned = to.mouths.size < from.mouths.size; // out of a corner it is found sooner than into one
    const [start, goal] = isTurned ? [to, from] : [from, to];
    const [x, y, z] = [goal.leaves.x - this.x0, goal.leaves.y / step, goal.leaves.z - this.z0];
    const costs = new Float64Array(low.length).fill(Infinity);
    const heights = new Int32Array(low.length);
    const before = new Int32Array(low.length);
    const done = new Uint8Array(low.length);
    const shelves = []; // runs to go on from, by how long the whole way would be at least, in steps of 0.25 mm
    let now = 0;
    const reach = (run, height, cost, from) => {
      if (cost >= costs[run]) return;
      costs[run] = cost;
      heights[run] = height;
      before[run] = from;
      const v = Math.floor(square[run] / wide);
      const far = Math.sqrt((square[run] - v * wide - x) ** 2 + (v - z) ** 2 + ((height - y) * step) ** 2);
      const shelf = Math.floor(4 * (cost + HURRY * far));
      (shelves[shelf] ??= []).push(run);
      if (shelf < now) now = shelf; // it comes nearer: that goes first
    };
    for (const [run, { height, cost }] of start.mouths) reach(run, height, cost, -1);
    for (now = 0; now < shelves.length; now++) while (shelves[now]?.length) {
      const run = shelves[now].pop();
      const cost = costs[run];
      if (done[run]) continue;
      done[run] = 1;
      if (goal.mouths.has(run)) {
        const line = [goal.pin.clone(), goal.leaves.clone(), goal.mouths.get(run).to];
        let r = run;
        for (; before[r] >= 0; r = before[r]) line.push(this.#at(square[r], heights[r]), this.#at(square[before[r]], heights[r])); // before it went aside, it went up or down
        line.push(this.#at(square[r], heights[r]), start.leaves.clone(), start.pin.clone());
        return isTurned ? line : line.reverse();
      }
      const height = heights[run];
      const v = Math.floor(square[run] / wide);
      const u = square[run] - v * wide;
      let price = 1; // of a mm: more, the closer other things are
      for (let n = 0; n < 8; n++) if (u + NEXT_X[n] < 0 || v + NEXT_Z[n] < 0 || u + NEXT_X[n] >= wide || v + NEXT_Z[n] >= deep || solid[(square[run] + NEXT_Z[n] * wide + NEXT_X[n]) * high + height]) price += 0.1;
      for (let n = 0; n < 8; n++) {
        const du = NEXT_X[n];
        const dv = NEXT_Z[n];
        if (u + du < 0 || v + dv < 0 || u + du >= wide || v + dv >= deep) continue;
        const next = (v + dv) * wide + u + du;
        for (let r = first[next]; r < first[next + 1]; r++) {
          if (done[r] || costs[r] <= cost + 1) continue; // there is no shorter way to it from here
          const least = Math.max(low[run], low[r]);
          const most = Math.min(top[run], top[r]);
          if (least > most) continue;
          const spare = Math.min(1 / step, (most - least) >> 1);
          let h = Math.max(least + spare, Math.min(most - spare, height));
          for (let k = 1; busy[next * high + h] && k <= 2 / step; k++) h = h + k <= most && !busy[next * high + h + k] ? h + k : h - k >= least && !busy[next * high + h - k] ? h - k : h; // over or under other wires
          if (du && dv && (solid[(v * wide + u + du) * high + h] || solid[((v + dv) * wide + u) * high + h])) continue; // it would cut a corner
          reach(r, h, cost + price * Math.sqrt(du * du + dv * dv + ((h - height) * step) ** 2) + (busy[next * high + h] ? 1.5 : 0), run);
        }
      }
    }
    this.#rooms.push(done);
    return null;
  }

  // Makes a line as short and as round as the air around it allows. First it is held at few points, so that long bends are gone soon, then at more. Each point moves to the middle between its
  // neighbours, and in the end to where the wire bends least.
  #round(line) {
    if (!line) return null;
    const [first, last] = [line.shift(), line.pop()]; // the line leaves them as it is told
    for (const long of [4, 2, 1]) {
      const held = [line[0]];
      for (let i = 0, next; i < line.length - 1; i = next) {
        for (next = i + 1; next + 1 < line.length && line[i].distanceTo(line[next + 1]) <= long && this.#isFree(line[i], line[next + 1]); ) next++;
        const n = Math.max(1, Math.round(line[i].distanceTo(line[next]) / long));
        for (let k = 1; k <= n; k++) held.push(line[i].clone().lerp(line[next], k / n));
      }
      line = held;
      const roomy = line.map((p, i) => long > 1 && i > 0 && this.#isFree(line[i - 1], p, 1)); // that stays so, but in the end it may cut corners
      for (let round = 0; round < 4; round++) for (let i = 1; i < line.length - 1; i++) {
        HERE.addVectors(line[i - 1], line[i + 1]).multiplyScalar(0.5);
        if (HERE.distanceToSquared(line[i]) < 0.0025 || (long > 1 && this.#isBusy(HERE) && !this.#isBusy(line[i]))) continue;
        if (this.#isFree(line[i - 1], HERE, +roomy[i]) && this.#isFree(HERE, line[i + 1], +roomy[i + 1])) line[i].copy(HERE);
      }
    }
    line = [first, ...line, last].filter((p, i, all) => !i || !p.equals(all[i - 1]));
    for (let round = 0; round < BENDS; round++) for (let i = 2; i < line.length - 2; i++) {
      HERE.addVectors(line[i - 1], line[i + 1]).multiplyScalar(4).sub(line[i - 2]).sub(line[i + 2]).divideScalar(6);
      if (HERE.distanceToSquared(line[i]) > 0.0004 && this.#isFree(line[i - 1], HERE) && this.#isFree(HERE, line[i + 1])) line[i].copy(HERE);
    }
    return line;
  }
}
const tidy = (n) => (Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : n);

// Does the way from p to q go through a block? p and q: [x, height, z], block: [left, far, low, right, near, high]
function isThrough(p, q, [left, far, low, right, near, high]) {
  let [from, to] = [0, 1];
  for (const [a, b, least, most] of [[p[0], q[0], left, right], [p[1], q[1], low, high], [p[2], q[2], far, near]]) {
    if (a === b && (a <= least || a >= most)) return false;
    if (a === b) continue;
    const [s, t] = [(least - a) / (b - a), (most - a) / (b - a)];
    [from, to] = [Math.max(from, Math.min(s, t)), Math.min(to, Math.max(s, t))];
  }
  return from < to;
}

// Does it go through a triangle? m: x, height, z of one corner after the other, the first of them at i
function isCut(p, q, m, i) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const dz = q[2] - p[2];
  const ax = m[i] - p[0];
  const ay = m[i + 1] - p[1];
  const az = m[i + 2] - p[2];
  const bx = m[i + 3] - p[0];
  const by = m[i + 4] - p[1];
  const bz = m[i + 5] - p[2];
  const cx = m[i + 6] - p[0];
  const cy = m[i + 7] - p[1];
  const cz = m[i + 8] - p[2];
  // on which side it passes each edge
  const u = dx * (by * cz - bz * cy) + dy * (bz * cx - bx * cz) + dz * (bx * cy - by * cx);
  const v = dx * (cy * az - cz * ay) + dy * (cz * ax - cx * az) + dz * (cx * ay - cy * ax);
  const w = dx * (ay * bz - az * by) + dy * (az * bx - ax * bz) + dz * (ax * by - ay * bx);
  if (Math.min(u, v, w) < 0 && Math.max(u, v, w) > 0) return false;
  const share = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / (u + v + w); // of the way, up to where it goes through
  return share >= 0 && share <= 1; // it is no number if the way runs along the triangle
}

// ---- Tubes ---------------------------------------------------------------------------------

const SIDES = 16;

// The skin of a wire. With an old one it only moves the corners of that, so a wire that moves leaves no garbage behind. dashed: has it gaps
function tube(curve, r, old, dashed) {
  const rings = old?.userData.rings ?? (curve instanceof Way && curve.points.length > 24 ? curve.points.length - 1 : Math.min(110, Math.max(24, Math.round(curve.getLength() / 1.5))));
  const skin = old ?? new BufferGeometry().setAttribute('position', new Float32BufferAttribute(3 * SIDES * (rings + 1), 3)).setAttribute('normal', new Float32BufferAttribute(3 * SIDES * (rings + 1), 3));
  const { position, normal } = skin.attributes;
  BESIDE.set(0, 0, 0);
  curve.getPoint(0, HERE);
  for (let i = 0, at = 0; i <= rings; i++) {
    curve.getPoint(Math.min(1, (i + 0.5) / rings), AHEAD);
    ACROSS.subVectors(AHEAD, i ? curve.getPoint((i - 0.5) / rings, HERE) : HERE).normalize(); // the way it goes here
    if (!i) BESIDE.set(Math.abs(ACROSS.x) < 0.7 ? 1 : 0, 0, Math.abs(ACROSS.x) < 0.7 ? 0 : 1);
    BESIDE.addScaledVector(ACROSS, -BESIDE.dot(ACROSS)).normalize(); // turns no more than the wire bends
    ACROSS.cross(BESIDE);
    curve.getPoint(i / rings, HERE);
    for (let k = 0; k < SIDES; k++, at++) {
      const [c, s] = [Math.cos((2 * Math.PI * k) / SIDES), Math.sin((2 * Math.PI * k) / SIDES)];
      const [x, y, z] = [c * BESIDE.x + s * ACROSS.x, c * BESIDE.y + s * ACROSS.y, c * BESIDE.z + s * ACROSS.z];
      normal.setXYZ(at, x, y, z);
      position.setXYZ(at, HERE.x + r * x, HERE.y + r * y, HERE.z + r * z);
    }
  }
  position.needsUpdate = normal.needsUpdate = true;
  if (!old) {
    skin.setIndex(Array.from({ length: rings * SIDES }, (_, i) => (dashed && i % (4 * SIDES) >= 2 * SIDES ? [0, 0, 0, 0, 0, 0] : ((next) => [i, next, i + SIDES, next, next + SIDES, i + SIDES])(i % SIDES === SIDES - 1 ? i + 1 - SIDES : i + 1))).flat());
    Object.assign(skin.userData, { rings, r });
  }
  skin.computeBoundingSphere();
  return skin;
}

// Flat rings from one radius to another, as one shape that shows from both sides. size: half of what a ring goes around, if that is more than a point. Then it has straight sides.
function rings(places, from, to) {
  const apart = (n, by) => n + Math.sign(Math.round(1000 * n)) * by; // where a ring ends, n is only nearly 0
  return mergeGeometries(places.map(({ stand, size }) => {
    const ring = new LatheGeometry([to, from, to].map((r) => new Vector2(r, 0)), 40);
    const { position } = ring.attributes;
    if (size) for (let i = 0; i < position.count; i++) position.setXYZ(i, apart(position.getX(i), size.x), 0, apart(position.getZ(i), size.z));
    return ring.applyMatrix4(stand);
  }));
}

// ---- Check my build ------------------------------------------------------------------------

// What the agent is asked. about: from forAgent(), soFar: from soFar(), because the plan that an agent reads doesn't say into which holes the wires go
const checkOf = (about, soFar, { photo, plan }) => `Check my build against the wiring plan. ${about}

- ${photo.name} is my photo.
- ${plan.name} is the plan at this step in 3D, from straight above. The outline marks this step, and what comes later isn\u2019t in it.

What has to be there by now: ${soFar}.

Follow skill:schematic-to-breadboard/photo. I\u2019m waiting at the bench, so look at a few enlarged pieces at most, and then tell me what you have. Begin with this step, then go through everything before it. Say what looks off, in which hole it is and where it belongs, and how certain you are. Name what you can\u2019t see for certain, such as hidden legs and wires, colour bands, or a hole that the angle could shift, and ask me for another photo if it matters. This is only advice: a photo can\u2019t show that it is safe to switch on, so don\u2019t say that it is. If you can\u2019t open the pictures, tell me.`;

const NO_CAMERA = { NotAllowedError: 'The browser has no permission to use the camera.', NotFoundError: 'This computer has no camera.', NotReadableError: 'Another program is using the camera.' };

// A place for a photo: a file, or one from the camera. That of a phone has an app of its own. The one of a computer is on only until the photo is taken, or the user goes back or closes the dialog or the page.
// name: of the file, without its ending. taken(photo): the File, or null as long as there is none
function photoBox(dialog, name, taken) {
  const box = h('div.photo-box');
  let stream = null; // of the camera, while it is on
  let turn = 0; // what was asked for before the last press comes too late
  const off = (some) => some?.getTracks().forEach((track) => track.stop());
  const clear = () => {
    turn++;
    off(stream);
    stream = null;
    for (const { src } of box.querySelectorAll('img')) URL.revokeObjectURL(src);
  };
  const show = (...what) => {
    fill(box, ...what);
    box.querySelector('button:enabled')?.focus(); // the one that was pressed is gone, and without the focus in here the arrow keys would go on to another step
  };

  const begin = () => {
    clear();
    taken(null);
    const isTouch = matchMedia('(pointer: coarse)').matches;
    show(
      icon('image', 28),
      h('p', 'Take it from straight above, so near that the numbers of the holes can be read.'),
      h('div', button('Choose a photo', () => pick(), { autofocus: true }), isTouch ? button('Take a photo', () => pick('environment')) : navigator.mediaDevices?.getUserMedia && button('Use the camera', () => attempt(film))),
      !isTouch && h('p', 'Or drop one here.'),
    );
  };

  // capture: with the camera of a phone
  const pick = (capture) => h('input', { type: 'file', accept: 'image/*', capture, onchange: ({ target }) => attempt(() => take(target.files[0])) }).click();

  const take = async (file) => {
    if (!file) return;
    clear();
    const now = turn;
    const photo = new File([file], `${name}${file.name.match(/\.\w+$/)?.[0].toLowerCase() ?? '.jpg'}`, { type: file.type });
    const picture = h('img', { src: URL.createObjectURL(photo), alt: 'Your photo' });
    const isPicture = await picture.decode().then(() => true, () => false);
    if (!isPicture || now !== turn) URL.revokeObjectURL(picture.src);
    if (now !== turn) return;
    if (!isPicture) {
      begin();
      throw new Error('This browser can\u2019t read that file. Save it as .jpg or .png first.');
    }
    show(picture, h('div', button('Another photo', begin)));
    taken(photo);
  };

  const film = async () => {
    clear();
    const now = turn;
    show(h('p', 'Waiting for the camera'), h('div', button('Cancel', begin)));
    let asked;
    try {
      asked = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } });
    } catch ({ name: kind, message }) {
      if (now !== turn) return;
      begin();
      throw new Error(NO_CAMERA[kind] ?? message);
    }
    if (now !== turn) return off(asked); // nobody waits for it any more
    stream = asked;
    const shutter = button('Take the photo', () => attempt(shoot), { kind: 'primary', disabled: true });
    const video = h('video', { srcObject: stream, autoplay: true, muted: true, playsInline: true, onloadeddata: () => ((shutter.disabled = false), shutter.focus()) });
    const shoot = async () => {
      const paper = h('canvas', { width: video.videoWidth, height: video.videoHeight });
      paper.getContext('2d').drawImage(video, 0, 0);
      clear();
      await take(new File([await new Promise((done) => paper.toBlob(done, 'image/jpeg', 0.92))], 'photo.jpg', { type: 'image/jpeg' }));
    };
    show(video, h('div', shutter, button('Cancel', begin)));
  };

  const leave = () => (clear(), dialog.close());
  addEventListener('pagehide', leave);
  dialog.addEventListener('beforetoggle', clear); // at once. A busy page gets to the next one only later
  dialog.addEventListener('close', () => (clear(), removeEventListener('pagehide', leave)));
  takeDrops(dialog, h('div.drop', icon('upload', 20), 'Drop the photo'), ([file]) => attempt(() => take(file)));
  begin();
  return box;
}

// ---- Small things --------------------------------------------------------------------------

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// What somebody has in hand for these wires. A cable with a plug at each end is one thing, although it has four of them
function inHand(wires) {
  const cables = new Set(wires.map(cableOf).filter(Boolean)).size;
  const single = wires.filter((wire) => !cableOf(wire)).length;
  return [(single || !cables) && count(single, 'wire'), cables && count(cables, 'cable')].filter(Boolean).join(', ');
}
function save(name, blob) {
  const href = URL.createObjectURL(blob);
  h('a', { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}
const ifWide = (words) => h('span.wiring3d-wide', words); // a narrow pane has no room for these
const times = (mm) => mm.join(' \u00d7 ');
const short = (mm) => String(+mm.toFixed(2));
const isReady = (program) => program.isReady();
const rounded = (value, digits) => (+value.toFixed(digits) || 0).toFixed(digits); // without it, a hair below zero would be -0.00
const capital = (text) => text[0].toUpperCase() + text.slice(1);
// A sentence as a voice should say it: hole a 16, top plus rail, 100 nanofarad
const PREFIXES = { p: 'pico', n: 'nano', u: 'micro', m: 'milli' };
const spoken = (text) =>
  text
    .replace(/\b([a-j])(\d{1,2})\b/g, '$1 $2')
    .replace(/(?<=^|[\s(])\+(?=\s)/g, 'plus')
    .replace(/(?<=^|[\s(])[-\u2212](?=\s)/g, 'minus')
    .replace(/(\d)([pnum])F\b/g, (_, n, prefix) => `${n} ${PREFIXES[prefix]}farad`)
    .replace(/ \((.*?)\)/g, ', $1,')
    .replace(/,(?=[.,:])/g, '');
const volts = (v) => `${v} V`;
const said = (end) => `${pinOf(end)} of ${partOf(end)}`;

// Distance from a point to a line between two points, and how far along that is, from 0 to 1
function toSegment([x, y], [ax, ay], [bx, by]) {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return [Math.hypot(x - ax - t * dx, y - ay - t * dy), t];
}

// The name of a part, as if printed on the desk. If it is much wider than the part, the name of the chip.
function nameOnDesk([name, chip], w) {
  const px = 14;
  const size = 3.4;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `500 ${size * px}px Inter, system-ui, sans-serif`;
  ctx.font = font;
  const wide = (words) => Math.ceil(ctx.measureText(words).width / px) + 2;
  const text = chip && wide(name) > w + 12 && wide(chip) < wide(name) ? chip : name;
  const width = wide(text);
  canvas.width = width * px;
  canvas.height = size * 1.5 * px;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#8a9099';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const mesh = new Mesh(new PlaneGeometry(width, size * 1.5).rotateX(-Math.PI / 2), new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
  mesh.raycast = () => {};
  mesh.userData.light = true; // it takes up no room
  return mesh;
}

// The room around the desk, as it shows in metal and glass. A lamp has [x, y, z, width, height, how many times as bright as white paper, its colour, turned by, does its light fall off
// to one side]. The camera looks down from the front, so what lies flat shows the lamps behind the desk: those are dim, or black glass would look like fog.
const STUDIO = [
  [-5, 13, 3.5, 11, 8, 9, '#fff6ea', 0], // the key light
  [-15, 5.5, -3, 2.6, 9, 9, '#fff1e0', 0],
  [15, 5, -4, 2.2, 9, 8, '#e4edff', 0],
  [2, 4.2, -17, 16, 1.5, 7, '#f2f5ff', 0],
  [4, 6, 16, 5, 5, 1.2, '#ffffff', 0],
  [-4.5, 13, -9.5, 9, 26, 2, '#eef3ff', 0.5, true],
  [5.6, 12.4, -10.5, 2.2, 26, 1.1, '#eef3ff', 0.5, true],
];
export function makeStudio() {
  const room = new Scene();
  const sheet = (w, h, paint) => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [w, h];
    paint(canvas.getContext('2d'));
    return Object.assign(new CanvasTexture(canvas), { colorSpace: SRGBColorSpace });
  };
  const fade = (light, stops) => (stops.forEach(([at, color]) => light.addColorStop(at, color)), light);
  const walls = sheet(4, 128, (ctx) => {
    ctx.fillStyle = fade(ctx.createLinearGradient(0, 0, 0, 128), [[0, '#4a4d52'], [0.3, '#3a3c40'], [0.46, '#303135'], [0.52, '#6a6968'], [0.62, '#aaa8a4'], [0.78, '#a09e9a'], [0.92, '#5a5958'], [1, '#454547']]);
    ctx.fillRect(0, 0, 4, 128);
  });
  room.add(new Mesh(new SphereGeometry(40, 32, 24), new MeshBasicMaterial({ map: walls, side: DoubleSide })));
  for (const [x, y, z, w, h, power, tint, turn, falls] of STUDIO) {
    const cloth = sheet(64, 64, (ctx) => {
      ctx.fillStyle = falls ? fade(ctx.createLinearGradient(0, 0, 64, 0), [[0, '#ffffff'], [1, '#6a6a6a']]) : fade(ctx.createRadialGradient(32, 32, 4, 32, 32, 46), [[0, '#ffffff'], [0.6, '#d6d6d6'], [1, '#8a8a8a']]);
      ctx.fillRect(0, 0, 64, 64);
    });
    const lamp = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: cloth, color: new Color(tint).multiplyScalar(power), side: DoubleSide }));
    lamp.position.set(x, y, z);
    lamp.lookAt(0, 0, 0);
    lamp.rotateZ(turn);
    room.add(lamp);
  }
  return room;
}

// The picture so far, on a sheet right before the lens
function makeFilm() {
  const film = new Mesh(new PlaneGeometry(2, 2), new MeshBasicMaterial({ map: filmFor({ width: 1, height: 1 }), transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
  film.material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', 'vec4 mvPosition = vec4(0.0);\n  gl_Position = vec4(position.xy, 0.0, 1.0);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', ''); // it comes from the screen, so its colours are made for that already
  };
  film.frustumCulled = false;
  film.renderOrder = 1000;
  film.raycast = () => {};
  return film;
}

const filmFor = ({ width, height }) => Object.assign(new CanvasTexture({ width, height }), { isFramebufferTexture: true, generateMipmaps: false, magFilter: NearestFilter, minFilter: NearestFilter });

// A dark desk with a dot every 10 mm, which fades into the black of the page
function makeGround() {
  const sheet = (size, paint) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    paint(canvas.getContext('2d'));
    return new CanvasTexture(canvas);
  };
  const map = sheet(128, (ctx) => {
    ctx.fillStyle = '#0b0b0c';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#4a4c51';
    ctx.arc(64, 64, 5, 0, 7);
    ctx.fill();
  });
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 16;
  const alphaMap = sheet(256, (ctx) => {
    const fade = ctx.createRadialGradient(128, 128, 20, 128, 128, 128);
    fade.addColorStop(0, '#fff');
    fade.addColorStop(0.45, '#777');
    fade.addColorStop(1, '#000');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 256, 256);
  });
  const mesh = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new Surface({ map, alphaMap, transparent: true, roughness: 0.92, depthWrite: false }));
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  return mesh;
}
