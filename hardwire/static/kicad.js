// Embedded, single-sheet KiCad 8 (also read by 9). No external symbol libraries or CAD runtime.
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { base, Circuit, holesOf, isFamily, nameOf, numberOf, partOf, pinOf, places, sizeNamed, TYPES, usual } from './netlist.js';

const electrical = {
  ground: 'power_in', power: 'power_in', supply: 'power_out', io: 'bidirectional',
  'i2c-sda': 'bidirectional', 'i2c-scl': 'bidirectional', 'spi-sck': 'input', 'spi-cs': 'input',
  'spi-mosi': 'input', 'spi-miso': 'tri_state', 'uart-rx': 'input', 'uart-tx': 'output',
  'i2s-sck': 'input', 'i2s-ws': 'input', in: 'input', out: 'output', analog: 'output',
  anode: 'passive', cathode: 'passive', contact: 'passive', none: 'no_connect',
};
const prefixes = { resistor: 'R', fuse: 'F', capacitor: 'C', 'capacitor-ceramic': 'C', transistor: 'Q', mosfet: 'Q', diode: 'D', zener: 'D', relay: 'K', 'bare-relay': 'K', button: 'SW', switch: 'SW', led: 'D', 'rgb-led': 'D', supply: 'J', battery: 'BT' };
const OWN = ['pins', 'qwiic', 'takes', 'gives', 'ma', 'logic', 'max', 'pullups', 'mm']; // what a plan says about a module, chip or board of its own
function requireThat(ok, why) {
  if (!ok) throw new Error(`KiCad: ${why}`);
}
function quote(s) {
  requireThat(typeof s === 'string' && !/[\p{Cc}\p{Cs}]/u.test(s), 'invalid text');
  return JSON.stringify(s);
}
// A plan fingerprint for UUIDv8, not a security primitive. Serial suffix is unique within the sheet.
function ids(plan) {
  const text = JSON.stringify(plan, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  const hash = seed => {
    for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
    return (seed >>> 0).toString(16).padStart(8, '0');
  };
  const a = hash(2166136261), b = hash(0x13579bdf), c = hash(0x2468ace0);
  let n = 0;
  return () => `${a}-${b.slice(0,4)}-8${b.slice(5)}-a${c.slice(1,4)}-${c.slice(4)}${(++n).toString(16).padStart(8, '0')}`;
}

// The guide passes wiring.complete output. Also accept explicit raw plans with defaults and aliases.
function resolve(input) {
  requireThat(input?.schema === 'hardwire-wiring/1' && Array.isArray(input.parts) && Array.isArray(input.wires), 'expected hardwire-wiring/1');
  const seen = new Set();
  const parts = input.parts.map(p => {
    requireThat(/^[A-Za-z][\w-]{0,31}$/.test(p.id) && !seen.has(p.id.toLowerCase()), `bad or duplicate id: ${p.id}`);
    seen.add(p.id.toLowerCase());
    requireThat(Object.hasOwn(TYPES, p.type), `unknown type ${p.type}; use board, chip or module with pins`);
    const t = TYPES[p.type], row = { ...p };
    for (const [key, options] of Object.entries(t.settings ?? {})) {
      const fallback = usual(row, key);
      if (fallback !== undefined) row[key] ??= fallback;
      requireThat(!Array.isArray(options) || options.includes(row[key]), `${p.id}: invalid ${key}`);
    }
    if (t.own) {
      requireThat(p.name && (p.pins?.length || p.qwiic), `${p.id}: provide name and pins`);
      const roles = new Map();
      for (const line of p.pins ?? []) {
        const [pin, role] = line.split(' '), key = base(pin);
        requireThat(/^[\w+-][\w+./-]{0,15} [\w-]+$/.test(line) && Object.hasOwn(electrical, role) &&
          (!roles.has(key) || roles.get(key) === role), `${p.id}: invalid or conflicting pin ${line}`);
        roles.set(key, role);
      }
      if (p.gives) row.gives = Object.fromEntries(Object.entries(p.gives).map(([k,v]) => [base(k), v]));
      for (const [key, role] of roles) if (role === 'supply') requireThat(row.gives?.[key] > 0, `missing voltage: ${key}`);
    }
    requireThat(!p.on || (/^[\w-]+:\d+[tb]\.[a-j]$/.test(p.on) && !t.columns), `resolve ${p.id}'s breadboard position in Hardwire first`);
    requireThat(!p.turn || [90,180,270].includes(p.turn), `invalid rotation: ${p.id}`);
    return row;
  });
  const bare = new Circuit({ parts, wires: [] });
  function end(s) {
    requireThat(typeof s === 'string' && s.includes(':'), 'invalid endpoint');
    const id = partOf(s), raw = pinOf(s), key = base(raw), entry = bare.parts.get(id);
    requireThat(entry, `unknown part: ${id}`);
    const { part, type, roles } = entry;
    if (type.numbers && /^(PIN)?\d+$/i.test(key)) { // PIN11 is the eleventh of a Raspberry Pi. 11 alone could also be GPIO11
      const counted = places(part).find(({pin}) => key.toUpperCase() === `PIN${numberOf(part, pin)}`);
      requireThat(counted, `${s} isn\'t clear: write GPIO or PIN before the number`);
      return `${id}:${counted.pin}`;
    }
    const number = key.toUpperCase().replace(/^(GPIO|GP|IO|G|D)(?=\d)/, '');
    for (const alias of [key, key.toUpperCase(), key.toLowerCase(), (type.prefix ?? '') + number]) {
      const pin = Object.hasOwn(type.also ?? {}, alias) ? type.also[alias] : alias;
      if (!roles.has(pin) || roles.get(pin) === 'none') continue;
      const full = pin + raw.slice(key.length);
      requireThat(full === pin || places(part).some(s => s.pin === full), `unknown pad: ${s}`);
      return `${id}:${full}`;
    }
    throw new Error(`KiCad: unknown pin ${s}`);
  }
  const edges = [], occupied = new Set();
  for (const p of parts) if (p.on) {
    const board = partOf(p.on);
    requireThat(bare.parts.get(board)?.type.columns, `not a breadboard: ${board}`);
    for (const [pin, hole] of holesOf(p)) {
      const at = end(`${board}:${hole}`);
      requireThat(!occupied.has(at), `occupied hole: ${at}`);
      occupied.add(at);
      edges.push([`${p.id}:${pin}`, at]);
    }
  }
  const wires = input.wires.map(w => {
    const from = end(w.from), to = end(w.to);
    const pair = [from,to].sort().join(' ');
    requireThat(!seen.has(pair) && !(partOf(from) === partOf(to) && base(pinOf(from)) === base(pinOf(to))), `repeated connection: ${pair}`);
    seen.add(pair);
    edges.push([from,to]);
    return { ...w, from, to };
  });
  const circuit = new Circuit({ ...input, parts, wires });
  // Circuit intentionally refuses shorts. Never translate that refusal into a silent open circuit.
  for (const [a,b] of edges) requireThat(circuit.net(a).includes(`${partOf(b)}:${base(pinOf(b))}`), `short circuit: ${a} meets ${b}`);
  return circuit;
}

function extract(circuit, uuid) {
  const counts = new Map(), groups = new Map(), components = [];
  for (const [id, {part, type, roles}] of circuit.parts) {
    if (type.columns) continue;
    const prefix = prefixes[part.type] ?? 'U';
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    const ref = prefix + counts.get(prefix), key = `${part.type}_${ref}`;
    const size = (type.kind === 'small' || isFamily(type)) && sizeNamed(part);
    const value = part.value ?? (part.volts ? `${part.volts}V` : size && !size.includes(' ') ? size : nameOf(part));
    const fields = { Hardwire: id, Type: part.type };
    for (const k of Object.keys(type.settings ?? {}).sort()) if (part[k] != null && k !== 'value') fields[k] = String(part[k]);
    if (part.name && !type.own) fields.Name = part.name;
    if (type.own) fields.Part = JSON.stringify(Object.fromEntries(OWN.filter(k => part[k] != null).map(k => [k, part[k]]))); // for schematic.py, because KiCad has no word for what these say
    const spots = places(part), half = Math.ceil(spots.length / 2);
    const around = type.dip || /^pico2?(-w)?$/.test(part.type);
    const driven = new Set();
    const pins = spots.map(({pin}, i) => {
      const name = base(pin), role = roles.get(name), node = `${id}:${name}`;
      requireThat(Object.hasOwn(electrical, role), `missing role: ${node}`);
      const num = String(numberOf(part, pin) ?? (around && i >= half ? half + spots.length - i : i + 1));
      const pad = {ref, num, name, type: electrical[role], side: i < half ? -1 : 1, row: i < half ? i : i-half};
      // Multiple pads on one regulator output are not multiple independent drivers.
      if (role === 'supply') {
        if (driven.has(name)) pad.type = 'passive';
        driven.add(name);
      }
      const root = role === 'none' ? pad : circuit.net(node)[0];
      if (!groups.has(root)) groups.set(root, {pads: [], volts: circuit.level(node)?.volts});
      groups.get(root).pads.push(pad);
      return pad;
    });
    components.push({ref, prefix, key, value, fields, pins, half, id: uuid()});
  }
  const rails = new Map(), nets = [...groups.values()];
  nets.forEach((net, i) => {
    const {pads, volts} = net, first = pads[0];
    if (pads.length === 1) {
      net.name = `unconnected-(${first.ref}-${first.name}-Pad${first.num})`;
      return;
    }
    if (volts != null) {
      const rail = volts === 0 ? 'GND' : `VCC_${String(volts).replace('.', 'V')}${Number.isInteger(volts) ? 'V' : ''}`;
      rails.set(rail, (rails.get(rail) ?? 0) + 1);
      net.label = rails.get(rail) === 1 ? rail : `${rail}_${rails.get(rail)}`;
      net.name = net.label;
    } else {
      const hint = pads.find(p => /^(SDA|SCL|MISO|MOSI|SCK|TX|RX)$/.test(p.name)) ?? first;
      net.label = `N${i+1}_${hint.name.replace(/[^A-Za-z0-9_]/g,'_')}`;
      net.name = '/' + net.label;
    }
    for (const pad of pads) pad.label = net.label;
  });
  return {components, nets};
}

// Work in integer 50 mil grid units, including the relative, Y-up library geometry.
const mm = u => (u * 127) / 100;
const xy = (x,y) => `${mm(x)} ${mm(y)}`;
const effects = (hide, align = '') => `(effects (font (size 1 1))${align ? ` (justify ${align})` : ''}${hide ? ' (hide yes)' : ''})`;
const prop = (key, value, x, y, hide = false) => `(property ${quote(key)} ${quote(value)} (at ${xy(x,y)} 0) ${effects(hide)})`;
const stroke = '(stroke (width 0) (type default))';
const normal = '(in_bom yes) (on_board yes)';

function schematic(title, root, uuid, components, nets, open) {
  const libs = new Map(), items = [];
  const wire = (x,y,x2,y2) => items.push(`(wire (pts (xy ${xy(x,y)}) (xy ${xy(x2,y2)})) ${stroke} (uuid "${uuid()}"))`);
  const label = (text,x,y,side) => items.push(`(label ${quote(text)} (at ${xy(x,y)} ${side < 0 ? 180 : 0}) ${effects(false,side < 0 ? 'right bottom' : 'left bottom')} (uuid "${uuid()}"))`);
  function instance(lib, id, ref, x, y, properties, pins) {
    items.push(`(symbol (lib_id ${quote(lib)}) (at ${xy(x,y)} 0) (unit 1) ${normal} (dnp no) (uuid "${id}")
    ${properties.join('\n    ')}
    ${pins.map(n => `(pin ${quote(n)} (uuid "${uuid()}"))`).join('\n    ')}
    (instances (project "Hardwire" (path "/${root}" (reference "${ref}") (unit 1)))))`);
  }
  function draw(c, x, y) {
    const {ref, prefix, key, pins, half, radius, fields, value, id} = c;
    const lib = `Hardwire:${key}`;
    const terminals = pins.map(p => {
      const dx = p.side * (radius+3), dy = p.row*3;
      if (p.label) {
        wire(x+dx, y+dy, x+dx+p.side*3, y+dy);
        label(p.label, x+dx+p.side*3, y+dy, p.side);
      } else items.push(`(no_connect (at ${xy(x+dx,y+dy)}) (uuid "${uuid()}"))`);
      return `(pin ${p.type} line (at ${xy(dx,-dy)} ${p.side < 0 ? 0 : 180}) (length 3.81) (name ${quote(p.name)} ${effects()}) (number "${p.num}" ${effects()}))`;
    });
    libs.set(lib, `(symbol "${lib}" (pin_names (offset 1)) ${normal}
      ${prop('Reference',prefix,0,6)} ${prop('Value',value,0,4)}
      (symbol "${key}_0_1" (rectangle (start ${xy(-radius,2)}) (end ${xy(radius,1-half*3)}) ${stroke} (fill (type background))))
      (symbol "${key}_1_1" ${terminals.join('\n        ')}))`);
    const long = value.length > 40 || value.includes('${');
    instance(lib,id,ref,x,y,[prop('Reference',ref,x,y-8),prop('Value',value,x,y-6,long),
      ...Object.entries(fields).map(([k,v]) => prop(k,v,x,k === 'Type' ? y-6 : y-4,k !== 'Hardwire' && !(long && k === 'Type')))],pins.map(p=>p.num));
  }
  let powerCount = 0;
  function power(key,x,y,ground,flag) {
    const lib = `Hardwire:${key}`, prefix = flag ? '#FLG' : '#PWR', ref = prefix + (++powerCount);
    const path = flag ? [[0,0],[0,1],[-2,2],[0,3],[2,2],[0,1]] : ground ? [[0,0],[0,-1],[-1,-1],[0,-2],[1,-1],[0,-1]] : [[0,0],[0,2],[-1,1],[0,2],[1,1]];
    libs.set(lib, `(symbol "${lib}" (power) (pin_numbers hide) (pin_names (offset 0) hide) ${normal}
      ${prop('Reference',prefix,0,0,true)} ${prop('Value',key,0,4)}
      (symbol "${key}_0_1" (polyline (pts ${path.map(p=>`(xy ${xy(...p)})`).join(' ')}) ${stroke} (fill (type none))))
      (symbol "${key}_1_1" (pin ${flag ? 'power_out' : 'power_in'} line (at 0 0 90) (length 0) hide (name "${key}" ${effects()}) (number "1" ${effects()}))))`);
    instance(lib,uuid(),ref,x,y,[prop('Reference',ref,x,y,true),prop('Value',key,x,y+(ground ? 4 : -5))],['1']);
  }
  // Short labeled stubs keep routing local. Balance columns by accumulated height.
  const rails = nets.filter(n => n.label && n.volts != null);
  let width = 60, area = 0;
  for (const c of components) {
    c.radius = Math.max(7, ...c.pins.map(p=>p.name.length + 2));
    c.height = 13 + c.half*3;
    width = Math.max(width, 2*(c.radius+9+Math.max(0,...c.pins.map(p=>p.label?.length ?? 0))));
    area += c.height;
  }
  const cols = Math.max(1, Math.min(Math.max(components.length,rails.length), Math.ceil(Math.sqrt(1.45*area/width))));
  const top = 16 + 14*Math.ceil(rails.length/cols);
  rails.forEach(({label:text, volts},i) => {
    const x = 14 + width*(i%cols) + width/2, y = 21 + 14*Math.floor(i/cols);
    power(text,x,y,volts === 0,false);
    wire(x,y,x+4,y);
    label(text,x+4,y,1);
    // Ground needs a driver for ERC. Positive rails already have a power_out pin.
    if (volts === 0) { power('PWR_FLAG',x-8,y,false,true); wire(x-8,y,x,y); }
  });
  const columns = Array(cols).fill(top);
  for (const c of [...components].sort((a,b)=>b.height-a.height)) {
    const col = columns.indexOf(Math.min(...columns));
    draw(c,14+width*(col+0.5),columns[col]+10);
    columns[col] += c.height;
  }
  // What nobody has settled yet stands below the parts, where people see it in KiCad. schematic.py reads it back by its first words, and by the id that stands beside the part.
  let low = Math.max(...columns);
  for (const {part, message} of open) {
    const text = quote(`Not settled yet${part ? `, ${part}` : ''}: ${message.replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ').trim()}`).replace(/(.{60,110}) /gu, '$1\\n');
    items.push(`(text ${text} (at ${xy(14,low+4)} 0) ${effects(false,'left top')} (uuid "${uuid()}"))`);
    low += 2*text.split('\\n').length + 1;
  }
  const w = Math.max(297, Math.ceil(mm(28+width*cols))), h = Math.max(210,Math.ceil(mm(low+44)));
  return `(kicad_sch (version 20231120) (generator "hardwire") (uuid "${root}")
  (paper "User" ${w} ${h}) (title_block (title ${quote(title)}) (comment 1 "Check pad numbering before assigning footprints"))
  (lib_symbols\n    ${[...libs.values()].join('\n    ')})
  ${items.join('\n  ')}
  (sheet_instances (path "/" (page "1"))))\n`;
}

function netlist(title, root, components, nets) {
  const comps = components.map(c => `(comp (ref "${c.ref}") (value ${quote(c.value)})
      (fields ${Object.entries(c.fields).map(([k,v])=>`(field (name ${quote(k)}) ${quote(v)})`).join(' ')})
      (libsource (lib "Hardwire") (part "${c.key}")) (sheetpath (names "/") (tstamps "/")) (tstamps "${c.id}"))`);
  const libs = components.map(c => `(libpart (lib "Hardwire") (part "${c.key}") (pins ${c.pins.map(p => `(pin (num "${p.num}") (name ${quote(p.name)}) (type "${p.type}"))`).join(' ')}))`);
  const lines = nets.map(({name,pads},i) => `(net (code "${i+1}") (name ${quote(name)})\n      ${pads.map(p => `(node (ref "${p.ref}") (pin "${p.num}") (pinfunction ${quote(p.name)}) (pintype "${p.type}${pads.length===1 ? '+no_connect' : ''}"))`).join('\n      ')})`);
  return `(export (version "E")
  (design (source "Hardwire.kicad_sch") (tool "Hardwire") (sheet (number "1") (name "/") (tstamps "/") (title_block (title ${quote(title)}))))
  (components\n    ${comps.join('\n    ')})
  (libparts\n    ${libs.join('\n    ')})
  (libraries (library (logical "Hardwire") (uri "Hardwire.kicad_sch")))
  (nets\n    ${lines.join('\n    ')}))\n`;
}

export function exportKiCad(plan, problems = []) {
  const error = problems.find(p => p.level !== 'warning');
  requireThat(!error, error?.message);
  const circuit = resolve(plan), uuid = ids(circuit.plan), root = uuid(), title = plan.title ?? 'Hardwire';
  const {components,nets} = extract(circuit,uuid);
  // A breadboard has no symbol there. So what is open about it belongs to none, and says which one it means, as in the build guide
  const open = (plan.unresolved ?? []).map(({part, message}) => circuit.parts.get(part)?.type.columns ? {message: `${part}: ${message}`} : {part, message});
  return {schematic: schematic(title,root,uuid,components,nets,open), netlist: netlist(title,root,components,nets), warnings: problems.map(p => p.message)};
}
