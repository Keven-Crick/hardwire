// A capture is immutable. Scrolling, measuring and exporting never interrupt the board.
import { api } from './api.js';
import { h, openDialog } from './dom.js';
import { isError, probes, summary, vcd } from './sim/logic.js';

const colors = ['#65ecc0', '#8dc5ff', '#ffc174', '#f897cb', '#b6a3ff', '#e5e889', '#87e4f3', '#ff9376'];
const hex = n => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
const time = ns => Math.abs(ns) < 1000 ? `${Math.round(ns)} ns` : `${+(ns / 1000).toFixed(3)} µs`;
const line = where => where?.replace(/^.*\s+at\s+/, ''); // without the name of the function
const source = e => line(e.caller ?? e.where); // the user's own line, or else the one that touched the hardware
const label = e => {
  let text;
  if (e.type === 'SPI') text = hex(e.mosi) + (e.miso === undefined ? '' : ' / ' + hex(e.miso));
  else if (e.type === 'ADDRESS') text = `${hex(e.address)} ${e.direction} ${e.ack}`;
  else if (e.type === 'DATA') text = `${hex(e.byte)} ${e.ack}`;
  else if (e.type === 'DUMMY') text = `DUMMY ×${e.dummy_bits}`;
  else text = e.type === 'UART' ? hex(e.byte) : e.type;
  return isError(e) && source(e) ? `${text} · ${source(e)}` : text;
};
// Asks the server where in the source events and signals come from. Errors go first: it takes 64 different paths at once.
async function locate({ events, first_error, signals }, artifact, session) {
  const paths = new Map(); // path -> what has it
  for (const e of [first_error, ...events.filter(isError), ...events, ...Object.values(signals)]) {
    if (!e?.pc) continue;
    const path = [e.pc, ...(e.calls ?? [])].join();
    if (paths.has(path)) paths.get(path).push(e);
    else paths.set(path, [e]);
  }
  const asked = [...paths].slice(0, 64);
  const found = asked.length ? await api.resolvePaths(artifact, asked.map(([path]) => path.split(',')), session).catch(() => []) : [];
  found.forEach((one, i) => asked[i][1].forEach(e => Object.assign(e, one)));
}
// All that is known about where an event comes from, for whoever points at it.
const story = e => [
  ...(e.where || e.caller !== undefined ? [e.where, ...e.calls].filter(Boolean).map((call, i) => (i ? '← ' : '') + call) : []),
  e.caller === null && 'No line of this project is known to have led here.',
  e.pc,
].filter(Boolean).join('\n');

