// The analog side of a virtual board: the voltage on each net of a wiring plan, and the current through each of its parts.
//
// This is modified nodal analysis, as in SPICE. The unknowns are the voltage of each net and the current that each supply gives. At one moment every part is a
// conductance with a source of current beside it, and adds both to a matrix: a resistor only the first, a capacitor what follows from the voltage that it had a step
// ago (backward Euler), an LED the tangent to its curve (Newton-Raphson), a pin of the chip its resistance to the supply or to ground. Gaussian elimination does the rest.
//
//   const { pins, volts } = BENCHES.uno;
//   const circuit = new AnalogCircuit(netlistOf(new Circuit(plan), { board: 'mcu', pins, volts }));
//   circuit.set('knob', 25);       // moves a control, in the units of PART_TYPES in bench.js
//   circuit.drive('D9', true);     // a pin of the chip: true, false, 'up' or 'down' for the resistor in the chip, or null while it only listens
//   circuit.solve(0.001);          // a millisecond later. Without a number: once everything has settled
//   -> { nodes: { 'r1:2': { v } }, branches: { led: { v, i_ma, pins, brightness, warnings } }, warnings: [{ code, part, message }] }
//
// `pins` of a branch says how many mA go into each pin of the part. v is the voltage across a part with two of them. Supplies and pins of the chip are among the branches too, as
// 'mcu:5V' and 'mcu:D9', with the mA that they give. solve() returns the same object each time, with new numbers in it.
//
// LiveCircuit does this for a board that runs, in the time of its chip.
//
// All of that is calculated, from ideal parts and supplies that keep their voltage. How far a supply sags when a motor starts can't be: no plan says what is inside the supply, and often not
// what the motor takes. sags() in LiveCircuit estimates it, from what the supply is rated for, and the report has that apart from the rest, as
// supplies: { 'mcu:5V': { full, share, v } }. full: its volts. share: how much of them is left. v: how many volts that are, or null if nobody can say. The calculated voltages stay as they are.
//
// The file imports nothing: the emulator's worker loads it, and Firefox can't load netlist.js there because of its JSON module. So the page makes the netlist and sends it.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const GMIN = 1e-12; // siemens from each net to ground: 1e12 ohms. A net that nothing holds gets 0 V by it, instead of having no answer
const CLOSED = 0.01; // ohms of a closed contact, as in wiring.py, of a knob at its end, and inside a capacitor. Nothing in here has less: beside a larger conductance, GMIN would
// drown in the rounding errors
const PIN = 35; // ohms of a pin that is high or low. An ATmega328P loses 0.8 V at most while it gives 20 mA, and that would be 40
const PULL = 45e3; // ohms of a pull-up or a pull-down in the chip. ESP32: 45k, ATmega: 20k to 50k, RP2040: 50k to 80k
const SHORT = 3; // amps. The strongest supply in parts.json gives 2.5
const AWAKE = 2; // volts that a sensor with a chip in it needs

// ---- LEDs ------------------------------------------------------------------------------------

// An LED is a diode with a resistance in series: volts = THERMAL * ln(amps / leak + 1) + SERIES * amps. `leak` follows from the colour.
const THERMAL = 2 * 0.02585; // volts at 27 degrees, with an emission coefficient of 2
const SERIES = 15; // ohms
const LEDS = { red: 1.8, orange: 2, yellow: 2, green: 2.2, blue: 3.1, white: 3.1 }; // volts at 10 mA
const RGB = { R: LEDS.red, G: LEDS.blue, B: LEDS.blue }; // the green one in an RGB LED is made like the blue one
const RATED = 0.01; // amps at which an LED counts as fully on: that is 1. The light grows with the current. Data sheets give it at 20 mA, but the LEDs of today are bright long before that
const TOO_MUCH = 0.025; // amps

class Curve {
  constructor(volts) {
    this.leak = 0.01 * Math.exp((0.01 * SERIES - volts) / THERMAL);
    this.start = Math.log((SERIES * this.leak) / THERMAL);
  }

  // The equation above can't be solved for the amps, but with u = SERIES * (amps + leak) / THERMAL it becomes u + ln(u) = y. In that form nothing overflows, however many volts
  // there are, and a few steps of Newton's method find u to the last digit.
  at(volts) {
    const y = volts / THERMAL + this.start;
    let u = y > 1 ? y - Math.log(y) : Math.exp(y);
    for (let i = 0; u > 0 && i < 6; i++) u *= (1 + y - Math.log(u)) / (1 + u);
    return u;
  }
}

// ---- Parts -----------------------------------------------------------------------------------

// Between two nets: amps = siemens * volts + shift, with the volts from a to b.
class Branch {
  siemens = 0;
  shift = 0;
  farads = 0; // of a capacitor, and the volts that it holds
  held = 0;
  curve = null; // of an LED
  supply = null; // of a sensor with a chip in it: the nets that it gets its power from, and what it gives
  gives = 0;

  constructor(from, to, a, b) {
    Object.assign(this, { from, to, a, b });
  }

  set ohms(value) {
    this.siemens = 1 / Math.max(value, CLOSED);
  }
}

const OHMS = { '': 1, r: 1, k: 1e3, m: 1e6 }; // as ohms() in wiring.py
const FARADS = { pf: 1e-12, nf: 1e-9, uf: 1e-6, mf: 1e-3, f: 1, p: 1e-12, n: 1e-9, u: 1e-6 };

