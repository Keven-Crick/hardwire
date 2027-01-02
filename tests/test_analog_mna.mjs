// Checks the voltages and currents of analog-mna.js: first against formulas and the laws of physics, then on virtual boards that run real programs.
//   node tests/test_analog_mna.mjs, or with everything else: node tests/sim.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TYPES } from '../hardwire/static/netlist.js';
import { circuitOf, partsOf } from '../hardwire/static/js/plan.js';
import { SerialLog } from '../hardwire/static/js/serial-log.js';
import { Signals } from '../hardwire/static/js/signals.js';
import { AnalogCircuit, islandsOf, LiveCircuit } from '../hardwire/static/js/sim/analog-mna.js';
import { Avr } from '../hardwire/static/js/sim/avr.js';
import { BENCHES } from '../hardwire/static/js/sim/bench.js';
import { Esp32 } from '../hardwire/static/js/sim/esp32.js';
import { readImage } from '../hardwire/static/js/sim/image.js';
import { connect } from '../hardwire/static/js/sim/parts.js';
import { Pico } from '../hardwire/static/js/sim/pico.js';

const near = (value, want, by, what) => assert.ok(Math.abs(value - want) <= by, `${what}: ${value}, expected ${want}, give or take ${by}`);
const close = (value, want, what) => near(value, want, Math.abs(want) * 1e-4, what);
const r = (id, a, b, value) => ({ id, type: 'resistor', value, pins: { 1: a, 2: b } });
const c = (id, a, b, value) => ({ id, type: 'capacitor', value, pins: { '+': a, '-': b } });
const led = (id, a, b, color) => ({ id, type: 'led', color, pins: { A: a, C: b } });
const button = (id, a, b) => ({ id, type: 'button', pins: { 1: a, 2: b } });
const transistor = (id, c, b, e, size = '2N3904') => ({ id, type: 'transistor', size, print: size, carries: TYPES.transistor.carries[size], flow: size === '2N3906' ? ['E', 'C'] : ['C', 'E'], pins: { C: c, B: b, E: e } });
const mosfet = (id, d, g, s) => ({ id, type: 'mosfet', size: 'IRLZ44N', pins: { D: d, G: g, S: s } });
const knob = (id, vcc, out, gnd, value) => ({ id, type: 'potentiometer', value, pins: { VCC: vcc, OUT: out, GND: gnd } });
const rails = { V: 5, GND: 0 };
const codes = ({ warnings }) => warnings.map(({ code }) => code);

function isFinite(report) {
  JSON.stringify(report, (key, value) => (typeof value === 'number' && assert.ok(Number.isFinite(value), `${key} is ${value}`), value));
  return report;
}

// Kirchhoff's law of currents, in amps: what the pins of the chip and the supplies give to a net goes into the parts on it. Returns the largest gap.
function gap({ parts, rails = {}, pins = {} }, { nodes, branches }) {
  const sums = new Map(Object.keys(nodes).map((net) => [net, 0]));
  const add = (net, ma) => sums.set(net, sums.get(net) + ma / 1e3);
  for (const { id, pins: ends } of parts) for (const [pin, net] of Object.entries(ends)) add(net, branches[id].pins[pin]);
  for (const [name, net] of Object.entries(pins)) add(net, -branches[`mcu:${name}`].i_ma);
  for (const [net, volts] of Object.entries(rails)) volts ? add(net, -branches[net].i_ma) : sums.delete(net); // ground takes the rest
  return Math.max(...[...sums.values()].map(Math.abs));
}

// ---- Resistors -------------------------------------------------------------------------------

{
  const two = { rails, parts: [r('r1', 'V', 'mid', '10k'), r('r2', 'mid', 'GND', '20k')] };
  const { nodes, branches } = new AnalogCircuit(two).solve();
  close(nodes.mid.v, (5 * 20) / 30, 'two resistors');
  close(branches.r1.i_ma, 5 / 30, 'their current');

  // 4.7k above 10k with 1M beside it, and a chain behind that: each net has to fit by itself.
  const more = { rails, parts: [r('r1', 'V', 'a', '4.7k'), r('r2', 'a', 'GND', '10k'), r('load', 'a', 'GND', '1M'), r('r3', 'a', 'b', '220'), r('r4', 'b', 'GND', '330'), r('r5', 'b', 'V', '2.2k')] };
  const loaded = { rails, parts: more.parts.slice(0, 3) };
  const below = 1 / (1 / 10e3 + 1 / 1e6);
  close(new AnalogCircuit(loaded).solve().nodes.a.v, (5 * below) / (4700 + below), 'three resistors');
  for (const some of [two, loaded, more]) assert.ok(gap(some, new AnalogCircuit(some).solve()) < 1e-9, 'the currents at a net add up to 0');
  console.log(`ok   dividers of 2 and 3 resistors, and the currents at each net add up to 0, to ${gap(more, new AnalogCircuit(more).solve()).toExponential(1)} A`);
}

// A knob gives less than its position says as soon as something takes a current from it.
{
  const parts = [knob('knob', 'V', 'out', 'GND', '10k')];
  const [free, loaded] = [parts, [...parts, r('load', 'out', 'GND', '10k')]].map((some) => new AnalogCircuit({ rails, parts: some }));
  const seen = [0, 0.25, 0.5, 0.75, 1].map((alpha) => {
    const [above, below] = [(1 - alpha) * 10e3, alpha * 10e3];
    const want = [alpha * 5, below && (5 * ((below * 10e3) / (below + 10e3))) / (above + (below * 10e3) / (below + 10e3))];
    return [free, loaded].map((circuit, i) => {
      circuit.set('knob', alpha * 100);
      const { v } = circuit.solve().nodes.out;
      near(v, want[i], 1e-4 * want[i] + 1e-5, `knob at ${alpha}`); // at its end it has 0.01 ohms, not 0
      return v.toFixed(3);
    });
  });
  assert.deepEqual(seen.map(([, v]) => v), ['0.000', '1.053', '2.000', '3.158', '5.000']);
  console.log(`ok   a knob of 10k at 0, 25, 50, 75 and 100 %: ${seen.map(([v]) => v).join(', ')} V, and with a load of 10k ${seen.map(([, v]) => v).join(', ')} V`);
}

// ---- Capacitors ------------------------------------------------------------------------------

// 10k and 100 uF: one second. Backward Euler is a little late, by a known amount: at most volts * step / 2 / e, and half of that with half the step.
{
  const parts = [{ id: 's', type: 'switch', pins: { COM: 'in', 1: 'V', 2: 'GND' } }, r('r', 'in', 'x', '10k'), c('c', 'x', 'GND', '100uF')];
  const off = [0.001, 0.0005].map((dt) => {
    const circuit = new AnalogCircuit({ rails, parts });
    const errors = [];
    let n = 0;
    const at = (t) => {
      for (; n < Math.round(t / dt); n++) circuit.step(dt);
      return circuit.present().nodes.x.v;
    };
    for (const t of [0.5, 1, 2, 5]) {
      const v = at(t);
      close(v, 5 * (1 - (1 + dt) ** -n), `${n} steps of backward Euler`);
      const late = 5 * Math.exp(-t) * t * (dt / 2);
      near(v, 5 * (1 - Math.exp(-t)), late * 1.02, `after ${t} s`);
      errors.push(Math.abs(v - 5 * (1 - Math.exp(-t))));
    }
    assert.equal(circuit.solve().nodes.x.v.toFixed(6), '5.000000', 'full');
    circuit.set('s', true); // and empty again
    n = 0;
    near(at(1), 5 * Math.exp(-1), 5 * Math.exp(-1) * (dt / 2) * 1.02, 'a second after the switch');
    return errors;
  });
  off[0].forEach((error, i) => near(error / off[1][i], 2, 0.02, 'half the step, half the error'));
  console.log(`ok   10k and 100 uF after 0.5, 1, 2 and 5 s: off by ${off[0].map((error) => (error * 1e3).toFixed(2)).join(', ')} mV with steps of 1 ms, half of that with 0.5 ms`);
}

// ---- LEDs ------------------------------------------------------------------------------------

// The same LED without this file: the current with which the voltages along the way add up to the supply, by bisection. Also any other diode that has these volts at so many amps.
function current(supply, ohms, volts, amps = 0.01, thermal = 2 * 0.02585, series = 15) {
  const leak = amps / (Math.exp((volts - amps * series) / thermal) - 1);
  if (supply < 0) return -leak * 1e3;
  let [low, high] = [0, supply / ohms];
  for (let i = 0; i < 200; i++) {
    const amps = (low + high) / 2;
    if (amps * (ohms + series) + thermal * Math.log(amps / leak + 1) < supply) low = amps;
    else high = amps;
  }
  return low * 1e3;
}

{
  const says = [];
  for (const [color, volts] of Object.entries({ red: 1.8, yellow: 2, green: 2.2, blue: 3.1, white: 3.1 })) {
    for (const supply of [3.3, 5]) {
      const on = (...ends) => new AnalogCircuit({ rails: { V: supply, GND: 0 }, parts: [r('r', 'V', 'a', '220'), led('led', ...ends, color)] }).solve();
      const { branches, warnings } = on('a', 'GND');
      const { v, i_ma, brightness } = branches.led;
      close(i_ma, current(supply, 220, volts), `${color} with ${supply} V`);
      close(v + (i_ma / 1e3) * 220, supply, 'the voltages add up');
      near(v, volts, 0.25, `the voltage of ${color}`);
      close(brightness, Math.min(i_ma / 10, 1), 'its light');
      assert.deepEqual(warnings, []);
      const back = on('GND', 'a').branches.led;
      assert.ok(Math.abs(back.i_ma) < 1e-9 && back.brightness === 0, `${color} the wrong way round: ${back.i_ma} mA`);
      if (color === 'red' || color === 'blue') says.push(`${color} ${supply} V: ${i_ma.toFixed(2)} mA at ${v.toFixed(2)} V, ${Math.round(brightness * 100)} %`);
    }
    // The voltage by which a colour is known is that at 10 mA.
    const [{ v }] = [new AnalogCircuit({ rails: { V: volts + 1, GND: 0 }, parts: [r('r', 'V', 'a', '100'), led('led', 'a', 'GND', color)] }).solve().branches.led];
    near(v, volts, 1e-6, `${color} at 10 mA`);
  }
  // Three in one case, each with a resistor of its own. That of the blue one is too small.
  for (const [common, com, rail] of [['cathode', 'GND', 'V'], ['anode', 'V', 'GND']]) {
    const lamp = { id: 'rgb', type: 'rgb-led', common, pins: { R: 'r', G: 'g', B: 'b', COM: com } };
    const { branches, warnings } = new AnalogCircuit({ rails, parts: [lamp, r('x', rail, 'r', '220'), r('y', rail, 'g', '330'), r('z', rail, 'b', '10')] }).solve();
    const want = [current(5, 220, 1.8), current(5, 330, 3.1), current(5, 10, 3.1)];
    branches.rgb.rgb.forEach((light, i) => close(light, Math.min(want[i] / 10, 1), `common ${common}, light ${i}`));
    close(branches.rgb.i_ma, want.reduce((sum, ma) => sum + ma), 'all three together');
    assert.deepEqual(warnings.map(({ code, message }) => [code, message.slice(0, 7)]), [['OVERCURRENT', 'rgb (B)']]);
  }
  console.log(`ok   LEDs with 220 ohms, none the wrong way round, and RGB LEDs. ${says.join('; ')}`);
}

// The diodes, against what onsemi shows for a 1N4148 and, between that and what Vishay shows, for a 1N4007, at 25 degrees
{
  const diode = (size, supply, ohms) => new AnalogCircuit({ rails: { V: supply, GND: 0 }, parts: [r('r', 'V', 'a', `${ohms}`), { id: 'd', type: 'diode', size, print: size, carries: TYPES.diode.carries[size], pins: { A: 'a', K: 'GND' } }] }).solve();
  for (const [size, ...points] of [['1N4148', [0.1, 0.5], [1, 0.617], [10, 0.733], [100, 0.91]], ['1N4007', [100, 0.775], [1000, 0.92]], ['1N5817', [1000, 0.39]]]) {
    for (const [ma, volts] of points) near(diode(size, 50, Math.round(((50 - volts) / ma) * 1e3)).branches.d.v, volts, 0.01, `a ${size} with ${ma} mA`);
  }
  assert.deepEqual(['1N4148', '1N4007', '1N5817'].map((size) => diode(size, 50, 100).warnings.map(({ message }) => message.split('. ')[1]).join()), ['A 1N4148 carries no more than 300 mA', '', '']);
  console.log('ok   a 1N4148, a 1N4007 and a 1N5817 lose the volts that their datasheets show');
}

