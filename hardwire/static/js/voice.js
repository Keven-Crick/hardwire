// Voice calls: the user talks with the chat on screen. What the page and the server say to each other is in hardwire/contracts/voice-api.json.
// Calls draws the button and the strip above the message box. A Call holds everything that a call needs, and lets go of all of it at its end.
import { api } from './api.js';
import { button, fill, h, iconButton, write } from './dom.js';
import { icon } from './icons.js';
import { currentSession, remember, remembered, set, state, watch } from './store.js';

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
const synth = window.speechSynthesis;
synth?.getVoices(); // the browser fetches them only when somebody asks, and has them a moment later

// What this browser can do without a provider
const abilities = () => ({ hears: !!Recognition, speaks: !!synth?.getVoices().length });

export const KINDS = { realtime: 'Native Realtime', loop: 'Voice Loop' }; // the part of a way before the colon

// ---- Who hears and speaks? -----------------------------------------------------------------

let asked = 0;

// Asks Hardwire, which looks at the local servers too. The answer is in state.voice.
export async function lookWhoHears() {
  const mine = ++asked;
  const voice = await api.voice();
  if (mine === asked) set({ voice }); // else somebody has asked again since then, or chosen something
}

export async function chooseVoice(agent, wish) {
  const voice = await api.changeVoice(agent, wish);
  asked += 1;
  set({ voice });
}

// Who does what of a way, by name: { hears, speaks, model, voices, speed }. null is this browser, which takes what the speaker can't do.
export function partsOf(way) {
  const [kind, id] = way.split(':');
  const { name, [kind]: part } = state.voice.speakers[id];
  const does = (what) => (id !== 'browser' && (kind === 'realtime' || !part || part[what]) ? name : null); // without a part, its server is off now
  return { voices: [], speed: null, ...part, hears: does('hears'), speaks: does('speaks') };
}

// The same in a sentence, with the voice
export function howItGoes({ way, voice, speed }) {
  const { hears, speaks, model } = partsOf(way);
  const sound = [voice && `voice ${voice}`, speed !== 1 && `${speed}\u00d7`].filter(Boolean).join(', ');
  const end = sound ? `, ${sound}.` : '.';
  if (model) return `${hears} hears and speaks with ${model}${end}`;
  return hears === speaks ? `${hears ?? 'This browser'} hears you and reads the answers aloud${end}` : `${hears ?? 'This browser'} hears you, ${speaks ?? 'this browser'} reads the answers aloud${end}`;
}

const SHORT = { browser: 'Browser', google: 'Gemini', local: 'Local' }; // where the name is too long for the telephone

const language = () => remembered('voiceLanguage', '');

// The browser's own voices, those for the user's language first
export function browserVoices() {
  const [short] = (language() || navigator.language).split('-');
  const rank = (voice) => (voice.lang.startsWith(short) ? 0 : 2) + (voice.localService ? 0 : 1);
  return (synth?.getVoices() ?? []).toSorted((a, b) => rank(a) - rank(b));
}

// ---- When does the user speak? -------------------------------------------------------------

const PIECE = 40; // ms, what the microphone brings at a time
const BEGIN = 4; // so many loud pieces are a beginning, fewer are a click or a cough
const END = 20; // so many quiet ones are the end
const BEFORE = 8; // so many from before the beginning go along, or the first sound of a word is lost

const quantile = (values, share) => values.toSorted((a, b) => a - b)[Math.floor(values.length * share)];
const within = (low, value, high) => Math.min(high, Math.max(low, value));

// Follows how loud it is, in dB, against what the room sounds like without speech.
class Onset {
  room = []; // the last six seconds. Even fast speech has gaps in them, and a fan that was switched on has none
  echo = []; // what comes back while something plays
  after = 0;
  loud = 0;
  quiet = 0;
  isOn = false;

  // -> 'maybe' at the first sign, then 'begin' and 'end'. isPlaying: there is a voice in the room already, so it takes a clearly louder one
  hear(level, isPlaying) {
    this.after = isPlaying ? BEFORE : Math.max(0, this.after - 1); // a room sounds on for a moment
    const bar = this.bar();
    if (this.after && level < bar) keepLast(this.echo, level, 100);
    keepLast(this.room, level, 150);
    if (this.isOn) {
      this.quiet = level < bar - 5 ? this.quiet + 1 : 0;
      if (this.quiet < END) return null;
      this.reset();
      return 'end';
    }
    this.loud = level >= bar ? this.loud + 1 : Math.max(0, this.loud - 2);
    if (this.loud === 2) return 'maybe';
    if (this.loud < BEGIN) return null;
    this.isOn = true;
    this.quiet = 0;
    return 'begin';
  }

