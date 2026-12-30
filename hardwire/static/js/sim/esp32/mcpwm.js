// MCPWM of an ESP32 chip: PWM for motors and servos. It has three timers, and three operators with two outputs each. An output changes when its timer
// is at 0, at its highest number, or at one of two numbers in between. ESP32Servo uses it on the S3.
// Missing: interrupts, dead time, a carrier, faults, capture, and timers that wait for each other.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Unit } from './unit.js';

const HZ = 160e6;
const MANY = 400; // periods between two looks. Beyond that nobody can tell them apart
const [UP, DOWN] = [1, 2]; // how a timer counts. 3: up and then down. 0: not at all
const RUNS = 2; // an order for a timer. 0 and 1: it stops at 0 or at its highest number. 3 and 4: it starts, and then does the same
const [HIGH, TOGGLE] = [2, 3]; // what an output does at an event. 1: low. 0: nothing

export class Mcpwm extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const three = [0, 1, 2];
    this.divider = this.field('CLK_PRESCALE');
    this.timers = three.map((n) => ({
      run: null, // while it counts: { begin, until, tick: in ns, way, top: its highest number, counts: in a period }
      divider: this.field(`TIMER${n}_PRESCALE`), top: this.field(`TIMER${n}_PERIOD`), order: this.field('START', n), way: this.field('MOD', n),
    }));
    this.outputs = three.flatMap((n) => ['A', 'B'].map((side) => ({
      signal: chip.map.pins.signals[`${name}_${n}${side}`],
      isHigh: false,
      plan: [], // see planOf()
      then: null, // the plan from the next period on
      skipped: null, // queued mega-pulse edges when skipping without a Logic capture
      turn: 0, // the number of the period, and in it that of the event that comes next
      step: 0,
      timer: this.field(`OPERATOR${n}_TIMERSEL`),
      a: this.field('CMPR#_A', n),
      b: this.field('CMPR#_B', n),
      acts: Object.fromEntries(['UTEZ', 'UTEA', 'UTEB', 'UTEP', 'DTEZ', 'DTEA', 'DTEB', 'DTEP'].map((event) => [event, this.field(`GEN#_${side}.${event}`, n)])),
      always: this.field(`GEN${n}_${side}_CNTUFORCE_MODE`), // a level that the program forces on it. 0 and 3: none
      once: this.field(`GEN${n}_${side}_NCIFORCE_MODE`), // the same until the next event, each time `trigger` changes
      trigger: this.field(`GEN${n}_${side}_NCIFORCE`),
    })));

    // What a program writes counts from now on.
    const on = (register, then) => this.on(register, { write: (value, n) => (this.catchUp(), (regs[this.at(register, n)] = value), then(n)) });
    const pair = (n) => this.outputs.slice(2 * n, 2 * n + 2);
    on('CLK_CFG', () => this.timers.forEach((timer) => this.set(timer)));
    on('TIMER#_CFG1', (n) => this.set(this.timers[n]));
    on('OPERATOR_TIMERSEL', () => this.outputs.forEach((output) => this.change(output, true)));
    ['A', 'B'].forEach((side, i) => {
      const waits = three.map((n) => this.field(`CMPR#_${side}_UPMETHOD`, n)); // it takes over a new number at once if this is 0
      on(`CMPR#_VALUE${i}`, (n) => pair(n).forEach((output) => this.change(output, !waits[n].value)));
      on(`GEN#_${side}`, (n) => this.change(pair(n)[i], true));
    });
    for (const n of three) {
      on(`TIMER${n}_CFG0`, () => this.set(this.timers[n]));
      const at = this.at(`GEN${n}_FORCE`);
      cpu.hook(at, {
        write: (value) => {
          this.catchUp();
          const changed = regs[at] ^ value;
          regs[at] = value;
          for (const output of pair(n)) {
            const forced = output.always.value % 3 || (changed & output.trigger.bits ? output.once.value % 3 : 0);
            if (forced) this.level(output, forced === HIGH, cpu.now);
          }
        },
      });
    }
    this.on('TIMER#_STATUS', {
      read: (n) => {
        const { run } = this.timers[n];
        if (!run) return regs[this.at('TIMER#_STATUS', n)];
        const count = Math.floor((Math.min(cpu.now, run.until) - run.begin) / run.tick) % run.counts;
        const isUp = run.way === UP || (run.way !== DOWN && count < run.top);
        return isUp ? count : (run.way === DOWN ? run.top - count : 2 * run.top - count) | 0x10000;
      },
    });
  }

  // A timer has got new settings, or an order.
  set(timer) {
    const { cpu: { now }, outputs, timers } = this;
    const [top, order, way] = [timer.top.value, timer.order.value, timer.way.value];
    const tick = ((this.divider.value + 1) * (timer.divider.value + 1) * 1e9) / HZ;
    if (!way) timer.run = null;
    else if (order >= RUNS) {
      const { run } = timer;
      if (order !== RUNS || run?.tick !== tick || run.top !== top || run.way !== way) { // else it just goes on
        timer.run = { begin: now, tick, way, top, counts: way === UP || way === DOWN ? top + 1 : Math.max(1, 2 * top) };
        for (const output of outputs) if (timers[output.timer.value] === timer) Object.assign(output, { plan: this.planOf(output, timer.run), then: null, skipped: null, turn: 0, step: 0 });
      }
      timer.run.until = Infinity;
    }
    if (!timer.run || order === RUNS) return;
    const { begin, counts } = timer.run;
    const stop = (order % 3 === 0) === (way === DOWN) ? top : 0; // how far into its period that is
    timer.run.until = begin + ((Math.floor(((now - begin) / timer.run.tick - stop) / counts) + 1) * counts + stop) * timer.run.tick;
  }

  // What an output does in each period: [count, act], one after the other. If two events fall on the same count, the chip obeys the one that is later here.
  planOf({ a, b, acts }, { way, top }) {
    const up = [[0, 'UTEZ'], [a.value, 'UTEA'], [b.value, 'UTEB'], [top, 'UTEP']];
    const down = [[0, 'DTEP'], [top - a.value, 'DTEA'], [top - b.value, 'DTEB'], [top, 'DTEZ']];
    const within = (events, last, from = 0) => events.filter(([at]) => at >= 0 && at <= last).map(([at, event]) => [from + at, acts[event].value]);
    const all = way === UP ? within(up, top) : way === DOWN ? within(down, top) : [...within(up, top - 1), ...within(down, top - 1, top)];
    return all.filter(([, act]) => act).sort(([one], [other]) => one - other).filter(([at], i, { [i + 1]: next }) => at !== next?.[0]);
  }

  // An output has got new numbers or acts. They count at once, or when the next period begins.
  change(output, isAtOnce) {
    const run = this.timers[output.timer.value]?.run;
    if (!run) return;
    output.then = this.planOf(output, run);
    if (!isAtOnce) return;
    const { cpu: { now } } = this;
    const { begin, tick, counts } = run;
    const turn = Math.floor((now - begin) / tick / counts);
    const step = output.then.findIndex(([at]) => begin + (turn * counts + at) * tick > now);
    Object.assign(output, { plan: output.then, then: null, skipped: null, turn, step: step < 0 ? output.then.length : step });
  }

  // Works out all edges until now, interleaved chronologically across all active outputs and pulse units.
  catchUp() {
    this.chip.catchUp();
  }

  sources() {
    return this.outputs.filter((output) => this.timers[output.timer.value]?.run);
  }

  nextEdge(output, now) {
    const run = this.timers[output.timer.value]?.run;
    if (!run) return null;
    const { begin, tick, counts } = run;
    const end = Math.min(now, run.until);
    if (output.skipped?.length) return output.skipped[0].at <= end ? output.skipped.shift() : null;
    const missing = Math.floor((end - begin) / tick / counts) - output.turn;
    if (!output.plan.length && !output.then) {
      if (missing > 0) output.turn += missing;
      return null;
    }
    const keep = this.chip.logic ? this.chip.logic.raw.size : 8;
    const limit = this.chip.logic ? keep : MANY;
    if (missing > limit && !output.then) {
      this.skip(output, begin, tick, counts, missing - keep);
      if (output.skipped?.length && output.skipped[0].at <= end) return output.skipped.shift();
    }
    for (;;) {
      const [count, act] = output.plan[output.step] ?? [counts, 0]; // or the end of the period
      const at = begin + (output.turn * counts + count) * tick;
      if (at > end) return null;
      if (count < counts) {
        output.step++;
        if (!(output.always.value % 3)) return { at, level: act === TOGGLE ? !output.isHigh : act === HIGH };
      } else {
        output.turn++;
        output.step = 0;
        if (output.then) Object.assign(output, { plan: output.then, then: null });
      }
    }
  }

  emit(output, { at, level, restore }) {
    this.level(output, level, at);
    if (restore !== undefined) output.isHigh = restore;
  }

  afterCatchUp(now) {
    for (const timer of this.timers) if (timer.run?.until <= now) timer.run = null;
  }

  // One long pulse stands for many short ones, and is high for as long as all of them together.
  skip(output, begin, tick, counts, turns) {
    const { plan, step, turn, isHigh } = output;
    const when = (i) => plan[i % plan.length][0] + Math.floor(i / plan.length) * counts;
    let [level, high] = [isHigh, 0];
    for (let i = step; i < step + plan.length; i++) {
      const act = plan[i % plan.length][1];
      level = act === TOGGLE ? !level : act === HIGH;
      if (level) high += when(i + 1) - when(i);
    }
    if (high && !(output.always.value % 3)) {
      const from = begin + (turn * counts + when(step)) * tick;
      output.skipped = high < counts
        ? [{ at: from, level: true }, { at: from + high * turns * tick, level: false, restore: isHigh }]
        : [{ at: from, level: true, restore: isHigh }];
    }
    output.turn += turns;
  }

  level(output, level, at) {
    const { chip } = this;
    output.isHigh = level;
    chip.moment = at;
    chip.unit.GPIO.put(output.signal, level);
    chip.moment = null;
  }

  reset() {
    super.reset();
    for (const timer of this.timers) timer.run = null;
    for (const output of this.outputs) {
      Object.assign(output, { plan: [], then: null, skipped: null });
      this.level(output, false, this.cpu.now);
    }
  }
}