// A zener diode, against the ranges that onsemi gives for a BZX84C at 1, 5 and 20 mA, and from 27 V on at 0.1, 2 and 10 mA
{
  const zener = (id, k, a, volts) => ({ id, type: 'zener', volts, pins: { A: a, K: k } });
  for (const [volts, ...ranges] of [[2.4, [1.7, 2.1], [2.2, 2.6], [2.6, 3.2]], [3.3, [2.3, 2.9], [3.1, 3.5], [3.6, 4.2]], [5.1, [4.2, 5.3], [4.8, 5.4], [5, 5.9]], [12, [11.2, 12.7], [11.4, 12.7], [11.4, 12.9]], [33, [30.8, 35], [31, 35], [31.1, 35.4]]]) {
    ranges.forEach(([low, high], i) => {
      const ma = (volts < 27 ? [1, 5, 20] : [0.1, 2, 10])[i];
      const { v, i_ma } = new AnalogCircuit({ rails: { V: 200, GND: 0 }, parts: [r('r', 'V', 'k', `${Math.round(((200 - volts) / ma) * 1e3)}`), zener('z', 'k', 'GND', volts)] }).solve().branches.z;
      near(i_ma, ma, ma * 0.02, `the current through one of ${volts} V`);
      assert.ok(v >= low && v <= high, `one of ${volts} V holds ${v} V with ${ma} mA, expected ${low} to ${high}`);
    });
  }
  // 12 V for a pin through 2.4k. Turned, it is a diode like any other. Without a resistor it burns. Two against each other hold both ways.
  const solved = (...parts) => [{ rails: { V: 12, GND: 0 }, parts }].map((net) => [net, isFinite(new AnalogCircuit(net).solve())])[0];
  const [, right] = solved(r('r', 'V', 'k', '2.4k'), zener('z', 'k', 'GND', 3.3));
  near(right.nodes.k.v, 3.2, 0.1, 'what it lets a pin get');
  near(solved(r('r', 'V', 'k', '2.4k'), zener('z', 'GND', 'k', 3.3))[1].nodes.k.v, 0.75, 0.05, 'turned');
  assert.deepEqual([codes(right), codes(solved(zener('z', 'V', 'GND', 3.3))[1])], [[], ['OVERCURRENT']]);
  const [net, both] = solved(r('r', 'V', 'k', '1k'), zener('z', 'k', 'm', 4.7), zener('y', 'GND', 'm', 4.7));
  near(both.nodes.k.v, 5.5, 0.2, 'two against each other');
  assert.ok(gap(net, both) < 1e-9, 'the currents at a net add up to 0');
  console.log(`ok   zener diodes of 2.4 to 33 V hold what their datasheet says. 12 V through 2.4k and one of 3.3 V: ${right.nodes.k.v.toFixed(2)} V with ${right.branches.z.i_ma.toFixed(1)} mA`);
}

// A regulator holds its voltage. With too little at IN it gives what is left, as its datasheet says, and nothing comes back through it. An LM317 gives what its two resistors say.
{
  const regulator = (type, pins, of = {}) => ({ id: 'reg', type, ...of, pins: { IN: 'V', OUT: 'out', ...pins } });
  const gives = (volts, load, ...parts) => {
    const net = { rails: { V: volts, GND: 0 }, parts: [...parts, r('load', 'out', 'GND', load)] };
    const report = isFinite(new AnalogCircuit(net).solve());
    assert.ok(gap(net, report) < 1e-9, 'the currents at a net add up to 0');
    return report.nodes.out.v;
  };
  const [usual, low] = [['L7805', 5], ['LD1117V33', 3.3]].map(([size, volts]) => regulator('regulator', { GND: 'GND' }, { size, volts, carries: TYPES.regulator.carries[size] }));
  for (const [part, volts, load, want, by] of [[usual, 9, '10', 5, 0.05], [usual, 7, '5.1', 4.95, 0.1], [usual, 6, '100', 4.5, 0.2], [usual, 1, '100', 0, 1e-3], [low, 5, '6.8', 3.3, 0.05], [low, 4, '33', 3, 0.05]])
    near(gives(volts, load, part), want, by, `${part.size} with ${volts} V`);
  const adjustable = (ohms) => [regulator('lm317', { ADJ: 'adj' }), r('r1', 'out', 'adj', '240'), r('r2', 'adj', 'GND', ohms)];
  for (const [ohms, want] of [['390', 3.28], ['750', 5.16], ['1.5k', 9.06]]) near(gives(15, '100', ...adjustable(ohms)), want, 0.03, `an LM317 with ${ohms}`);
  const held = { rails: { usb: 5, GND: 0 }, parts: [{ ...usual, pins: { IN: 'in', GND: 'GND', OUT: 'usb' } }, r('r', 'in', 'GND', '1k')] };
  near(new AnalogCircuit(held).solve().nodes.in.v, 0, 1e-6, 'nothing comes back');
  const parts = [{ id: 'mcu', type: 'uno' }, { id: 'bat', type: 'battery', size: '9V', volts: 9 }, { id: 's', type: 'switch' }, { ...usual, pins: undefined }, { id: 'arm', type: 'sg90' }];
  const plan = { parts, wires: ['bat:+ s:COM', 's:2 reg:IN', 'bat:- reg:GND', 'mcu:GND bat:-', 'reg:OUT arm:VCC', 'arm:GND bat:-', 'arm:SIG mcu:D9'].map((w) => Object.fromEntries(w.split(' ').map((end, i) => [['from', 'to'][i], end]))) };
  const circuit = new AnalogCircuit(circuitOf(plan, 'uno'));
  const fed = [false, true].map((isOn) => (circuit.set('s', isOn), circuit.solve().nodes['reg:OUT'].v));
  near(fed[0], 0, 1e-6, 'a servo behind a regulator that gets nothing');
  near(fed[1], 5, 0.1, 'and with its battery');
  console.log(`ok   regulators: an L7805 gives ${gives(9, '10', usual).toFixed(2)} V from 9 and ${gives(6, '100', usual).toFixed(2)} from 6, and an LM317 with 240 ohms and 1.5k ${gives(15, '100', ...adjustable('1.5k')).toFixed(2)} V`);
}

// Op-amps: an amplifier keeps to its two resistors until its output can't get any further, one without feedback compares, and one with feedback to + has two thresholds. With a capacitor it swings.
{
  const amp = (size, plus, minus, out) => ({ id: 'amp', type: 'lm358', size, carries: TYPES.lm358.carries[size], pins: { VCC: 'V', GND: 'GND', 'IN1+': plus, 'IN1-': minus, OUT1: out, 'IN2+': 'GND', 'IN2-': 'free', OUT2: 'free' } });
  const gives = (size, volts, parts) => {
    const net = { rails: { ...rails, in: volts }, parts: [amp(size, 'in', 'fb', 'out'), ...parts] };
    const report = isFinite(new AnalogCircuit(net).solve());
    assert.ok(gap(net, report) < 1e-9, 'the currents at a net add up to 0');
    return report.nodes.out.v;
  };
  const times11 = [r('r1', 'out', 'fb', '10k'), r('r2', 'fb', 'GND', '1k')];
  for (const volts of [0.02, 0.1, 0.3]) near(gives('LM358', volts, times11), 11 * volts, 0.005, `${volts} V times 11`);
  for (const [size, least, most] of [['LM358', 3.5, 3.95], ['MCP6002', 4.95, 5]]) assert.ok(gives(size, 1, times11) >= least && gives(size, 1, times11) <= most, `the output of an ${size} with 5 V ends at ${gives(size, 1, times11)} V`);
  const follower = [transistor('q', 'V', 'base', 'fb'), r('load', 'fb', 'GND', '100')]; // with a transistor for more current. What counts is behind that
  near(new AnalogCircuit({ rails: { ...rails, in: 2 }, parts: [amp('LM358', 'in', 'fb', 'base'), ...follower] }).solve().nodes.fb.v, 2, 1e-3, 'a follower with a transistor in its loop');
  const split = amp('TL072', 'GND', 'fb', 'out');
  const turned = new AnalogCircuit({ rails: { V: 9, minus: -9, GND: 0, in: 1 }, parts: [{ ...split, pins: { ...split.pins, GND: 'minus' } }, r('r1', 'in', 'fb', '10k'), r('r2', 'out', 'fb', '20k')] });
  near(turned.solve().nodes.out.v, -2, 0.01, 'twice the signal, turned around, with a supply below ground');
  const trigger = new AnalogCircuit({ rails: { ...rails, ref: 2 }, parts: [amp('MCP6002', 'p', 'in', 'out'), r('a', 'ref', 'p', '10k'), r('b', 'out', 'p', '47k'), knob('pot', 'V', 'in', 'GND', '1k')] });
  const high = [30, 48, 56, 48, 38, 30].map((percent) => (trigger.set('pot', percent), trigger.solve().nodes.out.v > 2.5));
  assert.deepEqual(high, [true, true, false, false, false, true], 'it turns at 2.53 V on the way up and at 1.65 V on the way down');
  const swings = new AnalogCircuit({ rails, parts: [amp('MCP6002', 'p', 'm', 'out'), r('r1', 'V', 'p', '100k'), r('r2', 'p', 'GND', '100k'), r('r3', 'out', 'p', '100k'), r('r', 'out', 'm', '100k'), c('c', 'm', 'GND', '1uF')] });
  const turns = [];
  for (let ms = 0, was = true; ms < 1000; ms++) {
    const isHigh = swings.solve(1e-3).nodes.out.v > 2.5;
    if (isHigh !== was) turns.push(ms);
    was = isHigh;
  }
  near(turns.at(-1) - turns.at(-3), 2 * Math.log(2) * 100, 3, 'from a third to two thirds of its supply and back, in ms');
  console.log(`ok   op-amps: 0.3 V times 11 is ${gives('LM358', 0.3, times11).toFixed(2)} V, an LM358 with 5 V ends at ${gives('LM358', 1, times11).toFixed(2)} and an MCP6002 at ${gives('MCP6002', 1, times11).toFixed(2)}, and one with 100k and 1uF swings with ${(1000 / (turns.at(-1) - turns.at(-3))).toFixed(1)} Hz`);
}

// A phototransistor: 0.33 mA at 100 %, so with 10k its volts follow the light up to the supply. Turned around it sees next to nothing
{
  const volts = (c1, e, supply, percent) => {
    const circuit = new AnalogCircuit({ rails: { V: supply, GND: 0 }, parts: [{ id: 'eye', type: 'phototransistor', pins: { C: c1, E: e } }, r('r', 'out', 'GND', '10k')] });
    circuit.set('eye', percent);
    return isFinite(circuit.solve()).nodes.out.v;
  };
  for (const percent of [0, 30, 60, 100]) near(volts('V', 'out', 5, percent), 0.033 * percent, 0.001, `${percent} % of the light`);
  assert.ok(volts('V', 'out', 3.3, 100) > 3, 'with 3.3 V it ends just below that');
  assert.ok(volts('out', 'V', 5, 100) < 0.05, 'turned around');
  console.log('ok   a phototransistor with 10k gives 0.033 V for each percent of light, and turned around next to nothing');
}

// Gates: what each of them gives for what goes in, with the 0.2 V that the datasheet says they lose at 4 mA. Two NORs remember, three inverters in a ring never come to rest, and a 74HC14 with a
// resistor and a capacitor swings
{
  const gate = (size, pins) => ({ id: 'g', type: Object.keys(TYPES).find((type) => TYPES[type].settings?.size?.includes(size)), size, carries: TYPES['74hc00'].carries['74HC00'], pins: { VCC: 'V', GND: 'GND', ...pins } });
  const gives = (size, a, b) => {
    const net = { rails: { ...rails, a: 5 * a, b: 5 * b }, parts: [gate(size, { '1A': 'a', ...(/04|14/.test(size) ? {} : { '1B': 'b' }), '1Y': 'y' }), r('load', 'y', 'half', '500'), r('up', 'V', 'half', '10'), r('down', 'half', 'GND', '10')] };
    const report = isFinite(new AnalogCircuit(net).solve());
    assert.ok(gap(net, report) < 1e-9, 'the currents at a net add up to 0');
    near(Math.abs(report.nodes.y.v - 2.5), 2.3, 0.02, `${size} with 4.5 mA`);
    return +(report.nodes.y.v > 2.5);
  };
  const table = { '74HC00': '1110', '74HC02': '1000', '74HC04': '1100', '74HC08': '0001', '74HC14': '1100', '74HC32': '0111', '74HC86': '0110' };
  for (const [size, wanted] of Object.entries(table)) assert.equal([[0, 0], [0, 1], [1, 0], [1, 1]].map(([a, b]) => gives(size, a, b)).join(''), wanted, size);
  const latch = new AnalogCircuit({ rails, parts: [gate('74HC02', { '1A': 'reset', '1B': 'other', '1Y': 'q', '2A': 'q', '2B': 'set', '2Y': 'other' })], pins: { D2: 'set', D3: 'reset' } });
  const after = ([set, reset]) => (latch.drive('D2', !!set), latch.drive('D3', !!reset), latch.solve().nodes.q.v > 2.5);
  assert.deepEqual([[0, 1], [0, 0], [1, 0], [0, 0], [0, 1], [0, 0]].map(after), [false, false, true, true, false, false], 'two NORs remember');
  const ring = new AnalogCircuit({ rails, parts: [gate('74HC04', { '1A': 'z', '1Y': 'x', '2A': 'x', '2Y': 'y', '3A': 'y', '3Y': 'z' })] }).solve();
  assert.deepEqual(codes(isFinite(ring)), [], 'three inverters in a ring');
  const swings = new AnalogCircuit({ rails, parts: [gate('74HC14', { '1A': 'c', '1Y': 'y' }), r('r', 'y', 'c', '100k'), c('c', 'c', 'GND', '1uF')] });
  const turns = [];
  for (let ms = 0, was = true; ms < 500; ms++) {
    const isHigh = swings.solve(1e-3).nodes.y.v > 2.5;
    if (isHigh !== was) turns.push(ms);
    was = isHigh;
  }
  near(turns.at(-1) - turns.at(-3), 100 * Math.log((0.65 / 0.45) * (0.55 / 0.35)), 2, 'from 35 to 55 % of its supply and back, in ms');
  const shift = (a, oe) => new AnalogCircuit({ rails: { ...rails, a, oe }, parts: [gate('74AHCT125', { '1A': 'a', '1OE': 'oe', '1Y': 'y' }), r('up', 'V', 'y', '10k'), r('down', 'y', 'GND', '10k')] }).solve().nodes.y.v.toFixed(1);
  assert.deepEqual([[3.3, 0], [2, 0], [0.8, 0], [0, 0], [3.3, 3.3], [0, 3.3]].map((some) => shift(...some)), ['5.0', '5.0', '0.0', '0.0', '2.5', '2.5'], 'a level shifter: 2 V are high, and with OE high it lets go');
  console.log(`ok   gates: seven chips give what their tables say, two NORs remember, and a 74HC14 with 100k and 1uF takes ${turns.at(-1) - turns.at(-3)} ms for each turn`);
}