  bar() {
    const floor = this.room.length ? within(-60, quantile(this.room, 0.1), -25) : -60;
    if (!this.after) return floor + 12;
    if (this.echo.length < 10) return -14; // how loud it comes back isn't known yet
    return within(-45, Math.max(floor + 22, quantile(this.echo, 0.9) + 9), -14);
  }

  reset() {
    this.isOn = false;
    this.loud = this.quiet = 0;
  }
}

function keepLast(list, value, most) {
  list.push(value);
  if (list.length > most) list.shift();
}

// ---- Two voices ----------------------------------------------------------------------------

// Both play items one after the other and say on.sounding(item, { level, part }), on.silent(), on.played(item) and on.cut(item, ms).
// part: how much of what has come was heard, from 0 to 1, so that the words can go along.

// The sound of a provider
class ProviderVoice {
  constructor(context, on) {
    this.node = new AudioWorkletNode(context, 'call-speaker', { numberOfInputs: 0, outputChannelCount: [1] });
    this.node.connect(context.destination);
    this.node.port.onmessage = ({ data: { item, ms, left, level, played, cut, silent } }) => {
      if (item !== undefined) on.sounding(item, { level, part: ms / (ms + left || 1) });
      else if (played !== undefined) on.played(played);
      else if (cut !== undefined) on.cut(cut, Math.max(0, Math.round(ms - (context.outputLatency || 0) * 1000))); // the rest was still on its way to the ear
      else if (silent) on.silent();
    };
  }

  play(item, rate, pcm) {
    this.node.port.postMessage({ item, rate, pcm }, [pcm.buffer]);
  }

  end(item, rate) {
    this.node.port.postMessage({ item, rate, isAll: true });
  }

  lower(isLow) {
    this.node.port.postMessage({ loud: isLow ? 0.15 : 1 });
  }

  hush() {
    this.node.port.postMessage({ hush: true });
  }

  close() {
    this.node.port.onmessage = null;
    this.node.port.postMessage(null);
    this.node.disconnect();
  }
}

// speechSynthesis. It gives no sound to measure, only the moment at which each word begins.
class BrowserVoice {
  items = [];
  now = null; // { item, text, parts, done, ms, since }

  constructor(name, speed, on) {
    Object.assign(this, { name, speed, on });
  }

