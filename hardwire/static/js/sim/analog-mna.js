// The analog side of a virtual board: the voltage on each net of a wiring plan, and the current through each of its parts.
//
// This is modified nodal analysis, as in SPICE. The unknowns are the voltage of each net and the current that each supply gives. At one moment every part is a
// conductance with a source of current beside it, and adds both to a matrix: a resistor only the first, a capacitor what follows from the voltage that it had a step
// ago (backward Euler), an LED the tangent to its curve (Newton-Raphson), a transistor those of its two junctions, a pin of the chip its resistance to the supply or to ground. Gaussian
// elimination does the rest.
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
const CLOSED = 0.01; // ohms of a closed contact, as in circuit.py, of a knob at its end, and inside a capacitor. Nothing in here has less: beside a larger conductance, GMIN would
// drown in the rounding errors
const PIN = 35; // ohms of a pin that is high or low. An ATmega328P loses 0.8 V at most while it gives 20 mA, and that would be 40
const PULL = 45e3; // ohms of a pull-up or a pull-down in the chip. ESP32: 45k, ATmega: 20k to 50k, RP2040: 50k to 80k
const SHORT = 3; // amps. The strongest supply in parts.json gives 2.5
const AWAKE = 2; // volts that a sensor with a chip in it needs
const FAINT = 1e-3; // amps. With less a motor doesn't turn, nobody hears a loudspeaker, and a transistor counts as off

// ---- LEDs, diodes and transistors ------------------------------------------------------------

// All of them are diodes with a resistance in series: volts = thermal * ln(amps / leak + 1) + series * amps. Of an LED, `leak` follows from the colour.
const KELVIN = 0.02585; // volts at 27 degrees: the thermal voltage
const THERMAL = 2 * KELVIN; // of an LED, with an emission coefficient of 2
const SERIES = 15; // ohms
const LEDS = { red: 1.8, orange: 2, yellow: 2, green: 2.2, blue: 3.1, white: 3.1 }; // volts at 10 mA
const RGB = { R: LEDS.red, G: LEDS.blue, B: LEDS.blue }; // the green one in an RGB LED is made like the blue one
const RATED = 0.01; // amps at which an LED counts as fully on: that is 1. The light grows with the current. Data sheets give it at 20 mA, but the LEDs of today are bright long before that
const TOO_MUCH = 0.025; // amps

// What a Curve needs, which begins with the volts at so many amps. The one of a 1N4148 is that in the datasheet of onsemi, and a 1N4007 lies between those of onsemi and Vishay
const DIODES = { '1N5817': [0.39, 1, 1.05 * KELVIN, 0.1], '1N4148': [0.733, 0.01, 1.93 * KELVIN, 0.7], '1N4007': [0.92, 1, 1.85 * KELVIN, 0.035] };
// How many times the current into its base a transistor lets through, at a few mA. Typical values from the datasheets. Any other small one has that at the end.
const GAINS = { '2N3904': 200, '2N2222': 200, BC547: 300, BC337: 250, S8050: 200, '2N3906': 200, BC557: 300, BC327: 250, S8550: 200, other: 200 };
const BACK = 2; // the same with C and E swapped
// What a regulator loses between IN and OUT, as a Curve takes it: volts at so many amps, and how that changes. From the datasheets of the L78, the LM317 and the LD1117
const LOSES = { usual: [2, 1, THERMAL, 0.35], low: [1.1, 0.8, KELVIN, 0.1] };
const SHARP = 1e-3; // volts
const BRIGHT = 330e-6; // amps of a phototransistor at 100 %, which is 100 lx: from the datasheet of the TEPT5600, with a white LED as the light
// How near the output of an op-amp gets to its supply and to ground, each as a Curve takes it: volts at so many amps. An LM358 reaches ground only with the help of what hangs on it, because below
// 0.6 V nothing but 50 uA are left. From the datasheets of TI and Microchip
const SWINGS = {
  LM358: [[1.4, 0.01, THERMAL, 12], [0.9, 0.01, KELVIN, 20]],
  MCP6002: [[0.26, 0.01, KELVIN / 40, 25], [0.26, 0.01, KELVIN / 40, 25]], // nearly nothing but a resistance
  TL072: [[1.9, 0.01, THERMAL, 40], [1.9, 0.01, THERMAL, 40]],
  NE5532: [[1.9, 0.02, THERMAL, 12], [1.9, 0.02, THERMAL, 12]],
};
// What a gate gives for what is at its inputs, by its number, and the ohms of its outputs: they lose 0.2 V with 4 mA. From the datasheets of TI, as the shares of its supply at which an input counts as
// high, and as low again. Of a 74HC14 these are far apart
const GATES = {
  '74HC00': (a, b) => !(a && b), '74HC02': (a, b) => !(a || b), '74HC04': (a) => !a, '74HC08': (a, b) => a && b, '74HC14': (a) => !a, '74HC32': (a, b) => a || b, '74HC86': (a, b) => a !== b,
  '74AHCT125': (a) => a, '74HCT125': (a) => a,
};
const [EDGES, OUTPUT] = [{ '74HC14': [0.55, 0.35], '74AHCT125': [0.3, 0.3], '74HCT125': [0.3, 0.3] }, 45]; // the last two take 2 V as high and 0.8 V as low, with 5 V at VCC
// At how many volts a MOSFET begins to open, and how steep it is then. That gives the ohms in its datasheet: 0.035 at 4 V and 0.025 at 5 V for an IRLZ44N. Any other is like an IRFZ44N.
const CHANNELS = { IRLZ44N: [1.5, 11.4], IRLB8721: [1.8, 23], IRL540N: [1.5, 5.4], other: [3, 8] };

class Curve {
  slope = 0; // siemens at the voltage that somebody has asked for last

  // volts: with this many amps through it. from: below these volts nothing goes through it, of a zener diode
  constructor(volts, amps = 0.01, thermal = THERMAL, series = SERIES, from = 0) {
    const leak = Math.log(amps) + (amps * series - volts) / thermal; // as a logarithm. What leaks through a zener diode of 50 V is less than the smallest number there is
    Object.assign(this, { thermal, series, from, leak: Math.exp(leak), start: leak + Math.log(series / thermal), knee: thermal * (Math.log(thermal / Math.SQRT2) - leak) });
  }

  // The amps. The equation above can't be solved for them, but with u = series * (amps + leak) / thermal it becomes u + ln(u) = y. In that form nothing overflows, however many volts
  // there are, and a few steps of Newton's method find u to the last digit.
  at(volts) {
    const y = volts / this.thermal + this.start;
    let u = y > 1 ? y - Math.log(y) : Math.exp(y);
    for (let i = 0; u > 0 && i < 6; i++) u *= (1 + y - Math.log(u)) / (1 + u);
    this.slope = u / (1 + u) / this.series;
    return (u * this.thermal) / this.series - this.leak;
  }

  // Where to take the next tangent if the last one was at `was` and says that the voltage is this
  near(volts, was) {
    const { thermal, knee, from } = this;
    if (volts <= knee || Math.abs(volts - was) <= 2 * thermal) return volts;
    if (was <= from) return from + thermal * Math.log((volts - from) / thermal);
    return volts > was ? was + thermal * Math.log1p((volts - was) / thermal) : volts;
  }
}

