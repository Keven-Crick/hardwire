// Runs one virtual board off the main thread, in step with real time.
//
// In:  load {life, bench, parts, netlist, image, files, world, driven, table}   run   pause   reset {life}   set {part, value}   drive {pin, value}   serial {bytes}
//      hear {part, sound, rate}   debug {id, action, address, count, value}   logic {id, options, waveform}   radio {profile}   page {own, path}
// Out: tick {life, circuit, radio, ...}   picture {life, part, look}   fault {life, message}   debug, logic {life, id, result or error}   page {life, status, body or error}
import { LiveCircuit } from './analog-mna.js';
import { BENCHES } from './bench.js';
import { Logic, summary, vcd } from './logic.js';
import { connect } from './parts.js';
import { getPage } from './wifi/http.js';

const SLICE_MS = 12; // longest stretch of emulation before input and output get a turn
const REST_MS = 4; // between two stretches. The shorter, the more evenly the pictures come
const PAUSE = 4e6; // ns of chip time between two pictures of a display that are sent at once

// The engine for each kind of board. Each program gets a worker of its own, so that only loads the one it needs.
const pico = async () => (await import('./pico.js')).Pico;
const ENGINES = { avr: async () => (await import('./avr.js')).Avr, rp2040: pico, rp2350: pico, esp32: async () => (await import('./esp32.js')).Esp32, ch32: async () => (await import('./ch32.js')).Ch32 };

// How each kind of chip starts over when its supply sags too far.
const restartPico = ({ mcu: { watchdog } }) => Object.assign(watchdog, { reason: 0 }).onWatchdogTrigger(); // as the watchdog does it, but the program doesn't find that as the reason
const BROWN_OUT = {
  avr: (chip) => {
    chip.cpu.reset();
    chip.cpu.data[chip.at('CPU', 'MCUSR')] = 1 << 2; // BORF, the reason
  },
  rp2040: restartPico,
  rp2350: restartPico,
  // A program made with Arduino or ESP-IDF lets the detector interrupt it. Then it prints "Brownout detector was triggered" and restarts by itself. The detector of the C6 isn't emulated.
  esp32: (chip) => {
    const { rtc } = chip;
    const { bits } = rtc.maybe('BROWN_OUT_INT_RAW');
    if (rtc.flags.wanted & bits) rtc.flags.raise(bits);
    else chip.restart(0xf);
  },
  ch32: (chip) => chip.restart('PORRSTF'),
};

let life = 0; // which start of the board this is. The page counts them, to know which one a message is from
let Chip = null; // the engine of this board
let source = null; // what was loaded, so reset can start it again
let board = null;
let parts = new Map(); // id -> part
let simModules = new Map(); // id -> loaded ES module for project-local custom I2C parts
let sent = new Map(); // id -> when its last picture was sent
let running = false;
let scheduled = false;

// Where buttons, knobs and wires from outside stand. Like real ones, they stay put when the chip restarts.
let world = new Map();
let driven = new Map(); // pin -> level, or volts
const hold = (chip, pin, value) => (typeof value === 'number' ? chip.setVolts(pin, value) : chip.drive(pin, value));

// Real time and chip time at the last moment they were in step.
let origin = { real: 0, chip: 0 };
let pace = { real: 0, chip: 0, value: 1 }; // since when it is being measured, and the last result

const seconds = () => board.nanos / 1e9;

// image: what is in the flash
function start(image) {
  finishLogic('Board restarted');
  board = null;
  const bench = BENCHES[source.bench];
  const chip = new Chip(bench, image, source.files);
  if (source.netlist) chip.circuit = new LiveCircuit(source.netlist, chip);
  const before = parts;
  parts = new Map(source.parts.map((spec) => [spec.id, connect(chip, spec, simModules.get(spec.id))]));
  const customInputs = Object.fromEntries([...parts].filter(([, part]) => part.inputs && Object.keys(part.inputs).length).map(([id, part]) => [id, part.inputs]));
  if (Object.keys(customInputs).length) postMessage({ t: 'inputs', life, inputs: customInputs });
  for (const [id, part] of parts) part.keep?.(before.get(id));
  sent = new Map();
  for (const [id, part] of parts) if (part.onpicture) part.onpicture = () => picture(id, part, chip.nanos);
  for (const [id, value] of world) parts.get(id)?.set?.(value);
  for (const [pin, level] of driven) hold(chip, pin, level);
  board = chip;
  if (profile) chip.air?.configure(...profile);
  resync();
  pace = { ...origin, value: pace.value };
  if (running) schedule(0);
}