  say(item, text) {
    // Some voices give up in the middle of a long text and never say so. So that goes sentence by sentence.
    const parts = text.length < 180 ? [text] : text.split(/(?<=[.!?]["')\]]*\s+|[。！？\n])/);
    this.items.push({ item, text, parts: parts.filter((part) => part.trim()), done: 0, ms: 0, since: null });
    if (!this.now) this.next();
  }

  next() {
    this.now = this.items.shift() ?? null;
    if (this.now) this.speak(this.now);
    else this.on.silent();
  }

  speak(mine) {
    const part = mine.parts.shift();
    if (part === undefined) {
      this.on.played(mine.item);
      return this.next();
    }
    const words = new SpeechSynthesisUtterance(part);
    this.words = words; // or Chrome forgets it, and it never ends
    const voice = browserVoices().find(({ name, localService }) => (this.name ? name === this.name : localService)) ?? null;
    words.voice = voice;
    words.lang = voice?.lang ?? (language() || navigator.language);
    words.rate = this.speed;
    const tell = (at) => this.now === mine && this.on.sounding(mine.item, { level: 0.12, part: (mine.done + at) / mine.text.length });
    words.onstart = () => {
      mine.since = performance.now();
      tell(0);
    };
    words.onboundary = ({ charIndex }) => tell(charIndex);
    words.onend = () => {
      if (this.now !== mine) return;
      this.count(mine);
      mine.done += part.length;
      this.speak(mine);
    };
    words.onerror = ({ error }) => this.now === mine && this.on.failed(`This browser can’t read aloud (${error}). Choose another voice in the settings.`);
    synth.speak(words);
  }

  count(mine) {
    if (mine.since !== null) mine.ms += performance.now() - mine.since;
    mine.since = null;
  }

  // Its volume can't be changed in the middle of a sentence. So it holds its breath.
  lower(isLow) {
    if (!this.now) return;
    if (isLow) {
      this.count(this.now);
      synth.pause();
    } else {
      this.now.since = performance.now();
      synth.resume();
    }
  }

  hush() {
    const mine = this.now;
    if (!mine) return;
    this.count(mine);
    this.items = [];
    this.now = null;
    synth.cancel();
    synth.resume(); // a pause outlives what was paused
    this.on.cut(mine.item, Math.round(mine.ms));
    this.on.silent();
  }

  close() {
    this.items = [];
    this.now = null;
    synth.cancel();
    synth.resume();
  }
}

// ---- The browser hears ---------------------------------------------------------------------

const WHY = {
  'not-allowed': 'The browser doesn’t allow speech recognition on this page. Allow the microphone in the address bar, then call again.',
  'service-not-allowed': 'This browser has its speech recognition switched off.',
  'audio-capture': 'The browser can’t hear the microphone.',
  network: 'The speech recognition of this browser can’t be reached. Chrome and Edge need the internet for it.',
  'language-not-supported': 'This browser can’t understand the language you have chosen in the settings.',
};

// SpeechRecognition that goes on until it is told to stop. on.heard(text): what was understood since the last on.said(text). on.failed(why)
class BrowserEars {
  isWanted = false;
  isHeld = false; // the user says when they have finished
  isLocal = false;
  before = ''; // from a recognition that has ended by itself in the middle
  text = '';
  from = 0; // results before this one have been said
  shortLived = 0;

  constructor(track, on) {
    Object.assign(this, { track, on });
    this.language = language() || navigator.language;
  }

  // On this computer, if the browser has that for this language already. Nothing is downloaded without asking.
  async look() {
    const wish = { langs: [this.language], processLocally: true };
    this.isLocal = (await Recognition.available?.(wish).catch(() => null)) === 'available';
  }

  start(isHeld) {
    this.isHeld = isHeld;
    this.isWanted = true;
    this.open();
  }

  // Ends with what was said until now.
  finish() {
    this.isWanted = false;
    if (this.it) this.it.stop();
    else this.say();
  }

  abort() {
    this.isWanted = false;
    this.forget();
    this.it?.abort();
  }

  forget() {
    clearTimeout(this.timer);
    this.before = this.text = '';
  }

  open() {
    if (this.it) return; // onend comes back here
    const it = (this.it = new Recognition());
    it.continuous = it.interimResults = true;
    it.lang = this.language;
    if (this.isLocal) it.processLocally = true;
    this.from = 0;
    const since = performance.now();
    it.onresult = ({ results }) => {
      if (this.it !== it) return;
      const news = [...results].slice(this.from);
      this.count = results.length;
      this.isFinal = news.every((result) => result.isFinal);
      this.text = [this.before, ...news.map((result) => result[0].transcript)].join('').trimStart();
      this.on.heard(this.text);
      clearTimeout(this.timer);
      if (!this.isHeld) this.timer = setTimeout(() => this.say(), this.isFinal ? 700 : 1600);
    };
    it.onerror = ({ error }) => WHY[error] && this.on.failed(WHY[error]); // the others are silence and our own abort()
    it.onend = () => {
      if (this.it !== it) return;
      this.it = null;
      if (!this.isWanted) return this.say();
      this.before = this.text && `${this.text.trimEnd()} `;
      clearTimeout(this.timer);
      if (this.before && !this.isHeld) this.timer = setTimeout(() => this.say(), 700);
      this.shortLived = performance.now() - since < 400 ? this.shortLived + 1 : 0;
      if (this.shortLived < 5) this.open();
      else this.on.failed('The speech recognition of this browser stops again and again. Is another tab using it?');
    };
    it.start(this.track); // where a browser doesn't take the track, it listens to the usual microphone
  }

  say() {
    const text = this.text.trim();
    this.forget();
    this.from = this.count;
    if (this.it && !this.isFinal) this.it.abort(); // or the same words come once more when it is sure of them
    this.isFinal = true;
    if (text) this.on.said(text);
  }

  close() {
    this.abort();
    this.it = null;
  }
}

// In Chinese, Japanese and Thai each letter counts as a word, because nothing stands between them.
const wordsOf = (text) => text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu) ?? [];

// Is what the microphone has heard mostly what the voice was just saying? spoken: up to about where it is
function isEcho(heard, spoken) {
  const words = wordsOf(heard);
  const last = new Set(wordsOf(spoken).slice(-words.length - 12));
  return words.filter((word) => last.has(word)).length >= words.length * 0.6;
}

// ---- A call --------------------------------------------------------------------------------

const NO_MICROPHONE = {
  NotAllowedError: 'The browser may not use the microphone. Allow it in the address bar or in the settings of your computer, then call again.',
  NotFoundError: 'This computer has no microphone. Plug one in, then call again.',
  NotReadableError: 'The microphone can’t be opened. Another program may be using it.',
};

class Call {
  phase = 'connecting'; // then 'on', and 'over' at the end
  state = 'listening'; // what the server says: also thinking, working or needs_you
  activity = '';
  ready = null;
  error = null; // a sentence, if it didn't end because the user wanted it to
  heard = null; // { text, final }
  words = new Map(); // item -> its words so far
  gone = new Set(); // items that were cut. What still comes of them is late
  sounding = null; // { item, level, part } as long as something is audible
  silentSince = -1e9;
  level = 0; // of the microphone
  isMuted = false;
  isHeld = false;
  isSpeech = false; // between speech on and off
  waiting = []; // the last pieces from the microphone
  onset = new Onset();

  // changed() runs when something has to be drawn, over() once at the end.
  constructor({ session, way, wish, hands, changed, over }) {
    Object.assign(this, { session, way, wish, hands, changed, over });
  }

  async open() {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) return this.fail('This browser can’t make calls. Chrome, Edge, Firefox and Safari can, in a current version.');
    try {
      this.context = new AudioContext(); // still in the click, or the browser keeps it silent
      const listening = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then((stream) => {
        this.stream = stream;
        if (this.phase === 'over') this.letGo(); // the user has hung up while the browser was asking
      });
      await Promise.all([listening, this.context.audioWorklet.addModule(new URL('./sound-worklet.js', import.meta.url)), this.context.resume()]);
      if (this.phase === 'over') return;
      this.listen();
      this.connect();
    } catch (error) {
      if (this.phase !== 'over') this.fail(NO_MICROPHONE[error.name] ?? `The call couldn’t begin: ${error.message}`);
    }
  }

  listen() {
    [this.track] = this.stream.getAudioTracks();
    this.track.onended = () => this.fail('The microphone is gone. Plug it in or allow it again, then call again.');
    this.track.enabled = !this.isMuted;
    this.ear = new AudioWorkletNode(this.context, 'call-microphone', { channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] });
    this.ear.port.onmessage = ({ data }) => this.hear(data);
    new MediaStreamAudioSourceNode(this.context, { mediaStream: this.stream }).connect(this.ear).connect(this.context.destination); // silent, but a node that leads nowhere doesn't run
  }