// What a MOSFET lets through grows with the square of the volts above its threshold. Just below that it isn't shut yet.
class Square {
  slope = 0;

  // steep: siemens for each volt above the threshold
  constructor(threshold, steep) {
    Object.assign(this, { threshold, steep });
  }

  at(volts) {
    const y = (volts - this.threshold) / THERMAL;
    const over = THERMAL * (y > 30 ? y : Math.log1p(Math.exp(y)));
    this.slope = (this.steep * over) / (1 + Math.exp(-y));
    return (this.steep * over * over) / 2;
  }

  near(volts) {
    return volts;
  }
}

// What a regulator lets through grows with the volts that are missing at its end. Right at its aim, a millivolt decides.
class Ramp {
  slope = 0;

  // steep: siemens for each volt above `from`
  constructor(from, steep) {
    Object.assign(this, { from, steep });
  }

  at(volts) {
    const y = (volts - this.from) / SHARP;
    this.slope = this.steep / (1 + Math.exp(-y));
    return this.steep * SHARP * (y > 30 ? y : Math.log1p(Math.exp(y)));
  }

  near(volts) {
    return volts;
  }
}

// What the input of an op-amp lets through: it grows with the volts between + and -, but a few millivolts are as much as it can do
class Scale {
  slope = 0;

  // amps: the most, either way. volts: with so many it is three quarters of that
  constructor(amps, volts) {
    Object.assign(this, { amps, volts });
  }

  at(volts) {
    const share = Math.tanh(volts / this.volts);
    this.slope = (this.amps / this.volts) * (1 - share * share);
    return this.amps * share;
  }

  near(volts) {
    return volts;
  }
}

// What light lets through a phototransistor from C to E: so many amps, as soon as there are some 0.1 V. The other way round it is next to nothing
class Photo {
  slope = 0;
  amps = 0;

  at(volts) {
    const [most, part] = [volts > 0 ? this.amps : this.amps / 100, Math.tanh(volts / 0.1)];
    this.slope = (most / 0.1) * (1 - part * part);
    return most * part;
  }

  near(volts) {
    return volts;
  }
}

// ---- Parts -----------------------------------------------------------------------------------

// Between two nets: amps = siemens * volts + shift, with the volts from a to b.
class Branch {
  siemens = 0;
  shift = 0;
  farads = 0; // of a capacitor, and the volts that it holds
  held = 0;
  curve = null; // of an LED, a diode or a junction of a transistor
  limit = Infinity; // amps that it can take
  isLoad = false; // is it a motor or a buzzer?
  taps = null; // of a transistor, from C to E or from D to S: [[a branch, gain], ...]. What goes through is the sum of those currents, each times its gain
  supply = null; // of a sensor with a chip in it: the nets that it gets its power from, and what it gives
  gives = 0;
  decide = null; // of a timer, a gate or the coil of a relay: looks at the voltages and switches. True if anything is different after that
  is = null; // what it has decided, if that counts for the next time

  constructor(from, to, a, b) {
    Object.assign(this, { from, to, a, b });
  }

  set ohms(value) {
    this.siemens = 1 / Math.max(value, CLOSED);
  }

  // The amps at these voltages, as the tangents say it
  flow(x) {
    return this.taps ? this.taps.reduce((sum, [tap, gain]) => sum + gain * tap.flow(x), 0) : this.siemens * (x[this.a] - x[this.b]) + this.shift;
  }

  // Takes the tangent to its curve. Returns the amps of the curve
  bend(volts) {
    const amps = this.curve.at(volts);
    this.siemens = this.curve.slope;
    this.shift = amps - this.siemens * volts;
    return amps;
  }
}

const OHMS = { '': 1, r: 1, k: 1e3, m: 1e6 }; // as ohms() in circuit.py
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

const INSIDE = '(B)'; // the base itself, behind the resistance of the way there
const LOWER = '(IN)'; // inside a regulator, behind what it loses
const isInside = (end) => end.endsWith(')'); // so no wire gets there

// An op-amp: 20,000 times what is between its inputs is where its output wants to be, above GND. One half brings it up there from VCC, the other one down to GND, each only as far as it gets.
function amplifier(join, sense, n, [high, low], limit) {
  const [aim, upper, lower] = ['A', 'H', 'L'].map((letter) => `(${letter}${n})`);
  const out = `OUT${n}`;
  const follows = (from, to) => Object.assign(sense(from, to), { curve: new Ramp(0, 0.2) });
  Object.assign(join(upper, out), { taps: [[follows(aim, out), 1], [follows(aim, upper), -1]], limit });
  Object.assign(join(out, lower), { taps: [[follows(out, aim), 1], [follows(lower, aim), -1]], limit });
  join('VCC', upper).curve = new Curve(...high);
  join(lower, 'GND').curve = new Curve(...low);
  Object.assign(join('GND', aim), { taps: [[Object.assign(sense(`IN${n}+`, `IN${n}-`), { curve: new Scale(40e-6, 2e-3) }), 1]] });
  join(aim, 'GND').ohms = 1e6; // so 40 V are the furthest
  for (const [end, ohms] of [[out, 100e3], [`IN${n}+`, 1e9], [`IN${n}-`, 1e9]]) join(end, 'GND').ohms = ohms; // an input takes next to nothing, but where nothing else is, that decides
}

// What comes in at IN goes on to OUT, until that is so many volts above another pin. Nothing comes back. With too few volts at IN, OUT gets all that is left.
function regulator(join, sense, { volts, above, loses, carries }) {
  join('IN', LOWER).curve = new Curve(...loses);
  const lacks = (end) => Object.assign(sense(above, end), { curve: new Ramp(-volts, 30) });
  Object.assign(join(LOWER, 'OUT'), { taps: [[lacks('OUT'), 1], [lacks(LOWER), -1]], limit: carries / 1e3 });
}

// The gates of a logic chip. An output is joined with VCC or with GND, and with neither while the chip has no power or its OE is high.
function gates({ size, carries = 25, pins }, join) {
  const [gives, [rise, fall]] = [GATES[size], EDGES[size] ?? [0.5, 0.5]];
  const [supply, volts] = [join('VCC', 'GND'), (x, { a, b }) => x[a] - x[b]]; // it takes next to nothing for itself
  for (const n of '123456') {
    if (!(`${n}Y` in pins)) continue;
    const input = (name) => Object.assign(join(n + name, 'GND'), { ohms: 1e9 });
    const [legs, off] = [[...'AB'.slice(0, gives.length)].map(input), size.endsWith('125') && input('OE')];
    const [up, down] = [join('VCC', `${n}Y`), join(`${n}Y`, 'GND')];
    Object.assign(up, { ohms: Infinity, limit: carries / 1e3 });
    Object.assign(down, { ohms: Infinity, limit: carries / 1e3 });
    down.decide = (x) => {
      const [full, was] = [volts(x, supply), [up.siemens, down.siemens]];
      const isHigh = gives(...legs.map((leg) => volts(x, leg) > (down.is === false ? fall : rise) * full));
      if (rise !== fall) down.is = isHigh; // an inverter: while it gives low, its input is high
      const isOn = full >= AWAKE && !(off && volts(x, off) > rise * full);
      up.ohms = isOn && isHigh ? OUTPUT : Infinity;
      down.ohms = isOn && !isHigh ? OUTPUT : Infinity;
      return up.siemens !== was[0] || down.siemens !== was[1];
    };
  }
}

