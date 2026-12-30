// Units of an ESP32 chip that make pulses: LEDC for PWM, RMT for addressable LEDs and infrared.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const MANY = 400; // periods between two looks. Beyond that nobody can tell them apart
const QUICKEST = 2000; // ns between two edges that may interrupt the program. It couldn't answer more

// PWM. Its edges are only worked out when somebody looks at a pin, for the time since the last look, see catchUp(). A lamp on PWM then costs a waiting
// chip next to nothing. Only while an interrupt waits on a pin with pulses, the chip stops at each edge, see wait().
export class Ledc extends Unit {
  constructor(chip, name) {
    super(chip, name);
    this.source = this.field('CONF.APB_CLK_SEL');
    this.flags = new Flags(this);
    this.edge = this.cpu.alarm(() => this.catchUp());
    this.timers = [];
    this.channels = [];
    // The first ESP32 has two groups of everything. In the high-speed one a change counts at once, the other one is like that of all other chips.
    for (const group of this.has('HSCH#_CONF0') ? ['HS', 'LS'] : ['']) this.addGroup(group);
  }

  addGroup(group) {
    const { chip, cpu, timers, channels } = this;
    const { regs } = cpu;
    const [CH, TIMER] = [`${group}CH#`, `${group}TIMER#`];
    const [firstTimer, first] = [timers.length, channels.length];
    const all = (count, make) => Array.from({ length: count }, (_, n) => make(n));
    timers.push(...all(this.block.count(`${TIMER}_CONF`), (n) => ({
      group,
      since: 0, // when it began to count
      isFast: this.maybe(`${TIMER}_CONF.TICK_SEL`, n), // else it counts with 1 MHz, in the first ESP32
      ...this.fields(`${TIMER}_CONF`, { resolution: 'DUTY_RES', divider: group ? 'DIV_NUM' : 'CLK_DIV', isPaused: 'PAUSE', restarts: 'RST' }, n),
    })));
    const ends = all(this.block.count(`${CH}_CONF0`), (n) => this.field([`DUTY_CHNG_END_${group}CH${n}_INT_RAW`, `DUTY_CHNG_END_LSCH${n}_INT_RAW`].find((name) => this.has(name)))); // the interrupt at the end of a fade
    const hasSlopes = this.has('CH#_GAMMA_WR');
    channels.push(...all(ends.length, (n) => ({
      n,
      firstTimer,
      signal: chip.map.pins.signals[`LEDC${first + n}`],
      wave: null, // while it makes pulses: { since: when the timer began, begin, period, tick, from: in ns, count: steps in a period }
      next: 0, // the number of the period that comes next, or of the one in progress
      rise: null, // of the period in progress: when its pulse begins and ends
      fall: 0,
      due: 0, // when something happens again
      isHigh: false,
      latched: 0, // duty in sixteenths, latched at PARA_UP / CONF1 so shadow writes never rewrite un-flushed history
      fade: null, // { first: the period in which it begins, start, slopes } while its duty changes by itself. A slope: every `cycles` periods it changes by `step`, `steps` times
      slopes: Array(16).fill(0), // what the program has written into the memory for them, which the chips from the C6 on have
      ended: cpu.alarm(() => this.flags.raise(ends[n].bits)),
      from: this.field(`${CH}_HPOINT.HPOINT`, n),
      duty: this.field(`${CH}_DUTY.DUTY`, n),
      ...this.fields(`${CH}_CONF0`, { timer: 'TIMER_SEL', isOn: 'SIG_OUT_EN', idle: 'IDLE_LV' }, n),
      starts: this.field(`${CH}_CONF1.DUTY_START`, n),
      ...(hasSlopes && { count: this.field('CH#_GAMMA_CONF.GAMMA_ENTRY_NUM', n) }),
    })));
    this.slope = hasSlopes
      ? this.fields('CH#_GAMMA_WR', { rises: 'GAMMA_DUTY_INC', cycles: 'GAMMA_DUTY_CYCLE', scale: 'GAMMA_SCALE', steps: 'GAMMA_DUTY_NUM' })
      : this.fields(`${CH}_CONF1`, { rises: 'DUTY_INC', cycles: 'DUTY_CYCLE', scale: 'DUTY_SCALE', steps: 'DUTY_NUM' });
    if (hasSlopes) this.on('CH#_GAMMA_WR', { write: (value, n) => (channels[n].slopes[regs[this.at('CH#_GAMMA_WR_ADDR', n)] & 15] = value) });
    const [updates, updatesTimer] = [this.maybe(`${CH}_CONF0.PARA_UP`), this.maybe(`${TIMER}_CONF.PARA_UP`)];
    const change = (register, bits = 0) => {
      this.on(register, {
        write: (value, n) => {
          this.catchUp();
          regs[this.at(register, n)] = value & ~bits;
          this.begin(channels[first + n], !bits || !!(value & bits));
        },
      });
    };
    change(`${CH}_CONF0`, updates.bits);
    if (!updates.bits) change(`${CH}_CONF1`);
    this.on(`${TIMER}_CONF`, {
      write: (value, n) => {
        this.catchUp();
        const timer = timers[firstTimer + n];
        regs[this.at(`${TIMER}_CONF`, n)] = value & ~updatesTimer.bits;
        if (timer.restarts.value) timer.since = cpu.now;
        for (const channel of channels) if (channel.firstTimer + channel.timer.value === firstTimer + n) this.begin(channel, false);
      },
    });
    this.on('CONF', {
      write: (value) => {
        this.catchUp();
        regs[this.source.at] = value;
        for (const channel of this.channels) if (channel.wave) this.begin(channel, false);
      },
    });
    this.on(`${CH}_DUTY_R`, {
      read: (n) => {
        const channel = channels[first + n];
        return this.dutyAt(channel, channel.wave ? Math.floor((cpu.now - channel.wave.begin) / channel.wave.period) : Infinity);
      },
    });
  }

