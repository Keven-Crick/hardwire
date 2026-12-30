// Turns the code that keeps a processor core busy into functions in WebAssembly. They run several times as fast as the interpreter in the core.
//
// The core has taken its program apart into blocks of Ops, and says which block it comes upon again and again. From there this file collects the
// blocks that the program goes on to, and makes one function of them, with the registers as local variables. What a function can't do it leaves to
// the interpreter: it puts everything back in its place and returns the address of the Op.
//
// What each Op does is in a table for that core, such as hot-xtensa.js.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

const MOST_BLOCKS = 48; // in one function
const MOST_OPS = 900;
const MOST_MS = 6; // at a time, because the program waits meanwhile
const DEEP = 3; // functions called from a busy one are taken along, this many levels down
const MOST = 1500; // functions at a time. Each is a module of its own and costs about 0.1 MB. A user interface with LVGL came to 850 in 20 minutes

// How a function ends: what the interpreter does with the address that it returns. The same as in the .c file of the core.
export const [GO_ON_AT, TAKE_LINK, GO_TO_PC, HAS_FAILED] = [0, 1, 2, 3];

const CODES = {
  'unreachable': 0x00, 'else': 0x05, 'return': 0x0f, 'select': 0x1b,
  'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47, 'i32.lt_s': 0x48, 'i32.lt_u': 0x49, 'i32.gt_s': 0x4a, 'i32.gt_u': 0x4b, 'i32.le_s': 0x4c, 'i32.ge_s': 0x4e, 'i32.ge_u': 0x4f,
  'f32.eq': 0x5b, 'f32.ne': 0x5c, 'f32.lt': 0x5d, 'f32.gt': 0x5e, 'f32.le': 0x5f, 'f32.ge': 0x60, 'f64.lt': 0x63, 'f64.gt': 0x64,
  'i32.clz': 0x67, 'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.div_s': 0x6d, 'i32.div_u': 0x6e, 'i32.rem_s': 0x6f, 'i32.rem_u': 0x70, 'i32.and': 0x71, 'i32.or': 0x72, 'i32.xor': 0x73, 'i32.shl': 0x74, 'i32.shr_s': 0x75, 'i32.shr_u': 0x76,
  'i64.add': 0x7c, 'i64.sub': 0x7d, 'i64.mul': 0x7e, 'i64.and': 0x83, 'i64.or': 0x84, 'i64.shl': 0x86, 'i64.shr_s': 0x87, 'i64.shr_u': 0x88,
  'f32.abs': 0x8b, 'f32.neg': 0x8c, 'f32.sqrt': 0x91, 'f32.add': 0x92, 'f32.sub': 0x93, 'f32.mul': 0x94, 'f32.div': 0x95, 'f64.ceil': 0x9b, 'f64.floor': 0x9c, 'f64.trunc': 0x9d, 'f64.nearest': 0x9e, 'f64.add': 0xa0, 'f64.mul': 0xa2,
  'i32.wrap_i64': 0xa7, 'i64.extend_i32_s': 0xac, 'i64.extend_i32_u': 0xad, 'f32.demote_f64': 0xb6, 'f64.convert_i32_s': 0xb7, 'f64.convert_i32_u': 0xb8, 'f64.promote_f32': 0xbb,
  'i32.reinterpret_f32': 0xbc, 'i64.reinterpret_f64': 0xbd, 'f32.reinterpret_i32': 0xbe, 'i32.extend8_s': 0xc0, 'i32.extend16_s': 0xc1,
};
const MEMORY = { 'i32.load': 0x28, 'i64.load': 0x29, 'f32.load': 0x2a, 'i32.load8_u': 0x2d, 'i32.load16_s': 0x2e, 'i32.load16_u': 0x2f, 'i32.store': 0x36, 'i64.store': 0x37, 'f32.store': 0x38, 'i32.store8': 0x3a, 'i32.store16': 0x3b };
const TYPES = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };
const EMPTY = 0x40;