function read({ id, value }, units, what) {
  const [, number, unit = ''] = String(value).match(/^(\d+(?:\.\d+)?)([a-z]{0,2})$/i) ?? [];
  const size = number * units[unit.toLowerCase()];
  if (!(size > 0)) throw new RangeError(`${id}: ${value} is not ${what}`);
  return size;
}
const ohmsOf = (part) => read(part, OHMS, 'a resistance, such as 220 or 4.7k. One of 0 ohms is a wire');
const faradsOf = (part) => read(part, FARADS, 'a capacitance, such as 100nF or 10uF');

const share = (percent) => Math.min(Math.max(percent, 0), 100) / 100;

// A chip that gives a voltage, through some resistance, as long as it has power.
function sensor(join, ohms, toVolts, start) {
  const out = join('OUT', 'GND');
  out.ohms = ohms;
  out.supply = [join('VCC', 'GND').a, out.b];
  return (value = start) => (out.gives = toVolts(value));
}

// What each type of part consists of. join(from, to) puts a branch between two of its pins. Whoever has a control returns what moves it, and that without a value puts it where it is at
// the start. Types, pins and settings are those of parts.json.
const PARTS = {
  resistor: (part, join) => void (join('1', '2').ohms = ohmsOf(part)),
  capacitor: (part, join) => void (join('+', '-').farads = faradsOf(part)),
  'capacitor-ceramic': (part, join) => void (join('1', '2').farads = faradsOf(part)),
  led: ({ color }, join) => void (join('A', 'C').curve = new Curve(LEDS[color] ?? LEDS.red)),
  'rgb-led': ({ common }, join) => {
    for (const [pin, volts] of Object.entries(RGB)) (common === 'anode' ? join('COM', pin) : join(pin, 'COM')).curve = new Curve(volts);
  },
  button: (part, join) => {
    const contact = join('1', '2');
    return (isDown = false) => (contact.ohms = isDown ? 0 : Infinity);
  },
  switch: (part, join) => {
    const [one, two] = [join('COM', '1'), join('COM', '2')];
    return (isOn = false) => ([one.ohms, two.ohms] = isOn ? [Infinity, 0] : [0, Infinity]);
  },
  potentiometer: (part, join) => {
    const ohms = ohmsOf(part);
    const [above, below] = [join('VCC', 'OUT'), join('OUT', 'GND')];
    return (percent = 50) => ([above.ohms, below.ohms] = [(1 - share(percent)) * ohms, share(percent) * ohms]);
  },
  // A photoresistor above 10k. With nothing else on OUT that gives the share of the supply that parts.js says.
  'light-sensor': (part, join) => {
    const above = join('VCC', 'OUT');
    join('OUT', 'GND').ohms = 10e3;
    return (percent = 60) => (above.ohms = 10e3 * (1 / share(percent) - 1));
  },
  tmp36: (part, join) => sensor(join, 100, (celsius) => 0.5 + celsius / 100, 22.5),
  'soil-moisture': (part, join) => sensor(join, 10e3, (percent) => 2.5 - percent / 80, 60),
};

// ---- The netlist -----------------------------------------------------------------------------

const LISTENS = new Set(['in', 'none', 'spi-sck', 'spi-mosi', 'spi-cs', 'uart-rx', 'i2s-sck', 'i2s-ws']); // roles of pins that give no voltage and take next to no current

