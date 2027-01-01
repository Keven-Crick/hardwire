// The Virtual Screen tab: the board this chat works on, with its serial output below. The board is one of three:
// a chip emulated in this page, one emulated on the server (QEMU, Renode), or a real one on USB.
import { api } from './api.js';
import { BenchView } from './bench-view.js';
import { buildAndRun, canBuild, needs, openBoardMenu, pickImage, RUNNERS, usbBoards, useImage, virtualBoards } from './boards.js';
import { attempt, bytes, dot, h, iconButton, keep, openMenu, segmented, takeDrops, write } from './dom.js';
import { gutter } from './gutter.js';
import { icon } from './icons.js';
import { JobView } from './job-view.js';
import { boardFor, chooseTarget, logFor, plannedBoard, runsHere, send } from './live.js';
import { openLogic } from './logic-view.js';
import { SerialView } from './serial-view.js';
import { boardById, chipName, currentSession, deviceById, isVirtual, remembered, set, state, targetName, watch } from './store.js';
import { reopen, serialOf, UsbView } from './usb-view.js';

export class ScreenPane {
  board = null; // the VirtualBoard on show, if its chip runs in this page
  visible = false; // is this tab open
  needed = false; // must the chip run

  // ask(text) puts a text into the message box. onplan() hears that the board has other parts now.
  constructor(ask, onplan) {
    this.onplan = onplan;
    this.kind = segmented('Kind of board', [['virtual', 'Virtual'], ['usb', 'USB']], (kind) => this.chooseKind(kind));
    this.name = h('button.board-name', { type: 'button', 'aria-haspopup': 'menu', onclick: () => openBoardMenu(this.name) });
    this.pause = iconButton('pause', 'Pause', () => this.board.setPaused(!this.board.paused));
    this.reset = iconButton('reset', 'Restart the program', () => this.restart());
    this.make = iconButton('wrench', 'Build this project and run it', () => attempt(() => buildAndRun(state.target)));
    this.job = new JobView(ask);
    this.firmware = h('button.firmware', { type: 'button', 'aria-haspopup': 'menu', onclick: () => this.firmwareMenu() });
    this.speed = h('span.speed-note');
    this.faultText = h('p');
    this.fault = h('div.fault', { role: 'alert', hidden: true }, icon('warn', 16), this.faultText);
    this.wrong = h('div'); // the same for what is wrong with the circuit. The program goes on
    this.sags = h('div.sags'); // how far its supplies sag just now
    this.bench = new BenchView();
    this.usb = new UsbView(ask);
    this.remote = h('div.remote');
    this.stage = h('div.stage', { style: { '--stage': `${remembered('stage', 68)}%` } });
    this.serial = new SerialView(ask, () => this.wake());
    this.empty = h('button.strip-button', { type: 'button', 'aria-pressed': 'false', title: 'Hide demo parts and run only the board itself', onclick: () => this.board?.setEmpty(!this.board.empty) }, 'Empty board');
    this.logic = h('button.strip-button', { type: 'button', onclick: () => openLogic(this.board) }, 'Logic');
    this.strip = h('div.screen-strip', this.firmware, this.speed, h('span.strip-actions', this.empty, this.logic));
    this.element = h('div.screen', h('header.screen-head', this.kind, this.name, h('span.space'), this.make, this.pause, this.reset), this.strip, this.job.element, this.fault, this.wrong, this.sags, this.stage, gutter({ across: true, name: 'stage', label: 'Height of the board', start: 68, apply: (share) => this.stage.style.setProperty('--stage', `${share}%`) }), this.serial.element);
    takeDrops(this.element, h('div.drop', icon('zap', 20), 'Drop firmware to run it'), ([file]) => attempt(() => useImage(state.target, file)));
    watch('online target session boards devices jobs sims', () => this.update());
    watch('devices', () => usbBoards().forEach(reopen));
  }

  // ---- What is on show ---------------------------------------------------------------------

  // Who looks at the other tab and comes back has picked nothing. So the chat keeps its board if that is of this kind.
  chooseKind(kind) {
    const own = currentSession()?.target ?? state.target;
    if (kind === 'usb') return chooseTarget((usbBoards().find(({ id }) => id === own) ?? usbBoards()[0])?.id ?? null);
    if (isVirtual(own)) return set({ target: own });
    const last = remembered('virtual', 'pico');
    chooseTarget(`sim:${plannedBoard() ?? (virtualBoards().some((board) => board.id === last && board.sim.available) ? last : 'pico')}`);
  }

