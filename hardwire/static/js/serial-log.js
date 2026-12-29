// What came out of one serial port: bytes for an agent, lines for the monitor, numbers for the plotter.

const KEEP_BYTES = 262_144;
const KEEP_LINES = 2000;
const KEEP_POINTS = 4096;
const LONGEST = 2000; // characters in a line. A program that never ends its line would make the page draw all of it again and again
const MAX_SERIES = 8;

// What a crash looks like on ESP-IDF, the Pico SDK, Arduino cores, Zephyr and MicroPython.
const CRASH = /Guru Meditation Error|abort\(\) was called|assert failed|Backtrace: ?0x|\*\*\* PANIC \*\*\*|hard ?fault|Stack smashing|FATAL ERROR|Traceback \(most recent call last\)/i;

// "temp:23.4,knob:512" or "temp = 23.4 C", as the Arduino plotter reads them. A name without a limit would take 6 ms for a line of 2000 letters.
const PAIR = /([A-Za-z_][\w./%-]{0,40}(?: [A-Za-z_][\w./%-]{0,40})?)\s*[:=]\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:\s?(?:°?[CF]|%|m?[VA]|[kM]?Hz|m?s|dBm?))?(?![\w.])/gi;

// What an ESP32 says while it starts, such as "load:0x3fff0040,len:4632" and "I (156) boot: ...". Its numbers are no values of the program.
const STARTING = /^(?:mode:\w+, clock div:|configsip: |load:0x)|^(?:\x1b\[[\d;]*m)?[IWE] \(\d+\) (?:boot|esp_image|cpu_start|app_init)\b/;

function numbersIn(line) {
  if (STARTING.test(line)) return [];
  const pairs = [...line.matchAll(PAIR)].map(([, name, value]) => [name, +value]);
  if (pairs.length) return pairs;
  const cells = line.trim().split(/[\s,;]+/);
  const plain = cells.length <= MAX_SERIES && cells.every((cell) => cell !== '' && Number.isFinite(+cell));
  return plain ? cells.map((cell, i) => [`value ${i + 1}`, +cell]) : [];
}

class Series {
  at = new Float64Array(KEEP_POINTS);
  value = new Float64Array(KEEP_POINTS);
  count = 0; // ever added; the arrays are rings

  add(at, value) {
    const i = this.count++ % KEEP_POINTS;
    this.at[i] = at;
    this.value[i] = value;
  }

  get last() {
    return this.value[(this.count - 1) % KEEP_POINTS];
  }

  // Milliseconds between the last two
  get gap() {
    return this.count > 1 ? this.at[(this.count - 1) % KEEP_POINTS] - this.at[(this.count - 2) % KEEP_POINTS] : 0;
  }

  // Points from time `since` on, oldest first.
  *points(since) {
    for (let n = Math.max(0, this.count - KEEP_POINTS); n < this.count; n++) {
      const i = n % KEEP_POINTS;
      if (this.at[i] >= since) yield [this.at[i], this.value[i]];
    }
  }
}

export class SerialLog {
  onchange = () => {};
  cleared = 0; // how often it was emptied, so a view knows when to start over

  constructor() {
    this.clear();
  }

  clear() {
    this.cleared++;
    this.lines = []; // { at, text, sent?, open? }. An open line has not seen its line end yet.
    this.dropped = 0; // lines that have fallen off the front
    this.series = new Map();
    this.crash = null; // the line that says the program crashed
    this.garbled = 0; // rises while bytes don't decode: usually the wrong speed
    this.chunks = [];
    this.start = this.end ?? 0; // byte numbers of what is kept; they never restart
    this.end = this.start;
    this.decoder = new TextDecoder();
    this.onchange();
  }

  push(bytes, at = Date.now()) {
    this.chunks.push(bytes);
    this.end += bytes.length;
    while (this.end - this.start > KEEP_BYTES && this.chunks.length > 1) this.start += this.chunks.shift().length;

    const parts = this.decoder.decode(bytes, { stream: true }).split('\n');
    parts.forEach((part, i) => {
      let text = part.replaceAll('\r', '').replaceAll('\0', '');
      do {
        const last = this.lines.at(-1);
        const line = last?.open ? last : text || i < parts.length - 1 ? this.add({ at, text: '', open: true }) : null;
        if (!line) return;
        const room = LONGEST - line.text.length;
        line.text += text.slice(0, room);
        text = text.slice(room);
        if (text) line.open = false; // only a piece, so nobody looks for values in it
        else if (i < parts.length - 1) this.close(line);
      } while (text);
    });
    this.onchange();
  }

  close(line) {
    line.open = false;
    if (CRASH.test(line.text)) this.crash ??= line;
    const bad = line.text.split('\ufffd').length - 1;
    this.garbled = bad > 2 ? this.garbled + 1 : 0;
    for (const [name, value] of numbersIn(line.text)) {
      if (!this.series.has(name)) {
        if (this.series.size >= MAX_SERIES) continue;
        this.series.set(name, new Series());
      }
      this.series.get(name).add(line.at, value);
    }
  }

  add(line) {
    this.lines.push(line);
    if (this.lines.length > KEEP_LINES) {
      this.lines.shift();
      this.dropped++;
    }
    return line;
  }

  // Shows what the user typed, between the lines of the board.
  sent(text) {
    const last = this.lines.at(-1);
    if (last?.open) this.close(last);
    this.add({ at: Date.now(), text, sent: true });
    this.onchange();
  }

  // Bytes from number `since` on, and the number to ask for next.
  since(since) {
    let at = this.start;
    const out = [];
    for (const chunk of this.chunks) {
      if (at + chunk.length > since) out.push(chunk.subarray(Math.max(0, since - at)));
      at += chunk.length;
    }
    const data = new Uint8Array(out.reduce((sum, chunk) => sum + chunk.length, 0));
    let to = 0;
    for (const chunk of out) {
      data.set(chunk, to);
      to += chunk.length;
    }
    return { data, next: this.end };
  }

  // The last lines as text, or those around the crash.
  text(count = 40) {
    const crash = this.crash ? this.lines.indexOf(this.crash) : -1;
    const from = Math.max(0, crash >= 0 && count < Infinity ? crash - 10 : this.lines.length - count);
    return this.lines
      .slice(from, from + count)
      .map((line) => (line.sent ? `> ${line.text}` : line.text.replace(/\x1b\[[\d;]*m/g, '')))
      .join('\n');
  }
}
