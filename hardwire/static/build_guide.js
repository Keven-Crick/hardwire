// The build guide: what you need, what to solder, and one line for every wire, all from the same plan as the 3D view. Ticks are
// kept in this browser, by wire, so a changed wire is open again and the others stay done.
import { fitCase } from './js/api.js';
import { attempt, button, copyText, h, iconButton, keep, openMenu, thumb, zoom } from './js/dom.js';
import { icon } from './js/icons.js';
import { remember, remembered, set, state, watch } from './js/store.js';
import { isBattery, partsInside } from './enclosure.js';
import { askToFix, base, chipOf, Circuit, describe, drawingOf, ending, extraOf, hasPins, hasRings, holeName, holesOf, inside, isError, isFamily, isNamed, isPrint, isWatts, nameOf, partOf, pinOf, placeOf, plugs, printsOf, sizeNamed, socketsOf, starter, TYPES, typeOf, typeOn, usbOf, usual, wattsIn, WIRE_COLORS } from './netlist.js';

export const mountBuildGuide = (element, host) => new Guide(element, host);

// ---- What the 3D view shares with it -------------------------------------------------------

const PHASES = { power: 'First power and ground', signal: 'Then the signals', source: 'Battery and power supply last' };

// How to build it on the breadboard, one thing after the other: the parts go in, then the wires for power and ground, then those for signals, and at the end those of a battery or a power supply,
// so that nothing is live before. wires: from describe(). id: what the tick of a step is kept under, about: the part or wire that it is about, owner: the part that a wire belongs to, or ''
// between board and breadboard, meets: the parts that are no boards and get their first wire there, its owner first -> [{ id, about, part } or { id, about, wire, phase, owner, meets }, ...]
export function buildSteps({ parts }, wires) {
  const order = new Map(parts.map(({ id }, i) => [id, i]));
  const isBoard = (i) => ['board', 'breadboard'].includes(TYPES[parts[i].type].kind);
  const plugged = wires.map((wire) => {
    const ends = [wire.from, wire.to].map((end) => order.get(partOf(end))).sort((a, b) => b - a);
    const phase = ends.some((i) => isBattery(parts[i]) || parts[i].type === 'supply') ? 'source' : ['power', 'ground'].includes(wire.carries) ? 'power' : 'signal';
    const loose = ends.filter((i) => !isBoard(i)).map((i) => parts[i]);
    return { id: wire.id, about: wire.id, wire, phase, owner: loose[0]?.id ?? '', meets: loose };
  });
  const rank = ({ owner }) => order.get(owner) ?? -1;
  const met = new Set();
  return [
    ...parts.filter((part) => part.on).map((part) => ({ id: `place ${part.id} ${part.on} ${part.turn ?? 0}`, about: part.id, part })),
    ...Object.keys(PHASES)
      .flatMap((phase) => plugged.filter((step) => step.phase === phase).sort((a, b) => rank(a) - rank(b)))
      .map((step) => ({ ...step, meets: step.meets.filter((part) => !met.has(part) && met.add(part)) })),
  ];
}

// A board whose USB plug is part of it, so it needs no cable
const isStick = (part) => socketsOf(part).some(([kind]) => kind === 'plug');
// A board without a USB socket, which needs a supply at its pins
const isBare = (part) => TYPES[part.type].kind === 'board' && !TYPES[part.type].own && !typeOf(part).supply && !usbOf(part) && !isStick(part);

// How a build gets its power for the first time
function switchOn(board) {
  if (!board || isBare(board)) return 'Switch it on';
  return isStick(board) ? `Plug ${nameOf(board)} into a USB socket` : `Plug in the ${typeOf(board).supply ? 'power supply' : 'USB cable'} of ${nameOf(board)}`;
}

// What somebody has to know who has this part in hand
export const aboutOf = (part) => [part.note, ...(typeOf(part).about ?? [])].filter(Boolean);

// The same of several parts, each beginning with its name. Of two of a kind, the second one only gets what begins with that. own: the part whose name stands there already
export const aboutAll = (parts, own) => [...new Set(parts.flatMap((part) => aboutOf(part).map((line, i) => (i || part === own ? line : `${nameOf(part)}: ${line}`))))];

// What one has to know before the first wire goes in
export const beforeWires = ({ parts, wires }) => [
  ...parts.filter((part) => typeOf(part).supply).map((part) => `Shut ${nameOf(part)} down and then unplug its power supply. Leave it out until the last wire is in.`),
  ...parts.filter(isStick).map((part) => `Pull ${nameOf(part)} out of the USB socket first, and leave it out until the last wire is in.`),
  ...(parts.some((part) => typeOf(part).supply || isBare(part) || isStick(part)) && !parts.some(usbOf) ? [] : ['Unplug the USB cable first, and leave it out until the last wire is in.']),
  ...parts.filter(isBare).map((part) => `${nameOf(part)} has no USB socket. Take its supply away first, and leave it off until the last wire is in.`),
  ...parts.filter((part) => typeOf(part).numbers).map((part) => `Nothing is printed beside the pins of ${nameOf(part)}, so count them. ${typeOf(part).numbers}. Then it goes on from side to side.`),
  ...parts.filter((part) => hasRings(part) && wires.length).map((part) => `Each crocodile clip goes over the edge of ${nameOf(part)} and into one of its rings. It must not touch the clip or the gold beside it. Between 3V and GND that is a short circuit.`),
  ...parts.filter(extraOf).map((part) => `${nameOf(part)} goes into its breakout first, with its front up.`),
  ...aboutAll(parts.filter(({ type }) => TYPES[type].kind === 'board')),
  ...new Set(parts.filter(({ type }) => TYPES[type].kind === 'breadboard').flatMap((part) => typeOf(part).about ?? [])),
];

const FRONTS = { transistor: 'Flat side', tmp36: 'Flat side', mosfet: 'Printed side', regulator: 'Printed side', lm317: 'Printed side' }; // what looks towards you, if the part isn't turned

// How a part sits in the breadboard: which pin goes into which hole, and which way it looks, if nothing but a notch or what is printed on it tells its legs apart
export function seatOf(part) {
  const turns = (part.turn ?? 0) / 90;
  const notch = typeOf(part).dip && `Notch ${['at the top', 'on the right', 'at the bottom', 'on the left'][turns]}`;
  const front = FRONTS[part.type] && `${FRONTS[part.type]} ${['towards you', 'to the left', 'away from you', 'to the right'][turns]}`;
  return { way: notch || front || '', legs: [...holesOf(part)].map(([pin, hole]) => ({ pin: base(pin), hole: holeName(hole) })) };
}

