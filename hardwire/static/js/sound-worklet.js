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

registerProcessor('loudspeaker', Loudspeaker);
registerProcessor('microphone', Microphone);
