// Arduino Uno, Nano and Mega: avr8js runs the instructions of the ATmega chips and has their units. Where the registers of a unit are, and the numbers of its
// interrupts, comes from the register file of the chip. What that doesn't say is in CHIPS: which pins a unit is on.
//
// Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT
import {
  ADCMuxInputType, ADCReference, CPU, avrInstruction, AVRADC, AVRClock, AVREEPROM, AVRIOPort, AVRSPI, AVRTimer, AVRTWI, AVRUSART, AVRWatchdog, PinState,
  adcConfig, eepromConfig, timer0Config, timer2Config,
} from '../../vendor/avr8js.js';
import { ROLE } from './bench.js';
import { Board } from './board.js';
import { Registers } from './registers.js';

const HZ = 16e6;
const NS = 1e9 / HZ;
const FAST_PWM = 3; // the mode of a timer in avr8js
const TOGGLES = 1; // what an output does at its value. More than this: it goes low there, or high
const ORDINARY = 0x100; // the memory that avr8js gives every chip for registers
const BY_WATCHDOG = 1 << 3; // of MCUSR, which says why the chip has started
const TWEN = 1 << 2; // of TWCR: the I2C unit is on
const SETTINGS = 0b11; // the bits of UCSRA that a program can write. The others say how the port is doing

// ram: its first address, and how far it goes. timers: the pins of their outputs A, B, C. counts: the pin that a timer can count. interrupts: the pins of INT0, INT1 and so on.
// changes: the pins of PCINT0 and so on, [port, which of its pins, their first bit in the mask] for each. inputs: of the ADC, from A0 on.
const CHIPS = {
  atmega328p: {
    ram: [0x100, 0x900],
    eeprom: 1024,
    timers: [['PD6', 'PD5'], ['PB1', 'PB2'], ['PB3', 'PD3']],
    counts: ['PD4', 'PD5'],
    interrupts: ['PD2', 'PD3'],
    changes: [[['PB', 0xff, 0]], [['PC', 0x7f, 0]], [['PD', 0xff, 0]]],
    serial: [['PD0', 'PD1']],
    i2c: ['PC4', 'PC5'],
    spi: ['PB5', 'PB3', 'PB4'],
    inputs: [0, 1, 2, 3, 4, 5, 6, 7],
    volts: { 14: 1.1 },
    references: ['AREF', 'AVCC', 'Reserved', 'Internal1V1'],
  },
  atmega2560: {
    ram: [0x200, 0x2200],
    eeprom: 4096,
    timers: [['PB7', 'PG5'], ['PB5', 'PB6', 'PB7'], ['PB4', 'PH6'], ['PE3', 'PE4', 'PE5'], ['PH3', 'PH4', 'PH5'], ['PL3', 'PL4', 'PL5']],
    counts: ['PD7', 'PD6', null, 'PE6', 'PH7', 'PL2'],
    interrupts: ['PD0', 'PD1', 'PD2', 'PD3', 'PE4', 'PE5', 'PE6', 'PE7'],
    changes: [[['PB', 0xff, 0]], [['PE', 0x01, 0], ['PJ', 0x7f, 1]], [['PK', 0xff, 0]]],
    serial: [['PE0', 'PE1'], ['PD2', 'PD3'], ['PH0', 'PH1'], ['PJ0', 'PJ1']],
    i2c: ['PD1', 'PD0'],
    spi: ['PB1', 'PB2', 'PB3'],
    inputs: [0, 1, 2, 3, 4, 5, 6, 7, 32, 33, 34, 35, 36, 37, 38, 39],
    volts: { 30: 1.1 },
    references: ['AREF', 'AVCC', 'Internal1V1', 'Internal2V56'],
  },
};

