// The timers and watchdogs of an ESP32 chip.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import { Flags, Unit } from './unit.js';

const HIGH = 2 ** 32;

// Two counters at 16 MHz and three alarms on them. It keeps the time for the operating system.
export class SysTimer extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    this.counters = [0, 1].map((n) => ({ from: 0, since: 0, isOn: this.field(`TIMER_UNIT${n}_WORK_EN`) })); // counts on from `from` since that time
    this.targets = [0, 1, 2].map((n) => ({
      ticks: 0, // when it is due. 0: never
      alarm: cpu.alarm(() => this.fire(n)),
      isOn: this.field(`TARGET${n}_WORK_EN`),
      period: this.field('TARGET#_PERIOD', n),
      repeats: this.field('TARGET#_PERIOD_MODE', n),
      counter: this.field('TARGET#_TIMER_UNIT_SEL', n),
    }));
    this.flags = new Flags(this, { source: [0, 1, 2].map((n) => `${name}_TARGET${n}`) });
    const number = (high, low) => regs[high] * HIGH + regs[low];
    for (const n of [0, 1]) {
      const [update, valid] = [this.field(`TIMER_UNIT${n}_UPDATE`), this.field(`TIMER_UNIT${n}_VALUE_VALID`)];
      const [high, low, loadHigh, loadLow] = ['VALUE_HI', 'VALUE_LO', 'LOAD_HI', 'LOAD_LO'].map((register) => this.at(`UNIT${n}_${register}`));
      this.on(`UNIT${n}_OP`, {
        write: (value) => {
          if (!update.of(value)) return;
          const ticks = this.count(this.counters[n]);
          regs[high] = ticks / HIGH;
          regs[low] = ticks % HIGH;
          valid.value = 1;
        },
      });
      this.on(`UNIT${n}_LOAD`, { write: () => (Object.assign(this.counters[n], { from: number(loadHigh, loadLow), since: cpu.now }), this.arm()) });
    }
    this.on('COMP#_LOAD', {
      write: (value, n) => {
        const target = this.targets[n];
        if (target.repeats.value) this.begin(target);
        else target.ticks = number(this.at('TARGET#_HI', n), this.at('TARGET#_LO', n));
        this.arm();
      },
    });
    this.on('TARGET#_CONF', {
      write: (value, n) => {
        const target = this.targets[n];
        const did = target.repeats.value;
        regs[this.at('TARGET#_CONF', n)] = value;
        if (target.repeats.value && !did) this.begin(target);
        this.arm();
      },
    });
    this.on('CONF', {
      write: (value) => {
        for (const counter of this.counters) Object.assign(counter, { from: this.count(counter), since: cpu.now });
        regs[this.at('CONF')] = value;
        this.arm();
      },
    });
  }

  count({ since, from, isOn }) {
    return isOn.value ? Math.floor(from + (this.cpu.now - since) * 0.016 + 1e-6) : from;
  }

  // The first of many times.
  begin(target) {
    target.ticks = this.count(this.counters[target.counter.value]) + target.period.value;
  }

  arm() {
    for (const { alarm, ticks, isOn, counter } of this.targets) {
      const { since, from, isOn: isCounting } = this.counters[counter.value];
      this.cpu.set(alarm, isOn.value && isCounting.value && ticks ? Math.max(this.cpu.now, since + (ticks - from) / 0.016) : Infinity);
    }
  }

  fire(n) {
    const target = this.targets[n];
    const period = Math.max(1, target.period.value);
    const late = this.count(this.counters[target.counter.value]) - target.ticks; // much, if the program has set the counter ahead. It doesn't get all those times one by one
    target.ticks = target.repeats.value ? target.ticks + period * Math.max(1, Math.ceil((late + 1) / period)) : 0;
    this.arm();
    this.flags.raise(1 << n);
  }

  // The chip falls asleep, and wakes after `ns`.
  pause() {
    for (const { alarm } of this.targets) this.cpu.set(alarm, Infinity);
  }

  resume(ns) {
    for (const counter of this.counters) counter.since += ns;
    this.arm();
  }

  reset() {
    for (const counter of this.counters) Object.assign(counter, { since: this.cpu.now, from: 0 });
    for (const target of this.targets) target.ticks = 0;
    super.reset();
    this.arm();
  }
}

// A watchdog goes through four stages, and each one that it reaches interrupts the program or restarts the chip. Feeding it starts it over.
export class Watchdog {
  stage = 0;

  // plan() -> { isOn, tick: ns, stages: [{ hold: ticks, action }] }. act(action) does what the stage says, 0 being nothing.
  constructor(cpu, plan, act) {
    Object.assign(this, { cpu, plan });
    this.alarm = cpu.alarm(() => {
      const { action } = this.plan().stages[this.stage];
      this.stage = (this.stage + 1) & 3;
      this.arm();
      if (action) act(action);
    });
  }

  arm() {
    const { isOn, tick, stages } = this.plan();
    this.cpu.set(this.alarm, isOn ? this.cpu.now + Math.max(1, stages[this.stage].hold) * tick : Infinity);
  }