// What a part is called in a sentence: BME280 climate sensor, yellow LED, 220 ohm resistor R3. Of resistors, LEDs and the like there are often several, so that says which one. An id only helps
// if it is like those in a schematic.
export function inWords(part) {
  const { kind, name } = TYPES[part.type];
  const isLoose = ['light', 'small', 'input'].includes(kind);
  const value = ['resistor', 'potentiometer', 'trimmer'].includes(part.type) && part.value ? `${part.value.replace(/r$/i, '')} ohm` : (part.value ?? (part.volts && !TYPES[part.type].loses && `${part.volts} V`));
  const size = sizeNamed(part);
  const look = isLoose && (value ?? part.color ?? (size?.includes(' ') ? null : size)); // NPN ECB is no name that is printed on it
  const usual = inside(name);
  const isSaid = isLoose && part.name !== look && part.name?.includes(look); // by its name: 4A fast
  return [!isSaid && look, isLoose || !part.name ? usual : part.name, isLoose && ![look, name].includes(part.name) && part.name, /^[A-Za-z]{1,3}\d+$/.test(part.id) && part.id].filter(Boolean).join(' ');
}

// The ticks of a plan, by id of the step. They go through the store of the page, so one that is set in the guide or in the 3D view shows in the other at once. watch('ticks') hears of it.
export const ticksKey = ({ path, wiring }) => `guide.${path ?? wiring?.title ?? 'plan'}`;
export const ticksOf = (key) => remembered(key, state.ticks?.[key] ?? []); // a browser that keeps nothing still has them until the page is closed
export function keepTicks(key, ids) {
  remember(key, ids.length ? ids : null);
  set({ ticks: { ...state.ticks, [key]: ids } });
}

// ---- The guide -----------------------------------------------------------------------------

class Guide {
  plan = null;
  lines = []; // what you need: { name, title?, detail, type?, drawing?, glyph, count, queries, kits?, item?, packs?, printed?, encases? }. kits: an assortment that can have it. packs: sold by the pack, so nobody counts them. printed: nobody sells it. encases: it is for the printed case
  caseLines = []; // those for the printed case, see linesForCase()
  told = []; // every step in words, in its order: { id, title, detail? }
  fitted = ''; // the plan that they are for, or will be once a case is fitted around it
  fitting = null; // until then
  looking = null; // until it is known what of it is there
  selected = null;

  constructor(element, host) {
    this.element = element;
    this.host = host;
    this.body = h('div.guide-body');
    element.classList.add('guide');
    element.replaceChildren(this.body);
    host.on?.('inventory', () => this.look());
    const ends = [watch('ticks', () => this.hear()), watch('settings casing', () => this.fitCase())]; // such as another printer
    this.unwatch = () => ends.forEach((end) => end());
  }

  // ---- What the shell calls ----------------------------------------------------------------

  set({ session, wiring, problems = [], path, example = false }) {
    const text = JSON.stringify([wiring, problems, path, example]);
    if (text === this.text) return;
    this.text = text;
    const isOther = session?.id !== this.session;
    // while the file has a mistake, the guide stays as it was and says so
    if (wiring || !problems.length || isOther) this.plan = wiring;
    if (isOther) [this.session, this.selected, this.toStart, this.caseLines] = [session?.id, null, true, []];
    this.key = ticksKey({ path, wiring });
    this.done = new Set(ticksOf(this.key));
    this.before = null; // the ticks that Start over took away
    this.draw(problems, !!wiring, example);
    this.reveal();
    this.look();
    this.fitCase();
  }

  show(visible) {
    this.visible = visible;
    if (!visible) return;
    this.look();
    this.fitCase();
    this.reveal();
  }

  highlight(id) {
    this.selected = id;
    this.toPicked = true;
    this.mark();
    this.reveal();
  }

  mark() {
    for (const row of this.element.querySelectorAll('[data-id]')) row.toggleAttribute('data-selected', row.dataset.id === this.selected);
  }

  // Once it can be seen, another chat starts at its top, and what was picked comes into view. After that nothing moves while you read, even if the agent changes the plan.
  reveal() {
    if (!this.visible) return;
    if (this.toStart) this.element.scrollTop = 0;
    if (this.toPicked) this.element.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
    this.toStart = this.toPicked = false;
  }

  pick(id) {
    const now = id === this.selected ? null : id;
    this.highlight(now);
    this.host.select(now);
  }

  dispose() {
    this.stop?.abort();
    this.unwatch();
  }

  // ---- The page ----------------------------------------------------------------------------

  draw(problems, drawn, example) {
    const { plan } = this;
    [this.steps, this.told] = [[], []];
    if (!plan) {
      this.lines = [];
      const wrong = problems.length > 0;
      this.body.replaceChildren(
        h('div.empty', icon(wrong ? 'warn' : 'guide', 28), h('strong', wrong ? 'wiring.json has a mistake' : 'No build guide yet'), wrong ? [this.problemList(problems, false), this.fixer(problems)] : h('p', 'It is written from the wiring plan. As soon as the agent has planned the parts and wires, the steps are here.')),
      );
      return;
    }
    this.parts = new Map(plan.parts.map((part) => [part.id, part]));
    this.spots = plugs(plan);
    this.wires = describe(plan, this.spots);
    this.order = buildSteps(plan, this.wires.map((wire, i) => ({ ...wire, spots: this.spots[i] })));
    this.bar = h('i');
    this.tally = h('span');
    this.again = button('Start over', () => this.startOver(), { kind: 'ghost', name: 'reset' });
    this.body.replaceChildren(
      h(
        'header.guide-head',
        h('div', h('h1', plan.title ?? 'Build guide', example && h('span.pill', 'Demo')), this.tally),
        h('div.guide-tools', drawn && this.host.share && button('Share', () => this.host.share({ plan, problems, session: this.session }), { name: 'send', title: 'Save it as one file that opens in any browser, also without Hardwire' }), drawn && !problems.some(isError) && this.kicad(plan, problems), button('Print', () => this.settled().then(() => print()), { name: 'print' }), this.again),
        h('div.meter', this.bar),
      ),
      ...[problems.length > 0 && this.problemCard(problems, drawn), this.needs(), this.solder(), this.placing(), this.wiring(), this.switchOn()].filter(Boolean),
    );
    this.count();
    this.mark();
  }

  kicad(plan, problems) {
    const save = (key, ext) => attempt(async () => {
      const { exportKiCad } = await import('./kicad.js');
      const data = exportKiCad(plan, problems)[key];
      const href = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
      h('a', { href, download: `Hardwire.${ext}` }).click();
      setTimeout(() => URL.revokeObjectURL(href), 10000);
    });
    const schematic = button('Export KiCad (.kicad_sch)', () => save('schematic', 'kicad_sch'), { name: 'download', title: 'Review pad numbers before assigning footprints' });
    const more = iconButton('down', 'Other KiCad formats', () => openMenu(more, [
      { label: 'Export netlist (.net)', icon: icon('download', 14), pick: () => save('netlist', 'net') },
    ]));
    return h('div.guide-copy', schematic, more);
  }

