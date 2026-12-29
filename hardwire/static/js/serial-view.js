// The serial monitor and plotter. It shows any SerialLog: of a virtual board, of one on the server, or of a real one.
import { copyButton, Follower, h, iconButton, isDrawn, openMenu, refill, segmented, write } from './dom.js';
import { icon } from './icons.js';
import { remember, remembered } from './store.js';

const ENDINGS = { LF: '\n', 'CR LF': '\r\n', CR: '\r', None: '' };

export class SerialView {
  source = null; // { log, write(bytes) or null, status: an element or null }
  first = 0; // number of the line in the first row
  history = [];

  // ask(text) puts a text into the message box of the chat. wake() has paint() called in the next frame of the page, if it can be seen.
  constructor(ask, wake) {
    this.ask = ask;
    this.wake = wake;
    this.views = segmented('Serial', [['text', 'Monitor'], ['plot', 'Plotter']], (view) => this.choose(view));
    this.status = h('span.serial-status');
    this.rows = h('div.serial-rows', { role: 'log', 'aria-label': 'Serial output', tabIndex: 0 });
    this.end = new Follower(this.rows, (isInView) => (this.latest.hidden = isInView));
    this.latest = h('button.chip.latest', { type: 'button', hidden: true, onclick: () => this.end.toEnd() }, icon('latest', 12), 'Latest');
    this.empty = h('p.serial-empty');
    this.plot = new Plot(wake);
    this.crashText = h('span');
    this.report = h('button.button.tonal', { type: 'button', onclick: () => this.reportCrash() }, 'Send to the agent');
    this.crash = h('div.crash', { hidden: true, role: 'alert' }, icon('bug', 15), this.crashText, this.report);

    this.input = h('input', { type: 'text', placeholder: 'Send to the board', 'aria-label': 'Send to the board', autocomplete: 'off', spellcheck: false });
    this.input.addEventListener('keydown', (event) => this.key(event));
    this.ending = h('button.pick', { type: 'button', title: 'What to send after the text', onclick: () => this.chooseEnding() }, remembered('ending', 'LF'));
    this.form = h('div.serial-input', this.input, this.ending, iconButton('send', 'Send', () => this.send()));

    this.element = h(
      'section.serial',
      { 'aria-label': 'Serial' },
      h('header', this.views, this.status, h('span.space'), copyButton(() => this.source.log.text(Infinity), 'Copy the output'), iconButton('eraser', 'Clear', () => this.source.log.clear())),
      this.crash,
      h('div.serial-body', this.rows, this.empty, this.plot.element, this.latest),
      this.form,
    );
    this.choose(remembered('serial', 'text'));
  }

  open(source) {
    const isSame = source.log === this.source?.log; // only its port has opened or closed, and someone may be reading
    if (this.source) this.source.log.onchange = () => {};
    this.source = source;
    source.log.onchange = () => this.changed();
    refill(this.status, source.status);
    this.form.hidden = !source.write;
    if (isSame) return;
    this.cleared = null;
    this.changed();
    this.end.toEnd();
  }

  changed() {
    this.stale = true;
    this.wake();
  }

  choose(view) {
    this.view = view;
    remember('serial', view);
    this.views.select(view);
    this.rows.hidden = view !== 'text';
    this.plot.element.hidden = view !== 'plot';
    this.latest.hidden = view !== 'text' || this.end.on;
    this.changed();
  }

  // Returns whether it goes on moving by itself.
  paint() {
    if (!this.source) return false;
    const { log } = this.source;
    if (this.stale) {
      this.stale = false;
      this.empty.hidden = log.lines.length > 0 && (this.view === 'text' || log.series.size > 0);
      write(this.empty, this.view === 'text' ? 'Nothing received yet.' : 'Values appear here when the board prints lines such as temp:23.4,light:512.');
      this.paintCrash(log);
      if (this.view === 'text') this.paintLines(log);
    }
    return this.view === 'plot' && this.plot.paint(log);
  }

  paintLines(log) {
    if (this.cleared !== log.cleared) {
      this.cleared = log.cleared;
      this.rows.replaceChildren();
      this.first = log.dropped;
    }
    for (; this.first < log.dropped; this.first++) this.rows.firstChild?.remove();
    // Only the last row on the page can have grown since.
    for (let i = Math.max(0, this.rows.children.length - 1); i < log.lines.length; i++) {
      const line = log.lines[i];
      const row = this.rows.children[i] ?? this.rows.appendChild(h('div'));
      if (row.text === line.text) continue;
      row.text = line.text;
      row.className = line.sent ? 'sent' : line === log.crash ? 'bad' : isDrawn(line.text) ? 'drawn' : '';
      row.replaceChildren(...colored(line.text || ' '));
    }
    this.end.keep();
  }

  // A board that crashes at its start prints on and on, so this only touches what is different.
  paintCrash(log) {
    const text = log.crash ? log.crash.text.trim() : log.garbled > 3 ? 'This doesn’t look like text. The speed may be wrong.' : '';
    this.crash.hidden = !text;
    this.report.hidden = !log.crash;
    write(this.crashText, text);
  }

  reportCrash() {
    this.ask(`The program on the board crashed. This is the serial output around it:\n\n\`\`\`\n${this.source.log.text(60)}\n\`\`\`\n\nFind the cause and fix it.`);
  }

  // ---- Sending -----------------------------------------------------------------------------

  send() {
    const text = this.input.value;
    const bytes = new TextEncoder().encode(text + ENDINGS[this.ending.textContent]);
    if (!bytes.length || this.source.write(bytes) === false) return;
    this.source.log.sent(text);
    if (text && this.history.at(-1) !== text) this.history.push(text);
    this.at = this.history.length;
    this.input.value = '';
  }

