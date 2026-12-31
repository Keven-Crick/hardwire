// The live connection: chats, boards and serial ports as they happen. Views read from here and act through it.
import { api, jobEnded, Socket } from './api.js';
import { attempt, notify } from './dom.js';
import { SerialLog } from './serial-log.js';
import { BENCHES } from './sim/bench.js';
import { currentSession, deviceById, forget, isVirtual, nextChat, put, remember, remembered, sessionById, set, state } from './store.js';
import { Thread } from './thread.js';
import { VirtualBoard } from './virtual.js';

const MAX_BOARDS = 4; // each one holds a whole chip in memory
const MAX_JOBS = 40;

const threads = new Map(); // chat id -> Thread
const boards = new Map(); // "chat target" -> VirtualBoard, for chips that run in this page
const logs = new Map(); // device id or "chat board" -> SerialLog, for everything that runs elsewhere

// True for a virtual board whose chip is emulated in this page. The others run on the server.
export const runsHere = (target) => isVirtual(target) && target.slice(4) in BENCHES;

// ---- The socket ----------------------------------------------------------------------------

let held = null; // messages that arrive while the full state is on its way
const others = new Map(); // message type -> functions of the other tabs

function deliver(message) {
  receive[message.t]?.(message);
  for (const fn of others.get(message.t) ?? []) fn(message);
}

// For parts of the page that have messages of their own, such as the inventory.
export function onMessage(type, fn) {
  others.set(type, [...(others.get(type) ?? []), fn]);
}

const socket = new Socket({
  message: (message) => (held && message.t !== 'hello' ? held.push(message) : deliver(message)),
  status: () => set({ online: false }),
});

export const connect = () => socket.open();

export function send(message) {
  if (socket.send(message)) return true;
  notify('Hardwire isn’t running. Start it again in your terminal.', 'error');
  return false;
}

const receive = {
  async hello({ epoch, version }) {
    if (state.version && version !== state.version) return location.reload(); // Hardwire was updated, and its page with it
    const before = remembered('version');
    if (before && before !== version) notify(`Hardwire is now version ${version}.`);
    remember('version', version);
    if (epoch !== state.epoch) {
      threads.clear(); // a new log: nothing we hold is part of it
      set({ wirings: {} });
    }
    held = [];
    const fresh = await api.state().catch(() => null);
    if (!fresh) return; // it went away again; the socket will say hello once more
    set({ ...fresh, epoch, version, online: true, sims: {} }); // those that still run are reported with their chat
    for (const [id, thread] of threads) socket.send({ op: 'open', session: id, after_seq: thread.seq });
    if (!sessionById(state.session)) openChat(sessionById(remembered('session'))?.id ?? nextChat());
    follow();
    const waiting = held;
    held = null;
    waiting.forEach(deliver);
  },

  event(message) {
    threads.get(message.session)?.apply(message);
  },

  session({ session }) {
    const before = state.sessions.find((s) => s.id === session.id);
    put('sessions', session, { first: true });
    if (session.id === state.session && session.target && session.target !== before?.target) set({ target: session.target });
    for (const board of boards.values()) if (board.session === session.id) board.keep({ busy: session.status === 'working' });
    follow();
  },

  session_removed({ id }) {
    const { parent } = state.sessions.find((s) => s.id === id) ?? {};
    const { [id]: _, ...wirings } = state.wirings;
    set({ sessions: state.sessions.filter((s) => s.id !== id), wirings });
    threads.delete(id);
    for (const [key, board] of boards) {
      if (board.session !== id) continue;
      board.close();
      boards.delete(key);
    }
    if (state.session === id) openChat(sessionById(parent)?.id ?? nextChat());
    forget(id);
  },

  // The plan of what is wired to what: the file wiring.json in the folder of a chat.
  wiring({ session, path, wiring, problems }) {
    set({ wirings: { ...state.wirings, [session]: { path, wiring, problems } } });
    if (session === state.session) followPlan();
    for (const board of boards.values()) if (board.session === session) board.setWired({ wiring, problems });
  },

  devices({ devices }) {
    const arrived = devices.find((d) => !deviceById(d.id) && d.mode !== 'probe');
    // What the log holds is from a program that goes away now. The first lines of the next one come before its flash is reported as done.
    for (const { id, busy } of devices) if (['flash', 'erase'].includes(busy) && deviceById(id)?.busy !== busy) logFor(id).clear();
    set({ devices });
    if (state.target === null && arrived) chooseTarget(arrived.id); // the stage was waiting for it
  },

  update({ update }) {
    set({ update });
  },

  agent({ agent }) {
    put('agents', agent);
  },

  login({ agent, state: progress, error }) {
    const { [agent]: _, ...others } = state.logins;
    set({ logins: progress === 'done' ? others : { ...others, [agent]: { state: progress, error } } });
  },

  serial({ device, session, data }) {
    logFor(device, session).push(Uint8Array.fromBase64(data));
  },

  job({ job }) {
    put('jobs', job);
    if (job.state !== 'running') jobEnded(job);
    if (state.jobs.length > MAX_JOBS) set({ jobs: state.jobs.slice(-MAX_JOBS) });
  },

  // A virtual board that runs on the server. Another program starts with an empty log.
  sim_state({ device, session, running, artifact, error }) {
    const key = `${session} ${device}`;
    if (running && state.sims[key]?.running === false) logFor(device, session).clear();
    set({ sims: { ...state.sims, [key]: { running, artifact, error } } });
  },

  rea({ rea }) {
    set({ rea });
  },

  // An agent uses the virtual board in this page.
  async sim({ id, session, device, op, args }) {
    const reply = { op: 'sim_reply', id };
    try {
      reply.result = await boardFor(session, device).perform(op, args);
    } catch (error) {
      reply.error = error.message;
    }
    socket.send(reply);
  },

  // An agent wants the printed case, and this computer has no Node.js that could make it. The worker sends it to Hardwire by itself.
  case(job) {
    new Worker(new URL('../enclosure_worker.js', import.meta.url), { type: 'module' }).postMessage(job);
  },

  error({ error }) {
    notify(error.message, 'error');
  },
};

