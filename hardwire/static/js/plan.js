// What a wiring plan means for a virtual board: which of its parts can be emulated, and where each of their pins ends up.
import { chipOf, Circuit, nameOf, partOf, pinOf, pixelsOf, sizeNamed, typeOf, TYPES, wiredTo } from '../netlist.js';
import { netlistOf } from './sim/analog-mna.js';
import { BENCHES, PART_TYPES } from './sim/bench.js';
import { OWN } from './sim/own-parts.js';
import { takesTouch } from './sim/panels.js';

const isTransistor = ({ type }) => !!TYPES[type].closes && !!TYPES[type].higher;
// They only pass on what others do. A transistor is small, too, but it switches
const isPassive = (part) => ['breadboard', 'small', 'power'].includes(TYPES[part.type].kind) && !isTransistor(part);
const SILENT = ['power', 'ground', 'supply', 'contact', 'none']; // pins without a signal
const actsAs = (type) => (type in PART_TYPES ? type : TYPES[type].like); // a BMP280 with sockets for a Qwiic cable is one like any other

// On a virtual board no fuse blows, so it is a wire there.
const bridged = (plan) => ({ ...plan, wires: [...plan.wires, ...plan.parts.filter(({ type }) => type === 'fuse').map(({ id }) => ({ from: `${id}:1`, to: `${id}:2` }))] });

// The board that a plan is made for: this one if it is in there, else the first.
export const boardOf = (plan, id) => plan.parts.find((part) => part.type === id) ?? plan.parts.find((part) => TYPES[part.type].kind === 'board');