// A bare relay behind a transistor. Its coil takes 72 mA, and its contacts switch a motor and a lamp with a supply of their own. In between it keeps what it was
{
  const relay = { id: 'k', type: 'bare-relay', volts: 5, pins: { COIL1: 'coil', COIL2: 'GND', COM: 'far', NO: 'fan', NC: 'lamp' } };
  const look = (circuit) => (({ branches: { k, fan, lamp } }) => [k.isOn, fan.i_ma > 100, lamp.i_ma > 1])(isFinite(circuit.solve()));
  const at = (volts) => ({ rails: { coil: volts, far: 12, GND: 0 }, parts: [relay, { id: 'fan', type: 'dc-motor', pins: { '+': 'fan', '-': 'GND' } }, led('lamp', 'lamp', 'end', 'green'), r('r', 'end', 'GND', '1k')] });
  assert.deepEqual([0, 3.5, 4, 5].map((volts) => look(new AnalogCircuit(at(volts)))), [[false, false, true], [false, false, true], [true, true, false], [true, true, false]], 'it switches on at 3.75 V');
  const slow = new AnalogCircuit({ ...at(0), rails: { V: 5, far: 12, GND: 0 }, parts: [...at(0).parts, knob('pot', 'V', 'coil', 'GND', '1')] }); // a knob of 1 ohm moves the volts at the coil
  assert.deepEqual([40, 80, 40, 20].map((percent) => (slow.set('pot', percent), look(slow)[0])), [false, true, true, false], 'and off at 1.25 V');
  near(new AnalogCircuit(at(5)).solve().branches.k.i_ma, 72, 1, 'what its coil takes');
  console.log('ok   a bare relay switches on at 75 % of its volts and off at a quarter, and what hangs on its contacts follows');
}

// ---- Transistors -----------------------------------------------------------------------------

{
  // As switches they lose next to nothing of the light of an LED. PNP: low at the base switches it on.
  const full = current(5, 220, 1.8);
  const lamp = [r('r', 'V', 'a', '220'), led('led', 'a', 'c', 'red')];
  for (const [name, isOn, ...parts] of [
    ['NPN', true, r('rb', 'in', 'b', '1k'), transistor('q', 'c', 'b', 'GND'), ...lamp],
    ['PNP', false, r('rb', 'in', 'b', '1k'), transistor('q', 'c', 'b', 'V', '2N3906'), r('r', 'c', 'a', '220'), led('led', 'a', 'GND', 'red')],
    ['MOSFET', true, mosfet('q', 'c', 'in', 'GND'), ...lamp],
  ]) {
    const circuit = new AnalogCircuit({ rails, pins: { D2: 'in' }, parts });
    for (const level of [isOn, !isOn, isOn]) {
      circuit.drive('D2', level);
      near(isFinite(circuit.solve()).branches.led.i_ma, level === isOn ? full : 0, full * 0.015, `an LED behind a transistor, ${name}, with ${level}`);
    }
  }
  // Its gain, where it is neither open nor shut. The ohms of the MOSFET are those in its datasheet, at 5 and at 4 V.
  const half = new AnalogCircuit({ rails, parts: [r('rb', 'V', 'b', '470k'), transistor('q', 'c', 'b', 'GND'), r('rc', 'V', 'c', '1k')] }).solve().branches.q;
  near(half.pins.C / half.pins.B, 200, 12, 'the gain of a 2N3904');
  for (const [gate, ohms] of [[5, 0.025], [4, 0.035]]) {
    const { v, i_ma } = new AnalogCircuit({ rails: { ...rails, gate }, parts: [mosfet('q', 'c', 'gate', 'GND'), r('r', 'V', 'c', '5')] }).solve().branches.q;
    near(v / (i_ma / 1e3), ohms, 0.001, `an IRLZ44N with ${gate} V at G`);
  }
  const hot = new AnalogCircuit({ rails: { V: 12, GND: 0 }, parts: [r('rb', 'V', 'b', '1k'), transistor('q', 'c', 'b', 'GND', 'BC547'), r('r', 'V', 'c', '47')] }).solve();
  assert.match(hot.warnings[0].message, /^q gets ~2[56]0 mA \(estimated\)\. A BC547 carries no more than 100 mA$/);

  // Two of them remember which pin was high last. Nothing in the circuit has changed since then, so only the way there makes the difference.
  const two = [transistor('q', 'c', 'b', 'GND'), transistor('p', 'd', 'a', 'GND'), r('r1', 'V', 'c', '1k'), r('r2', 'V', 'd', '1k'), r('r3', 'c', 'a', '10k'), r('r4', 'd', 'b', '10k'), r('r5', 'set', 'b', '10k'), r('r6', 'reset', 'a', '10k')];
  const meter = { beat: () => 0 };
  const board = { nanos: 0, bench: { volts: 5 }, pin: { D2: { meter }, D3: { meter } }, catchUp() {}, settle() {}, analog() {} };
  const live = new LiveCircuit({ rails, pins: { D2: 'set', D3: 'reset' }, parts: two, supplies: [] }, board);
  const seen = ['D2', 'D3', 'D2', 'D2', 'D3'].map((name) => {
    for (const level of [true, null]) board.pin[name].lead.drive(level);
    board.nanos += 1e6;
    return live.look(board.nanos).nodes.c.v < 0.3;
  });
  assert.deepEqual(seen, [true, false, true, true, false], 'a flip-flop');
  console.log(`ok   transistors: NPN, PNP and MOSFET switch an LED of ${full.toFixed(1)} mA, a gain of ${(half.pins.C / half.pins.B).toFixed(0)}, 0.025 and 0.035 ohms, too much current, and two that remember`);
}

// ---- Sensors, and the resistors in the chip --------------------------------------------------

{
  const volts = (parts, value) => {
    const circuit = new AnalogCircuit({ rails, parts });
    circuit.set('s', value);
    return circuit.solve().nodes.out.v;
  };
  // What they give by themselves, as in parts.js, and with something that takes a current: each has a resistance inside.
  for (const [type, value, want, ohms] of [['tmp36', 22.5, 0.725, 100], ['tmp36', -40, 0.1, 100], ['soil-moisture', 60, 1.75, 10e3], ['light-sensor', 60, 3, 4e3]]) {
    const sensor = { id: 's', type, pins: { VCC: 'V', OUT: 'out', GND: 'GND' } };
    close(volts([sensor], value), want, type);
    close(volts([sensor, r('load', 'out', 'GND', '10k')], value), (want * 10e3) / (10e3 + ohms), `${type} with a load of 10k`);
    near(volts([{ ...sensor, pins: { ...sensor.pins, VCC: 'nowhere' } }], value), 0, 1e-6, `${type} without power`);
  }

  const circuit = new AnalogCircuit({ rails, pins: { D2: 'a', D3: 'b' }, parts: [r('down', 'a', 'GND', '45k'), r('up', 'b', 'V', '45k')] });
  for (const [state, a, b] of [[null, 0, 5], ['up', 2.5, 5], ['down', 0, 2.5], [true, 5 / (1 + 35 / 45e3), 5], [false, 0, 5 / (1 + 45e3 / 35)]]) {
    circuit.drive('D2', state);
    circuit.drive('D3', state);
    const { nodes } = circuit.solve();
    near(nodes.a.v, a, 1e-4 * a + 1e-6, `a pin that is ${state}, with 45k to ground`);
    near(nodes.b.v, b, 1e-4 * b + 1e-6, `a pin that is ${state}, with 45k to the supply`);
  }
  assert.throws(() => circuit.drive('D2', 'high'), { name: 'RangeError', message: "D2 can't be high" });
  assert.throws(() => circuit.drive('D9', true), RangeError);
  console.log('ok   sensors with and without a load, and without power; pull-ups and pull-downs of the chip');
}

// ---- What is wrong on purpose ----------------------------------------------------------------

{
  // An LED without a resistor, at the supply and at a pin of the chip.
  const bare = isFinite(new AnalogCircuit({ rails, parts: [led('led', 'V', 'GND', 'red')] }).solve());
  assert.deepEqual([codes(bare), codes(bare.branches.led)], [['OVERCURRENT'], ['OVERCURRENT']]);
  assert.match(bare.warnings[0].message, /^led gets ~210 mA \(estimated\)/);
  close(bare.branches.led.i_ma, current(5, 1e-9, 1.8), 'only its own resistance limits it');
  const pin = new AnalogCircuit({ rails, pins: { D9: 'a' }, parts: [led('led', 'a', 'GND', 'red')] });
  pin.drive('D9', true);
  close(pin.solve().branches.led.i_ma, current(5, 35, 1.8), 'at a pin');
  assert.deepEqual(codes(pin.report), ['OVERCURRENT']);
  close(pin.report.branches['mcu:D9'].i_ma, pin.report.branches.led.i_ma, 'and the pin gives it');
  pin.drive('D9', false);
  assert.deepEqual([pin.solve().warnings, Math.abs(pin.report.branches.led.i_ma) < 1e-9], [[], true]);

  // A button between supply and ground: nothing has power, and once it is let go everything is as before.
  const circuit = new AnalogCircuit({ rails, parts: [button('a', 'V', 'GND'), r('r', 'V', 'x', '1k'), led('led', 'x', 'GND', 'green'), c('c', 'x', 'GND', '10uF')] });
  const { v } = circuit.solve().nodes.x;
  circuit.set('a', true);
  for (const dt of [0, 0.001, undefined]) {
    const { nodes, branches, warnings } = isFinite(circuit.solve(dt));
    assert.deepEqual([codes({ warnings }), warnings[0].part], [['SHORT_CIRCUIT'], 'a']);
    assert.ok(Object.values(nodes).every((node) => node.v === 0) && Object.values(branches).every(({ i_ma }) => i_ma === 0), 'something has power');
  }
  circuit.set('a', false);
  assert.deepEqual([circuit.solve().warnings, circuit.report.nodes.x.v.toFixed(9)], [[], v.toFixed(9)]);
  // The same with a wire, which a plan can have by mistake. An empty capacitor takes a lot for a moment, but is no short circuit.
  assert.deepEqual(codes(isFinite(new AnalogCircuit({ rails, shorts: [['mcu:5V', 'mcu:GND']], parts: [r('r', 'V', 'GND', '1k')] }).solve())), ['SHORT_CIRCUIT']);
  assert.deepEqual(codes(isFinite(new AnalogCircuit({ rails: { V: 5, W: 3.3, GND: 0 }, parts: [r('r', 'V', 'W', '1')] }).solve())), []); // 1.7 A
  const rush = new AnalogCircuit({ rails, parts: [button('a', 'V', 'x'), c('c', 'x', 'GND', '1000uF')] });
  rush.set('a', true);
  assert.deepEqual([codes(isFinite(rush.solve(1e-6))), codes(rush.solve(1)), rush.report.nodes.x.v.toFixed(3)], [[], [], '5.000']);

  // Nets that nothing holds, also with a capacitor so large that rounding errors could count. They don't change what is beside them.
  const loose = [r('r3', 'p', 'q', '1k'), led('led', 'q', 's', 'red'), c('big', 'm', 'n', '4700uF'), c('huge', 'n', 'o', '1F'), button('b', 'o', 't'), knob('k', 'u', 'v', 'w', '10k'), { id: 'none', type: 'resistor', value: '1M' }];
  const beside = new AnalogCircuit({ rails, parts: [r('r1', 'V', 'mid', '10k'), r('r2', 'mid', 'GND', '10k'), ...loose] });
  for (const isDown of [false, true]) {
    beside.set('b', isDown);
    for (const dt of [0, 1e-6, 0.01, undefined]) {
      const { nodes, warnings } = isFinite(beside.solve(dt));
      assert.deepEqual(warnings, []);
      close(nodes.mid.v, 2.5, 'the divider beside them');
      for (const net of ['p', 'q', 's', 'm', 'n', 'o', 'u', 'v', 'w', 'none:1']) near(nodes[net].v, 0, 1e-6, `the loose net ${net}`);
    }
  }

  // Behind an LED a loose net has nearly the voltage of the supply: only the 1e12 ohms to ground take something from it.
  for (const [color, volts] of [['red', 1.8], ['blue', 3.1]]) near(new AnalogCircuit({ rails, parts: [led('led', 'V', 'open', color)] }).solve().nodes.open.v, current(5, 1e12, volts) * 1e9, 5e-4, `a loose net behind a ${color} LED`);
  // Six LEDs at a battery, and no way to ground. Here Newton's method goes round in circles if nobody looks whether a round goes too far.
  const ring = { rails: { V: 9, GND: 0 }, parts: [led('a', 'V', 'x', 'green'), led('b', 'V', 'y', 'red'), led('c', 'x', 'z', 'green'), led('d', 'z', 'x', 'green'), led('e', 'y', 'z', 'red'), led('f', 'y', 'z', 'red')] };
  const ringed = isFinite(new AnalogCircuit(ring).solve());
  assert.deepEqual(ringed.warnings, []);
  assert.ok(gap(ring, ringed) < 1e-11, `${gap(ring, ringed)} A are missing in the ring`);

  // Values that can't be.
  for (const value of ['0', '0k', '-5', '-4.7k', 'NaN', 'Infinity', 'much', '', '5q', '10uF', null]) assert.throws(() => new AnalogCircuit({ rails, parts: [r('r', 'V', 'GND', value)] }), { name: 'RangeError', message: /^r: .*is not a resistance/ }, `${value} ohms`);
  for (const value of ['0uF', '-10uF', '10', '10k', 'NaN', null]) assert.throws(() => new AnalogCircuit({ rails, parts: [c('c', 'V', 'GND', value)] }), { name: 'RangeError', message: /^c: .*is not a capacitance/ }, `${value} farads`);
  for (const dt of [-1, NaN, '1 s']) assert.throws(() => beside.solve(dt), RangeError);
  for (const [id, value] of [['k', NaN], ['k', Infinity], ['r1', 50], ['nobody', 50]]) assert.throws(() => beside.set(id, value), RangeError);
  assert.throws(() => new AnalogCircuit({ parts: [{ id: 'x', type: 'flux-capacitor' }] }), TypeError);
  console.log('ok   an LED without a resistor, a short circuit by a button and by a wire, loose nets, and values that can\'t be');
}

