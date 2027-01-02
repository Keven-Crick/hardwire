// A virtual board as the page sees it: the worker that runs its chip, what its parts show, and what can be done with it.
// The controls on the page and an agent's sim messages end up in the same methods.
import { api, download } from './api.js';
import { inWords, paint } from './displays.js';
import { notify } from './dom.js';
import { boardOf, circuitOf, describe, partsOf } from './plan.js';
import { SerialLog } from './serial-log.js';
import { Signals } from './signals.js';
import { BENCHES, PART_TYPES, ROLE, ROLES } from './sim/bench.js';
import { numbers } from './sim/glass.js';
import { OWN } from './sim/own-parts.js';
import { readImage } from './sim/image.js';
import { CARDPUTER_MODIFIERS, cardputerTextSteps, parseCardputerKeys } from './sim/keyboard.js';
import { takesTouch } from './sim/panels.js';
import { loadFirmware, remember, remembered, removeFirmware, saveFirmware } from './store.js';
import { wifiPanel } from './wifi-panel.js';

const LEVELS = { high: true, 1: true, true: true, low: false, 0: false, false: false, open: null };
const words = (id) => id[0].toUpperCase() + id.slice(1).replaceAll(/[_-]/g, ' ');

// What can be set on a part that only the user knows: what its outputs give. A level has no unit.
const outputsOf = ({ gives }) => Object.fromEntries(Object.entries(gives).map(([name, most]) => [name, Array.isArray(most) ? { name, min: 0, max: most[1], step: 0.01, start: most[1] / 2, unit: 'V' } : { name, min: 0, max: 1, step: 1, start: 0, unit: '' }]));

// One part: what it is, where its control stands, and what it shows.
class Part {
  look = null;
  frame = 0; // rises each time it shows something else
  canvas = null; // the picture of a display
  finger = null; // where one is on it, as a share of its width and height
  next = []; // its pictures that are still to be shown
  onsound = () => {}; // gets each piece of the sound that it makes

  // twins: are there more of its kind
  constructor(spec, value, twins) {
    this.spec = spec;
    this.id = spec.id;
    this.type = spec.sim
      ? { ...PART_TYPES[spec.type], about: `Simulated by ${spec.sim}`, inputs: {} }
      : { ...PART_TYPES[spec.type], ...(spec.gives && { inputs: outputsOf(spec) }) };
    this.name = spec.name ?? (twins || this.type.kind === 'button' ? words(spec.id) : this.type.name);
    const { inputs, start = false } = this.type;
    this.value = spec.sim && value && typeof value === 'object'
      ? { ...value }
      : inputs ? Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, value?.[name] ?? input.start])) : Array.isArray(start) ? (Array.isArray(value) ? [...value] : []) : typeof value === typeof start ? value : start;
    if (this.type.kind === 'screen') this.canvas = document.createElement('canvas');
  }

  show(look) {
    this.look = look;
    this.frame++;
    if (this.canvas) paint(this.canvas, this.spec, look);
    if (look.sound) this.onsound(look);
  }

  // Power off: nothing to see until the firmware shows something again, except on e-paper.
  blank() {
    this.look = null;
    this.next.length = 0;
    if (!this.type.stays) this.canvas?.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // For agents.
  report() {
    const { look } = this;
    if (this.type.kind === 'button' || this.type.kind === 'input') return this.value;
    if (this.type.kind === 'keyboard') return this.value.length ? this.value.join('+') : 'none';
    if (this.type.kind === 'screen') return look ? inWords(look) : 'unused';
    if (this.spec.type === 'sg90') return look ? `${look.angle}\u00b0` : 'idle';
    if (this.spec.type.endsWith('relay')) return look?.level ? 'closed' : 'open';
    if (this.spec.type === 'dc-motor') {
      if (!look) return 'COAST 0%';
      return look.mode === 'fwd' || look.mode === 'rev' ? `${look.mode.toUpperCase()} ${Math.round(look.duty * 100)}%` : `${look.mode.toUpperCase()} 0%`;
    }
    if (this.spec.type === 'drv8833') {
      if (!look) return 'idle';
      if (look.sleep) return 'SLEEP';
      const fmt = (ch) => (ch.mode === 'fwd' || ch.mode === 'rev' ? `${ch.mode.toUpperCase()} ${Math.round(ch.duty * 100)}%` : ch.mode.toUpperCase());
      return `A: ${fmt(look.a)}, B: ${fmt(look.b)}`;
    }
    if (look?.colors) {
      const colors = Array.from({ length: look.colors.length / 3 }, (_, i) => `#${look.colors.slice(i * 3, i * 3 + 3).toHex()}`);
      return new Set(colors).size > 1 ? colors : `all ${colors[0]}`;
    }
    if (look?.rgb) return look.rgb.map((level) => Math.round(level * 100));
    if (look?.sound && look.level) return `${look.hz ? `${look.hz} Hz` : 'sound without a steady pitch'}, ${Math.round(look.level * 100)}% loud`;
    if (look?.ma !== undefined) return `${Math.max(0, look.ma).toFixed(1)} mA, ${Math.round(look.level * 100)}% bright`; // an LED in a circuit
    return look?.hz ? `${look.hz} Hz` : `${Math.round((look?.level ?? 0) * 100)}%`;
  }
}