function knob(part, join) {
  const ohms = ohmsOf(part);
  const [above, below] = [join('VCC', 'OUT'), join('OUT', 'GND')];
  return (percent = 50) => ([above.ohms, below.ohms] = [(1 - share(percent)) * ohms, share(percent) * ohms]);
}

// What each type of part consists of. join(from, to) puts a branch between two of its pins, and sense(from, to) only looks at the volts there. Whoever has a control returns what moves it,
// and that without a value puts it where it is at the start. Types, pins and settings are those of parts.json. flow: of a transistor, from which pin to which the current goes.
const PARTS = {
  resistor: (part, join) => void (join('1', '2').ohms = ohmsOf(part)),
  capacitor: (part, join) => void (join('+', '-').farads = faradsOf(part)),
  'capacitor-ceramic': (part, join) => void (join('1', '2').farads = faradsOf(part)),
  led: ({ color }, join) => void Object.assign(join('A', 'C'), { curve: new Curve(LEDS[color] ?? LEDS.red), limit: TOO_MUCH }),
  'rgb-led': ({ common }, join) => {
    for (const [pin, volts] of Object.entries(RGB)) Object.assign(common === 'anode' ? join('COM', pin) : join(pin, 'COM'), { curve: new Curve(volts), limit: TOO_MUCH });
  },
  diode: ({ size, carries }, join) => void Object.assign(join('A', 'K'), { curve: new Curve(...DIODES[size]), limit: carries / 1e3 }),
  // From K to A nothing goes through it until it gets its volts, and those are with 5 mA. Below 5 V that begins softly, and above it is sharp. With this formula all sizes from 2.4 to 75 V lie in the ranges that
  // onsemi gives for a BZX84C at 1, 5 and 20 mA. A BZX55 and a BZX79 are like it. From A to K it is a diode of silicon, as in Vishay's datasheet of the BZX55.
  zener: ({ volts }, join) => {
    const soft = 0.05 + 0.35 / (1 + Math.exp(4 * (volts - 5.1)));
    const has = (amps) => volts + soft * Math.log(amps / 0.005) + 5 * (amps - 0.005);
    Object.assign(join('K', 'A'), { curve: new Curve(volts, 0.005, soft, 5, Math.max(0, volts - 10 * soft)), limit: 0.5 / has(0.5 / has(0.1)) }); // 0.5 W. The second time that is exact enough
    Object.assign(join('A', 'K'), { curve: new Curve(0.77, 0.01, KELVIN, 0.7), limit: 0.25 });
  },
  // Its base is a diode to E and another one to C (Ebers and Moll). What these take, times a gain, goes from C to E. In a PNP transistor all of that is the other way round.
  transistor: ({ id, size, carries = 100, flow: [from, to] = ['C', 'E'] }, join) => {
    const usual = GAINS[size] ?? GAINS.other;
    const gain = usual * (1 - ([...id].reduce((sum, letter) => sum + letter.charCodeAt(), 0) % 7) / 100); // no two are quite the same, and without that a circuit with two halves would never begin to swing
    const main = join(from, to);
    join('B', INSIDE).ohms = 20;
    const junction = (end, times) => Object.assign(from === 'E' ? join(end, INSIDE) : join(INSIDE, end), { curve: new Curve(0.72, 0.01 / times, KELVIN, 0.5) });
    Object.assign(main, { taps: [[junction('E', gain), gain], [junction('C', BACK), -BACK]], limit: carries / 1e3 });
  },
  // What goes from D to S depends on the volts from G to S, less what those from G to D would let back. Nothing goes into G. And there is always a diode from S to D in it.
  mosfet: ({ size }, join, sense) => {
    const [threshold, steep] = CHANNELS[size] ?? CHANNELS.other;
    const tap = (end) => Object.assign(sense('G', end), { curve: new Square(threshold, steep) });
    Object.assign(join('D', 'S'), { taps: [[tap('S'), 1], [tap('D'), -1]], limit: SHORT });
    join('S', 'D').curve = new Curve(0.9, 10, 1.3 * KELVIN, 0.01);
  },
  regulator: ({ volts, size, carries = 1000 }, join, sense) => regulator(join, sense, { volts, above: 'GND', loses: /^(LD|GND)/.test(size) ? LOSES.low : LOSES.usual, carries }),
  lm317: ({ carries = 1500 }, join, sense) => regulator(join, sense, { volts: 1.25, above: 'ADJ', loses: LOSES.usual, carries }), // its two resistors do the rest
  lm358: ({ size, carries = 40 }, join, sense) => [1, 2].forEach((n) => amplifier(join, sense, n, SWINGS[size] ?? SWINGS.LM358, carries / 1e3)),
  '74hc00': gates,
  '74hc02': gates,
  '74hc04': gates,
  '74ahct125': gates,
  button: (part, join) => {
    const contact = join('1', '2');
    return (isDown = false) => (contact.ohms = isDown ? 0 : Infinity);
  },
  // It switches on at 75 % of its volts and off at a quarter. The datasheet of the SRD only says 10 % or more for that
  'bare-relay': ({ volts = 5 }, join) => {
    const [coil, yes, no] = [join('COIL1', 'COIL2'), join('COM', 'NO'), join('COM', 'NC')];
    Object.assign(coil, { ohms: volts ** 2 / 0.36, isLoad: true, is: false });
    const turn = () => ([yes.ohms, no.ohms] = coil.is ? [0, Infinity] : [Infinity, 0]);
    coil.decide = (x) => {
      const was = coil.is;
      coil.is = Math.abs(x[coil.a] - x[coil.b]) > (was ? 0.25 : 0.75) * volts;
      turn();
      return coil.is !== was;
    };
    turn();
  },
  // Those of a relay module. parts.js moves them
  contacts: (part, join) => {
    const [yes, no] = [join('COM', 'NO'), join('COM', 'NC')];
    return (isOn = false) => ([yes.ohms, no.ohms] = isOn ? [0, Infinity] : [Infinity, 0]);
  },
  switch: (part, join) => {
    const [one, two] = [join('COM', '1'), join('COM', '2')];
    return (isOn = false) => ([one.ohms, two.ohms] = isOn ? [Infinity, 0] : [0, Infinity]);
  },
  potentiometer: knob,
  trimmer: knob,
  // A photoresistor above 10k. With nothing else on OUT that gives the share of the supply that parts.js says.
  'light-sensor': (part, join) => {
    const above = join('VCC', 'OUT');
    join('OUT', 'GND').ohms = 10e3;
    return (percent = 60) => (above.ohms = 10e3 * (1 / share(percent) - 1));
  },
  phototransistor: (part, join) => {
    const curve = (join('C', 'E').curve = new Photo());
    return (percent = 60) => (curve.amps = BRIGHT * share(percent));
  },
  // A timer: a flip-flop with two comparators. Less than half of CONT at TRIG sets it, more than CONT at THRES resets it, and CONT is two thirds of the supply if nothing else holds it. While it
  // is set OUT is high, and else DISCH is joined with ground. An NE555 takes about 3 mA, and its RESET is high if it is left open. Its output loses 1.4 V below the supply at 10 mA and 1.62 V at
  // 100 mA, and 0.1 V above ground at 5 mA, as in the datasheet of TI.
  ne555: (part, join, sense) => {
    for (const [from, to, ohms] of [['VCC', 'CONT', 5e3], ['CONT', 'GND', 10e3], ['VCC', 'RESET', 47e3], ['VCC', 'GND', 1.8e3]]) join(from, to).ohms = ohms;
    const all = [join('VCC', 'OUT'), join('OUT', 'GND'), join('DISCH', 'GND')];
    const [up, out, drain] = all;
    for (const one of all) one.ohms = Infinity;
    up.limit = out.limit = 0.2; // DISCH has none: in a one-shot it empties the capacitor without a resistor, and the datasheet of the LM555 says that this is fine
    const [supply, level, trigger, threshold, reset] = ['VCC', 'CONT', 'TRIG', 'THRES', 'RESET'].map((pin) => sense(pin, 'GND'));
    // Returns whether anything is different after that.
    out.decide = (x) => {
      const volts = ({ a, b }) => x[a] - x[b];
      const before = all.map(({ siemens }) => siemens);
      const isOn = volts(supply) > AWAKE;
      if (volts(trigger) < volts(level) / 2) out.is = true;
      else if (volts(threshold) > volts(level)) out.is = false;
      if (!isOn || volts(reset) < 0.7) out.is = false;
      up.ohms = out.is ? 2.4 : Infinity;
      up.shift = -1.38 * up.siemens;
      out.ohms = isOn && !out.is ? 20 : Infinity;
      drain.ohms = isOn && !out.is ? 15 : Infinity;
      return all.some(({ siemens }, i) => siemens !== before[i]);
    };
  },
  // What a transistor or a timer mostly switches. Here these only take a current, and parts.js says what they do with it.
  'dc-motor': (part, join) => void Object.assign(join('+', '-'), { ohms: 60, isLoad: true }), // no plan says what a motor takes. This is a small one that turns freely: 80 mA at 5 V. For its start see sags()
  buzzer: (part, join) => void Object.assign(join('+', '-'), { ohms: 167, isLoad: true }), // 30 mA at 5 V, as in parts.json
  speaker: (part, join) => void Object.assign(join('+', '-'), { ohms: 8, isLoad: true }), // as nearly all of them
  load: ({ ohms }, join) => void Object.assign(join('+', '-'), { ohms, isLoad: true }), // any other part that is switched like that, see netlistOf()
  tmp36: (part, join) => sensor(join, 100, (celsius) => 0.5 + celsius / 100, 22.5),
  'soil-moisture': (part, join) => sensor(join, 10e3, (percent) => 2.5 - percent / 80, 60),
};