// ---- Any circuit -----------------------------------------------------------------------------

// Random circuits. The currents at each net have to add up to 0, and each part has to obey its own law. Only one answer does both, so there is nothing to compare it with.
{
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const VOLTS = { red: 1.8, yellow: 2, green: 2.2, blue: 3.1 };
  const OHMS = { 47: 47, 220: 220, '1k': 1e3, '4.7k': 4.7e3, '10k': 10e3, '1M': 1e6 };
  let [worst, shorted, lit, steps] = [0, 0, 0, 0];
  for (let n = 0; n < 400; n++) {
    const nets = ['V', 'W', 'GND', ...Array.from({ length: 2 + Math.floor(random() * 12) }, (_, i) => `n${i}`)];
    const parts = Array.from({ length: 4 + Math.floor(random() * 20) }, (_, i) => {
      const [a, b, z] = [pick(nets), pick(nets), pick(nets)];
      const make = pick([
        () => r(`p${i}`, a, b, pick(Object.keys(OHMS))),
        () => led(`p${i}`, a, b, pick(Object.keys(VOLTS))),
        () => c(`p${i}`, a, b, pick(['100nF', '10uF', '1000uF'])),
        () => button(`p${i}`, a, b),
        () => knob(`p${i}`, a, b, z, '10k'),
      ]);
      return make();
    });
    const netlist = { rails: { V: 5, W: 3.3, GND: 0 }, pins: { D1: 'n0', D2: 'n1' }, parts };
    const circuit = new AnalogCircuit(netlist);
    for (let step = 0; step < 6; step++) {
      for (const { id, type } of parts) if (type === 'button') circuit.set(id, random() < 0.3); else if (type === 'potentiometer') circuit.set(id, random() * 100);
      for (const pin of ['D1', 'D2']) circuit.drive(pin, pick([true, false, 'up', null]));
      const held = new Map(circuit.capacitors.map((one) => [one, one.held]));
      const dt = pick([0, 1e-6, 1e-3, 0.1, Infinity]);
      const report = isFinite(circuit.solve(dt));
      if (circuit.trouble) {
        assert.equal(circuit.trouble.code, 'SHORT_CIRCUIT');
        shorted++;
        continue;
      }
      steps++;
      // The largest current here is that of an empty capacitor between two supplies, 500 A. So the digits of a number end at about 1e-13 A, and with some of them in a row at 1e-10.
      worst = Math.max(worst, gap(netlist, report));
      assert.ok(gap(netlist, report) < 1e-9, `circuit ${n}, step ${step}: ${gap(netlist, report)} A are missing`);
      for (const [net, volts] of Object.entries(netlist.rails)) if (report.nodes[net]) near(report.nodes[net].v, volts, 1e-12, net);
      for (const { id, type, color, value } of parts) {
        const { v, i_ma } = report.branches[id];
        if (type === 'resistor') near(i_ma, (v / OHMS[value]) * 1e3, 1e-9 + Math.abs(i_ma) * 1e-9, `Ohm's law at ${id}`);
        if (type !== 'led') continue;
        near(i_ma, v > 0.5 ? current(v, 1e-9, VOLTS[color]) : 0, 1e-6 + Math.abs(i_ma) * 1e-6, `the curve of ${id}`);
        lit += i_ma > 1;
      }
      for (const [one, before] of held) if (dt > 0 && dt < Infinity) near(one.held - before, (one.amps * dt) / one.farads, 1e-9 + Math.abs(one.held - before) * 1e-6, 'the charge of a capacitor');
    }
  }
  assert.ok(steps > 1000 && lit > 300, `${steps} steps, ${lit} LEDs`);
  console.log(`ok   400 random circuits in ${steps} steps, with ${lit} LEDs on: every part obeys its law, and the currents add up to 0, to ${worst.toExponential(1)} A. ${shorted} times a button made a short circuit`);
}

// The same with transistors. There can be more than one answer, but each has to obey the laws of Ebers and Moll, and a MOSFET that of the square.
{
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const square = (volts) => (11.4 * (0.0517 * Math.log1p(Math.exp((volts - 1.5) / 0.0517))) ** 2) / 2;
  let [worst, steps, busy] = [0, 0, 0];
  for (let n = 0; n < 400; n++) {
    const nets = ['V', 'W', 'GND', ...Array.from({ length: 2 + Math.floor(random() * 8) }, (_, i) => `n${i}`)];
    const parts = Array.from({ length: 5 + Math.floor(random() * 12) }, (_, i) => {
      const ends = [pick(nets), pick(nets), pick(nets)];
      const make = pick([...Array(3).fill((id, a, b) => r(id, a, b, pick(['220', '1k', '10k', '47k']))), (id, a, b) => led(id, a, b, 'red'), (id, a, b) => c(id, a, b, '10uF'), transistor, (...all) => transistor(...all, '2N3906'), mosfet]);
      return make(`p${i}`, ...ends);
    });
    const netlist = { rails: { V: 5, W: 3.3, GND: 0 }, pins: { D1: 'n0', D2: 'n1' }, parts };
    const circuit = new AnalogCircuit(netlist);
    for (let step = 0; step < 6; step++) {
      for (const pin of ['D1', 'D2']) circuit.drive(pin, pick([true, false, 'up', null]));
      const report = isFinite(circuit.solve(pick([0, 1e-6, 1e-3, 0.1, Infinity])));
      if (circuit.trouble) {
        assert.equal(circuit.trouble.code, 'SHORT_CIRCUIT', `circuit ${n}, step ${step}`);
        continue;
      }
      steps++;
      worst = Math.max(worst, gap(netlist, report));
      for (const { id, type, size, pins } of parts) {
        const { pins: ma } = report.branches[id];
        const v = (pin, other) => report.nodes[pins[pin]].v - report.nodes[pins[other]].v;
        const fits = (value, want, all, what) => near(value, want, 1e-6 + 1e-5 * Math.abs(all), `${what} of ${id}, circuit ${n}, step ${step}`);
        if (type === 'mosfet') {
          const [open, back, body] = [square(v('G', 'S')) * 1e3, square(v('G', 'D')) * 1e3, current(v('S', 'D'), 1e-9, 0.9, 10, 1.3 * 0.02585, 0.01)];
          fits(ma.D, open - back - body, open + back + body, 'the current');
        }
        if (type !== 'transistor') continue;
        const way = size === '2N3906' ? -1 : 1;
        const [[, gain]] = circuit.parts.get(id).branches[0].taps; // no two are quite the same
        const [toE, toC] = [['E', gain], ['C', 2]].map(([end, times]) => current(way * (v('B', end) - 0.02 * ma.B), 1e-9, 0.72, 0.01 / times, 0.02585, 0.5));
        fits(way * ma.B, toE + toC, toE + toC, 'the current into the base');
        fits(way * ma.C, gain * toE - 3 * toC, gain * toE + 3 * toC, 'the current into the collector');
        busy += Math.abs(ma.C) > 1;
      }
    }
  }
  assert.ok(steps > 1000 && busy > 200 && worst < 1e-8, `${steps} steps, ${busy} transistors, ${worst} A are missing`);
  console.log(`ok   400 random circuits with transistors in ${steps} steps, ${busy} times with more than 1 mA through one: all obey their laws, and the currents add up to 0, to ${worst.toExponential(1)} A`);
}

// ---- How long it takes -----------------------------------------------------------------------

// 20 nets that all hang together, with everything that needs more than one round.
{
  const parts = Array.from({ length: 16 }, (_, i) => r(`r${i}`, i ? `n${i - 1}` : 'V', `n${i}`, '100'));
  for (let i = 0; i < 16; i += 4) parts.push(r(`s${i}`, `n${i}`, `m${i / 4}`, '220'), led(`led${i}`, `m${i / 4}`, 'GND', 'red'), c(`c${i}`, `n${i + 2}`, 'GND', '10uF'));
  parts.push(knob('knob', 'V', 'n9', 'GND', '10k'), button('a', 'n15', 'GND'));
  const circuit = new AnalogCircuit({ rails, pins: { D3: 'n5', A0: 'n9' }, parts });
  assert.equal(Object.keys(circuit.report.nodes).length, 22, '20 nets, supply and ground');
  const { matrix } = circuit;
  const times = Array.from({ length: 40 }, (_, n) => {
    const { user } = process.cpuUsage();
    for (let i = 0; i < 250; i++) {
      circuit.drive('D3', i % 2 === 0); // as with PWM: each step starts far from the answer
      circuit.solve(0.001);
    }
    return process.cpuUsage({ user, system: 0 }).user / 250 / 1e3;
  }).sort((a, b) => a - b);
  assert.equal(circuit.matrix, matrix, 'it still has the same matrix');
  const [middle, slowest] = [times[20], times[39]];
  assert.ok(middle < 0.5, `${middle} ms for a step`);
  console.log(`ok   20 nets, 4 LEDs, 4 capacitors: ${middle.toFixed(3)} ms for a step, ${slowest.toFixed(3)} ms at worst, while the code is not compiled yet`);
}

// ---- From a wiring plan ----------------------------------------------------------------------

const file = (url) => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const planOf = (demo) => JSON.parse(file(demo.plan));
const schema = 'hardwire-wiring/1';
const wires = (...all) => all.map((wire) => wire.split(' ')).map(([from, to]) => ({ from, to }));
const [demo] = BENCHES.uno.demos;

{
  const netlist = circuitOf(planOf(demo), 'uno');
  assert.deepEqual(netlist.parts.map(({ id }) => id).sort(), ['a', 'b', 'knob', 'led', 'r1', 'temp']);
  assert.deepEqual(netlist.rails, { 'mcu:5V': 5, 'mcu:GND': 0 });
  assert.deepEqual(netlist.pins, { A1: 'mcu:A1', D9: 'mcu:D9', D2: 'mcu:D2', D3: 'mcu:D3', A0: 'mcu:A0' });
  assert.deepEqual([structuredClone(netlist), netlist.unknown, netlist.shorts], [netlist, [], []]);
  assert.equal(islandsOf(netlist).length, 5, 'the LED with its resistor, and four that only share the supply');

  // Pull-ups of a bus with a display on it stay out: the display pulls on them too. So does a part with a value that nobody can read. What is beside them stays.
  const plan = planOf(demo);
  plan.parts.push({ id: 'up', type: 'resistor', value: '4.7k' }, { id: 'odd', type: 'resistor', value: '0' });
  plan.wires.push(...wires('up:1 mcu:A4', 'up:2 mcu:5V', 'odd:1 mcu:D7', 'odd:2 mcu:GND'));
  const other = circuitOf(plan, 'uno');
  assert.deepEqual([other.parts.length, other.unknown], [6, ['odd: 0 is not a resistance, such as 220 or 4.7k. One of 0 ohms is a wire']]);
  // With 1.1 A. A warning calls a diode what is printed on it, and says what that one carries. About one that we don't know it says what is true of many.
  const burns = (part) => {
    const own = { schema, parts: [{ id: 'mcu', type: 'uno' }, { id: 'psu', type: 'supply', volts: 12 }, { id: 'r', type: 'resistor', value: '10' }, { id: 'd', type: 'diode', ...part }], wires: wires('psu:- mcu:GND', 'psu:+ r:1', 'r:2 d:A', 'd:K psu:-') };
    return new AnalogCircuit(circuitOf(own, 'uno')).solve().branches.d.warnings.map(({ message }) => message.split('. ')[1]).join();
  };
  for (const [size, name, says] of [['1N4007', undefined, 'A 1N4007 carries no more than 1000 mA'], ['1N4007', '1N4003', 'A 1N4003 carries no more than 1000 mA'], ['1N4007', '1N5408 at the pump', ''],
    ['1N5817', 'BAT85', 'A BAT85 carries no more than 200 mA'], ['1N5817', 'SS34', 'Many a small diode carries no more than 1000 mA']]) assert.equal(burns({ size, name }), says);
  // A transistor switches a motor, a buzzer and a loudspeaker, and each gets what is there from the circuit. A strip and a display get their power through one.
  const drives = (type, ...ends) => {
    const some = planOf(demo);
    some.parts.push({ id: 'm', type: 'mosfet' }, typeof type === 'string' ? { id: 'load', type } : { id: 'load', ...type });
    some.wires.push(...wires('mcu:D7 m:G', 'm:S mcu:GND', ...ends));
    const { parts, missing } = partsOf(some, 'uno');
    return [parts.find(({ id }) => id === 'load'), missing];
  };
  for (const type of ['dc-motor', 'buzzer', 'speaker']) {
    const [{ pins, dead }, missing] = drives(type, 'load:+ mcu:5V', 'load:- m:D');
    assert.deepEqual([pins, dead, missing], [{ '+': 'VCC', '-': '@m:D' }, false, []], type);
  }
  for (const [type, least, ...more] of [['neopixel-strip', 3.3, 'load:DIN mcu:D8'], ['lcd1602-i2c', 4.5, 'load:SDA mcu:A4', 'load:SCL mcu:A5']]) {
    const [{ behind, dead }, missing] = drives(type, 'load:VCC mcu:5V', 'load:GND m:D', ...more);
    assert.deepEqual([behind, dead, missing], [{ plus: 5, minus: '@m:D', least }, false, []], type);
  }
  // A transistor is left out because of what hangs on it. Then that is what nobody emulates, and not the transistor.
  assert.deepEqual(drives({ type: 'module', name: 'Solenoid', pins: ['A contact', 'B contact'] }, 'load:A mcu:5V', 'load:B m:D'), [undefined, ['Solenoid (load)']]);
  // A wire from 5V to GND.
  plan.wires.push(...wires('mcu:5V mcu:GND'));
  assert.deepEqual(circuitOf(plan, 'uno').shorts, [['mcu:5V', 'mcu:GND']]);
  // Every plan that comes with Hardwire.
  for (const [id, { demos, type = id }] of Object.entries(BENCHES)) {
    for (const one of demos) {
      const own = planOf(one);
      own.parts[0].type = type;
      const report = isFinite(new AnalogCircuit(circuitOf(own, type)).solve());
      assert.deepEqual(report.warnings, [], `${id}, ${one.title}`);
    }
  }
  console.log('ok   the netlist of a wiring plan, and what is left out of it');
}