const unsigned = (value) => {
  const out = [];
  for (value >>>= 0; value > 127; value >>>= 7) out.push((value & 127) | 128);
  return [...out, value];
};
const signed = (value) => {
  const out = [];
  for (; value < -64 || value > 63; value = Math.floor(value / 128)) out.push((((value % 128) + 128) % 128) | 128);
  return [...out, value & 127];
};
const list = (items) => [...unsigned(items.length), ...items.flat()];
const text = (name) => list([...new TextEncoder().encode(name)].map((byte) => [byte]));

// Functions of the core that ours can call. Name: [parameters, result].
const HELPERS = {
  load_for: [['i32', 'i32', 'i32'], 'i32'], // core, address, bytes
  store_for: [['i32', 'i32', 'i32', 'i32', 'i32']], // core, address, value, bytes, Op
  enter_for: [['i32', 'i32', 'i32'], 'i32'], // core, registers, Op -> the registers of the function that begins
  return_for: [['i32', 'i32', 'i32'], 'i32'], // core, registers, Op -> what comes next
  call_for: [['i32', 'i32', 'i32', 'i32', 'i32'], 'i32'], // core, what comes next, address behind the call, the window there, depth -> what comes next
  multiply_add_for: [['f32', 'f32', 'f32'], 'f32'],
  changes: [['i32', 'i32']], // place in the memory of the core, bytes
};
const OURS = [['i32', 'i32', 'i32', 'i32'], 'i32']; // core, registers, cycles left, depth -> what comes next
const DEEPEST = 150; // calls inside of calls, because the stack of the host has an end

// The variables that every function has. The first four are its parameters.
const LOCALS = { core: 'i32', registers: 'i32', left: 'i32', depth: 'i32', next: 'i32', mark: 'i32', t: 'i32', u: 'i32', v: 'i32', wide: 'i64', x: 'f64' };
const NUMBERS = Object.fromEntries(Object.keys(LOCALS).map((name, i) => [name, i]));

// Writes the body of one function.
class Writer {
  code = [];
  depth = 0; // of nested blocks
  slots = new Map(); // name -> { local, type, base, offset, isWritten }: registers that are local variables here

  // places: where things are in the memory of the core. slotOf(name) -> { type, base: 'core' or 'registers', offset }
  constructor(places, slotOf) {
    this.places = places;
    this.slotOf = slotOf;
  }

  // ---- Instructions ------------------------------------------------------------------------

  do(...names) {
    for (const name of names) this.code.push(CODES[name]);
    return this;
  }

  i(value) {
    this.code.push(0x41, ...signed(value | 0));
    return this;
  }

  wide(value) {
    this.code.push(0x42, ...signed(value)); // up to 53 bits
    return this;
  }

  double(value) {
    this.code.push(0x44, ...new Uint8Array(Float64Array.of(value).buffer));
    return this;
  }

  // A register, or one of LOCALS.
  get(name) {
    this.code.push(0x20, ...unsigned(this.local(name)));
    return this;
  }

  set(name) {
    this.code.push(0x21, ...unsigned(this.local(name, true)));
    return this;
  }

  tee(name) {
    this.code.push(0x22, ...unsigned(this.local(name, true)));
    return this;
  }

  local(name, isWritten = false) {
    if (name in NUMBERS) return NUMBERS[name];
    let slot = this.slots.get(name);
    if (!slot) this.slots.set(name, (slot = { ...this.slotOf(name), local: Object.keys(LOCALS).length + this.slots.size, isWritten: false }));
    slot.isWritten ||= isWritten;
    return slot.local;
  }

  memory(name, offset = 0) {
    this.code.push(MEMORY[name], 0, ...unsigned(offset));
    return this;
  }

  // A word at a fixed place.
  word(address) {
    return this.i(0).memory('i32.load', address);
  }

  call(helper) {
    this.code.push(0x10, Object.keys(HELPERS).indexOf(helper));
    return this;
  }

  // ---- Structure ---------------------------------------------------------------------------

  // Returns the label for jump(), or for an `if` the writer.
  open(kind, type) {
    this.code.push({ block: 0x02, loop: 0x03, if: 0x04 }[kind], type ? TYPES[type] : EMPTY);
    this.depth++;
    return kind === 'if' ? this : this.depth;
  }

  end() {
    this.code.push(0x0b);
    this.depth--;
    return this;
  }

  // To a block or loop, by what open() returned. The whole body is block 1.
  jump(to) {
    this.code.push(0x0c, ...unsigned(this.depth - to));
    return this;
  }