// ---- Chats ---------------------------------------------------------------------------------

export function threadFor(id) {
  if (!id) return null;
  let thread = threads.get(id);
  if (!thread) {
    threads.set(id, (thread = new Thread()));
    socket.send({ op: 'open', session: id, after_seq: 0 });
  }
  return thread;
}

// Has nobody written to this chat or talked in it? False if this page doesn't know its log.
export function isBlank(id) {
  const thread = threads.get(id);
  return !!thread?.seq && !thread.items.some((item) => item.type === 'user' || item.type === 'voice');
}

// The page follows the chat on screen, and every chat at work: its agent may want to use its virtual board.
function follow() {
  for (const { id, status } of state.sessions) {
    if (id === state.session || status === 'working' || status === 'needs_you') threadFor(id);
  }
}

export function openChat(id) {
  const session = state.sessions.find((s) => s.id === id);
  remember('session', id);
  set({ session: id, target: session?.target ?? state.target ?? firstTarget() });
  followPlan();
  follow();
}

// The virtual board that the plan of this chat is made for, or undefined.
export function plannedBoard() {
  const plan = state.wirings[state.session]?.wiring;
  return plan && state.boards.find(({ id, sim }) => sim?.available && plan.parts.some((part) => part.type === (BENCHES[id]?.type ?? id)))?.id;
}

// A chat for which nobody has chosen a board gets that one. A real board stays on the stage.
function followPlan() {
  const planned = plannedBoard();
  if (planned && !currentSession()?.target && isVirtual(state.target)) set({ target: `sim:${planned}` });
}

// Without a chat: the board that was on the stage last time, if it's still there. A virtual one needs no hardware.
function firstTarget() {
  const last = remembered('target', null);
  return isVirtual(last) || deviceById(last) ? last : 'sim:pico';
}

export async function startChat(options) {
  const session = await api.createSession(options);
  set({ recent_folders: [session.cwd, ...state.recent_folders.filter((folder) => folder !== session.cwd)] });
  put('sessions', session, { first: true });
  openChat(session.id);
}

// ---- Boards --------------------------------------------------------------------------------

// Puts another board on the stage. The chat on screen works with that one from here on.
export function chooseTarget(target) {
  set({ target });
  remember('target', target);
  if (isVirtual(target)) remember('virtual', target.slice(4));
  const session = currentSession();
  if (target && session && session.target !== target) attempt(() => api.changeSession(session.id, { target }));
}

// Each chat has its own virtual board, so two agents can't get in each other's way.
export function boardFor(session, target) {
  const key = `${session ?? 'bench'} ${target}`;
  let board = boards.get(key);
  boards.delete(key);
  if (!board) {
    // Forget the one that was used longest ago. Its firmware is remembered, so it only starts over.
    const [old, spare] = [...boards].find(([, b]) => !b.need.visible && !b.need.busy) ?? [];
    if (spare && boards.size >= MAX_BOARDS) {
      spare.close();
      boards.delete(old);
    }
    board = new VirtualBoard(target.slice(4), `firmware.${key}`);
    board.session = session;
    const wired = session ? state.wirings[session] : { wiring: null, problems: [] };
    if (wired) board.setWired(wired); // else it comes with the messages of that chat
  }
  boards.set(key, board); // a Map keeps insertion order, so the last one used is last
  return board;
}

// What a real board prints, or a virtual one that runs on the server.
export function logFor(target, session = null) {
  const key = isVirtual(target) ? `${session} ${target}` : target;
  if (!logs.has(key)) logs.set(key, new SerialLog());
  return logs.get(key);
}
