// The right column: 3D Wiring, Virtual Screen, Build Guide and Hardware Explorer, one at a time. Tabs that were opened
// once stay alive in the background, so nothing starts over when you come back.
import { api } from './api.js';
import { useImage } from './boards.js';
import { CIRCUITS, isCircuit, takeCircuit } from './circuit-import.js';
import { attempt, button, dot, h, iconButton, takeDrops } from './dom.js';
import { icon } from './icons.js';
import { onMessage } from './live.js';
import { ScreenPane } from './screen.js';
import { currentSession, remember, remembered, state, watch } from './store.js';

// Three of the tabs are modules of their own, <file>.js with css/<file>.css, loaded when their tab first opens. Each exports a
// function that mounts it: mount(element, host) -> view. A view has set(), show() and, for the two that share the wiring,
// highlight(). reveal() opens something in it, such as a parts list.
const TABS = {
  wiring: { name: '3D Wiring', short: 'Wiring', icon: 'cube', file: 'workbench3d', mount: 'mountWiring3D' },
  screen: { name: 'Virtual Screen', short: 'Screen', icon: 'screen' },
  guide: { name: 'Build Guide', short: 'Guide', icon: 'guide', file: 'build_guide', mount: 'mountBuildGuide' },
  parts: { name: 'Hardware Explorer', short: 'Parts', icon: 'parts', file: 'explorer', mount: 'mountHardwareExplorer' },
};

// Resolves once the styles apply, so nothing shows without them.
function loadStyles(file) {
  const href = `/static/css/${file}.css`;
  if (document.querySelector(`link[href="${href}"]`)) return null;
  return new Promise((resolve, reject) => {
    const link = h('link', { rel: 'stylesheet', href, onload: resolve, onerror: () => (link.remove(), reject(new Error(`${href} did not load.`))) });
    document.head.append(link);
  });
}

export class Workbench {
  open = null;
  views = {}; // what each opened tab returned
  told = new WeakMap(); // view -> what it was told last
  picked = null; // the wire or part that is marked in the 3D view and in the guide
  known = {}; // chat id -> its last wiring, to notice a change
  wanted = {}; // tab -> what to open in it as soon as it is there

