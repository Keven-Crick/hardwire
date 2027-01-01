// The launch menu: a folder, an agent with its model, and a board.
// It remembers the last choice, so starting another agent takes one click.
import { api } from './api.js';
import { boardFacts, deviceFacts, missingRunners, needs, usbBoards, virtualBoards } from './boards.js';
import { attempt, button, endOf, fill, h, iconButton, openDialog, shortPath } from './dom.js';
import { icon, mark } from './icons.js';
import { startChat } from './live.js';
import { agentById, agentName, choiceName, choices, deviceName, isReady, isVirtual, option, remember, remembered, state, targetName } from './store.js';

// Resolves with true once a chat was started. options.prompt: what the user had written before there was a chat. It goes along as the first message.
export function openLaunch({ prompt, settings } = {}) {
  return new Promise((resolve) => {
    const dialog = openDialog('launch', 'New agent', (sheet, close) => new Launch(sheet, close, prompt, settings, () => resolve(true)));
    dialog.addEventListener('close', () => resolve(false));
  });
}

class Launch {
  constructor(sheet, close, prompt, settings, done) {
    Object.assign(this, { close, prompt, settings, done });
    const last = remembered('launch', {});
    const ready = state.agents.filter(isReady);
    this.folder = last.folder ?? state.recent_folders[0] ?? state.home;
    this.agent = (ready.find((agent) => agent.id === last.agent) ?? ready[0] ?? state.agents[0])?.id;
    this.config = last.config ?? {}; // agent id -> { option id: value }
    this.usual = state.target ?? last.target ?? 'sim:pico'; // the board of last time
    this.picked = isVirtual(this.usual) ? null : this.usual; // the one that the user wants. A real one on the stage counts as picked
    this.planned = null; // the virtual one that the wiring plan in the folder is made for

    this.steps = [
      this.step('Folder', () => shortPath(this.folder, state.home), (body) => this.folderStep(body)),
      this.step('Agent', () => [agentName(this.agent), this.chosen('model'), this.chosen('thought_level')].filter(Boolean).join(' · '), (body) => this.agentStep(body)),
      this.step('Board', () => targetName(this.target), (body) => this.boardStep(body)),
    ];
    this.summary = h('p.clip');
    this.go = button('Launch', () => this.launch(), { kind: 'primary', autofocus: true }); // with everything remembered it is one key away
    sheet.append(h('div.sheet-body', this.steps.map((step) => step.element)), h('footer.sheet-foot', this.summary, button('Cancel', close, { kind: 'ghost' }), this.go));
    this.openStep(last.folder ? null : this.steps[0]);
    this.look();
  }

  get target() {
    return this.picked ?? this.planned ?? this.usual;
  }

  // Shows the board that the folder is for. When the chat starts, the server finds it by itself, so nobody has to wait for this.
  async look() {
    const { folder, steps: [, , board] } = this;
    const found = await api.folder(folder).catch(() => null);
    if (folder !== this.folder) return;
    const before = this.target;
    this.planned = found?.target ?? null;
    if (board.isOpen && this.target !== before) this.openStep(board);
    else this.summarize();
  }

  step(title, value, fill) {
    const answer = h('span.clip');
    const head = h('button.step-head', { type: 'button', onclick: () => this.openStep(step.isOpen ? null : step) }, h('span.step-number'), h('b', title), answer, icon('chevron', 14));
    const body = h('div.step-body');
    const step = { element: h('section.step', head, body), head, body, answer, value, fill, isOpen: false };
    return step;
  }

  openStep(wanted) {
    const isInside = this.steps.some((step) => step.body.contains(document.activeElement));
    this.steps.forEach((step, i) => {
      step.isOpen = step === wanted;
      step.element.classList.toggle('open', step.isOpen);
      step.head.ariaExpanded = String(step.isOpen);
      step.head.firstChild.textContent = i + 1;
      step.body.replaceChildren();
      if (step.isOpen) step.fill(step.body);
    });
    this.summarize();
    // What was pressed is gone, so the focus goes to what is chosen in the step that is open now, and after the last one to Launch.
    if (isInside) (wanted?.body.querySelector('[aria-checked="true"], :checked') ?? this.go).focus({ preventScroll: true });
    if (!wanted) return;
    wanted.body.querySelector('.tile:has(:checked)')?.scrollIntoView({ block: 'nearest' });
    for (const part of [wanted.element, wanted.head]) part.scrollIntoView({ block: 'nearest' }); // a small screen may not have room for all of it
  }