// A plan as data that can be sent to a worker. circuit: its Circuit from netlist.js. board: the id of the board in it. pins and volts: of that board, from bench.js.
// -> { board, volts,
//      parts: [{ id, type, value, color, common, pins: { pin: net } }],
//      rails: { net: volts },          nets with a fixed voltage: supplies and ground
//      pins: { D9: net },              of the chip, and what parts.js calls '@knob:OUT', a voltage that goes to another part
//      nets: { net: [part:pin, ...] }, all pins on each net
//      shorts: [[from, to]],           wires between two different voltages
//      supplies: [{ net, volts, most, runsChip, motors: [{ id, ma, isGuess }] }], those that are rated: for how many mA, and what the motors on them may take when they start
//      unknown: [message] }            values that nobody can read
//
// Some parts that are missing here put a voltage of their own on a net, or take a current from it, such as a display that answers on a bus. Whatever hangs together with them is
// left out and keeps the plain levels of board.js, because nothing calculated here would be right.
export function netlistOf(circuit, { board, pins, volts }) {
  const partOf = (end) => circuit.parts.get(end.slice(0, end.indexOf(':')));
  const isOther = (end) => {
    const { part, type, roles } = partOf(end);
    if (part.type in PARTS || part.id === board || type.kind === 'breadboard') return false;
    const hasPower = [...roles.values()].includes('power'); // without that it lives from its signal, like a buzzer
    return !hasPower || !LISTENS.has(circuit.role(end)) || !!type.pullups?.includes(end.slice(end.indexOf(':') + 1));
  };

  // A net is called after the pin on it that says most: one of a supply, then of the board, then of a part. A strip of a breadboard only if nothing else is there.
  const rank = (end) => (circuit.role(end) === 'supply' ? 0 : ({ board: 1, power: 2, breadboard: 4 }[circuit.kind(end)] ?? 3));
  const [nets, rails] = [{}, {}];
  const netOf = (end) => {
    const all = circuit.net(end);
    const net = all.reduce((best, other) => (rank(other) < rank(best) ? other : best));
    if (net in nets) return net;
    nets[net] = all;
    // The ground pin of a sensor is only ground if it is wired to that of a supply.
    if (all.some((one) => circuit.role(one) === 'supply')) rails[net] = circuit.level(net).volts;
    else if (all.some((one) => circuit.role(one) === 'ground' && ['board', 'power'].includes(circuit.kind(one)))) rails[net] = 0;
    return net;
  };

  const unknown = [];
  const isReadable = (part) => {
    try {
      return !!new AnalogCircuit({ parts: [part] });
    } catch (error) {
      unknown.push(error.message);
      return false;
    }
  };
  const known = [...circuit.parts.values()].filter(({ part }) => part.type in PARTS).map(({ part, type, roles }) => {
    const setting = (name) => part[name] ?? type.settings?.[name]?.default ?? type.settings?.[name]?.[0];
    const settings = ['value', 'color', 'common'].map((name) => [name, setting(name)]).filter(([, value]) => value !== undefined);
    return { id: part.id, type: part.type, ...Object.fromEntries(settings), pins: Object.fromEntries([...roles.keys()].map((pin) => [pin, netOf(`${part.id}:${pin}`)])) };
  });
  const parts = islandsOf({ parts: known, rails, pins: {} })
    .filter((island) => netsOf(island).every((net) => net in rails || !nets[net].some(isOther)))
    .filter((island) => island.parts.map(isReadable).every(Boolean))
    .flatMap((island) => island.parts);

  const used = new Set(netsOf({ parts }));
  const only = (all) => Object.fromEntries(Object.entries(all).filter(([net]) => used.has(net)));
  const chip = new Set(pins.map((pin) => `${board}:${pin}`));
  const ends = [...used].filter((net) => !(net in rails)).flatMap((net) => {
    const mine = nets[net].filter((end) => chip.has(end)).map((end) => [end.slice(board.length + 1), net]);
    const knob = nets[net].find((end) => circuit.role(end) === 'analog');
    return mine.length || !knob ? mine : [[`@${knob}`, net]];
  });
  const isShort = ({ from, to }) => {
    const [a, b] = [circuit.level(from), circuit.level(to)];
    return a && b && a.volts !== b.volts;
  };

  // The supply that a motor gets its current from: at a pin of its own, or at that of the driver whose outputs it is on.
  const feedOf = ({ part, roles }) => {
    const mine = [...roles.keys()].map((pin) => `${part.id}:${pin}`);
    const outputs = mine.flatMap((end) => circuit.net(end)).filter((end) => partOf(end).part.type === 'drv8833' && circuit.role(end) === 'contact');
    return [...mine, ...outputs.map((end) => `${partOf(end).part.id}:VM`)].map(netOf).find((net) => rails[net] > 0);
  };
  const motors = Map.groupBy([...circuit.parts.values()].filter(({ type }) => type.kind === 'actuator'), feedOf);
  const supplies = Object.keys(rails).map((net) => ({
    net,
    volts: rails[net],
    most: nets[net].filter((end) => circuit.role(end) === 'supply').reduce((sum, end) => sum + partOf(end).type.gives[end.slice(end.indexOf(':') + 1)][1], 0),
    runsChip: rails[net] >= volts && nets[net].some((end) => partOf(end).part.id === board && ['supply', 'power'].includes(circuit.role(end))),
    motors: (motors.get(net) ?? []).map(({ part, type }) => ({ id: part.id, ma: type.ma ?? START, isGuess: !type.ma })),
  }));
  return {
    board, volts, parts, rails: only(rails), pins: Object.fromEntries(ends), nets: only(nets), unknown,
    supplies: supplies.filter(({ most }) => most > 0), // ground has no rating, and that of some boards nobody knows
    shorts: circuit.plan.wires.filter(isShort).map(({ from, to }) => [from, to]),
  };
}

const netsOf = ({ parts }) => parts.flatMap((part) => Object.values(part.pins));

// Splits a netlist where only supplies and ground connect. Their voltage is fixed, so nothing on one side can be felt on the other, and several small matrices are much faster than
// a large one.
export function islandsOf(netlist) {
  const { parts, rails, pins } = netlist;
  let islands = [];
  for (const part of parts) {
    const mine = { parts: [part], nets: new Set(netsOf({ parts: [part] }).filter((net) => !(net in rails))) };
    const { true: joined = [], false: others = [] } = Object.groupBy(islands, ({ nets }) => !nets.isDisjointFrom(mine.nets));
    islands = [...others, joined.reduceRight((sum, { parts, nets }) => ({ parts: [...parts, ...sum.parts], nets: nets.union(sum.nets) }), mine)];
  }
  return islands.map((island) => {
    const touched = netsOf(island);
    return {
      ...netlist,
      parts: island.parts,
      rails: Object.fromEntries(Object.entries(rails).filter(([net]) => touched.includes(net))),
      pins: Object.fromEntries(Object.entries(pins).filter(([, net]) => island.nets.has(net))),
    };
  });
}

// ---- The solver ------------------------------------------------------------------------------

// What the chip can do with a pin: the ohms, and whether they lead to the supply or to ground.
const STATES = new Map([[true, [PIN, true]], [false, [PIN, false]], ['up', [PULL, true]], ['down', [PULL, false]], [null, [Infinity, false]]]);

export class AnalogCircuit {
  trouble = null; // why there is no answer: a warning, or null
  branches = []; // of the parts, then of the pins