  connect() {
    const socket = (this.socket = api.call());
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => this.tell({ op: 'start', session: this.session, way: this.way, language: language(), hands: this.hands, can: abilities() });
    socket.onmessage = ({ data }) => {
      if (this.phase === 'over') return;
      if (typeof data === 'string') {
        const message = JSON.parse(data);
        this.receive[message.t]?.(message);
        this.changed();
      } else if (this.item) this.voice.play(this.item.id, this.item.rate, new Int16Array(data));
    };
    socket.onclose = () => this.fail('The connection to Hardwire is gone, and the call with it.');
  }

  tell(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  }

  receive = {
    ready: (ready) => {
      this.voice?.close(); // it can come twice, when the browser takes over from the provider
      this.ears?.close();
      this.ears = this.item = this.sounding = null;
      this.isSpeech = this.isHeld = false;
      this.words.clear();
      this.ready = ready;
      this.phase = 'on';
      this.voice = ready.speaks === 'browser' ? new BrowserVoice(ready.voice, ready.speed, this.playing) : new ProviderVoice(this.context, this.playing);
      if (ready.hears === 'provider') return this.ear.port.postMessage({ rate: ready.rate });
      if (!Recognition) return this.fail('This browser has no speech recognition. Chrome, Edge and Safari do.');
      const ears = (this.ears = new BrowserEars(this.track, this.understood));
      ears.look().then(() => this.ears === ears && this.attend());
    },
    state: ({ state, activity }) => Object.assign(this, { state, activity }),
    heard: ({ text, final }) => (this.heard = { text, final }),
    words: ({ item, text }) => !this.gone.has(item) && this.words.set(item, text),
    sound: ({ item, rate, last }) => {
      if (!last) this.item = { id: item, rate };
      else if (item === this.item?.id) this.voice.end(item, rate); // any other was cut, or ended when this one began
    },
    say: ({ item, text }) => {
      if (!this.words.has(item)) this.words.set(item, text);
      this.voice.say(item, text);
    },
    hush: () => this.hush(),
    error: ({ error }) => this.fail(error.message),
  };

  // ---- The voice ----

  playing = {
    sounding: (item, how) => {
      if (this.phase !== 'on' || this.gone.has(item)) return;
      if (!this.sounding) this.heard = null; // this is the answer to it
      this.sounding = { item, ...how };
      this.changed();
    },
    silent: () => {
      if (this.sounding) this.silentSince = performance.now();
      this.sounding = null;
      this.changed();
    },
    played: (item) => {
      this.spoken = this.words.get(item);
      this.words.delete(item);
      this.tell({ op: 'played', item });
    },
    cut: (item, ms) => this.tell({ op: 'cut', item, ms }),
    failed: (why) => this.fail(why),
  };

