// The box at the bottom of the chat: text, attachments, model and effort, context use, voice, send and stop.
import { api } from './api.js';
import { attempt, button, bytes, h, iconButton, keep, notify, openMenu, openPanel, place, s, write } from './dom.js';
import { icon, mark } from './icons.js';
import { agentName, choiceName, choices, currentSession, helpersOf, isAtWork, isReady, option, remember, remembered, state } from './store.js';
import { contextShare, contextWords } from './thread.js';

const COMMAND = /Mac|iP/.test(navigator.platform) ? '⌘' : 'Ctrl';
const RING = 2 * Math.PI * 9.75;

export class Composer {
  chat = null; // whose text and files are in the box: the id of a chat, or 'new' for one that isn't started yet
  files = []; // from this computer, or already uploaded: then it is the block that goes into the message
  kept = new Map(); // chat -> its files, while another chat is open
  sending = new Set(); // chats whose message is on its way
  mentions = new Map(); // name after an @ -> address of the file

  // actions: { send(chat, blocks, now), sendNow(id), stop(), config(id, value), switchAgent(id), thread(), calls }. thread() is null without a chat. calls: see voice.js
  constructor(actions) {
    this.actions = actions;

    this.input = h('textarea', { rows: 1, placeholder: 'Ask anything, @tag files, or / for commands', 'aria-label': 'Message', autocomplete: 'off', spellcheck: true });
    this.strip = h('div.attachments', { hidden: true });
    this.queue = h('ul.queue', { hidden: true, 'aria-label': 'Messages that wait' });
    this.agentButton = h('button.pick.model', { type: 'button', 'aria-haspopup': 'menu', onclick: () => this.chooseModel() });
    this.effortButton = h('button.pick', { type: 'button', 'aria-haspopup': 'menu', onclick: () => this.chooseFrom(this.effortButton, 'thought_level') });
    this.modeButton = h('button.pick.mode', { type: 'button', title: 'What the agent may do without asking', 'aria-haspopup': 'menu', onclick: () => this.chooseFrom(this.modeButton, 'mode') });
    this.ring = this.makeRing();
    this.picker = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => this.takePicked() });
    this.mic = iconButton('mic', 'Speak', () => this.toggleVoice(), { className: 'icon-button round' });
    this.stopButton = h('button.send.stop', { type: 'button', hidden: true, onclick: () => this.actions.stop() }, icon('stop', 13));
    this.sendButton = h('button.send', { type: 'button', onclick: () => this.submit() }, icon('send', 17));

    this.box = h(
      'div.composer',
      this.strip,
      this.input,
      h(
        'div.composer-bar',
        h('div.picks', this.agentButton, this.effortButton, this.modeButton),
        h(
          'div.composer-tools',
          this.ring.element,
          iconButton('clip', 'Attach files', () => this.picker.click()),
          iconButton('slash', 'Commands', () => this.type('/')),
          this.mic,
          this.actions.calls.button,
          this.stopButton,
          this.sendButton,
        ),
      ),
      this.picker,
    );
    this.element = h('div.composer-dock', this.queue, this.box);

    // A press anywhere in the box that isn't a control puts the cursor in the text.
    this.box.addEventListener('mousedown', (event) => {
      if (event.target.closest('button, textarea, input, a')) return;
      event.preventDefault();
      this.input.focus();
    });
    this.input.addEventListener('input', () => this.edited());
    this.input.addEventListener('keydown', (event) => this.key(event));
    this.input.addEventListener('blur', () => setTimeout(() => this.closeHints(), 120));
    this.input.addEventListener('paste', (event) => {
      const files = [...event.clipboardData.files];
      if (!files.length) return;
      event.preventDefault();
      this.addFiles(files);
    });
    // The same text needs more or fewer lines once the column has another width or the font has arrived.
    let width = 0;
    new ResizeObserver(([{ contentRect }]) => contentRect.width !== width && ((width = contentRect.width), this.fit())).observe(this.box);
    document.fonts.addEventListener('loadingdone', () => this.fit());
    this.refresh();
  }

  get hasContent() {
    return !!this.input.value.trim() || this.files.length > 0;
  }

  // ---- Text --------------------------------------------------------------------------------

  edited() {
    this.fit();
    remember(`draft.${this.chat}`, this.input.value);
    this.refreshSend();
    this.hint();
  }

  // As high as its text, up to a limit. Measuring needs the box collapsed for a moment, and holding the dock's height meanwhile
  // keeps the chat above still.
  fit() {
    this.element.style.minHeight = `${this.element.offsetHeight}px`;
    this.input.style.height = '0';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 220)}px`;
    this.element.style.minHeight = '';
  }

  setText(text) {
    this.input.value = text;
    this.edited();
    this.closeHints();
  }

  // A text from elsewhere on the page. It goes after what is there, and the user sends it.
  suggest(text, attachments = []) {
    const before = this.input.value.trimEnd();
    this.setText(before ? `${before}\n\n${text}` : text);
    this.addFiles(attachments);
  }

  type(text) {
    this.input.focus();
    this.input.setRangeText(text, this.input.selectionStart, this.input.selectionEnd, 'end');
    this.edited();
  }

  key(event) {
    if (this.hints && this.hintKey(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.submit(event.ctrlKey || event.metaKey);
    } else if (event.key === 'Escape' && this.canStop) {
      this.actions.stop();
    }
  }

  // Files can take a while to upload. Until then the text can't be changed or sent twice, but another chat can be opened.
  // now: the message stops the turn.
  async submit(now = false) {
    const { chat, files } = this;
    if (!this.hasContent || this.sending.has(chat)) return;
    this.voice?.stop();
    const text = this.input.value.trim();
    this.sending.add(chat);
    this.input.readOnly = true;
    try {
      // The server keeps each file and hands it to the agent as a picture or a path, whichever it can use.
      const blocks = await Promise.all(files.map((file) => (file.uri ? file : api.attach(file))));
      for (const [name, uri] of this.mentions) {
        if (text.includes(`@${name}`)) blocks.push({ type: 'resource_link', name, uri });
      }
      if (text) blocks.push({ type: 'text', text });
      if (!(await this.actions.send(chat, blocks, now))) return;
    } catch (error) {
      notify(error.message, 'error');
      return;
    } finally {
      this.sending.delete(chat);
      this.input.readOnly = this.sending.has(this.chat);
    }
    if (this.chat === chat) {
      this.files = this.files.filter((file) => !files.includes(file));
      this.drawFiles();
      this.setText('');
    } else {
      this.kept.delete(chat);
      remember(`files.${chat}`, null);
      remember(`draft.${chat}`, null);
    }
  }

  // ---- Files -------------------------------------------------------------------------------

  takePicked() {
    this.addFiles([...this.picker.files]);
    this.picker.value = '';
  }

  addFiles(files) {
    this.files.push(...files);
    this.drawFiles();
    this.input.focus();
  }

  drawFiles() {
    for (const picture of this.strip.querySelectorAll('img')) URL.revokeObjectURL(picture.src);
    const isPicture = (file) => /^image\//.test(file.uri ? file.mimeType : file.type); // a File has type, a block has mimeType
    const uploaded = this.files.filter((file) => file.uri);
    remember(`files.${this.chat}`, uploaded.length ? uploaded : null);
    this.strip.hidden = !this.files.length;
    this.strip.replaceChildren(
      ...this.files.map((file) =>
        h(
          'div.attachment',
          isPicture(file) ? h('img', { src: file.uri ?? URL.createObjectURL(file), alt: '' }) : h('span.attachment-icon', icon(/\.(ino|c|cpp|h|py|js|S)$/i.test(file.name) ? 'code' : 'file')),
          h('span.attachment-name', h('b', file.name || 'pasted image'), h('small', bytes(file.size))),
          iconButton('x', `Remove ${file.name}`, () => {
            this.files = this.files.filter((other) => other !== file);
            this.drawFiles();
          }),
        ),
      ),
    );
    this.refreshSend();
  }

  // ---- @ and / -----------------------------------------------------------------------------

  // Offers files after an @, and the agent's commands after a / at the start.
  hint() {
    const { value, selectionStart } = this.input;
    const word = value.slice(0, selectionStart).match(/(?:^\s*(\/)|(?:^|\s)(@))([\w./-]*)$/);
    if (!word || !state.session) return this.closeHints();
    const [, slash, , text] = word;
    const from = selectionStart - text.length - 1;
    const asked = (this.asked = (this.asked ?? 0) + 1);
    if (slash) {
      const found = this.actions.thread().commands.filter((c) => c.name.toLowerCase().includes(text.toLowerCase()));
      this.showHints(from, found.map((c) => ({ insert: `/${c.name} `, label: `/${c.name}`, detail: c.description })));
      return;
    }
    api.findFiles(state.session, text).then(
      (files) => asked === this.asked && this.showHints(from, files.map((f) => ({ insert: `@${f.name} `, label: f.name, picked: () => this.mentions.set(f.name, f.uri) }))),
      () => this.closeHints(),
    );
  }

  showHints(from, rows) {
    this.closeHints();
    if (!rows.length) return;
    const pick = (row) => {
      row.picked?.();
      this.input.setRangeText(row.insert, from, this.input.selectionStart, 'end');
      this.closeHints();
      this.edited();
    };
    const list = rows.slice(0, 40).map((row, i) =>
      h('button.menu-item', { type: 'button', role: 'option', ariaSelected: String(i === 0), onmousedown: (event) => (event.preventDefault(), pick(row)) }, h('span.menu-text', h('span.mono', row.label), row.detail && h('small', row.detail))),
    );
    this.hints = { panel: h('div.panel.menu.hints', { popover: 'manual' }, h('div.menu-list', { role: 'listbox' }, list)), list, rows, at: 0, pick };
    document.body.append(this.hints.panel);
    this.hints.panel.showPopover();
    place(this.hints.panel, this.box);
  }

  hintKey(event) {
    const { list, rows, pick } = this.hints;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      list[this.hints.at].ariaSelected = 'false';
      this.hints.at = (this.hints.at + step + list.length) % list.length;
      list[this.hints.at].ariaSelected = 'true';
      list[this.hints.at].scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || event.key === 'Tab') pick(rows[this.hints.at]);
    else if (event.key === 'Escape') this.closeHints();
    else return false;
    event.preventDefault();
    return true;
  }

  closeHints() {
    this.hints?.panel.remove();
    this.hints = null;
  }

  // ---- Model, effort, permission mode ------------------------------------------------------

  // The menus list what the agent itself reports, so they never go out of date.
  chooseModel() {
    const session = currentSession();
    if (!session) return;
    const model = option(this.actions.thread().options, 'model');
    const items = !model ? [] : [{ heading: model.name }, ...choices(model).map((c) => ({
      label: c.name,
      detail: c.description,
      icon: mark(session.agent, 14),
      selected: c.value === model.currentValue,
      pick: () => this.actions.config(model.id, c.value),
    }))];
    const others = state.agents.filter((a) => a.id !== session.agent && isReady(a));
    if (others.length) items.push({ heading: 'Continue with another agent' });
    for (const agent of others) items.push({ label: agent.name, icon: mark(agent.id, 14), pick: () => this.actions.switchAgent(agent.id) });
    // In a narrow chat this is the only menu, so the others are part of it.
    if (!this.effortButton.checkVisibility()) items.unshift(...['thought_level', 'mode'].flatMap((category) => this.settingsOf(category, true)));
    openMenu(this.agentButton, items, { filter: items.length > 16 ? 'Find a model' : null });
  }

  chooseFrom(anchor, category) {
    openMenu(anchor, this.settingsOf(category));
  }

  settingsOf(category, withName = false) {
    const o = option(this.actions.thread().options, category);
    if (!o) return [];
    const items = choices(o).map((c) => ({ label: c.name, detail: c.description, selected: c.value === o.currentValue, pick: () => this.actions.config(o.id, c.value) }));
    return withName ? [{ heading: o.name }, ...items] : items;
  }

  makeRing() {
    const circle = { cx: 12, cy: 12, r: 9.75 };
    const arc = s('circle', { class: 'arc', ...circle, 'stroke-dasharray': RING });
    const label = h('span');
    const element = h(
      'button.context',
      { type: 'button', onclick: () => openPanel(element, 'context-panel', (panel) => panel.append(...this.contextDetails()), { align: 'end' }) },
      s('svg', { viewBox: '0 0 24 24', width: 18, height: 18 }, s('circle', circle), arc),
      label,
    );
    return { element, arc, label };
  }

  contextDetails() {
    const { usage } = this.actions.thread() ?? {};
    return [h('b', 'Context'), h('p', contextWords(usage)), h('div.meter', h('i', { style: { width: `${contextShare(usage) ?? 0}%` } })), h('p', 'What the agent can still see of this conversation. When it fills up, the agent summarises the older part.')];
  }

  // ---- Voice -------------------------------------------------------------------------------

  toggleVoice() {
    if (this.voice) return this.voice.stop();
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) return notify('This browser has no speech recognition. Chrome, Edge and Safari do.', 'error');
    const voice = (this.voice = new Recognition());
    voice.continuous = true;
    voice.interimResults = true;
    voice.lang = remembered('voiceLanguage', '') || navigator.language;
    const before = this.input.value && `${this.input.value.trimEnd()} `;
    voice.onresult = ({ results }) => this.setText(before + [...results].map((r) => r[0].transcript).join(''));
    voice.onerror = ({ error }) => {
      if (error === 'not-allowed') notify('The browser has no permission to use the microphone.', 'error');
      else if (error !== 'aborted' && error !== 'no-speech') notify(`Speech recognition stopped: ${error}.`, 'error');
    };
    voice.onend = () => {
      this.voice = null;
      this.mic.classList.remove('live');
      this.mic.title = 'Speak';
    };
    voice.start();
    this.mic.classList.add('live');
    this.mic.title = 'Stop listening';
    this.input.focus();
  }

  // ---- Keeping up --------------------------------------------------------------------------

  // Another chat is on screen. Each one keeps what was typed and attached, also over a reload. Only a file that wasn't uploaded
  // yet is gone then.
  open() {
    if (this.chat) this.kept.set(this.chat, this.files);
    this.chat = state.session ?? 'new';
    this.files = this.kept.get(this.chat) ?? remembered(`files.${this.chat}`, []);
    this.input.readOnly = this.sending.has(this.chat);
    this.drawFiles();
    this.setText(remembered(`draft.${this.chat}`, ''));
  }

  // Runs on every frame while an answer comes in.
  refresh() {
    const session = currentSession();
    const { options, usage } = this.actions.thread() ?? {};
    const pick = (target, o, name, glyph, key) => {
      target.hidden = !o;
      if (o) keep(target, [name, key], () => [glyph(), h('span', name), icon('down', 13)]);
    };
    const [model, effort, mode] = ['model', 'thought_level', 'mode'].map((category) => option(options, category));
    pick(this.agentButton, session, choiceName(model) || session?.model || agentName(session?.agent), () => mark(session.agent, 15), session?.agent);
    pick(this.effortButton, effort, choiceName(effort), () => icon('brain', 14));
    pick(this.modeButton, mode, choiceName(mode), () => icon('shield', 14));

    const share = contextShare(usage);
    this.ring.element.style.visibility = share === null ? 'hidden' : ''; // its place stays free until the agent has said it
    if (share !== null && usage !== this.usage) {
      this.usage = usage;
      this.ring.arc.style.strokeDashoffset = RING * (1 - share / 100);
      write(this.ring.label, `${share}%`);
      this.ring.element.setAttribute('aria-label', `Context ${share}% used. ${contextWords(usage)}`);
      this.ring.element.dataset.level = share >= 90 ? 'full' : '';
    }

    const queued = session?.queued ?? [];
    this.mic.hidden = !state.settings.voice_in;
    this.queue.hidden = !queued.length;
    // Those that go on waiting stay the same elements, so that a press lands.
    for (const row of [...this.queue.children]) if (!queued.some(({ id }) => id === row.dataset.id)) row.remove();
    queued.forEach((message, i) => {
      const rows = [...this.queue.children];
      if (rows[i]?.dataset.id !== message.id) this.queue.insertBefore(rows.find((row) => row.dataset.id === message.id) ?? this.waiting(message), rows[i] ?? null);
    });
    this.refreshSend();
  }

  waiting({ id, text }) {
    return h(
      'li',
      { dataset: { id } },
      icon('clock', 13),
      h('span', { title: text }, text),
      button('Send now', () => this.actions.sendNow(id), { kind: 'ghost', title: 'Stop what runs and send this at once' }),
      iconButton('x', 'Take back into the message box', () => attempt(() => this.takeBack(id))),
    );
  }

  // The message goes back to where it was written, in front of what is there by now.
  async takeBack(id) {
    const { chat } = this;
    const blocks = await api.takeBack(chat, id);
    const text = blocks.find((b) => b.type === 'text')?.text ?? '';
    const isMention = (b) => b.uri?.startsWith('file://');
    const files = blocks.filter((b) => b.uri && !isMention(b));
    for (const { name, uri } of blocks.filter(isMention)) this.mentions.set(name, uri);
    const join = (typed) => [text, typed].filter(Boolean).join('\n\n');
    if (this.chat === chat) {
      this.setText(join(this.input.value));
      this.addFiles(files);
    } else {
      remember(`draft.${chat}`, join(remembered(`draft.${chat}`, '')));
      this.kept.set(chat, [...files, ...(this.kept.get(chat) ?? [])]);
    }
  }

  get busy() {
    return !!this.actions.thread()?.turn;
  }

  // A turn runs, or it is over and the agent waits for its helpers.
  get canStop() {
    return this.busy || currentSession()?.status === 'waiting';
  }

  // What runs can always be stopped. The other button is there when there is something to send, or nothing to stop.
  refreshSend() {
    const helpers = this.canStop && helpersOf(state.session).some(isAtWork);
    const when = currentSession()?.steers ? 'Send. The agent takes it in at its next step' : 'Send when this turn ends';
    const name = (target, label) => {
      if (target.title === label) return;
      target.title = label;
      target.setAttribute('aria-label', label);
    };
    name(this.stopButton, helpers ? 'Stop this agent and its helpers' : 'Stop');
    name(this.sendButton, this.busy ? `${when}. ${COMMAND}+Enter stops what runs and sends at once` : 'Send');
    this.stopButton.hidden = !this.canStop;
    this.sendButton.hidden = this.canStop && !this.hasContent;
    this.sendButton.disabled = !this.hasContent;
  }
}