  // netlist: as netlistOf makes it. Only parts and rails are needed. A pin of a part that is left out is on no net.
  constructor({ board = 'mcu', volts = 5, parts, rails = {}, pins = {}, shorts = [] }) {
    this.volts = volts;
    const rows = (this.rows = new Map()); // net -> its place among the unknowns. Ground is number 0 and stays out of the matrix
    let count = 1;
    const place = (net) => {
      if (!rows.has(net)) rows.set(net, rails[net] === 0 ? 0 : count++);
      return rows.get(net);
    };
    this.parts = new Map(
      parts.map((part) => {
        if (!PARTS[part.type]) throw new TypeError(`${part.id}: a ${part.type} is not in here`);
        const net = (pin) => place(part.pins?.[pin] ?? `${part.id}:${pin}`);
        const branches = [];
        const set = PARTS[part.type](part, (from, to) => {
          branches.push(new Branch(from, to, net(from), net(to)));
          return branches.at(-1);
        });
        set?.();
        this.branches.push(...branches);
        return [part.id, { id: part.id, type: part.type, branches, set }];
      }),
    );
    this.pins = new Map(
      Object.entries(pins).filter(([name]) => name[0] !== '@').map(([name, net]) => {
        const branch = new Branch(name, 'GND', place(net), 0);
        this.branches.push(branch);
        return [name, { id: `${board}:${name}`, branch, state: null }];
      }),
    );
    Object.values(pins).forEach(place);
    this.sources = Object.entries(rails).filter(([, level]) => level !== 0).map(([net, level]) => ({ net, level, row: place(net) }));
    for (const source of this.sources) source.at = count++; // the place of its current
    this.size = count;

    const some = (key) => this.branches.filter((branch) => branch[key]);
    [this.capacitors, this.leds, this.sensors] = ['farads', 'curve', 'supply'].map(some);
    [this.x, this.next] = [0, 1].map(() => new Float64Array(count)); // the unknowns, now and after the next round: volts, then amps of the supplies
    this.matrix = new Float64Array(count * (count + 1));
    this.out = new Float64Array(count + this.branches.length); // the unknowns, then the amps of each branch
    if (shorts.length) this.broken = short(`${shorts[0].join(' and ')} have different voltages, and a wire joins them`);
    this.makeReport();
  }

  // Moves the control of a part.
  set(id, value) {
    const { set } = this.parts.get(id) ?? {};
    if (!set) throw new RangeError(`There is nothing to set on ${id}`);
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError(`${id} can't be set to ${value}`);
    set(value);
  }

  // What the chip does with a pin: true, false, 'up', 'down' or null.
  drive(name, state) {
    const pin = this.pins.get(name);
    if (!pin) throw new RangeError(`There is no pin ${name} in this circuit`);
    if (!STATES.has(state)) throw new RangeError(`${name} can't be ${state}`);
    const [ohms, isUp] = STATES.get(state);
    pin.state = state;
    pin.branch.ohms = ohms;
    pin.branch.shift = isUp ? -pin.branch.siemens * this.volts : 0;
  }

  // The circuit after dt more seconds, 0 for this very moment. Without a number: when nothing moves any more, with every capacitor as full as it gets.
  solve(dt = Infinity) {
    this.step(dt);
    return this.present();
  }

  step(dt) {
    if (!(dt >= 0)) throw new RangeError(`Time can't go on by ${dt} seconds`);
    const { capacitors, x, out, size, branches } = this;
    this.trouble = this.broken ?? this.settle(dt);
    if (this.trouble && !this.broken && capacitors.length && dt < Infinity) {
      // What rushes into an empty capacitor is no short circuit. That one also stays when the capacitors are full.
      this.trouble = this.settle(Infinity);
      if (!this.trouble) this.settle(dt);
    }
    if (this.trouble) {
      // A supply that is shorted switches itself off, or its fuse does. So nothing has power.
      for (const one of capacitors) one.held = 0;
      x.fill(0);
      out.fill(0);
      return;
    }
    for (const one of capacitors) one.held = x[one.a] - x[one.b] - one.amps * CLOSED;
    out.set(x);
    branches.forEach((one, i) => (out[size + i] = one.amps));
  }

  // Finds voltages with which everything fits. Returns what is wrong, or null.
  settle(dt) {
    const { x, branches, capacitors, sensors, sources } = this;
    for (const one of capacitors) {
      one.siemens = 1 / (dt / one.farads + CLOSED);
      one.shift = -one.siemens * one.held;
    }
    for (const { row, level } of sources) x[row] = level;
    for (let isNew = true, tries = 0; isNew && tries < 4; tries++) {
      if (!this.newton()) return { code: 'NO_ANSWER', message: 'This circuit could not be calculated' };
      isNew = false;
      for (const one of sensors) {
        const shift = x[one.supply[0]] - x[one.supply[1]] > AWAKE ? -one.siemens * one.gives : 0;
        isNew ||= shift !== one.shift;
        one.shift = shift;
      }
    }
    for (const one of branches) one.amps = one.siemens * (x[one.a] - x[one.b]) + one.shift;
    const hot = branches.find((one) => !one.farads && Math.abs(one.amps) > SHORT);
    if (!hot) return null;
    const [part] = [...this.parts.values()].filter((one) => one.branches.includes(hot));
    const [from, to] = [hot.a, hot.b].map((row) => [...this.rows].find(([, other]) => other === row)[0]);
    return short(`${part.id} joins ${from} and ${to}`, part.id);
  }

