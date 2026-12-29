// The left column: every agent, the helpers it started, and what each of them is doing.
import { api } from './api.js';
import { ago, attempt, button, dot, duration, h, iconButton, keep, onContextMenu, openDialog, openMenu, s, shortPath, write } from './dom.js';
import { icon, mark } from './icons.js';
import { isBlank, openChat } from './live.js';
import { plain } from './markdown.js';
import { agentName, deviceById, helpersOf, isAtWork, isAway, isVirtual, nextChat, put, remember, remembered, sessionById, state, targetName, watch } from './store.js';

const STATUS = {
  ready: ['ready', 'Ready'],
  working: ['working', 'Working'],
  waiting: ['off', 'Waiting'], // for its helpers, or for room among them
  needs_you: ['attention', 'Needs you'],
  failed: ['failed', 'Failed'],
};
export const statusOf = (session) => STATUS[session.status];

// An H whose crossbar is a trace on a circuit board.
const logo = (size = 18) =>
  s(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    s('path', { d: 'M6 6.4v11.2M18 6.4v11.2M6 14.2h3.6l4.8-4.4H18' }),
    ...[6, 18].flatMap((x) => [4, 20].map((y) => s('circle', { cx: x, cy: y, r: 2.2 }))),
  );

export class Rail {
  rows = new Map(); // chat id -> Row
  folded = new Set(remembered('folded', []));
  showsArchive = remembered('archive', false);

  // actions: { launch(), settings(), update(), close() }
  constructor(actions) {
    this.filter = h('input.field', { type: 'search', placeholder: 'Find an agent', 'aria-label': 'Find an agent', oninput: () => this.draw() });
    this.list = h('ul.rail-list', { 'aria-label': 'Agents' });
    this.archiveButton = h('button.agent-fold', { type: 'button', onclick: () => this.openArchive(!this.showsArchive) });
    this.archiveList = h('ul', { 'aria-label': 'Archived agents' });
    this.archive = h('section.rail-archive', this.archiveButton, this.archiveList);
    this.offline = h('span.offline', { hidden: true }, dot('attention'), 'Not running');
    this.update = button('', actions.update, { kind: 'primary', name: 'download' });
    this.element = h(
      'nav.rail',
      { id: 'rail', 'aria-label': 'Agents' },
      h('header.rail-head', h('span.wordmark', logo(), 'Hardwire'), iconButton('left', 'Hide the agents', actions.close)),
      h('div.rail-tools', this.filter, iconButton('plus', 'New agent', actions.launch)),
      this.list,
      this.archive,
      h('footer.rail-foot', button('Settings', actions.settings, { kind: 'ghost', name: 'settings' }), this.update, this.offline),
    );
    watch('sessions session devices boards agents', () => this.draw());
    watch('online leaving update', () => {
      const { online, leaving, update } = state;
      this.offline.hidden = online !== false;
      this.offline.lastChild.textContent = leaving === 'again' ? 'Starting again' : 'Not running';
      this.update.hidden = !online || !!leaving || !update.newer;
      this.update.lastChild.textContent = `Update to ${update.latest}`;
    });
    setInterval(() => this.rows.forEach((row) => row.tick()), 1000);
  }

  draw() {
    for (const id of this.rows.keys()) if (!sessionById(id)) this.rows.delete(id);
    const words = this.filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (session) => {
      const text = [session.title, session.model, session.cwd, agentName(session.agent), targetName(session.target)].join(' ').toLowerCase();
      return words.every((word) => text.includes(word)) || helpersOf(session.id).some(matches);
    };
    this.arrange(this.list, state.sessions.filter((session) => !sessionById(session.parent) && !isAway(session) && matches(session)));

    const away = state.sessions.filter((session) => isAway(session) && matches(session));
    this.archive.hidden = !away.length;
    this.archiveButton.ariaExpanded = String(this.showsArchive);
    const isBusy = away.some(isAtWork);
    keep(this.archiveButton, [away.length, isBusy], () => [icon('chevron', 13), `Archived (${away.length})`, isBusy && dot('working')]);
    this.arrange(this.archiveList, this.showsArchive ? away : []);
  }

