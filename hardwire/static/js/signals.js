// What the pins of a virtual board show to somebody who watches them.
//
// The board reports about 60 times a second, and each report is one moment: the level of a pin just then, its share of the time and the bytes on a bus since the
// report before. The program keeps no time with that. It fills a display in bursts and shifts out a ring of pixels in half a millisecond. Shown as it comes, a busy
// pin changes its colour at random, up to 40 times a second. So this remembers a little: a pin that changes faster than the eye can follow glows steadily as long
// as that goes on, and fades when it is over. A slow one, such as a status LED, shows each change at once.
//
// Times are in seconds of the chip's own clock. A board that is paused stands still.
import { ROLES } from './sim/bench.js';

const SPAN = 0.2; // a change counts for about this long
const FAST = 5; // so many of them at a time are too many to follow: from about 12 Hz on
const HOLD = 0.15; // what goes on again within this time glows without a break
const FADE = 0.2; // after that, the glow falls to a third in this time
const EVEN = 0.1; // over this time, a share is evened out
const READ = 0.25; // a number of the circuit stands for this long
const SAG = 1; // how far a supply has sagged stands for this long. A motor needs only some hundredths of a second to start

function glowAfter(rest) {
  const glow = Math.exp(Math.min(0, HOLD - rest) / FADE);
  return glow > 0.02 ? glow : 0;
}

const mean = (rows) => Object.fromEntries(['v', 'i_ma'].filter((key) => key in rows[0]).map((key) => [key, rows.reduce((sum, row) => sum + row[key], 0) / rows.length]));

export class Signals {
  at = 0;
  spoke = -Infinity; // when there was something on the serial port
  // For each pin: glow, from 0 to 1. share: how much of the time it is high, evened out if it changes fast. duty: the same in whole percents, for words. It stays
  // while the share only trembles between two of them.
  pins = [];
  // The circuit of a wiring plan, for somebody to read: { nodes, branches } with the means of the last READ seconds. One report alone has a little more or less of a
  // period of PWM in it. Null without a circuit.
  meter = null;
  heard = []; // the reports of the circuit since then
  read = 0; // when that was
  // The supplies of the plan that have sagged since the program was loaded, each with the lowest that it had in the last SAG seconds: { 'mcu:5V': { full, share, v, at } }, see analog-mna.js
  supplies = {};

  // Takes each report of the board, also those that come between two frames of the page.
  follow({ seconds, level, duty, changes, role, traffic, circuit }) {
    const passed = seconds - this.at;
    this.at = seconds;
    if (traffic.uart) this.spoke = seconds;
    changes.forEach((count, i) => {
      const pin = (this.pins[i] ??= { count, level: level[i], rate: 0, busy: -Infinity, mean: duty[i], duty: 0 });
      const moved = Math.max(count - pin.count, +(level[i] !== pin.level)); // of an input, only the level is known
      const bytes = traffic[ROLES[role[i]]]; // undefined for a pin that no bus has. The levels on a bus are not emulated
      pin.rate = Math.min(2 * FAST, pin.rate * Math.exp(-passed / SPAN) + moved);
      if (bytes ?? (moved && pin.rate >= FAST)) pin.busy = seconds;
      pin.mean += (duty[i] - pin.mean) * (1 - Math.exp(-passed / EVEN));
      pin.glow = glowAfter(seconds - pin.busy);
      pin.share = pin.glow ? pin.mean : duty[i];
      if (Math.abs(pin.share - pin.duty) > 0.007) pin.duty = Math.round(pin.share * 100) / 100;
      Object.assign(pin, { count, level: level[i] });
    });
    if (!circuit) return;
    for (const [net, now] of Object.entries(circuit.supplies)) {
      const low = this.supplies[net];
      if (low ? now.share <= low.share || Math.abs(seconds - low.at) > SAG : now.share < 1) this.supplies[net] = { ...now, at: seconds };
    }
    this.heard.push(circuit);
    if (this.meter && seconds - this.read < READ) return;
    const means = (kind) => Object.fromEntries(Object.keys(circuit[kind]).map((id) => [id, mean(this.heard.map((one) => one[kind][id]))]));
    [this.meter, this.heard, this.read] = [{ nodes: means('nodes'), branches: means('branches') }, [], seconds];
  }

  // Of the light beside the serial port
  get serial() {
    return glowAfter(this.at - this.spoke);
  }
}