function resync() {
  origin = { real: performance.now() / 1000, chip: seconds() };
}

const yieldTo = new MessageChannel();
yieldTo.port1.onmessage = slice;
function schedule(ms) {
  if (scheduled) return;
  scheduled = true;
  if (ms) setTimeout(slice, ms);
  else yieldTo.port2.postMessage(0);
}

function slice() {
  scheduled = false;
  if (!running || !board) return;
  const now = performance.now();
  let target = origin.chip + now / 1000 - origin.real;
  // A host that can't keep up runs the chip slower. It never tries to catch up later.
  if (target - seconds() > 0.1) {
    resync();
    target = seconds() + SLICE_MS / 1000;
  }
  try {
    board.run(target, now + SLICE_MS);
  } catch (error) {
    board.fault = `The emulator stopped: ${error.message}`;
  }
  if (capture && (board.fault || board.nanos >= capture.end)) finishLogic(board.fault);
  publish();
  if (board.fault) {
    running = false;
    postMessage({ t: 'fault', life, message: board.fault });
  } else {
    schedule(seconds() < target - 0.001 ? 0 : REST_MS);
  }
}

// A display has got a whole picture. It goes to the page at once, in the middle of a stretch, so that none is lost and none is late. If a program draws far more
// than anybody can see, the end of the stretch shows the latest one.
function picture(id, part, at) {
  if (at - sent.get(id) < PAUSE) return;
  sent.set(id, at);
  const look = part.look(at);
  if (look) postMessage({ t: 'picture', life, part: id, look }, [look.image.buffer]);
}

function publish() {
  const { pins, traffic, nanos } = board;
  const real = performance.now() / 1000;
  if (real - pace.real >= 0.5) pace = { real, chip: seconds(), value: (seconds() - pace.chip) / (real - pace.real) };

  const tick = {
    t: 'tick',
    life,
    seconds: seconds(),
    hz: board.hz,
    pace: Math.min(1, pace.value),
    baud: board.baud,
    traffic: { ...traffic },
    duty: Float32Array.from(pins, (pin) => pin.meter.take(nanos)),
    level: Uint8Array.from(pins, (pin) => pin.line),
    changes: Uint32Array.from(pins, (pin) => pin.meter.count), // so far. What happened between two ticks, the level alone can't tell
    role: Uint8Array.from(pins, (pin) => board.role(pin)),
    rhythm: {}, // only of pins that keep changing
    parts: {}, // only those with something new to show
    circuit: board.circuit?.look(nanos), // { nodes, branches, supplies, warnings }: volts, mA, how far the supplies sag (see sags() below) and what is wrong
  };
  for (const { name, meter } of pins) {
    const rhythm = meter.rhythm(nanos);
    if (rhythm) tick.rhythm[name] = rhythm;
  }
  const transfer = [];
  for (const [id, part] of parts) {
    if (part.dead || part.used === false) continue;
    const look = part.look?.(nanos);
    if (!look) continue;
    tick.parts[id] = look;
    if (look.image) transfer.push(look.image.buffer);
  }
  const chip = board;
  if (chip.circuit?.sags(parts)) chip.later(0, () => BROWN_OUT[BENCHES[source.bench].kind](chip)); // before the program does anything more
  if (board.serialOut.length) {
    tick.serial = Uint8Array.from(board.serialOut);
    board.serialOut.length = 0;
  }
  for (const bus of Object.keys(traffic)) traffic[bus] = 0;
  if (board.air) {
    const { networks, guest, echo: { count, last } } = board.air;
    tick.radio = { networks: networks.map(({ name, ip, isOwn, net }) => ({ name, ip, isOwn, lease: net.lease?.ip.join('.') })), count, last, problem: guest.problem };
  }
  postMessage(tick, transfer);
}

