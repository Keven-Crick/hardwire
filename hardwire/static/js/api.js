// Everything the page says to the server, and the only file that knows its addresses and message names.
// The format is described in hardwire/contracts/api-contract.json. A cookie set by the server grants access,
// so no script here ever holds a token.
import { state } from './store.js';

async function request(method, path, body) {
  const isRaw = body instanceof Blob;
  const response = await fetch(path, {
    method,
    headers: body && !isRaw ? { 'content-type': 'application/json' } : {},
    body: isRaw ? body : body && JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null);
  if (response.ok) return answer;
  throw failure(answer?.error ?? { message: `The server answered ${response.status} ${response.statusText}.` }, response.status);
}

// The server's error object as an Error. `detail` keeps its other fields: last_lines, get, fix, log.
const failure = (detail, status) => Object.assign(new Error(detail.message), { detail, status });

export async function download(url) {
  const response = await fetch(url);
  if (response.ok) return new Uint8Array(await response.arrayBuffer());
  const answer = await response.json().catch(() => null);
  throw failure(answer?.error ?? { message: `${url} answered ${response.status}.` }, response.status);
}

const q = encodeURIComponent;

// ---- Where things are that the 3D view and the build guide show. In a guide that was saved as one file all of it is in there, and packed.js stands in the place of this file

export const ours = (path) => `/static/${path}`; // a file of this page
export const pictureAt = (drawing) => drawing; // our own picture of a part, from drawingOf()
export const photoAt = (image) => `/api/attachments/${image}`;
export const fileAt = (session, path) => `/api/wiring/file?session=${q(session)}&path=${q(path)}`; // a 3D model in the folder of a chat

// What the printed case of a plan needs: { extras } from extrasOf() in enclosure.js, or { error }. It takes a moment, so a worker does it. signal: an AbortSignal that ends it, and then the answer is empty.
export function fitCase(job, signal) {
  return new Promise((done) => {
    const worker = new Worker(new URL('../enclosure_worker.js', import.meta.url), { type: 'module' });
    const stop = (answer) => (worker.terminate(), done(answer));
    worker.onmessage = ({ data }) => stop(data);
    worker.onerror = ({ message }) => stop({ error: message });
    signal?.addEventListener('abort', () => stop({}));
    worker.postMessage(job);
  });
}

async function smaller(file) {
  const picture = await createImageBitmap(file);
  const { width, height } = picture;
  const k = Math.min(1, 2600 / Math.max(width, height)); // no provider looks at more pixels than that
  const canvas = new OffscreenCanvas(Math.round(width * k), Math.round(height * k));
  canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}

export const api = {
  state: () => request('GET', '/api/state'),

  createSession: (options) => request('POST', '/api/sessions', options),
  changeSession: (id, change) => request('PATCH', `/api/sessions/${q(id)}`, change),
  removeSession: (id) => request('DELETE', `/api/sessions/${q(id)}`),
  takeBack: async (id, message) => (await request('DELETE', `/api/sessions/${q(id)}/queued/${q(message)}`)).prompt,

  // The server keeps the file as it is. Of a large photo the agent gets a smaller copy: a phone makes 3 to 8 MB, and some providers take no more than 5 for a picture, or 20 for a message.
  async attach(file) {
    const keep = (blob) => request('POST', `/api/attachments?name=${q(file.name)}`, blob);
    const block = await keep(file);
    const isTooMuch = /^image\//.test(file.type) && (file.size > 2e6 || !/\/(png|jpeg|gif|webp)$/.test(file.type)); // Safari can also read the format of an iPhone
    const copy = isTooMuch && (await smaller(file).catch(() => null)); // none if this browser can't
    return copy ? { ...block, small: (await keep(copy)).uri } : block;
  },
  importSchematic: async (session, files, replace) => {
    const pack = async (file) => ({ name: file.name, data: new Uint8Array(await file.arrayBuffer()).toBase64() });
    return request('POST', '/api/wiring/import', { session, replace, files: await Promise.all(files.map(pack)) });
  },
  // What of the folder of a chat can go into a build guide that somebody saves as one file, and the way back: such a file becomes the plan
  sharable: (session) => request('GET', `/api/wiring/guide?session=${q(session)}`),
  drawn: (session, plan) => request('POST', `/api/wiring/guide/picture?session=${q(session)}`, { plan }), // { png, view }, for a browser that can't draw the wiring itself
  importGuide: (session, file, replace) => request('POST', `/api/wiring/guide?session=${q(session)}&name=${q(file.name)}${replace ? '&replace=1' : ''}`, file.slice()), // without its type
  findFiles: async (session, text) => (await request('GET', `/api/files?session=${q(session)}&q=${q(text)}`)).files,
  folder: (path) => request('GET', path ? `/api/fs?path=${q(path)}` : '/api/fs'),
  makeFolder: (path, name) => request('POST', '/api/fs', { path, name }),

  changeAgent: (id, change) => request('PUT', `/api/agents/${q(id)}`, change),
  checkAgent: (id) => request('POST', `/api/agents/${q(id)}/check`),
  login: (id, method) => request('POST', `/api/agents/${q(id)}/login`, { method_id: method }),
  logout: (id) => request('POST', `/api/agents/${q(id)}/logout`),
  saveSettings: (settings) => request('PUT', '/api/settings', settings),
  voice: () => request('GET', '/api/voice'),
  changeVoice: (agent, change) => request('PUT', `/api/voice/${q(agent)}`, change),
  call: () => new WebSocket(`ws://${location.host}/ws/voice`), // one for each call. What goes over it is in contracts/voice-api.json
  lookForUpdate: () => request('GET', '/api/update'),
  leave: (how) => request('POST', `/api/${how}`, {}), // update, restart or stop

  openInSlicer: (session, slicer, name, file) => request('POST', `/api/enclosure/open-slicer?session=${q(session)}&slicer=${q(slicer)}&name=${q(name)}`, file),
  nameDevice: (id, board) => request('PATCH', `/api/devices/${q(id)}`, { board }), // what a serial adapter can't tell
  importImage: (file, board) => request('POST', `/api/artifacts?name=${q(file.name)}${board ? `&board=${q(board)}` : ''}`, file),
  unwindTable: (id) => `/api/artifacts/${q(id)}/unwind?${state.version}`, // an address, for the worker of a board. The browser keeps what is there until Hardwire is updated
  resolvePaths: async (id, paths, session) => (await request('POST', `/api/artifacts/${q(id)}/resolve`, { paths, session: session ?? null })).found,
  cancelJob: (id) => request('POST', `/api/jobs/${q(id)}/cancel`),

  // What a parts list with these lines would say, without saving it
  count: async (items) => (await request('POST', '/api/inventory/count', { items })).items,

  // Runs a verb (build, flash, reset, ...) through the same code an agent uses, and returns its result.
  run: async (name, args = {}, session = state.session) => {
    let end = await request('POST', '/api/run', { session, name, arguments: args });
    if (end.state === 'running') end = await jobEnd(end.job); // it took longer than the request may
    if (end.state === 'cancelled') throw failure({ message: `The ${name} was stopped.` });
    if (end.state === 'failed') throw failure(end.error);
    return end.result ?? {};
  },
};

const ends = new Map(); // job id -> what to call when it ends

function jobEnd(id) {
  const job = state.jobs.find((j) => j.id === id && j.state !== 'running');
  return job ?? new Promise((resolve) => ends.set(id, resolve));
}

export function jobEnded(job) {
  ends.get(job.id)?.(job);
  ends.delete(job.id);
}

// One socket carries everything live. After a break it reconnects, and the server speaks first with hello.
export class Socket {
  constructor({ message, status }) {
    this.message = message;
    this.status = status;
    this.wait = 500;
  }

  open() {
    this.ws = new WebSocket(`ws://${location.host}/ws`);
    this.ws.onmessage = ({ data }) => this.message(JSON.parse(data));
    this.ws.onopen = () => (this.wait = 500);
    this.ws.onclose = () => {
      this.status(false);
      setTimeout(() => this.open(), this.wait);
      this.wait = Math.min(this.wait * 2, 5000);
    };
  }

  // True if it went out. Nothing is queued: a message sent into a dead connection should be seen to fail.
  send(message) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }
}