  // Silent at once. Everything that was still to come is dropped.
  hush() {
    clearTimeout(this.lowered);
    this.isLow = false;
    if (this.sounding) this.spoken = this.said();
    for (const item of [...this.words.keys(), this.item?.id, this.sounding?.item]) this.gone.add(item);
    this.words.clear();
    this.item = null;
    this.voice?.hush();
  }

  // The user may be talking over it. If nobody confirms that within half a second, it goes on as before.
  lower(isLow) {
    clearTimeout(this.lowered);
    if (isLow) this.lowered = setTimeout(() => this.lower(false), 500);
    if (isLow !== !!this.isLow) this.voice?.lower(isLow);
    this.isLow = isLow;
  }

  // The words of what is audible, up to about where the voice is
  said() {
    const { item, part } = this.sounding;
    const text = this.words.get(item) ?? '';
    return text.slice(0, Math.ceil(text.length * part));
  }

  // ---- The microphone ----

  // Somebody has to say when speech begins and ends: the user with the key, or this page. Else the provider hears it by itself, and gets all the sound there is.
  get isAsked() {
    return this.hands === 'hold' || this.ready.ends === 'page';
  }

  // Can anybody hear the user right now?
  get isLive() {
    return this.phase === 'on' && !this.isMuted && (this.hands === 'free' || this.isHeld);
  }

  hear({ level, pcm }) {
    this.level = level;
    if (this.phase !== 'on') return;
    if (this.hands === 'free' && !this.isMuted) {
      const sign = this.onset.hear(within(-90, 20 * Math.log10(level), 0), !!this.sounding);
      if (sign === 'maybe' && this.sounding) this.lower(true);
      if (sign === 'begin' && this.sounding && !this.isAsked) this.hush(); // the provider hears it too, but some only after a second
      if (this.ready.hears === 'provider' && this.ready.ends === 'page') {
        if (sign === 'begin') this.begin();
        if (sign === 'end') this.finish();
      }
    }
    if (this.ready.hears !== 'provider' || !pcm) return;
    if (!this.isAsked || this.isSpeech) this.tell(pcm.buffer); // silence too, while it is muted
    else keepLast(this.waiting, pcm, this.hands === 'hold' ? BEFORE : BEFORE + BEGIN); // people begin a little before they press the key
  }

  // The user speaks.
  begin() {
    if (this.isSpeech) return;
    this.isSpeech = true;
    this.heard = null;
    if (this.isAsked) this.tell({ op: 'speech', on: true });
    this.hush();
    if (this.isAsked && this.ready.hears === 'provider') for (const pcm of this.waiting) this.tell(pcm.buffer);
    this.waiting = [];
    this.changed();
  }

  finish() {
    if (!this.isSpeech) return;
    this.isSpeech = false;
    if (this.isAsked) this.tell({ op: 'speech', on: false });
    this.changed();
  }

  // What the browser's own recognition says. It can't tell the user from the voice in the loudspeaker.
  understood = {
    heard: (text) => {
      if (!text) return;
      if (this.hands === 'free' && !this.isSpeech) {
        const isRecent = this.sounding || performance.now() - this.silentSince < 1500;
        if (isRecent && isEcho(text, this.sounding ? `${this.spoken ?? ''} ${this.said()}` : (this.spoken ?? ''))) return void (this.echo = text);
        this.begin();
      }
      this.heard = { text: this.mine(text), final: false };
      this.changed();
    },
    said: (text) => {
      const isMine = this.isSpeech || this.hands === 'hold';
      this.finish();
      const mine = this.mine(text).trim();
      this.echo = '';
      if (!isMine || !mine) return;
      this.heard = { text: mine, final: true };
      this.tell({ op: 'said', text: mine });
    },
    failed: (why) => this.fail(why),
  };

  mine = (text) => (this.echo && text.startsWith(this.echo) ? text.slice(this.echo.length).trimStart() : text);

  // The browser listens only while it is wanted.
  attend() {
    if (!this.ears) return;
    if (this.isLive) this.ears.start(this.hands === 'hold');
    else this.ears.abort();
  }

  // ---- What the user can do ----

  mute(isMuted) {
    this.release();
    this.isMuted = isMuted;
    if (this.track) this.track.enabled = !isMuted;
    if (isMuted) this.finish();
    this.onset.reset();
    this.attend();
    this.changed();
  }

  setHands(hands) {
    this.release();
    this.finish();
    this.hands = hands;
    this.waiting = [];
    this.onset.reset();
    if (this.phase === 'on') this.tell({ op: 'hands', hands }); // before that, start says it
    this.attend();
    this.changed();
  }