export class VirtualBoard {
  onchange = () => {}; // firmware, parts, running, fault or a control changed
  onpaint = () => {}; // its pins or parts show something new

  firmware = null; // { name, size, title? }
  fault = null; // why the program has stopped
  paused = false; // by the user, or by an agent with debug
  isHeld = false; // it was the agent
  running = false;
  tick = null; // the latest state of pins and speed
  signals = new Signals(); // what its pins show
  plan = null; // the wiring plan that its parts come from, or null for the standard bench
  parts = new Map(); // id -> Part
  missing = []; // names of the parts of the plan that nobody emulates
  netlist = null; // of the plan, for the voltages and currents
  wrong = []; // sentences about its circuit, such as that an LED gets too much current
  wired = null; // the chat's wiring.json, if it has one
  known = Promise.withResolvers(); // once we know that
  ready = null; // once what was asked for last is loaded
  coming = null; // the firmware that is on its way
  log = new SerialLog();
  need = { visible: false, busy: false };
  asked = -Infinity; // when an agent last wanted something
  loads = 0;
  asks = 0;
  worker = null; // runs the program, if there is one
  driven = new Map(); // pins that an agent holds: name -> level, or null once it has let go
  life = 0; // counts the starts of the chip. What an earlier one still had to say comes after the new one has begun
  waits = [];
  questions = new Map(); // id -> what to do with the answer of the chip, see op_debug

  constructor(id, key) {
    this.id = id;
    this.key = key; // where this browser remembers its firmware
    this.emptyKey = key.startsWith('firmware.') ? `empty.${key.slice(9)}` : `${key}.empty`;
    this.bench = BENCHES[id];
    this.type = this.bench.type ?? id; // in a wiring plan
    this.empty = !!remembered(this.emptyKey, false);
  }

  // Each program gets a new worker, and that of the last one ends. One that hangs reads no messages any more, so there is no other way to go on.
  renew() {
    this.dismiss();
    this.worker = new Worker(new URL('./sim/worker.js', import.meta.url), { type: 'module' });
    if (['esp32', 'esp32-c3', 'esp32-s3'].includes(this.bench.model) && typeof document !== 'undefined') this.panel = wifiPanel(this);
    const hear = { tick: (data) => this.ticked(data), picture: ({ part, look }) => this.show(part, look) && this.onchange(), inputs: (data) => this.applyInputs(data), fault: (data) => this.stopped(data), debug: (data) => this.answered(data), logic: (data) => this.answered(data), page: (data) => this.panel?.show(data) };
    this.worker.onmessage = ({ data }) => data.life === this.life && hear[data.t](data);
    this.worker.onerror = (event) => this.stopped({ message: `The emulator could not start: ${event.message ?? 'its script did not load'}.` });
  }

  dismiss() {
    this.panel?.remove();
    this.panel = null;
    this.worker?.terminate();
    this.worker = null;
    this.running = false;
  }

  // While there is no program, nobody needs to hear it.
  tell(message) {
    this.worker?.postMessage(message);
  }

  // Starts with what ran here last. Resolves when that is done, or when whatever was asked for since then is.
  start() {
    return (this.ready ??= this.first());
  }

  async first() {
    await this.known.promise;
    if (this.loads) return this.ready;
    const last = remembered(this.key, null);
    if (last) {
      let expected = this.loads;
      try {
        let source = last;
        if (last.stored) {
          const kept = await loadFirmware(this.key);
          if (this.loads !== expected) return this.ready;
          if (!kept.ok) throw new Error(kept.error);
          if (!kept.value?.bytes) throw new Error('the saved file is no longer in browser storage');
          const bytes = kept.value.bytes instanceof Uint8Array ? kept.value.bytes : new Uint8Array(kept.value.bytes);
          source = { name: kept.value.name ?? last.name, bytes, stored: true };
        }
        expected = this.loads + 1;
        return await this.bring(source);
      } catch (error) {
        if (this.loads !== expected) return this.ready; // a newer load replaced this restore
        const reason = (error?.message ?? String(error)).replace(/\.$/, '');
        await removeFirmware(this.key);
        if (this.loads !== expected) return this.ready;
        this.unload();
        this.stopped({ message: `Could not reload ${last.name || 'the last firmware'}: ${reason}. Flash again, drop a file, or pick a demo.` });
        return;
      }
    }
    if (this.waitsForFirmware) this.unload();
    else await this.bring(this.bench.demos[0]);
  }