// What avr8js doesn't do right. In fast PWM, an output goes high when the count starts over, and low when the count gets to its value. With the value 0 both fall together, and
// avr8js left the output high. With the highest value it has to stay high. And the third output lacks its interrupt, and that fast PWM begins with high.
class Timer extends AVRTimer {
  constructor(cpu, config, board) {
    super(cpu, config);
    this.board = board;
    const { count } = this;
    this.count = (reschedule, external) => {
      const before = this.tcnt;
      count(reschedule, external);
      if (this.timerMode !== FAST_PWM || this.tcnt >= before) return;
      if (this.compC) this.updateCompPin(this.compC, 'C', true);
      if (this.compA > TOGGLES && this.tcnt >= this.ocrA) this.updateCompPin(this.compA, 'A');
      if (this.compB > TOGGLES && this.tcnt >= this.ocrB) this.updateCompPin(this.compB, 'B');
      if (this.compC > TOGGLES && this.tcnt >= this.ocrC) this.updateCompPin(this.compC, 'C');
    };
    if (!this.hasOCRC) return;
    const also = (register, then) => {
      const hook = cpu.writeHooks[register];
      cpu.writeHooks[register] = (value, ...more) => {
        then(value);
        return hook(value, ...more);
      };
    };
    also(config.TIFR, (value) => cpu.clearInterruptByFlag(this.OCFC, value));
    also(config.TIMSK, (value) => cpu.updateInterruptEnable(this.OCFC, value));
  }

  updateCompPin(how, name, isStart = false) {
    if (isStart || this.timerMode !== FAST_PWM || how <= TOGGLES || this[`ocr${name}`] !== this.TOP) {
      if (this.board) this.board.fromTimer = true;
      try { super.updateCompPin(how, name, isStart); } finally { if (this.board) this.board.fromTimer = false; }
    }
  }
}

// avr8js tells everybody of the new level of a pin, and only then remembers it itself. If a timer that counts on this pin moved another one of the same port, it was told of the first
// one again, and so on without an end.
class Port extends AVRIOPort {
  updatePinRegister(ddr) {
    const [now, before] = [(this.pinValue & ~ddr) | (this.lastValue & ddr), this.lastPin];
    this.lastPin = this.cpu.data[this.portConfig.PIN] = now;
    for (let bit = 0, changed = now ^ before; changed >> bit; bit++) {
      if (!((changed >> bit) & 1)) continue;
      const level = ((now >> bit) & 1) === 1;
      this.toggleInterrupt(bit, level);
      this.externalClockListeners[bit]?.(level);
    }
  }
}

// avr8js takes every byte that a program writes, and remembers the end of each one. A real port has room for one byte behind the one that is on its way, and further ones are lost. And
// after a second Serial.begin() the port of avr8js seemed to be full for ever, because a write to UCSRA changed what only the port itself can change.
class Usart extends AVRUSART {
  constructor(cpu, config, hz) {
    super(cpu, config, hz);
    const { UDRE, TXC } = this;
    let coming = 0; // how many bytes the port has
    const isOut = () => {
      cpu.setInterruptFlag(UDRE);
      if (--coming) cpu.addClockEvent(isOut, this.cyclesPerChar);
      else cpu.setInterruptFlag(TXC);
    };
    UDRE.constant = true; // it interrupts as long as there is room, not once
    cpu.writeHooks[config.UDR] = (value) => {
      if (coming === 2) return;
      this.onByteTransmit?.(value);
      if (!coming++) cpu.addClockEvent(isOut, this.cyclesPerChar);
      else cpu.clearInterrupt(UDRE);
      cpu.clearInterrupt(TXC);
    };
    const setUp = cpu.writeHooks[config.UCSRA];
    cpu.writeHooks[config.UCSRA] = (value, before) => {
      setUp(value, before);
      cpu.data[config.UCSRA] |= before & ~SETTINGS & ~(value & TXC.flagMask); // a 1 takes that one back
      return true;
    };
  }
}

// With each write to its register avr8js began one more count beside those that ran already. A program that calls wdt_enable() in loop() filled the memory with them.
class Watchdog extends AVRWatchdog {
  constructor(cpu, config, clock) {
    super(cpu, config, clock);
    const setUp = cpu.writeHooks[config.WDTCSR];
    cpu.writeHooks[config.WDTCSR] = (...what) => {
      cpu.clearClockEvent(this.checkWatchdog);
      this.scheduled = false;
      return setUp(...what);
    };
  }
}

export class Avr extends Board {
  hz = HZ;
  fromTimer = false;
  acts = false; // as in cpu.js
  incoming = [];
  i2cPorts = []; // see buses.js
  spiPorts = [];
  waiting = new Set(); // what parts have asked for with later(): { at, fn }