  // While there are pulses, the program may be somebody who looks.
  watch() {
    const { cpu, chip } = this;
    this.looks ??= chip.unit.GPIO.IN.map((at) => {
      cpu.hook(at, { read: () => (this.catchUp(), cpu.regs[at]) });
      return [at, cpu.hooks[at]];
    });
    const isBusy = this.channels.some(({ wave }) => wave);
    for (const [at, hook] of this.looks) cpu.hooks[at] = isBusy ? hook : 0;
  }

  hzOf({ group, isFast }) {
    const { clocks, unit: { PCR: pcr } } = this.chip;
    if (group) return !isFast.value ? 1e6 : group === 'HS' || this.source.value ? clocks.apb : clocks.fast;
    return pcr?.hz('LEDC_SCLK_CONF') ?? ([0, 80e6, clocks.fast, clocks.xtal][this.source.value] || clocks.xtal);
  }

  // Something about a channel has changed. A period in progress goes on as it began, and what is new counts from the next one on.
  begin(channel, latch = true) {
    const { cpu } = this;
    const { firstTimer, isOn, idle, from, duty, starts, wave } = channel;
    if (latch || !wave) channel.latched = duty.value;
    const timer = this.timers[firstTimer + channel.timer.value];
    const { since, resolution, divider, isPaused } = timer;
    const count = 2 ** resolution.value;
    const period = (count * divider.value * 1e9) / 256 / this.hzOf(timer);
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
    if (starts.value) {
      starts.value = 0;
      const slopes = this.slopesOf(channel);
      channel.fade = slopes.some(({ step }) => step) ? { first: after(), start: duty.value, slopes } : null;
      cpu.set(channel.ended, cpu.now + period * Math.max(1, slopes.reduce((sum, { cycles, steps }) => sum + cycles * steps, 0)));
    }
    this.watch();
    this.catchUp();
  }

  // How the program wants the duty to change by itself.
  slopesOf({ starts, slopes, count }) {
    const { rises, cycles, scale, steps } = this.slope;
    const words = count ? slopes.slice(0, count.value) : [this.cpu.regs[starts.at]]; // of CONF1
    return words.map((word) => ({ step: scale.of(word) * (rises.of(word) ? 16 : -16), cycles: Math.max(1, cycles.of(word)), steps: steps.of(word) }));
  }

  // The duty in a certain period, in sixteenths.
  dutyAt({ fade, latched }, period) {
    if (!fade) return latched;
    let now = fade.start;
    period = Math.max(0, period - fade.first);
    for (const { step, cycles, steps } of fade.slopes) {
      now += step * Math.min(steps, Math.floor(period / cycles));
      period -= cycles * steps;
      if (period < 0) break;
    }
    return Math.max(0, now);
  }

