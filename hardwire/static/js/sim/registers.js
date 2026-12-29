// Reads a register file, hardwire/registers/<chip>.json, for the units of a chip: where a register is, which bits a field has, what a register
// holds after a reset, and the numbers of the interrupts. How these files are made is in skills/bare-metal/svd2regs.py.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

export class Registers {
  interrupts = {}; // name -> number
  blocks = {};

  constructor({ chip, blocks }) {
    this.chip = chip;
    for (const [name, { base, about, like, registers = blocks[like].registers }] of Object.entries(blocks)) {
      const [, interrupts = ''] = about.split('Interrupt: ');
      for (const [, source, number] of interrupts.matchAll(/(\w+) (\d+)/g)) this.interrupts[source] = +number;
      this.add(name, base, registers);
    }
  }

  // Also for units that the file doesn't have. registers: { NAME: offset } or as in the file.
  add(name, base, registers) {
    this.blocks[name] = new Block(`${this.chip} ${name}`, Number(base), registers);
  }
}

// The registers of one unit. Their numbers count words from its start.
class Block {
  resets = []; // [number, value], only those that aren't 0
  #rows = {}; // name -> { at, count, step, first }. Most rows are only one register long
  #fields = {}; // 'FIELD' and 'REGISTER.FIELD' -> [register, lowest bit, how many]

  constructor(name, base, registers) {
    this.name = name;
    this.base = base;
    for (const [full, about] of Object.entries(registers)) {
      const register = full.replace(/^SPI_MEM_/, ''); // some chips have that in front of every name of the unit
      const { offset, row = [0, 1, 0], about: text = '', fields = {} } = typeof about === 'object' ? about : { offset: about };
      const [at, count, step] = [offset / 4, row[1], row[2] / 4];
      this.#rows[register] = { at, count, step, first: row[0] };
      const reset = Number(text.match(/After reset (0x[0-9a-f]+)/i)?.[1] ?? 0);
      if (reset) for (let n = 0; n < count; n++) this.resets.push([at + n * step, reset]);
      for (const [field, [bits, meaning]] of Object.entries(fields)) this.#addField(register, field, bits, meaning);
    }
  }

  // bits: '7:4' or '3'. With an n in the name it is several fields: CSn_DIS with the bits 'n' and '(n = 0 to 5)' in its meaning.
  #addField(register, field, bits, meaning) {
    const range = bits.includes('n') && meaning.match(/\(n = (\d+) to (\d+)\)/);
    if (range) {
      for (let n = +range[1]; n <= +range[2]; n++) {
        const at = bits.replaceAll(/(?:(\d+)\*)?n([+-]\d+)?/g, (_, times = 1, more = 0) => times * n + +more);
        this.#addField(register, field.replace(/n(?=[A-Z_]|$)/, n), at, '');
      }
      return;
    }
    const [high, low = high] = bits.split(':').map(Number);
    const place = [register, low, high - low + 1];
    this.#fields[`${register}.${field}`] = place;
    this.#fields[field] ??= place;
  }

  has(name) {
    return name in this.#rows || name in this.#fields;
  }

  // The number of a register. n: which one of its row.
  at(name, n = 0) {
    const { at, step } = this.#row(name);
    return at + n * step;
  }

  count(name) {
    return this.#row(name).count;
  }

  // Where a field is. The name alone is enough if only one register has a field of that name.
  field(name, n = 0) {
    if (!(name in this.#fields)) throw new Error(`The register file has no field ${name} in ${this.name}.`);
    const [register, low, bits] = this.#fields[name];
    return { at: this.at(register, n), low, mask: 2 ** bits - 1 };
  }

  // One file lists registers that another one has as a row, so CH1_CONF is also the one with the number 1 in the row CH#_CONF.
  #row(name) {
    if (name in this.#rows) return this.#rows[name];
    for (const { 0: digits, index } of name.matchAll(/\d+/g)) {
      const row = this.#rows[`${name.slice(0, index)}#${name.slice(index + digits.length)}`];
      const n = digits - row?.first;
      if (n >= 0 && n < row.count) return { at: row.at + n * row.step, count: 1, step: 0, first: 0 };
    }
    throw new Error(`The register file has no register ${name} in ${this.name}.`);
  }
}