  // image: what is in the flash, and behind it the EEPROM if the program has run before. files: { registers: the register file }
  constructor(bench, image, { registers }) {
    super();
    const chip = (this.chip = CHIPS[registers.chip]);
    this.registers = new Registers(registers);
    this.flash = new Uint8Array(bench.flash + chip.eeprom).fill(0xff); // the worker keeps it when the board restarts
    if (image.length > bench.flash && image.length !== this.flash.length) throw new Error(`This image is ${image.length} bytes. The ${bench.name} has ${bench.flash} bytes of flash.`);
    this.flash.set(image);
    this.setPins(bench, (i) => ({ name: bench.ports[i], bit: +bench.ports[i][2] }));
    this.build();
  }

  // The chip as it is after a reset. If the watchdog has caused that, the time goes on, and what is in RAM, on the wires and in the parts stays. avr8js would only send the program back
  // to its first instruction. With all registers as they were, an interrupt could come before the program was ready for it, and outputs stayed outputs.
  build() {
    const { bench, chip, cpu: old, adc } = this;
    const [first, end] = chip.ram;
    const cpu = (this.cpu = new CPU(new Uint16Array(this.flash.buffer, 0, bench.flash / 2), end - ORDINARY));
    cpu.reset = () => {
      this.build();
      cpu.cycles = Infinity; // nobody runs this one any more, see run()
    };
    if (old) {
      cpu.cycles = old.cycles;
      cpu.data.set(old.data.subarray(first), first);
      cpu.data[this.at('CPU', 'MCUSR')] = old.data[this.at('CPU', 'MCUSR')] | BY_WATCHDOG;
    }
    this.incoming.length = 0;
    this.sampled.clear();

    this.ports = Object.fromEntries(Object.keys(this.registers.blocks).filter((name) => /^PORT.$/.test(name)).map((name) => [`P${name[4]}`, this.port(name[4])]));
    this.pwm = {}; // pin of the chip -> [register, bits] that connect a timer to it
    chip.timers.forEach((outputs, n) => new Timer(cpu, this.timer(n, outputs, chip.counts[n]), this));
    const [at, vector] = [(...of) => this.at(...of), (...names) => this.vector(...names)];
    new AVREEPROM(cpu, this.eeprom(this.flash.subarray(bench.flash)), {
      ...eepromConfig, eepromReadyInterrupt: vector('EE_READY'), EECR: at('EEPROM', 'EECR'), EEDR: at('EEPROM', 'EEDR'), EEARL: at('EEPROM', 'EEAR'), EEARH: at('EEPROM', 'EEAR') + 1,
    });
    new Watchdog(cpu, { watchdogInterrupt: vector('WDT'), MCUSR: at('CPU', 'MCUSR'), WDTCSR: at('WDT', 'WDTCSR') }, new AVRClock(cpu, HZ, { CLKPR: at('CPU', 'CLKPR') }));

    for (const { chip: place } of this.pins) place.port = this.ports[place.name.slice(0, 2)];
    for (const port of Object.values(this.ports)) {
      const mine = this.pins.filter((pin) => pin.chip.port === port);
      if (mine.length) port.addListener(() => mine.forEach((pin) => this.settle(pin)));
    }

    // The first serial port is the one that a chip on the board turns into USB.
    this.usarts = chip.serial.map((_, n) => new Usart(cpu, this.usart(n), HZ));
    const [usb] = this.usarts;
    this.usb = usb;
    usb.onByteTransmit = (byte) => {
      this.logic?.uart(this.pinFor(this.chip.serial[0][1]), byte, this.baud);
      this.serialOut.push(byte);
      this.traffic.uart++;
    };
    usb.onRxComplete = () => this.pumpSerial();
    const names = (block, list, more) => Object.fromEntries([...list.map((name) => [name, at(block, name)]), ...Object.entries(more)]);
    this.twi = names('TWI', ['TWBR', 'TWSR', 'TWAR', 'TWDR', 'TWCR', 'TWAMR'], { twiInterrupt: vector('TWI') });
    this.startI2c(new AVRTWI(cpu, this.twi, HZ));
    this.spcr = at('SPI', 'SPCR');
    this.startSpi(new AVRSPI(cpu, names('SPI', ['SPCR', 'SPSR', 'SPDR'], { spiInterrupt: vector('SPI_STC') }), HZ));

    this.adc = new AVRADC(cpu, {
      ...adcConfig, // the registers are in the same places on all of these chips
      adcInterrupt: vector('ADC'),
      numChannels: chip.inputs.length,
      muxInputMask: chip.inputs.length > 8 ? 0x3f : 0x0f,
      muxChannels: {
        ...Object.fromEntries(Object.entries(chip.volts).map(([n, voltage]) => [n, { type: ADCMuxInputType.Constant, voltage }])),
        ...(chip.inputs.length > 8 ? {} : { 8: { type: ADCMuxInputType.Temperature } }),
        ...Object.fromEntries(chip.inputs.map((n, channel) => [n, { type: ADCMuxInputType.SingleEnded, channel }])),
      },
      adcReferences: chip.references.map((name) => ADCReference[name]),
    });
    if (adc) this.adc.channelValues = adc.channelValues;
    const convert = this.adc.onADCRead;
    this.adc.onADCRead = (input) => {
      const name = `A${input.channel}`;
      if (this.pin[name]) this.sample(name);
      convert(input);
    };

    for (const pin of this.pins) {
      this.settle(pin);
      this.input(pin, pin.line);
    }
    for (const one of this.waiting) this.wait(one);
  }

