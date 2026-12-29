// Units of an ESP32 chip that make pulses: LEDC for PWM, RMT for addressable LEDs and infrared.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const MANY = 400; // periods between two looks. Beyond that nobody can tell them apart

// PWM. Nobody waits for its edges, so they are only worked out when somebody looks, for the time since the last look, see catchUp(). A lamp on PWM
// then costs a waiting chip next to nothing.
export class Ledc extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const all = (count, make) => Array.from({ length: count }, (_, n) => make(n));
    this.source = this.field('CONF.APB_CLK_SEL');
    this.timers = all(this.block.count('TIMER#_CONF'), (n) => ({
      since: 0, // when it began to count
      ...this.fields('TIMER#_CONF', { resolution: 'DUTY_RES', divider: 'CLK_DIV', isPaused: 'PAUSE', restarts: 'RST' }, n),
    }));
    const ends = all(this.block.count('CH#_CONF0'), (n) => this.field(this.has(`DUTY_CHNG_END_CH${n}_INT_RAW`) ? `DUTY_CHNG_END_CH${n}_INT_RAW` : `DUTY_CHNG_END_LSCH${n}_INT_RAW`)); // the interrupt at the end of a fade
    this.channels = all(this.block.count('CH#_CONF0'), (n) => ({
      signal: chip.map.pins.signals[`LEDC${n}`],
      wave: null, // while it makes pulses: { since: when the timer began, begin, period, tick, from: in ns, count: steps in a period }
      next: 0, // the number of the period that comes next, or of the one in progress
      rise: null, // of the period in progress: when its pulse begins and ends
      fall: 0,
      isHigh: false,
      fade: null, // { first: the period in which it begins, start, step, cycles, steps } while its duty changes by itself. start and step in sixteenths, as in the register
      ended: cpu.alarm(() => this.flags.raise(ends[n].bits)),
      from: this.field('HPOINT', n),
      duty: this.field('CH#_DUTY.DUTY', n),
      ...this.fields('CH#_CONF0', { timer: 'TIMER_SEL', isOn: 'SIG_OUT_EN', idle: 'IDLE_LV' }, n),
      ...this.fields('CH#_CONF1', { starts: 'DUTY_START', scale: 'DUTY_SCALE', cycles: 'DUTY_CYCLE', steps: 'DUTY_NUM', rises: 'DUTY_INC' }, n),
    }));
    this.flags = new Flags(this);
    const [updates, updatesTimer] = [this.field('CH#_CONF0.PARA_UP'), this.field('TIMER#_CONF.PARA_UP')];
    this.on('CH#_CONF0', {
      write: (value, n) => {
        this.catchUp();
        regs[this.at('CH#_CONF0', n)] = value & ~updates.bits;
        this.begin(this.channels[n]);
      },
    });
    this.on('TIMER#_CONF', {
      write: (value, n) => {
        this.catchUp();
        const timer = this.timers[n];
        regs[this.at('TIMER#_CONF', n)] = value & ~updatesTimer.bits;
        if (timer.restarts.value) timer.since = cpu.now;
        for (const channel of this.channels) if (channel.timer.value === n) this.begin(channel);
      },
    });
    this.on('CONF', { write: (value) => (this.catchUp(), (regs[this.source.at] = value)) });
    this.on('CH#_DUTY_R', {
      read: (n) => {
        const channel = this.channels[n];
        return this.dutyAt(channel, channel.wave ? Math.floor((cpu.now - channel.wave.begin) / channel.wave.period) : Infinity);
      },
    });
  }

  get hz() {
    const { clocks } = this.chip;
    return [0, 80e6, clocks.fast, clocks.xtal][this.source.value] || clocks.xtal;
  }

  // Something about a channel has changed. A period in progress goes on as it began, and what is new counts from the next one on.
  begin(channel) {
    const { cpu } = this;
    const { timer, isOn, idle, from, duty, starts, scale, cycles, steps, rises, wave } = channel;
    const { since, resolution, divider, isPaused } = this.timers[timer.value];
    const count = 2 ** resolution.value;
    const period = (count * divider.value * 1e9) / 256 / this.hz;
    const tick = period / count;
    const after = () => channel.next + (channel.rise === null ? 0 : 1); // the number of the next period
    const isRunning = isOn.value && !isPaused.value && period > 0;
    if (isRunning && wave?.since === since && wave.period === period && wave.count === count) wave.from = from.value * tick;
    else {
      const goesOn = isRunning && wave?.since === since; // the old period ends, and then come others
      channel.wave = isRunning ? { since, begin: goesOn ? wave.begin + after() * wave.period : since + Math.ceil((cpu.now - since) / period) * period, period, tick, from: from.value * tick, count } : null;
      if (!goesOn) channel.rise = null;
      if (!isRunning) this.level(channel, isOn.value ? channel.isHigh : idle.value, cpu.now);
      const past = after(); // they count from 0 again
      channel.next -= past;
      if (channel.fade) channel.fade.first -= past;
    }
    if (!starts.value) return;
    starts.value = 0;
    const first = after();
    channel.fade = scale.value ? { first, start: duty.value, step: rises.value ? 16 * scale.value : -16 * scale.value, cycles: Math.max(1, cycles.value), steps: steps.value } : null;
    cpu.set(channel.ended, cpu.now + period * (channel.fade ? channel.fade.cycles * channel.fade.steps : 1));
  }

  // The duty in a certain period, in sixteenths of a step.
  dutyAt({ fade, duty }, period) {
    return fade ? Math.max(0, fade.start + fade.step * Math.min(fade.steps, Math.floor(Math.max(0, period - fade.first) / fade.cycles))) : duty.value;
  }

  level(channel, level, at) {
    channel.isHigh = !!level;
    this.chip.moment = at;
    this.chip.unit.GPIO.put(channel.signal, level);
    this.chip.moment = null;
  }

  // Works out all edges until now.
  catchUp() {
    const { now } = this.cpu;
    for (const channel of this.channels) {
      const { wave } = channel;
      if (!wave) continue;
      const { begin, period, tick, from, count } = wave;
      for (;;) {
        if (channel.rise === null) { // a period begins, with the duty of this moment
          const missing = Math.floor((now - begin) / period) - channel.next;
          if (missing > MANY) { // one long pulse stands for most of them
            const [at, long] = [begin + channel.next * period, (missing - 8) * period];
            const high = Math.min(1, this.dutyAt(channel, channel.next) / 16 / count) * long;
            if (high) this.level(channel, 1, at);
            if (high < long) this.level(channel, 0, at + high);
            channel.next += missing - 8;
          }
          const start = begin + channel.next * period;
          if (start > now) break;
          const duty = this.dutyAt(channel, channel.next) / 16;
          channel.rise = start + from;
          channel.fall = duty < count ? channel.rise + duty * tick : Infinity;
        }
        const { rise, fall } = channel;
        if (!channel.isHigh && fall > rise) {
          if (rise > now) break;
          this.level(channel, 1, rise);
        }
        if (channel.isHigh && fall < Infinity) {
          if (fall > now) break;
          this.level(channel, 0, fall);
        }
        channel.next++;
        channel.rise = null;
      }
    }
  }

  reset() {
    super.reset();
    for (const channel of this.channels) {
      channel.wave = channel.fade = channel.rise = null;
      channel.isHigh = false;
      this.cpu.set(channel.ended, Infinity);
    }
  }
}