  press() {
    if (this.phase !== 'on' || this.hands !== 'hold' || this.isMuted || this.isHeld) return;
    this.isHeld = true;
    this.begin();
    this.attend();
  }

  release() {
    if (!this.isHeld) return;
    this.isHeld = false;
    this.finish();
    this.ears?.finish();
  }

  fail(why) {
    if (this.phase === 'over') return;
    this.error = why;
    this.end();
  }

  end() {
    if (this.phase === 'over') return;
    this.phase = 'over';
    this.sounding = null;
    this.letGo();
    this.over(this);
  }

  // Everything it has opened, whatever of it there is by now
  letGo() {
    clearTimeout(this.lowered);
    for (const track of this.stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    this.ears?.close();
    this.voice?.close();
    if (this.ear) {
      this.ear.port.onmessage = null;
      this.ear.port.postMessage(null);
    }
    if (this.context?.state !== 'closed') this.context?.close();
    if (this.socket) this.socket.onclose = null;
    this.socket?.close();
    this.waiting = [];
  }
}

// ---- On the page ---------------------------------------------------------------------------

const STATES = { connecting: 'Connecting', listening: 'Listening', thinking: 'Thinking', working: 'Working', speaking: 'Speaking', muted: 'Muted', hold: 'Hold to talk', needs_you: 'Needs you', over: 'Call ended' };

// Where the space bar has a meaning of its own
const TAKES_SPACE = 'input, textarea, select, button, summary, a[href], [contenteditable], [tabindex]:not([tabindex="-1"]), dialog, [popover]';

export class Calls {
  call = null; // also one that has failed, until the user has seen why
  hands = remembered('voiceHands', 'free');
  shown = 0; // how far the ring is

