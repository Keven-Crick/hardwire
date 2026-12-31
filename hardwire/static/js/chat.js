// The middle column: one chat with its header, its helpers, its messages and the message box.
import { api, download } from './api.js';
import { openBoardMenu } from './boards.js';
import { Composer } from './composer.js';
import { attempt, button, dot, h, iconButton, keep, openDialog, shortPath, takeDrops, write, zoom } from './dom.js';
import { icon, mark } from './icons.js';
import { openChat, send, threadFor } from './live.js';
import { codeBlock, plain, renderMarkdown } from './markdown.js';
import { helperCount, openChatMenu, rename, statusOf } from './rail.js';
import { agentName, currentSession, deviceById, helpersOf, isReady, isVirtual, sessionById, state, targetName, watch } from './store.js';
import { ThreadView } from './thread.js';
import { Calls } from './voice.js';

const IDEAS = [
  ['bulb', 'Make the LED breathe, and let the knob set how fast'],
  ['thermometer', 'Show the temperature on the display, with a graph'],
  ['parts', 'Put these orders, receipts and photos into my parts'],
  ['scan', 'Find out what is plugged in and what I can do with it'],
];

const mouse = matchMedia('(pointer: fine)');

export class Chat {
  thread = null;
  view = null;

  // actions: { openRail(), toggleWork(), launch({ prompt }), settings(section, agent) }
  constructor(actions) {
    this.actions = actions;
    this.calls = new Calls({
      begins: () => {
        window.speechSynthesis?.cancel();
        this.composer.voice?.abort(); // one can't dictate and talk at the same time
      },
      changed: () => (this.composer.mic.disabled = this.calls.isOn),
    });
    this.composer = new Composer({
      send: (chat, blocks, now) => this.send(chat, blocks, now),
      sendNow: (id) => send({ op: 'send_now', session: state.session, id }),
      stop: () => this.stop(),
      config: (configId, value) => send({ op: 'config', session: state.session, configId, value }),
      switchAgent: (agent) => attempt(() => api.changeSession(state.session, { agent })),
      thread: () => this.thread,
      calls: this.calls,
    });
    this.composer.box.before(this.calls.element);

    this.title = h('h1');
    this.parent = h('button', { type: 'button', title: 'Back to the chat that started this one', onclick: () => openChat(currentSession().parent) });
    this.agent = h('span');
    this.folder = h('span.mono');
    this.meta = h('div.chat-meta', this.parent, this.agent, this.folder);
    this.board = h('button.board-pill', { type: 'button', 'aria-haspopup': 'menu', title: 'The board this chat works on', onclick: () => openBoardMenu(this.board, { align: 'end' }) });
    this.more = iconButton('more', 'More', () => openChatMenu(this.more, currentSession(), () => rename(this.title, currentSession())));
    this.head = h(
      'header.chat-head',
      h('div', iconButton('left', 'Show the agents', actions.openRail, { className: 'icon-button open-rail' }), this.title, this.board, this.more, iconButton('right', 'Show the workbench', actions.toggleWork, { className: 'icon-button open-work' })),
      this.meta,
    );
    this.helperCount = h('b');
    this.helperList = h('ul');
    this.helpers = h('details.helpers', h('summary', icon('chevron', 13), this.helperCount), this.helperList);
    this.host = h('div.thread-host');
    this.readOnly = h('div.composer-dock', h('p.read-only', 'This agent runs inside its parent’s program. You can read along, but not write to it.'));
    this.toEnd = iconButton('latest', 'Newest message', () => this.view?.end.toEnd(), { className: 'icon-button to-end' });
    this.composer.element.prepend(this.toEnd);
    this.element = h('main.chat', { id: 'chat' }, this.head, this.helpers, this.host, this.composer.element, this.readOnly);
    takeDrops(this.element, h('div.drop', icon('download', 20), 'Drop to attach'), (files) => this.composer.addFiles(files));
    watch('online sessions session target epoch agents devices boards settings', () => this.update());
  }

  update() {
    const session = currentSession();
    const thread = threadFor(state.session);
    if (state.online !== null && (thread !== this.thread || !this.shown)) this.swap(thread); // null: which chat it is isn't known yet
    this.drawHead(session);
    this.drawHelpers(session);
    if (!this.view) this.greet(session);
    this.view?.tick(); // it may have begun to wait
    const canWrite = !session || session.can_prompt;
    this.composer.element.hidden = !canWrite;
    this.readOnly.hidden = canWrite;
    this.composer.refresh();
  }

  // Another chat, or the same one with a new log.
  swap(thread) {
    this.shown = true;
    this.view?.close();
    this.view = null;
    this.thread = thread;
    window.speechSynthesis?.cancel();
    this.composer.open();
    if (thread) {
      thread.onChange = () => this.follow(); // until there is something to draw
      this.follow();
    } else this.changed();
  }

  // An empty chat shows some ideas. Its first message makes room for the conversation.
  follow() {
    if (!this.view && this.thread.items.length) {
      this.view = new ThreadView(this.thread, {
        session: currentSession,
        permit: (item, optionId) => {
          send({ op: 'permission', session: state.session, id: item.id, optionId });
          this.focus(); // the button that was pressed goes away
        },
        chooseModel: () => this.composer.chooseModel(),
        signIn: (agent) => this.actions.settings('agents', agent),
        zoom,
        read: (link) => attempt(() => read(link)),
        changed: () => this.changed(),
        scrolled: (isAtEnd) => (this.toEnd.hidden = isAtEnd),
      });
      this.host.replaceChildren(this.view.element);
      this.view.end.toEnd();
    }
    this.changed();
  }

