// Sound between the virtual boards and this computer. Nothing sounds, and nobody listens, before the user has asked for it with a click.
let context = null; // one for the whole page
let ready = null;
let users = 0;

// Makes something out of audio nodes, which gives { close(), and mostly play() }. The audio of this computer is only on while there is such a thing.
async function open(make) {
  if (!context) {
    context = new AudioContext();
    ready = context.audioWorklet.addModule(new URL('./sound-worklet.js', import.meta.url));
  }
  users++;
  const leave = () => --users || context.suspend();
  try {
    await Promise.all([context.resume(), ready]);
    const { close, ...more } = await make(context);
    return { ...more, close: () => (close(), leave()) };
  } catch (error) {
    leave();
    throw error;
  }
}

// A buzzer: play(hz), again and again for as long as it sounds. If nobody calls any more, it is silent.
export const beeper = () =>
  open((context) => {
    const tone = new OscillatorNode(context, { type: 'square', frequency: 0 });
    const loud = new GainNode(context, { gain: 0 });
    tone.connect(loud).connect(context.destination);
    tone.start();
    return {
      play(hz) {
        const now = context.currentTime;
        tone.frequency.setValueAtTime(hz, now);
        loud.gain.cancelScheduledValues(now);
        loud.gain.setValueAtTime(hz ? 0.04 : 0, now);
        loud.gain.setValueAtTime(0, now + 0.25);
      },
      close: () => (tone.stop(), loud.disconnect()),
    };
  });

// A loudspeaker: play(sound, rate, pace) takes one piece of sound after the other. pace: how fast the chip runs that makes them, 1 for as fast as a real one.
export const loudspeaker = () =>
  open((context) => {
    const node = new AudioWorkletNode(context, 'loudspeaker', { numberOfInputs: 0, outputChannelCount: [1] });
    const loud = new GainNode(context, { gain: 0.5 });
    node.connect(loud).connect(context.destination);
    return { play: (sound, rate, pace) => node.port.postMessage({ sound, rate, pace }), close: () => (node.port.postMessage(null), loud.disconnect()) };
  });

// The microphone of this computer. It calls hear(sound, rate) again and again.
export const microphone = (hear) =>
  open(async (context) => {
    const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: plain }).catch(({ name, message }) => {
      throw new Error({ NotAllowedError: 'The browser has no permission to use the microphone.', NotFoundError: 'This computer has no microphone.' }[name] ?? message);
    });
    const stop = () => stream.getTracks().forEach((track) => track.stop());
    try {
      const node = new AudioWorkletNode(context, 'microphone', { outputChannelCount: [1] });
      node.port.onmessage = ({ data }) => hear(data, context.sampleRate);
      const source = new MediaStreamAudioSourceNode(context, { mediaStream: stream });
      source.connect(node).connect(context.destination); // it stays silent, but a node that leads nowhere doesn't run
      return {
        close() {
          stop();
          node.port.onmessage = null;
          node.port.postMessage(null);
          source.disconnect();
          node.disconnect();
        },
      };
    } catch (error) {
      stop(); // else it would stay on, and nothing would show it
      throw error;
    }
  });

// What the user has switched on, by the id of the part. It goes on when the program or the wiring changes, for as long as the part is there.
export class Sounds {
  #on = new Map();

  isOn(id) {
    return this.#on.has(id);
  }

  play(id, ...what) {
    this.#on.get(id)?.play?.(...what);
  }

  // make: one of the three above
  async toggle(id, make) {
    if (this.isOn(id)) return this.close(id);
    const mine = {}; // until it is there
    this.#on.set(id, mine);
    try {
      const made = await make();
      if (this.#on.get(id) === mine) this.#on.set(id, made);
      else made.close(); // somebody has switched it off again meanwhile
    } catch (error) {
      if (this.#on.get(id) === mine) this.#on.delete(id);
      throw error;
    }
  }

  close(id) {
    this.#on.get(id)?.close?.();
    this.#on.delete(id);
  }

  // Only these parts are still there.
  keep(ids) {
    for (const id of [...this.#on.keys()]) if (!ids.includes(id)) this.close(id);
  }
}