const isLamp = ({ type }) => type === 'led' || type === 'rgb-led';
const isDriven = ({ type }) => ['dc-motor', 'buzzer', 'speaker'].includes(type);
const isLoad = (part) => isDriven(part) || part.type === 'load';
const isSpeaker = ({ type }) => type === 'speaker';
const isRelay = ({ type }) => type === 'bare-relay';
const isContact = (part) => ['button', 'switch', 'contacts'].includes(part.type) || isRelay(part);
const isValve = ({ type }) => type === 'transistor' || type === 'mosfet';
const isRegulator = ({ type }) => type === 'regulator' || type === 'lm317';
const isActive = (part) => isValve(part) || isRegulator(part) || ['ne555', 'lm358', '74hc00', '74hc02', '74hc04', '74ahct125', 'phototransistor'].includes(part.type); // it decides what the parts behind it get
const isLogic = ({ type }) => type === '74hc595';
const isSender = (part) => isLogic(part) || ['hcsr04', 'module', 'chip'].includes(part.type); // parts.js says what its outputs do. In the circuit they are like pins of the board

// ---- The netlist -----------------------------------------------------------------------------

const LISTENS = new Set(['in', 'none', 'spi-sck', 'spi-mosi', 'spi-cs', 'uart-rx', 'i2s-sck', 'i2s-ws']); // roles of pins that give no voltage and take next to no current