  level(channel, level, at) {
    channel.isHigh = !!level;
    this.chip.moment = at;
    this.chip.unit.GPIO.put(channel.signal, level);
    this.chip.moment = null;
  }

  // Works out all edges until now, interleaved chronologically across all active channels and pulse units.
  catchUp() {
    this.chip.catchUp();
  }

  sources() {
    return this.channels.filter(({ wave }) => wave);
  }

  // Returns the next pending edge { at, level, end } at or before `now`, or null while updating channel.due.
  nextEdge(channel, now) {
    const { wave } = channel;
    if (!wave) return null;
    const { begin, period, tick, from, count } = wave;
    for (;;) {
      if (channel.rise === null) { // a period begins, with the duty of this moment
        const missing = Math.floor((now - begin) / period) - channel.next;
        if (missing > 0 && !channel.fade) {
          const steady = channel.latched / 16;
          if ((steady === 0 && !channel.isHigh) || (steady >= count && channel.isHigh)) channel.next += missing;
        }
        const keep = this.chip.logic ? this.chip.logic.raw.size : 8;
        const limit = this.chip.logic ? keep : MANY;
        const left = Math.floor((now - begin) / period) - channel.next;
        if (left > limit) { // one long pulse stands for most of them (never collapses a normal Logic capture)
          const skip = left - keep;
          const [at, long] = [begin + channel.next * period, skip * period];
          const high = Math.min(1, this.dutyAt(channel, channel.next) / 16 / count) * long;
          channel.rise = at;
          channel.fall = high < long ? at + high : Infinity;
          channel.next += skip - 1;
        } else {
          channel.due = begin + channel.next * period;
          if (channel.due > now) return null;
          const duty = this.dutyAt(channel, channel.next) / 16;
          channel.rise = channel.due + from;
          channel.fall = duty < count ? channel.rise + duty * tick : Infinity;
        }
      }
      const { rise, fall } = channel;
      if (!channel.isHigh && fall > rise) {
        channel.due = rise;
        if (rise > now) return null;
        return { at: rise, level: 1, end: fall === Infinity };
      }
      if (channel.isHigh && fall < Infinity) {
        channel.due = fall;
        if (fall > now) return null;
        return { at: fall, level: 0, end: true };
      }
      channel.next++;
      channel.rise = null;
    }
  }

  emit(channel, { at, level, end }) {
    this.level(channel, level, at);
    if (end) {
      channel.next++;
      channel.rise = null;
    }
  }

  afterCatchUp() {
    this.wait();
  }

  // Lets the chip stop at the next edge that a program wants an interrupt for.
  wait() {
    const { cpu, chip: { unit: { GPIO: gpio } } } = this;
    const heard = this.channels.filter(({ wave, signal }) => wave && gpio.interruptsBy(signal));
    cpu.set(this.edge, Math.max(cpu.now + QUICKEST, Math.min(...heard.map(({ due }) => due))));
  }

