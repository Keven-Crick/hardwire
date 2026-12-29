// A real board on USB: what it is, what can be done with it, and how the running job is going.
import { api } from './api.js';
import { buildAndRun, canBuild, deviceFacts, pickImage } from './boards.js';
import { attempt, button, h, iconButton, openDialog, openMenu } from './dom.js';
import { icon } from './icons.js';
import { DOING, JobView } from './job-view.js';
import { logFor, send } from './live.js';
import { boardById, chipName, deviceById, deviceName, remember, remembered, state } from './store.js';

const SPEEDS = [9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600, 1500000, 2000000];

export class UsbView {
  element = h('div.usb');

  constructor(ask) {
    this.job = new JobView(ask);
  }

  // Draws the board with this id, or an invitation to plug one in, and draws it again only if something about it has changed.
  update(id) {
    const device = deviceById(id);
    const job = device && state.jobs.findLast((j) => j.device === id || (j.verb === 'build' && j.by === 'user' && j.session === state.session && j.state !== 'done'));
    const key = JSON.stringify([id, device, state.session, state.boards.length, job?.id, job?.state]);
    if (key !== this.key) {
      this.key = key;
      this.element.replaceChildren(...(device ? this.board(device, job) : [nothing(id)]));
    }
    this.job.show(job ?? null);
  }

  board(device, job) {
    const isBusy = job?.state === 'running' || !!device.busy;
    const run = (verb, args = {}) => attempt(() => api.run(verb, { device: device.id, ...args }));
    const more = iconButton('more', 'More', () =>
      openMenu(more, [
        { label: 'Restart into the boot loader', icon: icon('power', 14), disabled: isBusy, pick: () => run('reset', { into: 'bootloader' }) },
        { label: 'Ask the chip what it is', detail: 'This can restart the board', icon: icon('scan', 14), disabled: isBusy, pick: () => run('probe') },
        { label: 'Say which board it is…', icon: icon('tag', 14), pick: () => chooseBoard(more, device) },
        { label: 'Erase…', icon: icon('eraser', 14), danger: true, disabled: isBusy, pick: () => confirmErase(device, () => run('erase')) },
      ], { align: 'end' }),
    );
    const isUnsure = device.confidence === 'guess' || device.confidence === 'none';
    const ask = !device.board && device.port && button('Ask the chip', () => run('probe'), { kind: 'tonal', disabled: isBusy });
    const which = button(device.board ? 'Change' : 'Choose the board', () => chooseBoard(which, device), { kind: device.board || ask ? 'ghost' : 'tonal' });
    return [
      h(
        'header.usb-head',
        h('span.usb-icon', icon(device.mode === 'bootloader' ? 'zap' : 'cpu', 22)),
        h('div', h('h2', deviceName(device)), h('p.mono', [deviceFacts(device), `${device.vid}:${device.pid}`].join(' · '))),
        h('span.pill', { dataset: { state: isBusy ? 'warn' : 'ok' } }, isBusy ? (DOING[job?.verb ?? device.busy] ?? 'Busy') : device.mode === 'bootloader' ? 'Boot loader' : 'Connected'),
      ),
      isUnsure && h('div.aside', icon('info', 14), h('span', device.board ? `Going by its USB adapter, this is probably a ${boardById(device.board)?.name}.` : 'Its USB adapter doesn’t say which board this is.'), ask, which),
      h(
        'div.usb-actions',
        canBuild() && button('Build and flash', () => attempt(() => buildAndRun(device.id)), { kind: 'primary', name: 'zap', disabled: isBusy || !device.board }),
        button('Flash a file', () => pickImage(device.id), { name: 'upload', disabled: isBusy || !device.board }),
        button('Restart', () => run('reset'), { name: 'reset', disabled: isBusy }),
        more,
      ),
      this.job.element,
    ].filter(Boolean);
  }
}

const nothing = (id) =>
  h(
    'div.empty',
    icon(id ? 'unplug' : 'usb', 28),
    h('strong', id ? 'This board is not plugged in' : 'Plug in a board'),
    h('p', 'Connect it with a USB cable that carries data. It appears here within a second or two.'),
    h('p', 'Nothing happens? Hold its BOOT or BOOTSEL button while you plug it in.'),
  );

// What the USB id suggests comes first.
function chooseBoard(anchor, device) {
  const item = (board) => ({ label: board.name, detail: chipName(board.chip), selected: board.id === device.board, pick: () => attempt(() => api.nameDevice(device.id, board.id)) });
  const likely = device.candidates.map(boardById).filter(Boolean);
  const others = state.boards.filter((board) => !device.candidates.includes(board.id));
  openMenu(anchor, [...(likely.length ? [{ heading: 'Likely' }, ...likely.map(item), { heading: 'All boards' }] : []), ...others.map(item)], { filter: 'Find a board', align: 'end' });
}

function confirmErase(device, erase) {
  openDialog('small', `Erase ${deviceName(device)}?`, (sheet, close) => {
    const go = () => {
      close();
      erase();
    };
    sheet.append(
      h('div.sheet-body', h('p', 'This wipes its whole flash memory: the program, and settings such as Wi-Fi passwords.')),
      h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost', autofocus: true }), button('Erase', go, { kind: 'danger' })),
    );
  });
}

// ---- Its serial port -----------------------------------------------------------------------

// What the serial view needs to show this board.
export function serialOf(device) {
  const { open, baud } = device.serial;
  const isTaken = !open && !!device.busy; // opening the port can restart a board, also in the middle of being flashed
  const connect = (speed) => {
    remember(`port.${device.id}`, { speed });
    send({ op: 'serial_open', device: device.id, baud: speed });
  };
  const wanted = remembered(`port.${device.id}`, null)?.speed ?? (open ? baud : state.settings.baud);
  const speed = h('select.field.speed', { 'aria-label': 'Speed in baud', disabled: isTaken, onchange: () => connect(+speed.value) }, [...new Set([...SPEEDS, wanted])].sort((a, b) => a - b).map((n) => h('option', { value: n, selected: n === (open ? baud : wanted) }, `${n} baud`)));
  const toggle = button(open ? 'Disconnect' : 'Connect', () => {
    if (!open) return connect(+speed.value);
    remember(`port.${device.id}`, null);
    send({ op: 'serial_close', device: device.id });
  }, { disabled: isTaken });
  const write = (bytes) => {
    if (open) return send({ op: 'serial', device: device.id, data: bytes.toBase64() });
    if (!isTaken) connect(+speed.value);
    return false;
  };
  return { log: logFor(device.id), status: device.port && h('span.port', speed, toggle), write: device.port && write };
}

// A port that was open last time opens again by itself, also after the board was unplugged or flashed.
export function reopen(device) {
  const last = remembered(`port.${device.id}`, null);
  if (last && device.port && !device.serial.open && !device.busy) send({ op: 'serial_open', device: device.id, baud: last.speed });
}
