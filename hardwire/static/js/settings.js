// Settings. The rows of the agents are drawn from what each agent program reports about itself; the page holds no
// tokens and never sees a key again after it was saved.
import { exactness, FILAMENTS, NOZZLES, PRINTERS, REGIONS, TOOLS, wallFor } from '../bench.js';
import { api } from './api.js';
import { boardFacts } from './boards.js';
import { attempt, button, copyButton, dot, fill, h, howToGet, keep, openDialog, refill, segmented } from './dom.js';
import { icon, mark } from './icons.js';
import { remember, remembered, set, state, watch } from './store.js';
import { leave, lookForUpdate } from './updates.js';
import { browserVoices, KINDS } from './voice.js';

const SECTIONS = [
  ['agents', 'Agents', 'key'],
  ['bench', 'My Bench', 'wrench'],
  ['boards', 'Boards and tools', 'cpu'],
  ['voice', 'Voice', 'call'],
  ['preferences', 'Preferences', 'sliders'],
  ['about', 'About', 'info'],
];

// Opens on a section, and if you like with one agent in view.
export function openSettings(section = 'agents', agent) {
  const dialog = openDialog('settings', 'Settings', (sheet) => {
    const page = h('div.sheet-body.settings-page', { tabIndex: -1 });
    const tabs = SECTIONS.map(([id, name, glyph]) => h('button', { type: 'button', value: id, onclick: () => show(id) }, icon(glyph, 15), name));
    let stop = () => {};
    const show = (id) => {
      stop();
      stop = PAGES[id](page) ?? (() => {});
      page.scrollTop = 0;
      for (const tab of tabs) tab.ariaCurrent = tab.value === id ? 'page' : 'false';
      tabs.find((tab) => tab.value === id).scrollIntoView({ block: 'nearest', inline: 'nearest' }); // on a phone they are in one row
    };
    sheet.append(h('div.settings-body', h('nav.settings-nav', { 'aria-label': 'Sections' }, tabs), page));
    sheet.addEventListener('close', () => stop());
    show(section);
  });
  // Not before it is open, or there is nothing to scroll
  dialog.querySelector('.settings-nav [aria-current="page"]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (agent) dialog.querySelector(`[data-agent="${agent}"]`)?.scrollIntoView({ block: 'center' });
}

const head = (title, about) => h('header.settings-head', h('h3', title), about && h('p', about));
const setting = (title, about, ...controls) => h('div.setting', h('div', h('b', title), about && h('p', about)), controls.length > 0 && h('div.setting-end', controls));
const pick = (label, options, value, onpick) => h('select.field', { 'aria-label': label, onchange: (event) => onpick(event.target.value) }, options.map(([v, name]) => h('option', { value: v, selected: String(v) === String(value) }, name)));
const pill = (mood, word) => h('span.pill', { dataset: { state: mood } }, word);

// Changes some of the server's settings. That counts at once, and goes back if the server says no. One change is sent after the other: at the same time, an older one could
// arrive last and undo a newer one.
let sent = Promise.resolve();
async function save(change) {
  const before = state.settings;
  set({ settings: { ...before, ...change } });
  const answer = (sent = sent.then(() => attempt(() => api.saveSettings(change))));
  const settings = (await answer) ?? before;
  if (answer === sent) set({ settings }); // else the answer to a later one has this change in it, too
}
// A switch for one of them
const toggle = (name, label) => h('input.switch', { type: 'checkbox', role: 'switch', checked: state.settings[name], 'aria-label': label, onchange: async ({ target }) => (await save({ [name]: target.checked }), (target.checked = state.settings[name])) });

// ---- Agents --------------------------------------------------------------------------------

const GROUPS = [
  ['cli', 'Programs on this computer', 'If you use one of these already, it works here with the same sign-in.'],
  ['api', 'API keys', 'You pay the provider for what you use. Google and OpenRouter also have models that cost nothing. A key is stored on this computer, readable only by you.'],
  ['local', 'Local models', 'Any server that speaks the OpenAI API, such as Ollama or LM Studio.'],
];

function agentsPage(page) {
  const rows = new Map();
  fill(
    page,
    GROUPS.map(([kind, title, about]) => {
      const agents = state.agents.filter((agent) => agent.kind === kind);
      return agents.length > 0 && h('section', head(title, about), h('div.settings-rows', agents.map((agent) => (rows.set(agent.id, new AgentRow(agent)), rows.get(agent.id).element))));
    }),
    h('p.fine', "Hardwire runs locally and connects to whatever CLI tools, API keys, or local models you configure on your own machine; using a provider's CLI vs API key is your choice under that provider's terms."),
  );
  // You may have installed or started one just now. So look again whenever you come back to this page.
  const look = () => state.agents.filter((agent) => !agent.installed).forEach((agent) => attempt(() => api.checkAgent(agent.id)));
  look();
  addEventListener('focus', look);
  const stop = watch('agents logins', () => state.agents.forEach((agent) => rows.get(agent.id)?.update(agent)));
  return () => {
    removeEventListener('focus', look);
    stop();
  };
}

class AgentRow {
  form = null; // 'key', 'path', 'url', 'login' or 'logout' while that is open

  constructor(agent) {
    this.element = h('div.agent-setting', { dataset: { agent: agent.id } });
    this.update(agent);
  }

  // A row is drawn again only if its own agent changed, so an update of another one can't empty a field you are typing in.
  update(agent) {
    const login = state.logins[agent.id];
    const key = JSON.stringify([agent, login]);
    if (key === this.key) return;
    this.key = key;
    this.agent = agent;
    if (this.form === 'login' ? agent.auth?.state === 'authenticated' : this.form === 'install' && agent.installed) this.form = null; // done
    this.draw();
  }

  toggle(form) {
    this.form = this.form === form ? null : form;
    this.draw();
    this.element.querySelector('input')?.focus();
  }

  draw() {
    const { agent } = this;
    const [mood, word] = this.status();
    const facts = [agent.version && `Version ${agent.version}`, agent.path, agent.base_url].filter(Boolean).join(' · ');
    const accounts = (agent.auth?.accounts ?? []).map((account) => account.label).filter(Boolean).join(', ');
    const isInDrawer = !!this.element.querySelector('.drawer')?.contains(document.activeElement);
    refill(
      this.element,
      h(
        'div.setting',
        h('div', h('b', mark(agent.id, 15), agent.name, pill(mood, word)), accounts && h('p', accounts), facts && h('p.mono', facts), agent.error && h('p.bad', agent.error)),
        h('div.setting-end', this.actions()),
      ),
      this.drawer(),
    );
    if (isInDrawer && !this.form) this.element.querySelector('button').focus(); // it has closed, and where its field was may be a button that removes the key
  }

  status() {
    const { agent } = this;
    if (agent.kind === 'api') return agent.api_key.set ? ['ok', 'Key saved'] : ['off', 'No key'];
    if (agent.kind === 'local') return agent.installed ? ['ok', 'Running'] : ['off', 'Not running'];
    if (!agent.installed) return ['off', agent.install.adapter ? 'Needs an adapter' : 'Not installed'];
    return { authenticated: ['ok', 'Signed in'], not_required: ['ok', 'Ready'], unauthenticated: ['bad', 'Signed out'] }[agent.auth?.state] ?? ['off', 'Installed'];
  }

  actions() {
    const { agent } = this;
    const check = button('Check', () => attempt(() => api.checkAgent(agent.id)), { kind: 'ghost', name: 'refresh' });
    const keys = (kind) => [button(agent.api_key.set ? 'Replace the key' : 'Add a key', () => this.toggle('key'), { kind }), agent.api_key.set && button('Remove the key', () => this.change({ api_key: null }), { kind: 'ghost' })];
    if (agent.kind === 'api') return [...(agent.base_url ? [button('Address', () => this.toggle('url'), { kind: 'ghost' })] : []), ...keys('tonal')];
    if (agent.kind === 'local') return [button('Address', () => this.toggle('url')), keys('ghost'), check]; // most need no key
    if (!agent.installed) return [button('How to install', () => this.toggle('install')), button('Set its path…', () => this.toggle('path'), { kind: 'ghost' })];
    const isOut = agent.auth?.state === 'unauthenticated';
    return [
      isOut && button('Sign in', () => this.toggle('login')),
      agent.can_logout && !isOut && button('Sign out', () => this.toggle('logout'), { kind: 'ghost' }),
      check,
    ];
  }

  change(change) {
    return attempt(async () => {
      this.form = null;
      await api.changeAgent(this.agent.id, change);
      this.draw();
    });
  }

  // What opens under the row. Nothing here is a browser prompt.
  drawer() {
    const { agent, form } = this;
    const field = (label, props, save) => {
      const input = h('input.field', { 'aria-label': label, autocomplete: 'off', spellcheck: false, ...props });
      const submit = (event) => {
        event.preventDefault();
        const value = input.value.trim();
        if (props.type === 'password') input.value = '';
        save(value);
      };
      return h('form.drawer', { onsubmit: submit }, input, h('button.button.primary', { type: 'submit' }, 'Save'), button('Cancel', () => this.toggle(form), { kind: 'ghost' }));
    };
    const command = (text) => h('div.command', h('code', text), copyButton(() => text, 'Copy the command'));
    if (form === 'key') return field(`API key for ${agent.name}`, { type: 'password', placeholder: 'Paste the key' }, (key) => key && this.change({ api_key: key }));
    if (form === 'url') return field('Address', { type: 'url', value: agent.base_url ?? '', placeholder: agent.kind === 'api' ? 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' : 'http://127.0.0.1:11434/v1' }, (url) => this.change({ base_url: url || null }));
    if (form === 'path') return field('Path of the program', { value: agent.path ?? '', placeholder: `/usr/local/bin/${agent.install.adapter ?? '…'}` }, (path) => this.change({ path: path || null }));
    if (form === 'install') return h('div.drawer.stack', agent.install.adapter && h('p', `Hardwire talks to ${agent.name} through ${agent.install.adapter}, a small program from npm that needs Node.js 22 or later. If you already use ${agent.name}, your sign-in stays as it is.`), agent.install.command && command(agent.install.command), h('p', h('a', { href: agent.install.url, target: '_blank', rel: 'noopener noreferrer' }, 'Instructions from its maker'), '. Hardwire finds it once it is installed.'));
    if (form === 'logout') return h('div.drawer.danger', h('p', `Sign out of ${agent.name}? You are then signed out in your terminal too.`), h('span.space'), button('Cancel', () => this.toggle('logout'), { kind: 'ghost' }), button('Sign out', () => ((this.form = null), attempt(() => api.logout(agent.id))), { kind: 'danger' }));
    if (form === 'login') {
      const login = state.logins[agent.id];
      if (login?.state === 'waiting') return h('div.drawer', dot('working'), h('p', 'Waiting for you to sign in, in the browser window that just opened.'));
      return h(
        'div.drawer.stack',
        login?.error && h('p.bad', login.error),
        agent.auth_methods.length > 0 && h('div', agent.auth_methods.map((method) => button(method.name, () => attempt(() => api.login(agent.id, method.id)), { title: method.description, name: 'open' }))),
        agent.login_hint && [h('p', agent.auth_methods.length ? 'Or run this in a terminal:' : 'Run this in a terminal, then press Check:'), command(agent.login_hint)],
      );
    }
    return null;
  }
}

// ---- My Bench ------------------------------------------------------------------------------

// What the user has on the desk
function benchPage(page) {
  let bench = state.settings.bench;
  const change = async (what) => {
    const wanted = Object.fromEntries(Object.entries({ ...bench, ...what }).filter(([, value]) => value !== null && value.length !== 0));
    bench = wanted;
    draw();
    await save({ bench });
    if (bench !== wanted) return; // another click came before the answer, and has all of this in it
    bench = state.settings.bench;
    draw();
  };
  const has = (tool) => !!bench.tools?.includes(tool);
  const tools = (tool, on) => Object.keys(TOOLS).filter((other) => (other === tool ? on : has(other))); // always in the same order

  const printer = pick('3D printer', [['', 'Not set'], ...Object.keys(PRINTERS).map((name) => [name, name]), ['Custom', 'Custom']], bench.printer ?? '', (name) => {
    change({ printer: name || null, bed_mm: PRINTERS[name] ?? (name ? (bench.bed_mm ?? null) : null), tools: tools('printer', !!name) });
    if (name === 'Custom') sides[0].focus();
  });
  const sides = ['Width', 'Depth', 'Height'].map((side) => h('input.field.number', { type: 'number', min: 40, max: 2000, step: 'any', required: true, placeholder: side, 'aria-label': `${side} of what it can print, in mm`, onchange: () => sides.every((field) => field.checkValidity()) && change({ bed_mm: sides.map((field) => +field.value) }) }));
  const bed = h('div.bench-bed', { role: 'group', 'aria-label': 'What it can print, in mm' }, sides[0], '\u00d7', sides[1], '\u00d7', sides[2], 'mm');
  const choice = (label, field, options) => {
    const element = segmented(label, options, (value) => change({ [field]: bench[field] === value ? null : value }));
    return { element, draw: () => element.select(String(bench[field])) };
  };
  const choices = [
    choice('Nozzle', 'nozzle_mm', NOZZLES.map((mm) => [mm, `${mm} mm`])),
    choice('Filament', 'filament', Object.keys(FILAMENTS).map((name) => [name, name])),
    choice('Region', 'region', REGIONS.map((name) => [name, name])),
  ];
  const chips = Object.entries(TOOLS).map(([tool, name]) => h('button.choice', { type: 'button', value: tool, onclick: () => change({ tools: tools(tool, !has(tool)) }) }, name));
  const meaning = h('p');
  const slicers = h('div.settings-rows');

  const draw = () => {
    printer.value = bench.printer ?? '';
    bed.hidden = !bench.printer;
    sides.forEach((field, i) => document.activeElement !== field && (field.value = bench.bed_mm?.[i] ?? ''));
    for (const one of choices) one.draw();
    for (const chip of chips) chip.ariaPressed = String(has(chip.value));
    const { lid, room } = exactness(bench);
    const mm = (n) => `${+n.toFixed(2)} mm`;
    meaning.textContent = `A printed case gets walls of ${mm(wallFor(2.4, bench))}, a gap of ${mm(lid)} between base and lid, and ${mm(room)} of air around each part.`;
  };
  const drawSlicers = () => fill(slicers, state.slicers.length ? state.slicers.map(({ name, path }) => setting([name, pill('ok', 'Found')], path)) : setting(['Slicer', pill('off', 'Not found')], 'With OrcaSlicer, Bambu Studio, PrusaSlicer, Cura or SuperSlicer on this computer, a button opens the case in it.'));
  page.replaceChildren(
    h(
      'section',
      head('My Bench', 'What you have on your desk. Agents know it from the start of a chat, and a printed case is made for your printer. All of it is optional, and another click takes a choice back.'),
      h(
        'div.settings-rows',
        setting('3D printer', 'The 3D view says whether a case fits its bed.', printer, bed),
        setting('Nozzle', null, choices[0].element),
        setting('Filament', meaning, choices[1].element),
        setting('Tools on my desk', null, h('div.bench-tools', { role: 'group', 'aria-label': 'Tools on my desk' }, chips)),
        setting('Region', 'For shops and mains voltage.', choices[2].element),
      ),
    ),
    h('section', head('Slicers', 'Programs that make a case ready to print. Hardwire looks where they usually are.'), slicers),
  );
  draw();
  // You may have installed one just now. So look again whenever you come back to this page.
  const look = () => attempt(async () => set({ slicers: (await api.state()).slicers }));
  look();
  addEventListener('focus', look);
  const stop = watch('slicers', drawSlicers);
  return () => {
    removeEventListener('focus', look);
    stop();
  };
}

// ---- Boards and tools ----------------------------------------------------------------------

// REA takes programs apart. Nothing else needs it, so it says that it is optional. What it can do on this computer is known once it was
// asked, and that takes some seconds.
function reaRow() {
  const title = 'Reverse engineering (REA)';
  const badge = h('span.pill');
  const version = h('small.mono');
  const node = h('span', ' Needs Node.js.');
  const detail = h('p');
  const power = toggle('rea_enabled', title);
  const element = h('section', h('div.setting', h('div', h('b', icon('scan', 15), title, badge, version), h('p', 'Lets agents look inside firmware and libraries that come without source code. REA tools can read local files and start other programs; your CLI’s permission mode does not apply to them.', node), detail), h('div.setting-end', power)));
  const update = () => {
    element.hidden = !state.rea; // until the server has spoken
    if (!state.rea) return;
    const { path, version: known, engines, get, error } = state.rea;
    const isOn = state.settings.rea_enabled;
    const [mood, word] = !path ? ['off', 'Optional — not installed'] : !isOn ? ['off', 'Off'] : error ? ['bad', 'Can’t start'] : known ? ['ok', 'Ready'] : ['off', 'Checking…'];
    badge.dataset.state = mood;
    badge.textContent = word;
    version.textContent = known ?? '';
    node.hidden = !!path;
    power.hidden = !path;
    power.checked = isOn;
    detail.className = error ? 'bad' : '';
    fill(detail, !path ? howToGet(get) : isOn && (error ?? (known && (engines.length ? engines.map((name) => h('span.chip', name)) : ['It found no decompiler that it can use, such as Ghidra. ', h('code', 'rea doctor'), ' says why.']))));
  };
  return { element, update };
}

function boardsPage(page) {
  const rea = reaRow();
  const tools = h('div.settings-rows');
  const drawTools = () => fill(tools, state.tools.map((tool) => setting([tool.name, tool.path ? pill('ok', 'Found') : pill('off', 'Missing')], tool.path ? [tool.version, tool.path].filter(Boolean).join(' · ') : howToGet(tool.get))));
  // You may have installed one in your terminal just now. So look again whenever you come back to this page. This also asks REA, which
  // answers later, with a message.
  const look = () =>
    attempt(async () => {
      await api.run('probe');
      const { tools: found } = await api.state();
      if (JSON.stringify(found) !== JSON.stringify(state.tools)) set({ tools: found });
    });

  const list = h('div.settings-rows');
  const find = h('input.field', { type: 'search', placeholder: 'Find a board or a chip', 'aria-label': 'Find a board or a chip', oninput: () => draw() });
  const draw = () => {
    const words = find.value.toLowerCase().split(/\s+/);
    const found = state.boards.filter((board) => words.every((word) => `${board.name} ${board.chip} ${board.vendor} ${board.arch}`.toLowerCase().includes(word)));
    fill(
      list,
      found.map((board) => setting([board.name, board.sim && pill(board.sim.available ? 'ok' : 'off', 'Virtual')], `${boardFacts(board)}, ${board.flash_kb >= 1024 ? `${board.flash_kb / 1024} MB` : `${board.flash_kb} KB`} flash, ${board.ram_kb} KB RAM`)),
      !found.length && h('p.aside', 'No board like that. A new one is a small text file: see the documentation.'),
    );
  };
  page.replaceChildren(rea.element, h('section', head('Build and flash tools', 'Hardwire uses the ones on this computer and installs none by itself. An agent with a terminal can, when it needs one.'), tools), h('section', head(`${state.boards.length} boards`), find, list));
  draw();
  look();
  addEventListener('focus', look);
  const watches = [watch('tools', drawTools), watch('rea settings', rea.update)];
  return () => {
    removeEventListener('focus', look);
    watches.forEach((end) => end());
  };
}

// ---- Voice ---------------------------------------------------------------------------------

const LANGUAGES = [['', 'Like the browser'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['de-DE', 'Deutsch'], ['es-ES', 'Español'], ['fr-FR', 'Français'], ['it-IT', 'Italiano'], ['nl-NL', 'Nederlands'], ['pl-PL', 'Polski'], ['pt-BR', 'Português'], ['ja-JP', '日本語'], ['ko-KR', '한국어'], ['zh-CN', '中文']];

function voicePage(page) {
  const list = h('div.settings-rows');
  const rows = new Map();
  let calls = null; // the answer of GET /api/voice
  const draw = () => {
    for (const { id, name } of [{ id: 'all', name: 'All agents' }, ...state.agents]) {
      if (id !== 'all' && !calls.agents[id]) continue;
      if (!rows.has(id)) rows.set(id, new CallRow(id, name, change));
      rows.get(id).update(calls);
    }
    fill(list, [...rows.values()].map((row) => row.element));
  };
  const change = (agent, wish) =>
    attempt(async () => {
      calls = await api.changeVoice(agent, wish);
      draw();
    });
  // A key or a local server may have come just now. So look again whenever you come back to this page.
  const look = async () => {
    try {
      calls = await api.voice();
      if (page.contains(list)) draw();
    } catch (error) {
      if (!calls) fill(list, setting('Calls can’t be set up now', error.message, button('Look again', look)));
    }
  };
  page.replaceChildren(
    h(
      'section',
      head('In the message box'),
      h(
        'div.settings-rows',
        setting('Speak instead of typing', 'Shows a microphone in the message box. Your browser turns speech into text; Chrome and Edge do that on their maker’s servers.', toggle('voice_in', 'Speak instead of typing')),
        setting('Language you speak', 'For calls too.', pick('Language you speak', LANGUAGES, remembered('voiceLanguage', ''), (value) => remember('voiceLanguage', value))),
        setting('Read answers aloud', 'Without the code. Not during a call, which has a voice of its own.', toggle('voice_out', 'Read answers aloud')),
      ),
    ),
    h(
      'section',
      head('Calls', 'Talk with a chat: press the telephone in its message box. How that goes depends on its agent.'),
      h('p', h('b', KINDS.realtime), ': one model hears and speaks by itself, and gives the work to the agent. ', h('b', KINDS.loop), ': what you say is turned into text, the agent answers, and its answer is read aloud.'),
      h('p', 'What you say goes to whoever hears it, and an answer to whoever reads it aloud, as each row tells. A live voice also gets the last part of the chat, even if the agent is a model on this computer. If this browser hears you, Chrome and Edge send that to their maker, unless they already have your language on this computer. The microphone is on only during a call.'),
      list,
    ),
  );
  fill(list, h('div.setting', h('div', h('b', dot('working'), 'Looking who can hear and speak'))));
  look();
  const voicesCame = () => calls && draw();
  addEventListener('focus', look);
  window.speechSynthesis?.addEventListener?.('voiceschanged', voicesCame);
  return () => {
    removeEventListener('focus', look);
    window.speechSynthesis?.removeEventListener?.('voiceschanged', voicesCame);
  };
}

const FALLBACKS = { stop: 'End the call and say why', browser: 'Go on with this browser’s voice' };

// How the calls of one agent go, or of all that have no choice of their own. change(agent, wish) sends what the user has chosen.
class CallRow {
  isOpen = false;

  constructor(id, name, change) {
    Object.assign(this, { id, name, change });
    this.element = h('div.agent-setting');
  }

  // A row that would look the same stays, so another one can't take away the menu that is open in it.
  update({ all, agents, speakers }) {
    this.speakers = speakers;
    this.all = all;
    this.isAll = this.id === 'all';
    this.now = this.isAll ? all : agents[this.id];
    this.draw();
  }

  draw() {
    keep(this.element, [this.now, this.all.chosen, this.speakers, this.isOpen, browserVoices().length], () => {
      const { way, ways, chosen } = this.now;
      const isOpenChoice = this.isAll && !chosen.way; // then each agent has its own
      const better = ways.slice(0, Math.max(0, ways.findIndex((one) => one.way === way))).find((one) => !one.ready);
      const missed = ways.find((one) => one.way === chosen.way && !one.ready) ?? better;
      const open = button(this.isOpen ? 'Close' : 'Change', () => {
        this.isOpen = !this.isOpen;
        this.draw();
      }, { 'aria-expanded': String(this.isOpen), 'aria-label': `${this.isOpen ? 'Close' : 'Change'} the calls of ${this.name}` });
      return [
        h('div.setting', h('div', h('b', this.isAll ? icon('call', 15) : mark(this.id, 15), this.name, !isOpenChoice && pill(way.startsWith('realtime') ? 'ok' : 'on', KINDS[way.split(':')[0]])), h('p', isOpenChoice ? 'Each one has the live voice that belongs to it, or else the first one that is ready. Choose one here, and it talks for all of them.' : this.how()), missed && !isOpenChoice && !this.isOpen && h('p', `${this.nameOf(missed.way)} isn’t ready: ${missed.why}`)), h('div.setting-end', open)),
        this.isOpen && this.form(),
      ];
    });
  }

  nameOf(way) {
    const [kind, id] = way.split(':');
    return `${KINDS[kind]} with ${id === 'browser' ? 'this browser' : this.speakers[id].name}`;
  }

  // Who does what of a way: { hears, speaks, voices, speed }. The browser takes what the speaker can't do.
  parts(way) {
    const [kind, id] = way.split(':');
    const { name, realtime, loop } = this.speakers[id];
    if (kind === 'realtime') return { ...realtime, hears: name, speaks: name };
    const isBrowser = id === 'browser';
    return { ...loop, hears: loop.hears && !isBrowser ? name : null, speaks: loop.speaks && !isBrowser ? name : null };
  }

  // In a sentence, with the voice
  how() {
    const { way, voice, speed } = this.now;
    const { hears, speaks, model } = this.parts(way);
    const sound = [voice && `voice ${voice}`, speed !== 1 && `${speed}\u00d7`].filter(Boolean).join(', ');
    const end = sound ? `, ${sound}.` : '.';
    if (model) return `${hears} hears and speaks with ${model}${end}`;
    return hears === speaks ? `${hears ?? 'This browser'} hears you and reads the answers aloud${end}` : `${hears ?? 'This browser'} hears you, ${speaks ?? 'this browser'} reads the answers aloud${end}`;
  }

  form() {
    const { way, ways, chosen } = this.now;
    const { speaks, voices, speed } = this.parts(way);
    const change = (wish) => this.change(this.id, wish);
    const field = (label, control) => h('label.label', label, control);
    const names = speaks ? voices.map((name) => [name, name]) : browserVoices().map(({ name, lang }) => [name, `${name} (${lang})`]);
    const everyone = this.isAll ? {} : this.all.chosen;
    const usual = everyone.voice && !chosen.way ? `As for all agents (${this.now.voice})` : speaks && voices[0] ? `The usual one (${voices[0]})` : 'The usual one';
    const kind = pick('Kind of call', [['', this.isAll ? 'The one that belongs to each agent' : everyone.way ? `As for all agents (${this.nameOf(everyone.way)})` : 'The best one that is ready'], ...ways.map((one) => [one.way, this.nameOf(one.way)])], chosen.way ?? '', (value) => change({ way: value || null, voice: null, speed: null })); // another speaker has other voices
    for (const one of ways) if (!one.ready) kind.querySelector(`[value="${one.way}"]`).disabled = true;
    const isOpenChoice = this.isAll && !chosen.way; // then voices and speeds differ from agent to agent
    const slow = speed && !isOpenChoice && h('input', {
      type: 'range', min: speed[0], max: speed[1], step: 0.05, value: this.now.speed, 'aria-label': 'Speed',
      oninput: () => show(),
      onchange: () => change({ speed: +slow.value }),
    });
    const said = h('output');
    const show = () => {
      said.textContent = `${+(+slow.value).toFixed(2)}\u00d7`;
      slow.style.setProperty('--at', `${((slow.value - speed[0]) / (speed[1] - speed[0])) * 100}%`);
    };
    if (slow) show();
    const missing = Map.groupBy(ways.filter((one) => !one.ready), (one) => one.why);
    return h(
      'div.voice-form',
      field('Kind of call', kind),
      !isOpenChoice && field('Voice', pick('Voice', [['', usual], ...names], chosen.voice ?? '', (value) => change({ voice: value || null }))),
      slow && h('label.label', h('span', 'Speed', said), slow),
      field('If the provider can’t be reached', pick('If the provider can’t be reached', [!this.isAll && ['', `As for all agents (${FALLBACKS[everyone.fallback ?? 'stop'].toLowerCase()})`], ...Object.entries(FALLBACKS)].filter(Boolean), chosen.fallback ?? (this.isAll ? 'stop' : ''), (value) => change({ fallback: value || null }))),
      [...missing].map(([why, those]) => h('p.fine', `${those.map((one) => this.nameOf(one.way)).join(', ')}: ${why}`)),
    );
  }
}

// ---- Preferences ---------------------------------------------------------------------------

function preferencesPage(page) {
  page.replaceChildren(
    h(
      'section',
      head('Helpers', 'Agents that an agent starts for a part of its work.'),
      h(
        'div.settings-rows',
        setting('At the same time', 'The next ones wait in line.', pick('Helpers at the same time', [1, 2, 3, 4, 6, 8, 12, 16].map((n) => [n, n]), state.settings.helpers, (value) => save({ helpers: +value }))),
        setting('Levels', 'How deep it goes when helpers start helpers of their own.', pick('Levels of helpers', [1, 2, 3, 4, 5].map((n) => [n, n]), state.settings.helper_depth, (value) => save({ helper_depth: +value }))),
      ),
    ),
    h('section', head('Serial'), h('div.settings-rows', setting('Usual speed', 'For boards that don’t say theirs.', pick('Usual speed', [9600, 57600, 74880, 115200, 230400, 460800, 921600].map((n) => [n, `${n} baud`]), state.settings.baud, (value) => save({ baud: +value }))))),
    h('section', head('Parts'), h('div.settings-rows', setting('Look up my parts on the web', 'Finds their pictures and datasheets. This sends the names of your parts to shops and Wikipedia.', toggle('look_up', 'Look up my parts on the web')))),
  );
}

function updateRow() {
  const { leaving, trouble, update: { latest, newer, possible } } = state;
  const update = (words) => possible && button(words, () => leave('update'), { kind: 'primary' });
  if (leaving === 'update') return setting(`Getting version ${latest}`, 'It has to start on this computer before it takes the place of this one. Then the page comes back by itself.', dot('working'));
  if (leaving === 'again') return setting('Starting again', null, dot('working'));
  if (trouble) return [setting('The update didn’t work', trouble.message, update('Try again')), trouble.last_lines && h('pre', trouble.last_lines.join('\n'))];
  if (!newer) return latest ? setting('This is the latest version', null, button('Look again', lookForUpdate)) : setting('Is there a newer version?', null, button('Look now', lookForUpdate));
  const news = h('a', { href: 'https://github.com/Keven-Crick/hardwire/releases', target: '_blank', rel: 'noopener noreferrer' }, 'What is new');
  return setting(`Version ${latest} is out`, possible ? news : [news, '. This copy can’t replace itself, because it wasn’t installed with uv. Get it with git pull, or run the installer.'], update('Update'));
}

function aboutPage(page) {
  const news = h('div');
  const port = h('input.field.number', { type: 'number', min: 1024, max: 65535, placeholder: '8765', value: state.settings.port ?? '', 'aria-label': 'Port' });
  const where = h('span');
  const buttons = [button('Restart', () => leave('restart')), button('Stop', async () => (await leave('stop'), state.leaving && page.closest('dialog').close()))];
  port.addEventListener('change', async () => {
    if (!port.reportValidity()) return; // the browser says what is wrong with it
    await save({ port: port.value ? Number(port.value) : null });
    port.value = state.settings.port ?? '';
  });
  const draw = () => {
    refill(news, updateRow());
    const next = state.settings.port ?? Number(location.port);
    where.textContent = next === Number(location.port) ? 'Where this page is. Only this computer can reach it.' : `Hardwire uses port ${next} from its next start on. Now it is ${location.port}.`;
    for (const one of buttons) one.disabled = !state.online || !!state.leaving;
  };
  page.replaceChildren(
    h(
      'section',
      head(`Hardwire ${state.version}`),
      h(
        'div.settings-rows',
        news,
        setting('Look for updates', 'Asks GitHub once a day for the number of the latest version.', toggle('check_updates', 'Look for updates')),
        setting('Port', where, port),
        setting('Restart or stop', 'Agents that are at work stop with it. Your chats stay.', buttons),
      ),
    ),
    h(
      'section',
      head('What it is'),
      h('p', 'It runs on this computer only and answers no other. Your chats, parts and settings are in the folder .hardwire in your home folder.'),
      h('p', 'The virtual Uno, Nano and Mega execute your firmware with avr8js by Uri Shaked, and the virtual Picos with rp2350js by Uri Shaked and c1570 and an Arm processor of our own. The virtual ESP32-S3 and C3 start from Espressif’s own boot ROM, in an engine that belongs to Hardwire. The 3D view is drawn with three.js.'),
      h('p', h('a', { href: '/static/THIRD_PARTY.md', target: '_blank', rel: 'noopener' }, 'What Hardwire contains from others, and its licences')),
    ),
  );
  return watch('update leaving trouble settings online', draw);
}

const PAGES = { agents: agentsPage, bench: benchPage, boards: boardsPage, voice: voicePage, preferences: preferencesPage, about: aboutPage };