  feed() {
    this.stage = 0;
    this.arm();
  }

  // While the chip sleeps.
  pause() {
    this.left = this.alarm.at - this.cpu.now;
    this.cpu.set(this.alarm, Infinity);
  }

  resume() {
    this.cpu.set(this.alarm, this.cpu.now + this.left);
  }
}

// The watchdog that runs on the slow clock, also while the rest of the chip sleeps. holds: the numbers of the registers that say how long each stage lasts.
// interrupt: its bit in the flags of the unit. feed: the register that starts it over.
export function slowDog(unit, holds, interrupt, feed = 'WDTFEED') {
  const { chip, cpu } = unit;
  const [isOn, guardsBoot] = [unit.field('WDT_EN'), unit.field('WDT_FLASHBOOT_MOD_EN')];
  const actions = holds.map((_, n) => unit.field(`WDT_STG${n}`));
  const dog = new Watchdog(
    cpu,
    () => ({ isOn: isOn.value || guardsBoot.value, tick: 1e9 / chip.clocks.slow[0], stages: holds.map((hold, n) => ({ hold: cpu.regs[hold] * (n ? 1 : chip.map.firstStage ?? 2), action: actions[n].value })) }),
    (action) => {
      if (action === 1) unit.flags.raise(interrupt);
      else if (action in SLOW_CAUSES) chip.restart(SLOW_CAUSES[action]);
    },
  );
  for (const at of [isOn.at, ...holds]) cpu.hook(at, { write: (value) => ((cpu.regs[at] = value), dog.arm()) });
  unit.on(feed, { write: () => dog.feed() });
  const pauses = unit.field('WDT_PAUSE_IN_SLP');
  unit.pause = () => pauses.value && dog.pause();
  unit.resume = () => pauses.value && dog.resume();
  return dog;
}

// Counts up or down, and has an alarm.
class Timer {
  from = 0; // counts on from here
  since = 0; // since this time

  // name: how its registers begin: T0, T1, or LACT, which has that in front of its fields too. bit: that of its interrupt.
  constructor(group, name, bit) {
    Object.assign(this, { group, cpu: group.cpu });
    const { cpu } = group;
    const { regs } = cpu;
    const at = (register) => group.at(`${name}${register}`);
    const field = (what) => group.field(group.has(`${name}CONFIG.${what}`) ? `${name}CONFIG.${what}` : `${name}CONFIG.${name}_${what}`);
    [this.isOn, this.goesUp, this.reloads, this.divider, this.hasAlarm] = ['EN', 'INCREASE', 'AUTORELOAD', 'DIVIDER', 'ALARM_EN'].map(field);
    this.fromCrystal = group.has(`${name}CONFIG.USE_XTAL`) ? field('USE_XTAL') : null;
    this.due = [at('ALARMHI'), at('ALARMLO')];
    this.start = [at('LOADHI'), at('LOADLO')];
    const CONFIG = at('CONFIG');
    this.alarm = cpu.alarm(() => {
      this.hasAlarm.value = 0; // the program has to switch it on again
      if (this.reloads.value) this.load();
      group.flags.raise(1 << bit);
    });
    cpu.hook(CONFIG, {
      write: (value) => {
        this.from = this.count();
        this.since = cpu.now;
        regs[CONFIG] = value;
        this.arm();
      },
    });
    cpu.hook(at('UPDATE'), {
      write: () => {
        const count = this.count();
        regs[at('LO')] = count % HIGH;
        regs[at('HI')] = Math.floor(count / HIGH);
      },
    });
    cpu.hook(at('LOAD'), { write: () => this.load() });
    for (const register of this.due) cpu.hook(register, { write: (value, i) => ((regs[i] = value), this.arm()) });
  }

  get tick() {
    const { clocks, unit: { PCR: pcr } } = this.group.chip;
    const hz = pcr ? pcr.hz(`TIMERGROUP${this.group.number}_TIMER_CLK_CONF`) : this.fromCrystal?.value ? clocks.xtal : clocks.apb;
    return ((this.divider.value || 65536) * 1e9) / hz;
  }

  count() {
    if (!this.isOn.value) return this.from;
    const ticks = Math.floor((this.cpu.now - this.since) / this.tick + 1e-6);
    return this.from + (this.goesUp.value ? ticks : -ticks);
  }

  value([high, low]) {
    return this.cpu.regs[high] * HIGH + this.cpu.regs[low];
  }

  load() {
    this.from = this.value(this.start);
    this.since = this.cpu.now;
    this.arm();
  }

  arm() {
    const away = (this.value(this.due) - this.from) * (this.goesUp.value ? 1 : -1);
    this.cpu.set(this.alarm, this.isOn.value && this.hasAlarm.value ? Math.max(this.cpu.now, this.since + away * this.tick) : Infinity);
  }
}

const CAUSES = [[0xb, 7], [0x11, 8]]; // of a restart by the watchdog of group 0 and 1: only the CPU, or everything. The first ESP32 has others
const SLOW_CAUSES = { 2: 0xd, 3: 9, 4: 0x10 }; // and by the slow one: the CPU, everything but the part that stays on, or that too