  // A chat with a plan of its own, or an empty board, waits without a demo. Any other gets the demo, if there is one for this board.
  get waitsForFirmware() {
    return this.fits || this.empty || !this.bench.demos.length;
  }

  // Is the chat's plan made for this board?
  get fits() {
    return !!this.wired && boardOf(this.wired, this.type)?.type === this.type;
  }

  // source is { name, url } for a file on the server, or { name, bytes }. If it can't be used, the board goes on with what it had.
  load(source) {
    const job = this.bring(source);
    this.ready = job.catch(() => {});
    return job;
  }

  async bring(source) {
    const mine = ++this.loads;
    this.coming = source;
    try {
      const demo = this.demoOf(source);
      const raw = source.bytes ?? (await download(source.url));
      const image = readImage(source.name, raw, this.bench);
      const files = await engineFiles(this.bench);
      if (this.bench.kind === 'rp2040' && !demo) Object.assign(files, await bootrom()); // the demos don't call it
      const example = demo && JSON.parse(new TextDecoder().decode(await download(demo.plan)));
      if (example) example.parts[0].type = this.type; // the Nano runs the demos of the Uno
      if (mine !== this.loads) return; // a newer one was faster or came later
      let stored = !!source.stored;
      if (!source.url && source.bytes) {
        if (!stored) {
          const saved = await saveFirmware(this.key, { name: source.name, bytes: new Uint8Array(source.bytes) });
          if (mine !== this.loads) return;
          stored = saved.ok;
          if (!saved.ok && typeof document !== 'undefined') notify(`${source.name} is running, but could not be saved for reload: ${saved.error}`, 'error');
        }
      } else {
        await removeFirmware(this.key);
        if (mine !== this.loads) return;
      }
      const nextSource = stored && !source.stored ? { ...source, stored: true } : source;
      this.restart(source === this.source);
      if (demo && this.empty) {
        this.empty = false;
        remember(this.emptyKey, null);
      }
      this.source = nextSource;
      this.demo = demo;
      this.firmware = { name: source.name, size: image.length };
      remember(this.key, source.url ? (demo !== this.bench.demos[0] ? { name: source.name, url: source.url } : null) : stored ? { name: source.name, stored: true } : null);
      this.connect(example ?? (this.fits ? this.wired : null));
      const world = Object.fromEntries([...this.parts.values()].filter((part) => ['button', 'input', 'keyboard'].includes(part.type.kind)).map((part) => [part.id, part.value]));
      this.renew();
      const nextLife = ++this.life;
      const specs = [...this.parts.values()].map(({ spec }) =>
        spec.sim && this.session
          ? { ...spec, simUrl: `/api/wiring/sim?session=${encodeURIComponent(this.session)}&path=${encodeURIComponent(spec.sim)}&v=${nextLife}` }
          : spec,
      );
      this.tell({ op: 'load', life: nextLife, bench: this.id, parts: specs, netlist: this.netlist, image, files, world, driven: this.driven, table: this.artifact && api.unwindTable(this.artifact) });
      this.settle();
    } finally {
      if (mine === this.loads) this.coming = null;
    }
  }