  section(title, ...content) {
    return h('section', h('h2', title), content);
  }

  // A box to tick. id is what is remembered.
  tick(id, label) {
    const box = h('input.check', { type: 'checkbox', value: id, checked: this.done.has(id), 'aria-label': label });
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('change', () => {
      this.done[box.checked ? 'add' : 'delete'](id);
      this.before = null;
      this.keep();
    });
    this.steps.push(id);
    return box;
  }

  // place: the part that the step is about, if it is about one
  step(id, title, detail, place, note) {
    const part = this.parts.get(place);
    this.told.push({ id, title, ...((detail || note) && { detail: [detail, note].filter(Boolean).join('. ') }) });
    return h('li', { dataset: { id: place } }, h('label', this.tick(id), part && tile(lookOf(part)), h('span', h('span', title), detail && h('small', detail), note && h('small', note))));
  }

  keep() {
    const done = this.steps.filter((id) => this.done.has(id));
    this.done = new Set(done);
    keepTicks(this.key, done);
    this.count();
  }

  // Somebody has ticked a step in the 3D view
  hear() {
    if (!this.plan) return;
    const done = new Set(ticksOf(this.key));
    if (!done.symmetricDifference(this.done).size) return;
    [this.done, this.before] = [done, null];
    this.check();
    this.count();
  }

  check() {
    for (const box of this.element.querySelectorAll('input[type=checkbox]')) box.checked = this.done.has(box.value);
  }

  count() {
    const n = this.steps.filter((id) => this.done.has(id)).length;
    this.tally.textContent = n === this.steps.length ? 'All steps done' : `${n} of ${this.steps.length} steps done`;
    this.bar.style.width = `${(100 * n) / this.steps.length}%`;
    this.again.lastChild.textContent = this.before ? 'Undo' : 'Start over';
    this.again.hidden = !n && !this.before;
  }

  // Opens every step again. The same button takes that back, until the next tick.
  startOver() {
    [this.done, this.before] = this.before ? [this.before, null] : [new Set(), this.done];
    this.check();
    this.keep();
  }

  // ---- What is wrong -----------------------------------------------------------------------

  problemCard(problems, drawn) {
    const errors = problems.some(isError);
    const isOpen = drawn && !!this.plan.unresolved; // an import had to assume something
    return h(
      'section.guide-trouble',
      { dataset: { level: errors ? 'error' : 'warning' } },
      h('h2', icon('warn', 15), !drawn ? 'wiring.json has a mistake' : errors ? 'Fix this before you build' : isOpen ? 'Settle this before you build' : 'Good to know before you build'),
      this.problemList(problems, drawn),
      (errors || isOpen) && this.fixer(problems),
    );
  }

  fixer = (problems) => this.host.ask && button(problems.some(isError) ? 'Ask the agent to fix it' : 'Ask the agent', () => this.host.ask(askToFix(problems)), { name: 'message' });

  problemList(problems, drawn) {
    return h('ul', problems.map((p) => {
      const id = drawn && placeOf(this.plan, p);
      const words = [!drawn && h('code', p.field), !drawn && ' ', p.message];
      return h('li', { dataset: { level: isError(p) ? 'error' : 'warning' } }, id ? h('button', { type: 'button', title: 'Show it in 3D', onclick: () => this.showIn3D(id) }, words) : h('p', words));
    }));
  }

  // step: with what comes later still out of sight
  showIn3D(id, step = false) {
    this.highlight(id);
    this.host.select(id);
    this.host.open('wiring', step && { step: id });
  }

  cube = (id, what) => iconButton('cube', `Show ${what} in 3D`, (event) => (event.stopPropagation(), this.showIn3D(id, true)));

  // ---- What you need -----------------------------------------------------------------------

  // A contact of the socket that the plug of this battery or solar panel goes into, if there is one, and the board with that
  socketFor(source) {
    return this.spots.filter((pair) => pair.some(({ part }) => part === source.id)).flat().find(({ pad, cable }) => pad && cable);
  }

  boardFor(source) {
    return this.parts.get(this.socketFor(source)?.part);
  }

  needs() {
    const { plan } = this;
    const fed = plan.parts.filter(isBattery).map((part) => this.socketFor(part)); // a battery brings its plug along
    const lines = new Map();
    const add = (key, line) => {
      const known = lines.get(key);
      if (known) known.count += line.count;
      else lines.set(key, line);
    };
    for (const part of plan.parts) {
      const line = lineFor(part, isBattery(part) && this.boardFor(part) && typeOf(this.boardFor(part)).plug);
      const key = JSON.stringify([part.type, line.name, line.detail, part.item]);
      lines.get(key)?.called.push(...line.called);
      add(key, line);
    }
    for (const line of lines.values()) line.detail = [line.detail, line.called.join(', ')].filter(Boolean).join(': '); // 10k: Horizontal, Vertical
    for (const part of plan.parts) if (typeOf(part).supply) add(typeOf(part).supply, { glyph: 'usb', name: typeOf(part).supply, detail: `for ${nameOf(part)}`, count: 1, queries: [typeOf(part).supply.split(',')[0]] });
    for (const [name, detail] of plan.parts.map(extraOf).filter(Boolean)) add(name, { glyph: 'table', name, detail, count: 1, queries: [name.split(' with')[0]] });
    for (const usb of plan.parts.map(usbOf).filter(Boolean)) add(usb, { glyph: 'usb', name: `USB cable, ${usb}`, detail: 'one that carries data; many only charge', count: 1, queries: usb.split(' or ').map((one) => `${one} cable`) });
    if (this.wires.length) {
      const cables = new Map(this.spots.flat().filter((s) => s.cable && !(s.pad && fed.some((it) => it?.part === s.part && it.row === s.row))).map((s) => [`${s.part} ${s.row}`, s])); // for sockets that take no jumper wires
      const colors = '. The colours below are those of the cable that the maker of the board sells. Others can have them in another order, so count the wires from GND';
      for (const [name, all] of Map.groupBy([...cables.values()].filter((s) => !s.qwiic), ({ cable }) => cable)) add(name, { glyph: 'cable', name, detail: `one for each socket that you use${all.some((s) => s.color) ? colors : ''}`, count: all.length, queries: [name.split(/,| with/)[0]] });
      for (const { part, row, cable: name } of [...cables.values()].filter((s) => s.qwiic)) {
        const ends = new Set(this.spots.flatMap(([a, b]) => [[a, b], [b, a]]).filter(([s]) => s.part === part && s.row === row && s.qwiic).map(([, other]) => plugOf(this.parts.get(other.part), other)));
        const loose = { pin: 'pins (male)', socket: 'sockets (female)' }[ends.size === 1 && [...ends][0]];
        const how = this.plan.enclosure ? '. In the case its loose ends are soldered to the other part, so cut off their pins or sockets' : `${loose ? `, with ${loose} at its loose ends` : ''}. If the other part has such a socket, too, take one with two plugs`;
        add(name, { glyph: 'cable', name, detail: `also sold as a STEMMA QT cable${how}`, count: 1, queries: ['qwiic cable', 'stemma qt cable'] });
      }
      const loose = this.spots.filter((spots) => !spots.some((s) => s.cable || TYPES[this.parts.get(s.part).type].own_wires));
      for (const [hasClip, some] of Map.groupBy(loose, (spots) => spots.some((s) => s.ring))) {
        const kinds = Map.groupBy(some, (spots) => spots.map((s) => plugOf(this.parts.get(s.part), s)).sort().join());
        const detail = Object.entries(WIRES).filter(([ends]) => kinds.has(ends)).map(([ends, words]) => `${kinds.get(ends).length} ${words}`).join(', ');
        add(`wires ${hasClip}`, { glyph: 'cable', name: hasClip ? 'Crocodile clip wires' : 'Jumper wires', detail, count: some.length, queries: hasClip ? ['crocodile clip', 'alligator clip'] : ['jumper wire'], packs: true });
      }
    }
    this.lines = [...lines.values()];
    this.caseBody = h('tbody');
    const all = h('tbody', this.lines.map((line) => this.lineRow(line)));
    this.listCase();
    return this.section(
      'What you need',
      h(
        'table.guide-needs',
        h('thead', h('tr', h('th.guide-count', 'How many'), h('th', 'Part'), h('th.guide-have', this.host.run ? 'Yours' : ''))),
        all,
        this.caseBody,
      ),
      h('div.guide-tools', this.host.run && button('Save as a parts list', () => attempt(() => this.save()), { name: 'parts' }), this.copier()),
    );
  }