  reset() {
    super.reset();
    for (const channel of this.channels) {
      channel.wave = channel.fade = channel.rise = null;
      channel.isHigh = false;
      channel.latched = 0;
      this.cpu.set(channel.ended, Infinity);
    }
    this.watch();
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
    const isOld = this.has('CH#CONF1'); // the first ESP32 has the settings of a channel in two registers, and a clock for each
    this.common = isOld ? null : this.fields('SYS_CONF', { source: 'SCLK_SEL', whole: 'SCLK_DIV_NUM', a: 'SCLK_DIV_A', b: 'SCLK_DIV_B' });
    const isRow = this.has('CH#_TX_CONF0'); // some chips have more channels, in rows
    const CONF0 = isRow || this.has('CH0_TX_CONF0') ? 'TX_CONF0' : 'CONF0';
    const count = isOld ? this.block.count('CH#CONF0') : isRow ? this.block.count('CH#_TX_CONF0') : [0, 1, 2, 3].filter((n) => this.has(`CH${n}_TX_LIM`)).length;
    const event = (...names) => this.maybe(`INT_RAW.${names.flatMap((name) => [name, `${name}_INT_RAW`]).find((name) => this.has(`INT_RAW.${name}`))}`).bits;
    this.channels = Array.from({ length: count }, (_, n) => {
      const of = (register) => (isOld ? [register === 'TX_LIM' ? 'CH#_TX_LIM' : `CH#${register}`, n] : isRow ? [`CH#_${register}`, n] : [`CH${n}${register === 'CONF0' ? '' : '_'}${register}`, 0]);
      const fields = (register, names) => this.fields(of(register)[0], names, of(register)[1]);
      const maybe = (register, names) => Object.fromEntries(Object.entries(names).map(([name, field]) => [name, this.maybe(`${of(register)[0]}.${field}`, of(register)[1])]));
      const STARTS = isOld ? 'CONF1' : CONF0; // the register that has the start and the stop
      const channel = {
        n,
        signal: chip.map.pins.signals[`RMT${n}`],
        read: 0, // the next word
        sent: 0, // words since the last interrupt
        loops: 0,
        at: 0, // when the next pulse begins
        then: null, // what to do when all that was sent is over
        alarm: cpu.alarm(() => channel.then()),
        ...fields(CONF0, { divider: 'DIV_CNT', blocks: 'MEM_SIZE' }),
        ...fields(STARTS, { repeats: 'TX_CONTI_MODE', hasRest: 'IDLE_OUT_EN', rest: 'IDLE_OUT_LV' }),
        wraps: isOld ? this.field('APB_CONF.MEM_TX_WRAP_EN') : fields(CONF0, { wraps: 'MEM_TX_WRAP_EN' }).wraps,
        isFast: isOld ? this.field('CH#CONF1.REF_ALWAYS_ON', n) : null,
        ...fields('TX_LIM', { limit: 'TX_LIM' }),
        ...maybe('TX_LIM', { times: 'TX_LOOP_NUM', counts: 'TX_LOOP_CNT_EN' }),
        events: { ended: event(`CH${n}_TX_END`), hasRoom: event(`CH${n}_TX_THR_EVENT`), looped: event(`CH${n}_TX_LOOP`), failed: event(`CH${n}_TX_ERR`, `CH${n}_ERR`) },
      };
      const { starts, rewinds } = fields(STARTS, { starts: 'TX_START', rewinds: 'MEM_RD_RST' });
      const { stops, updates } = maybe(STARTS, { stops: 'TX_STOP', updates: 'CONF_UPDATE' });
      const at = this.at(...of(STARTS));
      cpu.hook(at, {
        write: (value) => {
          regs[at] = value & ~(starts.bits | stops.bits | updates.bits);
          if (rewinds.of(value)) channel.read = 0;
          if (stops.of(value)) this.end(channel);
          if (!starts.of(value)) return;
          chip.catchUp();
          Object.assign(channel, { sent: 0, loops: 0, at: cpu.now });
          this.send(channel);
        },
      });
      return channel;
    });
  }

  hzOf({ isFast }) {
    const { clocks, unit: { PCR: pcr } } = this.chip;
    if (isFast) return isFast.value ? clocks.apb : 1e6;
    if (pcr) return pcr.hz('RMT_SCLK_CONF');
    const { source, whole, a, b } = this.common;
    const hz = [0, 80e6, clocks.fast, clocks.xtal][source.value] || clocks.xtal;
    return hz / (whole.value + 1 + (b.value ? a.value / b.value : 0));
  }

  // Sends what is in the memory, up to the end or to the next interrupt. All of it at once, each edge with its own time.
  send(channel) {
    const { chip, cpu } = this;
    const { GPIO: gpio } = chip.unit;
    const tick = ((channel.divider.value || 256) * 1e9) / this.hzOf(channel);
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
              this.flags.raise(channel.events.looped);
            }
            this.send(channel);
          });
        } else return wait(() => this.end(channel, channel.events.ended));
      }
      channel.read++;
      if (++channel.sent < channel.limit.value) continue;
      channel.sent = 0;
      return wait(() => {
        this.flags.raise(channel.events.hasRoom);
        this.send(channel);
      });
    }
  }

  end(channel, event) {
    this.cpu.set(channel.alarm, Infinity);
    if (channel.hasRest.value) this.chip.unit.GPIO.put(channel.signal, channel.rest.value);
    if (event) this.flags.raise(event);
  }

  reset() {
    super.reset();
    for (const channel of this.channels) this.cpu.set(channel.alarm, Infinity);
  }
}