  // Newton-Raphson. Each round takes the tangents to the curves of the LEDs and solves what is then a linear circuit, until the tangents give the currents of the curves. With the right
  // voltages the energy of slope() is lowest, and it has no other valley. So a round that goes too far, up again on the other side, ends at the lowest point of its way. That always
  // arrives. Without it some circuits go round in circles.
  newton() {
    const { x, next, leds } = this;
    let isWhole = false; // is x all that the last round said, not only a part of the way?
    for (let round = 0; round < 200; round++) {
      let fits = isWhole;
      for (const one of leds) {
        const volts = x[one.a] - x[one.b];
        const u = one.curve.at(volts);
        const amps = (u * THERMAL) / SERIES - one.curve.leak;
        fits &&= Math.abs(one.siemens * volts + one.shift - amps) < 1e-15 + 1e-9 * Math.abs(amps); // at a loose net, 1e-15 A are a millivolt
        one.siemens = u / (1 + u) / SERIES;
        one.shift = amps - one.siemens * volts;
      }
      if (fits) return true;
      if (!this.eliminate()) return false;
      let far = 0;
      for (const { a, b } of leds) far = Math.max(far, Math.abs(next[a] - next[b] - x[a] + x[b]));
      isWhole = far < 1e-3 || this.slope(1) <= 0; // so close, a curve is as good as straight
      if (!isWhole) {
        let [low, high] = [0, 1];
        while (high - low > low / 8 && high > 1e-9) {
          const middle = (low + high) / 2;
          if (this.slope(middle) > 0) high = middle;
          else low = middle;
        }
        if (low) for (let i = 1; i < next.length; i++) next[i] = x[i] + low * (next[i] - x[i]);
        else isWhole = true; // only rounding errors are left
      }
      x.set(next);
    }
    return false;
  }

  // The energy is the integral of the current over the voltage, added up over all branches. (SPICE books call it co-content.) This is how fast it changes at a share of the way from x to
  // next. The energy itself wouldn't do: beside that of a large capacitor, the little that counts at a loose net is lost in the rounding.
  slope(share) {
    const { x, next, branches, size, sources } = this;
    let sum = 0;
    for (let i = 1; i < size - sources.length; i++) sum += GMIN * (x[i] + share * (next[i] - x[i])) * (next[i] - x[i]);
    for (const { a, b, siemens, shift, curve } of branches) {
      const before = x[a] - x[b];
      const change = next[a] - next[b] - before;
      const volts = before + share * change;
      sum += (curve ? (curve.at(volts) * THERMAL) / SERIES - curve.leak : siemens * volts + shift) * change;
    }
    return sum;
  }

  // Fills the matrix and solves it: Gaussian elimination, each time with the largest number left in the column as pivot. The last column is the right side. False if there is no
  // answer, and that can only be because two supplies are joined.
  eliminate() {
    const { matrix: m, size, next, sources, branches } = this;
    const wide = size + 1;
    m.fill(0);
    for (let row = 1; row < size - sources.length; row++) m[row * wide + row] = GMIN;
    for (const { a, b, siemens, shift } of branches) {
      m[a * wide + a] += siemens;
      m[b * wide + b] += siemens;
      m[a * wide + b] -= siemens;
      m[b * wide + a] -= siemens;
      m[a * wide + size] -= shift;
      m[b * wide + size] += shift;
    }
    for (const { row, at, level } of sources) {
      m[row * wide + at] = -1;
      m[at * wide + row] = 1;
      m[at * wide + size] = level;
    }
    for (let k = 1; k < size; k++) {
      let best = k;
      for (let row = k + 1; row < size; row++) if (Math.abs(m[row * wide + k]) > Math.abs(m[best * wide + k])) best = row;
      const pivot = m[best * wide + k];
      if (Math.abs(pivot) < 1e-15) return false;
      for (let i = k; best !== k && i < wide; i++) {
        const above = m[k * wide + i];
        m[k * wide + i] = m[best * wide + i];
        m[best * wide + i] = above;
      }
      for (let row = k + 1; row < size; row++) {
        const factor = m[row * wide + k] / pivot;
        if (factor) for (let i = k + 1; i < wide; i++) m[row * wide + i] -= factor * m[k * wide + i];
      }
    }
    for (let k = size - 1; k > 0; k--) {
      let sum = m[k * wide + size];
      for (let i = k + 1; i < size; i++) sum -= m[k * wide + i] * next[i];
      next[k] = sum / m[k * wide + k];
    }
    return true;
  }

  // ---- What solve() returns ------------------------------------------------------------------

  makeReport() {
    const nodes = Object.fromEntries([...this.rows.keys()].map((net) => [net, { v: 0 }]));
    const branches = {};
    for (const { id, type, branches: mine } of this.parts.values()) {
      const pins = Object.fromEntries(mine.flatMap(({ from, to }) => [[from, 0], [to, 0]]));
      branches[id] = { ...(mine.length === 1 && { v: 0 }), i_ma: 0, pins, ...(mine[0].curve && { brightness: 0 }), ...(type === 'rgb-led' && { rgb: [0, 0, 0] }), warnings: [] };
    }
    for (const id of [...this.sources.map(({ net }) => net), ...[...this.pins.values()].map((pin) => pin.id)]) branches[id] = { i_ma: 0, warnings: [] };
    this.report = { nodes, branches, warnings: [] };
  }

