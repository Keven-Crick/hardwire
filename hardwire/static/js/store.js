// What the page knows, and who wants to hear when it changes.

export const state = {
  online: null, // null until the server first speaks, then whether it is reachable
  version: '',
  home: '',
  sessions: [],
  agents: [],
  devices: [],
  boards: [],
  tools: [],
  slicers: [], // those on this computer: { id, name, path }
  rea: null, // the reverse engineering program: { path, version, engines, get, error }
  jobs: [], // running ones, and those that ended while the page was open
  recent_folders: [],
  settings: { baud: 115200, voice_in: true, voice_out: false, look_up: true, rea_enabled: true, helpers: 4, helper_depth: 3, check_updates: true, port: null, bench: {} },
  update: { latest: null, newer: false, possible: false }, // of Hardwire itself
  leaving: null, // what Hardwire is about to do: update, restart or stop, and again while it ends and starts
  trouble: null, // why the last update didn't work: { message, last_lines }
  logins: {}, // agent id -> its sign-in in progress
  voice: null, // who can hear and speak, and how the next call of each agent goes. null until that is known. See lookWhoHears() in voice.js
  wirings: {}, // chat id -> { path, wiring, problems }: the wiring.json in its folder
  casing: 'off', // does the 3D view show the device in its printed case: off, translucent, solid or exploded
  ticks: {}, // name of a plan in localStorage -> ids of the steps that are done, see build_guide.js
  sims: {}, // "chat board" -> { running, artifact, error } of a virtual board that runs on the server

  session: null, // id of the chat on screen
  target: null, // what the stage shows: sim:<board>, a device id, or null while waiting for a board to be plugged in
};

const listeners = [];
let pending = null;

// Calls fn once now, then after any of the named fields change. Returns a function that ends it.
export function watch(keys, fn) {
  const listener = { keys: keys.split(' '), fn };
  listeners.push(listener);
  fn();
  return () => void listeners.splice(listeners.indexOf(listener), 1);
}

// Several changes in one turn of the event loop lead to one call per listener.
export function set(patch) {
  Object.assign(state, patch);
  if (!pending) {
    pending = new Set();
    queueMicrotask(() => {
      const changed = pending;
      pending = null;
      for (const { keys, fn } of [...listeners]) if (keys.some((key) => changed.has(key))) fn();
    });
  }
  for (const key of Object.keys(patch)) pending.add(key);
}

// Puts one row into a list by id, in place if it is already there.
export function put(key, row, { first = false } = {}) {
  const list = state[key];
  const at = list.findIndex((other) => other.id === row.id);
  set({ [key]: at >= 0 ? list.with(at, row) : first ? [row, ...list] : [...list, row] });
}

export const sessionById = (id) => state.sessions.find((s) => s.id === id) ?? null;
export const currentSession = () => sessionById(state.session);
export const helpersOf = (id) => state.sessions.filter((s) => s.parent === id).reverse(); // the list is newest first
export const isAway = (session) => session.archived && session.status !== 'needs_you'; // one that waits for your answer is back until it has it
export const nextChat = () => state.sessions.find((s) => !s.parent && !isAway(s))?.id ?? null; // to show when there is no other wish
export const isAtWork = (session) => ['working', 'waiting', 'needs_you'].includes(session.status); // it goes on by itself, or once you have answered
export const agentById = (id) => state.agents.find((a) => a.id === id);
export const agentName = (id) => agentById(id)?.name ?? id;
export const boardById = (id) => state.boards.find((b) => b.id === id);
export const deviceById = (id) => state.devices.find((d) => d.id === id);

// Chips have ids in lower case. This is how their makers write them.
export const chipName = (chip) => chip?.toUpperCase().replace(/^ATMEGA/, 'ATmega').replace(/^NRF/, 'nRF').replace(/^IMXRT/, 'i.MX RT');

export const isVirtual = (target) => !!target?.startsWith('sim:');

// The name of a board, real or virtual, for people.
export function targetName(target) {
  if (!target) return 'No board';
  if (isVirtual(target)) return boardById(target.slice(4))?.name ?? target.slice(4);
  const device = deviceById(target);
  return device ? deviceName(device) : 'Unplugged board';
}
export const deviceName = (device) => boardById(device.board)?.name ?? chipName(device.chip) ?? device.product;

// An agent can be started when its program or server is there and nothing says it is signed out.
export const isReady = (agent) => agent.installed && !(agent.kind === 'api' && !agent.api_key.set) && agent.auth?.state !== 'unauthenticated';

// Choices that belong to this browser, not to the server.
export function remembered(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(`hardwire.${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
}
export function remember(key, value) {
  try {
    if (value === undefined || value === null || value === '') localStorage.removeItem(`hardwire.${key}`);
    else localStorage.setItem(`hardwire.${key}`, JSON.stringify(value));
  } catch {}
}

// Dropped firmware images can be several megabytes, so they live in IndexedDB rather than localStorage.
const DB_NAME = 'hardwire';
const STORE_NAME = 'firmware';
let dbPromise = null;

function openFirmwareDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return (dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  }));
}

export async function saveFirmware(key, record) {
  const db = await openFirmwareDb();
  if (!db) return { ok: false, error: 'Browser storage (IndexedDB) is unavailable.' };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, key);
      tx.oncomplete = () => resolve({ ok: true });
      tx.onerror = () => resolve({ ok: false, error: tx.error?.message || 'Could not save firmware to browser storage.' });
      tx.onabort = () => resolve({ ok: false, error: tx.error?.message || 'Saving firmware to browser storage was aborted.' });
    } catch (error) {
      resolve({ ok: false, error: error?.message || 'Could not save firmware to browser storage.' });
    }
  });
}

export async function loadFirmware(key) {
  const db = await openFirmwareDb();
  if (!db) return { ok: false, error: 'Browser storage (IndexedDB) is unavailable.' };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve({ ok: true, value: req.result ?? null });
      req.onerror = () => resolve({ ok: false, error: req.error?.message || 'Could not read firmware from browser storage.' });
    } catch (error) {
      resolve({ ok: false, error: error?.message || 'Could not read firmware from browser storage.' });
    }
  });
}

export async function removeFirmware(key) {
  const db = await openFirmwareDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function forgetFirmware(session) {
  const db = await openFirmwareDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        for (const key of req.result) if (typeof key === 'string' && key.includes(session)) store.delete(key);
      };
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Everything about a chat that was deleted: its draft, its files, its firmware.
export function forget(session) {
  for (const key of Object.keys(localStorage)) if (key.startsWith('hardwire.') && key.includes(session)) localStorage.removeItem(key);
  forgetFirmware(session);
}

// Options of an agent or a chat by purpose. ACP calls the reasoning level "thought_level".
export const option = (options, category) => options?.find((o) => o.category === category && o.type === 'select');
export const choices = (o) => (o?.options ?? []).flatMap((entry) => (entry.options ? entry.options.map((x) => ({ ...x, group: entry.name })) : [entry]));
export const choiceName = (o, value = o?.currentValue) => choices(o).find((c) => c.value === value)?.name ?? value ?? '';