// -> { parts, missing }. Each of the parts is as in the plan, plus `pins`: its own pins and where they go, which is a pin of
// the chip, VCC, GND, or @ and the pin of another part that gives a voltage. feed: the pin of the chip that it gets its power from, if it does. dead: it has none.
// behind: it gets its power through a transistor or a switch: { plus, minus }, each in volts or the name of a voltage in the circuit, and the least volts that it needs. full: what a motor gets at most, or a character display with a pin for its contrast.
// missing are the names of those that nobody emulates yet.
// A module or chip that only the user knows also gets `gives`, its outputs: { pin: volts of a high signal, or [0, volts] if it can be anything in between }. Somebody
// sets them by hand.
export function partsOf(drawn, id) {
  const plan = bridged(drawn);
  const board = boardOf(plan, id);
  const chip = new Set(BENCHES[id].pins);
  const circuit = new Circuit(plan);
  const wired = wiredTo(plan);
  const netlist = circuitOf(plan, id);
  const loads = new Map(netlist.parts.filter(({ type }) => type === 'load').map((one) => [one.id, one]));
  const solved = new Set(netlist.parts.map((part) => part.id).filter((id) => !loads.has(id)));
  const leads = new Map(Object.entries(netlist.pins).filter(([name]) => name[0] === '@').flatMap(([name, net]) => netlist.nets[net].map((end) => [end, name])));
  const specs = new Map();

  // Is a supply on this wire, or the ground of the board? Then that decides, whatever else is on it.
  const isRail = (wire) => circuit.net(wire).some((end) => circuit.role(end) === 'supply' || (circuit.role(end) === 'ground' && partOf(end) === board.id));

  function goesTo(part, pin) {
    const lead = netlist.passes[`${part.id}:${pin}`] ?? leads.get(`${part.id}:${pin}`); // what is there is calculated, for example because a transistor switches it
    const isOwn = part.type === 'speaker' && partOf(lead?.slice(1) ?? '') === part.id; // it listens to its current, so this only says what it hangs on
    if (lead && !isOwn) return lead;
    const ends = wired.get(part.id)[pin];
    const io = !isRail(`${part.id}:${pin}`) && ends.find((end) => partOf(end) === board.id && chip.has(pinOf(end)));
    if (io) return pinOf(io);
    const all = [`${part.id}:${pin}`, ...ends];
    const source = all.map((end) => circuit.level(end)).find(Boolean);
    if (source) return source.volts > 0 ? 'VCC' : 'GND';
    const knob = all.find((end) => circuit.role(end) === 'analog'); // a voltage that goes to another part, such as the ADS1115
    if (knob) return `@${knob}`;
    const by = circuit.net(`${part.id}:${pin}`).find((end) => isTransistor(circuit.parts.get(partOf(end)).part));
    const out = all.toSorted().find((end) => circuit.role(end) === 'out');
    const before = isOwn && !ends.length && circuit.net(`${part.id}:${pin}`).find((end) => partOf(end) !== part.id && circuit.kind(end) !== 'breadboard'); // a capacitor
    return by || before || ends.length ? `@${by ?? (before || out) ?? all.toSorted()[0]}` : undefined;
  }

  // A part needs its first power pin and its first ground pin. The others feed a backlight. A sensor or a knob takes so little that a pin of the chip can feed it.
  function powerOf(part, pins) {
    const { kind, pins: roles, track } = typeOf(part);
    if (track && solved.has(part.id)) return { dead: false }; // a knob needs no power, and what it gives is calculated
    const at = (role) => Object.keys(roles).find((pin) => roles[pin] === role);
    const [plus, minus] = track ? [track[2], track[0]] : [at('power'), at('ground')];
    if (loads.has(part.id)) {
      const [high, low] = [plus, minus].map((pin) => `${part.id}:${pin}`).map((end) => leads.get(end) ?? circuit.reach(end).map((other) => circuit.level(other)).find(Boolean)?.volts);
      return { dead: false, behind: { plus: high, minus: low, least: typeOf(part).takes?.[0] ?? loads.get(part.id).full / 2 } };
    }
    const feed = (['sensor', 'input'].includes(kind) || !!part.sim) && chip.has(pins[plus]) ? pins[plus] : undefined;
    const hasPower = !plus || pins[plus] === 'VCC' || !!feed;
    const hasGround = !minus || pins[minus] === 'GND' || leads.has(`${part.id}:${minus}`);
    return { feed, dead: !hasPower || !hasGround };
  }

  const rolesOf = (part) => [...circuit.parts.get(part.id).roles];
  function givenBy(part) {
    const [feed] = rolesOf(part).find(([, role]) => role === 'power') ?? [];
    const high = part.logic ?? (feed && circuit.level(`${part.id}:${feed}`)?.volts) ?? BENCHES[id].volts;
    return Object.fromEntries(rolesOf(part).flatMap(([pin, role]) => (role === 'analog' ? [[pin, [0, high]]] : role === 'out' ? [[pin, high]] : [])));
  }

  // On I2C everybody only pulls the wires low. What gets them high again is a resistor to a supply or a part that brings pull-ups along, as in checks.py, or what is
  // soldered to the board.
  const soldered = new Set((OWN[id] ?? []).flatMap(({ pins: { SDA, SCL, T_SDA, T_SCL } }) => [SDA, SCL, T_SDA, T_SCL]));
  const isPulledUp = (pin) => soldered.has(pin) || circuit.reach(`${board.id}:${pin}`).some((end) => circuit.level(end)?.volts > 0 || circuit.parts.get(partOf(end)).type.pullups?.includes(pinOf(end)));

  // unpulled: those of the two that have none of this. Only the weak pull-up in the chip is left for them, if the program switches it on.
  function i2cOf(part, pins) {
    const find = (role) => rolesOf(part).find(([, r]) => r === role)?.[0];
    const [sda, scl] = [find('i2c-sda'), find('i2c-scl')];
    const [SDA, SCL] = [pins[sda], pins[scl]];
    return sda && scl ? { SDA, SCL, unpulled: [SDA, SCL].filter((pin) => chip.has(pin) && !isPulledUp(pin)) } : undefined;
  }

  function specOf(part) {
    if (specs.has(part.id)) return specs.get(part.id);
    const { same } = typeOf(part);
    const pins = Object.fromEntries(Object.keys(wired.get(part.id)).filter((pin) => !same?.[pin]).map((pin) => [pin, goesTo(part, pin)]));
    const full = netlist.supplies.find(({ motors }) => motors.some(({ id }) => id === part.id))?.volts ?? ('V0' in pins ? circuit.level(`${part.id}:VDD`)?.volts : undefined);
    const spec = { ...part, type: actsAs(part.type), pins, ...powerOf(part, pins), ...(full && { full }), ...(part.sim ? { i2c: i2cOf(part, pins) } : TYPES[part.type].own && { gives: givenBy(part) }) };
    specs.set(part.id, spec);
    // NeoPixel parts in a row: each takes its share of the data and passes on the rest.
    const before = 'DIN' in pins && (!pins.DIN || pins.DIN.startsWith('@')) && wired.get(part.id).DIN.find((end) => pinOf(end) === 'DOUT');
    if (before) {
      const first = specOf(plan.parts.find((other) => other.id === partOf(before)));
      spec.pins.DIN = first.pins.DIN;
      spec.skip = (first.skip ?? 0) + pixelsOf(first).at.length;
      spec.dead ||= first.dead;
    }
    return spec;
  }

  // What gives a pin of the chip a level while nobody drives it: a resistor to the supply or to ground, such as a pull-up, or a wire straight there.
  function holds(id, pin, rail) {
    const io = isRail(rail) && circuit.net(pin).find((end) => partOf(end) === board.id && chip.has(pinOf(end)));
    return io ? [{ id, type: 'resistor', pins: { 1: pinOf(io), 2: circuit.level(rail).volts > 0 ? 'VCC' : 'GND' } }] : [];
  }
  const pulls = plan.parts.filter(({ type }) => type === 'resistor').flatMap(({ id }) => [holds(id, `${id}:1`, `${id}:2`), holds(id, `${id}:2`, `${id}:1`)].find((some) => some.length) ?? []);
  const tied = [...chip].flatMap((pin) => holds(`${board.id}:${pin}`, `${board.id}:${pin}`, `${board.id}:${pin}`));

  // A loudspeaker belongs to its amplifier. Without one it plays what its circuit does. Of what only the user knows, the outputs can be set, but it doesn't hear anything and is on no bus.
  const isAt = (part, type) => Object.keys(typeOf(part).pins).some((pin) => circuit.net(`${part.id}:${pin}`).some((end) => circuit.parts.get(partOf(end)).part.type === type));
  const others = plan.parts.filter((part) => part !== board && !isPassive(part) && !isAt(part, TYPES[part.type].driver));
  const isMute = (part) => part.type === 'speaker' && !solved.has(part.id); // what it hangs on isn't emulated
  const isOutput = ([, role]) => role === 'analog' || role === 'out';
  const isI2c = ([, role]) => role === 'i2c-sda' || role === 'i2c-scl';
  const isWhole = (part) => actsAs(part.type) in PART_TYPES && !isMute(part) && (!TYPES[part.type].own || rolesOf(part).every((pin) => isOutput(pin) || (part.sim && isI2c(pin)) || SILENT.includes(pin[1])));
  const emulated = others.filter((part) => actsAs(part.type) in PART_TYPES && !isMute(part) && (!TYPES[part.type].own || part.sim || rolesOf(part).some(isOutput)));
  // A transistor can be left out only because of what hangs on it. Then that is what nobody emulates.
  const reasons = ({ id }) => (netlist.blocked[id] ?? []).filter((other) => !emulated.some((one) => one.id === other));
  const unknown = others.filter((part) => !isWhole(part) && !solved.has(part.id)).flatMap((part) => (reasons(part).length ? reasons(part) : [part.id]));
  return {
    parts: [...emulated.map(specOf), ...pulls, ...tied],
    missing: [...new Set(unknown)].map((one) => `${nameOf(circuit.parts.get(one).part)} (${one})`),
  };
}

// The analog side of a plan, for LiveCircuit.
export const circuitOf = (plan, id) => netlistOf(new Circuit(bridged(plan)), { board: boardOf(plan, id).id, pins: BENCHES[id].pins, volts: BENCHES[id].volts });

// One line about a part, for people and for agents. One that is soldered to its board isn't in parts.json, so it brings its chip along.
export function describe(spec) {
  const { type, chip, count, address, common, active, feed, behind, dead, i2c } = spec;
  const bare = i2c?.unpulled?.length && `no pull-up on ${i2c.unpulled.join(' and ')}: add 4.7k resistors to Vcc, because those in the chip are weak`;
  const [what, size] = [chip ?? chipOf(spec) ?? (TYPES[type].own ? spec.name : TYPES[type].name), chip ? spec.size : sizeNamed(spec)];
  return [what, !what.includes(size) && size, count && `${count} pixels`, address && `I2C ${address}`, common && `common ${common}`, active && `on when ${active}`, takesTouch(spec) && 'touch', dead ? 'has no power' : feed ? `on while ${feed} is high` : behind && `on while it gets ${+behind.least.toFixed(1)} V or more`, bare].filter(Boolean).join(', ');
}