  update() {
    if (state.online === null) return; // which chat and board to show isn't known yet
    const { target, session } = state;
    const here = runsHere(target);
    this.kind.select(isVirtual(target) ? 'virtual' : 'usb');
    const name = target ? targetName(target) : 'No board yet';
    keep(this.name, name, () => [h('span.clip', name), icon('down', 14)]);
    this.strip.hidden = !isVirtual(target);
    this.empty.hidden = !here;
    this.logic.hidden = !here;
    this.make.hidden = !isVirtual(target) || !canBuild(); // a real board has buttons of its own
    // What the user builds for a virtual board. What an agent does shows in its chat.
    const job = isVirtual(target) && state.jobs.findLast((j) => ['build', 'flash'].includes(j.verb) && j.session === session);
    const shown = job && job.by === 'user' && ['running', 'failed'].includes(job.state) ? job : null;
    this.job.show(shown);
    this.failure = shown?.error?.message;
    this.make.disabled = !!job && job.state === 'running';

    const board = here ? boardFor(session, target) : null;
    if (board !== this.board) this.swap(board);
    if (board) {
      this.put(this.bench.element);
      return this.updateHere();
    }
    this.pause.hidden = true;
    this.fault.hidden = this.wrong.hidden = this.sags.hidden = true;
    this.reset.hidden = !isVirtual(target);
    if (isVirtual(target)) this.updateRemote(target);
    else this.usb.update(target);
    this.put(isVirtual(target) ? this.remote : this.usb.element);

    const device = deviceById(target);
    const key = isVirtual(target) ? `${session} ${target}` : JSON.stringify([target, device?.serial, device?.port, device?.busy, !!device]);
    if (this.serialKey === key) return;
    this.serialKey = key;
    if (isVirtual(target)) this.serial.open({ log: logFor(target, session), write: (data) => send({ op: 'serial', device: target, session, data: data.toBase64() }) });
    else if (device) this.serial.open(serialOf(device));
    this.serial.element.hidden = !isVirtual(target) && !device?.port;
  }

  // Putting an element where it already is would let go of a button that someone holds down.
  put(element) {
    if (this.stage.firstChild !== element) this.stage.replaceChildren(element);
  }

  swap(board) {
    if (this.board) {
      this.board.onchange = this.board.onpaint = () => {};
      this.board.keep({ visible: false });
      if (this.board.panel) this.board.panel.element.hidden = true;
    }
    this.board = board;
    this.serialKey = null;
    this.bench.open(board);
    this.onplan();
    if (!board) return;
    let { plan } = board;
    board.onpaint = () => this.wake();
    board.onchange = () => {
      this.bench.update();
      this.updateHere();
      this.wake();
      if (plan === board.plan) return;
      ({ plan } = board);
      this.onplan();
    };
    this.serial.element.hidden = false;
    this.serial.open({ log: board.log, write: (data) => board.write(data) });
    board.keep({ visible: this.needed });
    if (!board.firmware && !board.fault) attempt(() => board.start());
  }

  updateHere() {
    const { board } = this;
    if (board.panel) board.panel.element.hidden = !this.visible; // every ESP32 board has one for its radio, also those that only agents use
    this.pause.hidden = this.reset.hidden = false;
    this.pause.title = this.pause.ariaLabel = board.paused ? 'Go on' : 'Pause';
    keep(this.pause, board.paused, () => icon(board.paused ? 'play' : 'pause'));
    this.pause.disabled = !board.firmware || !!board.fault;
    this.reset.disabled = !board.firmware;
    this.empty.hidden = !board.bench.parts.length;
    this.empty.disabled = board.fits;
    this.empty.ariaPressed = String(board.empty && !board.fits);
    this.empty.title = board.fits ? 'Using wiring.json' : board.empty ? 'Show standard bench parts' : 'Hide demo parts and run only the board itself';
    this.showFirmware(board.firmware?.name ?? (board.coming ? 'Loading…' : 'Load firmware'), board.firmware && bytes(board.firmware.size));
    this.paintSpeed();

    this.fault.hidden = !board.fault || board.fault === this.failure; // else the same sentence would stand there twice
    write(this.faultText, board.fault ?? '');
    this.wrong.hidden = this.sags.hidden = false;
    this.paintSags();
    keep(this.wrong, board.wrong, () => board.wrong.map((text) => h('div.fault', { role: 'alert' }, icon('warn', 16), h('p', text))));
  }