  // ---- What avr8js wants to know about a unit --------------------------------------------------

  // The address of a register.
  at(block, name) {
    return this.registers.blocks[block].at(name) * 4;
  }

  // Where the program jumps to at an interrupt, counted in words. More names: the others that it has on some chips.
  vector(...names) {
    const name = names.find((other) => other in this.registers.interrupts);
    if (!name) throw new Error(`The register file of the ${this.registers.chip} has no interrupt ${names[0]}.`);
    return this.registers.interrupts[name] * 2;
  }

  port(letter) {
    const { interrupts, changes } = this.chip;
    const at = (name) => this.at(`PORT${letter}`, name + letter);
    const of = (name) => this.at('EXINT', name);
    const group = changes.findIndex((parts) => parts.some(([port]) => port === `P${letter}`));
    const [, mask, offset] = changes[group]?.find(([port]) => port === `P${letter}`) ?? [];
    return new Port(this.cpu, {
      PIN: at('PIN'),
      DDR: at('DDR'),
      PORT: at('PORT'),
      pinChange: group < 0 ? undefined : { PCIE: group, PCICR: of('PCICR'), PCIFR: of('PCIFR'), PCMSK: of(`PCMSK${group}`), pinChangeInterrupt: this.vector(`PCINT${group}`), mask, offset },
      externalInterrupts: Array.from({ length: 8 }, (_, bit) => {
        const index = interrupts.indexOf(`P${letter}${bit}`);
        return index < 0 ? null : { EICR: of(index < 4 ? 'EICRA' : 'EICRB'), EIMSK: of('EIMSK'), EIFR: of('EIFR'), index, iscOffset: (index % 4) * 2, interrupt: this.vector(`INT${index}`) };
      }),
    });
  }