  jumpIf(to) {
    this.code.push(0x0d, ...unsigned(this.depth - to));
    return this;
  }

  // ---- What every core needs ---------------------------------------------------------------

  // Leaves the function.
  leave(address, how) {
    return this.i(address | how).set('next').jump(1);
  }

  // Calls something that needs the time, or changes how long this stretch is, or fails.
  // before: cycles from the start of the block up to this Op.
  slowly(op, before, what) {
    const { clock } = this.places;
    this.i(0).get('left').i(before).do('i32.sub').memory('i32.store', clock);
    this.i(op.address | HAS_FAILED).set('next');
    what();
    this.word(clock).i(before).do('i32.add').set('left');
    this.word(clock + 20).jumpIf(1); // clock.fault
  }

  // Runs what the program calls, if there is a function for that too. link: where the address of its first Op is. Without one, the program goes to an
  // address that it has worked out, and the core looks that up. back: the address behind the call. window: which place in the core says where the
  // window is. needs(name): does the other one need this register? gives(name): can it be different afterwards?
  through(link, back, { window, needs, gives }) {
    const { clock, pc, NATIVE } = this.places;
    this.code.push({ isBack: false, only: needs });
    this.i(0).get('left').memory('i32.store', clock).get('core').memory('i32.load', window).set('v');
    this.i(link ? link | TAKE_LINK : GO_TO_PC).set('next');
    const done = this.open('block');
    const isBack = () => this.get('next').i(GO_TO_PC).do('i32.eq').get('core').memory('i32.load', pc).i(back).do('i32.eq', 'i32.and').get('core').memory('i32.load', window).get('v').do('i32.eq', 'i32.and');
    this.get('depth').i(DEEPEST).do('i32.lt_u').open('if');
    if (link) {
      this.word(link).tee('t').open('if');
      this.get('t').memory('i32.load8_u').i(NATIVE).do('i32.eq').get('left').i(0).do('i32.gt_s', 'i32.and').open('if');
      this.get('core').get('registers').get('left').get('depth').i(1).do('i32.add').get('t').memory('i32.load', 4);
      this.code.push(0x11, ...unsigned(Object.keys(HELPERS).length), 0); // call_indirect, a function like ours
      this.set('next').end().end();
      isBack().jumpIf(done);
    }
    this.get('core').get('next').i(back).get('v').get('depth').i(1).do('i32.add').call('call_for').set('next');
    isBack().jumpIf(done).end();
    this.get('next').do('return').end(); // the interpreter goes on somewhere else. Our registers are where they belong
    this.word(clock).set('left').code.push({ isBack: true, only: gives });
    return this;
  }

  // Puts registers that may have changed back in their places, or takes them from there.
  exchange({ isBack, only = () => true }) {
    const [before, slots] = [this.code, [...this.slots]];
    this.code = [];
    for (const [name, { type, base, offset, local, isWritten }] of slots) {
      if (!only(name) || (!isBack && !isWritten)) continue;
      this.get(base);
      if (isBack) this.memory(`${type}.load`, offset).code.push(0x21, ...unsigned(local));
      else this.code.push(0x20, ...unsigned(local)) && this.memory(`${type}.store`, offset);
    }
    const made = this.code;
    this.code = before;
    return made;
  }

  // With the address on the stack: puts what is there on the stack. kind: load, load8_u, load16_u or load16_s.
  load(op, before, kind = 'load', type = 'i32') {
    const size = kind === 'load' ? 4 : kind === 'load8_u' ? 1 : 2;
    this.tee('t').i(12).do('i32.shr_u').i(2).do('i32.shl').memory('i32.load', this.places.reads).tee('u');
    this.open('if', type);
    this.get('t').get('u').do('i32.add').memory(`${type}.${kind}`);
    this.do('else');
    this.slowly(op, before, () => {
      this.get('core').get('t').i(size).call('load_for');
      if (kind === 'load16_s') this.do('i32.extend16_s');
      if (type === 'f32') this.do('f32.reinterpret_i32');
    });
    return this.end();
  }

