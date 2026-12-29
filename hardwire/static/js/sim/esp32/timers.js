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

  // It stands still while the chip sleeps.
  fallAsleep() {
    for (const { alarm } of this.targets) this.cpu.set(alarm, Infinity);
  }

  wakeUp(ns) {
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

  // Without its clock it stands still, and goes on afterwards with the time that was left.
  fallAsleep() {
    this.left = this.alarm.at - this.cpu.now;
    this.cpu.set(this.alarm, Infinity);
  }

  wakeUp() {
    this.cpu.set(this.alarm, this.cpu.now + this.left);
  }
}

// Counts up or down, and has an alarm.
class Timer {
  from = 0; // counts on from here
  since = 0; // since this time

  constructor(group, n) {
    Object.assign(this, { group, n, cpu: group.cpu });
    const { cpu } = group;
    const { regs } = cpu;
    const at = (register) => group.at(`T${n}${register}`);
    const field = (name) => group.field(`T${n}CONFIG.${name}`);
    [this.isOn, this.goesUp, this.reloads, this.divider, this.hasAlarm] = ['EN', 'INCREASE', 'AUTORELOAD', 'DIVIDER', 'ALARM_EN'].map(field);
    this.fromCrystal = field('USE_XTAL');
    this.due = [at('ALARMHI'), at('ALARMLO')];
    this.start = [at('LOADHI'), at('LOADLO')];
    const CONFIG = at('CONFIG');
    this.alarm = cpu.alarm(() => {
      this.hasAlarm.value = 0; // the program has to switch it on again
      if (this.reloads.value) this.load();
      group.flags.raise(1 << n);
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
    const { clocks } = this.group.chip;
    return ((this.divider.value || 65536) * 1e9) / (this.fromCrystal.value ? clocks.xtal : clocks.apb);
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

const CAUSES = [[0xb, 7], [0x11, 8]]; // of a restart by the watchdog of group 0 and 1: only the CPU, or everything

// General timers, a watchdog, and a unit that measures how fast the slow clock is.
export class TimerGroup extends Unit {
  constructor(chip, name) {
    super(chip, name);
    const { cpu } = this;
    const { regs } = cpu;
    const number = +name.at(-1);
    this.timers = [0, 1].filter((n) => this.has(`T${n}CONFIG`)).map((n) => new Timer(this, n));
    const last = this.timers.length; // the bit of the watchdog comes after those of the timers
    const sources = [...this.timers.map((timer, n) => `TG${number}_T${n}_LEVEL`), `TG${number}_WDT_LEVEL`];
    this.flags = new Flags(this, { raw: 'INT_RAW_TIMERS', st: 'INT_ST_TIMERS', ena: 'INT_ENA_TIMERS', clr: 'INT_CLR_TIMERS', source: sources });

    const [isOn, guardsBoot, divider] = ['WDT_EN', 'WDT_FLASHBOOT_MOD_EN', 'WDT_CLK_PRESCALE'].map((field) => this.field(field));
    const fromCrystal = this.has('WDT_USE_XTAL') ? this.field('WDT_USE_XTAL') : { value: 0 };
    const stages = [0, 1, 2, 3].map((n) => ({ hold: this.at(`WDTCONFIG${n + 2}`), action: this.field(`WDT_STG${n}`) }));
    this.dog = new Watchdog(
      cpu,
      () => ({ isOn: isOn.value || (guardsBoot.value && !number), tick: (Math.max(1, divider.value) * 1e9) / (fromCrystal.value ? chip.clocks.xtal : chip.clocks.apb), stages: stages.map(({ hold, action }) => ({ hold: regs[hold], action: action.value })) }),
      (action) => (action === 1 ? this.flags.raise(1 << last) : chip.restart(CAUSES[number][action - 2])),
    );
    const update = this.has('WDT_CONF_UPDATE_EN') ? this.field('WDT_CONF_UPDATE_EN').bits : 0;
    for (let n = 0; n < 6; n++) cpu.hook(this.at(`WDTCONFIG${n}`), { write: (value, i) => ((regs[i] = n ? value : value & ~update), this.dog.arm()) });
    this.on('WDTFEED', { write: () => this.dog.feed() });

    this.measure();
  }

  // Timers and watchdog stand still while the chip sleeps.
  fallAsleep() {
    for (const { alarm } of this.timers) this.cpu.set(alarm, Infinity);
    this.dog.fallAsleep();
  }

  wakeUp(ns) {
    for (const timer of this.timers) {
      timer.since += ns;
      timer.arm();
    }
    this.dog.wakeUp();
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
    const [start, repeats, periods, which, ready, result, late] = ['RTC_CALI_START', 'RTC_CALI_START_CYCLING', 'RTC_CALI_MAX', 'RTC_CALI_CLK_SEL', 'RTC_CALI_RDY', 'RTC_CALI_VALUE', 'RTC_CALI_TIMEOUT'].map((field) => this.field(field));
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
  }

  reset() {
    for (const timer of this.timers) Object.assign(timer, { from: 0, since: this.cpu.now });
    super.reset();
    for (const timer of this.timers) timer.arm();
    this.dog.feed();
  }
}
