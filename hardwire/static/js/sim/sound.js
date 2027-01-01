// An amplifier with its loudspeaker, and microphones. Sound is numbers from -1 to 1 here, one after the other, so many in a second.

const FASTEST = 200e3; // samples in a second. With a clock far above what they can follow, the real parts only give silence
const full = (samples) => (samples instanceof Int16Array ? 0x7fff : 0x7fffffff); // the largest number that fits

// How loud a sound is, and its pitch if it is a steady tone.
class Listener {
  level = 0; // the highest it reached, as a share
  hz = 0;
  #peak = 0;
  #count = 0;
  #last = 0;
  #rise = 0; // when it last went from below zero to above, counted in samples
  #waves = []; // how long each wave was

  // Returns whether it has something new to say, which is ten times a second.
  hear(sound, rate) {
    let isNew = false;
    for (const value of sound) {
      if (Math.abs(value) > this.#peak) this.#peak = Math.abs(value);
      if (this.#last < 0 && value >= 0) {
        const rise = this.#count - value / (value - this.#last);
        if (this.#rise) this.#waves.push(rise - this.#rise);
        this.#rise = rise;
      }
      this.#last = value;
      if (++this.#count % Math.ceil(rate / 10)) continue;
      const waves = this.#waves.splice(0);
      const middle = waves.reduce((sum, wave) => sum + wave, 0) / waves.length;
      this.hz = waves.length > 2 && waves.every((wave) => Math.abs(wave - middle) < 0.04 * middle + 0.1) ? Math.round(rate / middle) : 0;
      this.level = this.#peak;
      this.#peak = 0;
      isNew = true;
    }
    return isNew;
  }
}

// MAX98357A: takes sound from I2S. GAIN and SD work as on the usual module: open is the normal loudness, and both channels mixed. OFF is for a board
// whose amplifier is silent while this pin is high. A pin that nobody drives leaves it off.
export class Amplifier {
  #listener = new Listener();
  #blocks = []; // that the page hasn't got yet
  #rate = 0;
  #until = Infinity; // when it is silent, if nothing more comes
  #isNew = true;
  isOn = true;

  power(isOn) {
    this.isOn = isOn;
    if (!isOn && this.#until < Infinity) this.#until = 0;
  }

  attach(board, { LRC, BCLK, DIN, GAIN, SD, OFF }) {
    const [gain, mode, off] = [GAIN, SD, OFF].map((name) => board.end(name));
    board.pull(OFF, true);
    const play = (samples, rate) => {
      if (!this.isOn || mode.line === false || off.line === true || !(rate < FASTEST)) return;
      const louder = (gain.line === false ? 1.41 : gain.line === true ? 0.71 : 1) / full(samples);
      const sound = Float32Array.from({ length: samples.length >> 1 }, (_, i) => {
        const value = (mode.line ? samples[2 * i] : (samples[2 * i] + samples[2 * i + 1]) / 2) * louder;
        return Math.max(-1, Math.min(1, value));
      });
      this.#rate = rate;
      this.#until = board.nanos + (sound.length * 1e9) / rate + 100e6;
      this.#blocks.push(sound);
      this.#isNew = this.#listener.hear(sound, rate) || this.#isNew;
    };
    board.i2s({ BCLK, WS: LRC, DATA: DIN }, { play });
  }

  look(at) {
    const isOver = at > this.#until;
    if (!this.#blocks.length && !this.#isNew && !isOver) return undefined;
    if (isOver) [this.#listener, this.#until] = [new Listener(), Infinity];
    this.#isNew = false;
    const sound = new Float32Array(this.#blocks.reduce((sum, { length }) => sum + length, 0));
    this.#blocks.splice(0).reduce((from, block) => (sound.set(block, from), from + block.length), 0);
    const { level, hz } = this.#listener;
    return { sound, rate: this.#rate, level, hz };
  }
}

const TONE = 440; // Hz

// What a microphone hears: a test tone, as loud as its control says in percent, and the sound of the room as the page sends it.
class Microphone {
  #loud = 0;
  #turn = 0;
  #room = new Float32Array(0x10000); // the last second or so
  #rate = 0;
  #end = 0; // how much of it has come
  #at = 0; // and how much of that has been heard
  #hears = false;
  #listener = new Listener();
  #isNew = false;
  isOn = true;

  set(percent) {
    this.#loud = percent / 100;
  }

  power(isOn) {
    this.isOn = isOn;
  }

  // A piece of what the computer's microphone hears.
  hear(sound, rate) {
    this.#rate = rate;
    for (const value of sound) this.#room[this.#end++ & 0xffff] = value;
    if (this.#end - this.#at > rate / 4) this.#at = this.#end - rate / 16; // the chip is slower than the room
  }

  // The next value, if it takes so many of them in a second.
  next(rate) {
    if (!this.isOn) return 0;
    this.#turn = (this.#turn + TONE / rate) % 1;
    let value = this.#loud * Math.sin(2 * Math.PI * this.#turn);
    const reserve = this.#end - this.#at;
    this.#hears = this.#hears ? reserve > 1 : reserve > this.#rate / 16; // pieces that come a little late leave no gap
    if (this.#hears) {
      const [i, part] = [Math.floor(this.#at), this.#at % 1];
      value += this.#room[i & 0xffff] * (1 - part) + this.#room[(i + 1) & 0xffff] * part;
      this.#at += this.#rate / rate;
    }
    return Math.max(-1, Math.min(1, value));
  }

  // Its own side of a block of samples, left or right.
  fill(samples, rate, side) {
    if (!(rate < FASTEST)) return;
    const most = full(samples);
    const sound = Float32Array.from({ length: samples.length >> 1 }, () => this.next(rate));
    sound.forEach((value, i) => (samples[2 * i + side] = (value * most) & (most > 0x7fff ? ~0xff : -1))); // it has 24 bits
    this.meter(sound, rate);
  }

  meter(sound, rate) {
    this.#isNew = this.#listener.hear(sound, rate) || this.#isNew;
  }

  look() {
    if (!this.#isNew) return undefined;
    this.#isNew = false;
    const { level, hz } = this.#listener;
    return { level, hz };
  }
}

// INMP441: gives its sound to I2S, on the left side unless L/R is high.
export class I2sMicrophone extends Microphone {
  attach(board, { SCK, WS, SD, LR }) {
    const choice = board.end(LR);
    board.i2s({ BCLK: SCK, WS, DATA: SD }, {
      get side() {
        return +(choice.line === true);
      },
      record: (samples, rate) => this.fill(samples, rate, +(choice.line === true)),
    });
  }
}

// A microphone with only a clock and a data wire (PDM). Its bits come so fast that the share of ones among them is the sound.
export class PdmMicrophone extends Microphone {
  #last = 0;
  #rate = 1e6;
  #sum = 0;
  #sum2 = 0;
  #sound = new Float32Array(64); // for the meter, one of many values
  #count = 0;

  attach(board, { CLK, DAT, SEL }) {
    this.isSecond = board.end(SEL).line === true;
    board.pdm({ CLK, DATA: DAT }, { side: this.isSecond, record: (samples, rate) => this.fill(samples, rate, +this.isSecond), bit: (at) => this.bit(at) });
  }

  // What is left over from one bit goes into the next ones, so the error is a hiss far above what one can hear.
  bit(at) {
    if (!this.isOn) return null;
    if (at > this.#last) this.#rate += (1e9 / (at - this.#last) - this.#rate) / 16;
    this.#last = at;
    const value = this.next(this.#rate) * 0.5;
    const isOne = this.#sum2 >= 0;
    this.#sum += value - (isOne ? 1 : -1);
    this.#sum2 += this.#sum - (isOne ? 1 : -1);
    if (this.#count++ % 64 === 0) this.#sound[(this.#count >> 6) & 63] = value * 2;
    if (this.#count % 4096 === 0) this.meter(this.#sound, this.#rate / 64);
    return isOne;
  }
}