// How far a supply sags is an estimate from what it is rated for, and one number: the page shows it, and the restart comes from it. It names volts only if it knows what the parts take. The
// calculated voltages are apart from it and stay as they are.
{
  const id = 'esp32-s3-devkitc-1';
  const sag = (part, pull, ...ends) => {
    const plan = { schema, parts: [{ id: 'mcu', type: id }, { id: 'psu', type: 'supply' }, part], wires: wires('psu:- mcu:GND', ...ends) };
    const live = new LiveCircuit(circuitOf(plan, id), { nanos: 0, catchUp() {} });
    const before = structuredClone(live.look(1e6).nodes);
    const restarts = [2e6, 3e6].map((at) => (live.look(at), live.sags(new Map([[part.id, { pull }]])))).at(-1);
    const low = Object.entries(live.report.supplies).flatMap(([net, { share, v }]) => (share < 1 ? `${net} ${share.toFixed(3)} ${v?.toFixed(2)}` : []));
    const { nodes, warnings } = live.look(4e6);
    assert.deepEqual(nodes, before, 'the calculated voltages');
    for (const { message } of warnings) assert.ok(message.includes('That is an estimate') && message.includes(' V') === !low[0].endsWith('undefined'), message);
    live.sags(new Map([[part.id, { pull: 0 }]])); // the motor turns now, and the supply is back
    if (pull) assert.ok(Object.values(live.report.supplies).every(({ share, v, full }) => share === 1 && v === full));
    return [restarts, ...low, ...warnings.map((one) => `${one.code} ${one.part}`)];
  };
  const sg90 = { id: 'm', type: 'sg90' };
  const on = (supply) => [`m:VCC ${supply}`, 'm:GND mcu:GND', 'm:SIG mcu:GPIO4'];
  assert.deepEqual(sag(sg90, 1, ...on('mcu:5V')), [true, 'mcu:5V 0.625 3.13', 'BROWNOUT m'], '800 mA of 500');
  assert.deepEqual(sag(sg90, 0.7, ...on('mcu:5V')), [false, 'mcu:5V 0.893 4.46', 'OVERLOAD m'], '560 mA of 500');
  assert.deepEqual(sag({ id: 'm', type: 'dc-motor' }, 1, 'm:+ mcu:5V', 'm:- mcu:GND'), [true, 'mcu:5V 0.625 undefined', 'BROWNOUT m'], 'nobody knows what a DC motor takes');
  assert.deepEqual(sag(sg90, 0, ...on('mcu:5V')), [false], 'at rest');
  assert.deepEqual(sag(sg90, 1, ...on('psu:+')), [false], '800 mA of 2000');
  for (const [value, want] of [['10', [false]], ['5.6', [false, 'mcu:3V3 0.848 2.80', 'OVERLOAD mcu']], ['4.7', [true, 'mcu:3V3 0.712 2.35', 'BROWNOUT mcu']]]) assert.deepEqual(sag({ id: 'r', type: 'resistor', value }, 0, 'r:1 mcu:3V3', 'r:2 mcu:GND'), want, `${value} ohms at 3.3 V, of 500 mA`);
  // Of this board nobody knows how much it can give. Then there is no estimate.
  const unrated = 'waveshare-s3-amoled-1-43';
  assert.deepEqual(circuitOf({ schema, parts: [{ id: 'mcu', type: unrated }, sg90], wires: wires(...on('mcu:3V3')) }, unrated).supplies, []);
  // The first position of a servo and a jump start its motor, the small steps of a sweep don't.
  const servo = connect({ watchDrive() {} }, { ...sg90, pins: {} });
  assert.deepEqual([undefined, 90, 91, 96, 96, 10].map((angle) => (Object.assign(servo, { angle }).look(), servo.pull)), [0, 1, 0, 0, 0, 1]);
  console.log('ok   what a supply is rated for: a servo that starts, a load that is too large, and a board that nobody has rated');
}

// ---- On a board that runs --------------------------------------------------------------------

const registers = file(BENCHES.uno.engine.registers);

// A program that switches pin 8 on and then measures A0 for ever. A capacitor fills through 10k meanwhile, so the numbers have to follow the curve, and pin 7 on the same net has to
// go high on the way.
{
  const put = (address, value) => [0xe080 | ((value & 0xf0) << 4) | (value & 0x0f), 0x9380, address]; // ldi r24, value; sts address, r24
  const copy = (from, to) => [0x9180, from, 0x9380, to]; // lds r24, from; sts to, r24
  const [DDRB, PORTB, ADC, ADCSRA, ADMUX, RAM] = [0x24, 0x25, 0x78, 0x7a, 0x7c, 0x100];
  const once = [...put(DDRB, 1), ...put(PORTB, 1), ...put(ADMUX, 0x40)]; // measured against the supply
  const again = [...put(ADCSRA, 0xc7), 0x9180, ADCSRA, 0xfd86, 0xcffc, ...copy(ADC, RAM), ...copy(ADC + 1, RAM + 1)]; // start, and wait: lds r24, ADCSRA; sbrc r24, 6; rjmp back
  const code = Uint16Array.from([...once, ...again, 0xc000 | (-(again.length + 1) & 0xfff)]);
  const plan = { schema, parts: [{ id: 'mcu', type: 'uno' }, { id: 'r', type: 'resistor', value: '10k' }, { id: 'c', type: 'capacitor', value: '10uF' }], wires: wires('mcu:D8 r:1', 'r:2 c:+', 'c:+ mcu:A0', 'c:+ mcu:D7', 'c:- mcu:GND') };
  const board = new Avr(BENCHES.uno, new Uint8Array(code.buffer), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  let rose = 0;
  board.watch('D7', (level, at) => level && (rose = at));
  const tau = (10e3 + 35) * 10e-6; // the pin has a resistance too
  const readings = [0.25, 0.5, 1, 2, 3, 5, 25].map((share) => {
    board.run(share * tau, Infinity);
    const { data } = board.cpu;
    const read = data[RAM] + data[RAM + 1] * 256;
    // A measurement takes 13 cycles of 8 us, so the last result is one to two of them old. And the converter rounds down.
    const [old, new_] = [208e-6, 104e-6].map((age) => 1024 * (1 - Math.exp(age / tau - share)));
    assert.ok(read > Math.min(old, 1023) - 2 && read < new_ + 1, `A0 after ${share} times 0.1 s: ${read}, expected ${old} to ${new_}`);
    return read;
  });
  near(rose / 1e9, -Math.log(1 - 0.55) * tau, 0.006 * tau, 'when pin 7 goes high');
  assert.equal(board.circuit.islands[0].pace, Infinity, 'nothing moves any more, so nothing is calculated');
  console.log(`ok   Arduino Uno: a program that measures a capacitor while it fills reads ${readings.join(', ')} after 0.25, 0.5, 1, 2, 3, 5 and 25 times RC`);
}

// Two transistors that switch each other off through capacitors blink without a program. With 47k and 10 uF each half takes 0.69 x R x C, and a little more because the base needs 0.7 V. The
// chip only listens. ngspice says 0.661 s.
{
  const plan = { schema, parts: [{ id: 'mcu', type: 'uno' }, ...['q', 'p'].map((id) => ({ id, type: 'transistor' })), ...['c', 'd'].map((id) => ({ id, type: 'capacitor', value: '10uF' })), ...['r1', 'r2', 'r3', 'r4', 'r5'].map((id, i) => ({ id, type: 'resistor', value: ['470', '47k', '470', '47k', '100k'][i] })), { id: 'cell', type: 'supply', volts: 9 }],
    wires: wires('cell:- mcu:GND', 'cell:+ r1:1', 'cell:+ r2:1', 'cell:+ r3:1', 'cell:+ r4:1', 'r1:2 q:C', 'r2:2 p:B', 'r3:2 p:C', 'r4:2 q:B', 'c:+ q:C', 'c:- p:B', 'd:+ p:C', 'd:- q:B', 'q:E mcu:GND', 'p:E mcu:GND', 'q:C r5:1', 'r5:2 mcu:D7') };
  const board = new Avr(BENCHES.uno, Uint8Array.of(0xff, 0xcf), { registers: JSON.parse(registers) }); // rjmp to itself
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const rises = [];
  board.watch('D7', (level, at) => level && rises.push(at / 1e9));
  board.run(2.6, Infinity);
  const periods = rises.slice(1).map((at, i) => at - rises[i]);
  assert.ok(periods.length >= 2, `D7 went high at ${rises}`);
  for (const period of periods) near(period, 0.661, 0.661 * 0.02, 'how long one turn takes');
  console.log(`ok   Arduino Uno: two transistors beside it blink every ${periods.at(-1).toFixed(3)} s`);
}

// What a sensor gives goes into the circuit behind it: a module that only the user knows at a transistor, and the echo of a distance sensor, as long as its way takes, at an inverter.
{
  const parts = [{ id: 'mcu', type: 'uno' }, { id: 'pir', type: 'module', name: 'Motion sensor', pins: ['VCC power', 'OUT out', 'GND ground'] }, { id: 'q', type: 'transistor' }, { id: 'rb', type: 'resistor', value: '1k' }, { id: 'r', type: 'resistor', value: '330' }, { id: 'lamp', type: 'led', color: 'red' },
    { id: 'eye', type: 'hcsr04' }, { id: 'g', type: '74hc04', size: '74HC04' }];
  const plan = { schema, parts, wires: wires('mcu:5V pir:VCC', 'mcu:GND pir:GND', 'pir:OUT rb:1', 'rb:2 q:B', 'q:E mcu:GND', 'mcu:5V r:1', 'r:2 lamp:A', 'lamp:C q:C', 'mcu:5V eye:VCC', 'mcu:GND eye:GND', 'mcu:D13 eye:TRIG', 'eye:ECHO g:1A', 'mcu:5V g:VCC', 'mcu:GND g:GND', 'g:1Y mcu:D7') };
  const toggles = [0x9a25, 0x9a1d, 0xe080, 0xe090, 0x9701, 0xf7f1, 0xcffa]; // D13 changes over each time that a loop has gone round 65,536 times
  const board = new Avr(BENCHES.uno, Uint8Array.from(toggles.flatMap((word) => [word & 255, word >> 8])), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const { parts: specs, missing } = partsOf(plan, 'uno');
  assert.deepEqual(missing, []);
  const { pir, eye, lamp } = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec)]));
  eye.set({ distance: 500, noise: 0, temperature: 20 });
  const shines = [0, 1, 0].map((OUT, i) => (pir.set({ OUT }), board.run(0.01 * (i + 1), Infinity), board.circuit.look(board.nanos), lamp.look(board.nanos).ma > 5));
  assert.deepEqual(shines, [false, true, false], 'a motion sensor');
  const edges = [];
  board.watch('D7', (level, at) => edges.push([level, at]));
  board.run(0.1, Infinity);
  const [[, falls], [, rises]] = edges.slice(edges.findIndex(([level]) => !level));
  near((rises - falls) / 1e6, (2 * 0.5e3) / 343, 0.01, 'an echo from 0.5 m, in ms');
  console.log(`ok   Arduino Uno: a motion sensor switches a transistor beside it, and behind an inverter an echo from 0.5 m is low for ${((rises - falls) / 1e6).toFixed(3)} ms`);
}

