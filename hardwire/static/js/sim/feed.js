// SPI that the program feeds by hand. Without DMA it writes word after word to the unit, and asks before each one whether there is room, or afterwards
// whether it is done. As long as no part has anything to say on that bus, arm.wasm answers by itself, from the time that the words take. The page gets
// them all at once, before anything else happens to the pins.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT

// The words of a feed in arm.c, then two numbers of 64 bits, then what has been sent.
const NAMES = ['state', 'data', 'always', 'room', 'empty', 'busy', 'idle', 'has', 'full', 'before', 'behind', 'sent', 'taken', 'count'];
const [STATE, DATA, SENT, TAKEN, COUNT] = ['state', 'data', 'sent', 'taken', 'count'].map((name) => NAMES.indexOf(name));
const [WORD, END] = [0, 1];
const MOST = 2048;

export class Feed {
  bits = 8;
  bytes = new Uint8Array(2 * MOST);

  // unit: { state, data }: the addresses of its two registers, { before, behind }: how many words can wait to be sent and to be taken, and which bits of
  // `state` are 1 when: always, room (for a word), empty (none waits), busy, idle, has (one to take), full. onBytes gets what the program has sent.
  constructor(cpu, i, unit, onBytes) {
    const { buffer } = cpu.memory;
    const at = cpu.core.at_feed(i);
    Object.assign(this, { cpu, unit, onBytes });
    this.words = new Uint32Array(buffer, at, NAMES.length);
    this.times = new Float64Array(buffer, at + 4 * NAMES.length, 2);
    this.fed = new Uint32Array(buffer, at + 4 * NAMES.length + 16, MOST);
    NAMES.forEach((name, n) => (this.words[n] = unit[name] ?? 0));
    this.words[STATE] = this.words[DATA] = 0;
  }

  get isOn() {
    return this.words[STATE] !== 0;
  }

  // From now on the core serves the unit. bits: 8 or 16 in a word, which takes this many ns.
  begin(bits, ns) {
    this.deliver();
    this.bits = bits;
    this.times[WORD] = ns;
    [this.words[STATE], this.words[DATA]] = [this.unit.state, this.unit.data];
  }

  // The page serves it again. Returns what it has to go on with: how many words are still on their way, how many the program hasn't taken yet, and when all
  // are over.
  end() {
    this.deliver();
    const { words, times } = this;
    const coming = Math.max(0, Math.ceil((times[END] - this.cpu.now) / times[WORD] - 1e-6));
    const back = Math.min(words[SENT] - coming - words[TAKEN], this.unit.behind);
    words.fill(0, STATE, DATA + 1);
    words.fill(0, SENT);
    return { coming, back, end: times[END] };
  }

  deliver() {
    const { bits, bytes, cpu, fed, words } = this;
    const count = words[COUNT];
    if (!count) return;
    words[COUNT] = 0;
    if (bits === 8) bytes.set(fed.subarray(0, count));
    else for (let i = 0; i < count; i++) [bytes[2 * i], bytes[2 * i + 1]] = [fed[i] >> 8, fed[i]];
    const { acts } = cpu;
    cpu.acts = false; // the program is somewhere else by now
    this.onBytes(bytes.subarray(0, (count * bits) / 8));
    cpu.acts = acts;
  }
}