// A plan as data that can be sent to a worker. circuit: its Circuit from netlist.js. board: the id of the board in it. pins and volts: of that board, from bench.js.
// -> { board, volts,
//      parts: [{ id, type, value, color, common, size, volts, flow, carries, print, pins: { pin: net } }], and { id, type: 'load', ohms, full, pins } for one that gets its power through a transistor or a switch
//      rails: { net: volts },          nets with a fixed voltage: supplies and ground
//      pins: { D9: net },              of the chip, and what parts.js calls '@knob:OUT' or '@q:C', a voltage that another part gets from here
//      passes: { 'ring:DIN': 'D9' },   pins that hear a pin of the chip through a level shifter as if they were wired to it
//      outs: { '@sr:QA': volts },      those of the pins that are outputs of another chip, and how many volts high is there
//      nets: { net: [part:pin, ...] }, all pins on each net
//      shorts: [[from, to]],           wires between two different voltages
//      supplies: [{ net, volts, most, runsChip, motors: [{ id, ma, isGuess }] }], those that are rated: for how many mA, and what the motors on them may take when they start
//      unknown: [message],             values that nobody can read
//      blocked: { part: [part, ...] } }  those that are left out, and which parts are the reason
//
// Some parts that are missing here put a voltage of their own on a net, or take a current from it, such as a display that answers on a bus. Whatever hangs together with them is
// left out and keeps the plain levels of board.js, because nothing calculated here would be right. So does a motor or a buzzer without a transistor: for it those levels are enough, and they
// know what a driver does. What a loudspeaker plays depends on the resistor or capacitor before it, so it is always in here.
export function netlistOf(circuit, { board, pins, volts }) {
  const partOf = (end) => circuit.parts.get(end.slice(0, end.indexOf(':')));
  const isOut = (end) => isSender(partOf(end).part) && circuit.role(end) === 'out';
  const isModule = (end) => partOf(end).part.type === 'relay' && circuit.role(end) === 'contact'; // a contact of a relay module
  const isOther = (end) => {
    const { part, type, roles } = partOf(end);
    if (part.type in PARTS || part.type === 'fuse' || part.id === board || type.kind === 'breadboard' || isOut(end) || isModule(end)) return false; // a fuse is a wire here, see plan.js
    if (isFed(part) && ['power', 'ground'].includes(circuit.role(end))) return false;
    const hasPower = [...roles.values()].includes('power'); // without that it lives from its signal, like a buzzer
    return !hasPower || !LISTENS.has(circuit.role(end)) || !!type.pullups?.includes(end.slice(end.indexOf(':') + 1));
  };

  // A level shifter whose OE is at ground passes a pin of the chip on. What only listens behind it hears that pin itself: so it gets what the SPI unit of the chip sends, which makes no edges here,
  // and a strip of LEDs with its million of edges costs nothing. If nobody else is there, that gate isn't calculated, and neither is one whose output leads nowhere.
  const chip = new Set(pins.map((pin) => `${board}:${pin}`));
  const [passes, idle] = [{}, new Set()];
  for (const { part: { id, type }, roles } of circuit.parts.values()) {
    for (const pin of PARTS[type] === gates ? roles.keys() : []) {
      if (roles.get(pin) !== 'out') continue;
      const [out, n] = [`${id}:${pin}`, pin[0]];
      const [supply, off] = ['VCC', `${n}OE`].map((name) => circuit.level(`${id}:${name}`)?.volts);
      const from = type === '74ahct125' && supply > 0 && off === 0 && circuit.reach(`${id}:${n}A`).find((end) => chip.has(end));
      const others = circuit.reach(out).filter((end) => end !== out && partOf(end).part.type !== 'resistor' && circuit.kind(end) !== 'breadboard' && !circuit.level(end));
      const hearing = others.filter((end) => from && LISTENS.has(circuit.role(end)) && !(partOf(end).part.type in PARTS));
      for (const end of hearing) passes[end] = from.slice(board.length + 1);
      if (circuit.net(out).length < 2 || (others.length && hearing.length === others.length)) for (const name of ['A', 'B', 'OE', 'Y']) idle.add(`${id}:${n}${name}`);
    }
  }

  // A net is called after the pin on it that says most: one of a supply, then of the board, then of a part. A strip of a breadboard only if nothing else is there.
  const rank = (end) => (circuit.role(end) === 'supply' ? 0 : ({ board: 1, power: 2, breadboard: 4 }[circuit.kind(end)] ?? 3));
  // Does a supply or ground decide what is there? The ground pin of a sensor is only ground if it is wired to that of a supply.
  const isRail = (end) => circuit.net(end).some((one) => (circuit.role(one) === 'supply' && !isRegulator(partOf(one).part)) || (circuit.role(one) === 'ground' && ['board', 'power'].includes(circuit.kind(one))));
  const [nets, rails] = [{}, {}];
  const netOf = (end) => {
    const all = circuit.net(end);
    const net = all.reduce((best, other) => (rank(other) < rank(best) ? other : best));
    if (net in nets) return net;
    nets[net] = all;
    if (isRail(net)) rails[net] = circuit.level(net).volts;
    return net;
  };

  // Where a part gets its current from: the net of the supply at a pin of its own, or behind a contact or a transistor on one of these.
  const feedOf = ({ part, roles }) => {
    const mine = [...roles.keys()].map((pin) => `${part.id}:${pin}`);
    const behind = mine.flatMap((end) => circuit.net(end)).flatMap((end) => {
      const { part: { id, type: kind }, type } = partOf(end);
      if (kind === 'drv8833' && circuit.role(end) === 'contact') return [`${id}:VM`];
      return kind in PARTS || isModule(end) ? (type.closes ?? []).map((pair) => pair.map((pin) => `${id}:${pin}`)).filter((pair) => pair.includes(end)).flat() : [];
    });
    return [...mine, ...behind].map(netOf).find((net) => rails[net] > 0);
  };

  // Any other part whose power comes through a transistor, a switch or a regulator. There it counts as a resistor that takes what it takes, and it has power while enough volts are left for it.
  // parts.js can switch off each that has a pin for power. Of a strip of LEDs that is what it takes when it is dark, 1 mA each: what its light takes isn't known here. The light of a character
  // display has two pins of its own, A and K. It takes nearly all of the current, and it can be switched alone.
  const fed = new Map();
  const lightOf = ({ id }) => `${id}:light`;
  const isFed = (part) => fed.has(part.id) || fed.has(lightOf(part));
  for (const one of circuit.parts.values()) {
    const { part, type, roles } = one;
    if (part.type in PARTS || part.id === board || isLogic(part) || type.kind === 'power') continue;
    const [plus, minus] = ['power', 'ground'].map((role) => [...roles].filter(([, is]) => is === role).map(([pin]) => `${part.id}:${pin}`));
    const hasLight = type.kind === 'display' && plus[1] && minus[1];
    const isRegulated = (end) => circuit.net(end).some((other) => isRegulator(partOf(other).part) && circuit.role(other) === 'supply') && !isRail(end);
    const isSwitched = (end) => isRegulated(end) || (!circuit.reach(end).some(isRail) && circuit.net(end).some((other) => (partOf(other).part.type in PARTS || isModule(other)) && partOf(other).type.closes?.flat().includes(other.slice(other.indexOf(':') + 1))));
    const pixels = part.count ?? part.size?.split('x').reduce((w, h) => w * h);
    const most = type.ma_each ? pixels : (part.ma ?? type.ma ?? 20);
    for (const [id, ma, ...ends] of [[part.id, hasLight ? 2 : most, plus[0], minus[0]], ...(hasLight ? [[lightOf(part), most, plus[1], minus[1]]] : [])]) {
      const full = ends.every(Boolean) && ends.some(isSwitched) && (isRegulated(ends[0]) ? circuit.level(ends[0]).volts : rails[feedOf(one)]);
      if (full) fed.set(id, { id, type: 'load', ohms: (1e3 * full) / ma, full, pins: { '+': netOf(ends[0]), '-': netOf(ends[1]) } });
    }
  }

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
    const settings = ['value', 'color', 'common', 'size', 'volts'].map((name) => [name, setting(name)]).filter(([, value]) => value !== undefined);
    const flow = type.closes && type.higher?.[setting('size')]; // of a transistor
    const { carries, print } = circuit.rating(part.id, setting('size'));
    return { id: part.id, type: part.type, ...Object.fromEntries(settings), ...(flow && { flow }), ...(carries && { carries, print }), pins: Object.fromEntries([...roles.keys()].filter((pin) => !idle.has(`${part.id}:${pin}`)).map((pin) => [pin, netOf(`${part.id}:${pin}`)])) };
  });
  // Inside a character display five resistors lead from its supply to V0. The datasheet of the C1602A has 0.6 mA with 4.5 V for them.
  const isContrast = (end) => end.endsWith(':V0') && partOf(end).type.chip === 'HD44780';
  const ladders = [...circuit.parts.values()].filter(({ part }) => isContrast(`${part.id}:V0`) && circuit.net(`${part.id}:V0`).length > 1)
    .map(({ part: { id } }) => ({ id: `${id}:contrast`, type: 'resistor', value: '7.5k', pins: { 1: netOf(`${id}:VDD`), 2: netOf(`${id}:V0`) } }));
  const contacts = [...circuit.parts.values()].filter(({ part }) => part.type === 'relay' && ['NO', 'NC'].some((pin) => circuit.net(`${part.id}:${pin}`).length > 1))
    .map(({ part: { id } }) => ({ id: `${id}:contacts`, type: 'contacts', pins: Object.fromEntries(['COM', 'NO', 'NC'].map((pin) => [pin, netOf(`${id}:${pin}`)])) }));
  const whole = islandsOf({ parts: [...known, ...ladders, ...contacts, ...fed.values()], rails, pins: {} });
  const reasons = (island) => new Set(netsOf(island).filter((net) => !(net in rails)).flatMap((net) => nets[net].filter(isOther)).map((end) => partOf(end).part.id));
  const blocked = Object.fromEntries(whole.filter((island) => reasons(island).size).flatMap((island) => island.parts.map(({ id }) => [id, [...reasons(island)]])));
  const islands = whole
    .filter((island) => !reasons(island).size)
    .filter((island) => !island.parts.some(isDriven) || island.parts.some((part) => isActive(part) || isContact(part) || isSpeaker(part)))
    .filter((island) => island.parts.map(isReadable).every(Boolean));
  const parts = islands.flatMap((island) => island.parts);

  const used = new Set(netsOf({ parts }));
  const switched = new Set(islands.filter((island) => island.parts.some((part) => isActive(part) || isLoad(part))).flatMap(netsOf));
  const isHeard = (end) => (partOf(end).part.type in PARTS ? isLoad(partOf(end).part) : partOf(end).type.kind !== 'breadboard' && !(end in passes));
  const only = (all) => Object.fromEntries(Object.entries(all).filter(([net]) => used.has(net)));
  const outs = {};
  const ends = [...used].filter((net) => !(net in rails)).flatMap((net) => {
    const mine = nets[net].filter((end) => chip.has(end)).map((end) => end.slice(board.length + 1));
    for (const end of nets[net].filter(isOut)) {
      mine.push(`@${end}`);
      outs[`@${end}`] = circuit.logic(end) ?? volts; // without a supply it gives nothing anyway
    }
    const [knob, by, other] = [(end) => circuit.role(end) === 'analog', (end) => isActive(partOf(end).part), isHeard].map((fits) => nets[net].find(fits));
    const hasLoad = nets[net].some((end) => isLoad(partOf(end).part) || isFed(partOf(end).part)); // it has to hear what a transistor does, also where a pin of the chip listens
    const isNeeded = switched.has(net) ? hasLoad || (!mine.length && (knob || other)) : !mine.length && (knob || nets[net].some(isContrast));
    return [...mine, ...(isNeeded ? [`@${knob ?? by ?? other}`] : [])].map((name) => [name, net]);
  });
  const isShort = ({ from, to }) => {
    const [a, b] = [circuit.level(from), circuit.level(to)];
    return a && b && a.volts !== b.volts;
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
    board, volts, parts, rails: only(rails), pins: Object.fromEntries(ends), passes, outs, nets: only(nets), unknown, blocked,
    supplies: supplies.filter(({ most, volts }) => most > 0 && volts > 0), // ground has no rating, and that of some boards nobody knows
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
  constructor({ board = 'mcu', volts = 5, parts, rails = {}, pins = {}, outs = {}, shorts = [] }) {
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
        const sense = (from, to) => new Branch(from, to, net(from), net(to));
        const join = (...ends) => branches[branches.push(sense(...ends)) - 1];
        const set = PARTS[part.type](part, join, sense);
        set?.();
        this.branches.push(...branches);
        return [part.id, { id: part.id, type: part.type, print: part.print, branches, set }];
      }),
    );
    this.pins = new Map(
      Object.entries(pins).filter(([name]) => name[0] !== '@' || name in outs).map(([name, net]) => {
        const branch = new Branch(name, 'GND', place(net), 0);
        this.branches.push(branch);
        return [name, { id: name in outs ? name.slice(1) : `${board}:${name}`, branch, state: null, volts: outs[name] ?? volts }];
      }),
    );
    Object.values(pins).forEach(place);
    this.sources = Object.entries(rails).filter(([, level]) => level !== 0).map(([net, level]) => ({ net, level, row: place(net) }));
    for (const source of this.sources) source.at = count++; // the place of its current
    this.size = count;

    const some = (key) => this.branches.filter((branch) => branch[key]);
    [this.capacitors, this.valves, this.sensors, this.timers] = ['farads', 'taps', 'supply', 'decide'].map(some);
    this.bent = [...new Set([...some('curve'), ...this.valves.flatMap(({ taps }) => taps.map(([tap]) => tap))])]; // all with a curve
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

  // What its parts have decided and switched, for a case that comes again
  get memory() {
    return this.branches.map(({ siemens, shift, is }) => ({ siemens, shift, is }));
  }

  set memory(all) {
    this.branches.forEach((one, i) => Object.assign(one, all[i]));
  }

  // Is this net held by a timer or by a transistor that is on, or does a motor or a buzzer hang on it by one end only? row: its place among the unknowns
  isHeld(row) {
    const { out, size, branches, valves, timers } = this;
    const volts = ({ a, b }) => out[a] - out[b];
    return timers.some((one) => one.a === row) || branches.some((one, i) => one.isLoad && (one.a === row || one.b === row) && Math.abs(out[size + i]) > FAINT) || valves.some((one) => (one.a === row || one.b === row) && one.taps.some(([tap, gain]) => Math.abs(gain * tap.curve.at(volts(tap))) > FAINT));
  }

  // What the chip does with a pin: true, false, 'up', 'down' or null.
  drive(name, state) {
    const pin = this.pins.get(name);
    if (!pin) throw new RangeError(`There is no pin ${name} in this circuit`);
    if (!STATES.has(state)) throw new RangeError(`${name} can't be ${state}`);
    const [ohms, isUp] = STATES.get(state);
    pin.state = state;
    pin.branch.ohms = ohms;
    pin.branch.shift = isUp ? -pin.branch.siemens * pin.volts : 0;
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
    const most = 4 + 2 * this.timers.length; // with each round a signal gets one gate further. Three inverters in a ring never come to rest, so there is an end
    for (let round = 0, isNew = true; isNew; round++) {
      if (!this.newton()) return { code: 'NO_ANSWER', message: 'This circuit could not be calculated' };
      if (round === most) break;
      isNew = false;
      for (const one of sensors) {
        const shift = x[one.supply[0]] - x[one.supply[1]] > AWAKE ? -one.siemens * one.gives : 0;
        isNew ||= shift !== one.shift;
        one.shift = shift;
      }
      for (const one of this.timers) {
        if (!one.decide(x)) continue;
        isNew = true;
        if (2 * round > most) break; // two that wait for each other: of real ones, one is always a little faster
      }
    }
    for (const one of branches) one.amps = one.flow(x);
    const hot = branches.find((one) => !one.farads && Math.abs(one.amps) > SHORT);
    if (!hot) return null;
    const [part] = [...this.parts.values()].filter((one) => one.branches.includes(hot));
    const [from, to] = (isRegulator(part) ? [part.branches[0].a, part.branches[1].b] : [hot.a, hot.b]).map((row) => [...this.rows].find(([, other]) => other === row)[0]);
    return short(`${part.id} joins ${from} and ${to}`, part.id);
  }

  // Newton-Raphson. Each round takes the tangents to all curves and solves what is then a linear circuit, until the tangents give the currents of the curves. With the right voltages the
  // energy of slope() is lowest, and it has no other valley. So a round that goes too far, up again on the other side, ends at the lowest point of its way. That always arrives. Without it
  // some circuits go round in circles.
  newton() {
    const { x, next, bent } = this;
    if (this.valves.length) return this.follow();
    let isWhole = false; // is x all that the last round said, not only a part of the way?
    for (let round = 0; round < 200; round++) {
      let fits = isWhole;
      for (const one of bent) {
        const volts = x[one.a] - x[one.b];
        const before = one.siemens * volts + one.shift;
        const amps = one.bend(volts);
        fits &&= Math.abs(before - amps) < 1e-15 + 1e-9 * Math.abs(amps); // at a loose net, 1e-15 A are a millivolt
      }
      if (fits) return true;
      if (!this.eliminate()) return false;
      let far = 0;
      for (const { a, b } of bent) far = Math.max(far, Math.abs(next[a] - next[b] - x[a] + x[b]));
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
      sum += (curve ? curve.at(volts) : siemens * volts + shift) * change;
    }
    return sum;
  }

  // With a transistor there is no such energy, because what goes through it depends on a third net. And there can be more than one answer: a flip-flop has two, and a third one in the middle
  // that no real circuit keeps, like a pencil on its tip. There the determinant is negative. A real circuit goes on from where it is, as fast as its wires get another voltage. So if the
  // short way ends nowhere or on the tip, this goes the same way in steps: a conductance from each net to where it was holds it back. That gets smaller as long as it leads somewhere.
  follow() {
    const { x } = this;
    const before = x.slice();
    for (let brake = 0, tries = 0; tries < 400; tries++) {
      if (this.descend(brake, before) && this.sign > 0) {
        if (!brake) return true;
        before.set(x);
        brake = brake < 1e-11 ? 0 : brake / 3;
      } else {
        x.set(before);
        brake = Math.min(10 * brake, 10) || (tries ? 1e-10 : 1e-2);
      }
    }
    return false;
  }

  // Newton's method again. The tangent to a curve says little about what is far above it, so there the next one is taken only a little further up, as SPICE does it (pnjlim).
  descend(brake, anchor) {
    const { x, next, bent } = this;
    for (const one of bent) one.was = x[one.a] - x[one.b];
    for (let round = 0; round < 80; round++) {
      let fits = round > 0;
      for (const one of bent) {
        const volts = x[one.a] - x[one.b];
        const before = one.siemens * volts + one.shift;
        one.was = one.curve.near(volts, one.was);
        const amps = one.bend(one.was);
        fits &&= one.was === volts && Math.abs(before - amps) < 1e-17 + 1e-9 * Math.abs(amps); // times a gain of 200, that still is a millivolt at a loose net
      }
      if (fits) return true;
      if (!this.eliminate(brake, anchor)) return false;
      x.set(next);
    }
    return false;
  }

  // Fills the matrix and solves it: Gaussian elimination, each time with the largest number left in the column as pivot. The last column is the right side. False if there is no
  // answer, and that can only be because two supplies are joined.
  // brake, anchor: see follow(). sign: of the determinant
  eliminate(brake = 0, anchor = null) {
    const { matrix: m, size, next, sources, branches, valves } = this;
    const wide = size + 1;
    m.fill(0);
    for (let row = 1; row < size - sources.length; row++) {
      m[row * wide + row] = GMIN + brake;
      if (brake) m[row * wide + size] = brake * anchor[row];
    }
    for (const { a, b, siemens, shift } of branches) {
      m[a * wide + a] += siemens;
      m[b * wide + b] += siemens;
      m[a * wide + b] -= siemens;
      m[b * wide + a] -= siemens;
      m[a * wide + size] -= shift;
      m[b * wide + size] += shift;
    }
    for (const { a, b, taps } of valves) {
      for (const [tap, gain] of taps) {
        const siemens = gain * tap.siemens;
        m[a * wide + tap.a] += siemens;
        m[a * wide + tap.b] -= siemens;
        m[b * wide + tap.a] -= siemens;
        m[b * wide + tap.b] += siemens;
        m[a * wide + size] -= gain * tap.shift;
        m[b * wide + size] += gain * tap.shift;
      }
    }
    for (const { row, at, level } of sources) {
      m[row * wide + at] = -1;
      m[at * wide + row] = 1;
      m[at * wide + size] = level;
    }
    this.sign = 1;
    for (let k = 1; k < size; k++) {
      let best = k;
      for (let row = k + 1; row < size; row++) if (Math.abs(m[row * wide + k]) > Math.abs(m[best * wide + k])) best = row;
      const pivot = m[best * wide + k];
      if (Math.abs(pivot) < 1e-15) return false;
      if (best !== k !== pivot < 0) this.sign = -this.sign;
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
    this.shown = [...this.rows].filter(([net]) => !isInside(net));
    const nodes = Object.fromEntries(this.shown.map(([net]) => [net, { v: 0 }]));
    const branches = {};
    for (const { id, type, branches: mine } of this.parts.values()) {
      const felt = mine.flatMap(({ taps }) => taps?.map(([tap]) => tap) ?? []); // with the gate of a MOSFET, where nothing goes in
      const pins = Object.fromEntries([...mine, ...felt].flatMap(({ from, to }) => [from, to]).filter((pin) => !isInside(pin)).map((pin) => [pin, 0]));
      branches[id] = { ...((Object.keys(pins).length === 2 || mine[0].taps) && { v: 0 }), i_ma: 0, pins, ...(isLamp({ type }) && { brightness: 0 }), ...(type === 'rgb-led' && { rgb: [0, 0, 0] }), warnings: [] };
    }
    for (const id of [...this.sources.map(({ net }) => net), ...[...this.pins.values()].map((pin) => pin.id)]) branches[id] = { i_ma: 0, warnings: [] };
    this.report = { nodes, branches, warnings: [] };
  }

  // Puts numbers in the order of `out` under their names. most: the highest that each has been, for the warnings.
  present(out = this.out, most = out) {
    const { report, size, shown, sources } = this;
    const { nodes, branches, warnings } = report;
    warnings.length = 0;
    if (this.trouble) warnings.push(this.trouble);
    for (const [net, row] of shown) nodes[net].v = out[row];
    for (const { net, at } of sources) branches[net].i_ma = out[at] * 1e3;
    let i = 0;
    for (const part of this.parts.values()) {
      const row = branches[part.id];
      for (const pin in row.pins) row.pins[pin] = 0;
      row.warnings.length = 0;
      if (this.trouble?.part === part.id) row.warnings.push(this.trouble);
      part.branches.forEach((one, n) => {
        const ma = out[size + i] * 1e3;
        if (!isInside(one.from)) row.pins[one.from] += ma;
        if (!isInside(one.to)) row.pins[one.to] -= ma;
        if (row.rgb) row.rgb[n] = light(ma);
        if (most[size + i] > one.limit) row.warnings.push(tooMuch(part, one, most[size + i] * 1e3));
        i++;
      });
      const [first] = part.branches;
      if ('v' in row) [row.v, row.i_ma] = [out[first.a] - out[first.b], row.pins[first.from]];
      else row.i_ma = Object.values(row.pins).reduce((sum, ma) => sum + Math.max(ma, 0), 0); // with more than two pins: what goes in
      if (isRelay(part)) Object.assign(row, { isOn: part.branches[0].is, i_ma: out[size + i - part.branches.length] * 1e3 }); // of its coil
      if (isLamp(part)) row.brightness = row.rgb ? Math.max(...row.rgb) : light(row.i_ma);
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
const [STEP, COARSE] = [0.01, 0.05]; // volts that a capacitor changes in one step, and one that changes by more than FAST
const FAST = 1e-6; // volts per ns: nobody sees that any more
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
    this.homes = new Map(this.islands.flatMap((island) => [...island.circuit.parts.values()].filter((part) => !isLoad(part)).map(({ id }) => [id, island]))); // id of a part -> its island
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
    const { set, type } = island.circuit.parts.get(id);
    const look = (at) => {
      const { v, i_ma, brightness, rgb, isOn, warnings } = this.look(at).branches[id];
      return { ...(rgb ? { rgb: [...rgb] } : { level: brightness ?? +isOn, volts: v }), ma: i_ma, warnings: [...warnings] };
    };
    return { ...(set && { set: (value) => island.turn(id, value) }), ...((isLamp({ type }) || isRelay({ type })) && { look }) };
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
  known = new Map(); // what the pins do -> what follows. Without a capacitor that is all that counts, so each case is calculated only once. With transistors, gates and timers it also counts
  // what was before: that is how a flip-flop remembers

  // An average is of whole periods of PWM, see take() of Meter in board.js. If several pins have PWM, that of the slowest one.
  slowest = null; // its lead
  begun = 0; // when its last period began

  number = 0; // of the case that it is in, and of how many that have been calculated
  count = 0;

  // sum: of `out` over the time from `since` on. whole: the same, but only until the last period began. most: the highest of each since somebody last moved a control. Whoever looks
  // while a lamp that blinks is dark has to hear of too much current, too.
  constructor(netlist, live) {
    this.live = live;
    this.board = live.board;
    this.now = this.since = this.board.nanos; // until when everything is done
    this.circuit = new AnalogCircuit(netlist);
    this.leads = Object.entries(netlist.pins).map(([name, net]) => new Lead(this, name, this.circuit.rows.get(net), name in (netlist.outs ?? {})));
    this.leads.push(...netlist.parts.filter(isSpeaker).map(({ id }) => new Ear(this, id)));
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
    this.tell(at);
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
    const { capacitors, valves, timers } = circuit;
    if (capacitors.length) {
      circuit.step(0);
      this.measure();
      return;
    }
    const pins = [...circuit.pins.values()].map(({ state }) => state).join();
    const key = valves.length || timers.length ? `${pins} after ${this.number}` : pins;
    if (!known.has(key)) {
      if (known.size >= CASES) known.clear();
      const { out } = circuit;
      circuit.x.set(out.subarray(0, circuit.size)); // it goes on from there
      circuit.out = new Float64Array(out.length);
      circuit.step(Infinity);
      const decided = timers.map(({ is }) => is).join();
      const same = [...known.values()].find((one) => one.pins === pins && one.decided === decided && one.out.every((value, i) => Math.abs(value - circuit.out[i]) < 1e-6));
      known.set(key, same ?? { pins, decided, memory: timers.length && circuit.memory, out: circuit.out, trouble: circuit.trouble, number: ++this.count });
    }
    const { memory, out, trouble, number } = known.get(key);
    Object.assign(circuit, { out, trouble, ...(memory && { memory }) });
    this.number = number;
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
    this.pace = speed * LONGEST < STILL ? Infinity : Math.min(Math.max((speed > FAST ? COARSE : STEP) / speed, SHORTEST), LONGEST);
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

  tell(at = this.board.nanos) {
    for (const lead of this.leads) lead.tell(this.live.isDead ? 0 : this.circuit.out[lead.row], at);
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

// A pin of the chip in its circuit, or '@knob:OUT' or '@q:C', a voltage that another part gets, or '@sr:QA', an output of another chip.
class Lead {
  state = null; // what the chip does with it
  level = null; // high or low, for a pin that listens

  constructor(island, name, row, isOut) {
    const hasLoad = island.circuit.branches.some((one) => one.isLoad && (one.a === row || one.b === row)); // a motor or a buzzer
    Object.assign(this, { island, name, row, isOut, hasLoad, pin: name[0] === '@' ? null : island.board.pin[name] });
    if (isOut) island.board.watchDrive(name, () => this.drive(island.board.strong(name)));
  }

  // state: as for drive() of AnalogCircuit
  drive(state) {
    if (state === this.state) return;
    this.state = state;
    const { island, name } = this;
    island.late.push({ at: island.board.nanos, name, state });
    if (island.board.moment == null) island.follow(); // else more is coming
  }

  tell(exact, at) {
    if (this.isOut) return;
    const { board, circuit } = this.island;
    const volts = Math.round(exact * 1e6) / 1e6; // GMIN takes a few nanovolts away, and a knob in the middle would read 511 instead of 512
    if (!this.pin) return board.feed(this.name, this.hasLoad && !circuit.isHeld(this.row) ? null : volts > board.bench.volts / 2, { volts }, at); // null: nobody holds it, so a motor turns on freely
    if (this.pin.wire === null) board.analog(this.name, volts); // else somebody holds the pin from outside, and that counts
    const part = volts / board.bench.volts;
    const level = part > RISES || (part > FALLS && (this.level ?? part > 0.5));
    if (level === this.level) return;
    this.level = level;
    board.settle(this.pin);
  }
}

// What a loudspeaker makes of its current, for parts.js as '@speaker'. It moves whenever that changes, whichever way round it is wired, and also behind a capacitor. So this is high after the
// current has risen and low after it has fallen, and each period of a tone rises once.
class Ear {
  pin = null;
  isHigh = false;
  last = 0; // the amps, at the end of the way that they go now

  constructor(island, id) {
    const { size, branches, parts } = island.circuit;
    Object.assign(this, { island, name: `@${id}`, row: size + branches.indexOf(parts.get(id).branches[0]) });
  }

  tell(amps, at) {
    this.last = this.isHigh ? Math.max(this.last, amps) : Math.min(this.last, amps);
    if (Math.abs(amps - this.last) > FAINT) [this.isHigh, this.last] = [!this.isHigh, amps];
    this.island.board.feed(this.name, this.isHigh, undefined, at);
  }
}

// ---- In words --------------------------------------------------------------------------------

const light = (ma) => Math.min(Math.max(ma / 1e3 / RATED, 0), 1);
const about = (ma) => `~${+ma.toPrecision(2)} mA`; // no plan says enough about a real part for more digits
const short = (why, part) => ({ code: 'SHORT_CIRCUIT', ...(part && { part }), message: `A short circuit: ${why}. Nothing has power until that is gone` });
const tooMuch = ({ id, type, print }, { from, to, limit }, ma) => {
  const name = type === 'zener' ? 'One of 0.5 W' : print ? `${/^[FHILMNRSX]/.test(print) ? 'An' : 'A'} ${print}` : isRegulator({ type }) || type === 'ne555' ? 'It' : `Many a small ${type === 'diode' ? 'diode' : 'transistor'}`;
  const why = isLamp({ type }) ? `More than ${TOO_MUCH * 1e3} mA ruins an LED. Put a resistor in series, or a larger one` : `${name} carries no more than ${+(limit * 1e3).toPrecision(2)} mA`;
  return { code: 'OVERCURRENT', part: id, message: `${id}${type === 'rgb-led' ? ` (${from === 'COM' ? to : from})` : ''} gets ${about(ma)} (estimated). ${why}` };
};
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