  // The id of the program that runs, if the server keeps it.
  get artifact() {
    return this.source?.url?.match(/^\/api\/artifacts\/([^/?#]+)$/)?.[1];
  }

  demoOf(source) {
    return this.bench.demos.find((demo) => demo.url === source?.url) ?? null;
  }

  // The chat's parts, or those of the standard bench, without a program.
  unload() {
    this.loads++;
    this.restart();
    this.dismiss();
    this.source = this.coming = this.demo = this.firmware = null;
    remember(this.key, null);
    removeFirmware(this.key);
    this.connect(this.fits ? this.wired : null);
    this.settle();
  }

  // Lays out what is on the board itself, and the parts of a plan, or of the standard bench (unless Empty board is on). A control that was there before stays where it is.
  connect(plan) {
    const { parts: added, missing } = plan ? partsOf(plan, this.type) : { parts: this.empty ? [] : this.bench.parts, missing: [] };
    const taken = new Set(added.map((spec) => spec.id));
    const own = (OWN[this.id] ?? []).map((spec) => (taken.has(spec.id) ? { ...spec, id: `board_${spec.id}` } : spec));
    const parts = [...own, ...added];
    this.plan = plan;
    this.netlist = plan && circuitOf(plan, this.type);
    this.wrong = this.netlist?.unknown ?? [];
    this.missing = missing;
    this.screen = own.find((spec) => PART_TYPES[spec.type].kind === 'screen')?.id ?? null; // the display that is on the board
    this.parts = new Map(parts.map((spec) => [spec.id, new Part(spec, this.parts.get(spec.id)?.value, parts.filter((other) => other.type === spec.type).length > 1)]));
  }

  // Hide or restore standard bench demo parts when no wiring.json is active for this board.
  setEmpty(empty) {
    const next = !!empty;
    if (next === this.empty) return;
    this.empty = next;
    remember(this.emptyKey, next || null);
    if (!this.loads || this.fits) {
      this.onchange();
      return;
    }
    const source = this.coming ?? this.source;
    if (source && !this.demoOf(source)) {
      this.load(source).catch((error) => this.stopped(error));
    } else if (next) {
      if (this.fault) {
        this.connect(null);
        this.onchange();
      } else {
        this.unload();
      }
    } else if (this.fault) {
      this.connect(null);
      this.onchange();
    } else if (!this.waitsForFirmware) {
      this.load(this.bench.demos[0]).catch((error) => this.stopped(error));
    } else {
      this.connect(null);
      this.onchange();
    }
  }

  // The chat's wiring.json came or changed. Parts are connected with the power off, so its program starts over. A demo was only
  // there until the chat had a plan. While the file has a mistake in it, the last good plan counts.
  setWired({ wiring, problems }) {
    const before = JSON.stringify(this.wired);
    if (wiring || !problems.length) this.wired = wiring;
    this.known.resolve();
    if (!this.loads || JSON.stringify(this.wired) === before) return;
    const source = this.coming ?? this.source;
    if (source && !this.demoOf(source)) {
      if (!this.coming) this.load(source).catch((error) => this.stopped(error));
    } else if (this.waitsForFirmware) {
      if (this.fault) {
        this.connect(this.fits ? this.wired : null);
        this.onchange();
      } else {
        this.unload();
      }
    } else if (this.plan && !this.demo && !this.fault) {
      this.load(this.bench.demos[0]).catch((error) => this.stopped(error)); // the plan is gone
    }
  }

  reset() {
    this.panel?.clear();
    const { fault } = this;
    const hasCustom = [...this.parts.values()].some(({ spec }) => spec.sim);
    this.restart();
    if ((fault || hasCustom) && this.source) {
      this.onchange();
      this.load(this.source).catch((error) => this.stopped(error)); // perhaps the boot ROM can be fetched, or a custom sim file changed
      return;
    }
    this.tell({ op: 'reset', life: ++this.life });
    this.settle();
  }

  // isSame: the same program starts over because its parts changed. An agent that waits for it then goes on waiting. An agent can
  // change the wiring and flash at once, and the news about the wiring often comes last.
  restart(isSame = false) {
    if (isSame) for (const wait of this.waits) wait.until -= this.tick?.seconds ?? 0; // chip time starts at zero again
    else this.fail(new Error('The virtual board was restarted.'));
    Object.assign(this, { fault: null, paused: false, isHeld: false, tick: null, signals: new Signals() });
    for (const part of this.parts.values()) part.blank();
    this.log.clear();
  }

  setPaused(paused, isHeld = false) {
    Object.assign(this, { paused, isHeld });
    this.settle();
  }

  // A board runs only while someone needs it: it is on screen, its chat is working, or an agent just asked for it.
  keep(need) {
    Object.assign(this.need, need);
    this.settle();
  }

  settle() {
    const recent = performance.now() - this.asked < 10_000;
    const run = !!this.firmware && !this.paused && !this.fault && (this.need.visible || this.need.busy || recent);
    if (run !== this.running) {
      this.running = run;
      this.tell({ op: run ? 'run' : 'pause' });
    }
    this.onchange();
  }

  // A part has something new to show. Returns whether it is the first time. A picture waits for the next frame of the page. Of two that come close together,
  // each gets a frame, or movements would jerk. With more than that the page is behind, and the older ones are left out.
  show(id, look) {
    const part = this.parts.get(id);
    if (!part) return false; // sent before the parts changed
    const isFirst = !part.frame; // it can't wait: only then does a display of the standard bench appear on the page
    if (isFirst || !part.canvas || document.hidden) {
      this.settlePictures();
      part.show(look);
    } else {
      part.next.push(look);
      this.frame ??= requestAnimationFrame(() => this.draw());
    }
    return isFirst;
  }

  draw() {
    this.frame = null;
    for (const part of this.parts.values()) {
      part.next.splice(0, part.next.length - 2);
      if (part.next.length) part.show(part.next.shift());
      if (part.next.length) this.frame ??= requestAnimationFrame(() => this.draw());
    }
  }

  // For whoever wants to know what the displays show at this moment.
  settlePictures() {
    for (const part of this.parts.values()) {
      const last = part.next.pop();
      part.next.length = 0;
      if (last) part.show(last);
    }
  }

  ticked(tick) {
    let appeared = !this.tick;
    this.tick = tick;
    this.signals.follow(tick);
    if (tick.radio) this.panel?.update(tick.radio);
    for (const [id, look] of Object.entries(tick.parts)) appeared = this.show(id, look) || appeared;
    if (tick.serial) this.log.push(tick.serial);
    const wrong = [...(this.netlist?.unknown ?? []), ...(tick.circuit?.warnings ?? []).map(({ message }) => message)];
    if (String(wrong) !== String(this.wrong)) [this.wrong, appeared] = [wrong, true];
    this.waits = this.waits.filter((wait) => tick.seconds < wait.until || void wait.resolve());
    if (appeared) this.onchange();
    this.onpaint();
  }

  applyInputs({ inputs }) {
    for (const [id, declared] of Object.entries(inputs)) {
      const part = this.parts.get(id);
      if (!part) continue;
      part.type = { ...part.type, inputs: declared };
      const prev = part.value && typeof part.value === 'object' ? part.value : {};
      part.value = Object.fromEntries(Object.entries(declared).map(([k, cfg]) => [k, prev[k] ?? cfg.start]));
    }
    this.onchange();
  }

  stopped({ message }) {
    this.fault = message;
    this.running = false;
    this.fail(new Error(this.halted));
    this.onchange();
  }

  // For an agent: why the program doesn't go on, and what the user can do about it. Null while it runs.
  get halted() {
    return this.fault ?? (!this.paused ? null : this.isHeld ? 'It is halted. debug with the action resume lets it go on.' : 'The user has paused this virtual board.');
  }

  fail(error) {
    for (const wait of this.waits.splice(0)) wait.reject(error);
    for (const { reject } of this.questions.values()) reject(error);
    this.questions.clear();
  }

  // Resolves when the chip has run this much further.
  chipTime(ms) {
    if (this.halted) return Promise.reject(new Error(this.halted));
    return new Promise((resolve, reject) => this.waits.push({ until: (this.tick?.seconds ?? 0) + ms / 1000, resolve, reject }));
  }

  // id: a part, or one of the things that a sensor measures, such as air.humidity.
  set(id, value) {
    const [name, input] = id.split(/\.(.+)/);
    const part = this.parts.get(name);
    part.value = input ? { ...part.value, [input]: value } : value;
    this.tell({ op: 'set', part: name, value: part.value });
    this.onchange();
  }

  // Everything that can be set to a number: [name, { min, max, unit }]. An input that is wired to something gets its value from there, and an output does nothing
  // unless it is.
  get inputs() {
    const all = [...this.parts.values()].filter((part) => part.type.kind === 'input');
    return all.flatMap(({ id, type, spec }) => (type.inputs ? Object.entries(type.inputs).filter(([name]) => spec.sim || !spec.pins[name] === !spec.gives).map(([name, input]) => [`${id}.${name}`, input]) : [[id, type]]));
  }

  // Puts a finger on the picture of a display, or moves it, at a share of its width and height. null lifts it.
  touch(id, place) {
    this.parts.get(id).finger = place;
    this.tell({ op: 'set', part: id, value: place });
    this.onpaint();
  }

  // Sound for a microphone on the board, one piece after the other.
  hear(id, sound, rate) {
    this.tell({ op: 'hear', part: id, sound, rate });
  }

  // The part that the 3D view means by this id. It knows the board only as a whole, and its display is a part here.
  partFor(id) {
    return this.parts.get(this.screen && this.plan && boardOf(this.plan, this.type).id === id ? this.screen : id);
  }

  write(bytes) {
    this.tell({ op: 'serial', bytes });
  }

  close() {
    this.fail(new Error('The chat was closed.'));
    this.loads++; // a program that is still on its way comes too late
    this.dismiss();
  }

  // Pins and parts at this moment, for the 3D view.
  live() {
    if (!this.tick) return null;
    const { level, role } = this.tick;
    const { pins, meter } = this.signals;
    const board = this.screen && this.plan && boardOf(this.plan, this.type).id;
    const parts = board ? [...this.parts, [board, this.parts.get(this.screen)]] : [...this.parts];
    return {
      circuit: this.tick.circuit && { ...this.tick.circuit, ...meter }, // see worker.js. this.netlist says which net a pin is on
      pins: new Map(this.bench.pins.map((name, i) => [name, { level: level[i], duty: pins[i].duty, glow: pins[i].glow, role: ROLES[role[i]] }])),
      parts: new Map(parts.map(([id, { canvas, frame, look, type, value }]) => [id, { canvas: look && canvas, frame, angle: look?.angle, mode: look?.mode, speed: look?.speed, sleep: look?.sleep, level: look?.level ?? 0, colors: look?.colors ?? (look?.rgb && Uint8Array.from(look.rgb, (v) => v * 255)), hz: look?.hz ?? 0, pressed: type.kind === 'button' && value, value: type.kind === 'input' ? value : null }])),
    };
  }

  // ---- For agents: the sim_ops of the contract ---------------------------------------------

  async perform(op, args) {
    if (op !== 'load') {
      await this.start();
      // The demo is for the user. An agent would take it for a program that somebody has flashed.
      const isDemo = !!this.demo && this.demo === this.bench.demos[0];
      if (!this.firmware || isDemo) {
        const idle = this.fault ?? `Nothing runs on this board yet${isDemo ? ', except for the demo that the page shows at first' : ''}. Build the project and flash it to sim:${this.id}.`;
        if (op === 'pins') return { idle }; // what its pins are for is an answer by itself
        throw new Error(idle);
      }
    }
    this.asked = performance.now();
    setTimeout(() => this.settle(), 10_100);
    this.settle();
    this.settlePictures();
    return (await this[`op_${op}`](args)) ?? {};
  }

  async op_load({ url, name }) {
    await this.load({ name, url });
    // Long enough to see an image that can't start. On a busy computer the chip may take very long for it, and the agent only waits 10 seconds.
    await Promise.race([this.chipTime(250), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }

  op_reset() {
    this.reset();
  }

  op_serial_read({ since }) {
    const { data, next } = this.log.since(since);
    return { data: data.toBase64(), next, ...(this.halted && { stopped: this.halted }) };
  }

  op_serial_write({ data }) {
    this.write(Uint8Array.fromBase64(data));
  }

  // Records what its pins do from now on. waveform: every edge, for the page. An agent gets a summary. Either way the answer names the program that did it: the user
  // can choose another one here than an agent has flashed.
  async op_logic(options, waveform = false) {
    if (!this.running || !this.worker) throw new Error(this.halted || 'Run the virtual board first.');
    const { artifact } = this;
    const id = ++this.asks;
    const answer = new Promise((resolve, reject) => this.questions.set(id, { resolve, reject }));
    this.tell({ op: 'logic', id, options, waveform });
    return { ...(await answer), artifact };
  }

  // Stops the processor, lets it go on, or looks inside. What it shows of a running chip is one moment.
  async op_debug({ action, ...more }) {
    if (action === 'halt' || action === 'resume') {
      this.setPaused(action === 'halt', action === 'halt');
      return { halted: action === 'halt' };
    }
    if (this.fault) throw new Error(this.fault);
    const id = ++this.asks;
    const answer = new Promise((resolve, reject) => this.questions.set(id, { resolve, reject }));
    this.tell({ op: 'debug', id, action, ...more });
    return answer;
  }

  answered({ id, result, error }) {
    const { resolve, reject } = this.questions.get(id) ?? {};
    this.questions.delete(id);
    if (error) reject?.(new Error(error));
    else resolve?.(result);
  }

  // Agents may write a or A.
  find(name, ...kinds) {
    return [...this.parts.values()].find((part) => part.id.toLowerCase() === name.toLowerCase() && kinds.includes(part.type.kind));
  }
  names(...kinds) {
    return [...this.parts.values()].filter((part) => kinds.includes(part.type.kind)).map((part) => part.id);
  }

  async op_press({ part: name, ms = 100, at, to = at }) {
    if (at) return this.drag(name, ms, at, to);
    const [head, keySpec] = name.split(/\.(.+)/);
    const kbd = this.find(head, 'keyboard');
    if (kbd) {
      if (!keySpec) throw new Error(`Say which key to press on ${kbd.id}, such as ${kbd.id}.a, ${kbd.id}.enter or ${kbd.id}.shift+a (or set ${kbd.id}.type to text).`);
      const keys = parseCardputerKeys(keySpec);
      if (!keys.length) throw new Error(`Say which key to press on ${kbd.id}.`);
      const before = [...kbd.value];
      const next = [...new Set([...before, ...keys])];
      const modsOnly = [...new Set([...before, ...keys.filter((k) => CARDPUTER_MODIFIERS.has(k))])];
      const hasNewMods = modsOnly.length > before.length && modsOnly.length < next.length;
      try {
        // Press modifiers before keys and lift keys before modifiers so a mid-scan split never drops a modifier.
        if (hasNewMods) {
          this.set(kbd.id, modsOnly);
          await this.chipTime(15);
        }
        this.set(kbd.id, next);
        await this.chipTime(ms);
        if (hasNewMods) {
          this.set(kbd.id, modsOnly);
          await this.chipTime(15);
        }
      } finally {
        this.set(kbd.id, before);
      }
      return;
    }
    const part = this.find(name, 'button');
    if (!part && this.find(name, 'screen')) throw new Error(`${name} is a display. To touch it, say where: at, as [x, y] in pixels of its picture.`);
    if (!part) throw new Error(`There is no button ${name}. This board has ${[...this.names('button'), ...this.names('keyboard').map((k) => `${k}.<key>`)].join(', ') || 'none'}.`);
    this.set(part.id, true);
    try {
      await this.chipTime(ms);
    } finally {
      this.set(part.id, false);
    }
  }

  // A finger on a display, from one pixel of its picture to another.
  async drag(name, ms, from, to) {
    const part = this.find(name, 'screen');
    if (!part || !takesTouch(part.spec)) {
      const others = [...this.parts.values()].filter((other) => other.type.kind === 'screen' && takesTouch(other.spec)).map((other) => other.id);
      throw new Error(`There is no display ${name} with a touch panel that is wired up. This board has ${others.join(', ') || 'none'}.`);
    }
    const [w, h] = part.look ? [part.look.w, part.look.h] : numbers(part.spec.size); // before a program draws, nothing has turned the picture
    for (const [x, y] of [from, to]) if (x >= w || y >= h) throw new Error(`[${x}, ${y}] is outside of the picture. ${part.id} has ${w}x${h} pixels.`);
    const place = (share) => [w, h].map((size, i) => (from[i] + (to[i] - from[i]) * share + 0.5) / size);
    const start = this.tick?.seconds ?? 0;
    try {
      for (let share = 0; share < 1; share = ((this.tick.seconds - start) * 1000) / ms) {
        this.touch(part.id, place(share));
        await this.chipTime(10); // as often as a touch panel looks
      }
      this.touch(part.id, place(1));
      await this.chipTime(20);
    } finally {
      this.touch(part.id, null);
    }
  }

  async op_set({ part: name, value }) {
    const [head, sub] = name.split(/\.(.+)/);
    const kbd = this.find(head, 'keyboard');
    if (kbd) {
      if (sub?.toLowerCase() === 'type') {
        if (typeof value !== 'string') throw new Error(`${kbd.id}.type takes a text string, not ${value}.`);
        const steps = cardputerTextSteps(value);
        if (steps.length > 64) throw new Error(`${kbd.id}.type takes at most 64 characters at a time.`);
        try {
          for (const chord of steps) {
            const mods = chord.filter((k) => CARDPUTER_MODIFIERS.has(k));
            const hasMods = mods.length > 0 && mods.length < chord.length;
            if (hasMods) {
              this.set(kbd.id, mods);
              await this.chipTime(15);
            }
            this.set(kbd.id, chord);
            await this.chipTime(45);
            if (hasMods) {
              this.set(kbd.id, mods);
              await this.chipTime(15);
            }
            this.set(kbd.id, []);
            await this.chipTime(45);
          }
        } finally {
          this.set(kbd.id, []);
        }
        return;
      }
      if (sub) {
        const keys = parseCardputerKeys(sub);
        const level = LEVELS[String(value).toLowerCase()];
        if (typeof level !== 'boolean') throw new Error(`${kbd.id}.${sub} takes true or false, not ${value}.`);
        const next = new Set(kbd.value);
        for (const k of keys) if (level) next.add(k); else next.delete(k);
        return this.set(kbd.id, [...next]);
      }
      const keys = value === false || value === '' || String(value).toLowerCase() === 'none' ? [] : parseCardputerKeys(value);
      return this.set(kbd.id, keys);
    }
    const wish = name.toLowerCase();
    const those = this.inputs.filter(([other]) => other.toLowerCase().startsWith(`${wish}.`)); // the part, instead of the one thing that can be set on it
    const [id, input] = this.inputs.find(([other]) => other.toLowerCase() === wish) ?? (those.length === 1 ? those[0] : []);
    if (input) {
      const { min, max, step = 1, unit, labels } = input;
      const byLabel = typeof value === 'string' && labels ? labels.findIndex((item) => item.toLowerCase() === value.trim().toLowerCase()) : -1;
      const num = byLabel >= 0 ? min + byLabel * step : value;
      if (typeof num === 'boolean' || String(num).trim() === '' || !(+num >= min && +num <= max)) {
        const hint = labels ? ` (${labels.join(', ')})` : unit ? ` (${unit})` : '';
        throw new Error(`${id} takes a number from ${min} to ${max}${hint}, not ${value}.`);
      }
      return this.set(id, +num);
    }
    const part = this.find(name, 'button');
    const level = LEVELS[String(value).toLowerCase()];
    if (part) {
      if (typeof level !== 'boolean') throw new Error(`${part.id} takes true or false, not ${value}.`);
      return this.set(part.id, level);
    }
    const pin = this.bench.pins.find((other) => other.toLowerCase() === name.toLowerCase());
    if (!pin) throw new Error(`There is no input ${name}. Use ${[...this.inputs.map(([other]) => other), ...this.names('button'), ...this.names('keyboard'), 'a pin such as ' + this.bench.pins[4]].join(', ')}.`);
    const [, volts] = String(value).match(/^(\d*\.?\d+) ?v$/i) ?? [];
    if (level === undefined && !(+volts <= this.bench.volts)) throw new Error(`A pin takes high, low, open, or a voltage up to ${this.bench.volts}V, such as 1.2V, not ${value}.`);
    this.driven.set(pin, volts ? +volts : level);
    this.tell({ op: 'drive', pin, value: this.driven.get(pin) });
  }

  // Only what is in use. A pin isn't if it still listens as after a reset, no part is wired to it, and it is low, or high only because of a
  // display that the program doesn't use. The levels on a bus are not emulated, and an analog input has none.
  async op_pins() {
    if (!this.tick) await this.chipTime(20);
    const { role, level, rhythm } = this.tick;
    const all = [...this.parts.values()].filter((part) => part.type.kind !== 'chip');
    const { true: unused = [], false: parts = [] } = Object.groupBy(all, (part) => !!part.spec.quiet && !part.look);
    const [wired, spare] = [parts, unused].map((some) => new Set(some.flatMap((part) => Object.values(part.spec.pins))));
    const isIdle = (name, i) => (role[i] === ROLE.input || role[i] === ROLE['pull-down']) && !wired.has(name) && (!level[i] || spare.has(name));
    const hasLevel = (i) => ![ROLE.i2c, ROLE.spi, ROLE.uart, ROLE.i2s, ROLE.adc].includes(role[i]);
    return {
      pins: this.bench.pins.flatMap((name, i) => (isIdle(name, i) ? [] : { name, mode: ROLES[role[i]], ...(hasLevel(i) && { value: rhythm[name] ?? level[i] }) })),
      parts: parts.map((part) => ({ name: part.id, kind: part.type.name, value: part.report(), pins: part.spec.pins, about: [describe(part.spec), part.type.about].filter(Boolean).join('. ') })),
      ...(unused.length && { unused: unused.map((part) => part.id) }),
      ...(this.missing.length && { not_emulated: this.missing }),
      ...(this.wrong.length && { warnings: this.wrong }),
    };
  }

  // The displays in use, one below the other, enlarged so that a model can read them.
  async op_screenshot() {
    const screens = [...this.parts.values()].filter((part) => part.canvas && part.look);
    const shots = screens.map(({ canvas }) => ({ canvas, k: Math.max(1, Math.floor(512 / canvas.width)) }));
    if (!shots.length) throw new Error('The firmware has not used a display yet. pins shows the lamps.');
    const gap = 12;
    const w = Math.max(...shots.map(({ canvas, k }) => canvas.width * k));
    const h = shots.reduce((sum, { canvas, k }) => sum + canvas.height * k + gap, -gap);
    const sheet = new OffscreenCanvas(w, h);
    const context = sheet.getContext('2d');
    context.imageSmoothingEnabled = false;
    let y = 0;
    for (const { canvas, k } of shots) {
      context.drawImage(canvas, 0, y, canvas.width * k, canvas.height * k);
      y += canvas.height * k + gap;
    }
    const png = await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer();
    return { png: new Uint8Array(png).toBase64(), w, h, screens: Object.fromEntries(screens.map((part) => [part.id, part.report()])) };
  }
}

// What an engine needs besides the program: its processor core, the boot ROM of the chip, its registers. Each file is fetched once.
const fetched = new Map();
async function engineFiles({ engine = {} }) {
  const files = await Promise.all(
    Object.entries(engine).map(async ([name, url]) => {
      if (!fetched.has(url)) fetched.set(url, download(url));
      try {
        return [name, await fetched.get(url)];
      } catch (error) {
        fetched.delete(url); // the next one tries again
        throw error;
      }
    }),
  );
  return Object.fromEntries(files);
}

// The boot ROM of the RP2040, which most of its programs call. The server gets it from Raspberry Pi the first time. If it can't, the
// others still run, and the next one that is loaded asks again.
let romBytes = null;
async function bootrom() {
  try {
    romBytes ??= await download('/api/bootrom/rp2040');
    return { bytes: romBytes };
  } catch (error) {
    return { error: error.message };
  }
}