// A level shifter in front of a ring of eight LEDs: the Uno sends 192 ones and a pause, again and again, and holds D12 low. The ring lights up, and an LED on the same wire is on for half of the time,
// whether OE is at ground or at D12. At ground the ring counts as wired to the pin itself, so it would hear the SPI unit, too. With OE at 5 V both stay dark.
{
  const words = [0x9a25, 0x9a24, 0xec80, 0x9a2d, ...Array(9).fill(0), 0x982d, 0x958a, 0xf799, 0x958a, 0, 0xf7e9, 0xcfee];
  const shows = ['mcu:GND', 'mcu:D12', 'mcu:5V'].map((end) => {
    const parts = [{ id: 'mcu', type: 'uno' }, { id: 'ls', type: '74ahct125' }, { id: 'ring', type: 'neopixel-ring', count: 8 }, { id: 'r', type: 'resistor', value: '330' }, { id: 'lamp', type: 'led', color: 'red' }];
    const plan = { schema, parts, wires: wires('mcu:5V ls:VCC', 'mcu:GND ls:GND', 'mcu:5V ring:VCC', 'mcu:GND ring:GND', 'mcu:D13 ls:1A', `${end} ls:1OE`, 'ls:1Y ring:DIN', 'ls:1Y r:1', 'r:2 lamp:A', 'lamp:C mcu:GND') };
    const board = new Avr(BENCHES.uno, Uint8Array.from(words.flatMap((word) => [word & 255, word >> 8])), { registers: JSON.parse(registers) });
    board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
    const { parts: specs, missing } = partsOf(plan, 'uno');
    assert.deepEqual(missing, []);
    const { ring, lamp } = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec)]));
    board.run(0.003, Infinity);
    board.circuit.look(board.nanos);
    return [specs.find(({ id }) => id === 'ring').pins.DIN, ring.look(board.nanos).colors.every((value) => value === 255), lamp.look(board.nanos).ma > 4];
  });
  assert.deepEqual(shows, [['D13', true, true], ['@ls:1Y', true, true], ['@ls:1Y', false, false]]);
  console.log('ok   Arduino Uno: a ring behind a level shifter lights up, and stays dark while OE is high');
}

// A knob that isn't between plus and ground: behind a resistor as large as itself it gives half of the supply at most. And nobody says that it has no power.
{
  const plan = { schema, parts: [{ id: 'mcu', type: 'uno' }, { id: 'pot', type: 'potentiometer', value: '10k' }, { id: 'r', type: 'resistor', value: '10k' }], wires: wires('mcu:5V r:1', 'r:2 pot:VCC', 'pot:GND mcu:GND', 'pot:OUT mcu:A0') };
  const { parts: specs, missing } = partsOf(plan, 'uno');
  assert.deepEqual([missing, specs.find(({ id }) => id === 'pot').dead], [[], false]);
  const list = circuitOf(plan, 'uno');
  const circuit = new AnalogCircuit(list);
  for (const [percent, volts] of [[0, 0], [50, 1.25], [100, 2.5]]) {
    circuit.set('pot', percent);
    near(isFinite(circuit.solve()).nodes[list.pins.A0].v, volts, 0.01, `a knob behind a resistor at ${percent} %`);
  }
  console.log('ok   a knob behind a resistor gives up to half of the supply');
}

// Eight NANDs are a flip-flop that changes over each time its clock rises. It has to count right also where the same cases come again 39,000 times a second and aren't calculated any more.
{
  const parts = [{ id: 'mcu', type: 'uno' }, { id: 'g', type: '74hc00' }, { id: 'h', type: '74hc00' }];
  const fed = ['g', 'h'].flatMap((id) => [`mcu:5V ${id}:VCC`, `mcu:GND ${id}:GND`]);
  const inside = ['g:1Y g:2A', 'g:2Y g:1B', 'g:2Y h:1A', 'g:2Y h:3A', 'g:3Y g:4A', 'g:3Y h:2A', 'g:4Y g:1A', 'g:4Y g:3B', 'h:4Y g:3A', 'h:3Y h:4A', 'h:3Y h:4B', 'h:1Y h:2B', 'h:2Y h:1B', 'h:2Y g:4B'];
  const plan = { schema, parts, wires: wires(...fed, ...inside, 'mcu:D13 g:2B', 'mcu:D13 h:3B', 'h:1Y mcu:D7') };
  const toggles = [0x9a25, 0x9a1d, 0xe382, 0x958a, 0xf7f1, 0xcffb]; // sbi DDRB, 5; then for ever sbi PINB, 5 and 50 times round a loop
  const board = new Avr(BENCHES.uno, Uint8Array.from(toggles.flatMap((word) => [word & 255, word >> 8])), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const edges = { D13: 0, D7: 0 };
  for (const pin in edges) board.watch(pin, () => edges[pin]++);
  board.run(0.1, Infinity);
  near(edges.D7, edges.D13 / 2, 1, 'half as many');
  assert.ok(edges.D13 > 7000, `${edges.D13} edges`);
  console.log(`ok   Arduino Uno: a flip-flop of eight NANDs beside it makes ${edges.D7} edges out of ${edges.D13}`);
}

// A timer blinks beside a chip that only listens, as long as the formula in its datasheet says, until a button holds its RESET low. A buzzer at its output hears of that.
// What its output gives comes out of its supply, and there it loses what the datasheet has at 10 and at 100 mA.
{
  for (const [ohms, loss] of [['360', 1.4], ['33.8', 1.62]]) {
    const { nodes, branches } = new AnalogCircuit({ rails, parts: [{ id: 't', type: 'ne555', pins: { VCC: 'V', GND: 'GND', TRIG: 'GND', THRES: 'GND', OUT: 'out' } }, r('load', 'out', 'GND', ohms)] }).solve();
    near(5 - nodes.out.v, loss, 0.005, `the output of an NE555 with ${branches.load.i_ma.toFixed(0)} mA`);
    near(branches.V.i_ma - branches.load.i_ma, 3.1, 0.1, 'what it takes for itself');
  }
  const parts = [{ id: 'mcu', type: 'uno' }, { id: 't', type: 'ne555' }, { id: 'r1', type: 'resistor', value: '10k' }, { id: 'r2', type: 'resistor', value: '68k' }, { id: 'up', type: 'resistor', value: '10k' }, { id: 'c', type: 'capacitor', value: '1uF' }, { id: 'stop', type: 'button' }, { id: 'beep', type: 'buzzer' }];
  const plan = { schema, parts, wires: wires('mcu:5V t:VCC', 'mcu:GND t:GND', 'r1:1 mcu:5V', 'r1:2 t:DISCH', 'r2:1 t:DISCH', 'r2:2 t:THRES', 't:THRES t:TRIG', 'c:+ t:TRIG', 'c:- mcu:GND', 'up:1 mcu:5V', 'up:2 t:RESET', 'stop:1 t:RESET', 'stop:2 mcu:GND', 't:OUT mcu:D7', 'beep:+ t:OUT', 'beep:- mcu:GND') };
  const board = new Avr(BENCHES.uno, Uint8Array.of(0xff, 0xcf), { registers: JSON.parse(registers) }); // rjmp to itself
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const { parts: specs, missing } = partsOf(plan, 'uno');
  assert.deepEqual(missing, []);
  const { stop, beep } = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec)]));
  const edges = [];
  board.watch('D7', (level, at) => edges.push([level, at / 1e9]));
  board.run(0.65, Infinity);
  const [rises, falls] = [true, false].map((level) => edges.filter(([is]) => is === level).map(([, at]) => at));
  const [high, low] = [Math.log(2) * 78e3 * 1e-6, Math.log(2) * 68e3 * 1e-6];
  near(rises[3] - rises[1], 2 * (high + low), 0.01 * (high + low), 'two turns');
  near(falls.find((at) => at > rises[1]) - rises[1], high, 0.02 * high, 'how long it is high');
  assert.equal(beep.look(board.nanos).hz, 10, 'a buzzer at its output'); // it ticks
  stop.set(true);
  board.run(0.7, Infinity);
  edges.length = 0;
  board.run(1, Infinity);
  assert.deepEqual([edges, board.pin.D7.line], [[], false], 'RESET is low');
  stop.set(false);
  board.run(1.2, Infinity);
  assert.ok(edges.length > 2, 'and let go');
  console.log(`ok   Arduino Uno: an NE555 with 10k, 68k and 1 uF beside it blinks every ${((rises[3] - rises[1]) * 500).toFixed(1)} ms, and the formula says ${((high + low) * 1e3).toFixed(1)}`);
}

// Two shift registers in a row with an LED at each output. A program sends two bytes over SPI and shows them, and after that the wires are moved by hand, as shiftOut() does it.
{
  const [rows, letters] = [['a', 'b'], [...'ABCDEFGH']];
  const each = (id) => letters.map((letter) => [`${id}:Q${letter}`, `r${id}${letter}`, `l${id}${letter}`]);
  const parts = [{ id: 'mcu', type: 'uno' }, ...rows.flatMap((id) => [{ id, type: '74hc595' }, ...each(id).flatMap(([, ohms, lamp]) => [{ id: ohms, type: 'resistor', value: '330' }, { id: lamp, type: 'led' }])])];
  const both = rows.flatMap((id) => [`mcu:5V ${id}:VCC`, `mcu:GND ${id}:GND`, `mcu:5V ${id}:SRCLR`, `mcu:D13 ${id}:SRCLK`, `mcu:D10 ${id}:RCLK`, `mcu:D9 ${id}:OE`, ...each(id).flatMap(([out, ohms, lamp]) => [`${out} ${ohms}:1`, `${ohms}:2 ${lamp}:A`, `${lamp}:C mcu:GND`])]);
  const plan = { schema, parts, wires: wires('mcu:D11 a:SER', 'a:QHS b:SER', ...both) };
  const put = (address, value) => [0xe080 | ((value & 0xf0) << 4) | (value & 0x0f), 0x9380, address]; // ldi r24, value; sts address, r24
  const send = (byte) => [...put(0x4e, byte), 0x9180, 0x4d, 0xff87, 0xcffc]; // SPDR, and wait for SPIF: lds r24, SPSR; sbrs r24, 7; rjmp back
  const code = [...put(0x24, 0x2e), ...put(0x4c, 0x50), ...send(0xa5), ...send(0x3c), ...put(0x25, 4), ...put(0x25, 0), ...put(0x4c, 0), ...put(0x24, 0), 0xcfff]; // DDRB, SPCR, both bytes, RCLK up and down, and then let go of all pins
  const board = new Avr(BENCHES.uno, new Uint8Array(Uint16Array.from(code).buffer), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const { parts: specs, missing } = partsOf(plan, 'uno');
  assert.deepEqual(missing, []);
  for (const spec of specs) connect(board, spec);
  board.drive('D9', false); // OE
  const shown = () => {
    board.circuit.look(board.nanos);
    board.run(board.nanos / 1e9 + 0.005, Infinity);
    const { branches } = board.circuit.look(board.nanos);
    return rows.map((id) => each(id).reduce((byte, [, , lamp], i) => byte | ((branches[lamp].i_ma > 5) << i), 0));
  };
  board.run(0.005, Infinity);
  assert.deepEqual(shown(), [0x3c, 0xa5], 'over SPI the first byte has gone on to the second one');
  const pulse = (pin) => [true, false].forEach((level) => board.drive(pin, level));
  for (const pin of ['D10', 'D13']) board.drive(pin, false);
  for (const bit of [1, 1, 0]) {
    board.drive('D11', !!bit);
    pulse('D13');
  }
  assert.deepEqual(shown(), [0x3c, 0xa5], 'nothing changes before RCLK rises');
  pulse('D10');
  assert.deepEqual(shown(), [0xe6, 0x29], 'three more bits by hand');
  const full = current(5, 330 + 35, 1.8);
  close(board.circuit.look(board.nanos).branches.laB.i_ma, full, 'an LED at an output');
  board.drive('D9', true);
  assert.deepEqual(shown(), [0, 0], 'OE switches them off');
  console.log(`ok   Arduino Uno: two shift registers in a row, over SPI and by hand, give 16 LEDs ${full.toFixed(2)} mA each`);
}

// The ring of the demo gets its power through a PNP transistor and a motor through an NPN one as a follower, both from D9, which the knob sets. At 0 % the ring is lit, although this PWM still has a
// short spike in each period. At 50 % its power is away for too long each time. The motor gets what the NPN leaves of 5 V. And a slide switch in front of a strip is no longer as if nothing were there.
{
  const plan = planOf(demo);
  plan.wires = plan.wires.filter(({ from, to }) => ![from, to].some((end) => /^ring:(VCC|GND)/.test(end)));
  plan.parts.push({ id: 'p', type: 'transistor', size: 'BC327' }, { id: 'rp', type: 'resistor', value: '1k' }, { id: 'q', type: 'transistor', size: '2N2222' }, { id: 'rq', type: 'resistor', value: '1k' }, { id: 'fan', type: 'dc-motor' });
  plan.wires.push(...wires('p:E mcu:5V', 'p:C ring:VCC', 'ring:GND mcu:GND', 'p:B rp:1', 'rp:2 mcu:D9', 'q:C mcu:5V', 'q:E fan:+', 'fan:- mcu:GND', 'q:B rq:1', 'rq:2 mcu:D9'));
  const board = new Avr(BENCHES.uno, readImage(demo.name, file(demo.url), BENCHES.uno), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const { parts: specs, missing } = partsOf(plan, 'uno');
  const parts = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec)]));
  let [colors, speed, seconds] = [[], 0, 0];
  const at = (percent) => {
    parts.knob.set(percent);
    for (let i = 0; i < 40; i++) {
      board.run((seconds += 0.01), Infinity);
      board.circuit.look(board.nanos);
      ({ colors } = parts.ring.look(board.nanos) ?? { colors });
      ({ speed } = parts.fan.look(board.nanos) ?? { speed });
    }
    return [colors.some(Boolean), speed];
  };
  const [low, half, high, again] = [0, 50, 100, 0].map(at);
  assert.deepEqual([missing, low, half[0], high[0], again], [[], [true, 0], false, false, [true, 0]]);
  near(high[1], 0.7, 0.03, 'the motor on a follower');
  near(half[1], high[1] / 4, 0.01, 'the same with PWM, a quarter of the time'); // the demo squares what the knob says
  const other = { schema, parts: [{ id: 'mcu', type: 'uno' }, { id: 's', type: 'switch' }, { id: 'strip', type: 'neopixel-strip', count: 8 }], wires: wires('s:COM mcu:5V', 's:1 strip:VCC', 'strip:GND mcu:GND', 'strip:DIN mcu:D6') };
  assert.deepEqual(partsOf(other, 'uno').parts.find(({ id }) => id === 'strip').behind, { plus: '@strip:VCC', minus: 0, least: 3.3 });
  console.log(`ok   a ring of NeoPixels behind a transistor is lit while that lets its power through, and a motor on a follower runs at ${Math.round(high[1] * 100)} %`);
}