  key(event) {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (event.key === 'Enter') this.send();
    if (!step) return;
    event.preventDefault();
    this.at = Math.max(0, Math.min(this.history.length, (this.at ?? this.history.length) + step));
    this.input.value = this.history[this.at] ?? '';
  }

  chooseEnding() {
    const pick = (name) => {
      this.ending.textContent = name;
      remember('ending', name);
    };
    openMenu(this.ending, Object.keys(ENDINGS).map((name) => ({ label: name, selected: name === this.ending.textContent, pick: () => pick(name) })), { align: 'end' });
  }
}

// ESP-IDF and others colour their lines with terminal codes.
function colored(text) {
  if (!text.includes('\x1b')) return [text];
  const parts = text.split(/\x1b\[([\d;]*)[A-Za-z]/);
  let color = '';
  return parts.flatMap((part, i) => {
    if (i % 2) {
      color = part.match(/(?:^|;)([39][1-6])(?:;|$)/)?.[1].at(-1) ?? '';
      return [];
    }
    return part ? [color ? h(`span.ansi-${color}`, part) : part] : [];
  });
}

// ---- Plotter -------------------------------------------------------------------------------

const SPANS = [['10', '10 s'], ['60', '1 min'], ['300', '5 min']];

// Each value has its own lane and its own scale: a temperature would vanish beside a raw 12-bit reading.
class Plot {
  constructor(wake) {
    this.wake = wake;
    this.canvas = h('canvas');
    this.spans = segmented('Time shown', SPANS, (span) => this.setSpan(span));
    this.element = h('div.plot', this.canvas, this.spans);
    this.setSpan(remembered('span', '10'));
    new ResizeObserver(wake).observe(this.canvas);
    const style = getComputedStyle(document.documentElement);
    this.colors = Array.from({ length: 8 }, (_, i) => style.getPropertyValue(`--chart-${i + 1}`).trim());
    this.ink = { text: style.getPropertyValue('--text').trim(), muted: style.getPropertyValue('--muted').trim() };
  }

  setSpan(span) {
    this.span = span * 1000;
    this.paintedAt = 0;
    remember('span', span);
    this.spans.select(span);
    this.wake();
  }

  // Returns whether time goes on in it.
  paint(log) {
    const { clientWidth: w, clientHeight: height } = this.canvas;
    if (!w || !height) return false;
    // The right edge is now. Once the board has been quiet for longer than between its last values, time stands still.
    const now = Date.now();
    const lastAt = log.lines.at(-1)?.at ?? 0;
    const still = lastAt + Math.min(this.span / 2, Math.max(600, ...[...log.series.values()].map((series) => 1.5 * series.gap)));
    const end = Math.min(now, still);
    const goesOn = now < still;

    const scale = devicePixelRatio;
    const [pw, ph] = [Math.round(w * scale), Math.round(height * scale)];
    const isSized = this.canvas.width === pw && this.canvas.height === ph;
    if (isSized && goesOn && end - this.paintedAt < this.span / pw) return true; // nothing would move by a whole pixel
    this.paintedAt = end;
    if (!isSized) Object.assign(this.canvas, { width: pw, height: ph });
    const c = this.canvas.getContext('2d');
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, w, height);
    if (!log.series.size) return false;

    const lanes = [...log.series].map(([name, series]) => ({ name, series, points: [...series.points(end - this.span)] })).filter(({ points }) => points.length);
    if (!lanes.length) {
      c.font = '11px Inter, sans-serif';
      c.fillStyle = this.ink.muted;
      c.fillText(`No values in the last ${SPANS.find(([span]) => span * 1000 === this.span)[1]}.`, 12, 17);
      return goesOn;
    }
    const head = this.spans.offsetHeight - 14; // the first lane is that much higher, because the switch is beside its name
    const lane = (height - head) / lanes.length;
    const right = w - 74;
    for (const [i, { name, series, points }] of lanes.entries()) {
      const top = i * lane + (i && head);
      const base = (i + 1) * lane + head;
      let low = Infinity;
      let high = -Infinity;
      for (const [, value] of points) [low, high] = [Math.min(low, value), Math.max(high, value)];
      const room = (high - low || Math.abs(high) * 0.1 || 1) * 0.12;
      const y = (value) => base - 10 - ((value - low + room) / (high - low + 2 * room || 1)) * (lane - 32);
      const color = this.colors[i % 8];

      c.strokeStyle = 'rgb(255 255 255 / 6%)';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(0, Math.round(base) - 0.5);
      c.lineTo(w, Math.round(base) - 0.5);
      if (i < lanes.length - 1) c.stroke();

      c.strokeStyle = color;
      c.lineWidth = 1.6;
      c.lineJoin = 'round';
      c.beginPath();
      const x = (at) => right - ((end - at) / this.span) * right;
      for (const [at, value] of points) c.lineTo(x(at), y(value));
      c.stroke();

      c.font = '600 11px Inter, sans-serif';
      c.fillStyle = this.ink.muted;
      c.fillText(name, 12, top + 17);
      const last = series.last;
      c.fillStyle = color;
      c.beginPath();
      c.arc(x(points.at(-1)[0]), y(last), 2.6, 0, 7);
      c.fill();
      c.fillStyle = this.ink.text;
      c.font = '600 13px Inter, sans-serif';
      c.fillText(short(last), right + 10, y(last) + 4.5);
      c.font = '10px Inter, sans-serif';
      c.fillStyle = this.ink.muted;
      if (lane > 70 && high > low) c.fillText(`${short(low)} to ${short(high)}`, 12 + c.measureText(name).width * 1.2 + 10, top + 17);
    }
    return goesOn;
  }
}

const short = (value) => (Number.isInteger(value) ? String(value) : Math.abs(value) >= 1000 ? value.toFixed(0) : String(+value.toPrecision(4)));