  lineRow(line) {
    line.cell = h('td.guide-have', line.printed && h('span.pill', 'To print'));
    return h('tr', h('td.guide-count', line.count), h('td', shown(line, h('span', line.name), line.detail && h('small', line.detail))), line.cell);
  }

  // Does the device get a printed case? The plan says so, or somebody looks at it in the 3D view.
  get isCased() {
    return (!!this.plan.enclosure || (this.host.casing ?? state.casing) !== 'off') && partsInside(this.plan).length > 0;
  }

  // What that needs, below all the rest
  listCase() {
    const lines = this.isCased ? this.caseLines : [];
    this.lines = [...this.lines.filter((line) => !line.encases), ...lines];
    this.caseBody.replaceChildren(...(lines.length ? [h('tr.guide-group', h('th', { colSpan: 3, scope: 'rowgroup' }, 'For the printed case')), ...lines.map((line) => this.lineRow(line))] : []));
  }

  // That is only known once the case is fitted around the parts. What was there for the plan before stays until then.
  fitCase() {
    const { plan, session } = this;
    const { bench } = state.settings;
    if (!this.visible || !plan) return;
    const key = this.isCased ? JSON.stringify([session, plan, bench]) : '';
    if (key === this.fitted) return;
    this.fitted = key;
    this.stop?.abort();
    this.fitting = null;
    if (!key) return this.listCase();
    this.stop = new AbortController();
    this.fitting = fitCase(caseJob(session, plan, bench), this.stop.signal).then(({ extras, error }) => {
      if (this.fitted !== key) return; // there is another plan by now
      if (error) console.info('What the case needs can\u2019t be found out:', error);
      this.caseLines = extras ? linesForCase(plan, extras) : [];
      this.listCase();
      this.look();
    });
  }

  // Resolves when nobody is at work on the case or looks for your parts any more, so that no list goes out without them
  async settled() {
    for (let seen = []; seen[0] !== this.fitting || seen[1] !== this.looking; ) await Promise.all((seen = [this.fitting, this.looking]));
  }

  // Copies what you need for a message, a shop or a spreadsheet. The arrow has the other formats.
  copier() {
    const copy = button('Copy shopping list', () => attempt(() => take('markdown')), { name: 'copy' });
    const more = iconButton('down', 'Other formats', () =>
      openMenu(more, [
        { label: 'Copy as Markdown', detail: 'A table for a chat, an issue or a README', icon: icon('copy', 14), pick: () => attempt(() => take('markdown')) },
        { label: 'Copy as CSV', detail: 'For a spreadsheet, or the cart of a shop', icon: icon('table', 14), pick: () => attempt(() => take('csv')) },
      ], { align: 'end' }), { ariaHasPopup: 'menu' });
    const say = (glyph, words) => copy.replaceChildren(icon(glyph, 14), words);
    const take = async (format) => {
      await this.settled();
      if (!(await copyText(shoppingList(this.plan.title, this.lines)[format], 'Shopping list'))) return;
      say('check', 'Copied');
      clearTimeout(copy.timer);
      copy.timer = setTimeout(() => say('copy', 'Copy shopping list'), 1600);
    };
    return h('div.guide-copy', copy, more);
  }

  look() {
    this.looking = this.ask();
  }

  // Asks the Hardware Explorer what of it is there already. Without the Explorer the column stays empty.
  async ask() {
    if (!this.visible || !this.lines.length || !this.host.run) return;
    const { lines } = this;
    const [first, ...rest] = lines.filter((line) => !line.printed);
    if (!first) return;
    const find = async (line) => {
      const { item, queries, kits } = line;
      let mine = null;
      for (const what of item ? [{ ids: [item] }] : [...queries, ...(kits || [])].map((query) => ({ query, full: true }))) mine ??= mineOf(line, (await this.host.run('inventory_search', what)).parts, what.query);
      line.mine = mine;
    };
    try {
      await find(first); // if there is no Explorer, one question is enough to know
      await Promise.all(rest.map(find));
    } catch (error) {
      console.info('The parts you own can\u2019t be looked up:', error.message);
      return;
    }
    if (lines !== this.lines) return;
    for (const line of [first, ...rest]) {
      const { cell, mine } = line;
      const [state, words] = stockOf(line);
      keep(cell, [words, mine?.name, mine?.image], () => {
        const photo = mine?.image && thumb(h('button.thumb', { type: 'button', title: 'Show it large', onclick: () => zoom(photo.firstChild.src, mine.name) }), mine);
        return h('div.guide-part', h('div', h('span.pill', { dataset: { state } }, words), mine && h('small', { title: mine.name }, mine.name)), photo);
      });
    }
  }

  async save() {
    await this.settled();
    const { list } = await this.host.run('list_save', { name: this.plan.title ?? 'Build', kind: 'project_bom', items: partsList(this.lines) });
    this.host.open('parts', list);
  }