// General timers, a watchdog, and a unit that measures how fast the slow clock is.
export class TimerGroup extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const number = (this.number = +name.at(-1));
    const names = ['T0', 'T1'].filter((timer) => this.has(`${timer}CONFIG`));
    const last = names.length; // the bit of the watchdog comes after those of these timers
    this.timers = names.map((timer, n) => new Timer(this, timer, n));
    const sources = [...names, 'WDT'].map((what) => `TG${number}_${what}_LEVEL`);
    if (this.has('LACTCONFIG')) {
      this.timers.push(new Timer(this, 'LACT', last + 1)); // keeps the time for ESP-IDF, in chips without SYSTIMER
      sources.push(`TG${number}_LACT_LEVEL`);
    }
    this.flags = new Flags(this, { raw: 'INT_RAW_TIMERS', st: 'INT_ST_TIMERS', ena: 'INT_ENA_TIMERS', clr: 'INT_CLR_TIMERS', source: sources });

    const [isOn, guardsBoot, divider] = ['WDT_EN', 'WDT_FLASHBOOT_MOD_EN', 'WDT_CLK_PRESCALE'].map((field) => this.field(field));
    const fromCrystal = this.maybe('WDT_USE_XTAL');
    const stages = [0, 1, 2, 3].map((n) => ({ hold: this.at(`WDTCONFIG${n + 2}`), action: this.field(`WDT_STG${n}`) }));
    this.dog = new Watchdog(
      cpu,
      () => ({ isOn: isOn.value || (guardsBoot.value && !number), tick: (Math.max(1, divider.value) * 1e9) / (chip.unit.PCR?.hz(`TIMERGROUP${number}_WDT_CLK_CONF`) ?? (fromCrystal.value ? chip.clocks.xtal : chip.clocks.apb)), stages: stages.map(({ hold, action }) => ({ hold: regs[hold], action: action.value })) }),
      (action) => (action === 1 ? this.flags.raise(1 << last) : chip.restart((chip.map.causes ?? CAUSES)[number][action - 2])),
    );
    const update = this.has('WDT_CONF_UPDATE_EN') ? this.field('WDT_CONF_UPDATE_EN').bits : 0;
    for (let n = 0; n < 6; n++) cpu.hook(this.at(`WDTCONFIG${n}`), { write: (value, i) => ((regs[i] = n ? value : value & ~update), this.dog.arm()) });
    this.on('WDTFEED', { write: () => this.dog.feed() });

    this.measure();
  }

  // The program gives the chip another clock. What the timers have counted stays, and from then on they count at another speed.
  beforeClock() {
    for (const timer of this.timers) Object.assign(timer, { from: timer.count(), since: this.cpu.now });
  }

  afterClock() {
    for (const timer of this.timers) timer.arm();
  }

  // It counts a number of slow periods in periods of the crystal: once, or again and again, as after a reset.
  measure() {
    const { chip, cpu } = this;
    const CONFIG = this.at('RTCCALICFG');
    const [start, repeats, periods, which, ready, result, late] = ['RTC_CALI_START', 'RTC_CALI_START_CYCLING', 'RTC_CALI_MAX', 'RTC_CALI_CLK_SEL', 'RTC_CALI_RDY', 'RTC_CALI_VALUE', 'RTC_CALI_TIMEOUT'].map((field) => this.maybe(field));
    const finish = () => {
      const slow = chip.clocks.slow[which.value];
      if (slow) result.value = Math.round((periods.value * chip.clocks.xtal) / slow);
      (slow ? ready : late).value = 1; // there is no crystal of 32 kHz on the board, so from that one nothing comes
    };
    const done = cpu.alarm(finish);
    this.on('RTCCALICFG', {
      write: (value) => {
        const starts = start.of(value) && !start.value;
        cpu.regs[CONFIG] = value & ~ready.bits;
        if (!starts) return;
        late.value = 0;
        cpu.set(done, cpu.now + (periods.value * 1e9) / (chip.clocks.slow[which.value] || chip.clocks.slow[0]));
      },
      read: () => {
        if (done.at < Infinity) cpu.hurry(done);
        else if (repeats.value) finish();
        return cpu.regs[CONFIG];
      },
    });
    cpu.hook(result.at, { read: () => (repeats.value && finish(), cpu.regs[result.at]) }); // the boot ROM of the first ESP32 looks only here, to find out how fast its crystal is
  }

  // The chip falls asleep, and wakes after `ns`.
  pause() {
    for (const { alarm } of this.timers) this.cpu.set(alarm, Infinity);
    this.dog.pause();
  }

  resume(ns) {
    for (const timer of this.timers) {
      timer.since += ns;
      timer.arm();
    }
    this.dog.resume();
  }

  reset() {
    for (const timer of this.timers) Object.assign(timer, { from: 0, since: this.cpu.now });
    super.reset();
    for (const timer of this.timers) timer.arm();
    this.dog.feed();
  }
}
