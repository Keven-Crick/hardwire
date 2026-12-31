// The part of sound.js that runs in the browser's audio thread.

const RING = 1 << 17; // samples
const RESERVE = 0.1; // seconds of sound that wait, so that a piece that comes late leaves no gap

// Plays pieces of sound without gaps. If the chip that makes them is slower than a real one, it plays them more slowly, so everything is lower then, like a
// tape that runs slowly.
class Loudspeaker extends AudioWorkletProcessor {
  ring = new Float32Array(RING);
  end = 0; // how much has come
  at = 0; // how much of it has been played
  rate = 1;
  goal = 1; // how fast it should go
  pace = 1; // how fast it goes
  isPlaying = false;
  since = 0; // when the first piece has come that isn't played yet
  isOpen = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => (data ? this.take(data) : (this.isOpen = false));
  }

  take({ sound, rate, pace }) {
    if (this.end - this.at < 1) this.since = currentTime;
    for (const value of sound) this.ring[this.end++ & (RING - 1)] = value;
    this.rate = rate;
    this.goal = pace > 0.97 ? 1 : pace; // a chip that keeps up is never measured exactly, and one would hear that
    if (this.end - this.at > 10 * RESERVE * rate) this.at = this.end - RESERVE * rate; // this page was asleep
  }

  process(_, [[out]]) {
    const reserve = (this.end - this.at) / this.rate;
    if (!this.isPlaying) {
      this.isPlaying = reserve >= RESERVE || (reserve > 0 && currentTime - this.since > 2 * RESERVE); // a short sound never fills it
      this.pace = this.goal;
      if (!this.isPlaying) return this.isOpen;
    }
    const goal = this.goal * (reserve < RESERVE / 2 ? 0.97 : reserve > 2 * RESERVE ? 1.03 : 1); // back to a full reserve, so slowly that nobody notices
    this.pace += (goal - this.pace) / 50;
    const step = (this.rate / sampleRate) * this.pace;
    for (let i = 0; i < out.length; i++, this.at += step) {
      const [n, part] = [Math.floor(this.at), this.at % 1];
      if (n + 1 >= this.end) {
        this.at = this.end;
        this.isPlaying = false;
        break;
      }
      out[i] = this.ring[n & (RING - 1)] * (1 - part) + this.ring[(n + 1) & (RING - 1)] * part;
    }
    return this.isOpen;
  }
}

// Passes on what it hears, a piece at a time.
class Microphone extends AudioWorkletProcessor {
  piece = new Float32Array(1024);
  count = 0;
  isOpen = true;

  constructor() {
    super();
    this.port.onmessage = () => (this.isOpen = false);
  }

  process([[heard = []]]) {
    for (const value of heard) {
      this.piece[this.count++] = value;
      if (this.count < this.piece.length) continue;
      this.port.postMessage(this.piece);
      this.count = 0;
    }
    return this.isOpen;
  }
}

// ---- Calls ---------------------------------------------------------------------------------

// For voice.js. The two above drop what waits too long, so that a board and its sound stay together. In a call every word counts, and so does how much of it was heard.

const FINE = 256; // points of the curve between two samples
const curves = new Map(); // "from to" -> the curve of a low-pass, from its middle outwards

// Brings sound to another rate: put() a sample, and as long as due is 0 or less, take() one. The low-pass comes first. Without it, everything above half of the
// new rate would come back as hiss in the middle of the speech.
class Resampler {
  count = 0;
  due = 1; // samples until the next one can be taken

  constructor(from, to) {
    this.step = from / to;
    const pass = 0.84 * Math.min(1, to / from);
    this.reach = Math.ceil(16 / pass); // samples on either side that a new one is made of
    this.ring = new Float32Array(2 ** Math.ceil(Math.log2(2 * this.reach + 1)));
    const name = `${from} ${to}`;
    if (!curves.has(name)) curves.set(name, Float32Array.from({ length: (this.reach + 1) * FINE + 2 }, (_, i) => this.weight(i / FINE, pass)));
    this.curve = curves.get(name);
  }

  weight(x, pass) {
    if (x >= this.reach) return 0;
    const [wave, edge] = [Math.PI * x * pass, (Math.PI * x) / this.reach];
    return pass * (x ? Math.sin(wave) / wave : 1) * (0.42 + 0.5 * Math.cos(edge) + 0.08 * Math.cos(2 * edge));
  }

  put(value) {
    this.ring[this.count++ & (this.ring.length - 1)] = value;
    this.due--;
  }

  take() {
    const { ring, curve, reach } = this;
    let sum = 0;
    for (let k = 0; k <= 2 * reach; k++) {
      const x = Math.abs(this.due - reach + k) * FINE;
      const n = Math.floor(x);
      sum += ring[(this.count - 1 - k) & (ring.length - 1)] * (curve[n] + (curve[n + 1] - curve[n]) * (x - n));
    }
    this.due += this.step;
    return sum;
  }
}

const PIECE = 0.04; // seconds