  // ---- Steps -------------------------------------------------------------------------------

  solder() {
    const steps = this.plan.parts.flatMap((part) => {
      const { solder, pads = {} } = typeOf(part);
      const ends = this.wires.flatMap((w, i) => [w.from, w.to].filter((end, k) => partOf(end) === part.id && !(this.spots[i][k].cable && (this.spots[i][k].pad || this.spots[i][k].qwiic)))); // a plug needs no solder
      const pins = [...new Set(ends.map((end) => base(pinOf(end))))];
      const behind = pins.filter((pin) => pads[pin]);
      const back = behind.length ? [this.step(`solder ${part.id} back`, `A wire to ${listed(behind)} on the back of ${nameOf(part)}`, 'Put a little solder on the pad and on the wire first. Then join them. A battery is never off, so its two wires must not touch.', part.id)] : [];
      const short = pins.filter((pin) => !pads[pin] && this.spots.flat().some((s) => s.part === part.id && s.pad && base(s.pin) === pin));
      const end = short.length ? [this.step(`solder ${part.id} end`, `A wire to ${listed(short)} of ${nameOf(part)}`, 'This end of it stays without pins, because the breadboard would join them all. Put a little solder on the pad and on the wire first. Then join them.', part.id)] : [];
      if (solder === 'headers' && (part.on || pins.length > behind.length)) return [this.step(`solder ${part.id}`, `Pin header of ${nameOf(part)}`, 'Skip this if yours came with its pins soldered on.', part.id), ...end, ...back];
      if (solder !== 'wires') return back;
      return pins.length ? [this.step(`solder ${part.id}`, `A wire to ${listed(pins)} of ${nameOf(part)}`, 'Put a little solder on the pad and on the wire first. Then join them.', part.id)] : [];
    });
    if (!steps.length) return null;
    return this.section(
      'Solder',
      h('ul.guide-notes', h('li', 'Set the iron to about 350 \u00b0C, open a window, and never touch the metal part of the iron.'), h('li', 'Push loose pin headers into a breadboard. It keeps them straight while you solder.'), h('li', 'Heat pad and pin together for two seconds, then add solder. A good joint is a small shiny cone.')),
      h('ul.guide-steps', steps),
    );
  }

  placing() {
    const wired = new Set(this.order.flatMap(({ meets }) => meets ?? [])); // what there is to know about these stands beside their wires
    const steps = this.order.filter(({ part }) => part).map(({ id, part }) => {
      const { way, legs } = seatOf(part);
      const ends = legs.length > 1 ? [legs[0], legs.at(-1)] : legs;
      const row = this.step(id, capital(inWords(part)), `${way && `${way}. `}${ends.map(({ pin, hole }) => `${pin} in hole ${hole}`).join(', ')}`, part.id, wired.has(part) || TYPES[part.type].kind === 'board' ? part.note : aboutOf(part).join(' '));
      row.append(this.cube(part.id, nameOf(part)));
      return row;
    });
    return steps.length ? this.section('Put these into the breadboard', h('ul.guide-steps', steps)) : null;
  }

  wiring() {
    if (!this.wires.length) return null;
    const phases = Map.groupBy(this.order.filter(({ wire }) => wire), ({ phase }) => phase);
    const supplies = [...new Set(this.wires.filter((w) => w.carries === 'power').map((w) => w.volts))].sort((a, b) => a - b);
    return this.section(
      'Plug in the wires',
      h(
        'ul.guide-notes',
        beforeWires(this.plan).map((line) => h('li', line)),
        this.plan.parts.some(isBattery) && h('li', 'Nobody can switch a battery off, so connect it last.'),
        supplies.length > 1 && h('li', `This build has ${listed(supplies.map((v) => `${v} V`))}. Orange wires carry ${supplies[0]} V, red ones more. Keep them apart.`),
        h('li', 'The colours only help you to find a wire. Any other colour works too.'),
      ),
      h(
        'table.guide-wires',
        h('thead', h('tr', h('th', h('span.sr', 'Done')), h('th', 'Colour'), h('th', 'From'), h('th', 'To'), h('th', 'Carries'), h('th', h('span.sr', 'In 3D')))),
        [...phases].map(([phase, steps]) => [
          phases.size > 1 && h('tbody', h('tr.guide-phase', h('th', { colSpan: 6, scope: 'rowgroup' }, PHASES[phase]))),
          [...Map.groupBy(steps, ({ owner }) => owner)].map(([id, some]) => this.group(this.parts.get(id), some)),
        ]),
      ),
    );
  }

  group(part, steps) {
    const wires = steps.map(({ wire }) => wire);
    const about = aboutAll(steps.flatMap(({ meets }) => meets), part); // a motor can have its only wires under its driver
    const isFromBoard = wires.some(({ from, to }) => [from, to].some((end) => TYPES[this.parts.get(partOf(end)).type].kind === 'board'));
    return h(
      'tbody',
      h('tr.guide-group', { dataset: { id: part?.id } }, h('th', { colSpan: 6, scope: 'rowgroup' }, shown(part ? lookOf(part) : { glyph: 'cable' }, h('span', part ? nameOf(part) : isFromBoard ? 'From the board to the breadboard' : 'On the breadboard'), part && nameOf(part) !== part.id && h('code', part.id), about.map((line) => h('small', line))))),
      wires.map((wire) => this.row(wire)),
    );
  }

  row(wire) {
    const sides = [wire.from, wire.to].map((end, i) => ending(this.parts, end, wire.spots[i]));
    const [from, to] = wire.flip ? sides.toReversed() : sides;
    const cell = (end) =>
      h('td', h('b.mono', end.hole ? `${/^\w\d+$/.test(end.hole) ? 'hole ' : ''}${end.hole}` : end.pin), end.print && !end.hole && h('i', `printed ${end.print}`), end.number && h('i', `pin ${end.number}`), h('small', end.hole && end.hole !== end.pin ? `${end.pin} of ${end.part}` : end.part));
    const where = ({ part, pin, hole }) => (hole ? `${/^\w\d+$/.test(hole) ? 'hole ' : ''}${hole}${hole === pin ? '' : ` (${pin} of ${part})`}` : `${pin} of ${part}`);
    const what = `${wire.carries}${wire.volts && wire.carries !== 'ground' ? `, ${wire.carries === 'analog voltage' ? '0 to ' : ''}${wire.volts} V` : ''}`;
    this.told.push({ id: wire.id, title: `${capital(wire.color)} wire from ${where(from)} to ${where(to)}`, detail: [capital(what), wire.note].filter(Boolean).join('. ') });
    return h(
      'tr.guide-wire',
      { dataset: { id: wire.id }, onclick: () => this.pick(wire.id) },
      h('td', this.tick(wire.id, `${from.pin} to ${to.pin}`)),
      h('td.guide-color', h('i', { style: { background: WIRE_COLORS[wire.color] } }), h('span', wire.color)),
      cell(from),
      cell(to),
      h('td.guide-what', h('span', capital(what)), wire.note && h('small', wire.note)),
      h('td', this.cube(wire.id, `${from.pin} to ${to.pin}`)),
    );
  }