// Both demos with a slide switch in the ground wire of everything that has a chip in it. Without power all of that is dark or stands still. When it is back, what the program sets up only once stays dark.
{
  const seen = ([demo, grounds, more, extra = []]) => {
    const plan = planOf(demo);
    plan.wires = plan.wires.filter(({ from, to }) => ![from, to].some((end) => grounds.includes(end)));
    plan.parts.push({ id: 's', type: 'switch' }, ...extra);
    plan.wires.push(...wires('s:2 mcu:GND', ...grounds.map((end) => `s:COM ${end}`), ...more));
    const board = new Avr(BENCHES.uno, readImage(demo.name, file(demo.url), BENCHES.uno), { registers: JSON.parse(registers) });
    board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
    const { parts: specs, missing } = partsOf(plan, 'uno');
    assert.deepEqual(missing, []);
    const parts = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec)]));
    parts.knob?.set(70);
    const looks = {};
    return [true, false, true].map((isOn) => {
      parts.s.set(isOn);
      for (let i = 0; i < 30; i++) {
        board.run(board.nanos / 1e9 + 0.02, Infinity);
        board.circuit.look(board.nanos);
        for (const [id, part] of Object.entries(parts)) looks[id] = part.look?.(board.nanos) ?? looks[id];
      }
      return { ...looks };
    });
  };
  const moving = [{ id: 'arm', type: 'sg90' }, { id: 'k', type: 'relay', active: 'high' }, { id: 'h', type: 'drv8833' }, { id: 'fan', type: 'dc-motor' }, { id: 'rl', type: 'resistor', value: '1k' }, { id: 'lamp', type: 'led', color: 'red' }];
  const first = seen([demo, ['oled:GND', 'arm:GND', 'k:GND', 'h:GND'], ['arm:VCC mcu:5V', 'arm:SIG mcu:D9', 'k:VCC mcu:5V', 'k:IN mcu:5V', 'h:VM mcu:5V', 'h:AIN1 mcu:D9', 'h:AIN2 mcu:GND', 'fan:+ h:AOUT1', 'fan:- h:AOUT2', 'k:COM mcu:5V', 'k:NO rl:1', 'rl:2 lamp:A', 'lamp:C mcu:GND'], moving]);
  assert.deepEqual(first.map(({ oled }) => oled.image.some((v, i) => i % 4 < 3 && v > 0)), [true, false, false], 'an OLED');
  assert.deepEqual(first.map(({ k, lamp }) => [k.level, lamp.ma > 2]), [[1, true], [0, false], [1, true]], 'a relay, and what hangs on its contact');
  assert.ok(first[0].arm.angle > 60 && first.every(({ arm }) => arm.angle === first[0].arm.angle), 'a servo stays where it is');
  const [turns, stands, again] = first.map(({ fan }) => fan.speed);
  assert.ok(turns > 0.4 && stands === 0 && again > 0.4, 'a motor behind its driver');
  const second = seen([BENCHES.uno.demos[1], ['lcd:VSS', 'clock:GND'], []]);
  assert.deepEqual(second.map(({ lcd, clock }) => [lcd.text[0].includes('12:34'), lcd.light, clock.text]), [[true, true, '1234'], [false, false, '    '], [false, true, '1234']], 'an LCD and a clock');
  const light = seen([BENCHES.uno.demos[1], ['lcd:K'], []]);
  assert.deepEqual(light.map(({ lcd }) => [lcd.text[0].includes('12:34'), lcd.light]), [[true, true], [true, false], [true, true]], 'only the light of an LCD');

  // Its contrast: with V0 at a trimmer, its text is only there near the GND end. Further up nobody can see it, and the words for an agent say so.
  const plan = planOf(BENCHES.uno.demos[1]);
  plan.parts = [...plan.parts.filter(({ id }) => id !== 'contrast'), { id: 'pot', type: 'trimmer', value: '10k', size: '3362P' }];
  plan.wires = [...plan.wires.filter(({ from, to }) => ![from, to].some((end) => end.startsWith('contrast:'))), ...wires('pot:VCC bb:tp', 'pot:GND bb:tn', 'pot:OUT lcd:V0')];
  const board = new Avr(BENCHES.uno, readImage('uno-displays.hex', file(BENCHES.uno.demos[1].url), BENCHES.uno), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const { lcd, pot } = Object.fromEntries(partsOf(plan, 'uno').parts.map((spec) => [spec.id, connect(board, spec)]));
  board.run(0.5, Infinity);
  lcd.look(board.nanos);
  const turned = [0, 5, 10, 20, 50, 5].map((percent, i) => {
    pot.set(percent);
    board.run(0.6 + i / 10, Infinity);
    return lcd.look(board.nanos);
  });
  assert.deepEqual(turned.map(({ contrast }) => contrast.map((share) => Math.round(share * 10))), [[10, 3], [9, 0], [5, 0], [0, 0], [0, 0], [9, 0]], 'how dark its dots are');
  assert.deepEqual(turned.map(({ text, note }) => [text[0].includes('12:34'), /V0 has \d\.\d V and needs about 0\.5\..*12:34/.test(note)]), [[true, false], [true, false], [true, false], [false, true], [false, true], [true, false]]);
  console.log('ok   displays, a servo, a relay and a motor driver behind a switch lose their power, and a display has to be set up again');
}

// The PWM unit of an ESP32 only tells of its edges when somebody looks, long after they have happened. An LED on it, a motor and a buzzer behind a MOSFET and a filter that makes a voltage
// of it get them in the right order, and with the right time. So do two loudspeakers: horn is wired the wrong way round, and click hangs behind a capacitor.
{
  const id = 'esp32-s3-devkitc-1';
  const { engine, demos: [face] } = BENCHES[id];
  const parts = [{ id: 'mcu', type: id }, { id: 'r', type: 'resistor', value: '220' }, { id: 'led', type: 'led', color: 'red' }, { id: 'f', type: 'resistor', value: '10k' }, { id: 'c', type: 'capacitor', value: '10uF' }, { id: 'm', type: 'mosfet' }, { id: 'fan', type: 'dc-motor' }, { id: 'beep', type: 'buzzer' },
    { id: 'a', type: 'resistor', value: '100' }, { id: 'horn', type: 'speaker' }, { id: 'n', type: 'mosfet' }, { id: 'b', type: 'resistor', value: '100' }, { id: 'k', type: 'capacitor', value: '100uF' }, { id: 'click', type: 'speaker' }];
  const speakers = ['mcu:5V a:1', 'a:2 horn:-', 'horn:+ m:D', 'mcu:GPIO13 n:G', 'n:S mcu:GND', 'mcu:5V b:1', 'b:2 n:D', 'n:D k:+', 'k:- click:+', 'click:- mcu:GND'];
  const plan = { schema, parts, wires: wires(...speakers, 'mcu:GPIO13 r:1', 'r:2 led:A', 'led:C mcu:GND', 'mcu:GPIO13 f:1', 'f:2 c:+', 'c:- mcu:GND', 'c:+ mcu:GPIO2', 'mcu:GPIO13 m:G', 'm:S mcu:GND', 'm:D fan:-', 'm:D beep:-', 'fan:+ mcu:5V', 'beep:+ mcu:5V') };
  const board = new Esp32(BENCHES[id], readImage(face.name, file(face.url), BENCHES[id]), { wasm: file(engine.wasm), rom: file(engine.rom), registers: JSON.parse(file(engine.registers)) });
  board.circuit = new LiveCircuit(circuitOf(plan, id), board);
  const [fan, ...heard] = ['fan', 'beep', 'horn', 'click'].map((id_) => connect(board, partsOf(plan, id).parts.find((spec) => spec.id === id_)));
  const run = (ms) => (board.run((board.nanos + ms * 1e6) / 1e9, Infinity), board.circuit.look(board.nanos));
  const runs = (count) => Array.from({ length: count }, () => run(16)); // as worker.js does it. LEDC makes one long pulse of more than 400 that nobody has looked at
  runs(20);
  // Pin 13 is an output of LEDC: 1024 steps of 80 MHz / 78.125, which is 1 kHz, and a quarter of them high.
  const setup = [[0x60009038, 0x1a00], [0x60004588, 73], [0x600190d0, 1], [0x600190a0, (1 << 23) | (20000 << 4) | 10], [0x600190a0, (20000 << 4) | 10], [0x60019008, 256 << 4], [0x6001900c, 0x80000000], [0x60019000, 0x14]];
  for (const [address, value] of setup) board.debug({ action: 'write', address, value });
  runs(50);
  for (const part of [fan, ...heard]) part.look(board.nanos);
  const { nodes, branches } = isFinite(run(100));
  near(fan.look(board.nanos).speed, 0.25, 0.001, 'the speed of the motor');
  for (const part of heard) {
    part.look(board.nanos);
    near(part.hz, 1000, 2, `the tone of a ${part.constructor.name}`);
  }
  assert.deepEqual(partsOf(plan, id).parts.find((spec) => spec.id === 'click').pins, { '+': '@k:-', '-': 'GND' }, 'what it hangs on');
  const full = current(3.3, 220 + 35, 1.8);
  near(branches.led.i_ma, full / 4, full * 0.005, 'the LED gets a quarter of the time');
  const want = (3.3 - (full / 1e3) * 35) / 4;
  near(nodes['mcu:GPIO2'].v, want, 0.005, 'the average behind the filter');
  board.sample('GPIO2');
  near(board.unit.APB_SARADC.volts.get(2), want, 0.01, 'what the ADC measures at one moment');
  console.log(`ok   ESP32-S3: LEDC gives an LED ${branches.led.i_ma.toFixed(2)} of ${full.toFixed(2)} mA, and a filter makes ${nodes['mcu:GPIO2'].v.toFixed(3)} V of it`);
}

// The same chips with digitalWrite(): such a pin only gets a new level, and its circuit has to hear of that. And with analogRead() of a capacitor that fills, which gives the voltage of that
// moment, not the one when somebody last looked. out: a pin that no face uses. adc: an analog input of unit 1 without a pull-up, and its channel
for (const [id, out, [adc, channel]] of [['esp32-c3-devkitm-1', 8, [2, 2]], ['esp32-c6-devkitc-1', 4, [1, 1]], ['esp32-s3-devkitc-1', 38, [1, 0]], ['esp32-devkitc', 26, [35, 7]]]) {
  const { engine, demos: [face] } = BENCHES[id];
  const parts = [{ id: 'mcu', type: id }, { id: 'r', type: 'resistor', value: '220' }, { id: 'led', type: 'led', color: 'red' }, { id: 'f', type: 'resistor', value: '10k' }, { id: 'c', type: 'capacitor', value: '10uF' }];
  const plan = { schema, parts, wires: wires(`mcu:GPIO${out} r:1`, 'r:2 led:A', 'led:C mcu:GND', `mcu:GPIO${out} f:1`, 'f:2 c:+', 'c:- mcu:GND', `c:+ mcu:GPIO${adc}`) };
  const board = new Esp32(BENCHES[id], readImage(face.name, file(face.url), BENCHES[id]), { wasm: file(engine.wasm), rom: file(engine.rom), registers: JSON.parse(file(engine.registers)) });
  board.circuit = new LiveCircuit(circuitOf(plan, id), board);
  const run = (ms) => board.run((board.nanos + ms * 1e6) / 1e9, Infinity);
  const { GPIO: gpio } = board.unit;
  const [bank, bit] = [out > 31 ? '1' : '', 1 << (out & 31)];
  const write = (register, value) => board.debug({ action: 'write', address: gpio.block.base + gpio.block.at(register) * 4, value: value >>> 0 });
  run(300);
  gpio.mux.function[out].value = gpio.mux.matrix; // as gpio_config() does it
  gpio.connect(out);
  write(`ENABLE${bank}_W1TS`, bit);
  const current_ = (level) => {
    write(`OUT${bank}_${level ? 'W1TS' : 'W1TC'}`, bit);
    board.circuit.look(board.nanos);
    run(1000); // the capacitor is full or empty then
    board.circuit.look(board.nanos);
    run(1);
    return board.circuit.look(board.nanos).branches.led.i_ma;
  };
  const [on, off] = [current_(true), current_(false)];
  const full = current(3.3, 220 + 35, 1.8);
  near(on, full, full * 0.01, `${id}: the LED on a pin that is high`);
  near(off, 0, 0.01, `${id}: and on one that is low`);
  write(`OUT${bank}_W1TS`, bit);
  run(100); // about once 10k x 10uF
  board.converters.read(1, channel, 3);
  const top = 3.3 - (full / 1e3) * 35;
  near(board.converters.volts.get(adc), top * (1 - Math.exp(-1)), 0.02, `${id}: what the ADC measures while the capacitor fills`);
  console.log(`ok   ${BENCHES[id].name}: digitalWrite() gives an LED ${on.toFixed(2)} mA, and the ADC reads ${board.converters.volts.get(adc).toFixed(3)} V from a capacitor that fills`);
}