  changed() {
    this.composer.refresh();
    this.toEnd.hidden = !this.view || this.view.end.on;
    const isWorking = !!this.thread?.turn;
    if (this.wasWorking && !isWorking && state.settings.voice_out && !this.calls.isOn) speak(this.thread.lastText);
    this.wasWorking = isWorking;
  }

  // ---- Header ------------------------------------------------------------------------------

  drawHead(session) {
    write(this.title, session?.title ?? 'New chat');
    this.title.title = session?.title ?? '';
    this.more.hidden = !session;
    const parent = sessionById(session?.parent);
    this.parent.hidden = !parent;
    keep(this.parent, parent?.title, () => [icon('up', 12), parent?.title]);
    const isOff = state.online === false; // the agents' column says so too, but a small screen hides that
    const agent = !isOff && session?.agent;
    const who = isOff ? 'Hardwire isn’t running. Start it again in your terminal.' : agent ? agentName(agent) : 'Pick a folder and an agent to begin';
    keep(this.agent, [agent, who], () => [agent && mark(agent, 12), who]);
    write(this.folder, agent ? shortPath(session.cwd, state.home) : '');
    this.folder.title = session?.cwd ?? '';
    const isOnScreen = isVirtual(state.target);
    const where = isOnScreen ? 'virtual' : deviceById(state.target)?.port?.split('/').pop();
    const name = targetName(state.target);
    this.board.hidden = state.online === null;
    keep(this.board, [name, where], () => [icon(isOnScreen ? 'screen' : 'usb', 14), h('span', name), where && h('small', where)]);
  }

  // Its helpers report all the time. The buttons stay as long as they are the same helpers.
  drawHelpers(session) {
    const helpers = session ? helpersOf(session.id) : [];
    this.helpers.hidden = !helpers.length;
    if (!helpers.length) return;
    write(this.helperCount, helperCount(helpers));
    keep(this.helperList, helpers.map(({ id }) => id), () => helpers.map(({ id }) => h('li', h('button', { type: 'button', onclick: () => openChat(id) }))));
    helpers.forEach((helper, i) => {
      const does = helper.status === 'working' && plain(helper.activity);
      keep(this.helperList.children[i].firstChild, [helper.title, helper.status, does], () => [dot(statusOf(helper)[0]), h('span.clip', helper.title), does && h('small', does)]);
    });
  }

  // What a chat without messages shows. Drawn again only if it would say something else.
  greet(session) {
    const ready = state.agents.some(isReady);
    const about = [state.online === null, session?.id, ready].join();
    if (this.host.firstChild && about === this.greeted) return;
    this.greeted = about;
    this.host.replaceChildren(this.welcome(session, ready));
  }

  welcome(session, ready) {
    if (state.online === null) return h('div.thread');
    const body = session
      ? [h('h2', 'What do you want to build?'), h('p', 'Say it in your own words. Drop in orders, receipts or photos of your parts, and it builds from what you own.')]
      : ready
        ? [h('h2', 'Build something with your hardware'), h('p', 'An agent writes the firmware, runs it on a virtual board or a real one, and shows you how to wire it up.'), h('div', button('New agent', () => this.actions.launch(), { kind: 'primary', name: 'plus' }))]
        : [h('h2', 'Connect an agent first'), h('p', 'Hardwire works with the agents you already use: Codex, Antigravity, Grok Build and Claude, with an API key, or with a model on this computer.'), h('div', button('Connect an agent', () => this.actions.settings('agents'), { kind: 'primary', name: 'key' }))];
    const ideas = (session || ready) && h('ul', IDEAS.map(([name, text]) => h('li', h('button', { type: 'button', onclick: () => this.composer.suggest(text) }, icon(name, 16), text))));
    return h('div.thread', h('div.welcome', body, ideas));
  }

  // ---- Talking to the agent ----------------------------------------------------------------

  // Without a chat, the message goes along to the launch menu and starts one.
  // To the chat it was written in, which may not be the one on screen any more.
  // now: it stops the turn and goes first.
  async send(chat, prompt, now = false) {
    this.quiet();
    if (chat === 'new') return this.actions.launch({ prompt });
    if (chat === state.session) this.view?.end.toEnd();
    return send({ op: 'prompt', session: chat, prompt, now });
  }

  stop() {
    this.quiet();
    send({ op: 'cancel', session: state.session });
  }

  // Ends what is being read aloud, in a call too.
  quiet() {
    if (this.calls.isOn) this.calls.quiet();
    else window.speechSynthesis?.cancel();
  }

  // The next thing is to write to the agent. Not on a phone, where the keyboard would cover what it says.
  focus() {
    if (mouse.matches) this.composer.input.focus();
  }

  // Lets another tab put a text into the message box, with files it has uploaded. The user still sends it.
  ask(text, attachments) {
    this.composer.suggest(text, attachments);
  }
}

// A text file of the project, as it is now.
async function read({ href, download: name }) {
  const text = new TextDecoder().decode(await download(href));
  const body = h('div.prose');
  if (/\.md$/i.test(name)) renderMarkdown(body, text);
  else body.append(codeBlock(text, name.split('.').pop()));
  openDialog('file', name, (sheet) => sheet.append(h('div.sheet-body', body), h('footer.sheet-foot', h('a.button.tonal', { href, download: name }, icon('download', 14), 'Save'))));
}

// Reads an answer aloud, without its code.
function speak(text) {
  const words = text
    .replace(/```[\s\S]*?(```|$)/g, ' (code) ')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_#`>|]/g, '');
  window.speechSynthesis?.speak(new SpeechSynthesisUtterance(words));
}