export function openLogic(board) {
  openDialog('logic', `Logic · ${board.bench.name}`, dialog => {
    const specs = [...board.parts.values()].map(p => p.spec);
    const canvas = h('canvas', { 'aria-label': 'Digital waveforms', style: { height: '220px' } });
    const ctx = canvas.getContext('2d');
    const status = h('output', 'Capture the next window of board time.');
    const delta = h('output');
    const eventsBar = h('div.logic-events', { hidden: true });
    const input = (title, value, type = 'text') => h('input', { title, 'aria-label': title, type, value });
    const channels = input('Ordered pins, comma separated', '');
    const duration = input('Window (ms)', '50', 'number');
    const baud = input('8N1 baud; blank uses peripheral', '', 'number');
    baud.placeholder = 'Baud';
    const mode = h('select', { 'aria-label': 'SPI mode' }, [0, 1, 2, 3].map(n => h('option', { value: n }, `Mode ${n}`)));
    const decoders = { pwm: 'Frequency / PWM', i2c: 'I²C · SDA SCL', spi: 'SPI · SCK MOSI CS [MISO]', uart: 'UART · TX' };
    const protocol = h('select', { 'aria-label': 'Decoder', onchange: pick }, Object.entries(decoders).map(([value, text]) => h('option', { value }, text)));
    function pick() {
      channels.value = probes(board, specs, protocol.value).join(', ');
      baud.hidden = protocol.value !== 'uart';
      mode.hidden = protocol.value !== 'spi';
    }
    pick();
    const button = (text, onclick) => h('button', { type: 'button', onclick }, text);
    const save = button('Export .vcd', () => {
      const href = URL.createObjectURL(new Blob([vcd(trace)], { type: 'text/plain' }));
      h('a', { href, download: `${board.id}-${result.start_ns}.vcd` }).click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    });
    save.disabled = true;
    let trace, result, left, span, drag, cursors = [];
    const arm = button('Capture', async () => {
      arm.disabled = true;
      status.textContent = 'Recording…';
      try {
        const options = { decode: protocol.value, window_ms: Number(duration.value), mode: Number(mode.value), channels: channels.value.trim().split(/[,\s]+/) };
        if (!baud.hidden && baud.value) options.baud = Number(baud.value);
        trace = await board.op_logic(options, true);
        if (!dialog.open) return;
        result = summary(trace, options, 65536);
        if (trace.artifact) await locate(result, trace.artifact, board.session);
        if (!dialog.open) return;
        save.disabled = false;
        const { where, caller } = result.first_error ?? {};
        const firstSource = caller ? `Error from ${line(caller)}${where ? ` via ${line(where)}` : ''}` : where && `Error at ${line(where)}`;
        status.textContent = [`${result.decode.toUpperCase()} · ${trace.times.length - 1} edges`, `${result.total} events`, firstSource, result.warning, result.wrapped && 'Oldest overwritten', ...result.reconstructed.map(l => `${l.bus} modeled: ${l.pins.join(',')}`)].filter(Boolean).join(' · ');
        renderBadges();
        canvas.style.height = `${78 + trace.channels.length * 56}px`;
        cursors = [];
        delta.textContent = '';
        fit();
      } catch (error) {
        status.textContent = error.message + (trace ? ' · Showing previous capture' : '');
      } finally { arm.disabled = false; }
    });
    arm.className = 'arm';
    const gutter = 128;
    const width = () => Math.max(1, canvas.clientWidth - gutter);
    const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
    function focusEvent(e) {
      if (!result) return;
      const evSpan = Math.max(1, (e.end_ns ?? e.t_ns) - e.t_ns);
      const total = Math.max(1, result.end_ns - result.start_ns);
      span = clamp(Math.max(evSpan * 12, total / 32), 1, total);
      left = e.t_ns - span * 0.25;
      paint();
    }
    function renderBadges() {
      eventsBar.replaceChildren();
      const ordered = [...result.events.filter(e => isError(e) && e.pc), ...result.events.filter(e => !isError(e) && e.pc)];
      const grouped = new Map();
      for (const e of ordered) {
        const base = label(e).split(' · ')[0], loc = source(e) ?? e.pc, via = e.caller && e.where && `via ${line(e.where)}`, key = `${base}\0${loc}\0${via}`;
        const entry = grouped.get(key);
        if (entry) entry.count++;
        else if (grouped.size < 24) grouped.set(key, { e, base, loc, via, count: 1 });
      }
      const badges = [...grouped.values()].map(({ e, base, loc, via, count }) =>
        h(isError(e) ? 'button.logic-badge.err' : 'button.logic-badge', { type: 'button', title: story(e), onclick: () => focusEvent(e) },
          h('span', count > 1 ? `${base} ×${count}` : base), h('code', loc), via && h('span', via)));
      eventsBar.hidden = !badges.length;
      if (badges.length) eventsBar.append(...badges);
    }
    function fit() {
      if (!result) return;
      left = result.start_ns;
      span = Math.max(1, result.end_ns - left);
      paint();
    }
    function zoom(factor, anchor = 0.5) {
      if (!result) return;
      const next = clamp(span * factor, 1, result.end_ns - result.start_ns);
      left += (span - next) * anchor;
      span = next;
      paint();
    }
    function paint() {
      if (!result) return;
      left = clamp(left, result.start_ns, result.end_ns - span);
      const w = canvas.clientWidth, h = canvas.clientHeight, scale = devicePixelRatio;
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.scale(scale, scale);
      ctx.font = '11px monospace';
      const x = t => gutter + ((t - left) / span) * width();
      const stroke = (color, x1, y1, x2, y2) => {
        ctx.beginPath(); ctx.strokeStyle = color;
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      };
      const step = 2 ** Math.ceil(Math.log2(Math.max(1, 100 * span / width())));
      for (let t = Math.ceil(left / step) * step; t <= left + span; t += step) {
        stroke('#22232a', x(t), 20, x(t), h);
        ctx.fillStyle = '#acadb6'; ctx.fillText(time(t), x(t) + 3, 15);
      }
      const { times, masks } = trace;
      let start = 0;
      while (times[start + 1] <= left) start++;
      trace.channels.forEach((pin, n) => {
        const y = 70 + n * 56, bit = 1 << n, signal = result.signals[pin];
        stroke('#22232a', 0, y + 44.5, w, y + 44.5);
        ctx.fillStyle = colors[n]; ctx.fillText(`${n}  ${pin}`, 12, y + 4);
        ctx.fillStyle = '#a1a1aa';
        ctx.fillText(signal.hz ? `${+signal.hz.toPrecision(5)} Hz` : `${signal.edges} edges`, 12, y + 19);
        if (signal.hz) ctx.fillText(`${signal.duty_pct}% high`, 12, y + 33);
        const level = i => y + (masks[i] & bit ? 0 : 29);
        ctx.beginPath(); ctx.strokeStyle = colors[n]; ctx.moveTo(gutter, level(start));
        let i = start + 1;
        for (; i < times.length && times[i] <= left + span; i++) {
          if (!((masks[i] ^ masks[i - 1]) & bit)) continue;
          const at = Math.floor(x(times[i])) + 0.5;
          ctx.lineTo(at, level(i - 1)); ctx.lineTo(at, level(i));
        }
        ctx.lineTo(w, level(i - 1)); ctx.stroke();
      });
      const taken = []; // from where to where there is a label already
      for (const errors of [true, false]) { // they go first, or the START in front of one would cover it
        let prior = gutter;
        for (const e of result.events) {
          const at = x(e.t_ns);
          if (at > w) break;
          if (at < prior || isError(e) !== errors) continue;
          const text = label(e), length = ctx.measureText(text).width + 14;
          if (taken.some(([from, to]) => at < to && at + length + 3 > from)) continue;
          ctx.fillStyle = errors ? '#83313d' : e.type === 'DUMMY' ? '#2c2d35' : '#193946';
          ctx.beginPath(); ctx.roundRect(at, 29, length, 21, 6); ctx.fill();
          ctx.fillStyle = '#fff'; ctx.fillText(text, at + 7, 43);
          prior = at + length + 3;
          taken.push([at, prior]);
        }
      }
      for (const t of cursors) if (x(t) >= gutter) stroke('#fff', x(t), 0, x(t), h);
    }
    const fraction = e => clamp((e.offsetX - gutter) / width(), 0, 1);
    canvas.onwheel = e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.6 : 1 / 1.6, fraction(e)); };
    canvas.onpointerdown = e => {
      if (!result) return;
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, left };
    };
    canvas.onpointermove = e => {
      if (!drag) return;
      left = drag.left - (e.clientX - drag.x) * span / width();
      paint();
    };
    canvas.onpointercancel = () => { drag = null; };
    canvas.onpointerup = e => {
      if (drag && Math.abs(e.clientX - drag.x) < 3) {
        if (cursors.length === 2) cursors = [];
        cursors.push(Math.round(left + span * fraction(e)));
        delta.textContent = cursors.length === 2 ? `Δt ${time(Math.abs(cursors[1] - cursors[0]))}` : `A ${time(cursors[0])}`;
        paint();
      }
      drag = null;
    };
    dialog.append(h('div.logic-tools', protocol, mode, baud, channels, duration, 'ms', arm, save), canvas, eventsBar,
      h('div.logic-tools', button('−', () => zoom(2)), button('+', () => zoom(0.5)), button('Fit', fit), delta, status),
      h('footer', 'Wheel to zoom · Drag to pan · Click twice to measure · Pins: ' + board.bench.pins.join(' ')));
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    dialog.addEventListener('close', () => observer.disconnect());
  });
}