  // Puts numbers in the order of `out` under their names. most: the highest that each has been, for the warnings.
  present(out = this.out, most = out) {
    const { report, size, rows, sources } = this;
    const { nodes, branches, warnings } = report;
    warnings.length = 0;
    if (this.trouble) warnings.push(this.trouble);
    for (const [net, row] of rows) nodes[net].v = out[row];
    for (const { net, at } of sources) branches[net].i_ma = out[at] * 1e3;
    let i = 0;
    for (const part of this.parts.values()) {
      const row = branches[part.id];
      for (const pin in row.pins) row.pins[pin] = 0;
      row.warnings.length = 0;
      if (this.trouble?.part === part.id) row.warnings.push(this.trouble);
      part.branches.forEach((one, n) => {
        const ma = out[size + i] * 1e3;
        row.pins[one.from] += ma;
        row.pins[one.to] -= ma;
        if (row.rgb) row.rgb[n] = light(ma);
        if (one.curve && most[size + i] > TOO_MUCH) row.warnings.push(tooMuch(part, one, most[size + i] * 1e3));
        i++;
      });
      const [first, second] = part.branches;
      if (!second) row.v = out[first.a] - out[first.b];
      row.i_ma = second ? Object.values(row.pins).reduce((sum, ma) => sum + Math.max(ma, 0), 0) : row.pins[first.from]; // with more than two pins: what goes in
      if (first.curve) row.brightness = row.rgb ? Math.max(...row.rgb) : light(row.i_ma);
      if (row.warnings.length && row.warnings[0] !== this.trouble) warnings.push(...row.warnings);
    }
    for (const { id } of this.pins.values()) {
      branches[id].i_ma = -out[size + i] * 1e3;
      i++;
    }
    return report;
  }
}

// ---- On a board that runs --------------------------------------------------------------------

const [RISES, FALLS] = [0.55, 0.45]; // shares of the supply at which an input goes high, and low again. In between it stays as it is
const STEP = 0.01; // volts that a capacitor changes in one step
const [SHORTEST, LONGEST] = [1e3, 10e6]; // ns of one step
const STILL = 1e-9; // volts. When no capacitor changes by that much in the longest step, nothing moves any more
const CASES = 500; // of an island that are remembered
const START = 800; // mA that a small motor may take until it turns. parts.json budgets that for an SG90. For a DC motor it is a guess: those of the size N20 take from 0.4 to 1.6 A at 6 V
const LOW = 0.75; // share of its voltage at which a supply is too low for the chip. An ESP32 restarts at 2.4 to 2.5 of its 3.3 V, and at 16 MHz an ATmega needs 3.8 of its 5 V

// The circuit around a running chip. It follows the pins and the controls in the time of the chip, puts the voltages on the pins that listen, and shows what a multimeter would: the
// average since somebody last looked, so that an LED on PWM is half as bright at half the duty.
//
// board: a Board from board.js. Its settle() says what each pin does (pin.lead), and sample() that a pin is measured.
export class LiveCircuit {
  isDead = false; // a short circuit somewhere takes the power from everything
  seen = NaN; // when somebody last looked

  constructor(netlist, board) {
    this.board = board;
    // A resistor in a data line to another part carries no current worth mentioning, and such a line may change some million times a second. So it stays out.
    const isDataLine = ({ parts, rails, pins }) => Object.keys({ ...rails, ...pins }).length < 2 && parts.every(({ type }) => type === 'resistor');
    this.islands = islandsOf(netlist).filter((some) => !isDataLine(some)).map((some) => new Island(some, this));
    this.homes = new Map(this.islands.flatMap((island) => [...island.circuit.parts.keys()].map((id) => [id, island]))); // id of a part -> its island
    for (const island of this.islands) island.react();
    this.check(board.nanos);
    const connected = this.islands.flatMap(({ leads }) => leads).filter(({ pin }) => pin);
    for (const lead of connected) lead.pin.lead = lead;
    for (const { pin } of connected) board.settle(pin);
    for (const island of this.islands) island.refresh();

    const reports = this.islands.map(({ circuit }) => circuit.report);
    this.rails = Object.keys(netlist.rails).map((net) => ({ net, all: reports.flatMap(({ branches }) => branches[net] ?? []), row: { i_ma: 0, warnings: [] } })).filter(({ all }) => all.length);
    this.report = { nodes: Object.assign({}, ...reports.map(({ nodes }) => nodes)), branches: Object.assign({}, ...reports.map(({ branches }) => branches)), warnings: [] };
    for (const { net, row } of this.rails) this.report.branches[net] = row;
    // For sags(). rows: what each island takes from a supply. One with a capacitor doesn't count: what rushes in there is over in a moment.
    const steady = this.islands.filter(({ circuit }) => !circuit.capacitors.length);
    this.supplies = netlist.supplies.map((one) => ({ ...one, rows: steady.flatMap(({ circuit }) => circuit.report.branches[one.net] ?? []), worst: one.most, warning: null, sag: { full: one.volts, share: 1, v: one.volts } }));
    this.report.supplies = Object.fromEntries(this.supplies.map(({ net, sag }) => [net, sag]));
  }

  has(id) {
    return this.homes.has(id);
  }

  // For connect() in parts.js: what a part that is in here does instead of what it would do on its own. set() moves its control, look() shows an LED.
  controls(id) {
    const island = this.homes.get(id);
    const { set, branches } = island.circuit.parts.get(id);
    const look = (at) => {
      const { v, i_ma, brightness, rgb, warnings } = this.look(at).branches[id];
      return { ...(rgb ? { rgb: [...rgb] } : { level: brightness, volts: v }), ma: i_ma, warnings: [...warnings] };
    };
    return { ...(set && { set: (value) => island.turn(id, value) }), ...(branches[0].curve && { look }) };
  }