  switchOn() {
    const { plan } = this;
    const c = new Circuit(plan);
    const supplies = plan.parts.filter((p) => p.type === 'supply' || isBattery(p));
    const boards = plan.parts.filter((p) => TYPES[p.type].kind === 'board');
    const steps = [
      ['check wires', 'Compare every wire with this list once more', 'A tug on each one shows whether it sits.'],
      ['check short', 'Look for metal that touches', 'Pins, legs and bare wires must not touch each other, and nothing metal may lie under a board.'],
      ...supplies.map((p) => {
        const [board, source] = [this.boardFor(p), p.name ?? (isBattery(p) ? 'the battery' : 'the power supply')];
        if (board) return [`check ${p.id}`, `Compare the plug of ${source} with its socket on ${nameOf(board)} before you plug it in`, `Plus is ${typeOf(board).plus}, and the red wire has to meet it. ${isBattery(p) ? 'Batteries' : `It has to give ${p.volts} V. Cables`} are sold both ways round, and the wrong one can destroy the board.`];
        return [`check ${p.id}`, isBattery(p) ? `Find plus and minus of ${source} before you connect it` : `Set ${nameOf(p).toLowerCase()} ${p.id} to ${p.volts} V before you connect it`, 'Measure it if you can. Plus and minus must not be swapped.'];
      }),
      ...plan.parts.filter((p) => TYPES[p.type].drops || p.type === 'zener').map((p) => [`check ${p.id}`, `Look at the ring on the diode ${p.id}`, `It is at the end called K. ${p.type === 'zener' ? 'The other way round it holds only 0.7 V' : 'The other way round no current comes through'}.`]),
      ...plan.parts.filter((p) => TYPES[p.type].loses).map((p) => [`check ${p.id}`, `Read what is printed on the regulator ${p.id}`, `It has to be ${p.type === 'lm317' ? 'LM317' : /\d/.test(p.size) ? sizeNamed(p) : (p.name ?? `one for ${p.volts} V`)}. Others look the same, but have their legs in another order.`]),
      ...plan.parts.filter((p) => ['relay', 'bare-relay'].includes(p.type) && c.net(`${p.id}:COM`).length > 1).map((p) => [`check ${p.id}`, `Keep mains voltage away from ${p.id}`, 'This guide is for low voltage only.']),
      ['check on', switchOn(boards[0]), 'If anything gets hot or smells, pull the plug at once and look for a mistake.'],
      ...boards.filter((p) => starter(c, p)).map((p) => [`start ${p.id}`, `To run it from the battery, switch ${nameOf(p)} on with ${starter(c, p)[0]}`, 'It doesn’t start by itself then. A printed case has an opening there, for the tip of a pencil.']),
    ];
    return this.section('Switch it on', h('ul.guide-steps', steps.map(([id, title, detail]) => this.step(id, title, detail))));
  }
}

// What to get for a part of the plan, as a line of the list. plug: what the board has for this battery. title: what a saved list calls it. The Hardware Explorer finds by that name what you buy later, and a bare Fuse could be one
// of 10 A. So it has the words that the guide looks for, such as LED red, and the watts or volts. Those of an 18650 are always the same, but a LiPo can have more cells.
export function lineFor(part, plug) {
  const t = typeOf(part); // its name is that of the type; a module, chip or board of the user's own has only its own
  const name = isBattery(part) ? nameOf(part) : t.name; // what a battery is called says how large it is
  const [size, chip] = [sizeNamed(part), chipOf(part)];
  const watts = part.type === 'resistor' && wattsIn(part.name) > 0.25 && wattsIn(part.name); // more than those from a kit take
  const volts = part.volts && `${part.volts} V`;
  const detail = [...new Set([t.kind !== 'board' && !t.name.includes(chip) && chip, !name.includes(size) && size]), part.color, part.count && `${part.count} pixels`, part.value, watts && `${watts} W`, part.size !== `${part.volts}V` && volts, plug && `${plug} plug`, part.address && `I2C ${part.address}`].filter(Boolean).join(', ');
  const value = part.type === 'zener' ? `${part.volts}V` : ['resistor', 'capacitor', 'capacitor-ceramic', 'fuse'].includes(part.type) && part.value;
  const queries = isBattery(part) ? [part.name ?? (part.size === 'pack' ? 'Battery pack' : `${part.size} battery`)] : value ? [...(printsOf(part) ?? []), `${t.name} ${value}`] : t.own ? [t.name] : (printsOf(part) ?? (part.type === 'led' && part.color ? [`${t.name} ${part.color}`, t.name] : [t.kind === 'board' || !t.chip ? t.name : t.chip.match(/[A-Z]\S+/)[0], part.type.replaceAll('-', ' ')]));
  const kits = value && ['kit', 'assortment', 'assorted', 'set'].map((word) => `${t.name} ${word}`);
  const [first = name] = queries;
  const has = (words, some) => words.toLowerCase().includes(some.toLowerCase());
  const full = has(name, first) ? name : has(first, name) ? first : `${name} ${first}`;
  const isSaid = volts && (full.replaceAll(' ', '').includes(`${part.volts}V`) || (part.size && part.size !== 'LiPo' && usual(part, 'volts') === part.volts));
  return {
    ...lookOf(part),
    color: part.color,
    name,
    title: [full, watts && `${watts} W`, !isSaid && volts].filter(Boolean).join(', '),
    detail,
    count: 1,
    queries,
    kits,
    watts,
    volts: (part.type === 'supply' || isBattery(part)) && part.volts,
    item: part.item,
    called: !t.own && part.name && ![size, name].includes(part.name) && !isBattery(part) && !(watts && isWatts(part.name)) ? [part.name] : [],
    printed: !!part.model && !hasPins(part), // such as a case that an agent drew
  };
}

const LED_COLORS = new RegExp(`(?<![a-z0-9])(${[...TYPES.led.settings.color, 'amber', 'pink', 'purple', 'violet', 'cyan', 'uv', 'ultraviolet', 'ir', 'infrared'].join('|')})(?![a-z0-9])`, 'gi');
const ledColors = (name) => [...new Set(String(name ?? '').toLowerCase().match(LED_COLORS) ?? [])];