  timer(n, outputs, counted) {
    const block = `TC${n}`;
    const isWide = n % 2 === 1 || n === 4; // 16 bits
    const at = (name) => this.at(block, name.replace('n', n));
    const place = (name) => (name ? [this.registers.blocks[`PORT${name[1]}`].at(`PORT${name[1]}`) * 4, +name[2]] : [0, 0]);
    const control = at('TCCRnA');
    outputs.forEach((name, i) => (this.pwm[name] ??= []).push([control, 0xc0 >> (i * 2)]));
    const [a, b, c] = [0, 1, 2].map((i) => place(outputs[i]));
    const clock = place(counted);
    const hasThird = outputs.length > 2;
    return {
      ...(n === 2 ? timer2Config : timer0Config), // for the dividers of the clock and the places of the bits
      bits: isWide ? 16 : 8,
      captureInterrupt: isWide ? this.vector(`TIMER${n}_CAPT`) : 0,
      compAInterrupt: this.vector(`TIMER${n}_COMPA`),
      compBInterrupt: this.vector(`TIMER${n}_COMPB`),
      compCInterrupt: hasThird ? this.vector(`TIMER${n}_COMPC`) : 0,
      ovfInterrupt: this.vector(`TIMER${n}_OVF`),
      TIFR: at('TIFRn'), TIMSK: at('TIMSKn'), TCNT: at('TCNTn'), TCCRA: control, TCCRB: at('TCCRnB'), TCCRC: isWide ? at('TCCRnC') : 0,
      OCRA: at('OCRnA'), OCRB: at('OCRnB'), OCRC: hasThird ? at('OCRnC') : 0, ICR: isWide ? at('ICRn') : 0,
      OCFC: hasThird ? 8 : 0, OCIEC: hasThird ? 8 : 0,
      compPortA: a[0], compPinA: a[1], compPortB: b[0], compPinB: b[1], compPortC: c[0], compPinC: c[1],
      externalClockPort: clock[0], externalClockPin: clock[1],
    };
  }

  usart(n) {
    const at = (name) => this.at(`USART${n}`, name.replace('n', n));
    const vector = (name) => this.vector(`USART${n}_${name}`, `USART_${name}`);
    return {
      rxCompleteInterrupt: vector('RX'), dataRegisterEmptyInterrupt: vector('UDRE'), txCompleteInterrupt: vector('TX'),
      UCSRA: at('UCSRnA'), UCSRB: at('UCSRnB'), UCSRC: at('UCSRnC'), UBRRL: at('UBRRn'), UBRRH: at('UBRRn') + 1, UDR: at('UDRn'),
    };
  }

  eeprom(memory) {
    return {
      readMemory: (at) => memory[at],
      writeMemory: (at, value) => (memory[at] &= value),
      eraseMemory: (at) => (memory[at] = 0xff),
    };
  }

  // ---- Pins --------------------------------------------------------------------------------

  // While the I2C unit is on, its two pins are its own, whatever DDR says. It only ever pulls them low, and PORT decides about the pull-up (ATmega328P, 14.3.2).
  isI2c({ name }) {
    return this.chip.i2c.includes(name) && (this.cpu.data[this.twi.TWCR] & TWEN) !== 0;
  }

  output({ chip }) {
    const state = chip.port.pinState(chip.bit);
    return this.isI2c(chip) ? null : state === PinState.High ? true : state === PinState.Low ? false : null;
  }

  pullUp({ chip }) {
    const state = chip.port.pinState(chip.bit);
    return state === PinState.InputPullUp || (state === PinState.High && this.isI2c(chip));
  }

  input({ chip }, level) {
    chip.port.setPin(chip.bit, level);
  }

  analog(name, volts) {
    if (name.startsWith('A')) this.adc.channelValues[+name.slice(1)] = volts;
  }

  role({ name, out, chip }) {
    const { data } = this.cpu;
    const { spi, serial } = this.chip;
    const uart = this.usarts[serial.findIndex((pins) => pins.includes(chip.name))];
    if (this.isI2c(chip)) return ROLE.i2c;
    if (spi.includes(chip.name) && data[this.spcr] & 0x40) return ROLE.spi;
    if (uart && (serial.some(([rx]) => rx === chip.name) ? uart.rxEnable : uart.txEnable)) return ROLE.uart;
    if (this.sampled.has(name)) return ROLE.adc;
    if (out === null) return this.pullUp({ chip }) ? ROLE['pull-up'] : ROLE.input;
    return this.pwm[chip.name]?.some(([register, bits]) => data[register] & bits) ? ROLE.pwm : ROLE.output;
  }

  // ---- Buses -------------------------------------------------------------------------------

  // Whether these ends of wires are at these pins of the chip.
  are(ends, pins) {
    return ends.every((end, i) => this.pin[end]?.chip.name === pins[i]);
  }

  pinFor(name) {
    return this.pins.find(pin => pin.chip.name === name)?.name;
  }

  hardI2c({ SDA, SCL }, port) {
    if (this.are([SDA, SCL], this.chip.i2c)) this.i2cPorts.push(port);
  }