  // As solve() of AnalogCircuit, but averages. at: the time of the chip now, in ns.
  look(at) {
    if (at === this.seen) return this.report;
    this.seen = at;
    for (const island of this.islands) island.show(at);
    for (const { all, row } of this.rails) row.i_ma = all.reduce((sum, one) => sum + one.i_ma, 0);
    const warnings = [...this.islands.flatMap(({ circuit }) => circuit.report.warnings), ...this.supplies.flatMap(({ warning }) => warning ?? [])];
    this.report.warnings = [...new Map(warnings.map((one) => [one.message, one])).values()];
    return this.report;
  }

  // How far does each supply sag, and is that so far that the chip has to start over? An estimate, for once after each look(): beyond what it is rated for, a supply gives no more current but
  // less voltage, so of both the same share is left. What is on it takes what look() has calculated, and a motor that starts its share of what it may take, see `pull` in parts.js. Whoever
  // looks sees that share in the report, and the restart comes from it too. A start is over in a moment, so its warning stays.
  sags(parts) {
    let isLow = false;
    for (const one of this.supplies) {
      const starting = one.motors.filter(({ id }) => parts.get(id)?.pull > 0.1); // less is only a ripple of PWM
      const load = one.rows.reduce((sum, { i_ma }) => sum + i_ma, 0);
      const ma = starting.reduce((sum, motor) => sum + parts.get(motor.id).pull * motor.ma, load);
      const share = ma > one.most ? one.most / ma : 1;
      const isKnown = share === 1 || !starting.some(({ isGuess }) => isGuess);
      Object.assign(one.sag, { share, v: isKnown ? share * one.volts : null });
      const isTooLow = one.runsChip && share < LOW;
      isLow ||= isTooLow;
      if (ma <= one.worst) continue;
      one.worst = ma;
      one.warning = overload(one, ma, starting, isTooLow);
    }
    return isLow;
  }

  // Has a short circuit begun or ended?
  check(at) {
    const isDead = this.islands.some(({ circuit }) => circuit.trouble);
    if (isDead === this.isDead) return;
    for (const island of this.islands) island.pass(at);
    this.isDead = isDead;
    for (const island of this.islands) island.restart();
  }
}

class Island {
  since = 0; // when somebody last looked, or when the period began that wasn't over then, in ns
  pace = Infinity; // ns that the next step may take, or Infinity while nothing moves
  due = Infinity; // when it looks again by itself
  late = []; // what the pins did, perhaps not in order
  known = new Map(); // what the pins do -> what follows. Without a capacitor that is all that counts, so each case is calculated only once

  // An average is of whole periods of PWM, see take() of Meter in board.js. If several pins have PWM, that of the slowest one.
  slowest = null; // its lead
  begun = 0; // when its last period began

  // sum: of `out` over the time from `since` on. whole: the same, but only until the last period began. most: the highest of each since somebody last moved a control. Whoever looks
  // while a lamp that blinks is dark has to hear of too much current, too.
  constructor(netlist, live) {
    this.live = live;
    this.board = live.board;
    this.now = this.since = this.board.nanos; // until when everything is done
    this.circuit = new AnalogCircuit(netlist);
    this.leads = Object.entries(netlist.pins).map(([name, net]) => new Lead(this, name, this.circuit.rows.get(net)));
    [this.sum, this.whole, this.most] = [0, 1, 2].map(() => new Float64Array(this.circuit.out.length));
  }

  // Somebody moves the control of a part.
  turn(id, value) {
    this.follow();
    this.change(this.board.nanos, (circuit) => {
      circuit.set(id, value);
      this.known.clear();
      this.most.fill(0);
    });
  }

  // Everything up to now.
  refresh() {
    this.follow();
    this.pass(this.board.nanos);
    this.tell();
    this.goOn();
  }

  // Carries out what the pins did, in the right order. The PWM unit of an ESP32 only tells of its edges when somebody looks, one channel after the other.
  follow() {
    this.board.catchUp();
    if (!this.late.length) return;
    for (const { at, name, state } of this.late.splice(0).sort((a, b) => a.at - b.at)) {
      this.change(at, (circuit) => circuit.drive(name, state));
      if (state !== true || name !== this.slowest?.name) continue;
      this.begun = at;
      this.whole.set(this.sum);
    }
  }

  // Until this moment everything was as before.
  change(at, how) {
    this.pass(at);
    how(this.circuit);
    this.react();
    this.live.check(at);
    this.tell();
    this.goOn();
  }

  // The power has gone, or it is back. The capacitors are empty then.
  restart() {
    for (const one of this.circuit.capacitors) one.held = 0;
    this.most.fill(0);
    this.react();
    this.tell();
    this.goOn();
  }

  // What follows at once.
  react() {
    const { circuit, known } = this;
    if (circuit.capacitors.length) {
      circuit.step(0);
      this.measure();
      return;
    }
    const key = [...circuit.pins.values()].map(({ state }) => state).join();
    if (!known.has(key)) {
      if (known.size === CASES) known.clear();
      circuit.out = new Float64Array(circuit.out.length);
      circuit.step(Infinity);
      known.set(key, { out: circuit.out, trouble: circuit.trouble });
    }
    Object.assign(circuit, known.get(key));
  }