  // actions: { ask(text, attachments), front(tab), widen(), close() }
  constructor(actions) {
    this.actions = actions;
    this.isLive = false;
    this.screen = new ScreenPane(actions.ask, () => this.update());
    this.tabs = {};
    this.panes = {};
    for (const [id, tab] of Object.entries(TABS)) {
      this.tabs[id] = h('button.tab', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `pane-${id}`, onclick: () => this.show(id) }, icon(tab.icon, 15), h('span.long', tab.name), h('span.short', tab.short));
      this.panes[id] = h('section.pane', { id: `pane-${id}`, role: 'tabpanel', 'aria-label': tab.name, inert: true });
    }
    this.panes.screen.append(this.screen.element);
    this.takeDrops('screen', 'Drop firmware to run it, or a schematic to build it');
    this.picker = h('input', { type: 'file', multiple: true, hidden: true, accept: CIRCUITS, onchange: () => this.take([...this.picker.files]) });
    this.wide = iconButton('maximize', 'Use the whole width', actions.widen);
    this.element = h(
      'section.work',
      { 'aria-label': 'Workbench' },
      h('header.work-head', h('div.segmented', { role: 'tablist', 'aria-label': 'Workbench', onkeydown: (event) => this.arrow(event) }, Object.values(this.tabs)), h('span', this.picker, iconButton('upload', 'Import a schematic, a photo or a drawing', () => this.picker.click()), this.wide, iconButton('x', 'Hide the workbench', actions.close))),
      h('div.panes', Object.values(this.panes)),
    );
    this.show(remembered('tab', 'screen'));
    watch('session sessions wirings', () => this.update());
    onMessage('wiring', ({ session, wiring }) => {
      const text = JSON.stringify(wiring);
      if (session === state.session && session in this.known && this.known[session] !== text) this.mark('wiring');
      this.known[session] = text;
    });
    onMessage('sim', ({ session, op }) => session === state.session && op === 'load' && this.mark('screen'));
    document.addEventListener('visibilitychange', () => this.tell());
  }

  show(id) {
    this.open = id in TABS ? id : 'screen';
    remember('tab', this.open);
    for (const [other, pane] of Object.entries(this.panes)) {
      pane.inert = other !== this.open;
      this.tabs[other].ariaSelected = String(other === this.open);
      this.tabs[other].tabIndex = other === this.open ? 0 : -1;
    }
    this.mark(this.open, false);
    if (!this.views[this.open] && TABS[this.open].file) this.mount(this.open);
    this.tell();
  }

  arrow(event) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    const ids = Object.keys(TABS);
    const next = ids[(ids.indexOf(this.open) + step + ids.length) % ids.length];
    this.show(next);
    this.tabs[next].focus();
  }

  // A dot on a tab says that something happened there while another one was open.
  mark(id, on = id !== this.open) {
    const tab = this.tabs[id];
    tab.querySelector('.dot')?.remove();
    if (on) tab.append(dot('ready'));
    this.onmark?.(id, on);
  }

  // ---- Files -------------------------------------------------------------------------------

  // The Hardware Explorer has a place of its own for them: a photo there is one of a part.
  takeDrops(id, hint) {
    takeDrops(this.panes[id], h('div.drop', icon('upload', 20), hint), (files) => this.take(files));
  }

  take(files) {
    const actions = { ask: this.actions.ask, open: (tab, item) => this.bring(tab, item) };
    this.picker.value = ''; // so that the same file can be picked again
    return attempt(() => (this.open === 'screen' && !files.some(isCircuit) ? useImage(state.target, files[0]) : takeCircuit(files, actions)));
  }

  // item: what to open in it, such as a parts list or a step of the build
  bring(tab, item) {
    this.show(tab);
    this.actions.front(tab);
    this.wanted[tab] = item;
    this.reveal(tab);
  }

  // ---- Modules -----------------------------------------------------------------------------

  async mount(id) {
    const pane = this.panes[id];
    this.views[id] = {}; // on its way
    try {
      const { file, mount } = TABS[id];
      const [module] = await Promise.all([import(`../${file}.js`), loadStyles(file)]);
      const root = h('div.module');
      pane.replaceChildren(root);
      this.views[id] = module[mount](root, this.hostFor(id));
      this.update();
      this.views[id].highlight?.(this.picked); // it may have been picked before this tab was there
      this.tell();
      this.reveal(id);
      if (id !== 'parts') this.takeDrops(id, 'Drop a schematic, a photo, a drawing or a shared guide');
    } catch (error) {
      console.error(error);
      delete this.views[id];
      pane.replaceChildren(h('div.empty', icon('warn', 26), h('strong', `${TABS[id].name} could not start`), h('p', error.message), button('Try again', () => this.mount(id))));
    }
  }

  // What a tab may use of the page.
  hostFor(id) {
    return {
      attach: api.attach,
      run: api.run,
      count: api.count,
      on: onMessage,
      select: (item) => this.highlight(item, id),
      open: (tab, item) => this.bring(tab, item),
      ask: this.actions.ask,
      share: (build) => attempt(async () => (await import('./share.js')).openShare(build)),
      live: () => (this.isLive ? this.screen.live() : null),
      // Moves a control of the virtual board: true or false for a button, a number for a knob or a sensor.
      set: (part, value) => this.isLive && this.screen.board.parts.has(part) && this.screen.board.set(part, value),
      // A finger on the picture of a display, from 0 to 1 across and down. touch(part, null) lifts it.
      touch: (part, x, y) => {
        const it = this.isLive && this.screen.board.partFor(part);
        if (it) this.screen.board.touch(it.id, x === null ? null : [x, y]);
      },
    };
  }

  reveal(id) {
    if (!this.wanted[id] || !this.views[id]?.reveal) return;
    this.views[id].reveal(this.wanted[id]);
    delete this.wanted[id];
  }

  // A wire picked in the 3D view lights up in the guide, and the other way round.
  highlight(item, from) {
    this.picked = item;
    for (const id of ['wiring', 'guide']) if (id !== from) this.views[id]?.highlight?.(item);
  }

  // Until a chat has a wiring plan, the demo on its virtual board shows what one looks like.
  update() {
    const session = currentSession();
    if (session?.id !== this.session) [this.session, this.picked] = [session?.id, null];
    const { board } = this.screen;
    const { wiring = null, problems = [], path = null } = state.wirings[state.session] ?? {};
    const demo = !wiring && !problems.length && board?.demo ? board.plan : null;
    const shown = wiring ?? demo ?? (problems.length ? board?.wired : null);
    this.isLive = !!shown && JSON.stringify(shown) === JSON.stringify(board?.plan); // is the virtual board wired like that
    const now = { session, wiring: wiring ?? demo, problems, path, example: !!demo };
    const about = JSON.stringify([session?.id, now.wiring, problems, path, now.example]);
    for (const view of Object.values(this.views)) {
      if (this.told.get(view) === about) continue; // agents at work change something all the time, and most of it doesn't concern a tab
      this.told.set(view, about);
      view.set?.(now);
    }
  }

  // A tab that can't be seen should not draw.
  tell() {
    const seen = !document.hidden && !this.hidden;
    for (const [id, view] of Object.entries(this.views)) view.show?.(seen && id === this.open);
    this.screen.show(seen && this.open === 'screen', seen && (this.open === 'screen' || this.open === 'wiring'));
  }

  // On a phone, and with the workbench closed, none of the tabs can be seen.
  setHidden(hidden) {
    this.hidden = hidden;
    this.tell();
  }
}
