// Puts the page together: the agents, the chat and the workbench, and which of them a small screen shows.
import { Chat } from './chat.js';
import { copyText, dot, h, hasFiles, iconButton, notify, segmented } from './dom.js';
import { gutter } from './gutter.js';
import { openLaunch } from './launch.js';
import { connect } from './live.js';
import { Rail } from './rail.js';
import { openSettings } from './settings.js';
import { currentSession, remember, remembered, set, state, watch } from './store.js';
import { leave } from './updates.js';
import { Workbench } from './workbench.js';

const phone = matchMedia('(max-width: 760px)');
const narrow = matchMedia('(max-width: 1080px)'); // the agents slide in over the page
const A_WHILE = 60e3; // ms that #workbench stays with an agent after its last step, so that two at work don't take it from each other

async function launch(options) {
  const isStarted = await openLaunch({ ...options, settings: openSettings });
  if (!isStarted) return false;
  showChat();
  chat.focus();
  return true;
}

const rail = new Rail({ launch: () => launch(), settings: () => openSettings(), update: () => (openSettings('about'), state.update.possible && leave('update')), close: () => showRail(false) });
const chat = new Chat({ launch, settings: openSettings, openRail: () => showRail(narrow.matches || app.dataset.rail === 'closed'), toggleWork: () => setWork(app.dataset.work === 'closed' ? 'open' : 'closed') });
const work = new Workbench({
  // An agent in another program can't be written to from here, so the user takes the text there. -> true if all of it is in the message box
  ask: async (text, attachments) => {
    if (app.dataset.mode !== 'workbench' && currentSession()?.can_prompt !== false) {
      showChat();
      chat.ask(text, attachments);
      return true;
    }
    if (await copyText(text)) notify(`Copied. Paste it to your agent${attachments?.length ? ', with the files' : ''}.`);
  },
  front: (tab) => setView(tab),
  widen: () => setWork(app.dataset.work === 'wide' ? 'open' : 'wide'),
  close: () => setWork('closed'),
});

// One column at a time on a phone.
const views = segmented('View', [['chat', 'Chat'], ['wiring', 'Wiring'], ['screen', 'Screen'], ['guide', 'Guide'], ['parts', 'Parts']], (view) => setView(view));
function mark(id, kind) {
  const tab = views.querySelector(`[value="${id}"]`);
  if (tab.mark === kind) return;
  tab.mark = kind;
  tab.querySelector('.dot')?.remove();
  if (kind) tab.append(dot(kind));
}
work.onmark = (id, on) => mark(id, on && 'ready');

const app = h(
  'div.app',
  { dataset: { rail: remembered('rail', 'open'), work: remembered('work', 'open'), view: 'chat' } },
  h('header.phone-bar', iconButton('menu', 'Agents', () => showRail(true)), views),
  rail.element,
  gutter({ side: 'rail', name: 'railWidth', label: 'Width of the agents', start: 268, min: 200, max: 440, step: 12, measure: (event) => event.clientX, apply: (width) => rail.element.style.setProperty('--rail', `${width}px`) }),
  chat.element,
  gutter({ side: 'work', name: 'split', label: 'Width of the chat', start: 46, min: 25, max: 75, measure: shareOfChat, apply: (share) => document.documentElement.style.setProperty('--split', 1 - share / 100) }),
  work.element,
  h('div.scrim', { onclick: () => showRail(false) }),
);
document.body.append(app);

function shareOfChat({ clientX }) {
  const left = chat.element.getBoundingClientRect().left;
  return ((clientX - left) / (innerWidth - left)) * 100;
}

function showRail(open) {
  if (narrow.matches) {
    app.dataset.drawer = open ? 'open' : 'closed';
    return;
  }
  app.dataset.rail = open ? 'open' : 'closed';
  remember('rail', app.dataset.rail);
}

function setWork(mode) {
  app.dataset.work = mode;
  remember('work', mode === 'wide' ? 'open' : mode);
  arrange();
}

function setView(view) {
  app.dataset.view = view;
  if (view !== 'chat' && work.open !== view) work.show(view);
  arrange();
}

// Another column may have all the room.
function showChat() {
  if (app.dataset.work === 'wide') setWork('open');
  setView('chat');
}

function arrange() {
  views.select(app.dataset.view);
  work.setHidden(app.dataset.mode !== 'workbench' && (phone.matches ? app.dataset.view === 'chat' : app.dataset.work === 'closed'));
}

// With #workbench in the address there is only the workbench, for a window beside an editor or a terminal. What this browser remembers about its columns stays.
// Nobody can choose a chat there, so it goes along with the agent at work. If one asks the user something, or Hardwire is gone, the whole page is there to say so.
let front; // the chat whose question is on the screen, or null while the user looks into another one. undefined: nobody asks
function dock() {
  const isWanted = location.hash === '#workbench';
  const [now, before] = [currentSession(), front];
  const waiting = isWanted ? state.sessions.filter((session) => session.status === 'needs_you') : [];
  let next = now;
  if (waiting.length) {
    // The next question comes if nobody has asked before, or as soon as the one on the screen has its answer
    if (!waiting.includes(now) && (before === undefined || before === now?.id)) next = waiting[0];
    front = waiting.includes(next) ? next.id : null;
  } else {
    const isFree = isWanted && now?.status !== 'working' && Date.now() - (now?.updated_at ?? 0) > A_WHILE;
    if (isFree) next = state.sessions.find((session) => session.status === 'working' && !session.parent) ?? now;
    front = undefined;
  }
  if (next !== now) set({ session: next.id, target: next.target ?? state.target });
  const mode = isWanted && !waiting.length && state.online !== false ? 'workbench' : 'all';
  if (mode === app.dataset.mode && (!front || front === before)) return;
  Object.assign(app.dataset, { mode, view: 'chat', work: mode === 'workbench' ? 'open' : remembered('work', 'open') });
  arrange();
}

phone.addEventListener('change', arrange);
narrow.addEventListener('change', () => (app.dataset.drawer = 'closed'));
addEventListener('hashchange', dock);
watch('sessions session online', dock);

watch('session', () => {
  app.dataset.drawer = 'closed'; // the chosen chat is behind it
  chat.focus();
});
watch('sessions session', () => {
  const waiting = state.sessions.filter((session) => session.status === 'needs_you').length;
  document.title = `${waiting ? `(${waiting}) ` : ''}${currentSession()?.title ?? 'Hardwire'}${currentSession() ? ' · Hardwire' : ''}`;
  mark('chat', currentSession()?.status === 'needs_you' && 'attention'); // it may be behind another tab
});

// What nobody takes would replace the page: a file, and also a link from another window. Text may still be dragged into a field.
addEventListener('dragover', (event) => {
  const isForField = !hasFiles(event) && event.target.closest?.('input, textarea');
  if (event.defaultPrevented || isForField) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'none';
});

connect();