  next(after) {
    this.openStep(this.steps[after + 1] ?? null);
  }

  summarize() {
    for (const step of this.steps) step.answer.textContent = step.value();
    const agent = agentById(this.agent);
    this.go.disabled = !agent || !isReady(agent);
    this.summary.textContent = [shortPath(this.folder, state.home), targetName(this.target), agentName(this.agent), this.chosen('model')].filter(Boolean).join(' · ');
  }

  // The name of the chosen model, effort or mode, as the agent calls it.
  chosen(category) {
    const o = option(agentById(this.agent)?.config_options, category);
    return o && choiceName(o, this.config[this.agent]?.[o.id]);
  }

  // ---- Folder ------------------------------------------------------------------------------

  folderStep(body) {
    const path = h('input.field.mono', { value: this.folder, 'aria-label': 'Path of the folder', spellcheck: false, onkeydown: (event) => event.key === 'Enter' && go(path.value) });
    const list = h('div.folders');
    const recent = state.recent_folders.slice(0, 6);
    const go = (to) =>
      attempt(async () => {
        const folder = await api.folder(to);
        this.folder = folder.path;
        this.planned = folder.target;
        path.value = folder.path;
        const isInList = list.contains(document.activeElement);
        fill(
          list,
          folder.parent && h('button', { type: 'button', onclick: () => go(folder.parent) }, icon('up', 15), 'Up'),
          folder.dirs.map((dir) => h('button', { type: 'button', onclick: () => go(dir.path) }, icon('folder', 15), h('span.clip', dir.name))),
          !folder.dirs.length && h('p.aside', 'No folders in here.'),
        );
        if (isInList) list.querySelector('button')?.focus();
        this.summarize();
      });
    const take = (to) => {
      this.folder = to;
      this.look();
      this.next(0);
    };
    const use = button('Use this folder', () => take(path.value.trim() || this.folder));
    const name = h('input.field', { placeholder: 'Name of the new folder', 'aria-label': 'Name of the new folder', hidden: true });
    const make = () =>
      attempt(async () => {
        const { path: made } = await api.makeFolder(this.folder, name.value.trim());
        name.value = '';
        name.hidden = true;
        await go(made);
        use.focus();
      });
    name.addEventListener('keydown', (event) => event.key === 'Enter' && name.value.trim() && make());
    body.append(
      h('div.path-row', path, iconButton('folderPlus', 'New folder in here', () => {
        name.hidden = !name.hidden;
        name.focus();
      })),
      name,
      ...(recent.length ? [h('div.recent', recent.map((folder) => h('button.pill', { type: 'button', title: folder, onclick: () => take(folder) }, endOf(folder))))] : []),
      list,
      h('div.step-foot', h('p.aside', 'The agent starts in this folder. It is not a fence: what else it may touch is up to its own permission mode.'), use),
    );
    go(this.folder);
  }

  // ---- Agent, model, effort, permission mode -------------------------------------------------

  agentStep(body) {
    const agent = agentById(this.agent);
    const pick = (id) => {
      this.agent = id;
      this.openStep(this.steps[1]);
    };
    body.append(
      h(
        'div.agents',
        { role: 'radiogroup', 'aria-label': 'Agent' },
        state.agents.map((a) => h('button.agent-pill', { type: 'button', role: 'radio', ariaChecked: String(a.id === this.agent), dataset: { ready: isReady(a) }, onclick: () => pick(a.id) }, mark(a.id, 14), a.name)),
      ),
    );
    if (!agent) return;
    if (!isReady(agent)) {
      const why = !agent.installed ? (agent.kind === 'local' ? 'does not answer' : agent.install.adapter ? 'needs an adapter' : 'is not installed') : agent.kind === 'api' ? 'needs an API key' : 'is signed out';
      body.append(h('p.aside', icon('info', 14), h('span', `${agent.name} ${why}.`), button('Set it up', () => (this.close(), this.settings('agents', agent.id)))));
      return;
    }
    if (!agent.config_options?.length) body.append(h('p.aside', 'It says which models it has once it runs. You can change the model in the chat at any time.'));
    const models = option(agent.config_options, 'model');
    if (models) body.append(this.modelGrid(models));
    for (const category of ['thought_level', 'mode']) {
      const o = option(agent.config_options, category);
      if (o) body.append(this.pills(o));
    }
    body.append(h('div.step-foot', h('span.space'), button('Use this agent', () => this.next(1))));
  }