// Says every 40 ms how loud it is, from 0 to 1. Once it knows at which rate somebody listens, the sound comes along: { level, pcm }
class CallMicrophone extends AudioWorkletProcessor {
  sound = null;
  pcm = null;
  made = 0;
  heard = 0;
  power = 0;
  isOpen = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (!data) return void (this.isOpen = false);
      this.sound = new Resampler(sampleRate, data.rate);
      this.pcm = new Int16Array(Math.ceil(data.rate * PIECE) + 8);
      this.made = 0;
    };
  }

  process([[heard]]) {
    for (let i = 0; i < 128; i++) this.take(heard ? heard[i] : 0); // a source that has nothing to say has no channel
    return this.isOpen;
  }

  take(value) {
    this.power += value * value;
    if (this.sound) {
      this.sound.put(value);
      while (this.sound.due <= 0) this.pcm[this.made++] = Math.max(-1, Math.min(1, this.sound.take())) * 32767;
    }
    if (++this.heard < sampleRate * PIECE) return;
    const pcm = this.sound && this.pcm.slice(0, this.made);
    this.port.postMessage({ level: Math.sqrt(this.power / this.heard), pcm }, pcm ? [pcm.buffer] : []);
    this.made = this.heard = this.power = 0;
  }
}

const START = 0.08; // seconds of sound that wait before it begins, so that a piece that comes late leaves no gap
const LONGEST = 0.25; // but nobody waits longer than this for a short one

// Plays items one after the other: { item, rate, pcm }, and { item, isAll: true } after the last piece. { loud } turns it up and down, { hush: true } ends it all.
// It says { item, ms, left, level } while something sounds, { silent: true } when nothing does any more, { played } and { cut, ms }.
class CallSpeaker extends AudioWorkletProcessor {
  items = [];
  isPlaying = false;
  doomed = 0; // how many of the items end with the next block
  since = 0; // when the first piece has come that waits
  loud = 1;
  goal = 1;
  value = 0; // the last one that was played
  power = 0;
  blocks = 0;
  isOpen = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (!data) this.isOpen = false;
      else if (data.hush) [this.doomed, this.goal] = [this.items.length, 1];
      else if (data.item !== undefined) this.take(data);
      else this.goal = data.loud;
    };
  }

  take({ item: id, rate, pcm, isAll }) {
    let item = this.items.find((one) => one.id === id);
    if (!item) {
      const before = this.items.at(-1);
      if (before) before.isAll = true;
      else this.since = currentTime;
      item = { id, rate, pieces: [], at: 0, waits: 0, heard: 0, isAll: false, after: 0, sound: new Resampler(rate, sampleRate) };
      this.items.push(item);
    }
    if (pcm) {
      if (!item.waits) this.since = currentTime;
      item.pieces.push(pcm);
      item.waits += pcm.length;
    }
    if (isAll) item.isAll = true;
  }

  process(_, [[out]]) {
    const [first] = this.items;
    if (!this.isPlaying && first) {
      this.isPlaying = first.isAll || first.waits >= START * first.rate || (first.waits > 0 && currentTime - this.since > LONGEST);
      if (this.isPlaying) this.blocks = 0;
    }
    if (this.isPlaying) this.play(out);
    if (this.doomed) this.hush(out);
    return this.isOpen;
  }

  play(out) {
    let isDry = false;
    for (let i = 0; i < out.length; i++) {
      const value = isDry ? null : this.next();
      isDry = value === null;
      this.loud += (this.goal - this.loud) * 0.004; // about 5 ms
      this.value = isDry ? this.value * 0.96 : value * this.loud; // it ends without a click, even if the next piece is late
      this.power += this.value * this.value;
      out[i] = this.value;
    }
    if (isDry) {
      this.isPlaying = false;
      this.since = currentTime;
      this.port.postMessage({ silent: true });
    } else if (this.blocks++ % 12 === 0) {
      const [item] = this.items;
      this.port.postMessage({ item: item.id, ms: this.ms(item), left: (item.waits / item.rate) * 1000, isAll: item.isAll, level: Math.sqrt(this.power / (12 * out.length)) });
      this.power = 0;
    }
  }

  // The next sample at the rate of this computer, or null if there is none yet
  next() {
    while (this.items.length) {
      const [item] = this.items;
      while (item.sound.due > 0) {
        const [piece] = item.pieces;
        if (piece) {
          item.sound.put(piece[item.at++] / 32768);
          item.heard++;
          item.waits--;
          if (item.at < piece.length) continue;
          item.pieces.shift();
          item.at = 0;
        } else if (!item.isAll) return null;
        else if (item.after++ < item.sound.reach) item.sound.put(0); // the low-pass still holds the last bit
        else break;
      }
      if (item.sound.due <= 0) return item.sound.take();
      this.port.postMessage({ played: item.id });
      this.items.shift();
      if (this.doomed) this.doomed--;
    }
    return null;
  }

  // Silent at the end of this block, which has 3 ms
  hush(out) {
    for (let i = 0; i < out.length; i++) out[i] *= 1 - (i + 1) / out.length;
    const [item] = this.items.splice(0, this.doomed);
    this.port.postMessage({ cut: item.id, ms: this.ms(item) });
    if (this.isPlaying) this.port.postMessage({ silent: true });
    this.isPlaying = false;
    this.doomed = 0;
    this.value = 0;
    this.loud = 1;
  }

  ms = (item) => (Math.max(0, item.heard - item.sound.reach) / item.rate) * 1000;
}

registerProcessor('loudspeaker', Loudspeaker);
registerProcessor('microphone', Microphone);
registerProcessor('call-microphone', CallMicrophone);
registerProcessor('call-speaker', CallSpeaker);