// Sends pulse trains from its memory. Each half word is a level and how long it lasts, 0 being the end. A program that sends more than fits in
// the memory hears when a part of it is free again.
export class Rmt extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.flags = new Flags(this);
    this.memory = this.base + chip.map.rmt.memory / 4;
    this.common = this.fields('SYS_CONF', { source: 'SCLK_SEL', whole: 'SCLK_DIV_NUM', a: 'SCLK_DIV_A', b: 'SCLK_DIV_B' });
    const isRow = this.has('CH#_TX_CONF0'); // some chips have more channels, in rows
    const count = isRow ? this.block.count('CH#_TX_CONF0') : [0, 1, 2, 3].filter((n) => this.has(`CH${n}_TX_CONF0`)).length;
    this.channels = Array.from({ length: count }, (_, n) => {
      const of = (register) => (isRow ? [`CH#_${register}`, n] : [`CH${n}_${register}`, 0]);
      const fields = (register, names) => this.fields(of(register)[0], names, of(register)[1]);
      const channel = {
        n,
        signal: chip.map.pins.signals[`RMT${n}`],
        read: 0, // the next word
        sent: 0, // words since the last interrupt
        loops: 0,
        at: 0, // when the next pulse begins
        then: null, // what to do when all that was sent is over
        alarm: cpu.alarm(() => channel.then()),
        ...fields('TX_CONF0', { divider: 'DIV_CNT', blocks: 'MEM_SIZE', wraps: 'MEM_TX_WRAP_EN', repeats: 'TX_CONTI_MODE', hasRest: 'IDLE_OUT_EN', rest: 'IDLE_OUT_LV' }),
        ...fields('TX_LIM', { limit: 'TX_LIM', times: 'TX_LOOP_NUM', counts: 'TX_LOOP_CNT_EN' }),
        events: this.fields('INT_RAW', { ended: `CH${n}_TX_END`, hasRoom: `CH${n}_TX_THR_EVENT`, looped: `CH${n}_TX_LOOP`, failed: `CH${n}_TX_ERR` }),
      };
      const { starts, stops, rewinds, updates } = fields('TX_CONF0', { starts: 'TX_START', stops: 'TX_STOP', rewinds: 'MEM_RD_RST', updates: 'CONF_UPDATE' });
      const at = this.at(...of('TX_CONF0'));
      cpu.hook(at, {
        write: (value) => {
          regs[at] = value & ~(starts.bits | stops.bits | updates.bits);
          if (rewinds.of(value)) channel.read = 0;
          if (stops.of(value)) this.end(channel);
          if (!starts.of(value)) return;
          Object.assign(channel, { sent: 0, loops: 0, at: cpu.now });
          this.send(channel);
        },
      });
      return channel;
    });
  }

  get hz() {
    const { source, whole, a, b } = this.common;
    const { clocks } = this.chip;
    const hz = [0, 80e6, clocks.fast, clocks.xtal][source.value] || clocks.xtal;
    return hz / (whole.value + 1 + (b.value ? a.value / b.value : 0));
  }

  // Sends what is in the memory, up to the end or to the next interrupt. All of it at once, each edge with its own time.
  send(channel) {
    const { chip, cpu } = this;
    const { GPIO: gpio } = chip.unit;
    const tick = ((channel.divider.value || 256) * 1e9) / this.hz;
    const { block } = chip.map.rmt;
    const size = Math.max(1, channel.blocks.value) * block;
    const from = this.memory + channel.n * block;
    const wait = (then) => {
      chip.moment = null;
      channel.then = then;
      cpu.set(channel.alarm, Math.max(channel.at, cpu.now));
    };
    for (;;) {
      if (channel.read >= size) {
        if (!channel.wraps.value) return wait(() => this.end(channel, channel.events.failed));
        channel.read = 0;
      }
      const word = cpu.regs[from + channel.read];
      for (const half of [word & 0xffff, word >>> 16]) {
        if (half & 0x7fff) {
          chip.moment = channel.at;
          gpio.put(channel.signal, half >>> 15);
          channel.at += (half & 0x7fff) * tick;
        } else if (channel.repeats.value) {
          if (!channel.read && !(word & 0x7fff)) channel.at = cpu.now + 1e5; // it repeats nothing at all, so look again later. Else the time of the chip would stand still
          return wait(() => {
            channel.read = 0;
            channel.loops++;
            if (channel.counts.value && channel.loops >= channel.times.value) {
              channel.loops = 0;
              this.flags.raise(channel.events.looped.bits);
            }
            this.send(channel);
          });
        } else return wait(() => this.end(channel, channel.events.ended));
      }
      channel.read++;
      if (++channel.sent < channel.limit.value) continue;
      channel.sent = 0;
      return wait(() => {
        this.flags.raise(channel.events.hasRoom.bits);
        this.send(channel);
      });
    }
  }

  end(channel, event) {
    this.cpu.set(channel.alarm, Infinity);
    if (channel.hasRest.value) this.chip.unit.GPIO.put(channel.signal, channel.rest.value);
    if (event) this.flags.raise(event.bits);
  }

  reset() {
    super.reset();
    for (const channel of this.channels) this.cpu.set(channel.alarm, Infinity);
  }
}