  // begins(): a call is about to begin. changed(): one has begun or ended
  constructor({ begins, changed }) {
    Object.assign(this, { begins, changed });
    this.button = iconButton('call', '', () => (this.isOn ? this.end() : this.start()), { className: 'icon-button round call-button' });

    this.ring = h('button.call-ring', { type: 'button', 'aria-label': 'Hold to talk' }, h('i'), h('i'));
    this.word = h('b');
    this.kind = h('span.pill');
    this.speaker = h('span.clip');
    this.said = h('span');
    this.coming = h('span');
    this.line = h('p.call-line', this.said, this.coming);
    this.trouble = h('p.call-trouble', { role: 'alert' });
    this.status = h('span.sr', { role: 'status' });
    this.muteButton = iconButton('mic', 'Mute', () => this.press(() => this.call.mute(!this.call.isMuted)));
    this.handsButton = iconButton('hand', 'Hold to talk', () => this.press(() => this.setHands(this.hands === 'hold' ? 'free' : 'hold')));
    this.tools = h('div.call-tools', this.muteButton, this.handsButton, iconButton('hangUp', 'Hang up', () => this.end(), { className: 'icon-button round hang-up' }));
    this.browserButton = button('Use this browser’s voice', () => this.start('loop:browser'), { kind: 'ghost' });
    this.after = h('div.call-tools', button('Call again', () => this.start(this.call.wish)), this.browserButton, iconButton('x', 'Close', () => this.close()));
    this.element = h('section.call', { hidden: true, 'aria-label': 'Call with this chat' }, this.ring, h('div.call-head', this.word, this.kind, this.speaker), h('div.call-words', this.line, this.trouble), this.tools, this.after, this.status);

    this.ring.addEventListener('pointerdown', (event) => {
      if (event.button || this.holder !== undefined) return;
      this.ring.setPointerCapture(event.pointerId); // so that letting go counts anywhere, outside the window too
      this.hold(event.pointerId);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) this.ring.addEventListener(type, ({ pointerId }) => this.release(pointerId));
    this.ring.addEventListener('contextmenu', (event) => event.preventDefault()); // what a long press of a finger would open
    watch('session', () => this.follow());
    watch('sessions voice', () => this.draw());
    // A key or a server that comes or goes can change who hears. So can another window, and a server that nobody has asked for a while.
    watch('agents', () => {
      const now = JSON.stringify(state.agents.map(({ id, installed, base_url, api_key }) => [id, installed, base_url, api_key.set]));
      if (now === this.seen || !state.agents.length) return;
      this.seen = now;
      this.look();
    });
    for (const type of ['pointerenter', 'focus']) this.button.addEventListener(type, () => !this.isOn && performance.now() - this.looked > 5000 && this.look());
  }

  look() {
    this.looked = performance.now();
    lookWhoHears().catch(() => (this.seen = '')); // Hardwire is gone. Once it is back, it sends the agents again
  }

  // How the next call of this chat goes: $defs/voice_agent. Nobody can call before that is known, because it says who will hear them.
  get next() {
    return (state.session && state.voice?.agents[currentSession()?.agent]) || null;
  }

  get isOn() {
    return !!this.call && this.call.phase !== 'over';
  }

  // Another chat is on screen, or none any more. A call belongs to the one it was begun in.
  follow() {
    if (this.call && this.call.session !== state.session) this.close();
    this.draw();
  }

  // It goes to whom the button names. wish: another way, only for this call
  start(wish) {
    const way = wish ?? this.next?.way;
    if (this.isOn || !way) return;
    this.begins();
    this.leaving = new AbortController();
    const { signal } = this.leaving;
    this.call = new Call({ session: state.session, way, wish, hands: this.hands, changed: () => this.draw(), over: (call) => this.isOver(call) });
    this.call.open();
    if (!this.isOn) return; // it has failed at once
    addEventListener('keydown', (event) => this.key(event), { signal });
    addEventListener('keyup', (event) => [' ', 'Enter'].includes(event.key) && this.release('key'), { signal });
    addEventListener('blur', () => this.release(this.holder), { signal });
    document.addEventListener('visibilitychange', () => document.hidden && this.release(this.holder), { signal });
    addEventListener('pagehide', () => this.end(), { signal });
    this.draw();
    this.changed();
    this.toRing();
    this.move();
  }

  // The user hangs up.
  end() {
    this.call?.end();
  }

  close() {
    this.end();
    this.call = null;
    this.draw();
  }

  isOver(call) {
    this.leaving.abort();
    this.holder = undefined;
    cancelAnimationFrame(this.frame);
    const hadFocus = this.element.contains(document.activeElement);
    if (!call.error) this.call = null;
    this.draw();
    if (hadFocus) (call.error ? this.after.firstChild : this.button).focus();
    this.changed();
  }

  // Whatever the voice is saying, it stops. The call goes on.
  quiet() {
    if (this.call?.phase === 'on') this.call.hush();
  }

  // ---- Hold to talk ----

  setHands(hands) {
    this.hands = hands;
    remember('voiceHands', hands === 'hold' ? hands : null);
    this.call.setHands(hands);
  }

  // What the buttons of the strip do. The space bar would press the same one again, but the user wants to talk with it.
  press(action) {
    action();
    if (!this.element.querySelector(':focus-visible')) this.toRing();
  }

  toRing() {
    if (this.hands === 'hold') this.ring.focus({ preventScroll: true });
  }

  key(event) {
    const isRing = event.target === this.ring;
    const isKey = event.key === ' ' || (isRing && event.key === 'Enter');
    if (this.hands !== 'hold' || !isKey || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!isRing && (event.target.closest?.(TAKES_SPACE) || document.querySelector('dialog[open]'))) return;
    event.preventDefault(); // it would scroll
    if (!event.repeat) this.hold('key');
  }

  // by: the key, or the id of a pointer. Only what has pressed it can let go of it.
  hold(by) {
    if (this.holder !== undefined || !this.isOn) return;
    this.holder = by;
    this.call.press();
  }

  release(by) {
    if (by === undefined || by !== this.holder) return;
    this.holder = undefined;
    this.call?.release();
  }

  // ---- Drawing ----

  get mood() {
    const { call } = this;
    if (call.phase !== 'on') return call.phase;
    if (call.sounding) return 'speaking';
    if (call.isSpeech || call.state !== 'listening') return call.isSpeech ? 'listening' : call.state;
    return call.isMuted ? 'muted' : call.hands === 'hold' ? 'hold' : 'listening';
  }

  // What the button says about the next call: a word for everybody to see, and all of it for who points at it
  foretell() {
    if (!this.next) return [null, state.session ? 'Looking who can hear you' : 'Start a chat first, then you can talk with it'];
    const { way, ways } = this.next;
    const { hears } = partsOf(way);
    const id = hears ? way.split(':')[1] : 'browser';
    const { why } = ways.find((one) => one.way === way);
    const more = why ? `${state.voice.speakers[id].name} isn’t ready: ${why}` : [
      howItGoes(this.next),
      way.startsWith('realtime') && 'It also gets the last part of the chat.',
      !hears && 'Chrome and Edge send what you say to their maker, unless they have your language on this computer.',
    ].filter(Boolean).join(' ');
    return [SHORT[id] ?? hears, `Talk with this chat. ${more}`];
  }

  draw() {
    const { call, isOn } = this;
    const [who, label] = isOn ? [null, 'Hang up'] : this.foretell();
    if (this.button.title !== label) {
      this.button.title = label;
      this.button.setAttribute('aria-label', label);
      fill(this.button, icon(isOn ? 'hangUp' : 'call'), who && h('span', who));
      this.button.classList.toggle('hang-up', isOn);
    }
    this.button.disabled = !isOn && !this.next;
    this.element.hidden = !call;
    if (!call) return;

    const { mood } = this;
    this.element.dataset.mood = mood;
    write(this.word, STATES[mood]);
    this.announce(STATES[mood]);
    const [kind] = call.ready?.way.split(':') ?? [];
    this.kind.hidden = this.speaker.hidden = !kind || !isOn;
    if (kind) {
      write(this.kind, KINDS[kind]);
      write(this.speaker, [call.ready.speaker, call.ready.voice].filter(Boolean).join(', '));
    }
    this.tools.hidden = !isOn;
    this.after.hidden = isOn;
    this.browserButton.hidden = !abilities().hears || !abilities().speaks || (call.ready?.way ?? call.way) === 'loop:browser' || !call.track; // without a microphone it couldn't hear either
    write(this.trouble, call.error ?? '');

    this.ring.disabled = !isOn;
    this.ring.tabIndex = call.hands === 'hold' ? 0 : -1;
    this.ring.dataset.held = call.isHeld;
    this.element.classList.toggle('is-live', call.isLive);
    this.element.classList.toggle('is-hold', call.hands === 'hold');
    this.handsButton.ariaPressed = String(call.hands === 'hold');
    if (this.muteButton.ariaPressed !== String(call.isMuted)) {
      this.muteButton.ariaPressed = String(call.isMuted);
      fill(this.muteButton, icon(call.isMuted ? 'micOff' : 'mic'));
    }
    this.write(call, mood);
  }

  // What is said or heard right now. A sentence for the user may take more than one line, the words of a voice pass by in one.
  write(call, mood) {
    const [said, coming = '', isNote = false] = this.words(call, mood);
    this.line.classList.toggle('note', isNote);
    if (this.said.textContent === said && this.coming.textContent === coming) return;
    write(this.said, said);
    write(this.coming, coming);
    this.line.scrollLeft = isNote ? 0 : this.said.offsetWidth - this.line.clientWidth * (coming ? 0.7 : 1) + 22; // the last bit is faded
    this.line.classList.toggle('passed', this.line.scrollLeft > 0);
  }

  words(call, mood) {
    if (mood === 'over') return [''];
    if (mood === 'connecting') return [call.stream ? 'Reaching the voice' : 'Waiting for the microphone. The browser may ask you for it.', '', true];
    if (mood === 'speaking') {
      const text = call.words.get(call.sounding.item) ?? '';
      const from = call.said().length;
      const to = from + text.slice(from).search(/\s|$/); // whole words only
      return [text.slice(0, to), text.slice(to)];
    }
    if (call.isHeld && !call.heard) return ['Let go when you have finished.', '', true];
    if (call.heard && (call.isSpeech || !call.heard.final || mood === 'thinking')) return [call.heard.text];
    if (mood === 'needs_you' || mood === 'working') return [call.activity, '', mood === 'needs_you'];
    if (mood === 'hold') return [matchMedia('(pointer: coarse)').matches ? 'Press the ring and speak, then let go.' : 'Hold the space bar or the ring and speak, then let go.', '', true];
    if (mood === 'muted') return ['The microphone is off. The voice still answers.', '', true];
    return [call.heard || call.spoken ? '' : (call.ready.notice ?? 'Say something. You can talk over the voice at any time.'), '', true];
  }

  // A state that lasts only a moment, such as the gap between two sentences, isn't worth a word.
  announce(word) {
    if (word === this.announced) return;
    this.announced = word;
    clearTimeout(this.telling);
    this.telling = setTimeout(() => write(this.status, word), 700);
  }

  // The ring goes with what is really heard: quickly up, slowly down.
  move() {
    const { call } = this;
    const level = call.sounding ? call.sounding.level : call.isLive || call.phase === 'connecting' ? call.level : 0;
    const goal = within(0, (20 * Math.log10(level || 1e-6) + 52) / 40, 1); // from -52 to -12 dB
    const next = this.shown + (goal - this.shown) * (goal > this.shown ? 0.45 : 0.14);
    const now = next < 0.004 ? 0 : next;
    if (now !== this.shown) this.ring.style.setProperty('--level', now.toFixed(3));
    this.shown = now;
    if (call.sounding) call.sounding.level *= 0.95; // until it hears more. Of the browser's own voice it hears only when a word begins
    this.frame = requestAnimationFrame(() => this.move());
  }
}