  // Each byte takes nine clock periods, as it would on the wire.
  startI2c(twi) {
    let port = null;
    let path;
    const twcrWrite = this.cpu.writeHooks[this.twi.TWCR];
    this.cpu.writeHooks[this.twi.TWCR] = (value, before, ...more) => {
      if (this.logic) path = this.logic.path();
      const isDone = twcrWrite(value, before, ...more);
      if ((value ^ before) & TWEN) for (const pin of this.pins) if (this.chip.i2c.includes(pin.chip.name)) this.settle(pin);
      return isDone;
    };
    const after = (bits, done) => this.cpu.addClockEvent(done, (bits * HZ) / twi.sclFrequency);
    const trace = (value, ack) => this.logic?.i2c(...this.chip.i2c.map(pin => this.pinFor(pin)), this.nanos, 1e9 / twi.sclFrequency, value, ack, path);
    twi.eventHandler = {
      start: () => {
        trace('start');
        after(1, () => twi.completeStart());
      },
      stop: () => {
        trace('stop');
        port?.stop();
        port = null;
        after(1, () => twi.completeStop());
      },
      connectToSlave: (address, isWrite) => {
        port = this.i2cPorts.find((other) => other.address === address) ?? null;
        trace((address << 1) | !isWrite, !!port);
        port?.start(!isWrite);
        after(9, () => twi.completeConnect(!!port));
      },
      writeByte: (byte) => {
        trace(byte, !!port);
        port?.write(byte);
        this.traffic.i2c++;
        after(9, () => twi.completeWrite(!!port));
      },
      readByte: (ack) => {
        this.traffic.i2c++;
        const byte = port?.read() ?? 0xff;
        trace(byte, ack);
        after(9, () => twi.completeRead(byte));
      },
    };
  }

  hardSpi({ SCK, MOSI, MISO }, port) {
    const { spi } = this.chip;
    if (this.are([SCK, MOSI], spi)) this.spiPorts.push({ port, answers: this.are([MISO], [spi[2]]) });
  }

  startSpi(spi) {
    spi.onByte = (byte) => {
      let answer = 0;
      for (const { port, answers } of this.spiPorts) {
        const said = port.exchange(byte);
        if (answers) answer |= said;
      }
      this.logic?.spi(...this.chip.spi.map(pin => this.pinFor(pin)), 8 * HZ / spi.transferCycles, ((spi.spiMode & 1) << 1) | (spi.spiMode >> 1), byte, answer);
      this.traffic.spi++;
      this.cpu.addClockEvent(() => spi.completeTransfer(answer), spi.transferCycles);
    };
  }

  serialIn(bytes) {
    if (!this.usb.rxEnable) return; // nobody is listening, so the bytes are lost
    this.incoming.push(...bytes);
    this.pumpSerial();
  }

  pumpSerial() {
    if (this.incoming.length && this.usb.writeByte(this.incoming[0])) this.incoming.shift();
  }

  get baud() {
    return this.usb.txEnable ? this.usb.baudRate : 0;
  }

  // ---- Time --------------------------------------------------------------------------------

  get pc() {
    return this.acts && !this.fromTimer ? (this.cpu.pc * 2) >>> 0 : undefined;
  }

  get nanos() {
    return this.cpu.cycles * NS;
  }

  later(ns, fn) {
    const one = { at: this.cpu.cycles + Math.ceil(ns / NS), fn };
    this.waiting.add(one);
    this.wait(one);
  }

  wait(one) {
    this.cpu.addClockEvent(() => {
      this.waiting.delete(one);
      this.acts = false;
      one.fn();
      this.acts = true;
    }, one.at - this.cpu.cycles);
  }

  // Runs until the chip's own clock reaches `seconds`, or the host's clock reaches `deadline`.
  run(seconds, deadline) {
    const end = seconds * HZ;
    this.acts = true;
    while (this.cpu.cycles < end) {
      const { cpu } = this; // the watchdog can bring another one
      const pause = Math.min(end, cpu.cycles + 16_000);
      while (cpu.cycles < pause) {
        avrInstruction(cpu);
        cpu.tick();
      }
      if (performance.now() > deadline) break;
    }
    this.acts = false;
  }
}
