/*! rp2350js 52901bd1cb, changed: see rp2350js.build.mjs | MIT | https://github.com/c1570/rp2350js | licence: rp2350js.LICENSE */

// src/gpio-pin.ts
var GPIOPinState = /* @__PURE__ */ ((GPIOPinState2) => {
  GPIOPinState2[GPIOPinState2["Low"] = 0] = "Low";
  GPIOPinState2[GPIOPinState2["High"] = 1] = "High";
  GPIOPinState2[GPIOPinState2["Input"] = 2] = "Input";
  GPIOPinState2[GPIOPinState2["InputPullUp"] = 3] = "InputPullUp";
  GPIOPinState2[GPIOPinState2["InputPullDown"] = 4] = "InputPullDown";
  return GPIOPinState2;
})(GPIOPinState || {});
var FUNCTION_PWM = 4;
var FUNCTION_SIO = 5;
var FUNCTION_PIO0 = 6;
var FUNCTION_PIO1 = 7;
var FUNCTION_PIO2 = 8;
function applyOverride(value, overrideType) {
  switch (overrideType) {
    case 0:
      return value;
    case 1:
      return !value;
    case 2:
      return false;
    case 3:
      return true;
  }
  console.error("applyOverride received invalid override type", overrideType);
  return value;
}
var IRQ_EDGE_HIGH = 1 << 3;
var IRQ_EDGE_LOW = 1 << 2;
var IRQ_LEVEL_HIGH = 1 << 1;
var IRQ_LEVEL_LOW = 1 << 0;
var GPIOPin = class {
  constructor(rpchip, index, name = index.toString()) {
    this.rpchip = rpchip;
    this.index = index;
    this.name = name;
    this.isRp2040 = this.rpchip.identifier == "rp2040";
    this.rawInputValue = false;
    this.lastValue = 2 /* Input */;
    this.ctrl = 31;
    this.padValue = 54;
    this.irqEnableMask = 0;
    this.irqForceMask = 0;
    // An RP2350 input reads low from reset, and the interrupt logic reports it as LEVEL_LOW.
    this.irqStatus = this.isRp2040 ? 0 : IRQ_LEVEL_LOW;
    // RP2350 only: the interrupt enables and forces for core 1 and for dormant wake.
    this.irqEnableMask1 = 0;
    this.irqForceMask1 = 0;
    this.dormantEnableMask = 0;
    this.dormantForceMask = 0;
    this.listeners = [];
  }
  get rawInterrupt() {
    return !!(this.irqStatus & this.irqEnableMask | this.irqForceMask);
  }
  /** RP2350: the interrupt to core 1 (PROC1_INTS is non-zero). */
  get proc1Interrupt() {
    return !!(this.irqStatus & this.irqEnableMask1 | this.irqForceMask1);
  }
  /** RP2350: DORMANT_WAKE_INTS is non-zero. */
  get dormantInterrupt() {
    return !!(this.irqStatus & this.dormantEnableMask | this.dormantForceMask);
  }
  /** The pad input as the chip sees it: low while the pad's input enable is off. */
  get padInput() {
    return this.rawInputValue && this.inputEnable;
  }
  /**
   * RP2350: the signal the interrupt logic samples, which is the pad input after IRQOVER.
   * INOVER does not reach it (measured on an RP2350B).
   */
  get irqSignal() {
    return applyOverride(this.padInput, this.irqOverride);
  }
  get isSlewFast() {
    return !!(this.padValue & 1);
  }
  get schmittEnabled() {
    return !!(this.padValue & 2);
  }
  get pulldownEnabled() {
    return !!(this.padValue & 4);
  }
  get pullupEnabled() {
    return !!(this.padValue & 8);
  }
  get driveStrength() {
    return this.padValue >> 4 & 3;
  }
  get inputEnable() {
    return !!(this.padValue & 64);
  }
  get outputDisable() {
    return !!(this.padValue & 128);
  }
  get functionSelect() {
    return this.ctrl & 31;
  }
  // The RP2350 moved OUTOVER from bits 9:8 to 13:12 and OEOVER from 13:12 to 15:14.
  get outputOverride() {
    return this.ctrl >> (this.isRp2040 ? 8 : 12) & 3;
  }
  get outputEnableOverride() {
    return this.ctrl >> (this.isRp2040 ? 12 : 14) & 3;
  }
  get inputOverride() {
    return this.ctrl >> 16 & 3;
  }
  get irqOverride() {
    return this.ctrl >> 28 & 3;
  }
  get inputValue() {
    return applyOverride(this.rawInputValue && this.inputEnable, this.inputOverride);
  }
  get irqValue() {
    return applyOverride(this.rawInterrupt, this.irqOverride);
  }
  get outputEnable() {
    return applyOverride(this.rpchip.gpioRawOutputEnable(this.index), this.outputEnableOverride);
  }
  get outputValue() {
    return applyOverride(this.rpchip.gpioRawOutputValue(this.index), this.outputOverride);
  }
  /**
   * Returns the STATUS register value for the pin, as outlined in section 2.19.6 of the datasheet
   */
  get status() {
    const irqToProc = this.irqValue ? 1 << 26 : 0;
    const irqFromPad = this.rawInterrupt ? 1 << 24 : 0;
    const inToPeri = this.inputValue ? 1 << 19 : 0;
    const inFromPad = this.rawInputValue ? 1 << 17 : 0;
    const oeToPad = this.outputEnable ? 1 << 13 : 0;
    const oeFromPeri = this.rpchip.gpioRawOutputEnable(this.index) ? 1 << 12 : 0;
    const outToPad = this.outputValue ? 1 << 9 : 0;
    const outFromPeri = this.rpchip.gpioRawOutputValue(this.index) ? 1 << 8 : 0;
    return irqToProc | irqFromPad | inToPeri | inFromPad | oeToPad | oeFromPeri | outToPad | outFromPeri;
  }
  get value() {
    if (this.outputEnable) {
      return this.outputValue ? 1 /* High */ : 0 /* Low */;
    } else {
      if (this.pulldownEnabled) {
        return 4 /* InputPullDown */;
      }
      if (this.pullupEnabled) {
        return 3 /* InputPullUp */;
      }
      return 2 /* Input */;
    }
  }
  setInputValue(value) {
    this.rawInputValue = value;
    if (!this.isRp2040) {
      this.updateIrqSignal();
      this.rpchip.gpioInputValueHasBeenSet(this.index);
      return;
    }
    const prevIrqValue = this.irqValue;
    if (value && this.inputEnable) {
      this.irqStatus |= IRQ_EDGE_HIGH | IRQ_LEVEL_HIGH;
      this.irqStatus &= ~IRQ_LEVEL_LOW;
    } else {
      this.irqStatus |= IRQ_EDGE_LOW | IRQ_LEVEL_LOW;
      this.irqStatus &= ~IRQ_LEVEL_HIGH;
    }
    if (this.irqValue !== prevIrqValue) {
      this.rpchip.updateIOInterrupt();
    }
    this.rpchip.gpioInputValueHasBeenSet(this.index);
  }
  checkForUpdates() {
    const { lastValue, value } = this;
    if (value !== lastValue) {
      this.lastValue = value;
      for (const listener of this.listeners) {
        listener(value, lastValue);
      }
    }
  }
  /**
   * RP2350: latches the level of the interrupt signal and an edge when it changed. An
   * unchanged signal sets no edge.
   */
  updateIrqSignal() {
    const high = this.irqSignal;
    if (high === !!(this.irqStatus & IRQ_LEVEL_HIGH)) {
      return;
    }
    if (high) {
      this.irqStatus = (this.irqStatus | IRQ_EDGE_HIGH | IRQ_LEVEL_HIGH) & ~IRQ_LEVEL_LOW;
    } else {
      this.irqStatus = (this.irqStatus | IRQ_EDGE_LOW | IRQ_LEVEL_LOW) & ~IRQ_LEVEL_HIGH;
    }
    this.rpchip.updateIOInterrupt();
  }
  refreshInput() {
    this.setInputValue(this.rawInputValue);
  }
  updateIRQValue(value) {
    if (value & IRQ_EDGE_LOW && this.irqStatus & IRQ_EDGE_LOW) {
      this.irqStatus &= ~IRQ_EDGE_LOW;
      this.rpchip.updateIOInterrupt();
    }
    if (value & IRQ_EDGE_HIGH && this.irqStatus & IRQ_EDGE_HIGH) {
      this.irqStatus &= ~IRQ_EDGE_HIGH;
      this.rpchip.updateIOInterrupt();
    }
  }
  // Returns nothing: the unsubscribe closure this used to return was unused by every
  // caller, and both it and the nullable slots it needed were untranslatable to C.
  addListener(callback) {
    this.listeners.push(callback);
  }
  transferState(s) {
    this.rawInputValue = s.bool(this.rawInputValue);
    this.lastValue = s.i32(this.lastValue);
    this.ctrl = s.i32(this.ctrl);
    this.padValue = s.i32(this.padValue);
    this.irqEnableMask = s.i32(this.irqEnableMask);
    this.irqForceMask = s.i32(this.irqForceMask);
    this.irqStatus = s.i32(this.irqStatus);
    this.irqEnableMask1 = s.i32(this.irqEnableMask1);
    this.irqForceMask1 = s.i32(this.irqForceMask1);
    this.dormantEnableMask = s.i32(this.dormantEnableMask);
    this.dormantForceMask = s.i32(this.dormantForceMask);
  }
};

// src/clock/simulation-clock.ts
var ALARM_REGISTRY_CAPACITY = 256;
var ClockAlarm = class {
  constructor(clock, callback) {
    this.clock = clock;
    this.callback = callback;
    this.next = null;
    this.nanos = 0;
    this.scheduled = false;
    // Index in SimulationClock.alarms, by which a save state refers to the alarm.
    // -1 for an unregistered alarm: one the host created after the chip sealed the clock.
    this.id = -1;
  }
  schedule(deltaNanos) {
    if (this.scheduled) {
      this.cancel();
    }
    this.clock.linkAlarm(deltaNanos, this);
  }
  cancel() {
    this.clock.unlinkAlarm(this);
    this.scheduled = false;
  }
};
var SimulationClock = class {
  constructor(frequency = 125e6) {
    this.frequency = frequency;
    this.nextAlarm = null;
    // Float64 (not `number`): a nanosecond counter as plain `number` compiles to C
    // `int32_t`, overflowing after ~2.15s of simulated uptime. Float64 emits
    // `double`, matching JS's actual runtime type exactly (no truncation).
    this.nanosCounter = 0;
    // The chip's own alarms, in creation order, up to seal(). Each gets a stable index a
    // save state can refer to; the creation order depends only on the chip's construction,
    // so identically-built chips assign the same indices.
    this.alarms = new Array(ALARM_REGISTRY_CAPACITY);
    this.alarmCount = 0;
    this.sealed = false;
  }
  get nanos() {
    return this.nanosCounter;
  }
  getNanos() {
    return this.nanosCounter;
  }
  get micros() {
    return this.nanos / 1e3;
  }
  // Called by the chip constructor once its peripherals exist. Alarms created later
  // belong to host code: they are not registered, so any number of short-lived host
  // timers neither grows the registry nor the save state. A pending one is cancelled,
  // not restored, by unserialize().
  seal() {
    this.sealed = true;
  }
  createAlarm(callback) {
    const alarm = new ClockAlarm(this, callback);
    if (this.sealed) {
      return alarm;
    }
    if (this.alarmCount >= ALARM_REGISTRY_CAPACITY) {
      throw new Error(`SimulationClock: more than ${ALARM_REGISTRY_CAPACITY} alarms`);
    }
    alarm.id = this.alarmCount;
    this.alarms[this.alarmCount] = alarm;
    this.alarmCount++;
    return alarm;
  }
  transferState(s) {
    if (s.serializing) {
      if (s.measuring) {
        s.skip(4 + 4 * this.alarmCount);
        return;
      }
      s.f64(this.nanosCounter);
      s.u32(this.alarmCount);
      let queueLength2 = 0;
      let queued2 = this.nextAlarm;
      while (queued2) {
        if (queued2.id >= 0) {
          queueLength2++;
        }
        queued2 = queued2.next;
      }
      s.u32(queueLength2);
      for (let i = 0; i < this.alarmCount; i++) {
        const alarm = this.alarms[i];
        s.f64(alarm.nanos);
        s.u32(alarm.scheduled ? 1 : 0);
      }
      queued2 = this.nextAlarm;
      while (queued2) {
        if (queued2.id >= 0) {
          s.u32(queued2.id);
        }
        queued2 = queued2.next;
      }
      return;
    }
    const nanos = s.f64(0);
    const alarmCount = s.u32(0);
    const queueLength = s.u32(0);
    if (alarmCount > this.alarmCount || queueLength > alarmCount) {
      s.ok = false;
      return;
    }
    let queued = this.nextAlarm;
    while (queued) {
      const next = queued.next;
      queued.next = null;
      queued.scheduled = false;
      queued = next;
    }
    this.nextAlarm = null;
    this.nanosCounter = nanos;
    for (let i = 0; i < this.alarmCount; i++) {
      this.alarms[i].next = null;
      this.alarms[i].scheduled = false;
    }
    for (let i = 0; i < alarmCount; i++) {
      const alarm = this.alarms[i];
      alarm.nanos = s.f64(0);
      alarm.scheduled = s.u32(0) !== 0;
    }
    let tail = null;
    for (let i = 0; i < queueLength; i++) {
      const id = s.u32(0);
      if (id >= alarmCount) {
        s.ok = false;
        return;
      }
      const alarm = this.alarms[id];
      if (alarm.next || alarm === tail) {
        s.ok = false;
        return;
      }
      if (tail) {
        tail.next = alarm;
      } else {
        this.nextAlarm = alarm;
      }
      tail = alarm;
    }
  }
  linkAlarm(nanos, alarm) {
    alarm.nanos = this.nanos + nanos;
    let alarmListItem = this.nextAlarm;
    let lastItem = null;
    while (alarmListItem && alarmListItem.nanos < alarm.nanos) {
      lastItem = alarmListItem;
      alarmListItem = alarmListItem.next;
    }
    if (lastItem) {
      lastItem.next = alarm;
      alarm.next = alarmListItem;
    } else {
      this.nextAlarm = alarm;
      alarm.next = alarmListItem;
    }
    alarm.scheduled = true;
    return alarm;
  }
  unlinkAlarm(alarm) {
    let alarmListItem = this.nextAlarm;
    if (!alarmListItem) {
      return false;
    }
    let lastItem = null;
    while (alarmListItem) {
      if (alarmListItem === alarm) {
        if (lastItem) {
          lastItem.next = alarmListItem.next;
        } else {
          this.nextAlarm = alarmListItem.next;
        }
        return true;
      }
      lastItem = alarmListItem;
      alarmListItem = alarmListItem.next;
    }
    return false;
  }
  tick(deltaNanos) {
    const targetNanos = this.nanosCounter + deltaNanos;
    let alarm = this.nextAlarm;
    while (alarm && alarm.nanos <= targetNanos) {
      this.nextAlarm = alarm.next;
      this.nanosCounter = alarm.nanos;
      alarm.callback.fire();
      alarm = this.nextAlarm;
    }
    this.nanosCounter = targetNanos;
  }
  get nanosToNextAlarm() {
    if (this.nextAlarm) {
      return this.nextAlarm.nanos - this.nanos;
    }
    return 0;
  }
};

// instead:0
var CortexM0Core = class {
  cycles = 0;
  waiting = false;
  interruptNMIMask = 0;
  pendingFault = -1;
  secure = true;
  mul64Scratch = { hi: 0, lo: 0 };
  constructor(chip, label, index) {
    Object.assign(this, { chip, label, coreIndex: index });
  }
  ppb() {
    return this.chip.ppb.coreState[this.coreIndex];
  }
  getCycles() {
    return this.cycles;
  }
  addCycles() {
  }
  setInterrupt() {
  }
  setTimerInterrupt() {
  }
  setSoftwareInterrupt() {
  }
  setOtherCore() {
  }
  reset() {
  }
};

// src/irq.ts
var MAX_HARDWARE_IRQ = 25 /* RTC */;

// src/utils/fifo.ts
var FIFO = class {
  constructor(size) {
    this.start = 0;
    this.used = 0;
    this.buffer = new Uint32Array(size);
    this.capacity = size;
  }
  get size() {
    return this.capacity;
  }
  get itemCount() {
    return this.used;
  }
  push(value) {
    const { capacity } = this;
    const { start, used } = this;
    if (this.used < capacity) {
      this.buffer[(start + used) % capacity] = value;
      this.used++;
    }
  }
  pull() {
    const { start, used, capacity } = this;
    if (used) {
      this.start = (start + 1) % capacity;
      this.used--;
      return this.buffer[start];
    }
    return 0;
  }
  peek() {
    return this.used ? this.buffer[this.start] : 0;
  }
  reset() {
    this.used = 0;
  }
  transferState(s) {
    this.start = s.i32(this.start);
    this.used = s.i32(this.used);
    s.u32array(this.buffer, this.capacity);
    if (this.used > this.capacity || this.capacity > 0 && this.start >= this.capacity) {
      s.ok = false;
    }
  }
  get empty() {
    return this.used == 0;
  }
  get full() {
    return this.used === this.capacity;
  }
  get items() {
    const { start, used, buffer, capacity } = this;
    const result = [];
    for (let i = 0; i < used; i++) {
      result[i] = buffer[(start + i) % capacity];
    }
    return result;
  }
};

// src/peripherals/dma_handshake.ts
var DMAHandshake = class {
  constructor(rpchip, dreq) {
    this.rpchip = rpchip;
    this.dreq = dreq;
    /** FIFO accesses still to come for the open request. */
    this.open = 0;
  }
  /** Requests `count` accesses, unless a request is open. */
  offer(count) {
    if (this.open === 0 && count > 0) {
      this.open = count;
      this.rpchip.dma_requestDREQ(this.dreq, count);
    }
  }
  /** Has to be called for each access to the FIFO, before the next offer. */
  access() {
    if (this.open > 0) this.open--;
  }
  /** A channel was triggered: opens a new request for `count` accesses and returns `count`. */
  restart(count) {
    this.open = count;
    return count;
  }
  reset() {
    this.open = 0;
  }
  transferState(s) {
    this.open = s.i32(this.open);
  }
};

// src/peripherals/peripheral.ts
var ATOMIC_NORMAL = 0;
var ATOMIC_XOR = 1;
var ATOMIC_SET = 2;
var ATOMIC_CLEAR = 3;
function atomicUpdate(currentValue, atomicType, newValue) {
  switch (atomicType) {
    case ATOMIC_XOR:
      return currentValue ^ newValue;
    case ATOMIC_SET:
      return currentValue | newValue;
    case ATOMIC_CLEAR:
      return currentValue & ~newValue;
    default:
      console.warn("Atomic update called with invalid writeType", atomicType);
      return newValue;
  }
}
var BasePeripheral = class {
  constructor(rpchip, name) {
    this.rpchip = rpchip;
    this.name = name;
    this.rawWriteValue = 0;
  }
  byteAddressable() {
    return false;
  }
  readUint32(offset) {
    this.warn(`Unimplemented peripheral read from ${offset.toString(16)}`);
    if (offset > 4096) {
      this.warn("Unimplemented read from peripheral in the atomic operation region");
    }
    return 4294967295;
  }
  readUint32ViaCore(offset, core) {
    this.warn(`Unimplemented peripheral readvia ${core} from 0x${offset.toString(16)}`);
    return 4294967295;
  }
  writeUint32(offset, value) {
    this.warn(`Unimplemented peripheral write to 0x${offset.toString(16)}: ${value}`);
  }
  writeUint32ViaCore(offset, value, core) {
    this.warn(`Unimplemented peripheral write via ${core} to 0x${offset.toString(16)}: ${value}`);
  }
  writeUint32Atomic(offset, value, atomicType) {
    this.rawWriteValue = value;
    const newValue = atomicType != ATOMIC_NORMAL ? atomicUpdate(this.readUint32(offset), atomicType, value) : value;
    this.writeUint32(offset, newValue);
  }
  /** The bus repeats narrow data over the whole word, and registers take all of it. */
  writeNarrow(offset, value, size, atomicType) {
    const half = size === 1 ? value | value << 8 : value;
    this.writeUint32Atomic(offset, half | half << 16, atomicType);
  }
  debug(msg) {
    this.rpchip.logger.debug(this.name, msg);
  }
  info(msg) {
    this.rpchip.logger.info(this.name, msg);
  }
  warn(msg) {
    this.rpchip.logger.warn(this.name, msg);
  }
  error(msg) {
    this.rpchip.logger.error(this.name, msg);
  }
};
var UnimplementedPeripheral = class extends BasePeripheral {
};

// src/peripherals/adc.ts
var CS = 0;
var RESULT = 4;
var FCS = 8;
var FIFO_REG = 12;
var DIV = 16;
var INTR = 20;
var INTE = 24;
var INTF = 28;
var INTS = 32;
var CS_RROBIN_MASK = 31;
var CS_RROBIN_SHIFT = 16;
var CS_AINSEL_MASK = 7;
var CS_AINSEL_SHIFT = 12;
var CS_ERR_STICKY = 1 << 10;
var CS_ERR = 1 << 9;
var CS_READY = 1 << 8;
var CS_START_MANY = 1 << 3;
var CS_START_ONE = 1 << 2;
var CS_TS_EN = 1 << 1;
var CS_EN = 1 << 0;
var CS_WRITE_MASK = CS_RROBIN_MASK << CS_RROBIN_SHIFT | CS_AINSEL_MASK << CS_AINSEL_SHIFT | CS_START_MANY | CS_TS_EN | CS_EN;
var FCS_THRES_MASK = 15;
var FCS_THRESH_SHIFT = 24;
var FCS_LEVEL_MASK = 15;
var FCS_LEVEL_SHIFT = 16;
var FCS_OVER = 1 << 11;
var FCS_UNDER = 1 << 10;
var FCS_FULL = 1 << 9;
var FCS_EMPTY = 1 << 8;
var FCS_DREQ_EN = 1 << 3;
var FCS_ERR = 1 << 2;
var FCS_SHIFT = 1 << 1;
var FCS_EN = 1 << 0;
var FCS_WRITE_MASK = FCS_THRES_MASK << FCS_THRESH_SHIFT | FCS_DREQ_EN | FCS_ERR | FCS_SHIFT | FCS_EN;
var FIFO_ERR = 1 << 15;
var DIV_INT_MASK = 65535;
var DIV_INT_SHIFT = 8;
var DIV_FRAC_MASK = 255;
var DIV_FRAC_SHIFT = 0;
var FIFO_INT = 1 << 0;
var ADCSampleAlarm = class {
  constructor(adc) {
    this.adc = adc;
  }
  fire() {
    this.adc.completeADCRead(this.adc.channelValues[this.adc.currentChannel], false);
  }
};
var ADCMultiShotAlarm = class {
  constructor(adc) {
    this.adc = adc;
  }
  fire() {
    if (this.adc.cs & CS_START_MANY) {
      this.adc.startADCRead();
    }
  }
};
var RPADC = class extends BasePeripheral {
  constructor(rpchip, name, adc_interrupt, adc_dreq, fifoSize) {
    super(rpchip, name);
    this.adc_interrupt = adc_interrupt;
    this.adc_dreq = adc_dreq;
    /* Number of ADC channels */
    this.numChannels = 5;
    /** ADC resolution (in bits) */
    this.resolution = 12;
    /** Time to read a single sample, in microseconds */
    this.sampleTime = 2;
    /**
     * ADC Channel values. Channels 0...3 are connected to GPIO 26...29, and channel 4 is connected to the built-in
     * temperature sensor: T=27-(ADC_voltage-0.706)/0.001721.
     *
     * Changing the values will change the ADC reading, unless you override onADCRead() with a custom implementation.
     */
    this.channelValues = [0, 0, 0, 0, 0];
    /**
     * Invoked whenever the emulated code performs an ADC read.
     *
     * The default implementation reads the result from the `channelValues` array, and then calls
     * completeADCRead() after `sampleTime` microseconds.
     *
     * If you override the default implementation, make sure to call `completeADCRead()` after
     * `sampleTime` microseconds (or else the ADC read will never complete).
     */
    this.onADCRead = (channel) => {
      this.currentChannel = channel;
      this.sampleAlarm.schedule(this.sampleTime * 1e3);
    };
    // Registers
    this.cs = 0;
    this.fcs = 0;
    this.clockDiv = 0;
    this.intEnable = 0;
    this.intForce = 0;
    this.result = 0;
    // Status
    this.busy = false;
    this.err = false;
    this.currentChannel = 0;
    this.fifo = new FIFO(fifoSize);
    this.dma = new DMAHandshake(rpchip, adc_dreq);
    this.sampleAlarm = this.rpchip.clock.createAlarm(new ADCSampleAlarm(this));
    this.multiShotAlarm = this.rpchip.clock.createAlarm(new ADCMultiShotAlarm(this));
  }
  get temperatueEnable() {
    return this.cs & CS_TS_EN;
  }
  get enabled() {
    return this.cs & CS_EN;
  }
  get divider() {
    return 1 + (this.clockDiv >> DIV_INT_SHIFT & DIV_INT_MASK) + (this.clockDiv >> DIV_FRAC_SHIFT & DIV_FRAC_MASK) / 256;
  }
  get intRaw() {
    const thres = this.fcs >> FCS_THRESH_SHIFT & FCS_THRES_MASK;
    return this.fifo.itemCount >= thres ? FIFO_INT : 0;
  }
  get intStatus() {
    return this.intRaw & this.intEnable | this.intForce;
  }
  get activeChannel() {
    return this.cs >> CS_AINSEL_SHIFT & CS_AINSEL_MASK;
  }
  set activeChannel(channel) {
    this.cs &= ~(CS_AINSEL_MASK << CS_AINSEL_SHIFT);
    this.cs |= (channel & CS_AINSEL_MASK) << CS_AINSEL_SHIFT;
  }
  /** Resets the block. The channel values stay: they belong to the outside world. */
  reset() {
    this.sampleAlarm.cancel();
    this.multiShotAlarm.cancel();
    this.fifo.reset();
    this.dma.reset();
    this.cs = 0;
    this.fcs = 0;
    this.clockDiv = 0;
    this.intEnable = 0;
    this.intForce = 0;
    this.result = 0;
    this.busy = false;
    this.err = false;
    this.currentChannel = 0;
    this.checkInterrupts();
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.adc_interrupt, !!this.intStatus);
  }
  startADCRead() {
    this.busy = true;
    this.onADCRead(this.activeChannel);
  }
  /** Samples to request from the DMA: any sample counts, and with THRESH = 0 also none. */
  get dmaRequest() {
    if (!(this.fcs & FCS_DREQ_EN)) return 0;
    const thres = this.fcs >> FCS_THRESH_SHIFT & FCS_THRES_MASK;
    return !this.fifo.empty || thres === 0 ? 1 : 0;
  }
  /** A DMA channel that uses the ADC was triggered; returns the samples to transfer. */
  restartRequests() {
    return this.dma.restart(this.dmaRequest);
  }
  completeADCRead(value, error) {
    this.busy = false;
    this.result = value;
    if (error) {
      this.cs |= CS_ERR_STICKY | CS_ERR;
    } else {
      this.cs &= ~CS_ERR;
    }
    if (this.fcs & FCS_EN) {
      if (this.fifo.full) {
        this.fcs |= FCS_OVER;
      } else {
        value &= 4095;
        if (this.fcs & FCS_SHIFT) {
          value >>= 4;
        }
        if (error && this.fcs & FCS_ERR) {
          value |= FIFO_ERR;
        }
        this.fifo.push(value);
        this.dma.offer(this.dmaRequest);
        this.checkInterrupts();
      }
    }
    const round = this.cs >> CS_RROBIN_SHIFT & CS_RROBIN_MASK;
    if (round) {
      let channel = this.activeChannel;
      do {
        channel = (channel + 1) % this.numChannels;
      } while (!(round & 1 << channel));
      this.activeChannel = channel;
    }
    if (this.cs & CS_START_MANY) {
      const clockMHZ = 48;
      const sampleTicks = clockMHZ * this.sampleTime;
      if (this.divider > sampleTicks) {
        const micros = (this.divider - sampleTicks) / clockMHZ;
        this.multiShotAlarm.schedule(micros * 1e3);
      } else {
        this.startADCRead();
      }
    }
  }
  readUint32(offset) {
    switch (offset) {
      case CS:
        return this.cs | (this.err ? CS_ERR : 0) | (this.busy ? 0 : CS_READY);
      case RESULT:
        return this.result;
      case FCS:
        return this.fcs | (this.fifo.itemCount & FCS_LEVEL_MASK) << FCS_LEVEL_SHIFT | (this.fifo.full ? FCS_FULL : 0) | (this.fifo.empty ? FCS_EMPTY : 0);
      case FIFO_REG:
        this.dma.access();
        if (this.fifo.empty) {
          this.fcs |= FCS_UNDER;
          this.dma.offer(this.dmaRequest);
          return 0;
        } else {
          const value = this.fifo.pull();
          this.dma.offer(this.dmaRequest);
          this.checkInterrupts();
          return value;
        }
      case DIV:
        return this.clockDiv;
      case INTR:
        return this.intRaw;
      case INTE:
        return this.intEnable;
      case INTF:
        return this.intForce;
      case INTS:
        return this.intStatus;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case CS:
        this.cs &= ~(this.rawWriteValue & CS_ERR_STICKY);
        this.cs = this.cs & ~CS_WRITE_MASK | value & CS_WRITE_MASK;
        if (value & CS_EN && !this.busy && (value & CS_START_ONE || value & CS_START_MANY)) {
          this.startADCRead();
        }
        break;
      case FCS:
        this.fcs &= ~(this.rawWriteValue & (FCS_OVER | FCS_UNDER));
        this.fcs = this.fcs & ~FCS_WRITE_MASK | value & FCS_WRITE_MASK;
        this.dma.offer(this.dmaRequest);
        this.checkInterrupts();
        break;
      case DIV:
        this.clockDiv = value;
        break;
      case INTE:
        this.intEnable = value & FIFO_INT;
        this.checkInterrupts();
        break;
      case INTF:
        this.intForce = value & FIFO_INT;
        this.checkInterrupts();
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    s.i32array(this.channelValues, this.numChannels);
    this.cs = s.i32(this.cs);
    this.fcs = s.i32(this.fcs);
    this.clockDiv = s.i32(this.clockDiv);
    this.intEnable = s.i32(this.intEnable);
    this.intForce = s.i32(this.intForce);
    this.result = s.i32(this.result);
    this.busy = s.bool(this.busy);
    this.err = s.bool(this.err);
    this.currentChannel = s.i32(this.currentChannel);
    this.fifo.transferState(s);
    this.dma.transferState(s);
  }
};

// src/peripherals/busctrl.ts
var BUS_PRIORITY_ACK = 4;
var PERFCTR0 = 8;
var PERFSEL0 = 12;
var PERFCTR1 = 16;
var PERFSEL1 = 20;
var PERFCTR2 = 24;
var PERFSEL2 = 28;
var PERFCTR3 = 32;
var PERFSEL3 = 36;
var RPBUSCTRL = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.voltageSelect = 0;
    this.perfCtr = [0, 0, 0, 0];
    this.perfSel = [31, 31, 31, 31];
  }
  readUint32(offset) {
    switch (offset) {
      case BUS_PRIORITY_ACK:
        return 1;
      case PERFCTR0:
        return this.perfCtr[0];
      case PERFSEL0:
        return this.perfSel[0];
      case PERFCTR1:
        return this.perfCtr[1];
      case PERFSEL1:
        return this.perfSel[1];
      case PERFCTR2:
        return this.perfCtr[2];
      case PERFSEL2:
        return this.perfSel[2];
      case PERFCTR3:
        return this.perfCtr[3];
      case PERFSEL3:
        return this.perfSel[3];
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case PERFCTR0:
        this.perfCtr[0] = 0;
        break;
      case PERFSEL0:
        this.perfSel[0] = value & 31;
        break;
      case PERFCTR1:
        this.perfCtr[1] = 0;
        break;
      case PERFSEL1:
        this.perfSel[1] = value & 31;
        break;
      case PERFCTR2:
        this.perfCtr[2] = 0;
        break;
      case PERFSEL2:
        this.perfSel[2] = value & 31;
        break;
      case PERFCTR3:
        this.perfCtr[3] = 0;
        break;
      case PERFSEL3:
        this.perfSel[3] = value & 31;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.voltageSelect = s.i32(this.voltageSelect);
    s.i32array(this.perfCtr, 4);
    s.i32array(this.perfSel, 4);
  }
};

// src/peripherals/clocks.ts
var CLK_GPOUT0_CTRL = 0;
var CLK_GPOUT0_DIV = 4;
var CLK_GPOUT0_SELECTED = 8;
var CLK_GPOUT1_CTRL = 12;
var CLK_GPOUT1_DIV = 16;
var CLK_GPOUT1_SELECTED = 20;
var CLK_GPOUT2_CTRL = 24;
var CLK_GPOUT2_DIV = 28;
var CLK_GPOUT2_SELECTED = 32;
var CLK_GPOUT3_CTRL = 36;
var CLK_GPOUT3_DIV = 40;
var CLK_GPOUT3_SELECTED = 44;
var CLK_REF_CTRL = 48;
var CLK_REF_DIV = 52;
var CLK_REF_SELECTED = 56;
var CLK_SYS_CTRL = 60;
var CLK_SYS_DIV = 64;
var CLK_SYS_SELECTED = 68;
var CLK_PERI_CTRL = 72;
var CLK_PERI_DIV = 76;
var CLK_PERI_SELECTED = 80;
var CLK_REF_CTRL_SRC_MASK = 3;
var CLK_REF_CTRL_SRC_ROSC = 0;
var CLK_REF_CTRL_SRC_AUX = 1;
var CLK_REF_CTRL_SRC_XOSC = 2;
var CLK_REF_CTRL_AUXSRC_SHIFT = 5;
var CLK_REF_CTRL_AUXSRC_MASK = 3;
var CLK_REF_CTRL_AUXSRC_PLL_USB = 0;
var CLK_SYS_CTRL_SRC_MASK = 1;
var CLK_SYS_CTRL_SRC_REF = 0;
var CLK_SYS_CTRL_AUXSRC_SHIFT = 5;
var CLK_SYS_CTRL_AUXSRC_MASK = 7;
var CLK_SYS_CTRL_AUXSRC_PLL_SYS = 0;
var CLK_SYS_CTRL_AUXSRC_PLL_USB = 1;
var CLK_SYS_CTRL_AUXSRC_ROSC = 2;
var CLK_SYS_CTRL_AUXSRC_XOSC = 3;
var CLK_PERI_CTRL_ENABLE = 1 << 11;
var CLK_PERI_CTRL_KILL = 1 << 10;
var CLK_PERI_CTRL_AUXSRC_SHIFT = 5;
var CLK_PERI_CTRL_AUXSRC_MASK = 7;
var CLK_PERI_CTRL_AUXSRC_CLK_SYS = 0;
var CLK_PERI_CTRL_AUXSRC_PLL_SYS = 1;
var CLK_PERI_CTRL_AUXSRC_PLL_USB = 2;
var CLK_PERI_CTRL_AUXSRC_ROSC = 3;
var CLK_PERI_CTRL_AUXSRC_XOSC = 4;
var RPClocks = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.gpout0Ctrl = 0;
    this.gpout0Div = 0;
    this.gpout1Ctrl = 0;
    this.gpout1Div = 0;
    this.gpout2Ctrl = 0;
    this.gpout2Div = 0;
    this.gpout3Ctrl = 0;
    this.gpout3Div = 0;
    this.refCtrl = 0;
    this.refDiv = 0;
    this.sysCtrl = 0;
    this.sysDiv = 0;
    this.periCtrl = 0;
    this.periDiv = 0;
    this.usbCtrl = 0;
    this.usbDiv = 0;
    this.adcCtrl = 0;
    this.adcDiv = 0;
    // Fourth general-purpose clock group: RTC on the RP2040, HSTX on the RP2350.
    this.rtcCtrl = 0;
    this.rtcDiv = 0;
    // Fixed by the chip type; readonly so the save-state coverage test can tell.
    this.clkFc0StatusOffset = 0;
    /** Offset of CLK_USB_CTRL (USB clock group: ctrl/div/selected at +0/+4/+8). */
    this.clkUsbCtrlOffset = 0;
    /** Offset of CLK_ADC_CTRL (ADC clock group: ctrl/div/selected at +0/+4/+8). */
    this.clkAdcCtrlOffset = 0;
    /** Offset of CLK_RTC_CTRL (RP2040) / CLK_HSTX_CTRL (RP2350), ctrl/div/selected. */
    this.clkRtcCtrlOffset = 0;
    /** Offset of CLK_SYS_RESUS_CTRL; status follows at +4. */
    this.clkResusCtrlOffset = 0;
    /** CLK_REF_DIV.INT shift: bits 9:8 on the RP2040, bits 23:16 on the RP2350. */
    this.refDivIntShift = 0;
    /** CLK_REF_DIV.INT field mask. */
    this.refDivIntMask = 0;
    /** CLK_x_DIV fixed-point split: INT is bits 31:8 on the RP2040, bits 31:16 on the RP2350. */
    this.clkDivIntShift = 0;
    /** CLK_x_DIV fractional field mask: 0xff (24.8) on the RP2040, 0xffff (16.16) on the RP2350. */
    this.clkDivFracMask = 0;
    /** Whether clk_peri has a divider (CLK_PERI_DIV): RP2350 yes, RP2040 no. */
    this.clkPeriHasDiv = false;
    if (rpchip.identifier === "rp2350") {
      this.clkFc0StatusOffset = 164;
      this.clkUsbCtrlOffset = 96;
      this.clkAdcCtrlOffset = 108;
      this.clkRtcCtrlOffset = 84;
      this.clkResusCtrlOffset = 132;
      this.refDivIntShift = 16;
      this.refDivIntMask = 16711680;
      this.clkDivIntShift = 16;
      this.clkDivFracMask = 65535;
      this.clkPeriHasDiv = true;
    } else {
      this.clkFc0StatusOffset = 152;
      this.clkUsbCtrlOffset = 84;
      this.clkAdcCtrlOffset = 96;
      this.clkRtcCtrlOffset = 108;
      this.clkResusCtrlOffset = 120;
      this.refDivIntShift = 8;
      this.refDivIntMask = 768;
      this.clkDivIntShift = 8;
      this.clkDivFracMask = 255;
      this.clkPeriHasDiv = false;
    }
    const divReset = 1 << this.clkDivIntShift;
    this.gpout0Div = divReset;
    this.gpout1Div = divReset;
    this.gpout2Div = divReset;
    this.gpout3Div = divReset;
    this.refDiv = 1 << this.refDivIntShift;
    this.sysDiv = divReset;
    this.periDiv = divReset;
    this.usbDiv = divReset;
    this.adcDiv = divReset;
    this.rtcDiv = divReset;
  }
  /** clk_ref frequency, in Hz. GPIN0/GPIN1 and (RP2350) LPOSC are not modelled and yield 0. */
  get refFreq() {
    return this.refSourceFreq / this.refDivisor();
  }
  /** clk_sys frequency, in Hz. GPIN0/GPIN1 are not modelled and yield 0. */
  get sysFreq() {
    return this.sysSourceFreq / this.clockDivisor(this.sysDiv);
  }
  /**
   * clk_peri frequency, in Hz. Feeds the UART and SPI baud rate generators. Returns 0
   * while the clock generator is stopped, and for the GPIN0/GPIN1 sources we do not
   * model. The RP2350's CLK_PERI_DIV applies on top of the source; the RP2040 has no
   * clk_peri divider.
   */
  get periFreq() {
    if (!(this.periCtrl & CLK_PERI_CTRL_ENABLE) || this.periCtrl & CLK_PERI_CTRL_KILL) {
      return 0;
    }
    let freq;
    switch (this.periCtrl >>> CLK_PERI_CTRL_AUXSRC_SHIFT & CLK_PERI_CTRL_AUXSRC_MASK) {
      case CLK_PERI_CTRL_AUXSRC_CLK_SYS:
        freq = this.sysFreq;
        break;
      case CLK_PERI_CTRL_AUXSRC_PLL_SYS:
        freq = this.rpchip.getPllSysFrequency();
        break;
      case CLK_PERI_CTRL_AUXSRC_PLL_USB:
        freq = this.rpchip.getPllUsbFrequency();
        break;
      case CLK_PERI_CTRL_AUXSRC_ROSC:
        freq = this.rpchip.roscFreq;
        break;
      case CLK_PERI_CTRL_AUXSRC_XOSC:
        freq = this.rpchip.xoscFreq;
        break;
      default:
        return 0;
    }
    return freq / this.periDivisor();
  }
  /** Decodes CLK_PERI_DIV: a no-op on the RP2040, an INT divisor on the RP2350. */
  periDivisor() {
    if (!this.clkPeriHasDiv) {
      return 1;
    }
    const int = this.periDiv >>> 16 & 3;
    return int ? int : 65536;
  }
  get refSourceFreq() {
    switch (this.refCtrl & CLK_REF_CTRL_SRC_MASK) {
      case CLK_REF_CTRL_SRC_ROSC:
        return this.rpchip.roscFreq;
      case CLK_REF_CTRL_SRC_XOSC:
        return this.rpchip.xoscFreq;
      case CLK_REF_CTRL_SRC_AUX: {
        const auxsrc = this.refCtrl >>> CLK_REF_CTRL_AUXSRC_SHIFT & CLK_REF_CTRL_AUXSRC_MASK;
        return auxsrc === CLK_REF_CTRL_AUXSRC_PLL_USB ? this.rpchip.getPllUsbFrequency() : 0;
      }
      default:
        return 0;
    }
  }
  get sysSourceFreq() {
    if ((this.sysCtrl & CLK_SYS_CTRL_SRC_MASK) === CLK_SYS_CTRL_SRC_REF) {
      return this.refFreq;
    }
    switch (this.sysCtrl >>> CLK_SYS_CTRL_AUXSRC_SHIFT & CLK_SYS_CTRL_AUXSRC_MASK) {
      case CLK_SYS_CTRL_AUXSRC_PLL_SYS:
        return this.rpchip.getPllSysFrequency();
      case CLK_SYS_CTRL_AUXSRC_PLL_USB:
        return this.rpchip.getPllUsbFrequency();
      case CLK_SYS_CTRL_AUXSRC_ROSC:
        return this.rpchip.roscFreq;
      case CLK_SYS_CTRL_AUXSRC_XOSC:
        return this.rpchip.xoscFreq;
      default:
        return 0;
    }
  }
  /**
   * Decodes a CLK_SYS_DIV/CLK_GPOUTx_DIV value: 24.8 fixed point on the RP2040, 16.16 on
   * the RP2350. INT = 0 means divide by 2^16.
   */
  clockDivisor(div) {
    const int = div >>> this.clkDivIntShift;
    return int ? int + (div & this.clkDivFracMask) / (this.clkDivFracMask + 1) : 65536;
  }
  /** Decodes CLK_REF_DIV, which has no fractional part on either chip. */
  refDivisor() {
    const int = this.refDiv >>> this.refDivIntShift & this.refDivIntMask >>> this.refDivIntShift;
    return int ? int : 65536;
  }
  readUint32(offset) {
    if (offset === this.clkFc0StatusOffset) {
      return 17;
    }
    if (offset === this.clkUsbCtrlOffset) {
      return this.usbCtrl & 1248480;
    }
    if (offset === this.clkUsbCtrlOffset + 4) {
      return this.usbDiv;
    }
    if (offset === this.clkUsbCtrlOffset + 8) {
      return 1;
    }
    if (offset === this.clkAdcCtrlOffset) {
      return this.adcCtrl & 1248480;
    }
    if (offset === this.clkAdcCtrlOffset + 4) {
      return this.adcDiv & 3 << this.clkDivIntShift;
    }
    if (offset === this.clkAdcCtrlOffset + 8) {
      return 1;
    }
    if (offset === this.clkRtcCtrlOffset) {
      return this.rtcCtrl & 1248480;
    }
    if (offset === this.clkRtcCtrlOffset + 4) {
      return this.rtcDiv & 3 << this.clkDivIntShift;
    }
    if (offset === this.clkRtcCtrlOffset + 8) {
      return 1;
    }
    if (offset === this.clkResusCtrlOffset) {
      return 255;
    }
    if (offset === this.clkResusCtrlOffset + 4) {
      return 0;
    }
    switch (offset) {
      case CLK_GPOUT0_CTRL:
        return this.gpout0Ctrl & 1252832;
      case CLK_GPOUT0_DIV:
        return this.gpout0Div;
      case CLK_GPOUT0_SELECTED:
        return 1;
      case CLK_GPOUT1_CTRL:
        return this.gpout1Ctrl & 1252832;
      case CLK_GPOUT1_DIV:
        return this.gpout1Div;
      case CLK_GPOUT1_SELECTED:
        return 1;
      case CLK_GPOUT2_CTRL:
        return this.gpout2Ctrl & 1252832;
      case CLK_GPOUT2_DIV:
        return this.gpout2Div;
      case CLK_GPOUT2_SELECTED:
        return 1;
      case CLK_GPOUT3_CTRL:
        return this.gpout3Ctrl & 1252832;
      case CLK_GPOUT3_DIV:
        return this.gpout3Div;
      case CLK_GPOUT3_SELECTED:
        return 1;
      case CLK_REF_CTRL:
        return this.refCtrl & 99;
      case CLK_REF_DIV:
        return this.refDiv & this.refDivIntMask;
      // INT divisor only: no frac on either chip
      case CLK_REF_SELECTED:
        return 1 << (this.refCtrl & 3);
      case CLK_SYS_CTRL:
        return this.sysCtrl & 225;
      case CLK_SYS_DIV:
        return this.sysDiv;
      case CLK_SYS_SELECTED:
        return 1 << (this.sysCtrl & 1);
      case CLK_PERI_CTRL:
        return this.periCtrl & 3296;
      case CLK_PERI_DIV:
        return this.periDiv;
      case CLK_PERI_SELECTED:
        return 1;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset === this.clkUsbCtrlOffset) {
      this.usbCtrl = value;
      return;
    }
    if (offset === this.clkUsbCtrlOffset + 4) {
      this.usbDiv = value;
      return;
    }
    if (offset === this.clkAdcCtrlOffset) {
      this.adcCtrl = value;
      return;
    }
    if (offset === this.clkAdcCtrlOffset + 4) {
      this.adcDiv = value;
      return;
    }
    if (offset === this.clkRtcCtrlOffset) {
      this.rtcCtrl = value;
      return;
    }
    if (offset === this.clkRtcCtrlOffset + 4) {
      this.rtcDiv = value;
      return;
    }
    if (offset === this.clkResusCtrlOffset) {
      return;
    }
    switch (offset) {
      case CLK_GPOUT0_CTRL:
        this.gpout0Ctrl = value;
        break;
      case CLK_GPOUT0_DIV:
        this.gpout0Div = value;
        break;
      case CLK_GPOUT1_CTRL:
        this.gpout1Ctrl = value;
        break;
      case CLK_GPOUT1_DIV:
        this.gpout1Div = value;
        break;
      case CLK_GPOUT2_CTRL:
        this.gpout2Ctrl = value;
        break;
      case CLK_GPOUT2_DIV:
        this.gpout2Div = value;
        break;
      case CLK_GPOUT3_CTRL:
        this.gpout3Ctrl = value;
        break;
      case CLK_GPOUT3_DIV:
        this.gpout3Div = value;
        break;
      case CLK_REF_CTRL:
        this.refCtrl = value;
        this.rpchip.updateClocks();
        break;
      case CLK_REF_DIV:
        this.refDiv = value;
        this.rpchip.updateClocks();
        break;
      case CLK_SYS_CTRL:
        this.sysCtrl = value;
        this.rpchip.updateClocks();
        break;
      case CLK_SYS_DIV:
        this.sysDiv = value;
        this.rpchip.updateClocks();
        break;
      case CLK_PERI_CTRL:
        this.periCtrl = value;
        this.rpchip.updateClocks();
        break;
      case CLK_PERI_DIV:
        this.periDiv = value;
        if (this.clkPeriHasDiv) {
          this.rpchip.updateClocks();
        }
        break;
      case CLK_REF_SELECTED:
      case CLK_SYS_SELECTED:
      case CLK_PERI_SELECTED:
      case CLK_GPOUT0_SELECTED:
      case CLK_GPOUT1_SELECTED:
      case CLK_GPOUT2_SELECTED:
      case CLK_GPOUT3_SELECTED:
        return;
      // read-only status
      default:
        super.writeUint32(offset, value);
        break;
    }
  }
  transferState(s) {
    this.gpout0Ctrl = s.i32(this.gpout0Ctrl);
    this.gpout0Div = s.i32(this.gpout0Div);
    this.gpout1Ctrl = s.i32(this.gpout1Ctrl);
    this.gpout1Div = s.i32(this.gpout1Div);
    this.gpout2Ctrl = s.i32(this.gpout2Ctrl);
    this.gpout2Div = s.i32(this.gpout2Div);
    this.gpout3Ctrl = s.i32(this.gpout3Ctrl);
    this.gpout3Div = s.i32(this.gpout3Div);
    this.refCtrl = s.i32(this.refCtrl);
    this.refDiv = s.i32(this.refDiv);
    this.sysCtrl = s.i32(this.sysCtrl);
    this.sysDiv = s.i32(this.sysDiv);
    this.periCtrl = s.i32(this.periCtrl);
    this.periDiv = s.i32(this.periDiv);
    this.usbCtrl = s.i32(this.usbCtrl);
    this.usbDiv = s.i32(this.usbDiv);
    this.adcCtrl = s.i32(this.adcCtrl);
    this.adcDiv = s.i32(this.adcDiv);
    this.rtcCtrl = s.i32(this.rtcCtrl);
    this.rtcDiv = s.i32(this.rtcDiv);
  }
};

// src/peripherals/dma_timer.ts
var TREQ_TIMER0 = 59;
var TREQ_PERMANENT = 63;
var DMA_TIMER_EVERY_CYCLE = 65537;
var START_CYCLES = 1;
var EPSILON = 1e-3;
var DMATimer = class {
  constructor(value) {
    this.value = value;
    this.start = 0;
  }
  get register() {
    return this.value;
  }
  write(value, now, cycleNanos) {
    this.value = value;
    this.start = now + START_CYCLES * cycleNanos;
  }
  /** Ticks per cycle; at most one. */
  get rate() {
    const x = this.value >>> 16;
    const y = this.value & 65535;
    if (y === 0) return 0;
    return x < y ? x / y : 1;
  }
  /** Ticks from the start to the given time. */
  ticksAt(time, cycleNanos) {
    if (time <= this.start) return 0;
    const cycles = Math.floor((time - this.start) / cycleNanos + EPSILON);
    return Math.floor(cycles * this.rate + EPSILON);
  }
  /** Time of the given tick, or -1 if the timer is stopped. */
  timeOf(tick, cycleNanos) {
    const rate = this.rate;
    if (rate === 0) return -1;
    return this.start + Math.ceil(tick / rate - EPSILON) * cycleNanos;
  }
  /** Keeps the number of cycles since the start when the system clock changes. */
  clkSysChanged(now, oldClkSys, clkSys) {
    this.start = now - (now - this.start) * oldClkSys / clkSys;
  }
  transferState(s) {
    this.value = s.i32(this.value);
    this.start = s.f64(this.start);
  }
};

// src/peripherals/dma_bus.ts
var APB = 4;
var AHB_PERIPHERALS = 5;
var USB_DPRAM_PAGE = 327936;
function dmaTransferCycles(readAddr, writeAddr) {
  const readBus = readAddr >>> 28;
  const writeBus = writeAddr >>> 28;
  let read = 1;
  if (readBus === APB) read = 3;
  else if (readAddr >>> 12 === USB_DPRAM_PAGE) read = 2;
  const write = writeBus === APB ? 4 : 1;
  if (readBus === writeBus && (readBus === APB || readBus === AHB_PERIPHERALS)) {
    return read + write;
  }
  return read > write ? read : write;
}

// src/peripherals/dma.ts
var CHn_READ_ADDR = 0;
var CHn_WRITE_ADDR = 4;
var CHn_TRANS_COUNT = 8;
var CHn_CTRL_TRIG = 12;
var CHn_AL1_CTRL = 16;
var CHn_AL1_READ_ADDR = 20;
var CHn_AL1_WRITE_ADDR = 24;
var CHn_AL1_TRANS_COUNT_TRIG = 28;
var CHn_AL2_CTRL = 32;
var CHn_AL2_TRANS_COUNT = 36;
var CHn_AL2_READ_ADDR = 40;
var CHn_AL2_WRITE_ADDR_TRIG = 44;
var CHn_AL3_CTRL = 48;
var CHn_AL3_WRITE_ADDR = 52;
var CHn_AL3_TRANS_COUNT = 56;
var CHn_AL3_READ_ADDR_TRIG = 60;
var CHn_DBG_CTDREQ = 2048;
var CHn_DBG_TCR = 2052;
var CHANNEL_REGISTERS_SIZE = 12 * 64;
var CHANNEL_REGISTERS_MASK = 2111;
var INTR2 = 1024;
var INTE0 = 1028;
var INTF0 = 1032;
var INTS0 = 1036;
var INTE1 = 1044;
var INTF1 = 1048;
var INTS1 = 1052;
var TIMER0 = 1056;
var TIMER1 = 1060;
var TIMER2 = 1064;
var TIMER3 = 1068;
var MULTI_CHAN_TRIGGER = 1072;
var CHAN_ABORT = 1092;
var N_CHANNELS = 1096;
var AHB_ERROR = 1 << 31;
var READ_ERROR = 1 << 30;
var WRITE_ERROR = 1 << 29;
var BUSY = 1 << 24;
var SNIFF_EN = 1 << 23;
var BSWAP = 1 << 22;
var IRQ_QUIET = 1 << 21;
var TREQ_SEL_MASK = 63;
var TREQ_SEL_SHIFT = 15;
var CHAIN_TO_MASK = 15;
var CHAIN_TO_SHIFT = 11;
var RING_SEL = 1 << 10;
var RING_SIZE_MASK = 15;
var RING_SIZE_SHIFT = 6;
var INCR_WRITE = 1 << 5;
var INCR_READ = 1 << 4;
var DATA_SIZE_MASK = 3;
var DATA_SIZE_SHIFT = 2;
var HIGH_PRIORITY = 1 << 1;
var EN = 1 << 0;
var CHn_CTRL_TRIG_WRITE_MASK = 16777215;
var CHn_CTRL_TRIG_WC_MASK = READ_ERROR | WRITE_ERROR;
var DMA_EMPTY_CYCLES = 2;
var DMA_MAX_REQUESTS = 63;
var DMA_HANDSHAKE_CYCLES = 2;
function countsRequests(treq) {
  return treq <= 19 /* DREQ_SPI1_RX */ || treq >= 24 /* DREQ_PWM_WRAP0 */ && treq <= 31 /* DREQ_PWM_WRAP7 */ || treq === 36 /* DREQ_ADC */ || treq >= TREQ_TIMER0 && treq < TREQ_PERMANENT;
}
var RPDMAChannel = class {
  constructor(dma, rpchip, index) {
    this.dma = dma;
    this.rpchip = rpchip;
    this.index = index;
    this.ctrl = 0;
    this.readAddr = 0;
    this.writeAddr = 0;
    this.transCount = 0;
    /** Requests not used by a transfer yet (DBG_CTDREQ), for sources that send them per event. */
    this.dreqCounter = 0;
    /** Ticks of the selected timer that dreqCounter includes. */
    this.ticksTaken = 0;
    this.transCountReload = 0;
    this.treqValue = 0;
    this.dataSize = 1;
    this.transferKind = 0 /* Direct8 */;
    this.chainTo = 0;
    this.ringMask = 0;
    /** When the channel's latest transfer is over, in nanoseconds of simulated time. */
    this.transferEnd = 0;
    this.transferAlarm = rpchip.clock.createAlarm(this);
    this.reset();
  }
  start() {
    if (!(this.ctrl & EN) || this.ctrl & BUSY) {
      return;
    }
    this.ctrl |= BUSY;
    this.transCount = this.transCountReload;
    this.setRequests(this.dma.handshake(this));
    this.scheduleTransfer();
  }
  /** Takes the ticks of the selected timer since the last look at it as requests. */
  countTicks() {
    const ticks = this.dma.timerTicks(this.treqValue);
    const count = this.dreqCounter + (ticks - this.ticksTaken);
    this.dreqCounter = Math.max(0, Math.min(count, DMA_MAX_REQUESTS));
    this.ticksTaken = ticks;
  }
  /** Uses one request for a transfer; returns whether there is one. */
  takeRequest() {
    if (this.treqValue === TREQ_PERMANENT) {
      this.ticksTaken++;
      return true;
    }
    if (!countsRequests(this.treqValue)) return true;
    if (this.dreqCounter === 0 && this.treqValue >= TREQ_TIMER0) this.countTicks();
    if (this.dreqCounter === 0) return false;
    this.dreqCounter--;
    return true;
  }
  /** Starts to count requests again, with `count` of them. */
  setRequests(count) {
    if (this.treqValue >= TREQ_TIMER0) this.countTicks();
    this.dreqCounter = count;
  }
  /** The register of the timer this channel selects is written. */
  timerRestarted() {
    this.ticksTaken = 0;
    if (this.waiting) this.scheduleTransfer();
  }
  /** Selects the source of the requests; the channel keeps the ones it has. */
  selectRequests(treq) {
    if (treq === this.treqValue) return;
    if (this.treqValue >= TREQ_TIMER0) this.countTicks();
    this.treqValue = treq;
    if (treq >= TREQ_TIMER0) this.ticksTaken = this.dma.timerTicks(treq);
  }
  /** Takes requests from a source that sends them per event, whether or not the channel runs. */
  request(count) {
    if (this.dreqCounter >= DMA_MAX_REQUESTS) return;
    const idle = this.dreqCounter === 0;
    const limit = this.active && this.dreqCounter === 0 ? DMA_MAX_REQUESTS + 1 : DMA_MAX_REQUESTS;
    this.dreqCounter += count;
    if (this.dreqCounter > limit) this.dreqCounter = limit;
    if (this.waiting && idle) {
      this.scheduleTransfer();
    }
  }
  /** Running, with transfers left to make. */
  get waiting() {
    return (this.ctrl & EN) !== 0 && (this.ctrl & BUSY) !== 0 && this.transCount > 0;
  }
  get treq() {
    return this.treqValue;
  }
  get active() {
    return this.ctrl & EN && this.ctrl & BUSY;
  }
  transfer8() {
    const { rpchip } = this;
    rpchip.writeUint8(this.writeAddr, rpchip.readUint8(this.readAddr));
  }
  transfer16() {
    const { rpchip } = this;
    rpchip.writeUint16(this.writeAddr, rpchip.readUint16(this.readAddr));
  }
  transferSwap16() {
    const { rpchip } = this;
    const input = rpchip.readUint16(this.readAddr);
    rpchip.writeUint16(this.writeAddr, (input & 255) << 8 | input >> 8);
  }
  transfer32() {
    const { rpchip } = this;
    rpchip.writeUint32(this.writeAddr, rpchip.readUint32(this.readAddr));
  }
  transferSwap32() {
    const { rpchip } = this;
    const input = rpchip.readUint32(this.readAddr);
    rpchip.writeUint32(
      this.writeAddr,
      (input & 255) << 24 | (input & 65280) << 8 | (input & 16711680) >> 8 | input >> 24 & 255
    );
  }
  fire() {
    const { ctrl, dataSize, ringMask } = this;
    if (this.transCount === 0) {
      this.finish();
      return;
    }
    if (!this.takeRequest()) {
      this.scheduleTransfer();
      return;
    }
    const cycles = dmaTransferCycles(this.readAddr, this.writeAddr);
    const cycleNanos = 1e9 / this.rpchip.clkSys;
    this.transferEnd = this.rpchip.clock.getNanos() + cycles * cycleNanos;
    this.transCount--;
    switch (this.transferKind) {
      case 1 /* Direct16 */:
        this.transfer16();
        break;
      case 2 /* Swap16 */:
        this.transferSwap16();
        break;
      case 3 /* Direct32 */:
        this.transfer32();
        break;
      case 4 /* Swap32 */:
        this.transferSwap32();
        break;
      default:
        this.transfer8();
    }
    if (ctrl & INCR_READ) {
      if (ringMask && !(ctrl & RING_SEL)) {
        this.readAddr = this.readAddr & ~ringMask | this.readAddr + dataSize & ringMask;
      } else {
        this.readAddr += dataSize;
      }
    }
    if (ctrl & INCR_WRITE) {
      if (ringMask && ctrl & RING_SEL) {
        this.writeAddr = this.writeAddr & ~ringMask | this.writeAddr + dataSize & ringMask;
      } else {
        this.writeAddr += dataSize;
      }
    }
    if (!(this.ctrl & BUSY)) return;
    if (this.transCount > 0) {
      if (this.waiting) this.scheduleTransfer();
    } else if (cycles > 1) {
      this.transferAlarm.schedule((cycles - 1) * cycleNanos);
    } else {
      this.finish();
    }
  }
  /** Ends a transfer sequence: interrupt and chained channel. */
  finish() {
    this.ctrl &= ~BUSY;
    if (!(this.ctrl & IRQ_QUIET)) {
      this.dma.intRaw |= 1 << this.index;
      this.dma.checkInterrupts();
    }
    if (this.chainTo !== this.index && this.chainTo < this.dma.channels.length) {
      this.dma.channels[this.chainTo].start();
    }
  }
  scheduleTransfer() {
    if (this.transCount === 0) {
      this.transferAlarm.schedule(DMA_EMPTY_CYCLES * 1e9 / this.rpchip.clkSys);
      return;
    }
    const now = this.rpchip.clock.getNanos();
    const busNanos = this.transferEnd > now ? this.transferEnd - now : 0;
    if (countsRequests(this.treqValue)) {
      let delay = busNanos;
      if (this.dreqCounter === 0) {
        if (this.treqValue < TREQ_TIMER0) return;
        const timer = this.dma.timers[this.treqValue - TREQ_TIMER0];
        const tickAt = timer.timeOf(this.ticksTaken + 1, this.dma.cycleNanos());
        if (tickAt < 0) return;
        if (tickAt - now > delay) delay = tickAt - now;
      }
      this.transferAlarm.schedule(delay);
      return;
    }
    if (this.treqValue < 40 /* DREQ_MAX */ && this.dma.dreq[this.treqValue] || this.treqValue === TREQ_PERMANENT) {
      this.transferAlarm.schedule(busNanos);
    }
  }
  /** Ends the sequence without an interrupt or a chained channel, and clears the count. */
  abort() {
    this.ctrl &= ~BUSY;
    this.transCount = 0;
    this.transferAlarm.cancel();
  }
  readUint32(offset) {
    switch (offset) {
      case CHn_READ_ADDR:
      case CHn_AL1_READ_ADDR:
      case CHn_AL2_READ_ADDR:
      case CHn_AL3_READ_ADDR_TRIG:
        return this.readAddr;
      case CHn_WRITE_ADDR:
      case CHn_AL1_WRITE_ADDR:
      case CHn_AL2_WRITE_ADDR_TRIG:
      case CHn_AL3_WRITE_ADDR:
        return this.writeAddr;
      case CHn_TRANS_COUNT:
      case CHn_AL1_TRANS_COUNT_TRIG:
      case CHn_AL2_TRANS_COUNT:
      case CHn_AL3_TRANS_COUNT:
        return this.transCount;
      case CHn_CTRL_TRIG:
      case CHn_AL1_CTRL:
      case CHn_AL2_CTRL:
      case CHn_AL3_CTRL:
        return this.ctrl;
      case CHn_DBG_CTDREQ:
        if (this.treqValue >= TREQ_TIMER0) this.countTicks();
        return this.dreqCounter > DMA_MAX_REQUESTS ? DMA_MAX_REQUESTS : this.dreqCounter;
      case CHn_DBG_TCR:
        return this.transCountReload;
    }
    return 0;
  }
  writeUint32(offset, value) {
    switch (offset) {
      case CHn_READ_ADDR:
      case CHn_AL1_READ_ADDR:
      case CHn_AL2_READ_ADDR:
      case CHn_AL3_READ_ADDR_TRIG:
        this.readAddr = value;
        break;
      case CHn_WRITE_ADDR:
      case CHn_AL1_WRITE_ADDR:
      case CHn_AL2_WRITE_ADDR_TRIG:
      case CHn_AL3_WRITE_ADDR:
        this.writeAddr = value;
        break;
      case CHn_TRANS_COUNT:
      case CHn_AL1_TRANS_COUNT_TRIG:
      case CHn_AL2_TRANS_COUNT:
      case CHn_AL3_TRANS_COUNT:
        this.transCountReload = value;
        break;
      case CHn_CTRL_TRIG:
      case CHn_AL1_CTRL:
      case CHn_AL2_CTRL:
      case CHn_AL3_CTRL: {
        this.ctrl = this.ctrl & ~CHn_CTRL_TRIG_WRITE_MASK | value & CHn_CTRL_TRIG_WRITE_MASK;
        this.ctrl &= ~(value & CHn_CTRL_TRIG_WC_MASK);
        this.selectRequests(this.ctrl >> TREQ_SEL_SHIFT & TREQ_SEL_MASK);
        this.chainTo = this.ctrl >> CHAIN_TO_SHIFT & CHAIN_TO_MASK;
        const ringSize = this.ctrl >> RING_SIZE_SHIFT & RING_SIZE_MASK;
        this.ringMask = ringSize ? (1 << ringSize) - 1 : 0;
        switch (this.ctrl >> DATA_SIZE_SHIFT & DATA_SIZE_MASK) {
          case 1:
            this.dataSize = 2;
            this.transferKind = this.ctrl & BSWAP ? 2 /* Swap16 */ : 1 /* Direct16 */;
            break;
          case 2:
            this.dataSize = 4;
            this.transferKind = this.ctrl & BSWAP ? 4 /* Swap32 */ : 3 /* Direct32 */;
            break;
          case 0:
          default:
            this.dataSize = 1;
            this.transferKind = 0 /* Direct8 */;
        }
        if (this.waiting) {
          this.scheduleTransfer();
        } else if (this.transCount > 0) {
          this.transferAlarm.cancel();
        }
        break;
      }
      case CHn_DBG_CTDREQ:
        this.setRequests(0);
        break;
    }
    if (offset === CHn_AL3_READ_ADDR_TRIG || offset === CHn_AL2_WRITE_ADDR_TRIG || offset === CHn_AL1_TRANS_COUNT_TRIG || offset === CHn_CTRL_TRIG) {
      if (value) {
        this.start();
      } else if (this.ctrl & IRQ_QUIET) {
        this.dma.intRaw |= 1 << this.index;
        this.dma.checkInterrupts();
      }
    }
  }
  reset() {
    this.abort();
    this.ctrl = 0;
    this.readAddr = 0;
    this.writeAddr = 0;
    this.transCount = 0;
    this.dreqCounter = 0;
    this.ticksTaken = 0;
    this.transCountReload = 0;
    this.treqValue = 0;
    this.dataSize = 1;
    this.transferKind = 0 /* Direct8 */;
    this.chainTo = 0;
    this.ringMask = 0;
    this.transferEnd = 0;
  }
  transferState(s) {
    this.ctrl = s.i32(this.ctrl);
    this.readAddr = s.i32(this.readAddr);
    this.writeAddr = s.i32(this.writeAddr);
    this.transCount = s.i32(this.transCount);
    this.dreqCounter = s.i32(this.dreqCounter);
    this.ticksTaken = s.f64(this.ticksTaken);
    this.transCountReload = s.i32(this.transCountReload);
    this.treqValue = s.i32(this.treqValue);
    this.dataSize = s.i32(this.dataSize);
    this.transferKind = s.i32(this.transferKind);
    this.chainTo = s.i32(this.chainTo);
    this.ringMask = s.i32(this.ringMask);
    this.transferEnd = s.f64(this.transferEnd);
  }
};
var RPDMA = class extends BasePeripheral {
  constructor(rpchip, name, dma_irq_base) {
    super(rpchip, name);
    this.rpchip = rpchip;
    this.dma_irq_base = dma_irq_base;
    this.channels = [
      new RPDMAChannel(this, this.rpchip, 0),
      new RPDMAChannel(this, this.rpchip, 1),
      new RPDMAChannel(this, this.rpchip, 2),
      new RPDMAChannel(this, this.rpchip, 3),
      new RPDMAChannel(this, this.rpchip, 4),
      new RPDMAChannel(this, this.rpchip, 5),
      new RPDMAChannel(this, this.rpchip, 6),
      new RPDMAChannel(this, this.rpchip, 7),
      new RPDMAChannel(this, this.rpchip, 8),
      new RPDMAChannel(this, this.rpchip, 9),
      new RPDMAChannel(this, this.rpchip, 10),
      new RPDMAChannel(this, this.rpchip, 11)
    ];
    this.intRaw = 0;
    this.intEnable0 = 0;
    this.intForce0 = 0;
    this.intEnable1 = 0;
    this.intForce1 = 0;
    /** The four pacing timers, and one for the permanent request. */
    this.timers = [
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(DMA_TIMER_EVERY_CYCLE)
    ];
    this.dreq = Array(40 /* DREQ_MAX */);
    /** The source that answered a trigger last, and when it has sent its requests. */
    this.handshakeTreq = -1;
    this.handshakeEnd = 0;
  }
  /**
   * Resets the block. The DREQ levels stay: they belong to the peripherals that drive them.
   */
  reset() {
    for (const channel of this.channels) {
      channel.reset();
    }
    this.intRaw = 0;
    this.intEnable0 = 0;
    this.intForce0 = 0;
    this.intEnable1 = 0;
    this.intForce1 = 0;
    for (let i = 0; i < 4; i++) {
      this.timers[i].write(0, 0, 0);
    }
    this.handshakeTreq = -1;
    this.handshakeEnd = 0;
    this.checkInterrupts();
  }
  cycleNanos() {
    return 1e9 / this.rpchip.clkSys;
  }
  get intStatus0() {
    return this.intRaw & this.intEnable0 | this.intForce0;
  }
  get intStatus1() {
    return this.intRaw & this.intEnable1 | this.intForce1;
  }
  readUint32(offset) {
    if ((offset & 2047) <= CHANNEL_REGISTERS_SIZE) {
      const channelIndex = (offset & 2047) >> 6;
      return this.channels[channelIndex].readUint32(offset & CHANNEL_REGISTERS_MASK);
    }
    switch (offset) {
      case TIMER0:
      case TIMER1:
      case TIMER2:
      case TIMER3:
        return this.timers[offset - TIMER0 >> 2].register;
      case INTR2:
        return this.intRaw;
      case INTE0:
        return this.intEnable0;
      case INTF0:
        return this.intForce0;
      case INTS0:
        return this.intStatus0;
      case INTE1:
        return this.intEnable1;
      case INTF1:
        return this.intForce1;
      case INTS1:
        return this.intStatus1;
      case CHAN_ABORT:
        return 0;
      case N_CHANNELS:
        return this.channels.length;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if ((offset & 2047) <= CHANNEL_REGISTERS_SIZE) {
      const channelIndex = (offset & 2047) >> 6;
      this.channels[channelIndex].writeUint32(offset & CHANNEL_REGISTERS_MASK, value);
      return;
    }
    switch (offset) {
      case TIMER0:
      case TIMER1:
      case TIMER2:
      case TIMER3:
        this.writeTimer(offset - TIMER0 >> 2, value);
        return;
      case INTR2:
      case INTS0:
      case INTS1:
        this.intRaw &= ~this.rawWriteValue;
        this.checkInterrupts();
        return;
      case INTE0:
        this.intEnable0 = value & 65535;
        this.checkInterrupts();
        return;
      case INTF0:
        this.intForce0 = value & 65535;
        this.checkInterrupts();
        return;
      case INTE1:
        this.intEnable1 = value & 65535;
        this.checkInterrupts();
        return;
      case INTF1:
        this.intForce1 = value & 65535;
        this.checkInterrupts();
        return;
      case MULTI_CHAN_TRIGGER:
        for (const chan of this.channels) {
          if (value & 1 << chan.index) {
            chan.start();
          }
        }
        return;
      case CHAN_ABORT:
        for (const chan of this.channels) {
          if (value & 1 << chan.index) {
            chan.abort();
          }
        }
        return;
      default:
        super.writeUint32(offset, value);
    }
  }
  setDREQ(dreqChannel) {
    const { dreq } = this;
    if (!dreq[dreqChannel]) {
      dreq[dreqChannel] = true;
      for (const channel of this.channels) {
        if (channel.treq === dreqChannel && channel.waiting) {
          channel.scheduleTransfer();
        }
      }
    }
  }
  /**
   * On a trigger, the source of the channel sends what it asks for at present, which replaces
   * the requests the channel had. The other channels that select the source receive it as
   * well, unless this one interrupts the answer to an earlier trigger.
   */
  handshake(channel) {
    const { treq } = channel;
    const count = this.rpchip.dma_restartRequests(treq);
    if (count > 0) {
      const now = this.rpchip.clock.getNanos();
      if (treq !== this.handshakeTreq || now >= this.handshakeEnd) {
        for (const other of this.channels) {
          if (other.index !== channel.index && other.treq === treq) other.request(count);
        }
      }
      this.handshakeTreq = treq;
      this.handshakeEnd = now + (DMA_HANDSHAKE_CYCLES + count) * 1e9 / this.rpchip.clkSys;
    }
    return count;
  }
  /** Sends requests to every channel that selects this source (see countsRequests). */
  requestDREQ(dreqChannel, count) {
    for (const channel of this.channels) {
      if (channel.treq === dreqChannel) {
        channel.request(count);
      }
    }
  }
  clearDREQ(dreqChannel) {
    this.dreq[dreqChannel] = false;
  }
  /** Ticks so far of the timer (or permanent request) that a TREQ_SEL value names. */
  timerTicks(treq) {
    const now = this.rpchip.clock.getNanos();
    return this.timers[treq - TREQ_TIMER0].ticksAt(now, this.cycleNanos());
  }
  /** Writes the register of a timer, which starts it over. */
  writeTimer(index, value) {
    const treq = TREQ_TIMER0 + index;
    for (const channel of this.channels) {
      if (channel.treq === treq) channel.countTicks();
    }
    this.timers[index].write(value, this.rpchip.clock.getNanos(), this.cycleNanos());
    for (const channel of this.channels) {
      if (channel.treq === treq) channel.timerRestarted();
    }
  }
  clkSysChanged(oldClkSys) {
    for (const timer of this.timers) {
      timer.clkSysChanged(this.rpchip.clock.getNanos(), oldClkSys, this.rpchip.clkSys);
    }
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.dma_irq_base + 0, !!this.intStatus0);
    this.rpchip.setInterrupt(this.dma_irq_base + 1, !!this.intStatus1);
  }
  transferState(s) {
    this.intRaw = s.i32(this.intRaw);
    this.intEnable0 = s.i32(this.intEnable0);
    this.intForce0 = s.i32(this.intForce0);
    this.intEnable1 = s.i32(this.intEnable1);
    this.intForce1 = s.i32(this.intForce1);
    for (const timer of this.timers) {
      timer.transferState(s);
    }
    this.handshakeTreq = s.i32(this.handshakeTreq);
    this.handshakeEnd = s.f64(this.handshakeEnd);
    for (let i = 0; i < 40 /* DREQ_MAX */; i++) {
      this.dreq[i] = s.bool(this.dreq[i]);
    }
    for (const channel of this.channels) {
      channel.transferState(s);
    }
  }
};

// src/peripherals/i2c.ts
var IC_CON = 0;
var IC_TAR = 4;
var IC_SAR = 8;
var IC_DATA_CMD = 16;
var IC_SS_SCL_HCNT = 20;
var IC_SS_SCL_LCNT = 24;
var IC_FS_SCL_HCNT = 28;
var IC_FS_SCL_LCNT = 32;
var IC_INTR_STAT = 44;
var IC_INTR_MASK = 48;
var IC_RAW_INTR_STAT = 52;
var IC_RX_TL = 56;
var IC_TX_TL = 60;
var IC_CLR_INTR = 64;
var IC_CLR_RX_UNDER = 68;
var IC_CLR_RX_OVER = 72;
var IC_CLR_TX_OVER = 76;
var IC_CLR_RD_REQ = 80;
var IC_CLR_TX_ABRT = 84;
var IC_CLR_RX_DONE = 88;
var IC_CLR_ACTIVITY = 92;
var IC_CLR_STOP_DET = 96;
var IC_CLR_START_DET = 100;
var IC_CLR_GEN_CALL = 104;
var IC_ENABLE = 108;
var IC_STATUS = 112;
var IC_TXFLR = 116;
var IC_RXFLR = 120;
var IC_TX_ABRT_SOURCE = 128;
var IC_DMA_CR = 136;
var IC_DMA_TDLR = 140;
var IC_DMA_RDLR = 144;
var IC_CLR_RESTART_DET = 168;
var IC_COMP_PARAM_1 = 244;
var IC_COMP_VERSION = 248;
var IC_COMP_TYPE = 252;
var STOP_DET_IF_MASTER_ACTIVE = 1 << 10;
var RX_FIFO_FULL_HLD_CTRL = 1 << 9;
var TX_EMPTY_CTRL = 1 << 8;
var STOP_DET_IFADDRESSED = 1 << 7;
var IC_SLAVE_DISABLE = 1 << 6;
var IC_RESTART_EN = 1 << 5;
var IC_10BITADDR_MASTER = 1 << 4;
var IC_10BITADDR_SLAVE = 1 << 3;
var SPEED_SHIFT = 1;
var SPEED_MASK = 3;
var MASTER_MODE = 1 << 0;
var SPECIAL = 1 << 11;
var GC_OR_START = 1 << 10;
var SLV_ACTIVITY = 1 << 6;
var MST_ACTIVITY = 1 << 5;
var RFF = 1 << 4;
var RFNE = 1 << 3;
var TFE = 1 << 2;
var TFNF = 1 << 1;
var ACTIVITY = 1 << 0;
var TX_CMD_BLOCK = 1 << 2;
var ABORT = 1 << 1;
var ENABLE = 1 << 0;
var TX_FLUSH_CNT_MASK = 511;
var TX_FLUSH_CNT_SHIFT = 23;
var ABRT_USER_ABRT = 1 << 16;
var ABRT_SLVRD_INT = 1 << 15;
var ABRT_SLV_ARBLOST = 1 << 14;
var ABRT_SLVFLUSH_TXFIFO = 1 << 13;
var ARB_LOST = 1 << 12;
var ABRT_MASTER_DIS = 1 << 11;
var ABRT_10B_RD_NORSTRT = 1 << 10;
var ABRT_SBYTE_NORSTRT = 1 << 9;
var ABRT_HS_NORSTRT = 1 << 8;
var ABRT_SBYTE_ACKDET = 1 << 7;
var ABRT_HS_ACKDET = 1 << 6;
var ABRT_GCALL_READ = 1 << 5;
var ABRT_GCALL_NOACK = 1 << 4;
var ABRT_TXDATA_NOACK = 1 << 3;
var ABRT_10ADDR2_NOACK = 1 << 2;
var ABRT_10ADDR1_NOACK = 1 << 1;
var ABRT_7B_ADDR_NOACK = 1 << 0;
var TDMAE = 1 << 1;
var RDMAE = 1 << 0;
var R_RESTART_DET = 1 << 12;
var R_GEN_CALL = 1 << 11;
var R_START_DET = 1 << 10;
var R_STOP_DET = 1 << 9;
var R_ACTIVITY = 1 << 8;
var R_RX_DONE = 1 << 7;
var R_TX_ABRT = 1 << 6;
var R_RD_REQ = 1 << 5;
var R_TX_EMPTY = 1 << 4;
var R_TX_OVER = 1 << 3;
var R_RX_FULL = 1 << 2;
var R_RX_OVER = 1 << 1;
var R_RX_UNDER = 1 << 0;
var INTR_MASK_BITS = 8191;
var INTR_MASK_RESET = 2303;
var FIRST_DATA_BYTE = 1 << 11;
var RESTART = 1 << 10;
var STOP = 1 << 9;
var CMD = 1 << 8;
var RPI2C = class extends BasePeripheral {
  constructor(rpchip, name, irq, dreq) {
    super(rpchip, name);
    this.irq = irq;
    this.dreq = dreq;
    this.state = 0 /* Idle */;
    this.busy = false;
    this.stop = false;
    this.pendingRestart = false;
    this.firstByte = false;
    this.rxFIFO = new FIFO(16);
    this.txFIFO = new FIFO(16);
    // user provided callbacks
    this.onStart = () => this.completeStart();
    this.onConnect = () => this.completeConnect(false);
    this.onWriteByte = () => this.completeWrite(false);
    this.onReadByte = () => this.completeRead(255);
    this.onStop = () => this.completeStop();
    this.enable = 0;
    this.rxThreshold = 0;
    this.txThreshold = 0;
    this.control = IC_SLAVE_DISABLE | IC_RESTART_EN | 2 /* FastMode */ << SPEED_SHIFT | MASTER_MODE;
    this.ssClockHighPeriod = 40;
    this.ssClockLowPeriod = 47;
    this.fsClockHighPeriod = 6;
    this.fsClockLowPeriod = 13;
    this.targetAddress = 85;
    this.slaveAddress = 85;
    this.abortSource = 0;
    this.intRaw = 0;
    this.intEnable = INTR_MASK_RESET;
    this.dmaControl = 0;
    this.dmaTxLevel = 0;
    this.dmaRxLevel = 0;
  }
  get intStatus() {
    return this.intRaw & this.intEnable;
  }
  get speed() {
    return this.control >> SPEED_SHIFT & SPEED_MASK;
  }
  get sclLowPeriod() {
    return this.speed === 1 /* Standard */ ? this.ssClockLowPeriod : this.fsClockLowPeriod;
  }
  get sclHighPeriod() {
    return this.speed === 1 /* Standard */ ? this.ssClockHighPeriod : this.fsClockHighPeriod;
  }
  get masterBits() {
    return this.control & IC_10BITADDR_MASTER ? 10 : 7;
  }
  reset() {
    this.state = 0 /* Idle */;
    this.busy = false;
    this.stop = false;
    this.pendingRestart = false;
    this.firstByte = false;
    this.rxFIFO.reset();
    this.txFIFO.reset();
    this.enable = 0;
    this.rxThreshold = 0;
    this.txThreshold = 0;
    this.control = IC_SLAVE_DISABLE | IC_RESTART_EN | 2 /* FastMode */ << SPEED_SHIFT | MASTER_MODE;
    this.ssClockHighPeriod = 40;
    this.ssClockLowPeriod = 47;
    this.fsClockHighPeriod = 6;
    this.fsClockLowPeriod = 13;
    this.targetAddress = 85;
    this.slaveAddress = 85;
    this.abortSource = 0;
    this.intRaw = 0;
    this.intEnable = INTR_MASK_RESET;
    this.dmaControl = 0;
    this.dmaTxLevel = 0;
    this.dmaRxLevel = 0;
    this.checkInterrupts();
    this.updateDMA();
  }
  /** Follows a change of a FIFO, a threshold or the state machine. */
  update() {
    this.updateDMA();
    const enabled = this.enable & ENABLE;
    const idle = this.state === 0 /* Idle */;
    let raw = this.intRaw & ~(R_TX_EMPTY | R_RX_FULL);
    if (!enabled && idle) {
      raw = 0;
    } else {
      const commandRunning = this.busy && this.state !== 4 /* Stop */;
      if (this.txFIFO.itemCount <= this.txThreshold && !(this.control & TX_EMPTY_CTRL && commandRunning)) {
        raw |= R_TX_EMPTY;
      }
      if (this.rxFIFO.itemCount > this.rxThreshold) {
        raw |= R_RX_FULL;
      }
    }
    if (raw !== this.intRaw) {
      this.intRaw = raw;
      this.checkInterrupts();
    }
  }
  /**
   * Requests a transfer for every free TX entry and every RX entry. IC_DMA_TDLR and IC_DMA_RDLR
   * have no influence (checked on an RP2350A).
   */
  updateDMA() {
    if (this.enable & ENABLE && this.dmaControl & TDMAE && !this.txFIFO.full) {
      this.rpchip.dma_setDREQ(this.dreq.tx);
    } else {
      this.rpchip.dma_clearDREQ(this.dreq.tx);
    }
    if (this.dmaControl & RDMAE && !this.rxFIFO.empty) {
      this.rpchip.dma_setDREQ(this.dreq.rx);
    } else {
      this.rpchip.dma_clearDREQ(this.dreq.rx);
    }
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.irq, !!this.intStatus);
  }
  clearInterrupts(mask) {
    if (this.intRaw & mask) {
      this.intRaw &= ~mask;
      this.checkInterrupts();
      return 1;
    } else {
      return 0;
    }
  }
  setInterrupts(mask) {
    if ((this.intRaw & mask) !== mask) {
      this.intRaw |= mask;
      this.checkInterrupts();
    }
  }
  abort(reason) {
    const starting = this.state === 1 /* Start */ || this.state === 2 /* Connect */;
    let flushed = this.txFIFO.itemCount;
    if (starting && flushed > 0) flushed--;
    this.abortSource &= ~(TX_FLUSH_CNT_MASK << TX_FLUSH_CNT_SHIFT);
    this.abortSource |= reason | flushed << TX_FLUSH_CNT_SHIFT;
    this.txFIFO.reset();
    this.setInterrupts(R_TX_ABRT);
    this.update();
  }
  /** Clears the reasons of an abort, except for bit 9; the flush count stays until the next one. */
  clearAbortSource() {
    this.abortSource &= ABRT_SBYTE_NORSTRT | TX_FLUSH_CNT_MASK << TX_FLUSH_CNT_SHIFT;
  }
  nextCommand() {
    const enabled = this.enable & ENABLE;
    const blocked = this.enable & TX_CMD_BLOCK;
    if (this.txFIFO.empty || this.busy || blocked || !enabled) {
      return;
    }
    this.busy = true;
    const restart = !!(this.txFIFO.peek() & RESTART) && !this.pendingRestart && !this.stop;
    if (this.state === 0 /* Idle */ || restart) {
      this.pendingRestart = restart;
      this.stop = false;
      this.state = 1 /* Start */;
      this.update();
      this.onStart(restart);
      return;
    }
    this.pendingRestart = false;
    const cmd = this.txFIFO.pull();
    this.update();
    const readMode = !!(cmd & CMD);
    this.stop = !!(cmd & STOP);
    if (readMode) {
      this.onReadByte(!this.stop);
    } else {
      this.onWriteByte(cmd & 255);
    }
  }
  pushRX(value) {
    if (this.rxFIFO.full) {
      this.setInterrupts(R_RX_OVER);
      return;
    }
    this.rxFIFO.push(value);
    this.update();
  }
  completeStart() {
    if (this.txFIFO.empty || this.state !== 1 /* Start */ || this.stop) {
      this.onStop();
      return;
    }
    const mode = this.txFIFO.peek() & CMD ? 1 /* Read */ : 0 /* Write */;
    this.state = 2 /* Connect */;
    this.setInterrupts(R_START_DET | R_ACTIVITY);
    const addressMask = this.masterBits === 10 ? 1023 : 255;
    this.onConnect(this.targetAddress & addressMask, mode);
  }
  completeConnect(ack, nackByte = 0) {
    if (!ack || this.stop) {
      if (!ack) {
        if (!this.targetAddress) {
          this.abort(ABRT_GCALL_NOACK);
        } else if (this.control & IC_10BITADDR_MASTER) {
          this.abort(nackByte === 0 ? ABRT_10ADDR1_NOACK : ABRT_10ADDR2_NOACK);
        } else {
          this.abort(ABRT_7B_ADDR_NOACK);
        }
      }
      this.state = 4 /* Stop */;
      this.update();
      this.onStop();
      return;
    }
    this.state = 3 /* Connected */;
    this.busy = false;
    this.firstByte = true;
    this.update();
    this.nextCommand();
  }
  completeWrite(ack) {
    if (!ack || this.stop) {
      if (!ack) {
        this.abort(ABRT_TXDATA_NOACK);
      }
      this.state = 4 /* Stop */;
      this.update();
      this.onStop();
      return;
    }
    this.busy = false;
    this.update();
    this.nextCommand();
  }
  completeRead(value) {
    this.pushRX(value | (this.firstByte ? FIRST_DATA_BYTE : 0));
    if (this.stop) {
      this.state = 4 /* Stop */;
      this.update();
      this.onStop();
      return;
    }
    this.firstByte = false;
    this.busy = false;
    this.update();
    this.nextCommand();
  }
  completeStop() {
    this.state = 0 /* Idle */;
    this.setInterrupts(R_STOP_DET);
    this.busy = false;
    this.pendingRestart = false;
    this.update();
    if (this.enable & ABORT) {
      this.enable &= ~ABORT;
    } else {
      this.nextCommand();
    }
  }
  arbitrationLost() {
    this.state = 0 /* Idle */;
    this.busy = false;
    this.abort(ARB_LOST);
  }
  readData() {
    if (this.rxFIFO.empty) {
      this.setInterrupts(R_RX_UNDER);
      return 0;
    }
    const value = this.rxFIFO.pull();
    this.update();
    return value;
  }
  readUint32(offset) {
    switch (offset) {
      case IC_CON:
        return this.control;
      case IC_TAR:
        return this.targetAddress;
      case IC_SAR:
        return this.slaveAddress;
      case IC_DATA_CMD:
        return this.readData();
      case IC_SS_SCL_HCNT:
        return this.ssClockHighPeriod;
      case IC_SS_SCL_LCNT:
        return this.ssClockLowPeriod;
      case IC_FS_SCL_HCNT:
        return this.fsClockHighPeriod;
      case IC_FS_SCL_LCNT:
        return this.fsClockLowPeriod;
      case IC_INTR_STAT:
        return this.intStatus;
      case IC_INTR_MASK:
        return this.intEnable;
      case IC_RAW_INTR_STAT:
        return this.intRaw;
      case IC_RX_TL:
        return this.rxThreshold;
      case IC_TX_TL:
        return this.txThreshold;
      case IC_CLR_INTR:
        this.clearAbortSource();
        return this.clearInterrupts(
          R_RX_UNDER | R_RX_OVER | R_TX_OVER | R_RD_REQ | R_TX_ABRT | R_RX_DONE | R_ACTIVITY | R_STOP_DET | R_START_DET | R_GEN_CALL
        );
      case IC_CLR_RX_UNDER:
        return this.clearInterrupts(R_RX_UNDER);
      case IC_CLR_RX_OVER:
        return this.clearInterrupts(R_RX_OVER);
      case IC_CLR_TX_OVER:
        return this.clearInterrupts(R_TX_OVER);
      case IC_CLR_RD_REQ:
        return this.clearInterrupts(R_RD_REQ);
      case IC_CLR_TX_ABRT:
        this.clearAbortSource();
        return this.clearInterrupts(R_TX_ABRT);
      case IC_CLR_RX_DONE:
        return this.clearInterrupts(R_RX_DONE);
      case IC_CLR_ACTIVITY:
        return this.clearInterrupts(R_ACTIVITY);
      case IC_CLR_STOP_DET:
        return this.clearInterrupts(R_STOP_DET);
      case IC_CLR_START_DET:
        return this.clearInterrupts(R_START_DET);
      case IC_CLR_GEN_CALL:
        return this.clearInterrupts(R_GEN_CALL);
      case IC_ENABLE:
        return this.enable;
      case IC_STATUS:
        return (this.state !== 0 /* Idle */ ? MST_ACTIVITY | ACTIVITY : 0) | (this.rxFIFO.full ? RFF : 0) | (!this.rxFIFO.empty ? RFNE : 0) | (this.txFIFO.empty ? TFE : 0) | (!this.txFIFO.full ? TFNF : 0);
      case IC_TXFLR:
        return this.txFIFO.itemCount;
      case IC_RXFLR:
        return this.rxFIFO.itemCount;
      case IC_CLR_RESTART_DET:
        return this.clearInterrupts(R_RESTART_DET);
      case IC_TX_ABRT_SOURCE:
        return this.abortSource >>> 0;
      case IC_DMA_CR:
        return this.dmaControl;
      case IC_DMA_TDLR:
        return this.dmaTxLevel;
      case IC_DMA_RDLR:
        return this.dmaRxLevel;
      case IC_COMP_PARAM_1:
        return 0;
      case IC_COMP_VERSION:
        return 842019114;
      case IC_COMP_TYPE:
        return 1146552640;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case IC_CON:
        if ((value >> SPEED_SHIFT & SPEED_MASK) === 0 /* Invalid */) {
          value = value & ~(SPEED_MASK << SPEED_SHIFT) | 3 /* HighSpeedMode */ << SPEED_SHIFT;
        }
        this.control = value;
        this.update();
        return;
      case IC_TAR:
        this.targetAddress = value & 1023;
        return;
      case IC_SAR:
        this.slaveAddress = value & 1023;
        return;
      case IC_DATA_CMD:
        if (this.intRaw & R_TX_ABRT) {
        } else if (this.txFIFO.full) {
          this.setInterrupts(R_TX_OVER);
        } else {
          this.txFIFO.push(value);
          this.update();
          this.nextCommand();
        }
        return;
      case IC_INTR_MASK:
        this.intEnable = value & INTR_MASK_BITS;
        this.checkInterrupts();
        return;
      case IC_SS_SCL_HCNT:
        this.ssClockHighPeriod = value & 65535;
        return;
      case IC_SS_SCL_LCNT:
        this.ssClockLowPeriod = value & 65535;
        return;
      case IC_FS_SCL_HCNT:
        this.fsClockHighPeriod = value & 65535;
        return;
      case IC_FS_SCL_LCNT:
        this.fsClockLowPeriod = value & 65535;
        return;
      case IC_RX_TL:
        this.rxThreshold = value & 255;
        if (this.rxThreshold >= this.rxFIFO.size) {
          this.rxThreshold = this.rxFIFO.size - 1;
        }
        this.update();
        return;
      case IC_TX_TL:
        this.txThreshold = value & 255;
        if (this.txThreshold >= this.txFIFO.size) {
          this.txThreshold = this.txFIFO.size - 1;
        }
        this.update();
        return;
      case IC_ENABLE:
        value |= this.enable & ABORT;
        if (value & ABORT) {
          if (this.state === 0 /* Idle */) {
            value &= ~ABORT;
          } else {
            this.abort(ABRT_USER_ABRT);
            this.stop = true;
          }
        }
        if (!(value & ENABLE)) {
          this.txFIFO.reset();
          this.rxFIFO.reset();
        }
        this.enable = value;
        this.update();
        this.nextCommand();
        return;
      case IC_DMA_CR:
        this.dmaControl = value & (TDMAE | RDMAE);
        this.updateDMA();
        return;
      case IC_DMA_TDLR:
        this.dmaTxLevel = value & 15;
        return;
      case IC_DMA_RDLR:
        this.dmaRxLevel = value & 15;
        return;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.state = s.i32(this.state);
    this.busy = s.bool(this.busy);
    this.stop = s.bool(this.stop);
    this.pendingRestart = s.bool(this.pendingRestart);
    this.firstByte = s.bool(this.firstByte);
    this.enable = s.i32(this.enable);
    this.rxThreshold = s.i32(this.rxThreshold);
    this.txThreshold = s.i32(this.txThreshold);
    this.control = s.i32(this.control);
    this.ssClockHighPeriod = s.i32(this.ssClockHighPeriod);
    this.ssClockLowPeriod = s.i32(this.ssClockLowPeriod);
    this.fsClockHighPeriod = s.i32(this.fsClockHighPeriod);
    this.fsClockLowPeriod = s.i32(this.fsClockLowPeriod);
    this.targetAddress = s.i32(this.targetAddress);
    this.slaveAddress = s.i32(this.slaveAddress);
    this.abortSource = s.i32(this.abortSource);
    this.intRaw = s.i32(this.intRaw);
    this.intEnable = s.i32(this.intEnable);
    this.dmaControl = s.i32(this.dmaControl);
    this.dmaTxLevel = s.i32(this.dmaTxLevel);
    this.dmaRxLevel = s.i32(this.dmaRxLevel);
    this.rxFIFO.transferState(s);
    this.txFIFO.transferState(s);
  }
};

// src/peripherals/io.ts
var GPIO_CTRL_LAST = 236;
var INTR0 = 240;
var PROC0_INTE0 = 256;
var PROC0_INTF0 = 272;
var PROC0_INTS0 = 288;
var PROC0_INTS3 = 300;
var RPIO = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
  }
  readUint32(offset) {
    if (offset <= GPIO_CTRL_LAST) {
      const gpio = this.rpchip.gpio[offset >>> 3];
      const isCtrl = !!(offset & 4);
      return isCtrl ? gpio.ctrl : gpio.status;
    }
    if (offset >= INTR0 && offset <= PROC0_INTS3) {
      const startIndex = (offset & 15) * 2;
      const register = offset & ~15;
      const { gpio } = this.rpchip;
      let result = 0;
      for (let index = 7; index >= 0; index--) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        result <<= 4;
        switch (register) {
          case INTR0:
            result |= pin.irqStatus;
            break;
          case PROC0_INTE0:
            result |= pin.irqEnableMask;
            break;
          case PROC0_INTF0:
            result |= pin.irqForceMask;
            break;
          case PROC0_INTS0:
            result |= pin.irqStatus & pin.irqEnableMask | pin.irqForceMask;
            break;
        }
      }
      return result;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset <= GPIO_CTRL_LAST) {
      const gpio = this.rpchip.gpio[offset >>> 3];
      const isCtrl = !!(offset & 4);
      if (isCtrl) {
        gpio.ctrl = value;
        gpio.checkForUpdates();
      }
      return;
    }
    if (offset >= INTR0 && offset <= PROC0_INTS3) {
      const startIndex = (offset & 15) * 2;
      const register = offset & ~15;
      const { gpio } = this.rpchip;
      for (let index = 0; index < 8; index++) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        const pinValue = value >> index * 4 & 15;
        const pinRawWriteValue = this.rawWriteValue >> index * 4 & 15;
        switch (register) {
          case INTR0:
            pin.updateIRQValue(pinRawWriteValue);
            break;
          case PROC0_INTE0:
            if (pin.irqEnableMask !== pinValue) {
              pin.irqEnableMask = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
          case PROC0_INTF0:
            if (pin.irqForceMask !== pinValue) {
              pin.irqForceMask = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
        }
      }
      return;
    }
    super.writeUint32(offset, value);
  }
};

// src/peripherals/pads.ts
var VOLTAGE_SELECT = 0;
var GPIO_FIRST = 4;
var GPIO_LAST = 120;
var QSPI_FIRST = 4;
var QSPI_LAST = 24;
var RPPADS = class extends BasePeripheral {
  constructor(rpchip, name, bank) {
    super(rpchip, name);
    this.bank = bank;
    this.voltageSelect = 0;
    this.firstPadRegister = this.bank === "qspi" ? QSPI_FIRST : GPIO_FIRST;
    this.lastPadRegister = this.bank === "qspi" ? QSPI_LAST : GPIO_LAST;
  }
  getPinFromOffset(offset) {
    const gpioIndex = offset - this.firstPadRegister >>> 2;
    if (this.bank === "qspi") {
      const qspiIndex = gpioIndex === 0 ? 0 : gpioIndex === 5 ? 1 : gpioIndex + 1;
      return this.rpchip.qspi[qspiIndex];
    } else {
      return this.rpchip.gpio[gpioIndex];
    }
  }
  readUint32(offset) {
    if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
      const gpio = this.getPinFromOffset(offset);
      return gpio.padValue;
    }
    switch (offset) {
      case VOLTAGE_SELECT:
        return this.voltageSelect;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
      const gpio = this.getPinFromOffset(offset);
      const oldInputEnable = gpio.inputEnable;
      gpio.padValue = value;
      gpio.checkForUpdates();
      if (oldInputEnable !== gpio.inputEnable) {
        gpio.refreshInput();
      }
      return;
    }
    switch (offset) {
      case VOLTAGE_SELECT:
        this.voltageSelect = value & 1;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.voltageSelect = s.i32(this.voltageSelect);
  }
};

// src/peripherals/pio_rp2350.ts
var RXF0_PUTGET0 = 296;
var RXF3_PUTGET3 = 356;
var GPIOBASE = 360;
var INTR3 = 364;
var IRQ0_INTE = 368;
var IRQ0_INTF = 372;
var IRQ0_INTS = 376;
var IRQ1_INTE = 380;
var IRQ1_INTF = 384;
var IRQ1_INTS = 388;
var CTRL_NEXTPREV_SM_ENABLE = 1 << 24;
var CTRL_NEXTPREV_SM_DISABLE = 1 << 25;
var CTRL_NEXTPREV_CLKDIV_RESTART = 1 << 26;
var SHIFTCTRL_FJOIN_RX_PUT = 1 << 15;
var SHIFTCTRL_FJOIN_RX_GET = 1 << 14;
function isRp2350Register(offset) {
  return offset >= RXF0_PUTGET0 && offset <= IRQ1_INTS;
}
function readRp2350Register(pio, offset) {
  if (offset <= RXF3_PUTGET3) {
    const machine = pio.machines[offset - RXF0_PUTGET0 >> 4];
    const { shiftCtrl, rxFIFO } = machine;
    if (shiftCtrl & SHIFTCTRL_FJOIN_RX_PUT && !(shiftCtrl & SHIFTCTRL_FJOIN_RX_GET) && rxFIFO.capacity >= 4) {
      return rxFIFO.buffer[offset - RXF0_PUTGET0 >> 2 & 3];
    }
    return 0;
  }
  switch (offset) {
    case GPIOBASE:
      return pio.gpiobase;
    case INTR3:
      return pio.intRaw;
    case IRQ0_INTE:
      return pio.irq0IntEnable;
    case IRQ0_INTF:
      return pio.irq0IntForce;
    case IRQ0_INTS:
      return pio.irq0IntStatus;
    case IRQ1_INTE:
      return pio.irq1IntEnable;
    case IRQ1_INTF:
      return pio.irq1IntForce;
    case IRQ1_INTS:
      return pio.irq1IntStatus;
  }
  return 0;
}
function writeRp2350Register(pio, offset, value) {
  if (offset <= RXF3_PUTGET3) {
    const machine = pio.machines[offset - RXF0_PUTGET0 >> 4];
    const { shiftCtrl, rxFIFO } = machine;
    if (shiftCtrl & SHIFTCTRL_FJOIN_RX_GET && !(shiftCtrl & SHIFTCTRL_FJOIN_RX_PUT) && rxFIFO.capacity >= 4) {
      rxFIFO.buffer[offset - RXF0_PUTGET0 >> 2 & 3] = value;
    }
    return;
  }
  switch (offset) {
    case GPIOBASE:
      pio.gpiobase = value & 16;
      break;
    case IRQ0_INTE:
      pio.irq0IntEnable = value & pio.intMask;
      pio.checkInterrupts();
      break;
    case IRQ0_INTF:
      pio.irq0IntForce = value & pio.intMask;
      pio.checkInterrupts();
      break;
    case IRQ1_INTE:
      pio.irq1IntEnable = value & pio.intMask;
      pio.checkInterrupts();
      break;
    case IRQ1_INTF:
      pio.irq1IntForce = value & pio.intMask;
      pio.checkInterrupts();
      break;
  }
}
function controlNeighbourPios(pio, value) {
  const enableSm = !!(value & CTRL_NEXTPREV_SM_ENABLE);
  const disableSm = !!(value & CTRL_NEXTPREV_SM_DISABLE);
  const clkDivRestart = !!(value & CTRL_NEXTPREV_CLKDIV_RESTART);
  for (let direction = -1; direction <= 1; direction += 2) {
    const affectedPio = pio.neighbour(direction);
    const affectedMachines = direction < 0 ? value >>> 16 : value >>> 20;
    for (let index = 0; index < 4; index++) {
      if (affectedMachines & 1 << index) {
        if (enableSm) affectedPio.machines[index].enabled = true;
        if (disableSm) affectedPio.machines[index].enabled = false;
        if (clkDivRestart) affectedPio.machines[index].clkDivRestart();
      }
    }
  }
}

// src/peripherals/pio.ts
var CTRL = 0;
var FSTAT = 4;
var FDEBUG = 8;
var FLEVEL = 12;
var IRQ_REG = 48;
var IRQ_FORCE = 52;
var INPUT_SYNC_BYPASS = 56;
var DBG_PADOUT = 60;
var DBG_PADOE = 64;
var DBG_CFGINFO = 68;
var INSTR_MEM0 = 72;
var INSTR_MEM31 = 196;
var INTR4 = 296;
var IRQ0_INTE2 = 300;
var IRQ0_INTF2 = 304;
var IRQ0_INTS2 = 308;
var IRQ1_INTE2 = 312;
var IRQ1_INTF2 = 316;
var IRQ1_INTS2 = 320;
var TXF0 = 16;
var TXF1 = 20;
var TXF2 = 24;
var TXF3 = 28;
var RXF0 = 32;
var RXF1 = 36;
var RXF2 = 40;
var RXF3 = 44;
var SM0_CLKDIV = 200;
var SM0_EXECCTRL = 204;
var SM0_SHIFTCTRL = 208;
var SM0_ADDR = 212;
var SM0_INSTR = 216;
var SM0_PINCTRL = 220;
var SM1_CLKDIV = 224;
var SM1_PINCTRL = 244;
var SM2_CLKDIV = 248;
var SM2_PINCTRL = 268;
var SM3_CLKDIV = 272;
var SM3_PINCTRL = 292;
var FSTAT_TXEMPTY = 1 << 24;
var FSTAT_TXFULL = 1 << 16;
var FSTAT_RXEMPTY = 1 << 8;
var FSTAT_RXFULL = 1 << 0;
var FDEBUG_TXSTALL = 1 << 24;
var FDEBUG_TXOVER = 1 << 16;
var FDEBUG_RXUNDER = 1 << 8;
var FDEBUG_RXSTALL = 1 << 0;
var SHIFTCTRL_FJOIN_RX = 1 << 31;
var SHIFTCTRL_FJOIN_TX = 1 << 30;
var SHIFTCTRL_FJOIN_RX_PUT2 = 1 << 15;
var SHIFTCTRL_FJOIN_RX_GET2 = 1 << 14;
var SHIFTCTRL_AUTOPUSH = 1 << 16;
var SHIFTCTRL_AUTOPULL = 1 << 17;
var SHIFTCTRL_IN_SHIFTDIR = 1 << 18;
var SHIFTCTRL_OUT_SHIFTDIR = 1 << 19;
var EXECCTRL_STATUS_SEL = 1 << 4;
var EXECCTRL_OUT_STICKY = 1 << 17;
var EXECCTRL_INLINE_OUT_EN = 1 << 18;
var EXECCTRL_SIDE_PINDIR = 1 << 29;
var EXECCTRL_SIDE_EN = 1 << 30;
var EXECCTRL_EXEC_STALLED = 1 << 31;
function bitReverse(x) {
  x = (x & 1431655765) << 1 | (x & 2863311530) >>> 1;
  x = (x & 858993459) << 2 | (x & 3435973836) >>> 2;
  x = (x & 252645135) << 4 | (x & 4042322160) >>> 4;
  x = (x & 16711935) << 8 | (x & 4278255360) >>> 8;
  x = (x & 65535) << 16 | (x & 4294901760) >>> 16;
  return x >>> 0;
}
var StateMachine = class {
  constructor(rpchip, pio, index) {
    this.rpchip = rpchip;
    this.pio = pio;
    this.index = index;
    this._enabled = false;
    // State machine registers
    this.x = 0;
    this.y = 0;
    this.pc = 0;
    this.inputShiftReg = 0;
    this.inputShiftCount = 0;
    this.outputShiftReg = 0;
    this.outputShiftCount = 0;
    this.cycles = 0;
    this.execOpcode = 0;
    this.execValid = false;
    this.nextPC = 0;
    this.clockDiv = 256;
    // INT*256 + FRAC
    this.curClockPhase = 0;
    // INT 0 (a divider of 65536): cycles until the next tick and the fraction accumulated so far
    this.zeroDivLeft = 0;
    this.zeroDivFrac = 0;
    this.remainingDelay = 0;
    this.execCtrl = 31 << 12;
    this.shiftCtrl = 3 << 18;
    this.pinCtrl = 5 << 26;
    this.rxFIFO = new FIFO(4);
    this.txFIFO = new FIFO(4);
    this.outPinValues = 0;
    this.outPinDirection = 0;
    // EXECCTRL.OUT_STICKY: the most recent OUT, SET or MOV write to the pins (or the pin
    // directions) is written again every cycle, also while the machine is disabled, until
    // another OUT/SET replaces it, an OUT with INLINE_OUT_EN clears it, or SM_RESTART.
    // Other writes (from other machines, or a side-set) only last one cycle.
    this.stickyActive = false;
    this.stickyIsDirs = false;
    this.stickyValue = 0;
    this.stickyFirstPin = 0;
    this.stickyCount = 0;
    this.waiting = false;
    this.waitType = 0 /* None */;
    // The stall comes from IRQ WAIT (not WAIT IRQ): the machine already counts as past the instruction
    this.irqWaitStall = false;
    this.waitIndex = 0;
    this.waitPolarity = false;
    this.waitDelay = -1;
    this.waitTargetPio = this.pio;
    this.dreqRx = this.pio.dreqRx_base + this.index;
    this.dreqTx = this.pio.dreqTx_base + this.index;
    // RP2350: with FJOIN_RX_PUT or FJOIN_RX_GET the RX FIFO storage is four registers the
    // state machine reads or writes by index (MOV from/to RXFIFO) instead of a FIFO.
    // The storage is the buffer of rxFIFO, which stays empty.
    this.rxRandomAccess = false;
    this.fifoStat = 0;
    this.irqTargetScratch = { targetPio: pio, irqBit: 0 };
    this.updateFifoStat();
  }
  /** Each word taken from the TX FIFO requests a new one from the DMA. */
  onTxPull() {
    this.updateFifoStat();
    this.rpchip.dma_requestDREQ(this.dreqTx, 1);
  }
  /** Each word put into the RX FIFO is a request to the DMA. */
  onRxPush() {
    this.updateFifoStat();
    this.rpchip.dma_requestDREQ(this.dreqRx, 1);
  }
  writeFIFO(value) {
    if (this.txFIFO.full) {
      this.pio.fdebug |= FDEBUG_TXOVER << this.index;
      return;
    }
    this.txFIFO.push(value);
    this.updateFifoStat();
    this.checkWait();
    if (this.txFIFO.full) {
      this.pio.checkInterrupts();
    }
  }
  readFIFO() {
    if (this.rxFIFO.empty) {
      this.pio.fdebug |= FDEBUG_RXUNDER << this.index;
      return 0;
    }
    const result = this.rxFIFO.pull();
    this.updateFifoStat();
    this.checkWait();
    if (this.rxFIFO.empty) {
      this.pio.checkInterrupts();
    }
    return result;
  }
  get status() {
    if (this.pio.isRp2040) {
      const statusN2 = this.execCtrl & 15;
      if (this.execCtrl & EXECCTRL_STATUS_SEL) {
        return this.rxFIFO.itemCount < statusN2 ? 4294967295 : 0;
      } else {
        return this.txFIFO.itemCount < statusN2 ? 4294967295 : 0;
      }
    }
    const statusN = this.execCtrl & 31;
    const statusSel = this.execCtrl >> 5 & 3;
    if (statusSel === 0) {
      return this.txFIFO.itemCount < statusN ? 4294967295 : 0;
    }
    if (statusSel === 1) {
      return this.rxFIFO.itemCount < statusN ? 4294967295 : 0;
    }
    if (statusSel === 2) {
      const block = statusN >> 3 & 3;
      if (block === 3) return 0;
      let target = this.pio;
      if (block === 1) target = this.pio.neighbour(-1);
      else if (block === 2) target = this.pio.neighbour(1);
      return target.irq & 1 << (statusN & 7) ? 4294967295 : 0;
    }
    return 0;
  }
  set enabled(value) {
    this._enabled = value;
    if (value) {
      this.pio.machinesRunning |= 1 << this.index;
    } else {
      this.pio.machinesRunning &= ~(1 << this.index);
    }
    this.rpchip.updatePioActiveLists();
  }
  get enabled() {
    return this._enabled;
  }
  jmpCondition(condition) {
    switch (condition) {
      // (no condition): Always
      case 0:
        return true;
      // !X: scratch X zero
      case 1:
        return this.x === 0;
      // X--: scratch X non-zero, post-decrement
      case 2: {
        const oldX = this.x;
        this.x = this.x - 1 >>> 0;
        return oldX !== 0;
      }
      // !Y: scratch Y zero
      case 3:
        return this.y === 0;
      // Y--: scratch Y non-zero, post-decrement
      case 4: {
        const oldY = this.y;
        this.y = this.y - 1 >>> 0;
        return oldY !== 0;
      }
      // X!=Y: scratch X not equal scratch Y
      case 5:
        return this.x >>> 0 !== this.y >>> 0;
      // PIN: branch on input pin
      case 6: {
        const { gpio } = this.rpchip;
        const jmpPin = this.jmpPin + this.pio.gpiobase;
        return jmpPin < gpio.length ? gpio[jmpPin].inputValue : false;
      }
      // !OSRE: output shift register not empty
      case 7:
        return this.outputShiftCount < this.pullThreshold;
    }
    this.pio.error(`jmpCondition with unsupported condition: ${condition}`);
    return false;
  }
  get inCountMask() {
    if (!this.pio.isRp2040) {
      const value = this.shiftCtrl & 31;
      return value ? (1 << value >>> 0) - 1 : 4294967295;
    }
    return 4294967295;
  }
  get inPins() {
    const gpioValues = this.rpchip.gpioValues(this.pio.gpiobase);
    const { inBase } = this;
    return inBase ? gpioValues << 32 - inBase | gpioValues >>> inBase : gpioValues;
  }
  inSourceValue(source) {
    switch (source) {
      // PINS
      case 0:
        return this.inPins & this.inCountMask;
      // X (scratch register X)
      case 1:
        return this.x;
      // Y (scratch register Y)
      case 2:
        return this.y;
      // NULL (all zeroes)
      case 3:
        return 0;
      // Reserved
      case 4:
        return 0;
      // Reserved for IN, STATUS for MOV
      case 5:
        return this.status;
      // ISR
      case 6:
        return this.inputShiftReg;
      // OSR
      case 7:
        return this.outputShiftReg;
    }
    this.pio.error(`inSourceValue with unsupported source: ${source}`);
    return 0;
  }
  writeOutValue(destination, value, bitCount) {
    if (this.execCtrl & EXECCTRL_INLINE_OUT_EN && (destination === 0 || destination === 4) && !(value >>> (this.execCtrl >> 19 & 31) & 1)) {
      this.setStickyActive(false);
      return;
    }
    switch (destination) {
      // PINS
      case 0:
        this.setOutPins(value);
        break;
      // X (scratch register X)
      case 1:
        this.x = value;
        break;
      // Y (scratch register Y)
      case 2:
        this.y = value;
        break;
      // NULL (discard data)
      case 3:
        break;
      // PINDIRS
      case 4:
        this.setOutPinDirs(value);
        break;
      // PC
      case 5:
        this.nextPC = value & 31;
        break;
      // ISR (also sets ISR shift counter to Bit count)
      case 6:
        this.inputShiftReg = value;
        this.inputShiftCount = bitCount;
        break;
      // EXEC (Execute OSR shift data as instruction)
      case 7:
        this.execOpcode = value;
        this.execValid = true;
        break;
    }
  }
  get pushThreshold() {
    const value = this.shiftCtrl >> 20 & 31;
    return value ? value : 32;
  }
  get pullThreshold() {
    const value = this.shiftCtrl >> 25 & 31;
    return value ? value : 32;
  }
  get sidesetCount() {
    return this.pinCtrl >> 29 & 7;
  }
  get setCount() {
    return this.pinCtrl >> 26 & 7;
  }
  get outCount() {
    return this.pinCtrl >> 20 & 63;
  }
  get inBase() {
    return this.pinCtrl >> 15 & 31;
  }
  get sidesetBase() {
    return this.pinCtrl >> 10 & 31;
  }
  get setBase() {
    return this.pinCtrl >> 5 & 31;
  }
  get outBase() {
    return this.pinCtrl >> 0 & 31;
  }
  get jmpPin() {
    return this.execCtrl >> 24 & 31;
  }
  get wrapTop() {
    return this.execCtrl >> 12 & 31;
  }
  get wrapBottom() {
    return this.execCtrl >> 7 & 31;
  }
  setOutPinDirs(value) {
    this.outPinDirection = value;
    this.pio.pinDirectionsChanged(value, this.outBase, this.outCount);
    if (this.execCtrl & EXECCTRL_OUT_STICKY) {
      this.latchSticky(true, value, this.outBase, this.outCount);
    }
  }
  setOutPins(value) {
    this.outPinValues = value;
    this.pio.pinValuesChanged(value, this.outBase, this.outCount);
    if (this.execCtrl & EXECCTRL_OUT_STICKY) {
      this.latchSticky(false, value, this.outBase, this.outCount);
    }
  }
  // Only called with OUT_STICKY set
  latchSticky(isDirs, value, firstPin, count) {
    this.stickyIsDirs = isDirs;
    this.stickyValue = value;
    this.stickyFirstPin = firstPin;
    this.stickyCount = count;
    this.setStickyActive(true);
  }
  setStickyActive(active) {
    if (active !== this.stickyActive) {
      this.stickyActive = active;
      this.pio.stickyChanged(this.index, active);
    }
  }
  /**
   * Writes the sticky pin state again. Every system clock cycle, enabled or not, and also
   * on the cycles a clock divider skips (measured on an RP2350A), before the machine's own
   * writes and after those of lower-numbered machines.
   */
  replaySticky() {
    if (this.stickyIsDirs) {
      this.pio.pinDirectionsChanged(this.stickyValue, this.stickyFirstPin, this.stickyCount);
    } else {
      this.pio.pinValuesChanged(this.stickyValue, this.stickyFirstPin, this.stickyCount);
    }
  }
  outInstruction(arg) {
    const bitCount = arg & 31;
    const destination = arg >> 5;
    if (bitCount === 0) {
      this.writeOutValue(destination, this.outputShiftReg, 32);
      this.outputShiftCount = 32;
    } else {
      if (this.shiftCtrl & SHIFTCTRL_OUT_SHIFTDIR) {
        const value = this.outputShiftReg & (1 << bitCount) - 1;
        this.outputShiftReg >>>= bitCount;
        this.writeOutValue(destination, value, bitCount);
      } else {
        const value = this.outputShiftReg >>> 32 - bitCount;
        this.outputShiftReg <<= bitCount;
        this.writeOutValue(destination, value, bitCount);
      }
      this.outputShiftCount += bitCount;
      if (this.outputShiftCount > 32) {
        this.outputShiftCount = 32;
      }
    }
  }
  executeInstruction(opcode2) {
    const arg = opcode2 & 255;
    switch (opcode2 >>> 13 & 7) {
      /* JMP */
      case 0:
        if (this.jmpCondition(arg >> 5)) {
          this.nextPC = arg & 31;
        }
        break;
      /* WAIT */
      case 1: {
        const polarity = !!(arg & 128);
        const source = arg >> 5 & 3;
        const index = arg & 31;
        switch (source) {
          // GPIO:
          case 0:
            this.wait(1 /* Pin */, polarity, index);
            break;
          // PIN:
          case 1:
            this.wait(1 /* Pin */, polarity, (index + this.inBase) % 32);
            break;
          // IRQ:
          case 2: {
            this.resolveIrqTarget(index, this.irqTargetScratch);
            this.wait(
              4 /* IRQ */,
              polarity,
              this.irqTargetScratch.irqBit,
              this.irqTargetScratch.targetPio
            );
            break;
          }
          // JMPPIN (RP2350): the JMP pin plus an offset of 0-3
          case 3:
            if (!this.pio.isRp2040) {
              this.wait(1 /* Pin */, polarity, this.jmpPin + (index & 3) & 31);
            }
            break;
        }
        break;
      }
      /* IN */
      case 2: {
        const bitCount = arg & 31;
        let sourceValue = this.inSourceValue(arg >> 5);
        if (bitCount == 0) {
          this.inputShiftReg = sourceValue;
          this.inputShiftCount = 32;
        } else {
          sourceValue &= (1 << bitCount) - 1;
          if (this.shiftCtrl & SHIFTCTRL_IN_SHIFTDIR) {
            this.inputShiftReg >>>= bitCount;
            this.inputShiftReg |= sourceValue << 32 - bitCount;
          } else {
            this.inputShiftReg <<= bitCount;
            this.inputShiftReg |= sourceValue;
          }
          this.inputShiftCount += bitCount;
          if (this.inputShiftCount > 32) {
            this.inputShiftCount = 32;
          }
        }
        if (this.shiftCtrl & SHIFTCTRL_AUTOPUSH && this.inputShiftCount >= this.pushThreshold) {
          if (this.rxRandomAccess) {
            this.onRxPush();
          } else if (!this.rxFIFO.full) {
            this.rxFIFO.push(this.inputShiftReg);
            this.onRxPush();
            this.pio.checkInterrupts();
          } else {
            this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
            this.wait(2 /* rxFIFO */, false, this.inputShiftReg);
          }
          this.inputShiftCount = 0;
          this.inputShiftReg = 0;
        }
        break;
      }
      /* OUT */
      case 3: {
        if (this.shiftCtrl & SHIFTCTRL_AUTOPULL && this.outputShiftCount >= this.pullThreshold) {
          this.outputShiftCount = 0;
          if (!this.txFIFO.empty) {
            this.outputShiftReg = this.txFIFO.pull();
            this.onTxPull();
            this.pio.checkInterrupts();
          } else {
            this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
            this.wait(5 /* Out */, false, arg);
          }
        }
        if (!this.waiting) {
          this.outInstruction(arg);
        }
        break;
      }
      /* PUSH/PULL */
      case 4: {
        const block = !!(arg & 1 << 5);
        const ifFullOrEmpty = !!(arg & 1 << 6);
        if (arg & 31) {
          if (!this.pio.isRp2040 && arg & 16 && !(arg & 96)) {
            this.movRxFifo(arg);
          }
          break;
        }
        if (arg & 128) {
          if (ifFullOrEmpty && this.outputShiftCount < this.pullThreshold) {
            break;
          }
          if (!this.txFIFO.empty) {
            this.outputShiftReg = this.txFIFO.pull();
            this.onTxPull();
            this.pio.checkInterrupts();
          } else {
            this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
            if (block) {
              this.wait(3 /* txFIFO */, false, 0);
            } else {
              this.outputShiftReg = this.x;
            }
          }
          this.outputShiftCount = 0;
        } else {
          if (ifFullOrEmpty && this.inputShiftCount < this.pushThreshold) {
            break;
          }
          if (this.rxRandomAccess) {
            this.onRxPush();
          } else if (!this.rxFIFO.full) {
            this.rxFIFO.push(this.inputShiftReg);
            this.onRxPush();
            this.pio.checkInterrupts();
          } else {
            this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
            if (block) {
              this.wait(2 /* rxFIFO */, false, this.inputShiftReg);
            }
          }
          this.inputShiftReg = 0;
          this.inputShiftCount = 0;
        }
        break;
      }
      /* MOV */
      case 5: {
        const source = arg & 7;
        const op = arg >> 3 & 3;
        const destination = arg >> 5 & 7;
        const value = this.inSourceValue(source);
        const transformedValue = this.transformMovValue(value, op) >>> 0;
        this.setMovDestination(destination, transformedValue);
        break;
      }
      /* IRQ */
      case 6: {
        if (arg & 128) {
          break;
        }
        const clear = !!(arg & 64);
        const wait = !!(arg & 32);
        this.resolveIrqTarget(arg & 31, this.irqTargetScratch);
        const { targetPio, irqBit } = this.irqTargetScratch;
        if (targetPio.irqDeferred) {
          targetPio.irqNext |= clear ? 1 << irqBit + 8 : 1 << irqBit;
        } else if (clear) {
          targetPio.irq &= ~(1 << irqBit);
          targetPio.irqUpdated();
        } else {
          targetPio.irq |= 1 << irqBit;
          targetPio.irqUpdated();
        }
        if (!clear) {
          if (wait) {
            this.irqWaitStall = true;
            this.wait(4 /* IRQ */, false, irqBit, targetPio);
          }
        }
        break;
      }
      /* SET */
      case 7: {
        const data = arg & 31;
        const destination = arg >> 5;
        switch (destination) {
          case 0:
            this.setSetPins(data);
            break;
          case 1:
            this.x = data;
            break;
          case 2:
            this.y = data;
            break;
          case 4:
            this.setSetPinDirs(data);
            break;
        }
        break;
      }
    }
    const { sidesetCount, execCtrl } = this;
    const delaySideset = opcode2 >> 8 & 31;
    const sideEn = !!(execCtrl & EXECCTRL_SIDE_EN);
    const delay = delaySideset & (1 << 5 - sidesetCount) - 1;
    if (sidesetCount && (!sideEn || delaySideset & 16)) {
      const sideset = delaySideset >> 5 - sidesetCount;
      this.setSideset(sideset, sideEn ? sidesetCount - 1 : sidesetCount);
    }
    if (this.execValid) {
      this.execValid = false;
      this.remainingDelay += 1 + delay;
      this.executeInstruction(this.execOpcode);
    } else if (this.waiting) {
      if (this.waitDelay < 0) {
        this.waitDelay = delay;
      }
      if (!(this.irqWaitStall && this.pio.irqDeferred)) {
        this.checkWait();
      }
    } else {
      this.remainingDelay += delay;
    }
  }
  // With autopull the OSR is refilled as soon as it is empty and the TX FIFO has data, at the
  // end of the cycle that emptied it, rather than at the next OUT (RP2350A).
  autoPullRefill() {
    if (this.shiftCtrl & SHIFTCTRL_AUTOPULL && !this.waiting && this.outputShiftCount >= this.pullThreshold && !this.txFIFO.empty) {
      this.outputShiftCount = 0;
      this.outputShiftReg = this.txFIFO.pull();
      this.onTxPull();
      this.pio.checkInterrupts();
    }
  }
  // A forced instruction that stalls keeps retrying while the machine is disabled, which sets
  // the stall flags again on every cycle.
  refreshForcedStall() {
    if (this.waiting && this.execCtrl & EXECCTRL_EXEC_STALLED && !this._enabled) {
      if (this.waitType === 2 /* rxFIFO */) this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
      else if (this.waitType === 3 /* txFIFO */ || this.waitType === 5 /* Out */)
        this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
    }
  }
  // Writes the resolved target into `out` (the caller's own IrqTarget, e.g.
  // irqTargetScratch below) instead of returning a fresh object — an object-literal
  // return heap-allocates in C, and this is called on every IRQ-related PIO
  // instruction (WAIT-on-IRQ, SET/CLEAR-IRQ). An out-param needs no allocation.
  resolveIrqTarget(irqField, out) {
    const pio = this.pio;
    if (pio.isRp2040) {
      const rel = !!(irqField & 16);
      const irqBit = rel ? irqField & 4 | (irqField & 3) + this.index & 3 : irqField & 7;
      out.targetPio = pio;
      out.irqBit = irqBit;
      return;
    }
    const idxMode = irqField >> 3 & 3;
    const irqNum = irqField & 7;
    switch (idxMode) {
      case 0:
        out.targetPio = pio;
        out.irqBit = irqNum;
        return;
      case 1:
        out.targetPio = pio.neighbour(-1);
        out.irqBit = irqNum;
        return;
      case 2:
        out.targetPio = pio;
        out.irqBit = irqNum & 4 | irqNum + this.index & 3;
        return;
      case 3:
        out.targetPio = pio.neighbour(1);
        out.irqBit = irqNum;
        return;
      default:
        out.targetPio = pio;
        out.irqBit = irqNum;
    }
  }
  wait(type, polarity, index, targetPio) {
    this.waiting = true;
    this.waitType = type;
    this.waitPolarity = polarity;
    this.waitIndex = index;
    this.waitDelay = -1;
    this.waitTargetPio = targetPio ?? this.pio;
  }
  /** One system clock cycle: the sticky write, then the machine if it is enabled. */
  step() {
    if (this.stickyActive) {
      this.replaySticky();
    }
    if (this._enabled) {
      this.stepUnchecked();
    }
  }
  /** Steps the machine, assuming the caller has already checked `enabled` and replayed the sticky write. */
  stepUnchecked() {
    if (this.clockDiv !== 256) {
      if (this.clockDiv < 256) {
        if (this.zeroDivLeft === 0) this.zeroDivLeft = 65536;
        if (--this.zeroDivLeft > 0) return;
        this.zeroDivFrac += this.clockDiv;
        if (this.zeroDivFrac >= 256) {
          this.zeroDivFrac -= 256;
          this.zeroDivLeft = 1;
        } else {
          this.zeroDivLeft = 65536;
        }
      } else {
        this.curClockPhase += 256;
        if (this.curClockPhase < this.clockDiv) {
          return;
        }
        this.curClockPhase -= this.clockDiv;
      }
    }
    this.cycles++;
    if (this.remainingDelay > 0) {
      this.remainingDelay--;
      return;
    }
    if (this.waiting) {
      const irqWait = this.waitType === 4 /* IRQ */ && this.pio.irqDeferred;
      this.checkWait();
      if (this.waiting) {
        this.cycles++;
        return;
      }
      if (irqWait) {
        return;
      }
      if (this.remainingDelay > 0) {
        this.remainingDelay--;
        return;
      }
    }
    this.pc = this.nextPC & 31;
    this.nextPC = this.pc === this.wrapTop ? this.wrapBottom : this.pc + 1;
    this.executeInstruction(this.pio.instructions[this.pc]);
    this.autoPullRefill();
  }
  setSetPinDirs(value) {
    this.pio.pinDirectionsChanged(value, this.setBase, this.setCount);
    if (this.execCtrl & EXECCTRL_OUT_STICKY) {
      this.latchSticky(true, value, this.setBase, this.setCount);
    }
  }
  setSetPins(value) {
    this.pio.pinValuesChanged(value, this.setBase, this.setCount);
    if (this.execCtrl & EXECCTRL_OUT_STICKY) {
      this.latchSticky(false, value, this.setBase, this.setCount);
    }
  }
  setSideset(value, count) {
    if (this.execCtrl & EXECCTRL_SIDE_PINDIR) {
      this.pio.pinDirectionsChanged(value, this.sidesetBase, count);
    } else {
      this.pio.pinValuesChanged(value, this.sidesetBase, count);
    }
  }
  transformMovValue(value, op) {
    switch (op) {
      case 0:
        return value;
      case 1:
        return ~value;
      case 2:
        return bitReverse(value);
      case 3:
      default:
        return value;
    }
  }
  setMovDestination(destination, value) {
    switch (destination) {
      // PINS
      case 0:
        this.setOutPins(value);
        break;
      // X (scratch register X)
      case 1:
        this.x = value;
        break;
      // Y (scratch register Y)
      case 2:
        this.y = value;
        break;
      // PINDIRS (RP2350; reserved on RP2040)
      case 3:
        if (!this.pio.isRp2040) {
          this.setOutPinDirs(value);
        }
        break;
      // EXEC
      case 4:
        this.execOpcode = value;
        this.execValid = true;
        break;
      // PC
      case 5:
        this.nextPC = value & 31;
        break;
      // ISR (Input shift counter is reset to 0 by this operation, i.e. empty)
      case 6:
        this.inputShiftReg = value;
        this.inputShiftCount = 0;
        break;
      // OSR (Output shift counter is reset to 0 by this operation, i.e. full)
      case 7:
        this.outputShiftReg = value;
        this.outputShiftCount = 0;
        break;
    }
  }
  readUint32(offset) {
    switch (offset + SM0_CLKDIV) {
      case SM0_CLKDIV:
        return this.clockDiv / 256 << 16 | (this.clockDiv & 255) << 8 >>> 0;
      case SM0_EXECCTRL:
        return this.execCtrl;
      case SM0_SHIFTCTRL:
        return this.shiftCtrl;
      case SM0_ADDR:
        return !this._enabled || this.waiting && this.irqWaitStall ? this.nextPC : this.pc;
      case SM0_INSTR:
        return this.pio.instructions[this.pc];
      case SM0_PINCTRL:
        return this.pinCtrl;
    }
    this.pio.error(`Read from invalid state machine register: ${offset}`);
    return 0;
  }
  writeUint32(offset, value) {
    switch (offset + SM0_CLKDIV) {
      case SM0_CLKDIV:
        this.clockDiv = (value >>> 16) * 256 + (value >>> 8 & 255);
        break;
      case SM0_EXECCTRL:
        this.execCtrl = (value & 2147483647 | this.execCtrl & 2147483648) >>> 0;
        if (!(this.execCtrl & EXECCTRL_OUT_STICKY)) {
          this.setStickyActive(false);
        }
        break;
      case SM0_SHIFTCTRL:
        this.writeShiftCtrl(value);
        break;
      case SM0_ADDR:
        break;
      case SM0_INSTR:
        if (this.execCtrl & EXECCTRL_EXEC_STALLED) {
          this.waiting = false;
          this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
        }
        this.irqWaitStall = false;
        this.executeInstruction(value & 65535);
        this.autoPullRefill();
        if (this.waiting && !this.irqWaitStall) {
          this.execCtrl |= EXECCTRL_EXEC_STALLED;
        }
        break;
      case SM0_PINCTRL:
        this.pinCtrl = value;
        break;
      default:
        this.pio.error(`Write to invalid state machine register: ${offset}`);
    }
  }
  /** Gives the FIFOs the sizes for a SHIFTCTRL value. Returns true if that replaced them. */
  resizeFifos(shiftCtrl) {
    const joinRx = !!(shiftCtrl & SHIFTCTRL_FJOIN_RX);
    const joinTx = !!(shiftCtrl & SHIFTCTRL_FJOIN_TX);
    let rxSize = 4;
    let txSize = 4;
    if (joinRx && joinTx && !this.pio.isRp2040) {
      rxSize = 0;
      txSize = 0;
    } else if (joinRx) {
      rxSize = 8;
      txSize = 0;
    } else if (joinTx) {
      rxSize = 0;
      txSize = 8;
    }
    if (rxSize === this.rxFIFO.capacity && txSize === this.txFIFO.capacity) {
      return false;
    }
    this.rxFIFO = new FIFO(rxSize);
    this.txFIFO = new FIFO(txSize);
    return true;
  }
  writeShiftCtrl(value) {
    if (!this.pio.isRp2040 && value & (SHIFTCTRL_FJOIN_RX_PUT2 | SHIFTCTRL_FJOIN_RX_GET2)) {
      value &= ~(SHIFTCTRL_FJOIN_RX | SHIFTCTRL_FJOIN_TX);
    }
    const resized = this.resizeFifos(value);
    if (!resized && (value ^ this.shiftCtrl) & (SHIFTCTRL_FJOIN_RX | SHIFTCTRL_FJOIN_TX | SHIFTCTRL_FJOIN_RX_PUT2 | SHIFTCTRL_FJOIN_RX_GET2)) {
      this.rxFIFO.reset();
    }
    this.rxRandomAccess = !this.pio.isRp2040 && !!(value & (SHIFTCTRL_FJOIN_RX_PUT2 | SHIFTCTRL_FJOIN_RX_GET2));
    this.shiftCtrl = value;
    this.updateFifoStat();
  }
  // MOV RXFIFO[index], ISR and MOV OSR, RXFIFO[index] (RP2350). The index is Y (modulo 4) or an immediate.
  movRxFifo(arg) {
    if (this.rxFIFO.capacity < 4) return;
    const index = arg & 8 ? arg & 3 : this.y & 3;
    const storage = this.rxFIFO.buffer;
    if (arg & 128) {
      this.outputShiftReg = storage[index];
      this.outputShiftCount = 0;
    } else if (this.rxRandomAccess) {
      if (this.shiftCtrl & SHIFTCTRL_FJOIN_RX_PUT2) storage[index] = this.inputShiftReg;
      this.onRxPush();
    } else {
      if (!this.rxFIFO.full) {
        this.rxFIFO.push(this.inputShiftReg);
        this.onRxPush();
        this.pio.checkInterrupts();
      } else {
        this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
      }
    }
  }
  updateFifoStat() {
    const result = (this.txFIFO.empty ? FSTAT_TXEMPTY : 0) | (this.txFIFO.full ? FSTAT_TXFULL : 0) | (this.rxFIFO.empty ? FSTAT_RXEMPTY : 0) | (this.rxFIFO.full ? FSTAT_RXFULL : 0);
    this.fifoStat = result << this.index;
  }
  restart() {
    this.cycles = 0;
    this.remainingDelay = 0;
    this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
    this.irqWaitStall = false;
    this.inputShiftCount = 0;
    this.outputShiftCount = 32;
    this.inputShiftReg = 0;
    this.waiting = false;
    this.setStickyActive(false);
  }
  /** Resets the machine with its registers, which a restart by CTRL leaves alone. */
  reset() {
    this.enabled = false;
    this.restart();
    this.clkDivRestart();
    this.x = 0;
    this.y = 0;
    this.pc = 0;
    this.nextPC = 0;
    this.execOpcode = 0;
    this.execValid = false;
    this.outputShiftReg = 0;
    this.clockDiv = 256;
    this.execCtrl = 31 << 12;
    this.writeShiftCtrl(3 << 18);
    this.pinCtrl = 5 << 26;
    this.outPinValues = 0;
    this.outPinDirection = 0;
    this.waitDelay = -1;
    this.rxFIFO.reset();
    this.txFIFO.reset();
    this.updateFifoStat();
  }
  clkDivRestart() {
    this.curClockPhase = 0;
    this.zeroDivLeft = 0;
    this.zeroDivFrac = 0;
  }
  checkWait() {
    if (!this.waiting) {
      return;
    }
    switch (this.waitType) {
      case 4 /* IRQ */: {
        const targetPio = this.waitTargetPio;
        const irqValue = !!(targetPio.irq & 1 << this.waitIndex);
        if (irqValue === this.waitPolarity) {
          this.waiting = false;
          if (targetPio.irqDeferred) {
            if (irqValue) targetPio.irqNext |= 1 << this.waitIndex + 8;
          } else {
            if (irqValue) {
              targetPio.irq &= ~(1 << this.waitIndex);
            }
            if (targetPio !== this.pio) {
              targetPio.irqUpdated();
            }
          }
        }
        break;
      }
      case 1 /* Pin */: {
        if (this.waitIndex < this.rpchip.gpio.length && this.rpchip.gpio[this.waitIndex + this.pio.gpiobase].inputValue === this.waitPolarity) {
          this.waiting = false;
        }
        break;
      }
      case 2 /* rxFIFO */: {
        if (!this.rxFIFO.full) {
          this.rxFIFO.push(this.waitIndex);
          this.waiting = false;
          this.onRxPush();
          this.pio.checkInterrupts();
        } else {
          this.pio.fdebug |= FDEBUG_RXSTALL << this.index;
        }
        break;
      }
      case 3 /* txFIFO */: {
        if (!this.txFIFO.empty) {
          this.outputShiftReg = this.txFIFO.pull();
          this.waiting = false;
          this.onTxPull();
          this.pio.checkInterrupts();
        } else {
          this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
        }
        break;
      }
      case 5 /* Out */: {
        if (!this.txFIFO.empty) {
          this.outputShiftReg = this.txFIFO.pull();
          this.outInstruction(this.waitIndex);
          this.waiting = false;
          this.onTxPull();
          this.pio.checkInterrupts();
        } else {
          this.pio.fdebug |= FDEBUG_TXSTALL << this.index;
        }
        break;
      }
    }
    if (!this.waiting) {
      this.irqWaitStall = false;
      this.remainingDelay += this.waitDelay;
      this.execCtrl &= ~EXECCTRL_EXEC_STALLED;
    }
  }
  transferState(s) {
    this._enabled = s.bool(this._enabled);
    this.x = s.i32(this.x);
    this.y = s.i32(this.y);
    this.pc = s.i32(this.pc);
    this.inputShiftReg = s.i32(this.inputShiftReg);
    this.inputShiftCount = s.i32(this.inputShiftCount);
    this.outputShiftReg = s.i32(this.outputShiftReg);
    this.outputShiftCount = s.i32(this.outputShiftCount);
    this.cycles = s.i32(this.cycles);
    this.execOpcode = s.i32(this.execOpcode);
    this.execValid = s.bool(this.execValid);
    this.nextPC = s.i32(this.nextPC);
    this.clockDiv = s.i32(this.clockDiv);
    this.curClockPhase = s.i32(this.curClockPhase);
    this.zeroDivLeft = s.i32(this.zeroDivLeft);
    this.irqWaitStall = s.bool(this.irqWaitStall);
    this.zeroDivFrac = s.i32(this.zeroDivFrac);
    this.remainingDelay = s.i32(this.remainingDelay);
    this.execCtrl = s.i32(this.execCtrl);
    this.shiftCtrl = s.i32(this.shiftCtrl);
    this.resizeFifos(this.shiftCtrl);
    this.rxRandomAccess = !this.pio.isRp2040 && !!(this.shiftCtrl & (SHIFTCTRL_FJOIN_RX_PUT2 | SHIFTCTRL_FJOIN_RX_GET2));
    this.pinCtrl = s.i32(this.pinCtrl);
    this.outPinValues = s.i32(this.outPinValues);
    this.outPinDirection = s.i32(this.outPinDirection);
    this.stickyActive = s.bool(this.stickyActive);
    this.stickyIsDirs = s.bool(this.stickyIsDirs);
    this.stickyValue = s.i32(this.stickyValue);
    this.stickyFirstPin = s.i32(this.stickyFirstPin);
    this.stickyCount = s.i32(this.stickyCount);
    this.waiting = s.bool(this.waiting);
    this.waitType = s.i32(this.waitType);
    this.waitIndex = s.i32(this.waitIndex);
    this.waitPolarity = s.bool(this.waitPolarity);
    this.waitDelay = s.i32(this.waitDelay);
    this.waitTargetPio = this.rpchip.pio[s.i32(this.waitTargetPio.index)];
    this.fifoStat = s.i32(this.fifoStat);
    this.rxFIFO.transferState(s);
    this.txFIFO.transferState(s);
  }
};
var RPPIO = class extends BasePeripheral {
  constructor(rpchip, name, firstIrq, index, dreqRx_base, dreqTx_base, irqFlagCount) {
    super(rpchip, name);
    this.firstIrq = firstIrq;
    this.index = index;
    this.dreqRx_base = dreqRx_base;
    this.dreqTx_base = dreqTx_base;
    this.irqFlagCount = irqFlagCount;
    this.instructions = new Uint32Array(32);
    this.machines = [
      new StateMachine(this.rpchip, this, 0),
      new StateMachine(this.rpchip, this, 1),
      new StateMachine(this.rpchip, this, 2),
      new StateMachine(this.rpchip, this, 3)
    ];
    this.machinesRunning = 0;
    // Machines with a sticky pin write; they are stepped even when disabled.
    this.machinesSticky = 0;
    this.fdebug = 0;
    this.inputSyncBypass = 0;
    this.irq = 0;
    // RP2350: while the chip steps its state machines, their flag changes collect here (sets in
    // bits 0-7, clears in bits 8-15) and take effect at the end of the cycle, a set winning over
    // a clear. Every machine in every PIO sees the flags as they were at the start of the cycle
    // (measured on an RP2350B). Empty outside the chip's cycle loop.
    this.irqDeferred = false;
    this.irqNext = 0;
    // Fixed by the chip type. readonly, so the save-state coverage test can tell.
    this.isRp2040 = this.rpchip.identifier == "rp2040";
    // RP2350 (see RPPIO2350)
    this.gpiobase = 0;
    this.pinValues = 0;
    this.pinDirections = 0;
    this.oldPinValues = 0;
    this.oldPinDirections = 0;
    // Left over from the old run() API; nothing assigns a timer any more. Not saved.
    this.runTimer = null;
    this.irq0IntEnable = 0;
    this.irq0IntForce = 0;
    this.irq1IntEnable = 0;
    this.irq1IntForce = 0;
  }
  /** Resets the block; the instruction memory keeps its contents (measured on an RP2350A). */
  reset() {
    for (const machine of this.machines) {
      machine.reset();
    }
    this.fdebug = 0;
    this.inputSyncBypass = 0;
    this.irq = 0;
    this.irqNext = 0;
    this.irq0IntEnable = 0;
    this.irq0IntForce = 0;
    this.irq1IntEnable = 0;
    this.irq1IntForce = 0;
    this.pinValues = 0;
    this.pinDirections = 0;
    this.checkChangedPins();
    this.gpiobase = 0;
    this.irqUpdated();
  }
  /** The PIO block `delta` positions up (or down) from this one, wrapping around. */
  neighbour(delta) {
    const count = this.rpchip.pio.length;
    return this.rpchip.pio[(this.index + count + delta) % count];
  }
  get intMask() {
    return (1 << this.irqFlagCount) - 1 << 8 | 255;
  }
  /** What a DREQ of this block asks for: room in the TX FIFOs (0-3), words in the RX FIFOs (4-7). */
  dmaRequests(index) {
    const machine = this.machines[index & 3];
    if (index & 4) return machine.rxFIFO.itemCount;
    return machine.txFIFO.capacity - machine.txFIFO.itemCount;
  }
  /** The machines the chip has to step: the enabled ones and those with a sticky pin write. */
  get machinesActive() {
    return this.machinesRunning | this.machinesSticky;
  }
  get stopped() {
    return !this.machinesActive;
  }
  stickyChanged(index, active) {
    if (active) {
      this.machinesSticky |= 1 << index;
    } else {
      this.machinesSticky &= ~(1 << index);
    }
    this.rpchip.updatePioActiveLists();
  }
  get intRaw() {
    return (this.irq & (1 << this.irqFlagCount) - 1) << 8 | (!this.machines[3].txFIFO.full ? 128 : 0) | (!this.machines[2].txFIFO.full ? 64 : 0) | (!this.machines[1].txFIFO.full ? 32 : 0) | (!this.machines[0].txFIFO.full ? 16 : 0) | (!this.machines[3].rxFIFO.empty ? 8 : 0) | (!this.machines[2].rxFIFO.empty ? 4 : 0) | (!this.machines[1].rxFIFO.empty ? 2 : 0) | (!this.machines[0].rxFIFO.empty ? 1 : 0);
  }
  get irq0IntStatus() {
    return this.intRaw & this.irq0IntEnable | this.irq0IntForce;
  }
  get irq1IntStatus() {
    return this.intRaw & this.irq1IntEnable | this.irq1IntForce;
  }
  readUint32(offset) {
    if (!this.isRp2040 && isRp2350Register(offset)) {
      return readRp2350Register(this, offset);
    }
    if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
      return this.machines[0].readUint32(offset - SM0_CLKDIV);
    }
    if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
      return this.machines[1].readUint32(offset - SM1_CLKDIV);
    }
    if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
      return this.machines[2].readUint32(offset - SM2_CLKDIV);
    }
    if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
      return this.machines[3].readUint32(offset - SM3_CLKDIV);
    }
    switch (offset) {
      case CTRL:
        return this.machinesRunning;
      case FSTAT:
        return this.machines[0].fifoStat | this.machines[1].fifoStat | this.machines[2].fifoStat | this.machines[3].fifoStat;
      case FDEBUG:
        for (let index = 0; index < 4; index++) this.machines[index].refreshForcedStall();
        return this.fdebug;
      case FLEVEL:
        return this.machines[0].txFIFO.itemCount & 15 | (this.machines[0].rxFIFO.itemCount & 15) << 4 | (this.machines[1].txFIFO.itemCount & 15) << 8 | (this.machines[1].rxFIFO.itemCount & 15) << 12 | (this.machines[2].txFIFO.itemCount & 15) << 16 | (this.machines[2].rxFIFO.itemCount & 15) << 20 | (this.machines[3].txFIFO.itemCount & 15) << 24 | (this.machines[3].rxFIFO.itemCount & 15) << 28;
      case RXF0:
        return this.machines[0].readFIFO();
      case RXF1:
        return this.machines[1].readFIFO();
      case RXF2:
        return this.machines[2].readFIFO();
      case RXF3:
        return this.machines[3].readFIFO();
      case IRQ_REG:
        return this.irq;
      case IRQ_FORCE:
        return 0;
      case INPUT_SYNC_BYPASS:
        return this.inputSyncBypass;
      case DBG_PADOUT:
        return this.pinValues;
      case DBG_PADOE:
        return this.pinDirections;
      case DBG_CFGINFO:
        return this.isRp2040 ? 2098180 : 270533636;
      case INTR4:
        return this.intRaw;
      case IRQ0_INTE2:
        return this.irq0IntEnable;
      case IRQ0_INTF2:
        return this.irq0IntForce;
      case IRQ0_INTS2:
        return this.irq0IntStatus;
      case IRQ1_INTE2:
        return this.irq1IntEnable;
      case IRQ1_INTF2:
        return this.irq1IntForce;
      case IRQ1_INTS2:
        return this.irq1IntStatus;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (!this.isRp2040 && isRp2350Register(offset)) {
      writeRp2350Register(this, offset, value);
      return;
    }
    if (offset >= INSTR_MEM0 && offset <= INSTR_MEM31) {
      const index = offset - INSTR_MEM0 >> 2;
      this.instructions[index] = value & 65535;
      return;
    }
    if (offset >= SM0_CLKDIV && offset <= SM0_PINCTRL) {
      this.machines[0].writeUint32(offset - SM0_CLKDIV, value);
      return;
    }
    if (offset >= SM1_CLKDIV && offset <= SM1_PINCTRL) {
      this.machines[1].writeUint32(offset - SM1_CLKDIV, value);
      return;
    }
    if (offset >= SM2_CLKDIV && offset <= SM2_PINCTRL) {
      this.machines[2].writeUint32(offset - SM2_CLKDIV, value);
      return;
    }
    if (offset >= SM3_CLKDIV && offset <= SM3_PINCTRL) {
      this.machines[3].writeUint32(offset - SM3_CLKDIV, value);
      return;
    }
    switch (offset) {
      case CTRL: {
        for (let index = 0; index < 4; index++) {
          this.machines[index].enabled = value & 1 << index ? true : false;
          if (value & 1 << 4 + index) {
            this.machines[index].restart();
          }
          if (value & 1 << 8 + index) {
            this.machines[index].clkDivRestart();
          }
        }
        if (!this.isRp2040) {
          controlNeighbourPios(this, value);
        }
        break;
      }
      case FDEBUG:
        this.fdebug &= ~this.rawWriteValue;
        break;
      case TXF0:
        this.machines[0].writeFIFO(value);
        break;
      case TXF1:
        this.machines[1].writeFIFO(value);
        break;
      case TXF2:
        this.machines[2].writeFIFO(value);
        break;
      case TXF3:
        this.machines[3].writeFIFO(value);
        break;
      case IRQ_REG:
        this.irq &= ~this.rawWriteValue;
        this.irqUpdated();
        break;
      case INPUT_SYNC_BYPASS:
        this.inputSyncBypass = value;
        break;
      case IRQ_FORCE:
        this.irq |= value;
        this.irqUpdated();
        break;
      case IRQ0_INTE2:
        this.irq0IntEnable = value & this.intMask;
        this.checkInterrupts();
        break;
      case IRQ0_INTF2:
        this.irq0IntForce = value & this.intMask;
        this.checkInterrupts();
        break;
      case IRQ1_INTE2:
        this.irq1IntEnable = value & this.intMask;
        this.checkInterrupts();
        break;
      case IRQ1_INTF2:
        this.irq1IntForce = value & this.intMask;
        this.checkInterrupts();
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  getPinValue(chip_gpio_index) {
    const index = chip_gpio_index - this.gpiobase;
    if (index < 0 || index > 31) return false;
    return !!(this.pinValues & 1 << index);
  }
  getPinOutputEnabled(chip_gpio_index) {
    const index = chip_gpio_index - this.gpiobase;
    if (index < 0 || index > 31) return false;
    return !!(this.pinDirections & 1 << index);
  }
  // Rotates `bits` left by `rot` (0-31), so that a pin group running past pin 31 continues at pin 0.
  rotateLeft(bits, rot) {
    return rot === 0 ? bits >>> 0 : (bits << rot | bits >>> 32 - rot) >>> 0;
  }
  // The pins covered by a group of `count` pins starting at `firstPin`.
  pinGroupMask(firstPin, count) {
    const low = count >= 32 ? 4294967295 : (1 << count) - 1 >>> 0;
    return this.rotateLeft(low, firstPin & 31);
  }
  pinValuesChanged(value, firstPin, count) {
    const mask = this.pinGroupMask(firstPin, count);
    const shifted = this.rotateLeft(value, firstPin & 31) & mask;
    this.pinValues = (this.pinValues & ~mask | shifted) & (this.isRp2040 ? 1073741823 : 4294967295);
  }
  pinDirectionsChanged(value, firstPin, count) {
    const mask = this.pinGroupMask(firstPin, count);
    const shifted = this.rotateLeft(value, firstPin & 31) & mask;
    this.pinDirections = (this.pinDirections & ~mask | shifted) & (this.isRp2040 ? 1073741823 : 4294967295);
  }
  checkInterrupts() {
    const { firstIrq } = this;
    this.rpchip.setInterrupt(firstIrq, !!this.irq0IntStatus);
    this.rpchip.setInterrupt(firstIrq + 1, !!this.irq1IntStatus);
  }
  irqUpdated() {
    for (const machine of this.machines) {
      machine.checkWait();
    }
    this.checkInterrupts();
  }
  /** Applies the flag changes of the cycle that just ended (see irqNext). */
  applyIrqNext() {
    const next = this.irqNext;
    this.irqNext = 0;
    this.irq = this.irq & ~(next >> 8) | next & 255;
    for (let i = 0; i < 4; i++) {
      const machine = this.machines[i];
      if (machine.waiting && !machine.enabled) machine.checkWait();
    }
    this.checkInterrupts();
  }
  checkChangedPins() {
    const changedPins = this.oldPinDirections ^ this.pinDirections | this.oldPinValues ^ this.pinValues;
    if (changedPins) {
      this.oldPinDirections = this.pinDirections;
      this.oldPinValues = this.pinValues;
      const { gpio } = this.rpchip;
      let remaining = changedPins;
      while (remaining) {
        const lowest = remaining & -remaining;
        gpio[31 - Math.clz32(lowest) + this.gpiobase].checkForUpdates();
        remaining ^= lowest;
      }
    }
  }
  step() {
    if (this.stopped) {
      return;
    }
    const active = this.machinesActive;
    for (let i = 0; i < this.machines.length; i++) {
      if (active & 1 << i) {
        this.machines[i].step();
      }
    }
    this.checkChangedPins();
  }
  stop() {
    for (const machine of this.machines) {
      machine.enabled = false;
    }
    if (this.runTimer) {
      clearTimeout(this.runTimer);
      this.runTimer = null;
    }
  }
  transferState(s) {
    s.u32array(this.instructions, 32);
    this.machinesRunning = s.i32(this.machinesRunning);
    this.fdebug = s.i32(this.fdebug);
    this.inputSyncBypass = s.i32(this.inputSyncBypass);
    this.irq = s.i32(this.irq);
    this.gpiobase = s.i32(this.gpiobase);
    this.pinValues = s.i32(this.pinValues);
    this.pinDirections = s.i32(this.pinDirections);
    this.oldPinValues = s.i32(this.oldPinValues);
    this.oldPinDirections = s.i32(this.oldPinDirections);
    this.irq0IntEnable = s.i32(this.irq0IntEnable);
    this.irq0IntForce = s.i32(this.irq0IntForce);
    this.irq1IntEnable = s.i32(this.irq1IntEnable);
    this.irq1IntForce = s.i32(this.irq1IntForce);
    this.machinesSticky = 0;
    for (const machine of this.machines) {
      machine.transferState(s);
      if (machine.stickyActive) this.machinesSticky |= 1 << machine.index;
    }
  }
};

// src/peripherals/pll.ts
var PLL_CS = 0;
var PLL_PWR = 4;
var PLL_FBDIV_INT = 8;
var PLL_PRIM = 12;
var PLL_CS_LOCK = 1 << 31;
var PLL_CS_BYPASS = 1 << 8;
var PLL_CS_REFDIV_MASK = 63;
var PLL_FBDIV_INT_MASK = 4095;
var PLL_PRIM_POSTDIV1_SHIFT = 16;
var PLL_PRIM_POSTDIV2_SHIFT = 12;
var PLL_PRIM_POSTDIV_MASK = 7;
var RPPLL = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.cs = 1;
    // REFDIV = 1
    this.pwr = 45;
    // VCO and post dividers powered down
    this.fbdivInt = 0;
    this.prim = 487424;
  }
  // POSTDIV1 = 7, POSTDIV2 = 7
  get refdiv() {
    return this.cs & PLL_CS_REFDIV_MASK;
  }
  get fbdiv() {
    return this.fbdivInt & PLL_FBDIV_INT_MASK;
  }
  get postdiv1() {
    return this.prim >>> PLL_PRIM_POSTDIV1_SHIFT & PLL_PRIM_POSTDIV_MASK;
  }
  get postdiv2() {
    return this.prim >>> PLL_PRIM_POSTDIV2_SHIFT & PLL_PRIM_POSTDIV_MASK;
  }
  /** PLL output frequency, in Hz, derived from the current register values. */
  get frequency() {
    const refFreq = this.rpchip.xoscFreq / (this.refdiv || 1);
    if (this.cs & PLL_CS_BYPASS) {
      return refFreq;
    }
    const postdiv = (this.postdiv1 || 1) * (this.postdiv2 || 1);
    return Math.min(refFreq * this.fbdiv / postdiv, 16e8);
  }
  readUint32(offset) {
    switch (offset) {
      case PLL_CS:
        return this.cs | PLL_CS_LOCK;
      case PLL_PWR:
        return this.pwr;
      case PLL_FBDIV_INT:
        return this.fbdivInt;
      case PLL_PRIM:
        return this.prim;
      default:
        return super.readUint32(offset);
    }
  }
  writeUint32(offset, value) {
    switch (offset) {
      case PLL_CS:
        this.cs = value;
        break;
      case PLL_PWR:
        this.pwr = value;
        break;
      case PLL_FBDIV_INT:
        this.fbdivInt = value;
        break;
      case PLL_PRIM:
        this.prim = value;
        break;
      default:
        super.writeUint32(offset, value);
        return;
    }
    this.rpchip.updateClocks();
  }
  transferState(s) {
    this.cs = s.i32(this.cs);
    this.pwr = s.i32(this.pwr);
    this.fbdivInt = s.i32(this.fbdivInt);
    this.prim = s.i32(this.prim);
  }
};

// src/utils/timer32.ts
function modulo(value, divisor) {
  return value - Math.floor(value / divisor) * divisor;
}
var Timer32 = class {
  constructor(label, clock, baseFreq) {
    this.label = label;
    this.clock = clock;
    this.baseFreq = baseFreq;
    this.baseValue = 0;
    this.baseNanos = 0;
    this.topValue = 4294967295;
    /** Can have a fraction. */
    this.prescalerValue = 1;
    this.timerMode = 0 /* Increment */;
    this.enabled = true;
    this.listeners = [];
  }
  reset() {
    this.baseNanos = this.clock.nanos;
    this.baseValue = 0;
    this.updated();
  }
  set(value, zigZagDown = false) {
    this.baseValue = zigZagDown ? this.topValue * 2 + 1 - value : value;
    this.baseNanos = this.clock.nanos;
    this.updated();
  }
  /**
   * Advances the counter by the given amount. Note that this will
   * decrease the counter if the timer is running in Decrement mode.
   *
   * @param delta The value to add to the counter. Can be negative.
   */
  advance(delta) {
    this.baseValue += delta;
  }
  /** Counts per period of the timer. */
  get period() {
    const top = this.topValue;
    return this.timerMode == 2 /* ZigZag */ ? top * 2 + 2 : top + 1;
  }
  /** Position within the period; in ZigZag mode, the second half counts down. */
  get rawCounter() {
    const { baseFreq, prescalerValue, baseNanos, baseValue, enabled, timerMode } = this;
    if (!baseFreq || !prescalerValue || !enabled) {
      return baseValue;
    }
    const ticks = (this.clock.nanos - baseNanos) / 1e9 * (baseFreq / prescalerValue);
    const count = timerMode == 1 /* Decrement */ ? baseValue - ticks : baseValue + ticks;
    return modulo(Math.floor(count + 0.5), this.period);
  }
  get counter() {
    let currentValue = this.rawCounter;
    if (this.timerMode == 2 /* ZigZag */ && currentValue > this.topValue) {
      currentValue = this.topValue * 2 + 1 - currentValue;
    }
    return currentValue >>> 0;
  }
  get top() {
    return this.topValue;
  }
  set top(value) {
    const { counter } = this;
    this.topValue = value;
    this.set(counter <= this.topValue ? counter : 0);
  }
  get frequency() {
    return this.baseFreq;
  }
  set frequency(value) {
    this.baseValue = this.counter;
    this.baseNanos = this.clock.nanos;
    this.baseFreq = value;
    this.updated();
  }
  get prescaler() {
    return this.prescalerValue;
  }
  set prescaler(value) {
    this.baseValue = this.counter;
    this.baseNanos = this.clock.nanos;
    this.enabled = this.prescalerValue !== 0;
    this.prescalerValue = value;
    this.updated();
  }
  toNanos(cycles) {
    const { baseFreq, prescalerValue } = this;
    const nanosPerCycle = 1e9 / (baseFreq / prescalerValue);
    return cycles * nanosPerCycle;
  }
  get enable() {
    return this.enabled;
  }
  set enable(value) {
    if (value !== this.enabled) {
      if (value) {
        this.baseNanos = this.clock.nanos;
      } else {
        this.baseValue = this.counter;
      }
      this.enabled = value;
      this.updated();
    }
  }
  get mode() {
    return this.timerMode;
  }
  set mode(value) {
    if (this.timerMode !== value) {
      const { counter } = this;
      this.timerMode = value;
      this.set(counter);
    }
  }
  updated() {
    for (const listener of this.listeners) {
      listener.fire();
    }
  }
  transferState(s) {
    this.baseValue = s.i32(this.baseValue);
    this.baseNanos = s.f64(this.baseNanos);
    this.topValue = s.u32(this.topValue);
    this.prescalerValue = s.f64(this.prescalerValue);
    this.timerMode = s.i32(this.timerMode);
    this.enabled = s.bool(this.enabled);
    this.baseFreq = s.i32(this.baseFreq);
  }
};
var Timer32PeriodicAlarmUpdateListener = class {
  constructor(alarm) {
    this.alarm = alarm;
  }
  fire() {
    this.alarm.onTimerUpdated();
  }
};
var Timer32PeriodicAlarm = class {
  constructor(label, timer, callback) {
    this.label = label;
    this.timer = timer;
    this.callback = callback;
    this.targetValue = 0;
    this.enabled = false;
    this.clockAlarm = this.timer.clock.createAlarm(this);
    timer.listeners.push(new Timer32PeriodicAlarmUpdateListener(this));
  }
  get enable() {
    return this.enabled;
  }
  set enable(value) {
    if (value !== this.enabled) {
      this.enabled = value;
      if (value && this.timer.enable) {
        this.schedule();
      } else {
        this.cancel();
      }
    }
  }
  get target() {
    return this.targetValue;
  }
  set target(value) {
    if (value === this.targetValue) {
      return;
    }
    this.targetValue = value;
    if (this.enabled && this.timer.enable) {
      this.cancel();
      this.schedule();
    }
  }
  fire() {
    this.callback.fire();
    if (this.enabled && this.timer.enable) {
      this.schedule();
    }
  }
  onTimerUpdated() {
    this.cancel();
    if (this.enabled && this.timer.enable) {
      this.schedule();
    }
  }
  schedule() {
    const { timer, targetValue } = this;
    if (targetValue > timer.top) {
      return;
    }
    const period = timer.period;
    const position = timer.rawCounter;
    let cycles;
    if (timer.mode === 2 /* ZigZag */) {
      const up = this.distance(targetValue - position, period);
      const down = this.distance(period - targetValue - position, period);
      cycles = up < down ? up : down;
    } else if (timer.mode === 1 /* Decrement */) {
      cycles = this.distance(position - targetValue, period);
    } else {
      cycles = this.distance(targetValue - position, period);
    }
    this.clockAlarm.schedule(timer.toNanos(cycles));
  }
  /**
   * Counts until the next crossing, given its offset from the position in the direction of
   * travel. An offset of 0 means "firing right now" and wraps to the next period.
   */
  distance(offset, period) {
    const counts = modulo(offset, period);
    return counts === 0 ? period : counts;
  }
  cancel() {
    this.clockAlarm.cancel();
  }
  transferState(s) {
    this.targetValue = s.i32(this.targetValue);
    this.enabled = s.bool(this.enabled);
  }
};

// src/peripherals/ppb.ts
var CPUID = 3328;
var ICSR = 3332;
var VTOR = 3336;
var SHPR2 = 3356;
var SHPR3 = 3360;
var SYST_CSR = 16;
var SYST_RVR = 20;
var SYST_CVR = 24;
var SYST_CALIB = 28;
var NVIC_ISER = 256;
var NVIC_ICER = 384;
var NVIC_ISPR = 512;
var NVIC_ICPR = 640;
var NVIC_IPR0 = 1024;
var NVIC_IPR1 = 1028;
var NVIC_IPR2 = 1032;
var NVIC_IPR3 = 1036;
var NVIC_IPR4 = 1040;
var NVIC_IPR5 = 1044;
var NVIC_IPR6 = 1048;
var NVIC_IPR7 = 1052;
var NMIPENDSET = 1 << 31;
var PENDSVSET = 1 << 28;
var PENDSVCLR = 1 << 27;
var PENDSTSET = 1 << 26;
var PENDSTCLR = 1 << 25;
var ISRPREEMPT = 1 << 23;
var ISRPENDING = 1 << 22;
var VECTPENDING_SHIFT = 12;
var VECTACTIVE_MASK = 511;
var VECTACTIVE_SHIFT = 0;
var RPPPB = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    // Systick
    this.systickCountFlag = false;
    this.systickClkSource = false;
    this.systickIntEnable = false;
    this.systickReload = 0;
    this.systickTimer = new Timer32(
      "PPB_systick_timer",
      this.rpchip.clock,
      this.rpchip.clkSys
    );
    this.systickAlarm = new Timer32PeriodicAlarm("PPB_systick_alarm", this.systickTimer, this);
    this.systickTimer.top = 16777215;
    this.systickTimer.mode = 1 /* Decrement */;
    this.systickAlarm.target = 0;
    this.systickAlarm.enable = true;
    this.reset();
  }
  fire() {
    this.systickCountFlag = true;
    if (this.systickIntEnable) {
      const rpchip = this.rpchip;
      rpchip.core0.pendingSystick = true;
      rpchip.core0.interruptsUpdated = true;
    }
    this.systickTimer.set(this.systickReload);
  }
  reset() {
    this.writeUint32ViaCore(SYST_CSR, 0, 0);
    this.writeUint32ViaCore(SYST_RVR, 16777215, 0);
    this.systickTimer.set(16777215);
  }
  readUint32ViaCore(offset, _core) {
    const rpchip = this.rpchip;
    const core = rpchip.core[_core];
    switch (offset) {
      case CPUID:
        return 1091356161;
      /* Verified against actual hardware */
      case ICSR: {
        const pendingInterrupts = core.pendingInterrupts || core.pendingPendSV || core.pendingSystick || core.pendingSVCall;
        const vectPending = core.vectPending;
        return (core.pendingNMI ? NMIPENDSET : 0) | (core.pendingPendSV ? PENDSVSET : 0) | (core.pendingSystick ? PENDSTSET : 0) | (pendingInterrupts ? ISRPENDING : 0) | vectPending << VECTPENDING_SHIFT | (core.IPSR & VECTACTIVE_MASK) << VECTACTIVE_SHIFT;
      }
      case VTOR:
        return core.VTOR;
      /* NVIC */
      case NVIC_ISPR:
        return core.pendingInterrupts >>> 0;
      case NVIC_ICPR:
        return core.pendingInterrupts >>> 0;
      case NVIC_ISER:
        return core.enabledInterrupts >>> 0;
      case NVIC_ICER:
        return core.enabledInterrupts >>> 0;
      case NVIC_IPR0:
      case NVIC_IPR1:
      case NVIC_IPR2:
      case NVIC_IPR3:
      case NVIC_IPR4:
      case NVIC_IPR5:
      case NVIC_IPR6:
      case NVIC_IPR7: {
        const regIndex = offset - NVIC_IPR0 >> 2;
        let result = 0;
        for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
          const interruptNumber = regIndex * 4 + byteIndex;
          for (let priority = 0; priority < 4; priority++) {
            if (core.interruptPriorities[priority] & 1 << interruptNumber) {
              result |= priority << 8 * byteIndex + 6;
            }
          }
        }
        return result;
      }
      case SHPR2:
        return core.SHPR2;
      case SHPR3:
        return core.SHPR3;
      /* SysTick */
      case SYST_CSR: {
        const countFlagValue = this.systickCountFlag ? 1 << 16 : 0;
        const clkSourceValue = this.systickClkSource ? 1 << 2 : 0;
        const tickIntValue = this.systickIntEnable ? 1 << 1 : 0;
        const enableFlagValue = this.systickTimer.enable ? 1 << 0 : 0;
        this.systickCountFlag = false;
        return countFlagValue | clkSourceValue | tickIntValue | enableFlagValue;
      }
      case SYST_CVR:
        return this.systickTimer.counter;
      case SYST_RVR:
        return this.systickReload;
      case SYST_CALIB:
        return 9999;
    }
    return super.readUint32ViaCore(offset, _core);
  }
  writeUint32ViaCore(offset, value, _core) {
    const rpchip = this.rpchip;
    const core = rpchip.core[_core];
    const hardwareInterruptMask = (1 << MAX_HARDWARE_IRQ) - 1;
    switch (offset) {
      case ICSR:
        if (value & NMIPENDSET) {
          core.pendingNMI = true;
          core.interruptsUpdated = true;
        }
        if (value & PENDSVSET) {
          core.pendingPendSV = true;
          core.interruptsUpdated = true;
        }
        if (value & PENDSVCLR) {
          core.pendingPendSV = false;
        }
        if (value & PENDSTSET) {
          core.pendingSystick = true;
          core.interruptsUpdated = true;
        }
        if (value & PENDSTCLR) {
          core.pendingSystick = false;
        }
        return;
      case VTOR:
        core.VTOR = value;
        return;
      /* NVIC */
      case NVIC_ISPR:
        core.pendingInterrupts |= value;
        core.interruptsUpdated = true;
        return;
      case NVIC_ICPR:
        core.pendingInterrupts &= ~value | hardwareInterruptMask;
        return;
      case NVIC_ISER:
        core.enabledInterrupts |= value;
        core.interruptsUpdated = true;
        return;
      case NVIC_ICER:
        core.enabledInterrupts &= ~value;
        return;
      case NVIC_IPR0:
      case NVIC_IPR1:
      case NVIC_IPR2:
      case NVIC_IPR3:
      case NVIC_IPR4:
      case NVIC_IPR5:
      case NVIC_IPR6:
      case NVIC_IPR7: {
        const regIndex = offset - NVIC_IPR0 >> 2;
        for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
          const interruptNumber = regIndex * 4 + byteIndex;
          const newPriority = value >> 8 * byteIndex + 6 & 3;
          for (let priority = 0; priority < 4; priority++) {
            core.interruptPriorities[priority] &= ~(1 << interruptNumber);
          }
          core.interruptPriorities[newPriority] |= 1 << interruptNumber;
        }
        core.interruptsUpdated = true;
        return;
      }
      case SHPR2:
        core.SHPR2 = value;
        return;
      case SHPR3:
        core.SHPR3 = value;
        return;
      // SysTick
      case SYST_CSR:
        this.systickClkSource = value & 1 << 2 ? true : false;
        this.systickIntEnable = value & 1 << 1 ? true : false;
        this.systickTimer.enable = value & 1 << 0 ? true : false;
        return;
      case SYST_CVR:
        this.systickTimer.set(0);
        return;
      case SYST_RVR:
        this.systickReload = value;
        return;
      default:
        super.writeUint32ViaCore(offset, value, _core);
    }
  }
  // The NVIC's enable/pending bits live in the CortexM0Core; this is SysTick only.
  transferState(s) {
    this.systickCountFlag = s.bool(this.systickCountFlag);
    this.systickClkSource = s.bool(this.systickClkSource);
    this.systickIntEnable = s.bool(this.systickIntEnable);
    this.systickReload = s.i32(this.systickReload);
    this.systickTimer.transferState(s);
    this.systickAlarm.transferState(s);
  }
};

// src/peripherals/pwm.ts
var CHn_CSR = 0;
var CHn_DIV = 4;
var CHn_CTR = 8;
var CHn_CC = 12;
var CHn_TOP = 16;
var EN_RP2040 = 160;
var EN_RP2350 = 240;
var INTR_FROM_EN = 4;
var INTE_FROM_EN = 8;
var INTF_FROM_EN = 12;
var INTS_FROM_EN = 16;
var INTE1_FROM_EN = 20;
var INTF1_FROM_EN = 24;
var INTS1_FROM_EN = 28;
var CSR_PH_ADV = 1 << 7;
var CSR_PH_RET = 1 << 6;
var CSR_DIVMODE_SHIFT = 4;
var CSR_DIVMODE_MASK = 3;
var CSR_B_INV = 1 << 3;
var CSR_A_INV = 1 << 2;
var CSR_PH_CORRECT = 1 << 1;
var CSR_EN = 1 << 0;
var PWMChannelAAlarmCallback = class {
  constructor(channel) {
    this.channel = channel;
  }
  fire() {
    this.channel.setA(this.channel.outputAfterCrossing(this.channel.alarmA.target));
  }
};
var PWMChannelBAlarmCallback = class {
  constructor(channel) {
    this.channel = channel;
  }
  fire() {
    this.channel.setB(this.channel.outputAfterCrossing(this.channel.alarmB.target));
  }
};
var PWMChannelBottomAlarmCallback = class {
  constructor(channel) {
    this.channel = channel;
  }
  fire() {
    this.channel.wrap();
  }
};
var PWMChannel = class {
  constructor(pwm, clock, index) {
    this.pwm = pwm;
    this.clock = clock;
    this.index = index;
    this.timer = new Timer32(`PWM_Ch${this.index}_timer`, this.clock, this.pwm.clockFreq);
    this.alarmA = new Timer32PeriodicAlarm(
      `PWM_Ch${this.index}_alarmA`,
      this.timer,
      new PWMChannelAAlarmCallback(this)
    );
    this.alarmB = new Timer32PeriodicAlarm(
      `PWM_Ch${this.index}_alarmB`,
      this.timer,
      new PWMChannelBAlarmCallback(this)
    );
    this.alarmBottom = new Timer32PeriodicAlarm(
      `PWM_Ch${this.index}_alarmBottom`,
      this.timer,
      new PWMChannelBottomAlarmCallback(this)
    );
    this.csr = 0;
    this.div = 0;
    this.cc = 0;
    this.top = 0;
    this.lastBValue = false;
    this.countingUp = true;
    this.ccUpdated = false;
    this.topUpdated = false;
    this.tickCounter = 0;
    this.divMode = 0 /* FreeRunning */;
    // GPIO pin indices: Table 525. Mapping of PWM channels to GPIO pins on RP2040
    // On the RP2350, channels 0-7 also drive pins 16-31 and channels 8-11 drive pins 32-47.
    this.pinA1 = this.index < 8 ? this.index * 2 : 32 + (this.index - 8) * 2;
    this.pinB1 = this.pinA1 + 1;
    this.pinA2 = this.pwm.sliceCount > 8 || this.index < 7 ? this.pinA1 + (this.index < 8 ? 16 : 8) : -1;
    this.pinB2 = this.pinA2 >= 0 ? this.pinA2 + 1 : -1;
    this.alarmA.enable = true;
    this.alarmB.enable = true;
    this.alarmBottom.enable = true;
  }
  readRegister(offset) {
    switch (offset) {
      case CHn_CSR:
        return this.csr;
      case CHn_DIV:
        return this.div;
      case CHn_CTR:
        return this.timer.counter;
      case CHn_CC:
        return this.cc;
      case CHn_TOP:
        return this.top;
    }
    return 0;
  }
  writeRegister(offset, value) {
    switch (offset) {
      case CHn_CSR: {
        const starting = (value & CSR_EN) !== 0 && !(this.csr & CSR_EN);
        if (starting) {
          this.updateDoubleBuffered();
        }
        this.csr = value & ~(CSR_PH_ADV | CSR_PH_RET);
        if (this.csr & CSR_PH_ADV) {
          this.timer.advance(1);
        }
        if (this.csr & CSR_PH_RET) {
          this.timer.advance(-1);
        }
        this.divMode = this.csr >> CSR_DIVMODE_SHIFT & CSR_DIVMODE_MASK;
        this.setBDirection(this.divMode === 0 /* FreeRunning */);
        this.updateEnable();
        this.lastBValue = this.gpioBValue;
        this.timer.mode = value & CSR_PH_CORRECT ? 2 /* ZigZag */ : 0 /* Increment */;
        if (starting) {
          this.syncOutputs();
        }
        break;
      }
      case CHn_DIV: {
        this.div = value & 1048575;
        const intValue = value >> 4 & 255;
        const fracValue = value & 15;
        let prescaler = 256;
        if (intValue) {
          prescaler = intValue + fracValue / 16;
        } else if (fracValue) {
          prescaler = 256 + fracValue / 16 - 16 * fracValue;
        }
        this.timer.prescaler = prescaler;
        this.updateEnable();
        break;
      }
      case CHn_CTR:
        this.timer.set(value & 65535);
        break;
      case CHn_CC:
        this.cc = value;
        this.ccUpdated = true;
        break;
      case CHn_TOP:
        this.top = value & 65535;
        this.topUpdated = true;
        break;
    }
  }
  reset() {
    this.writeRegister(CHn_CSR, 0);
    this.writeRegister(CHn_DIV, 1 << 4);
    this.writeRegister(CHn_CTR, 0);
    this.writeRegister(CHn_CC, 0);
    this.writeRegister(CHn_TOP, 65535);
    this.countingUp = true;
    this.timer.enable = false;
    this.timer.reset();
  }
  updateDoubleBuffered() {
    if (this.ccUpdated) {
      this.alarmB.target = this.cc >>> 16;
      this.alarmA.target = this.cc & 65535;
      this.ccUpdated = false;
    }
    if (this.topUpdated) {
      this.timer.top = this.top;
      this.topUpdated = false;
    }
  }
  wrap() {
    this.pwm.channelInterrupt(this.index);
    this.updateDoubleBuffered();
    this.setA(this.alarmA.target > 0);
    this.setB(this.alarmB.target > 0);
  }
  /**
   * The output level once the counter has crossed `target`: free-running outputs go low
   * there; phase-correct ones go low on the way up and high again on the way down (and
   * stay low for a target of 0).
   */
  outputAfterCrossing(target) {
    if (!(this.csr & CSR_PH_CORRECT)) {
      return false;
    }
    return this.timer.rawCounter > this.timer.top && target > 0;
  }
  setA(value) {
    if (this.csr & CSR_A_INV) {
      value = !value;
    }
    this.pwm.gpioSet(this.pinA1, value);
    if (this.pinA2 >= 0) {
      this.pwm.gpioSet(this.pinA2, value);
    }
  }
  setB(value) {
    if (this.csr & CSR_B_INV) {
      value = !value;
    }
    this.pwm.gpioSet(this.pinB1, value);
    if (this.pinB2 >= 0) {
      this.pwm.gpioSet(this.pinB2, value);
    }
  }
  get gpioBValue() {
    return this.pwm.gpioRead(this.pinB1) || (this.pinB2 > 0 ? this.pwm.gpioRead(this.pinB2) : false);
  }
  setBDirection(value) {
    this.pwm.gpioSetDir(this.pinB1, value);
    if (this.pinB2 >= 0) {
      this.pwm.gpioSetDir(this.pinB2, value);
    }
  }
  gpioBChanged() {
    const value = this.gpioBValue;
    if (value === this.lastBValue) {
      return;
    }
    this.lastBValue = value;
    switch (this.divMode) {
      case 1 /* BGated */:
        this.updateEnable();
        break;
      case 2 /* BRisingEdge */:
        if (value && this.csr & CSR_EN) {
          this.tickCounter++;
        }
        break;
      case 3 /* BFallingEdge */:
        if (!value && this.csr & CSR_EN) {
          this.tickCounter++;
        }
        break;
    }
    if (this.tickCounter >= this.timer.prescaler && this.csr & CSR_EN) {
      this.timer.advance(1);
      this.tickCounter -= this.timer.prescaler;
    }
  }
  updateEnable() {
    const { csr, divMode } = this;
    const enable = !!(csr & CSR_EN);
    this.timer.enable = enable && (divMode === 0 /* FreeRunning */ || divMode === 1 /* BGated */ && this.gpioBValue);
  }
  set en(value) {
    const starting = value !== 0 && !(this.csr & CSR_EN);
    if (starting) {
      this.updateDoubleBuffered();
    }
    if (value) {
      this.csr |= CSR_EN;
    } else {
      this.csr &= ~CSR_EN;
    }
    this.updateEnable();
    if (starting) {
      this.syncOutputs();
    }
  }
  /** The outputs are high while the counter is below the compare value; set that when the slice starts. */
  syncOutputs() {
    const { counter } = this.timer;
    this.setA(counter < this.alarmA.target);
    this.setB(counter < this.alarmB.target);
  }
  transferState(s) {
    this.csr = s.i32(this.csr);
    this.div = s.i32(this.div);
    this.cc = s.i32(this.cc);
    this.top = s.i32(this.top);
    this.lastBValue = s.bool(this.lastBValue);
    this.countingUp = s.bool(this.countingUp);
    this.ccUpdated = s.bool(this.ccUpdated);
    this.topUpdated = s.bool(this.topUpdated);
    this.tickCounter = s.f64(this.tickCounter);
    this.divMode = s.i32(this.divMode);
    this.timer.transferState(s);
    this.alarmA.transferState(s);
    this.alarmB.transferState(s);
    this.alarmBottom.transferState(s);
  }
};
var RPPWM = class extends BasePeripheral {
  constructor(rpchip, name, pwm_wrap_irq, pwm_dreq_base, sliceCount, pwm_wrap_irq1) {
    super(rpchip, name);
    this.rpchip = rpchip;
    this.pwm_wrap_irq = pwm_wrap_irq;
    this.pwm_dreq_base = pwm_dreq_base;
    this.sliceCount = sliceCount;
    this.pwm_wrap_irq1 = pwm_wrap_irq1;
    // The RP2350 has 12 channels; an RP2040 only uses the first 8 (the others stay idle)
    this.channels = [
      new PWMChannel(this, this.rpchip.clock, 0),
      new PWMChannel(this, this.rpchip.clock, 1),
      new PWMChannel(this, this.rpchip.clock, 2),
      new PWMChannel(this, this.rpchip.clock, 3),
      new PWMChannel(this, this.rpchip.clock, 4),
      new PWMChannel(this, this.rpchip.clock, 5),
      new PWMChannel(this, this.rpchip.clock, 6),
      new PWMChannel(this, this.rpchip.clock, 7),
      new PWMChannel(this, this.rpchip.clock, 8),
      new PWMChannel(this, this.rpchip.clock, 9),
      new PWMChannel(this, this.rpchip.clock, 10),
      new PWMChannel(this, this.rpchip.clock, 11)
    ];
    this.intRaw = 0;
    this.intEnable = 0;
    this.intForce = 0;
    // IRQ 1 (RP2350 only)
    this.intEnable1 = 0;
    this.intForce1 = 0;
    this.enOffset = this.sliceCount > 8 ? EN_RP2350 : EN_RP2040;
    this.intMask = (1 << this.sliceCount) - 1;
    // Output values and directions of pins 0-31; pins 32-47 (RP2350) are in the High words
    this.gpioValue = 0;
    this.gpioDirection = 0;
    this.gpioValueHigh = 0;
    this.gpioDirectionHigh = 0;
  }
  get intStatus() {
    return this.intRaw & this.intEnable | this.intForce;
  }
  get intStatus1() {
    return this.intRaw & this.intEnable1 | this.intForce1;
  }
  readUint32(offset) {
    const enOffset = this.enOffset;
    if (offset < enOffset) {
      const channel = Math.floor(offset / 20);
      return this.channels[channel].readRegister(offset % 20);
    }
    const hasIrq1 = this.pwm_wrap_irq1 >= 0;
    switch (offset - enOffset) {
      case 0: {
        let en = 0;
        for (let i = 0; i < this.sliceCount; i++) {
          en |= (this.channels[i].csr & CSR_EN) << i;
        }
        return en;
      }
      case INTR_FROM_EN:
        return this.intRaw;
      case INTE_FROM_EN:
        return this.intEnable;
      case INTF_FROM_EN:
        return this.intForce;
      case INTS_FROM_EN:
        return this.intStatus;
      case INTE1_FROM_EN:
        if (hasIrq1) return this.intEnable1;
        break;
      case INTF1_FROM_EN:
        if (hasIrq1) return this.intForce1;
        break;
      case INTS1_FROM_EN:
        if (hasIrq1) return this.intStatus1;
        break;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    const enOffset = this.enOffset;
    if (offset < enOffset) {
      const channel = Math.floor(offset / 20);
      return this.channels[channel].writeRegister(offset % 20, value);
    }
    const hasIrq1 = this.pwm_wrap_irq1 >= 0;
    switch (offset - enOffset) {
      case 0:
        for (let i = this.sliceCount - 1; i >= 0; i--) {
          this.channels[i].en = value & 1 << i;
        }
        break;
      case INTR_FROM_EN:
        this.intRaw &= ~(value & this.intMask);
        this.checkInterrupts();
        break;
      case INTE_FROM_EN:
        this.intEnable = value & this.intMask;
        this.checkInterrupts();
        break;
      case INTF_FROM_EN:
        this.intForce = value & this.intMask;
        this.checkInterrupts();
        break;
      case INTE1_FROM_EN:
        if (hasIrq1) {
          this.intEnable1 = value & this.intMask;
          this.checkInterrupts();
          break;
        }
        super.writeUint32(offset, value);
        break;
      case INTF1_FROM_EN:
        if (hasIrq1) {
          this.intForce1 = value & this.intMask;
          this.checkInterrupts();
          break;
        }
        super.writeUint32(offset, value);
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  get clockFreq() {
    return this.rpchip.clkSys;
  }
  /** Called after a clk_sys change: retunes every channel's counter to the new rate. */
  clkSysChanged() {
    for (let i = 0; i < this.channels.length; i++) {
      this.channels[i].timer.frequency = this.clockFreq;
    }
  }
  channelInterrupt(index) {
    this.intRaw |= 1 << index;
    this.checkInterrupts();
    this.rpchip.dma_requestDREQ(this.pwm_dreq_base + index, 1);
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.pwm_wrap_irq, !!this.intStatus);
    if (this.pwm_wrap_irq1 >= 0) {
      this.rpchip.setInterrupt(this.pwm_wrap_irq1, !!this.intStatus1);
    }
  }
  getPinValue(index) {
    if (index >= 32) {
      return !!(this.gpioValueHigh & 1 << index - 32);
    }
    return !!(this.gpioValue & 1 << index);
  }
  getPinDirection(index) {
    if (index >= 32) {
      return !!(this.gpioDirectionHigh & 1 << index - 32);
    }
    return !!(this.gpioDirection & 1 << index);
  }
  // Channels 8-11 exist on an RP2040 too (idle), but their pins do not
  hasPin(index) {
    return index < this.rpchip.gpio.length;
  }
  gpioSet(index, value) {
    if (!this.hasPin(index) || this.getPinValue(index) === value) {
      return;
    }
    if (index >= 32) {
      this.gpioValueHigh ^= 1 << index - 32;
    } else {
      this.gpioValue ^= 1 << index;
    }
    this.rpchip.gpio[index].checkForUpdates();
  }
  gpioSetDir(index, output) {
    if (!this.hasPin(index) || this.getPinDirection(index) === output) {
      return;
    }
    if (index >= 32) {
      this.gpioDirectionHigh = (this.gpioDirectionHigh ^ 1 << index - 32) >>> 0;
    } else {
      this.gpioDirection = (this.gpioDirection ^ 1 << index) >>> 0;
    }
    this.rpchip.gpio[index].checkForUpdates();
  }
  gpioRead(index) {
    return this.hasPin(index) && this.rpchip.gpio[index].inputValue;
  }
  gpioOnInput(index) {
    if (this.getPinDirection(index)) {
      return;
    }
    for (let i = 0; i < this.channels.length; i++) {
      const channel = this.channels[i];
      if (channel.pinB1 === index || channel.pinB2 === index) {
        channel.gpioBChanged();
      }
    }
  }
  reset() {
    this.gpioDirection = 4294967295;
    this.gpioDirectionHigh = 4294967295;
    for (let i = 0; i < this.channels.length; i++) {
      this.channels[i].reset();
    }
  }
  transferState(s) {
    this.intRaw = s.i32(this.intRaw);
    this.intEnable = s.i32(this.intEnable);
    this.intForce = s.i32(this.intForce);
    this.intEnable1 = s.i32(this.intEnable1);
    this.intForce1 = s.i32(this.intForce1);
    this.gpioValue = s.i32(this.gpioValue);
    this.gpioDirection = s.u32(this.gpioDirection);
    this.gpioValueHigh = s.i32(this.gpioValueHigh);
    this.gpioDirectionHigh = s.u32(this.gpioDirectionHigh);
    for (let i = 0; i < this.channels.length; i++) {
      this.channels[i].transferState(s);
    }
  }
};

// src/utils/types.ts
var Int53Array = Float64Array;
function int53Pack(low, high) {
  return (low >>> 0) + high * 4294967296;
}

// src/riscv/decode.ts
var TAG_SHIFT = 24;
var RS2_SHIFT = 19;
var RS1_SHIFT = 14;
var RD_SHIFT = 9;
var LEN_SHIFT = 8;
var LEN_32 = 1 << LEN_SHIFT;
var LEN_16 = 0;
function emit(tag, rd2, rs12, rs22, imm, length) {
  const low = (tag << TAG_SHIFT | rd2 << RD_SHIFT | rs12 << RS1_SHIFT | rs22 << RS2_SHIFT | length) >>> 0;
  return int53Pack(low, imm & 2097151);
}
var T_INVALID = 0;
var T_LB = 1;
var T_LH = 2;
var T_LW = 3;
var T_LBU = 4;
var T_LHU = 5;
var T_FENCE = 6;
var T_ADDI = 7;
var T_SLLI = 8;
var T_BSETI = 9;
var T_BCLRI = 10;
var T_BINVI = 11;
var T_CTZ = 12;
var T_CPOP = 13;
var T_SEXT_H = 14;
var T_SEXT_B = 15;
var T_CLZ = 16;
var T_ZIP = 17;
var T_UNZIP = 18;
var T_SLTI = 19;
var T_SLTIU = 20;
var T_XORI = 21;
var T_ORI = 22;
var T_ANDI = 23;
var T_SRLI = 24;
var T_SRAI = 25;
var T_BEXTI = 26;
var T_RORI = 27;
var T_REV8 = 28;
var T_BREV8 = 29;
var T_ORC_B = 30;
var T_ZEXT_H = 31;
var T_SB = 32;
var T_SH = 33;
var T_SW = 34;
var T_LR_W = 35;
var T_SC_W = 36;
var T_AMOADD_W = 37;
var T_AMOSWAP_W = 38;
var T_AMOXOR_W = 39;
var T_AMOOR_W = 40;
var T_AMOAND_W = 41;
var T_AMOMIN_W = 42;
var T_AMOMAX_W = 43;
var T_AMOMINU_W = 44;
var T_AMOMAXU_W = 45;
var T_ADD = 46;
var T_SUB = 47;
var T_MUL = 48;
var T_SLL = 49;
var T_MULH = 50;
var T_BSET = 51;
var T_BCLR = 52;
var T_ROL = 53;
var T_BINV = 54;
var T_SLT = 55;
var T_MULHSU = 56;
var T_SH1ADD = 57;
var T_SLTU = 58;
var T_MULHU = 59;
var T_XOR = 60;
var T_DIV = 61;
var T_SH2ADD = 62;
var T_PACK = 63;
var T_MIN = 64;
var T_XNOR = 65;
var T_SRL = 66;
var T_MINU = 67;
var T_SRA = 68;
var T_BEXT = 69;
var T_ROR = 70;
var T_DIVU = 71;
var T_OR = 72;
var T_REM = 73;
var T_MAX = 74;
var T_ORN = 75;
var T_SH3ADD = 76;
var T_AND = 77;
var T_ANDN = 78;
var T_PACKH = 79;
var T_MAXU = 80;
var T_REMU = 81;
var T_H3_BLOCK = 82;
var T_H3_UNBLOCK = 83;
var T_LUI = 84;
var T_AUIPC = 85;
var T_BEQ = 86;
var T_BNE = 87;
var T_BLT = 88;
var T_BGE = 89;
var T_BLTU = 90;
var T_BGEU = 91;
var T_JALR = 92;
var T_JAL = 93;
var T_MRET = 94;
var T_ECALL = 95;
var T_EBREAK = 96;
var T_WFI = 97;
var T_CSRRW = 98;
var T_CSRRS = 99;
var T_CSRRC = 100;
var T_CSRWI = 101;
var T_CSRRSI = 102;
var T_CSRRCI = 103;
var T_H3_BEXTM = 104;
var T_H3_BEXTMI = 105;
var T_CM_PUSH = 106;
var T_CM_POP = 107;
var T_CM_POPRETZ = 108;
var T_CM_POPRET = 109;
var T_CM_MVSA01 = 110;
var T_CM_MVA01S = 111;
var opcode = (i) => i & 127;
var rd = (i) => i >>> 7 & 31;
var func3 = (i) => i >>> 12 & 7;
var rs1 = (i) => i >>> 15 & 31;
var rs2 = (i) => i >>> 20 & 31;
var func7 = (i) => i >>> 25 & 127;
var shamt = (i) => i >>> 20 & 31;
var imm_i = (i) => i >> 20 & 2097151;
var immU_i = (i) => i >>> 20 & 4095;
var imm_s = (i) => (i >> 25 << 5 | i >>> 7 & 31) & 2097151;
var imm_b = (i) => (i >> 31 << 12 | (i >>> 7 & 1) << 11 | (i >>> 25 & 63) << 5 | (i >>> 8 & 15) << 1) & 2097151;
var imm_u = (i) => i >>> 12 & 2097151;
var imm_j = (i) => (i >> 31 << 20 | (i >>> 12 & 255) << 12 | (i >>> 20 & 1) << 11 | (i >>> 21 & 1023) << 1) & 2097151;
function decodeWord(word) {
  if ((word & 3) !== 3) return decodeCompressed(word & 65535);
  return decodeStandard(word);
}
function decodeStandard(inst) {
  const op = opcode(inst), f3 = func3(inst), r = rd(inst), s1 = rs1(inst), s2 = rs2(inst);
  switch (op) {
    case 3:
      switch (f3) {
        case 0:
          return emit(T_LB, r, s1, 0, imm_i(inst), LEN_32);
        case 1:
          return emit(T_LH, r, s1, 0, imm_i(inst), LEN_32);
        case 2:
          return emit(T_LW, r, s1, 0, imm_i(inst), LEN_32);
        case 4:
          return emit(T_LBU, r, s1, 0, imm_i(inst), LEN_32);
        case 5:
          return emit(T_LHU, r, s1, 0, imm_i(inst), LEN_32);
        default:
          throw Error(`Invalid LOAD func3 ${f3}`);
      }
    case 15:
      if ((inst & 1048575) === 15 || inst >>> 0 === 4111) {
        return emit(T_FENCE, 0, 0, 0, 0, LEN_32);
      }
      return emit(T_INVALID, 0, 0, 0, 0, LEN_32);
    case 19: {
      const sh = shamt(inst), f7 = func7(inst), imu = immU_i(inst);
      switch (f3) {
        case 0:
          return emit(T_ADDI, r, s1, 0, imm_i(inst), LEN_32);
        case 1:
          if (f7 === 0) return emit(T_SLLI, r, s1, 0, sh, LEN_32);
          if (f7 === 20) return emit(T_BSETI, r, s1, 0, sh, LEN_32);
          if (f7 === 36) return emit(T_BCLRI, r, s1, 0, sh, LEN_32);
          if (f7 === 52) return emit(T_BINVI, r, s1, 0, sh, LEN_32);
          if (imu === 1537) return emit(T_CTZ, r, s1, 0, 0, LEN_32);
          if (imu === 1538) return emit(T_CPOP, r, s1, 0, 0, LEN_32);
          if (imu === 1541) return emit(T_SEXT_H, r, s1, 0, 0, LEN_32);
          if (imu === 1540) return emit(T_SEXT_B, r, s1, 0, 0, LEN_32);
          if ((inst & 4293947519) === 1610616851)
            return emit(T_CLZ, r, s1, 0, 0, LEN_32);
          if (imu === 143) return emit(T_ZIP, r, s1, 0, 0, LEN_32);
          throw Error(`Unknown OP-IMM func3=1, func7: 0x${f7.toString(16)}`);
        case 2:
          return emit(T_SLTI, r, s1, 0, imm_i(inst), LEN_32);
        case 3:
          return emit(T_SLTIU, r, s1, 0, imm_i(inst), LEN_32);
        case 4:
          return emit(T_XORI, r, s1, 0, imm_i(inst), LEN_32);
        case 5:
          if (f7 === 0) return emit(T_SRLI, r, s1, 0, sh, LEN_32);
          if (f7 === 32) return emit(T_SRAI, r, s1, 0, sh, LEN_32);
          if (f7 === 36) return emit(T_BEXTI, r, s1, 0, sh, LEN_32);
          if (f7 === 48) return emit(T_RORI, r, s1, 0, sh, LEN_32);
          if (imu === 1688) return emit(T_REV8, r, s1, 0, 0, LEN_32);
          if (imu === 1671) return emit(T_BREV8, r, s1, 0, 0, LEN_32);
          if (imu === 647) return emit(T_ORC_B, r, s1, 0, 0, LEN_32);
          if (imu === 143) return emit(T_UNZIP, r, s1, 0, 0, LEN_32);
          throw Error(`Unknown OP-IMM func3=5, func7: 0x${f7.toString(16)}`);
        case 6:
          return emit(T_ORI, r, s1, 0, imm_i(inst), LEN_32);
        case 7:
          return emit(T_ANDI, r, s1, 0, imm_i(inst), LEN_32);
        default:
          throw Error(`Invalid OP-IMM func3 ${f3}`);
      }
    }
    case 23:
      return emit(T_AUIPC, r, 0, 0, imm_u(inst), LEN_32);
    case 35:
      switch (f3) {
        case 0:
          return emit(T_SB, 0, s1, s2, imm_s(inst), LEN_32);
        case 1:
          return emit(T_SH, 0, s1, s2, imm_s(inst), LEN_32);
        case 2:
          return emit(T_SW, 0, s1, s2, imm_s(inst), LEN_32);
        default:
          throw Error(`Invalid STORE func3 ${f3}`);
      }
    case 47: {
      if (f3 !== 2) throw Error(`Invalid AMO func3 ${f3}`);
      const funct5 = inst >>> 27 & 31;
      switch (funct5) {
        case 2:
          if (s2 !== 0) return emit(T_INVALID, 0, 0, 0, 0, LEN_32);
          return emit(T_LR_W, r, s1, 0, 0, LEN_32);
        case 3:
          return emit(T_SC_W, r, s1, s2, 0, LEN_32);
        case 0:
          return emit(T_AMOADD_W, r, s1, s2, 0, LEN_32);
        case 1:
          return emit(T_AMOSWAP_W, r, s1, s2, 0, LEN_32);
        case 4:
          return emit(T_AMOXOR_W, r, s1, s2, 0, LEN_32);
        case 8:
          return emit(T_AMOOR_W, r, s1, s2, 0, LEN_32);
        case 12:
          return emit(T_AMOAND_W, r, s1, s2, 0, LEN_32);
        case 16:
          return emit(T_AMOMIN_W, r, s1, s2, 0, LEN_32);
        case 20:
          return emit(T_AMOMAX_W, r, s1, s2, 0, LEN_32);
        case 24:
          return emit(T_AMOMINU_W, r, s1, s2, 0, LEN_32);
        case 28:
          return emit(T_AMOMAXU_W, r, s1, s2, 0, LEN_32);
        default:
          throw Error(`Unknown AMO funct5: 0x${funct5.toString(16)}`);
      }
    }
    case 51: {
      const f7 = func7(inst);
      switch (f3) {
        case 0:
          if (f7 === 0) return emit(T_ADD, r, s1, s2, 0, LEN_32);
          if (f7 === 32) return emit(T_SUB, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_MUL, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=0, func7: 0x${f7.toString(16)}`);
        case 1:
          if (f7 === 0) return emit(T_SLL, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_MULH, r, s1, s2, 0, LEN_32);
          if (f7 === 20) return emit(T_BSET, r, s1, s2, 0, LEN_32);
          if (f7 === 36) return emit(T_BCLR, r, s1, s2, 0, LEN_32);
          if (f7 === 48) return emit(T_ROL, r, s1, s2, 0, LEN_32);
          if (f7 === 52) return emit(T_BINV, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=1, func7: 0x${f7.toString(16)}`);
        case 2:
          if (f7 === 0) {
            if (r === 0 && s1 === 0) {
              if (s2 === 0) return emit(T_H3_BLOCK, 0, 0, 0, 0, LEN_32);
              if (s2 === 1) return emit(T_H3_UNBLOCK, 0, 0, 0, 0, LEN_32);
            }
            return emit(T_SLT, r, s1, s2, 0, LEN_32);
          }
          if (f7 === 1) return emit(T_MULHSU, r, s1, s2, 0, LEN_32);
          if (f7 === 16) return emit(T_SH1ADD, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=2, func7: 0x${f7.toString(16)}`);
        case 3:
          if (f7 === 0) return emit(T_SLTU, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_MULHU, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=3, func7: 0x${f7.toString(16)}`);
        case 4:
          if (f7 === 0) return emit(T_XOR, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_DIV, r, s1, s2, 0, LEN_32);
          if (f7 === 16) return emit(T_SH2ADD, r, s1, s2, 0, LEN_32);
          if (f7 === 4) return emit(T_PACK, r, s1, s2, 0, LEN_32);
          if (f7 === 5) return emit(T_MIN, r, s1, s2, 0, LEN_32);
          if (f7 === 32) return emit(T_XNOR, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=4, func7: 0x${f7.toString(16)}`);
        case 5:
          if (f7 === 0) return emit(T_SRL, r, s1, s2, 0, LEN_32);
          if (f7 === 5) return emit(T_MINU, r, s1, s2, 0, LEN_32);
          if (f7 === 32) return emit(T_SRA, r, s1, s2, 0, LEN_32);
          if (f7 === 36) return emit(T_BEXT, r, s1, s2, 0, LEN_32);
          if (f7 === 48) return emit(T_ROR, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_DIVU, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=5, func7: 0x${f7.toString(16)}`);
        case 6:
          if (f7 === 0) return emit(T_OR, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_REM, r, s1, s2, 0, LEN_32);
          if (f7 === 5) return emit(T_MAX, r, s1, s2, 0, LEN_32);
          if (f7 === 32) return emit(T_ORN, r, s1, s2, 0, LEN_32);
          if (f7 === 16) return emit(T_SH3ADD, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=6, func7: 0x${f7.toString(16)}`);
        case 7:
          if (f7 === 0) return emit(T_AND, r, s1, s2, 0, LEN_32);
          if (f7 === 32) return emit(T_ANDN, r, s1, s2, 0, LEN_32);
          if (f7 === 4) return emit(T_PACKH, r, s1, s2, 0, LEN_32);
          if (f7 === 5) return emit(T_MAXU, r, s1, s2, 0, LEN_32);
          if (f7 === 1) return emit(T_REMU, r, s1, s2, 0, LEN_32);
          throw Error(`Unknown OP func3=7, func7: 0x${f7.toString(16)}`);
        default:
          throw Error(`Invalid OP func3 ${f3}`);
      }
    }
    case 55:
      return emit(T_LUI, r, 0, 0, imm_u(inst), LEN_32);
    case 99:
      switch (f3) {
        case 0:
          return emit(T_BEQ, 0, s1, s2, imm_b(inst), LEN_32);
        case 1:
          return emit(T_BNE, 0, s1, s2, imm_b(inst), LEN_32);
        case 4:
          return emit(T_BLT, 0, s1, s2, imm_b(inst), LEN_32);
        case 5:
          return emit(T_BGE, 0, s1, s2, imm_b(inst), LEN_32);
        case 6:
          return emit(T_BLTU, 0, s1, s2, imm_b(inst), LEN_32);
        case 7:
          return emit(T_BGEU, 0, s1, s2, imm_b(inst), LEN_32);
        default:
          throw Error(`Invalid BRANCH func3 ${f3}`);
      }
    case 103:
      if (f3 !== 0) throw Error(`Invalid JALR func3 ${f3}`);
      return emit(T_JALR, r, s1, 0, imm_i(inst), LEN_32);
    case 111:
      return emit(T_JAL, r, 0, 0, imm_j(inst), LEN_32);
    case 115: {
      switch (f3) {
        case 0:
          switch (inst >>> 0) {
            case 807403635:
              return emit(T_MRET, 0, 0, 0, 0, LEN_32);
            case 115:
              return emit(T_ECALL, 0, 0, 0, 0, LEN_32);
            case 1048691:
              return emit(T_EBREAK, 0, 0, 0, 0, LEN_32);
            case 273678451:
              return emit(T_WFI, 0, 0, 0, 0, LEN_32);
            default:
              throw Error(`Unknown SYSTEM instruction 0x${(inst >>> 0).toString(16)}`);
          }
        case 1:
          return emit(T_CSRRW, r, s1, 0, immU_i(inst), LEN_32);
        case 2:
          return emit(T_CSRRS, r, s1, 0, immU_i(inst), LEN_32);
        case 3:
          return emit(T_CSRRC, r, s1, 0, immU_i(inst), LEN_32);
        case 5: {
          const imm5 = rs1(inst);
          return emit(T_CSRWI, r, 0, 0, immU_i(inst) << 5 | imm5, LEN_32);
        }
        case 6: {
          const imm5 = rs1(inst);
          return emit(T_CSRRSI, r, 0, 0, immU_i(inst) << 5 | imm5, LEN_32);
        }
        case 7: {
          const imm5 = rs1(inst);
          return emit(T_CSRRCI, r, 0, 0, immU_i(inst) << 5 | imm5, LEN_32);
        }
        default:
          throw Error(`Invalid SYSTEM func3 ${f3}`);
      }
    }
    case 11: {
      const c_ident = inst & 3791679615;
      const size = inst >>> 26 & 7;
      const immWithSize = size << 1;
      if (c_ident === 11)
        return emit(T_H3_BEXTM, r, s1, s2, immWithSize, LEN_32);
      if (c_ident === 16395)
        return emit(T_H3_BEXTMI, r, s1, s2, immWithSize, LEN_32);
      throw Error(`Invalid CUSTOM0 instruction 0x${inst.toString(16)}`);
    }
    default:
      throw Error(`Invalid instruction: 0x${inst.toString(16)}, opcode 0x${op.toString(16)}`);
  }
}
function decodeCompressed(inst) {
  if (inst === 0) throw Error(`Illegal 16 bit instruction 0`);
  switch (inst & 3) {
    case 0:
      return decodeC0(inst);
    case 1:
      return decodeC1(inst);
    case 2:
      return decodeC2(inst);
  }
  throw new Error(`Unsupported compressed instruction: 0x${inst.toString(16)}`);
}
var C_CI_MASK_12 = 4096;
var C_CI_MASK_6_4 = 112;
var C_CI_MASK_3_2 = 12;
var C_CSS_IMM_5_2 = 7680;
var C_CSS_IMM_7_6 = 384;
var C_CIW_IMM_5_4 = 6144;
var C_CIW_IMM_9_6 = 1920;
var C_CIW_IMM_3 = 32;
var C_CIW_IMM_2 = 64;
var C_CLWSW_IMM_5_3 = 7168;
var C_CLWSW_IMM_2 = 64;
var C_CLWSW_IMM_6 = 32;
var C_CB_OFFSET_8 = 4096;
var C_CB_OFFSET_4_3 = 3072;
var C_CB_OFFSET_7_6 = 96;
var C_CB_OFFSET_2_1 = 24;
var C_CB_OFFSET_5 = 4;
var C_CJ_OFFSET_11 = 4096;
var C_CJ_OFFSET_4 = 2048;
var C_CJ_OFFSET_9_8 = 1536;
var C_CJ_OFFSET_10 = 256;
var C_CJ_OFFSET_6 = 128;
var C_CJ_OFFSET_7 = 64;
var C_CJ_OFFSET_3_1 = 56;
var C_CJ_OFFSET_5 = 4;
function dec_rd(inst) {
  return (inst & 3968) >> 7;
}
function dec_rs2(inst) {
  return (inst & 124) >> 2;
}
function dec_rd_short(inst) {
  return (inst & 28) >> 2 | 8;
}
function dec_rs1_short(inst) {
  return (inst & 896) >> 7 | 8;
}
function dec_rs2_short(inst) {
  return (inst & 28) >> 2 | 8;
}
function dec_zcmp_sreg(sreg) {
  return sreg < 2 ? 8 + sreg : 16 + sreg;
}
function sign_extend(x, sign_position) {
  const sign = x >> sign_position & 1;
  let r = x;
  for (let i = sign_position + 1; i < 32; ++i) r |= sign << i;
  return r;
}
function decodeC0(inst) {
  switch (inst >> 13 & 7) {
    case 0: {
      let nzuimm = 0;
      nzuimm |= (inst & C_CIW_IMM_9_6) >> 1;
      nzuimm |= (inst & C_CIW_IMM_5_4) >> 7;
      nzuimm |= (inst & C_CIW_IMM_3) >> 2;
      nzuimm |= (inst & C_CIW_IMM_2) >> 4;
      return emit(T_ADDI, dec_rd_short(inst), 2, 0, nzuimm & 2097151, LEN_16);
    }
    case 2: {
      let imm = 0;
      imm |= (inst & C_CLWSW_IMM_6) << 1;
      imm |= (inst & C_CLWSW_IMM_5_3) >> 7;
      imm |= (inst & C_CLWSW_IMM_2) >> 4;
      return emit(T_LW, dec_rd_short(inst), dec_rs1_short(inst), 0, imm, LEN_16);
    }
    case 4: {
      const base = dec_rs1_short(inst);
      const sub = inst >>> 10 & 7;
      switch (sub) {
        case 0: {
          const uimm = (inst >>> 5 & 1) << 1 | inst >>> 6 & 1;
          return emit(T_LBU, dec_rd_short(inst), base, 0, uimm, LEN_16);
        }
        case 1: {
          const uimm = (inst >>> 5 & 1) << 1;
          return emit(inst >>> 6 & 1 ? T_LH : T_LHU, dec_rd_short(inst), base, 0, uimm, LEN_16);
        }
        case 2: {
          const uimm = (inst >>> 5 & 1) << 1 | inst >>> 6 & 1;
          return emit(T_SB, 0, base, dec_rs2_short(inst), uimm, LEN_16);
        }
        case 3: {
          if (inst >>> 6 & 1) break;
          const uimm = (inst >>> 5 & 1) << 1;
          return emit(T_SH, 0, base, dec_rs2_short(inst), uimm, LEN_16);
        }
      }
      break;
    }
    case 6: {
      let imm = 0;
      imm |= (inst & C_CLWSW_IMM_6) << 1;
      imm |= (inst & C_CLWSW_IMM_5_3) >> 7;
      imm |= (inst & C_CLWSW_IMM_2) >> 4;
      return emit(T_SW, 0, dec_rs1_short(inst), dec_rs2_short(inst), imm, LEN_16);
    }
  }
  throw new Error(`Unsupported compressed instruction: 0x${inst.toString(16)}`);
}
function decodeC1(inst) {
  switch (inst >> 13 & 7) {
    case 0: {
      const r = dec_rd(inst);
      let nzimm = 0;
      nzimm |= (inst & C_CI_MASK_12) >> 7;
      nzimm |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
      nzimm = sign_extend(nzimm, 5);
      return emit(T_ADDI, r, r, 0, nzimm & 2097151, LEN_16);
    }
    case 1:
      return emit(T_JAL, 1, 0, 0, decCjImm(inst) & 2097151, LEN_16);
    case 2: {
      const r = dec_rd(inst);
      let imm = 0;
      imm |= (inst & C_CI_MASK_12) >> 7;
      imm |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
      imm = sign_extend(imm, 5);
      return emit(T_ADDI, r, 0, 0, imm & 2097151, LEN_16);
    }
    case 3: {
      const r = dec_rd(inst);
      if ((inst & (C_CI_MASK_12 | C_CI_MASK_6_4 | C_CI_MASK_3_2)) === 0) {
        return emit(T_INVALID, 0, 0, 0, 0, LEN_16);
      }
      if (r === 2) {
        let nzimm = 0;
        nzimm |= (inst & 4096) >> 3;
        nzimm |= (inst & 24) << 4;
        nzimm |= (inst & 32) << 1;
        nzimm |= (inst & 4) << 3;
        nzimm |= (inst & 64) >> 2;
        nzimm = sign_extend(nzimm, 9);
        return emit(T_ADDI, 2, 2, 0, nzimm & 2097151, LEN_16);
      } else {
        let nzimm = 0;
        nzimm |= (inst & C_CI_MASK_12) << 5;
        nzimm |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) << 10;
        nzimm = sign_extend(nzimm, 17);
        return emit(T_LUI, r, 0, 0, nzimm >>> 12 & 2097151, LEN_16);
      }
    }
    case 4: {
      const cb_funct2 = (inst & 3072) >> 10;
      const cs_funct6_3_funct2 = ((inst & 64512) >> 10 >>> 2 & 1) << 2 | (inst & 96) >> 5;
      switch (cb_funct2) {
        case 0: {
          let sh = 0;
          sh |= (inst & C_CI_MASK_12) >> 7;
          sh |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
          return emit(T_SRLI, dec_rs1_short(inst), dec_rs1_short(inst), 0, sh, LEN_16);
        }
        case 1: {
          let sh = 0;
          sh |= (inst & C_CI_MASK_12) >> 7;
          sh |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
          return emit(T_SRAI, dec_rs1_short(inst), dec_rs1_short(inst), 0, sh, LEN_16);
        }
        case 2: {
          let imm = 0;
          imm |= (inst & C_CI_MASK_12) >> 7;
          imm |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
          imm = sign_extend(imm, 5);
          return emit(T_ANDI, dec_rs1_short(inst), dec_rs1_short(inst), 0, imm & 2097151, LEN_16);
        }
        case 3:
          switch (cs_funct6_3_funct2) {
            case 0:
              return emit(
                T_SUB,
                dec_rs1_short(inst),
                dec_rs1_short(inst),
                dec_rs2_short(inst),
                0,
                LEN_16
              );
            case 1:
              return emit(
                T_XOR,
                dec_rs1_short(inst),
                dec_rs1_short(inst),
                dec_rs2_short(inst),
                0,
                LEN_16
              );
            case 2:
              return emit(
                T_OR,
                dec_rs1_short(inst),
                dec_rs1_short(inst),
                dec_rs2_short(inst),
                0,
                LEN_16
              );
            case 3:
              return emit(
                T_AND,
                dec_rs1_short(inst),
                dec_rs1_short(inst),
                dec_rs2_short(inst),
                0,
                LEN_16
              );
            case 6:
              return emit(
                T_MUL,
                dec_rs1_short(inst),
                dec_rs1_short(inst),
                dec_rs2_short(inst),
                0,
                LEN_16
              );
            case 7: {
              const r = dec_rs1_short(inst);
              switch (inst >>> 2 & 7) {
                case 0:
                  return emit(T_ANDI, r, r, 0, 255, LEN_16);
                // c.zext.b
                case 1:
                  return emit(T_SEXT_B, r, r, 0, 0, LEN_16);
                case 2:
                  return emit(T_ZEXT_H, r, r, 0, 0, LEN_16);
                // c.zext.h
                case 3:
                  return emit(T_SEXT_H, r, r, 0, 0, LEN_16);
                case 5:
                  return emit(T_XORI, r, r, 0, -1 & 2097151, LEN_16);
              }
              return emit(T_INVALID, 0, 0, 0, 0, LEN_16);
            }
          }
          break;
      }
      break;
    }
    case 5:
      return emit(T_JAL, 0, 0, 0, decCjImm(inst) & 2097151, LEN_16);
    case 6:
      return emit(T_BEQ, 0, dec_rs1_short(inst), 0, decBranchImm(inst) & 2097151, LEN_16);
    case 7:
      return emit(T_BNE, 0, dec_rs1_short(inst), 0, decBranchImm(inst) & 2097151, LEN_16);
  }
  throw new Error(`Unsupported compressed instruction: 0x${inst.toString(16)}`);
}
function decodeC2(inst) {
  switch (inst >> 13 & 7) {
    case 0: {
      let shamt2 = 0;
      shamt2 |= (inst & C_CI_MASK_12) >> 7;
      shamt2 |= (inst & (C_CI_MASK_6_4 | C_CI_MASK_3_2)) >> 2;
      const r = dec_rd(inst);
      return emit(T_SLLI, r, r, 0, shamt2, LEN_16);
    }
    case 2: {
      let offset = 0;
      offset |= (inst & C_CI_MASK_12) >> 7;
      offset |= (inst & C_CI_MASK_6_4) >> 2;
      offset |= (inst & C_CI_MASK_3_2) << 4;
      if (dec_rd(inst) === 0) return emit(T_INVALID, 0, 0, 0, 0, LEN_16);
      return emit(T_LW, dec_rd(inst), 2, 0, offset, LEN_16);
    }
    case 4: {
      const cr_funct4 = (inst & 61440) >> 12;
      const rs1v = (inst & 3968) >> 7;
      const rs2v = (inst & 124) >> 2;
      if (cr_funct4 === 8) {
        if (rs2v === 0) {
          if (rs1v === 0) return emit(T_INVALID, 0, 0, 0, 0, LEN_16);
          return emit(T_JALR, 0, rs1v, 0, 0, LEN_16);
        }
        return emit(T_ADD, dec_rd(inst), 0, rs2v, 0, LEN_16);
      } else if (cr_funct4 === 9) {
        if (rs1v === 0 && rs2v === 0) return emit(T_EBREAK, 0, 0, 0, 0, LEN_16);
        else if (rs2v === 0) return emit(T_JALR, 1, rs1v, 0, 0, LEN_16);
        return emit(T_ADD, dec_rd(inst), dec_rd(inst), rs2v, 0, LEN_16);
      }
      return emit(T_ADDI, 0, 0, 0, 0, LEN_16);
    }
    case 5: {
      const masked = inst & 65283;
      const isPushPop = (masked & 63999) === 47106;
      if (isPushPop && (inst >>> 4 & 15) < 4) return emit(T_INVALID, 0, 0, 0, 0, LEN_16);
      if (masked === 47106) {
        const rlist = (inst & 240) >>> 4;
        return emit(T_CM_PUSH, 0, 0, rlist, (inst & 12) << 2, LEN_16);
      }
      if (masked === 47618) {
        const rlist = (inst & 240) >>> 4;
        return emit(T_CM_POP, 0, 0, rlist, (inst & 12) << 2, LEN_16);
      }
      if (masked === 48130) {
        const rlist = (inst & 240) >>> 4;
        return emit(T_CM_POPRETZ, 0, 0, rlist, (inst & 12) << 2, LEN_16);
      }
      if (masked === 48642) {
        const rlist = (inst & 240) >>> 4;
        return emit(T_CM_POPRET, 0, 0, rlist, (inst & 12) << 2, LEN_16);
      }
      const masked2 = inst & 64611;
      if (masked2 === 44066) {
        const r1s = dec_zcmp_sreg(inst >>> 7 & 7);
        const r2s = dec_zcmp_sreg(inst >>> 2 & 7);
        return emit(T_CM_MVSA01, r1s, r2s, 10, 11, LEN_16);
      }
      if (masked2 === 44130) {
        const r1s = dec_zcmp_sreg(inst >>> 7 & 7);
        const r2s = dec_zcmp_sreg(inst >>> 2 & 7);
        return emit(T_CM_MVA01S, 10, 11, r1s, r2s, LEN_16);
      }
      break;
    }
    case 6: {
      let offset = 0;
      offset |= (inst & C_CSS_IMM_7_6) >> 1;
      offset |= (inst & C_CSS_IMM_5_2) >> 7;
      return emit(T_SW, 0, 2, dec_rs2(inst), offset, LEN_16);
    }
  }
  throw new Error(`Unsupported compressed instruction: 0x${inst.toString(16)}`);
}
function decCjImm(inst) {
  let imm = 0;
  imm |= (inst & C_CJ_OFFSET_11) >> 1;
  imm |= (inst & C_CJ_OFFSET_10) << 2;
  imm |= (inst & C_CJ_OFFSET_9_8) >> 1;
  imm |= (inst & C_CJ_OFFSET_7) << 1;
  imm |= (inst & C_CJ_OFFSET_6) >> 1;
  imm |= (inst & C_CJ_OFFSET_5) << 3;
  imm |= (inst & C_CJ_OFFSET_4) >> 7;
  imm |= (inst & C_CJ_OFFSET_3_1) >> 2;
  return sign_extend(imm, 11);
}
function decBranchImm(inst) {
  let imm = 0;
  imm |= (inst & C_CB_OFFSET_8) >> 4;
  imm |= (inst & C_CB_OFFSET_7_6) << 1;
  imm |= (inst & C_CB_OFFSET_5) << 3;
  imm |= (inst & C_CB_OFFSET_4_3) >> 7;
  imm |= (inst & C_CB_OFFSET_2_1) >> 2;
  return sign_extend(imm, 8);
}

// src/riscv/decode-cache.ts
var FLASH_START_ADDRESS = 268435456;
var RAM_START_ADDRESS = 536870912;
var FLASH_SIZE = 16 * 1024 * 1024;
var PSRAM_SIZE = 8 * 1024 * 1024;
function decodeUncached(chip, address) {
  const inst = chip.readUint16(address);
  if ((inst & 3) !== 3) return decodeWord(inst);
  return decodeWord((inst | chip.readUint16(address + 2) << 16) >>> 0);
}
function decodeAndCache(chip, cache, idx, address) {
  const packed = decodeUncached(chip, address);
  cache[idx] = packed;
  return packed;
}
function decodeXipAndCache(halfwords, mask, cache, idx) {
  const inst = halfwords[idx];
  const packed = (inst & 3) !== 3 ? decodeWord(inst) : decodeWord((inst | halfwords[idx + 1 & mask] << 16) >>> 0);
  cache[idx] = packed;
  return packed;
}
function getDecodeEntry(chip, address) {
  if (address >= RAM_START_ADDRESS && address < RAM_START_ADDRESS + chip.sram.length) {
    const idx = address - RAM_START_ADDRESS >>> 1;
    const packed = chip.sramDecode[idx];
    return packed !== 0 ? packed : decodeAndCache(chip, chip.sramDecode, idx, address);
  }
  if (address >= FLASH_START_ADDRESS && address < RAM_START_ADDRESS) {
    if (chip.xipTiming) chip.xipFetch(address);
    if ((address & 50331648) === 16777216 && (address & 201326592) !== 134217728) {
      const pidx = (address & PSRAM_SIZE - 1) >>> 1;
      const ppacked = chip.psramDecode[pidx];
      return ppacked !== 0 ? ppacked : decodeXipAndCache(chip.psram16, (PSRAM_SIZE >>> 1) - 1, chip.psramDecode, pidx);
    }
    const idx = (address & FLASH_SIZE - 1) >>> 1;
    const packed = chip.flashDecode[idx];
    return packed !== 0 ? packed : decodeXipAndCache(chip.flash16, (FLASH_SIZE >>> 1) - 1, chip.flashDecode, idx);
  }
  return decodeUncached(chip, address);
}

// src/riscv/cpu.ts
function int53High(packed) {
  return Math.floor(packed / 4294967296) | 0;
}
var T_INVALID2 = 0;
var NO_LOAD = 32;
var T_LB2 = 1;
var T_LH2 = 2;
var T_LW2 = 3;
var T_LBU2 = 4;
var T_LHU2 = 5;
var T_FENCE2 = 6;
var T_ADDI2 = 7;
var T_SLLI2 = 8;
var T_BSETI2 = 9;
var T_BCLRI2 = 10;
var T_BINVI2 = 11;
var T_CTZ2 = 12;
var T_CPOP2 = 13;
var T_SEXT_H2 = 14;
var T_SEXT_B2 = 15;
var T_CLZ2 = 16;
var T_ZIP2 = 17;
var T_UNZIP2 = 18;
var T_SLTI2 = 19;
var T_SLTIU2 = 20;
var T_XORI2 = 21;
var T_ORI2 = 22;
var T_ANDI2 = 23;
var T_SRLI2 = 24;
var T_SRAI2 = 25;
var T_BEXTI2 = 26;
var T_RORI2 = 27;
var T_REV82 = 28;
var T_BREV82 = 29;
var T_ORC_B2 = 30;
var T_ZEXT_H2 = 31;
var T_SB2 = 32;
var T_SH2 = 33;
var T_SW2 = 34;
var T_LR_W2 = 35;
var T_SC_W2 = 36;
var T_AMOADD_W2 = 37;
var T_AMOSWAP_W2 = 38;
var T_AMOXOR_W2 = 39;
var T_AMOOR_W2 = 40;
var T_AMOAND_W2 = 41;
var T_AMOMIN_W2 = 42;
var T_AMOMAX_W2 = 43;
var T_AMOMINU_W2 = 44;
var T_AMOMAXU_W2 = 45;
var T_ADD2 = 46;
var T_SUB2 = 47;
var T_MUL2 = 48;
var T_SLL2 = 49;
var T_MULH2 = 50;
var T_BSET2 = 51;
var T_BCLR2 = 52;
var T_ROL2 = 53;
var T_BINV2 = 54;
var T_SLT2 = 55;
var T_MULHSU2 = 56;
var T_SH1ADD2 = 57;
var T_SLTU2 = 58;
var T_MULHU2 = 59;
var T_XOR2 = 60;
var T_DIV2 = 61;
var T_SH2ADD2 = 62;
var T_PACK2 = 63;
var T_MIN2 = 64;
var T_XNOR2 = 65;
var T_SRL2 = 66;
var T_MINU2 = 67;
var T_SRA2 = 68;
var T_BEXT2 = 69;
var T_ROR2 = 70;
var T_DIVU2 = 71;
var T_OR2 = 72;
var T_REM2 = 73;
var T_MAX2 = 74;
var T_ORN2 = 75;
var T_SH3ADD2 = 76;
var T_AND2 = 77;
var T_ANDN2 = 78;
var T_PACKH2 = 79;
var T_MAXU2 = 80;
var T_REMU2 = 81;
var T_H3_BLOCK2 = 82;
var T_H3_UNBLOCK2 = 83;
var T_LUI2 = 84;
var T_AUIPC2 = 85;
var T_BEQ2 = 86;
var T_BNE2 = 87;
var T_BLT2 = 88;
var T_BGE2 = 89;
var T_BLTU2 = 90;
var T_BGEU2 = 91;
var T_JALR2 = 92;
var T_JAL2 = 93;
var T_MRET2 = 94;
var T_ECALL2 = 95;
var T_EBREAK2 = 96;
var T_WFI2 = 97;
var LAST_IRQ = 51;
var MIP_MEIP = 1 << 11;
var MIP_MTIP = 1 << 7;
var MIP_MSIP = 1 << 3;
var DIV_STALL_CYCLES = 18;
var TIMER_IRQ_ENTRY_EXTRA_CYCLES = 7;
var T_CSRRW2 = 98;
var T_CSRRS2 = 99;
var T_CSRRC2 = 100;
var T_CSRWI2 = 101;
var T_CSRRSI2 = 102;
var T_CSRRCI2 = 103;
var T_H3_BEXTM2 = 104;
var T_H3_BEXTMI2 = 105;
var T_CM_PUSH2 = 106;
var T_CM_POP2 = 107;
var T_CM_POPRETZ2 = 108;
var T_CM_POPRET2 = 109;
var T_CM_MVSA012 = 110;
var T_CM_MVA01S2 = 111;
var xreg_list = [
  [],
  [],
  [],
  [],
  [1],
  [8, 1],
  [9, 8, 1],
  [18, 9, 8, 1],
  [19, 18, 9, 8, 1],
  [20, 19, 18, 9, 8, 1],
  [21, 20, 19, 18, 9, 8, 1],
  [22, 21, 20, 19, 18, 9, 8, 1],
  [23, 22, 21, 20, 19, 18, 9, 8, 1],
  [24, 23, 22, 21, 20, 19, 18, 9, 8, 1],
  [25, 24, 23, 22, 21, 20, 19, 18, 9, 8, 1],
  [27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 9, 8, 1]
];
var stack_adj_base = [0, 0, 0, 0, 16, 16, 16, 16, 32, 32, 32, 32, 48, 48, 48, 64];
var RISCV_RESET_VECTOR = 32252;
var CPU = class {
  constructor(chip, coreLabel, mhartid) {
    this.chip = chip;
    this.coreLabel = coreLabel;
    this.mhartid = mhartid;
    this.waiting = false;
    /** True when `waiting` is due to h3.block rather than wfi. An unblock
     * signal ends only a block sleep, never a wfi sleep (hazard3_power_ctrl.v:
     * sleeping_on_wfi wakes on wfi_wakeup_req alone). */
    this.waitingOnBlock = false;
    this.eventRegistered = false;
    this.regs = new Int32Array(32);
    this.csrs = new Uint32Array(4096);
    this.pc = 0;
    this.next_pc = 0;
    this.cycles = 0;
    // avoids int32_t overflow past ~2.15B cycles
    // Performance counters, backed by their own Int53 counters (exact to 2^53, like
    // `cycles`) split into low/high halves at the CSR boundary. MCOUNTINHIBIT gates
    // them, and resets with both inhibit bits set so they hold at 0 until firmware
    // clears CY (mcycle) / IR (minstret).
    this.mcycle = 0;
    this.minstret = 0;
    this.currentMode = 0 /* Mode_Machine */;
    this.interruptsUpdated = false;
    this.meiea = new Array(512);
    this.meipa = new Array(512);
    this.meifa = new Array(512);
    // Level of each external IRQ line as the chip drives it; MEIPA is this OR MEIFA.
    this.irqLine = new Array(512);
    // IRQ whose MEIFA force a MEINEXT read cleared; its pending state follows at the next
    // instruction boundary so a csrrsi on MEINEXT still sees the value it read.
    this.forceClearedIrq = -1;
    // A divide runs in the background for the cycles in divStall; an interrupt taken meanwhile
    // abandons it (Hazard3 takes the interrupt at once and re-executes the divide after the return).
    this.divStall = 0;
    this.divPc = 0;
    this.divRd = 0;
    this.divOld = 0;
    this.meipra = new Array(512);
    // External-interrupt candidate list: the enabled+pending IRQs, kept sorted by
    // descending priority/ascending irq_number (see updateMEINEXT). Stored as two
    // fixed-capacity parallel Int32Arrays + a manual count, not a growable array —
    // cts2c has no `.sort()`/`.filter()` support, and `new Array<E>()` isn't the `[]`
    // literal shape its `.push()`-only growable support requires. 512 slots matches
    // meiea/meipa/meifa/meipra and is Hazard3's external-IRQ bound (can't overflow).
    // insertCandidate/removeCandidate below replace push+sort / filter.
    this.candidateIrq = new Array(512);
    this.candidatePriority = new Array(512);
    this.candidateCount = 0;
    this.did_just_jump = false;
    /** Destination register of the previous instruction if it was a load, else NO_LOAD:
     * an instruction that reads it right away stalls one cycle. */
    this.loadDest = NO_LOAD;
    /** Current privilege level: 3 = M-mode, 0 = U-mode (Hazard3 has no S-mode). */
    this.privilege = 3;
    // LR/SC reservation: -1 = no active reservation, otherwise the 16-byte
    // granule-aligned reservation address. lr.w sets it; sc.w checks it;
    // lr.w or AMO on the other hart to the same granule invalidates it.
    this.lr_addr = -1;
    this.inst_length = 0;
    // Packed decode entry for current instruction (see decode.ts for layout).
    this.curPacked = 0;
    // Hazard3 branch predictor
    this.btb = -1;
    this.reset();
  }
  getRegister(index) {
    return this.regs[index];
  }
  getRegisterU(index) {
    return this.regs[index] >>> 0;
  }
  setRegister(index, value) {
    if (index !== 0) this.regs[index] = value;
  }
  setRegisterU(index, value) {
    if (index !== 0) this.regs[index] = value;
  }
  getCycles() {
    return this.cycles;
  }
  addCycles(delta) {
    this.cycles += delta;
  }
  setOtherCore(other) {
    this.otherCore = other;
  }
  invalidateLrReservation(addr) {
    if (this.lr_addr === (addr & ~15)) this.lr_addr = -1;
  }
  // h3.unblock (SEV). RP2350 cross-wires each core's unblock output to the
  // other core AND loops it back to the sender (datasheet section 3.4), and
  // the signal is sticky: it ends an h3.block sleep, or arms the core's next
  // h3.block to fall through. It does NOT end a wfi sleep (only interrupts
  // do), but still latches for the next h3.block.
  fireSEV() {
    for (const core of [this, this.otherCore]) {
      if (core.waiting && core.waitingOnBlock) {
        core.waiting = false;
      } else {
        core.eventRegistered = true;
      }
    }
  }
  get PC() {
    return this.pc;
  }
  set PC(value) {
    this.pc = value;
  }
  get coreIndex() {
    return this.mhartid;
  }
  get logger() {
    return this.chip.logger;
  }
  reset() {
    this.pc = RISCV_RESET_VECTOR;
    this.waiting = false;
    this.waitingOnBlock = false;
    this.eventRegistered = false;
    this.meiea.fill(0);
    this.meipa.fill(0);
    this.meifa.fill(0);
    this.irqLine.fill(0);
    this.forceClearedIrq = -1;
    this.divStall = 0;
    this.meipra.fill(0);
    this.candidateCount = 0;
    this.interruptsUpdated = false;
    this.loadDest = NO_LOAD;
    this.csrs.fill(0);
    this.csrs[768] = 3 << 11;
    this.privilege = 3;
    this.csrs[769] = 1083183365;
    this.csrs[773] = 2096896;
    this.csrs[800] = 5;
    this.csrs[3044] = 1 << 31 >>> 0;
    this.csrs[3045] = 1 << 15;
    this.csrs[3857] = 9 << 7 | 19;
    this.csrs[3858] = 27;
    this.csrs[3859] = 2264682047;
  }
  transferState(s) {
    this.waiting = s.bool(this.waiting);
    this.waitingOnBlock = s.bool(this.waitingOnBlock);
    this.eventRegistered = s.bool(this.eventRegistered);
    s.i32array(this.regs, 32);
    s.u32array(this.csrs, 4096);
    this.pc = s.i32(this.pc);
    this.next_pc = s.i32(this.next_pc);
    this.cycles = s.i53(this.cycles);
    this.mcycle = s.i53(this.mcycle);
    this.minstret = s.i53(this.minstret);
    this.currentMode = s.i32(this.currentMode);
    this.interruptsUpdated = s.bool(this.interruptsUpdated);
    s.i32array(this.meiea, 512);
    s.i32array(this.meipa, 512);
    s.i32array(this.meifa, 512);
    s.i32array(this.irqLine, 512);
    this.forceClearedIrq = s.i32(this.forceClearedIrq);
    this.divStall = s.i32(this.divStall);
    this.divPc = s.i32(this.divPc);
    this.divRd = s.i32(this.divRd);
    this.divOld = s.i32(this.divOld);
    s.i32array(this.meipra, 512);
    s.i32array(this.candidateIrq, 512);
    s.i32array(this.candidatePriority, 512);
    this.candidateCount = s.i32(this.candidateCount);
    this.did_just_jump = s.bool(this.did_just_jump);
    this.privilege = s.i32(this.privilege);
    this.lr_addr = s.i32(this.lr_addr);
    this.inst_length = s.i32(this.inst_length);
    this.curPacked = s.i53(this.curPacked);
    this.btb = s.i32(this.btb);
    this.loadDest = s.i32(this.loadDest);
  }
  printDisassembly() {
    const pc = this.pc;
    if (this.chip.disassembly) {
      const search = (this.pc.toString(16) + ":").replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&");
      const re = new RegExp(search + "(.*)");
      const res = re.exec(this.chip.disassembly);
      const dis = res == null ? "?" : res[1];
      this.logger.info(this.coreLabel, `PC 0x${this.pc.toString(16)} - ${dis}`);
    } else {
      this.logger.info(this.coreLabel, `PC 0x${this.pc.toString(16)}`);
    }
  }
  executeInstruction() {
    const start = this.cycles;
    this.checkForInterrupts();
    const before = this.cycles;
    if (this.waiting) {
      this.cycles++;
      if (!(this.csrs[800] & 1)) this.mcycle++;
      return this.cycles - start;
    }
    if (this.divStall > 0) {
      this.divStall--;
      this.cycles++;
      if (!(this.csrs[800] & 1)) this.mcycle++;
      return this.cycles - start;
    }
    this.curPacked = getDecodeEntry(this.chip, this.pc);
    try {
      this.executePacked();
    } catch (e) {
      this.printDisassembly();
      throw e;
    }
    this.cycles++;
    this.countPerformance(before);
    return this.cycles - start;
  }
  /** Advances mcycle by the cycles the retired instruction took (everything since
   * `cyclesBefore`: base cycle, branch and jump penalties, stalls) and minstret by one,
   * per MCOUNTINHIBIT. */
  countPerformance(cyclesBefore) {
    const mcountinhibit = this.csrs[800];
    if (!(mcountinhibit & 1)) this.mcycle += this.cycles - cyclesBefore;
    if (!(mcountinhibit & 4)) this.minstret++;
  }
  executeInstructionsUpTo(cycle) {
    this.checkForInterrupts();
    if (this.waiting) {
      if (this.cycles < cycle) {
        if (!(this.csrs[800] & 1)) this.mcycle += cycle - this.cycles;
        this.cycles = cycle;
      }
      return;
    }
    while (this.cycles < cycle) {
      this.executeInstruction();
    }
  }
  step(instruction) {
    this.curPacked = decodeWord(instruction >>> 0);
    this.executePacked();
  }
  // Run one instruction from curPacked. Extracts fields, sign-extends the
  // immediate to the width required by each instruction group, dispatches to
  // per-group methods, then runs the PC-update tail.
  //
  // Immediate encoding: decode.ts stores raw immediates masked to 21 bits in
  // the high part of the packed entry. Sign extension to the encoding width is
  // done HERE (in the dispatch) via arithmetic shifts, so exec methods receive
  // ready-to-use 32-bit signed values:
  //   I/S-type (12-bit):  sx12 = (imm << 20) >> 20
  //   B-type   (13-bit):  sx13 = (imm << 19) >> 19
  //   J-type   (21-bit):  sx21 = (imm << 11) >> 11
  //   U-type   (20-bit):  imm << 12 (always positive, just shift into place)
  executePacked() {
    const packed = this.curPacked;
    const ops = packed >>> 0;
    const tag = ops >>> 24 & 255;
    const r = ops >>> 9 & 31;
    const s1 = ops >>> 14 & 31;
    const s2 = ops >>> 19 & 31;
    const is32 = ops >>> 8 & 1;
    const imm = int53High(packed);
    if (is32 && this.pc & 3 && this.did_just_jump) this.cycles++;
    const ld = this.loadDest;
    this.loadDest = NO_LOAD;
    this.cycles += (s1 ^ ld) - 1 >>> 31 | (s2 ^ ld) - 1 >>> 31;
    this.inst_length = is32 ? 4 : 2;
    switch (tag) {
      case T_INVALID2:
        this.trapEntry(2, true);
        break;
      case T_LB2:
      case T_LH2:
      case T_LW2:
      case T_LBU2:
      case T_LHU2:
        this.execLoad(tag, r, s1, imm << 20 >> 20);
        break;
      case T_FENCE2:
        break;
      case T_ADDI2:
      case T_SLLI2:
      case T_BSETI2:
      case T_BCLRI2:
      case T_BINVI2:
      case T_CTZ2:
      case T_CPOP2:
      case T_SEXT_H2:
      case T_SEXT_B2:
      case T_CLZ2:
      case T_ZIP2:
      case T_UNZIP2:
      case T_SLTI2:
      case T_SLTIU2:
      case T_XORI2:
      case T_ORI2:
      case T_ANDI2:
      case T_SRLI2:
      case T_SRAI2:
      case T_BEXTI2:
      case T_RORI2:
      case T_REV82:
      case T_BREV82:
      case T_ORC_B2:
      case T_ZEXT_H2:
        this.execOpImm(tag, r, s1, imm << 20 >> 20);
        break;
      case T_SB2:
      case T_SH2:
      case T_SW2:
        this.execStore(tag, s1, s2, imm << 20 >> 20);
        break;
      case T_LR_W2:
      case T_SC_W2:
      case T_AMOADD_W2:
      case T_AMOSWAP_W2:
      case T_AMOXOR_W2:
      case T_AMOOR_W2:
      case T_AMOAND_W2:
      case T_AMOMIN_W2:
      case T_AMOMAX_W2:
      case T_AMOMINU_W2:
      case T_AMOMAXU_W2:
        this.execAmo(tag, r, s1, s2);
        break;
      case T_ADD2:
      case T_SUB2:
      case T_MUL2:
      case T_SLL2:
      case T_MULH2:
      case T_BSET2:
      case T_BCLR2:
      case T_ROL2:
      case T_BINV2:
      case T_SLT2:
      case T_MULHSU2:
      case T_SH1ADD2:
      case T_SLTU2:
      case T_MULHU2:
      case T_XOR2:
      case T_DIV2:
      case T_SH2ADD2:
      case T_PACK2:
      case T_MIN2:
      case T_XNOR2:
      case T_SRL2:
      case T_MINU2:
      case T_SRA2:
      case T_BEXT2:
      case T_ROR2:
      case T_DIVU2:
      case T_OR2:
      case T_REM2:
      case T_MAX2:
      case T_ORN2:
      case T_SH3ADD2:
      case T_AND2:
      case T_ANDN2:
      case T_PACKH2:
      case T_MAXU2:
      case T_REMU2:
        this.execOp(tag, r, s1, s2);
        break;
      case T_H3_BLOCK2:
      case T_H3_UNBLOCK2:
        this.execH3(tag);
        break;
      case T_LUI2:
        this.setRegisterU(r, imm << 12 >>> 0);
        break;
      case T_AUIPC2:
        this.setRegister(r, (imm << 12) + this.pc);
        break;
      case T_BEQ2:
      case T_BNE2:
      case T_BLT2:
      case T_BGE2:
      case T_BLTU2:
      case T_BGEU2:
        this.execBranch(tag, s1, s2, imm << 19 >> 19);
        return;
      // has set the PC
      case T_JALR2: {
        const target = this.getRegister(s1) + (imm << 20 >> 20) & ~1;
        this.setRegister(r, this.pc + this.inst_length);
        this.next_pc = target;
        this.cycles++;
        break;
      }
      case T_JAL2: {
        const link = this.pc + this.inst_length;
        this.setRegister(r, link);
        checkTraceMagic(this, link);
        this.next_pc = this.pc + (imm << 11 >> 11);
        this.cycles++;
        break;
      }
      case T_MRET2:
      case T_ECALL2:
      case T_EBREAK2:
      case T_WFI2:
      case T_CSRRW2:
      case T_CSRRS2:
      case T_CSRRC2:
      case T_CSRWI2:
      case T_CSRRSI2:
      case T_CSRRCI2:
        this.execSystem(tag, r, s1, imm);
        break;
      case T_H3_BEXTM2:
      case T_H3_BEXTMI2:
        this.execCustom0(tag, r, s1, s2, imm);
        break;
      case T_CM_PUSH2:
      case T_CM_POP2:
      case T_CM_POPRETZ2:
      case T_CM_POPRET2:
      case T_CM_MVSA012:
      case T_CM_MVA01S2:
        this.execZcmp(tag, r, s1, s2, imm);
        break;
      default:
        throw Error(`Unhandled tag ${tag} at PC 0x${this.pc.toString(16)}`);
    }
    if (this.next_pc != 0) {
      this.pc = this.next_pc;
      this.next_pc = 0;
      this.did_just_jump = true;
    } else {
      this.pc += this.inst_length;
      this.did_just_jump = false;
    }
  }
  /** Raises a misaligned load (cause 4) / store-AMO (cause 6) exception when
   * `addr & mask` is non-zero. Hazard3 traps instead of splitting the access. */
  misaligned(addr, mask, cause) {
    if ((addr & mask) === 0) return false;
    this.trapEntry(cause, true);
    return true;
  }
  execLoad(tag, r, s1, imm) {
    const addr = this.getRegisterU(s1) + imm >>> 0;
    if (tag === T_LW2 && this.misaligned(addr, 3, 4)) return;
    if ((tag === T_LH2 || tag === T_LHU2) && this.misaligned(addr, 1, 4)) return;
    if (tag === T_LB2) this.setRegister(r, signExtend8(this.chip.readUint8(addr)));
    else if (tag === T_LH2) this.setRegister(r, signExtend16(this.chip.readUint16(addr)));
    else if (tag === T_LW2) this.setRegisterU(r, this.chip.readUint32(addr));
    else if (tag === T_LBU2) this.setRegister(r, this.chip.readUint8(addr));
    else this.setRegister(r, this.chip.readUint16(addr));
    this.loadDest = r !== 0 ? r : NO_LOAD;
    if (addr >>> 29 === 2) {
      if (addr >>> 28 === 4) this.cycles += 2;
      else if (addr >>> 16 === 20496) this.cycles += 1;
    }
  }
  execStore(tag, s1, s2, imm) {
    const addr = this.getRegister(s1) + imm >>> 0;
    if (tag === T_SW2 && this.misaligned(addr, 3, 6)) return;
    if (tag === T_SH2 && this.misaligned(addr, 1, 6)) return;
    const v = this.getRegister(s2);
    if (tag === T_SB2) this.chip.writeUint8(addr, v & 255);
    else if (tag === T_SH2) this.chip.writeUint16(addr, v & 65535);
    else this.chip.writeUint32(addr, v);
    if (addr >>> 28 === 4) this.cycles += 3;
  }
  // imm is already sign-extended to 12 bits by executePacked.
  execOpImm(tag, r, s1, imm) {
    switch (tag) {
      case T_ADDI2:
        this.setRegisterU(r, this.getRegisterU(s1) + imm >>> 0);
        break;
      case T_SLLI2:
        this.setRegisterU(r, this.getRegisterU(s1) << imm);
        break;
      case T_BSETI2:
        this.setRegister(r, this.getRegister(s1) | 1 << imm);
        break;
      case T_BCLRI2:
        this.setRegister(r, this.getRegister(s1) & ~(1 << imm));
        break;
      case T_BINVI2:
        this.setRegister(r, this.getRegister(s1) ^ 1 << imm);
        break;
      case T_CTZ2: {
        const t = this.getRegister(s1) >>> 0;
        this.setRegister(r, t === 0 ? 32 : 31 - Math.clz32(t & -t));
        break;
      }
      case T_CPOP2: {
        let t = this.getRegister(s1) >>> 0;
        t = t - (t >> 1 & 1431655765);
        t = (t & 858993459) + (t >> 2 & 858993459);
        this.setRegister(r, (t + (t >> 4) & 252645135) * 16843009 >> 24);
        break;
      }
      case T_SEXT_H2:
        this.setRegister(r, signExtend16(this.getRegisterU(s1) & 65535));
        break;
      case T_SEXT_B2:
        this.setRegister(r, signExtend8(this.getRegisterU(s1) & 255));
        break;
      case T_CLZ2:
        this.setRegister(r, Math.clz32(this.getRegisterU(s1)));
        break;
      case T_ZIP2: {
        const u = this.getRegisterU(s1);
        let result = 0;
        for (let i = 0; i < 16; i++) {
          result |= (u >>> 16 + i & 1) << 2 * i;
          result |= (u >>> i & 1) << 2 * i + 1;
        }
        this.setRegisterU(r, result >>> 0);
        break;
      }
      case T_UNZIP2: {
        const u = this.getRegisterU(s1);
        let result = 0;
        for (let i = 0; i < 16; i++) {
          result |= (u >>> 2 * i + 1 & 1) << i;
          result |= (u >>> 2 * i & 1) << 16 + i;
        }
        this.setRegisterU(r, result >>> 0);
        break;
      }
      case T_SLTI2:
        this.setRegister(r, this.getRegister(s1) < imm ? 1 : 0);
        break;
      case T_SLTIU2:
        this.setRegister(r, this.getRegisterU(s1) < (imm & 4095) ? 1 : 0);
        break;
      case T_XORI2:
        this.setRegister(r, this.getRegister(s1) ^ imm);
        break;
      case T_ORI2:
        this.setRegister(r, this.getRegister(s1) | imm);
        break;
      case T_ANDI2:
        this.setRegister(r, this.getRegister(s1) & imm);
        break;
      case T_SRLI2:
        this.setRegister(r, this.getRegister(s1) >>> imm);
        break;
      case T_SRAI2:
        this.setRegister(r, this.getRegister(s1) >> imm);
        break;
      case T_BEXTI2:
        this.setRegister(r, this.getRegister(s1) >>> imm & 1);
        break;
      case T_RORI2: {
        const u = this.getRegisterU(s1);
        this.setRegister(r, u << 32 - imm >>> 0 | u >>> imm);
        break;
      }
      case T_REV82: {
        const v = this.getRegister(s1);
        this.setRegisterU(
          r,
          (v >>> 24 | v >>> 8 & 65280 | v << 8 & 16711680 | (v & 255) << 24 >>> 0) >>> 0
        );
        break;
      }
      case T_BREV82: {
        const u = this.getRegisterU(s1);
        let result = 0;
        for (let i = 0; i < 32; i += 8) {
          let by = u >>> i & 255;
          by = (by & 240) >> 4 | (by & 15) << 4;
          by = (by & 204) >> 2 | (by & 51) << 2;
          by = (by & 170) >> 1 | (by & 85) << 1;
          result |= by << i;
        }
        this.setRegisterU(r, result >>> 0);
        break;
      }
      case T_ORC_B2: {
        const u = this.getRegisterU(s1);
        let result = 0;
        for (let i = 0; i < 32; i += 8) {
          if (u & 128 << i) result |= 255 << i;
        }
        this.setRegisterU(r, result >>> 0);
        break;
      }
      case T_ZEXT_H2:
        this.setRegisterU(r, this.getRegisterU(s1) & 65535);
        break;
    }
  }
  execAmo(tag, r, s1, s2) {
    const addr = this.getRegisterU(s1);
    if (this.misaligned(addr, 3, tag === T_LR_W2 ? 4 : 6)) return;
    if (tag === T_LR_W2) {
      this.setRegisterU(r, this.chip.readUint32(addr));
      this.lr_addr = addr & ~15;
      this.otherCore.invalidateLrReservation(addr);
      this.cycles += 1;
      return;
    }
    if (tag === T_SC_W2) {
      if (this.lr_addr === (addr & ~15)) {
        this.chip.writeUint32(addr, this.getRegisterU(s2));
        this.setRegisterU(r, 0);
      } else {
        this.setRegisterU(r, 1);
      }
      this.lr_addr = -1;
      this.cycles += 1;
      return;
    }
    const v = this.getRegisterU(s2);
    const mem = this.chip.readUint32(addr);
    this.setRegisterU(r, mem);
    let sv;
    if (tag === T_AMOADD_W2) sv = mem + v >>> 0;
    else if (tag === T_AMOSWAP_W2) sv = v;
    else if (tag === T_AMOXOR_W2) sv = mem ^ v;
    else if (tag === T_AMOOR_W2) sv = mem | v;
    else if (tag === T_AMOAND_W2) sv = mem & v;
    else if (tag === T_AMOMIN_W2) sv = (mem | 0) < (v | 0) ? mem : v;
    else if (tag === T_AMOMAX_W2) sv = (mem | 0) > (v | 0) ? mem : v;
    else if (tag === T_AMOMINU_W2) sv = mem < v ? mem : v;
    else sv = mem > v ? mem : v;
    this.chip.writeUint32(addr, sv);
    this.otherCore.invalidateLrReservation(addr);
    this.cycles += 3;
  }
  execOp(tag, r, s1, s2) {
    const a = this.getRegister(s1), b = this.getRegister(s2);
    switch (tag) {
      case T_ADD2:
        this.setRegister(r, a + b);
        break;
      case T_SUB2:
        this.setRegister(r, a - b);
        break;
      case T_MUL2:
        this.setRegister(r, Math.imul(a, b));
        break;
      case T_SLL2:
        this.setRegister(r, a << b);
        break;
      case T_MULH2: {
        let hi = umulh(a >>> 0, b >>> 0);
        if (a < 0) hi = hi - (b >>> 0) | 0;
        if (b < 0) hi = hi - (a >>> 0) | 0;
        this.setRegister(r, hi);
        break;
      }
      case T_BSET2:
        this.setRegister(r, a | 1 << (b & 31));
        break;
      case T_BCLR2:
        this.setRegister(r, a & ~(1 << (b & 31)));
        break;
      case T_ROL2: {
        const sh = b & 31;
        this.setRegister(r, (a << sh | a >>> 32 - sh) >>> 0);
        break;
      }
      case T_BINV2:
        this.setRegister(r, a ^ 1 << (b & 31));
        break;
      case T_SLT2:
        this.setRegister(r, a < b ? 1 : 0);
        break;
      case T_MULHSU2: {
        const bu = b >>> 0;
        let hi = umulh(a >>> 0, bu);
        if (a < 0) hi = hi - bu | 0;
        this.setRegister(r, hi);
        break;
      }
      case T_SH1ADD2:
        this.setRegister(r, (a << 1) + b & 4294967295);
        break;
      case T_SLTU2:
        this.setRegister(r, a >>> 0 < b >>> 0 ? 1 : 0);
        break;
      case T_MULHU2:
        this.setRegisterU(r, umulh(a >>> 0, b >>> 0));
        break;
      case T_XOR2:
        this.setRegister(r, a ^ b);
        break;
      case T_DIV2:
        this.beginDivide(r);
        if (b === 0) this.setRegisterU(r, 4294967295);
        else if (a >>> 0 === 2147483648 && b >>> 0 === 4294967295) this.setRegisterU(r, 2147483648);
        else this.setRegister(r, a / b | 0);
        break;
      case T_SH2ADD2:
        this.setRegister(r, (a << 2) + b & 4294967295);
        break;
      case T_PACK2:
        this.setRegister(r, a & 65535 | (b & 65535) << 16);
        break;
      case T_MIN2:
        this.setRegister(r, a < b ? a : b);
        break;
      case T_XNOR2:
        this.setRegister(r, ~a ^ b);
        break;
      case T_SRL2:
        this.setRegister(r, a >>> b);
        break;
      case T_MINU2: {
        const u1 = a >>> 0, u2 = b >>> 0;
        this.setRegister(r, u1 < u2 ? u1 : u2);
        break;
      }
      case T_SRA2:
        this.setRegister(r, a >> b);
        break;
      case T_BEXT2:
        this.setRegister(r, a >>> (b & 31) & 1);
        break;
      case T_ROR2: {
        const sh = b & 31;
        const u = a >>> 0;
        this.setRegister(r, u << 32 - sh >>> 0 | u >>> sh);
        break;
      }
      case T_DIVU2:
        this.beginDivide(r);
        if (b === 0) this.setRegisterU(r, 4294967295);
        else this.setRegister(r, (a >>> 0) / (b >>> 0) >>> 0);
        break;
      case T_OR2:
        this.setRegister(r, a | b);
        break;
      case T_REM2:
        this.beginDivide(r);
        if (b === 0) this.setRegister(r, a);
        else if (a >>> 0 === 2147483648 && b >>> 0 === 4294967295) this.setRegister(r, 0);
        else this.setRegister(r, a % b);
        break;
      case T_MAX2:
        this.setRegister(r, a > b ? a : b);
        break;
      case T_ORN2:
        this.setRegister(r, a | ~b);
        break;
      case T_SH3ADD2:
        this.setRegister(r, (a << 3) + b & 4294967295);
        break;
      case T_AND2:
        this.setRegister(r, a & b);
        break;
      case T_ANDN2:
        this.setRegister(r, a & ~b);
        break;
      case T_PACKH2:
        this.setRegister(r, a & 255 | (b & 255) << 8);
        break;
      case T_MAXU2: {
        const u1 = a >>> 0, u2 = b >>> 0;
        this.setRegisterU(r, (u1 > u2 ? u1 : u2) >>> 0);
        break;
      }
      case T_REMU2:
        this.beginDivide(r);
        this.setRegisterU(r, (b === 0 ? a : (a >>> 0) % (b >>> 0)) >>> 0);
        break;
    }
  }
  execH3(tag) {
    if (tag === T_H3_BLOCK2) {
      if (this.eventRegistered) this.eventRegistered = false;
      else if (this.wakingInterruptPending()) this.interruptsUpdated = true;
      else {
        this.waiting = true;
        this.waitingOnBlock = true;
      }
    } else this.fireSEV();
  }
  execBranch(tag, s1, s2, imm) {
    let taken = false;
    if (tag === T_BEQ2) taken = this.getRegister(s1) === this.getRegister(s2);
    else if (tag === T_BNE2) taken = this.getRegister(s1) !== this.getRegister(s2);
    else if (tag === T_BLT2) taken = this.getRegister(s1) < this.getRegister(s2);
    else if (tag === T_BGE2) taken = this.getRegister(s1) >= this.getRegister(s2);
    else if (tag === T_BLTU2) taken = this.getRegisterU(s1) < this.getRegisterU(s2);
    else taken = this.getRegisterU(s1) >= this.getRegisterU(s2);
    const target = taken ? this.pc + imm : this.pc + this.inst_length;
    this.did_just_jump = this.h3_branch_cycles(taken, imm < 0);
    this.pc = target;
  }
  execSystem(tag, r, s1, imm) {
    if (tag === T_MRET2) {
      let mstatus = this.getCSR(768, 0);
      this.privilege = mstatus >>> 11 & 3;
      mstatus &= ~(3 << 11);
      mstatus &= ~8;
      mstatus |= mstatus >>> 4 & 8;
      mstatus |= 1 << 7;
      this.setCSR(768, mstatus, 0);
      this.next_pc = this.getCSR(833, 0);
      this.cycles++;
      this.updateMEICONTEXT_priority_restore();
      this.interruptsUpdated = true;
    } else if (tag === T_ECALL2)
      this.trapEntry(this.privilege === 0 ? 8 : 11, true);
    else if (tag === T_EBREAK2) this.trapEntry(3, true);
    else if (tag === T_WFI2) {
      if (this.wakingInterruptPending()) this.interruptsUpdated = true;
      else {
        this.waiting = true;
        this.waitingOnBlock = false;
      }
    } else if (tag === T_CSRRW2) {
      const csr = imm & 4095;
      const newVal = this.getRegister(s1);
      if (r !== 0) this.setRegister(r, this.getCSR(csr, newVal));
      this.setCSR(csr, newVal, newVal);
    } else if (tag === T_CSRRS2) {
      const csr = imm & 4095;
      const orVal = this.getRegister(s1);
      const old = this.getCSR(csr, orVal);
      if (s1 !== 0) this.setCSR(csr, old | orVal, orVal);
      this.setRegister(r, old);
    } else if (tag === T_CSRRC2) {
      const csr = imm & 4095;
      const notVal = this.getRegister(s1);
      const old = this.getCSR(csr, notVal);
      if (notVal !== 0) this.setCSR(csr, old & ~notVal, notVal);
      this.setRegister(r, old);
    } else {
      const csr = imm >>> 5 & 4095;
      const imm5 = imm & 31;
      if (tag === T_CSRWI2) {
        if (r !== 0) this.setRegister(r, this.getCSR(csr, imm5));
        this.setCSR(csr, imm5, imm5);
      } else if (tag === T_CSRRSI2) {
        const old = this.getCSR(csr, imm5);
        if (imm5 !== 0) this.setCSR(csr, old | imm5, imm5);
        this.setRegister(r, old);
      } else {
        const old = this.getCSR(csr, imm5);
        if (imm5 !== 0) this.setCSR(csr, old & ~imm5, imm5);
        this.setRegister(r, old);
      }
    }
  }
  execCustom0(tag, r, s1, s2, imm) {
    const size = imm >>> 1 & 7;
    const sh = tag === T_H3_BEXTM2 ? this.getRegisterU(s2) : s2;
    this.setRegisterU(r, this.getRegisterU(s1) >>> sh & (2 << size) - 1);
  }
  execZcmp(tag, r, s1, s2, imm) {
    if (tag === T_CM_PUSH2) {
      const stack_adj = stack_adj_base[s2] + imm;
      const sp = this.getRegisterU(2);
      let addr = sp - 4;
      for (const reg of xreg_list[s2]) {
        this.chip.writeUint32(addr, this.getRegisterU(reg));
        addr -= 4;
        this.cycles++;
      }
      this.setRegisterU(2, sp - stack_adj);
    } else if (tag === T_CM_POP2 || tag === T_CM_POPRETZ2 || tag === T_CM_POPRET2) {
      const stack_adj = stack_adj_base[s2] + imm;
      const sp = this.getRegisterU(2);
      let addr = sp + stack_adj - 4;
      for (const reg of xreg_list[s2]) {
        this.setRegisterU(reg, this.chip.readUint32(addr));
        addr -= 4;
        this.cycles++;
      }
      this.setRegisterU(2, sp + stack_adj);
      if (tag === T_CM_POPRETZ2) this.setRegister(10, 0);
      if (tag === T_CM_POPRET2 || tag === T_CM_POPRETZ2) {
        this.next_pc = this.getRegister(1) & ~1;
        this.cycles++;
      }
    } else {
      this.setRegister(r, this.getRegister(s2));
      this.setRegister(s1, this.getRegister(imm));
    }
  }
  setInterruptEnabled(irq, value) {
    if (value && !this.meiea[irq] && this.meipa[irq]) {
      this.meiea[irq] = 1;
      this.insertCandidate(irq, this.meipra[irq]);
      this.updateMEINEXT();
      this.interruptsUpdated = true;
    } else if (!value && this.meiea[irq] && this.meipa[irq]) {
      this.removeCandidate(irq);
      this.updateMEINEXT();
    }
    this.meiea[irq] = +value;
  }
  // Insertion-sort step: maintain descending-priority/ascending-irq_number order by
  // shifting lower-priority (or equal-priority/higher-irq_number) entries right, then
  // drop the new entry into the gap. setInterrupt only calls this for an irq not
  // already present (guarded by `!this.meipa[irq]` at the call site, cleared before
  // re-insert), so no duplicate handling is needed.
  insertCandidate(irq, priority) {
    let i = this.candidateCount;
    while (i > 0 && (this.candidatePriority[i - 1] < priority || this.candidatePriority[i - 1] === priority && this.candidateIrq[i - 1] > irq)) {
      this.candidatePriority[i] = this.candidatePriority[i - 1];
      this.candidateIrq[i] = this.candidateIrq[i - 1];
      i--;
    }
    this.candidatePriority[i] = priority;
    this.candidateIrq[i] = irq;
    this.candidateCount++;
  }
  // Remove `irq` if present, preserving the order of the rest (in-place tail shift,
  // like `.filter(...)` without allocating). At most one entry can match — the meipa
  // flag guarantees an irq is never in the list twice (see insertCandidate).
  removeCandidate(irq) {
    let at = -1;
    for (let i = 0; i < this.candidateCount; i++) {
      if (this.candidateIrq[i] === irq) {
        at = i;
        break;
      }
    }
    if (at === -1) return;
    for (let i = at; i < this.candidateCount - 1; i++) {
      this.candidatePriority[i] = this.candidatePriority[i + 1];
      this.candidateIrq[i] = this.candidateIrq[i + 1];
    }
    this.candidateCount--;
  }
  setInterrupt(irq, value) {
    this.irqLine[irq] = value ? 1 : 0;
    this.updatePending(irq);
  }
  /** Recomputes MEIPA (the IRQ line or its MEIFA force) and the candidate list for an IRQ. */
  updatePending(irq) {
    const value = this.irqLine[irq] !== 0 || this.meifa[irq] !== 0;
    if (value && !this.meipa[irq]) {
      this.meipa[irq] = 1;
      if (this.meiea[irq]) {
        this.insertCandidate(irq, this.meipra[irq]);
        this.updateMEINEXT();
        this.interruptsUpdated = true;
      }
    } else if (!value && this.meipa[irq]) {
      this.meipa[irq] = 0;
      this.removeCandidate(irq);
      this.updateMEINEXT();
    }
  }
  updateMEINEXT() {
    const priority = this.candidateCount > 0 ? this.candidatePriority[0] : -1;
    const meicontext = this.csrs[3045];
    if (priority >= (meicontext >>> 24 & 15)) {
      this.csrs[3044] = this.candidateIrq[0] << 2;
    } else {
      this.csrs[3044] = 1 << 31 >>> 0;
    }
    if (priority >= (meicontext >>> 16 & 31)) {
      this.csrs[836] |= MIP_MEIP;
    } else {
      this.csrs[836] &= ~MIP_MEIP;
    }
  }
  updateMEICONTEXT_update() {
    let meicontext = this.csrs[3045];
    const meinext = this.csrs[3044] >>> 0;
    const noirq = meinext >>> 31;
    meicontext &= ~(1 << 15 | 511 << 4 | 31 << 16);
    meicontext |= noirq << 15;
    if (!noirq) {
      const current_irq = meinext >>> 2 & 511;
      meicontext |= current_irq << 4;
      meicontext |= this.meipra[current_irq] + 1 << 16;
    } else {
      meicontext |= 16 << 16;
    }
    this.csrs[3045] = meicontext;
  }
  updateMEICONTEXT_priority_save() {
    let meicontext = this.csrs[3045];
    meicontext &= 65521;
    meicontext |= (this.csrs[3045] >>> 16 & 15) << 24;
    meicontext |= (this.csrs[3045] >>> 24 & 15) << 28;
    const meinext = this.csrs[3044] >>> 0;
    if (!(meinext >> 31)) {
      const current_irq = meinext >>> 2 & 511;
      meicontext |= this.meipra[current_irq] + 1 << 16;
    } else {
      meicontext |= 16 << 16;
    }
    meicontext |= 1;
    this.csrs[3045] = meicontext;
    this.updateMEINEXT();
  }
  updateMEICONTEXT_priority_restore() {
    let meicontext = this.csrs[3045];
    if (!(meicontext & 1)) return;
    meicontext &= 65534;
    meicontext |= this.csrs[3045] >>> 28 << 24;
    meicontext |= (this.csrs[3045] >>> 24 & 15) << 16;
    this.csrs[3045] = meicontext;
    this.updateMEINEXT();
  }
  /** Drives the machine timer interrupt line (MIP.MTIP, bit 7). */
  setTimerInterrupt(value) {
    if (value) {
      this.csrs[836] |= MIP_MTIP;
      if (this.csrs[772] & MIP_MTIP) this.interruptsUpdated = true;
    } else {
      this.csrs[836] &= ~MIP_MTIP;
    }
  }
  /** An enabled external interrupt at or above the current preemption level. */
  externalInterruptPending() {
    return (this.csrs[772] & this.csrs[836] & MIP_MEIP) !== 0;
  }
  /** Drives the machine software interrupt line (MIP.MSIP, bit 3). */
  setSoftwareInterrupt(value) {
    if (value) {
      this.csrs[836] |= MIP_MSIP;
      if (this.csrs[772] & MIP_MSIP) this.interruptsUpdated = true;
    } else {
      this.csrs[836] &= ~MIP_MSIP;
    }
  }
  softwareInterruptPending() {
    return (this.csrs[772] & this.csrs[836] & MIP_MSIP) !== 0;
  }
  timerInterruptPending() {
    return (this.csrs[772] & this.csrs[836] & MIP_MTIP) !== 0;
  }
  /** wfi/h3.block wake condition: an enabled external or timer interrupt
   * (external ones at or above the current preemption level), regardless of
   * MSTATUS.MIE. */
  wakingInterruptPending() {
    return this.externalInterruptPending() || this.softwareInterruptPending() || this.timerInterruptPending();
  }
  // Called between instructions only (mepc must be the next instruction; a
  // trap from inside step() would also have its target clobbered by the
  // post-step PC update). wfi/h3.block instead fall through on a pending
  // interrupt and leave the trap to the next checkForInterrupts(), which per
  // the RISC-V priv spec is exactly "the interrupt trap will be taken on the
  // following instruction".
  resolveWakingInterrupt() {
    const wasWaiting = this.waiting;
    const external = this.externalInterruptPending();
    const software = this.softwareInterruptPending();
    if (!external && !software && !this.timerInterruptPending()) return false;
    if (this.csrs[768] & 8) {
      const timer = !external && !software;
      if (this.divStall > 0) this.abandonDivide();
      if (timer && !wasWaiting) this.cycles += TIMER_IRQ_ENTRY_EXTRA_CYCLES;
      if (external) {
        this.updateMEICONTEXT_priority_save();
        this.trapEntry((1 << 31 | 11) >>> 0);
      } else if (software) {
        this.trapEntry((1 << 31 | 3) >>> 0);
      } else {
        this.trapEntry((1 << 31 | 7) >>> 0);
      }
    }
    this.waiting = false;
    return true;
  }
  /** Applies the pending-state change of an IRQ whose force a MEINEXT read cleared. */
  beginDivide(rd2) {
    const untilAlarm = this.chip.clock.nanosToNextAlarm;
    if (untilAlarm === 0 || untilAlarm > DIV_STALL_CYCLES * 1e9 / this.chip.clkSys) {
      this.cycles += DIV_STALL_CYCLES;
      return;
    }
    this.divStall = DIV_STALL_CYCLES;
    this.divPc = this.pc;
    this.divRd = rd2;
    this.divOld = this.getRegister(rd2);
  }
  /** Undoes the divide still running; the interrupt return re-executes it. */
  abandonDivide() {
    this.setRegister(this.divRd, this.divOld);
    this.pc = this.divPc;
    if (!(this.csrs[800] & 4)) this.minstret--;
    this.divStall = 0;
  }
  applyForceClear() {
    if (this.forceClearedIrq >= 0) {
      const irq = this.forceClearedIrq;
      this.forceClearedIrq = -1;
      this.updatePending(irq);
    }
  }
  checkForInterrupts() {
    if (!this.interruptsUpdated) return;
    this.interruptsUpdated = false;
    this.applyForceClear();
    const before = this.cycles;
    this.resolveWakingInterrupt();
    if (this.cycles !== before && !(this.csrs[800] & 1)) this.mcycle += this.cycles - before;
  }
  trapEntry(mcause, fromStep = false) {
    if (mcause != (1 << 31 | 11) >>> 0) this.csrs[3045] &= ~1;
    this.setCSR(833, this.pc, 0);
    this.setCSR(834, mcause, 0);
    let mstatus = this.getCSR(768, 0);
    mstatus &= ~(3 << 11);
    mstatus |= this.privilege << 11;
    this.privilege = 3;
    mstatus &= ~128;
    mstatus |= mstatus << 4 & 128;
    mstatus &= ~(1 << 3);
    this.setCSR(768, mstatus, 0);
    const mtvec = this.getCSR(773, 0);
    let target;
    if (mcause >> 31 && mtvec & 1) {
      target = mtvec & ~3 | (mcause & 15) << 2;
    } else {
      target = mtvec & ~3;
    }
    if (fromStep) {
      this.next_pc = target;
    } else {
      this.pc = target;
      this.next_pc = 0;
    }
    this.cycles += 3;
  }
  /**
   * Charges a branch's extra cycle. Returns whether the fetch restarts: with a correct
   * prediction it has already gone on at the target, so a target that is not word aligned
   * costs nothing extra.
   */
  h3_branch_cycles(taken, backwards) {
    if (this.pc === this.btb) {
      if (taken && backwards) return false;
      this.btb = -1;
      this.cycles++;
      return true;
    }
    if (taken) {
      this.cycles++;
      if (backwards) this.btb = this.pc;
    }
    return taken;
  }
  setCSR(csr, value, raw_write) {
    value >>>= 0;
    raw_write >>>= 0;
    switch (csr) {
      case 768:
        value = (value >>> 12 & 1 ? value | 3 << 11 : value & ~(3 << 11)) >>> 0;
        if (value & ~this.csrs[csr] & 8) this.interruptsUpdated = true;
        this.csrs[csr] = value;
        return;
      case 773:
        this.csrs[csr] = (value & ~2) >>> 0;
        return;
      case 800:
        this.csrs[csr] = value & 5;
        return;
      case 2816:
        this.mcycle = int53Pack(value, int53High(this.mcycle));
        return;
      case 2944:
        this.mcycle = int53Pack(this.mcycle >>> 0, value);
        return;
      case 2818:
        this.minstret = int53Pack(value, int53High(this.minstret));
        return;
      case 2946:
        this.minstret = int53Pack(this.minstret >>> 0, value);
        return;
      case 772:
        value &= MIP_MEIP | MIP_MTIP | MIP_MSIP;
        if (value & ~this.csrs[csr]) this.interruptsUpdated = true;
        this.csrs[csr] = value;
        return;
      case 836:
      // MIP: MEIP/MTIP are driven by hardware
      case 769:
      case 778:
      case 784:
      case 794:
      case 803:
      case 804:
      case 805:
      case 806:
      case 807:
      case 808:
      case 809:
      case 810:
      case 811:
      case 812:
      case 813:
      case 814:
      case 815:
      case 816:
      case 817:
      case 818:
      case 819:
      case 820:
      case 821:
      case 822:
      case 823:
      case 824:
      case 825:
      case 826:
      case 827:
      case 828:
      case 829:
      case 830:
      case 831:
      case 835:
      case 952:
      case 953:
      case 954:
      case 955:
      case 956:
      case 957:
      case 958:
      case 959:
        return;
      case 832:
        this.csrs[csr] = value;
        return;
      case 833:
        this.csrs[csr] = (value & ~1) >>> 0;
        return;
      case 834:
        this.csrs[csr] = (value & 2147483663) >>> 0;
        return;
      //TODO
      case 3040: {
        let state = value >>> 16;
        for (let irq = (raw_write & 31) * 16; irq < (raw_write & 31) * 16 + 16; irq++) {
          if (irq <= LAST_IRQ) this.setInterruptEnabled(irq, !!(state & 1));
          state >>= 1;
        }
        return;
      }
      case 3041:
        return;
      // MEIPA
      case 3042: {
        let state = value >>> 16;
        for (let irq = (raw_write & 31) * 16; irq < (raw_write & 31) * 16 + 16; irq++) {
          if (irq <= LAST_IRQ) {
            this.meifa[irq] = state & 1;
            this.updatePending(irq);
          }
          state >>= 1;
        }
        return;
      }
      case 3043: {
        let state = value >>> 16;
        for (let irq = (raw_write & 31) * 4; irq < (raw_write & 31) * 4 + 4; irq++) {
          if (irq <= LAST_IRQ) this.meipra[irq] = state & 15;
          if (this.meipa[irq]) {
            this.removeCandidate(irq);
            if (this.meiea[irq]) this.insertCandidate(irq, this.meipra[irq]);
            this.updateMEINEXT();
            this.interruptsUpdated = true;
          }
          state >>= 4;
        }
        return;
      }
      case 3044: {
        if (value & 1) {
          this.updateMEICONTEXT_update();
          this.updateMEINEXT();
          this.interruptsUpdated = true;
        }
        return;
      }
      case 3045:
        this.csrs[csr] = (value & 4280262641) >>> 0;
        if (value & 2) {
          this.csrs[772] &= ~136;
        } else {
          if (value & 8) this.csrs[772] |= 1 << 7;
          if (value & 4) this.csrs[772] |= 1 << 3;
        }
        this.updateMEINEXT();
        this.interruptsUpdated = true;
        return;
      //TODO
      case 3072:
      case 3074:
      case 3200:
      case 3202:
      case 3857:
      case 3858:
      case 3859:
      case 3860:
        return;
    }
    this.logger.info(
      this.coreLabel,
      `Unknown CSR set: 0x${value.toString(16)} => 0x${csr.toString(16)}`
    );
    this.csrs[csr] = value;
  }
  // Packs `count` consecutive elements from `base` into one word, MSB-first from
  // the END — i.e. `arr.slice(base, base+count).reduceRight((a,v) => (a<<bits)|v, 0)`,
  // but without `.slice()`/`.reduceRight()` (unsupported by the C transpile).
  packReverse(arr, base, count, bits) {
    let acc = 0;
    for (let i = count - 1; i >= 0; i--) {
      acc = acc << bits | arr[base + i];
    }
    return acc;
  }
  getCSR(csr, raw_write) {
    raw_write >>>= 0;
    switch (csr) {
      case 3860:
        return this.mhartid;
      case 768:
      // MSTATUS
      case 769:
      case 770:
      case 771:
      case 772:
      // MIE
      case 773:
      // MTVEC
      case 800:
      // MCOUNTINHIBIT
      case 832:
      // MSCRATCH
      case 833:
      case 834:
      case 835:
      case 836:
      case 3056:
        return this.csrs[csr];
      case 2816:
        return this.mcycle >>> 0;
      case 2944:
        return int53High(this.mcycle);
      case 2818:
        return this.minstret >>> 0;
      case 2946:
        return int53High(this.minstret);
      case 3040:
        return this.packReverse(this.meiea, (raw_write & 31) * 16, 16, 1) << 16 >>> 0;
      case 3041:
        return this.packReverse(this.meipa, (raw_write & 31) * 16, 16, 1) << 16 >>> 0;
      case 3042:
        return this.packReverse(this.meifa, (raw_write & 31) * 16, 16, 1) << 16 >>> 0;
      case 3043:
        return this.packReverse(this.meipra, (raw_write & 31) * 4, 4, 4) << 16 >>> 0;
      case 3044: {
        this.applyForceClear();
        const meinext = this.csrs[csr] >>> 0;
        if (!(meinext >> 31)) {
          const irq = meinext >> 2 & 511;
          if (this.meifa[irq]) {
            this.meifa[irq] = 0;
            this.forceClearedIrq = irq;
            this.interruptsUpdated = true;
          }
        }
        return meinext;
      }
      case 3045: {
        let meicontext = this.csrs[3045];
        if (raw_write & 2) {
          meicontext &= ~14;
          meicontext |= (this.csrs[772] >>> 7 & 1) << 3;
          meicontext |= (this.csrs[772] >>> 3 & 1) << 2;
        }
        return meicontext;
      }
    }
    this.logger.info(this.coreLabel, `Unknown CSR get: 0x${csr.toString(16)}`);
    return this.csrs[csr];
  }
};
function umulh(a, b) {
  const aL = a & 65535, aH = a >>> 16, bL = b & 65535, bH = b >>> 16;
  const ll = aL * bL;
  const lh = aL * bH;
  const hl = aH * bL;
  const hh = aH * bH;
  const cross = (ll >>> 16) + (lh & 65535) + (hl & 65535);
  return hh + (lh >>> 16) + (hl >>> 16) + (cross >>> 16) >>> 0;
}
function signExtend8(value) {
  return value << 24 >> 24;
}
function signExtend16(value) {
  return value << 16 >> 16;
}
function checkTraceMagic(cpu, magicStart) {
  if (cpu.chip.readUint16(magicStart) === 43981 && cpu.chip.readUint16(magicStart + 2) === 65535) {
    let profTag = "";
    for (let i = magicStart + 4; ; i++) {
      const ch = cpu.chip.readUint8(i);
      if (ch === 0) break;
      profTag += String.fromCharCode(ch);
    }
    cpu.chip.onTrace(cpu.mhartid, cpu.pc, profTag);
  }
}

// src/peripherals/bootram.ts
var BOOTLOCK_ST = 2056;
var BOOTLOCK0 = 2060;
var BOOTLOCK7 = 2088;
var WRITE_ONCE0 = 2048;
var WRITE_ONCE1 = 2052;
var BOOTRAM_BYTES = 2048;
var BOOTRAM_WORDS = BOOTRAM_BYTES >>> 2;
var RPBootRAM = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.bootram = Array(BOOTRAM_WORDS).fill(0);
    this.write_once = [0, 0];
    this.spinLock = 0;
  }
  byteAddressable() {
    return true;
  }
  readUint32(offset) {
    if (offset >= BOOTLOCK0 && offset <= BOOTLOCK7) {
      const bitIndexMask = 1 << (offset - BOOTLOCK0) / 4;
      if (this.spinLock & bitIndexMask) {
        return 0;
      } else {
        this.spinLock |= bitIndexMask;
        return bitIndexMask;
      }
    }
    if (offset == BOOTLOCK_ST) return this.spinLock;
    if (offset >= WRITE_ONCE0 && offset <= WRITE_ONCE1) {
      return this.write_once[offset - WRITE_ONCE0 >>> 2];
    }
    const index = offset >>> 2;
    return index < BOOTRAM_WORDS ? this.bootram[index] : 0;
  }
  writeUint32(offset, value) {
    if (offset >= BOOTLOCK0 && offset <= BOOTLOCK7) {
      const bitIndexMask = ~(1 << (offset - BOOTLOCK0) / 4);
      this.spinLock &= bitIndexMask;
      return;
    }
    if (offset >= WRITE_ONCE0 && offset <= WRITE_ONCE1) {
      this.write_once[offset - WRITE_ONCE0 >>> 2] |= value;
      return;
    }
    if (offset < BOOTRAM_BYTES) {
      this.bootram[offset >>> 2] = value;
    }
  }
  transferState(s) {
    s.i32array(this.bootram, BOOTRAM_WORDS);
    s.i32array(this.write_once, 2);
    this.spinLock = s.i32(this.spinLock);
  }
};

// src/peripherals/powman_rp2350.ts
var BADPASSWD = 0;
var SET_TIME_63TO48 = 96;
var SET_TIME_47TO32 = 100;
var SET_TIME_31TO16 = 104;
var SET_TIME_15TO0 = 108;
var READ_TIME_UPPER = 112;
var READ_TIME_LOWER = 116;
var TIMER = 136;
var PASSWORD = 23294;
var TIMER_RUN = 1 << 1;
var TIMER_CLEAR = 1 << 2;
var TIMER_USING_LPOSC = 1 << 17;
var TWO32 = 4294967296;
var REG_WORDS = 256 >> 2;
var RP2350POWMAN = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    // Float64: baseMs carries fractional milliseconds (see nowMs()), which a plain
    // `number` would truncate to int32_t in C.
    this.baseMs = 0;
    this.runStartNanos = 0;
    this.running = false;
    this.badPasswd = false;
    this.setWords = new Uint16Array(4);
    this.regs = new Uint32Array(REG_WORDS);
  }
  nowMs() {
    if (!this.running) return this.baseMs;
    return this.baseMs + (this.rpchip.clock.getNanos() - this.runStartNanos) / 1e6;
  }
  readUint32(offset) {
    switch (offset) {
      case BADPASSWD:
        return this.badPasswd ? 1 : 0;
      case READ_TIME_LOWER:
        return Math.floor(this.nowMs()) % TWO32 >>> 0;
      case READ_TIME_UPPER:
        return Math.floor(Math.floor(this.nowMs()) / TWO32) >>> 0;
      case TIMER:
        return (this.regs[TIMER >> 2] | (this.running ? TIMER_RUN | TIMER_USING_LPOSC : 0)) >>> 0;
    }
    if (offset < 256) return this.regs[offset >> 2];
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if ((value >>> 16 & 65535) !== PASSWORD) {
      this.badPasswd = true;
      return;
    }
    const data = value & 65535;
    switch (offset) {
      case BADPASSWD:
        this.badPasswd = false;
        return;
      case SET_TIME_15TO0:
        this.applySet(0, data);
        return;
      case SET_TIME_31TO16:
        this.applySet(1, data);
        return;
      case SET_TIME_47TO32:
        this.applySet(2, data);
        return;
      case SET_TIME_63TO48:
        this.applySet(3, data);
        return;
      case TIMER:
        if (data & TIMER_CLEAR) {
          this.baseMs = 0;
          this.setWords.fill(0);
          this.runStartNanos = this.rpchip.clock.getNanos();
        }
        if (data & TIMER_RUN) {
          if (!this.running) {
            this.baseMs = this.nowMs();
            this.runStartNanos = this.rpchip.clock.getNanos();
            this.running = true;
          }
        } else if (this.running) {
          this.baseMs = this.nowMs();
          this.running = false;
        }
        this.regs[TIMER >> 2] = data & ~(TIMER_RUN | TIMER_CLEAR);
        return;
    }
    if (offset < 256) this.regs[offset >> 2] = data;
  }
  transferState(s) {
    this.baseMs = s.f64(this.baseMs);
    this.runStartNanos = s.f64(this.runStartNanos);
    this.running = s.bool(this.running);
    this.badPasswd = s.bool(this.badPasswd);
    s.u16array(this.setWords, 4);
    s.u32array(this.regs, REG_WORDS);
  }
  applySet(index, data) {
    this.setWords[index] = data & 65535;
    const lo = (this.setWords[0] | this.setWords[1] << 16) >>> 0;
    const hi = (this.setWords[2] | this.setWords[3] << 16) >>> 0;
    this.baseMs = hi * TWO32 + lo;
    if (this.running) this.runStartNanos = this.rpchip.clock.getNanos();
  }
};

// src/peripherals/psm_rp2350.ts
var FRCE_ON = 0;
var FRCE_OFF = 4;
var WDSEL = 8;
var DONE = 12;
var PSM_BITS_MASK = 131071;
var RP2350PSM = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.frceOn = 0;
    this.frceOff = 0;
    this.wdsel = 0;
  }
  readUint32(offset) {
    switch (offset) {
      case FRCE_ON:
        return this.frceOn;
      case FRCE_OFF:
        return this.frceOff;
      case WDSEL:
        return this.wdsel;
      case DONE:
        return PSM_BITS_MASK & ~this.frceOff | this.frceOn & this.frceOff;
    }
    return 0;
  }
  writeUint32(offset, value) {
    switch (offset) {
      case FRCE_ON:
        this.frceOn = value & PSM_BITS_MASK;
        break;
      case FRCE_OFF:
        this.frceOff = value & PSM_BITS_MASK;
        break;
      case WDSEL:
        this.wdsel = value & PSM_BITS_MASK;
        break;
    }
  }
  transferState(s) {
    this.frceOn = s.i32(this.frceOn);
    this.frceOff = s.i32(this.frceOff);
    this.wdsel = s.i32(this.wdsel);
  }
};

// src/peripherals/dma_rp2350.ts
var CHANNEL_COUNT = 16;
var REGISTERS_SIZE_PER_CHANNEL = 64;
var DEBUG_REGISTER_START = 2048;
var CHn_READ_ADDR2 = 0;
var CHn_WRITE_ADDR2 = 4;
var CHn_TRANS_COUNT2 = 8;
var CHn_CTRL_TRIG2 = 12;
var CHn_AL1_CTRL2 = 16;
var CHn_AL1_READ_ADDR2 = 20;
var CHn_AL1_WRITE_ADDR2 = 24;
var CHn_AL1_TRANS_COUNT_TRIG2 = 28;
var CHn_AL2_CTRL2 = 32;
var CHn_AL2_TRANS_COUNT2 = 36;
var CHn_AL2_READ_ADDR2 = 40;
var CHn_AL2_WRITE_ADDR_TRIG2 = 44;
var CHn_AL3_CTRL2 = 48;
var CHn_AL3_WRITE_ADDR2 = 52;
var CHn_AL3_TRANS_COUNT2 = 56;
var CHn_AL3_READ_ADDR_TRIG2 = 60;
var CHn_DBG_CTDREQ2 = 2048;
var CHn_DBG_TCR2 = 2052;
var INTR5 = 1024;
var INTE02 = 1028;
var INTF02 = 1032;
var INTS02 = 1036;
var INTE12 = 1044;
var INTF12 = 1048;
var INTS12 = 1052;
var INTE2 = 1060;
var INTF2 = 1064;
var INTS2 = 1068;
var INTE3 = 1076;
var INTF3 = 1080;
var INTS3 = 1084;
var TIMER02 = 1088;
var TIMER12 = 1092;
var TIMER22 = 1096;
var TIMER32 = 1100;
var MULTI_CHAN_TRIGGER2 = 1104;
var CHAN_ABORT2 = 1124;
var N_CHANNELS2 = 1128;
var AHB_ERROR2 = 1 << 31;
var READ_ERROR2 = 1 << 30;
var WRITE_ERROR2 = 1 << 29;
var BUSY2 = 1 << 26;
var SNIFF_EN2 = 1 << 25;
var BSWAP2 = 1 << 24;
var IRQ_QUIET2 = 1 << 23;
var TREQ_SEL_MASK2 = 63;
var TREQ_SEL_SHIFT2 = 17;
var CHAIN_TO_MASK2 = 15;
var CHAIN_TO_SHIFT2 = 13;
var RING_SEL2 = 1 << 12;
var RING_SIZE_MASK2 = 15;
var RING_SIZE_SHIFT2 = 8;
var INCR_WRITE_REV = 1 << 7;
var INCR_WRITE2 = 1 << 6;
var INCR_READ_REV = 1 << 5;
var INCR_READ2 = 1 << 4;
var DATA_SIZE_MASK2 = 3;
var DATA_SIZE_SHIFT2 = 2;
var HIGH_PRIORITY2 = 1 << 1;
var EN2 = 1 << 0;
var DMA_START_CYCLES = 4;
var DMA_EMPTY_CYCLES2 = 2;
var DMA_MAX_REQUESTS2 = 63;
var DMA_CHAIN_CYCLES = 4;
var DMA_SELF_TRIGGER_CYCLES = 5;
var DMA_ABORT_CYCLES = 2.5;
var DMA_ABORT_MOVING_CYCLES = 9.5;
var DMA_SWITCH_CYCLES = 0.4;
var DMA_SWITCH_RUN = 3;
var DMA_HIGH_PRIORITY_SHARE = 4;
var DMA_DEFER_NANOS = 1e-3;
var DMA_TIME_EPSILON = 1e-4;
var DMA_SAME_WORD_CYCLES = 0.65;
var CHn_CTRL_TRIG_WRITE_MASK2 = 67108863;
var CHn_CTRL_TRIG_WC_MASK2 = READ_ERROR2 | WRITE_ERROR2;
var DMA_HANDSHAKE_CYCLES2 = 2;
function countsRequests2350(treq) {
  return treq <= 27 /* DREQ_SPI1_RX */ || treq >= 32 /* DREQ_PWM_WRAP0 */ && treq <= 43 /* DREQ_PWM_WRAP11 */ || treq === 48 /* DREQ_ADC */ || treq === 49 /* DREQ_XIP_STREAM */ || treq === 50 /* DREQ_XIP_QMITX */ || treq === 51 /* DREQ_XIP_QMIRX */ || treq === 54 /* DREQ_SHA256 */ || treq >= TREQ_TIMER0 && treq < TREQ_PERMANENT;
}
function addressStep(incr, rev, dataSize) {
  if (incr) return rev ? -dataSize : dataSize;
  return rev ? dataSize * 2 : 0;
}
function nextAddress(addr, step, ringMask) {
  if (ringMask) {
    return (addr & ~ringMask | addr + step & ringMask) >>> 0;
  }
  return addr + step >>> 0;
}
var RP2350DMAChannel = class {
  constructor(dma, rpchip, index) {
    this.dma = dma;
    this.rpchip = rpchip;
    this.index = index;
    this.ctrl = 0;
    this.readAddr = 0;
    this.writeAddr = 0;
    this.transCount = 0;
    /** Requests not used by a transfer yet (DBG_CTDREQ), for sources that send them per event. */
    this.dreqCounter = 0;
    /** Ticks of the selected timer that dreqCounter includes. */
    this.ticksTaken = 0;
    this.transCountReload = 0;
    this.transMode = 0;
    this.treqValue = 0;
    this.dataSize = 1;
    this.transferKind = 0 /* Direct8 */;
    this.chainTo = 0;
    this.ringMask = 0;
    // Timing state, in nanoseconds of simulated time
    /** No transfer before this time (start-up latency). */
    this.earliest = 0;
    /** When the channel's next transfer is ready, before waiting for the engine. */
    this.readyAt = 0;
    this.lastReadWord = -1;
    this.lastWriteWord = -1;
    /** A transfer is scheduled (waiting for its time or for the engine). */
    this.pending = false;
    /** CHAN_ABORT was written and the sequence has not ended yet. */
    this.aborting = false;
    /** When it ends, in nanoseconds of simulated time. */
    this.abortEnd = 0;
    /** The channel was triggered in the last cycle of the abort. */
    this.abortTrigger = false;
    this.transferAlarm = rpchip.clock.createAlarm(this);
    this.reset();
  }
  start(latencyCycles = DMA_START_CYCLES) {
    if (!(this.ctrl & EN2)) return;
    if (this.ctrl & BUSY2) {
      const lastCycle = this.abortEnd - this.dma.cycleNanos() - DMA_TIME_EPSILON;
      if (this.aborting && this.rpchip.clock.getNanos() >= lastCycle) this.abortTrigger = true;
      return;
    }
    this.begin(latencyCycles);
  }
  begin(latencyCycles) {
    this.ctrl |= BUSY2;
    this.transCount = this.transCountReload;
    this.setRequests(this.dma.handshake(this));
    this.earliest = this.rpchip.clock.getNanos() + latencyCycles * this.dma.cycleNanos();
    this.lastReadWord = -1;
    this.lastWriteWord = -1;
    if (this.ctrl & EN2) this.scheduleTransfer();
  }
  /** Takes the ticks of the selected timer since the last look at it as requests. */
  countTicks() {
    const ticks = this.dma.timerTicks(this.treqValue);
    const count = this.dreqCounter + (ticks - this.ticksTaken);
    this.dreqCounter = Math.max(0, Math.min(count, DMA_MAX_REQUESTS2));
    this.ticksTaken = ticks;
  }
  /** Uses one request for a transfer; returns whether there is one. */
  takeRequest() {
    if (this.treqValue === TREQ_PERMANENT) {
      this.ticksTaken++;
      return true;
    }
    if (!countsRequests2350(this.treqValue)) return true;
    if (this.dreqCounter === 0 && this.treqValue >= TREQ_TIMER0) this.countTicks();
    if (this.dreqCounter === 0) return false;
    this.dreqCounter--;
    return true;
  }
  /** Starts to count requests again, with `count` of them. */
  setRequests(count) {
    if (this.treqValue >= TREQ_TIMER0) this.countTicks();
    this.dreqCounter = count;
  }
  /** The register of the timer this channel selects is written. */
  timerRestarted() {
    this.ticksTaken = 0;
    if (this.waiting) this.scheduleTransfer();
  }
  /** Selects the source of the requests; the channel keeps the ones it has. */
  selectRequests(treq) {
    if (treq === this.treqValue) return;
    if (this.treqValue >= TREQ_TIMER0) this.countTicks();
    this.treqValue = treq;
    if (treq >= TREQ_TIMER0) this.ticksTaken = this.dma.timerTicks(treq);
  }
  /** Takes requests from a source that sends them per event, whether or not the channel runs. */
  request(count) {
    if (this.dreqCounter >= DMA_MAX_REQUESTS2) return;
    const limit = this.active && this.dreqCounter === 0 ? DMA_MAX_REQUESTS2 + 1 : DMA_MAX_REQUESTS2;
    this.dreqCounter += count;
    if (this.dreqCounter > limit) this.dreqCounter = limit;
    if (this.waiting && !this.pending) {
      this.scheduleTransfer();
    }
  }
  get highPriority() {
    return (this.ctrl & HIGH_PRIORITY2) !== 0;
  }
  get pendingAt() {
    return this.readyAt;
  }
  get isPending() {
    return this.pending && this.active;
  }
  /** Running, with transfers left to make. */
  get waiting() {
    return (this.ctrl & EN2) !== 0 && (this.ctrl & BUSY2) !== 0 && this.transCount > 0;
  }
  get treq() {
    return this.treqValue;
  }
  get active() {
    return this.ctrl & EN2 && this.ctrl & BUSY2;
  }
  transfer8() {
    const { rpchip } = this;
    rpchip.writeUint8(this.writeAddr, rpchip.readUint8(this.readAddr));
  }
  transfer16() {
    const { rpchip } = this;
    rpchip.writeUint16(this.writeAddr, rpchip.readUint16(this.readAddr));
  }
  transferSwap16() {
    const { rpchip } = this;
    const input = rpchip.readUint16(this.readAddr);
    rpchip.writeUint16(this.writeAddr, (input & 255) << 8 | input >> 8);
  }
  transfer32() {
    const { rpchip } = this;
    rpchip.writeUint32(this.writeAddr, rpchip.readUint32(this.readAddr));
  }
  transferSwap32() {
    const { rpchip } = this;
    const input = rpchip.readUint32(this.readAddr);
    rpchip.writeUint32(
      this.writeAddr,
      (input & 255) << 24 | (input & 65280) << 8 | (input & 16711680) >> 8 | input >> 24 & 255
    );
  }
  fire() {
    const { ctrl, dataSize, ringMask, dma } = this;
    const now = this.rpchip.clock.getNanos();
    const cycleNanos = dma.cycleNanos();
    this.pending = false;
    if (this.aborting) {
      this.finishAbort();
      return;
    }
    if (this.transCount === 0) {
      this.finish();
      return;
    }
    if (dma.engineFree > now + DMA_TIME_EPSILON) {
      this.pending = true;
      this.transferAlarm.schedule(dma.engineFree - now);
      return;
    }
    const deferUntil = dma.deferralTime(this, now + cycleNanos);
    if (deferUntil >= 0) {
      this.pending = true;
      this.transferAlarm.schedule((deferUntil > now ? deferUntil - now : 0) + DMA_DEFER_NANOS);
      return;
    }
    if (!this.takeRequest()) {
      this.scheduleTransfer();
      return;
    }
    let cycles = dmaTransferCycles(this.readAddr, this.writeAddr);
    const withinSram = this.readAddr >>> 28 === 2 && this.writeAddr >>> 28 === 2;
    const readWord = this.readAddr >>> 2;
    const writeWord = this.writeAddr >>> 2;
    if (withinSram) {
      if (readWord === this.lastReadWord) cycles += DMA_SAME_WORD_CYCLES;
      if (writeWord === this.lastWriteWord) cycles += DMA_SAME_WORD_CYCLES;
    }
    this.lastReadWord = readWord;
    this.lastWriteWord = writeWord;
    if (dma.lastChannel >= 0 && now - dma.engineFree <= cycleNanos + DMA_TIME_EPSILON) {
      if (dma.lastChannel !== this.index) {
        dma.switchRun++;
        if (withinSram && dma.switchRun >= DMA_SWITCH_RUN) cycles += DMA_SWITCH_CYCLES;
      } else {
        dma.switchRun = 0;
      }
    } else {
      dma.switchRun = 0;
    }
    if (ctrl & HIGH_PRIORITY2) {
      dma.highPriorityStreak++;
    } else {
      dma.highPriorityStreak = 0;
    }
    if (this.transMode !== 15) this.transCount--;
    this.rpchip.takeXipStall();
    switch (this.transferKind) {
      case 1 /* Direct16 */:
        this.transfer16();
        break;
      case 2 /* Swap16 */:
        this.transferSwap16();
        break;
      case 3 /* Direct32 */:
        this.transfer32();
        break;
      case 4 /* Swap32 */:
        this.transferSwap32();
        break;
      default:
        this.transfer8();
    }
    const readStep = addressStep(ctrl & INCR_READ2, ctrl & INCR_READ_REV, dataSize);
    if (readStep !== 0) {
      this.readAddr = nextAddress(this.readAddr, readStep, ctrl & RING_SEL2 ? 0 : ringMask);
    }
    const writeStep = addressStep(ctrl & INCR_WRITE2, ctrl & INCR_WRITE_REV, dataSize);
    if (writeStep !== 0) {
      this.writeAddr = nextAddress(this.writeAddr, writeStep, ctrl & RING_SEL2 ? ringMask : 0);
    }
    cycles += this.rpchip.takeXipStall();
    dma.lastChannel = this.index;
    dma.engineFree = now + cycles * cycleNanos;
    if (this.aborting || !(this.ctrl & BUSY2)) return;
    if (this.transCount > 0) {
      if (this.waiting) this.scheduleTransfer();
    } else if (cycles > 1) {
      this.transferAlarm.schedule((cycles - 1) * cycleNanos);
    } else {
      this.finish();
    }
  }
  /** Ends a transfer sequence: interrupt, chained channel, and the next round in self-trigger mode. */
  finish() {
    if (!(this.ctrl & IRQ_QUIET2)) {
      this.dma.intRaw |= 1 << this.index;
      this.dma.checkInterrupts();
    }
    this.chain();
    if (this.transMode === 1) {
      this.begin(DMA_SELF_TRIGGER_CYCLES);
    } else {
      this.ctrl &= ~BUSY2;
    }
  }
  /** Triggers the chained channel, if there is one; returns whether it did. */
  chain() {
    if (this.chainTo === this.index || this.dma.lastWriter !== this.index) return false;
    this.dma.channels[this.chainTo].start(DMA_CHAIN_CYCLES);
    return true;
  }
  scheduleTransfer() {
    const now = this.rpchip.clock.getNanos();
    if (this.transCount === 0) {
      this.pending = false;
      this.transferAlarm.schedule(DMA_EMPTY_CYCLES2 * this.dma.cycleNanos());
      return;
    }
    let when = this.earliest > now ? this.earliest : now;
    if (countsRequests2350(this.treqValue)) {
      if (this.dreqCounter === 0) {
        this.pending = false;
        if (this.treqValue < TREQ_TIMER0) return;
        const timer = this.dma.timers[this.treqValue - TREQ_TIMER0];
        const tickAt = timer.timeOf(this.ticksTaken + 1, this.dma.cycleNanos());
        if (tickAt < 0) return;
        if (tickAt > when) when = tickAt;
      }
    } else if (
      // treqValue can also name the permanent request or nothing: no DREQ channel, and
      // past the end of dreq[] (a harmless undefined in JS, an overread in C).
      this.treqValue !== TREQ_PERMANENT && !(this.treqValue < 55 /* DREQ_MAX */ && this.dma.dreq[this.treqValue])
    ) {
      this.pending = false;
      return;
    }
    this.readyAt = when;
    if (this.dma.engineFree > when) when = this.dma.engineFree;
    this.pending = true;
    this.transferAlarm.schedule(when - now);
  }
  /** Starts to end the sequence early. An idle channel ignores it. */
  abort() {
    if (!(this.ctrl & BUSY2) || this.aborting) return;
    const cycleNanos = this.dma.cycleNanos();
    const now = this.rpchip.clock.getNanos();
    const moving = this.transCount === 0 || this.pending && this.readyAt <= now + cycleNanos;
    const nanos = (moving ? DMA_ABORT_MOVING_CYCLES : DMA_ABORT_CYCLES) * cycleNanos;
    this.pending = false;
    this.transCount = 0;
    this.aborting = true;
    this.abortTrigger = false;
    this.abortEnd = now + nanos;
    this.transferAlarm.schedule(nanos);
  }
  /** RP2350-E5: an abort can start the chained channel, whether or not this one is enabled. */
  finishAbort() {
    this.aborting = false;
    this.ctrl &= ~BUSY2;
    if (this.chain()) {
      this.dma.warn(
        `RP2350-E5: aborting DMA channel ${this.index} triggers channel ${this.chainTo} (CHAIN_TO)`
      );
    }
    if (this.abortTrigger) {
      this.abortTrigger = false;
      this.dma.warn(
        `RP2350-E5: DMA channel ${this.index} was triggered during its abort and completes at once`
      );
      this.ctrl |= BUSY2;
      this.transferAlarm.schedule(this.dma.cycleNanos());
    }
  }
  readUint32(offset) {
    switch (offset) {
      case CHn_READ_ADDR2:
      case CHn_AL1_READ_ADDR2:
      case CHn_AL2_READ_ADDR2:
      case CHn_AL3_READ_ADDR_TRIG2:
        return this.readAddr;
      case CHn_WRITE_ADDR2:
      case CHn_AL1_WRITE_ADDR2:
      case CHn_AL2_WRITE_ADDR_TRIG2:
      case CHn_AL3_WRITE_ADDR2:
        return this.writeAddr;
      case CHn_TRANS_COUNT2:
      case CHn_AL1_TRANS_COUNT_TRIG2:
      case CHn_AL2_TRANS_COUNT2:
      case CHn_AL3_TRANS_COUNT2:
        return (this.transMode << 28 | this.transCount) >>> 0;
      case CHn_CTRL_TRIG2:
      case CHn_AL1_CTRL2:
      case CHn_AL2_CTRL2:
      case CHn_AL3_CTRL2:
        return this.ctrl;
      case CHn_DBG_CTDREQ2:
        if (this.treqValue >= TREQ_TIMER0) this.countTicks();
        return this.dreqCounter > DMA_MAX_REQUESTS2 ? DMA_MAX_REQUESTS2 : this.dreqCounter;
      case CHn_DBG_TCR2:
        return this.transCountReload;
    }
    return 0;
  }
  writeUint32(offset, value) {
    switch (offset) {
      case CHn_READ_ADDR2:
      case CHn_AL1_READ_ADDR2:
      case CHn_AL2_READ_ADDR2:
      case CHn_AL3_READ_ADDR_TRIG2:
        this.readAddr = value;
        break;
      case CHn_WRITE_ADDR2:
      case CHn_AL1_WRITE_ADDR2:
      case CHn_AL2_WRITE_ADDR_TRIG2:
      case CHn_AL3_WRITE_ADDR2:
        this.writeAddr = value;
        break;
      case CHn_TRANS_COUNT2:
      case CHn_AL1_TRANS_COUNT_TRIG2:
      case CHn_AL2_TRANS_COUNT2:
      case CHn_AL3_TRANS_COUNT2:
        this.transCountReload = value & 268435455;
        this.transMode = value >>> 28;
        break;
      case CHn_CTRL_TRIG2:
      case CHn_AL1_CTRL2:
      case CHn_AL2_CTRL2:
      case CHn_AL3_CTRL2: {
        this.ctrl = this.ctrl & ~CHn_CTRL_TRIG_WRITE_MASK2 | value & CHn_CTRL_TRIG_WRITE_MASK2;
        this.ctrl &= ~(value & CHn_CTRL_TRIG_WC_MASK2);
        this.selectRequests(this.ctrl >> TREQ_SEL_SHIFT2 & TREQ_SEL_MASK2);
        this.chainTo = this.ctrl >> CHAIN_TO_SHIFT2 & CHAIN_TO_MASK2;
        const ringSize = this.ctrl >> RING_SIZE_SHIFT2 & RING_SIZE_MASK2;
        this.ringMask = ringSize ? (1 << ringSize) - 1 : 0;
        switch (this.ctrl >> DATA_SIZE_SHIFT2 & DATA_SIZE_MASK2) {
          case 1:
            this.dataSize = 2;
            this.transferKind = this.ctrl & BSWAP2 ? 2 /* Swap16 */ : 1 /* Direct16 */;
            break;
          case 2:
            this.dataSize = 4;
            this.transferKind = this.ctrl & BSWAP2 ? 4 /* Swap32 */ : 3 /* Direct32 */;
            break;
          case 0:
          default:
            this.dataSize = 1;
            this.transferKind = 0 /* Direct8 */;
        }
        if (this.waiting) {
          this.scheduleTransfer();
        } else if (this.transCount > 0) {
          this.pending = false;
          this.transferAlarm.cancel();
        }
        break;
      }
      case CHn_DBG_CTDREQ2:
        this.setRequests(0);
        break;
    }
    if (offset === CHn_AL3_READ_ADDR_TRIG2 || offset === CHn_AL2_WRITE_ADDR_TRIG2 || offset === CHn_AL1_TRANS_COUNT_TRIG2 || offset === CHn_CTRL_TRIG2) {
      if (value) {
        this.start();
      } else if (this.ctrl & IRQ_QUIET2) {
        this.dma.intRaw |= 1 << this.index;
        this.dma.checkInterrupts();
      }
    }
  }
  reset() {
    this.transferAlarm.cancel();
    this.pending = false;
    this.aborting = false;
    this.abortEnd = 0;
    this.abortTrigger = false;
    this.ctrl = 0;
    this.readAddr = 0;
    this.writeAddr = 0;
    this.transCount = 0;
    this.dreqCounter = 0;
    this.ticksTaken = 0;
    this.transCountReload = 0;
    this.transMode = 0;
    this.treqValue = 0;
    this.dataSize = 1;
    this.transferKind = 0 /* Direct8 */;
    this.chainTo = 0;
    this.ringMask = 0;
    this.earliest = 0;
    this.readyAt = 0;
    this.lastReadWord = -1;
    this.lastWriteWord = -1;
  }
  transferState(s) {
    this.ctrl = s.i32(this.ctrl);
    this.readAddr = s.i32(this.readAddr);
    this.writeAddr = s.i32(this.writeAddr);
    this.transCount = s.i32(this.transCount);
    this.dreqCounter = s.i32(this.dreqCounter);
    this.ticksTaken = s.f64(this.ticksTaken);
    this.transCountReload = s.i32(this.transCountReload);
    this.transMode = s.i32(this.transMode);
    this.treqValue = s.i32(this.treqValue);
    this.dataSize = s.i32(this.dataSize);
    this.transferKind = s.i32(this.transferKind);
    this.chainTo = s.i32(this.chainTo);
    this.ringMask = s.i32(this.ringMask);
    this.earliest = s.f64(this.earliest);
    this.readyAt = s.f64(this.readyAt);
    this.lastReadWord = s.i32(this.lastReadWord);
    this.lastWriteWord = s.i32(this.lastWriteWord);
    this.pending = s.bool(this.pending);
    this.aborting = s.bool(this.aborting);
    this.abortEnd = s.f64(this.abortEnd);
    this.abortTrigger = s.bool(this.abortTrigger);
  }
};
var RP2350DMA = class extends BasePeripheral {
  constructor(rpchip, name, dma_irq_base) {
    super(rpchip, name);
    this.rpchip = rpchip;
    this.dma_irq_base = dma_irq_base;
    this.channels = Array(CHANNEL_COUNT).fill(0).map((v, i) => new RP2350DMAChannel(this, this.rpchip, i));
    this.intRaw = 0;
    this.intEnable = [0, 0, 0, 0];
    this.intForce = [0, 0, 0, 0];
    /** The four pacing timers, and one for the permanent request. */
    this.timers = [
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(0),
      new DMATimer(DMA_TIMER_EVERY_CYCLE)
    ];
    this.dreq = Array(55 /* DREQ_MAX */);
    /** When the shared transfer engine is free again, in nanoseconds of simulated time. */
    this.engineFree = 0;
    /** The channel that made the last transfer, or -1. */
    this.lastChannel = -1;
    /** Consecutive transfers that were on a different channel than the one before. */
    this.switchRun = 0;
    /** High priority transfers since the last normal priority one. */
    this.highPriorityStreak = 0;
    /** The source that answered a trigger last, and when it has sent its requests. */
    this.handshakeTreq = -1;
    this.handshakeEnd = 0;
  }
  /**
   * Resets the block. The DREQ levels stay: they belong to the peripherals that drive them.
   */
  reset() {
    for (const channel of this.channels) {
      channel.reset();
    }
    this.intRaw = 0;
    for (let i = 0; i < 4; i++) {
      this.intEnable[i] = 0;
      this.intForce[i] = 0;
    }
    for (let i = 0; i < 4; i++) {
      this.timers[i].write(0, 0, 0);
    }
    this.handshakeTreq = -1;
    this.handshakeEnd = 0;
    this.engineFree = 0;
    this.lastChannel = -1;
    this.switchRun = 0;
    this.highPriorityStreak = 0;
    this.checkInterrupts();
  }
  /** The channel that counts as the last one to write; channel 0 after a reset. */
  get lastWriter() {
    return this.lastChannel < 0 ? 0 : this.lastChannel;
  }
  cycleNanos() {
    return 1e9 / this.rpchip.clkSys;
  }
  /**
   * When `channel` has to wait for another channel that is ready by `time`, the time that
   * channel is ready (the earliest one if there are several); otherwise -1. A channel gives
   * way to a high priority one (which leaves a normal channel one transfer in
   * DMA_HIGH_PRIORITY_SHARE + 1), or, among channels of one priority, to the next in
   * round-robin order after the one that transferred last.
   */
  deferralTime(channel, time) {
    const high = channel.highPriority;
    const myDistance = (channel.index - this.lastChannel - 1 + CHANNEL_COUNT) % CHANNEL_COUNT;
    let earliest = -1;
    for (const other of this.channels) {
      if (other.index === channel.index || !other.isPending || other.pendingAt > time + DMA_TIME_EPSILON) {
        continue;
      }
      let defer = false;
      if (other.highPriority !== high) {
        defer = !high && this.highPriorityStreak < DMA_HIGH_PRIORITY_SHARE;
      } else {
        const distance = (other.index - this.lastChannel - 1 + CHANNEL_COUNT) % CHANNEL_COUNT;
        defer = distance < myDistance;
      }
      if (defer && (earliest < 0 || other.pendingAt < earliest)) earliest = other.pendingAt;
    }
    return earliest;
  }
  intStatus(intNum) {
    return this.intRaw & this.intEnable[intNum] | this.intForce[intNum];
  }
  intNumFromOffset(offset) {
    return (offset - INTE02) / (INTE12 - INTE02) >>> 0;
  }
  readUint32(offset) {
    if (offset % DEBUG_REGISTER_START < CHANNEL_COUNT * REGISTERS_SIZE_PER_CHANNEL) {
      const channelIndex = offset % DEBUG_REGISTER_START / REGISTERS_SIZE_PER_CHANNEL >>> 0;
      return this.channels[channelIndex].readUint32(
        offset & (DEBUG_REGISTER_START | REGISTERS_SIZE_PER_CHANNEL - 1)
      );
    }
    switch (offset) {
      case TIMER02:
      case TIMER12:
      case TIMER22:
      case TIMER32:
        return this.timers[offset - TIMER02 >> 2].register;
      case INTR5:
        return this.intRaw;
      case INTE02:
      case INTE12:
      case INTE2:
      case INTE3:
        return this.intEnable[this.intNumFromOffset(offset)];
      case INTF02:
      case INTF12:
      case INTF2:
      case INTF3:
        return this.intForce[this.intNumFromOffset(offset)];
      case INTS02:
      case INTS12:
      case INTS2:
      case INTS3:
        return this.intStatus(this.intNumFromOffset(offset));
      case CHAN_ABORT2: {
        let aborting = 0;
        for (const chan of this.channels) {
          if (chan.aborting) aborting |= 1 << chan.index;
        }
        return aborting;
      }
      case N_CHANNELS2:
        return this.channels.length;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset % DEBUG_REGISTER_START < CHANNEL_COUNT * REGISTERS_SIZE_PER_CHANNEL) {
      const channelIndex = offset % DEBUG_REGISTER_START / REGISTERS_SIZE_PER_CHANNEL >>> 0;
      this.channels[channelIndex].writeUint32(
        offset & (DEBUG_REGISTER_START | REGISTERS_SIZE_PER_CHANNEL - 1),
        value
      );
      return;
    }
    switch (offset) {
      case TIMER02:
      case TIMER12:
      case TIMER22:
      case TIMER32:
        this.writeTimer(offset - TIMER02 >> 2, value);
        return;
      case INTR5:
      case INTS02:
      case INTS12:
      case INTS2:
      case INTS3:
        this.intRaw &= ~this.rawWriteValue;
        this.checkInterrupts();
        return;
      case INTE02:
      case INTE12:
      case INTE2:
      case INTE3:
        this.intEnable[this.intNumFromOffset(offset)] = value & 65535;
        this.checkInterrupts();
        return;
      case INTF02:
      case INTF12:
      case INTF2:
      case INTF3:
        this.intForce[this.intNumFromOffset(offset)] = value & 65535;
        this.checkInterrupts();
        return;
      case MULTI_CHAN_TRIGGER2:
        for (const chan of this.channels) {
          if (value & 1 << chan.index) {
            chan.start();
          }
        }
        return;
      case CHAN_ABORT2:
        for (const chan of this.channels) {
          if (value & 1 << chan.index) {
            chan.abort();
          }
        }
        return;
      default:
        super.writeUint32(offset, value);
    }
  }
  setDREQ(dreqChannel) {
    const { dreq } = this;
    if (!dreq[dreqChannel]) {
      dreq[dreqChannel] = true;
      for (const channel of this.channels) {
        if (channel.treq === dreqChannel && channel.waiting) {
          channel.scheduleTransfer();
        }
      }
    }
  }
  /**
   * On a trigger, the source of the channel sends what it asks for at present, which replaces
   * the requests the channel had. The other channels that select the source receive it as
   * well, unless this one interrupts the answer to an earlier trigger.
   */
  handshake(channel) {
    const { treq } = channel;
    const count = this.rpchip.dma_restartRequests(treq);
    if (count > 0) {
      const now = this.rpchip.clock.getNanos();
      if (treq !== this.handshakeTreq || now >= this.handshakeEnd) {
        for (const other of this.channels) {
          if (other.index !== channel.index && other.treq === treq) other.request(count);
        }
      }
      this.handshakeTreq = treq;
      this.handshakeEnd = now + (DMA_HANDSHAKE_CYCLES2 + count) * 1e9 / this.rpchip.clkSys;
    }
    return count;
  }
  /** Sends requests to every channel that selects this source (see countsRequests2350). */
  requestDREQ(dreqChannel, count) {
    for (const channel of this.channels) {
      if (channel.treq === dreqChannel) {
        channel.request(count);
      }
    }
  }
  clearDREQ(dreqChannel) {
    this.dreq[dreqChannel] = false;
  }
  /** Ticks so far of the timer (or permanent request) that a TREQ_SEL value names. */
  timerTicks(treq) {
    const now = this.rpchip.clock.getNanos();
    return this.timers[treq - TREQ_TIMER0].ticksAt(now, this.cycleNanos());
  }
  /** Writes the register of a timer, which starts it over. */
  writeTimer(index, value) {
    const treq = TREQ_TIMER0 + index;
    for (const channel of this.channels) {
      if (channel.treq === treq) channel.countTicks();
    }
    this.timers[index].write(value, this.rpchip.clock.getNanos(), this.cycleNanos());
    for (const channel of this.channels) {
      if (channel.treq === treq) channel.timerRestarted();
    }
  }
  clkSysChanged(oldClkSys) {
    for (const timer of this.timers) {
      timer.clkSysChanged(this.rpchip.clock.getNanos(), oldClkSys, this.rpchip.clkSys);
    }
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.dma_irq_base + 0, !!this.intStatus(0));
    this.rpchip.setInterrupt(this.dma_irq_base + 1, !!this.intStatus(1));
    this.rpchip.setInterrupt(this.dma_irq_base + 2, !!this.intStatus(2));
    this.rpchip.setInterrupt(this.dma_irq_base + 3, !!this.intStatus(3));
  }
  transferState(s) {
    this.intRaw = s.i32(this.intRaw);
    for (let i = 0; i < 4; i++) {
      this.intEnable[i] = s.i32(this.intEnable[i]);
      this.intForce[i] = s.i32(this.intForce[i]);
    }
    for (const timer of this.timers) {
      timer.transferState(s);
    }
    this.handshakeTreq = s.i32(this.handshakeTreq);
    this.handshakeEnd = s.f64(this.handshakeEnd);
    this.engineFree = s.f64(this.engineFree);
    this.lastChannel = s.i32(this.lastChannel);
    this.switchRun = s.i32(this.switchRun);
    this.highPriorityStreak = s.i32(this.highPriorityStreak);
    for (let i = 0; i < 55 /* DREQ_MAX */; i++) {
      this.dreq[i] = s.bool(this.dreq[i]);
    }
    for (const channel of this.channels) {
      channel.transferState(s);
    }
  }
};

// src/peripherals/sha256_rp2350.ts
var CSR_OFFSET = 0;
var WDATA_OFFSET = 4;
var SUM0_OFFSET = 8;
var SUM7_OFFSET = 36;
var CSR_START_BIT = 1 << 0;
var CSR_WDATA_READY_BIT = 1 << 1;
var CSR_SUM_VALID_BIT = 1 << 2;
var CSR_ERR_WDATA_NOT_READY_BIT = 1 << 4;
var CSR_DMA_SIZE_SHIFT = 8;
var CSR_DMA_SIZE_MASK = 3;
var CSR_BSWAP_BIT = 1 << 12;
var DMA_SIZE_32BIT = 2;
var BLOCK_BYTES = 64;
var DIGEST_CYCLES = 57;
var SHA256_IV = [
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
];
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
function rotr(x, n) {
  return (x >>> n | x << 32 - n) >>> 0;
}
function byteswap(w) {
  return (w >>> 24 & 255 | w >>> 8 & 65280 | w << 8 & 16711680 | w << 24 & 4278190080) >>> 0;
}
function sha256Compress(state, block) {
  const w = new Uint32Array(64);
  for (let i = 0; i < 16; i++) w[i] = block[i];
  for (let i = 16; i < 64; i++) {
    const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3) >>> 0;
    const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10) >>> 0;
    w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i++) {
    const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
    const ch = (e & f ^ ~e & g) >>> 0;
    const temp1 = h + S1 + ch + K[i] + w[i] >>> 0;
    const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
    const maj = (a & b ^ a & c ^ b & c) >>> 0;
    const temp2 = S0 + maj >>> 0;
    h = g;
    g = f;
    f = e;
    e = d + temp1 >>> 0;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2 >>> 0;
  }
  state[0] = state[0] + a >>> 0;
  state[1] = state[1] + b >>> 0;
  state[2] = state[2] + c >>> 0;
  state[3] = state[3] + d >>> 0;
  state[4] = state[4] + e >>> 0;
  state[5] = state[5] + f >>> 0;
  state[6] = state[6] + g >>> 0;
  state[7] = state[7] + h >>> 0;
}
var RP2350SHA256 = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.state = new Uint32Array(SHA256_IV);
    this.wordCount = 0;
    this.block = new Uint32Array(16);
    this.sumValid = true;
    // CSR reset has SUM_VLD=1
    this.bswap = true;
    // CSR reset has BSWAP=1
    this.ready = true;
    this.notReadyError = false;
    this.dmaSize = DMA_SIZE_32BIT;
    /** Bytes of narrow writes that do not make up a word yet. */
    this.partialWord = 0;
    this.partialBytes = 0;
    this.digestAlarm = rpchip.clock.createAlarm(this);
  }
  reset() {
    this.start();
    this.bswap = true;
    this.notReadyError = false;
    this.dmaSize = DMA_SIZE_32BIT;
  }
  /** The DMA transfers that the core asks for in its present state. */
  get requests() {
    return this.ready ? BLOCK_BYTES >>> this.dmaSize : 0;
  }
  start() {
    for (let i = 0; i < 8; i++) this.state[i] = SHA256_IV[i];
    for (let i = 0; i < 16; i++) this.block[i] = 0;
    this.wordCount = 0;
    this.partialWord = 0;
    this.partialBytes = 0;
    this.sumValid = true;
    this.digestAlarm.cancel();
    this.becomeReady();
  }
  becomeReady() {
    if (this.ready) return;
    this.ready = true;
    this.rpchip.dma_requestDREQ(54 /* DREQ_SHA256 */, this.requests);
  }
  /** The digest of a block is complete. */
  fire() {
    this.sumValid = true;
    this.becomeReady();
  }
  pushData(value, bytes) {
    if (!this.ready) {
      this.notReadyError = true;
      return;
    }
    this.sumValid = false;
    this.partialWord |= value << this.partialBytes * 8;
    this.partialBytes += bytes;
    if (this.partialBytes < 4) return;
    const word = this.partialWord >>> 0;
    this.partialWord = 0;
    this.partialBytes = 0;
    this.block[this.wordCount] = this.bswap ? byteswap(word) : word;
    this.wordCount++;
    if (this.wordCount === 16) {
      sha256Compress(this.state, this.block);
      this.wordCount = 0;
      this.ready = false;
      this.digestAlarm.schedule(DIGEST_CYCLES * 1e9 / this.rpchip.clkSys);
    }
  }
  writeNarrow(offset, value, size, atomicType) {
    if (offset === WDATA_OFFSET) {
      this.pushData(value, size);
    } else {
      super.writeNarrow(offset, value, size, atomicType);
    }
  }
  readUint32(offset) {
    if (offset === CSR_OFFSET) {
      let csr = this.dmaSize << CSR_DMA_SIZE_SHIFT;
      if (this.ready) csr |= CSR_WDATA_READY_BIT;
      if (this.notReadyError) csr |= CSR_ERR_WDATA_NOT_READY_BIT;
      if (this.sumValid) csr |= CSR_SUM_VALID_BIT;
      if (this.bswap) csr |= CSR_BSWAP_BIT;
      return csr;
    }
    if (offset >= SUM0_OFFSET && offset <= SUM7_OFFSET && (offset & 3) === 0) {
      return this.state[offset - SUM0_OFFSET >>> 2];
    }
    return 0;
  }
  writeUint32(offset, value) {
    const v = value >>> 0;
    if (offset === CSR_OFFSET) {
      this.bswap = !!(v & CSR_BSWAP_BIT);
      this.dmaSize = v >>> CSR_DMA_SIZE_SHIFT & CSR_DMA_SIZE_MASK;
      if (this.rawWriteValue & CSR_ERR_WDATA_NOT_READY_BIT) this.notReadyError = false;
      if (v & CSR_START_BIT) {
        this.start();
      }
    } else if (offset === WDATA_OFFSET) {
      this.pushData(v, 4);
    }
  }
  transferState(s) {
    s.u32array(this.state, 8);
    this.wordCount = s.i32(this.wordCount);
    s.u32array(this.block, 16);
    this.sumValid = s.bool(this.sumValid);
    this.bswap = s.bool(this.bswap);
    this.ready = s.bool(this.ready);
    this.notReadyError = s.bool(this.notReadyError);
    this.dmaSize = s.i32(this.dmaSize);
    this.partialWord = s.i32(this.partialWord);
    this.partialBytes = s.i32(this.partialBytes);
  }
};

// src/peripherals/trng_rp2350.ts
var RNG_ISR_OFFSET = 260;
var RNG_ICR_OFFSET = 264;
var TRNG_VALID_OFFSET = 272;
var EHR_DATA0_OFFSET = 276;
var EHR_DATA5_OFFSET = 296;
var RND_SOURCE_ENABLE_OFFSET = 300;
var TRNG_SW_RESET_OFFSET = 320;
var SEED = 592494814;
var REG_BYTES = 512;
var RP2350TRNG = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.state = SEED >>> 0;
    this.ehr = new Uint32Array(6);
    this.valid = false;
    this.enabled = false;
    this.regs = new Uint32Array(REG_BYTES >> 2);
  }
  nextWord() {
    let x = this.state;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state;
  }
  collect() {
    for (let i = 0; i < 6; i++) this.ehr[i] = this.nextWord();
    this.valid = true;
  }
  readUint32(offset) {
    switch (offset) {
      case RNG_ISR_OFFSET:
      case TRNG_VALID_OFFSET:
        return this.valid ? 1 : 0;
      case RND_SOURCE_ENABLE_OFFSET:
        return this.enabled ? 1 : 0;
      default:
        break;
    }
    if (offset >= EHR_DATA0_OFFSET && offset <= EHR_DATA5_OFFSET) {
      const value = this.ehr[offset - EHR_DATA0_OFFSET >>> 2];
      if (offset === EHR_DATA5_OFFSET) {
        this.valid = false;
        if (this.enabled) this.collect();
      }
      return value;
    }
    if (offset === TRNG_SW_RESET_OFFSET) {
      return 0;
    }
    if (offset < REG_BYTES) return this.regs[offset >> 2];
    return 0;
  }
  writeUint32(offset, value) {
    switch (offset) {
      case RND_SOURCE_ENABLE_OFFSET:
        this.enabled = !!(value & 1);
        if (this.enabled && !this.valid) this.collect();
        return;
      case TRNG_SW_RESET_OFFSET:
        if (value & 1) {
          this.state = SEED >>> 0;
          this.ehr.fill(0);
          this.valid = false;
          this.enabled = false;
        }
        return;
      case RNG_ICR_OFFSET:
        return;
      // interrupt clear — no-op
      default:
        break;
    }
    if (offset < REG_BYTES) this.regs[offset >> 2] = value >>> 0;
  }
  transferState(s) {
    this.state = s.u32(this.state);
    s.u32array(this.ehr, 6);
    this.valid = s.bool(this.valid);
    this.enabled = s.bool(this.enabled);
    s.u32array(this.regs, REG_BYTES >> 2);
  }
};

// src/peripherals/otp_data_rp2350.ts
var OTP_ROWS = 4096;
var RP2350OTP = class extends BasePeripheral {
  // Explicit pass-through constructor: cts2c only synthesizes a `_new()` for a class
  // with its own declared constructor — a subclass relying on the parent's implicit
  // constructor would get no allocator at all.
  constructor(rpchip, name) {
    super(rpchip, name);
    this.fuse = new Uint16Array(OTP_ROWS);
    this.regs = new Uint32Array(512 >> 2);
  }
  readUint32(offset) {
    if (offset < this.regs.length * 4) return this.regs[offset >> 2];
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset < this.regs.length * 4) {
      this.regs[offset >> 2] = value >>> 0;
      return;
    }
    super.writeUint32(offset, value);
  }
  transferState(s) {
    s.u16array(this.fuse, OTP_ROWS);
    s.u32array(this.regs, 512 >> 2);
  }
};
var RP2350OTPData = class extends BasePeripheral {
  constructor(rpchip, name, otp) {
    super(rpchip, name);
    this.otp = otp;
  }
  readUint32(offset) {
    const row = offset >> 2;
    if (row < this.otp.fuse.length) return this.otp.fuse[row];
    return super.readUint32(offset);
  }
  writeUint32() {
  }
};

// src/peripherals/io_rp2350.ts
var GPIO_CTRL_LAST2 = 380;
var GPIO_CTRL_MASK = 805564447;
var GPIO_CTRL_IRQOVER = 805306368;
var IRQSUMMARY_PROC0_SECURE0 = 512;
var IRQSUMMARY_PROC1_SECURE0 = 528;
var IRQSUMMARY_DORMANT_WAKE_SECURE0 = 544;
var IRQSUMMARY_LAST = 556;
var INTR02 = 560;
var PROC0_INTE02 = 584;
var PROC0_INTF02 = 608;
var PROC0_INTS02 = 632;
var PROC1_INTE0 = 656;
var PROC1_INTF0 = 680;
var PROC1_INTS0 = 704;
var DORMANT_WAKE_INTE0 = 728;
var DORMANT_WAKE_INTF0 = 752;
var DORMANT_WAKE_INTS0 = 776;
var DORMANT_WAKE_INTS5 = 796;
var STATUS_IRQTOPROC = 1 << 26;
var STATUS_INFROMPAD = 1 << 17;
var STATUS_OETOPAD = 1 << 13;
var STATUS_OUTTOPAD = 1 << 9;
var RP2350IO = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
  }
  readUint32(offset) {
    if (offset <= GPIO_CTRL_LAST2) {
      const gpio = this.rpchip.gpio[offset >>> 3];
      const isCtrl = !!(offset & 4);
      if (isCtrl) {
        return gpio.ctrl;
      }
      return (gpio.irqSignal ? STATUS_IRQTOPROC : 0) | (gpio.padInput ? STATUS_INFROMPAD : 0) | (gpio.outputEnable ? STATUS_OETOPAD : 0) | (gpio.outputValue ? STATUS_OUTTOPAD : 0);
    }
    if (offset >= IRQSUMMARY_PROC0_SECURE0 && offset <= IRQSUMMARY_LAST) {
      const { gpio } = this.rpchip;
      const firstPin = offset & 4 ? 32 : 0;
      const lastPin = Math.min(firstPin + 32, gpio.length);
      const summary = offset & ~4;
      let result = 0;
      for (let pin = firstPin; pin < lastPin; pin++) {
        let pending = false;
        switch (summary) {
          case IRQSUMMARY_PROC0_SECURE0:
            pending = gpio[pin].rawInterrupt;
            break;
          case IRQSUMMARY_PROC1_SECURE0:
            pending = gpio[pin].proc1Interrupt;
            break;
          case IRQSUMMARY_DORMANT_WAKE_SECURE0:
            pending = gpio[pin].dormantInterrupt;
            break;
        }
        if (pending) {
          result |= 1 << pin - firstPin;
        }
      }
      return result >>> 0;
    }
    if (offset >= INTR02 && offset <= DORMANT_WAKE_INTS5) {
      const groupOffset = (offset - INTR02) % 24;
      const startIndex = groupOffset * 2;
      const register = offset - groupOffset;
      const { gpio } = this.rpchip;
      let result = 0;
      for (let index = 7; index >= 0; index--) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        result <<= 4;
        switch (register) {
          case INTR02:
            result |= pin.irqStatus;
            break;
          case PROC0_INTE02:
            result |= pin.irqEnableMask;
            break;
          case PROC0_INTF02:
            result |= pin.irqForceMask;
            break;
          case PROC0_INTS02:
            result |= pin.irqStatus & pin.irqEnableMask | pin.irqForceMask;
            break;
          case PROC1_INTE0:
            result |= pin.irqEnableMask1;
            break;
          case PROC1_INTF0:
            result |= pin.irqForceMask1;
            break;
          case PROC1_INTS0:
            result |= pin.irqStatus & pin.irqEnableMask1 | pin.irqForceMask1;
            break;
          case DORMANT_WAKE_INTE0:
            result |= pin.dormantEnableMask;
            break;
          case DORMANT_WAKE_INTF0:
            result |= pin.dormantForceMask;
            break;
          case DORMANT_WAKE_INTS0:
            result |= pin.irqStatus & pin.dormantEnableMask | pin.dormantForceMask;
            break;
        }
      }
      return result >>> 0;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset >= IRQSUMMARY_PROC0_SECURE0 && offset <= IRQSUMMARY_LAST) {
      return;
    }
    if (offset <= GPIO_CTRL_LAST2) {
      const gpio = this.rpchip.gpio[offset >>> 3];
      const isCtrl = !!(offset & 4);
      if (isCtrl) {
        const oldCtrl = gpio.ctrl;
        gpio.ctrl = value & GPIO_CTRL_MASK;
        gpio.checkForUpdates();
        if ((oldCtrl ^ gpio.ctrl) & GPIO_CTRL_IRQOVER) {
          gpio.updateIrqSignal();
        }
      }
      return;
    }
    if (offset >= INTR02 && offset <= DORMANT_WAKE_INTS5) {
      const groupOffset = (offset - INTR02) % 24;
      const startIndex = groupOffset * 2;
      const register = offset - groupOffset;
      const { gpio } = this.rpchip;
      for (let index = 0; index < 8; index++) {
        const pin = gpio[index + startIndex];
        if (!pin) {
          continue;
        }
        const pinValue = value >> index * 4 & 15;
        const pinRawWriteValue = this.rawWriteValue >> index * 4 & 15;
        switch (register) {
          case INTR02:
            pin.updateIRQValue(pinRawWriteValue);
            break;
          case PROC0_INTE02:
            if (pin.irqEnableMask !== pinValue) {
              pin.irqEnableMask = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
          case PROC0_INTF02:
            if (pin.irqForceMask !== pinValue) {
              pin.irqForceMask = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
          case PROC1_INTE0:
            if (pin.irqEnableMask1 !== pinValue) {
              pin.irqEnableMask1 = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
          case PROC1_INTF0:
            if (pin.irqForceMask1 !== pinValue) {
              pin.irqForceMask1 = pinValue;
              this.rpchip.updateIOInterrupt();
            }
            break;
          case DORMANT_WAKE_INTE0:
            pin.dormantEnableMask = pinValue;
            break;
          case DORMANT_WAKE_INTF0:
            pin.dormantForceMask = pinValue;
            break;
        }
      }
      return;
    }
    super.writeUint32(offset, value);
  }
};

// src/peripherals/pads_rp2350.ts
var VOLTAGE_SELECT2 = 0;
var BANK0_FIRST = 4;
var BANK0_LAST = 192;
var QSPI_FIRST2 = 4;
var QSPI_LAST2 = 24;
var RP2350PADS = class extends BasePeripheral {
  constructor(rpchip, name, bank) {
    super(rpchip, name);
    this.bank = bank;
    this.voltageSelect = 0;
    this.firstPadRegister = this.bank === "qspi" ? QSPI_FIRST2 : BANK0_FIRST;
    this.lastPadRegister = this.bank === "qspi" ? QSPI_LAST2 : BANK0_LAST;
  }
  getPinFromOffset(offset) {
    const gpioIndex = offset - this.firstPadRegister >>> 2;
    if (this.bank === "qspi") {
      const qspiIndex = gpioIndex === 0 ? 0 : gpioIndex === 5 ? 1 : gpioIndex + 1;
      return this.rpchip.qspi[qspiIndex];
    } else {
      return this.rpchip.gpio[gpioIndex];
    }
  }
  readUint32(offset) {
    if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
      const gpio = this.getPinFromOffset(offset);
      return gpio.padValue;
    }
    switch (offset) {
      case VOLTAGE_SELECT2:
        return this.voltageSelect;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset >= this.firstPadRegister && offset <= this.lastPadRegister) {
      const gpio = this.getPinFromOffset(offset);
      const oldInputEnable = gpio.inputEnable;
      gpio.padValue = value;
      gpio.checkForUpdates();
      if (oldInputEnable !== gpio.inputEnable) {
        gpio.refreshInput();
      }
      return;
    }
    switch (offset) {
      case VOLTAGE_SELECT2:
        this.voltageSelect = value & 1;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.voltageSelect = s.i32(this.voltageSelect);
  }
};

// src/peripherals/pll_rp2350.ts
var PLL_CS_BYPASS2 = 1 << 8;
var PLL_CS_REFDIV_MASK2 = 31;
var RP2350PLL = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.reg = [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, (1 << 12) + (1 << 16), 0];
    // Recomputed from reg[] by every write below: derived, so not saved.
    this.foutpostdiv = 1;
  }
  get fbdiv() {
    return this.reg[8];
  }
  get postdiv1() {
    return this.reg[12] >> 16 & 7;
  }
  get postdiv2() {
    return this.reg[12] >> 12 & 7;
  }
  /**
   * PLL output frequency, in Hz, derived from the current register values:
   * f_out = (f_ref / REFDIV * FBDIV) / (POSTDIV1 * POSTDIV2), bypassed to the raw
   * reference frequency while PLL_CS.BYPASS is set. This is what makes `RP2350.clkSys`
   * follow `set_sys_clock_khz()` and friends.
   */
  get frequency() {
    const refFreq = this.rpchip.xoscFreq / (this.reg[0] & PLL_CS_REFDIV_MASK2 || 1);
    if (this.reg[0] & PLL_CS_BYPASS2) {
      return refFreq;
    }
    return Math.min(refFreq * (this.fbdiv & 4095) / ((this.postdiv1 || 1) * (this.postdiv2 || 1)), 16e8);
  }
  readUint32(offset) {
    if (offset === 0) return this.reg[0] | 1 << 31;
    if (offset <= 12) return this.reg[offset];
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    let handled = false;
    switch (offset) {
      case 0:
      case 8:
      case 12:
        this.reg[offset] = value;
        handled = true;
        break;
    }
    this.foutpostdiv = this.frequency;
    if (handled) {
      this.rpchip.updateClocks();
      this.rpchip.logger.info(
        this.name,
        `PLL write ${value} to 0x${offset.toString(16)}, foutpostdiv = ${this.foutpostdiv}`
      );
      return;
    }
    return super.writeUint32(offset, value);
  }
  transferState(s) {
    s.i32array(this.reg, 14);
  }
};

// src/peripherals/spi.ts
var SSPCR0 = 0;
var SSPCR1 = 4;
var SSPDR = 8;
var SSPSR = 12;
var SSPCPSR = 16;
var SSPIMSC = 20;
var SSPRIS = 24;
var SSPMIS = 28;
var SSPICR = 32;
var SSPDMACR = 36;
var SSPPERIPHID0 = 4064;
var SSPPERIPHID1 = 4068;
var SSPPERIPHID2 = 4072;
var SSPPERIPHID3 = 4076;
var SSPPCELLID0 = 4080;
var SSPPCELLID1 = 4084;
var SSPPCELLID2 = 4088;
var SSPPCELLID3 = 4092;
var SCR_MASK = 255;
var SCR_SHIFT = 8;
var SPH = 1 << 7;
var SPO = 1 << 6;
var DSS_MASK = 15;
var DSS_SHIFT = 0;
var SOD = 1 << 3;
var MS = 1 << 2;
var SSE = 1 << 1;
var LBM = 1 << 0;
var BSY = 1 << 4;
var RFF2 = 1 << 3;
var RNE = 1 << 2;
var TNF = 1 << 1;
var TFE2 = 1 << 0;
var CPSDVSR_MASK = 254;
var TXDMAE = 1 << 1;
var RXDMAE = 1 << 0;
var SSPTXINTR = 1 << 3;
var SSPRXINTR = 1 << 2;
var SSPRTINTR = 1 << 1;
var SSPRORINTR = 1 << 0;
var DMA_BURST = 4;
function dmaRequestSize(available) {
  if (available >= DMA_BURST) return DMA_BURST;
  return available > 0 ? 1 : 0;
}
var RPSPI = class extends BasePeripheral {
  constructor(rpchip, name, irq, dreq) {
    super(rpchip, name);
    this.irq = irq;
    this.dreq = dreq;
    this.rxFIFO = new FIFO(8);
    this.txFIFO = new FIFO(8);
    // User provided callbacks
    this.onTransmit = () => this.completeTransmit(0);
    this.busy = false;
    this.control0 = 0;
    this.control1 = 0;
    this.dmaControl = 0;
    this.clockDivisor = 0;
    this.intRaw = 0;
    this.intEnable = 0;
    this.txDMA = new DMAHandshake(rpchip, dreq.tx);
    this.rxDMA = new DMAHandshake(rpchip, dreq.rx);
  }
  get intStatus() {
    return this.intRaw & this.intEnable;
  }
  get enabled() {
    return !!(this.control1 & SSE);
  }
  /** Data size in bits: 4 to 16 bits */
  get dataBits() {
    return (this.control0 >> DSS_SHIFT & DSS_MASK) + 1;
  }
  get masterMode() {
    return !(this.control1 & MS);
  }
  get spiMode() {
    const cpol = this.control0 & SPO;
    const cpha = this.control0 & SPH;
    return cpol ? cpha ? 3 : 2 : cpha ? 1 : 0;
  }
  get clockFrequency() {
    if (!this.clockDivisor) {
      return 0;
    }
    const scr = this.control0 >> SCR_SHIFT & SCR_MASK;
    return this.rpchip.clkPeri / (this.clockDivisor * (1 + scr));
  }
  get txRequest() {
    if (!this.enabled || !(this.dmaControl & TXDMAE)) return 0;
    return dmaRequestSize(this.txFIFO.capacity - this.txFIFO.itemCount);
  }
  get rxRequest() {
    if (!this.enabled || !(this.dmaControl & RXDMAE)) return 0;
    return dmaRequestSize(this.rxFIFO.itemCount);
  }
  updateDMA() {
    this.txDMA.offer(this.txRequest);
    this.rxDMA.offer(this.rxRequest);
  }
  /** A DMA channel that uses the given DREQ was triggered; returns the words to transfer. */
  restartRequests(dreq) {
    if (dreq === this.dreq.tx) return this.txDMA.restart(this.txRequest);
    return this.rxDMA.restart(this.rxRequest);
  }
  reset() {
    this.txFIFO.reset();
    this.rxFIFO.reset();
    this.busy = false;
    this.control0 = 0;
    this.control1 = 0;
    this.dmaControl = 0;
    this.clockDivisor = 0;
    this.intRaw = 0;
    this.intEnable = 0;
    this.txDMA.reset();
    this.rxDMA.reset();
    this.fifosUpdated();
    this.checkInterrupts();
  }
  doTX() {
    if (this.enabled && !this.busy && !this.txFIFO.empty) {
      const value = this.txFIFO.pull();
      this.busy = true;
      this.onTransmit(value);
      this.fifosUpdated();
    }
  }
  completeTransmit(rxValue) {
    if (!this.busy) return;
    this.busy = false;
    if (!this.rxFIFO.full) {
      this.rxFIFO.push(rxValue);
    } else {
      this.intRaw |= SSPRORINTR;
    }
    this.fifosUpdated();
    this.doTX();
  }
  checkInterrupts() {
    this.rpchip.setInterrupt(this.irq, !!this.intStatus);
  }
  fifosUpdated() {
    const prevStatus = this.intStatus;
    if (this.txFIFO.itemCount <= this.txFIFO.size / 2) {
      this.intRaw |= SSPTXINTR;
    } else {
      this.intRaw &= ~SSPTXINTR;
    }
    if (this.rxFIFO.itemCount >= this.rxFIFO.size / 2) {
      this.intRaw |= SSPRXINTR;
    } else {
      this.intRaw &= ~SSPRXINTR;
    }
    if (this.intStatus !== prevStatus) {
      this.checkInterrupts();
    }
    this.updateDMA();
  }
  readUint32(offset) {
    switch (offset) {
      case SSPCR0:
        return this.control0;
      case SSPCR1:
        return this.control1;
      case SSPDR:
        this.rxDMA.access();
        if (!this.rxFIFO.empty) {
          const value = this.rxFIFO.pull();
          this.fifosUpdated();
          return value;
        }
        return 0;
      case SSPSR:
        return (this.busy || !this.txFIFO.empty ? BSY : 0) | (this.rxFIFO.full ? RFF2 : 0) | (!this.rxFIFO.empty ? RNE : 0) | (!this.txFIFO.full ? TNF : 0) | (this.txFIFO.empty ? TFE2 : 0);
      case SSPCPSR:
        return this.clockDivisor;
      case SSPIMSC:
        return this.intEnable;
      case SSPRIS:
        return this.intRaw;
      case SSPMIS:
        return this.intStatus;
      case SSPDMACR:
        return this.dmaControl;
      case SSPPERIPHID0:
        return 34;
      case SSPPERIPHID1:
        return 16;
      case SSPPERIPHID2:
        return 52;
      case SSPPERIPHID3:
        return 0;
      case SSPPCELLID0:
        return 13;
      case SSPPCELLID1:
        return 240;
      case SSPPCELLID2:
        return 5;
      case SSPPCELLID3:
        return 177;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case SSPCR0:
        this.control0 = value;
        return;
      case SSPCR1:
        this.control1 = value;
        this.doTX();
        this.updateDMA();
        return;
      case SSPDR:
        this.txDMA.access();
        if (!this.txFIFO.full) {
          this.txFIFO.push(value & (1 << this.dataBits) - 1);
          this.doTX();
          this.fifosUpdated();
        }
        return;
      case SSPCPSR:
        this.clockDivisor = value & CPSDVSR_MASK;
        return;
      case SSPIMSC:
        this.intEnable = value;
        this.checkInterrupts();
        return;
      case SSPDMACR:
        this.dmaControl = value;
        this.updateDMA();
        return;
      case SSPICR:
        this.intRaw &= ~(value & (SSPRTINTR | SSPRORINTR));
        this.checkInterrupts();
        return;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.busy = s.bool(this.busy);
    this.control0 = s.i32(this.control0);
    this.control1 = s.i32(this.control1);
    this.dmaControl = s.i32(this.dmaControl);
    this.clockDivisor = s.i32(this.clockDivisor);
    this.intRaw = s.i32(this.intRaw);
    this.intEnable = s.i32(this.intEnable);
    this.rxFIFO.transferState(s);
    this.txFIFO.transferState(s);
    this.txDMA.transferState(s);
    this.rxDMA.transferState(s);
  }
};

// src/peripherals/syscfg_rp2350.ts
var RP2350SysCfg = class extends BasePeripheral {
  readUint32(offset) {
    if (offset === 0) return 0;
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    super.writeUint32(offset, value);
  }
};

// src/peripherals/sysinfo_rp2350.ts
var CHIP_ID = 0;
var PACKAGE_SEL = 4;
var PLATFORM = 8;
var GITREF_RP2350 = 20;
var RP2350SysInfo = class extends BasePeripheral {
  readUint32(offset) {
    switch (offset) {
      case CHIP_ID:
        return 536889639;
      case PACKAGE_SEL:
        return 0;
      // QFN80
      case PLATFORM:
        return 0;
      case GITREF_RP2350:
        return 1510593954;
    }
    return super.readUint32(offset);
  }
};

// src/peripherals/tbman.ts
var PLATFORM2 = 0;
var ASIC = 1;
var RPTBMAN = class extends BasePeripheral {
  readUint32(offset) {
    switch (offset) {
      case PLATFORM2:
        return ASIC;
      default:
        return super.readUint32(offset);
    }
  }
};

// src/peripherals/timer.ts
var TIMEHR = 8;
var TIMELR = 12;
var TIMERAWH = 36;
var TIMERAWL = 40;
var ALARM0 = 16;
var ALARM1 = 20;
var ALARM2 = 24;
var ALARM3 = 28;
var ARMED = 32;
var PAUSE = 48;
var SOURCE = 56;
var INTR6 = 0;
var INTE4 = 4;
var INTF4 = 8;
var INTS4 = 12;
var ALARM_0 = 1 << 0;
var ALARM_1 = 1 << 1;
var ALARM_2 = 1 << 2;
var ALARM_3 = 1 << 3;
var CYCLE_EPSILON = 1e-3;
var RPTimerAlarm = class {
  constructor(timer, bitValue, index) {
    this.timer = timer;
    this.bitValue = bitValue;
    this.index = index;
    this.armed = false;
    // Value of the counter at which the alarm fires (32 bits).
    this.target = 0;
  }
  fire() {
    this.timer.fireAlarm(this.index);
  }
  transferState(s) {
    this.armed = s.bool(this.armed);
    this.target = s.i32(this.target);
  }
};
var RPTimer = class extends BasePeripheral {
  constructor(rpchip, name, timer_irq_base) {
    super(rpchip, name);
    this.timer_irq_base = timer_irq_base;
    this.latchedTimeHigh = 0;
    this.intRaw = 0;
    this.intEnable = 0;
    this.intForce = 0;
    this.paused = false;
    this.intRegBase = 0;
    this.hasSource = false;
    // The counter counts microsecond ticks, or (SOURCE, RP2350) clk_sys cycles. It carries
    // on from its value when the source or clk_sys changes. On ticks it is the number of
    // microseconds since boot plus tickOffset; on clk_sys it is cycleBase plus the cycles
    // at cycleHz since cycleRefNanos.
    this.onClkSys = false;
    this.tickOffset = 0;
    this.cycleBase = 0;
    this.cycleRefNanos = 0;
    this.cycleHz = 0;
    this.clock = rpchip.clock;
    switch (rpchip.identifier) {
      case "rp2040":
        this.intRegBase = 52;
        break;
      case "rp2350":
        this.intRegBase = 60;
        this.hasSource = true;
        break;
      default:
        throw Error("Unknown rpchip identifier");
    }
    this.alarms = [
      new RPTimerAlarm(this, ALARM_0, 0),
      new RPTimerAlarm(this, ALARM_1, 1),
      new RPTimerAlarm(this, ALARM_2, 2),
      new RPTimerAlarm(this, ALARM_3, 3)
    ];
    for (const alarm of this.alarms) {
      alarm.clockAlarm = this.clock.createAlarm(alarm);
    }
  }
  get intStatus() {
    return this.intRaw & this.intEnable | this.intForce;
  }
  // The counter's value. On ticks it has a fraction, the part of the current microsecond.
  count() {
    if (this.onClkSys) {
      return this.cycleBase + this.cyclesSinceRef();
    }
    return this.clock.getNanos() / 1e3 + this.tickOffset;
  }
  cyclesSinceRef() {
    const elapsed = this.clock.getNanos() - this.cycleRefNanos;
    return Math.floor(elapsed * this.cycleHz / 1e9 + CYCLE_EPSILON);
  }
  low32(value) {
    return value - Math.floor(value / 2 ** 32) * 2 ** 32 >>> 0;
  }
  // Restarts the count, at its current value, on the given source.
  rebase(onClkSys) {
    const count = Math.floor(this.count());
    this.onClkSys = onClkSys;
    if (onClkSys) {
      this.cycleBase = count;
      this.cycleRefNanos = this.clock.getNanos();
      this.cycleHz = this.rpchip.clkSys;
    } else {
      this.tickOffset = count - Math.floor(this.clock.getNanos() / 1e3);
      this.cycleBase = 0;
      this.cycleRefNanos = 0;
      this.cycleHz = 0;
    }
    for (const alarm of this.alarms) {
      if (alarm.armed) {
        this.scheduleAlarm(alarm);
      }
    }
  }
  scheduleAlarm(alarm) {
    const nowNanos = this.clock.getNanos();
    let deltaNanos = 0;
    if (this.onClkSys) {
      const cycles = this.cyclesSinceRef();
      const delta = this.low32(alarm.target - this.low32(this.cycleBase + cycles));
      deltaNanos = this.cycleRefNanos + (cycles + delta) * 1e9 / this.cycleHz - nowNanos;
    } else {
      const nowMicros = Math.floor(nowNanos / 1e3);
      const delta = this.low32(alarm.target - this.low32(nowMicros + this.tickOffset));
      deltaNanos = delta * 1e3 - (nowNanos - nowMicros * 1e3);
    }
    alarm.clockAlarm.schedule(deltaNanos > 0 ? deltaNanos : 0);
  }
  /** To be called when clk_sys changed. */
  clkSysChanged() {
    if (this.onClkSys) {
      this.rebase(true);
    }
  }
  /** Selects the tick again, as after a reset. */
  resetSource() {
    if (this.onClkSys) {
      this.rebase(false);
    }
  }
  readUint32(offset) {
    switch (offset) {
      case TIMEHR:
        return this.latchedTimeHigh;
      case TIMELR: {
        const time = this.count();
        this.latchedTimeHigh = Math.floor(time / 2 ** 32);
        return this.low32(time);
      }
      case TIMERAWH: {
        const time = this.count();
        return Math.floor(time / 2 ** 32);
      }
      case TIMERAWL: {
        const time = this.count();
        return this.low32(time);
      }
      case ALARM0:
        return this.alarms[0].target;
      case ALARM1:
        return this.alarms[1].target;
      case ALARM2:
        return this.alarms[2].target;
      case ALARM3:
        return this.alarms[3].target;
      case PAUSE:
        return this.paused ? 1 : 0;
      case SOURCE:
        if (this.hasSource) {
          return this.onClkSys ? 1 : 0;
        }
        break;
      case ARMED:
        return (this.alarms[0].armed ? this.alarms[0].bitValue : 0) | (this.alarms[1].armed ? this.alarms[1].bitValue : 0) | (this.alarms[2].armed ? this.alarms[2].bitValue : 0) | (this.alarms[3].armed ? this.alarms[3].bitValue : 0);
    }
    switch (offset - this.intRegBase) {
      case INTR6:
        return this.intRaw;
      case INTE4:
        return this.intEnable;
      case INTF4:
        return this.intForce;
      case INTS4:
        return this.intStatus;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case ALARM0:
      case ALARM1:
      case ALARM2:
      case ALARM3: {
        const alarmIndex = (offset - ALARM0) / 4;
        const alarm = this.alarms[alarmIndex];
        alarm.armed = true;
        alarm.target = value;
        this.scheduleAlarm(alarm);
        return;
      }
      case ARMED:
        for (const alarm of this.alarms) {
          if (this.rawWriteValue & alarm.bitValue) {
            this.disarmAlarm(alarm);
          }
        }
        return;
      case PAUSE:
        this.paused = !!(value & 1);
        if (this.paused) {
          this.warn("Unimplemented Timer Pause");
        }
        return;
      case SOURCE:
        if (this.hasSource) {
          if ((value & 1) !== (this.onClkSys ? 1 : 0)) {
            this.rebase((value & 1) !== 0);
          }
          return;
        }
        break;
    }
    switch (offset - this.intRegBase) {
      case INTR6:
        this.intRaw &= ~this.rawWriteValue;
        this.checkInterrupts();
        return;
      case INTE4:
        this.intEnable = value & 15;
        this.checkInterrupts();
        return;
      case INTF4:
        this.intForce = value & 15;
        this.checkInterrupts();
        return;
    }
    super.writeUint32(offset, value);
  }
  fireAlarm(index) {
    const alarm = this.alarms[index];
    this.disarmAlarm(alarm);
    this.intRaw |= alarm.bitValue;
    this.checkInterrupts();
  }
  checkInterrupts() {
    const { intStatus } = this;
    for (let i = 0; i < this.alarms.length; i++) {
      this.rpchip.setInterrupt(this.timer_irq_base + i, !!(intStatus & 1 << i));
    }
  }
  disarmAlarm(alarm) {
    alarm.clockAlarm.cancel();
    alarm.armed = false;
  }
  transferState(s) {
    this.latchedTimeHigh = s.i32(this.latchedTimeHigh);
    for (const alarm of this.alarms) {
      alarm.transferState(s);
    }
    this.intRaw = s.i32(this.intRaw);
    this.intEnable = s.i32(this.intEnable);
    this.intForce = s.i32(this.intForce);
    this.paused = s.bool(this.paused);
    this.onClkSys = s.bool(this.onClkSys);
    this.tickOffset = s.f64(this.tickOffset);
    this.cycleBase = s.f64(this.cycleBase);
    this.cycleRefNanos = s.f64(this.cycleRefNanos);
    this.cycleHz = s.i32(this.cycleHz);
  }
};

// src/peripherals/uart.ts
var UARTDR = 0;
var UARTFR = 24;
var UARTIBRD = 36;
var UARTFBRD = 40;
var UARTLCR_H = 44;
var UARTCR = 48;
var UARTIMSC = 56;
var UARTIRIS = 60;
var UARTIMIS = 64;
var UARTICR = 68;
var UARTDMACR = 72;
var UARTPERIPHID0 = 4064;
var UARTPERIPHID1 = 4068;
var UARTPERIPHID2 = 4072;
var UARTPERIPHID3 = 4076;
var UARTPCELLID0 = 4080;
var UARTPCELLID1 = 4084;
var UARTPCELLID2 = 4088;
var UARTPCELLID3 = 4092;
var TXFE = 1 << 7;
var RXFF = 1 << 6;
var RXFE = 1 << 4;
var FEN = 1 << 4;
var RXE = 1 << 9;
var TXE = 1 << 8;
var LBE = 1 << 7;
var UARTEN = 1 << 0;
var TXDMAE2 = 1 << 1;
var RXDMAE2 = 1 << 0;
var DMACR_MASK = 7;
var UARTTXINTR = 1 << 5;
var UARTRXINTR = 1 << 4;
var RPUART = class extends BasePeripheral {
  constructor(rpchip, name, irq, dreq) {
    super(rpchip, name);
    this.irq = irq;
    this.dreq = dreq;
    this.ctrlRegister = RXE | TXE;
    this.lineCtrlRegister = 0;
    this.rxFIFO = new FIFO(32);
    this.interruptMask = 0;
    this.interruptStatus = 0;
    this.intDivisor = 0;
    this.fracDivisor = 0;
    this.dmaControl = 0;
  }
  get enabled() {
    return !!(this.ctrlRegister & UARTEN);
  }
  get txEnabled() {
    return !!(this.ctrlRegister & TXE);
  }
  get rxEnabled() {
    return !!(this.ctrlRegister & RXE);
  }
  get fifosEnabled() {
    return !!(this.lineCtrlRegister & FEN);
  }
  /**
   * Number of bits per UART character
   */
  get wordLength() {
    switch (this.lineCtrlRegister >>> 5 & 3) {
      case 0:
        return 5;
      case 1:
        return 6;
      case 2:
        return 7;
      case 3:
        return 8;
    }
  }
  get baudDivider() {
    return this.intDivisor + this.fracDivisor / 64;
  }
  get baudRate() {
    return Math.round(this.rpchip.clkPeri / (this.baudDivider * 16));
  }
  /** Re-reports the baud rate, unless the firmware has not set the divider yet. */
  clkPeriChanged() {
    if (this.baudDivider) {
      this.onBaudRateChange?.(this.baudRate);
    }
  }
  get flags() {
    return (this.rxFIFO.full ? RXFF : 0) | (this.rxFIFO.empty ? RXFE : 0) | TXFE;
  }
  checkInterrupts() {
    this.interruptStatus |= UARTTXINTR;
    this.rpchip.setInterrupt(this.irq, !!(this.interruptStatus & this.interruptMask));
  }
  /** Internal loopback: the receiver listens to the transmitter instead of the pin. */
  get loopback() {
    return !!(this.ctrlRegister & LBE);
  }
  reset() {
    this.ctrlRegister = RXE | TXE;
    this.lineCtrlRegister = 0;
    this.rxFIFO.reset();
    this.interruptMask = 0;
    this.interruptStatus = 0;
    this.intDivisor = 0;
    this.fracDivisor = 0;
    this.dmaControl = 0;
    this.checkInterrupts();
    this.updateDMA();
  }
  /** Requests a transfer while there is a byte to read, or room to write (always, without a TX FIFO). */
  updateDMA() {
    if (this.enabled && this.dmaControl & TXDMAE2) {
      this.rpchip.dma_setDREQ(this.dreq.tx);
    } else {
      this.rpchip.dma_clearDREQ(this.dreq.tx);
    }
    if (this.enabled && this.dmaControl & RXDMAE2 && !this.rxFIFO.empty) {
      this.rpchip.dma_setDREQ(this.dreq.rx);
    } else {
      this.rpchip.dma_clearDREQ(this.dreq.rx);
    }
  }
  /** A byte arrives on the RX pin. */
  feedByte(value) {
    if (!this.loopback) {
      this.receive(value);
    }
  }
  receive(value) {
    this.rxFIFO.push(value);
    this.interruptStatus |= UARTRXINTR;
    this.checkInterrupts();
    this.updateDMA();
  }
  readUint32(offset) {
    switch (offset) {
      case UARTDR: {
        const value = this.rxFIFO.pull();
        if (!this.rxFIFO.empty) {
          this.interruptStatus |= UARTRXINTR;
        } else {
          this.interruptStatus &= ~UARTRXINTR;
        }
        this.checkInterrupts();
        this.updateDMA();
        return value;
      }
      case UARTFR:
        return this.flags;
      case UARTIBRD:
        return this.intDivisor;
      case UARTFBRD:
        return this.fracDivisor;
      case UARTLCR_H:
        return this.lineCtrlRegister;
      case UARTCR:
        return this.ctrlRegister;
      case UARTIMSC:
        return this.interruptMask;
      case UARTIRIS:
        return this.interruptStatus;
      case UARTIMIS:
        return this.interruptStatus & this.interruptMask;
      case UARTDMACR:
        return this.dmaControl;
      case UARTPERIPHID0:
        return 17;
      case UARTPERIPHID1:
        return 16;
      case UARTPERIPHID2:
        return 52;
      case UARTPERIPHID3:
        return 0;
      case UARTPCELLID0:
        return 13;
      case UARTPCELLID1:
        return 240;
      case UARTPCELLID2:
        return 5;
      case UARTPCELLID3:
        return 177;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case UARTDR:
        this.onByte?.(value & 255);
        if (this.loopback) {
          this.receive(value & 255);
        }
        break;
      case UARTIBRD:
        this.intDivisor = value & 65535;
        this.onBaudRateChange?.(this.baudRate);
        break;
      case UARTFBRD:
        this.fracDivisor = value & 63;
        this.onBaudRateChange?.(this.baudRate);
        break;
      case UARTLCR_H:
        this.lineCtrlRegister = value;
        break;
      case UARTCR:
        this.ctrlRegister = value;
        this.updateDMA();
        break;
      case UARTDMACR:
        this.dmaControl = value & DMACR_MASK;
        this.updateDMA();
        break;
      case UARTIMSC:
        this.interruptMask = value & 2047;
        this.checkInterrupts();
        break;
      case UARTICR:
        this.interruptStatus &= ~this.rawWriteValue;
        this.checkInterrupts();
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.ctrlRegister = s.i32(this.ctrlRegister);
    this.lineCtrlRegister = s.i32(this.lineCtrlRegister);
    this.rxFIFO.transferState(s);
    this.interruptMask = s.i32(this.interruptMask);
    this.interruptStatus = s.i32(this.interruptStatus);
    this.intDivisor = s.i32(this.intDivisor);
    this.fracDivisor = s.i32(this.fracDivisor);
    this.dmaControl = s.i32(this.dmaControl);
  }
};

// src/peripherals/usb.ts
var ENDPOINT_COUNT = 16;
var DPRAM_SIZE = 4096;
var EP1_IN_CONTROL = 8;
var EP0_IN_BUFFER_CONTROL = 128;
var EP0_OUT_BUFFER_CONTROL = 132;
var EP15_OUT_BUFFER_CONTROL = 252;
var USB_CTRL_DOUBLE_BUF = 1 << 30;
var USB_CTRL_INTERRUPT_PER_TRANSFER = 1 << 29;
var USB_BUF_CTRL_AVAILABLE = 1 << 10;
var USB_BUF_CTRL_FULL = 1 << 15;
var USB_BUF_CTRL_LAST = 1 << 14;
var USB_BUF_CTRL_LEN_MASK = 1023;
var USB_BUF1_SHIFT = 16;
var USB_BUF1_OFFSET = 64;
var HOST_INT_EP_CTRL = 8;
var HOST_EPX_BUF_CTRL = 128;
var HOST_INT_EP_BUF_CTRL = 136;
var HOST_EPX_CTRL = 256;
var HOST_INT_EP_COUNT = 15;
var HOST_DPRAM_MASK = DPRAM_SIZE - 1;
var USB_CTRL_ENABLE = 1 << 31;
var USB_CTRL_INTERRUPT_PER_DOUBLE_BUFFER = 1 << 28;
var USB_CTRL_BUFFER_ADDRESS_MASK = 65472;
var USB_CTRL_HOST_INTERVAL_SHIFT = 16;
var USB_CTRL_HOST_INTERVAL_MASK = 1023;
var ADDR_ENDP = 0;
var ADDR_ENDP1 = 4;
var ADDR_ENDP15 = 60;
var MAIN_CTRL = 64;
var SOF_WR = 68;
var SOF_RD = 72;
var SIE_CTRL = 76;
var SIE_STATUS = 80;
var INT_EP_CTRL = 84;
var BUFF_STATUS = 88;
var BUFF_CPU_SHOULD_HANDLE = 92;
var NAK_POLL = 108;
var USB_MUXING = 116;
var USB_PWR = 120;
var INTR7 = 140;
var INTE5 = 144;
var INTF5 = 148;
var INTS5 = 152;
var EP_TX_ERROR = 268;
var EP_RX_ERROR = 272;
var SIM_TIMING = 1 << 31;
var HOST_NDEVICE = 1 << 1;
var CONTROLLER_EN = 1 << 0;
var SIE_CTRL_PULLDOWN_EN = 1 << 15;
var SIE_CTRL_RESET_BUS = 1 << 13;
var SIE_CTRL_RESUME = 1 << 12;
var SIE_CTRL_KEEP_ALIVE_EN = 1 << 10;
var SIE_CTRL_SOF_EN = 1 << 9;
var SIE_CTRL_STOP_TRANS = 1 << 4;
var SIE_CTRL_RECEIVE_DATA = 1 << 3;
var SIE_CTRL_SEND_DATA = 1 << 2;
var SIE_CTRL_SEND_SETUP = 1 << 1;
var SIE_CTRL_START_TRANS = 1 << 0;
var SIE_CTRL_SELF_CLEARING = SIE_CTRL_RESET_BUS | SIE_CTRL_RESUME | SIE_CTRL_STOP_TRANS | SIE_CTRL_START_TRANS;
var SIE_CTRL_RESET_RP2350 = SIE_CTRL_PULLDOWN_EN;
var NAK_POLL_RESET = 1048592;
var NAK_POLL_STOP_EPX_ON_NAK = 1 << 26;
var INTE_HOST_SOF = 1 << 2;
var INTE_RP2350_UNMODELLED = 12582912;
var WARNED_STOP_EPX_ON_NAK = 1 << 0;
var WARNED_HOST_SOF = 1 << 1;
var WARNED_RP2350_INTE = 1 << 2;
var WARNED_DPRAM_RANGE = 1 << 3;
var SIE_DATA_SEQ_ERROR = 1 << 31;
var SIE_ACK_REC = 1 << 30;
var SIE_STALL_REC = 1 << 29;
var SIE_NAK_REC = 1 << 28;
var SIE_RX_TIMEOUT = 1 << 27;
var SIE_RX_OVERFLOW = 1 << 26;
var SIE_BIT_STUFF_ERROR = 1 << 25;
var SIE_CRC_ERROR = 1 << 24;
var SIE_ENDPOINT_ERROR = 1 << 23;
var SIE_BUS_RESET = 1 << 19;
var SIE_TRANS_COMPLETE = 1 << 18;
var SIE_SETUP_REC = 1 << 17;
var SIE_CONNECTED = 1 << 16;
var SIE_SHORT_PACKET = 1 << 12;
var SIE_RESUME = 1 << 11;
var SIE_VBUS_OVER_CURR = 1 << 10;
var SIE_SPEED_SHIFT = 8;
var SIE_SPEED_MASK = 3 << SIE_SPEED_SHIFT;
var SIE_SUSPENDED = 1 << 4;
var SIE_LINE_STATE_MASK = 3;
var SIE_LINE_STATE_SHIFT = 2;
var SIE_VBUS_DETECTED = 1 << 0;
var SOFTCON = 1 << 3;
var TO_DIGITAL_PAD = 1 << 2;
var TO_EXTPHY = 1 << 1;
var TO_PHY = 1 << 0;
var INTR_HOST_CONN_DIS = 1 << 0;
var INTR_TRANS_COMPLETE = 1 << 3;
var INTR_BUFF_STATUS = 1 << 4;
var INTR_SHORT_PACKET = 1 << 20;
var INTR_ENDPOINT_ERROR = 1 << 21;
var HOST_NAK = -1;
var HOST_STALL = -2;
var HOST_TIMEOUT = -3;
var HOST_DEBOUNCE_NANOS = 1e8;
var HOST_RESET_NANOS = 50002700;
var HOST_RESUME_NANOS = 20002400;
var HOST_SUSPEND_NANOS = 3e6;
var HOST_DETACH_NANOS = 1e6;
var HOST_FRAME_NANOS = 1e6;
var HOST_SOF_NANOS = 2900;
var HOST_LATEST_START_NANOS = 937e3;
var HOST_IN_NANOS = 7060;
var HOST_OUT_NANOS = 8750;
var HOST_SETUP_NANOS = 8600;
var HOST_NEXT_PACKET_NANOS = 8700;
var HOST_NEXT_IN_LEAD_NANOS = HOST_NEXT_PACKET_NANOS - HOST_IN_NANOS;
var HOST_IN_NAK_NANOS = 5300;
var HOST_IN_STALL_NANOS = 5500;
var HOST_IN_TIMEOUT_NANOS = 4800;
var HOST_SETUP_TIMEOUT_NANOS = 13300;
var HOST_OUT_TIMEOUT_EARLY_NANOS = 500;
var HOST_NAK_OVERHEAD_MICROS = 6;
var HOST_IDLE_RETRY_NANOS = 1e6;
var SIE_WRITECLEAR_MASK = SIE_DATA_SEQ_ERROR | SIE_ENDPOINT_ERROR | SIE_SHORT_PACKET | SIE_ACK_REC | SIE_STALL_REC | SIE_NAK_REC | SIE_RX_TIMEOUT | SIE_RX_OVERFLOW | SIE_BIT_STUFF_ERROR | SIE_CONNECTED | SIE_CRC_ERROR | SIE_BUS_RESET | SIE_TRANS_COMPLETE | SIE_SETUP_REC | SIE_RESUME;
var MAX_PENDING_BUFFERS = 8;
var MAX_BUFFER_SIZE = 1024;
var USBEndpointAlarm = class {
  constructor(usb, endpoint, isWrite) {
    this.usb = usb;
    this.endpoint = endpoint;
    this.isWrite = isWrite;
    // Fixed-capacity queue of lazily-allocated, reused buffers (no per-transfer
    // allocation): schedule() copies the source bytes into the next slot and
    // fire() hands the slot to the callback, which must consume it synchronously —
    // the slot is reused by the next schedule() after that.
    this.buffers = new Array(MAX_PENDING_BUFFERS);
    this.lengths = new Int32Array(MAX_PENDING_BUFFERS);
    this.bufferCount = 0;
  }
  bufferSlot(index) {
    let buffer = this.buffers[index];
    if (!buffer) {
      buffer = new Uint8Array(MAX_BUFFER_SIZE);
      this.buffers[index] = buffer;
    }
    return buffer;
  }
  // Queues `length` bytes; only the first `available` are read from src, the rest are zero.
  schedule(src, srcOffset, length, available, delayNanos) {
    if (this.bufferCount >= MAX_PENDING_BUFFERS) {
      throw new Error(`USBEndpointAlarm: pending buffer queue full (> ${MAX_PENDING_BUFFERS})`);
    }
    const slot = this.bufferSlot(this.bufferCount);
    for (let i = 0; i < length; i++) {
      if (i < available) {
        slot[i] = src[srcOffset + i];
      } else {
        slot[i] = 0;
      }
    }
    this.lengths[this.bufferCount] = length;
    this.bufferCount++;
    this.clockAlarm.schedule(delayNanos);
  }
  fire() {
    if (this.isWrite) {
      for (let i = 0; i < this.bufferCount; i++) {
        this.usb.onEndpointWrite?.(this.endpoint, this.buffers[i], this.lengths[i]);
      }
      this.bufferCount = 0;
    } else if (this.bufferCount > 0) {
      const buffer = this.buffers[0];
      const length = this.lengths[0];
      for (let i = 0; i < this.bufferCount - 1; i++) {
        this.buffers[i] = this.buffers[i + 1];
        this.lengths[i] = this.lengths[i + 1];
      }
      this.bufferCount--;
      this.buffers[this.bufferCount] = buffer;
      this.lengths[this.bufferCount] = length;
      this.usb.finishRead(this.endpoint, buffer, length);
    }
  }
  // Drops the queued buffers and their pending delivery.
  flush() {
    this.bufferCount = 0;
    this.clockAlarm.cancel();
  }
  // Only the queued buffers are state; the rest of each slot, and the slots behind
  // the queue, are scratch left over from earlier transfers.
  transferState(s) {
    if (s.measuring) {
      s.skip(MAX_PENDING_BUFFERS * (1 + MAX_BUFFER_SIZE / 4));
      return;
    }
    this.bufferCount = s.i32(this.bufferCount);
    s.i32array(this.lengths, MAX_PENDING_BUFFERS);
    for (let i = 0; i < this.bufferCount && i < MAX_PENDING_BUFFERS; i++) {
      const length = this.lengths[i];
      if (length < 0) {
        s.ok = false;
        return;
      }
      s.u8array(this.bufferSlot(i), Math.min(length, MAX_BUFFER_SIZE));
    }
    if (this.bufferCount < 0 || this.bufferCount > MAX_PENDING_BUFFERS) {
      s.ok = false;
    }
  }
};
var USBHostAlarm = class {
  constructor(usb, kind) {
    this.usb = usb;
    this.kind = kind;
  }
  fire() {
    switch (this.kind) {
      case 0 /* Link */:
        this.usb.hostLinkFired();
        break;
      case 1 /* Suspend */:
        this.usb.hostSuspendFired();
        break;
      case 2 /* Epx */:
        this.usb.hostEpxFired();
        break;
      default:
        this.usb.hostIntEpFired();
    }
  }
};
var RPUSBController = class extends BasePeripheral {
  constructor(rpchip, name, usbctrl_irq) {
    super(rpchip, name);
    this.rpchip = rpchip;
    this.usbctrl_irq = usbctrl_irq;
    this.mainCtrl = 0;
    this.intRaw = 0;
    this.intEnable = 0;
    this.intForce = 0;
    this.sieStatus = 0;
    this.buffStatus = 0;
    this.endpointReadAlarms = new Array(ENDPOINT_COUNT);
    this.endpointWriteAlarms = new Array(ENDPOINT_COUNT);
    // Host mode
    this.sieCtrl = 0;
    this.usbPwr = 0;
    this.nakPoll = 0;
    this.sofWr = 0;
    this.intEpCtrl = 0;
    this.addrEndp = 0;
    this.addrEndpInt = new Int32Array(HOST_INT_EP_COUNT);
    this.epRxError = 0;
    this.hostLink = 0 /* Down */;
    // A connection shown in SIE_STATUS has ended, even if a device is attached again.
    this.hostReplugPending = false;
    // Frame counter. SOFs are spaced from sofAnchorNanos; SOF_RD is the number of frames
    // since then plus sofOffset while they run, else sofFrozen.
    this.sofRunning = false;
    this.sofAnchorNanos = 0;
    this.sofOffset = 0;
    this.sofFrozen = 0;
    this.lastPacketNanos = 0;
    // A second completion of a BUFF_STATUS bit that is still set, and which buffer each
    // completion used.
    this.buffSecond = 0;
    this.buffSecondHalf = 0;
    this.buffCpuShouldHandle = 0;
    // EPX transaction
    this.epxState = 0 /* Idle */;
    // The SETUP of the running EPX transaction is done and its data phase follows.
    this.epxDataPhase = false;
    this.epxNextSlot = 0;
    this.epxTimedOut = false;
    // A new transaction replaced an unanswered one, whose last attempt still reports.
    this.epxStaleTimeout = false;
    this.epxStopped = false;
    this.epxFollows = false;
    // The packet on the bus
    this.epxResult = 0;
    this.epxIsSetup = false;
    this.epxIsOut = false;
    this.epxSlot = 0;
    this.epxLength = 0;
    this.epxBufferOffset = 0;
    this.epxRetryNanos = 0;
    this.epxData = new Uint8Array(MAX_BUFFER_SIZE);
    // Interrupt endpoints: those still to be served in this frame, the packet on the bus,
    // and the frame each endpoint was last served in.
    this.intEpScheduled = false;
    this.intEpFlight = false;
    this.intEpDue = 0;
    this.intEpNumber = 0;
    this.intEpResult = 0;
    this.intEpIsOut = false;
    this.intEpLength = 0;
    this.intEpBufferOffset = 0;
    this.intEpPolledFrame = new Int32Array(HOST_INT_EP_COUNT + 1);
    this.intEpData = new Uint8Array(MAX_BUFFER_SIZE);
    this.warnedOnce = 0;
    // Scratch for the payload of SETUP and OUT packets.
    this.hostBuf = new Uint8Array(MAX_BUFFER_SIZE);
    this.deviceAttached = false;
    this.readDelayMicroseconds = 10;
    this.writeDelayMicroseconds = 10;
    this.isRP2350 = rpchip instanceof RP2350;
    this.resetRegisters();
    const clock = rpchip.clock;
    for (let i = 0; i < ENDPOINT_COUNT; ++i) {
      const readAlarm = new USBEndpointAlarm(this, i, false);
      readAlarm.clockAlarm = clock.createAlarm(readAlarm);
      this.endpointReadAlarms[i] = readAlarm;
      const writeAlarm = new USBEndpointAlarm(this, i, true);
      writeAlarm.clockAlarm = clock.createAlarm(writeAlarm);
      this.endpointWriteAlarms[i] = writeAlarm;
    }
    this.resetAlarm = clock.createAlarm(this);
    this.linkAlarm = new USBHostAlarm(this, 0 /* Link */);
    this.linkAlarm.clockAlarm = clock.createAlarm(this.linkAlarm);
    this.suspendAlarm = new USBHostAlarm(this, 1 /* Suspend */);
    this.suspendAlarm.clockAlarm = clock.createAlarm(this.suspendAlarm);
    this.epxAlarm = new USBHostAlarm(this, 2 /* Epx */);
    this.epxAlarm.clockAlarm = clock.createAlarm(this.epxAlarm);
    this.intEpAlarm = new USBHostAlarm(this, 3 /* IntEp */);
    this.intEpAlarm.clockAlarm = clock.createAlarm(this.intEpAlarm);
  }
  // Determined empirically
  get intStatus() {
    return this.intRaw & this.intEnable | this.intForce;
  }
  resetRegisters() {
    this.mainCtrl = 0;
    this.intRaw = 0;
    this.intEnable = 0;
    this.intForce = 0;
    this.sieStatus = 0;
    this.buffStatus = 0;
    this.sieCtrl = this.isRP2350 ? SIE_CTRL_RESET_RP2350 : 0;
    this.usbPwr = 0;
    this.nakPoll = NAK_POLL_RESET;
    this.sofWr = 0;
    this.intEpCtrl = 0;
    this.addrEndp = 0;
    for (let i = 0; i < HOST_INT_EP_COUNT; i++) {
      this.addrEndpInt[i] = 0;
    }
  }
  /** Returns the block to its power-on state and cancels its pending work. The device
   * on the host port, the host hooks and the timing settings are outside the block. */
  reset() {
    for (let i = 0; i < ENDPOINT_COUNT; i++) {
      this.endpointReadAlarms[i].flush();
      this.endpointWriteAlarms[i].flush();
    }
    this.resetAlarm.cancel();
    if (this.deviceAttached && this.hostLink !== 0 /* Down */) {
      this.device.reset();
    }
    this.hostStop();
    this.sofRunning = false;
    this.sofAnchorNanos = 0;
    this.sofOffset = 0;
    this.sofFrozen = 0;
    this.lastPacketNanos = 0;
    this.buffSecond = 0;
    this.buffSecondHalf = 0;
    this.buffCpuShouldHandle = 0;
    this.epRxError = 0;
    for (let i = 0; i <= HOST_INT_EP_COUNT; i++) {
      this.intEpPolledFrame[i] = 0;
    }
    this.resetRegisters();
    this.checkInterrupts();
  }
  warnOnce(bit, message) {
    if (!(this.warnedOnce & bit)) {
      this.warnedOnce |= bit;
      this.warn(message);
    }
  }
  // Buffer addresses come from the firmware: returns how much of a buffer lies inside
  // DPRAM. The rest reads as zero and is not written.
  dpramSpan(offset, length) {
    const inside = Math.max(0, Math.min(length, DPRAM_SIZE - offset));
    if (inside < length) {
      this.warnOnce(
        WARNED_DPRAM_RANGE,
        `USB buffer at 0x${offset.toString(16)} with length ${length} exceeds DPRAM`
      );
    }
    return inside;
  }
  fire() {
    this.sieStatus |= SIE_BUS_RESET;
    this.sieStatusUpdated();
  }
  readUint32(offset) {
    switch (offset) {
      case MAIN_CTRL:
        return this.mainCtrl;
      case SIE_CTRL:
        return this.sieCtrl;
      case SOF_WR:
        return this.sofWr;
      case SOF_RD:
        return this.hostFrameNumber();
      case EP_TX_ERROR:
        if (this.hostHasRP2350Errors()) {
          return 0;
        }
        break;
      case EP_RX_ERROR:
        if (this.hostHasRP2350Errors()) {
          return this.epRxError;
        }
        break;
      case SIE_STATUS:
        return this.sieStatus;
      case INT_EP_CTRL:
        return this.intEpCtrl;
      case NAK_POLL:
        return this.nakPoll;
      case USB_PWR:
        return this.usbPwr;
      case ADDR_ENDP:
        return this.addrEndp;
      case BUFF_STATUS:
        return this.buffStatus;
      case BUFF_CPU_SHOULD_HANDLE:
        return this.buffCpuShouldHandle;
      case INTR7:
        return this.intRaw;
      case INTE5:
        return this.intEnable;
      case INTF5:
        return this.intForce;
      case INTS5:
        return this.intStatus;
    }
    if (offset >= ADDR_ENDP1 && offset <= ADDR_ENDP15) {
      return this.addrEndpInt[offset - ADDR_ENDP1 >> 2];
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case MAIN_CTRL:
        this.mainCtrl = value & (SIM_TIMING | CONTROLLER_EN | HOST_NDEVICE);
        if (value & CONTROLLER_EN && !(value & HOST_NDEVICE)) {
          this.onUSBEnabled?.();
        }
        this.hostPortChanged();
        break;
      case SIE_CTRL: {
        const previous = this.sieCtrl;
        this.sieCtrl = value & ~SIE_CTRL_SELF_CLEARING;
        this.hostSieCtrlWritten(previous, value);
        break;
      }
      case SOF_WR:
        this.sofWr = value & 2047;
        if (this.sofRunning) {
          this.sofOffset = this.sofWr - this.hostFrameIndex();
        } else if (this.mainCtrl & HOST_NDEVICE) {
          this.sofFrozen = this.sofWr;
        }
        break;
      case INT_EP_CTRL:
        this.intEpCtrl = value & 65534;
        this.hostScheduleIntEp();
        break;
      case NAK_POLL:
        this.nakPoll = value;
        if (this.isRP2350 && this.mainCtrl & HOST_NDEVICE && value & NAK_POLL_STOP_EPX_ON_NAK) {
          this.warnOnce(WARNED_STOP_EPX_ON_NAK, "NAK_POLL.STOP_EPX_ON_NAK is not modelled");
        }
        break;
      case USB_PWR:
        this.usbPwr = value;
        break;
      case ADDR_ENDP:
        this.addrEndp = value & 983167;
        this.hostRetryEpxNow();
        break;
      case BUFF_STATUS: {
        this.buffStatus &= ~this.rawWriteValue;
        const again = this.buffSecond & this.rawWriteValue;
        this.buffSecond &= ~again;
        this.buffStatus |= again;
        this.buffCpuShouldHandle = this.buffCpuShouldHandle & ~again | this.buffSecondHalf & again;
        this.buffStatusUpdated();
        break;
      }
      case EP_RX_ERROR:
        if (this.hostHasRP2350Errors()) {
          this.epRxError &= ~this.rawWriteValue;
          if (!this.epRxError) {
            this.sieStatus &= ~SIE_ENDPOINT_ERROR;
          }
          this.sieStatusUpdated();
          this.hostRetryEpxNow();
        } else {
          super.writeUint32(offset, value);
        }
        break;
      case USB_MUXING:
        if (value & TO_DIGITAL_PAD && !(value & TO_PHY)) {
          this.sieStatus |= SIE_CONNECTED;
        }
        break;
      case SIE_STATUS:
        this.sieStatus &= ~(this.rawWriteValue & SIE_WRITECLEAR_MASK);
        if (this.rawWriteValue & SIE_BUS_RESET && !(this.mainCtrl & HOST_NDEVICE)) {
          this.onResetReceived?.();
          this.sieStatus &= ~(SIE_LINE_STATE_MASK << SIE_LINE_STATE_SHIFT);
          this.sieStatus |= 1 /* J */ << SIE_LINE_STATE_SHIFT | SIE_CONNECTED;
        }
        if (this.rawWriteValue & SIE_SPEED_MASK) {
          this.intRaw &= ~INTR_HOST_CONN_DIS;
        }
        if (this.rawWriteValue & SIE_ENDPOINT_ERROR) {
          this.epRxError = 0;
        }
        this.sieStatusUpdated();
        this.hostRetryEpxNow();
        break;
      case INTE5:
        if (this.mainCtrl & HOST_NDEVICE) {
          if (value & INTE_HOST_SOF) {
            this.warnOnce(WARNED_HOST_SOF, "The HOST_SOF interrupt is not modelled");
          }
          if (this.isRP2350 && value & INTE_RP2350_UNMODELLED) {
            this.warnOnce(
              WARNED_RP2350_INTE,
              "Interrupts enabled by INTE bits 22-23 are not modelled"
            );
          }
        }
        this.intEnable = value & this.interruptMask();
        this.checkInterrupts();
        break;
      case INTF5:
        this.intForce = value & this.interruptMask();
        this.checkInterrupts();
        break;
      default:
        if (offset >= ADDR_ENDP1 && offset <= ADDR_ENDP15) {
          this.addrEndpInt[offset - ADDR_ENDP1 >> 2] = value & 101646463;
        } else {
          super.writeUint32(offset, value);
        }
    }
  }
  // The host-mode interrupts of the RP2350 extend into bits 20-23.
  interruptMask() {
    return this.isRP2350 && this.mainCtrl & HOST_NDEVICE ? 16777215 : 1048575;
  }
  readEndpointControlReg(endpoint, out) {
    const controlRegOffset = EP1_IN_CONTROL + 8 * (endpoint - 1) + (out ? 4 : 0);
    return this.rpchip.usbDPRAMView.getUint32(controlRegOffset, true);
  }
  getEndpointBufferOffset(endpoint, out) {
    if (endpoint === 0) {
      return 256;
    }
    return this.readEndpointControlReg(endpoint, out) & 65472;
  }
  DPRAMUpdated(offset, value) {
    if (this.mainCtrl & HOST_NDEVICE) {
      this.hostDPRAMUpdated(offset, value);
      return;
    }
    if (value & USB_BUF_CTRL_AVAILABLE && offset >= EP0_IN_BUFFER_CONTROL && offset <= EP15_OUT_BUFFER_CONTROL) {
      const endpoint = offset - EP0_IN_BUFFER_CONTROL >> 3;
      const bufferOut = offset & 4 ? true : false;
      let doubleBuffer = false;
      let interrupt = true;
      if (endpoint != 0) {
        const control = this.readEndpointControlReg(endpoint, bufferOut);
        doubleBuffer = !!(control & USB_CTRL_DOUBLE_BUF);
        interrupt = !!(control & USB_CTRL_INTERRUPT_PER_TRANSFER);
      }
      if (doubleBuffer && value >> USB_BUF1_SHIFT & USB_BUF_CTRL_AVAILABLE) {
        const bufferLength2 = value >> USB_BUF1_SHIFT & USB_BUF_CTRL_LEN_MASK;
        const bufferOffset2 = this.getEndpointBufferOffset(endpoint, bufferOut) + USB_BUF1_OFFSET;
        this.debug(
          `Start USB transfer, endPoint=${endpoint}, direction=${bufferOut ? "out" : "in"} buffer=${bufferOffset2.toString(16)} length=${bufferLength2}`
        );
        value &= ~(USB_BUF_CTRL_AVAILABLE << USB_BUF1_SHIFT);
        this.rpchip.usbDPRAMView.setUint32(offset, value, true);
        if (bufferOut) {
          this.onEndpointRead?.(endpoint, bufferLength2);
        } else {
          value &= ~(USB_BUF_CTRL_FULL << USB_BUF1_SHIFT);
          this.rpchip.usbDPRAMView.setUint32(offset, value, true);
          this.indicateBufferReady(endpoint, false);
          this.endpointWriteAlarms[endpoint].schedule(
            this.rpchip.usbDPRAM,
            bufferOffset2,
            bufferLength2,
            this.dpramSpan(bufferOffset2, bufferLength2),
            this.writeDelayMicroseconds * 1e3
          );
        }
      }
      const bufferLength = value & USB_BUF_CTRL_LEN_MASK;
      const bufferOffset = this.getEndpointBufferOffset(endpoint, bufferOut);
      this.debug(
        `Start USB transfer, endPoint=${endpoint}, direction=${bufferOut ? "out" : "in"} buffer=${bufferOffset.toString(16)} length=${bufferLength}`
      );
      value &= ~USB_BUF_CTRL_AVAILABLE;
      this.rpchip.usbDPRAMView.setUint32(offset, value, true);
      if (bufferOut) {
        this.onEndpointRead?.(endpoint, bufferLength);
      } else {
        value &= ~USB_BUF_CTRL_FULL;
        this.rpchip.usbDPRAMView.setUint32(offset, value, true);
        if (interrupt || !doubleBuffer) {
          this.indicateBufferReady(endpoint, false);
        }
        this.endpointWriteAlarms[endpoint].schedule(
          this.rpchip.usbDPRAM,
          bufferOffset,
          bufferLength,
          this.dpramSpan(bufferOffset, bufferLength),
          this.writeDelayMicroseconds * 1e3
        );
      }
    }
  }
  endpointReadDone(endpoint, src, length, delay = this.readDelayMicroseconds) {
    this.endpointReadAlarms[endpoint].schedule(src, 0, length, length, delay * 1e3);
  }
  finishRead(endpoint, buffer, length) {
    const bufferOffset = this.getEndpointBufferOffset(endpoint, true);
    const bufControlReg = EP0_OUT_BUFFER_CONTROL + endpoint * 8;
    let bufControl = this.rpchip.usbDPRAMView.getUint32(bufControlReg, true);
    const requestedLength = bufControl & USB_BUF_CTRL_LEN_MASK;
    const newLength = Math.min(length, requestedLength);
    bufControl |= USB_BUF_CTRL_FULL;
    bufControl = bufControl & ~USB_BUF_CTRL_LEN_MASK | newLength & USB_BUF_CTRL_LEN_MASK;
    this.rpchip.usbDPRAMView.setUint32(bufControlReg, bufControl, true);
    const inside = this.dpramSpan(bufferOffset, newLength);
    for (let i = 0; i < inside; i++) {
      this.rpchip.usbDPRAMView.setUint8(bufferOffset + i, buffer[i]);
    }
    this.indicateBufferReady(endpoint, true);
  }
  checkInterrupts() {
    const { intStatus } = this;
    this.rpchip.setInterrupt(this.usbctrl_irq, !!intStatus);
  }
  resetDevice() {
    this.resetAlarm.schedule(1e7);
  }
  sendSetupPacket(setupPacket) {
    for (let i = 0; i < 8; i++) {
      this.rpchip.usbDPRAMView.setUint8(i, setupPacket[i]);
    }
    this.sieStatus |= SIE_SETUP_REC;
    this.sieStatusUpdated();
  }
  indicateBufferReady(endpoint, out) {
    this.buffStatus |= 1 << endpoint * 2 + (out ? 1 : 0);
    this.buffStatusUpdated();
  }
  buffStatusUpdated() {
    if (this.buffStatus) {
      this.intRaw |= INTR_BUFF_STATUS;
    } else {
      this.intRaw &= ~INTR_BUFF_STATUS;
    }
    this.checkInterrupts();
  }
  mirrorSieBit(sieBit, intRawBit) {
    if (this.sieStatus & sieBit) {
      this.intRaw |= intRawBit;
    } else {
      this.intRaw &= ~intRawBit;
    }
  }
  sieStatusUpdated() {
    this.mirrorSieBit(SIE_TRANS_COMPLETE, INTR_TRANS_COMPLETE);
    this.mirrorSieBit(SIE_SETUP_REC, 1 << 16);
    this.mirrorSieBit(SIE_RESUME, 1 << 15);
    if (!(this.mainCtrl & HOST_NDEVICE)) {
      this.mirrorSieBit(SIE_SUSPENDED, 1 << 14);
    }
    this.mirrorSieBit(SIE_CONNECTED, 1 << 13);
    this.mirrorSieBit(SIE_BUS_RESET, 1 << 12);
    this.mirrorSieBit(SIE_VBUS_DETECTED, 1 << 11);
    this.mirrorSieBit(SIE_STALL_REC, 1 << 10);
    this.mirrorSieBit(SIE_CRC_ERROR, 1 << 9);
    this.mirrorSieBit(SIE_BIT_STUFF_ERROR, 1 << 8);
    this.mirrorSieBit(SIE_RX_OVERFLOW, 1 << 7);
    this.mirrorSieBit(SIE_RX_TIMEOUT, 1 << 6);
    this.mirrorSieBit(SIE_DATA_SEQ_ERROR, 1 << 5);
    this.mirrorSieBit(SIE_SHORT_PACKET, INTR_SHORT_PACKET);
    this.mirrorSieBit(SIE_ENDPOINT_ERROR, INTR_ENDPOINT_ERROR);
    this.checkInterrupts();
  }
  // ---- Host mode ----------------------------------------------------------
  // The controller is the bus master: it runs each packet of the endpoints the firmware
  // armed against the attached device. The device sees a packet when it starts; DPRAM and
  // the status registers show the outcome when it ends.
  /** Plugs a device into the host port. With the port and its pull-downs enabled, the
   * firmware sees it after the debounce time and a bus reset, as a speed change with a
   * HOST_CONN_DIS interrupt. */
  attachDevice(device) {
    this.hostUnplugging();
    this.device = device;
    this.deviceAttached = true;
    this.hostPortChanged();
  }
  detachDevice() {
    this.hostUnplugging();
    this.deviceAttached = false;
    this.hostPortChanged();
  }
  /** To be called after a save state was loaded. The device on the port is not part of
   * it: a connection the state shows ends, and the attached device connects anew. */
  hostStateRestored() {
    if (this.hostShowsConnection()) {
      this.hostUnplug();
    }
    this.hostPortChanged();
  }
  // The firmware has a device that it has not been told to have lost.
  hostShowsConnection() {
    return this.hostLink === 3 /* Up */ || this.hostLink === 4 /* Suspended */ || this.hostLink === 5 /* Resuming */;
  }
  // The attached device is about to go away. If the firmware has seen it, it also has
  // to see the disconnect, whatever is attached by then.
  hostUnplugging() {
    if (this.deviceAttached && this.hostShowsConnection()) {
      this.hostUnplug();
    }
  }
  hostUnplug() {
    this.hostReplugPending = true;
    this.suspendAlarm.clockAlarm.cancel();
    this.linkAlarm.clockAlarm.schedule(HOST_DETACH_NANOS);
  }
  // Follows changes of the port's enables and of the attached device.
  hostPortChanged() {
    const enabled = (this.mainCtrl & HOST_NDEVICE) !== 0 && (this.mainCtrl & CONTROLLER_EN) !== 0;
    if (!enabled) {
      if (this.hostLink !== 0 /* Down */) {
        if (this.deviceAttached) {
          this.device.reset();
        }
        this.hostStop();
        this.sieStatus &= ~(SIE_SPEED_MASK | SIE_SUSPENDED);
        this.hostSetLineState(0 /* SE0 */);
        this.sieStatusUpdated();
      }
      this.hostUpdateFrames();
      return;
    }
    if (!this.hostReplugPending) {
      const debounced = this.deviceAttached && (this.sieCtrl & SIE_CTRL_PULLDOWN_EN) !== 0;
      if (this.hostLink === 0 /* Down */ && debounced) {
        this.hostLink = 1 /* Debounce */;
        this.hostSetLineState(this.hostIdleState());
        this.linkAlarm.clockAlarm.schedule(HOST_DEBOUNCE_NANOS);
      } else if (this.hostLink === 1 /* Debounce */ && !debounced || this.hostLink === 2 /* Reset */ && !this.deviceAttached) {
        this.hostLink = 0 /* Down */;
        this.hostSetLineState(0 /* SE0 */);
        this.linkAlarm.clockAlarm.cancel();
      }
    }
    this.hostUpdateFrames();
    this.hostScheduleIntEp();
  }
  // Cancels all bus activity.
  hostStop() {
    this.linkAlarm.clockAlarm.cancel();
    this.suspendAlarm.clockAlarm.cancel();
    this.hostEndEpx();
    this.intEpAlarm.clockAlarm.cancel();
    this.intEpScheduled = false;
    this.intEpFlight = false;
    this.intEpDue = 0;
    this.hostLink = 0 /* Down */;
    this.hostReplugPending = false;
  }
  hostEndEpx() {
    this.epxAlarm.clockAlarm.cancel();
    this.epxState = 0 /* Idle */;
    this.epxDataPhase = false;
    this.epxTimedOut = false;
    this.epxStaleTimeout = false;
    this.epxStopped = false;
    this.epxFollows = false;
  }
  hostSetLineState(state) {
    this.sieStatus &= ~(SIE_LINE_STATE_MASK << SIE_LINE_STATE_SHIFT);
    this.sieStatus |= state << SIE_LINE_STATE_SHIFT;
  }
  hostIdleState() {
    return this.device.getSpeed() === 1 ? 2 /* K */ : 1 /* J */;
  }
  hostConnectionInterrupt() {
    this.intRaw |= INTR_HOST_CONN_DIS;
    this.sieStatusUpdated();
  }
  hostLinkFired() {
    if (this.hostReplugPending) {
      this.hostReplugPending = false;
      this.hostLink = 0 /* Down */;
      this.sieStatus &= ~(SIE_SPEED_MASK | SIE_SUSPENDED);
      this.hostSetLineState(0 /* SE0 */);
      if (this.epxState !== 0 /* Idle */) {
        this.hostEndEpx();
        this.sieStatus |= SIE_RX_TIMEOUT;
      }
      this.hostConnectionInterrupt();
      this.hostPortChanged();
      return;
    }
    switch (this.hostLink) {
      case 1 /* Debounce */:
        this.hostBusReset();
        break;
      case 2 /* Reset */:
        this.device.reset();
        this.hostConnect();
        break;
      case 5 /* Resuming */:
        this.hostConnect();
        break;
    }
  }
  hostBusReset() {
    this.hostLink = 2 /* Reset */;
    this.hostSetLineState(0 /* SE0 */);
    this.suspendAlarm.clockAlarm.cancel();
    this.linkAlarm.clockAlarm.schedule(HOST_RESET_NANOS);
    this.hostUpdateFrames();
  }
  hostConnect() {
    this.hostLink = 3 /* Up */;
    this.sieStatus &= ~SIE_SPEED_MASK;
    this.sieStatus |= this.device.getSpeed() << SIE_SPEED_SHIFT;
    this.hostSetLineState(this.hostIdleState());
    this.sofRunning = this.hostFreezeFrames();
    this.sofAnchorNanos = this.rpchip.clock.getNanos();
    this.hostUpdateFrames();
    this.hostArmSuspend();
    this.hostConnectionInterrupt();
    this.hostKickEpx();
    this.hostScheduleIntEp();
  }
  hostSieCtrlWritten(previous, value) {
    if (!(this.mainCtrl & HOST_NDEVICE)) {
      return;
    }
    this.hostPortChanged();
    const sofBits = SIE_CTRL_SOF_EN | SIE_CTRL_KEEP_ALIVE_EN;
    if (!(this.sieCtrl & sofBits)) {
      if (previous & sofBits) {
        this.hostArmSuspend();
      }
    } else {
      this.suspendAlarm.clockAlarm.cancel();
      if (this.hostLink === 4 /* Suspended */ && !this.hostReplugPending) {
        this.hostResume();
      }
    }
    if (value & SIE_CTRL_RESET_BUS && this.mainCtrl & CONTROLLER_EN && this.hostShowsConnection() && !this.hostReplugPending) {
      this.sieStatus &= ~(SIE_SPEED_MASK | SIE_SUSPENDED);
      this.hostBusReset();
      this.hostConnectionInterrupt();
    }
    if (value & SIE_CTRL_STOP_TRANS) {
      if (this.epxState === 3 /* Flight */ && this.epxResult !== HOST_TIMEOUT) {
        this.epxStopped = true;
      } else {
        this.hostEndEpx();
      }
    }
    if (value & SIE_CTRL_START_TRANS) {
      const unanswered = this.epxState !== 0 /* Idle */ && this.epxTimedOut;
      this.hostEndEpx();
      this.epxStaleTimeout = unanswered;
      this.epxNextSlot = 0;
      this.hostScheduleEpx(0);
    }
  }
  // ---- Suspend ------------------------------------------------------------
  // Without SOFs or keep-alives, a bus that carries no packets gets suspended.
  hostArmSuspend() {
    if (this.hostLink === 3 /* Up */ && !(this.sieCtrl & (SIE_CTRL_SOF_EN | SIE_CTRL_KEEP_ALIVE_EN))) {
      this.lastPacketNanos = this.rpchip.clock.getNanos();
      this.suspendAlarm.clockAlarm.schedule(HOST_SUSPEND_NANOS);
    }
  }
  hostSuspendFired() {
    if (this.hostLink !== 3 /* Up */) {
      return;
    }
    const idle = this.rpchip.clock.getNanos() - this.lastPacketNanos;
    if (this.epxState === 2 /* Scheduled */ || this.epxState === 3 /* Flight */ || this.hostArmedIntEps()) {
      this.suspendAlarm.clockAlarm.schedule(HOST_SUSPEND_NANOS);
    } else if (idle < HOST_SUSPEND_NANOS - 1) {
      this.suspendAlarm.clockAlarm.schedule(HOST_SUSPEND_NANOS - idle);
    } else {
      this.hostLink = 4 /* Suspended */;
      this.sieStatus &= ~SIE_SPEED_MASK;
      this.sieStatus |= SIE_SUSPENDED;
      this.hostUpdateFrames();
      this.hostConnectionInterrupt();
    }
  }
  hostResume() {
    this.hostLink = 5 /* Resuming */;
    this.sieStatus &= ~SIE_SUSPENDED;
    this.hostSetLineState(this.hostIdleState() ^ (1 /* J */ | 2 /* K */));
    this.linkAlarm.clockAlarm.schedule(HOST_RESUME_NANOS);
    this.sieStatusUpdated();
  }
  // ---- Frames -------------------------------------------------------------
  hostFrameIndex() {
    return Math.floor((this.rpchip.clock.getNanos() - this.sofAnchorNanos) / HOST_FRAME_NANOS);
  }
  // Time since the current frame began.
  hostFrameOffset() {
    const elapsed = this.rpchip.clock.getNanos() - this.sofAnchorNanos;
    return elapsed - Math.floor(elapsed / HOST_FRAME_NANOS) * HOST_FRAME_NANOS;
  }
  hostFrameNumber() {
    if (!(this.mainCtrl & HOST_NDEVICE)) {
      return 0;
    }
    return this.sofRunning ? this.hostFrameIndex() + this.sofOffset & 2047 : this.sofFrozen;
  }
  // Stops the frame counter at its current value; returns false for sofRunning.
  hostFreezeFrames() {
    if (this.sofRunning) {
      this.sofFrozen = this.hostFrameIndex() + this.sofOffset & 2047;
    }
    return false;
  }
  hostUpdateFrames() {
    const run = (this.mainCtrl & HOST_NDEVICE) !== 0 && (this.mainCtrl & CONTROLLER_EN) !== 0 && (this.sieCtrl & SIE_CTRL_SOF_EN) !== 0 && this.hostLink !== 2 /* Reset */ && this.hostLink !== 4 /* Suspended */ && this.hostLink !== 5 /* Resuming */;
    if (run && !this.sofRunning) {
      this.sofOffset = this.sofFrozen - this.hostFrameIndex();
      this.sofRunning = true;
    } else if (!run && this.sofRunning) {
      this.sofRunning = this.hostFreezeFrames();
    }
  }
  // ---- Packets ------------------------------------------------------------
  // Packets reach the device only while SIE_STATUS shows its connection.
  hostDeviceReachable(devAddr) {
    return this.hostLink === 3 /* Up */ && !this.hostReplugPending && this.device.getAddress() === devAddr;
  }
  // Time the bits of a data field take, including the stuffed bit after six ones.
  hostDataNanos(data, length) {
    let bits = 8 * length;
    let ones = 0;
    for (let i = 0; i < length; i++) {
      const value = data[i];
      for (let bit = 0; bit < 8; bit++) {
        if (value >> bit & 1) {
          ones++;
          if (ones === 6) {
            bits++;
            ones = 0;
          }
        } else {
          ones = 0;
        }
      }
    }
    return bits * 1e3 / 12;
  }
  // Buffer addresses wrap at the end of DPRAM.
  hostReadBuffer(bufferOffset, length) {
    for (let i = 0; i < length; i++) {
      this.hostBuf[i] = this.rpchip.usbDPRAM[bufferOffset + i & HOST_DPRAM_MASK];
    }
  }
  // Finishes the buffer in `slot` (0 or 1): hands it back to software, and for IN
  // copies the received bytes into DPRAM.
  hostCompleteBuffer(bufferControlOffset, slot, isOut, bufferOffset, data, bytes) {
    const shift = slot * USB_BUF1_SHIFT;
    let control = this.rpchip.usbDPRAMView.getUint32(bufferControlOffset, true);
    let half = control >>> shift & 65535;
    half &= ~USB_BUF_CTRL_AVAILABLE;
    if (isOut) {
      half &= ~USB_BUF_CTRL_FULL;
    } else {
      half |= USB_BUF_CTRL_FULL;
      half = half & ~USB_BUF_CTRL_LEN_MASK | bytes & USB_BUF_CTRL_LEN_MASK;
      for (let i = 0; i < bytes; i++) {
        this.rpchip.usbDPRAM[bufferOffset + i & HOST_DPRAM_MASK] = data[i];
      }
    }
    control = control & ~(65535 << shift) | half << shift;
    this.rpchip.usbDPRAMView.setUint32(bufferControlOffset, control, true);
  }
  // A buffer runs once software has made it AVAILABLE, with FULL saying that it holds
  // data: set for OUT, clear for IN.
  hostBufferReady(half, isOut) {
    return (half & USB_BUF_CTRL_AVAILABLE) !== 0 && (half & USB_BUF_CTRL_FULL) !== 0 === isOut;
  }
  hostBufferDone(bit, slot, doubleBuffered) {
    const mask = 1 << bit;
    const half = slot ? mask : 0;
    if (doubleBuffered && this.buffStatus & mask) {
      this.buffSecond |= mask;
      this.buffSecondHalf = this.buffSecondHalf & ~mask | half;
    } else {
      this.buffStatus |= mask;
      this.buffCpuShouldHandle = this.buffCpuShouldHandle & ~mask | half;
    }
    this.buffStatusUpdated();
  }
  hostDPRAMUpdated(offset, value) {
    const available = (value | value >>> USB_BUF1_SHIFT) & USB_BUF_CTRL_AVAILABLE;
    if (offset === HOST_EPX_BUF_CTRL) {
      if (available) {
        this.hostKickEpx();
        this.hostRetryEpxNow();
      }
    } else if (offset >= HOST_INT_EP_CTRL && offset < HOST_INT_EP_BUF_CTRL + 8 * HOST_INT_EP_COUNT) {
      this.hostScheduleIntEp();
    }
  }
  // ---- EPX ----------------------------------------------------------------
  hostScheduleEpx(delayNanos) {
    this.epxState = 2 /* Scheduled */;
    this.epxAlarm.clockAlarm.schedule(delayNanos);
  }
  hostKickEpx() {
    if (this.epxState === 1 /* Waiting */) {
      this.hostScheduleEpx(0);
    }
  }
  // Ends the pause between two attempts of an unanswered transaction.
  hostRetryEpxNow() {
    if (this.epxState === 2 /* Scheduled */ && this.epxTimedOut) {
      this.hostScheduleEpx(0);
    }
  }
  hostEpxFired() {
    if (this.epxState === 2 /* Scheduled */) {
      this.hostStartEpxPacket();
    } else if (this.epxState === 3 /* Flight */) {
      this.hostEndEpxPacket();
    }
  }
  hostStartEpxPacket() {
    if (!(this.mainCtrl & CONTROLLER_EN) || this.hostLink === 4 /* Suspended */) {
      this.hostEndEpx();
      return;
    }
    if (this.hostLink === 2 /* Reset */ || this.hostLink === 5 /* Resuming */) {
      this.epxState = 1 /* Waiting */;
      return;
    }
    const sieCtrl = this.sieCtrl;
    const isSetup = (sieCtrl & SIE_CTRL_SEND_SETUP) !== 0 && !this.epxDataPhase;
    const isOut = (sieCtrl & SIE_CTRL_SEND_DATA) !== 0;
    if (!isSetup && !isOut && !(sieCtrl & SIE_CTRL_RECEIVE_DATA)) {
      this.hostEndEpx();
      return;
    }
    let slot = 0;
    let length = 8;
    let bufferOffset = 0;
    if (!isSetup) {
      const epxCtrl = this.rpchip.usbDPRAMView.getUint32(HOST_EPX_CTRL, true);
      const control = this.rpchip.usbDPRAMView.getUint32(HOST_EPX_BUF_CTRL, true);
      slot = epxCtrl & USB_CTRL_DOUBLE_BUF ? this.epxNextSlot : 0;
      const half = control >>> slot * USB_BUF1_SHIFT & 65535;
      if (!this.hostBufferReady(half, isOut)) {
        this.epxState = 1 /* Waiting */;
        this.epxFollows = false;
        return;
      }
      length = half & USB_BUF_CTRL_LEN_MASK;
      bufferOffset = (epxCtrl & USB_CTRL_BUFFER_ADDRESS_MASK) + slot * USB_BUF1_OFFSET;
    }
    if (this.sofRunning) {
      const offset = this.hostFrameOffset();
      const lead = this.epxFollows && !isOut ? HOST_NEXT_IN_LEAD_NANOS : 0;
      const late = offset + lead > HOST_LATEST_START_NANOS;
      if (offset < HOST_SOF_NANOS - 1 || late) {
        const frame = late ? HOST_FRAME_NANOS : 0;
        this.epxFollows = false;
        this.hostScheduleEpx(frame + HOST_SOF_NANOS - offset);
        return;
      }
    }
    this.epxState = 3 /* Flight */;
    this.epxIsSetup = isSetup;
    this.epxIsOut = isOut || isSetup;
    this.epxSlot = slot;
    this.epxLength = length;
    this.epxBufferOffset = bufferOffset;
    if (this.epxStaleTimeout) {
      this.epxResult = HOST_TIMEOUT;
      this.epxAlarm.clockAlarm.schedule(HOST_IN_TIMEOUT_NANOS);
      return;
    }
    const address = this.addrEndp;
    const devAddr = address & 127;
    const endpoint = address >> 16 & 15;
    const reachable = this.hostDeviceReachable(devAddr);
    const now = this.rpchip.clock.getNanos();
    let result = HOST_TIMEOUT;
    let duration = 0;
    if (this.epxIsOut) {
      let base = this.epxFollows ? HOST_NEXT_PACKET_NANOS : HOST_OUT_NANOS;
      if (isSetup) {
        base = HOST_SETUP_NANOS;
        for (let i = 0; i < 8; i++) {
          this.hostBuf[i] = this.rpchip.usbDPRAM[i];
        }
      } else {
        this.hostReadBuffer(bufferOffset, length);
      }
      duration = base + this.hostDataNanos(this.hostBuf, length);
      if (!reachable) {
        duration = isSetup ? HOST_SETUP_TIMEOUT_NANOS : duration - HOST_OUT_TIMEOUT_EARLY_NANOS;
      } else if (isSetup) {
        result = this.device.handleSetup(this.hostBuf);
      } else {
        result = this.device.handleOut(endpoint, this.hostBuf, length, now + duration);
      }
    } else {
      const base = this.epxFollows ? HOST_NEXT_PACKET_NANOS : HOST_IN_NANOS;
      if (reachable) {
        const end = now + base + length * 2e3 / 3;
        result = this.device.handleIn(endpoint, this.epxData, length, end);
      }
      if (result >= 0) {
        result = Math.min(result, length);
        duration = base + this.hostDataNanos(this.epxData, result);
      } else if (result === HOST_NAK) {
        duration = HOST_IN_NAK_NANOS;
      } else if (result === HOST_STALL) {
        duration = HOST_IN_STALL_NANOS;
      } else {
        duration = HOST_IN_TIMEOUT_NANOS;
      }
    }
    this.epxResult = result;
    const delayFs = this.nakPoll >>> 16 & 1023;
    const spacing = (delayFs + HOST_NAK_OVERHEAD_MICROS) * 1e3;
    this.epxRetryNanos = spacing > duration ? spacing - duration : 0;
    this.epxAlarm.clockAlarm.schedule(duration);
  }
  hostHasRP2350Errors() {
    return this.isRP2350 && (this.mainCtrl & HOST_NDEVICE) !== 0;
  }
  // Reports an unanswered EPX packet. Returns whether that changed any status.
  hostEpxTimeout() {
    let bits = SIE_RX_TIMEOUT;
    if (!this.epxIsSetup && this.isRP2350) {
      bits |= SIE_ENDPOINT_ERROR;
      this.epRxError |= 1;
    }
    const changed = (this.sieStatus & bits) !== bits;
    this.sieStatus |= bits;
    this.sieStatusUpdated();
    return changed;
  }
  hostEndEpxPacket() {
    this.lastPacketNanos = this.rpchip.clock.getNanos();
    if (this.epxStaleTimeout) {
      this.epxStaleTimeout = false;
      this.hostEpxTimeout();
      this.hostScheduleEpx(0);
      return;
    }
    const result = this.epxResult;
    this.epxTimedOut = result === HOST_TIMEOUT;
    if (result === HOST_NAK) {
      this.sieStatus |= SIE_NAK_REC;
      this.sieStatusUpdated();
      if (this.epxStopped) {
        this.hostEndEpx();
      } else {
        this.hostScheduleEpx(this.epxRetryNanos);
      }
      return;
    }
    if (result === HOST_TIMEOUT) {
      this.hostScheduleEpx(this.hostEpxTimeout() ? 0 : HOST_IDLE_RETRY_NANOS);
      return;
    }
    if (result === HOST_STALL) {
      if (!this.epxIsSetup) {
        this.hostCompleteBuffer(
          HOST_EPX_BUF_CTRL,
          this.epxSlot,
          this.epxIsOut,
          this.epxBufferOffset,
          this.epxData,
          0
        );
      }
      this.hostEndEpx();
      this.sieStatus |= SIE_STALL_REC;
      this.sieStatusUpdated();
      return;
    }
    if (this.epxIsOut) {
      this.sieStatus |= SIE_ACK_REC;
    }
    if (this.epxIsSetup) {
      if (this.sieCtrl & (SIE_CTRL_SEND_DATA | SIE_CTRL_RECEIVE_DATA) && !this.epxStopped) {
        this.epxDataPhase = true;
        this.sieStatusUpdated();
        this.hostStartEpxPacket();
      } else {
        this.hostEndEpx();
        this.sieStatus |= SIE_TRANS_COMPLETE;
        this.sieStatusUpdated();
      }
      return;
    }
    const isOut = this.epxIsOut;
    const slot = this.epxSlot;
    const length = this.epxLength;
    const bytes = isOut ? length : result;
    const control = this.rpchip.usbDPRAMView.getUint32(HOST_EPX_BUF_CTRL, true);
    const last = (control >>> slot * USB_BUF1_SHIFT & USB_BUF_CTRL_LAST) !== 0;
    const short = !isOut && bytes < length;
    const done = last || short || !isOut && bytes === 0;
    this.hostCompleteBuffer(
      HOST_EPX_BUF_CTRL,
      slot,
      isOut,
      this.epxBufferOffset,
      this.epxData,
      bytes
    );
    const epxCtrl = this.rpchip.usbDPRAMView.getUint32(HOST_EPX_CTRL, true);
    const doubleBuffered = (epxCtrl & USB_CTRL_DOUBLE_BUF) !== 0;
    if (doubleBuffered) {
      this.epxNextSlot = slot ^ 1;
    }
    const perBuffer = (epxCtrl & USB_CTRL_INTERRUPT_PER_TRANSFER) !== 0;
    const perPair = (epxCtrl & USB_CTRL_INTERRUPT_PER_DOUBLE_BUFFER) !== 0;
    if (perBuffer || perPair && (done || slot === 1)) {
      this.hostBufferDone(0, slot, doubleBuffered);
    }
    if (short && this.isRP2350) {
      this.sieStatus |= SIE_SHORT_PACKET;
    }
    if (done) {
      this.sieStatus |= SIE_TRANS_COMPLETE;
    }
    this.sieStatusUpdated();
    if (done || this.epxStopped) {
      this.hostEndEpx();
    } else {
      this.epxFollows = true;
      this.hostStartEpxPacket();
    }
  }
  // ---- Interrupt endpoints ------------------------------------------------
  // Single-buffered, served once per frame while enabled in INT_EP_CTRL with an
  // available buffer, one after the other following the SOF. TinyUSB uses them for bulk
  // as well. Only a completed buffer is reported: no status for NAK, STALL or timeout.
  hostIntEpArmed(n) {
    if (!(this.intEpCtrl & 1 << n)) {
      return false;
    }
    const endpointControl = this.rpchip.usbDPRAMView.getUint32(
      HOST_INT_EP_CTRL + 8 * (n - 1),
      true
    );
    const bufferControl = this.rpchip.usbDPRAMView.getUint32(
      HOST_INT_EP_BUF_CTRL + 8 * (n - 1),
      true
    );
    const isOut = (this.addrEndpInt[n - 1] & 1 << 25) !== 0;
    return (endpointControl & USB_CTRL_ENABLE) !== 0 && this.hostBufferReady(bufferControl & 65535, isOut);
  }
  hostArmedIntEps() {
    let armed = 0;
    if (this.intEpCtrl) {
      for (let n = 1; n <= HOST_INT_EP_COUNT; n++) {
        if (this.hostIntEpArmed(n)) {
          armed |= 1 << n;
        }
      }
    }
    return armed;
  }
  // Wakes at the start of the next frame if there is an endpoint to serve then.
  hostScheduleIntEp() {
    if (this.intEpScheduled || this.intEpFlight || !(this.mainCtrl & CONTROLLER_EN) || !this.hostArmedIntEps()) {
      return;
    }
    this.intEpScheduled = true;
    this.intEpAlarm.clockAlarm.schedule(HOST_FRAME_NANOS - this.hostFrameOffset() + HOST_SOF_NANOS);
  }
  hostIntEpFired() {
    if (this.intEpFlight) {
      this.intEpFlight = false;
      this.hostEndIntEpPacket();
    } else {
      this.intEpScheduled = false;
      const frame = this.hostFrameIndex();
      const armed = this.hostArmedIntEps();
      this.intEpDue = 0;
      for (let n = 1; n <= HOST_INT_EP_COUNT; n++) {
        const endpointControl = this.rpchip.usbDPRAMView.getUint32(
          HOST_INT_EP_CTRL + 8 * (n - 1),
          true
        );
        const interval = (endpointControl >>> USB_CTRL_HOST_INTERVAL_SHIFT & USB_CTRL_HOST_INTERVAL_MASK) + 1;
        const since = frame - this.intEpPolledFrame[n];
        if (armed & 1 << n && (since >= interval || since < 0)) {
          this.intEpDue |= 1 << n;
          this.intEpPolledFrame[n] = frame;
        }
      }
    }
    for (let n = 1; n <= HOST_INT_EP_COUNT && this.intEpDue; n++) {
      if (this.intEpDue & 1 << n) {
        this.intEpDue &= ~(1 << n);
        if (this.hostStartIntEpPacket(n)) {
          return;
        }
      }
    }
    this.hostScheduleIntEp();
  }
  hostStartIntEpPacket(n) {
    const busy = this.hostLink === 2 /* Reset */ || this.hostLink === 4 /* Suspended */ || this.hostLink === 5 /* Resuming */;
    if (busy || !this.hostIntEpArmed(n)) {
      return false;
    }
    const endpointControl = this.rpchip.usbDPRAMView.getUint32(
      HOST_INT_EP_CTRL + 8 * (n - 1),
      true
    );
    const bufferControl = this.rpchip.usbDPRAMView.getUint32(
      HOST_INT_EP_BUF_CTRL + 8 * (n - 1),
      true
    );
    const address = this.addrEndpInt[n - 1];
    const devAddr = address & 127;
    const endpoint = address >> 16 & 15;
    const isOut = (address & 1 << 25) !== 0;
    const length = bufferControl & USB_BUF_CTRL_LEN_MASK;
    const bufferOffset = endpointControl & USB_CTRL_BUFFER_ADDRESS_MASK;
    const reachable = this.hostDeviceReachable(devAddr);
    const now = this.rpchip.clock.getNanos();
    let result = HOST_TIMEOUT;
    let duration = 0;
    if (isOut) {
      this.hostReadBuffer(bufferOffset, length);
      duration = HOST_OUT_NANOS + this.hostDataNanos(this.hostBuf, length);
      if (reachable) {
        result = this.device.handleOut(endpoint, this.hostBuf, length, now + duration);
      }
    } else {
      duration = HOST_IN_TIMEOUT_NANOS;
      if (reachable) {
        const end = now + HOST_IN_NANOS + length * 2e3 / 3;
        result = this.device.handleIn(endpoint, this.intEpData, length, end);
      }
      if (result >= 0) {
        result = Math.min(result, length);
        duration = HOST_IN_NANOS + this.hostDataNanos(this.intEpData, result);
      }
    }
    this.intEpFlight = true;
    this.intEpNumber = n;
    this.intEpResult = result;
    this.intEpIsOut = isOut;
    this.intEpLength = length;
    this.intEpBufferOffset = bufferOffset;
    this.intEpAlarm.clockAlarm.schedule(duration);
    return true;
  }
  hostEndIntEpPacket() {
    this.lastPacketNanos = this.rpchip.clock.getNanos();
    const result = this.intEpResult;
    if (result < 0) {
      return;
    }
    const n = this.intEpNumber;
    const isOut = this.intEpIsOut;
    if (isOut) {
      this.sieStatus |= SIE_ACK_REC;
      this.sieStatusUpdated();
    }
    this.hostCompleteBuffer(
      HOST_INT_EP_BUF_CTRL + 8 * (n - 1),
      0,
      isOut,
      this.intEpBufferOffset,
      this.intEpData,
      isOut ? this.intEpLength : result
    );
    if (!isOut) {
      const offset = HOST_INT_EP_BUF_CTRL + 8 * (n - 1);
      const control = this.rpchip.usbDPRAMView.getUint32(offset, true);
      this.rpchip.usbDPRAMView.setUint32(offset, control | USB_BUF_CTRL_LAST, true);
    }
    const endpointControl = this.rpchip.usbDPRAMView.getUint32(
      HOST_INT_EP_CTRL + 8 * (n - 1),
      true
    );
    if (endpointControl & USB_CTRL_INTERRUPT_PER_TRANSFER) {
      this.hostBufferDone(2 * n, 0, false);
    }
  }
  transferState(s) {
    this.mainCtrl = s.i32(this.mainCtrl);
    this.intRaw = s.i32(this.intRaw);
    this.intEnable = s.i32(this.intEnable);
    this.intForce = s.i32(this.intForce);
    this.sieStatus = s.i32(this.sieStatus);
    this.buffStatus = s.i32(this.buffStatus);
    this.readDelayMicroseconds = s.i32(this.readDelayMicroseconds);
    this.writeDelayMicroseconds = s.i32(this.writeDelayMicroseconds);
    this.sieCtrl = s.i32(this.sieCtrl);
    this.usbPwr = s.i32(this.usbPwr);
    this.nakPoll = s.i32(this.nakPoll);
    this.sofWr = s.i32(this.sofWr);
    this.intEpCtrl = s.i32(this.intEpCtrl);
    this.addrEndp = s.i32(this.addrEndp);
    s.i32array(this.addrEndpInt, HOST_INT_EP_COUNT);
    this.epRxError = s.i32(this.epRxError);
    this.hostLink = s.i32(this.hostLink);
    this.hostReplugPending = s.bool(this.hostReplugPending);
    this.sofRunning = s.bool(this.sofRunning);
    this.sofAnchorNanos = s.f64(this.sofAnchorNanos);
    this.sofOffset = s.i32(this.sofOffset);
    this.sofFrozen = s.i32(this.sofFrozen);
    this.lastPacketNanos = s.f64(this.lastPacketNanos);
    this.buffSecond = s.i32(this.buffSecond);
    this.buffSecondHalf = s.i32(this.buffSecondHalf);
    this.buffCpuShouldHandle = s.i32(this.buffCpuShouldHandle);
    this.epxState = s.i32(this.epxState);
    this.epxDataPhase = s.bool(this.epxDataPhase);
    this.epxNextSlot = s.i32(this.epxNextSlot);
    this.epxTimedOut = s.bool(this.epxTimedOut);
    this.epxStaleTimeout = s.bool(this.epxStaleTimeout);
    this.epxStopped = s.bool(this.epxStopped);
    this.epxFollows = s.bool(this.epxFollows);
    this.epxResult = s.i32(this.epxResult);
    this.epxIsSetup = s.bool(this.epxIsSetup);
    this.epxIsOut = s.bool(this.epxIsOut);
    this.epxSlot = s.i32(this.epxSlot);
    this.epxLength = s.i32(this.epxLength);
    this.epxBufferOffset = s.i32(this.epxBufferOffset);
    this.epxRetryNanos = s.f64(this.epxRetryNanos);
    s.u8array(this.epxData, MAX_BUFFER_SIZE);
    this.intEpScheduled = s.bool(this.intEpScheduled);
    this.intEpFlight = s.bool(this.intEpFlight);
    this.intEpDue = s.i32(this.intEpDue);
    this.intEpNumber = s.i32(this.intEpNumber);
    this.intEpResult = s.i32(this.intEpResult);
    this.intEpIsOut = s.bool(this.intEpIsOut);
    this.intEpLength = s.i32(this.intEpLength);
    this.intEpBufferOffset = s.i32(this.intEpBufferOffset);
    s.i32array(this.intEpPolledFrame, HOST_INT_EP_COUNT + 1);
    s.u8array(this.intEpData, MAX_BUFFER_SIZE);
    this.warnedOnce = s.i32(this.warnedOnce);
    for (let i = 0; i < ENDPOINT_COUNT; i++) {
      this.endpointReadAlarms[i].transferState(s);
      this.endpointWriteAlarms[i].transferState(s);
    }
  }
};

// src/peripherals/xip_rp2350.ts
var QMI_DIRECT_CSR = 0;
var QMI_DIRECT_TX = 4;
var QMI_DIRECT_RX = 8;
var QMI_M0_TIMING = 12;
var QMI_M0_RFMT = 16;
var QMI_M1_TIMING = 32;
var QMI_M1_RFMT = 36;
var QMI_ATRANS7 = 80;
var QMI_XIP_REG_COUNT = (QMI_ATRANS7 - QMI_M0_TIMING) / 4 + 1;
var FLASH_PAGE_PROGRAM_NANOS = 27e4;
var FLASH_SECTOR_ERASE_NANOS = 365e5;
var FLASH_BLOCK32_ERASE_NANOS = 58e6;
var FLASH_BLOCK64_ERASE_NANOS = 87e6;
var FLASH_CHIP_ERASE_NANOS = 162e8;
var FLASH_CHIP_BYTES = 16 * 1024 * 1024;
var FLASH_WRITE_STATUS_NANOS = 1e7;
function flashEraseSize(cmd) {
  switch (cmd) {
    case 32:
      return 4096;
    case 82:
      return 32768;
    case 216:
      return 65536;
    default:
      return 0;
  }
}
var DIRECT_CSR_RESET = 25165824;
var DIRECT_CSR_BUSY = 1 << 1;
var DIRECT_CSR_TXEMPTY = 1 << 11;
var DIRECT_CSR_TXFULL = 1 << 10;
var DIRECT_CSR_TXLEVEL_LSB = 12;
var DIRECT_CSR_RXEMPTY = 1 << 16;
var DIRECT_CSR_RXFULL = 1 << 17;
var DIRECT_CSR_RXLEVEL_LSB = 18;
var DIRECT_CSR_EN = 1 << 0;
var QMI_NO_COMMAND = -1;
var QMI_IGNORE_FRAME = -2;
var FLASH_SFDP_HEADER = new Uint8Array([
  83,
  70,
  68,
  80,
  10,
  1,
  0,
  255,
  0,
  8,
  1,
  23,
  128,
  0,
  0,
  255
]);
var FLASH_SFDP_TABLE_ADDR = 128;
var FLASH_SFDP_TABLE = new Uint8Array([
  229,
  32,
  249,
  255,
  255,
  255,
  255,
  7,
  68,
  235,
  8,
  107,
  8,
  59,
  66,
  187,
  254,
  255,
  255,
  255,
  255,
  255,
  0,
  0,
  255,
  255,
  68,
  235,
  12,
  32,
  15,
  82,
  16,
  216,
  0,
  0,
  20,
  50,
  1,
  1,
  131,
  227,
  20,
  194,
  233,
  99,
  118,
  51,
  122,
  117,
  122,
  117,
  247,
  162,
  213,
  92,
  57,
  246,
  109,
  255,
  233,
  48,
  248,
  128,
  0,
  0,
  0,
  0,
  0,
  0,
  44,
  0,
  0,
  0,
  0,
  0,
  246,
  244,
  255,
  255,
  15,
  0,
  0,
  0,
  6,
  13,
  68,
  189,
  39,
  237,
  8,
  13
]);
function flashSfdpByte(addr) {
  if (addr < 16) {
    return FLASH_SFDP_HEADER[addr];
  }
  const i = addr - FLASH_SFDP_TABLE_ADDR;
  return i >= 0 && i < 92 ? FLASH_SFDP_TABLE[i] : 255;
}
var QMI_FIFO_DEPTH = 4;
var QMI_START_CYCLES = 4;
var TX_DATA_MASK = 65535;
var TX_IWIDTH_LSB = 16;
var TX_DWIDTH = 1 << 18;
var TX_NOPUSH = 1 << 20;
var TX_RECORD_MASK = 2097151;
var PSRAM_MFID = 13;
var PSRAM_KGD = 93;
var PSRAM_EID = 82;
var QMI_CSR_RW_MASK = 3221225472 | // RXDELAY
1069547520 | // CLKDIV
128 | // AUTO_CS1N
64 | // AUTO_CS0N
8 | // ASSERT_CS1N
4 | // ASSERT_CS0N
1;
var RPXIPQMI = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.directCsr = DIRECT_CSR_RESET;
    this.directCsrEn = false;
    // --- Minimal SPI flash model for direct mode ---
    // Tracks chip-select and interprets each CS-framed byte stream as one SPI
    // transaction; bytes clocked with CS high do not reach the flash. Write-type
    // commands (WREN, erase, program, status write) run at CS deassert, as on a
    // W25Q.
    this.csActive = false;
    /** Wired by RP2350 after construction; reads the SS pad override that the
     * bootrom bitbangs for chip-select (cts2c: no dynamic peripheral lookup). */
    this.ioQspi = null;
    this.cmd = QMI_NO_COMMAND;
    this.addrBytes = new Uint8Array(3);
    this.addrBytesCount = 0;
    this.addr = 0;
    this.progBytes = new Uint8Array(256);
    this.progBytesCount = 0;
    this.readKind = 0 /* None */;
    this.rdidIdx = 0;
    this.readAddr = 0;
    this.dummySkip = 0;
    this.wel = false;
    /** Bytes clocked in the current CS0 frame. The flash acts on most commands at CS
     * deassert, and only if the frame had the right length. */
    this.frameBytes = 0;
    this.txFifo = new Uint32Array(QMI_FIFO_DEPTH);
    this.txFifoHead = 0;
    /** Includes the record being sent, up to the middle of its last byte. */
    this.txFifoCount = 0;
    this.rxFifo = new Uint32Array(QMI_FIFO_DEPTH);
    this.rxFifoHead = 0;
    this.rxFifoCount = 0;
    this.directPhase = 0 /* Idle */;
    /** In sys cycles, see DirectPhase. */
    this.directTime = 0;
    /** The record being sent, the first byte it received, and the clock divider of its byte. */
    this.record = 0;
    this.recordFirstByte = 0;
    this.recordClkdiv = 0;
    /** Status register 1 bits 7:2 (block protect etc.); WIP and WEL are not stored here. */
    this.sr1 = 0;
    /** Status register 2 (bit 1 = QE). Non-volatile on the chip, so a chip reset keeps it.
     * Starts at 0 like a factory W25Q, so the first boot2 run takes its SR-write path. */
    this.sr2 = 0;
    /** Data bytes of the WRITE STATUS (01h / 31h) command in flight. */
    this.statusWriteBytes = new Uint8Array(2);
    this.statusWriteCount = 0;
    /** An AUTO_CS0N frame is open: CS0 stays asserted while BUSY is set. */
    this.flashAutoFrameOpen = false;
    /** M0/M1 TIMING, RFMT, RCMD, WFMT, WCMD and ATRANS0..7, index (offset - 0x0c) / 4. */
    this.xipRegs = new Uint32Array(QMI_XIP_REG_COUNT);
    /** Wired by RP2350: the cache model that turns M0/M1 timing into miss latency. */
    this.xipCache = null;
    /** When set, program/erase/status writes keep the flash's WIP bit set for their
     * typical duration instead of completing at once. */
    this.flashBusyTiming = false;
    this.flashBusyUntilNanos = 0;
    // --- APS6404L-style PSRAM model (CS1, direct mode) ---
    // Only the ID read and the mode/reset commands the SDK-style init code
    // uses are modelled; array accesses go through the XIP window instead.
    this.psramFrameByte = 0;
    this.psramCmd = 0;
    /** A frame is the span in which CS1 stays asserted; the PSRAM resets its command
     * parser when CS1 deasserts. With ASSERT_CS1N that is assert edge to deassert
     * edge. With AUTO_CS1N it is the time BUSY is set, so a run of pushes is one frame. */
    this.psramFrameOpen = false;
    this.cs1WasExplicit = false;
    this.directAlarm = rpchip.clock.createAlarm(this);
    for (let i = 0; i < 2; i++) {
      const base = i * 5;
      this.xipRegs[base] = 1073741828;
      this.xipRegs[base + 1] = 4096;
      this.xipRegs[base + 2] = 40963;
      this.xipRegs[base + 3] = 4096;
      this.xipRegs[base + 4] = 40962;
    }
    for (let i = 0; i < 8; i++) {
      this.xipRegs[10 + i] = 67108864 | (i & 3) << 10;
    }
  }
  /** Chip-select is asserted via QMI ASSERT_CS0N or the IO_QSPI SS output
   * override (OUTOVER=LOW), which is how the bootrom bitbangs CS. */
  csNow() {
    if ((this.directCsr & 4) !== 0) {
      return true;
    }
    return this.ioQspi !== null && (this.ioQspi.readReg(28) >>> 12 & 3) === 2;
  }
  syncCs() {
    const cs = this.csNow();
    if (cs && !this.csActive) {
      this.beginTransaction();
    } else if (!cs && this.csActive) {
      this.endTransaction();
    }
  }
  /** Resets direct mode. The flash and the XIP-mode registers stay as they are. */
  reset() {
    this.directAlarm.cancel();
    this.directPhase = 0 /* Idle */;
    this.txFifoHead = 0;
    this.txFifoCount = 0;
    this.rxFifoHead = 0;
    this.rxFifoCount = 0;
    this.writeDirectCsr(DIRECT_CSR_RESET);
  }
  /** Recomputes the cache model's transfer costs for chip-select `cs`. */
  timingChanged(cs) {
    if (this.xipCache !== null) {
      const base = cs * 5;
      this.xipCache.updateTiming(cs, this.xipRegs[base], this.xipRegs[base + 1]);
    }
  }
  startFlashBusy(nanos) {
    if (this.flashBusyTiming) {
      this.flashBusyUntilNanos = this.rpchip.clock.getNanos() + nanos;
    }
  }
  readUint32(offset) {
    if (offset === QMI_DIRECT_CSR) {
      return (this.directCsr & QMI_CSR_RW_MASK | (this.busy ? DIRECT_CSR_BUSY : 0) | (this.txFifoCount === QMI_FIFO_DEPTH ? DIRECT_CSR_TXFULL : 0) | (this.txFifoCount === 0 ? DIRECT_CSR_TXEMPTY : 0) | this.txFifoCount << DIRECT_CSR_TXLEVEL_LSB | (this.rxFifoCount === 0 ? DIRECT_CSR_RXEMPTY : 0) | (this.rxFifoCount === QMI_FIFO_DEPTH ? DIRECT_CSR_RXFULL : 0) | this.rxFifoCount << DIRECT_CSR_RXLEVEL_LSB) >>> 0;
    }
    if (offset === QMI_DIRECT_RX) {
      return this.readDirectRx();
    }
    if (offset >= QMI_M0_TIMING && offset <= QMI_ATRANS7) {
      return this.xipRegs[offset - QMI_M0_TIMING >>> 2];
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset >= QMI_M0_TIMING && offset <= QMI_ATRANS7) {
      this.xipRegs[offset - QMI_M0_TIMING >>> 2] = value;
      if (offset === QMI_M0_TIMING || offset === QMI_M0_RFMT) {
        this.timingChanged(0);
      } else if (offset === QMI_M1_TIMING || offset === QMI_M1_RFMT) {
        this.timingChanged(1);
      }
      return;
    }
    if (offset === QMI_DIRECT_CSR) {
      this.writeDirectCsr(value);
      return;
    }
    if (offset === QMI_DIRECT_TX) {
      this.writeDirectTx(value);
      return;
    }
    super.writeUint32(offset, value);
  }
  writeDirectCsr(value) {
    const wasEnabled = this.directCsrEn;
    this.directCsr = value & QMI_CSR_RW_MASK;
    this.directCsrEn = !!(value & DIRECT_CSR_EN);
    if (this.directCsrEn !== wasEnabled && this.xipCache !== null) {
      this.xipCache.setDirectMode(this.directCsrEn);
    }
    const explicit = this.cs1Explicit();
    if (explicit !== this.cs1WasExplicit || !(explicit || this.cs1Auto())) {
      this.psramFrameOpen = false;
    }
    this.cs1WasExplicit = explicit;
    if (this.flashAutoFrameOpen && !this.cs0Auto()) {
      this.flashAutoFrameOpen = false;
      this.endTransaction();
    }
    this.syncCs();
    if (this.directCsrEn) {
      this.resumeDirect();
    } else if (this.directPhase === 1 /* FirstByte */ || this.directPhase === 2 /* Pop */ || this.directPhase === 3 /* Sample */) {
      if (this.directPhase !== 3 /* Sample */) this.popTx();
      this.hang("direct mode disabled during a transfer");
    }
  }
  // --- Direct-mode FIFOs and serial interface ---
  /** Pushes a record to the TX FIFO, also while direct mode is off. A full FIFO ignores it. */
  writeDirectTx(value) {
    if (this.txFifoCount === QMI_FIFO_DEPTH) return;
    this.txFifo[(this.txFifoHead + this.txFifoCount) % QMI_FIFO_DEPTH] = value & TX_RECORD_MASK;
    this.txFifoCount++;
    this.resumeDirect();
  }
  /** Takes an entry from the RX FIFO; an empty one returns an old entry. */
  readDirectRx() {
    const value = this.rxFifo[this.rxFifoHead];
    if (this.rxFifoCount > 0) {
      this.rxFifoHead = (this.rxFifoHead + 1) % QMI_FIFO_DEPTH;
      this.rxFifoCount--;
      this.resumeDirect();
    }
    return value;
  }
  /** The records a DMA channel can write at once. */
  get txRequests() {
    return QMI_FIFO_DEPTH - this.txFifoCount;
  }
  /** The entries a DMA channel can read at once. */
  get rxRequests() {
    return this.rxFifoCount;
  }
  get busy() {
    if (this.directPhase !== 0 /* Idle */) return true;
    if (!this.directCsrEn) return false;
    return this.txFifoCount > 0 || this.xipCache !== null && this.xipCache.busyUntil > this.now();
  }
  now() {
    return this.rpchip.core[this.rpchip.currentCore].getCycles();
  }
  /** Starts to send if the interface is idle and nothing holds it back. */
  resumeDirect() {
    if (this.directPhase !== 0 /* Idle */) return;
    const now = this.now();
    let start = now + QMI_START_CYCLES;
    if (this.xipCache !== null && this.xipCache.busyUntil > start) start = this.xipCache.busyUntil;
    this.startRecord(start);
    this.scheduleDirect(now);
  }
  /** Starts to send the next record, if there is one and room for what it receives. */
  startRecord(time) {
    this.directPhase = 0 /* Idle */;
    if (!this.directCsrEn || this.txFifoCount === 0 || this.rxFifoCount === QMI_FIFO_DEPTH) {
      return false;
    }
    this.record = this.txFifo[this.txFifoHead];
    if (this.record & TX_DWIDTH) {
      this.sampleClkdiv();
      this.directPhase = 1 /* FirstByte */;
      this.directTime = time + this.byteCycles();
    } else {
      this.startLastByte(time);
    }
    return true;
  }
  startLastByte(time) {
    this.sampleClkdiv();
    this.directPhase = 2 /* Pop */;
    this.directTime = time + (this.byteCycles() >>> 1);
  }
  sampleClkdiv() {
    this.recordClkdiv = this.directCsr >>> 22 & 255 || 256;
  }
  byteCycles() {
    return (8 >>> (this.record >>> TX_IWIDTH_LSB & 3)) * this.recordClkdiv;
  }
  /** The serial interface's next step is due. */
  fire() {
    const time = this.directTime;
    const halfClock = this.recordClkdiv >>> 1;
    switch (this.directPhase) {
      case 1 /* FirstByte */:
        this.recordFirstByte = this.spiByte(this.record & 255);
        this.startLastByte(time);
        break;
      case 2 /* Pop */:
        this.popTx();
        if ((this.record >>> TX_IWIDTH_LSB & 3) === 3) {
          this.hang("invalid IWIDTH");
          break;
        }
        this.directPhase = 3 /* Sample */;
        this.directTime = time + this.byteCycles() - (this.byteCycles() >>> 1) - halfClock;
        break;
      case 3 /* Sample */:
        this.sampleLastByte();
        this.directPhase = 4 /* End */;
        this.directTime = time + halfClock;
        break;
      case 4 /* End */:
        if (!this.startRecord(time) && this.txFifoCount === 0) this.endAutoFrames();
        break;
    }
    this.scheduleDirect(time);
  }
  scheduleDirect(now) {
    if (this.directPhase === 0 /* Idle */ || this.directPhase === 5 /* Hung */) return;
    this.directAlarm.schedule((this.directTime - now) * 1e9 / this.rpchip.clkSys);
  }
  popTx() {
    this.txFifoHead = (this.txFifoHead + 1) % QMI_FIFO_DEPTH;
    this.txFifoCount--;
    this.rpchip.dma_requestDREQ(50 /* DREQ_XIP_QMITX */, 1);
  }
  sampleLastByte() {
    const data = this.record & TX_DATA_MASK;
    let received = 0;
    if (this.record & TX_DWIDTH) {
      received = this.recordFirstByte | this.spiByte(data >>> 8) << 8;
    } else {
      received = this.spiByte(data & 255);
    }
    if (this.record & TX_NOPUSH) return;
    this.rxFifo[(this.rxFifoHead + this.rxFifoCount) % QMI_FIFO_DEPTH] = received;
    this.rxFifoCount++;
    this.rpchip.dma_requestDREQ(51 /* DREQ_XIP_QMIRX */, 1);
  }
  hang(reason) {
    this.warn(`QMI hangs with BUSY set: ${reason}`);
    this.directPhase = 5 /* Hung */;
    this.directAlarm.cancel();
  }
  /** BUSY goes low, and the chip selects with AUTO_CS0N/AUTO_CS1N go high. */
  endAutoFrames() {
    if (!this.cs1Explicit()) {
      this.psramFrameOpen = false;
    }
    if (this.flashAutoFrameOpen) {
      this.flashAutoFrameOpen = false;
      this.endTransaction();
    }
  }
  beginTransaction() {
    this.csActive = true;
    this.beginFrame();
  }
  beginFrame() {
    this.frameBytes = 0;
    this.cmd = QMI_NO_COMMAND;
    this.readKind = 0 /* None */;
  }
  // Fetch-decode caches key off flash contents but XIP writes bypass
  // writeUint*, so erase/program must invalidate explicitly or executing
  // newly programmed code runs stale decodes. RP2040's impl is a no-op.
  invalidateFlash(base, len) {
    this.rpchip.invalidateFlashDecode(base, len);
  }
  /** Erases the naturally aligned sector or block around this.addr. */
  eraseAtAddr(size) {
    const base = this.addr & ~(size - 1);
    for (let i = base; i < base + size; i++) {
      this.rpchip.flash[i] = 255;
    }
    this.invalidateFlash(base, size);
    this.wel = false;
    this.startFlashBusy(
      size === 4096 ? FLASH_SECTOR_ERASE_NANOS : size === 32768 ? FLASH_BLOCK32_ERASE_NANOS : FLASH_BLOCK64_ERASE_NANOS
    );
  }
  eraseChip() {
    for (let i = 0; i < FLASH_CHIP_BYTES; i++) {
      this.rpchip.flash[i] = 255;
    }
    this.invalidateFlash(0, FLASH_CHIP_BYTES);
    this.wel = false;
    this.startFlashBusy(FLASH_CHIP_ERASE_NANOS);
  }
  /** CS deassert: the flash runs write-type commands now, and only after a frame of exactly
   * the command's length (opcode, plus 3 address bytes for an erase) with WEL set. */
  endTransaction() {
    this.csActive = false;
    const n = this.frameBytes;
    const cmd = this.cmd;
    if (cmd === 6 && n === 1) {
      this.wel = true;
    } else if (cmd === 4 && n === 1) {
      this.wel = false;
    } else if ((cmd === 199 || cmd === 96) && n === 1 && this.wel) {
      this.eraseChip();
    } else if (flashEraseSize(cmd) && n === 4 && this.wel) {
      this.eraseAtAddr(flashEraseSize(cmd));
    } else if (cmd === 2 && n > 4 && this.wel) {
      const pageBase = this.addr & ~255;
      for (let i = 0; i < 256; i++) {
        this.rpchip.flash[pageBase + i] &= this.progBytes[i];
      }
      this.invalidateFlash(pageBase, 256);
      this.wel = false;
      this.startFlashBusy(FLASH_PAGE_PROGRAM_NANOS);
    } else if ((cmd === 1 || cmd === 49) && this.statusWriteCount > 0 && this.wel) {
      if (cmd === 1) {
        this.sr1 = this.statusWriteBytes[0] & 252;
        if (this.statusWriteCount > 1) {
          this.sr2 = this.statusWriteBytes[1];
        }
      } else {
        this.sr2 = this.statusWriteBytes[0];
      }
      this.wel = false;
      this.startFlashBusy(FLASH_WRITE_STATUS_NANOS);
    }
    this.beginFrame();
  }
  statusByte() {
    const wip = this.flashBusyTiming && this.rpchip.clock.getNanos() < this.flashBusyUntilNanos ? 1 : 0;
    return this.sr1 | (this.wel ? 2 : 0) | wip;
  }
  /** CS0 asserted automatically around TX pushes (AUTO_CS0N without ASSERT_CS0N). */
  cs0Auto() {
    const csr = this.directCsr;
    return this.directCsrEn && (csr & 64) !== 0 && (csr & 4) === 0;
  }
  /** CS1 held by ASSERT_CS1N. The flash path is bitbanged by the bootrom, so CS1 is
   * only recognised from the QMI's own ASSERT_CS1N / AUTO_CS1N bits (and only
   * when no CS0 bit is set). */
  cs1Explicit() {
    const csr = this.directCsr;
    return this.directCsrEn && (csr & 68) === 0 && (csr & 8) !== 0;
  }
  /** CS1 asserted automatically around TX pushes (AUTO_CS1N). */
  cs1Auto() {
    const csr = this.directCsr;
    return this.directCsrEn && (csr & 68) === 0 && (csr & 128) !== 0 && (csr & 8) === 0;
  }
  psramByte(byte) {
    const idx = this.psramFrameByte++;
    let reply = 255;
    if (idx === 0) {
      this.psramCmd = byte;
    } else if (this.psramCmd === 159) {
      if (idx === 4) {
        reply = PSRAM_MFID;
      } else if (idx === 5) {
        reply = PSRAM_KGD;
      } else if (idx === 6) {
        reply = PSRAM_EID;
      }
    }
    return reply;
  }
  /** Clocks a byte out to the selected device; returns the byte clocked in. Widths only
   * affect the pads; for flash contents only the clocked bytes matter. */
  spiByte(byte) {
    this.syncCs();
    if (this.cs1Explicit() || this.cs1Auto()) {
      if (!this.psramFrameOpen) {
        this.psramFrameByte = 0;
        this.psramFrameOpen = true;
      }
      return this.psramByte(byte);
    }
    this.psramFrameOpen = false;
    if (this.cs0Auto() && !this.flashAutoFrameOpen) {
      this.flashAutoFrameOpen = true;
      this.beginFrame();
    }
    if (this.csActive || this.flashAutoFrameOpen) {
      return this.flashByte(byte);
    }
    return 255;
  }
  /** One byte clocked within a CS0 frame; returns the byte the flash drives back. */
  flashByte(byte) {
    const idx = this.frameBytes++;
    if (idx === 0) {
      this.cmd = byte;
      this.addrBytesCount = 0;
      this.dummySkip = 0;
      this.readKind = 0 /* None */;
      switch (byte) {
        case 6:
        // WREN
        case 4:
        // WRDI
        case 199:
        // CHIP_ERASE
        case 96:
        // CHIP_ERASE (alternative opcode)
        case 32:
        // SECTOR_ERASE
        case 82:
        // BLOCK_ERASE_32K
        case 216:
        // BLOCK_ERASE_64K
        case 2:
        // PAGE_PROGRAM
        case 3:
          break;
        case 1:
        // WRITE STATUS (SR1, optionally SR2)
        case 49:
          this.statusWriteCount = 0;
          break;
        case 11:
          this.dummySkip = 1;
          break;
        case 90:
          this.dummySkip = 1;
          this.readKind = 4 /* Sfdp */;
          break;
        case 5:
          this.readKind = 1 /* Status */;
          break;
        case 53:
          this.readKind = 2 /* Status2 */;
          break;
        case 159:
          this.readKind = 3 /* ReadId */;
          this.rdidIdx = 0;
          break;
        case 255:
        // continuous read mode reset (bootrom flash_exit_xip)
        case 245:
          this.cmd = QMI_IGNORE_FRAME;
          break;
        default:
          this.warn(`Unsupported flash command 0x${byte.toString(16)}: frame ignored`);
          this.cmd = QMI_IGNORE_FRAME;
          break;
      }
      return 255;
    }
    const cmd = this.cmd;
    if (this.readKind === 1 /* Status */) {
      return this.statusByte();
    }
    if (this.readKind === 2 /* Status2 */) {
      return this.sr2;
    }
    if (this.readKind === 3 /* ReadId */) {
      const slot = this.rdidIdx % 3;
      this.rdidIdx++;
      return slot === 0 ? 239 : slot === 1 ? 64 : 24;
    }
    if (cmd === 1 || cmd === 49) {
      if (this.statusWriteCount < (cmd === 1 ? 2 : 1)) {
        this.statusWriteBytes[this.statusWriteCount++] = byte;
      }
      return 255;
    }
    if (cmd === 3 || cmd === 11 || cmd === 90) {
      if (this.addrBytesCount < 3) {
        this.addrBytes[this.addrBytesCount++] = byte;
        if (this.addrBytesCount === 3) {
          this.readAddr = this.addrBytes[0] << 16 | this.addrBytes[1] << 8 | this.addrBytes[2];
        }
        return 255;
      }
      if (this.dummySkip > 0) {
        this.dummySkip--;
        return 255;
      }
      const at = this.readAddr;
      this.readAddr = at + 1 & 16777215;
      return cmd === 90 ? flashSfdpByte(at) : this.rpchip.flash[at];
    }
    if (cmd === 2 || flashEraseSize(cmd)) {
      if (this.addrBytesCount < 3) {
        this.addrBytes[this.addrBytesCount++] = byte;
        if (this.addrBytesCount === 3) {
          this.addr = this.addrBytes[0] << 16 | this.addrBytes[1] << 8 | this.addrBytes[2];
          for (let i = 0; i < 256; i++) {
            this.progBytes[i] = 255;
          }
          this.progBytesCount = 0;
        }
      } else if (cmd === 2) {
        this.progBytes[this.addr + this.progBytesCount++ & 255] = byte;
      }
    }
    return 255;
  }
  transferState(s) {
    this.directCsr = s.i32(this.directCsr);
    this.directCsrEn = s.bool(this.directCsrEn);
    this.csActive = s.bool(this.csActive);
    this.cmd = s.i32(this.cmd);
    s.u8array(this.addrBytes, 3);
    this.addrBytesCount = s.i32(this.addrBytesCount);
    this.addr = s.i32(this.addr);
    s.u8array(this.progBytes, 256);
    this.progBytesCount = s.i32(this.progBytesCount);
    this.readKind = s.i32(this.readKind);
    this.rdidIdx = s.i32(this.rdidIdx);
    this.readAddr = s.i32(this.readAddr);
    this.dummySkip = s.i32(this.dummySkip);
    this.wel = s.bool(this.wel);
    this.frameBytes = s.i32(this.frameBytes);
    s.u32array(this.txFifo, QMI_FIFO_DEPTH);
    this.txFifoHead = s.i32(this.txFifoHead);
    this.txFifoCount = s.i32(this.txFifoCount);
    s.u32array(this.rxFifo, QMI_FIFO_DEPTH);
    this.rxFifoHead = s.i32(this.rxFifoHead);
    this.rxFifoCount = s.i32(this.rxFifoCount);
    this.directPhase = s.i32(this.directPhase);
    this.directTime = s.i53(this.directTime);
    this.record = s.i32(this.record);
    this.recordFirstByte = s.i32(this.recordFirstByte);
    this.recordClkdiv = s.i32(this.recordClkdiv);
    this.sr1 = s.i32(this.sr1);
    this.sr2 = s.i32(this.sr2);
    s.u8array(this.statusWriteBytes, 2);
    this.statusWriteCount = s.i32(this.statusWriteCount);
    this.flashAutoFrameOpen = s.bool(this.flashAutoFrameOpen);
    this.psramFrameByte = s.i32(this.psramFrameByte);
    this.psramCmd = s.i32(this.psramCmd);
    this.psramFrameOpen = s.bool(this.psramFrameOpen);
    this.cs1WasExplicit = s.bool(this.cs1WasExplicit);
    s.u32array(this.xipRegs, QMI_XIP_REG_COUNT);
    this.flashBusyUntilNanos = s.f64(this.flashBusyUntilNanos);
  }
};

// src/peripherals/xip_aux_rp2350.ts
var AUX_STREAM = 0;
var AUX_QMI_DIRECT_TX = 4;
var AUX_QMI_DIRECT_RX = 8;
var RP2350XIPAux = class extends BasePeripheral {
  constructor(rpchip, name, xipCtrl, xipQmi) {
    super(rpchip, name);
    this.xipCtrl = xipCtrl;
    this.xipQmi = xipQmi;
  }
  readUint32(offset) {
    if (offset === AUX_STREAM) return this.xipCtrl.readStreamFifo();
    if (offset === AUX_QMI_DIRECT_RX) return this.xipQmi.readDirectRx();
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset === AUX_QMI_DIRECT_TX) {
      this.xipQmi.writeDirectTx(value);
      return;
    }
    super.writeUint32(offset, value);
  }
};

// src/peripherals/xip_cache_rp2350.ts
var XIP_CTRL = 0;
var XIP_STAT = 8;
var XIP_CTR_HIT = 12;
var XIP_CTR_ACC = 16;
var XIP_STREAM_ADDR = 20;
var XIP_STREAM_CTR = 24;
var XIP_STREAM_FIFO = 28;
var CTRL_RESET = 131;
var CTRL_RW_MASK = 4095;
var CTRL_EN_SECURE = 1 << 0;
var STAT_ALWAYS_SET = 1 << 0;
var STAT_FIFO_EMPTY = 1 << 1;
var STAT_FIFO_FULL = 1 << 2;
var STREAM_ADDR_MASK = 67108860;
var STREAM_FIFO_WORDS = 2;
var SETS = 1024;
var WAYS = 2;
var LINE_SHIFT = 3;
var TAG_KEY_MASK = 8388607;
var TAG_VALID = 1 << 23;
var TAG_DIRTY = 1 << 24;
var TAG_PINNED = 1 << 25;
var TAG_MATCH_MASK = TAG_KEY_MASK | TAG_VALID;
var ALIAS_MASK = 201326592;
var ALIAS_CACHED = 0;
var CS1_BIT = 16777216;
var TRANSFER_OVERHEAD_CYCLES = 10;
var DATA_TRANSFER_CYCLES = 2;
var STREAM_IDLE_CYCLES = 7;
var STREAM_REFUSED_CYCLES = 4;
var LINE_BYTES = 8;
function saturate32(count) {
  return count > 4294967295 ? 4294967295 : count >>> 0;
}
var WORD_BYTES = 4;
var RP2350XIPCache = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.ctrl = CTRL_RESET;
    // CTR_HIT and CTR_ACC are these plus fastHits, saturated to 32 bits when read.
    this.ctrHit = 0;
    this.ctrAcc = 0;
    /** Hits taken by lookup()'s same-line fast path; they count as hits and accesses. */
    this.fastHits = 0;
    /** Per core, the line (address >>> 3) of its last cached hit or fill, or -1. A tag
     * change resets both, so a repeat access to this line is known to hit. */
    this.lastLine = new Int32Array(2);
    /** Per core, the word (address >>> 2) its last instruction fetch read, or -1: the
     * fetch unit reads 32 bits at a time, so the rest of that word costs no access. */
    this.lastFetchWord = new Int32Array(2);
    this.streamAddr = 0;
    this.streamCtr = 0;
    this.streamFifo = new Uint32Array(STREAM_FIFO_WORDS);
    this.streamFifoHead = 0;
    this.streamFifoLevel = 0;
    this.streamState = 0 /* Idle */;
    /** In sys cycles, see StreamState. */
    this.streamTime = 0;
    /** The QMI is in direct mode and refuses new transfers. */
    this.directMode = false;
    /** The word being read was refused, and reads as 0. */
    this.streamRefused = false;
    /** Tag memory, index way * SETS + set. Survives chip reset, like the silicon. */
    this.tags = new Int32Array(SETS * WAYS);
    /** Random replacement source. */
    this.lfsr = 44257;
    // Per chip-select (0 = flash, 1 = PSRAM) transfer costs in sys cycles, derived from
    // the QMI timing registers by updateTiming().
    this.headerCycles = new Int32Array(2);
    this.cyclesPerByte = new Int32Array(2);
    /** How long a transfer can be continued after its end; -1 = not at all. */
    this.cooldownCycles = new Int32Array(2);
    /** Cost of the data path for a stream word that continues the previous transfer. */
    this.streamChainCycles = new Int32Array(2);
    this.pagebreakMask = new Int32Array(2);
    // The QMI's last transfer, for chaining and for serialising both cores' misses.
    this.qmiBusyUntil = 0;
    this.chainUntil = 0;
    this.chainNextAddr = -1;
    /** End of the last transfer made for a core. */
    this.coreTransferEnd = 0;
    this.streamAlarm = rpchip.clock.createAlarm(this);
    this.forgetLastLines();
    this.lastFetchWord[0] = -1;
    this.lastFetchWord[1] = -1;
    this.updateTiming(0, 1073741828, 4096);
    this.updateTiming(1, 1073741828, 4096);
  }
  /**
   * Ends a streaming read, empties its FIFO, and forgets when the QMI was in use: the cores'
   * cycle counts start again. The cache and its control register stay as they are.
   */
  reset() {
    this.qmiBusyUntil = 0;
    this.chainUntil = 0;
    this.chainNextAddr = -1;
    this.coreTransferEnd = 0;
    this.streamAddr = 0;
    this.streamCtr = 0;
    this.streamFifoHead = 0;
    this.streamFifoLevel = 0;
    this.streamState = 0 /* Idle */;
    this.streamAlarm.cancel();
  }
  readUint32(offset) {
    switch (offset) {
      case XIP_CTRL:
        return this.ctrl;
      case XIP_STAT:
        return STAT_ALWAYS_SET | (this.streamFifoLevel === 0 ? STAT_FIFO_EMPTY : 0) | (this.streamFifoLevel === STREAM_FIFO_WORDS ? STAT_FIFO_FULL : 0);
      case XIP_CTR_HIT:
        return saturate32(this.ctrHit + this.fastHits);
      case XIP_CTR_ACC:
        return saturate32(this.ctrAcc + this.fastHits);
      case XIP_STREAM_ADDR:
        return this.streamAddr;
      case XIP_STREAM_CTR:
        return this.streamCtr;
      case XIP_STREAM_FIFO:
        return this.readStreamFifo();
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case XIP_CTRL:
        this.ctrl = value & CTRL_RW_MASK;
        this.forgetLastLines();
        return;
      case XIP_CTR_HIT:
        this.ctrHit = -this.fastHits;
        return;
      case XIP_CTR_ACC:
        this.ctrAcc = -this.fastHits;
        return;
      case XIP_STREAM_ADDR:
        this.streamAddr = value & STREAM_ADDR_MASK;
        return;
      case XIP_STREAM_CTR:
        this.streamCtr = value & 4194303;
        if (this.streamCtr === 0) {
          this.streamState = 0 /* Idle */;
          this.streamAlarm.cancel();
        } else {
          this.resumeStream();
        }
        return;
    }
    super.writeUint32(offset, value);
  }
  /** End of the QMI's last memory-mapped transfer, in sys cycles. */
  get busyUntil() {
    return this.qmiBusyUntil;
  }
  /** Direct mode takes the QMI over once the transfer in progress is complete. */
  setDirectMode(enabled) {
    this.directMode = enabled;
    this.chainNextAddr = -1;
  }
  /** Takes a word from the stream FIFO. */
  readStreamFifo() {
    const word = this.streamFifo[this.streamFifoHead];
    if (this.streamFifoLevel > 0) {
      this.streamFifoHead = (this.streamFifoHead + 1) % STREAM_FIFO_WORDS;
      this.streamFifoLevel--;
      this.resumeStream();
    }
    return word;
  }
  /** The words a DMA channel can take from the stream FIFO at once. */
  get streamRequests() {
    return this.streamFifoLevel;
  }
  /** Requests the next word if there is one to read and room for it. */
  resumeStream() {
    if (this.streamState !== 0 /* Idle */) return;
    const now = this.rpchip.core[this.rpchip.currentCore].getCycles();
    this.requestStreamWord(now);
    this.advanceStream(now);
  }
  requestStreamWord(time) {
    if (this.streamCtr === 0 || this.streamFifoLevel === STREAM_FIFO_WORDS) return;
    this.streamState = 1 /* Waiting */;
    this.streamTime = time;
    this.yieldStreamToCores();
  }
  yieldStreamToCores() {
    const free = this.coreTransferEnd + STREAM_IDLE_CYCLES;
    if (this.streamTime < free) this.streamTime = free;
  }
  /** Does what the stream reader has to do up to `now`, and sets the alarm for its next step. */
  advanceStream(now) {
    while (this.streamState !== 0 /* Idle */ && this.streamTime <= now) {
      const time = this.streamTime;
      if (this.streamState === 1 /* Waiting */) {
        this.streamState = 2 /* Reading */;
        this.streamRefused = this.directMode;
        if (this.streamRefused) {
          this.streamTime = time + STREAM_REFUSED_CYCLES;
        } else {
          const cs = this.streamAddr & CS1_BIT ? 1 : 0;
          this.streamTime = time + this.transfer(this.streamAddr, WORD_BYTES, time, 0, this.streamChainCycles[cs]);
        }
      } else {
        this.streamState = 0 /* Idle */;
        this.pushStreamWord();
        this.requestStreamWord(time);
      }
    }
    if (this.streamState !== 0 /* Idle */) {
      this.streamAlarm.schedule((this.streamTime - now) * 1e9 / this.rpchip.clkSys);
    }
  }
  pushStreamWord() {
    const tail = (this.streamFifoHead + this.streamFifoLevel) % STREAM_FIFO_WORDS;
    this.streamFifo[tail] = this.streamRefused ? 0 : this.rpchip.readXipWord(this.streamAddr);
    this.streamFifoLevel++;
    this.streamAddr = this.streamAddr + WORD_BYTES & STREAM_ADDR_MASK;
    this.streamCtr--;
    this.rpchip.dma_requestDREQ(49 /* DREQ_XIP_STREAM */, 1);
  }
  /** The stream reader's next step is due. */
  fire() {
    this.advanceStream(this.streamTime);
  }
  /**
   * Recomputes the transfer costs of one chip-select from its QMI M0/M1 TIMING and
   * RFMT registers.
   */
  updateTiming(cs, timing, rfmt) {
    const clkdiv = timing & 255 || 256;
    const dtr = rfmt >>> 28 & 1;
    const prefixBits = rfmt >>> 12 & 1 ? 8 : 0;
    const suffixBits = (rfmt >>> 14 & 3) === 2 ? 8 : 0;
    const dummyBits = (rfmt >>> 16 & 7) * 4;
    const prefixClocks = prefixBits >>> (rfmt >>> 0 & 3);
    const addrClocks = 24 >>> (rfmt >>> 2 & 3) >>> dtr;
    const suffixClocks = suffixBits >>> (rfmt >>> 4 & 3) >>> dtr;
    const dummyClocks = dummyBits >>> (rfmt >>> 6 & 3);
    const dataWidth = rfmt >>> 8 & 3;
    const selectSetup = timing >>> 25 & 1;
    const selectHold = timing >>> 23 & 3;
    const rxDelay = timing >>> 8 & 7;
    this.headerCycles[cs] = (prefixClocks + addrClocks + suffixClocks + dummyClocks) * clkdiv + selectSetup + selectHold + (rxDelay + 1 >>> 1) + TRANSFER_OVERHEAD_CYCLES;
    this.cyclesPerByte[cs] = (8 >>> dataWidth >>> dtr || 1) * clkdiv;
    const pause = 3 + (rxDelay - clkdiv >> 1);
    this.streamChainCycles[cs] = pause > 1 ? pause : 1;
    const cooldown = timing >>> 30 & 3;
    this.cooldownCycles[cs] = cooldown === 0 ? -1 : cooldown * 64;
    const pagebreak = timing >>> 28 & 3;
    this.pagebreakMask[cs] = pagebreak === 0 ? 0 : pagebreak === 1 ? ~255 : pagebreak === 2 ? ~1023 : ~4095;
  }
  /**
   * Looks an XIP access up in the cache. Counts it (cached accesses only, like the
   * silicon), and returns true when it is served from cached data at no extra cost.
   * False means the caller must call miss(). An instruction fetch of the word the
   * core fetched last is already in its fetch buffer.
   */
  lookup(address, core, fetch) {
    if (fetch) {
      const word = address >>> 2;
      if (word === this.lastFetchWord[core]) return true;
      this.lastFetchWord[core] = word;
    }
    const line = address >>> LINE_SHIFT;
    if (line === this.lastLine[core]) {
      this.fastHits++;
      return true;
    }
    if ((address & ALIAS_MASK) !== ALIAS_CACHED || !(this.ctrl & CTRL_EN_SECURE)) {
      return false;
    }
    this.ctrAcc++;
    const key = line & TAG_KEY_MASK | TAG_VALID;
    const set = line & SETS - 1;
    const tags = this.tags;
    if ((tags[set] & TAG_MATCH_MASK) === key || (tags[set + SETS] & TAG_MATCH_MASK) === key) {
      this.ctrHit++;
      this.lastLine[core] = line;
      return true;
    }
    return false;
  }
  /**
   * The cheap part of lookup() for an instruction fetch: true when the fetch reads the
   * same word or the same line as the core's previous cached access, which hits without
   * touching the tags. Leaves all state unchanged when it returns false.
   */
  fetchRepeat(address, core) {
    const word = address >>> 2;
    if (word === this.lastFetchWord[core]) return true;
    if (address >>> LINE_SHIFT === this.lastLine[core]) {
      this.lastFetchWord[core] = word;
      this.fastHits++;
      return true;
    }
    return false;
  }
  forgetLastLines() {
    this.lastLine[0] = -1;
    this.lastLine[1] = -1;
  }
  /**
   * Services an access that lookup() did not hit: allocates a line for a cacheable
   * access (unless the victim is pinned), and returns the sys cycles from `now` until
   * the QMI has delivered the data.
   */
  miss(address, now, write, core, fetch) {
    let bytes = WORD_BYTES;
    if ((address & ALIAS_MASK) === ALIAS_CACHED && this.ctrl & CTRL_EN_SECURE) {
      const set = address >>> LINE_SHIFT & SETS - 1;
      const tags = this.tags;
      let way = 0;
      if (tags[set] & TAG_VALID) {
        if (!(tags[set + SETS] & TAG_VALID)) {
          way = 1;
        } else {
          way = this.nextRandomBit();
        }
      }
      const index = way * SETS + set;
      if (!(tags[index] & TAG_PINNED)) {
        tags[index] = address >>> LINE_SHIFT & TAG_KEY_MASK | TAG_VALID | (write ? TAG_DIRTY : 0);
        bytes = LINE_BYTES;
        this.forgetLastLines();
        this.lastLine[core] = address >>> LINE_SHIFT;
      }
    }
    const streaming = this.streamState !== 0 /* Idle */;
    if (streaming) this.advanceStream(now);
    const dataCycles = fetch ? 0 : DATA_TRANSFER_CYCLES;
    const stall = this.transfer(address & ~(bytes - 1), bytes, now, dataCycles, dataCycles);
    this.coreTransferEnd = now + stall;
    if (streaming && this.streamState === 1 /* Waiting */) {
      this.yieldStreamToCores();
      this.advanceStream(now);
    }
    return stall;
  }
  nextRandomBit() {
    const bit = this.lfsr & 1;
    this.lfsr = this.lfsr >>> 1 ^ -bit & 46080;
    return bit;
  }
  /**
   * One QMI read of `bytes` at `address`; returns the sys cycles from `now` to its end. The
   * data path costs `dataCycles`, or `chainedDataCycles` if it continues the previous transfer.
   */
  transfer(address, bytes, now, dataCycles, chainedDataCycles) {
    const cs = address & CS1_BIT ? 1 : 0;
    const offset = address & 16777215;
    const chainAddr = offset | cs << 24;
    const start = now > this.qmiBusyUntil ? now : this.qmiBusyUntil;
    let cost = bytes * this.cyclesPerByte[cs];
    const pagebreak = this.pagebreakMask[cs];
    const chained = chainAddr === this.chainNextAddr && start <= this.chainUntil && (pagebreak === 0 || (offset & pagebreak) === (offset - 1 & pagebreak));
    if (chained) {
      cost += chainedDataCycles;
    } else {
      cost += this.headerCycles[cs] + dataCycles;
    }
    const end = start + cost;
    this.qmiBusyUntil = end;
    this.chainUntil = end + this.cooldownCycles[cs];
    this.chainNextAddr = chainAddr + bytes;
    return end - now;
  }
  /**
   * A write to the cache maintenance alias (0x18000000..0x1bffffff): addr[2:0]
   * selects the operation (datasheet §4.4.1.1).
   */
  maintenance(address) {
    this.forgetLastLines();
    const op = address & 7;
    const tags = this.tags;
    const setWayIndex = (address >>> 13 & 1) * SETS + (address >>> LINE_SHIFT & SETS - 1);
    switch (op) {
      case 0:
        tags[setWayIndex] = 0;
        break;
      case 1:
        tags[setWayIndex] &= ~TAG_DIRTY;
        break;
      case 2:
      // invalidate by address
      case 3:
      // clean by address
      case 7: {
        const key = address >>> LINE_SHIFT & TAG_KEY_MASK | TAG_VALID;
        const set = address >>> LINE_SHIFT & SETS - 1;
        for (let way = 0; way < WAYS; way++) {
          const index = way * SETS + set;
          if ((tags[index] & TAG_MATCH_MASK) === key) {
            tags[index] = op === 3 ? tags[index] & ~TAG_DIRTY : 0;
          }
        }
        if (op === 7) {
          tags[setWayIndex] = key | TAG_PINNED;
        }
        break;
      }
    }
  }
  transferState(s) {
    this.ctrl = s.i32(this.ctrl);
    this.ctrHit = s.i53(this.ctrHit);
    this.ctrAcc = s.i53(this.ctrAcc);
    this.fastHits = s.i53(this.fastHits);
    s.i32array(this.lastLine, 2);
    s.i32array(this.lastFetchWord, 2);
    this.streamAddr = s.i32(this.streamAddr);
    this.streamCtr = s.i32(this.streamCtr);
    s.u32array(this.streamFifo, STREAM_FIFO_WORDS);
    this.streamFifoHead = s.i32(this.streamFifoHead);
    this.streamFifoLevel = s.i32(this.streamFifoLevel);
    this.streamState = s.i32(this.streamState);
    this.streamTime = s.i53(this.streamTime);
    this.directMode = s.bool(this.directMode);
    this.streamRefused = s.bool(this.streamRefused);
    s.i32array(this.tags, SETS * WAYS);
    this.lfsr = s.i32(this.lfsr);
    s.i32array(this.headerCycles, 2);
    s.i32array(this.cyclesPerByte, 2);
    s.i32array(this.cooldownCycles, 2);
    s.i32array(this.streamChainCycles, 2);
    s.i32array(this.pagebreakMask, 2);
    this.qmiBusyUntil = s.i53(this.qmiBusyUntil);
    this.chainUntil = s.i53(this.chainUntil);
    this.chainNextAddr = s.i32(this.chainNextAddr);
    this.coreTransferEnd = s.i53(this.coreTransferEnd);
  }
};

// src/peripherals/io_qspi_rp2350.ts
var PIN_REGS_BYTES = 64;
var RPIOQSPI = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.regs = new Uint32Array(PIN_REGS_BYTES >>> 2);
    for (let i = 0; i < this.regs.length; i += 2) {
      this.regs[i] = 0;
      this.regs[i + 1] = 31;
    }
  }
  /** Raw stored register value (no side effects), for QMI chip-select tracking. */
  readReg(offset) {
    return offset < PIN_REGS_BYTES ? this.regs[offset >>> 2] : 0;
  }
  readUint32(offset) {
    if (offset < PIN_REGS_BYTES) {
      return this.regs[offset >>> 2];
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    if (offset < PIN_REGS_BYTES) {
      this.regs[offset >>> 2] = value >>> 0;
      return;
    }
    super.writeUint32(offset, value);
  }
  transferState(s) {
    s.u32array(this.regs, PIN_REGS_BYTES >>> 2);
  }
};

// src/utils/bit.ts
function s32(n) {
  return n | 0;
}
function u32(n) {
  return n >>> 0;
}

// src/interpolator.ts
var InterpolatorConfig = class {
  // Explicit no-op constructor: cts2c only synthesizes a `_new()` allocator for a
  // class with a declared constructor — without it, `new InterpolatorConfig()` has
  // nothing to call.
  constructor() {
    this.shift = 0;
    this.maskLSB = 0;
    this.maskMSB = 0;
    this.signed = false;
    this.crossInput = false;
    this.crossResult = false;
    this.addRaw = false;
    this.forceMSB = 0;
    this.blend = false;
    this.clamp = false;
    this.overf0 = false;
    this.overf1 = false;
    this.overf = false;
  }
  // Decodes `value`'s bitfields into `this`. Not a constructor: Interpolator reuses
  // one persistent InterpolatorConfig scratch per ctrl register (ctrl0Config/
  // ctrl1Config) rather than `new`-ing on every update()/writeback()/setBase01() —
  // those run on nearly every register write, so a real `new` would leak per-call
  // in the C build.
  decode(value) {
    this.shift = value >>> 0 & 31;
    this.maskLSB = value >>> 5 & 31;
    this.maskMSB = value >>> 10 & 31;
    this.signed = Boolean(value >>> 15 & 1);
    this.crossInput = Boolean(value >>> 16 & 1);
    this.crossResult = Boolean(value >>> 17 & 1);
    this.addRaw = Boolean(value >>> 18 & 1);
    this.forceMSB = value >>> 19 & 3;
    this.blend = Boolean(value >>> 21 & 1);
    this.clamp = Boolean(value >>> 22 & 1);
    this.overf0 = Boolean(value >>> 23 & 1);
    this.overf1 = Boolean(value >>> 24 & 1);
    this.overf = Boolean(value >>> 25 & 1);
  }
  toUint32() {
    return (this.shift & 31) << 0 | (this.maskLSB & 31) << 5 | (this.maskMSB & 31) << 10 | (Number(this.signed) & 1) << 15 | (Number(this.crossInput) & 1) << 16 | (Number(this.crossResult) & 1) << 17 | (Number(this.addRaw) & 1) << 18 | (this.forceMSB & 3) << 19 | (Number(this.blend) & 1) << 21 | (Number(this.clamp) & 1) << 22 | (Number(this.overf0) & 1) << 23 | (Number(this.overf1) & 1) << 24 | (Number(this.overf) & 1) << 25;
  }
};
var Interpolator = class {
  constructor(index) {
    this.index = index;
    this.accum0 = 0;
    this.accum1 = 0;
    this.base0 = 0;
    this.base1 = 0;
    this.base2 = 0;
    this.ctrl0 = 0;
    this.ctrl1 = 0;
    this.result0 = 0;
    this.result1 = 0;
    this.result2 = 0;
    this.smresult0 = 0;
    this.smresult1 = 0;
    // Reused across update()/writeback()/setBase01() instead of `new InterpolatorConfig(...)`
    // per call — see InterpolatorConfig.decode()'s comment.
    this.ctrl0Config = new InterpolatorConfig();
    this.ctrl1Config = new InterpolatorConfig();
    this.update();
  }
  update() {
    const N = this.index;
    this.ctrl0Config.decode(this.ctrl0);
    this.ctrl1Config.decode(this.ctrl1);
    const ctrl0 = this.ctrl0Config;
    const ctrl1 = this.ctrl1Config;
    const do_clamp = ctrl0.clamp && N == 1;
    const do_blend = ctrl0.blend && N == 0;
    ctrl0.clamp = do_clamp;
    ctrl0.blend = do_blend;
    ctrl1.clamp = false;
    ctrl1.blend = false;
    ctrl1.overf0 = false;
    ctrl1.overf1 = false;
    ctrl1.overf = false;
    const input0 = s32(ctrl0.crossInput ? this.accum1 : this.accum0);
    const input1 = s32(ctrl1.crossInput ? this.accum0 : this.accum1);
    const msbmask0 = ctrl0.maskMSB == 31 ? 4294967295 : (1 << ctrl0.maskMSB + 1) - 1;
    const msbmask1 = ctrl1.maskMSB == 31 ? 4294967295 : (1 << ctrl1.maskMSB + 1) - 1;
    const mask0 = msbmask0 & ~((1 << ctrl0.maskLSB) - 1);
    const mask1 = msbmask1 & ~((1 << ctrl1.maskLSB) - 1);
    const uresult0 = input0 >>> ctrl0.shift & mask0;
    const uresult1 = input1 >>> ctrl1.shift & mask1;
    const overf0 = Boolean(input0 >>> ctrl0.shift & ~msbmask0);
    const overf1 = Boolean(input1 >>> ctrl1.shift & ~msbmask1);
    const overf = overf0 || overf1;
    const sextmask0 = uresult0 & 1 << ctrl0.maskMSB ? -1 << ctrl0.maskMSB : 0;
    const sextmask1 = uresult1 & 1 << ctrl1.maskMSB ? -1 << ctrl1.maskMSB : 0;
    const sresult0 = uresult0 | sextmask0;
    const sresult1 = uresult1 | sextmask1;
    const result0 = ctrl0.signed ? sresult0 : uresult0;
    const result1 = ctrl1.signed ? sresult1 : uresult1;
    const addresult0 = this.base0 + (ctrl0.addRaw ? input0 : result0);
    const addresult1 = this.base1 + (ctrl1.addRaw ? input1 : result1);
    const addresult2 = this.base2 + result0 + (do_blend ? 0 : result1);
    const uclamp0 = u32(result0) < u32(this.base0) ? this.base0 : u32(result0) > u32(this.base1) ? this.base1 : result0;
    const sclamp0 = s32(result0) < s32(this.base0) ? this.base0 : s32(result0) > s32(this.base1) ? this.base1 : result0;
    const clamp0 = ctrl0.signed ? sclamp0 : uclamp0;
    const alpha1 = result1 & 255;
    const ublend1 = u32(this.base0) + (Math.floor(alpha1 * (u32(this.base1) - u32(this.base0)) / 256) | 0);
    const sblend1 = s32(this.base0) + (Math.floor(alpha1 * (s32(this.base1) - s32(this.base0)) / 256) | 0);
    const blend1 = ctrl1.signed ? sblend1 : ublend1;
    this.smresult0 = u32(result0);
    this.smresult1 = u32(result1);
    this.result0 = u32(
      do_blend ? alpha1 : (do_clamp ? clamp0 : addresult0) | ctrl0.forceMSB << 28
    );
    this.result1 = u32((do_blend ? blend1 : addresult1) | ctrl0.forceMSB << 28);
    this.result2 = u32(addresult2);
    ctrl0.overf0 = overf0;
    ctrl0.overf1 = overf1;
    ctrl0.overf = overf;
    this.ctrl0 = ctrl0.toUint32();
    this.ctrl1 = ctrl1.toUint32();
  }
  writeback() {
    this.ctrl0Config.decode(this.ctrl0);
    this.ctrl1Config.decode(this.ctrl1);
    const ctrl0 = this.ctrl0Config;
    const ctrl1 = this.ctrl1Config;
    this.accum0 = u32(ctrl0.crossResult ? this.result1 : this.result0);
    this.accum1 = u32(ctrl1.crossResult ? this.result0 : this.result1);
    this.update();
  }
  setBase01(value) {
    const N = this.index;
    this.ctrl0Config.decode(this.ctrl0);
    this.ctrl1Config.decode(this.ctrl1);
    const ctrl0 = this.ctrl0Config;
    const ctrl1 = this.ctrl1Config;
    const do_blend = ctrl0.blend && N == 0;
    const input0 = value & 65535;
    const input1 = value >>> 16 & 65535;
    const sextmask0 = input0 & 1 << 15 ? -1 << 15 : 0;
    const sextmask1 = input1 & 1 << 15 ? -1 << 15 : 0;
    const base0 = (do_blend ? ctrl1.signed : ctrl0.signed) ? input0 | sextmask0 : input0;
    const base1 = ctrl1.signed ? input1 | sextmask1 : input1;
    this.base0 = u32(base0);
    this.base1 = u32(base1);
    this.update();
  }
  transferState(s) {
    this.accum0 = s.i32(this.accum0);
    this.accum1 = s.i32(this.accum1);
    this.base0 = s.i32(this.base0);
    this.base1 = s.i32(this.base1);
    this.base2 = s.i32(this.base2);
    this.ctrl0 = s.i32(this.ctrl0);
    this.ctrl1 = s.i32(this.ctrl1);
    this.result0 = s.i32(this.result0);
    this.result1 = s.i32(this.result1);
    this.result2 = s.i32(this.result2);
    this.smresult0 = s.i32(this.smresult0);
    this.smresult1 = s.i32(this.smresult1);
  }
};

// src/sio-core.ts
var DIV_UDIVIDEND = 96;
var DIV_UDIVISOR = 100;
var DIV_SDIVIDEND = 104;
var DIV_SDIVISOR = 108;
var DIV_QUOTIENT = 112;
var DIV_REMAINDER = 116;
var DIV_CSR = 120;
var INTERP0_ACCUM0 = 128;
var INTERP0_ACCUM1 = 132;
var INTERP0_BASE0 = 136;
var INTERP0_BASE1 = 140;
var INTERP0_BASE2 = 144;
var INTERP0_POP_LANE0 = 148;
var INTERP0_POP_LANE1 = 152;
var INTERP0_POP_FULL = 156;
var INTERP0_PEEK_LANE0 = 160;
var INTERP0_PEEK_LANE1 = 164;
var INTERP0_PEEK_FULL = 168;
var INTERP0_CTRL_LANE0 = 172;
var INTERP0_CTRL_LANE1 = 176;
var INTERP0_ACCUM0_ADD = 180;
var INTERP0_ACCUM1_ADD = 184;
var INTERP0_BASE_1AND0 = 188;
var INTERP1_ACCUM0 = 192;
var INTERP1_ACCUM1 = 196;
var INTERP1_BASE0 = 200;
var INTERP1_BASE1 = 204;
var INTERP1_BASE2 = 208;
var INTERP1_POP_LANE0 = 212;
var INTERP1_POP_LANE1 = 216;
var INTERP1_POP_FULL = 220;
var INTERP1_PEEK_LANE0 = 224;
var INTERP1_PEEK_LANE1 = 228;
var INTERP1_PEEK_FULL = 232;
var INTERP1_CTRL_LANE0 = 236;
var INTERP1_CTRL_LANE1 = 240;
var INTERP1_ACCUM0_ADD = 244;
var INTERP1_ACCUM1_ADD = 248;
var INTERP1_BASE_1AND0 = 252;
var FIFO_ST_VLD_BITS = 1;
var FIFO_ST_RDY_BITS = 2;
var FIFO_ST_WOF_BITS = 4;
var FIFO_ST_ROE_BITS = 8;
var FIFO_ST = 80;
var FIFO_WR = 84;
var FIFO_RD = 88;
var RPSIOCore = class {
  constructor(rpchip, rxFIFO, txFIFO, sio_interrupt, sio_interrupt_other_core, cpuCore, cpuCoreOther) {
    this.rpchip = rpchip;
    this.rxFIFO = rxFIFO;
    this.txFIFO = txFIFO;
    this.sio_interrupt = sio_interrupt;
    this.sio_interrupt_other_core = sio_interrupt_other_core;
    this.cpuCore = cpuCore;
    this.cpuCoreOther = cpuCoreOther;
    this.divDividend = 0;
    this.divDivisor = 1;
    this.divQuotient = 0;
    this.divRemainder = 0;
    this.divCSR = 0;
    this.interp0 = new Interpolator(0);
    this.interp1 = new Interpolator(1);
    this.ROE = false;
    this.WOF = false;
  }
  readUint32(offset) {
    switch (offset) {
      case DIV_UDIVIDEND:
        return this.divDividend;
      case DIV_SDIVIDEND:
        return this.divDividend;
      case DIV_UDIVISOR:
        return this.divDivisor;
      case DIV_SDIVISOR:
        return this.divDivisor;
      case DIV_QUOTIENT:
        this.divCSR &= ~2;
        return this.divQuotient;
      case DIV_REMAINDER:
        return this.divRemainder;
      case DIV_CSR:
        return this.divCSR;
      case INTERP0_ACCUM0:
        return this.interp0.accum0;
      case INTERP0_ACCUM1:
        return this.interp0.accum1;
      case INTERP0_BASE0:
        return this.interp0.base0;
      case INTERP0_BASE1:
        return this.interp0.base1;
      case INTERP0_BASE2:
        return this.interp0.base2;
      case INTERP0_CTRL_LANE0:
        return this.interp0.ctrl0;
      case INTERP0_CTRL_LANE1:
        return this.interp0.ctrl1;
      case INTERP0_PEEK_LANE0:
        return this.interp0.result0;
      case INTERP0_PEEK_LANE1:
        return this.interp0.result1;
      case INTERP0_PEEK_FULL:
        return this.interp0.result2;
      case INTERP0_POP_LANE0: {
        const value = this.interp0.result0;
        this.interp0.writeback();
        return value;
      }
      case INTERP0_POP_LANE1: {
        const value = this.interp0.result1;
        this.interp0.writeback();
        return value;
      }
      case INTERP0_POP_FULL: {
        const value = this.interp0.result2;
        this.interp0.writeback();
        return value;
      }
      case INTERP0_ACCUM0_ADD:
        return this.interp0.smresult0;
      case INTERP0_ACCUM1_ADD:
        return this.interp0.smresult1;
      case INTERP1_ACCUM0:
        return this.interp1.accum0;
      case INTERP1_ACCUM1:
        return this.interp1.accum1;
      case INTERP1_BASE0:
        return this.interp1.base0;
      case INTERP1_BASE1:
        return this.interp1.base1;
      case INTERP1_BASE2:
        return this.interp1.base2;
      case INTERP1_CTRL_LANE0:
        return this.interp1.ctrl0;
      case INTERP1_CTRL_LANE1:
        return this.interp1.ctrl1;
      case INTERP1_PEEK_LANE0:
        return this.interp1.result0;
      case INTERP1_PEEK_LANE1:
        return this.interp1.result1;
      case INTERP1_PEEK_FULL:
        return this.interp1.result2;
      case INTERP1_POP_LANE0: {
        const value = this.interp1.result0;
        this.interp1.writeback();
        return value;
      }
      case INTERP1_POP_LANE1: {
        const value = this.interp1.result1;
        this.interp1.writeback();
        return value;
      }
      case INTERP1_POP_FULL: {
        const value = this.interp1.result2;
        this.interp1.writeback();
        return value;
      }
      case INTERP1_ACCUM0_ADD:
        return this.interp1.smresult0;
      case INTERP1_ACCUM1_ADD:
        return this.interp1.smresult1;
      case FIFO_ST: {
        let value = 0;
        if (!this.rxFIFO.empty) {
          value |= FIFO_ST_VLD_BITS;
        }
        if (!this.txFIFO.full) {
          value |= FIFO_ST_RDY_BITS;
        }
        if (this.WOF) {
          value |= FIFO_ST_WOF_BITS;
        }
        if (this.ROE) {
          value |= FIFO_ST_ROE_BITS;
        }
        return value;
      }
      case FIFO_RD:
        if (this.rxFIFO.empty) {
          this.ROE = true;
          this.rpchip.setInterruptCore(this.sio_interrupt, true, this.cpuCore);
          return 0;
        }
        return this.rxFIFO.pull();
      default:
        console.warn(`Read from invalid SIO address: ${offset.toString(16)} (${this.cpuCore})`);
        return 4294967295;
    }
  }
  writeUint32(offset, value) {
    switch (offset) {
      case DIV_UDIVIDEND:
        this.divDividend = value;
        this.updateHardwareDivider(false);
        break;
      case DIV_SDIVIDEND:
        this.divDividend = value;
        this.updateHardwareDivider(true);
        break;
      case DIV_UDIVISOR:
        this.divDivisor = value;
        this.updateHardwareDivider(false);
        break;
      case DIV_SDIVISOR:
        this.divDivisor = value;
        this.updateHardwareDivider(true);
        break;
      case DIV_QUOTIENT:
        this.divQuotient = value;
        this.divCSR = 3;
        break;
      case DIV_REMAINDER:
        this.divRemainder = value;
        this.divCSR = 3;
        break;
      case INTERP0_ACCUM0:
        this.interp0.accum0 = value;
        this.interp0.update();
        break;
      case INTERP0_ACCUM1:
        this.interp0.accum1 = value;
        this.interp0.update();
        break;
      case INTERP0_BASE0:
        this.interp0.base0 = value;
        this.interp0.update();
        break;
      case INTERP0_BASE1:
        this.interp0.base1 = value;
        this.interp0.update();
        break;
      case INTERP0_BASE2:
        this.interp0.base2 = value;
        this.interp0.update();
        break;
      case INTERP0_CTRL_LANE0:
        this.interp0.ctrl0 = value;
        this.interp0.update();
        break;
      case INTERP0_CTRL_LANE1:
        this.interp0.ctrl1 = value;
        this.interp0.update();
        break;
      case INTERP0_ACCUM0_ADD:
        this.interp0.accum0 += value;
        this.interp0.update();
        break;
      case INTERP0_ACCUM1_ADD:
        this.interp0.accum1 += value;
        this.interp0.update();
        break;
      case INTERP0_BASE_1AND0:
        this.interp0.setBase01(value);
        break;
      case INTERP1_ACCUM0:
        this.interp1.accum0 = value;
        this.interp1.update();
        break;
      case INTERP1_ACCUM1:
        this.interp1.accum1 = value;
        this.interp1.update();
        break;
      case INTERP1_BASE0:
        this.interp1.base0 = value;
        this.interp1.update();
        break;
      case INTERP1_BASE1:
        this.interp1.base1 = value;
        this.interp1.update();
        break;
      case INTERP1_BASE2:
        this.interp1.base2 = value;
        this.interp1.update();
        break;
      case INTERP1_CTRL_LANE0:
        this.interp1.ctrl0 = value;
        this.interp1.update();
        break;
      case INTERP1_CTRL_LANE1:
        this.interp1.ctrl1 = value;
        this.interp1.update();
        break;
      case INTERP1_ACCUM0_ADD:
        this.interp1.accum0 += value;
        this.interp1.update();
        break;
      case INTERP1_ACCUM1_ADD:
        this.interp1.accum1 += value;
        this.interp1.update();
        break;
      case INTERP1_BASE_1AND0:
        this.interp1.setBase01(value);
        break;
      case FIFO_ST:
        if (value | FIFO_ST_WOF_BITS) {
          this.WOF = false;
        }
        if (value | FIFO_ST_ROE_BITS) {
          this.ROE = false;
        }
        if (!this.WOF && !this.ROE && this.rxFIFO.empty) {
          this.rpchip.setInterruptCore(this.sio_interrupt, false, this.cpuCore);
        }
        break;
      case FIFO_WR:
        if (this.txFIFO.full) {
          this.WOF = true;
          this.rpchip.setInterruptCore(this.sio_interrupt, true, this.cpuCore);
        } else {
          this.txFIFO.push(value);
          this.rpchip.setInterruptCore(this.sio_interrupt_other_core, true, this.cpuCoreOther);
        }
        break;
      default:
        console.warn(
          `Write to invalid SIO address: ${offset.toString(16)}, value=${value.toString(16)} (${this.cpuCore})`
        );
        break;
    }
  }
  /** Quotient and remainder are 32-bit patterns, kept as signed numbers. */
  updateHardwareDivider(signed) {
    const dividend = this.divDividend | 0;
    const divisor = this.divDivisor | 0;
    if (divisor === 0) {
      this.divQuotient = signed && dividend < 0 ? 1 : -1;
      this.divRemainder = dividend;
    } else if (signed && divisor === -1) {
      this.divQuotient = ~dividend + 1 | 0;
      this.divRemainder = 0;
    } else if (signed) {
      this.divQuotient = dividend / divisor | 0;
      this.divRemainder = dividend % divisor | 0;
    } else {
      this.divQuotient = Math.floor((dividend >>> 0) / (divisor >>> 0)) >>> 0 | 0;
      this.divRemainder = (dividend >>> 0) % (divisor >>> 0) | 0;
    }
    this.divCSR = 3;
    this.rpchip.core[this.cpuCore].addCycles(8);
  }
  // The FIFOs are not saved here: they are shared between cores and saved once by the
  // SIO block that owns them.
  transferState(s) {
    this.divDividend = s.i32(this.divDividend);
    this.divDivisor = s.i32(this.divDivisor);
    this.divQuotient = s.i32(this.divQuotient);
    this.divRemainder = s.i32(this.divRemainder);
    this.divCSR = s.i32(this.divCSR);
    this.interp0.transferState(s);
    this.interp1.transferState(s);
    this.ROE = s.bool(this.ROE);
    this.WOF = s.bool(this.WOF);
  }
};

// src/sio_rp2350.ts
var CPUID2 = 0;
var RISCV_SOFTIRQ = 416;
var MTIME_CTRL = 420;
var MTIME = 432;
var MTIMEH = 436;
var MTIMECMP = 440;
var MTIMECMPH = 444;
var MTIME_CTRL_EN = 1 << 0;
var MTIME_CTRL_FULLSPEED = 1 << 1;
var MTIME_FREQUENCY = 1e6;
var MTIME_NANOS_PER_TICK = 1e9 / MTIME_FREQUENCY;
var MTIMECMP_SYNC_CYCLES = 4;
var TWO322 = 4294967296;
var MTIME_MAX_SCHEDULABLE_TICKS = 9007199254740992;
var GPIO_IN = 4;
var GPIO_HI_IN = 8;
var GPIO_OUT = 16;
var GPIO_OUT_SET = 24;
var GPIO_OUT_CLR = 32;
var GPIO_OUT_XOR = 40;
var GPIO_OE = 48;
var GPIO_OE_SET = 56;
var GPIO_OE_CLR = 64;
var GPIO_OE_XOR = 72;
var GPIO_HI_OUT = 20;
var GPIO_HI_OUT_SET = 28;
var GPIO_HI_OUT_CLR = 36;
var GPIO_HI_OUT_XOR = 44;
var GPIO_HI_OE = 52;
var GPIO_HI_OE_SET = 60;
var GPIO_HI_OE_CLR = 68;
var GPIO_HI_OE_XOR = 76;
var GPIO_MASK = 1073741823;
var DOORBELL_OUT_SET = 384;
var DOORBELL_OUT_CLR = 388;
var DOORBELL_IN_SET = 392;
var DOORBELL_IN_CLR = 396;
var DOORBELL_MASK = 255;
var SIO_NS_OFFSET = 131072;
var SIO_NS_END = 131584;
var SPINLOCK_ST = 92;
var SPINLOCK0 = 256;
var SPINLOCK31 = 380;
var MtimecmpAlarmCallback = class {
  constructor(sio, core) {
    this.sio = sio;
    this.core = core;
  }
  fire() {
    this.sio.mtimecmpReached(this.core);
  }
};
var RP2350SIO = class {
  constructor(rpchip, sio_proc0_irq, sio_proc1_irq, sio_mtimecmp_irq = sio_proc0_irq) {
    this.rpchip = rpchip;
    this.sio_proc0_irq = sio_proc0_irq;
    this.sio_proc1_irq = sio_proc1_irq;
    this.sio_mtimecmp_irq = sio_mtimecmp_irq;
    this.gpioValue = 0;
    this.gpioOutputEnable = 0;
    this.gpioHiValue = 0;
    this.gpioHiOutputEnable = 0;
    this.spinLock = 0;
    // mtime: shared free-running 64-bit counter, derived from the simulation clock:
    // mtime = mtimeBaseValue + whole ticks since mtimeBaseNanos (while enabled).
    // mtimecmp/mtimecmph are core-local per the datasheet.
    this.mtimeBaseValue = 0;
    this.mtimeBaseNanos = 0;
    this.mtimeEnabled = true;
    // Length of one mtime tick, in nanoseconds: 1000 at 1 MHz, or 1e9/clkSys
    // when MTIME_CTRL.FULLSPEED runs the timer directly from the system clock.
    this.mtimeNanosPerTick = MTIME_NANOS_PER_TICK;
    this.mtimeCtrl = 13;
    // Uint32 (not number): cts2c infers number[] as int32_t[], so a compare with
    // bit 31 set (or the 0xffffffff reset value) became negative in the C build
    // and made mtimecmp look already-reached — an MTIP interrupt storm.
    this.mtimecmpLow = [4294967295, 4294967295];
    // The datasheet resets mtimecmph to 0xffffffff too; 0 keeps lo-only writes working and
    // the compare value (0xffffffff ticks, ~71 minutes) is just as unreachable in practice.
    this.mtimecmpHigh = [0, 0];
    // RISCV_SOFTIRQ flags (MIP.MSIP) of each core.
    this.softIrq = [false, false];
    // Doorbell IN flags, indexed bank * 2 + core (bank 0 secure, 1 non-secure).
    this.bellIn = [0, 0, 0, 0];
    // Fields rather than constructor locals so transferState() can save each FIFO
    // exactly once: both cores share them (one core's rx is the other's tx).
    this.rxFIFO = new FIFO(8);
    this.txFIFO = new FIFO(8);
    this.sioCore = [
      new RPSIOCore(rpchip, this.rxFIFO, this.txFIFO, sio_proc0_irq, sio_proc1_irq, 0, 1),
      new RPSIOCore(rpchip, this.txFIFO, this.rxFIFO, sio_proc1_irq, sio_proc0_irq, 1, 0)
    ];
    this.mtimecmpAlarm0 = rpchip.clock.createAlarm(new MtimecmpAlarmCallback(this, 0));
    this.mtimecmpAlarm1 = rpchip.clock.createAlarm(new MtimecmpAlarmCallback(this, 1));
  }
  transferState(s) {
    this.gpioValue = s.i32(this.gpioValue);
    this.gpioOutputEnable = s.i32(this.gpioOutputEnable);
    this.gpioHiValue = s.i32(this.gpioHiValue);
    this.gpioHiOutputEnable = s.i32(this.gpioHiOutputEnable);
    this.spinLock = s.i32(this.spinLock);
    this.sioCore[0].transferState(s);
    this.sioCore[1].transferState(s);
    this.rxFIFO.transferState(s);
    this.txFIFO.transferState(s);
    this.softIrq[0] = s.bool(this.softIrq[0]);
    this.softIrq[1] = s.bool(this.softIrq[1]);
    for (let i = 0; i < 4; i++) {
      this.bellIn[i] = s.u32(this.bellIn[i]);
    }
    this.mtimeBaseValue = s.f64(this.mtimeBaseValue);
    this.mtimeBaseNanos = s.f64(this.mtimeBaseNanos);
    this.mtimeEnabled = s.bool(this.mtimeEnabled);
    this.mtimeNanosPerTick = s.f64(this.mtimeNanosPerTick);
    this.mtimeCtrl = s.i32(this.mtimeCtrl);
    this.mtimecmpLow[0] = s.u32(this.mtimecmpLow[0]);
    this.mtimecmpLow[1] = s.u32(this.mtimecmpLow[1]);
    this.mtimecmpHigh[0] = s.u32(this.mtimecmpHigh[0]);
    this.mtimecmpHigh[1] = s.u32(this.mtimecmpHigh[1]);
  }
  mtimecmpAlarm(cpuCore) {
    return cpuCore === 0 ? this.mtimecmpAlarm0 : this.mtimecmpAlarm1;
  }
  mtimeNow() {
    if (!this.mtimeEnabled) {
      return this.mtimeBaseValue;
    }
    const elapsed = this.rpchip.clock.nanos - this.mtimeBaseNanos;
    return this.mtimeBaseValue + Math.floor(elapsed / this.mtimeNanosPerTick);
  }
  setMtime(value) {
    this.mtimeBaseValue = value;
    this.mtimeBaseNanos = this.rpchip.clock.nanos;
    this.updateMtimecmp(0);
    this.updateMtimecmp(1);
  }
  mtimecmpValue(cpuCore) {
    return (this.mtimecmpHigh[cpuCore] >>> 0) * TWO322 + (this.mtimecmpLow[cpuCore] >>> 0);
  }
  /** Alarm callback: mtime has reached this core's mtimecmp. */
  mtimecmpReached(cpuCore) {
    this.rpchip.setInterruptCore(this.sio_mtimecmp_irq, true, cpuCore);
    this.rpchip.core[cpuCore].setTimerInterrupt(true);
  }
  /** Re-evaluates the level-sensitive mtime >= mtimecmp condition for a core and
   * schedules the crossing. Called whenever mtime, mtimecmp or MTIME_CTRL change
   * (writing mtimecmp is how firmware acknowledges and reschedules the tick). */
  updateMtimecmp(cpuCore) {
    const alarm = this.mtimecmpAlarm(cpuCore);
    alarm.cancel();
    const compare = this.mtimecmpValue(cpuCore);
    const reached = this.mtimeNow() >= compare;
    this.rpchip.setInterruptCore(this.sio_mtimecmp_irq, reached, cpuCore);
    this.rpchip.core[cpuCore].setTimerInterrupt(reached);
    if (!reached && this.mtimeEnabled && compare - this.mtimeBaseValue < MTIME_MAX_SCHEDULABLE_TICKS) {
      const sinceBase = this.rpchip.clock.nanos - this.mtimeBaseNanos;
      const delta = (compare - this.mtimeBaseValue) * this.mtimeNanosPerTick - sinceBase;
      alarm.schedule(delta + MTIMECMP_SYNC_CYCLES * 1e9 / this.rpchip.clkSys);
    }
  }
  updateDoorbellIrq(bank, cpuCore) {
    const irq = bank === 0 ? 26 /* SIO_IRQ_BELL */ : 28 /* SIO_IRQ_BELL_NS */;
    this.rpchip.setInterruptCore(irq, this.bellIn[bank * 2 + cpuCore] !== 0, cpuCore);
  }
  /** Returns the doorbell register value, or -1 when offset is not a doorbell register. */
  readDoorbell(offset, cpuCore, bank) {
    switch (offset) {
      case DOORBELL_OUT_SET:
      case DOORBELL_OUT_CLR:
        return this.bellIn[bank * 2 + (1 - cpuCore)];
      case DOORBELL_IN_SET:
      case DOORBELL_IN_CLR:
        return this.bellIn[bank * 2 + cpuCore];
    }
    return -1;
  }
  writeDoorbell(offset, value, cpuCore, bank) {
    const bits = value & DOORBELL_MASK;
    let target = cpuCore;
    switch (offset) {
      case DOORBELL_OUT_SET:
        target = 1 - cpuCore;
        this.bellIn[bank * 2 + target] |= bits;
        break;
      case DOORBELL_OUT_CLR:
        target = 1 - cpuCore;
        this.bellIn[bank * 2 + target] &= ~bits;
        break;
      case DOORBELL_IN_SET:
        this.bellIn[bank * 2 + target] |= bits;
        break;
      case DOORBELL_IN_CLR:
        this.bellIn[bank * 2 + target] &= ~bits;
        break;
      default:
        return false;
    }
    this.updateDoorbellIrq(bank, target);
    return true;
  }
  readUint32(offset, cpuCore) {
    if (offset >= SIO_NS_OFFSET && offset < SIO_NS_END) {
      const nsValue = this.readDoorbell(offset - SIO_NS_OFFSET, cpuCore, 1);
      return nsValue < 0 ? 0 : nsValue;
    }
    const bellValue = this.readDoorbell(offset, cpuCore, 0);
    if (bellValue >= 0) {
      return bellValue;
    }
    if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
      const bitIndexMask = 1 << (offset - SPINLOCK0) / 4;
      if (this.spinLock & bitIndexMask) {
        return 0;
      } else {
        this.spinLock |= bitIndexMask;
        return bitIndexMask;
      }
    }
    switch (offset) {
      case GPIO_IN:
        return this.rpchip.gpioValues(0);
      case GPIO_HI_IN: {
        const { qspi } = this.rpchip;
        let result = 0;
        for (let qspiIndex = 0; qspiIndex < qspi.length; qspiIndex++) {
          if (qspi[qspiIndex].inputValue) {
            result |= 1 << qspiIndex;
          }
        }
        result <<= 26;
        result |= this.rpchip.gpioValues(32);
        return result;
      }
      case GPIO_OUT:
        return this.gpioValue;
      case GPIO_OE:
        return this.gpioOutputEnable;
      case GPIO_HI_OUT:
        return this.gpioHiValue;
      case GPIO_HI_OE:
        return this.gpioHiOutputEnable;
      case GPIO_OUT_SET:
      case GPIO_OUT_CLR:
      case GPIO_OUT_XOR:
      case GPIO_OE_SET:
      case GPIO_OE_CLR:
      case GPIO_OE_XOR:
      case GPIO_HI_OUT_SET:
      case GPIO_HI_OUT_CLR:
      case GPIO_HI_OUT_XOR:
      case GPIO_HI_OE_SET:
      case GPIO_HI_OE_CLR:
      case GPIO_HI_OE_XOR:
        return 0;
      // TODO verify with silicone
      case CPUID2:
        return cpuCore;
      case SPINLOCK_ST:
        return this.spinLock;
      case RISCV_SOFTIRQ:
        return (this.softIrq[0] ? 257 : 0) | (this.softIrq[1] ? 514 : 0);
      case MTIME_CTRL:
        return this.mtimeCtrl;
      case MTIME:
        return Math.floor(this.mtimeNow()) % TWO322 >>> 0;
      case MTIMEH:
        return Math.floor(this.mtimeNow() / TWO322) >>> 0;
      case MTIMECMP:
        return this.mtimecmpLow[cpuCore];
      case MTIMECMPH:
        return this.mtimecmpHigh[cpuCore];
    }
    return this.sioCore[cpuCore].readUint32(offset);
  }
  writeUint32(offset, value, cpuCore) {
    if (offset >= SIO_NS_OFFSET && offset < SIO_NS_END) {
      this.writeDoorbell(offset - SIO_NS_OFFSET, value, cpuCore, 1);
      return;
    }
    if (this.writeDoorbell(offset, value, cpuCore, 0)) {
      return;
    }
    if (offset >= SPINLOCK0 && offset <= SPINLOCK31) {
      const bitIndexMask = ~(1 << (offset - SPINLOCK0) / 4);
      this.spinLock &= bitIndexMask;
      return;
    }
    const prevGpioValue = this.gpioValue;
    const prevGpioOutputEnable = this.gpioOutputEnable;
    const prevGpioHiValue = this.gpioHiValue;
    const prevGpioHiOutputEnable = this.gpioHiOutputEnable;
    switch (offset) {
      case GPIO_OUT:
        this.gpioValue = value & GPIO_MASK;
        break;
      case GPIO_OUT_SET:
        this.gpioValue |= value & GPIO_MASK;
        break;
      case GPIO_OUT_CLR:
        this.gpioValue &= ~value;
        break;
      case GPIO_OUT_XOR:
        this.gpioValue ^= value & GPIO_MASK;
        break;
      case GPIO_OE:
        this.gpioOutputEnable = value & GPIO_MASK;
        break;
      case GPIO_OE_SET:
        this.gpioOutputEnable |= value & GPIO_MASK;
        break;
      case GPIO_OE_CLR:
        this.gpioOutputEnable &= ~value;
        break;
      case GPIO_OE_XOR:
        this.gpioOutputEnable ^= value & GPIO_MASK;
        break;
      case GPIO_HI_OUT:
        this.gpioHiValue = value & GPIO_MASK;
        break;
      case GPIO_HI_OUT_SET:
        this.gpioHiValue |= value & GPIO_MASK;
        break;
      case GPIO_HI_OUT_CLR:
        this.gpioHiValue &= ~value;
        break;
      case GPIO_HI_OUT_XOR:
        this.gpioHiValue ^= value & GPIO_MASK;
        break;
      case GPIO_HI_OE:
        this.gpioHiOutputEnable = value & GPIO_MASK;
        break;
      case GPIO_HI_OE_SET:
        this.gpioHiOutputEnable |= value & GPIO_MASK;
        break;
      case GPIO_HI_OE_CLR:
        this.gpioHiOutputEnable &= ~value;
        break;
      case GPIO_HI_OE_XOR:
        this.gpioHiOutputEnable ^= value & GPIO_MASK;
        break;
      case RISCV_SOFTIRQ: {
        for (let core = 0; core < 2; core++) {
          if (value & 256 << core) this.softIrq[core] = false;
          if (value & 1 << core) this.softIrq[core] = true;
          this.rpchip.core[core].setSoftwareInterrupt(this.softIrq[core]);
        }
        break;
      }
      case MTIME_CTRL: {
        const timingMask = MTIME_CTRL_EN | MTIME_CTRL_FULLSPEED;
        const timingChanged = (value & timingMask) !== (this.mtimeCtrl & timingMask);
        this.mtimeCtrl = value;
        if (!timingChanged) {
          break;
        }
        const enable = !!(value & MTIME_CTRL_EN);
        this.mtimeBaseValue = this.mtimeNow();
        this.mtimeBaseNanos = this.rpchip.clock.nanos;
        this.mtimeEnabled = enable;
        this.mtimeNanosPerTick = value & MTIME_CTRL_FULLSPEED ? 1e9 / this.rpchip.clkSys : MTIME_NANOS_PER_TICK;
        this.updateMtimecmp(0);
        this.updateMtimecmp(1);
        break;
      }
      case MTIME:
        this.setMtime(Math.floor(this.mtimeNow() / TWO322) * TWO322 + (value >>> 0));
        break;
      case MTIMEH:
        this.setMtime((value >>> 0) * TWO322 + Math.floor(this.mtimeNow()) % TWO322);
        break;
      case MTIMECMPH:
        this.mtimecmpHigh[cpuCore] = value >>> 0;
        this.updateMtimecmp(cpuCore);
        break;
      case MTIMECMP:
        this.mtimecmpLow[cpuCore] = value >>> 0;
        this.updateMtimecmp(cpuCore);
        break;
      default:
        this.sioCore[cpuCore].writeUint32(offset, value);
    }
    let pinsToUpdate = this.gpioValue ^ prevGpioValue | this.gpioOutputEnable ^ prevGpioOutputEnable;
    const { gpio } = this.rpchip;
    if (pinsToUpdate) {
      for (let gpioIndex = 0; gpioIndex < 32; gpioIndex++) {
        if (pinsToUpdate & 1 << gpioIndex) {
          gpio[gpioIndex].checkForUpdates();
        }
      }
    }
    pinsToUpdate = this.gpioHiValue ^ prevGpioHiValue | this.gpioHiOutputEnable ^ prevGpioHiOutputEnable;
    if (pinsToUpdate) {
      for (let gpioIndex = 32; gpioIndex < gpio.length; gpioIndex++) {
        if (pinsToUpdate & 1 << gpioIndex - 32) {
          gpio[gpioIndex].checkForUpdates();
        }
      }
    }
  }
  getPinValue(index) {
    if (index < 32) {
      return !!(this.gpioValue & 1 << index);
    } else if (index < 48) {
      return !!(this.gpioHiValue & 1 << index - 32);
    }
    return false;
  }
  getOutputEnabled(index) {
    if (index < 32) {
      return !!(this.gpioOutputEnable & 1 << index);
    } else if (index < 48) {
      return !!(this.gpioHiOutputEnable & 1 << index - 32);
    }
    return false;
  }
};

// src/peripherals/watchdog.ts
var CTRL2 = 0;
var LOAD = 4;
var REASON = 8;
var SCRATCH0 = 12;
var SCRATCH1 = 16;
var SCRATCH2 = 20;
var SCRATCH3 = 24;
var SCRATCH4 = 28;
var SCRATCH5 = 32;
var SCRATCH6 = 36;
var SCRATCH7 = 40;
var TICK = 44;
var TRIGGER = 1 << 31;
var ENABLE2 = 1 << 30;
var PAUSE_DBG1 = 1 << 26;
var PAUSE_DBG0 = 1 << 25;
var PAUSE_JTAG = 1 << 24;
var TIME_MASK = 16777215;
var TIME_SHIFT = 0;
var LOAD_MASK = 16777215;
var LOAD_SHIFT = 0;
var FORCE = 1 << 1;
var TIMER4 = 1 << 0;
var RUNNING = 1 << 10;
var TICK_ENABLE = 1 << 9;
var TICK_FREQUENCY = 2e6;
var RPWatchdog = class extends BasePeripheral {
  // User provided
  constructor(rpchip, name) {
    super(rpchip, name);
    this.scratchData = new Uint32Array(8);
    this.enable = false;
    this.tickEnable = true;
    this.reason = 0;
    this.pauseDbg0 = true;
    this.pauseDbg1 = true;
    this.pauseJtag = true;
    /** Called when the watchdog triggers - override with your own soft reset implementation */
    this.onWatchdogTrigger = () => {
      this.rpchip.logger.warn(this.name, "Watchdog triggered, but no reset handler provided");
    };
    this.timer = new Timer32("RPWatchdog_timer", rpchip.clock, TICK_FREQUENCY);
    this.timer.mode = 1 /* Decrement */;
    this.timer.enable = false;
    this.timer.top = TIME_MASK;
    this.alarm = new Timer32PeriodicAlarm("RPWatchdog_alarm", this.timer, this);
    this.alarm.target = 0;
    this.alarm.enable = false;
  }
  fire() {
    this.reason = TIMER4;
    this.onWatchdogTrigger?.();
  }
  /**
   * Resets CTRL/LOAD/TICK/REASON, but leaves `scratchData` untouched: per the
   * datasheet (§12.9.5), scratch survives a watchdog-triggered reset — only a
   * POWMAN chip-level reset or `rst_n_run` clears it — since the bootrom's
   * vectored-boot info must survive exactly the reset the watchdog caused.
   */
  reset() {
    this.enable = false;
    this.tickEnable = true;
    this.reason = 0;
    this.pauseDbg0 = true;
    this.pauseDbg1 = true;
    this.pauseJtag = true;
    this.timer.enable = false;
    this.timer.set(0);
    this.alarm.enable = false;
  }
  /** The reset the watchdog itself causes: like reset(), but REASON keeps the cause, so
   * firmware can tell a watchdog reboot (watchdog_caused_reboot()) from a power-on. */
  resetAfterTrigger() {
    const reason = this.reason;
    this.reset();
    this.reason = reason;
  }
  readUint32(offset) {
    switch (offset) {
      case CTRL2:
        return (this.timer.enable ? ENABLE2 : 0) | (this.pauseDbg0 ? PAUSE_DBG0 : 0) | (this.pauseDbg1 ? PAUSE_DBG1 : 0) | (this.pauseJtag ? PAUSE_JTAG : 0) | (this.timer.counter & TIME_MASK) << TIME_SHIFT;
      case REASON:
        return this.reason;
      case SCRATCH0:
      case SCRATCH1:
      case SCRATCH2:
      case SCRATCH3:
      case SCRATCH4:
      case SCRATCH5:
      case SCRATCH6:
      case SCRATCH7:
        return this.scratchData[offset - SCRATCH0 >> 2];
      case TICK:
        return this.tickEnable ? RUNNING | TICK_ENABLE : 0;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case CTRL2:
        if (value & TRIGGER) {
          this.reason = FORCE;
          this.onWatchdogTrigger?.();
        }
        this.enable = !!(value & ENABLE2);
        this.timer.enable = this.enable && this.tickEnable;
        this.alarm.enable = this.enable && this.tickEnable;
        this.pauseDbg0 = !!(value & PAUSE_DBG0);
        this.pauseDbg1 = !!(value & PAUSE_DBG1);
        this.pauseJtag = !!(value & PAUSE_JTAG);
        break;
      case LOAD:
        this.timer.set(value >>> LOAD_SHIFT & LOAD_MASK);
        break;
      case SCRATCH0:
      case SCRATCH1:
      case SCRATCH2:
      case SCRATCH3:
      case SCRATCH4:
      case SCRATCH5:
      case SCRATCH6:
      case SCRATCH7:
        this.scratchData[offset - SCRATCH0 >> 2] = value;
        break;
      case TICK:
        this.tickEnable = !!(value & TICK_ENABLE);
        this.timer.enable = this.enable && this.tickEnable;
        this.alarm.enable = this.enable && this.tickEnable;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.timer.transferState(s);
    this.alarm.transferState(s);
    s.u32array(this.scratchData, 8);
    this.enable = s.bool(this.enable);
    this.tickEnable = s.bool(this.tickEnable);
    this.reason = s.i32(this.reason);
    this.pauseDbg0 = s.bool(this.pauseDbg0);
    this.pauseDbg1 = s.bool(this.pauseDbg1);
    this.pauseJtag = s.bool(this.pauseJtag);
  }
};

// instead:4
var formatTime = () => "";

// src/utils/logging.ts
var ConsoleLogger = class {
  constructor(currentLogLevel, throwOnError = true) {
    this.currentLogLevel = currentLogLevel;
    this.throwOnError = throwOnError;
  }
  aboveLogLevel(logLevel) {
    return logLevel >= this.currentLogLevel ? true : false;
  }
  formatMessage(componentName, message) {
    const currentTime = formatTime(/* @__PURE__ */ new Date());
    return `${currentTime} [${componentName}] ${message}`;
  }
  debug(componetName, message) {
    if (this.aboveLogLevel(0 /* Debug */)) {
      console.debug(this.formatMessage(componetName, message));
    }
  }
  warn(componetName, message) {
    if (this.aboveLogLevel(2 /* Warn */)) {
      console.warn(this.formatMessage(componetName, message));
    }
  }
  error(componentName, message) {
    if (this.aboveLogLevel(3 /* Error */)) {
      console.error(this.formatMessage(componentName, message));
      if (this.throwOnError) {
        throw new Error(`[${componentName}] ${message}`);
      }
    }
  }
  info(componentName, message) {
    if (this.aboveLogLevel(1 /* Info */)) {
      console.info(this.formatMessage(componentName, message));
    }
  }
};

// instead:1
var CortexM33Core = class {
  cycles = 0;
  waiting = false;
  interruptNMIMask = 0;
  pendingFault = -1;
  secure = true;
  mul64Scratch = { hi: 0, lo: 0 };
  constructor(chip, label, index) {
    Object.assign(this, { chip, label, coreIndex: index });
  }
  ppb() {
    return this.chip.ppb.coreState[this.coreIndex];
  }
  getCycles() {
    return this.cycles;
  }
  addCycles() {
  }
  setInterrupt() {
  }
  setTimerInterrupt() {
  }
  setSoftwareInterrupt() {
  }
  setOtherCore() {
  }
  reset() {
  }
};
var Fault = { UsageFault: 0, MemManage: 1, BusFault: 2, Nmi: 3 };
var NO_DCP_REG = 16;

// src/peripherals/ppb_rp2350.ts
var NVIC_BASE = 57600;
var SYSTICK_BASE = 57344;
var DWT_CTRL = 4096;
var DWT_CYCCNT = 4100;
var DCB_DEMCR = 60924;
var DWT_CTRL_FOUR_COMPARATORS = 1073741824;
var DWT_CTRL_RW_MASK = 16719871;
var DWT_CTRL_CYCCNTENA = 1 << 0;
var DWT_CTRL_POSTINIT = 15 << 5;
var DWT_CTRL_PCSAMPLENA = 1 << 12;
var DWT_CTRL_CYCEVTENA = 1 << 22;
var DEMCR_SDME = 1 << 20;
var DEMCR_TRCENA = 1 << 24;
var DEMCR_RW_MASK = 17764337;
var SCB_CPUID = 60672;
var SCB_ICSR = 60676;
var SCB_VTOR = 60680;
var SCB_AIRCR = 60684;
var SCB_SCR = 60688;
var SCB_CCR = 60692;
var SCB_SHPR2 = 60700;
var SCB_SHPR3 = 60704;
var SCB_SHCSR = 60708;
var SCB_CFSR = 60712;
var SCB_HFSR = 60716;
var SCB_CPACR = 60808;
var MPU_TYPE = 60816;
var MPU_CTRL = 60820;
var MPU_RNR = 60824;
var MPU_RBAR = 60828;
var MPU_RLAR = 60832;
var MPU_RBAR_A1 = 60836;
var MPU_RLAR_A3 = 60856;
var MPU_MAIR0 = 60864;
var MPU_MAIR1 = 60868;
function mpuAlias(offset, rnr) {
  if (offset < MPU_RBAR_A1 || offset > MPU_RLAR_A3) return -1;
  const n = (offset - MPU_RBAR_A1 >> 3) + 1;
  const region = (rnr & 7 & ~3) + n;
  const isRlar = (offset - MPU_RBAR_A1 & 4) !== 0 ? 1 : 0;
  return region << 1 | isRlar;
}
var SAU_CTRL = 60880;
var SAU_TYPE = 60884;
var SAU_RNR = 60888;
var SAU_RBAR = 60892;
var SAU_RLAR = 60896;
var SCB_SFSR = 60900;
var SCB_SFAR = 60904;
var SCB_FPCCR = 61236;
var SCB_FPCAR = 61240;
var SCB_FPDSCR = 61244;
var SCB_MVFR0 = 61248;
var SCB_MVFR1 = 61252;
var SCB_MVFR2 = 61256;
var SYST_CSR2 = 16;
var SYST_RVR2 = 20;
var SYST_CVR2 = 24;
var SYST_CALIB2 = 28;
var NVIC_ISER0 = 0;
var NVIC_ISER1 = 4;
var NVIC_ICER0 = 128;
var NVIC_ICER1 = 132;
var NVIC_ISPR0 = 256;
var NVIC_ISPR1 = 260;
var NVIC_ICPR0 = 384;
var NVIC_ICPR1 = 388;
var NVIC_IABR0 = 512;
var NVIC_IABR1 = 516;
var NVIC_IPR02 = 1024;
var NVIC_IPR_LAST = 1087;
var ICSR_NMIPENDSET = 1 << 31;
var ICSR_PENDSVSET = 1 << 28;
var ICSR_PENDSVCLR = 1 << 27;
var ICSR_PENDSTSET = 1 << 26;
var ICSR_PENDSTCLR = 1 << 25;
var ICSR_ISRPREEMPT = 1 << 23;
var ICSR_ISRPENDING = 1 << 22;
var ICSR_VECTPENDING_SHIFT = 12;
var ICSR_VECTPENDING_MASK = 511;
var ICSR_VECTACTIVE_SHIFT = 0;
var ICSR_VECTACTIVE_MASK = 511;
var M33_CPUID = 1091555859;
var NUM_EXTERNAL_IRQS = 52;
var NUM_PRIORITY_LEVELS = 16;
var PRIORITY_MASK = NUM_PRIORITY_LEVELS - 1;
var SystickAlarmCallback = class {
  constructor(ppb, rpchip, systickTimer, coreIndex) {
    this.ppb = ppb;
    this.rpchip = rpchip;
    this.systickTimer = systickTimer;
    this.coreIndex = coreIndex;
  }
  fire() {
    const st = this.ppb.coreState[this.coreIndex];
    st.systickCountFlag = true;
    if (st.systickIntEnable) {
      st.pendingSystick = true;
      const core = this.rpchip.core[this.coreIndex];
      core.interruptsUpdated = true;
    }
    this.systickTimer.set(st.systickReload);
  }
};
var RPPPB2350 = class extends BasePeripheral {
  constructor(rp2350, name) {
    super(rp2350, name);
    this.coreState = [this.makeCoreState(0), this.makeCoreState(1)];
  }
  /** Retunes both cores' SysTick timers after a clk_sys change. */
  setSystickFrequency(frequency) {
    this.coreState[0].systickTimer.frequency = frequency;
    this.coreState[1].systickTimer.frequency = frequency;
  }
  makeCoreState(coreIndex) {
    const systickTimer = new Timer32(
      "M33_SysTick",
      this.rpchip.clock,
      this.rpchip.clkSys
    );
    systickTimer.top = 16777215;
    systickTimer.mode = 1 /* Decrement */;
    systickTimer.enable = false;
    const systickAlarm = new Timer32PeriodicAlarm(
      "M33_SysTick_Alarm",
      systickTimer,
      new SystickAlarmCallback(this, this.rpchip, systickTimer, coreIndex)
    );
    systickAlarm.target = 0;
    systickAlarm.enable = true;
    return {
      nvicPending: [0, 0],
      nvicEnabled: [0, 0],
      nvicActive: [0, 0],
      nvicPriority: new Uint8Array(NUM_EXTERNAL_IRQS),
      pendingNMI: false,
      pendingPendSV: false,
      pendingSystick: false,
      vtor: 0,
      aircr: 0,
      scr: 0,
      ccr: 0,
      shcsr: 0,
      cfsr: 0,
      hfsr: 0,
      cpacr: 0,
      shpr2: 0,
      shpr3: 0,
      fpccr: 0,
      fpcar: 0,
      fpdscr: 0,
      dcpRegs: new Uint32Array(16),
      rcpSalt: 0,
      rcpSaltValid: false,
      rcpCount: 0,
      rcpRandom: 1,
      mpuCtrl: 0,
      mpuRnr: 0,
      mpuRegions: Array.from({ length: 8 }, () => ({ rbar: 0, rlar: 0 })),
      mpuMair: [0, 0],
      sauCtrl: 0,
      sauRnr: 0,
      sauRegions: Array.from({ length: 8 }, () => ({ rbar: 0, rlar: 0 })),
      sfsr: 0,
      sfar: 0,
      demcr: 0,
      dwtCtrl: 0,
      cyccnt: 0,
      cyccntSince: 0,
      systickCountFlag: false,
      systickClkSource: false,
      systickIntEnable: false,
      systickReload: 0,
      systickTimer,
      systickAlarm
    };
  }
  /**
   * A processor reset (power-on, or the watchdog's, which resets both processors) puts a
   * core's PPB back to its construction state: NVIC, system exception pendings, VTOR (so
   * the reset vector comes from the bootrom again), SCB, FPU, DCP/RCP, MPU, SAU and
   * SysTick. The SysTick timer and alarm objects are kept, since the clock takes no new
   * alarms after construction.
   */
  resetCoreState(coreIndex) {
    const st = this.coreState[coreIndex];
    for (let i = 0; i < 2; i++) {
      st.nvicPending[i] = 0;
      st.nvicEnabled[i] = 0;
      st.nvicActive[i] = 0;
      st.mpuMair[i] = 0;
    }
    for (let i = 0; i < NUM_EXTERNAL_IRQS; i++) {
      st.nvicPriority[i] = 0;
    }
    st.pendingNMI = false;
    st.pendingPendSV = false;
    st.pendingSystick = false;
    st.vtor = 0;
    st.aircr = 0;
    st.scr = 0;
    st.ccr = 0;
    st.shcsr = 0;
    st.cfsr = 0;
    st.hfsr = 0;
    st.cpacr = 0;
    st.shpr2 = 0;
    st.shpr3 = 0;
    st.fpccr = 0;
    st.fpcar = 0;
    st.fpdscr = 0;
    for (let i = 0; i < 16; i++) {
      st.dcpRegs[i] = 0;
    }
    st.rcpSalt = 0;
    st.rcpSaltValid = false;
    st.rcpCount = 0;
    st.rcpRandom = 1;
    st.mpuCtrl = 0;
    st.mpuRnr = 0;
    st.sauCtrl = 0;
    st.sauRnr = 0;
    for (let i = 0; i < 8; i++) {
      st.mpuRegions[i].rbar = 0;
      st.mpuRegions[i].rlar = 0;
      st.sauRegions[i].rbar = 0;
      st.sauRegions[i].rlar = 0;
    }
    st.sfsr = 0;
    st.sfar = 0;
    st.demcr = 0;
    st.dwtCtrl = 0;
    st.cyccnt = 0;
    st.cyccntSince = 0;
    st.systickCountFlag = false;
    st.systickClkSource = false;
    st.systickIntEnable = false;
    st.systickReload = 0;
    st.systickTimer.enable = false;
    st.systickTimer.set(0);
    st.systickAlarm.target = 0;
    st.systickAlarm.enable = true;
  }
  readUint32ViaCore(offset, core) {
    const st = this.coreState[core];
    if (offset === SCB_CPUID) return M33_CPUID;
    if (offset === SCB_ICSR) {
      const hasPending = st.nvicPending[0] !== 0 || st.nvicPending[1] !== 0 || st.pendingPendSV || st.pendingSystick;
      let vectPending = 0;
      if (st.pendingNMI) {
        vectPending = 2;
      } else if (hasPending) {
        vectPending = this.lowestPendingVector(st);
      }
      const coreRegs = this.coreRegs(core);
      const vectActive = coreRegs.ipsr;
      return (st.pendingNMI ? ICSR_NMIPENDSET : 0) | (st.pendingPendSV ? ICSR_PENDSVSET : 0) | (st.pendingSystick ? ICSR_PENDSTSET : 0) | (hasPending || st.pendingNMI ? ICSR_ISRPENDING : 0) | (vectPending & ICSR_VECTPENDING_MASK) << ICSR_VECTPENDING_SHIFT | (vectActive & ICSR_VECTACTIVE_MASK) << ICSR_VECTACTIVE_SHIFT;
    }
    if (offset === SCB_VTOR) return st.vtor;
    if (offset === SCB_AIRCR) return st.aircr;
    if (offset === SCB_SCR) return st.scr;
    if (offset === SCB_CCR) return st.ccr;
    if (offset === SCB_SHCSR) return st.shcsr;
    if (offset === SCB_CFSR) return st.cfsr;
    if (offset === SCB_HFSR) return st.hfsr;
    if (offset === SCB_CPACR) return st.cpacr;
    if (offset === SCB_SHPR2) return st.shpr2;
    if (offset === SCB_SHPR3) return st.shpr3;
    if (offset === SCB_FPCCR) return st.fpccr;
    if (offset === SCB_FPCAR) return st.fpcar;
    if (offset === SCB_FPDSCR) return st.fpdscr;
    if (offset === SCB_MVFR0) return 269549601;
    if (offset === SCB_MVFR1) return 0;
    if (offset === SCB_MVFR2) return 64;
    if (offset === MPU_TYPE) return 2048;
    if (offset === MPU_CTRL) return st.mpuCtrl;
    if (offset === MPU_RNR) return st.mpuRnr;
    if (offset === MPU_RBAR || offset === MPU_RLAR) {
      const r = st.mpuRegions[st.mpuRnr & 7];
      return offset === MPU_RBAR ? r.rbar : r.rlar;
    }
    const alias = mpuAlias(offset, st.mpuRnr);
    if (alias >= 0) {
      const r = st.mpuRegions[alias >> 1];
      return (alias & 1) !== 0 ? r.rlar : r.rbar;
    }
    if (offset === MPU_MAIR0) return st.mpuMair[0];
    if (offset === MPU_MAIR1) return st.mpuMair[1];
    if (offset === SAU_CTRL) return st.sauCtrl;
    if (offset === SAU_TYPE) return 8;
    if (offset === SAU_RNR) return st.sauRnr;
    if (offset === SAU_RBAR || offset === SAU_RLAR) {
      const r = st.sauRegions[st.sauRnr & 7];
      return offset === SAU_RBAR ? r.rbar : r.rlar;
    }
    if (offset === SCB_SFSR) return st.sfsr;
    if (offset === SCB_SFAR) return st.sfar;
    if (offset === NVIC_BASE + NVIC_ISER0 || offset === NVIC_BASE + NVIC_ICER0)
      return st.nvicEnabled[0] >>> 0;
    if (offset === NVIC_BASE + NVIC_ISER1 || offset === NVIC_BASE + NVIC_ICER1)
      return st.nvicEnabled[1] >>> 0;
    if (offset === NVIC_BASE + NVIC_ISPR0 || offset === NVIC_BASE + NVIC_ICPR0)
      return st.nvicPending[0] >>> 0;
    if (offset === NVIC_BASE + NVIC_ISPR1 || offset === NVIC_BASE + NVIC_ICPR1)
      return st.nvicPending[1] >>> 0;
    if (offset === NVIC_BASE + NVIC_IABR0) return st.nvicActive[0] >>> 0;
    if (offset === NVIC_BASE + NVIC_IABR1) return st.nvicActive[1] >>> 0;
    if (offset >= NVIC_BASE + NVIC_IPR02 && offset <= NVIC_BASE + NVIC_IPR_LAST && (offset & 3) === 0) {
      const regIndex = offset - (NVIC_BASE + NVIC_IPR02) >>> 2;
      let result = 0;
      for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
        const irq = regIndex * 4 + byteIndex;
        if (irq < NUM_EXTERNAL_IRQS) {
          result |= (st.nvicPriority[irq] & PRIORITY_MASK) << 8 * byteIndex + 4;
        }
      }
      return result;
    }
    if (offset === SYSTICK_BASE + SYST_CSR2) {
      const countFlagValue = st.systickCountFlag ? 1 << 16 : 0;
      const clkSourceValue = st.systickClkSource ? 1 << 2 : 0;
      const tickIntValue = st.systickIntEnable ? 1 << 1 : 0;
      const enableFlagValue = st.systickTimer.enable ? 1 << 0 : 0;
      st.systickCountFlag = false;
      return countFlagValue | clkSourceValue | tickIntValue | enableFlagValue;
    }
    if (offset === SYSTICK_BASE + SYST_CVR2) return st.systickTimer.counter;
    if (offset === SYSTICK_BASE + SYST_RVR2) return st.systickReload;
    if (offset === SYSTICK_BASE + SYST_CALIB2) return 9999;
    if (offset === DWT_CYCCNT) return this.cycleCounter(core);
    if (offset === DWT_CTRL) return DWT_CTRL_FOUR_COMPARATORS | st.dwtCtrl;
    if (offset === DCB_DEMCR) return DEMCR_SDME | st.demcr;
    return super.readUint32ViaCore(offset, core);
  }
  writeUint32ViaCore(offset, value, core) {
    const st = this.coreState[core];
    if (offset === SCB_ICSR) {
      if (value & ICSR_NMIPENDSET) {
        st.pendingNMI = true;
        this.markInterruptsUpdated(core);
      }
      if (value & ICSR_PENDSVSET) {
        st.pendingPendSV = true;
        this.markInterruptsUpdated(core);
      }
      if (value & ICSR_PENDSVCLR) st.pendingPendSV = false;
      if (value & ICSR_PENDSTSET) {
        st.pendingSystick = true;
        this.markInterruptsUpdated(core);
      }
      if (value & ICSR_PENDSTCLR) st.pendingSystick = false;
      return;
    }
    if (offset === SCB_VTOR) {
      st.vtor = value & 4294967040;
      return;
    }
    if (offset === SCB_AIRCR) {
      if (value >>> 16 !== 1530) return;
      st.aircr = value;
      return;
    }
    if (offset === SCB_SCR) {
      st.scr = value;
      return;
    }
    if (offset === SCB_CCR) {
      st.ccr = value;
      return;
    }
    if (offset === SCB_SHCSR) {
      st.shcsr = value;
      return;
    }
    if (offset === SCB_CFSR) {
      st.cfsr &= ~value;
      return;
    }
    if (offset === SCB_HFSR) {
      st.hfsr &= ~value;
      return;
    }
    if (offset === SCB_CPACR) {
      st.cpacr = value;
      return;
    }
    if (offset === SCB_SHPR2) {
      st.shpr2 = value;
      return;
    }
    if (offset === SCB_SHPR3) {
      st.shpr3 = value;
      return;
    }
    if (offset === SCB_FPCCR) {
      st.fpccr = value;
      return;
    }
    if (offset === SCB_FPCAR) {
      st.fpcar = value & ~3;
      return;
    }
    if (offset === SCB_FPDSCR) {
      st.fpdscr = value;
      return;
    }
    if (offset === MPU_CTRL) {
      st.mpuCtrl = value & 7;
      return;
    }
    if (offset === MPU_RNR) {
      st.mpuRnr = value & 7;
      return;
    }
    if (offset === MPU_RBAR) {
      st.mpuRegions[st.mpuRnr & 7].rbar = value;
      return;
    }
    const alias = mpuAlias(offset, st.mpuRnr);
    if (alias >= 0) {
      const r = st.mpuRegions[alias >> 1];
      if ((alias & 1) !== 0) r.rlar = value & 4294967279;
      else r.rbar = value;
      return;
    }
    if (offset === MPU_RLAR) {
      st.mpuRegions[st.mpuRnr & 7].rlar = value & 4294967279;
      return;
    }
    if (offset === MPU_MAIR0) {
      st.mpuMair[0] = value;
      return;
    }
    if (offset === MPU_MAIR1) {
      st.mpuMair[1] = value;
      return;
    }
    if (offset === SAU_CTRL) {
      st.sauCtrl = value & 3;
      return;
    }
    if (offset === SAU_RNR) {
      st.sauRnr = value & 7;
      return;
    }
    if (offset === SAU_RBAR) {
      st.sauRegions[st.sauRnr & 7].rbar = value & 4294967264;
      return;
    }
    if (offset === SAU_RLAR) {
      st.sauRegions[st.sauRnr & 7].rlar = value & 4294967267;
      return;
    }
    if (offset === SCB_SFSR) {
      st.sfsr &= ~value;
      return;
    }
    if (offset === NVIC_BASE + NVIC_ISER0) {
      st.nvicEnabled[0] |= value;
      this.markInterruptsUpdated(core);
      return;
    }
    if (offset === NVIC_BASE + NVIC_ISER1) {
      st.nvicEnabled[1] |= value & ((1 << NUM_EXTERNAL_IRQS - 32) - 1 || 4294967295);
      this.markInterruptsUpdated(core);
      return;
    }
    if (offset === NVIC_BASE + NVIC_ICER0) {
      st.nvicEnabled[0] &= ~value;
      return;
    }
    if (offset === NVIC_BASE + NVIC_ICER1) {
      st.nvicEnabled[1] &= ~value;
      return;
    }
    if (offset === NVIC_BASE + NVIC_ISPR0) {
      st.nvicPending[0] |= value;
      this.markInterruptsUpdated(core);
      return;
    }
    if (offset === NVIC_BASE + NVIC_ISPR1) {
      st.nvicPending[1] |= value;
      this.markInterruptsUpdated(core);
      return;
    }
    if (offset === NVIC_BASE + NVIC_ICPR0) {
      st.nvicPending[0] &= ~value;
      return;
    }
    if (offset === NVIC_BASE + NVIC_ICPR1) {
      st.nvicPending[1] &= ~value;
      return;
    }
    if (offset >= NVIC_BASE + NVIC_IPR02 && offset <= NVIC_BASE + NVIC_IPR_LAST && (offset & 3) === 0) {
      const regIndex = offset - (NVIC_BASE + NVIC_IPR02) >>> 2;
      for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
        const irq = regIndex * 4 + byteIndex;
        if (irq < NUM_EXTERNAL_IRQS) {
          const newPriority = value >>> 8 * byteIndex + 4 & PRIORITY_MASK;
          st.nvicPriority[irq] = newPriority;
        }
      }
      this.markInterruptsUpdated(core);
      return;
    }
    if (offset === SYSTICK_BASE + SYST_CSR2) {
      st.systickClkSource = (value & 1 << 2) !== 0;
      st.systickIntEnable = (value & 1 << 1) !== 0;
      st.systickTimer.enable = (value & 1) !== 0;
      return;
    }
    if (offset === SYSTICK_BASE + SYST_CVR2) {
      st.systickTimer.set(0);
      st.systickCountFlag = false;
      return;
    }
    if (offset === SYSTICK_BASE + SYST_RVR2) {
      st.systickReload = value;
      return;
    }
    if (offset === DWT_CYCCNT) {
      this.setCycleCounter(core, value >>> 0);
      return;
    }
    if (offset === DWT_CTRL) {
      this.setCycleCounter(core, this.cycleCounter(core));
      let ctrl = value & DWT_CTRL_RW_MASK;
      if (st.dwtCtrl & (DWT_CTRL_PCSAMPLENA | DWT_CTRL_CYCEVTENA)) {
        ctrl = ctrl & ~DWT_CTRL_POSTINIT | st.dwtCtrl & DWT_CTRL_POSTINIT;
      }
      if (ctrl & DWT_CTRL_PCSAMPLENA) ctrl &= ~DWT_CTRL_CYCEVTENA;
      st.dwtCtrl = ctrl;
      return;
    }
    if (offset === DCB_DEMCR) {
      this.setCycleCounter(core, this.cycleCounter(core));
      st.demcr = value & DEMCR_RW_MASK;
      return;
    }
    super.writeUint32ViaCore(offset, value, core);
  }
  /** The value of DWT_CYCCNT. */
  cycleCounter(core) {
    const st = this.coreState[core];
    if (!(st.dwtCtrl & DWT_CTRL_CYCCNTENA) || !(st.demcr & DEMCR_TRCENA)) return st.cyccnt;
    const cycles = this.rpchip.core[core].getCycles();
    const count = st.cyccnt + cycles - st.cyccntSince;
    return count >>> 0;
  }
  /** The counter goes on from `value`, once the store that is under way has ended. */
  setCycleCounter(core, value) {
    const st = this.coreState[core];
    st.cyccnt = value;
    st.cyccntSince = this.rpchip.core[core].getCycles() + 1;
  }
  /** Helper to fetch the M33Registers for a given core index. */
  coreRegs(core) {
    const coreObj = this.rpchip.core[core];
    return coreObj.regs;
  }
  /** Same reasoning as coreRegs() — ICpuCore has no `interruptsUpdated` property. */
  markInterruptsUpdated(core) {
    const coreObj = this.rpchip.core[core];
    coreObj.interruptsUpdated = true;
  }
  /**
   * Find the lowest-numbered pending external or system exception vector.
   * Used by ICSR reads. Caller must have already confirmed *some* exception
   * is pending. Returns the vector number (16+ for external IRQs, lower for
   * PendSV=14 / SysTick=15).
   */
  lowestPendingVector(st) {
    if (st.pendingPendSV) return 14;
    if (st.pendingSystick) return 15;
    for (let bank = 0; bank < 2; bank++) {
      const pending = st.nvicPending[bank];
      if (pending) {
        for (let bit = 0; bit < 32; bit++) {
          if (pending & 1 << bit) {
            return 16 + bank * 32 + bit;
          }
        }
      }
    }
    return 0;
  }
  transferState(s) {
    this.transferCoreState(s, this.coreState[0]);
    this.transferCoreState(s, this.coreState[1]);
  }
  transferCoreState(s, st) {
    st.nvicPending[0] = s.i32(st.nvicPending[0]);
    st.nvicPending[1] = s.i32(st.nvicPending[1]);
    st.nvicEnabled[0] = s.i32(st.nvicEnabled[0]);
    st.nvicEnabled[1] = s.i32(st.nvicEnabled[1]);
    st.nvicActive[0] = s.i32(st.nvicActive[0]);
    st.nvicActive[1] = s.i32(st.nvicActive[1]);
    s.u8array(st.nvicPriority, NUM_EXTERNAL_IRQS);
    st.pendingNMI = s.bool(st.pendingNMI);
    st.pendingPendSV = s.bool(st.pendingPendSV);
    st.pendingSystick = s.bool(st.pendingSystick);
    st.vtor = s.i32(st.vtor);
    st.aircr = s.i32(st.aircr);
    st.scr = s.i32(st.scr);
    st.ccr = s.i32(st.ccr);
    st.shcsr = s.i32(st.shcsr);
    st.cfsr = s.i32(st.cfsr);
    st.hfsr = s.i32(st.hfsr);
    st.cpacr = s.i32(st.cpacr);
    st.shpr2 = s.i32(st.shpr2);
    st.shpr3 = s.i32(st.shpr3);
    st.fpccr = s.i32(st.fpccr);
    st.fpcar = s.i32(st.fpcar);
    st.fpdscr = s.i32(st.fpdscr);
    s.u32array(st.dcpRegs, 16);
    st.rcpSalt = s.u32(st.rcpSalt);
    st.rcpSaltValid = s.bool(st.rcpSaltValid);
    st.rcpCount = s.i32(st.rcpCount);
    st.rcpRandom = s.u32(st.rcpRandom);
    st.mpuCtrl = s.i32(st.mpuCtrl);
    st.mpuRnr = s.i32(st.mpuRnr);
    for (let i = 0; i < 8; i++) {
      st.mpuRegions[i].rbar = s.i32(st.mpuRegions[i].rbar);
      st.mpuRegions[i].rlar = s.i32(st.mpuRegions[i].rlar);
    }
    st.mpuMair[0] = s.i32(st.mpuMair[0]);
    st.mpuMair[1] = s.i32(st.mpuMair[1]);
    st.sauCtrl = s.i32(st.sauCtrl);
    st.sauRnr = s.i32(st.sauRnr);
    for (let i = 0; i < 8; i++) {
      st.sauRegions[i].rbar = s.i32(st.sauRegions[i].rbar);
      st.sauRegions[i].rlar = s.i32(st.sauRegions[i].rlar);
    }
    st.sfsr = s.i32(st.sfsr);
    st.sfar = s.i32(st.sfar);
    st.demcr = s.i32(st.demcr);
    st.dwtCtrl = s.i32(st.dwtCtrl);
    st.cyccnt = s.u32(st.cyccnt);
    st.cyccntSince = s.i53(st.cyccntSince);
    st.systickCountFlag = s.bool(st.systickCountFlag);
    st.systickClkSource = s.bool(st.systickClkSource);
    st.systickIntEnable = s.bool(st.systickIntEnable);
    st.systickReload = s.i32(st.systickReload);
    st.systickTimer.transferState(s);
    st.systickAlarm.transferState(s);
  }
};

// src/bootroms/bootrom-rp2350.ts
var bootrom_rp2350 = new Uint32Array([
  4026531840,
  161,
  1005,
  1005,
  67269965,
  9272532,
  1126694989,
  808591401,
  1377842226,
  1651536737,
  2037543525,
  543772704,
  6583372,
  3758157192,
  46597891,
  1074660136,
  1074660192,
  1343227020,
  1074660156,
  119078532,
  1138030151,
  3758573188,
  3540003344,
  1216557826,
  1104150674,
  404426496,
  2287634456,
  1166324056,
  1108005362,
  1074909424,
  3523414089,
  3556444242,
  3891868418,
  4272168216,
  1198524216,
  926744086,
  4160730376,
  2281766875,
  4261854220,
  1192765244,
  1196486735,
  570452031,
  4099894096,
  1610694976,
  1615012736,
  855700736,
  810049561,
  587669761,
  1955066436,
  1977742919,
  4122752,
  2055270980,
  1163159748,
  3993030657,
  3896837920,
  1175777792,
  3505916946,
  1119112792,
  3993030657,
  27658016,
  3993031681,
  1314129696,
  3489733430,
  119598592,
  27531675,
  989976039,
  3521063680,
  3489737472,
  119598592,
  2789947452,
  524216470,
  524216448,
  1185686789,
  602973769,
  1615056402,
  202172560,
  3489744226,
  119598592,
  1162946560,
  3993030657,
  1007683360,
  3489744220,
  119598592,
  721695489,
  3489780202,
  119598592,
  1023744237,
  755028450,
  3993030657,
  1806370592,
  4093700164,
  1117528577,
  3993030657,
  570492704,
  3489743516,
  119598592,
  1262205711,
  1879307699,
  2282419072,
  1117306912,
  1183175164,
  3146182659,
  3341942296,
  1831255840,
  3556444278,
  2984668582,
  3341942280,
  3206563696,
  3342204441,
  143224097,
  1701237753,
  4262051648,
  1193854773,
  4064329504,
  1619141221,
  4053822379,
  4264560524,
  3589666576,
  1146155087,
  1622745348,
  4270615969,
  413185e4,
  3896598784,
  4232311296,
  1830889328,
  3539142729,
  90436271,
  4160693760,
  4272750551,
  771819312,
  4160737771,
  4272750545,
  1614677809,
  4291622911,
  120782508,
  4160702133,
  4272750535,
  4061071155,
  4160685319,
  553713601,
  571105465,
  973193218,
  3522941436,
  120913580,
  3771746224,
  5,
  47056640,
  1074659877,
  1074660113,
  536870917,
  537403377,
  268435461,
  536870897,
  18309,
  32721,
  1250453606,
  1074659852,
  3214942976,
  4262901239,
  1176323897,
  2483093639,
  1276524293,
  1551955204,
  1879111884,
  3111348262,
  1747171781,
  3573286811,
  1879111884,
  4261845761,
  2953000761,
  1747369456,
  3505531648,
  4095091968,
  3507449472,
  4161909001,
  4173654785,
  989978628,
  3505401088,
  3571516406,
  2970249382,
  1795291138,
  3889904897,
  3522505984,
  3890702374,
  1074593792,
  3210748677,
  4131659781,
  3480233748,
  553711172,
  881614881,
  4131791104,
  992223905,
  4098868239,
  68166146,
  4102088768,
  60486735,
  1198586947,
  4164284419,
  587396175,
  124845123,
  930151488,
  3474743349,
  58793985,
  2014928913,
  3523675786,
  3573572149,
  1044133380,
  18935857,
  1613774984,
  4085764076,
  253790344,
  3900901121,
  553844755,
  4111647586,
  4272451914,
  4085385020,
  1183680522,
  298053711,
  4131676177,
  994844736,
  1620598808,
  1373763143,
  4272448025,
  3901753149,
  1191469054,
  3923623872,
  2634193408,
  4232408301,
  1280452464,
  1967846660,
  3292538368,
  3556524716,
  1198586949,
  4036258476,
  3556902007,
  1194393184,
  1280040967,
  1434514708,
  1118618688,
  4232434684,
  1330136944,
  457115604,
  1988162116,
  3346058864,
  4085892867,
  4085483530,
  1279494152,
  2684418244,
  120913571,
  3060942736,
  3892166448,
  3993026048,
  3992979232,
  4270130976,
  4261807902,
  1245390640,
  1211787281,
  1744846914,
  1095772938,
  124845121,
  130040584,
  124845122,
  1477593648,
  657522272,
  657522272,
  3037510663,
  657784341,
  119247361,
  722734811,
  1921839684,
  1523831512,
  4272265728,
  1201145662,
  4261788684,
  3170907956,
  119209604,
  2969641923,
  1244013477,
  3205236929,
  553997443,
  4272177736,
  1198524218,
  119340676,
  3228367071,
  3277125852,
  251720124,
  4033855236,
  1190395915,
  121437860,
  4262741856,
  1226491704,
  1226465288,
  193552392,
  1753875337,
  3522970512,
  3342401028,
  1079658352,
  3210748676,
  4262966640,
  3032508208,
  4092544620,
  2971239690,
  4085655040,
  1183680522,
  120651432,
  124845122,
  4085598080,
  1185253386,
  4269849724,
  4261873432,
  3170903856,
  1074659328,
  1343225856,
  3222142976,
  3758157064,
  1074661376,
  1074660336,
  1073881088,
  1073885184,
  4270047184,
  3052603164,
  3421512448,
  2214982639,
  3489726759,
  604098629,
  2358572015,
  51178084,
  50394051,
  4092530669,
  2970453253,
  620868557,
  1198586949,
  2257908719,
  1735457868,
  4089856942,
  2969635840,
  407124225,
  4232387109,
  4232386416,
  393025392,
  1126963017,
  1126974220,
  3927130892,
  3451913484,
  553650413,
  3524018859,
  4055951424,
  4139837508,
  4156614724,
  3346070597,
  4123060288,
  121437859,
  3896565771,
  3896833408,
  3896833664,
  4232181632,
  3896559472,
  4272157056,
  1119160124,
  4272148486,
  4031711037,
  4033810883,
  3761766409,
  393280583,
  398608020,
  4054856200,
  1227120512,
  843043584,
  1227047564,
  840225280,
  3540009608,
  442577543,
  3506506505,
  841536739,
  1375793426,
  148034539,
  3491900143,
  3520735828,
  3339779616,
  22866517,
  22145553,
  479399177,
  415843225,
  3931519318,
  3927311964,
  219284054,
  1065882,
  121503395,
  4180996099,
  4232435141,
  1174501232,
  1107924992,
  121568931,
  386989600,
  1225440764,
  126449673,
  415829897,
  147403013,
  445198831,
  2016824837,
  263587766,
  906303734,
  3890088178,
  537403392,
  1343225856,
  1074135112,
  554442752,
  4270129154,
  92800784,
  1612204807,
  9586695,
  1225212680,
  1481782028,
  3000109585,
  856212231,
  4272276231,
  1198524208,
  1074593792,
  1610641920,
  18948,
  34218241,
  621298448,
  1275347880,
  2070268972,
  604521256,
  3492037152,
  119598592,
  1074660160,
  1111498756,
  4261779713,
  3174176562,
  2994751011,
  3040358401,
  4262789124,
  2499893042,
  1979184719,
  1116028933,
  1076417004,
  124845124,
  621297708,
  1135362984,
  2634060800,
  124845125,
  4161204224,
  805431264,
  4026578177,
  3171088385,
  2961552880,
  364801,
  4262762762,
  2416117556,
  603998263,
  1124466886,
  1006788660,
  2646148,
  1467022401,
  939866120,
  117455110,
  251672839,
  120325897,
  254152457,
  119403082,
  3645260023,
  1328630833,
  1198586951,
  3492685825,
  939608361,
  1636524362,
  1099439681,
  508493857,
  510869945,
  4170117123,
  118554176,
  1108681264,
  553701668,
  1641105952,
  3509661185,
  1260349777,
  4064309273,
  2566992872,
  1616069451,
  1226580737,
  1108896520,
  537710850,
  1661690696,
  1611352345,
  536872859,
  99442707,
  3207648533,
  4064339965,
  508300288,
  1198586956,
  3889382164,
  2760992,
  1108164618,
  570675200,
  1707755791,
  1116827081,
  537186511,
  2600682048,
  926219780,
  3186667525,
  1649625354,
  4265632404,
  1641088784,
  1080115785,
  3888538129,
  1073840128,
  1074626560,
  1074660184,
  1074823168,
  1073782804,
  1074921724,
  2953298131,
  4262928672,
  587253563,
  4262977540,
  706363,
  30089474,
  2961552880,
  983044,
  2466353664,
  1310148197,
  234900247,
  587292787,
  4160700440,
  597753117,
  170132004,
  1126677028,
  56341178,
  1125780543,
  1618101051,
  1618188544,
  2600542720,
  4245551103,
  1006717963,
  501197570,
  587268154,
  1618223360,
  4244895743,
  2017141249,
  3489874451,
  1746619141,
  3589211035,
  1463549447,
  3186667525,
  1074593792,
  1048582,
  1073938476,
  101261584,
  403246090,
  805368384,
  805368384,
  2961815024,
  2416050190,
  4262957828,
  2466723636,
  131832578,
  2600784904,
  4026701826,
  2600990867,
  926219783,
  3186667529,
  1119426703,
  612423731,
  1117848932,
  596693807,
  1117717851,
  2466633771,
  64693120,
  417595429,
  3542565550,
  1118175285,
  2480384,
  1118279425,
  2483149056,
  1118542593,
  2600851460,
  3521856156,
  3889700864,
  4026531880,
  2416179815,
  939628545,
  4200787968,
  464230916,
  2583894227,
  444739585,
  2550307075,
  4166709250,
  3504744448,
  537585603,
  3888136768,
  3537453743,
  3187730399,
  2961815024,
  2466512902,
  926940692,
  1266979591,
  595880088,
  1132724252,
  3640929407,
  3489808920,
  1113859091,
  595648588,
  1074987611,
  509121281,
  3000713603,
  595628803,
  1074987675,
  2466250776,
  1094926915,
  2996109320,
  210907905,
  704659672,
  3772895232,
  2466388011,
  50393665,
  1117428226,
  3772373248,
  587307520,
  3103933233,
  1716994,
  1108033546,
  3771846656,
  2466587394,
  2978192129,
  554584936,
  2550489818,
  4248563714,
  540680476,
  4248301570,
  557785610,
  4026540090,
  587463699,
  2600637189,
  3625009835,
  1467022403,
  2600543232,
  553693491,
  4026671106,
  570555684,
  1658473305,
  4261714695,
  2111295,
  3186667529,
  691866025,
  107600129,
  1263799945,
  2883722,
  161634512,
  3640732221,
  245499492,
  393280578,
  1486487698,
  721459972,
  3765492224,
  142811395,
  1074479875,
  687905028,
  3765492480,
  1212686595,
  2583904273,
  1610763335,
  420610218,
  2583914519,
  2584043522,
  268058643,
  1125320658,
  3489671936,
  2583945326,
  1099046480,
  1074409986,
  661716035,
  721459969,
  2600521817,
  3495176960,
  1910043204,
  2285117968,
  1076087048,
  1079517184,
  3522953307,
  1083379651,
  1125921281,
  3522374166,
  1134755899,
  44347675,
  1139017892,
  1135020580,
  3511299840,
  557580330,
  4026540034,
  557710239,
  170532866,
  4221235200,
  3735586,
  4026540034,
  170064789,
  537010433,
  4220579840,
  555748386,
  4026540034,
  1277033355,
  1617120032,
  4201836551,
  1617120031,
  4201574407,
  102459811,
  1260246264,
  4027015267,
  2600532583,
  587379155,
  889264374,
  587458403,
  4031725571,
  2550407471,
  121699393,
  143779722,
  570639121,
  1748297611,
  2600527807,
  1242673451,
  412811371,
  2150860827,
  1614276581,
  3890422532,
  1113859076,
  605218637,
  3880534628,
  3875677189,
  3875546123,
  1074661376,
  1074921724,
  1074921472,
  1074925864,
  1075003392,
  1614414080,
  1346027264,
  1614414336,
  1074987008,
  596308047,
  536930010,
  536993792,
  119209605,
  50350851,
  587339968,
  4272250883,
  1198524218,
  1073946668,
  2962470384,
  2432696325,
  4263023105,
  2466527026,
  2617320287,
  2466332707,
  3489728384,
  3763478539,
  2868978176,
  2449838856,
  2449969670,
  1808968457,
  3574138849,
  39527296,
  591696645,
  2466857435,
  869269523,
  2869662474,
  127944999,
  3271742720,
  3574138720,
  100671696,
  1766418432,
  536953025,
  2432909313,
  3271731459,
  3573745441,
  2432862865,
  3271731458,
  115386632,
  4064335111,
  1181092867,
  276830808,
  1413394181,
  107266820,
  1365260,
  1612461104,
  441984001,
  276836888,
  2852479066,
  403854356,
  856191060,
  442180608,
  1970331,
  1119092768,
  2869284872,
  2600492258,
  411513345,
  3641066143,
  1111498765,
  4261976836,
  2954049330,
  10730992,
  2835873920,
  9590873,
  4026669096,
  872545087,
  3890479160,
  1074921800,
  374256,
  4262965381,
  2466461491,
  1811947520,
  604928131,
  128693147,
  3145939971,
  864550915,
  489580571,
  3574663124,
  3641518339,
  510001180,
  2013675956,
  1127481892,
  1749508204,
  247352339,
  1127483062,
  1626300588,
  907018286,
  280959919,
  410592269,
  4064859155,
  1075053809,
  616587308,
  421201188,
  2483102720,
  2415949824,
  4026531888,
  1117846225,
  460577538,
  415240347,
  553665092,
  4261911299,
  1113601843,
  3186667525,
  67100672,
  3342859801,
  1258666296,
  687892504,
  1612307200,
  3342859785,
  537216880,
  3891872320,
  1074660180,
  112112,
  118816389,
  638526726,
  1812078592,
  839677972,
  3691266692,
  1111498769,
  120913573,
  12828144,
  2054355,
  788676655,
  148623619,
  1117339699,
  805425394,
  3052988396,
  2031637,
  1194786328,
  4252823553,
  3657702918,
  4261937157,
  2639670,
  553696760,
  4217761794,
  1812183480,
  1118533659,
  602986774,
  419366427,
  1882193961,
  3171127,
  4256231425,
  3154180,
  4240896001,
  3504613376,
  4160684072,
  393147,
  621733855,
  3889971821,
  3891995909,
  427011e4,
  602933012,
  415368731,
  77276032,
  3524936346,
  1225654722,
  1292767058,
  408027282,
  2844753,
  51118106,
  1073889324,
  151586973,
  1075396650,
  1076430941,
  3523625610,
  1078073618,
  1079525395,
  120913572,
  537574704,
  3891872320,
  1074593840,
  16773120,
  4270109968,
  4064282398,
  4160700544,
  578878238,
  38947606,
  416489572,
  4238274562,
  1612189632,
  1259479296,
  1641636185,
  1658413657,
  1675191129,
  1657615,
  823659024,
  1116455681,
  1259196924,
  186222619,
  557822329,
  1225474059,
  445270026,
  14352537,
  416487433,
  269939264,
  1615340041,
  588669018,
  4272185419,
  3171944254,
  1073938432,
  1074016260,
  1074660156,
  1073971200,
  118685317,
  589046400,
  1225065682,
  218105624,
  1355301648,
  3539548932,
  4272280312,
  1198524210,
  1074593844,
  439799,
  4262985743,
  276281,
  411407105,
  420027321,
  3523429036,
  1746619142,
  3573744539,
  4261976833,
  3187095353,
  872480800,
  4236507135,
  3891082495,
  1073938476,
  308727,
  2031638,
  926285332,
  407212801,
  3523429036,
  1746619149,
  3573744539,
  4261714689,
  3187095349,
  1109139059,
  455856392,
  3540337331,
  3735584,
  4234147839,
  3890813348,
  4160684064,
  4064410713,
  417596160,
  3204507618,
  1073938476,
  2961683952,
  926023191,
  4160721669,
  578878323,
  38937345,
  1328414737,
  1614499374,
  1108568115,
  1756418304,
  1073956908,
  3522642571,
  1614488321,
  2283490090,
  509219611,
  855720339,
  587240195,
  596415233,
  1747733798,
  990397340,
  587219740,
  1613533954,
  284750401,
  1621909612,
  4026687724,
  2600597805,
  855808514,
  1261722,
  1125327361,
  1614498332,
  1618108530,
  1748050434,
  3522970129,
  588013627,
  1080269314,
  596423154,
  1613447267,
  595615851,
  1276395619,
  2550227115,
  1618239723,
  4181129215,
  873089807,
  4160708723,
  1618278705,
  4180604927,
  474192387,
  1116967681,
  2600850369,
  926023175,
  3186667527,
  1843713,
  3888157186,
  1074597888,
  1074593792,
  65538,
  1074660156,
  1074003976,
  1376255,
  1704181,
  1422704,
  1195310614,
  4229492737,
  3674417152,
  4026662953,
  536935194,
  1195310598,
  3044261232,
  1966101,
  926416410,
  4026635009,
  503643143,
  553704202,
  4026675400,
  3109091828,
  3211298,
  4026597416,
  327621,
  4262107905,
  2111287,
  604945782,
  3891741284,
  2961552880,
  2466316311,
  926285333,
  4026635011,
  503643113,
  637590313,
  4026531889,
  4263573687,
  4031710992,
  570495939,
  1885757667,
  4267729698,
  602945328,
  892365813,
  102432810,
  1663245275,
  419371003,
  2058043487,
  3113955848,
  1655151361,
  4031734499,
  1625498533,
  2020483968,
  1127432795,
  1886060576,
  4208128002,
  2600693870,
  926285317,
  3186667525,
  2049516528,
  418907675,
  1118908936,
  15981028,
  81483987,
  1117260251,
  1890504960,
  3891541505,
  2961683952,
  2415984655,
  926154265,
  2466587264,
  97667869,
  587227162,
  3304414,
  1880306227,
  4201967618,
  3139960836,
  2466409011,
  4064391939,
  1119683840,
  586209316,
  52103963,
  413074962,
  2752569,
  2466486273,
  4197969922,
  4160684088,
  562035517,
  2583927554,
  446378755,
  3709441,
  1074420946,
  1422563585,
  4160684074,
  1647640217,
  4195020802,
  4262042373,
  2111283,
  3186667527,
  1113859085,
  3204507638,
  1074638848,
  3039821827,
  118554244,
  536879744,
  1116931218,
  236638739,
  479217930,
  8423433,
  604979457,
  536870925,
  1109475365,
  101896199,
  4064352923,
  1084883456,
  1100694163,
  4272177752,
  3174041392,
  1074660156,
  3342794265,
  3000126214,
  1125123072,
  34163205,
  1124614929,
  4262027288,
  4026976062,
  3724590813,
  1074921728,
  1879097344,
  308535,
  4262854669,
  553662262,
  574395137,
  4171034626,
  4232061244,
  545986416,
  4026687653,
  1633745556,
  4026671212,
  567343760,
  1637894929,
  1847264777,
  570517513,
  1075003595,
  1889759266,
  552100452,
  4203540482,
  1259037152,
  595027994,
  548028499,
  4203016194,
  4232052738,
  1075001096,
  1074790424,
  4031762689,
  1629491395,
  4261845761,
  3174971190,
  1074921724,
  1074660176,
  2962863600,
  2870907652,
  3406074375,
  2015072264,
  2449510662,
  4262826764,
  2467182391,
  1754942315,
  1647489,
  696206225,
  1109055748,
  999608322,
  3766653696,
  721459968,
  3766407424,
  3640666896,
  2600788157,
  4026624024,
  2994995083,
  2466883599,
  4180013059,
  604150535,
  2466975259,
  2040576,
  4064842499,
  2584150784,
  2450341914,
  2466421511,
  2973997837,
  2601228803,
  1113201307,
  2584166739,
  1075462747,
  2600768002,
  1499136165,
  1616143,
  4026766081,
  2600794287,
  425568527,
  3172462,
  4171821059,
  2600608272,
  3490267667,
  481991430,
  3624157850,
  12294408,
  2566985931,
  1557314,
  3560966131,
  2466323619,
  99850753,
  412815259,
  2466578460,
  3574072566,
  10197508,
  595548316,
  872693788,
  145005317,
  641734884,
  1075747586,
  1117559561,
  2634143835,
  3628024492,
  587241985,
  3623895714,
  2583763619,
  2600868052,
  3629662879,
  855743235,
  2583925507,
  1116969728,
  2601111974,
  3511698076,
  2819598608,
  4168478723,
  1260951820,
  687905296,
  1612369981,
  2601424640,
  926416389,
  2954467328,
  1756085744,
  1616143,
  4026766085,
  488896593,
  2836359404,
  2466316320,
  4165660675,
  110861058,
  2600916400,
  1116937402,
  2567492356,
  415957179,
  3272775941,
  3886350359,
  1118542597,
  595644674,
  1075748354,
  11246084,
  2836355283,
  2466906136,
  4163825667,
  2600907070,
  3523429023,
  2567608840,
  1352204475,
  889272065,
  604039076,
  1746659253,
  3502195347,
  1113269007,
  587589432,
  588113915,
  588310521,
  3204507639,
  1074661376,
  1074660332,
  439792,
  2961637388,
  926350868,
  595628805,
  1814897920,
  39518255,
  1854627883,
  721434504,
  1875562546,
  3660327424,
  2648218,
  570515562,
  692737,
  2449683097,
  555776018,
  855937536,
  805839376,
  4277336063,
  3675924480,
  1868721891,
  855906459,
  2600689723,
  1886091291,
  1877176363,
  923860544,
  1877095428,
  320073807,
  1764900947,
  654900291,
  661716035,
  4261714693,
  2953262902,
  570605040,
  2149214771,
  562045696,
  1258774587,
  1826226825,
  1074463827,
  583025427,
  47317083,
  1241726995,
  1617641555,
  3204507622,
  1074921724,
  4228349952,
  2962994672,
  2416377877,
  2466550022,
  926547477,
  2600768270,
  10232064,
  2621474,
  4279562241,
  124845124,
  1198586944,
  721525510,
  536924421,
  4261780238,
  2954573625,
  2600910320,
  1116969504,
  2600982773,
  1784309787,
  326694464,
  2466453715,
  328724559,
  1642828557,
  4031746829,
  2692048,
  2600952427,
  1746612496,
  3406902056,
  2600976657,
  10184923,
  2600886699,
  4031737899,
  553657238,
  2600756011,
  276624960,
  722887401,
  1477693738,
  838807875,
  1116517020,
  2937289,
  877923353,
  604995617,
  738279436,
  6082830,
  1343490148,
  1915359194,
  3573679369,
  1688871438,
  571368490,
  1074990811,
  3506514690,
  3760726018,
  331608143,
  2600690219,
  4031733995,
  1785401875,
  928578626,
  3886358529,
  722508548,
  1477497168,
  1073951599,
  3489671946,
  369354651,
  3657705472,
  553713706,
  864039484,
  4026626065,
  2994929127,
  3655150081,
  3705350928,
  2994733098,
  1880306237,
  603926529,
  474190604,
  2583888027,
  2466584787,
  1117297414,
  2416038701,
  2584124161,
  3519496851,
  722901764,
  1793839372,
  2600974627,
  1771792411,
  3686607616,
  722365611,
  1814810810,
  3501665038,
  721459981,
  4026587905,
  4270389819,
  2567702298,
  2550954155,
  2024446980,
  3540064786,
  3523222104,
  4232243110,
  370280304,
  369115938,
  3791733506,
  474209792,
  2600702721,
  2567110786,
  488003739,
  2466388366,
  4232157445,
  2550294384,
  4254527489,
  2432742017,
  3502188800,
  2600608127,
  696205337,
  692572346,
  2583744792,
  3489671682,
  236709760,
  3506580225,
  1748201579,
  2600497323,
  2600541785,
  2467043419,
  2550241804,
  4232124955,
  2600548208,
  4232125138,
  3758827376,
  3507562827,
  990026496,
  3640666887,
  2600593252,
  2600497387,
  1898658561,
  2584058624,
  2600541784,
  2600474816,
  3884253339,
  3489671433,
  2566971510,
  3489671457,
  2600658768,
  2466778651,
  3521850113,
  2031830635,
  856715627,
  4262949291,
  2600671037,
  412627524,
  408643587,
  2819710979,
  4276219906,
  3220032,
  4026705937,
  4272356968,
  2819688248,
  4026706194,
  541851282,
  4243124225,
  541822978,
  4242862081,
  2617416450,
  1134299675,
  1134037507,
  537413252,
  1198586956,
  1109170952,
  553701428,
  2466840835,
  720906,
  140418825,
  1332091382,
  1542848630,
  2517247768,
  435596812,
  2668255990,
  1115102198,
  428425591,
  855775698,
  3656067871,
  705701376,
  4232171800,
  553740144,
  2550284417,
  4232069128,
  1331259248,
  140592736,
  138494327,
  1327479,
  433785121,
  4026662920,
  1078196265,
  1198586946,
  3884421901,
  805389923,
  1184630875,
  671877220,
  4031762878,
  3891467159,
  3489671496,
  2600657148,
  527897,
  1101012548,
  805378112,
  2617249856,
  1117794306,
  3872247808,
  1667786800,
  3506448640,
  2550458189,
  3489671190,
  2550392516,
  411054600,
  2550370314,
  2584042118,
  4031744144,
  1078993558,
  538480649,
  1118847816,
  3870546944,
  1746160183,
  3674221568,
  2584404164,
  2450010626,
  4232354824,
  2433754992,
  604016655,
  2567250432,
  2433429766,
  2567970840,
  1128832783,
  124845127,
  956405775,
  2416916504,
  2433785608,
  4232091659,
  4814704,
  2668649417,
  1513619583,
  393280576,
  9390884,
  1748703487,
  1126131903,
  3867399424,
  1174929411,
  4231720961,
  1175995911,
  124845121,
  4231327745,
  2003893312,
  1198586946,
  3493146368,
  3848676,
  4068670130,
  35713474,
  4034984624,
  2159040,
  413441039,
  403872271,
  1198586946,
  2584748824,
  403850074,
  806918159,
  3659940528,
  3559129663,
  1125731084,
  3760219433,
  507707424,
  587284888,
  124845123,
  1095778896,
  201388608,
  124845132,
  3204507624,
  1075019776,
  5505074,
  1074660176,
  1075003392,
  18284544,
  4232258304,
  4232279920,
  2551121776,
  1116090392,
  2551241946,
  3489671168,
  4232243086,
  4031727472,
  467350,
  1079614217,
  1095189137,
  1094730406,
  4026643193,
  1118240607,
  3860845056,
  3135763,
  2285516624,
  588822906,
  4222754418,
  6550771,
  1180780188,
  1523292936,
  1130438936,
  2693714,
  2151362898,
  4265639946,
  572000016,
  2466421506,
  1129516571,
  1319424,
  1117323313,
  4232200532,
  4031727472,
  2567512997,
  1078149195,
  4232222991,
  1663768432,
  1659804426,
  4232284187,
  1793812336,
  4232211242,
  3865982824,
  1746084215,
  928578625,
  331608143,
  2550753298,
  1078673475,
  3890757715,
  722901764,
  3864973312,
  3506907395,
  721591040,
  4160737281,
  1748237779,
  3864290347,
  3507693892,
  990092032,
  3640732417,
  4257806335,
  3315968,
  1688915484,
  688153707,
  604033024,
  2600821996,
  4232262412,
  3889063792,
  3506907397,
  721591040,
  4160737281,
  1748237747,
  3862193131,
  3489671430,
  570680881,
  6003458,
  1129516635,
  855742976,
  3489743507,
  4255315967,
  989960961,
  3861017067,
  990904339,
  3508283926,
  1797876456,
  124320833,
  597094479,
  508238537,
  507724185,
  2600944024,
  1746645705,
  4274450433,
  1259170201,
  1075331147,
  4031762690,
  415245221,
  118554176,
  1002114563,
  2584549531,
  1642808339,
  121306792,
  2584124161,
  930151490,
  1781211648,
  930151490,
  4252104703,
  2781062575,
  2963781104,
  1441797,
  2433024028,
  926088731,
  2105600,
  4064318217,
  4026614428,
  4064345115,
  4232069532,
  1789597552,
  4026597400,
  2584083315,
  412819712,
  2998936065,
  151009281,
  1612922883,
  2819254827,
  1721860122,
  572023073,
  4228050945,
  4232061208,
  4232124272,
  2600798064,
  144246962,
  1113268993,
  1793823502,
  2500466770,
  144412939,
  3640672922,
  587202586,
  2466550284,
  1784388362,
  2584122118,
  326694464,
  1147356820,
  2869596931,
  2103082265,
  3506651793,
  2191139328,
  1624926298,
  2098882777,
  1763252306,
  3494265482,
  1750767882,
  2102946511,
  448661695,
  3494265495,
  3544466103,
  437986208,
  3707781790,
  771751966,
  2600721691,
  8415881,
  235608088,
  3624020752,
  85664704,
  780146889,
  645979392,
  9568439,
  3807369,
  4223660033,
  124845127,
  2869598731,
  2450200978,
  429030746,
  2551084378,
  1233431050,
  671120659,
  2102581829,
  2449971206,
  576647744,
  9574554,
  654383234,
  2651267072,
  3625730718,
  671132170,
  1750192435,
  1117350035,
  1181471657,
  2976087067,
  1781211652,
  2149195777,
  671145992,
  570610139,
  2149214763,
  1721967360,
  536895779,
  4262173449,
  2955360050,
  3393240560,
  475940532,
  1164030710,
  2970145040,
  1964222986,
  2100407818,
  3114368375,
  2104567553,
  3542434447,
  721447219,
  2100550367,
  3760009985,
  3670067,
  1964238789,
  2583947209,
  1486553243,
  3504816793,
  2600724433,
  12524159,
  3801225,
  408485912,
  4217106433,
  124845127,
  2104720690,
  1970477723,
  412838131,
  587227379,
  3881596211,
  2550373123,
  412811450,
  1746427010,
  4202754049,
  671134336,
  721408177,
  511365449,
  3517727376,
  551066,
  1246316180,
  3489678740,
  4064339877,
  1180830723,
  2466474075,
  1074993115,
  412850691,
  278620466,
  3660851712,
  1630693618,
  3644015257,
  2600776408,
  1966124554,
  3506449407,
  1777067917,
  3677432576,
  595653184,
  2466250809,
  588251184,
  4160727568,
  3006856161,
  1764454050,
  2585309514,
  721467794,
  1873009157,
  3657575168,
  721459991,
  588306954,
  555545152,
  1781137440,
  2148735073,
  2853187676,
  4220121089,
  855743236,
  406841083,
  721479549,
  3881882058,
  441621003,
  2584615123,
  1116967691,
  3881358021,
  327217728,
  996905728,
  1006567481,
  2819271184,
  4222547967,
  3504547840,
  2600804879,
  2871366426,
  1075480603,
  3489802753,
  687896617,
  1226232280,
  561473544,
  1763721281,
  2551755208,
  3520014336,
  3657771264,
  687893025,
  2568477186,
  3670485248,
  3507235329,
  2024415495,
  1074465307,
  3490071187,
  861405219,
  169576475,
  1117405195,
  571003064,
  1781202977,
  2149195040,
  588657052,
  3886918160,
  4294958803,
  2870097273,
  1074660176,
  1341188397,
  1174712455,
  2449688079,
  4262741534,
  4098832178,
  553677312,
  4026635013,
  4098882184,
  4232278784,
  4232054640,
  4043585392,
  4043573312,
  576980356,
  1178607872,
  4200460289,
  1178617385,
  4217827330,
  1178149408,
  4026680896,
  574683861,
  1178617393,
  4207996930,
  1178608160,
  4026702083,
  1177156299,
  4026680896,
  1177156392,
  4026680896,
  572586831,
  1177035008,
  4198363137,
  4031718145,
  4031712e3,
  4043573792,
  4169992616,
  571486227,
  1226196544,
  4205899778,
  1178608129,
  18084109,
  4205506562,
  1178617385,
  4211601410,
  4026680896,
  1179843387,
  781065,
  4026615337,
  4171102719,
  1154686995,
  4055577089,
  4169994111,
  3624869907,
  176222667,
  253817274,
  35713103,
  1178617385,
  4031758120,
  4026665504,
  3889232519,
  1074660136,
  553656864,
  4043589160,
  4026598688,
  1179253244,
  4026680872,
  4043635493,
  4110682568,
  1235516052,
  4026680872,
  1183054423,
  1178617417,
  4212715522,
  251720123,
  2170155712,
  1177044545,
  4181127170,
  153153801,
  3521791441,
  1234781736,
  4198690818,
  4068485120,
  4265640318,
  4031710992,
  4043574016,
  1175978944,
  4043589177,
  2466253536,
  4210618370,
  4043785808,
  4026663200,
  1180302067,
  4026680912,
  671152652,
  4068493017,
  4265640292,
  1233651472,
  4026701824,
  1174927867,
  1179666821,
  4193710082,
  4068492639,
  1163428182,
  2169762432,
  1997601856,
  1176522624,
  4026680889,
  2148006071,
  1199079430,
  1617076357,
  1116315688,
  3900197251,
  4294903859,
  56684804,
  4043589144,
  2466382240,
  4192858114,
  4068485120,
  4265640246,
  4111009552,
  4110711296,
  1177647552,
  4110698056,
  4026694624,
  1180236465,
  18936070,
  4205637634,
  1943074052,
  2567128600,
  4026700545,
  1231616677,
  4026680904,
  4044028379,
  1182926464,
  1231308376,
  4191481858,
  251720122,
  2165305984,
  4068485120,
  906068236,
  2802908224,
  1178158624,
  4168151042,
  2968031245,
  1624890008,
  1489000605,
  1230569471,
  4026701825,
  671152542,
  2163733120,
  118554176,
  1176516098,
  906249785,
  4166709250,
  735963163,
  1613144162,
  1614258291,
  3777257499,
  4294959525,
  1746486843,
  830752296,
  4169986050,
  1176520249,
  4201836546,
  1178158624,
  4165136386,
  3768967204,
  1176567807,
  4163301378,
  1176520249,
  4200919042,
  1178158624,
  4164218882,
  3398983704,
  1233799305,
  1247234374,
  1245661486,
  3785744676,
  1145242968,
  36897586,
  160777561,
  1229063513,
  574898996,
  606675524,
  1163086138,
  598016819,
  4294926513,
  4026615328,
  1176567807,
  4026680889,
  1209661457,
  1614962833,
  4294926419,
  4043777535,
  1177094728,
  4026680864,
  1177155672,
  2550239235,
  4166250498,
  721459971,
  1227084128,
  3204982784,
  4043589201,
  4026663040,
  1176565824,
  4292669441,
  1176520249,
  4196069378,
  3495177727,
  1176520249,
  4195676162,
  3537648897,
  1226130976,
  4293062657,
  1614438441,
  1267918875,
  4294921123,
  1178618127,
  4178702338,
  1174751501,
  4026701826,
  3931175180,
  3580101381,
  1461779520,
  1176520969,
  1719727366,
  4026611208,
  1092222919,
  4294920650,
  2007037188,
  1178093121,
  4176998402,
  3758562821,
  18416,
  18584,
  18784,
  18720,
  101773574,
  1177869083,
  1146481412,
  4267712096,
  4070594352,
  3930087660,
  4034936832,
  2600804517,
  926088708,
  3904745479,
  4265644016,
  3869751056,
  671127808,
  1180286744,
  637462429,
  4110739339,
  1179219328,
  1259619880,
  4026681876,
  1176565773,
  4026616083,
  1233846153,
  1242628095,
  1225672232,
  4161466370,
  1179141673,
  4172345346,
  1178682885,
  4026680888,
  755038398,
  671144459,
  4232108553,
  239097616,
  1616243456,
  4043716708,
  1142948896,
  4031768511,
  3888255184,
  18416,
  18784,
  18584,
  2962339312,
  2432827398,
  926875162,
  2467207682,
  450062915,
  570428187,
  930151490,
  2617403651,
  878482177,
  596339009,
  2466791499,
  587239939,
  4031734691,
  2467107779,
  2584255233,
  923335746,
  2466539747,
  3506449152,
  1780736165,
  721457925,
  3768635392,
  3106633955,
  2584255237,
  2600571660,
  3574022931,
  1276002,
  3489671937,
  4232307182,
  2467047280,
  4026705935,
  4272355606,
  1756563259,
  570499585,
  1124730641,
  1641703664,
  118554144,
  3674220544,
  4026654875,
  601946719,
  4232250715,
  2044921712,
  1756541355,
  553722113,
  1124140872,
  2583978321,
  416481435,
  855937801,
  587240198,
  2601095946,
  1746573578,
  240844883,
  3523232409,
  4131446914,
  1786057592,
  1756567789,
  570761733,
  118038786,
  2638602,
  1633328911,
  2601304318,
  3489671936,
  2583814512,
  704682767,
  3784956672,
  704670178,
  3785480960,
  508197025,
  541073,
  4200656897,
  118554176,
  467368098,
  4232183954,
  587413360,
  1671657825,
  9018116,
  2040731737,
  10197508,
  4262926547,
  4131391293,
  1746540408,
  1785731602,
  432037914,
  4232052778,
  2631536,
  4160696384,
  1650523435,
  320073807,
  4031725635,
  1776357972,
  4232200266,
  1075001096,
  1074855961,
  4031762689,
  1646334403,
  587557042,
  553722629,
  1124796169,
  408642003,
  1780703571,
  266038178,
  1125318811,
  2029216675,
  2600628835,
  2600672538,
  2601365827,
  3657771776,
  2567084802,
  1741384283,
  1741908619,
  1781623715,
  1117958811,
  3779645440,
  2148205211,
  4262107918,
  2953918270,
  4267752944,
  950470448,
  3881829888,
  1788909830,
  1753835535,
  2432736006,
  1750821153,
  552605705,
  403244544,
  1928160,
  536877065,
  545820679,
  1115882816,
  408801793,
  704680199,
  2583747074,
  2466257619,
  2600476675,
  1126891562,
  3493085699,
  1253888,
  3506449152,
  2029248786,
  1894986497,
  721447155,
  4131707398,
  195784959,
  3506520707,
  4187025409,
  4232258305,
  788539248,
  1760809280,
  3660851968,
  237699112,
  3624020752,
  85664704,
  553654504,
  4026571264,
  2600533817,
  124845123,
  4232092416,
  2836346736,
  4290965505,
  855743242,
  2600899338,
  2466657036,
  2680605,
  4270256128,
  3104879296,
  721948267,
  2600522178,
  509090002,
  450052483,
  4026531864,
  2998992505,
  240892176,
  3518311176,
  248650578,
  1096434259,
  4267763633,
  1760573232,
  1079548672,
  331608143,
  3889315928,
  1746639625,
  3674221312,
  3727452,
  4267634688,
  3103830720,
  553851007,
  1763844099,
  1077504355,
  1107761363,
  3769356288,
  3640672954,
  2583748776,
  2450201042,
  3623895699,
  1117249698,
  3768572160,
  721447155,
  3762674176,
  925957728,
  459119367,
  2466716027,
  1081960693,
  331608143,
  2601271389,
  3506449152,
  2600724386,
  1763881331,
  416442779,
  3624485527,
  2015075075,
  412811419,
  1117428235,
  4031763202,
  2467111845,
  2584189702,
  412837979,
  930151493,
  705695258,
  583063554,
  412812562,
  237633577,
  3624020496,
  85074624,
  4232255657,
  4232124272,
  2583705456,
  4026640399,
  4272357146,
  3883075384,
  1763928482,
  2044860571,
  412811410,
  3886029055,
  1118765114,
  4064464917,
  1781661696,
  2148536235,
  930151489,
  3735592,
  722472507,
  599840770,
  418972955,
  4026571264,
  2600533654,
  124845123,
  4232243115,
  3892017008,
  2567207074,
  2819555474,
  4277006337,
  121175718,
  2819555369,
  4279758849,
  2601490945,
  3657443840,
  2032330370,
  721886803,
  587388964,
  2028168099,
  10197252,
  2567248075,
  1483210889,
  1116231769,
  2567295256,
  2433036545,
  3639886474,
  4263549697,
  1260271376,
  1079220737,
  3869336099,
  1260100097,
  4232157448,
  1074407176,
  4031762690,
  408035749,
  3891347539,
  331608143,
  31188974,
  1259634699,
  595027993,
  389610563,
  1209155659,
  1124825201,
  415827913,
  404476672,
  2600637185,
  2978180763,
  721448915,
  1764809485,
  3658098688,
  598077519,
  1073846529,
  1175179264,
  2483262209,
  4160684052,
  4031774154,
  2466780099,
  3891698691,
  2781062595,
  1074660176,
  1539464130,
  308720,
  4263030919,
  4064294709,
  2466595548,
  413100611,
  410751746,
  1778619136,
  410751745,
  721447131,
  3766538496,
  859872002,
  1760172125,
  1795396355,
  2583737170,
  1792174825,
  3491644042,
  1116349953,
  637590528,
  1813158402,
  3509076634,
  2583765792,
  2148728864,
  4160723203,
  1781267833,
  3660131072,
  3506449920,
  595648607,
  89876541,
  591403245,
  536910337,
  1646428179,
  2550194244,
  1802005318,
  3655025286,
  3890030081,
  1116956730,
  2049691653,
  2600515867,
  721451547,
  637653317,
  1748688906,
  3490136723,
  3106634283,
  3492949504,
  2048629504,
  3509463808,
  3762723,
  1646402714,
  2105888,
  4160716890,
  1780743491,
  1646476034,
  1780194048,
  3660065536,
  1748724514,
  1117398272,
  3106328837,
  1813879554,
  89858944,
  4064286957,
  3753116,
  2550333474,
  4255510528,
  124845124,
  536945472,
  2152962561,
  1612532489,
  4261976837,
  2953262901,
  589348336,
  2136577,
  2567143443,
  4246140927,
  721447467,
  620812998,
  3204507553,
  1074660152,
  4263030914,
  2466330428,
  3507685251,
  1136653888,
  3641787033,
  1754942217,
  1647489,
  696206225,
  1109055747,
  538169345,
  2600550976,
  926744072,
  1198567426,
  3891732491,
  3891601421,
  1074661376,
  3342532116,
  3574531971,
  102441936,
  1259300890,
  1847263249,
  1082863902,
  1259197702,
  857061642,
  570438655,
  1612341338,
  3574335299,
  3237955593,
  1807949824,
  851701839,
  835190809,
  1615486986,
  1658347530,
  4261687297,
  1198573370,
  1074921724,
  1074659852,
  1074661388,
  308720,
  2961506317,
  926219801,
  13258283,
  2466322834,
  1783064659,
  266012059,
  553027,
  4160655874,
  587266561,
  3674292888,
  428015808,
  1260622595,
  2993518619,
  536916571,
  3506520747,
  264268e3,
  4234080256,
  326694464,
  1646264382,
  910208258,
  587208959,
  1747673395,
  578859507,
  89286683,
  26936537,
  855706843,
  52103625,
  411703899,
  399066073,
  1759592459,
  1659069090,
  3657705728,
  596121810,
  1117390171,
  3397638,
  33616449,
  2105600,
  4172740607,
  889481763,
  1646402714,
  1117581888,
  1119754422,
  990040531,
  2600559139,
  926219785,
  3186667525,
  1074660200,
  1074660184,
  2961683952,
  1376268,
  4263219971,
  2466592563,
  1754942270,
  1647490,
  696206225,
  1109055748,
  538169346,
  3763552832,
  1108888377,
  3765096448,
  261817731,
  721457922,
  3764703488,
  788663303,
  3764443392,
  102441968,
  2693347,
  2466316312,
  4243320832,
  537180424,
  2156516,
  4240240640,
  510132230,
  4026538240,
  1116142775,
  570872307,
  1112752186,
  2600616282,
  5978881,
  595597522,
  1083376859,
  788482595,
  1750257931,
  110235282,
  721437587,
  3112161759,
  86262572,
  537637356,
  771811264,
  2018630615,
  3671343758,
  428998902,
  1758619793,
  3890823178,
  3508416257,
  3001303852,
  3521915904,
  2567110698,
  4160657409,
  536934931,
  4262173445,
  2953262899,
  578862576,
  2283490062,
  1074987049,
  1095975514,
  1113268864,
  1125778002,
  601397249,
  4196071422,
  2811881,
  2550372609,
  4253413376,
  537257955,
  3204507532,
  1074661376,
  4294507774,
  1074660192,
  1074660156,
  374256,
  2962030604,
  926809625,
  4160721671,
  4270062537,
  1784874768,
  3674221312,
  2028724471,
  4232215394,
  2570096,
  2285582168,
  257033562,
  842053922,
  705708058,
  3773354240,
  3558999323,
  236611939,
  3506645520,
  1814176640,
  446367067,
  3103943778,
  2253923,
  1746285216,
  572334336,
  1077022454,
  661716033,
  3110497510,
  1735457857,
  89294906,
  704712530,
  1818480671,
  2345731,
  860365312,
  570934023,
  2024376379,
  1075448347,
  3491119761,
  1108550150,
  550097171,
  4260950016,
  3657443328,
  537977014,
  402700545,
  4251908093,
  4262042375,
  2953656125,
  1176092144,
  100671728,
  570550237,
  637553492,
  1612344310,
  120651427,
  4265634403,
  4031723280,
  1789923924,
  4232210979,
  1079654200,
  3674548736,
  4232126839,
  1078003512,
  1078610506,
  655425088,
  655425088,
  120716963,
  4026540140,
  2416311738,
  1797286754,
  124320834,
  563540047,
  508172937,
  507658641,
  2999533968,
  4026559154,
  561511977,
  1789018193,
  4031727252,
  1180897811,
  4232200282,
  4232189704,
  4232124272,
  1261840240,
  991205893,
  4232265811,
  4232251168,
  4272097056,
  4064544562,
  1781203456,
  3375130,
  859011874,
  570847258,
  169576507,
  3489743379,
  119598592,
  4265634027,
  1790129936,
  3658296064,
  844365858,
  2065926162,
  1835184450,
  721445490,
  4026585394,
  671153367,
  3884568576,
  721451811,
  4026585386,
  587332749,
  1974673493,
  4252037120,
  3660130304,
  253455587,
  3506645762,
  1226394136,
  1636907777,
  4232192513,
  1756247920,
  3154432,
  4026575112,
  587267455,
  4272119923,
  537134899,
  1445493097,
  1818465282,
  1831047937,
  1822659328,
  4160580834,
  3887856453,
  507584512,
  570427913,
  4160561920,
  3889102068,
  120651360,
  537192413,
  3880600128,
  3891994636,
  1074661376,
  2781062595,
  1074135040,
  2899181775,
  2961552880,
  4262825985,
  2466461499,
  604007435,
  721447908,
  43702786,
  3511233024,
  1745721345,
  2064280326,
  3489940142,
  1629890048,
  621588794,
  2971852863,
  1775135050,
  839129490,
  425419298,
  2550249835,
  4274583551,
  587202565,
  4160643619,
  2600728733,
  926678533,
  2953117736,
  85638640,
  3141668118,
  1791650189,
  447550235,
  3279661,
  721433100,
  4064336395,
  404439040,
  9586703,
  536877074,
  906059792,
  3522178564,
  4064339929,
  3096576,
  3707781765,
  70778887,
  1183073048,
  9586694,
  1180702738,
  1611668461,
  3890878939,
  1114449162,
  621864905,
  3204507643,
  1074593796,
  308720,
  4262899847,
  2466592568,
  89858944,
  1266967171,
  570460187,
  253429019,
  4064391443,
  1083834880,
  1658986503,
  4240371712,
  1117266688,
  1266539009,
  855738715,
  2466382619,
  859570211,
  712996890,
  571529220,
  4064309274,
  2158179075,
  2036431136,
  4228708349,
  4064307813,
  2830936,
  2466329408,
  536890225,
  855725723,
  1759566337,
  4026535872,
  4064410083,
  1646264832,
  2105600,
  4160658177,
  523869,
  4031746051,
  4064285635,
  1231434320,
  704665738,
  1797446417,
  1116838146,
  3067917,
  1760704156,
  3494980096,
  853016618,
  2971826194,
  2566979616,
  4194367487,
  721447475,
  1780734741,
  33616449,
  1646473986,
  1138553408,
  2567045152,
  4160624875,
  523827,
  2667821312,
  559704611,
  2112258,
  4160709155,
  2161727,
  4160723201,
  788593123,
  3765817600,
  2566979616,
  4207605758,
  849084458,
  2970839251,
  721447443,
  1759762969,
  3658885888,
  771779886,
  1814810657,
  1113213250,
  4064297299,
  990065242,
  2118795,
  4160723201,
  1780743941,
  2149206589,
  861598272,
  1228546815,
  2600817866,
  926481926,
  3186667527,
  704671018,
  2150579,
  4160723201,
  1852570031,
  1779623853,
  3672713728,
  581300303,
  2059315,
  2466406882,
  923310850,
  1119057947,
  1748752862,
  1100680859,
  4064326499,
  2023891200,
  1083271291,
  3508879883,
  1074995718,
  3491834626,
  2097201,
  4241160191,
  2105604,
  4225824767,
  2416143659,
  2981671347,
  4160553008,
  2990603987,
  861598272,
  2566998554,
  2600686800,
  5898272,
  1125345827,
  4160709155,
  587267765,
  1697335829,
  2149214755,
  3888592385,
  3890852464,
  842792994,
  989952019,
  1880339035,
  3691522816,
  899420635,
  2125843,
  1626315009,
  4199086078,
  2032396189,
  2992323329,
  721449251,
  3877362432,
  1898128131,
  5994851,
  3876942179,
  1074660156,
  1074987168,
  1074659328,
  4294934528,
  2961946096,
  2416246805,
  4262826242,
  1062712,
  818422016,
  4026569481,
  1246559024,
  412850949,
  721756672,
  1813305647,
  3015407651,
  3117569,
  935601664,
  556868160,
  1614676008,
  4263442429,
  3695133360,
  2630145,
  4026531857,
  671152710,
  2677266,
  1262363264,
  1826173128,
  38959235,
  1108426906,
  3764179200,
  553722368,
  4026531880,
  671152692,
  3764378112,
  14359619,
  2600605924,
  3272002566,
  4064600089,
  1813250304,
  2015510681,
  2971832577,
  3519687425,
  50393672,
  1751356161,
  244927020,
  1124730505,
  553621762,
  2583781386,
  1109024843,
  940691713,
  2601072895,
  926481925,
  3186667531,
  201454144,
  489191459,
  2600964871,
  3719774899,
  15859747,
  1486566156,
  1085425250,
  2583794180,
  3489874458,
  2567202874,
  1614430986,
  139523,
  1074465243,
  404291739,
  2433127171,
  1116969734,
  2600718595,
  415249921,
  1746003935,
  1117362949,
  1748619523,
  1125751556,
  839147577,
  553773038,
  1887649867,
  2621450,
  4191547392,
  3674220544,
  3885492128,
  2630144,
  4026531857,
  671152588,
  3885488896,
  3204507575,
  460587178,
  1074921724,
  67100672,
  4263097614,
  83937080,
  1258884224,
  3406239771,
  4266672731,
  295384848,
  3590142721,
  1151087361,
  1125187595,
  1074282522,
  4262019856,
  3171862328,
  1075036160,
  118554249,
  2990538956,
  13191701,
  62976588,
  1125668944,
  393280580,
  4065085969,
  1494352832,
  184632090,
  1126236932,
  51645203,
  151012131,
  152190984,
  4232200218,
  1125123952,
  1125663496,
  169544201,
  570479098,
  393280578,
  260638465,
  4232322268,
  4272494448,
  4232120112,
  1198540656,
  1075052036,
  3342269977,
  3523217920,
  4262048448,
  1198573366,
  939769776,
  1198576381,
  3342401049,
  1225699624,
  62018,
  570431552,
  4262027274,
  1198573368,
  4263228686,
  4131702577,
  587297535,
  1116801921,
  587255814,
  705695298,
  1241829634,
  1096499842,
  3341942283,
  3171811352,
  1074660188,
  537403391,
  1175762416,
  1293372695,
  3052462084,
  1293307158,
  335606336,
  1175406086,
  389414426,
  1176613890,
  587286049,
  581300303,
  655425088,
  4180604925,
  4265661716,
  4265613072,
  1176639248,
  661716035,
  930151490,
  654394937,
  432604991,
  4232463875,
  4232066928,
  1177040752,
  4209833981,
  4262116368,
  3186640693,
  131840,
  66304,
  4262901011,
  4031727421,
  554181285,
  4160561416,
  3574266119,
  386989632,
  386989632,
  4232157440,
  2550204272,
  4160702978,
  4261871245,
  3172353853,
  536870912,
  4262969312,
  3037280057,
  3641326083,
  50391633,
  3506833307,
  3204454418,
  3221801224,
  3556459152,
  839064082,
  973197315,
  1417895051,
  3154629115,
  389676551,
  1175078672,
  3220185344,
  118554246,
  973293188,
  126081291,
  4031762697,
  1129919233,
  3204454418,
  453310528,
  3556459152,
  839064082,
  973197314,
  3522974849,
  4272309856,
  1198524208,
  4263165936,
  1174652720,
  1141027114,
  1116782594,
  3556496380,
  448806928,
  3341876746,
  3219146608,
  3342532121,
  1174648080,
  1142599970,
  3222325520,
  3556459152,
  1180768960,
  4262020620,
  3171960634,
  4263163191,
  2466330429,
  102441744,
  2104004,
  4277860349,
  1812799744,
  1074821290,
  939637024,
  4262107905,
  3174971197,
  555114,
  216269284,
  1115829512,
  553637889,
  12838898,
  81352939,
  1116474569,
  26989315,
  1117523163,
  805427688,
  3044075503,
  917509,
  1195048469,
  4275369981,
  536918296,
  1195048453,
  771800432,
  1040306426,
  1119164790,
  3201269,
  4274452477,
  3505399808,
  1081417729,
  1135087149,
  3052988396,
  4262789127,
  4064560958,
  620787374,
  2693518,
  3693938,
  889270576,
  4275238909,
  3522571534,
  1195310597,
  3040329208,
  851972,
  926219803,
  2466324736,
  4275632125,
  118554144,
  331608143,
  1625498113,
  1663201378,
  925957728,
  4064305635,
  2158191360,
  1814804757,
  3105585307,
  620831743,
  1881355324,
  4262173441,
  2635572,
  3052977470,
  983046,
  4270391316,
  1758594834,
  1099570769,
  4232126721,
  10299248,
  2162730,
  4284610559,
  124845125,
  3700773,
  2752685,
  4160710881,
  4232445784,
  1626802032,
  120782505,
  3052453368,
  503943,
  2449641731,
  926416404,
  234245,
  868784642,
  604008474,
  1993763,
  2600571649,
  2014918152,
  3691135649,
  1113859089,
  537321538,
  1075341427,
  3494062082,
  1075472434,
  3855680,
  1746219716,
  1084367361,
  3493413397,
  2973407746,
  851968058,
  4064311445,
  1084891648,
  3509535251,
  671350821,
  2583941383,
  3509135872,
  253560411,
  3691004585,
  2097189,
  4226480125,
  671125504,
  2583812888,
  416481475,
  1759209626,
  3575070739,
  2701256,
  4160684088,
  553974215,
  4160684088,
  1118632157,
  587321602,
  3758243928,
  85682291,
  3107509497,
  4261714693,
  2111287,
  3186667527,
  3886822401,
  3891633152,
  4263163191,
  620771130,
  1763732460,
  2974847745,
  102441968,
  4160559296,
  587528469,
  875782437,
  1125349410,
  4270026787,
  2600535827,
  926613002,
  29998391,
  587673870,
  3867623897,
  308528,
  897157,
  926219800,
  139532,
  2466293761,
  4206557181,
  587315592,
  2583773355,
  1125785868,
  2583859713,
  1125820417,
  2583925250,
  578831123,
  1126302290,
  4160590595,
  2600532647,
  926219784,
  3174084613,
  4262966643,
  2466330421,
  1808146432,
  2983431347,
  1580530,
  4160716753,
  3114336207,
  570556467,
  1880765235,
  2015050498,
  3624086399,
  810033419,
  4290967551,
  856162355,
  2970845147,
  4160561152,
  587266051,
  4270023283,
  2600535827,
  926285319,
  3044064630,
  4262985732,
  4160710461,
  2970681062,
  4160684064,
  4262001567,
  3178260285,
  308595,
  926481946,
  1791060610,
  411800321,
  1098980936,
  1055323,
  240979537,
  4256626687,
  671134400,
  1626149,
  4256233471,
  671134400,
  1117442079,
  537581826,
  3759555136,
  3522839209,
  3041893,
  4031723072,
  536945573,
  4160709091,
  603782545,
  1646278916,
  2125835,
  553648179,
  4160645858,
  3109616137,
  2600548369,
  926481930,
  1117437302,
  1118427359,
  688443869,
  3889877216,
  2979753259,
  899425024,
  596664555,
  3238562,
  89849888,
  3523625626,
  4209965055,
  4064832035,
  2149188096,
  4160743393,
  3891788243,
  3888324625,
  242960,
  1194982938,
  4031755890,
  4026540170,
  3059939425,
  1194982922,
  3213933840,
  4263097605,
  4026537780,
  3154442245,
  4262019152,
  3171161908,
  3040853904,
  1463680539,
  4160692296,
  1136983275,
  4160692296,
  1136721127,
  124845124,
  1137359874,
  1079050578,
  4031725768,
  4031713505,
  3523219998,
  444596306,
  3523231948,
  4263510528,
  4262135568,
  3174979389,
  4263228914,
  654362430,
  1619272707,
  1745709315,
  1627734037,
  1144482054,
  3238544423,
  3589553153,
  4262151736,
  3186804542,
  3342073364,
  3758235648,
  3342073364,
  4140179484,
  142635263,
  3210748675,
  1945695811,
  990443520,
  3539680008,
  3342073348,
  1174620016,
  281276495,
  120651360,
  120651360,
  4262901015,
  553731895,
  1132530704,
  4026531848,
  1174599705,
  587286040,
  2567018753,
  4266850300,
  3574387981,
  386989632,
  386989632,
  3389434369,
  393280579,
  930151489,
  4160592640,
  4261869673,
  3172878135,
  3342269973,
  4031755532,
  1082266142,
  138625800,
  283242575,
  444596425,
  1079525512,
  118554144,
  3342269957,
  3051404556,
  570470539,
  1654811604,
  1258899720,
  1800495243,
  2432971016,
  4145086e3,
  2449790720,
  1791641861,
  3574269650,
  1657490180,
  4253808636,
  1074135040,
  2899181569,
  1074790400,
  1526595600,
  1754352234,
  574011713,
  3221356576,
  3522968065,
  1969365516,
  1663187470,
  1248139227,
  1737705573,
  1264936915,
  553738264,
  1347945225,
  1231233796,
  1183617793,
  152652642,
  1744848480,
  3506717320,
  1611662424,
  1180723216,
  2550227267,
  2415998977,
  3522242560,
  1331448667,
  1938178,
  1681794561,
  4064373820,
  1613308167,
  885613372,
  1673077247,
  1622762233,
  806617144,
  1488528056,
  3522963712,
  3490331649,
  822656896,
  1617610764,
  956457067,
  1756025338,
  911565050,
  1626990568,
  1132356345,
  889737034,
  3440330340,
  1625540367,
  1144376591,
  4145086e3,
  3557086730,
  125893697,
  662830147,
  4269850432,
  536872725,
  534702224,
  587723329,
  1611897346,
  4232268606,
  4232402800,
  4271912816,
  1262225205,
  1755007539,
  4232200211,
  1261844336,
  1750803457,
  930151492,
  4031728439,
  1295192771,
  1616511016,
  806379546,
  572037377,
  4241029119,
  4232061208,
  4232124272,
  2819952,
  869288495,
  3271805443,
  4160626692,
  4232380257,
  4271900528,
  1294665526,
  1659642115,
  2583784683,
  2466398243,
  1311253259,
  1487946313,
  1075851780,
  403249691,
  3522701856,
  1112014874,
  4232067592,
  1137256304,
  264906248,
  265822464,
  1117669012,
  595018056,
  1984097,
  4279433215,
  1242841158,
  1827234454,
  1079208594,
  1075943426,
  4278777855,
  923335744,
  930151488,
  124845123,
  1242798850,
  1611728409,
  121110176,
  1750813457,
  3760275467,
  1074626560,
  1073807412,
  35782656,
  1073881088,
  1074692096,
  262908418,
  1074757632,
  1074725120,
  1074660136,
  1685645608,
  1073872896,
  1074659852,
  1074987008,
  1074921724,
  1075036416,
  1073848324,
  1073840128,
  930151489,
  50393665,
  1355882736,
  4267374591,
  1248797440,
  4026571012,
  4271963527,
  4269803321,
  1265370904,
  4160692433,
  1769037,
  839424260,
  4252692480,
  121241248,
  674151,
  849889383,
  1718295619,
  4271923219,
  4064479034,
  415892360,
  1124279104,
  1620271187,
  1628659923,
  1611873056,
  194734987,
  1669911292,
  194734987,
  4271952636,
  1264256827,
  228327450,
  3272618688,
  3522970266,
  4160505944,
  1264123032,
  840433690,
  1117438736,
  570479100,
  1671064531,
  1107359296,
  2191138854,
  4262524927,
  3657574400,
  2299677264,
  4271932058,
  1263470396,
  68832335,
  2121754,
  1746608384,
  855176768,
  4227135487,
  838399552,
  393280576,
  124845121,
  944767008,
  620805968,
  588587728,
  3014697,
  542901778,
  4214421503,
  251685008,
  142623065,
  989938014,
  1745932789,
  124845123,
  1119036401,
  1113276827,
  2516947718,
  2433174330,
  4263536731,
  1118517008,
  1810553643,
  1796276243,
  2432854866,
  587174403,
  2567176224,
  1667073626,
  4212717565,
  118554144,
  598077519,
  1244602864,
  1829986531,
  408618505,
  4131480355,
  2158166784,
  588051008,
  1885690065,
  3674227369,
  2351195,
  858278439,
  3273771553,
  386989632,
  4160684064,
  604044601,
  737254149,
  3772963072,
  4160692402,
  458145,
  4160692371,
  4232117661,
  3368712,
  1851395,
  3506520068,
  348385359,
  4198336,
  2600865782,
  570442502,
  930151490,
  1259479040,
  1242851419,
  1125187793,
  1115918338,
  1766578724,
  1770734366,
  133403394,
  4031764737,
  3759875237,
  1074790608,
  1074626580,
  1074790400,
  1526595584,
  1073979396,
  8390336,
  1074016260,
  1074987168,
  1073885184,
  1343226888,
  1074659852,
  1074659328,
  1074660160,
  1073840128,
  3674221568,
  4160544931,
  3892099970,
  541845499,
  4198955007,
  3575579395,
  1297501013,
  1314286297,
  3574989643,
  1253889,
  1108427563,
  1614008328,
  2583927042,
  1612270417,
  570581082,
  3885264986,
  1611876943,
  257622851,
  855722062,
  4160701272,
  587332219,
  1613972267,
  737254151,
  1263196648,
  4267731035,
  539899696,
  4247320575,
  3657440771,
  537911392,
  4246927359,
  3674220544,
  4267761751,
  545273648,
  92293953,
  2342152729,
  1115786203,
  6148913,
  424560702,
  3626779270,
  2097149504,
  1166285008,
  1116656423,
  1102629,
  1125656065,
  906117168,
  1127235598,
  1211546088,
  403832914,
  536944641,
  1127221062,
  140221956,
  1634730139,
  530643,
  3393249281,
  1117438016,
  587584507,
  570565381,
  1125320466,
  1210817028,
  1654743379,
  4160709349,
  541981811,
  4242601983,
  3657443328,
  4267763507,
  4262725424,
  2466854717,
  4167628797,
  4163434493,
  4173002749,
  570425379,
  2110268,
  4160647194,
  2601123831,
  926809604,
  4267763485,
  3890218800,
  118554176,
  544532475,
  4240373759,
  271105,
  4232288774,
  637544304,
  1753868074,
  1259556114,
  1754444593,
  3508733778,
  1746627370,
  553713714,
  4064320258,
  4160491522,
  3760192598,
  1074790400,
  1526595584,
  1074802732,
  1074660184,
  1074798636,
  26e5,
  1074659852,
  1075019936,
  537403391,
  1075019776,
  1343226888,
  1073807360,
  1074661376,
  1746627370,
  3520670208,
  3570862043,
  1194393184,
  536955514,
  100664067,
  1355833360,
  3209691456,
  4160490368,
  545520370,
  4235655167,
  1232423540,
  3674220544,
  1265950940,
  77367835,
  1624509604,
  614528576,
  261817371,
  1124800795,
  1750294547,
  3673959168,
  671097089,
  3771456256,
  1265247239,
  198871515,
  98058257,
  186321498,
  230699265,
  1076052002,
  68308069,
  1612776219,
  1621115674,
  1625450657,
  570450018,
  400255011,
  475676691,
  3522767870,
  1676360638,
  4131398400,
  1663762688,
  857754203,
  991912939,
  1674797843,
  1712415913,
  547365144,
  88099415,
  1666277841,
  1662214547,
  1667957851,
  4204918780,
  4160692313,
  33618199,
  578868483,
  101862224,
  2600820762,
  3624610801,
  4285462524,
  4160813053,
  536879366,
  4219009020,
  1212817664,
  4220778495,
  553666633,
  33616449,
  4194367487,
  16839233,
  393280576,
  124845121,
  620776004,
  869297131,
  3255028483,
  553621761,
  4177983487,
  2705028,
  4160692431,
  2600597761,
  10110561,
  1352223548,
  4232073368,
  1486559088,
  805388299,
  119211776,
  247480728,
  4272494637,
  2600535857,
  2466329345,
  930151493,
  725654273,
  4270379484,
  574621468,
  4232192832,
  2583779184,
  661716035,
  4160692402,
  129999,
  4160692371,
  195531,
  4160692340,
  2600860615,
  3640667121,
  1260838994,
  1078460440,
  4232265811,
  587269920,
  570499841,
  1125320466,
  1277270276,
  412836299,
  2600886603,
  4160712867,
  4160748517,
  112458727,
  541643855,
  4170905599,
  3561162624,
  1885742079,
  1209561123,
  4064551168,
  4160684544,
  4064606611,
  4232052992,
  4232124272,
  4160489328,
  3724605757,
  3878445073,
  543433477,
  3879403546,
  1073848324,
  1074036736,
  16429056,
  1074987168,
  1074102272,
  1073815552,
  1074823168,
  1343299700,
  1343226888,
  1343225856,
  1343227012,
  1074921472,
  2781062595,
  1343227008,
  335527936,
  1226590747,
  566255633,
  101272091,
  554393873,
  1666271770,
  4267729873,
  3886286640,
  2308655896,
  98276098,
  588305665,
  1181434654,
  1452941832,
  1881305190,
  3685755392,
  553722655,
  1083785235,
  102441936,
  3539995024,
  1670984452,
  9521933,
  4064286921,
  1615532822,
  605036549,
  1076038195,
  1208566531,
  403833042,
  588669011,
  3885260875,
  1074143392,
  2899181570,
  1074143232,
  1073938432,
  1074987168,
  1073971200,
  1073905664,
  4263163143,
  1225275186,
  4026569473,
  1092220943,
  1621379402,
  1247363482,
  4294926485,
  4262107905,
  2953000754,
  4211406941,
  18584,
  926350875,
  1174713592,
  4054730253,
  4181067265,
  477854466,
  477352196,
  4262182132,
  1192765238,
  855700423,
  807663701,
  570684359,
  306375428,
  285471687,
  289532676,
  259015,
  272689924,
  1011020743,
  236253711,
  3759994942,
  2600580104,
  926350859,
  1206959112,
  3204507609,
  1120617069,
  1106330353,
  1107903159,
  1105675119,
  285406151,
  572309506,
  4160692480,
  4081563826,
  8982791,
  424269044,
  4263097624,
  572540729,
  4169857023,
  1194982921,
  574668056,
  3095721983,
  1175650330,
  4026544740,
  4270307439,
  147457810,
  4026621056,
  1087373831,
  126976,
  120782503,
  4034873200,
  3758098176,
  276768512,
  3342859802,
  4166067712,
  620773414,
  3206299666,
  1344731218,
  4043718781,
  1097598465,
  4031168280,
  1073759744,
  3222322968,
  252243990,
  570478827,
  4262084946,
  1198573375,
  3052484352,
  4160694016,
  3904765919,
  3764797681,
  3052411611,
  118947463,
  117502079,
  4292147199,
  4272375312,
  3186624310,
  926744091,
  701946,
  536870913,
  4291033087,
  267425280,
  412143617,
  2600548353,
  926744075,
  1687034,
  1175172600,
  445793793,
  4292212735,
  41481796,
  3052986368,
  1176323588,
  4160697088,
  507641812,
  33679893,
  2162720,
  4160691199,
  4272422823,
  3187148599,
  1175078419,
  118685320,
  1206970669,
  654329492,
  570443454,
  1183991440,
  4020684,
  1485164544,
  1610807388,
  1483144164,
  1780267282,
  4177853189,
  4226373790,
  2970770022,
  1350908420,
  839135748,
  3521718816,
  4226164225,
  923053672,
  4173344544,
  3521028124,
  4272440946,
  3904702258,
  3053144048,
  118816392,
  1175995905,
  4160730126,
  264568733,
  1126284295,
  110865,
  4284610559,
  120913576,
  3912089083,
  4263002615,
  623150911,
  4043544577,
  4160684420,
  654376759,
  1176577279,
  4160690520,
  3104309058,
  1174843784,
  2550307073,
  4160701962,
  2972647337,
  2567084544,
  4160722945,
  3758358435,
  2567084033,
  4280219647,
  1006708481,
  2550191589,
  4160723201,
  891354903,
  3520540004,
  2269117960,
  2180507837,
  658243092,
  4160730372,
  264306525,
  4262780932,
  3036948283,
  4283889663,
  3216552304,
  407454272,
  17822065,
  4262780938,
  3036948283,
  4283103231,
  805419280,
  3758176519,
  553656320,
  4197906431,
  4261723148,
  1192765243,
  926940695,
  4160730395,
  327639,
  2550191372,
  4160723201,
  2550202181,
  4160723201,
  671154132,
  4232369410,
  3758163728,
  281276495,
  4261919774,
  3170907967,
  1745073424,
  1610815643,
  1112676492,
  4026555552,
  3522951192,
  120848038,
  3037773072,
  412837891,
  811011,
  4270196882,
  3489924887,
  4026584065,
  973207578,
  553701882,
  393280578,
  121110182,
  4270243088,
  1263208210,
  143222809,
  1897452540,
  4272304641,
  1198524210,
  119078534,
  855926795,
  4272316427,
  1262683960,
  118947462,
  143222809,
  1616434172,
  121044646,
  4263069552,
  3040360242,
  1745158156,
  2760832,
  4292605951,
  110305280,
  725094043,
  258527736,
  4160731648,
  15269860,
  4160731648,
  1746599905,
  3556509906,
  425272584,
  1023527172,
  3288644114,
  3154694650,
  926088713,
  3040066864,
  4292474879,
  2550145372,
  4161597440,
  572561665,
  4287952895,
  2550176001,
  4291688447,
  1077143741,
  3760922972,
  4026578177,
  939849769,
  4161269760,
  574627073,
  4286773247,
  120913574,
  4270243073,
  4064347930,
  1260003847,
  587227162,
  4272316419,
  1198524218,
  572568833,
  4160630788,
  572587729,
  553665552,
  4276746238,
  1073866941,
  3036815670,
  4292409343,
  120979110,
  1073932477,
  119340678,
  591343620,
  1078615234,
  989942978,
  4272346618,
  1198524220,
  119471751,
  807150344,
  3121793284,
  688191552,
  3522771713,
  121568935,
  18288,
  1074757632,
  926154261,
  4160730376,
  575274447,
  1619083672,
  1212762520,
  593119268,
  614009160,
  1252149557,
  575219746,
  624118179,
  3154706431,
  926154245,
  3187719424,
  2961815024,
  917511,
  2466250772,
  658046488,
  2449696864,
  1112631330,
  1759526977,
  3489677953,
  1230102688,
  3489677962,
  788586652,
  3768179200,
  1999699552,
  2017478738,
  2020429138,
  1126713680,
  1126725705,
  2019248975,
  1125729049,
  3540060293,
  956446722,
  4179032063,
  354337,
  553685249,
  1612814337,
  124845122,
  201650752,
  4232843040,
  1746929520,
  124845121,
  1460731424,
  1116760288,
  3761688576,
  721459968,
  3761426688,
  956459104,
  124845121,
  1755465781,
  1228250112,
  3233860800,
  3507300866,
  547745871,
  588313152,
  4271919304,
  1261307704,
  2600695386,
  926481928,
  3186667529,
  3506645508,
  1746639616,
  3891291403,
  3522046467,
  3689688320,
  4160692278,
  671152225,
  4267760615,
  4267726640,
  1260586800,
  4064297067,
  1342906380,
  755034077,
  3761625600,
  1462828640,
  1260265985,
  1612316720,
  570468612,
  4167759871,
  1618158336,
  1999699552,
  1259676173,
  1759540826,
  121175712,
  1751292673,
  1655387,
  4232069201,
  4267710320,
  1759598384,
  124845121,
  118554248,
  1462828640,
  4160448673,
  570556082,
  1112670256,
  4160727300,
  587593799,
  1752326259,
  1258832720,
  124845123,
  930151488,
  3886162432,
  2953298131,
  1074660160,
  1074659328,
  2781062595,
  1074661376,
  2154900658,
  1074921823,
  1074790567,
  1750114817,
  2287102097,
  106776336,
  846924695,
  846268565,
  113052563,
  853358437,
  2139586505,
  541635855,
  4243126270,
  1103674370,
  1845607694,
  1033,
  524575,
  0,
  69814273,
  18808832,
  65544,
  1208025088,
  1200610067,
  236080001,
  655965,
  44379,
  13933,
  51086,
  2032,
  63488,
  2097151,
  4294966319,
  4294967294,
  4294967295,
  4294967295,
  4294967295,
  4294967295,
  4294967295,
  4294967295,
  3525653809,
  2008406033,
  3221530246,
  1960919765,
  58683383,
  0,
  0,
  0,
  0,
  1949736541,
  2578713856,
  2728828948,
  810954295,
  73,
  0,
  0,
  0,
  954529,
  1954,
  1,
  0,
  0,
  0,
  0,
  0,
  977,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  18416,
  18784,
  1216225431,
  3610652250,
  700212955,
  589179219,
  872223388,
  2543798464,
  3909656392,
  2575427139,
  3554388962,
  2975770322,
  522045005,
  2382126429,
  2887369014,
  1891022234,
  3567616726,
  3477046559,
  303680028,
  2743190482,
  2395393588,
  3636685901,
  4095261267,
  1399870444,
  3150904494,
  815896798,
  3261069640,
  1147808464,
  2741204821,
  4134655783,
  3266301157,
  2773047815,
  3174741958,
  3248019887,
  1664000216,
  3450394607,
  1576093915,
  368006707,
  3351866964,
  3963819154,
  3254875774,
  2077101810,
  320184879,
  3279207210,
  853588649,
  3350820812,
  3085954052,
  3147962407,
  508421610,
  1069120025,
  3493216577,
  3218235020,
  2940772411,
  3132021990,
  4294967294,
  4294967295,
  4294967295,
  4294967295,
  1435021631,
  698643315,
  643647004,
  4024128319,
  4062378234,
  858993458,
  858993459,
  858993459,
  858993459,
  5,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1742197056,
  2305618452,
  243071096,
  1947506370,
  1540163526,
  3868718564,
  2177276869,
  2640780501,
  801750719,
  1076732275,
  1354194884,
  1162945305,
  1,
  0,
  0,
  0,
  1048579,
  34603019,
  9524411,
  76720363,
  3758288136,
  2899181722,
  1074135112,
  3758154624,
  1343227008,
  537403361,
  1074659328,
  3758157272,
  335527936,
  335544289,
  1343229952,
  3139891201,
  4026737415,
  587250139,
  1198571360,
  406893872,
  1547911753,
  169619969,
  3506782637,
  822194781,
  1101683780,
  1566776084,
  889279827,
  822202875,
  3174093295,
  24941,
  3890356996,
  3890225926,
  252385410,
  725627703,
  990369792,
  805400579,
  1116733705,
  1198576117,
  2013284358,
  3040364400,
  1292116741,
  3155193899,
  4291557375,
  553693448,
  3174068265,
  1343229007,
  3210748674,
  1766176112,
  3004497924,
  1881875200,
  4254199809,
  3118692587,
  2972612774,
  856227875,
  2144927776,
  4248367105,
  570425379,
  1880765225,
  2975561835,
  2036559978,
  989934081,
  2040754531,
  2015363121,
  4026548314,
  3758292141,
  4026531872,
  3178297478,
  3210748673,
  33616452,
  1612335873,
  1187006320,
  3758153984,
  1186996482,
  2047063408,
  851972,
  2013313435,
  3105388705,
  855788042,
  1720916571,
  4173000704,
  50394688,
  1125345282,
  1776508931,
  2972414501,
  1201143840,
  1116463106,
  1912721920,
  1187036528,
  1343299584,
  3758170368,
  553731776,
  620803440,
  1631911950,
  4026531844,
  2970024135,
  2322725,
  1880961833,
  2971892259,
  1915054563,
  2142475,
  1258702744,
  2973464603,
  2972281121,
  3105581411,
  1749680160,
  4163760128,
  1187036528,
  1343227932,
  3758180352,
  1343228476,
  3107027457,
  1766025473,
  3489809049,
  4026558538,
  1198569500,
  1224886273,
  3758825984,
  1343228272,
  1343227892,
  1224886273,
  3758301696,
  1343228316,
  1343227912,
  2972940419,
  4026578183,
  587266151,
  3155128579,
  1175668382,
  3036881409,
  4245614593,
  1184283655,
  570450241,
  570515842,
  3044044938,
  1768095748,
  1759228315,
  2036707723,
  2049159549,
  2023995755,
  2142515,
  4241813505,
  1118533987,
  3758412271,
  2105664,
  4236701697,
  3178293225,
  1275442544,
  890521125,
  3422635526,
  1202761984,
  3522839212,
  48496,
  1343228456,
  3052863507,
  202371648,
  385937984,
  1309619032,
  2466340865,
  415856651,
  721778763,
  1181012474,
  1624340616,
  2990555140,
  6505413,
  425398253,
  264242715,
  67126051,
  1127957251,
  10772499,
  1369611009,
  1116942892,
  3187134948,
  1343228456,
  12602114,
  2969650200,
  1198536708,
  1343225988,
  439800,
  906625031,
  294897,
  3114874660,
  415398019,
  3107158421,
  4160714752,
  7077865,
  2281773248,
  2339529,
  2010723081,
  1241812003,
  412811693,
  587274589,
  2012439141,
  3187146808,
  1343225856,
  637646328,
  2021750979,
  2013265924,
  4160700574,
  1259667405,
  1293182978,
  54467823,
  3490988570,
  2970843235,
  721516899,
  587321603,
  1079212322,
  595620131,
  889324330,
  1714291501,
  1850802779,
  3506586126,
  721435393,
  4064399865,
  1610810112,
  1719559742,
  855734371,
  587231587,
  855736547,
  3187176035,
  67109888,
  327952,
  1129849652,
  3037743878,
  268480,
  875585674,
  2015568432,
  4206950398,
  1881350913,
  3171991360,
  1343228572,
  1783019e3,
  2024996868,
  2980249648,
  4287559679,
  1776511329,
  327695,
  989948320,
  574633792,
  1116160011,
  440588544,
  1780576554,
  415852584,
  4204853246,
  4160741378,
  393081,
  1768126762,
  1633884315,
  2283498147,
  553666456,
  572476168,
  587290201,
  1083392010,
  101851856,
  3623954719,
  3758121491,
  3170899,
  4267374591,
  1187036664,
  1343227008,
  553694711,
  572476198,
  587290201,
  1083392010,
  101851856,
  3623954719,
  3758121363,
  1766154707,
  1768843756,
  2039395,
  2021888768,
  2466267191,
  2971644243,
  4160684072,
  3761242025,
  422734251,
  3642966682,
  3760266140,
  4281792511,
  910191019,
  1117687809,
  510055174,
  1075715682,
  3506979354,
  3758489638,
  2650800187,
  1117991744,
  1115046262,
  3105832998,
  1781006369,
  4200462334,
  1781046017,
  1746499866,
  4160625088,
  3471931,
  3503369216,
  2124459,
  1201178715,
  3502974976,
  1187036663,
  1343227008,
  1310111216,
  2285088901,
  983044,
  2449547264,
  373515,
  427460723,
  570507475,
  3491054099,
  2284987264,
  433193627,
  2995919186,
  2869052186,
  553786776,
  4257937407,
  1113063427,
  2998944088,
  2869082403,
  1881376987,
  1885538843,
  889297665,
  1118516226,
  2953171422,
  1187036656,
  1343228968,
  1225148421,
  101874186,
  3556799050,
  1225011244,
  850785860,
  3194157055,
  1343228476,
  1343228016,
  1343227616,
  4064654608,
  1275417109,
  1650458657,
  4160692224,
  537001751,
  1881158703,
  1187036432,
  1343228076,
  505335,
  4273272831,
  2416011268,
  2105664,
  4160645502,
  1260255724,
  2015044099,
  2466250781,
  1031825651,
  1117395670,
  4131836179,
  2228440,
  4160692493,
  4131847521,
  597430574,
  1259566115,
  2015074304,
  571095188,
  404779555,
  4189386750,
  28762114,
  620764022,
  595599936,
  463149906,
  3640672915,
  4131782675,
  570429496,
  1117395300,
  414306821,
  1547765833,
  839013537,
  418244599,
  3709697,
  4160712989,
  3187146093,
  1343229005,
  2961552880,
  1413121,
  1746534419,
  1116358927,
  1750782235,
  1116358926,
  4064465175,
  1754923265,
  956383242,
  3507503754,
  1763313993,
  3507241610,
  871917722,
  3573744658,
  1225157274,
  3489940106,
  1754936316,
  1116358916,
  3769815048,
  171066965,
  2656915799,
  2572673796,
  179400496,
  1777232104,
  4177197054,
  2971674368,
  822044904,
  4176803838,
  1760231431,
  2466270326,
  2015054710,
  587247899,
  1642275344,
  1776476306,
  1117415851,
  1768149250,
  3494789790,
  1265676687,
  721623283,
  560257095,
  4160637035,
  587331932,
  990016675,
  4131414374,
  645923168,
  1659062377,
  587259945,
  4241487871,
  2818703409,
  4241160191,
  3677366272,
  1214259556,
  4182112254,
  1214421762,
  164758746,
  26960546,
  215698016,
  52107419,
  2600690403,
  1090581056,
  266011803,
  4064441571,
  1634075392,
  1621128359,
  4160643299,
  562100524,
  1213671056,
  1616970377,
  1612712137,
  4179884030,
  1751280043,
  3628352147,
  587227619,
  597713315,
  1650656603,
  570548226,
  645980220,
  2091000577,
  1117405243,
  586207541,
  1184106002,
  1246337792,
  2466268259,
  2550145792,
  1096499842,
  3007529787,
  1772841322,
  3525591706,
  1212358960,
  4177262590,
  1768594177,
  1667459745,
  1760256547,
  408655872,
  1663191356,
  1116234787,
  3000621057,
  2210185,
  1879978336,
  1627517509,
  4064306145,
  1705054464,
  536936481,
  1879585122,
  891316961,
  1116431717,
  572576517,
  1125354019,
  536904227,
  555737161,
  1082671121,
  1746995538,
  411631762,
  1107453962,
  578867699,
  93481573,
  3523756715,
  1103053459,
  1186742911,
  1103053461,
  1169965695,
  1117114371,
  1116983810,
  1650709248,
  3118103714,
  64627969,
  1083510482,
  101851888,
  1755781274,
  9571410,
  1746344122,
  3507307055,
  52103963,
  4064371875,
  1684210432,
  1126918163,
  589324307,
  1127415842,
  1880306272,
  4064635299,
  855728641,
  1745576355,
  1124283491,
  536961035,
  4160702731,
  537001381,
  2953146400,
  1187036656,
  1343228124,
  1343228673,
  460587177,
  1343228700,
  537402368,
  65537,
  335527936,
  33554177,
  1343228176,
  1275770224,
  2023451235,
  4131762451,
  3758162781,
  1944712772,
  1746018884,
  1787849441,
  805379149,
  1659200144,
  1201156692,
  1187036528,
  1343227948,
  2961683952,
  4160720901,
  2030304537,
  723544069,
  3770863616,
  1747602279,
  3489677978,
  1315365053,
  3416368,
  4160618544,
  1248131144,
  1746091052,
  989941603,
  1659068435,
  536897643,
  2049598819,
  2449563707,
  570520122,
  1764384890,
  2449633912,
  1671586850,
  2600561002,
  1675792899,
  2083061810,
  1880175149,
  1075454591,
  688660049,
  3767851264,
  477689414,
  1129390339,
  2432976482,
  2053741316,
  1116822738,
  3766931456,
  1618485776,
  2019247203,
  1108579072,
  414633995,
  3276841,
  3377017104,
  1745470025,
  571498513,
  1133746944,
  2600506112,
  102394094,
  106616084,
  587257096,
  2099864483,
  855935594,
  990032129,
  3758637907,
  110861056,
  4064335108,
  1117655808,
  3758414089,
  2466290435,
  1119066880,
  2600587267,
  3511823114,
  2600787973,
  855808513,
  705315939,
  1211289870,
  1772788482,
  1589251,
  1777047811,
  4219860991,
  671097610,
  4160737602,
  3762879929,
  721451035,
  4064333881,
  1151601752,
  1880311394,
  570556451,
  1880765274,
  1920672513,
  4064719670,
  4131680408,
  1226994453,
  1692492448,
  4064305697,
  1642139904,
  1638277376,
  2187617,
  4179816449,
  910125283,
  429590966,
  1763926243,
  1629690267,
  729774635,
  1259853827,
  1637638755,
  1180819481,
  962086933,
  4160709216,
  3759340545,
  4064608304,
  1225474805,
  4239325183,
  587456523,
  587390976,
  1275945083,
  4160684064,
  2161531,
  4160698412,
  2550528887,
  4215339007,
  3186667527,
  1126158603,
  1343228076,
  1343228676,
  1343228016,
  4294967039,
  1343227636,
  1343228476,
  1343228520,
  2971710832,
  8407827,
  1745098944,
  1276305410,
  1009561857,
  1768257891,
  1902326529,
  2144541,
  4216387583,
  2016141332,
  587313427,
  3759108203,
  1906473123,
  1760276747,
  2142483,
  4171296769,
  3106633963,
  2124075,
  1630223105,
  4171362305,
  1187036528,
  1343228456,
  1343228316,
  3044016131,
  1616923657,
  2977112064,
  1785220360,
  4213897215,
  1785415687,
  3506520707,
  1588012,
  4213372927,
  536945408,
  3178263139,
  1343228016,
  1343228032,
  1343228520,
  1786923782,
  3037752667,
  3506782874,
  4160710720,
  3104374747,
  4244961279,
  1187036432,
  1343228032,
  1292481904,
  1835756162,
  1117388804,
  1749078282,
  4291491839,
  1806416152,
  412838498,
  1208116139,
  4231198719,
  1187036528,
  1343228032,
  2013640048,
  15419917,
  570431643,
  1616519488,
  2017746970,
  1084313098,
  407996530,
  2154923010,
  561295701,
  958445828,
  408028745,
  998275201,
  1612333905,
  1616527434,
  1187036528,
  1343225984,
  1343227932,
  3037733444,
  223249,
  826296322,
  4160698947,
  3172006712,
  1343228360,
  608482576,
  1747132928,
  856039693,
  1208383450,
  4161204225,
  1747001869,
  4272748541,
  1355805254,
  4293064703,
  1187036432,
  1343228360,
  3037733700,
  491481113,
  704741338,
  4064334086,
  1208423168,
  4160717963,
  3758684833,
  3506711042,
  1208230400,
  4160714714,
  4160748185,
  3172007891,
  1343228360,
  1343228404,
  1277801840,
  1780639745,
  1749221381,
  3509731985,
  1772272491,
  1117415907,
  2095173933,
  2091039577,
  595636586,
  94071394,
  1095320218,
  1112099615,
  564150283,
  408618313,
  446373891,
  562094084,
  1789009924,
  408028489,
  1768311066,
  3506520718,
  3758301456,
  1116614913,
  555798785,
  4064297736,
  4160688628,
  2972776990,
  2317493120,
  591454209,
  1125354018,
  591692323,
  1747544091,
  1116826266,
  1751830800,
  570536282,
  839283482,
  840528858,
  975074906,
  855996058,
  4160714714,
  1208287125,
  4219271167,
  1187036528,
  1343228124,
  201859072,
  1343227948,
  3834380121,
  308592,
  873463822,
  168414242,
  1125713451,
  3121199659,
  1243525787,
  3506449921,
  1277053469,
  1658937954,
  39387186,
  4290506752,
  591704944,
  1779787802,
  3643223359,
  1905586758,
  855730835,
  844391059,
  4064305698,
  591340032,
  570450402,
  1654735773,
  2187618,
  1405743685,
  839016869,
  4287033344,
  893348067,
  425396653,
  1763926243,
  1629690203,
  3506712065,
  1208352801,
  4201445375,
  1258610692,
  3758187612,
  4282578943,
  1187036528,
  1343228404,
  1343228360,
  1343227948,
  374128,
  4160702477,
  1755970229,
  293123,
  3640672921,
  570490905,
  4026531880,
  2975399796,
  1355412037,
  1746543428,
  1898146323,
  3000723601,
  1620253387,
  4277991423,
  1187036528,
  1343228360,
  4131697936,
  570504161,
  1208174850,
  4197578751,
  1187036432,
  1343227892,
  1343228272,
  2019183362,
  1612335874,
  1187006320,
  1343227932,
  1343291392,
  2961552880,
  503299,
  3145740,
  570490897,
  4160721665,
  3013147501,
  1588797952,
  721498881,
  620812590,
  1467316275,
  3624021119,
  3657706752,
  755032102,
  578804481,
  578764820,
  1100104354,
  1112674285,
  1084965012,
  3000704032,
  1117565668,
  471390464,
  2020821519,
  2999224338,
  578820251,
  43168411,
  587285274,
  3677281,
  4160701337,
  3106470181,
  595636501,
  1125910628,
  3758489632,
  2600542208,
  2970835995,
  805393467,
  2953177081,
  1187036656,
  1343228968,
  898551,
  4064280592,
  1319168,
  4251842557,
  2341357,
  555688462,
  868417568,
  1880765439,
  1897544205,
  2165979650,
  1922707972,
  817449549,
  1750231187,
  822035275,
  2835421339,
  2466324996,
  4248369149,
  335475264,
  1390561863,
  755097736,
  555733275,
  2116163,
  1750231187,
  4131799883,
  412815838,
  2466325056,
  4247058429,
  2835415072,
  807870980,
  4246665213,
  50394694,
  570949664,
  808132875,
  4276744192,
  4064339932,
  514527745,
  3624551059,
  3640732544,
  3892001665,
  3512675072,
  1612921608,
  1617113863,
  527360090,
  773799679,
  771807278,
  4131836244,
  577241380,
  4026531872,
  4131847900,
  572916114,
  2097159,
  4275433472,
  553710144,
  2097157,
  4245157885,
  279705158,
  556662818,
  4169594879,
  50394694,
  554377736,
  4026531872,
  2293426,
  843991836,
  2195948003,
  2246271462,
  1676117731,
  2165538835,
  3760678373,
  1040137509,
  3508733803,
  3117222125,
  19199558,
  2105960,
  4272549888,
  1118574629,
  2015612952,
  3507170049,
  570837774,
  2123801,
  4168415231,
  1408300615,
  1746477574,
  4168022015,
  3891016705,
  3506777345,
  26408518,
  2105894,
  4270714880,
  3187548160,
  1343227008,
  4294945365,
  4294935193,
  1073741844,
  439800,
  4185454591,
  1745123587,
  3489671967,
  1264640180,
  1117415458,
  3769618432,
  721451875,
  3769356288,
  863992610,
  1075642389,
  3489677850,
  2074337444,
  722418433,
  3768572160,
  1247160132,
  1612343355,
  1616537698,
  1620732066,
  704871394,
  1931333902,
  1213276434,
  4257804288,
  571631673,
  4160565517,
  1748761709,
  1985835997,
  3763173021,
  1985835997,
  1931310749,
  3494914595,
  706402354,
  3626684478,
  3495766528,
  3489671698,
  4131840108,
  556009223,
  4026550337,
  392617,
  540210758,
  554369066,
  4293720062,
  2630528,
  571043947,
  554172475,
  4026544136,
  4131847702,
  2622208,
  554705418,
  4026544144,
  2686478,
  553918987,
  807411003,
  4261933056,
  706469912,
  706662459,
  3762409544,
  3491047978,
  707123205,
  553766943,
  3490720296,
  707780664,
  708169788,
  3761492026,
  1210458372,
  4252168192,
  1610818307,
  4160684064,
  3762028089,
  2105602,
  4259772415,
  554491958,
  625342022,
  4026550301,
  571276641,
  554229766,
  624817734,
  4026550297,
  571014489,
  4160553001,
  3890478079,
  2144476634,
  570536354,
  412250906,
  842560474,
  553902093,
  1074429154,
  3507038722,
  973157127,
  3758454746,
  1931092481,
  1943679492,
  1985622555,
  4026531872,
  3758620023,
  1208426755,
  4293588990,
  1208361219,
  4293326846,
  4160618544,
  3187212205,
  1128420181,
  1396855637,
  1343228360,
  1343228404,
  1208857872,
  4261605376,
  2052803340,
  4160663819,
  554762107,
  4160571401,
  1258945500,
  1647104,
  1879716196,
  828702745,
  1667082,
  825242417,
  1880780810,
  1187036432,
  1343228476,
  1343228016,
  1343228572,
  3037743632,
  3109779475,
  860102916,
  1662609435,
  858540301,
  4064699339,
  1640719265,
  1880302337,
  556278852,
  4160579616,
  577829810,
  1208379427,
  979792730,
  570455322,
  1641696004,
  4257542144,
  1187036432,
  1343229006,
  1343228360,
  1343228124,
  308496,
  1880640262,
  812643908,
  4162516991,
  4281399294,
  4160729372,
  4160749515,
  3172007847,
  1343227932,
  536917264,
  4293588991,
  1258496513,
  1612333650,
  1696228762,
  1187036432,
  1343303680,
  3052413699,
  2961657017,
  1075673189,
  3506455197,
  1755391232,
  1219895816,
  4279302142,
  1751196168,
  4279039998,
  82179654,
  1253188518,
  2985127955,
  572542641,
  3145761,
  4215732221,
  589309696,
  1890808055,
  3507301633,
  1252655137,
  1880306558,
  571951274,
  4160565536,
  3472183,
  1899298875,
  3759239927,
  3416833,
  1928818995,
  1319370785,
  3164836,
  4160631049,
  4064739283,
  1618154241,
  1109205762,
  989974801,
  1129914647,
  1319063454,
  3813641,
  409010224,
  4290967550,
  1268523523,
  1631281242,
  61993542,
  4131807347,
  1186988984,
  303887942,
  3506449665,
  1301689092,
  1617568012,
  576301059,
  1626038444,
  4273403902,
  2567158136,
  563717,
  1125161732,
  1074413571,
  39469843,
  1217254661,
  1250763010,
  4160651331,
  595656357,
  39536779,
  595615747,
  335606336,
  1656947803,
  4160716908,
  808254457,
  4160716908,
  4064672757,
  4064301121,
  2154500992,
  4160638338,
  555876211,
  4160553e3,
  587856620,
  1735081215,
  1739272963,
  4160709676,
  1266483031,
  1693141628,
  1612335996,
  4274190334,
  1080238849,
  3060962048,
  2405430207,
  2600478004,
  1266107229,
  3021037,
  2016556592,
  2977608401,
  573590644,
  2097193,
  4205639677,
  1882399488,
  892450402,
  855734314,
  3489671680,
  3758547285,
  738309730,
  3780628480,
  2617282816,
  4160677848,
  587726431,
  3489671168,
  2351431,
  2015179564,
  3573745387,
  587218192,
  4264032254,
  518660865,
  3623895706,
  1117643065,
  2347280,
  2014982957,
  509149203,
  1230782859,
  1879814875,
  3489671682,
  591716634,
  856123419,
  3776280541,
  3510775045,
  1780836967,
  1768097983,
  489570049,
  12124208,
  4160590593,
  2082667138,
  3506842113,
  3735600,
  587831809,
  4261017598,
  704831495,
  3199240,
  2583756857,
  4160627464,
  1613299184,
  3759940352,
  3507366403,
  2566979624,
  805855274,
  4259641342,
  3657571843,
  839974914,
  400216335,
  1617642259,
  587982828,
  3489671684,
  1613422831,
  1262157874,
  3263417219,
  1611884571,
  1747511264,
  3657443328,
  1630431,
  531357917,
  3626117889,
  2099454466,
  449997030,
  2317500630,
  204937398,
  3513593600,
  1784769056,
  3507039494,
  4197971965,
  1780514083,
  2974509665,
  43721600,
  3758441246,
  595636499,
  1126040219,
  41887616,
  1127350330,
  4257413118,
  597745833,
  3506586141,
  3557754539,
  2351206,
  2014917422,
  858718243,
  1243445275,
  2014359843,
  1116218118,
  3769159680,
  3891097617,
  87255398,
  587576195,
  1187045537,
  1343227008,
  1343228680,
  1343229005,
  1343228973,
  1343228982,
  1343228448,
  1343228360,
  1343228476,
  1343228564,
  1343227996,
  1343227932,
  1343228968,
  131164,
  1343228272,
  1343291392,
  536936448,
  70640,
  1343291536,
  1343228572,
  1343228224,
  1343228673,
  1343228140,
  1343228972,
  87779623,
  721423640,
  602984905,
  102441600,
  76683507,
  3640738451,
  3764658948,
  435626992,
  419104283,
  3640083091,
  3641393847,
  3512084480,
  102441968,
  587340016,
  4248696830,
  50393665,
  3891337462,
  3511298048,
  1109205952,
  1759563834,
  4160562816,
  1076820269,
  1759555904,
  415263331,
  4160567297,
  2970155301,
  3758734094,
  3109447907,
  1627452999,
  3624288907,
  412838498,
  3637199499,
  3558934125,
  670097438,
  104800384,
  75504089,
  3636544129,
  412772962,
  1115822546,
  3000752316,
  3489671936,
  3108431739,
  3557885549,
  1784864778,
  1759537697,
  4184143869,
  1780539396,
  4160627457,
  3110141178,
  3758759936,
  1759603298,
  3891358240,
  302051904,
  587426336,
  4243453950,
  4131842033,
  437986078,
  1617131547,
  1208268402,
  1201170595,
  3869816418,
  587317024,
  3869545216,
  1343228224,
  4131829008,
  4160618700,
  1258618072,
  721516699,
  4026585345,
  4160748043,
  1187053007,
  1343227008,
  2013995616,
  3037732864,
  708853786,
  2992361755,
  1115912266,
  709024272,
  2295124245,
  3507629072,
  1208549409,
  4201836544,
  1225261090,
  4179163133,
  4216911871,
  3758497793,
  3506711105,
  4249024511,
  4251908094,
  3172001782,
  1343228272,
  1343228016,
  2013995616,
  3037732864,
  706756634,
  2992361769,
  1115912266,
  721345040,
  2286735651,
  2295053068,
  1209053691,
  4258330622,
  1880909827,
  1896030977,
  4214290431,
  3759415297,
  3507628799,
  3112405067,
  3111356619,
  2048543496,
  1133119569,
  859075098,
  139556890,
  1880769418,
  4247713791,
  4248369150,
  3172001768,
  1343228272,
  1343228360,
  3052882856,
  66807839,
  3781809152,
  604065190,
  4026531880,
  2882303,
  858792479,
  1880903331,
  2016637228,
  1117929498,
  3770405120,
  3506448898,
  704700643,
  3773288448,
  1581408,
  2415935496,
  3489677835,
  2992365726,
  3674221312,
  2678912,
  4253349886,
  2020839425,
  721840133,
  721997831,
  721473643,
  3771715584,
  421822507,
  2289229928,
  688065041,
  3624194101,
  3490720001,
  3491506434,
  688906434,
  3770667008,
  559019590,
  2630177,
  4169725949,
  606161798,
  2003531803,
  1267064912,
  1750671890,
  4160553e3,
  2685053,
  553656835,
  4160630792,
  605224521,
  3000164418,
  3489671680,
  1266475170,
  1754857512,
  2022406348,
  1125909028,
  4160552994,
  570554471,
  501752071,
  4264884222,
  3000164398,
  1265940794,
  1613430818,
  4160625832,
  604306987,
  508682276,
  688036864,
  4131837976,
  8979392,
  839080139,
  480780702,
  4205115391,
  679411780,
  3001342209,
  2351114,
  2973442304,
  413796442,
  1431992402,
  1884363098,
  3891673858,
  872555267,
  1886089260,
  1264508930,
  1881896987,
  3000207602,
  3640672930,
  2583802595,
  3763433747,
  721778803,
  722063362,
  3763720205,
  509249651,
  3629197950,
  2640467,
  1230270547,
  1924264517,
  4236834814,
  2289098928,
  3628410881,
  4160729792,
  3769105549,
  721516659,
  2293485886,
  3510315783,
  725654272,
  4131705144,
  2634721,
  4160637255,
  3768188028,
  2293451331,
  3010033681,
  1108025854,
  1758646570,
  10203867,
  3005765784,
  3106105411,
  2016617056,
  3490071059,
  3268638,
  671106968,
  3766603776,
  2293426164,
  3114928658,
  721465947,
  2020923922,
  1211152772,
  4239980542,
  1612474371,
  1896030978,
  4195940351,
  2293424238,
  713077530,
  1227673635,
  3115939849,
  4160636967,
  1278016713,
  4160618528,
  2161861,
  942416129,
  4224645118,
  2105601,
  4224382974,
  1757536342,
  1116371081,
  872534028,
  3504811013,
  10569762,
  1745360905,
  3522308096,
  1209985013,
  2678784,
  1108550240,
  2992361946,
  721451122,
  704698899,
  2289291732,
  3520146176,
  755140853,
  604099022,
  1208908291,
  1101283996,
  4235393022,
  1113876483,
  1896177692,
  704767928,
  704892930,
  3887976478,
  721455219,
  2047005114,
  3624020482,
  4222875646,
  1896079386,
  1187045400,
  1343291544,
  1343228272,
  1343225856,
  1343229005,
  1343227932,
  67699460,
  1343227892,
  1343228316,
  1343228456,
  721455219,
  553832860,
  4218746878,
  4224120830,
  1260069504,
  1696203410,
  4145086e3,
  117167639,
  1310250261,
  2979294644,
  4037343892,
  4034984624,
  1082467585,
  1844584705,
  1076513553,
  1132553629,
  1100619347,
  4160620608,
  1135411185,
  83617771,
  4160738565,
  578878417,
  51530505,
  4064306458,
  1109341152,
  1258803210,
  721448219,
  578869764,
  101862147,
  3758187802,
  4223596543,
  1187036663,
  1343303680,
  1343291392,
  4064694050,
  4064695605,
  537089599,
  544236152,
  4064305912,
  1664626689,
  50394694,
  855734296,
  1202237704,
  1260054522,
  1202725376,
  1140982290,
  3522839194,
  1202735895,
  678887428,
  678613012,
  1202245644,
  3505727587,
  3522439288,
  268694080,
  1242571009,
  56304449,
  3133536254,
  855734296,
  114837416,
  3758412282,
  1880639408,
  114832129,
  2150906,
  3890104232,
  160000441,
  1882772220,
  1773684592,
  3539732800,
  1198553144,
  1074200576,
  1459588068,
  536870912,
  3052872448,
  2051182849,
  654573572,
  2970251779,
  923824707,
  2969663649,
  637613952,
  2032468019,
  1080784928,
  2044948771,
  4160656128,
  2600532891,
  1085512193,
  510335168,
  23806365,
  35330523,
  2996508827,
  2326531,
  858333696,
  2036559898,
  989948258,
  1758687587,
  1624455937,
  2970843235,
  1079941888,
  3187110374,
  4160664834,
  3154574211,
  1744859393,
  4160505494,
  808238780,
  3136616446,
  1746543428,
  994076819,
  1198547091,
  570517827,
  1750822938,
  4064690323,
  1523741340,
  2047035152,
  1765913872,
  587313459,
  587231435,
  1628135747,
  3759038667,
  3110299915,
  3109255179,
  1892295169,
  1753964867,
  1201189131,
  1770119171,
  4160663817,
  3172006645,
  3238862848,
  1889989190,
  1611160704,
  1198547016,
  570434372,
  3037751323,
  2010788613,
  2972346498,
  570587905,
  3640666495,
  2010790401,
  4290312190,
  591707408,
  1746711920,
  493167360,
  1646491627,
  855800582,
  3640667775,
  1117403905,
  2011942915,
  1931682562,
  1753473036,
  3489874571,
  3523311594,
  1931616770,
  3640672907,
  536936459,
  3105055267,
  4288083966,
  3178242048,
  2047063312,
  860141875,
  856057883,
  2970320859,
  4285855742,
  3039935760,
  443303533,
  10487972,
  4160702085,
  10614911,
  1747469826,
  4160512042,
  1185807903,
  3052453169,
  529379463,
  1181286414,
  2936022016,
  1618633080,
  2014546090,
  856096923,
  14354651,
  1184701131,
  2018730171,
  1627087163,
  2015070379,
  3641721507,
  6457387,
  2288671443,
  1561469311,
  4160711032,
  1757085646,
  1355808931,
  872507643,
  1627068443,
  604039146,
  1769603120,
  4160645241,
  1761540493,
  2015004843,
  3642442402,
  2023364891,
  448162107,
  1631263387,
  1769695545,
  429398105,
  4259117052,
  10709178,
  6445267,
  2284526326,
  1523804537,
  428378218,
  561995026,
  4288804863,
  3890164737,
  1761101501,
  3186667527,
  308496,
  4193318910,
  808189984,
  4193056766,
  3187719440,
  1381852629,
  1329135755,
  1253920601,
  1384992273,
  16996817,
  1912668416,
  1651536737,
  2037543525,
  1663986032,
  1744858479,
  1936749684,
  1915694906,
  1651536737,
  2037543525,
  1663986032,
  1680829807,
  1667855973,
  1347563365,
  1702248242,
  1869181810,
  2013347182,
  2021161080,
  2021161080,
  1375762552,
  1651536737,
  2037543525,
  543772704,
  858935378,
  1375744053,
  838879568,
  1769104128,
  1936614774,
  1740335019,
  1744857019,
  1746167795,
  1772251609,
  1836345404,
  1748778604,
  1046765925,
  1952804156,
  1952981089,
  1697476724,
  1986622833,
  1701978685,
  1936028262,
  1663050344,
  1702129263,
  574452846,
  1381317424,
  656883020,
  1010708258,
  1647770159,
  1048142959,
  1768187218,
  1952671090,
  543649385,
  1008758644,
  1701988605,
  1042939238,
  4251004732,
  637297195,
  1861955388,
  1776052250,
  1180002727,
  1866604594,
  1869378671,
  1919247457,
  774993440,
  1867319857,
  980182372,
  1866598944,
  761557601,
  201147465,
  1343228448,
  1343228564,
  27250,
  27263,
  1343228680,
  1343228456,
  1343228272,
  19985,
  33292298,
  1539,
  131080,
  922880257,
  66048,
  67705216,
  134348800,
  117460998,
  1073905925,
  84344832,
  4194818,
  17041664,
  16712192,
  84344832,
  4194819,
  2214921984,
  16386,
  34603282,
  1073741824,
  994954,
  33620224,
  1310979,
  1230438403,
  1112757582,
  671155328,
  1769366852,
  1850303843,
  1718773108,
  1197826913,
  4475221,
  1667398478,
  943272759,
  925708643,
  761553715,
  929194804,
  1647851821,
  825830712,
  1714970931,
  1647796579,
  8205926,
  16777216,
  786688,
  536872963,
  138444808,
  32896,
  33554448,
  67305476,
  1049600,
  363859968,
  84332549,
  1946355664,
  36241938,
  537592103,
  2621942,
  620757092,
  33226809,
  1225324837,
  1480934478,
  1414014461,
  552739149,
  1176566018,
  1180000079,
  1415074866,
  4211286257,
  202116425,
  1022037519,
  1465077136,
  775179849,
  134348849,
  131073,
  4160749570,
  65665,
  65537,
  4294901760,
  3,
  41,
  538976256,
  538976288,
  538976288,
  827605318,
  538976310,
  134282987,
  185206792,
  134744072,
  201917700,
  269422093,
  2321,
  2032130,
  3844079616,
  4278386689,
  33554687,
  0,
  4278386688,
  33555199,
  554632448,
  270270720,
  1625227269,
  1166661853,
  3533458631,
  1688116581,
  40842,
  1539,
  1632763905,
  1700950131,
  544830066,
  1375758672,
  892547664,
  1866604592,
  29807,
  1800956760,
  1803316092,
  1799252798,
  1810131876,
  1811966976,
  1828744448,
  1813015568,
  1815899196,
  1832938600,
  1841065404,
  1846832632,
  1849454116,
  1850764880,
  1852599916,
  1854434952,
  1856269988,
  1858105024,
  1858891468,
  1859677912,
  1861250800,
  1862823688,
  1849060918,
  1870688032,
  1881698248,
  1885892712,
  1889562784,
  1891922116,
  1891922116,
  1897820446,
  1909223884,
  1898475816,
  1909223884,
  1821142320,
  1822846100,
  1825336496,
  1827957960,
  1820748854,
  1894411536,
  1809739064,
  1831497004,
  2147521542,
  1216863763,
  2156040354,
  1169786402,
  744595330,
  4294837395,
  1217845427,
  919139,
  1103550259,
  2281882136,
  3218951805,
  137873035,
  544655027,
  544622131,
  3289072280,
  3289976935,
  1082131635,
  1217878195,
  8853299,
  2281882136,
  137873035,
  544655027,
  544622131,
  3289072280,
  76746855,
  1488191476,
  3288942743,
  8869683,
  2281882136,
  3219998465,
  141020683,
  545148467,
  137873035,
  544655027,
  544622131,
  926723,
  437763,
  1217909907,
  120841409,
  1320353934,
  1219690951,
  4273160334,
  951255326,
  3256353223,
  2268301314,
  2863203270,
  137873035,
  544655027,
  544622131,
  437763,
  141018123,
  1217909907,
  2696533225,
  143115787,
  544622131,
  267908883,
  2281882136,
  143115787,
  544622131,
  404995,
  120823777,
  1320354046,
  1219690951,
  4273160446,
  951255326,
  3256353223,
  4147349506,
  2281832902,
  143115787,
  544622131,
  404995,
  267908115,
  1083049779,
  15617715,
  1082607795,
  18808499,
  9320627,
  1624211,
  2281882136,
  544622131,
  137873035,
  544655027,
  208126987,
  568599603,
  2919465984,
  1108606982,
  2222097410,
  3083423233,
  29804339,
  2281882136,
  2330140701,
  1191308292,
  34875539,
  14219443,
  672245857,
  3993273315,
  3086320381,
  2384601129,
  1308737681,
  2268509537,
  268334099,
  1418972213,
  2156003412,
  4294856211,
  18744371,
  8816435,
  1324179,
  18150579,
  14103603,
  9726131,
  29836339,
  1088308403,
  9731763,
  2281882136,
  1462974425,
  1486053511,
  2822570487,
  143115787,
  544622131,
  403075,
  267910675,
  1103529779,
  15126195,
  1103579315,
  18808499,
  29800627,
  1624211,
  1459456002,
  4294856211,
  29816627,
  2281882136,
  29812531,
  2281882136,
  76006539,
  3558020341,
  3331016823,
  3366521911,
  7861395,
  546596403,
  544654387,
  4279665811,
  273923,
  236183705,
  3558015013,
  3960031383,
  544621619,
  4279633043,
  3768139796,
  2426515,
  1216861203,
  2654401617,
  544621619,
  4281730195,
  436504931,
  2255623417,
  539216017,
  2281832900,
  544654515,
  3826335888,
  3643177443,
  4293293331,
  84248578,
  44280867,
  114645,
  143115659,
  544589235,
  76783585,
  2565931045,
  546817971,
  3246670724,
  3456862210,
  2688094311,
  141020683,
  545148467,
  929283,
  137873035,
  544655027,
  1177764500,
  2156011638,
  2532456405,
  1217909779,
  1107354625,
  2281882240,
  2390770176,
  2214823938,
  2820472838,
  2532456417,
  1217909779,
  1107359853,
  2281867904,
  2532458341,
  1217909779,
  335812451,
  3254796928,
  2760083458,
  2832270147,
  2532456261,
  1217909779,
  2189485057,
  2281882112,
  3220014784,
  137873035,
  544655027,
  544622131,
  3297460864,
  3333623911,
  1107304580,
  2281882240,
  137873035,
  544655027,
  544622131,
  3289072260,
  1186140263,
  1115693204,
  2281882112,
  137873035,
  544655027,
  544622131,
  3297460864,
  2259882087,
  1107296388,
  2281867904,
  137873035,
  544655027,
  544622131,
  3289072260,
  112398439,
  2189426836,
  2281882112,
  649281305,
  1107304670,
  2281868928,
  649279273,
  2256543966,
  2281882112,
  54764675,
  143115659,
  544589235,
  3333660641,
  1098915991,
  2281882240,
  54764675,
  143115659,
  544589235,
  3333660641,
  1115693207,
  2281881984,
  2426003,
  3322648817,
  1177749639,
  2682331254,
  546817203,
  2281882116,
  1216861203,
  3558073421,
  3826075799,
  133690387,
  54767107,
  1215812755,
  70500505,
  1311981696,
  2115183044,
  2751725518,
  2854421635,
  1717765059,
  2281838222,
  137873035,
  544655027,
  544622131,
  3289072276,
  920192103,
  168559622,
  2666372837,
  2665586713,
  3256131305,
  2256570370,
  2281882112,
  1217909779,
  268703587,
  54765187,
  536343699,
  1613009939,
  2251490314,
  2751676550,
  2854421635,
  1818428099,
  4120055942,
  2254639095,
  2751660212,
  384893827,
  2259862144,
  1308742113,
  73640053,
  539164686,
  2281832670,
  1216861203,
  1177797637,
  1108353142,
  1220007571,
  1455635,
  14027619,
  272090123,
  1217909907,
  624100506,
  2502303908,
  2281833737,
  137873035,
  544655027,
  544622131,
  3289072260,
  341904487,
  343788545,
  343525377,
  436477027,
  1770312851,
  2687075521,
  1627706515,
  1770312851,
  2281882116,
  1217909779,
  2383669313,
  646120259,
  4120051726,
  3382251511,
  1612027027,
  1217762739,
  3325248128,
  3254788212,
  4127000209,
  1216861203,
  1115739181,
  539166353,
  2112028894,
  1964223780,
  2281897956,
  143117835,
  545148467,
  927363,
  267908499,
  1612027027,
  1217762739,
  544523827,
  3263185408,
  4127000209,
  14557219,
  1141737474,
  207078539,
  311695459,
  2407679397,
  143115787,
  544624179,
  927363,
  2243862497,
  1221055539,
  1308737553,
  1739437905,
  1216861587,
  2407663001,
  144163851,
  881706001,
  708322312,
  1245593648,
  1216863763,
  511566609,
  919139,
  2771623909,
  84484263,
  1174505474,
  3168896054,
  4261971683,
  3269703645,
  3083730446,
  4261970147,
  3219251057,
  4228336611,
  3681140689,
  30885427,
  4228269795,
  157530073,
  1168181774,
  131501954,
  2503903185,
  2281833737,
  351747,
  1410532617,
  3423422718,
  1223578643,
  1410580533,
  3360770254,
  1377427,
  43232291,
  3221718419,
  6165523,
  146032051,
  2241660302,
  1222530067,
  1220433043,
  546579507,
  2351760474,
  2281870626,
  150881459,
  1957920945,
  4120053918,
  2763210759,
  1141579925,
  1144196238,
  3314229364,
  2241008711,
  3784965573,
  2281881604,
  3985970657,
  2281868324,
  1221481491,
  3558077509,
  3826600103,
  3825567757,
  408405003,
  3289977873,
  3289977981,
  3959493753,
  2407679401,
  2407679405,
  2407679409,
  2676114833,
  351747,
  1167394057,
  3312230274,
  2241029533,
  2208976773,
  3221623153,
  2410578858,
  2676114817,
  1679626609,
  528745491,
  2281881634,
  2676114821,
  238851,
  17907842,
  3094511746,
  4026534199,
  51602205,
  1864214723,
  2966359827,
  135489565,
  2290316552,
  2768438355,
  2390950851,
  251528259,
  67348227,
  2921562242,
  2191721123,
  2686649619,
  3558016227,
  2183332350,
  3221619843,
  2156051058,
  4236312851,
  3257843754,
  3325477938,
  3393112122,
  3460746306,
  3524972566,
  3597849630,
  3665483894,
  1157791874,
  1176651154,
  1195525810,
  1214400466,
  1384270066,
  1403147026,
  1589796402,
  18046802,
  2156004225,
  2281869314,
  16249875,
  56837257,
  3073179796,
  1212667411,
  2676114869,
  1141606402,
  1177750670,
  1989353588,
  383848446,
  33998435,
  385469073,
  384420505,
  384945793,
  3072443025,
  2281882132,
  54764547,
  2751701041,
  2685994115,
  73630723,
  2281882112,
  4103291905,
  3231252502,
  74679299,
  4650131,
  615773429,
  898826247,
  2796748823,
  3583189172,
  2763194878,
  3333628088,
  116531350,
  3086584917,
  16249875,
  544490547,
  1989361664,
  383848446,
  33998435,
  385469057,
  384420497,
  384944793,
  3178350217,
  2854459505,
  2281833091,
  75736099,
  1980991490,
  1169489940,
  2281873282,
  4650131,
  1460925677,
  1166344676,
  1088784179,
  3415699,
  1238653075,
  1141606402,
  342953038,
  1667449997,
  3182493844,
  70748162,
  73662368,
  2416050372,
  1170063357,
  1141022594,
  2214723857,
  150881331,
  3917477047,
  2549384339,
  9704803,
  1113589011,
  1144227842,
  1418922238,
  4103274884,
  3297971908,
  3900772036,
  289686667,
  3768128757,
  2394576765,
  95913986,
  2349723727,
  3759243329,
  3209013389,
  79921955,
  805597299,
  1618207257,
  2156015620,
  8243,
  2751694850,
  71368899,
  540911653,
  1962308854,
  1949725668,
  1952740412,
  1954313194,
  1956279424,
  1996519650,
  2090890804,
  2087746618,
  1963752498,
  2091153778,
  1956804362,
  206029835,
  4157967293,
  538191027,
  341410972,
  134500963,
  7571330,
  2281836624,
  1056819,
  1166772226,
  3316845710,
  1947410549,
  1144197118,
  1418922116,
  1578322126,
  4105390302,
  2621770180,
  2281881984,
  238595,
  2208466078,
  1083196881,
  76660752,
  368903185,
  2281896445,
  2695201098,
  2751661361,
  2226585603,
  93536271,
  1074790916,
  68272336,
  4273237475,
  1695647746,
  2047149331,
  20416514,
  18038798,
  28778625,
  2173911054,
  2801084289,
  358843646,
  1224802345,
  54763779,
  2676114825,
  1074299934,
  1141915724,
  2541896788,
  3226255368,
  1166905254,
  1079549826,
  595299,
  4026534199,
  2751693130,
  1684210563,
  4033806628,
  1964237999,
  2281897956,
  79931011,
  1721603510,
  543590035,
  2780004748,
  2239897813,
  1073743159,
  3188002931,
  276005197,
  3050385477,
  2200602392,
  4047513843,
  1074661431,
  562787,
  870860675,
  3352384849,
  289408915,
  49842099,
  1903802494,
  612603966,
  3366527240,
  3267254492,
  4288677815,
  127124670,
  2293436736,
  2608399096,
  1074660407,
  3392063514,
  3459697714,
  152291002,
  1705050369,
  1178702918,
  3425011091,
  673416458,
  762650916,
  3615713185,
  2240465927,
  388203850,
  832635121,
  546580515,
  3195953477,
  545793283,
  3433743633,
  549988227,
  3075839914,
  1074661431,
  268961811,
  87529534,
  3435282446,
  545588499,
  2156050405,
  872452211,
  874520819,
  134273379,
  3263041889,
  737491381,
  1334983017,
  552796449,
  7549952,
  1721839648,
  3443951251,
  2687076266,
  1613108755,
  550905523,
  3239413384,
  110200496,
  4272396515,
  12973875,
  387176293,
  2675269655,
  15078963,
  370345478,
  624123942,
  2156011734,
  936477318,
  2189591816,
  1559,
  1246513672,
  2248296016,
  32126,
  2301799462,
  87523638,
  93536270,
  623719040,
  2241029533,
  1178690117,
  3372229629,
  2567096644,
  2167578649,
  7552701,
  3220508752,
  1359303045,
  85157149,
  275995653,
  1157967957,
  121055301,
  1124651008,
  87548201,
  18038798,
  93528261,
  601687360,
  35990051,
  2241029521,
  3708586581,
  101934621,
  3713034822,
  2241029537,
  3189099557,
  540262256,
  1261174784,
  3705865722,
  3412655621,
  1056819,
  1349748610,
  1328332547,
  100551468,
  1738407405,
  1862764435,
  1072776449,
  4294247827,
  1070724597,
  810881139,
  2167027705,
  400111593,
  2217359321,
  3204468851,
  3082130434,
  8243,
  92162856,
  1328078181,
  2156056945,
  4293199123,
  4261764835,
  3092414594,
  3247539210,
  1980989742,
  4063297557,
  327911,
  3193078050,
  1999849349,
  3271885045,
  1074661047,
  549881491,
  4047513459,
  2257830681,
  1191252294,
  3268985496,
  16061283,
  4151279746,
  684580223,
  2416050176,
  84509980,
  10998803,
  543433907,
  4128474244,
  2223112311,
  129433600,
  84824080,
  134711187,
  2503917977,
  85033090,
  3094527981,
  43337603,
  38078739,
  2167992205,
  15009715,
  6800515,
  1199670314,
  1166142209,
  938574088,
  547661107,
  2682357020,
  49546275,
  33838979,
  1343227703,
  2545550490,
  3495729062,
  77809541,
  2236220148,
  3097673330,
  328739,
  9783171,
  2888977041,
  77842305,
  1255211012,
  4473987,
  2378115,
  1361811,
  35880968,
  2244870388,
  9450675,
  76955549,
  2276657566,
  2547384628,
  1224935330,
  2547122292,
  624140265,
  2367430825,
  5523331,
  44242941,
  1213726964,
  402474844,
  33817763,
  2153563996,
  1226033033,
  61014041,
  3198288164,
  1191528796,
  1729727384,
  118703068,
  2813557191,
  2242519271,
  2759690120,
  1978894122,
  645083140,
  127136064,
  129175872,
  112657142,
  1431388174,
  2793641662,
  3801948422,
  1074661047,
  545687187,
  671324086,
  679673863,
  1132986439,
  2686665684,
  2720203015,
  3272081687,
  1157743444,
  129492497,
  1191526414,
  854036259,
  805671027,
  632782978,
  87490568,
  3091341312,
  87500497,
  93536270,
  85134080,
  777856901,
  1729463850,
  100243,
  2751923987,
  1705107416,
  1343231799,
  2241059800,
  118737701,
  2232665351,
  2887974913,
  3350726887,
  403913629,
  1728380965,
  129435669,
  2537439245,
  17244195,
  2919467190,
  3398762503,
  1074688787,
  203107,
  3271804289,
  92602373,
  6791715,
  2195920637,
  320077320,
  1323499774,
  2734947331,
  3321954439,
  6684707,
  419235333,
  2497951721,
  1133837832,
  4277504649,
  17244195,
  3093463170,
  1214022698,
  1205650317,
  1149489049,
  3431006292,
  8669059,
  2151476105,
  2233650049,
  1199783377,
  2430795860,
  3194158743,
  67110291,
  1032946978,
  3094527945,
  3299428676,
  294947,
  577864746,
  4020076796,
  2377987,
  591459,
  42222979,
  1023771938,
  33817763,
  3280306396,
  295075,
  5523331,
  6571523,
  44242941,
  2148008180,
  1175684554,
  3128033302,
  2233639537,
  3074538098,
  2274606706,
  3096840769,
  2217363356,
  280466275,
  1343227831,
  1208452739,
  1091061373,
  684726067,
  3489662903,
  47605859,
  1228984216,
  688081996,
  2224226628,
  2168258549,
  10058163,
  2372128645,
  688062473,
  1199768132,
  3886874665,
  867534154,
  2692318378,
  3218198488,
  120802332,
  4100128953,
  2243100903,
  3723575591,
  2275955740,
  3648069857,
  3197519105,
  865191470,
  152259612,
  2318009353,
  1650673074,
  2365391609,
  2226053265,
  627811,
  740904968,
  629362696,
  1174601738,
  2504917066,
  2242259689,
  2224273353,
  3031630857,
  352125108,
  3219754221,
  856786250,
  1281116248,
  1276385277,
  67569043,
  2415494314,
  67110419,
  11990115,
  1088849459,
  12878371,
  2512277516,
  712065160,
  4507395,
  2545567836,
  1411172444,
  546932616,
  1343227831,
  1208452739,
  129451645,
  389271552,
  1717774544,
  3549954262,
  895845706,
  3554195349,
  2583281637,
  63252739,
  4288677815,
  1705106764,
  2241027332,
  3709651749,
  4008702191,
  52702755,
  3078740996,
  167888515,
  100243,
  2234746666,
  3238789335,
  2243608912,
  1183038829,
  2242510981,
  3867756880,
  3885320732,
  3884286492,
  2323138309,
  3386656641,
  3390883457,
  2156054108,
  3239134728,
  1302116305,
  3386689433,
  371747,
  2234420152,
  2156051453,
  2274605154,
  3307276865,
  1160987548,
  1090527477,
  5523331,
  44238725,
  1212416244,
  1199825073,
  3951362180,
  2150400008,
  1200219409,
  657952653,
  3611054097,
  1092368125,
  683120531,
  1200210204,
  15991843,
  3481357404,
  3127018786,
  1136691074,
  1191557057,
  15177059,
  69420937,
  3194093812,
  3347153052,
  2296137605,
  52674525,
  2151416004,
  1155318681,
  2233648025,
  2164013461,
  1218245613,
  3365672957,
  3127018786,
  3096624957,
  83888019,
  1343292599,
  159688451,
  183599139,
  100243,
  2720226260,
  1203833047,
  49749091,
  976702624,
  3825291281,
  167870499,
  353615506,
  422797332,
  1290807456,
  4294264211,
  13202995,
  86649891,
  12596787,
  2164623749,
  1949513509,
  3218161956,
  2776852373,
  2232657799,
  995165441,
  2242557921,
  172066067,
  2259306033,
  3878917686,
  2332885205,
  376824589,
  13039715,
  3264758168,
  110167441,
  4274449635,
  4167239181,
  2174222534,
  92637848,
  3974301317,
  2156068550,
  1166116398,
  2520155818,
  3602195,
  376824589,
  13040227,
  146142643,
  146130355,
  110215820,
  4274450147,
  4133684749,
  2324431046,
  4007855749,
  2156068550,
  2156025341,
  469763511,
  86083848,
  4273303267,
  369131650,
  3317576739,
  1203697221,
  3887236946,
  369148602,
  3502126115,
  3200185925,
  3199385278,
  48830,
  348755,
  684569761,
  1528647,
  2212493167,
  2115570609,
  1065811,
  1347190329,
  4151246855,
  273777343,
  1527879,
  2183133039,
  2117143709,
  1524295,
  2170550127,
  2119241037,
  1524038,
  2157967215,
  2116619749,
  1524306,
  4291819375,
  2118715123,
  1524047,
  4279236463,
  2118192013,
  476745,
  4266653551,
  1095896637,
  4151246855,
  247070127,
  481349,
  4245682031,
  1163005797,
  4151246855,
  253099119,
  479314,
  4224710511,
  1128664797,
  4151246855,
  939653935,
  481347,
  4203738991,
  1297614425,
  4151246855,
  106822127,
  1527622,
  4182767471,
  2116094117,
  475986,
  4170184559,
  1112935725,
  2144665604,
  282707,
  1111557197,
  4151246855,
  227014447,
  475717,
  4136630127,
  1229132093,
  4151246855,
  279573999,
  480583,
  4115658607,
  1397952623,
  3164405761,
  4215367,
  1414561264,
  4194368,
  4212312,
  1145457196,
  4718656,
  0,
  2831149152,
  2094295692,
  1977775644,
  2254434415,
  3917474175,
  3341876758,
  1342695725,
  475022946,
  243266063,
  3136288760,
  3917474175,
  3759818492,
  3917474175,
  3759556348,
  3917474175,
  3759294204,
  3917474175,
  3759032060,
  3917474175,
  3758769916,
  3917474175,
  3758507772,
  3917474175,
  3758245628,
  3917474175,
  4270343932,
  3037923096,
  3878747670,
  3758684365,
  21557935,
  125884,
  671615168,
  146919948,
  3507081482,
  3227056351,
  201452316,
  1544112404,
  3221288988,
  3490458021,
  258159,
  3904748550,
  4261822466,
  553654064,
  2348872577,
  3373058316,
  4232857460,
  34150256,
  3878747654,
  1846340353,
  3876650560,
  1643968071,
  3538233352,
  3222337585,
  4265655299,
  4071614224,
  4272426553,
  1197475640,
  1074660336,
  389807642,
  553760014,
  314830927,
  4211865592,
  3657640192,
  386989632,
  4286117880,
  4262116354,
  3171555131,
  2131591047,
  2143911641,
  942343273,
  223151807,
  4263097663,
  2483046198,
  1090712512,
  1950413872,
  3543074245,
  4099200046,
  4232344576,
  4232054640,
  3106490224,
  4232297267,
  4044429168,
  3759481253,
  126977,
  16904193,
  4238014459,
  1175537169,
  1175995906,
  4160234241,
  3574594260,
  4232288770,
  4232193904,
  2600679280,
  124845123,
  386989632,
  386989632,
  2566997536,
  4237752312,
  4262050818,
  3174962998,
  323695,
  3040274424,
  603988992,
  884078144,
  1463549467,
  4031709321,
  4265616037,
  587278096,
  4160234241,
  3574397611,
  4265661707,
  4265613072,
  2566919952,
  4232251547,
  4232124272,
  2583770992,
  4262152096,
  3174848315,
  604026166,
  4131398656,
  3890037917,
  1176286480,
  4203870200,
  4272119841,
  3171944255,
  118947461,
  303100480,
  1788431107,
  3506192913,
  4272251546,
  1198524214,
  1074921724
]);

// instead:2
var bootromB1 = [];

// instead:3
var loadFirmware = void 0;

// src/utils/save-state.ts
var SERIALIZATION_QUIRK_INCOMPLETE = 1 << 0;
var SERIALIZATION_QUIRK_MUST_INITIALIZE = 1 << 1;
var SERIALIZATION_QUIRK_CORE_VARIABLE_SIZE = 1 << 2;
var SERIALIZATION_QUIRK_FRONT_VARIABLE_SIZE = 1 << 3;
var SERIALIZATION_QUIRK_SINGLE_SESSION = 1 << 4;
var SERIALIZATION_QUIRK_ENDIAN_DEPENDENT = 1 << 5;
var SERIALIZATION_QUIRK_PLATFORM_DEPENDENT = 1 << 6;
var SAVE_STATE_MAGIC = 1380995923;
var SAVE_STATE_VERSION = 16;
var SAVE_STATE_FLAG_FLASH = 1 << 0;
var SAVE_STATE_FLAG_PSRAM = 1 << 1;
var SAVE_STATE_FLAG_FLASH_WRITTEN = 1 << 2;
var SAVE_STATE_FLAG_PSRAM_WRITTEN = 1 << 3;
var SAVE_STATE_KNOWN_FLAGS = SAVE_STATE_FLAG_FLASH | SAVE_STATE_FLAG_PSRAM | SAVE_STATE_FLAG_FLASH_WRITTEN | SAVE_STATE_FLAG_PSRAM_WRITTEN;
var SAVE_STATE_CHIP_RP2040 = 0;
var SAVE_STATE_CHIP_RP2350 = 1;
var SAVE_STATE_ARCH_RISCV = 0;
var SAVE_STATE_ARCH_ARM = 1;
var SAVE_STATE_OMIT_FLASH = 1 << 0;
var SAVE_STATE_OMIT_PSRAM = 1 << 1;
var HEADER_TOTAL_WORDS = 5;
var SAVE_STATE_HEADER_WORDS = 8;
var f64Scratch = new Float64Array(1);
var u32Scratch = new Uint32Array(f64Scratch.buffer);
function stateF64Lo(v) {
  f64Scratch[0] = v;
  return u32Scratch[0];
}
function stateF64Hi(v) {
  f64Scratch[0] = v;
  return u32Scratch[1];
}
function stateF64From(lo, hi) {
  u32Scratch[0] = lo;
  u32Scratch[1] = hi;
  return f64Scratch[0];
}
var SaveStateStream = class {
  constructor(serializing, measuring) {
    this.pos = 0;
    // Tracked separately: typed-array length is erased in C.
    this.size = 0;
    // Set by the header writer or reader: which memory images the state carries
    // (SAVE_STATE_FLAG_*), and the change counts recorded for the ones it leaves out.
    this.flags = 0;
    this.flashChanges = 0;
    this.psramChanges = 0;
    // Cleared instead of throwing: cts2c turns `throw` into abort().
    this.ok = true;
    this.serializing = serializing;
    this.measuring = measuring;
    this.bytes = new Uint8Array(4);
    this.words = new Uint32Array(this.bytes.buffer);
  }
  attach(data, size) {
    this.bytes = data;
    this.words = new Uint32Array(data.buffer);
    this.size = size >>> 2;
    this.pos = 0;
    return this;
  }
  // For fields typed `Uint32` (C: uint32_t): reads back unsigned.
  u32(v) {
    const p = this.pos;
    this.pos = p + 1;
    if (this.measuring) {
      return v;
    }
    if (p >= this.size) {
      this.ok = false;
      return v;
    }
    if (this.serializing) {
      this.words[p] = v;
      return v;
    }
    return this.words[p];
  }
  // For plain `number` fields (C: int32_t): reads back signed, so a restored JS field
  // holds exactly what the C build holds. The emulator writes such values in both
  // number forms, so it cannot depend on their sign; savestate-coverage.spec.ts limits
  // the fields where the form may change to a reviewed list.
  i32(v) {
    const p = this.pos;
    this.pos = p + 1;
    if (this.measuring) {
      return v;
    }
    if (p >= this.size) {
      this.ok = false;
      return v;
    }
    if (this.serializing) {
      this.words[p] = v;
      return v;
    }
    return this.words[p] | 0;
  }
  bool(v) {
    const word = this.u32(v ? 1 : 0);
    if (this.measuring) {
      return v;
    }
    return word !== 0;
  }
  f64(v) {
    const lo = this.u32(stateF64Lo(v));
    const hi = this.u32(stateF64Hi(v));
    if (this.measuring) {
      return v;
    }
    return stateF64From(lo, hi);
  }
  i53(v) {
    return this.f64(v);
  }
  u32array(a, len) {
    const p = this.pos;
    this.pos = p + len;
    if (this.measuring) {
      return;
    }
    if (p + len > this.size) {
      this.ok = false;
      return;
    }
    const { words } = this;
    if (this.serializing) {
      for (let i = 0; i < len; i++) {
        words[p + i] = a[i];
      }
    } else {
      for (let i = 0; i < len; i++) {
        a[i] = words[p + i];
      }
    }
  }
  // Own copy of u32array's loop: delegating would pass int32_t* where it wants uint32_t*.
  i32array(a, len) {
    const p = this.pos;
    this.pos = p + len;
    if (this.measuring) {
      return;
    }
    if (p + len > this.size) {
      this.ok = false;
      return;
    }
    const { words } = this;
    if (this.serializing) {
      for (let i = 0; i < len; i++) {
        words[p + i] = a[i];
      }
    } else {
      for (let i = 0; i < len; i++) {
        a[i] = words[p + i] | 0;
      }
    }
  }
  u16array(a, len) {
    for (let i = 0; i < len; i++) {
      a[i] = this.u32(a[i]);
    }
  }
  u8array(a, len) {
    const start = this.pos * 4;
    const padded = len + 3 & ~3;
    this.pos += padded >>> 2;
    if (this.measuring) {
      return;
    }
    if (this.pos > this.size) {
      this.ok = false;
      return;
    }
    const { bytes } = this;
    if (this.serializing) {
      for (let i = 0; i < len; i++) {
        bytes[start + i] = a[i];
      }
      for (let i = len; i < padded; i++) {
        bytes[start + i] = 0;
      }
    } else {
      for (let i = 0; i < len; i++) {
        a[i] = bytes[start + i];
      }
    }
  }
  // Reserves room without writing it, for a variable-size section that must still
  // be counted at its maximum when measuring.
  skip(words) {
    this.pos += words;
    if (!this.measuring && this.pos > this.size) {
      this.ok = false;
    }
  }
  finish() {
    if (this.ok) {
      this.words[HEADER_TOTAL_WORDS] = this.pos - SAVE_STATE_HEADER_WORDS;
    }
  }
};
function writeSaveStateHeader(s, chipId, coreArch, flags, flashChanges, psramChanges) {
  s.flags = flags;
  s.u32(SAVE_STATE_MAGIC);
  s.u32(SAVE_STATE_VERSION);
  s.u32(flags);
  s.u32(chipId);
  s.u32(coreArch);
  s.u32(0);
  s.u32(flashChanges);
  s.u32(psramChanges);
}
function readSaveStateHeader(s, chipId, coreArch) {
  const magic = s.u32(0);
  const version = s.u32(0);
  s.flags = s.u32(0);
  const chip = s.u32(0);
  const arch = s.u32(0);
  const totalWords = s.u32(0);
  s.flashChanges = s.u32(0);
  s.psramChanges = s.u32(0);
  if (magic !== SAVE_STATE_MAGIC || version !== SAVE_STATE_VERSION || chip !== chipId || arch !== coreArch || (s.flags & ~SAVE_STATE_KNOWN_FLAGS) !== 0 || // An image in the state is one that had been written.
  s.flags & SAVE_STATE_FLAG_FLASH && !(s.flags & SAVE_STATE_FLAG_FLASH_WRITTEN) || s.flags & SAVE_STATE_FLAG_PSRAM && !(s.flags & SAVE_STATE_FLAG_PSRAM_WRITTEN) || SAVE_STATE_HEADER_WORDS + totalWords > s.size) {
    return -1;
  }
  return s.ok ? totalWords : -1;
}

// src/rp2350.ts
var FLASH_START_ADDRESS2 = 268435456;
var RAM_START_ADDRESS2 = 536870912;
var DPRAM_START_ADDRESS = 1343225856;
var SIO_START_ADDRESS = 3489660928;
var PPB_START_ADDRESS = 3758096384;
var PPB_END_ADDRESS = 3774873600;
var LOG_NAME = "RP2350";
var KB = 1024;
var MB = 1024 * KB;
var MHz = 1e6;
var FLASH_SIZE2 = 16 * MB;
var SRAM_SIZE = (256 * 2 + 8) * 1024;
var PSRAM_SIZE2 = 8 * MB;
var XIP_CS_MASK = 50331648;
var XIP_CS1 = 16777216;
var XIP_ALIAS_MASK = 201326592;
var XIP_MAINTENANCE = 134217728;
var RESETS_ADC = 1 << 0;
var RESETS_DMA = 1 << 2;
var RESETS_I2C0 = 1 << 4;
var RESETS_I2C1 = 1 << 5;
var RESETS_PIO0 = 1 << 11;
var RESETS_PIO1 = 1 << 12;
var RESETS_PIO2 = 1 << 13;
var RESETS_SHA256 = 1 << 17;
var RESETS_SPI0 = 1 << 18;
var RESETS_SPI1 = 1 << 19;
var RESETS_UART0 = 1 << 26;
var RESETS_UART1 = 1 << 27;
var RESETS_USBCTRL = 1 << 28;
var RP2350 = class {
  constructor(options = {}) {
    this.bootrom = new Uint32Array((32 >>> 2) * KB);
    this.bootromBytes = this.bootrom.length * 4;
    this.sram = new Uint8Array((256 * 2 + 8) * 1024);
    this.sram32 = new Uint32Array(this.sram.buffer);
    this.sram16 = new Uint16Array(this.sram.buffer);
    this.flash = new Uint8Array(FLASH_SIZE2);
    this.flash16 = new Uint16Array(this.flash.buffer);
    this.flash32 = new Uint32Array(this.flash.buffer);
    this.psram = new Uint8Array(PSRAM_SIZE2);
    this.psram16 = new Uint16Array(this.psram.buffer);
    this.psram32 = new Uint32Array(this.psram.buffer);
    this.usbDPRAM = new Uint8Array(4 * KB);
    this.usbDPRAMView = new DataView(this.usbDPRAM.buffer);
    // ─── RISC-V decoded-instruction cache ─────────────────────────────
    // One Int53Array per region: each slot packs ops(low32) + raw_imm(high21).
    // 0 = not-yet-decoded. Single array load on cache hit.
    this.sramDecode = new Int53Array(this.sram.length / 2);
    this.flashDecode = new Int53Array(FLASH_SIZE2 / 2);
    this.psramDecode = new Int53Array(PSRAM_SIZE2 / 2);
    // Whether anything has written flash / PSRAM through the emulator, and how often
    // (wrapping, like the int32 the C build holds). A save state carries an image only
    // once it has been written; see serialize().
    this.flashWritten = false;
    this.psramWritten = false;
    this.flashChanges = 0;
    this.psramChanges = 0;
    this.identifier = "rp2350";
    /* Clocks */
    this.clock = new SimulationClock(150 * MHz);
    this.clkSys = 150 * MHz;
    this.clkPeri = 150 * MHz;
    /** Crystal oscillator frequency. 12 MHz on the Raspberry Pi Pico 2 and most other boards. */
    this.xoscFreq = 12 * MHz;
    /** Ring oscillator frequency. Varies with voltage/temperature on real silicon. */
    this.roscFreq = 6.5 * MHz;
    this.sio = new RP2350SIO(
      this,
      25 /* SIO_IRQ_FIFO */,
      25 /* SIO_IRQ_FIFO */,
      29 /* SIO_IRQ_MTIMECMP */
    );
    /** RP2350 OTP fuse array and control interface. */
    this.otp = new RP2350OTP(this, "OTP_BASE");
    this.watchdog = new RPWatchdog(this, "WATCHDOG_BASE");
    this.uart = [
      new RPUART(this, "UART0", 33 /* UART0_IRQ */, {
        rx: 29 /* DREQ_UART0_RX */,
        tx: 28 /* DREQ_UART0_TX */
      }),
      new RPUART(this, "UART1", 34 /* UART1_IRQ */, {
        rx: 31 /* DREQ_UART1_RX */,
        tx: 30 /* DREQ_UART1_TX */
      })
    ];
    this.i2c = [
      new RPI2C(this, "I2C0", 36 /* I2C0_IRQ */, {
        rx: 45 /* DREQ_I2C0_RX */,
        tx: 44 /* DREQ_I2C0_TX */
      }),
      new RPI2C(this, "I2C1", 37 /* I2C1_IRQ */, {
        rx: 47 /* DREQ_I2C1_RX */,
        tx: 46 /* DREQ_I2C1_TX */
      })
    ];
    this.pwm = new RPPWM(
      this,
      "PWM_BASE",
      8 /* PWM_IRQ_WRAP_0 */,
      32 /* DREQ_PWM_WRAP0 */,
      12,
      9 /* PWM_IRQ_WRAP_1 */
    );
    this.adc = new RPADC(this, "ADC", 35 /* ADC_IRQ_FIFO */, 48 /* DREQ_ADC */, 8);
    this.gpio = Array(48).fill(0).map((v, i) => new GPIOPin(this, i));
    this.qspi = [
      new GPIOPin(this, 0, "SCLK"),
      new GPIOPin(this, 1, "SS"),
      new GPIOPin(this, 2, "SD0"),
      new GPIOPin(this, 3, "SD1"),
      new GPIOPin(this, 4, "SD2"),
      new GPIOPin(this, 5, "SD3")
    ];
    this.dma = new RP2350DMA(this, "DMA", 10 /* DMA_IRQ_0 */);
    this.pio = [
      new RPPIO(
        this,
        "PIO0",
        15 /* PIO0_IRQ_0 */,
        0,
        4 /* DREQ_PIO0_RX0 */,
        0 /* DREQ_PIO0_TX0 */,
        8
      ),
      new RPPIO(
        this,
        "PIO1",
        17 /* PIO1_IRQ_0 */,
        1,
        12 /* DREQ_PIO1_RX0 */,
        8 /* DREQ_PIO1_TX0 */,
        8
      ),
      new RPPIO(
        this,
        "PIO2",
        19 /* PIO2_IRQ_0 */,
        2,
        20 /* DREQ_PIO2_RX0 */,
        16 /* DREQ_PIO2_TX0 */,
        8
      )
    ];
    this.usbCtrl = new RPUSBController(this, "USB", 14 /* USBCTRL_IRQ */);
    this.spi = [
      new RPSPI(this, "SPI0", 31 /* SPI0_IRQ */, {
        rx: 25 /* DREQ_SPI0_RX */,
        tx: 24 /* DREQ_SPI0_TX */
      }),
      new RPSPI(this, "SPI1", 32 /* SPI1_IRQ */, {
        rx: 27 /* DREQ_SPI1_RX */,
        tx: 26 /* DREQ_SPI1_TX */
      })
    ];
    this.logger = new ConsoleLogger(0 /* Debug */, true);
    // Host listeners notified when clk_sys changes. Push-only: like GPIOPin's listeners,
    // there is no unsubscribe (the closure was untranslatable to C).
    this.clockListeners = [];
    this.ioQspi = new RPIOQSPI(this, "IO_QSPI_BASE");
    this.xipQmi = new RPXIPQMI(this, "XIP_QMI_BASE");
    this.xipCtrl = new RP2350XIPCache(this, "XIP_CTRL_BASE");
    this.timer0 = new RPTimer(this, "TIMER0_BASE", 0 /* TIMER0_IRQ_0 */);
    this.timer1 = new RPTimer(this, "TIMER1_BASE", 4 /* TIMER1_IRQ_0 */);
    this.clocks = new RPClocks(this, "CLOCKS_BASE");
    this.psm = new RP2350PSM(this, "PSM_BASE");
    this.resets = new RPReset(this, "RESETS_BASE");
    this.padsBank0 = new RP2350PADS(this, "PADS_BANK0_BASE", "bank0");
    this.padsQspi = new RP2350PADS(this, "PADS_QSPI_BASE", "qspi");
    this.pllSys = new RP2350PLL(this, "PLL_SYS_BASE");
    this.pllUsb = new RP2350PLL(this, "PLL_USB_BASE");
    this.bootRam = new RPBootRAM(this, "BOOTRAM_BASE");
    this.trng = new RP2350TRNG(this, "TRNG_BASE");
    this.sha256 = new RP2350SHA256(this, "SHA256_BASE");
    this.powman = new RP2350POWMAN(this, "POWMAN_BASE");
    this.peripherals = {
      262144: new RP2350SysInfo(this, "SYSINFO_BASE"),
      262152: new RP2350SysCfg(this, "SYSCFG"),
      262160: this.clocks,
      262168: this.psm,
      262176: this.resets,
      262184: new RP2350IO(this, "IO_BANK0_BASE"),
      262192: this.ioQspi,
      262200: this.padsBank0,
      262208: this.padsQspi,
      262216: new UnimplementedPeripheral(this, "XOSC_BASE"),
      262224: this.pllSys,
      262232: this.pllUsb,
      262240: new UnimplementedPeripheral(this, "ACCESSCTRL_BASE"),
      262248: new UnimplementedPeripheral(this, "BUSCTRL_BASE"),
      //TODO new RPBUSCTRL(this, 'BUSCTRL_BASE'),
      262256: this.uart[0],
      262264: this.uart[1],
      262272: this.spi[0],
      262280: this.spi[1],
      262288: this.i2c[0],
      262296: this.i2c[1],
      262304: this.adc,
      262312: this.pwm,
      262320: this.timer0,
      262328: this.timer1,
      262336: new UnimplementedPeripheral(this, "HSTX_CTRL_BASE"),
      262344: this.xipCtrl,
      262352: this.xipQmi,
      262360: this.watchdog,
      262364: this.watchdog,
      //0x400xx: new RP2040RTC(this, 'RTC_BASE'),
      262368: this.bootRam,
      262376: new UnimplementedPeripheral(this, "ROSC_BASE"),
      262384: this.trng,
      262392: this.sha256,
      262400: this.powman,
      262408: new UnimplementedPeripheral(this, "TICKS_BASE"),
      262432: this.otp,
      // OTP_DATA window (16KB at 0x40130000). Spans 4 x 16KB APB blocks.
      262448: new RP2350OTPData(this, "OTP_DATA", this.otp),
      262452: new RP2350OTPData(this, "OTP_DATA", this.otp),
      262456: new RP2350OTPData(this, "OTP_DATA", this.otp),
      262460: new RP2350OTPData(this, "OTP_DATA", this.otp),
      262496: new RPTBMAN(this, "TBMAN_BASE"),
      327680: this.dma,
      327952: this.usbCtrl,
      328192: this.pio[0],
      328448: this.pio[1],
      328704: this.pio[2],
      328960: new RP2350XIPAux(this, "XIP_AUX_BASE", this.xipCtrl, this.xipQmi)
    };
    // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-function
    this.onTrace = (coreNumber, pc, tag) => {
    };
    // Stall cycles of XIP accesses made outside a core's instruction (DMA); see takeXipStall().
    this.xipUnchargedStall = 0;
    /** Set by a watchdog trigger. The reset runs at the end of stepThings(), once the
     * instruction that wrote WATCHDOG_CTRL has completed: resetting the cores inside that
     * instruction would let it go on with the fresh reset state (a RISC-V core would add
     * its length to the reset pc). */
    this.watchdogResetPending = false;
    // Set while an instruction fetch runs through xipAccess().
    this.xipFetching = false;
    this.currentCore = 0;
    this.disassembly = "";
    // The enabled state machines and those with a sticky pin write, and the PIOs owning them; rebuilt by
    // updatePioActiveLists() on every enable/disable.
    this.pioActiveSms = new Array(12);
    this.pioActiveSmCount = 0;
    this.pioActivePios = new Array(3);
    this.pioActivePioCount = 0;
    this.xipQmi.ioQspi = this.ioQspi;
    this.xipQmi.xipCache = this.xipCtrl;
    this.xipTiming = options.xipTiming ?? false;
    this.xipChargeCores = this.xipTiming;
    this.xipQmi.flashBusyTiming = options.flashBusyTiming ?? false;
    this.coreArch = options.coreArch ?? "riscv";
    this.isArmCore = this.coreArch === "arm";
    if (this.isArmCore) {
      this.core = [new CortexM33Core(this, "ARMCore0", 0), new CortexM33Core(this, "ARMCore1", 1)];
      this.ppb = new RPPPB2350(this, "PPB");
    } else {
      this.core = [new CPU(this, "RISCVCore0", 0), new CPU(this, "RISCVCore1", 1)];
    }
    const archsel = this.coreArch === "riscv" ? 3 : 0;
    this.otp.writeUint32(344, archsel);
    this.otp.writeUint32(348, archsel);
    this.bootrom.set(bootrom_rp2350);
    this.flash.fill(255);
    this.reset();
    this.core[0].setOtherCore(this.core[1]);
    this.core[1].setOtherCore(this.core[0]);
    for (const pin of this.gpio) {
      pin.padValue = 278;
    }
    for (const pin of this.qspi) {
      pin.padValue = 342;
    }
    this.qspi[1].padValue = 346;
    this.qspi[1].setInputValue(true);
    this.watchdog.onWatchdogTrigger = () => {
      this.watchdogResetPending = true;
    };
    if (options.loadFirmware) {
      this.loadFirmware(options.loadFirmware);
    }
    this.clock.seal();
  }
  /** RISC-V core 0 (only valid when coreArch === 'riscv'). */
  get riscvCore0() {
    return this.core[0];
  }
  /** RISC-V core 1 (only valid when coreArch === 'riscv'). */
  get riscvCore1() {
    return this.core[1];
  }
  /** ARM Cortex-M33 core 0 (only valid when coreArch === 'arm'). */
  get armCore0() {
    return this.core[0];
  }
  /** ARM Cortex-M33 core 1 (only valid when coreArch === 'arm'). */
  get armCore1() {
    return this.core[1];
  }
  // Back-compat accessors (only valid when coreArch === 'riscv') ----------------
  get core0() {
    return this.core[0];
  }
  get core1() {
    return this.core[1];
  }
  /** Registers a listener to be notified whenever clk_sys changes. */
  addClockListener(listener) {
    this.clockListeners.push(listener);
  }
  loadBootrom(bootromData) {
    this.bootrom.set(bootromData);
    this.reset();
  }
  loadDisassembly(dis) {
    this.disassembly = dis;
  }
  /**
   * Load firmware from a HEX or UF2 file, then (by default) re-initialise
   * the chip so the cores start ready to boot the loaded image.
   *
   * For SRAM images, watchdog scratch[4..7] is set up as a vectored-boot
   * handshake so the bootrom scans the SRAM window for an IMAGE_DEF block
   * and launches the firmware (replicating what nsboot does on real
   * hardware after a UF2 upload). For flash images, the bootrom does its
   * normal flash scan.
   *
   * See `src/utils/load-firmware.ts` for option details (override entry PC,
   * skip chip init, etc.).
   */
  loadFirmware(path, options) {
    this.invalidateDecodeCache();
    const result = loadFirmware(this, path, options);
    this.flashWritten = false;
    this.flashChanges = this.flashChanges + 1 | 0;
    this.logXipState();
    return result;
  }
  /** Tells which XIP timing features the chip runs with, since they change cycle counts. */
  logXipState() {
    if (this.xipTiming) {
      if (this.xipQmi.flashBusyTiming) {
        this.logger.info(
          "XIP",
          "XIP timing emulation is on (cache, QMI transfers, flash busy time)"
        );
      } else {
        this.logger.info(
          "XIP",
          "XIP timing emulation is on (cache, QMI transfers; flash busy time is off)"
        );
      }
    } else {
      this.logger.info(
        "XIP",
        "XIP timing emulation is off: flash and PSRAM reads take no extra time (RP2350Options.xipTiming enables it)"
      );
    }
  }
  /**
   * @param enableCoprocessors ARM only: when true, sets CPACR to enable full
   * access to all 8 coprocessor slots (CP0-CP11) directly, matching what the
   * real bootrom does during its own boot sequence. Defaults to false (real
   * ARMv8-M reset state: all coprocessors disabled) so that booting *through*
   * the emulated bootrom — which sets CPACR itself — isn't short-circuited.
   * Callers that skip the bootrom (e.g. jumping straight to a firmware reset
   * vector) can pass true to get FPU/DSP access without replicating the
   * bootrom's own CPACR setup.
   */
  reset(enableCoprocessors = false) {
    if (this.isArmCore) {
      for (const c of this.core) c.reset(enableCoprocessors);
    } else {
      for (const c of this.core) c.reset();
    }
    this.resetBlocks(~0);
    this.pwm.reset();
    this.timer0.resetSource();
    this.timer1.resetSource();
    this.xipCtrl.reset();
    this.xipQmi.reset();
  }
  /** ADC, DMA, I2C, PIO, SHA-256, SPI, UART and USB controller are the blocks whose reset is modelled. */
  resetBlocks(blocks) {
    if (blocks & RESETS_ADC) this.adc.reset();
    if (blocks & RESETS_DMA) this.dma.reset();
    if (blocks & RESETS_I2C0) this.i2c[0].reset();
    if (blocks & RESETS_I2C1) this.i2c[1].reset();
    if (blocks & RESETS_PIO0) this.pio[0].reset();
    if (blocks & RESETS_PIO1) this.pio[1].reset();
    if (blocks & RESETS_PIO2) this.pio[2].reset();
    if (blocks & RESETS_SHA256) this.sha256.reset();
    if (blocks & RESETS_SPI0) this.spi[0].reset();
    if (blocks & RESETS_SPI1) this.spi[1].reset();
    if (blocks & RESETS_UART0) this.uart[0].reset();
    if (blocks & RESETS_UART1) this.uart[1].reset();
    if (blocks & RESETS_USBCTRL) this.usbCtrl.reset();
  }
  readUint32(address) {
    address = address >>> 0;
    if (address & 3) {
      const pc = this.core[this.currentCore]?.PC;
      throw Error(
        `${LOG_NAME} unaligned word read from address ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`
      );
    }
    if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      return this.sram32[address - RAM_START_ADDRESS2 >>> 2];
    } else if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      if (this.xipTiming) {
        this.xipAccess(address, false);
      }
      if (this.isPsramAddress(address)) {
        return this.psram32[(address & PSRAM_SIZE2 - 1) >>> 2];
      }
      return this.flash32[(address & FLASH_SIZE2 - 1) >>> 2];
    } else if (address >= SIO_START_ADDRESS && address < SIO_START_ADDRESS + 268435456) {
      return this.sio.readUint32(address - SIO_START_ADDRESS, this.currentCore);
    } else if (this.isArmCore && address >= 3758227456 && address < 3758292992) {
      return this.ppb.readUint32ViaCore(address & 4294836223 & 16777215, this.currentCore);
    } else if (this.isArmCore && address >= PPB_START_ADDRESS && address < PPB_END_ADDRESS) {
      return this.ppb.readUint32ViaCore(address & 16777215, this.currentCore);
    }
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      return peripheral.readUint32(address & 16383);
    }
    if (address < this.bootromBytes) {
      return this.bootrom[address >>> 2];
    } else if (address >= DPRAM_START_ADDRESS && address < DPRAM_START_ADDRESS + this.usbDPRAM.length) {
      return this.usbDPRAMView.getUint32(address - DPRAM_START_ADDRESS, true);
    }
    {
      const pc = this.core[this.currentCore]?.PC;
      throw Error(
        `${LOG_NAME} Read from invalid memory address: ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`
      );
    }
  }
  /** PLL_SYS output frequency, in Hz, derived from its divider registers. */
  getPllSysFrequency() {
    return this.pllSys.frequency;
  }
  /** PLL_USB output frequency, in Hz, derived from its divider registers. */
  getPllUsbFrequency() {
    return this.pllUsb.frequency;
  }
  /**
   * Recomputes `clkSys` and `clkPeri` from the PLL and CLOCKS registers and updates the
   * peripherals derived from them. Until firmware configures the clock tree, each keeps
   * its default. Called by the PLL and CLOCKS peripherals when their registers change.
   */
  updateClocks() {
    this.updateClkSys();
    this.updateClkPeri();
  }
  updateClkSys() {
    const clkSys = this.clocks.sysFreq | 0;
    if (!clkSys || clkSys === this.clkSys) {
      return;
    }
    const oldClkSys = this.clkSys;
    this.clkSys = clkSys;
    if (this.ppb) {
      this.ppb.setSystickFrequency(clkSys);
    }
    this.pwm.clkSysChanged();
    this.dma.clkSysChanged(oldClkSys);
    this.timer0.clkSysChanged();
    this.timer1.clkSysChanged();
    for (const listener of this.clockListeners) {
      listener.onClockChange(clkSys, oldClkSys);
    }
  }
  updateClkPeri() {
    const clkPeri = this.clocks.periFreq | 0;
    if (!clkPeri || clkPeri === this.clkPeri) {
      return;
    }
    this.clkPeri = clkPeri;
    this.uart[0].clkPeriChanged();
    this.uart[1].clkPeriChanged();
  }
  findPeripheral(address) {
    return this.peripherals[address >>> 14 << 2];
  }
  /** We assume the address is 16-bit aligned */
  readUint16(address) {
    if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      return this.sram16[address - RAM_START_ADDRESS2 >>> 1];
    } else if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      if (this.xipTiming) {
        this.xipAccess(address, false);
      }
      if (this.isPsramAddress(address)) {
        return this.psram16[(address & PSRAM_SIZE2 - 1) >>> 1];
      }
      return this.flash16[(address & FLASH_SIZE2 - 1) >>> 1];
    }
    const value = this.readUint32(address & 4294967292);
    return address & 2 ? (value & 4294901760) >>> 16 : value & 65535;
  }
  readUint8(address) {
    if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      if (this.xipTiming) {
        this.xipAccess(address, false);
      }
      if (this.isPsramAddress(address)) {
        return this.psram[address & PSRAM_SIZE2 - 1];
      }
      return this.flash[address & FLASH_SIZE2 - 1];
    } else if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      return this.sram[address - RAM_START_ADDRESS2];
    }
    const value = this.readUint16(address & 4294967294);
    return (address & 1 ? (value & 65280) >>> 8 : value & 255) >>> 0;
  }
  /**
   * Runs an XIP access through the cache model and, on a miss or an uncached access,
   * stalls the current core until the QMI has transferred the data.
   */
  xipAccess(address, write) {
    const fetch = this.xipFetching;
    if (this.xipCtrl.lookup(address, this.currentCore, fetch)) {
      return;
    }
    const core = this.core[this.currentCore];
    const stall = this.xipCtrl.miss(address, core.getCycles(), write, this.currentCore, fetch);
    if (this.xipChargeCores) {
      core.addCycles(stall);
    } else {
      this.xipUnchargedStall += stall;
    }
  }
  readXipWord(offset) {
    if (this.isPsramAddress(FLASH_START_ADDRESS2 | offset)) {
      return this.psram32[(offset & PSRAM_SIZE2 - 1) >>> 2];
    }
    return this.flash32[(offset & FLASH_SIZE2 - 1) >>> 2];
  }
  /** XIP stall of the accesses made while no core is being charged (see IRPChip). */
  takeXipStall() {
    const stall = this.xipUnchargedStall;
    this.xipUnchargedStall = 0;
    return stall;
  }
  /** Reads an instruction halfword: readUint16(), with an XIP access counted as an
   * instruction fetch (the fetch unit reads whole words). */
  fetchUint16(address) {
    if (this.xipTiming && address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      this.xipFetching = true;
      const value = this.readUint16(address);
      this.xipFetching = false;
      return value;
    }
    return this.readUint16(address);
  }
  /** Runs an instruction fetch through the XIP model (see fetchUint16). */
  xipFetch(address) {
    if (this.xipCtrl.fetchRepeat(address, this.currentCore)) return;
    this.xipFetching = true;
    this.xipAccess(address, false);
    this.xipFetching = false;
  }
  /** True for XIP addresses (0x10000000..0x1fffffff) that hit the CS1 PSRAM window
   * (any alias except the cache-maintenance one). */
  isPsramAddress(address) {
    return (address & XIP_CS_MASK) === XIP_CS1 && (address & XIP_ALIAS_MASK) !== XIP_MAINTENANCE;
  }
  invalidatePsramDecode(offset, len) {
    this.psramWritten = true;
    this.psramChanges = this.psramChanges + 1 | 0;
    const startIdx = offset >>> 1;
    const endIdx = offset + len - 1 >>> 1;
    if (startIdx > 0) this.psramDecode[startIdx - 1] = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      this.psramDecode[i] = 0;
    }
  }
  invalidateSramDecode(address, len) {
    const startIdx = address - RAM_START_ADDRESS2 >>> 1;
    const endIdx = address + len - 1 - RAM_START_ADDRESS2 >>> 1;
    if (startIdx > 0) this.sramDecode[startIdx - 1] = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      this.sramDecode[i] = 0;
    }
  }
  /** Drops every cached decode. For callers that rewrite code memory behind the
   * caches' back, i.e. anything loading an image rather than executing stores. */
  invalidateDecodeCache() {
    this.sramDecode.fill(0);
    this.flashDecode.fill(0);
    this.psramDecode.fill(0);
  }
  /** Drops cached flash decodes covering a flash byte range (offset, len).
   * Called by the QMI direct-mode flash model after erase/program change
   * chip.flash behind the caches' back (XIP writes bypass writeUint*).
   * Mirrors invalidateSramDecode, including the preceding-halfword overlap. */
  invalidateFlashDecode(address, len) {
    this.flashWritten = true;
    this.flashChanges = this.flashChanges + 1 | 0;
    const startIdx = (address & FLASH_SIZE2 - 1) >>> 1;
    const endIdx = (address + len - 1 & FLASH_SIZE2 - 1) >>> 1;
    if (startIdx > 0) this.flashDecode[startIdx - 1] = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      this.flashDecode[i] = 0;
    }
  }
  /** Cache maintenance for writes to the 0x18 alias; latency for PSRAM writes. */
  xipWrite(address) {
    if ((address & XIP_ALIAS_MASK) === XIP_MAINTENANCE) {
      this.xipCtrl.maintenance(address);
    } else if (this.xipTiming && (address & XIP_CS_MASK) === XIP_CS1) {
      this.xipAccess(address, true);
    }
  }
  writeUint32(address, value) {
    address = address >>> 0;
    if (address & 3) {
      const pc = this.core[this.currentCore]?.PC;
      throw Error(
        `${LOG_NAME} unaligned word write to address ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`
      );
    }
    if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      this.sram32[address - RAM_START_ADDRESS2 >>> 2] = value;
      this.invalidateSramDecode(address, 4);
    } else if (address >= SIO_START_ADDRESS && address < SIO_START_ADDRESS + 268435456) {
      this.sio.writeUint32(address - SIO_START_ADDRESS, value, this.currentCore);
    } else if (this.isArmCore && address >= 3758227456 && address < 3758292992) {
      this.ppb.writeUint32ViaCore(address & 4294836223 & 16777215, value, this.currentCore);
    } else if (this.isArmCore && address >= PPB_START_ADDRESS && address < PPB_END_ADDRESS) {
      this.ppb.writeUint32ViaCore(address & 16777215, value, this.currentCore);
    } else {
      const peripheral = this.findPeripheral(address);
      if (peripheral) {
        const atomicType = (address & 12288) >> 12;
        const offset = address & 4095;
        peripheral.writeUint32Atomic(offset, value, atomicType);
      } else if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
        this.xipWrite(address);
        if (this.isPsramAddress(address)) {
          const off = address & PSRAM_SIZE2 - 1;
          this.psram32[off >>> 2] = value;
          this.invalidatePsramDecode(off, 4);
        }
        return;
      } else if (address < this.bootromBytes) {
        return;
      } else if (address >= DPRAM_START_ADDRESS && address < DPRAM_START_ADDRESS + this.usbDPRAM.length) {
        const offset = address - DPRAM_START_ADDRESS;
        this.usbDPRAMView.setUint32(offset, value, true);
        this.usbCtrl.DPRAMUpdated(offset, value);
      } else {
        const pc = this.core[this.currentCore]?.PC;
        throw Error(
          `${LOG_NAME} Write to invalid memory address: ${address.toString(16)} at PC=${pc !== void 0 ? pc.toString(16) : "unknown"} (core${this.currentCore})`
        );
      }
    }
  }
  writeUint8(address, value) {
    if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      this.sram[address - RAM_START_ADDRESS2] = value;
      this.invalidateSramDecode(address, 1);
      return;
    }
    if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      this.xipWrite(address);
      if (this.isPsramAddress(address)) {
        const off = address & PSRAM_SIZE2 - 1;
        this.psram[off] = value;
        this.invalidatePsramDecode(off, 1);
      }
      return;
    }
    const alignedAddress = (address & 4294967292) >>> 0;
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      const shift2 = (address & 3) << 3;
      if (peripheral.byteAddressable()) {
        const offset2 = alignedAddress & 16383;
        const originalValue2 = peripheral.readUint32(offset2);
        peripheral.writeUint32(
          offset2,
          originalValue2 & ~(255 << shift2) | (value & 255) << shift2
        );
        return;
      }
      const atomicType = (alignedAddress & 12288) >> 12;
      const offset = alignedAddress & 4095;
      peripheral.writeNarrow(offset, value & 255, 1, atomicType);
      return;
    }
    const shift = (address & 3) << 3;
    const originalValue = this.readUint32(alignedAddress);
    this.writeUint32(
      alignedAddress,
      originalValue & ~(255 << shift) | (value & 255) << shift
    );
  }
  writeUint16(address, value) {
    if (address >= RAM_START_ADDRESS2 && address < RAM_START_ADDRESS2 + this.sram.length) {
      this.sram16[address - RAM_START_ADDRESS2 >>> 1] = value;
      this.invalidateSramDecode(address, 2);
      return;
    }
    if (address >= FLASH_START_ADDRESS2 && address < RAM_START_ADDRESS2) {
      this.xipWrite(address);
      if (this.isPsramAddress(address)) {
        const off = address & PSRAM_SIZE2 - 1;
        this.psram16[off >>> 1] = value;
        this.invalidatePsramDecode(off, 2);
      }
      return;
    }
    const alignedAddress = (address & 4294967292) >>> 0;
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      const shift2 = (address & 3) << 3;
      if (peripheral.byteAddressable()) {
        const offset2 = alignedAddress & 16383;
        const originalValue2 = peripheral.readUint32(offset2);
        peripheral.writeUint32(
          offset2,
          originalValue2 & ~(65535 << shift2) | (value & 65535) << shift2
        );
        return;
      }
      const atomicType = (alignedAddress & 12288) >> 12;
      const offset = alignedAddress & 4095;
      peripheral.writeNarrow(offset, value & 65535, 2, atomicType);
      return;
    }
    const shift = (address & 3) << 3;
    const originalValue = this.readUint32(alignedAddress);
    this.writeUint32(
      alignedAddress,
      originalValue & ~(65535 << shift) | (value & 65535) << shift
    );
  }
  dma_clearDREQ(dreq) {
    this.dma.clearDREQ(dreq);
  }
  dma_setDREQ(dreq) {
    this.dma.setDREQ(dreq);
  }
  dma_requestDREQ(dreq, count) {
    this.dma.requestDREQ(dreq, count);
  }
  /**
   * The PIOs, SPIs, the ADC, the XIP stream reader and the QMI ask for what their FIFOs have or
   * need, and the SHA-256 core asks for a block until it gets one; PWM wraps are over once sent.
   */
  dma_restartRequests(dreq) {
    if (dreq <= 23 /* DREQ_PIO2_RX3 */) return this.pio[dreq >>> 3].dmaRequests(dreq & 7);
    if (dreq <= 27 /* DREQ_SPI1_RX */) {
      return this.spi[dreq <= 25 /* DREQ_SPI0_RX */ ? 0 : 1].restartRequests(dreq);
    }
    if (dreq === 48 /* DREQ_ADC */) return this.adc.restartRequests();
    if (dreq === 49 /* DREQ_XIP_STREAM */) return this.xipCtrl.streamRequests;
    if (dreq === 50 /* DREQ_XIP_QMITX */) return this.xipQmi.txRequests;
    if (dreq === 51 /* DREQ_XIP_QMIRX */) return this.xipQmi.rxRequests;
    return dreq === 54 /* DREQ_SHA256 */ ? this.sha256.requests : 0;
  }
  get cycles() {
    return this.core[0].getCycles();
  }
  gpioValues(start_index) {
    const { gpio } = this;
    let result = 0;
    const end_index = Math.min(start_index + 32, gpio.length);
    for (let gpioIndex = start_index; gpioIndex < end_index; gpioIndex++) {
      if (gpio[gpioIndex].inputValue) {
        result |= 1 << gpioIndex - start_index;
      }
    }
    return result;
  }
  gpioRawOutputValue(index) {
    const functionSelect = this.gpio[index].functionSelect;
    switch (functionSelect) {
      case FUNCTION_PWM:
        return this.pwm.getPinValue(index);
      case FUNCTION_SIO:
        return this.sio.getPinValue(index);
      case FUNCTION_PIO0:
        return this.pio[0].getPinValue(index);
      case FUNCTION_PIO1:
        return this.pio[1].getPinValue(index);
      case FUNCTION_PIO2:
        return this.pio[2].getPinValue(index);
      default:
        return false;
    }
  }
  gpioRawOutputEnable(index) {
    const functionSelect = this.gpio[index].functionSelect;
    switch (functionSelect) {
      case FUNCTION_PWM:
        return this.pwm.getPinDirection(index);
      case FUNCTION_SIO:
        return this.sio.getOutputEnabled(index);
      case FUNCTION_PIO0:
        return this.pio[0].getPinOutputEnabled(index);
      case FUNCTION_PIO1:
        return this.pio[1].getPinOutputEnabled(index);
      case FUNCTION_PIO2:
        return this.pio[2].getPinOutputEnabled(index);
      default:
        return false;
    }
  }
  gpioInputValueHasBeenSet(index) {
    if (this.gpio[index].functionSelect === FUNCTION_PWM) {
      this.pwm.gpioOnInput(index);
    }
    for (const pio of this.pio) {
      for (const machine of pio.machines) {
        if (machine.enabled && machine.waiting && machine.waitType === 1 /* Pin */ && machine.waitIndex === index) {
          machine.checkWait();
        }
      }
    }
  }
  setInterrupt(irq, value) {
    this.core[0].setInterrupt(irq, value);
    this.core[1].setInterrupt(irq, value);
  }
  setInterruptCore(irq, value, core) {
    this.core[core].setInterrupt(irq, value);
  }
  // Each core has its own GPIO interrupt enables: PROC0_INTS feeds core 0 and PROC1_INTS core 1.
  updateIOInterrupt() {
    let proc0 = false;
    let proc1 = false;
    for (const pin of this.gpio) {
      if (pin.rawInterrupt) {
        proc0 = true;
      }
      if (pin.proc1Interrupt) {
        proc1 = true;
      }
    }
    this.setInterruptCore(21 /* IO_IRQ_BANK0 */, proc0, 0);
    this.setInterruptCore(21 /* IO_IRQ_BANK0 */, proc1, 1);
  }
  // The hottest function in the emulator: one call per core0 instruction. Both
  // branches are the same three steps, but written against the concrete core type —
  // `core[]` is ICpuCore[], and every access through it costs an indirect vtable call
  // the C compiler can't devirtualize (`cycles` isn't even reachable through the fat
  // pointer, hence getCycles()). Narrowing once on the construction-fixed `isArmCore`
  // makes executeInstruction()/executeInstructionsUpTo() direct calls and `cycles` a
  // plain field read; the branch itself is perfectly predicted.
  stepCores() {
    if (this.isArmCore) {
      const core02 = this.armCore0;
      this.currentCore = 0;
      const before = core02.cycles;
      core02.executeInstruction();
      this.currentCore = 1;
      this.armCore1.executeInstructionsUpTo(core02.cycles);
      return core02.cycles - before;
    }
    const core0 = this.riscvCore0;
    this.currentCore = 0;
    const elapsed = core0.executeInstruction();
    this.currentCore = 1;
    this.riscvCore1.executeInstructionsUpTo(core0.cycles);
    return elapsed;
  }
  updatePioActiveLists() {
    let smCount = 0;
    let pioCount = 0;
    for (const pio of this.pio) {
      if (pio.machinesActive) {
        this.pioActivePios[pioCount] = pio;
        pioCount++;
        for (let i = 0; i < 4; i++) {
          if (pio.machinesActive & 1 << i) {
            this.pioActiveSms[smCount] = pio.machines[i];
            smCount++;
          }
        }
      }
    }
    this.pioActiveSmCount = smCount;
    this.pioActivePioCount = pioCount;
  }
  // Split from stepThings to keep the "no PIO running" path cheap.
  stepPios(cycles) {
    const pio0 = this.pio[0];
    const pio1 = this.pio[1];
    const pio2 = this.pio[2];
    pio0.irqDeferred = true;
    pio1.irqDeferred = true;
    pio2.irqDeferred = true;
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (let i = 0; i < this.pioActiveSmCount; i++) {
        this.pioActiveSms[i].step();
      }
      for (let i = 0; i < this.pioActivePioCount; i++) {
        this.pioActivePios[i].checkChangedPins();
      }
      if (pio0.irqNext | pio1.irqNext | pio2.irqNext) {
        this.applyPioIrqs();
      }
    }
    pio0.irqDeferred = false;
    pio1.irqDeferred = false;
    pio2.irqDeferred = false;
    if (pio0.irqNext | pio1.irqNext | pio2.irqNext) {
      this.applyPioIrqs();
    }
  }
  applyPioIrqs() {
    for (let i = 0; i < 3; i++) {
      if (this.pio[i].irqNext) this.pio[i].applyIrqNext();
    }
  }
  stepThings(cycles) {
    if (this.pioActiveSmCount) {
      this.stepPios(cycles);
    }
    const cycleNanos = 1e9 / this.clkSys;
    this.xipChargeCores = false;
    this.clock.tick(cycles * cycleNanos);
    this.xipChargeCores = this.xipTiming;
    if (this.watchdogResetPending) {
      this.watchdogReset();
    }
  }
  watchdogReset() {
    this.watchdogResetPending = false;
    this.logger.warn("WATCHDOG", "Watchdog fired \u2014 resetting chip");
    this.reset();
    this.watchdog.resetAfterTrigger();
  }
  step() {
    this.stepThings(this.stepCores());
  }
  // A state is only valid for the core architecture it was taken on: the header says
  // which, so a RISC-V state is refused by an ARM chip and the other way round.
  coreArchInState() {
    return this.isArmCore ? SAVE_STATE_ARCH_ARM : SAVE_STATE_ARCH_RISCV;
  }
  // Nothing is left out for either core architecture; savestate-coverage.spec.ts holds
  // the chip to that.
  getSerializationQuirks() {
    return SERIALIZATION_QUIRK_ENDIAN_DEPENDENT | SERIALIZATION_QUIRK_SINGLE_SESSION;
  }
  serializeSize(omit = 0) {
    const s = new SaveStateStream(true, true);
    s.flags = SAVE_STATE_FLAG_FLASH_WRITTEN | SAVE_STATE_FLAG_PSRAM_WRITTEN | (omit & SAVE_STATE_OMIT_FLASH ? 0 : SAVE_STATE_FLAG_FLASH) | (omit & SAVE_STATE_OMIT_PSRAM ? 0 : SAVE_STATE_FLAG_PSRAM);
    this.transferState(s);
    return (SAVE_STATE_HEADER_WORDS + s.pos) * 4;
  }
  // Flash and PSRAM are 24 MiB that firmware rarely writes, so a state carries an
  // image only once something has: until then leaving it out is exact, and makes the
  // state about 0.6 MiB. `omit` (SAVE_STATE_OMIT_*) leaves an image out even after it
  // has been written, on the caller's assurance that nothing will write it again:
  // unserialize() then refuses the state if something did.
  serialize(data, size, omit = 0) {
    const s = new SaveStateStream(true, false).attach(data, size);
    const flash = this.flashWritten ? SAVE_STATE_FLAG_FLASH_WRITTEN | (omit & SAVE_STATE_OMIT_FLASH ? 0 : SAVE_STATE_FLAG_FLASH) : 0;
    const psram = this.psramWritten ? SAVE_STATE_FLAG_PSRAM_WRITTEN | (omit & SAVE_STATE_OMIT_PSRAM ? 0 : SAVE_STATE_FLAG_PSRAM) : 0;
    writeSaveStateHeader(
      s,
      SAVE_STATE_CHIP_RP2350,
      this.coreArchInState(),
      flash | psram,
      this.flashChanges,
      this.psramChanges
    );
    this.transferState(s);
    s.finish();
    return s.ok;
  }
  unserialize(data, size) {
    const s = new SaveStateStream(false, false).attach(data, size);
    const totalWords = readSaveStateHeader(s, SAVE_STATE_CHIP_RP2350, this.coreArchInState());
    if (totalWords < 0 || !this.leftOutImagesStillHold(s)) {
      return false;
    }
    this.transferState(s);
    if (!s.ok || s.pos - SAVE_STATE_HEADER_WORDS !== totalWords) {
      return false;
    }
    this.flashWritten = (s.flags & SAVE_STATE_FLAG_FLASH_WRITTEN) !== 0;
    this.psramWritten = (s.flags & SAVE_STATE_FLAG_PSRAM_WRITTEN) !== 0;
    this.flashChanges = s.flashChanges;
    this.psramChanges = s.psramChanges;
    this.sramDecode.fill(0);
    if (s.flags & SAVE_STATE_FLAG_FLASH) {
      this.flashDecode.fill(0);
    }
    if (s.flags & SAVE_STATE_FLAG_PSRAM) {
      this.psramDecode.fill(0);
    }
    this.updatePioActiveLists();
    this.usbCtrl.hostStateRestored();
    return true;
  }
  // An image the state left out is left alone by unserialize(). That is exact only
  // while nothing has written it since the snapshot: the header carries each image's
  // change count for this check, before anything is restored.
  leftOutImagesStillHold(s) {
    if (!(s.flags & SAVE_STATE_FLAG_FLASH) && s.flashChanges !== this.flashChanges) {
      return false;
    }
    if (!(s.flags & SAVE_STATE_FLAG_PSRAM) && s.psramChanges !== this.psramChanges) {
      return false;
    }
    return true;
  }
  // Order defines the state layout: append new sections at the end, before the
  // memory images. Everything mutable is saved except construction wiring, host
  // hooks and the two derived caches rebuilt above (savestate-coverage.spec.ts checks).
  transferState(s) {
    this.clkSys = s.i32(this.clkSys);
    this.clkPeri = s.i32(this.clkPeri);
    this.currentCore = s.i32(this.currentCore);
    this.clock.transferState(s);
    if (this.isArmCore) {
      this.ppb.transferState(s);
      this.armCore0.transferState(s);
      this.armCore1.transferState(s);
    } else {
      this.riscvCore0.transferState(s);
      this.riscvCore1.transferState(s);
    }
    this.sio.transferState(s);
    this.otp.transferState(s);
    this.watchdog.transferState(s);
    this.uart[0].transferState(s);
    this.uart[1].transferState(s);
    this.i2c[0].transferState(s);
    this.i2c[1].transferState(s);
    this.pwm.transferState(s);
    this.adc.transferState(s);
    for (let i = 0; i < 48; i++) {
      this.gpio[i].transferState(s);
    }
    for (let i = 0; i < 6; i++) {
      this.qspi[i].transferState(s);
    }
    this.dma.transferState(s);
    for (const pio of this.pio) {
      pio.transferState(s);
    }
    this.usbCtrl.transferState(s);
    this.spi[0].transferState(s);
    this.spi[1].transferState(s);
    this.ioQspi.transferState(s);
    this.xipQmi.transferState(s);
    this.timer0.transferState(s);
    this.timer1.transferState(s);
    this.clocks.transferState(s);
    this.psm.transferState(s);
    this.resets.transferState(s);
    this.padsBank0.transferState(s);
    this.padsQspi.transferState(s);
    this.pllSys.transferState(s);
    this.bootRam.transferState(s);
    this.trng.transferState(s);
    this.sha256.transferState(s);
    this.powman.transferState(s);
    this.pllUsb.transferState(s);
    this.xipCtrl.transferState(s);
    s.u32array(this.sram32, SRAM_SIZE / 4);
    s.u8array(this.usbDPRAM, 4 * KB);
    if (s.flags & SAVE_STATE_FLAG_FLASH) {
      s.u32array(this.flash32, FLASH_SIZE2 / 4);
    }
    if (s.flags & SAVE_STATE_FLAG_PSRAM) {
      s.u32array(this.psram32, PSRAM_SIZE2 / 4);
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  stop() {
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  execute() {
  }
};

// src/peripherals/reset.ts
var RESET = 0;
var WDSEL2 = 4;
var RESET_DONE = 8;
var RPReset = class extends BasePeripheral {
  constructor(rpchip, name) {
    super(rpchip, name);
    this.rpchip = rpchip;
    this.name = name;
    this.reset = 0;
    this.wdsel = 0;
    this.reset_done = 33554431;
    this.reset_mask = 33554431;
    if (rpchip instanceof RP2350) {
      this.reset_done = this.reset_mask = 536870911;
    }
  }
  readUint32(offset) {
    switch (offset) {
      case RESET:
        return this.reset;
      case WDSEL2:
        return this.wdsel;
      case RESET_DONE:
        return this.reset_done;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case RESET: {
        const asserted = value & this.reset_mask & ~this.reset;
        this.reset = value & this.reset_mask;
        if (asserted) {
          this.rpchip.resetBlocks(asserted);
        }
        break;
      }
      case WDSEL2:
        this.wdsel = value & this.reset_mask;
        break;
      default:
        super.writeUint32(offset, value);
        break;
    }
  }
  transferState(s) {
    this.reset = s.i32(this.reset);
    this.wdsel = s.i32(this.wdsel);
  }
};

// src/peripherals/rtc.ts
var RTC_SETUP0 = 4;
var RTC_SETUP1 = 8;
var RTC_CTRL = 12;
var IRQ_SETUP_0 = 16;
var RTC_RTC1 = 24;
var RTC_RTC0 = 28;
var RTC_ENABLE_BITS = 1;
var RTC_ACTIVE_BITS = 2;
var RTC_LOAD_BITS = 16;
var SETUP_0_YEAR_SHIFT = 12;
var SETUP_0_YEAR_MASK = 4095;
var SETUP_0_MONTH_SHIFT = 8;
var SETUP_0_MONTH_MASK = 15;
var SETUP_0_DAY_SHIFT = 0;
var SETUP_0_DAY_MASK = 31;
var SETUP_1_HOUR_SHIFT = 16;
var SETUP_1_HOUR_MASK = 31;
var SETUP_1_MIN_SHIFT = 8;
var SETUP_1_MIN_MASK = 63;
var SETUP_1_SEC_SHIFT = 0;
var SETUP_1_SEC_MASK = 63;
var RTC_0_YEAR_SHIFT = 12;
var RTC_0_YEAR_MASK = 4095;
var RTC_0_MONTH_SHIFT = 8;
var RTC_0_MONTH_MASK = 15;
var RTC_0_DAY_SHIFT = 0;
var RTC_0_DAY_MASK = 31;
var RTC_1_DOTW_SHIFT = 24;
var RTC_1_DOTW_MASK = 7;
var RTC_1_HOUR_SHIFT = 16;
var RTC_1_HOUR_MASK = 31;
var RTC_1_MIN_SHIFT = 8;
var RTC_1_MIN_MASK = 63;
var RTC_1_SEC_SHIFT = 0;
var RTC_1_SEC_MASK = 63;
var MS_PER_DAY = 864e5;
var DEFAULT_BASELINE_MS = 16094592e5;
function civilDateToMillis(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  return days * MS_PER_DAY;
}
var RP2040RTC = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.setup0 = 0;
    this.setup1 = 0;
    this.rtc1 = 0;
    this.rtc0 = 0;
    this.ctrl = 0;
    // The wall clock the RTC was last set to, as milliseconds since the epoch, and the
    // emulated time (nanoseconds) that corresponded to it. Numbers rather than a Date:
    // the model is then the same in every timezone, and the C build can have one too.
    this.baselineMs = DEFAULT_BASELINE_MS;
    this.baselineNanos = 0;
  }
  readUint32(offset) {
    switch (offset) {
      case RTC_SETUP0:
        return this.setup0;
      case RTC_SETUP1:
        return this.setup1;
      case RTC_CTRL:
        return this.ctrl;
      case IRQ_SETUP_0:
        return 0;
      case RTC_RTC1:
      case RTC_RTC0: {
        const ms = this.baselineMs + (this.rpchip.clock.getNanos() - this.baselineNanos) / 1e6;
        const days = Math.floor(ms / MS_PER_DAY);
        const dayStart = Math.floor(ms / MS_PER_DAY) * MS_PER_DAY;
        const timeOfDay = ms - dayStart;
        const z = days + 719468;
        const era = Math.floor(z / 146097);
        const doe = z - era * 146097;
        const yoe = Math.floor(
          (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365
        );
        const y = yoe + era * 400;
        const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
        const mp = Math.floor((5 * doy + 2) / 153);
        const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
        const month = mp + (mp < 10 ? 3 : -9);
        const year = y + (month <= 2 ? 1 : 0);
        const hour = Math.floor(timeOfDay / 36e5);
        const minute = Math.floor(timeOfDay / 6e4) % 60;
        const second = Math.floor(timeOfDay / 1e3) % 60;
        const dotw = ((days + 4) % 7 + 7) % 7;
        if (offset === RTC_RTC1) {
          return (year & RTC_0_YEAR_MASK) << RTC_0_YEAR_SHIFT | (month & RTC_0_MONTH_MASK) << RTC_0_MONTH_SHIFT | (day & RTC_0_DAY_MASK) << RTC_0_DAY_SHIFT;
        }
        return (dotw & RTC_1_DOTW_MASK) << RTC_1_DOTW_SHIFT | (hour & RTC_1_HOUR_MASK) << RTC_1_HOUR_SHIFT | (minute & RTC_1_MIN_MASK) << RTC_1_MIN_SHIFT | (second & RTC_1_SEC_MASK) << RTC_1_SEC_SHIFT;
      }
      default:
        break;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case RTC_SETUP0:
        this.setup0 = value;
        break;
      case RTC_SETUP1:
        this.setup1 = value;
        break;
      case RTC_CTRL:
        if (value & RTC_LOAD_BITS) {
          this.ctrl |= RTC_LOAD_BITS;
        }
        if (value & RTC_ENABLE_BITS) {
          this.ctrl |= RTC_ENABLE_BITS;
          this.ctrl |= RTC_ACTIVE_BITS;
          if (this.ctrl & RTC_LOAD_BITS) {
            const year = this.setup0 >> SETUP_0_YEAR_SHIFT & SETUP_0_YEAR_MASK;
            const month = this.setup0 >> SETUP_0_MONTH_SHIFT & SETUP_0_MONTH_MASK;
            const day = this.setup0 >> SETUP_0_DAY_SHIFT & SETUP_0_DAY_MASK;
            const hour = this.setup1 >> SETUP_1_HOUR_SHIFT & SETUP_1_HOUR_MASK;
            const min = this.setup1 >> SETUP_1_MIN_SHIFT & SETUP_1_MIN_MASK;
            const sec = this.setup1 >> SETUP_1_SEC_SHIFT & SETUP_1_SEC_MASK;
            this.baselineMs = civilDateToMillis(year, month, day) + ((hour * 60 + min) * 60 + sec) * 1e3;
            this.baselineNanos = this.rpchip.clock.getNanos();
            this.ctrl &= ~RTC_LOAD_BITS;
          }
        } else {
          this.ctrl &= ~RTC_ENABLE_BITS;
          this.ctrl &= ~RTC_ACTIVE_BITS;
        }
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.setup0 = s.i32(this.setup0);
    this.setup1 = s.i32(this.setup1);
    this.rtc1 = s.i32(this.rtc1);
    this.rtc0 = s.i32(this.rtc0);
    this.ctrl = s.i32(this.ctrl);
    this.baselineMs = s.f64(this.baselineMs);
    this.baselineNanos = s.f64(this.baselineNanos);
  }
};

// src/peripherals/ssi.ts
var SSI_SSIENR = 8;
var SSI_TXFLR = 32;
var SSI_RXFLR = 36;
var SSI_SR = 40;
var SSI_DR0 = 96;
var SSI_IDR = 88;
var SSI_VERSION_ID = 92;
var SSI_SR_TFNF_BITS = 2;
var SSI_SR_TFE_BITS = 4;
var SSI_SR_RFNE_BITS = 8;
var CMD_READ_DATA = 3;
var CMD_READ_SFDP = 90;
var CMD_READ_STATUS = 5;
var CMD_JEDEC_ID = 159;
var RPSSI = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    // Simple register file for ctrlr0/ssienr/ser/baudr etc.
    this.regs = new Uint32Array(256);
    // SPI flash protocol state
    this.phase = 0 /* Idle */;
    this.flashCmd = 0;
    this.flashAddr = 0;
    this.addrBytesRemaining = 0;
    // RX FIFO: response bytes awaiting read by firmware.
    // Hardware FIFO depth is 16; modeled as a circular buffer.
    this.rxFifo = new Uint8Array(16);
    this.rxFifoHead = 0;
    this.rxFifoTail = 0;
    this.rxFifoCount = 0;
  }
  resetSpiState() {
    this.phase = 0 /* Idle */;
    this.flashCmd = 0;
    this.flashAddr = 0;
    this.addrBytesRemaining = 0;
    this.rxFifoHead = 0;
    this.rxFifoTail = 0;
    this.rxFifoCount = 0;
  }
  rxFifoPush(value) {
    if (this.rxFifoCount < 16) {
      this.rxFifo[this.rxFifoTail] = value & 255;
      this.rxFifoTail = this.rxFifoTail + 1 & 15;
      this.rxFifoCount++;
    }
  }
  rxFifoShift() {
    if (this.rxFifoCount === 0) return 0;
    const value = this.rxFifo[this.rxFifoHead];
    this.rxFifoHead = this.rxFifoHead + 1 & 15;
    this.rxFifoCount--;
    return value;
  }
  processSpiByte(txByte) {
    switch (this.phase) {
      case 0 /* Idle */: {
        this.flashCmd = txByte;
        switch (txByte) {
          case CMD_READ_DATA:
          case CMD_READ_SFDP:
            this.phase = 1 /* Addr */;
            this.flashAddr = 0;
            this.addrBytesRemaining = 3;
            break;
          case CMD_READ_STATUS:
            this.phase = 4 /* Status */;
            break;
          case CMD_JEDEC_ID:
            this.phase = 5 /* Jedec */;
            this.addrBytesRemaining = 0;
            break;
          default:
            break;
        }
        return 255;
      }
      case 1 /* Addr */: {
        this.flashAddr = (this.flashAddr << 8 | txByte & 255) >>> 0;
        if (--this.addrBytesRemaining === 0) {
          this.phase = this.flashCmd === CMD_READ_SFDP ? 2 /* Dummy */ : 3 /* Data */;
        }
        return 255;
      }
      case 2 /* Dummy */:
        this.phase = 3 /* Data */;
        return 255;
      case 3 /* Data */: {
        const flash = this.rpchip.flash;
        const byte = this.flashAddr < 16777216 ? flash[this.flashAddr] : 255;
        this.flashAddr = this.flashAddr + 1 >>> 0;
        return byte;
      }
      case 4 /* Status */:
        return 0;
      // Not busy, no write pending.
      case 5 /* Jedec */: {
        const idx = this.addrBytesRemaining++;
        if (idx === 0) return 239;
        if (idx === 1) return 18;
        if (idx === 2) return 17;
        return 255;
      }
      default:
        return 255;
    }
  }
  readUint32(offset) {
    switch (offset) {
      case SSI_TXFLR:
        return 0;
      // Transfers complete synchronously — TX FIFO always empty.
      case SSI_RXFLR:
        return this.rxFifoCount;
      case SSI_SR:
        return (SSI_SR_TFE_BITS | SSI_SR_TFNF_BITS | (this.rxFifoCount > 0 ? SSI_SR_RFNE_BITS : 0)) >>> 0;
      case SSI_DR0:
        return this.rxFifoShift();
      case SSI_IDR:
        return 1364414537;
      case SSI_VERSION_ID:
        return 875573546;
      default:
        if (offset < this.regs.length * 4) {
          return this.regs[offset / 4];
        }
        return super.readUint32(offset);
    }
  }
  writeUint32(offset, value) {
    switch (offset) {
      case SSI_SSIENR:
        if ((value & 1) === 0) {
          this.resetSpiState();
        }
        if (offset / 4 < this.regs.length) {
          this.regs[offset / 4] = value & 1;
        }
        break;
      case SSI_DR0: {
        const txByte = value & 255;
        const rxByte = this.processSpiByte(txByte);
        this.rxFifoPush(rxByte);
        break;
      }
      default:
        if (offset / 4 < this.regs.length) {
          this.regs[offset / 4] = value >>> 0;
        } else {
          super.writeUint32(offset, value);
        }
        break;
    }
  }
  transferState(s) {
    s.u32array(this.regs, 256);
    this.phase = s.i32(this.phase);
    this.flashCmd = s.i32(this.flashCmd);
    this.flashAddr = s.i32(this.flashAddr);
    this.addrBytesRemaining = s.i32(this.addrBytesRemaining);
    s.u8array(this.rxFifo, 16);
    this.rxFifoHead = s.i32(this.rxFifoHead);
    this.rxFifoTail = s.i32(this.rxFifoTail);
    this.rxFifoCount = s.i32(this.rxFifoCount);
  }
};

// src/peripherals/syscfg.ts
var PROC0_NMI_MASK = 0;
var PROC1_NMI_MASK = 4;
var RP2040SysCfg = class extends BasePeripheral {
  readUint32(offset) {
    switch (offset) {
      case PROC0_NMI_MASK:
        return this.rpchip.core0.interruptNMIMask;
      case PROC1_NMI_MASK:
        return this.rpchip.core1.interruptNMIMask;
    }
    return super.readUint32(offset);
  }
  writeUint32(offset, value) {
    switch (offset) {
      case PROC0_NMI_MASK:
        this.rpchip.core0.interruptNMIMask = value;
        break;
      case PROC1_NMI_MASK:
        this.rpchip.core1.interruptNMIMask = value;
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
};

// src/peripherals/sysinfo.ts
var CHIP_ID2 = 0;
var PLATFORM3 = 4;
var GITREF_RP2040 = 64;
var RP2040SysInfo = class extends BasePeripheral {
  readUint32(offset) {
    switch (offset) {
      case CHIP_ID2:
        return 268445991;
      case PLATFORM3:
        return 2;
      case GITREF_RP2040:
        return 3771273960;
    }
    return super.readUint32(offset);
  }
};

// src/peripherals/vreg_rp2040.ts
var CHIP_RESET = 8;
var RP2040VregAndChipReset = class extends BasePeripheral {
  constructor() {
    super(...arguments);
    this.chipReset = 0;
  }
  readUint32(offset) {
    switch (offset) {
      case CHIP_RESET:
        return this.chipReset;
      default:
        return super.readUint32(offset);
    }
  }
  writeUint32(offset, value) {
    switch (offset) {
      case CHIP_RESET:
        this.chipReset &= ~(value & 1 << 24);
        break;
      default:
        super.writeUint32(offset, value);
    }
  }
  transferState(s) {
    this.chipReset = s.i32(this.chipReset);
  }
};

// src/sio.ts
var CPUID3 = 0;
var GPIO_IN2 = 4;
var GPIO_HI_IN2 = 8;
var GPIO_OUT2 = 16;
var GPIO_OUT_SET2 = 20;
var GPIO_OUT_CLR2 = 24;
var GPIO_OUT_XOR2 = 28;
var GPIO_OE2 = 32;
var GPIO_OE_SET2 = 36;
var GPIO_OE_CLR2 = 40;
var GPIO_OE_XOR2 = 44;
var GPIO_HI_OUT2 = 48;
var GPIO_HI_OUT_SET2 = 52;
var GPIO_HI_OUT_CLR2 = 56;
var GPIO_HI_OUT_XOR2 = 60;
var GPIO_HI_OE2 = 64;
var GPIO_HI_OE_SET2 = 68;
var GPIO_HI_OE_CLR2 = 72;
var GPIO_HI_OE_XOR2 = 76;
var GPIO_MASK2 = 1073741823;
var SPINLOCK_ST2 = 92;
var SPINLOCK02 = 256;
var SPINLOCK312 = 380;
var RPSIO = class {
  constructor(rpchip, sio_proc0_irq, sio_proc1_irq) {
    this.rpchip = rpchip;
    this.sio_proc0_irq = sio_proc0_irq;
    this.sio_proc1_irq = sio_proc1_irq;
    this.gpioValue = 0;
    this.gpioOutputEnable = 0;
    this.qspiGpioValue = 0;
    this.qspiGpioOutputEnable = 0;
    this.spinLock = 0;
    // Fields rather than constructor locals so transferState() can save each FIFO
    // exactly once: both cores share them (one core's rx is the other's tx).
    this.rxFIFO = new FIFO(8);
    this.txFIFO = new FIFO(8);
    this.sioCore = [
      new RPSIOCore(rpchip, this.rxFIFO, this.txFIFO, sio_proc0_irq, sio_proc1_irq, 0, 1),
      new RPSIOCore(rpchip, this.txFIFO, this.rxFIFO, sio_proc1_irq, sio_proc0_irq, 1, 0)
    ];
  }
  transferState(s) {
    this.gpioValue = s.i32(this.gpioValue);
    this.gpioOutputEnable = s.i32(this.gpioOutputEnable);
    this.qspiGpioValue = s.i32(this.qspiGpioValue);
    this.qspiGpioOutputEnable = s.i32(this.qspiGpioOutputEnable);
    this.spinLock = s.i32(this.spinLock);
    this.sioCore[0].transferState(s);
    this.sioCore[1].transferState(s);
    this.rxFIFO.transferState(s);
    this.txFIFO.transferState(s);
  }
  readUint32(offset, cpuCore) {
    if (offset >= SPINLOCK02 && offset <= SPINLOCK312) {
      const bitIndexMask = 1 << (offset - SPINLOCK02) / 4;
      if (this.spinLock & bitIndexMask) {
        return 0;
      } else {
        this.spinLock |= bitIndexMask;
        return bitIndexMask;
      }
    }
    switch (offset) {
      case GPIO_IN2:
        return this.rpchip.gpioValues(0);
      case GPIO_HI_IN2: {
        const { qspi } = this.rpchip;
        let result = 0;
        for (let qspiIndex = 0; qspiIndex < qspi.length; qspiIndex++) {
          if (qspi[qspiIndex].inputValue) {
            result |= 1 << qspiIndex;
          }
        }
        return result;
      }
      case GPIO_OUT2:
        return this.gpioValue;
      case GPIO_OE2:
        return this.gpioOutputEnable;
      case GPIO_HI_OUT2:
        return this.qspiGpioValue;
      case GPIO_HI_OE2:
        return this.qspiGpioOutputEnable;
      case GPIO_OUT_SET2:
      case GPIO_OUT_CLR2:
      case GPIO_OUT_XOR2:
      case GPIO_OE_SET2:
      case GPIO_OE_CLR2:
      case GPIO_OE_XOR2:
      case GPIO_HI_OUT_SET2:
      case GPIO_HI_OUT_CLR2:
      case GPIO_HI_OUT_XOR2:
      case GPIO_HI_OE_SET2:
      case GPIO_HI_OE_CLR2:
      case GPIO_HI_OE_XOR2:
        return 0;
      // TODO verify with silicone
      case CPUID3:
        return cpuCore;
      case SPINLOCK_ST2:
        return this.spinLock;
    }
    return this.sioCore[cpuCore].readUint32(offset);
  }
  writeUint32(offset, value, cpuCore) {
    if (offset >= SPINLOCK02 && offset <= SPINLOCK312) {
      const bitIndexMask = ~(1 << (offset - SPINLOCK02) / 4);
      this.spinLock &= bitIndexMask;
      return;
    }
    const prevGpioValue = this.gpioValue;
    const prevGpioOutputEnable = this.gpioOutputEnable;
    switch (offset) {
      case GPIO_OUT2:
        this.gpioValue = value & GPIO_MASK2;
        break;
      case GPIO_OUT_SET2:
        this.gpioValue |= value & GPIO_MASK2;
        break;
      case GPIO_OUT_CLR2:
        this.gpioValue &= ~value;
        break;
      case GPIO_OUT_XOR2:
        this.gpioValue ^= value & GPIO_MASK2;
        break;
      case GPIO_OE2:
        this.gpioOutputEnable = value & GPIO_MASK2;
        break;
      case GPIO_OE_SET2:
        this.gpioOutputEnable |= value & GPIO_MASK2;
        break;
      case GPIO_OE_CLR2:
        this.gpioOutputEnable &= ~value;
        break;
      case GPIO_OE_XOR2:
        this.gpioOutputEnable ^= value & GPIO_MASK2;
        break;
      case GPIO_HI_OUT2:
        this.qspiGpioValue = value & GPIO_MASK2;
        break;
      case GPIO_HI_OUT_SET2:
        this.qspiGpioValue |= value & GPIO_MASK2;
        break;
      case GPIO_HI_OUT_CLR2:
        this.qspiGpioValue &= ~value;
        break;
      case GPIO_HI_OUT_XOR2:
        this.qspiGpioValue ^= value & GPIO_MASK2;
        break;
      case GPIO_HI_OE2:
        this.qspiGpioOutputEnable = value & GPIO_MASK2;
        break;
      case GPIO_HI_OE_SET2:
        this.qspiGpioOutputEnable |= value & GPIO_MASK2;
        break;
      case GPIO_HI_OE_CLR2:
        this.qspiGpioOutputEnable &= ~value;
        break;
      case GPIO_HI_OE_XOR2:
        this.qspiGpioOutputEnable ^= value & GPIO_MASK2;
        break;
      default:
        this.sioCore[cpuCore].writeUint32(offset, value);
    }
    const pinsToUpdate = this.gpioValue ^ prevGpioValue | this.gpioOutputEnable ^ prevGpioOutputEnable;
    if (pinsToUpdate) {
      const { gpio } = this.rpchip;
      for (let gpioIndex = 0; gpioIndex < gpio.length; gpioIndex++) {
        if (pinsToUpdate & 1 << gpioIndex) {
          gpio[gpioIndex].checkForUpdates();
        }
      }
    }
  }
};

// src/rp2040.ts
var FLASH_START_ADDRESS3 = 268435456;
var FLASH_END_ADDRESS = 335544320;
var RAM_START_ADDRESS3 = 536870912;
var DPRAM_START_ADDRESS2 = 1343225856;
var SIO_START_ADDRESS2 = 3489660928;
var LOG_NAME2 = "RP2040";
var KB2 = 1024;
var MB2 = 1024 * KB2;
var MHz2 = 1e6;
var SRAM_SIZE2 = 264 * KB2;
var FLASH_SIZE3 = 16 * MB2;
var RESETS_ADC2 = 1 << 0;
var RESETS_DMA2 = 1 << 2;
var RESETS_I2C02 = 1 << 3;
var RESETS_I2C12 = 1 << 4;
var RESETS_PIO02 = 1 << 10;
var RESETS_PIO12 = 1 << 11;
var RESETS_SPI02 = 1 << 16;
var RESETS_SPI12 = 1 << 17;
var RESETS_UART02 = 1 << 22;
var RESETS_UART12 = 1 << 23;
var RESETS_USBCTRL2 = 1 << 24;
var RP2040 = class {
  constructor(options = {}) {
    this.bootrom = new Uint32Array(4 * KB2);
    this.sram = new Uint8Array(264 * KB2);
    this.sramView = new DataView(this.sram.buffer);
    this.sram32 = new Uint32Array(this.sram.buffer);
    this.flash = new Uint8Array(16 * MB2);
    this.flash16 = new Uint16Array(this.flash.buffer);
    this.flash32 = new Uint32Array(this.flash.buffer);
    this.flashView = new DataView(this.flash.buffer);
    // Whether anything has written flash through the emulator, and how often (wrapping,
    // like the int32 the C build holds). A save state carries the flash image only once
    // it has been written; see serialize().
    this.flashWritten = false;
    this.flashChanges = 0;
    this.usbDPRAM = new Uint8Array(4 * KB2);
    this.usbDPRAMView = new DataView(this.usbDPRAM.buffer);
    this.identifier = "rp2040";
    this.core = [
      new CortexM0Core(this, "CortexM0Core0", 0),
      new CortexM0Core(this, "CortexM0Core1", 1)
    ];
    /* Clocks */
    this.clock = new SimulationClock();
    this.clkSys = 125 * MHz2;
    this.clkPeri = 125 * MHz2;
    /** Crystal oscillator frequency. 12 MHz on the Raspberry Pi Pico and most other boards. */
    this.xoscFreq = 12 * MHz2;
    /** Ring oscillator frequency. Varies with voltage/temperature on real silicon. */
    this.roscFreq = 6.5 * MHz2;
    this.ppb = new RPPPB(this, "PPB");
    this.sio = new RPSIO(this, 15 /* SIO_PROC0 */, 16 /* SIO_PROC1 */);
    this.uart = [
      new RPUART(this, "UART0", 20 /* UART0 */, {
        rx: 21 /* DREQ_UART0_RX */,
        tx: 20 /* DREQ_UART0_TX */
      }),
      new RPUART(this, "UART1", 21 /* UART1 */, {
        rx: 23 /* DREQ_UART1_RX */,
        tx: 22 /* DREQ_UART1_TX */
      })
    ];
    this.i2c = [
      new RPI2C(this, "I2C0", 23 /* I2C0 */, {
        rx: 33 /* DREQ_I2C0_RX */,
        tx: 32 /* DREQ_I2C0_TX */
      }),
      new RPI2C(this, "I2C1", 24 /* I2C1 */, {
        rx: 35 /* DREQ_I2C1_RX */,
        tx: 34 /* DREQ_I2C1_TX */
      })
    ];
    this.pwm = new RPPWM(this, "PWM_BASE", 4 /* PWM_WRAP */, 24 /* DREQ_PWM_WRAP0 */, 8, -1);
    this.adc = new RPADC(this, "ADC", 22 /* ADC_FIFO */, 36 /* DREQ_ADC */, 4);
    this.gpio = Array(30).fill(0).map((v, i) => new GPIOPin(this, i));
    this.qspi = [
      new GPIOPin(this, 0, "SCLK"),
      new GPIOPin(this, 1, "SS"),
      new GPIOPin(this, 2, "SD0"),
      new GPIOPin(this, 3, "SD1"),
      new GPIOPin(this, 4, "SD2"),
      new GPIOPin(this, 5, "SD3")
    ];
    this.dma = new RPDMA(this, "DMA", 11 /* DMA_IRQ0 */);
    this.pio = [
      new RPPIO(
        this,
        "PIO0",
        7 /* PIO0_IRQ0 */,
        0,
        4 /* DREQ_PIO0_RX0 */,
        0 /* DREQ_PIO0_TX0 */,
        4
      ),
      new RPPIO(
        this,
        "PIO1",
        9 /* PIO1_IRQ0 */,
        1,
        12 /* DREQ_PIO1_RX0 */,
        8 /* DREQ_PIO1_TX0 */,
        4
      )
    ];
    this.usbCtrl = new RPUSBController(this, "USB", 5 /* USBCTRL */);
    this.spi = [
      new RPSPI(this, "SPI0", 18 /* SPI0 */, {
        rx: 17 /* DREQ_SPI0_RX */,
        tx: 16 /* DREQ_SPI0_TX */
      }),
      new RPSPI(this, "SPI1", 19 /* SPI1 */, {
        rx: 19 /* DREQ_SPI1_RX */,
        tx: 18 /* DREQ_SPI1_TX */
      })
    ];
    // Built as fields rather than inside the address map, so transferState() can name them.
    this.ssi = new RPSSI(this, "SSI");
    this.clocks = new RPClocks(this, "CLOCKS_BASE");
    this.pllSys = new RPPLL(this, "PLL_SYS_BASE");
    this.pllUsb = new RPPLL(this, "PLL_USB_BASE");
    this.resets = new RPReset(this, "RESETS_BASE");
    this.padsBank0 = new RPPADS(this, "PADS_BANK0_BASE", "bank0");
    this.padsQspi = new RPPADS(this, "PADS_QSPI_BASE", "qspi");
    this.busctrl = new RPBUSCTRL(this, "BUSCTRL_BASE");
    this.timer0 = new RPTimer(this, "TIMER_BASE", 0 /* TIMER_0 */);
    this.watchdog = new RPWatchdog(this, "WATCHDOG_BASE");
    this.rtc = new RP2040RTC(this, "RTC_BASE");
    this.vreg = new RP2040VregAndChipReset(this, "VREG_AND_CHIP_RESET_BASE");
    this.logger = new ConsoleLogger(0 /* Debug */, true);
    // Host listeners notified when clk_sys changes. Push-only: like GPIOPin's listeners,
    // there is no unsubscribe (the closure was untranslatable to C).
    this.clockListeners = [];
    this.peripherals = {
      98304: this.ssi,
      262144: new RP2040SysInfo(this, "SYSINFO_BASE"),
      262148: new RP2040SysCfg(this, "SYSCFG"),
      262152: this.clocks,
      262156: this.resets,
      262160: new UnimplementedPeripheral(this, "PSM_BASE"),
      262164: new RPIO(this, "IO_BANK0_BASE"),
      262168: new UnimplementedPeripheral(this, "IO_QSPI_BASE"),
      262172: this.padsBank0,
      262176: this.padsQspi,
      262180: new UnimplementedPeripheral(this, "XOSC_BASE"),
      262184: this.pllSys,
      262188: this.pllUsb,
      262192: this.busctrl,
      262196: this.uart[0],
      262200: this.uart[1],
      262204: this.spi[0],
      262208: this.spi[1],
      262212: this.i2c[0],
      262216: this.i2c[1],
      262220: this.adc,
      262224: this.pwm,
      262228: this.timer0,
      262232: this.watchdog,
      262236: this.rtc,
      262240: new UnimplementedPeripheral(this, "ROSC_BASE"),
      262244: this.vreg,
      262252: new RPTBMAN(this, "TBMAN_BASE"),
      327680: this.dma,
      327952: this.usbCtrl,
      328192: this.pio[0],
      328448: this.pio[1]
    };
    // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-empty-function
    this.onTrace = (coreNumber, pc, tag) => {
    };
    this.currentCore = 0;
    this.disassembly = "";
    // Same active-machine lists as RP2350; see its updatePioActiveLists().
    this.pioActiveSms = new Array(8);
    this.pioActiveSmCount = 0;
    this.pioActivePios = new Array(2);
    this.pioActivePioCount = 0;
    this.bootrom.set(bootromB1);
    this.flash.fill(255);
    this.reset();
    this.core[0].setOtherCore(this.core[1]);
    this.core[1].setOtherCore(this.core[0]);
    if (options.loadFirmware) {
      this.loadFirmware(options.loadFirmware);
    }
    this.clock.seal();
  }
  /** RP2040 has no fetch-decode cache, so flash invalidation is a no-op. */
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  invalidateFlashDecode(address, len) {
  }
  readXipWord(offset) {
    return this.flash32[(offset & this.flash.length - 1) >>> 2];
  }
  /** RP2040 does not model QMI timing. */
  takeXipStall() {
    return 0;
  }
  // Explicit return types: without one, cts2c's inference doesn't see through the
  // `[CortexM0Core, CortexM0Core]` tuple-typed `core` field's indexing and falls back
  // to int32_t (matches the pattern rp2350.ts's riscvCore0/armCore0 already use).
  get core0() {
    return this.core[0];
  }
  get core1() {
    return this.core[1];
  }
  /** Registers a listener to be notified whenever clk_sys changes. */
  addClockListener(listener) {
    this.clockListeners.push(listener);
  }
  loadBootrom(bootromData) {
    this.bootrom.set(bootromData);
    this.reset();
  }
  loadDisassembly(dis) {
    this.disassembly = dis;
  }
  /**
   * Load firmware from a HEX or UF2 file, then (by default) re-initialise
   * the chip so the cores start ready to boot the loaded image. See
   * `src/utils/load-firmware.ts` for option details.
   */
  loadFirmware(path, options) {
    const result = loadFirmware(this, path, options);
    this.flashWritten = false;
    this.flashChanges = this.flashChanges + 1 | 0;
    return result;
  }
  reset() {
    for (const c of this.core) c.reset();
    this.resetBlocks(~0);
    this.pwm.reset();
    this.qspi[1].padValue = 86;
    this.qspi[1].setInputValue(true);
  }
  /** ADC, DMA, I2C, PIO, SPI, UART and USB controller are the blocks whose reset is modelled. */
  resetBlocks(blocks) {
    if (blocks & RESETS_ADC2) this.adc.reset();
    if (blocks & RESETS_DMA2) this.dma.reset();
    if (blocks & RESETS_I2C02) this.i2c[0].reset();
    if (blocks & RESETS_I2C12) this.i2c[1].reset();
    if (blocks & RESETS_PIO02) this.pio[0].reset();
    if (blocks & RESETS_PIO12) this.pio[1].reset();
    if (blocks & RESETS_SPI02) this.spi[0].reset();
    if (blocks & RESETS_SPI12) this.spi[1].reset();
    if (blocks & RESETS_UART02) this.uart[0].reset();
    if (blocks & RESETS_UART12) this.uart[1].reset();
    if (blocks & RESETS_USBCTRL2) this.usbCtrl.reset();
  }
  readUint32(address) {
    address = address >>> 0;
    if (address & 3) {
      this.logger.error(
        LOG_NAME2,
        `read from address ${address.toString(16)}, which is not 32 bit aligned`
      );
    }
    const { bootrom } = this;
    if (address < bootrom.length * 4) {
      return bootrom[address / 4];
    } else if (address >= FLASH_START_ADDRESS3 && address < FLASH_END_ADDRESS) {
      const offset = address & 16777215;
      return this.flashView.getUint32(offset, true);
    } else if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      return this.sramView.getUint32(address - RAM_START_ADDRESS3, true);
    } else if (address >= DPRAM_START_ADDRESS2 && address < DPRAM_START_ADDRESS2 + this.usbDPRAM.length) {
      return this.usbDPRAMView.getUint32(address - DPRAM_START_ADDRESS2, true);
    } else if (address >>> 12 === 917518) {
      return this.ppb.readUint32ViaCore(address & 4095, this.currentCore);
    } else if (address >= SIO_START_ADDRESS2 && address < SIO_START_ADDRESS2 + 268435456) {
      return this.sio.readUint32(address - SIO_START_ADDRESS2, this.currentCore);
    }
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      return peripheral.readUint32(address & 16383);
    }
    this.logger.warn(LOG_NAME2, `Read from invalid memory address: ${address.toString(16)}`);
    return 4294967295;
  }
  /** PLL_SYS output frequency, in Hz, derived from its divider registers. */
  getPllSysFrequency() {
    return this.pllSys.frequency;
  }
  /** PLL_USB output frequency, in Hz, derived from its divider registers. */
  getPllUsbFrequency() {
    return this.pllUsb.frequency;
  }
  /**
   * Recomputes `clkSys` and `clkPeri` from the PLL and CLOCKS registers and updates the
   * peripherals derived from them. Until firmware configures the clock tree, each keeps
   * its default. Called by the PLL and CLOCKS peripherals when their registers change.
   */
  updateClocks() {
    this.updateClkSys();
    this.updateClkPeri();
  }
  updateClkSys() {
    const clkSys = this.clocks.sysFreq | 0;
    if (!clkSys || clkSys === this.clkSys) {
      return;
    }
    const oldClkSys = this.clkSys;
    this.clkSys = clkSys;
    this.ppb.systickTimer.frequency = clkSys;
    this.pwm.clkSysChanged();
    this.dma.clkSysChanged(oldClkSys);
    for (const listener of this.clockListeners) {
      listener.onClockChange(clkSys, oldClkSys);
    }
  }
  updateClkPeri() {
    const clkPeri = this.clocks.periFreq | 0;
    if (!clkPeri || clkPeri === this.clkPeri) {
      return;
    }
    this.clkPeri = clkPeri;
    for (const uart of this.uart) {
      uart.clkPeriChanged();
    }
  }
  findPeripheral(address) {
    return this.peripherals[address >>> 14 << 2];
  }
  /** We assume the address is 16-bit aligned */
  readUint16(address) {
    if (address >= FLASH_START_ADDRESS3 && address < FLASH_START_ADDRESS3 + this.flash.length) {
      return this.flashView.getUint16(address - FLASH_START_ADDRESS3, true);
    } else if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      return this.sramView.getUint16(address - RAM_START_ADDRESS3, true);
    }
    const value = this.readUint32(address & 4294967292);
    return address & 2 ? (value & 4294901760) >>> 16 : value & 65535;
  }
  readUint8(address) {
    if (address >= FLASH_START_ADDRESS3 && address < FLASH_START_ADDRESS3 + this.flash.length) {
      return this.flash[address - FLASH_START_ADDRESS3];
    } else if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      return this.sram[address - RAM_START_ADDRESS3];
    }
    const value = this.readUint16(address & 4294967294);
    return (address & 1 ? (value & 65280) >>> 8 : value & 255) >>> 0;
  }
  writeUint32(address, value) {
    address = address >>> 0;
    const { bootrom } = this;
    if (address < bootrom.length * 4) {
      bootrom[address / 4] = value;
    } else if (address >= FLASH_START_ADDRESS3 && address < FLASH_START_ADDRESS3 + this.flash.length) {
      this.flashView.setUint32(address - FLASH_START_ADDRESS3, value, true);
      this.flashWritten = true;
      this.flashChanges = this.flashChanges + 1 | 0;
    } else if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      this.sramView.setUint32(address - RAM_START_ADDRESS3, value, true);
    } else if (address >= DPRAM_START_ADDRESS2 && address < DPRAM_START_ADDRESS2 + this.usbDPRAM.length) {
      const offset = address - DPRAM_START_ADDRESS2;
      this.usbDPRAMView.setUint32(offset, value, true);
      this.usbCtrl.DPRAMUpdated(offset, value);
    } else if (address >= SIO_START_ADDRESS2 && address < SIO_START_ADDRESS2 + 268435456) {
      this.sio.writeUint32(address - SIO_START_ADDRESS2, value, this.currentCore);
    } else if (address >>> 12 === 917518) {
      this.ppb.writeUint32ViaCore(address & 4095, value, this.currentCore);
    } else {
      const peripheral = this.findPeripheral(address);
      if (peripheral) {
        const atomicType = (address & 12288) >> 12;
        const offset = address & 4095;
        peripheral.writeUint32Atomic(offset, value, atomicType);
      } else {
        this.logger.warn(LOG_NAME2, `Write to undefined address: ${address.toString(16)}`);
      }
    }
  }
  writeUint8(address, value) {
    if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      this.sram[address - RAM_START_ADDRESS3] = value;
      return;
    }
    const alignedAddress = (address & 4294967292) >>> 0;
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      const atomicType = (alignedAddress & 12288) >> 12;
      const offset = alignedAddress & 4095;
      peripheral.writeUint32Atomic(
        offset,
        value & 255 | (value & 255) << 8 | (value & 255) << 16 | (value & 255) << 24,
        atomicType
      );
      return;
    }
    if (address >= SIO_START_ADDRESS2) {
      this.writeUint32(
        alignedAddress,
        value & 255 | (value & 255) << 8 | (value & 255) << 16 | (value & 255) << 24
      );
      return;
    }
    const shift = (address & 3) << 3;
    const originalValue = this.readUint32(alignedAddress);
    this.writeUint32(
      alignedAddress,
      originalValue & ~(255 << shift) | (value & 255) << shift
    );
  }
  writeUint16(address, value) {
    if (address >= RAM_START_ADDRESS3 && address < RAM_START_ADDRESS3 + this.sram.length) {
      this.sramView.setUint16(address - RAM_START_ADDRESS3, value, true);
      return;
    }
    const alignedAddress = (address & 4294967292) >>> 0;
    const peripheral = this.findPeripheral(address);
    if (peripheral) {
      const atomicType = (alignedAddress & 12288) >> 12;
      const offset = alignedAddress & 4095;
      peripheral.writeUint32Atomic(offset, value & 65535 | (value & 65535) << 16, atomicType);
      return;
    }
    if (address >= SIO_START_ADDRESS2) {
      this.writeUint32(alignedAddress, value & 65535 | (value & 65535) << 16);
      return;
    }
    const shift = (address & 3) << 3;
    const originalValue = this.readUint32(alignedAddress);
    this.writeUint32(
      alignedAddress,
      originalValue & ~(65535 << shift) | (value & 65535) << shift
    );
  }
  dma_clearDREQ(dreq) {
    this.dma.clearDREQ(dreq);
  }
  dma_setDREQ(dreq) {
    this.dma.setDREQ(dreq);
  }
  dma_requestDREQ(dreq, count) {
    this.dma.requestDREQ(dreq, count);
  }
  /** PIOs, SPIs and the ADC ask for what their FIFOs have or need; PWM wraps are over once sent. */
  dma_restartRequests(dreq) {
    if (dreq <= 15 /* DREQ_PIO1_RX3 */) return this.pio[dreq >>> 3].dmaRequests(dreq & 7);
    if (dreq <= 19 /* DREQ_SPI1_RX */) {
      return this.spi[dreq <= 17 /* DREQ_SPI0_RX */ ? 0 : 1].restartRequests(dreq);
    }
    if (dreq === 36 /* DREQ_ADC */) return this.adc.restartRequests();
    return 0;
  }
  get cycles() {
    return this.core[0].getCycles();
  }
  gpioValues(start_index) {
    const { gpio } = this;
    let result = 0;
    for (let gpioIndex = start_index; gpioIndex < gpio.length; gpioIndex++) {
      if (gpio[gpioIndex].inputValue) {
        result |= 1 << gpioIndex;
      }
    }
    return result;
  }
  gpioRawOutputValue(index) {
    const functionSelect = this.gpio[index].functionSelect;
    const mask = 1 << index;
    switch (functionSelect) {
      case FUNCTION_PWM:
        return !!(this.pwm.gpioValue & mask);
      case FUNCTION_SIO:
        return !!(this.sio.gpioValue & mask);
      case FUNCTION_PIO0:
        return this.pio[0].getPinValue(index);
      case FUNCTION_PIO1:
        return this.pio[1].getPinValue(index);
      default:
        return false;
    }
  }
  gpioRawOutputEnable(index) {
    const functionSelect = this.gpio[index].functionSelect;
    const mask = 1 << index;
    switch (functionSelect) {
      case FUNCTION_PWM:
        return !!(this.pwm.gpioDirection & mask);
      case FUNCTION_SIO:
        return !!(this.sio.gpioOutputEnable & mask);
      case FUNCTION_PIO0:
        return this.pio[0].getPinOutputEnabled(index);
      case FUNCTION_PIO1:
        return this.pio[1].getPinOutputEnabled(index);
      default:
        return false;
    }
  }
  gpioInputValueHasBeenSet(index) {
    if (this.gpio[index].functionSelect === FUNCTION_PWM) {
      this.pwm.gpioOnInput(index);
    }
    for (const pio of this.pio) {
      for (const machine of pio.machines) {
        if (machine.enabled && machine.waiting && machine.waitType === 1 /* Pin */ && machine.waitIndex === index) {
          machine.checkWait();
        }
      }
    }
  }
  setInterrupt(irq, value) {
    this.core0.setInterrupt(irq, value);
    this.core1.setInterrupt(irq, value);
  }
  setInterruptCore(irq, value, core) {
    this.core[core].setInterrupt(irq, value);
  }
  updateIOInterrupt() {
    let interruptValue = false;
    for (const pin of this.gpio) {
      if (pin.irqValue) {
        interruptValue = true;
      }
    }
    this.setInterrupt(13 /* IO_BANK0 */, interruptValue);
  }
  stepCores() {
    const core0StartCycles = this.core[0].getCycles();
    this.currentCore = 0;
    this.core[0].executeInstruction();
    this.currentCore = 1;
    const core0Cycles = this.core[0].getCycles();
    this.core[1].executeInstructionsUpTo(core0Cycles);
    return core0Cycles - core0StartCycles;
  }
  updatePioActiveLists() {
    let smCount = 0;
    let pioCount = 0;
    for (const pio of this.pio) {
      if (pio.machinesActive) {
        this.pioActivePios[pioCount] = pio;
        pioCount++;
        for (let i = 0; i < 4; i++) {
          if (pio.machinesActive & 1 << i) {
            this.pioActiveSms[smCount] = pio.machines[i];
            smCount++;
          }
        }
      }
    }
    this.pioActiveSmCount = smCount;
    this.pioActivePioCount = pioCount;
  }
  // Split out for the same reason as RP2350's; see there.
  stepPios(cycles) {
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (let i = 0; i < this.pioActiveSmCount; i++) {
        this.pioActiveSms[i].step();
      }
      for (let i = 0; i < this.pioActivePioCount; i++) {
        this.pioActivePios[i].checkChangedPins();
      }
    }
  }
  stepThings(cycles) {
    if (this.pioActiveSmCount) {
      this.stepPios(cycles);
    }
    const cycleNanos = 1e9 / this.clkSys;
    this.clock.tick(cycles * cycleNanos);
  }
  step() {
    this.stepThings(this.stepCores());
  }
  // Nothing is left out; savestate-coverage.spec.ts holds the chip to that.
  getSerializationQuirks() {
    return SERIALIZATION_QUIRK_ENDIAN_DEPENDENT | SERIALIZATION_QUIRK_SINGLE_SESSION;
  }
  serializeSize(omit = 0) {
    const s = new SaveStateStream(true, true);
    s.flags = SAVE_STATE_FLAG_FLASH_WRITTEN | (omit & SAVE_STATE_OMIT_FLASH ? 0 : SAVE_STATE_FLAG_FLASH);
    this.transferState(s);
    return (SAVE_STATE_HEADER_WORDS + s.pos) * 4;
  }
  // Flash is 16 MiB of firmware that rarely writes itself, so a state carries the image
  // only once something has: until then leaving it out is exact, and makes the state
  // about 0.3 MiB. `omit` (SAVE_STATE_OMIT_FLASH) leaves it out even afterwards, on the
  // caller's assurance that nothing will write it again: unserialize() then refuses the
  // state if something did.
  serialize(data, size, omit = 0) {
    const s = new SaveStateStream(true, false).attach(data, size);
    const flash = this.flashWritten ? SAVE_STATE_FLAG_FLASH_WRITTEN | (omit & SAVE_STATE_OMIT_FLASH ? 0 : SAVE_STATE_FLAG_FLASH) : 0;
    writeSaveStateHeader(
      s,
      SAVE_STATE_CHIP_RP2040,
      SAVE_STATE_ARCH_ARM,
      flash,
      this.flashChanges,
      0
    );
    this.transferState(s);
    s.finish();
    return s.ok;
  }
  unserialize(data, size) {
    const s = new SaveStateStream(false, false).attach(data, size);
    const totalWords = readSaveStateHeader(s, SAVE_STATE_CHIP_RP2040, SAVE_STATE_ARCH_ARM);
    if (totalWords < 0) {
      return false;
    }
    if (!(s.flags & SAVE_STATE_FLAG_FLASH) && s.flashChanges !== this.flashChanges) {
      return false;
    }
    this.transferState(s);
    if (!s.ok || s.pos - SAVE_STATE_HEADER_WORDS !== totalWords) {
      return false;
    }
    this.flashWritten = (s.flags & SAVE_STATE_FLAG_FLASH_WRITTEN) !== 0;
    this.flashChanges = s.flashChanges;
    this.updatePioActiveLists();
    this.usbCtrl.hostStateRestored();
    return true;
  }
  // Order defines the state layout: append new sections at the end, before the memory
  // images. Everything mutable is saved except construction wiring, host hooks and the
  // derived PIO active lists rebuilt above (savestate-coverage.spec.ts checks).
  transferState(s) {
    this.clkSys = s.i32(this.clkSys);
    this.clkPeri = s.i32(this.clkPeri);
    this.currentCore = s.i32(this.currentCore);
    this.clock.transferState(s);
    this.ppb.transferState(s);
    this.core[0].transferState(s);
    this.core[1].transferState(s);
    this.sio.transferState(s);
    this.watchdog.transferState(s);
    this.uart[0].transferState(s);
    this.uart[1].transferState(s);
    this.i2c[0].transferState(s);
    this.i2c[1].transferState(s);
    this.pwm.transferState(s);
    this.adc.transferState(s);
    for (let i = 0; i < 30; i++) {
      this.gpio[i].transferState(s);
    }
    for (let i = 0; i < 6; i++) {
      this.qspi[i].transferState(s);
    }
    this.dma.transferState(s);
    for (const pio of this.pio) {
      pio.transferState(s);
    }
    this.usbCtrl.transferState(s);
    this.spi[0].transferState(s);
    this.spi[1].transferState(s);
    this.ssi.transferState(s);
    this.clocks.transferState(s);
    this.resets.transferState(s);
    this.padsBank0.transferState(s);
    this.padsQspi.transferState(s);
    this.busctrl.transferState(s);
    this.timer0.transferState(s);
    this.rtc.transferState(s);
    this.vreg.transferState(s);
    this.pllSys.transferState(s);
    this.pllUsb.transferState(s);
    s.u32array(this.sram32, SRAM_SIZE2 / 4);
    s.u8array(this.usbDPRAM, 4 * KB2);
    if (s.flags & SAVE_STATE_FLAG_FLASH) {
      s.u32array(this.flash32, FLASH_SIZE3 / 4);
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  stop() {
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  execute() {
  }
};

// src/usb/setup.ts
function createSetupPacket(params) {
  const setupPacket = new Uint8Array(8);
  setupPacket[0] = params.dataDirection << 7 | params.type << 5 | params.recipient;
  setupPacket[1] = params.bRequest;
  setupPacket[2] = params.wValue & 255;
  setupPacket[3] = params.wValue >> 8 & 255;
  setupPacket[4] = params.wIndex & 255;
  setupPacket[5] = params.wIndex >> 8 & 255;
  setupPacket[6] = params.wLength & 255;
  setupPacket[7] = params.wLength >> 8 & 255;
  return setupPacket;
}
function setDeviceAddressPacket(address) {
  return createSetupPacket({
    dataDirection: 0 /* HostToDevice */,
    type: 0 /* Standard */,
    recipient: 0 /* Device */,
    bRequest: 5 /* SetAddress */,
    wValue: address,
    wIndex: 0,
    wLength: 0
  });
}
function getDescriptorPacket(type, length, index = 0) {
  return createSetupPacket({
    dataDirection: 1 /* DeviceToHost */,
    type: 0 /* Standard */,
    recipient: 0 /* Device */,
    bRequest: 6 /* GetDescriptor */,
    wValue: type << 8,
    wIndex: index,
    wLength: length
  });
}
function setDeviceConfigurationPacket(configurationNumber) {
  return createSetupPacket({
    dataDirection: 0 /* HostToDevice */,
    type: 0 /* Standard */,
    recipient: 0 /* Device */,
    bRequest: 9 /* SetDeviceConfiguration */,
    wValue: configurationNumber,
    wIndex: 0,
    wLength: 0
  });
}

// src/usb/cdc.ts
var CDC_REQUEST_SET_CONTROL_LINE_STATE = 34;
var CDC_DTR = 1 << 0;
var CDC_RTS = 1 << 1;
var CDC_DATA_CLASS = 10;
var ENDPOINT_BULK = 2;
var TX_FIFO_SIZE = 512;
var ENDPOINT_ZERO = 0;
var CONFIGURATION_DESCRIPTOR_SIZE = 9;
var MAX_DESCRIPTOR_SIZE = 256;
var MAX_PACKET_SIZE = 1024;
function extractEndpointNumbers(descriptors, count) {
  let index = 0;
  let foundInterface = false;
  let inEndpoint = -1;
  let outEndpoint = -1;
  while (index < count) {
    const len = descriptors[index];
    if (len < 2 || count < index + len) {
      break;
    }
    const type = descriptors[index + 1];
    if (type === 4 /* Interface */ && len === 9) {
      const numEndpoints = descriptors[index + 4];
      const interfaceClass = descriptors[index + 5];
      foundInterface = numEndpoints === 2 && interfaceClass === CDC_DATA_CLASS;
    }
    if (foundInterface && type === 5 /* Endpoint */ && len === 7) {
      const address = descriptors[index + 2];
      const attributes = descriptors[index + 3];
      if ((attributes & 3) === ENDPOINT_BULK) {
        if (address & 128) {
          inEndpoint = address & 15;
        } else {
          outEndpoint = address & 15;
        }
      }
    }
    index += descriptors[index];
  }
  return inEndpoint & 255 | (outEndpoint & 255) << 8;
}
var USBCDC = class {
  constructor(usb) {
    this.usb = usb;
    this.txFIFO = new FIFO(TX_FIFO_SIZE);
    this.initialized = false;
    this.descriptorsSize = 0;
    this.descriptors = new Uint8Array(MAX_DESCRIPTOR_SIZE);
    this.descriptorsCount = 0;
    this.outEndpoint = -1;
    this.inEndpoint = -1;
    /** When non-null, the firmware armed the OUT endpoint but txFIFO was empty.
     * The read is deferred until sendSerialByte pushes data, matching real
     * hardware where AVAILABLE stays set until a host packet arrives. */
    this.pendingOutReadSize = 0;
    this.outScratch = new Uint8Array(MAX_PACKET_SIZE);
    this.usb.onUSBEnabled = () => {
      this.usb.resetDevice();
    };
    this.usb.onResetReceived = () => {
      this.usb.sendSetupPacket(setDeviceAddressPacket(1));
    };
    this.usb.onEndpointWrite = (endpoint, buffer, length) => {
      if (endpoint === ENDPOINT_ZERO && length === 0) {
        if (this.descriptorsSize === 0) {
          this.usb.sendSetupPacket(
            getDescriptorPacket(2 /* Configration */, CONFIGURATION_DESCRIPTOR_SIZE)
          );
        } else if (!this.initialized) {
          this.cdcSetControlLineState();
          this.onDeviceConnected?.();
        }
      }
      if (endpoint === ENDPOINT_ZERO && length > 1) {
        if (length === CONFIGURATION_DESCRIPTOR_SIZE && buffer[1] === 2 /* Configration */ && this.descriptorsSize === 0) {
          this.descriptorsSize = buffer[3] << 8 | buffer[2];
          this.usb.sendSetupPacket(
            getDescriptorPacket(2 /* Configration */, this.descriptorsSize)
          );
        } else if (this.descriptorsSize !== 0 && this.descriptorsCount < this.descriptorsSize) {
          for (let i = 0; i < length && this.descriptorsCount < MAX_DESCRIPTOR_SIZE; i++) {
            this.descriptors[this.descriptorsCount++] = buffer[i];
          }
        }
        if (this.descriptorsSize !== 0 && this.descriptorsCount === this.descriptorsSize) {
          const endpoints = extractEndpointNumbers(this.descriptors, this.descriptorsCount);
          this.inEndpoint = endpoints & 255;
          this.outEndpoint = endpoints >>> 8 & 255;
          this.usb.sendSetupPacket(setDeviceConfigurationPacket(1));
        }
      }
      if (endpoint === this.inEndpoint) {
        this.onSerialData?.(buffer, length);
      }
    };
    this.usb.onEndpointRead = (endpoint, size) => {
      if (endpoint === this.outEndpoint) {
        if (this.txFIFO.itemCount > 0) {
          this.deliverOutData(size);
        } else {
          this.pendingOutReadSize = size;
        }
      }
    };
  }
  cdcSetControlLineState(value = CDC_DTR | CDC_RTS, interfaceNumber = 0) {
    this.usb.sendSetupPacket(
      createSetupPacket({
        dataDirection: 0 /* HostToDevice */,
        type: 1 /* Class */,
        recipient: 0 /* Device */,
        bRequest: CDC_REQUEST_SET_CONTROL_LINE_STATE,
        wValue: value,
        wIndex: interfaceNumber,
        wLength: 0
      })
    );
    this.initialized = true;
  }
  deliverOutData(size) {
    const length = Math.min(size, this.txFIFO.itemCount);
    for (let i = 0; i < length; i++) {
      this.outScratch[i] = this.txFIFO.pull();
    }
    this.usb.endpointReadDone(this.outEndpoint, this.outScratch, length);
  }
  sendSerialByte(data) {
    this.txFIFO.push(data);
    if (this.pendingOutReadSize > 0) {
      const size = this.pendingOutReadSize;
      this.pendingOutReadSize = 0;
      this.deliverOutData(size);
    }
  }
};

// src/cortex-m33/dcp.ts
var XM_LO = 0;
var XM_HI = 1;
var YM_LO = 2;
var YM_HI = 3;
var XE = 4;
var YE = 5;
var FLAGS = 6;
var STATUS = 7;
var F_SIGN = 8;
var F_ZERO = 4;
var F_INF = 2;
var F_NAN = 1;
var F_SPECIAL = F_ZERO | F_INF | F_NAN;
var ST_SHIFT_CMP = 255;
var CMP_LESS = 0;
var CMP_GREATER = 1;
var CMP_EQUAL = 3;
var ST_ENGAGED = 256;
var ST_CONVERT = 512;
var ST_SAVED = 1023;
var EXP_BIAS = 1023;
var SINGLE_TO_DOUBLE_BIAS = 896;
var EXP_ZERO = -1024;
var EXP_INFINITY = 3072;
var EXP_HARDWARE_OFFSET = 15360;
var EXP_INTEGER = EXP_BIAS + 62;
var DCP_VERSION = 4;
function sext14(v) {
  return v << 18 >> 18;
}
function getXe(r, b) {
  return sext14(r[b + XE] - EXP_HARDWARE_OFFSET);
}
function getYe(r, b) {
  return sext14(r[b + YE] - EXP_HARDWARE_OFFSET);
}
function exponentField(e) {
  return e + EXP_HARDWARE_OFFSET & 16383;
}
function clz64(lo, hi) {
  return hi !== 0 ? Math.clz32(hi) : 32 + Math.clz32(lo);
}
function cmp64(aLo, aHi, bLo, bHi) {
  if (aHi >>> 0 !== bHi >>> 0) return aHi >>> 0 > bHi >>> 0 ? 1 : -1;
  if (aLo >>> 0 !== bLo >>> 0) return aLo >>> 0 > bLo >>> 0 ? 1 : -1;
  return 0;
}
function add64(t, aLo, aHi, bLo, bHi) {
  const l0 = (aLo & 65535) + (bLo & 65535);
  const l1 = (aLo >>> 16) + (bLo >>> 16) + (l0 >>> 16);
  const h0 = (aHi & 65535) + (bHi & 65535) + (l1 >>> 16);
  const h1 = (aHi >>> 16) + (bHi >>> 16) + (h0 >>> 16);
  t.lo = (l1 << 16 | l0 & 65535) >>> 0;
  t.hi = (h1 << 16 | h0 & 65535) >>> 0;
  return h1 >>> 16;
}
function sub64(t, aLo, aHi, bLo, bHi) {
  const l0 = (aLo & 65535) - (bLo & 65535);
  const l1 = (aLo >>> 16) - (bLo >>> 16) + (l0 >> 16);
  const h0 = (aHi & 65535) - (bHi & 65535) + (l1 >> 16);
  const h1 = (aHi >>> 16) - (bHi >>> 16) + (h0 >> 16);
  t.lo = (l1 << 16 | l0 & 65535) >>> 0;
  t.hi = (h1 << 16 | h0 & 65535) >>> 0;
  return h1 >> 16 & 1;
}
function shr64(t, lo, hi, s) {
  if (s <= 0) {
    t.lo = lo >>> 0;
    t.hi = hi >>> 0;
    return 0;
  }
  if (s >= 64) {
    t.lo = 0;
    t.hi = 0;
    return lo !== 0 || hi !== 0 ? 1 : 0;
  }
  if (s >= 32) {
    const k = s - 32;
    const lostHi = k === 0 ? 0 : hi << 32 - k;
    t.lo = k === 0 ? hi >>> 0 : hi >>> k;
    t.hi = 0;
    return lo !== 0 || lostHi !== 0 ? 1 : 0;
  }
  const lost = lo << 32 - s;
  t.lo = (lo >>> s | hi << 32 - s) >>> 0;
  t.hi = hi >>> s;
  return lost !== 0 ? 1 : 0;
}
function shl64(t, lo, hi, s) {
  if (s <= 0) {
    t.lo = lo >>> 0;
    t.hi = hi >>> 0;
  } else if (s >= 64) {
    t.lo = 0;
    t.hi = 0;
  } else if (s >= 32) {
    t.hi = lo << s - 32 >>> 0;
    t.lo = 0;
  } else {
    t.hi = (hi << s | lo >>> 32 - s) >>> 0;
    t.lo = lo << s >>> 0;
  }
}
function roundShift(t, lo, hi, g) {
  shr64(t, lo, hi, g);
  const keepLo = t.lo;
  const keepHi = t.hi;
  shl64(t, keepLo, keepHi, g);
  sub64(t, lo, hi, t.lo, t.hi);
  const remLo = t.lo;
  const remHi = t.hi;
  shl64(t, 1, 0, g - 1);
  const c = cmp64(remLo, remHi, t.lo, t.hi);
  if (c > 0 || c === 0 && (keepLo & 1) !== 0) {
    add64(t, keepLo, keepHi, 1, 0);
  } else {
    t.lo = keepLo;
    t.hi = keepHi;
  }
}
function xFlags(r, b) {
  return r[b + FLAGS] & 15;
}
function yFlags(r, b) {
  return r[b + FLAGS] >>> 4 & 15;
}
function setXFlags(r, b, f) {
  r[b + FLAGS] = (r[b + FLAGS] & 240 | f & 15) >>> 0;
}
function setXm(r, b, lo, hi) {
  r[b + XM_LO] = lo >>> 0;
  r[b + XM_HI] = hi >>> 0;
}
function setXe(r, b, e) {
  r[b + XE] = exponentField(e);
}
function writeUnpacked(r, b, which, mLo, mHi, e, f) {
  r[b + which * 2] = mLo >>> 0;
  r[b + which * 2 + 1] = mHi >>> 0;
  r[b + XE + which] = exponentField(e);
  const sh = which * 4;
  r[b + FLAGS] = (r[b + FLAGS] & ~(15 << sh) | f << sh) >>> 0;
}
function unpackDouble(r, b, which, lo, hi) {
  const sign = hi >>> 31 !== 0 ? F_SIGN : 0;
  const e = hi >>> 20 & 2047;
  if (e === 0) {
    writeUnpacked(r, b, which, 0, 0, EXP_ZERO, sign | F_ZERO);
    return;
  }
  const mHi = 1073741824 | (hi & 1048575) << 10 | lo >>> 22;
  if (e === 2047) {
    const nan = (hi & 1048575) !== 0 || lo !== 0;
    writeUnpacked(r, b, which, lo << 10, mHi, nan ? e : EXP_INFINITY, sign | (nan ? F_NAN : F_INF));
    return;
  }
  writeUnpacked(r, b, which, lo << 10, mHi, e, sign);
}
function unpackSingle(r, b, which, w) {
  const sign = w >>> 31 !== 0 ? F_SIGN : 0;
  const e = w >>> 23 & 255;
  if (e === 0) {
    writeUnpacked(r, b, which, 0, 0, EXP_ZERO, sign | F_ZERO);
    return;
  }
  const mHi = 1073741824 | (w & 8388607) << 7;
  if (e === 255) {
    const nan = (w & 8388607) !== 0;
    writeUnpacked(r, b, which, 0, mHi, nan ? 2047 : EXP_INFINITY, sign | (nan ? F_NAN : F_INF));
    return;
  }
  writeUnpacked(r, b, which, 0, mHi, e + SINGLE_TO_DOUBLE_BIAS, sign);
}
function writeConversionConstant(r, b) {
  writeUnpacked(r, b, 1, 0, 1073742848, EXP_BIAS + 52, 0);
}
function add0(r, b) {
  const xe = getXe(r, b);
  const ye = getYe(r, b);
  let cmp;
  if (xe !== ye) {
    cmp = xe > ye ? CMP_GREATER : CMP_LESS;
  } else {
    const c = cmp64(r[b + XM_LO], r[b + XM_HI], r[b + YM_LO], r[b + YM_HI]);
    cmp = c === 0 ? CMP_EQUAL : c > 0 ? CMP_GREATER : CMP_LESS;
  }
  let shift = xe - ye;
  if (shift < 0) shift = -shift;
  if (shift > 63) shift = 63;
  r[b + STATUS] = (r[b + STATUS] & ~ST_SHIFT_CMP | shift | cmp << 6) >>> 0;
}
function addSub(t, r, b, subtract) {
  if ((r[b + STATUS] & ST_CONVERT) !== 0) return;
  const xf = xFlags(r, b);
  const yf = yFlags(r, b) ^ (subtract ? F_SIGN : 0);
  const xs = xf & F_SIGN;
  const ys = yf & F_SIGN;
  if (propagateNaN(r, b)) return;
  if (((xf | yf) & F_INF) !== 0) {
    if ((xf & yf & F_INF) !== 0 && xs !== ys) {
      setDefaultNaN(r, b);
    } else {
      setXFlags(r, b, (xf & F_INF) !== 0 ? xs | F_INF : ys | F_INF);
    }
    return;
  }
  if ((yf & F_ZERO) !== 0) {
    if ((xf & F_ZERO) !== 0) setXFlags(r, b, xs & ys | F_ZERO);
    return;
  }
  if ((xf & F_ZERO) !== 0) {
    setXm(r, b, r[b + YM_LO], r[b + YM_HI]);
    r[b + XE] = r[b + YE];
    setXFlags(r, b, ys);
    return;
  }
  const xe = getXe(r, b);
  const ye = getYe(r, b);
  const xBigger = xe > ye || xe === ye && cmp64(r[b + XM_LO], r[b + XM_HI], r[b + YM_LO], r[b + YM_HI]) >= 0;
  const bigLo = xBigger ? r[b + XM_LO] : r[b + YM_LO];
  const bigHi = xBigger ? r[b + XM_HI] : r[b + YM_HI];
  const smallLo = xBigger ? r[b + YM_LO] : r[b + XM_LO];
  const smallHi = xBigger ? r[b + YM_HI] : r[b + XM_HI];
  let e = xBigger ? xe : ye;
  const sticky = shr64(t, smallLo, smallHi, xBigger ? xe - ye : ye - xe);
  const alignedLo = t.lo | sticky;
  const alignedHi = t.hi;
  const sign = xBigger ? xs : ys;
  if (xs === ys) {
    const carry = add64(t, bigLo, bigHi, alignedLo, alignedHi);
    if (carry !== 0) {
      const lostBit = t.lo & 1;
      const lo = (t.lo >>> 1 | t.hi << 31 | lostBit) >>> 0;
      const hi = (t.hi >>> 1 | 2147483648) >>> 0;
      t.lo = lo;
      t.hi = hi;
      e += 1;
    }
  } else {
    sub64(t, bigLo, bigHi, alignedLo, alignedHi);
  }
  setXm(r, b, t.lo, t.hi);
  setXe(r, b, e);
  if (t.lo === 0 && t.hi === 0) {
    setXFlags(r, b, F_ZERO);
    return;
  }
  setXFlags(r, b, sign);
}
function sqr0(t, r, b) {
  const e = getXe(r, b) - EXP_BIAS;
  if ((e & 1) !== 0) {
    shl64(t, r[b + XM_LO], r[b + XM_HI], 1);
    setXm(r, b, t.lo, t.hi);
  }
  setXe(r, b, EXP_BIAS + (e >> 1));
}
function normalise(t, r, b) {
  const f = xFlags(r, b);
  if ((f & F_SPECIAL) !== 0) return false;
  let lo = r[b + XM_LO];
  let hi = r[b + XM_HI];
  if (lo === 0 && hi === 0) {
    setXFlags(r, b, f & F_SIGN | F_ZERO);
    return false;
  }
  let e = getXe(r, b);
  const lz = clz64(lo, hi);
  if (lz === 0) {
    const sticky = shr64(t, lo, hi, 1);
    lo = t.lo | sticky;
    hi = t.hi;
    e += 1;
  } else if (lz > 1) {
    shl64(t, lo, hi, lz - 1);
    lo = t.lo;
    hi = t.hi;
    e -= lz - 1;
  }
  setXm(r, b, lo, hi);
  setXe(r, b, e);
  return true;
}
function normaliseRound(t, r, b, guardBits) {
  if (!normalise(t, r, b)) return;
  roundShift(t, r[b + XM_LO], r[b + XM_HI], guardBits);
  shl64(t, t.lo, t.hi, guardBits);
  let e = getXe(r, b);
  if ((t.hi & 2147483648) !== 0) {
    shr64(t, t.lo, t.hi, 1);
    e += 1;
  }
  setXm(r, b, t.lo, t.hi);
  setXe(r, b, e);
}
function toInteger(t, r, b, round) {
  r[b + STATUS] = (r[b + STATUS] & ~ST_CONVERT) >>> 0;
  if ((xFlags(r, b) & F_SPECIAL) !== 0) {
    setXm(r, b, 0, 0);
    return;
  }
  const lo = r[b + XM_LO];
  const hi = r[b + XM_HI];
  const k = EXP_INTEGER - getXe(r, b);
  if (k <= 0) {
    setXm(r, b, 4294967295, 4294967295);
  } else if (k >= 64) {
    setXm(r, b, 0, 0);
  } else if (round) {
    roundShift(t, lo, hi, k);
    setXm(r, b, t.lo, t.hi);
  } else {
    shr64(t, lo, hi, k);
    setXm(r, b, t.lo, t.hi);
  }
}
function propagateNaN(r, b) {
  const xf = xFlags(r, b);
  const yf = yFlags(r, b);
  if ((xf & F_NAN) !== 0) {
    setXFlags(r, b, xf & (F_SIGN | F_NAN));
    return true;
  }
  if ((yf & F_NAN) !== 0) {
    setXm(r, b, r[b + YM_LO], r[b + YM_HI]);
    r[b + XE] = r[b + YE];
    setXFlags(r, b, yf & (F_SIGN | F_NAN));
    return true;
  }
  return false;
}
function setDefaultNaN(r, b) {
  setXm(r, b, 0, 1073741824);
  setXFlags(r, b, F_SIGN | F_NAN);
}
function productFlags(xf, yf) {
  const sign = (xf ^ yf) & F_SIGN;
  const any = xf | yf;
  if ((xf & F_INF) !== 0 && (yf & F_ZERO) !== 0 || (xf & F_ZERO) !== 0 && (yf & F_INF) !== 0) {
    return F_NAN;
  }
  if ((any & F_INF) !== 0) return sign | F_INF;
  if ((any & F_ZERO) !== 0) return sign | F_ZERO;
  return sign;
}
function quotientFlags(xf, yf) {
  const sign = (xf ^ yf) & F_SIGN;
  if ((xf & yf & F_ZERO) !== 0 || (xf & yf & F_INF) !== 0) return F_NAN;
  if ((xf & F_INF) !== 0 || (yf & F_ZERO) !== 0) return sign | F_INF;
  if ((xf & F_ZERO) !== 0 || (yf & F_INF) !== 0) return sign | F_ZERO;
  return sign;
}
function rootFlags(xf) {
  if ((xf & F_ZERO) !== 0) return xf;
  if ((xf & F_SIGN) !== 0) return F_NAN;
  return xf;
}
function writeProduct(r, b, lo, hi) {
  const xe = getXe(r, b);
  const ye = getYe(r, b);
  if (propagateNaN(r, b)) return;
  const f = productFlags(xFlags(r, b), yFlags(r, b));
  if (f === F_NAN) {
    setDefaultNaN(r, b);
    return;
  }
  setXm(r, b, lo, hi);
  setXe(r, b, xe + ye - EXP_BIAS + 2);
  setXFlags(r, b, f);
}
function writeQuotient(r, b, lo, hi, fractionBits) {
  const xe = getXe(r, b);
  const ye = getYe(r, b);
  if (propagateNaN(r, b)) return;
  const f = quotientFlags(xFlags(r, b), yFlags(r, b));
  if (f === F_NAN) {
    setDefaultNaN(r, b);
    return;
  }
  setXm(r, b, lo, hi);
  setXe(r, b, xe - ye + EXP_BIAS + 62 - fractionBits);
  setXFlags(r, b, f);
}
function writeRoot(r, b, lo, hi, fractionBits) {
  if (propagateNaN(r, b)) return;
  const f = rootFlags(xFlags(r, b));
  if (f === F_NAN) {
    setDefaultNaN(r, b);
    return;
  }
  setXm(r, b, lo, hi);
  setXe(r, b, getXe(r, b) + 62 - fractionBits);
  setXFlags(r, b, f);
}
function packDouble(t, r, b) {
  const f = xFlags(r, b);
  const sign = (f & F_SIGN) !== 0 ? 2147483648 : 0;
  const e = getXe(r, b);
  t.lo = 0;
  if ((f & F_NAN) !== 0) {
    const hi = r[b + XM_HI];
    t.lo = (hi << 22 | r[b + XM_LO] >>> 10) >>> 0;
    t.hi = (sign | 2146959360 | hi >>> 10 & 1048575) >>> 0;
  } else if ((f & F_INF) !== 0 || (f & F_ZERO) === 0 && e >= 2047) {
    t.hi = (sign | 2146435072) >>> 0;
  } else if ((f & F_ZERO) !== 0 || e <= 0) {
    t.hi = sign >>> 0;
  } else {
    const lo = r[b + XM_LO];
    const hi = r[b + XM_HI];
    t.lo = (hi << 22 | lo >>> 10) >>> 0;
    t.hi = (sign | e << 20 | hi >>> 10 & 1048575) >>> 0;
  }
}
function packSingle(r, b) {
  const f = xFlags(r, b);
  const sign = (f & F_SIGN) !== 0 ? 2147483648 : 0;
  const e = getXe(r, b) - SINGLE_TO_DOUBLE_BIAS;
  if ((f & F_NAN) !== 0) return (sign | 2143289344 | r[b + XM_HI] >>> 7 & 8388607) >>> 0;
  if ((f & F_INF) !== 0 || (f & F_ZERO) === 0 && e >= 255) return (sign | 2139095040) >>> 0;
  if ((f & F_ZERO) !== 0 || e <= 0) return sign >>> 0;
  return (sign | e << 23 | r[b + XM_HI] >>> 7 & 8388607) >>> 0;
}
function readSignedInteger(r, b) {
  const f = xFlags(r, b);
  if ((f & F_NAN) !== 0) return 2147483647;
  const negative = (f & F_SIGN) !== 0;
  if ((f & F_INF) !== 0) return negative ? 2147483648 : 2147483647;
  const lo = r[b + XM_LO];
  const hi = r[b + XM_HI];
  if (negative) {
    if (hi !== 0 || lo >>> 0 >= 2147483648) return 2147483648;
    return 0 - lo >>> 0;
  }
  if (hi !== 0 || lo >>> 0 > 2147483647) return 2147483647;
  return lo >>> 0;
}
function readUnsignedInteger(r, b) {
  const f = xFlags(r, b);
  if ((f & F_NAN) !== 0) return 4294967295;
  if ((f & F_SIGN) !== 0) return 0;
  if ((f & F_INF) !== 0 || r[b + XM_HI] !== 0) return 4294967295;
  return r[b + XM_LO] >>> 0;
}
function readCompare(r, b) {
  const xf = xFlags(r, b);
  const yf = yFlags(r, b);
  const status = r[b + STATUS];
  let nzcv = (status & ST_ENGAGED) !== 0 ? 8 : 0;
  if (((xf | yf) & F_NAN) !== 0) return (nzcv | 1) << 28 >>> 0;
  let c;
  if ((xf & yf & F_ZERO) !== 0) {
    c = 0;
  } else if ((xf & F_SIGN) !== (yf & F_SIGN)) {
    c = (xf & F_SIGN) !== 0 ? -1 : 1;
  } else {
    const cmp = status >>> 6 & 3;
    const magnitude = cmp === CMP_EQUAL ? 0 : cmp === CMP_GREATER ? 1 : -1;
    c = (xf & F_SIGN) !== 0 ? -magnitude : magnitude;
  }
  if (c === 0) nzcv |= 4;
  if (c >= 0) nzcv |= 2;
  return nzcv << 28 >>> 0;
}
var RECIPROCAL_SEEDS = [
  2040,
  2024,
  2008,
  1992,
  1976,
  1960,
  1952,
  1936,
  1920,
  1904,
  1896,
  1880,
  1864,
  1856,
  1840,
  1824,
  1816,
  1800,
  1792,
  1776,
  1768,
  1752,
  1744,
  1728,
  1720,
  1704,
  1696,
  1688,
  1672,
  1664,
  1656,
  1640,
  1632,
  1624,
  1616,
  1600,
  1592,
  1584,
  1576,
  1568,
  1552,
  1544,
  1536,
  1528,
  1520,
  1512,
  1504,
  1496,
  1488,
  1480,
  1472,
  1464,
  1456,
  1448,
  1440,
  1432,
  1424,
  1416,
  1408,
  1400,
  1392,
  1384,
  1376,
  1368,
  1360,
  1352,
  1344,
  1344,
  1336,
  1328,
  1320,
  1312,
  1304,
  1304,
  1296,
  1288,
  1280,
  1272,
  1272,
  1264,
  1256,
  1248,
  1248,
  1240,
  1232,
  1224,
  1224,
  1216,
  1208,
  1208,
  1200,
  1192,
  1192,
  1184,
  1176,
  1176,
  1168,
  1160,
  1160,
  1152,
  1144,
  1144,
  1136,
  1136,
  1128,
  1120,
  1120,
  1112,
  1112,
  1104,
  1096,
  1096,
  1088,
  1088,
  1080,
  1080,
  1072,
  1064,
  1064,
  1056,
  1056,
  1048,
  1048,
  1040,
  1040,
  1032,
  1032,
  1024
];
var RSQRT_SEEDS_EVEN = [
  2040,
  2024,
  2008,
  1996,
  1980,
  1964,
  1952,
  1936,
  1924,
  1912,
  1900,
  1884,
  1872,
  1860,
  1848,
  1836,
  1828,
  1816,
  1804,
  1792,
  1784,
  1772,
  1760,
  1752,
  1740,
  1732,
  1724,
  1712,
  1704,
  1696,
  1684,
  1676,
  1668,
  1660,
  1652,
  1644,
  1636,
  1628,
  1620,
  1612,
  1604,
  1596,
  1588,
  1580,
  1572,
  1564,
  1560,
  1552,
  1544,
  1536,
  1532,
  1524,
  1516,
  1512,
  1504,
  1500,
  1492,
  1488,
  1480,
  1476,
  1468,
  1464,
  1456,
  1452
];
var RSQRT_SEEDS_ODD = [
  1444,
  1440,
  1436,
  1428,
  1424,
  1420,
  1412,
  1408,
  1404,
  1396,
  1392,
  1388,
  1384,
  1376,
  1372,
  1368,
  1364,
  1360,
  1352,
  1348,
  1344,
  1340,
  1336,
  1332,
  1328,
  1324,
  1320,
  1312,
  1308,
  1304,
  1300,
  1296,
  1292,
  1288,
  1284,
  1280,
  1276,
  1272,
  1268,
  1264,
  1264,
  1260,
  1256,
  1252,
  1248,
  1244,
  1240,
  1236,
  1232,
  1228,
  1228,
  1224,
  1220,
  1216,
  1212,
  1208,
  1208,
  1204,
  1200,
  1196,
  1192,
  1192,
  1188,
  1184,
  1180,
  1176,
  1176,
  1172,
  1168,
  1164,
  1164,
  1160,
  1156,
  1156,
  1152,
  1148,
  1144,
  1144,
  1140,
  1136,
  1136,
  1132,
  1128,
  1128,
  1124,
  1120,
  1120,
  1116,
  1112,
  1112,
  1108,
  1104,
  1104,
  1100,
  1100,
  1096,
  1092,
  1092,
  1088,
  1088,
  1084,
  1080,
  1080,
  1076,
  1076,
  1072,
  1068,
  1068,
  1064,
  1064,
  1060,
  1060,
  1056,
  1056,
  1052,
  1048,
  1048,
  1044,
  1044,
  1040,
  1040,
  1036,
  1036,
  1032,
  1032,
  1028,
  1028,
  1024
];
function reciprocalSeed(y31) {
  return RECIPROCAL_SEEDS[y31 >>> 24 & 127] << 20 >>> 0;
}
function rsqrtSeed(x30) {
  const odd = x30 >>> 31 !== 0;
  const entry = odd ? RSQRT_SEEDS_ODD[x30 >>> 24 & 127] : RSQRT_SEEDS_EVEN[x30 >>> 24 & 63];
  return entry << 20 >>> 0;
}
function writePair(r, b, opc1, CRm, lo, hi) {
  switch (opc1) {
    case 0:
      if (CRm === 0) {
        setXm(r, b, lo, hi);
      } else if (CRm === 1) {
        r[b + YM_LO] = lo >>> 0;
        r[b + YM_HI] = hi >>> 0;
      } else if (CRm === 2) {
        r[b + XE] = lo & 16383;
        r[b + YE] = hi & 16383;
        r[b + FLAGS] = (lo >>> 28 | hi >>> 28 << 4) >>> 0;
        r[b + STATUS] = lo >>> 14 & ST_SAVED;
        return;
      }
      break;
    case 1:
      r[b + STATUS] = (r[b + STATUS] & ~ST_CONVERT) >>> 0;
      if (CRm === 0) {
        unpackDouble(r, b, 0, lo, hi);
      } else if (CRm === 1) {
        unpackDouble(r, b, 1, lo, hi);
      } else if (CRm === 2) {
        unpackSingle(r, b, 0, lo);
        unpackSingle(r, b, 1, hi);
      }
      break;
    case 2:
      if ((xFlags(r, b) & F_NAN) === 0) setXm(r, b, lo !== 0 || hi !== 0 ? 1 : 0, 0);
      break;
    case 3:
      writeProduct(r, b, lo | r[b + XM_LO] & 1, hi);
      break;
    case 4:
      writeQuotient(r, b, lo, hi, 57);
      break;
    case 5:
      writeRoot(r, b, lo, hi, 60);
      break;
    case 6:
      r[b + STATUS] = (r[b + STATUS] & ~ST_CONVERT) >>> 0;
      writeUnpacked(r, b, 0, lo << 10, 1073742848 | lo >>> 22, EXP_BIAS + 52, 0);
      writeConversionConstant(r, b);
      break;
    case 7:
      r[b + STATUS] = (r[b + STATUS] & ~ST_CONVERT) >>> 0;
      writeUnpacked(
        r,
        b,
        0,
        lo << 10,
        ((lo | 0) < 0 ? 1073741824 : 1073742848) | lo >>> 22,
        EXP_BIAS + 52,
        0
      );
      writeConversionConstant(r, b);
      break;
    case 8:
      unpackDouble(r, b, 0, lo, hi);
      writeConversionConstant(r, b);
      r[b + STATUS] = (r[b + STATUS] | ST_CONVERT) >>> 0;
      break;
    case 9:
      unpackSingle(r, b, 0, lo);
      writeConversionConstant(r, b);
      r[b + STATUS] = (r[b + STATUS] | ST_CONVERT) >>> 0;
      break;
    case 10:
      writeProduct(r, b, lo, hi);
      break;
    case 11:
      writeQuotient(r, b, lo, hi, 61);
      break;
    case 12:
      writeRoot(r, b, lo, hi, 61);
      break;
    default:
      break;
  }
  r[b + STATUS] = (r[b + STATUS] | ST_ENGAGED) >>> 0;
}
function operate(t, r, b, opc1, CRm, opc2) {
  if (opc1 === 0) {
    if (CRm === 0) {
      for (let i = 0; i < 8; i++) r[b + i] = 0;
    } else {
      add0(r, b);
    }
  } else if (opc1 === 1) {
    addSub(t, r, b, opc2 === 1);
  } else if (opc1 === 2) {
    sqr0(t, r, b);
  } else if (opc1 === 8) {
    if (CRm === 2) {
      if (opc2 === 1) {
        normaliseRound(t, r, b, 39);
      } else {
        normalise(t, r, b);
      }
    } else if (opc2 === 1) {
      normaliseRound(t, r, b, 10);
    } else if (opc2 === 2 || opc2 === 3) {
      toInteger(t, r, b, opc2 === 3);
    }
  }
  r[b + STATUS] = (r[b + STATUS] | ST_ENGAGED) >>> 0;
}
function readSingle(r, b, CRm, opc2) {
  if (CRm === 0) {
    if (opc2 === 0) return (xFlags(r, b) << 28 | DCP_VERSION) >>> 0;
    if (opc2 === 1) return readCompare(r, b);
  } else if (CRm === 2) {
    return packSingle(r, b);
  } else if (CRm === 3) {
    return opc2 === 1 ? readUnsignedInteger(r, b) : readSignedInteger(r, b);
  }
  return 0;
}
function readPair(t, r, b, opc1, CRm) {
  switch (CRm) {
    case 0:
      packDouble(t, r, b);
      return 1;
    case 1:
      if (opc1 === 1) {
        t.lo = r[b + XM_HI];
        t.hi = r[b + YM_HI];
      } else if (opc1 === 2) {
        const y31 = (r[b + YM_HI] << 1 | r[b + YM_LO] >>> 31) >>> 0;
        t.lo = reciprocalSeed(y31);
        t.hi = y31;
      } else {
        const x30 = r[b + XM_HI];
        t.lo = rsqrtSeed(x30);
        t.hi = x30;
      }
      return -1;
    case 4:
      shr64(t, r[b + XM_LO], r[b + XM_HI], opc1);
      return -1;
    case 5:
      shr64(t, r[b + YM_LO], r[b + YM_HI], opc1);
      return -1;
    case 8:
      t.lo = r[b + XM_LO];
      t.hi = r[b + XM_HI];
      return 0;
    case 9:
      t.lo = r[b + YM_LO];
      t.hi = r[b + YM_HI];
      return 1;
    case 10: {
      const status = r[b + STATUS] & ST_SAVED;
      t.lo = (xFlags(r, b) << 28 | status << 14 | r[b + XE]) >>> 0;
      t.hi = (yFlags(r, b) << 28 | r[b + YE]) >>> 0;
      return 0;
    }
    default:
      t.lo = 0;
      t.hi = 0;
      return 0;
  }
}
function setEngaged(r, b, engaged) {
  r[b + STATUS] = engaged ? (r[b + STATUS] | ST_ENGAGED) >>> 0 : (r[b + STATUS] & ~ST_ENGAGED) >>> 0;
}
function cp45Dcp(core, hw0, hw1) {
  const r = core.ppb().dcpRegs;
  const t = core.mul64Scratch;
  const coproc = hw1 >>> 8 & 15;
  const b = coproc === 5 || !core.secure ? 8 : 0;
  const peek = (hw0 & 4096) !== 0;
  const Rt = hw1 >>> 12 & 15;
  const CRm = hw1 & 15;
  const regs = core.regs;
  const readCycles = core.dcpWritten ? 2 : 1;
  if ((hw0 & 61408) === 60480) {
    const Rt2 = hw0 & 15;
    const opc1 = hw1 >>> 4 & 15;
    if ((hw0 & 16) === 0) {
      writePair(r, b, opc1, CRm, regs.r[Rt], regs.r[Rt2]);
      core.dcpWritten = true;
      return 1;
    }
    core.dcpWritten = false;
    const engaged = readPair(t, r, b, opc1, CRm);
    regs.r[Rt] = t.lo;
    regs.r[Rt2] = t.hi;
    if (!peek && engaged !== 0) setEngaged(r, b, engaged < 0);
    core.lateLo = Rt;
    core.lateHi = Rt2;
    core.lateSkipsDcp = true;
    return readCycles;
  }
  if ((hw0 & 61184) !== 60928) return 1;
  const opc2 = hw1 >>> 5 & 7;
  if ((hw1 & 16) === 0) {
    operate(t, r, b, hw0 >>> 4 & 15, CRm, opc2);
    return 1;
  }
  if ((hw0 & 16) === 0) return 1;
  core.dcpWritten = false;
  const value = readSingle(r, b, CRm, opc2);
  if (Rt === 15) {
    regs.xpsr = regs.xpsr & 268435455 | value & 4026531840;
  } else {
    regs.r[Rt] = value;
    core.lateLo = Rt;
    core.lateHi = NO_DCP_REG;
    core.lateSkipsDcp = true;
  }
  if (!peek) setEngaged(r, b, false);
  return readCycles;
}

// src/cortex-m33/coprocessor.ts
function coprocessorExecute(core, hw0, hw1) {
  const coproc = hw1 >>> 8 & 15;
  const access = core.ppb().cpacr >>> coproc * 2 & 3;
  if (access === 0) {
    core.ppb().cfsr |= 1 << 21;
    core.pendingFault = 0;
    return -1;
  }
  switch (coproc) {
    case 0:
      return cp0Gpioc(core, hw0, hw1);
    case 4:
    case 5:
      return cp45Dcp(core, hw0, hw1);
    case 7:
      return cp7Rcp(core, hw0, hw1);
    default:
      return -1;
  }
}
function isMrcMcr(hw0, hw1) {
  const top = hw0 >>> 12 & 15;
  return (top === 14 || top === 15) && (hw1 & 16) !== 0;
}
function writeMrcResult(core, Rt, value) {
  const v = value >>> 0;
  if (Rt === 15) {
    core.regs.xpsr = core.regs.xpsr & 268435455 | v & 4026531840;
  } else {
    core.regs.r[Rt] = v;
  }
}
var GPIOC_SIO_IN = 4;
var GPIOC_SIO_OUT = 16;
var GPIOC_SIO_OE = 48;
var GPIOC_SIO_SET = 8;
var GPIOC_SIO_CLR = 16;
var GPIOC_SIO_XOR = 24;
var GPIOC_OP_XOR = 1;
var GPIOC_OP_SET = 2;
var GPIOC_OP_CLR = 3;
function gpiocBaseOffset(CRm) {
  switch (CRm & 14) {
    case 0:
      return GPIOC_SIO_OUT;
    case 4:
      return GPIOC_SIO_OE;
    case 8:
      return GPIOC_SIO_IN;
    default:
      return -1;
  }
}
function gpiocRead(core, base, hi) {
  if (base < 0) return 0;
  return core.chip.sio.readUint32(base + (hi ? 4 : 0), core.coreIndex) >>> 0;
}
function gpiocWrite(core, base, hi, op, value) {
  if (base !== GPIOC_SIO_OUT && base !== GPIOC_SIO_OE) return;
  let offset = base + (hi ? 4 : 0);
  switch (op) {
    case GPIOC_OP_XOR:
      offset += GPIOC_SIO_XOR;
      break;
    case GPIOC_OP_SET:
      offset += GPIOC_SIO_SET;
      break;
    case GPIOC_OP_CLR:
      offset += GPIOC_SIO_CLR;
      break;
    default:
      break;
  }
  core.chip.sio.writeUint32(offset, value >>> 0, core.coreIndex);
}
function gpiocWriteBit(core, base, pin, op) {
  const index = pin & 63;
  const hi = index >= 32;
  gpiocWrite(core, base, hi, op, 1 << (index & 31) >>> 0);
}
function cp0Gpioc(core, hw0, hw1) {
  const regs = core.regs;
  const hw0Hi = hw0 >>> 8 & 255;
  const CRm = hw1 & 15;
  const Rt = hw1 >>> 12 & 15;
  const base = gpiocBaseOffset(CRm);
  const isRead = (hw0 >>> 4 & 1) !== 0;
  if (hw0Hi === 236 || hw0Hi === 252) {
    const opc12 = hw1 >>> 4 & 15;
    const Rt2 = hw0 & 15;
    if (isRead) {
      regs.r[Rt] = gpiocRead(core, base, false);
      regs.r[Rt2] = gpiocRead(core, base, true);
      return 1;
    }
    const lo = regs.r[Rt] >>> 0;
    const hi = regs.r[Rt2] >>> 0;
    if (opc12 <= 3) {
      gpiocWrite(core, base, false, opc12, lo);
      gpiocWrite(core, base, true, opc12, hi);
    } else if (opc12 === 4) {
      gpiocWriteBit(core, base, lo, hi & 1 ? GPIOC_OP_SET : GPIOC_OP_CLR);
    } else if (opc12 <= 7) {
      if (hi & 1) gpiocWriteBit(core, base, lo, opc12 - 4);
    } else if (opc12 <= 11) {
      if (hi <= 1) gpiocWrite(core, base, hi === 1, opc12 - 8, lo);
    }
    return 1;
  }
  if (!isMrcMcr(hw0, hw1)) return 1;
  const opc1 = hw0 >>> 5 & 7;
  const hiBank = (CRm & 1) !== 0;
  if (isRead) {
    writeMrcResult(core, Rt, gpiocRead(core, base, hiBank));
    return 1;
  }
  const value = regs.r[Rt] >>> 0;
  if (opc1 <= 3) {
    gpiocWrite(core, base, hiBank, opc1, value);
  } else if (opc1 >= 5) {
    gpiocWriteBit(core, base, value, opc1 - 4);
  }
  return 1;
}
function cp7Rcp(core, hw0, hw1) {
  const st = core.ppb();
  const hw0Hi = hw0 >>> 8 & 255;
  const isMcrrMrrc = hw0Hi === 236 || hw0Hi === 252;
  if (isMcrrMrrc) {
    return cp7McrrMrrc(core, hw0, hw1);
  }
  if (!isMrcMcr(hw0, hw1)) {
    const opc12 = hw0 >>> 4 & 15;
    const opc22 = hw1 >>> 5 & 7;
    if (opc12 === 0 && opc22 === 1) {
      core.pendingFault = 3;
    }
    return 1;
  }
  const opc1 = hw0 >>> 5 & 7;
  const opc2 = hw1 >>> 5 & 7;
  const CRn = hw0 & 15;
  const CRm = hw1 & 15;
  const Rt = hw1 >>> 12 & 15;
  const isRead = (hw0 >>> 4 & 1) !== 0;
  const imm = CRn << 4 | CRm;
  const regs = core.regs;
  switch (opc1) {
    case 0:
      if (opc2 === 1) {
        if (isRead) {
          const salt = st.rcpSaltValid ? st.rcpSalt : 0;
          writeMrcResult(core, Rt, (salt ^ 3735928559) >>> 0);
        } else {
          const salt = st.rcpSaltValid ? st.rcpSalt : 0;
          if (regs.r[Rt] !== (salt ^ 3735928559) >>> 0) {
            core.pendingFault = 3;
          }
        }
      }
      return 1;
    case 1:
      if (isRead && Rt === 15 && opc2 === 0 && CRn === 0 && CRm === 0) {
        const n = st.rcpSaltValid ? 2147483648 : 0;
        regs.xpsr = regs.xpsr & 268435455 | n;
      } else if (!isRead && opc2 === 0 && CRn === 0 && CRm === 0) {
        const v = regs.r[Rt] >>> 0;
        if (v !== 2768282880 && v !== 12779715) core.pendingFault = 3;
      }
      return 1;
    case 2:
      if (isRead && opc2 === 0 && CRn === 0 && CRm === 0) {
        writeMrcResult(core, Rt, rcpRandomByte(st));
      } else if (!isRead && opc2 === 0 && CRn === 0 && CRm === 0) {
        if (regs.r[Rt] >>> 0 !== 2768282880) core.pendingFault = 3;
      }
      return 1;
    case 3:
      if (!isRead && opc2 === 1 && CRn === 0 && CRm === 0) {
        if (regs.r[Rt] >>> 0 !== 12779715) core.pendingFault = 3;
      }
      return 1;
    case 4:
      if (!isRead && opc2 === 0) {
        st.rcpCount = imm;
      }
      return 1;
    case 5:
      if (!isRead && opc2 === 1) {
        if (st.rcpCount !== imm) {
          core.pendingFault = 3;
        } else {
          st.rcpCount = st.rcpCount + 1 & 255;
        }
      }
      return 1;
    default:
      return 1;
  }
}
function rcpRandomByte(st) {
  let x = st.rcpRandom >>> 0;
  x = (x ^ x << 13) >>> 0;
  x = (x ^ x >>> 17) >>> 0;
  x = (x ^ x << 5) >>> 0;
  st.rcpRandom = x;
  return x & 255;
}
function cp7McrrMrrc(core, hw0, hw1) {
  if ((hw0 & 16) !== 0) return 1;
  const opc1 = hw1 >>> 4 & 15;
  const CRm = hw1 & 15;
  const Rt = hw1 >>> 12 & 15;
  const Rt2 = hw0 & 15;
  const regs = core.regs;
  switch (opc1) {
    case 7:
      if (CRm === 0) {
        if (regs.r[Rt] !== regs.r[Rt2]) {
          core.pendingFault = Fault.Nmi;
        }
      }
      return 1;
    case 8: {
      const states = core.chip.ppb.coreState;
      const target = states[CRm & 1];
      if (target.rcpSaltValid) {
        core.pendingFault = Fault.Nmi;
      } else {
        target.rcpSalt = regs.r[Rt];
        target.rcpSaltValid = true;
        target.rcpRandom = regs.r[Rt2] >>> 0 || 1;
      }
      return 1;
    }
    default:
      return 1;
  }
}
export {
  BasePeripheral,
  GPIOPinState,
  RP2040,
  RP2350,
  USBCDC,
  coprocessorExecute
};