  openArchive(isOpen) {
    this.showsArchive = isOpen;
    remember('archive', isOpen || null);
    this.draw();
  }

  // Puts the rows of these chats into a list, and moves only those that aren't in their place.
  arrange(list, sessions) {
    sessions.forEach((session, i) => {
      if (!this.rows.has(session.id)) this.rows.set(session.id, new Row(this, session.id));
      const row = this.rows.get(session.id);
      if (list.children[i] !== row.element) list.insertBefore(row.element, list.children[i] ?? null);
      row.update(session);
    });
    while (list.children.length > sessions.length) list.lastChild.remove();
  }

  fold(id, folded) {
    if (folded) this.folded.add(id);
    else this.folded.delete(id);
    remember('folded', [...this.folded].filter(sessionById));
    this.draw();
  }
}

class Row {
  constructor(rail, id) {
    this.rail = rail;
    this.id = id;
    this.mark = h('span');
    this.model = h('span.clip');
    this.time = h('time');
    this.status = h('span.agent-status');
    this.title = h('span.clip');
    this.now = h('span.agent-now');
    this.bottom = h('span.agent-bottom');
    this.button = h('button.agent-row', { type: 'button', onclick: () => openChat(id) }, h('span.agent-top', this.mark, this.model, this.time, this.status), h('span.agent-title', this.title), this.now, this.bottom);
    this.more = iconButton('more', 'More', () => this.menu(), { className: 'icon-button agent-more' });
    this.foldButton = h('button.agent-fold', { type: 'button', onclick: () => rail.fold(id, !rail.folded.has(id)) });
    this.helpers = h('ul');
    this.element = h('li.agent', this.button, this.more, this.foldButton, this.helpers);
    onContextMenu(this.element, (at) => this.menu(at));
  }

  menu(at) {
    openChatMenu(this.more, this.session, () => rename(this.title.parentElement, this.session), at);
  }

  update(session) {
    const parent = sessionById(session.parent);
    this.session = session;
    keep(this.mark, session.agent, () => mark(session.agent));
    write(this.model, session.model ?? agentName(session.agent));
    keep(this.status, session.status, () => [dot(statusOf(session)[0]), statusOf(session)[1]]);
    write(this.title, session.title);
    this.button.title = session.title;

    const isBusy = session.status === 'working';
    const activity = plain(session.activity);
    this.now.hidden = !activity || (!!parent && !isBusy);
    keep(this.now, [isBusy, activity], () => [isBusy && icon('wrench', 11), h('span.clip', activity)]);

    const { effort, target } = session;
    const [dotState, board] = target ? placeOf(target) : [];
    this.bottom.hidden = !!parent && target === parent.target && effort === parent.effort; // a helper says only what is different
    keep(this.bottom, [effort, dotState, board], () => [effort && h('span.chip', effort), board && h('span.chip', dot(dotState), h('span.clip', board))]);
    this.button.ariaCurrent = String(session.id === state.session);
    this.tick();

    const helpers = helpersOf(session.id).filter((helper) => !isAway(helper));
    const holdsOpenChat = helpers.some((helper) => helper.id === state.session);
    const isFolded = this.rail.folded.has(session.id) && !holdsOpenChat;
    this.foldButton.hidden = !helpers.length;
    this.foldButton.ariaExpanded = String(!isFolded);
    keep(this.foldButton, helperCount(helpers), () => [icon('chevron', 13), helperCount(helpers)]);
    this.helpers.hidden = !helpers.length || isFolded;
    this.rail.arrange(this.helpers, isFolded ? [] : helpers);
  }

