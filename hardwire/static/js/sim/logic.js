// Virtual probes. Nothing is sampled on a timer. Hardware peripherals bypass GPIO;
// keep their reconstructed signals separate until readout (DMA can run ahead of GPIO).
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
const CAP = 65536;
const hex = address => `0x${address.toString(16).padStart(8, '0')}`;
const onBus = address => `0x${address.toString(16).toUpperCase().padStart(2, '0')}`; // as a wiring plan and a data sheet have it
const integer = (n, lo, hi, what) => {
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${what}: expected ${lo} to ${hi}`);
};

export class Ring {
  constructor(size, at, mask) {
    integer(size, 2, 262144, 'capacity');
    this.times = new Float64Array(size);
    this.masks = new Uint8Array(size);
    this.paths = Array(size); // whose doing each edge is, see Logic.path()
    this.size = size;
    this.count = 0;
    this.push(at, mask);
  }
  push(time, mask, path) {
    if (mask === this.mask) return;
    const i = this.count++ % this.size;
    this.times[i] = this.last = Math.max(this.last ?? 0, Math.round(time));
    this.masks[i] = this.mask = mask;
    this.paths[i] = path;
  }
  get first() { return Math.max(0, this.count - this.size); }
  time(i) { return this.times[i % this.size]; }
  value(i) { return this.masks[i % this.size]; }
  path(i) { return this.paths[i % this.size]; }
  trace(channels, end_ns) {
    const n = this.count - this.first;
    const times = new Float64Array(n), masks = new Uint8Array(n), paths = Array(n);
    for (let i = 0; i < n; i++) {
      const at = i + this.first;
      times[i] = this.time(at);
      masks[i] = this.value(at);
      paths[i] = this.path(at);
    }
    return { channels, times, masks, paths, end_ns, wrapped: this.first > 0 };
  }
}

// Resolved wiring.json ends, not pin labels painted on the board.
export function probes(board, parts, decode) {
  const groups = { i2c: [], spi: [], uart: [], pwm: [] };
  for (const { type, pins: p, i2c: customI2c, dead } of parts) {
    if (!p || dead) continue;
    const sda = p.SDA ?? customI2c?.SDA, scl = p.SCL ?? customI2c?.SCL;
    if (sda && scl) groups.i2c.push(sda, scl);
    if (p.SCK && p.MOSI) groups.spi.push(p.SCK, p.MOSI, p.CS, p.MISO);
    groups.uart.push(p.RX, p.TX);
    groups.pwm.push(p.PWM, p.A, p.BL, p.SIG, p.AIN1, p.AIN2, p.BIN1, p.BIN2);
    if (type === 'dc-motor') groups.pwm.push(p['+'], p['-']);
  }
  const tx = board.bench.same?.TX ?? ({ avr: 'D1', rp2040: 'GP0', rp2350: 'GP0', esp32: board.bench.model === 'esp32-c6' ? 'GPIO16' : 'GPIO21' })[board.bench.kind];
  groups.uart.unshift(tx);
  const names = board.bench.pins;
  if (decode && decode !== 'pwm') {
    const count = { spi: 4, i2c: 2, uart: 1 }[decode];
    const ordered = groups[decode]?.slice(0, count) ?? [];
    if (ordered.filter(n => names.includes(n)).length >= (decode === 'spi' ? 3 : count)) return ordered.filter(n => names.includes(n));
  }
  const choices = [...new Set([...(groups[decode] ?? []), ...Object.values(groups).flat(), ...parts.flatMap(p => Object.values(p.pins ?? {}))])].filter(n => names.includes(n));
  return (choices.length ? choices : names).slice(0, 8);
}

// A SPI clock can be faster than the host can draw. Store transfers, not millions of
// callbacks. Even the smallest transfer takes two edges per bit; expand only the tail.
class Words {
  constructor(size) {
    this.size = Math.ceil(size / 2) + 1;
    this.times = new Float64Array(this.size);
    this.period = new Float64Array(this.size);
    this.bits = new Uint16Array(this.size); // a dummy phase has up to 256 clocks
    this.mode = new Uint8Array(this.size);
    this.out = new Uint32Array(this.size);
    this.in = new Uint32Array(this.size);
    this.dummy = new Uint8Array(this.size);
    this.paths = Array(this.size);
    this.count = 0;
    this.end = 0;
  }
  // value: null for clocks without data. Both data lines rest low meanwhile.
  put(at, period, mode, value, reply, bits, path) {
    const i = this.count++ % this.size;
    this.times[i] = Math.max(this.end, at);
    this.period[i] = period;
    this.mode[i] = mode;
    this.out[i] = value;
    this.in[i] = value === null ? 0 : reply;
    this.dummy[i] = value === null;
    this.bits[i] = bits;
    this.paths[i] = path;
    this.end = this.times[i] + bits * period;
  }
  expand(ring, clock, out, input) {
    let first = this.count, bits = 0;
    while (first > 0 && bits <= ring.size / 2) bits += this.bits[--first % this.size];
    this.boundaries = [];
    this.dummies = [];
    for (let n = first; n < this.count; n++) {
      const i = n % this.size, mode = this.mode[i], period = this.period[i], path = this.paths[i];
      let at = this.times[i];
      this.boundaries.push({ at: Math.round(at + period * 0.25), mode });
      if (this.dummy[i]) this.dummies.push({ at, end: at + this.bits[i] * period, clocks: this.bits[i] });
      const idle = mode & 2 ? clock : 0;
      ring.push(at, (ring.mask & ~clock) | idle, path);
      for (let j = this.bits[i] - 1; j >= 0; j--, at += period) {
        const mask = idle | ((this.out[i] >>> j) & 1 ? out : 0) | ((this.in[i] >>> j) & 1 ? input : 0);
        if (!(mode & 1)) ring.push(at, mask, path);
        ring.push(at + period * 0.25, mask ^ clock, path);
        ring.push(at + period * 0.75, mask, path);
      }
    }
  }
}

// A pin by its name on the board, or by its number on the chip: GPIO21 is LED on a XIAO ESP32-S3.
function pinOf({ pins, numbers = pins.map(n => +n.replace(/^GP(IO)?/, '')) }, name) {
  const number = /^GP(?:IO)?(\d+)$/.exec(name)?.[1];
  return pins.includes(name) ? name : pins[numbers.indexOf(+number)] ?? name;
}

export class Logic {
  constructor(board, parts, options = {}, size = CAP) {
    const { decode, channels: wanted = probes(board, parts, decode), window_ms = 50, mode = 0, baud, table } = options;
    if (board.logic) throw new Error('Capture in progress');
    const { pins } = board.bench, channels = Array.isArray(wanted) ? wanted.map(n => pinOf(board.bench, n)) : [];
    if (!channels.length || channels.length > 8 || new Set(channels).size !== channels.length) throw new Error('Choose 1 to 8 distinct board pins');
    const unknown = channels.filter(n => !pins.includes(n));
    if (unknown.length) throw new Error(`This board has no pin ${unknown.join(', ')}. Choose from ${pins.join(', ')}`);
    if (![undefined, 'i2c', 'spi', 'uart', 'pwm'].includes(decode)) throw new Error('Unknown decoder');
    if (channels.length < ({ spi: 3, i2c: 2 }[decode] ?? 1)) throw new Error('Not enough channels');
    integer(window_ms, 1, 2000, 'window_ms');
    integer(mode, 0, 3, 'mode');
    if (baud !== undefined) integer(baud, 50, 10000000, 'baud');
    board.catchUp?.();
    this.channels = [...channels];
    this.options = { decode, mode, baud };
    this.board = board;
    this.calls = board.follow?.(table); // how the program's functions go back is in `table`, see calls.js
    this.start = Math.round(board.nanos);
    this.end = this.start + window_ms * 1e6;
    this.bits = new Map(channels.map((n, i) => [n, 1 << i]));
    this.bare = new Set(parts.flatMap(({ i2c }) => i2c?.unpulled ?? [])); // I2C wires that only the chip can pull up, see plan.js
    this.raw = new Ring(size, this.start, channels.reduce((m, n, i) => m | (!!board.pin[n].line << i), 0));
    this.lanes = new Map();
    this.off = channels.map((n, i) => {
      const pin = board.pin[n], bit = 1 << i;
      const edge = (level, at) => {
        if (board.moment === null) board.catchUp?.();
        if (at <= this.end) this.raw.push(at, level ? this.raw.mask | bit : this.raw.mask & ~bit, this.path());
      };
      // Record before a part's synchronous reply on another wire at the same ns.
      pin.edges.unshift(edge);
      return () => pin.edges.splice(pin.edges.indexOf(edge), 1);
    });
    board.logic = this;
  }
  detach() {
    if (this.board.logic !== this) return;
    this.off.forEach(fn => fn());
    delete this.board.logic;
  }
  lane(kind, bits, at, idle) {
    const key = kind + ':' + bits.join(',');
    if (!this.lanes.has(key)) {
      const mask = bits.reduce((m, b) => m | b, 0);
      if (!mask || this.lanes.size >= 8 || [...this.lanes.values()].some(l => l.mask & mask)) {
        if (mask) this.conflict = true;
        return null;
      }
      const edges = new Ring(this.raw.size, Math.max(this.start, Math.round(at) - 1), idle);
      this.lanes.set(key, { kind, mask, bits, edges });
    }
    return this.lanes.get(key);
  }
  // Whose doing this is: where the program is, and the calls that led there, the innermost first. Nobody's if a
  // unit does it by itself, or somebody outside. Neighbours share one array.
  path() {
    const { latest, board: { pc } } = this;
    if (pc === undefined) return undefined;
    const path = [pc, ...(this.calls?.() ?? [])];
    return latest?.length === path.length && path.every((at, i) => at === latest[i]) ? latest : (this.latest = path);
  }
  // Is this wire low, whatever an I2C unit sends, because something holds it there or nothing pulls it up? One with nothing on it at all doesn't count: there a part is missing, and a NACK says that better.
  staysLow(n) {
    const { line, out, wire, lead, pull } = this.board.pin[n] ?? {};
    return line === false && (this.bare.has(n) || !!lead || [out, wire, pull].some(level => level !== null));
  }
  // Hardware I2C: ACK comes from actual address resolution, or the master's read command.
  i2c(sda, scl, at, period, value, ack, path) {
    const d = this.bits.get(sda) || 0, c = this.bits.get(scl) || 0;
    if (!(d | c) || at > this.end || !(period >= 4 && Number.isFinite(period))) return;
    if ([sda, scl].some(n => this.staysLow(n))) return;
    const r = this.lane('i2c', [d, c], at, d | c)?.edges;
    if (!r) return;
    path ??= this.path();
    const put = (fraction, mask) => r.push(at + period * fraction, mask, path);
    if (value === 'start') {
      put(0.1, d); put(0.3, d | c); put(0.5, c); put(0.8, 0);
    } else if (value === 'stop') {
      put(0, 0); put(0.3, c); put(0.7, d | c);
    } else {
      for (let i = 0; i < 9; i++) {
        const level = (i === 8 ? !ack : (value >> (7 - i)) & 1) ? d : 0;
        put(i, level); put(i + 0.25, level | c); put(i + 0.75, level);
      }
    }
  }
  uart(name, byte, baud, now = this.board.nanos) {
    const bit = this.bits.get(name);
    if (!bit || !(baud >= 50 && baud <= 1e7) || now > this.end) return;
    const lane = this.lane('uart', [bit], now, bit);
    if (!lane) return;
    this.baud = baud;
    const path = this.path();
    const at = Math.max(lane.next ?? 0, now), period = 1e9 / baud;
    for (let i = 0; i < 10; i++) lane.edges.push(at + period * i, ((byte << 1 | 512) >> i) & 1 ? bit : 0, path);
    lane.next = at + 10 * period;
  }
  // value: a word, a block of bytes, or null for clocks without data. isStill: the clock stops for as long.
  spi(sck, mosi, miso, hz, mode, value, reply = 0, bits = 8, at = this.board.nanos, isStill = false) {
    const pins = [sck, mosi, miso].map(n => this.bits.get(n) || 0);
    if (!pins.some(Boolean) || !(hz > 0 && hz <= 250e6) || !(at <= this.end) || !Number.isInteger(bits) || bits < 1 || bits > (value === null ? 256 : 32)) return;
    const lane = this.lane('spi', pins, at, mode & 2 ? pins[0] : 0);
    if (!lane) return;
    const words = lane.words ??= new Words(this.raw.size);
    const period = 1e9 / hz, path = this.path();
    if (isStill) words.end = Math.max(words.end, at) + bits * period;
    else if (value === null || typeof value === 'number') words.put(at, period, mode, value, reply, bits, path);
    else {
      at = Math.max(at, words.end);
      const count = Math.min(value.length, Math.ceil((this.end - at) / (8 * period)));
      for (let i = Math.max(0, count - Math.ceil(this.raw.size / 16) - 1); i < count; i++) words.put(at + i * 8 * period, period, mode, value[i], 0, 8, path);
    }
  }
  finish() {
    this.board.catchUp?.();
    this.detach();
    const end = Math.min(Math.round(this.board.nanos), this.end);
    const all = [{ edges: this.raw, mask: 255 }, ...this.lanes.values()];
    let start = this.start, wrapped = false;
    for (const lane of all) {
      const r = lane.edges;
      lane.words?.expand(r, ...lane.bits);
      lane.i = r.first;
      if (r.first) {
        wrapped = true;
        start = Math.max(start, r.time(r.first));
      }
    }
    if (start > end) throw new Error('Transfers overran capture. Shorten the window.');
    let mask = 0;
    const apply = lane => {
      const { edges: r } = lane;
      const bits = lane.mask;
      const idx = lane.i++;
      mask = (mask & ~bits) | (r.value(idx) & bits);
      if (lane.kind) all[0].mask &= ~bits;
      return r.path(idx);
    };
    for (const lane of all) while (lane.i < lane.edges.count && lane.edges.time(lane.i) <= start) apply(lane);
    const merged = new Ring(this.raw.size, start, mask);
    for (;;) {
      let next, at = Infinity;
      for (const lane of all) {
        if (lane.i >= lane.edges.count) continue;
        const t = lane.edges.time(lane.i);
        if (t < at) { next = lane; at = t; }
      }
      if (at > end) break;
      const path = apply(next);
      merged.push(at, mask, path);
    }
    const trace = merged.trace(this.channels, end);
    trace.wrapped ||= wrapped;
    trace.reconstructed = all.slice(1).map(l => ({ bus: l.kind, pins: this.channels.filter((_, i) => l.mask & (1 << i)) }));
    if (this.conflict) trace.conflict = true;
    // SDA and SCL, if they are bare. weak: the chip pulls them up, or did, because they have been high. unpulled: nobody does.
    const isUp = n => this.board.pullUp(this.board.pin[n]) || trace.masks.some(m => m & this.bits.get(n));
    const { true: weak = [], false: unpulled = [] } = Object.groupBy(this.channels.slice(0, 2).filter(n => this.bare.has(n)), isUp);
    Object.assign(trace, { weak, unpulled });
    // Some TFTs leave active-low CS asserted permanently. Synchronize only on a
    // known hardware word boundary; never assume a GPIO capture starts on bit 7.
    const clock = all.find(l => l.words && l.bits[0] === 1);
    if (clock?.bits[1] === 2) trace.sync = clock.words.boundaries.find(b => b.at > trace.times[0] && b.at <= end);
    if (clock?.words.dummies.length) trace.dummies = clock.words.dummies; // the wires don't say which clocks these are
    trace.baud = this.baud;
    return trace;
  }
}

// Did something go wrong here? The byte that ends a read didn't: whoever reads answers the last one with a NACK.
export const isError = e => e.type === 'FRAMING_ERROR' || (e.ack === 'NACK' && !e.last);

// emit(event, path): and whose doing it is.
function i2c({ times, masks, paths, end_ns, reconstructed = [] }, emit) {
  let active = false, address = false, isRead = false, value = 0, bits = 0, first, from, last = times[0], rest = Infinity;
  for (let i = 1; i < times.length; i++) {
    const m = masks[i], prev = masks[i - 1], t_ns = times[i];
    if ((prev ^ m) & 3) last = t_ns;
    if ((prev & m & 2) && ((prev ^ m) & 1)) {
      if (m & 1) {
        if (active) emit({ t_ns, type: 'STOP' }, paths[i]);
        active = false;
      } else {
        emit({ t_ns, type: active ? 'RESTART' : 'START' }, paths[i]);
        active = address = true;
        value = bits = 0;
      }
    } else if (active && (m & 2) && !(prev & 2)) {
      if (!bits) { first = t_ns; from = paths[i]; }
      if (++bits <= 8) value = (value << 1) | (m & 1);
      else {
        const data = address ? { type: 'ADDRESS', address: onBus(value >> 1), direction: value & 1 ? 'READ' : 'WRITE' } : { type: 'DATA', byte: value, ...(isRead && m & 1 && { last: true }) };
        if (t_ns > first) emit({ t_ns: first, end_ns: t_ns, ...data, ack: m & 1 ? 'NACK' : 'ACK', hz: Math.round(8e9 / (t_ns - first)) }, paths[i] ?? from);
        // Nobody answers. Some chips leave it at that, without a STOP, so it is over when the lines have rested for as long as the address took.
        rest = address && m & 1 ? t_ns - first : Infinity;
        if (address) isRead = !!(value & 1);
        address = false;
        bits = value = 0;
      }
    }
  }
  // At rest both lines are high. But the bytes of an I2C unit are drawn with SCL low at the end, whatever comes next, so there only SDA counts.
  const high = reconstructed.some(l => l.bus === 'i2c') ? 1 : 3;
  // One more bit can be SCL that was let go after the NACK.
  const isOver = !address && bits < 2 && (masks.at(-1) & high) === high && end_ns - last >= rest;
  return active && !isOver ? 'Incomplete transaction' : null;
}

function spi({ times, masks, paths, channels, sync, dummies = [] }, emit, mode) {
  if (sync && sync.mode !== mode) return 'Wrong SPI mode';
  const idle = mode >> 1, sample = idle ^ (mode & 1) ^ 1;
  let selected = false, bits = 0, mosi = 0, miso = 0, first, from, frame = 0, warning, clocks = 0, next = 0;
  for (let i = 1; i < times.length; i++) {
    const m = masks[i], diff = m ^ masks[i - 1];
    if (!selected && sync?.at === times[i] && !(m & 4) && (diff & 1)) {
      selected = true;
      frame++;
    }
    if (diff & 4) {
      if (selected && bits) warning = 'Partial SPI byte';
      selected = !(m & 4) && (m & 1) === idle;
      if (selected) frame++;
      else if (!(m & 4)) warning = 'Wrong clock polarity at CS';
      mosi = miso = bits = clocks = 0;
    } else if (selected && (diff & 1) && (m & 1) === sample) {
      while (dummies[next]?.end < times[i]) { next++; clocks = 0; } // CS may have fallen in the middle of that one
      if (dummies[next]?.at < times[i]) { // a clock without data
        if (bits) warning = 'Partial SPI byte';
        mosi = miso = bits = 0;
        if (!clocks++) { first = times[i]; from = paths[i]; }
        if (clocks === dummies[next].clocks) {
          emit({ type: 'DUMMY', frame, t_ns: first, end_ns: times[i], dummy_bits: clocks, ...(clocks > 1 && { hz: Math.round((clocks - 1) * 1e9 / (times[i] - first)) }) }, from ?? paths[i]);
          clocks = 0;
        }
        continue;
      }
      if (diff & (channels.length >= 4 ? 10 : 2)) {
        selected = false;
        clocks = 0;
        warning = 'Data changed on sample edge; check SPI mode';
        continue;
      }
      if (!bits) { first = times[i]; from = paths[i]; }
      mosi = mosi * 2 + ((m >> 1) & 1);
      miso = miso * 2 + ((m >> 3) & 1);
      if (++bits === 8) {
        const dt = times[i] - first;
        if (dt > 0) emit({ type: 'SPI', frame, t_ns: first, end_ns: times[i], mosi, ...(channels.length >= 4 && { miso }), hz: Math.round(7e9 / dt) }, from ?? paths[i]);
        mosi = miso = bits = 0;
      }
    }
  }
  return warning ?? (selected ? 'Open CS frame' : !frame ? 'No CS assertion' : null);
}

function uart({ masks, times, paths, end_ns }, emit, baud) {
  if (!baud) return 'Set baud for GPIO UART';
  const bit = 1e9 / baud;
  for (let i = 1; i < masks.length; i++) {
    if (!(masks[i - 1] & 1) || masks[i] & 1) continue;
    const t_ns = times[i], from = paths[i];
    const sample = n => {
      while (times[i + 1] <= t_ns + bit * n) i++;
      return masks[i] & 1;
    };
    if (sample(0.5)) continue;
    if (t_ns + bit * 9.5 > end_ns) return 'Partial UART byte';
    let byte = 0;
    for (let j = 0; j < 8; j++) byte |= sample(j + 1.5) << j;
    const good = sample(9.5);
    emit({ t_ns, end_ns: Math.round(t_ns + bit * 9.5), type: good ? 'UART' : 'FRAMING_ERROR', byte, baud }, from);
  }
}

// Mean over complete rise-to-rise intervals only. No invented period on a DC line.
// path: whose doing the latest edge is that is anybody's.
function measure({ masks, times, paths }, bit) {
  let first, last, fall, high = 0, edges = 0, cycles = 0, path;
  for (let i = 1; i < masks.length; i++) {
    if (!((masks[i] ^ masks[i - 1]) & bit)) continue;
    edges++;
    path = paths[i] ?? path;
    if (!(masks[i] & bit)) fall = times[i];
    else {
      if (last !== undefined) { high += fall - last; cycles++; }
      first ??= times[i];
      last = times[i];
    }
  }
  const span = last - first;
  return { path, edges, level: +(!!(masks.at(-1) & bit)), ...(span > 0 && { hz: +(cycles * 1e9 / span).toFixed(3), duty_pct: +(100 * high / span).toFixed(3) }) };
}

export function summary(trace, { decode = 'pwm', mode = 0, baud = trace.baud } = {}, limit = 64) {
  const { times, channels, end_ns, wrapped, reconstructed } = trace;
  const known = new Map(); // thousands of events can share a path
  const who = path => {
    if (path && !known.has(path)) known.set(path, { pc: hex(path[0]), ...(path.length > 1 && { calls: path.slice(1).map(hex) }) });
    return known.get(path);
  };
  const signals = Object.fromEntries(channels.map((n, i) => {
    const { path, ...signal } = measure(trace, 1 << i);
    return [n, { ...signal, ...who(path) }];
  }));
  const events = [];
  let total = 0, errors = 0, fastest = 0, first_error;
  const emit = (what, path) => {
    const event = { ...what, ...who(path) };
    if (event.hz > fastest) fastest = event.hz;
    if (isError(event)) {
      first_error ??= event;
      errors++;
    }
    if (total++ < limit) events.push(event);
  };
  let warning;
  if (trace.conflict) warning = 'Multiplexed hardware signals overlap';
  else if (decode === 'i2c') warning = i2c(trace, emit);
  else if (decode === 'spi') warning = spi(trace, emit, mode);
  else if (decode === 'uart') warning = uart(trace, emit, baud);
  if (decode === 'i2c') {
    const { weak = [], unpulled = [] } = trace, khz = Math.round(fastest / 1e3);
    if (unpulled.length) warning = `No pull-up on ${unpulled.join(' and ')}`;
    else if (!total && channels.slice(0, 2).some(n => !signals[n].edges && !signals[n].level)) warning = 'Bus held low';
    else if (weak.length) { // enough for 100 kHz on short wires. A program that asks for that can get a little more
      const tooFast = khz > 110 ? `, too weak for ${khz} kHz` : '';
      warning = [warning, `Only the weak pull-ups in the chip on ${weak.join(' and ')}${tooFast}. Add 4.7k resistors to Vcc`].filter(Boolean).join('. ');
    }
  }
  return { channels, start_ns: times[0], end_ns, wrapped, reconstructed, signals, decode, events, total, omitted: total - events.length, errors, first_error, warning: warning || undefined };
}

export function vcd({ times, masks, channels, end_ns }) {
  const lines = ['$version Hardwire Logic $end', '$timescale 1 ns $end', '$scope module board $end'];
  const ids = channels.map((_, i) => String.fromCharCode(65 + i));
  channels.forEach((name, i) => lines.push(`$var wire 1 ${ids[i]} ch${i}_${name.replace(/[^\w]/g, '_')} $end`));
  lines.push('$upscope $end', '$enddefinitions $end', `#${times[0]}`, '$dumpvars');
  for (let i = 0; i < times.length; i++) {
    if (i && times[i] !== times[i - 1]) lines.push(`#${times[i]}`);
    const changed = i ? masks[i] ^ masks[i - 1] : 255;
    for (let j = 0; j < channels.length; j++) if (changed & (1 << j)) lines.push(`${(masks[i] >> j) & 1}${ids[j]}`);
    if (!i) lines.push('$end');
  }
  if (end_ns > times.at(-1)) lines.push(`#${end_ns}`);
  return lines.join('\n') + '\n';
}