// The cases of surface-mount parts, as makers and shops write them, with the sizes of resistors and LEDs at the end. Such a part has no legs, so it goes into no breadboard.
const NO_LEGS = /(?<![a-z0-9])(?<!(?:non|not|no)[ -])(?:sm[dt]|surface[ -]?mount|t?so[dt](?![a-z])|sm[abcf]f?(?![a-z])|do-?21\d|(?:mini|micro)?-?melf|ll-?34|d[2\u00b2]?-?pak|to-?(?:236|243|252|26[13]|277)|sc-?(?:59|70|75|8[89])|(?:mini)?so-?\d|[a-z]*(?:soic|sop|[dq]fn|plcc)(?![a-z]))|(?<!\d)(?:0201|0402|0603|0805|1206|1210|2010|2512|2835|3528|5050)(?!\d)/i;
// How makers go on after the number of a part with legs: how it was sorted, as in BC547B and BC33725, and then how it is packed, as in 2N3904BU, 1N4007RLG and IRLZ44NPBF. With anything else it is
// another part: a 1N4148W and an IRLZ44NS have no legs. We took that from the order codes of 670 diodes and transistors.
const SORTED = '(?:[a-d]|16|25|40)?(?:b[uk]|tap|t[afr]r?|[rz]l\\w*|f*g|gp|pb?f)?';
// The same for regulators in a TO-220, from the data sheets of ST, onsemi, Fairchild and TI: L7805CV, MC7805ABTG, KA7805ETU, UA7805CKCS. An L7805CDT, an MC7805BDTG and a UA7805CKTTR have no legs.
const REGULATED = '(?:a?e?[bc]?(?:v|p|tg?|kc[st](?:e3)?)?|a?etu)';

// The part of yours for a line, out of what a search has found, or null. Its picture says what a thing is: a ring of 16 LEDs is no LED, and a red LED is no green
// one. But a kit can have other kinds of parts in it, too, and no picture says what a module of your own is. What somebody has chosen for the line stays, also if there is none of it left.
// query: what the search was for. It also finds what only begins with that.
export function mineOf({ type, color, drawing, watts, volts, item, count, packs }, found, query) {
  if (item) return found[0] ?? null;
  const needed = TYPES[type]; // a cable has none
  const want = type === 'led' ? (color || drawing?.match(/^\/static\/parts\/led-([a-z]+)\.webp$/)?.[1] || '').toLowerCase() : '';
  const isOther = ({ drawing: pic, pack }) => {
    const is = TYPES[typeOn(pic)];
    return is && is.name !== needed?.name && !needed?.own && !(pack && is.kind !== needed?.kind);
  };
  const wrongColor = ({ name }) => {
    if (!want) return false;
    const named = ledColors(name);
    return named.length > 0 && !named.includes(want);
  };
  const needsLegs = needed && !needed.solder && (needed.dip || ['small', 'light', 'input'].includes(needed.kind)); // else it comes on a board of its own, and that can say SMD
  const caseOf = ({ name, specs }) => [name, ...Object.entries(specs ?? {}).filter(([what]) => /package|case|footprint|mounting|geh\u00e4use/i.test(what)).map(([, words]) => words)].join(' '); // an order has a column for it
  const number = needed?.kind === 'small' && isPrint(query) && new RegExp(`(?<![a-z0-9])${query.match(/\d+|[a-z]+/gi).join('[ _-]?')}${needed.loses ? REGULATED : SORTED}(?![a-z0-9])`, 'i');
  const isAnother = (p) => (needsLegs && NO_LEGS.test(caseOf(p))) || (number && !number.test(p.name)) || (/^\d+$/.test(query) && typeOn(p.drawing) !== type); // 7805 alone could be anything
  const isOtherChip = ({ drawing: pic, pack }) => isFamily(needed) && pic !== drawing && (pic || !pack); // its picture says which of them it is. Without one it is a module with such a chip on it, or a kit
  const isBoard = needed?.kind === 'board' && !needed.own;
  const isNotIt = ({ drawing: pic }) => isBoard && typeOn(pic) !== type; // only the board itself has its picture. A shield, a case or a book for it has its name, too
  const hasVersions = isBoard && needed.looks && !Array.isArray(needed.rows); // with their pins in other places. If the name of yours doesn't say which one it is, nobody knows
  const isOtherVersion = ({ drawing: pic, name }) => hasVersions && pic !== drawing && needed.settings.size.some((size) => isNamed({ type, size }, name));
  const isWeak = ({ name }) => watts && !(wattsIn(name) >= watts); // it would get too hot
  const hasOtherVolts = (mine) => whyNot({ volts, mine });
  const fits = ({ drawing: pic, name }) => (typeOn(pic) === type ? 1 : 0) + (want && ledColors(name).includes(want) ? 2 : 0);
  const usable = found.filter((p) => p.status !== 'broken' && ![isOther, isOtherChip, isNotIt, isOtherVersion, wrongColor, isAnother, isWeak, hasOtherVolts].some((is) => is(p))).sort((a, b) => fits(b) - fits(a));
  return usable.find((p) => p.status === 'in_stock' && p.qty >= (packs || p.pack ? 1 : count)) ?? usable.find((p) => p.qty > 0) ?? null;
}

// Why this part of yours can't be the one for a line, in words that go on after Yours: it would get too hot, or it has other volts. '' if it can, and also if its name doesn't say so, because somebody has chosen it.
// Volts are the same if they are about the same, as with meets() in wiring.py
function whyNot({ watts, volts, mine }) {
  if (watts && wattsIn(mine?.name) < watts) return `only takes ${wattsIn(mine.name)} W`;
  const some = (volts && mine?.gives?.map((one) => [one].flat())) || [];
  return some.length && !some.some(([low, high = low]) => low - 0.15 * volts <= volts && volts <= high + 0.15 * volts) ? `has ${some.map((one) => one.join(' to ')).join(', ')} V` : '';
}

// How much of a line is there already -> [mood, in words]. mine: the part in the Hardware Explorer, or null
function stockOf(line) {
  const { mine, count, packs } = line;
  const why = whyNot(line);
  if (why) return ['warn', `Yours ${why}`];
  if (!mine?.qty || mine.status === 'broken') return ['', 'To buy'];
  if (mine.status === 'ordered') return ['warn', 'Ordered'];
  if (packs || mine.pack) return ['ok', 'You have some'];
  return mine.qty >= count ? ['ok', 'You have it'] : ['warn', `You have ${mine.qty}`];
}

// The same as the lines of a parts list in the Hardware Explorer. One of yours that is too weak or has other volts isn't in it, so that the list says that one is missing
export const partsList = (lines) =>
  lines.filter((line) => !line.printed).map((line) => {
    const { name, title = name, detail = '', count, packs, mine } = line;
    const more = detail.split(', ').filter((one) => !title.includes(one)).join(', ');
    const notes = [packs && count > 1 && `${count} of them`, more].filter(Boolean).join(': '); // one pack is enough
    return { name: title, qty_needed: packs ? 1 : count, ...(notes && { notes }), ...(mine && !whyNot(line) && { part: mine.id }) };
  });