  showFirmware(name, size) {
    keep(this.firmware, [name, size], () => [icon('code', 14), h('span.clip', name), size && h('small', size), icon('down', 13)]);
  }

  // mark: the state of the dot
  showState(mark, text, why = '') {
    keep(this.speed, [mark, text], () => [dot(mark), text]);
    if (this.speed.title !== why) this.speed.title = why;
  }

  paintSpeed() {
    const { fault, paused, firmware, coming, tick } = this.board;
    if (fault) return this.showState('failed', 'Stopped');
    if (paused) return this.showState('attention', 'Paused');
    if (!tick?.hz) return this.showState('off', firmware || coming ? 'Starting' : 'No firmware yet');
    const isSlow = tick.pace < 0.93;
    this.showState('ready', `${+(tick.hz / 1e6).toFixed(1)} MHz${isSlow ? `, ${Math.round(tick.pace * 100)}% speed` : ''}`, isSlow ? 'This computer can’t keep up, so the chip runs slower than a real one. What it does is the same.' : '');
  }

  // One line for each supply that has sagged since the program was loaded. It stays, so that nothing jumps when a motor starts again. The warning above says why.
  paintSags() {
    const all = Object.entries(this.board.signals.supplies);
    keep(this.sags, all.map(([net]) => net), () => all.map(([net]) => h('div.sag', h('span.mono', net), h('div.meter', h('i')), h('small'))));
    all.forEach(([, { full, share, v }], i) => {
      const row = this.sags.children[i];
      const [, { firstChild: bar }, words] = row.children;
      row.dataset.state = share === 1 ? 'full' : 'low';
      bar.style.width = `${share * 100}%`;
      write(words, share === 1 ? `${full} V` : v === null ? `less than ${full} V, estimated` : `~${+v.toPrecision(2)} of ${full} V, estimated`);
    });
  }

  restart() {
    if (this.board) this.board.reset();
    else attempt(() => api.run('reset', { device: state.target }));
  }

  // A board that the server runs in QEMU or Renode. They have no pins and no display, so there are only its state and what it prints.
  updateRemote(target) {
    const id = target.slice(4);
    const { name = id, chip, sim } = boardById(id) ?? {};
    const { running, artifact, error } = state.sims[`${state.session} ${target}`] ?? {};
    const runner = RUNNERS[sim?.runner];
    this.reset.disabled = !artifact; // one that has ended can start again
    this.showFirmware('Load firmware');
    this.showState(error ? 'failed' : running ? 'ready' : 'off', error ? 'Stopped' : running ? `Runs in ${runner}` : 'Off');
    keep(this.remote, [id, sim, running, error], () =>
      h(
        'div.empty',
        icon('screen', 28),
        h('strong', error ? 'It has stopped' : `Virtual ${name}`),
        !sim
          ? h('p', 'Hardwire doesn’t know this board any more. Choose another one above.')
          : !sim.available
            ? needs({ name: runner, get: sim.get, chips: chipName(chip) })
            : h('p', error ?? `${running ? `Your program runs in ${runner}` : `Load firmware and it runs here, in ${runner}`}. What it prints is in the monitor below. This virtual board has no pins and no screen.`),
      ),
    );
  }

  firmwareMenu() {
    const { target } = state;
    const demos = this.board?.bench.demos ?? [];
    openMenu(this.firmware, [
      { label: 'Open a file…', detail: this.board?.bench.files.join(', '), icon: icon('upload', 14), pick: () => pickImage(target) },
      demos.length && { heading: 'Demos' },
      ...demos.map((demo) => ({ label: demo.title, detail: demo.name, icon: icon('play', 14), selected: this.board.demo === demo, pick: () => attempt(() => this.board.load(demo)) })),
    ].filter(Boolean));
  }

  // ---- Drawing -----------------------------------------------------------------------------

  // The 3D view shows the same virtual board, so the chip also runs while only that one is open.
  show(visible, needed) {
    this.visible = visible;
    this.needed = needed;
    this.bench.seen = visible;
    this.board?.keep({ visible: needed });
    this.wake();
  }

  live() {
    return this.board?.live() ?? null;
  }

  // There is something new to draw. A board that is at rest costs nothing.
  wake() {
    if (!this.visible) return;
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      if (this.board) {
        this.bench.paint();
        this.paintSpeed();
        this.paintSags();
      }
      if (this.serial.paint()) this.wake();
    });
  }
}