// A capacitor goes on filling while the chip starts over, and nobody looks at it. The pins of a Pico have a pull-down then, so it gets less and is faster. The program switches off that of
// GP26, because it measures there.
{
  const [bench] = BENCHES.pico.demos;
  const parts = [{ id: 'mcu', type: 'pico' }, { id: 'r', type: 'resistor', value: '10k' }, { id: 'c', type: 'capacitor', value: '10uF' }, { id: 'up', type: 'resistor', value: '45k' }];
  const plan = { schema, parts, wires: wires('mcu:3V3 r:1', 'r:2 c:+', 'c:- mcu:GND', 'c:+ mcu:GP20', 'mcu:3V3 up:1', 'up:2 mcu:GP26') };
  const board = new Pico(BENCHES.pico, readImage(bench.name, file(bench.url), BENCHES.pico), { wasm: file(BENCHES.pico.engine.wasm) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'pico'), board);
  let rose = 0;
  board.watch('GP20', (level, at) => level && (rose = at));
  const measured = () => board.circuit.look(board.nanos).nodes['mcu:GP26'].v;
  close(measured(), 1.65, 'GP26 with 45k up and 45k down');
  board.run(0.03, Infinity);
  measured(); // the average starts here
  board.chip.reset();
  board.run(0.2, Infinity);
  const part = 45 / 55; // of 3.3 V, and of the time
  near(rose / 1e9, -Math.log(1 - 0.55 / part) * 0.1 * part, 0.001, 'when GP20 goes high');
  close(measured(), 3.3, 'GP26 once its pull-down is off');
  console.log(`ok   Raspberry Pi Pico: a capacitor at a pin with a pull-down makes it high after ${(rose / 1e6).toFixed(1)} ms, also if the chip starts over meanwhile`);
}

// An LED and two motors on the same PWM of 977 Hz, one behind a driver and one behind a transistor. The page looks every few milliseconds, which is hardly ever a whole number of periods. The light, the current and the speed don't show that.
{
  const plan = planOf(demo);
  plan.parts.push({ id: 'drv', type: 'drv8833' }, { id: 'm', type: 'dc-motor' }, { id: 'psu', type: 'supply' }, { id: 'q', type: 'mosfet' }, { id: 'fan', type: 'dc-motor' });
  plan.wires.push(...wires('drv:VM psu:+', 'drv:GND mcu:GND', 'psu:- mcu:GND', 'drv:AIN1 mcu:D9', 'drv:AOUT1 m:+', 'drv:AOUT2 m:-', 'mcu:D9 q:G', 'q:S mcu:GND', 'q:D fan:-', 'fan:+ psu:+'));
  const board = new Avr(BENCHES.uno, readImage(demo.name, file(demo.url), BENCHES.uno), { registers: JSON.parse(registers) });
  board.circuit = new LiveCircuit(circuitOf(plan, 'uno'), board);
  const parts = Object.fromEntries(partsOf(plan, 'uno').parts.map((spec) => [spec.id, connect(board, spec)]));
  parts.knob.set(50);
  board.run(1, Infinity);
  const full = current(5, 220 + 35, 2);
  const seen = { light: [], ma: [], speed: [], turns: [] };
  for (let i = 1; i <= 60; i++) {
    board.run(1 + i * 0.0046, Infinity);
    const { level, ma } = parts.led.look(board.nanos);
    seen.light.push(level);
    seen.ma.push(ma);
    seen.speed.push(parts.m.look(board.nanos)?.speed ?? seen.speed.at(-1));
    seen.turns.push(parts.fan.look(board.nanos)?.speed ?? seen.turns.at(-1));
  }
  for (const [what, want] of [['light', full / 4 / 10], ['ma', full / 4], ['speed', 0.25], ['turns', 0.25]]) for (const value of seen[what].slice(5)) near(value, want, want * 0.002, what);
  console.log('ok   the light and the current of an LED and the speed of two motors on PWM stand still, whenever somebody looks');
}

// No fuse blows on a virtual board. With one in each wire of the demo, every part and the currents are the same as without
{
  const plan = planOf(demo);
  const fused = { ...plan, parts: [...plan.parts], wires: [] };
  plan.wires.forEach(({ from, to }, i) => {
    fused.parts.push({ id: `f${i}`, type: 'fuse' });
    fused.wires.push({ from, to: `f${i}:1` }, { from: `f${i}:2`, to });
  });
  assert.deepEqual(partsOf(fused, 'uno'), partsOf(plan, 'uno'));
  const [bare, same] = [plan, fused].map((one) => {
    const circuit = new AnalogCircuit(circuitOf(one, 'uno'));
    circuit.drive('D9', true);
    return JSON.parse(JSON.stringify(circuit.solve().branches, (_, value) => (typeof value === 'number' ? +value.toFixed(6) : value)));
  });
  assert.deepEqual(same, bare);
  assert.ok(bare.led.i_ma > 5);
  console.log(`ok   a fuse in each of ${plan.wires.length} wires: the same parts and currents as without`);
}

// worker.js as the page starts it, with the program of the demo: the knob sets the light of the LED with PWM, and the program prints where the knob is.
globalThis.onmessage = null;
const seen = {};
globalThis.postMessage = (message) => {
  assert.notEqual(message.t, 'fault', message.message);
  if (message.t !== 'tick' || message.life !== seen.life) return;
  if (message.serial) seen.log.push(message.serial);
  Object.assign(seen.parts, structuredClone(message.parts));
  seen.tick = structuredClone(message);
  seen.signals.follow(seen.tick);
  if (seen.signals.meter !== seen.read.at(-1)) seen.read.push(seen.signals.meter);
  if (message.seconds >= seen.until) seen.done();
};
await import('../hardwire/static/js/sim/worker.js');
const tell = (data) => globalThis.onmessage({ data: structuredClone(data) });
const pass = (seconds) => new Promise((done) => Object.assign(seen, { done, until: (seen.tick?.seconds ?? 0) + seconds }));
let life = 0;
async function start(change = () => {}, id = 'uno') {
  const { engine, demos: [demo] } = BENCHES[id];
  const plan = planOf(demo);
  change(plan);
  Object.assign(seen, { life: ++life, log: new SerialLog(), parts: {}, tick: null, signals: new Signals(), read: [] });
  const files = Object.fromEntries(Object.entries(engine).map(([name, url]) => [name, new Uint8Array(file(url))]));
  tell({ op: 'load', life, bench: id, parts: partsOf(plan, id).parts, netlist: circuitOf(plan, id), image: readImage(demo.name, file(demo.url), BENCHES[id]), files, world: { knob: 50, temp: 23.4, a: false, b: false }, driven: new Map() });
  tell({ op: 'run' });
  await pass(1);
}
const set = async (part, value) => (tell({ op: 'set', part, value }), await pass(0.4), seen.tick.circuit);
const last = (name) => seen.log.series.get(name).last;

{
  await start();
  const full = current(5, 220 + 35, 2);
  near(last('knob'), 512, 1, 'the knob in the middle');
  near(last('temp'), 23.4, 0.5, 'the TMP36');
  near(seen.tick.circuit.branches.led.i_ma, full / 4, full * 0.03, 'the LED gets a quarter of the time');
  near(seen.parts.led.level, full / 4 / 10, 0.03, 'and gives that light');
  for (const { branches } of seen.read.slice(-2)) near(branches.led.i_ma, full / 4, 0.05, 'what the page says about it stands still');
  const bright = await set('knob', 100);
  close(bright.branches.led.i_ma, full, 'the LED all the time');
  close(bright.branches['mcu:D9'].i_ma, full, 'from its pin');
  close(bright.nodes['mcu:D9'].v, 5 - (full / 1e3) * 35, 'which has less than 5 V then');
  assert.deepEqual(bright.warnings, []);
  near(bright.branches['mcu:5V'].i_ma, 0.5, 0.01, 'the supply feeds the knob of 10k');
  // A button lies on its pin with the pull-up of the chip.
  assert.equal(bright.nodes['mcu:D2'].v.toFixed(3), '5.000');
  const down = await set('a', true);
  assert.equal(down.nodes['mcu:D2'].v.toFixed(3), '0.000');
  near(down.branches.a.i_ma, 5 / 45, 0.001, 'what the pull-up gives');

  // 10k from the knob to ground: the program reads 2 V instead of 2.5.
  await start((plan) => (plan.parts.push({ id: 'load', type: 'resistor', value: '10k' }), plan.wires.push(...wires('load:1 mcu:A0', 'load:2 mcu:GND'))));
  near(last('knob'), (1024 * 2) / 5, 1, 'the knob with a load');

  // Without its resistor the LED gets too much, also with short pulses. So does one that lights up for a moment each second, and whoever looks while it is dark hears of it too.
  await start((plan) => {
    plan.wires.find(({ to }) => to === 'r1:1').to = 'led:A';
    plan.parts.push({ id: 'blinks', type: 'led' });
    plan.wires.push(...wires('blinks:A mcu:D13', 'blinks:C mcu:GND'));
  });
  await pass(1);
  while (seen.tick.circuit.branches.blinks.i_ma > 1e-6) await pass(0.02);
  assert.deepEqual(seen.tick.circuit.warnings.map(({ code, part }) => `${code} ${part}`).sort(), ['OVERCURRENT blinks', 'OVERCURRENT led']);
  assert.ok(seen.parts.led.warnings[0].message.startsWith(`led gets ~${+current(5, 35, 2).toPrecision(2)} mA (estimated)`), seen.parts.led.warnings[0].message);
  // A pin that somebody holds from outside keeps that level.
  tell({ op: 'drive', pin: 'A0', value: 1 });
  await pass(0.4);
  near(last('knob'), 1024 / 5, 1, 'A0 at 1 V from outside');
  tell({ op: 'drive', pin: 'A0', value: null });
  await pass(0.4);
  near(last('knob'), 512, 1, 'and let go');

  // A sensor behind a switch has no power before that is on.
  await start((plan) => {
    plan.parts.push({ id: 'power', type: 'switch' });
    plan.wires.find(({ from }) => from === 'temp:VCC').to = 'power:2';
    plan.wires.push(...wires('power:COM mcu:5V'));
  });
  assert.equal(last('temp'), -50, 'the TMP36 gives 0 V without power');
  await set('power', true);
  near(last('temp'), 23.4, 0.5, 'the TMP36 with power');

  // A button that joins 5V and GND takes the power from everything until it is let go.
  await start((plan) => (plan.parts.push({ id: 'oops', type: 'button' }), plan.wires.push(...wires('oops:1 mcu:5V', 'oops:2 mcu:GND'))));
  const dead = isFinite(await set('oops', true));
  assert.deepEqual([codes(dead), dead.warnings[0].part, dead.branches.led.i_ma, dead.nodes['mcu:A0'].v], [['SHORT_CIRCUIT'], 'oops', 0, 0]);
  assert.equal(last('knob'), 0);
  const back = await set('oops', false);
  assert.deepEqual(back.warnings, []);
  near(last('knob'), 512, 1, 'the knob after that');
  tell({ op: 'pause' });
  console.log(`ok   Arduino Uno in its worker: an LED on PWM gets ${(full / 4).toFixed(2)} of ${full.toFixed(2)} mA, a knob with a load, an LED without a resistor, a pin held from outside, a sensor behind a switch, and a short circuit`);
}

// A motor behind a driver starts. From the supply of the board that restarts the program, unless PWM starts it gently. With a supply of its own nothing happens. Neither does it because of the
// large capacitor that fills at the beginning.
{
  const motor = (supply, pin) => (plan) => {
    plan.parts.push({ id: 'drv', type: 'drv8833' }, { id: 'm', type: 'dc-motor' }, { id: 'psu', type: 'supply' }, { id: 'big', type: 'capacitor', value: '2200uF' });
    plan.wires.push(...wires(`drv:VM ${supply}`, 'drv:GND mcu:GND', 'psu:- mcu:GND', `drv:AIN1 mcu:${pin}`, 'drv:AOUT1 m:+', 'drv:AOUT2 m:-', 'big:+ mcu:5V', 'big:- mcu:GND'));
  };
  const starts = (words) => seen.log.lines.filter(({ text }) => text.startsWith(words)).length;
  for (const [supply, want] of [['psu:+', []], ['mcu:5V', ['BROWNOUT']]]) {
    await start(motor(supply, 'D9'));
    near(seen.parts.m.speed, 0.25, 0.02, 'the motor runs at a quarter');
    assert.deepEqual([codes(seen.tick.circuit), starts('Hardwire bench demo')], [[], 1], `a gentle start from ${supply}`);
    await set('knob', 0);
    assert.deepEqual(codes(await set('knob', 100)), want, `full power from ${supply}`);
    assert.equal(starts('Hardwire bench demo') > 1, want.length > 0, `does the Uno start over with ${supply}?`);
    if (!want.length) near(seen.parts.m.speed, 1, 0.01, 'the motor runs at full speed');
  }
  // The boot ROM of an ESP32 says why it starts.
  await start(motor('mcu:3V3', 'GPIO38'), 'esp32-s3-devkitc-1');
  assert.deepEqual([codes(seen.tick.circuit), starts('rst:0xf (BROWNOUT_RST)')], [[], 0]);
  tell({ op: 'drive', pin: 'GPIO38', value: true });
  await pass(0.3);
  assert.deepEqual([codes(seen.tick.circuit), starts('rst:0xf (BROWNOUT_RST)') > 0], [['BROWNOUT'], true]);
  tell({ op: 'pause' });
  console.log('ok   a motor that starts from the supply of an Arduino Uno and an ESP32-S3 restarts them, and one with a supply of its own or a gentle start doesn\'t');
}
process.exit(0); // the worker would wait for messages for ever