  tick() {
    const { status, turn_started_at: started, updated_at: updated } = this.session;
    write(this.time, status === 'working' && started ? duration(Date.now() - started) : ago(updated));
  }
}

export function helperCount(helpers) {
  const done = helpers.filter((helper) => !isAtWork(helper)).length;
  return `${helpers.length} helper${helpers.length > 1 ? 's' : ''}${done < helpers.length ? `, ${done} done` : ''}`;
}

// "● ESP32-S3 · ttyACM0" for a real board, "○ Pico · virtual" for one on the screen: the state of its dot, and the words.
function placeOf(target) {
  const device = deviceById(target);
  const where = isVirtual(target) ? 'virtual' : device?.port?.split('/').pop();
  const state = isVirtual(target) ? 'off' : !device ? 'failed' : device.busy ? 'attention' : 'ready';
  return [state, [targetName(target), where].filter(Boolean).join(' · ')];
}

// ---- What can be done with a chat ----------------------------------------------------------

// The row of a chat and its header have the same menu. rename: puts a field where the name stands. at: where the pointer is, if it isn't the button that was pressed.
export function openChatMenu(anchor, session, rename, at) {
  const { archived } = session;
  openMenu(
    anchor,
    [
      { label: 'Rename', icon: icon('edit', 14), pick: rename },
      { label: archived ? 'Unarchive' : 'Archive', icon: icon(archived ? 'unarchive' : 'archive', 14), pick: () => attempt(() => archive(session, !archived)) },
      { label: 'Delete', icon: icon('trash', 14), danger: true, pick: () => remove(session) },
    ],
    { align: 'end', at },
  );
}

// Lays a field over the name of a chat, with the text in the same place. Enter or a press elsewhere saves, Escape doesn't.
export function rename(title, session) {
  const before = document.activeElement;
  const field = h('input.field.rename', { value: session.title, maxLength: 200, 'aria-label': 'Name' });
  let isOver = false;
  const end = async (isKept) => {
    if (isOver) return;
    isOver = true;
    const name = field.value.trim();
    if (isKept && name && name !== session.title) await attempt(async () => put('sessions', await api.changeSession(session.id, { title: name })));
    title.style.visibility = '';
    field.remove();
  };
  field.addEventListener('blur', () => end(true));
  field.addEventListener('keydown', (event) => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault(); // or this Enter would also press the button that gets the focus back
    end(event.key === 'Enter');
    before.focus({ preventScroll: true });
  });
  const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = title;
  for (const [name, value] of Object.entries({ left: left - 7, top: top - 3, width: width + 14, height: height + 6 })) field.style.setProperty(name, `${value}px`);
  title.style.visibility = 'hidden';
  title.offsetParent.append(field);
  field.focus();
  field.select();
}

// A chat that was put away leaves the screen too.
async function archive(session, archived) {
  put('sessions', await api.changeSession(session.id, { archived }));
  if (archived && state.session === session.id) openChat(nextChat());
}

// Asks first, unless there is nothing to lose: nobody has written to it, and it is at rest.
function remove(session) {
  const helpers = helpersOf(session.id).length;
  if (isBlank(session.id) && !isAtWork(session) && !helpers) return attempt(() => api.removeSession(session.id));
  const also = helpers ? ` and its ${helpers === 1 ? 'helper' : `${helpers} helpers`}` : '';
  openDialog('small', 'Delete this chat?', (sheet, close) => {
    const confirmed = () => {
      close();
      return attempt(() => api.removeSession(session.id));
    };
    sheet.append(
      h('div.sheet-body', h('p', `“${session.title}”${also} will be deleted. The files in ${shortPath(session.cwd, state.home)} stay.`), isAtWork(session) && h('p', 'It is still at work, and that stops too.')),
      h('footer.sheet-foot', button('Cancel', close, { kind: 'ghost', autofocus: true }), button('Delete', confirmed, { kind: 'danger' })),
    );
  });
}
