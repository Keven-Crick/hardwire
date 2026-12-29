// What all units of an ESP32 chip have in common. Everything about their registers comes by name from the register file of the chip, so a unit
// works in every chip that has it: with other addresses, with other offsets, and with its fields in other places.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

export class Unit {
  // name: that of its block in the register file
  constructor(chip, name) {
    const block = chip.registers.blocks[name];
    if (!block) throw new Error(`The register file of the ${chip.registers.chip} has no unit ${name}.`);
    Object.assign(this, { chip, cpu: chip.cpu, name, block, base: chip.cpu.index(block.base) });
    chip.unit[name] = this;
  }

  has(name) {
    return this.block.has(name);
  }

  // The number of a register in cpu.regs. n: which one of a row, such as CH#_CONF0.
  at(register, n = 0) {
    return this.base + this.block.at(register, n);
  }

  field(name, n = 0) {
    const { at, low, mask } = this.block.field(name, n);
    return new Field(this.cpu.regs, this.base + at, low, mask);
  }

  // The same for one that some chips don't have. There it always reads 0.
  maybe(name, n = 0) {
    return this.has(name) ? this.field(name, n) : NOTHING;
  }

  // A field of another unit.
  fieldOf(unit, name) {
    const block = this.chip.registers.blocks[unit];
    const { at, low, mask } = block.field(name);
    return new Field(this.cpu.regs, this.cpu.index(block.base) + at, low, mask);
  }

  // Several fields of one register under other names: { name: 'FIELD' }.
  fields(register, names, n = 0) {
    return Object.fromEntries(Object.entries(names).map(([name, field]) => [name, this.field(`${register}.${field}`, n)]));
  }

  // Calls read(n) or write(value, n) instead of using the register as memory, for each one of its row.
  on(register, { read, write }) {
    for (let n = 0; n < this.block.count(register); n++) this.cpu.hook(this.at(register, n), { read: read && (() => read(n)), write: write && ((value) => write(value, n)) });
  }

  // An order that is carried out at once: as long as the program sets the field `order`, `done` is set too. Both are in one register.
  atOnce(order, done) {
    const { regs } = this.cpu;
    const [start, end] = [this.field(order), this.field(done)];
    this.cpu.hook(start.at, { write: (value) => (regs[start.at] = start.of(value) ? value | end.bits : value & ~end.bits) });
  }

  // Power on, and when a program resets just this unit.
  reset() {
    for (const [at, value] of this.block.resets) this.cpu.regs[this.base + at] = value;
    this.flags?.reset();
  }
}

// Some bits of a register.
class Field {
  constructor(regs, at, low, mask) {
    Object.assign(this, { regs, at, low, mask });
  }

  get value() {
    return this.of(this.regs[this.at]);
  }

  set value(value) {
    this.regs[this.at] = (this.regs[this.at] & ~(this.mask << this.low)) | ((value & this.mask) << this.low);
  }

  // What it would be with this in the register.
  of(value) {
    return ((value >>> this.low) & this.mask) >>> 0;
  }

  // Its bits, all set.
  get bits() {
    return (this.mask << this.low) >>> 0;
  }
}

const NOTHING = { get value() { return 0; }, set value(_) {}, bits: 0, of: () => 0 };

// Most units have four registers for their interrupts: what has happened, which of it may interrupt, both together, and forget it.
export class Flags {
  seen = 0;

  // source: the name of the interrupt, or one for each bit. always(): the bits that are not events but simply true at the moment.
  // changed() is called when the program has allowed other interrupts. isOpen: the program may also write to the first register, to cause one.
  constructor(unit, { isOpen = false, raw = 'INT_RAW', st = 'INT_ST', ena = 'INT_ENA', clr = 'INT_CLR', n = 0, source = unit.name, always = () => 0, changed = () => {} } = {}) {
    const { chip, cpu } = unit;
    Object.assign(this, { chip, regs: cpu.regs, always, raw: unit.at(raw, n), st: unit.at(st, n), ena: unit.at(ena, n) });
    this.sources = Array.isArray(source) ? source.map((name) => chip.source(name)) : chip.source(source);
    cpu.hook(this.ena, { write: (value) => ((this.regs[this.ena] = value), this.update(), changed()) });
    if (isOpen) cpu.hook(this.raw, { write: (value) => ((this.seen = value), this.update()) });
    cpu.hook(unit.at(clr, n), { write: (value) => ((this.seen &= ~value), this.update(), changed()) });
  }

  // Which of them the program wants to hear of.
  get wanted() {
    return this.regs[this.ena];
  }

  raise(which) {
    this.seen |= which;
    this.update();
  }

  update() {
    const { regs, sources, chip } = this;
    regs[this.raw] = this.seen | this.always();
    const now = (regs[this.st] = regs[this.raw] & regs[this.ena]);
    if (typeof sources === 'number') chip.interrupt(sources, now !== 0);
    else for (let n = 0; n < sources.length; n++) chip.interrupt(sources[n], ((now >>> n) & 1) !== 0);
  }

  reset() {
    this.seen = 0;
    this.regs[this.ena] = 0;
    this.update();
  }
}