  // With the address on the stack. value() puts the value there.
  store(op, before, value, kind = 'store', type = 'i32') {
    const { writes, code, clock } = this.places;
    const size = kind === 'store' ? 4 : kind === 'store8' ? 1 : 2;
    this.tee('t').i(12).do('i32.shr_u').i(2).do('i32.shl').memory('i32.load', writes).tee('u');
    this.open('if');
    this.get('u').get('t').do('i32.add').tee('u').i(6).do('i32.shr_u').memory('i32.load8_u', code);
    this.open('if'); // there are instructions near this place
    this.i(0).get('left').memory('i32.store', clock).get('u').i(size).call('changes').word(clock).set('left');
    this.end();
    this.get('u');
    value();
    this.memory(`${type}.${kind}`);
    this.do('else');
    this.slowly(op, before, () => {
      this.get('core').get('t');
      value();
      if (type === 'f32') this.do('i32.reinterpret_f32');
      this.i(size).i(op.address).call('store_for');
    });
    return this.end();
  }

  // The whole function. begin and finish: code before the registers are loaded and after they are put back.
  function(begin, finish, gets, gives) {
    const body = this.code.flatMap((code) => (typeof code === 'number' ? code : this.exchange(code)));
    this.code = [];
    begin(this);
    this.code.push(...this.exchange({ isBack: true, only: gets }), 0x02, EMPTY, ...body, 0x0b);
    const all = this.exchange({ isBack: false });
    if (!gives) this.code.push(...all);
    else {
      this.get('mark').open('if').code.push(...this.exchange({ isBack: false, only: gives }), CODES.else, ...all);
      this.end();
    }
    finish(this);
    this.i(0).get('left').memory('i32.store', this.places.clock);
    this.get('next');
    const locals = [...Object.values(LOCALS).slice(OURS[0].length), ...[...this.slots.values()].map(({ type }) => type)].map((type) => [1, TYPES[type]]);
    const content = [...list(locals), ...this.code, 0x0b];
    return [...unsigned(content.length), ...content];
  }
}

// One module with these functions, as bytes.
function moduleOf(functions) {
  const kinds = [...Object.values(HELPERS), OURS];
  const section = (id, content) => [id, ...unsigned(content.length), ...content];
  const types = kinds.map(([from, to]) => [0x60, ...list(from.map((type) => [TYPES[type]])), ...list(to ? [[TYPES[to]]] : [])]);
  const imports = [[...text('core'), ...text('memory'), 2, 0, 1], [...text('core'), ...text('table'), 1, 0x70, 0, 1], ...Object.keys(HELPERS).map((name, i) => [...text('core'), ...text(name), 0, i])];
  const first = kinds.length - 1;
  return Uint8Array.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, list(types)),
    ...section(2, list(imports)),
    ...section(3, list(functions.map(() => [first]))),
    ...section(7, list(functions.map((_, i) => [...text(`f${i}`), 0, ...unsigned(first + i)]))),
    ...section(10, list(functions)),
  ]);
}

// The functions for one core.
export class Hot {
  made = new Map(); // address of a block's code in the program -> 1, for those that have a function or can't have one
  firsts = new Map(); // address of a block's first Op -> where that Op is now
  generation = 0;
  used = 0; // places in the table
  called = []; // { pc, depth }: what busy functions call
  count = 0; // all that were ever made
  most = MOST;

  // cpu: a Cpu. language: what the Ops of this core do, see hot-xtensa.js
  constructor(cpu, language) {
    const { core, memory } = cpu;
    Object.assign(this, { cpu, core, language, words: cpu.words });
    const names = (which) => {
      const from = core.names(which);
      return new TextDecoder().decode(memory.subarray(from, memory.indexOf(0, from))).trim().split(' ');
    };
    [this.steps, this.lasts, this.rare] = [names(0), names(1), names(2)];
    this.places = Object.fromEntries(language.places.map((name, i) => [name, core.place_in(i)]));
    language.start?.(this.places);
    this.table = core.__indirect_function_table; // where the core finds them
    this.base = this.table.length;
    this.imports = { core: { memory: core.memory, table: null, ...Object.fromEntries(Object.keys(HELPERS).map((name) => [name, core[name]])) } };
  }