  // Lets the time pass.
  pass(at) {
    const { circuit, sum, most } = this;
    if (this.live.isDead) this.now = Math.max(this.now, at);
    while (this.now < at) {
      const ns = Math.min(at - this.now, this.pace);
      if (this.pace < Infinity) {
        circuit.step(ns / 1e9);
        this.measure();
      }
      this.now += ns;
      const { out } = circuit;
      for (let i = 0; i < out.length; i++) {
        sum[i] += out[i] * ns;
        if (out[i] > most[i]) most[i] = out[i];
      }
    }
  }

  // How long the next step may be: the faster a capacitor changes, the shorter.
  measure() {
    let speed = 0; // volts per ns
    if (!this.live.isDead) for (const { amps, farads } of this.circuit.capacitors) speed = Math.max(speed, Math.abs(amps) / farads / 1e9);
    this.pace = speed * LONGEST < STILL ? Infinity : Math.min(Math.max(STEP / speed, SHORTEST), LONGEST);
  }

  // A capacitor goes on by itself, and the chip has to notice when an input gets high enough. So the island looks again after each step, for as long as something moves.
  goOn() {
    const due = this.board.nanos + this.pace;
    if (due >= this.due || !this.leads.length) return;
    this.due = due;
    this.board.later(this.pace, () => {
      if (this.due !== due) return; // an earlier one took its place
      this.due = Infinity;
      this.refresh();
    });
  }

  tell() {
    for (const lead of this.leads) lead.tell(this.live.isDead ? 0 : this.circuit.out[lead.row]);
  }

  show(at) {
    const { circuit, sum, most } = this;
    this.follow();
    this.pass(at);
    const beat = (lead) => lead?.pin?.meter.beat(at) ?? 0;
    const isSteady = beat(this.slowest) > 0;
    const [end, whole] = isSteady ? [this.begun, this.whole] : [at, sum.slice()];
    const span = end - this.since;
    if (span > 0) {
      circuit.present(whole.map((value) => value / span), most);
      whole.forEach((value, i) => (sum[i] -= value));
      this.since = end;
    } else if (!isSteady && !this.live.isDead) circuit.present();
    const slowest = this.leads.reduce((one, other) => (beat(other) > 1.1 * beat(one) ? other : one), this.slowest);
    if (slowest !== this.slowest) [this.slowest, this.begun] = [slowest, 0];
  }
}

// A pin of the chip in its circuit, or '@knob:OUT', a voltage that goes to another part.
class Lead {
  state = null; // what the chip does with it
  level = null; // high or low, for a pin that listens

  constructor(island, name, row) {
    Object.assign(this, { island, name, row, pin: name[0] === '@' ? null : island.board.pin[name] });
  }

  // state: as for drive() of AnalogCircuit
  drive(state) {
    if (state === this.state) return;
    this.state = state;
    const { island, name } = this;
    island.late.push({ at: island.board.nanos, name, state });
    if (island.board.moment == null) island.follow(); // else more is coming
  }

  tell(exact) {
    const { board } = this.island;
    const volts = Math.round(exact * 1e6) / 1e6; // GMIN takes a few nanovolts away, and a knob in the middle would read 511 instead of 512
    if (!this.pin) return board.setVolts(this.name, volts);
    if (this.pin.wire === null) board.analog(this.name, volts); // else somebody holds the pin from outside, and that counts
    const part = volts / board.bench.volts;
    const level = part > RISES || (part > FALLS && (this.level ?? part > 0.5));
    if (level === this.level) return;
    this.level = level;
    board.settle(this.pin);
  }
}

// ---- In words --------------------------------------------------------------------------------

const light = (ma) => Math.min(Math.max(ma / 1e3 / RATED, 0), 1);
const about = (ma) => `~${+ma.toPrecision(2)} mA`; // no plan says enough about a real part for more digits
const short = (why, part) => ({ code: 'SHORT_CIRCUIT', ...(part && { part }), message: `A short circuit: ${why}. Nothing has power until that is gone` });
const tooMuch = ({ id, type }, { from, to }, ma) => ({
  code: 'OVERCURRENT',
  part: id,
  message: `${id}${type === 'rgb-led' ? ` (${from === 'COM' ? to : from})` : ''} gets ${about(ma)} (estimated). More than ${TOO_MUCH * 1e3} mA ruins an LED. Put 220 to 470 ohms in series`,
});
const overload = ({ net, most, sag }, ma, starting, isTooLow) => {
  const [names, isMotor] = [starting.map(({ id }) => id).join(' and '), starting.length > 0];
  const [when, needs, advice] = isMotor
    ? [` when ${names} start${starting.length > 1 ? '' : 's'}`, 'may have to', 'Check what the motor takes and what your supply can really give. Best give motors a strong supply of their own, and join the grounds']
    : ['', 'has to', 'Take less from it, or use a stronger supply'];
  return {
    code: isTooLow ? 'BROWNOUT' : 'OVERLOAD',
    part: isMotor ? starting[0].id : net.slice(0, net.indexOf(':')),
    message: `${net} ${sag.v === null ? 'probably sags' : `sags to ~${+sag.v.toPrecision(2)} V`}${when}${isTooLow ? ', so far that the board restarts' : ''}. That is an estimate: it is rated for ${most} mA and ${needs} give ${about(ma)}. ${advice}`,
  };
};