let profile; // of the virtual Wi-Fi: [name, passphrase, isOwn]
let capture; // what the logic analyzer records now
function finishLogic(error) {
  if (!capture) return;
  const { id, waveform, wantVcd, timer, options } = capture;
  clearTimeout(timer);
  try {
    if (error) throw new Error(error);
    const trace = capture.finish();
    const result = waveform ? trace : { ...summary(trace, options), ...(wantVcd && { vcd: vcd(trace) }) };
    const transfer = waveform ? [trace.times.buffer, trace.masks.buffer] : [];
    postMessage({ t: 'logic', life, id, result }, transfer);
  } catch (e) {
    postMessage({ t: 'logic', life, id, error: e.message });
  } finally {
    capture.detach();
    capture = null;
  }
}

// How the functions of a program go back to their callers, see calls.js. Without it a capture says less about who has called whom, and nothing else changes.
async function tableFrom(address) {
  try {
    const answer = await fetch(address, { signal: AbortSignal.timeout(5000) }); // an agent that has flashed the program waits 10 seconds at most
    return answer.ok ? new Uint32Array(await answer.arrayBuffer()) : undefined;
  } catch {
    return undefined;
  }
}

const ops = {
  logic({ id, options, waveform }) {
    try {
      if (!board || !running) throw new Error('Run the virtual board first.');
      capture = new Logic(board, source.parts, { ...options, table: source.table });
      Object.assign(capture, { id, waveform, wantVcd: !!options?.vcd, timer: setTimeout(() => finishLogic('Capture timed out; shorten window_ms'), 8000) });
    } catch (error) {
      postMessage({ t: 'logic', life, id, error: error.message });
    }
  },
  radio(data) {
    profile = data.profile;
  },
  page({ own, path }) {
    const id = life;
    const done = (result) => postMessage({ t: 'page', life: id, ...result });
    try {
      getPage(board?.air?.networks.find(n => n.isOwn === own), path, done);
    } catch (error) {
      done({ error: error.message });
    }
  },
  async load(data) {
    life = data.life;
    world = new Map(Object.entries(data.world));
    driven = data.driven;
    const { files } = data;
    if (files.wasm) files.wasm = new WebAssembly.Module(files.wasm); // once, not at every reset
    if (files.registers) files.registers = JSON.parse(new TextDecoder().decode(files.registers));
    Chip = await ENGINES[BENCHES[data.bench].kind]();
    simModules = new Map();
    for (const spec of data.parts) {
      if (!spec.sim) continue;
      if (!spec.simUrl) throw new Error(`Custom I2C sim ${spec.sim} (${spec.id}) has no session URL.`);
      try {
        simModules.set(spec.id, await import(spec.simUrl));
      } catch (error) {
        throw new Error(`Custom I2C sim ${spec.sim} (${spec.id}) could not load: ${error.message}`);
      }
    }
    source = { ...data, table: data.table && (await tableFrom(data.table)) }; // before the program begins, so that no capture has to wait for it
    start(data.image);
  },
  run() {
    running = true;
    if (!board) return;
    resync();
    pace = { ...origin, value: pace.value }; // the time it stood still doesn't count
    schedule(0);
  },
  pause() {
    finishLogic('Board paused');
    running = false;
  },
  reset(data) {
    life = data.life;
    if (source) start(board?.flash?.slice() ?? source.image); // the flash keeps what the program has stored there
  },
  set({ part, value }) {
    world.set(part, value);
    parts.get(part)?.set?.(value);
  },
  drive({ pin, value }) {
    driven.set(pin, value);
    if (board) hold(board, pin, value);
  },
  serial({ bytes }) {
    board?.serialIn(bytes);
  },
  hear({ part, sound, rate }) {
    parts.get(part)?.hear?.(sound, rate);
  },
  debug({ id, ...asked }) {
    try {
      if (!board?.debug) throw new Error('debug doesn’t work on this virtual board. Use pins, screenshot and monitor.');
      postMessage({ t: 'debug', life, id, result: board.debug(asked) });
    } catch (error) {
      postMessage({ t: 'debug', life, id, error: error.message });
    }
  },
};

// One after the other: load has to wait for its engine, and what comes after it is meant for the program that it brings.
let before = Promise.resolve();
onmessage = ({ data }) => {
  before = before.then(() => ops[data.op](data)).catch((error) => {
    running = false;
    postMessage({ t: 'fault', life, message: error.message });
  });
};