  // Makes functions for what is busy. Called while the core stands still.
  work() {
    for (let until = 0; ; ) {
      const busy = this.core.next_busy() >>> 0;
      if (!busy && !this.called.length) return;
      this.refresh();
      const { pc, depth } = busy ? { pc: busy, depth: 0 } : (this.called.pop() ?? {});
      if (!pc || !this.generation || this.made.has(pc)) continue;
      until ||= performance.now() + MOST_MS;
      const first = this.core.block_at(pc) >>> 0;
      if (!first) continue;
      if (this.used >= this.most) { // the program has moved on to other code, so begin again with what is busy now
        this.cpu.changes(pc, 1); // the core forgets all blocks when code has changed
        return this.refresh();
      }
      this.made.set(pc, 1);
      this.make(pc, first, depth);
      if (performance.now() > until) return;
    }
  }

  // The core has forgotten all blocks, and ours with them.
  refresh() {
    const generation = this.core.generation();
    if (generation === this.generation) return;
    this.generation = generation;
    this.made.clear();
    this.firsts.clear();
    this.called.length = 0;
    for (let i = 0; i < this.used; i++) this.table.set(this.base + i, null);
    this.used = 0;
    // They call each other through a table of their own, at the same places. V8 12.4 (Node 22, Chrome 124) keeps every module that has ever imported a table for as
    // long as that table is there, and that of the core always is.
    this.imports.core.table = new WebAssembly.Table({ element: 'anyfunc', initial: this.base });
  }

  make(pc, first, depth) {
    const blocks = this.collect(pc, first);
    if (!blocks) return;
    const moved = this.core.displace(first) >>> 0;
    if (!moved) return;
    this.firsts.set(first, moved);
    blocks[0].ops[0].address = moved;
    const { language, places } = this;
    const writer = new Writer(places, language.slotOf);
    new Shape(blocks, writer, language).write();
    const module = new WebAssembly.Module(moduleOf([language.function(writer, blocks[0].ops[0])]));
    const { f0 } = new WebAssembly.Instance(module, this.imports).exports;
    const index = this.base + this.used++;
    for (const table of [this.table, this.imports.core.table]) {
      if (index >= table.length) table.grow(64);
      table.set(index, f0);
    }
    this.core.replace(first, index, moved);
    this.count++;
    if (depth < DEEP) for (const { callee } of blocks) if (callee) this.called.push({ pc: callee.pc, depth: depth + 1 });
  }

  // ---- Which blocks ------------------------------------------------------------------------

  op(address) {
    const at = (this.firsts.get(address) ?? address) >>> 2;
    const [head, imm] = [this.words[at], this.words[at + 1] | 0];
    const number = head & 255;
    const isLast = number >= this.steps.length;
    const name = isLast ? this.lasts[number - this.steps.length] : this.steps[number];
    return { address: at * 4, name, isLast, rd: (head >> 8) & 255, a: (head >> 16) & 255, b: head >>> 24, imm, rare: name === 'MORE' ? this.rare[imm & 255] : null };
  }

  // A block as far as the table knows its Ops. links: the ways on, as { address, pc }. After a call that is the place behind it, and `callee` is the
  // way there, if the program always calls the same.
  read(pc, first) {
    const { steps, ends } = this.language;
    const ops = [];
    for (let address = first; ; address += 8) {
      const op = this.op(address);
      ops.push(op);
      if (!op.isLast && op.name in steps && steps[op.name].knows?.(op, ops.length) !== false) continue;
      op.isEnd = op.isLast && op.name in ends;
      const links = Array.from({ length: op.isEnd ? ends[op.name].links : 0 }, (_, i) => {
        const at = address + 8 + i * 8; // where the interpreter keeps it
        return { address: at, pc: this.words[(at >>> 2) + 1] };
      });
      if (!op.isEnd || !ends[op.name].isCall) return { pc, first, ops, links };
      op.back = ends[op.name].back(op, pc);
      return { pc, first, ops, links: [{ address: 0, pc: op.back }], callee: links[0] };
    }
  }