// What you need as a text to paste, in both formats. Without the Explorer nobody knows what is there, so that column is left out.
export function shoppingList(title, lines) {
  const isKnown = lines.some(({ mine }) => mine !== undefined);
  const yours = (line) => (line.printed ? 'To print' : stockOf(line)[1]);
  const rows = [['Qty', 'Part', 'Details', 'Yours'], ...lines.map((line) => [line.count, line.name, line.detail ?? '', yours(line)])].map((row) => row.slice(0, isKnown ? 4 : 3).map((cell) => String(cell).replace(/\s+/g, ' ').trim()));

  const plain = (text) => text.replace(/[\\|`[]/g, '\\$&').replaceAll('<', '&lt;');
  const [head, ...rest] = rows.map((row) => `| ${row.map(plain).join(' | ')} |`);
  const field = (text) => {
    const safe = /^[=+@-]/.test(text) ? `'${text}` : text; // a spreadsheet would run a name such as =HYPERLINK(...)
    return /[",]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return {
    markdown: [`# Shopping list${title ? ` for ${plain(title)}` : ''}`, '', head, `|---:|${'---|'.repeat(rows[0].length - 1)}`, ...rest, ''].join('\n'),
    csv: rows.map((row) => `${row.map(field).join(',')}\r\n`).join(''),
  };
}

// What a part of the plan looks like. For one of the user's own there is only an icon.
const lookOf = (part) => ({ type: part.type, drawing: drawingOf(part), glyph: part.type === 'module' ? 'cube' : 'cpu' });
const tile = (look) => thumb(h('span.thumb'), look, look.glyph);
const shown = (look, ...words) => h('div.guide-part', tile(look), h('div', words));

// What a worker has to know to fit the case of a plan, see enclosure_worker.js
export function caseJob(session, plan, bench) {
  const { base, lid, pieces = {} } = plan.enclosure ?? {};
  return { session, plan, bench, files: { base, lid, more: Object.fromEntries(Object.entries(pieces).map(([name, { file }]) => [name, file])) } };
}

// What a printed case needs, as lines for the list. extras: from extrasOf() in enclosure.js
export function linesForCase(plan, { size, grams, filament, screws, wires, hung, sockets, covers, holed, outside }) {
  const byId = (id) => plan.parts.find((part) => part.id === id);
  const named = (ids) => (ids.length > 4 ? `${ids.length} parts` : [...new Set(ids.map((id) => nameOf(byId(id))))].join(', '));
  const ways = (what, ...words) => words.flatMap((word) => [`${what[0]}x${what[1]} ${word}`, `${what[0]} x ${what[1]} ${word}`]); // shops write M3x14 and M3 x 14
  const kits = (what) => ['kit', 'assortment', 'assorted', 'set'].map((word) => `${what} ${word}`);
  const lines = [{ glyph: 'cube', name: 'Printed case', detail: `${size.map(Math.round).join(' \u00d7 ')} mm, about ${grams} g of ${filament}`, printed: true }];
  if (screws) {
    const { at, thread, heads, long, insert, wide } = screws;
    const isCap = heads === 'cap';
    lines.push({ glyph: 'bolt', name: `${isCap ? 'Cap head' : 'Countersunk'} screw, ${thread} \u00d7 ${long}`, detail: `${long} mm ${isCap ? 'without' : 'with'} its head`, count: at.length, queries: ways([thread, long], ...(isCap ? ['cap', 'socket'] : ['countersunk', 'flat head'])), kits: kits(`${thread} screw`) });
    if (insert) lines.push({ glyph: 'bolt', name: `Heat-set insert, ${thread} \u00d7 ${insert}`, detail: `${wide} mm wide outside`, count: at.length, queries: ways([thread, insert], 'insert'), kits: kits(`${thread} insert`) });
    for (const id of holed) {
      const [w, d, thick] = byId(id).mm;
      lines.push({ glyph: 'table', name: `Board with holes (perfboard), ${w} \u00d7 ${d} mm`, detail: `${thick} mm thick. What is on the ${nameOf(byId(id)).toLowerCase()} is soldered to it in the same places`, queries: ['perfboard', 'prototype board', 'prototyping board'], packs: true });
    }
    if (wires) {
      const why = 'because the plugs of jumper wires have no room in the case';
      lines.push(
        sockets.length
          ? { glyph: 'cable', count: wires, name: 'Solid wire, 0.5 to 0.6 mm', detail: `one end goes into the socket on the back of ${named(sockets)}, the other is soldered, ${why}`, queries: ['solid core wire', 'solid wire'], packs: true }
          : { glyph: 'cable', count: wires, name: 'Thin stranded wire', detail: `at most 1.5 mm thick with its insulation. It is soldered, ${why}`, queries: ['stranded wire', 'hookup wire', 'hook-up wire', 'silicone wire'], packs: true },
        { glyph: 'cable', name: 'Heat-shrink tubing', detail: 'around each joint that could touch another one', queries: ['heat shrink'], packs: true },
      );
    }
    if (hung.length) lines.push({ glyph: 'drop', name: 'Hot glue', detail: `a drop for each part that hangs in the lid: ${named(hung)}`, queries: ['hot glue', 'glue gun'], packs: true });
    if (covers.length) lines.push({ glyph: 'cable', name: 'Insulating tape', detail: 'over wire ends right above the battery', queries: ['insulating tape', 'electrical tape', 'kapton tape'], packs: true });
    if (outside.length) lines.push({ glyph: 'cable', name: 'Cable tie', detail: `inside, around the cable of ${named(outside)}, so that nobody can pull it out`, count: outside.length, queries: ['cable tie', 'zip tie'], packs: true });
  }
  return lines.map((line) => ({ count: 1, ...line, encases: true }));
}

// Kinds of jumper wires by their two ends
const WIRES = {
  'pin,pin': 'with pins (male to male)', 'pin,socket': 'with a pin and a socket (male to female)', 'socket,socket': 'with sockets (female to female)', 'bare,pin': 'with a pin and a bare end', 'bare,socket': 'with a socket and a bare end', 'bare,bare': 'with bare ends',
  'clip,pin': 'with a clip and a pin (male)', 'clip,socket': 'with a clip and a socket (female)', 'bare,clip': 'with a clip and a bare end', 'clip,clip': 'with two clips',
};

// What the end of a wire has to be to fit there
function plugOf(part, { bare, screw, ring, pad }) {
  const t = TYPES[part.type];
  return ring ? 'clip' : t.kind === 'breadboard' || (t.sockets && !bare) ? 'pin' : t.solder === 'wires' || screw || pad ? 'bare' : 'socket';
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);
const listed = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]);