  choose(o, value) {
    this.config[this.agent] = { ...this.config[this.agent], [o.id]: value };
    this.summarize();
  }

  modelGrid(o) {
    const now = this.config[this.agent]?.[o.id] ?? o.currentValue;
    const card = (c) =>
      h('label.tile', h('input', { type: 'radio', name: 'model', value: c.value, checked: c.value === now, onchange: () => this.choose(o, c.value) }), h('span', h('b', c.name), c.description && h('small', c.description)), icon('check', 14));
    return finder('Find a model', h('div.tiles', { role: 'radiogroup', 'aria-label': o.name }, choices(o).map(card)));
  }

  pills(o) {
    const now = this.config[this.agent]?.[o.id] ?? o.currentValue;
    const picked = choices(o).find((c) => c.value === now);
    const about = h('p.aside', picked?.description ?? '');
    const pill = (c) => h('label.choice', h('input', { type: 'radio', name: o.id, checked: c.value === now, onchange: () => ((about.textContent = c.description ?? ''), this.choose(o, c.value)) }), c.name);
    return h('fieldset.choices', h('legend', o.name), h('div', choices(o).map(pill)), about);
  }

  // ---- Board -------------------------------------------------------------------------------

  boardStep(body) {
    const tile = (target, name, facts, live) =>
      h('label.tile', h('input', { type: 'radio', name: 'target', checked: this.target === target, onchange: () => ((this.picked = target), this.summarize()) }), h('span', h('b', h('i.dot', { dataset: { state: live ? 'ready' : 'off' } }), name), h('small', facts)), icon('check', 14));
    const usb = usbBoards();
    body.append(
      h('h3', 'On USB'),
      usb.length ? h('div.tiles', usb.map((device) => tile(device.id, deviceName(device), deviceFacts(device), true))) : h('p.aside', icon('usb', 14), h('span', 'Plug in a board and it appears here.')),
      h('h3', 'Virtual'),
      finder('Find a board', h('div.tiles', virtualBoards().filter((board) => board.sim.available).map((board) => tile(`sim:${board.id}`, board.name, boardFacts(board), false)))),
      ...missingRunners().map(needs),
      h('div.step-foot', h('span.space'), button('Use this board', () => this.next(2))),
    );
  }

  // ---- Launch ------------------------------------------------------------------------------

  launch() {
    return attempt(async () => {
      this.go.disabled = true;
      this.go.textContent = 'Starting…';
      try {
        const known = agentById(this.agent).config_options ?? [];
        const config = Object.fromEntries(Object.entries(this.config[this.agent] ?? {}).filter(([id]) => known.some((o) => o.id === id)));
        await startChat({ cwd: this.folder, agent: this.agent, target: this.picked, fallback: this.usual, config, prompt: this.prompt });
        remember('launch', { folder: this.folder, agent: this.agent, config: this.config, target: this.target });
        this.done();
        this.close();
      } finally {
        this.go.disabled = false;
        this.go.textContent = 'Launch';
      }
    });
  }
}

// More tiles than one takes in at a glance get a field that narrows them down. Enter there picks the first one.
function finder(label, grid) {
  if (grid.children.length <= 8) return grid;
  const find = h('input.field', {
    type: 'search',
    placeholder: label,
    'aria-label': label,
    oninput: () => {
      for (const tile of grid.children) tile.hidden = !tile.textContent.toLowerCase().includes(find.value.toLowerCase());
    },
    onkeydown: (event) => event.key === 'Enter' && grid.querySelector('.tile:not([hidden]) input')?.click(),
  });
  return h('div.finder', find, grid);
}