  collect(pc, first) {
    const start = this.read(pc, first);
    if (start.ops.length < 3 && !start.ops[0].isEnd) return null; // the interpreter would have to go on at once
    const blocks = [start];
    const known = new Map([[pc, start.ops[0].name === this.language.onlyFirst ? null : start]]);
    let count = start.ops.length;
    for (let i = 0; i < blocks.length; i++) {
      for (const link of blocks[i].links) {
        let to = known.get(link.pc);
        if (to === undefined && blocks.length < MOST_BLOCKS && count < MOST_OPS) {
          const at = this.core.block_at(link.pc) >>> 0;
          to = at ? this.read(link.pc, at) : null;
          if (to && to.ops.length < 2 && !to.ops[0].isEnd) to = null;
          if (to) {
            blocks.push(to);
            count += to.ops.length;
            known.set(link.pc, to);
          }
        }
        link.to = to ?? null;
      }
    }
    return blocks;
  }
}

// Turns the graph of blocks into nested blocks and loops, the only kinds of jumps that WebAssembly has. The way to do that is from Norman Ramsey,
// "Beyond Relooper" (2022): what a block dominates goes inside, and what several ways lead to goes behind a block that they can leave.
class Shape {
  constructor(blocks, writer, language) {
    Object.assign(this, { writer, language, scope: new Map() }); // block -> the label that leads to it
    // Numbers, so that every way forward leads to a higher one.
    const order = [];
    const visit = (block) => {
      block.order = -1;
      for (const { to } of block.links) if (to && to.order === undefined) visit(to);
      order.push(block);
    };
    visit(blocks[0]);
    order.reverse().forEach((block, i) => Object.assign(block, { order: i, from: [], children: [], forward: 0, isLoop: false }));
    for (const block of order) for (const { to } of block.links) if (to) to.from.push(block);
    // Which block all ways to a block go through.
    const meet = (a, b) => {
      while (a !== b) if (a.order > b.order) a = a.above; else b = b.above;
      return a;
    };
    order[0].above = order[0];
    for (let changed = true; changed; ) {
      changed = false;
      for (const block of order.slice(1)) {
        const above = block.from.filter((from) => from.above).reduce((a, b) => (a ? meet(a, b) : b), null);
        if (above !== block.above) [block.above, changed] = [above, true];
      }
    }
    for (const block of order.slice(1)) block.above.children.push(block);
    const dominates = (a, b) => {
      while (b.order > a.order) b = b.above;
      return a === b;
    };
    for (const block of order) {
      for (const link of block.links) {
        if (!link.to) continue;
        if (link.to.order > block.order) link.to.forward++;
        else if (dominates(link.to, block)) link.to.isLoop = true;
        else link.to = null; // a way into the middle of a loop: through the interpreter
      }
    }
    this.first = order[0];
  }

  write() {
    this.writer.depth = 1; // everything is inside of one block, and to leave it is the way out
    this.tree(this.first);
    this.writer.do('unreachable');
  }

  tree(block) {
    const { writer, scope } = this;
    const later = block.children.filter((child) => child.forward > 1).sort((a, b) => b.order - a.order);
    if (block.isLoop) scope.set(block, writer.open('loop'));
    this.within(block, later);
    if (block.isLoop) writer.do('unreachable').end();
  }

  within(block, [last, ...rest]) {
    const { writer, scope } = this;
    if (!last) return this.content(block);
    scope.set(last, writer.open('block'));
    this.within(block, rest);
    writer.do('unreachable').end();
    this.tree(last);
  }

  content(block) {
    const { writer, language } = this;
    const last = block.ops.at(-1);
    for (const op of block.ops) {
      if (op !== last) language.steps[op.name](writer, op);
      else if (op.isEnd) language.ends[op.name].write(writer, op, block.links.map((link) => () => this.follow(block, link)), block.callee);
      else writer.leave(op.address, GO_ON_AT);
    }
  }

  follow(block, { address, pc, to }) {
    const { writer, scope } = this;
    const leave = () => (address ? writer.leave(address, TAKE_LINK) : writer.get('core').i(pc).memory('i32.store', writer.places.pc).leave(0, GO_TO_PC));
    if (!to) return leave();
    if (to.order <= block.order) {
      writer.get('left').i(0).do('i32.le_s').open('if');
      leave().end();
      return writer.jump(scope.get(to));
    }
    if (to.forward > 1) return writer.jump(scope.get(to));
    return this.tree(to);
  }
}
