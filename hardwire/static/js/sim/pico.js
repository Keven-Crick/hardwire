// Raspberry Pi Pico and Pico 2: the pins, buses and serial ports of the chips in rp2.js.
import { GPIOPinState, USBCDC } from '../../vendor/rp2350js.js';
import { ROLE } from './bench.js';
import { Board, noRadio } from './board.js';
import { byTable, THUMB } from './calls.js';
import { RiscV, Rp2 } from './rp2.js';
import { Wireless } from './wireless.js';

const SPI = 1;
const I2C = 3;
const PLAIN = 5; // a pin that the program sets itself
const SUPPLY = 3; // the input of the ADC that measures a third of the supply, except on a board with a wireless chip
const USB_PAUSE = 50e3; // ns that the computer takes from an answer to its next question. A program may go to sleep in between
const CONNECTED = 1 << 16; // a bit of SIE_CTRL: the resistor on D+ that a computer recognises a device by
const FUNCTION_ROLE = { 1: ROLE.spi, 2: ROLE.uart, 3: ROLE.i2c, 4: ROLE.pwm, 6: ROLE.pio, 7: ROLE.pio };
const PIO2 = 8; // only on the RP2350. It is another function on the RP2040

const uses = (pins, unit) => pins.every((pin) => pin.functionSelect === unit);

// The LED that hangs on the wireless chip, for the page a pin like the others.
class Lamp {
  value = GPIOPinState.Low;
  functionSelect = PLAIN;

  addListener(changed) {
    this.changed = changed;
  }

  setInputValue() {}

  set(isOn) {
    this.value = isOn ? GPIOPinState.High : GPIOPinState.Low;
    this.changed();
  }
}

export class Pico extends Board {
  incoming = [];
  i2cPorts = [[], []]; // per unit: the ports of buses.js, each with the pins that it needs
  spiPorts = [[], []];

  // files: { wasm }, and for the RP2040 its boot ROM as { bytes }, or { error }: why there is none. The one of the RP2350 is in rp2350js.
  constructor(bench, image, { wasm, bytes, error }) {
    super();
    const { flash: flashSize } = bench;
    if (image.length > flashSize) throw new Error(`This image is ${image.length} bytes. The ${bench.name} has ${flashSize >> 20} MB of flash.`);
    this.chip = bench.kind === 'rp2350' && isRiscV(image) ? new RiscV(image) : new Rp2(wasm, bench.kind, { image, flashSize, rom: bytes });
    this.flash = this.chip.mcu.flash.subarray(0, flashSize); // the worker keeps it when the board restarts
    this.noRom = `This firmware calls the boot ROM of the RP2040, and Hardwire couldn’t get it: ${error}`;
    const mcu = (this.mcu = this.chip.mcu);
    this.clock = mcu.clock;
    // It warns about much that does no harm. What it calls an error, such as reading from an odd address, stops a real chip too.
    mcu.logger = { debug() {}, info() {}, warn() {}, error: (part, text) => (this.fault = `The emulator stopped: ${text}.`) };

    const lamp = new Lamp();
    // Which GPIO a pin is. Some boards have names of their own for them.
    this.numbers = new Map(bench.pins.map((name, i) => [name, bench.numbers?.[i] ?? (name.startsWith('GP') ? +name.slice(2) : NaN)]));
    this.setPins(bench, (i) => mcu.gpio[this.number(bench.pins[i])] ?? lamp);
    for (const pin of this.pins) {
      // At first rp2350js believes that a pin has no pull-down, although its pad says so. It would keep quiet if the first thing that a program does is to switch that off.
      pin.chip.checkForUpdates?.();
      pin.chip.addListener(() => this.settle(pin));
      this.settle(pin);
    }

    const print = (byte) => {
      this.serialOut.push(byte);
      this.traffic.uart++;
    };
    mcu.uart[0].onByte = byte => {
      this.logic?.uart(this.pins.find(p => p.chip.functionSelect === 2 && this.number(p.name) % 4 === 0)?.name, byte, this.baud);
      print(byte);
    };
    this.plugIn(mcu.usbCtrl, print);
    this.serialAlarm = this.alarm(() => this.pumpSerial());
    mcu.i2c.forEach((unit, i) => this.startI2c(unit, this.i2cPorts[i]));
    mcu.spi.forEach((unit, i) => this.startSpi(unit, this.spiPorts[i]));

    if (bench.wireless) this.addWireless(bench.wireless, lamp);
    else mcu.adc.channelValues[SUPPLY] = Math.round((5 / 3 / 3.3) * 4095);

    mcu.adc.channelValues[4] = 876; // the chip's own sensor at 27 degrees C
    const names = [26, 27, 28, 29].map((n) => [...this.numbers].find(([, number]) => number === n)?.[0]);
    const convert = mcu.adc.onADCRead;
    mcu.adc.onADCRead = (channel) => {
      if (names[channel]) this.sample(names[channel]);
      convert(channel);
    };
  }

  number(name) {
    return this.numbers.get(name) ?? NaN;
  }

  alarm(fire) {
    return this.clock.createAlarm({ fire });
  }

  // The computer at the other end of the USB cable. It asks a device that connects what it is, also when it does so again: after a restart, or because the
  // program has become a keyboard too.
  plugIn(port, print) {
    const usb = (this.usb = new USBCDC(port));
    usb.onDeviceConnected = () => (this.usbReady = true);
    usb.onSerialData = (bytes, count) => {
      for (let i = 0; i < count; i++) print(bytes[i]);
    };
    let question = null;
    const ask = port.sendSetupPacket.bind(port);
    const alarm = this.alarm(() => ask(question));
    port.sendSetupPacket = (packet) => {
      question = packet;
      alarm.schedule(USB_PAUSE);
    };
    const { onResetReceived } = port;
    port.onResetReceived = () => {
      Object.assign(usb, { initialized: false, descriptorsSize: 0, descriptorsCount: 0, inEndpoint: -1, outEndpoint: -1, pendingOutReadSize: 0 });
      onResetReceived();
    };
    const written = port.hostSieCtrlWritten.bind(port);
    port.hostSieCtrlWritten = (before, now) => {
      written(before, now);
      if ((before ^ now) & CONNECTED) this.usbReady = false;
      if (now & ~before & CONNECTED) port.resetDevice();
    };
  }

  // Four pins lead to the wireless chip.
  addWireless({ power, data, select, clock }, lamp) {
    const { gpio } = this.mcu;
    const isHigh = (pin) => gpio[pin].value === GPIOPinState.High;
    const chip = new Wireless({
      say: (level) => gpio[data].setInputValue(level),
      onLed: (isOn) => lamp.set(isOn),
      onRadio: () => (this.fault ??= noRadio(this.bench.name)),
    });
    gpio[power].addListener(() => chip.power(isHigh(power)));
    gpio[select].addListener(() => chip.select(!isHigh(select)));
    gpio[clock].addListener(() => isHigh(clock) && chip.tick(isHigh(data)));
  }

  // ---- Pins --------------------------------------------------------------------------------

  output({ chip }) {
    const { value } = chip;
    return value === GPIOPinState.High ? true : value === GPIOPinState.Low ? false : null;
  }

  pullUp({ chip }) {
    return chip.value === GPIOPinState.InputPullUp;
  }

  pullDown({ chip }) {
    return chip.value === GPIOPinState.InputPullDown;
  }

  input({ chip }, level) {
    chip.setInputValue(level);
  }

  analog(name, volts) {
    const channel = this.number(name) - 26;
    if (channel >= 0) this.mcu.adc.channelValues[channel] = Math.round((Math.min(Math.max(volts, 0), 3.3) / 3.3) * 4095);
  }

  role({ name, out, chip }) {
    if (this.sampled.has(name)) return ROLE.adc;
    const role = chip.functionSelect === PIO2 && !chip.isRp2040 ? ROLE.pio : FUNCTION_ROLE[chip.functionSelect];
    if (role !== undefined) return role;
    if (out !== null) return ROLE.output;
    return chip.pullupEnabled ? ROLE['pull-up'] : chip.pulldownEnabled ? ROLE['pull-down'] : ROLE.input;
  }

  // ---- Buses -------------------------------------------------------------------------------

  // Pins 0-3 and every fourth pair after that belong to I2C0 and I2C1 in turn. The even one is data.
  hardI2c({ SDA, SCL }, port) {
    const [data, clock] = [this.number(SDA), this.number(SCL)];
    const unit = (data >> 1) & 1;
    if (data % 2 === 0 && clock % 2 === 1 && unit === ((clock >> 1) & 1)) this.i2cPorts[unit].push({ port, pins: [this.pin[SDA].chip, this.pin[SCL].chip] });
  }

  // Each byte takes nine clock periods, as it would on the wire.
  startI2c(unit, ports) {
    let port = null;
    let done = null;
    // For the logic analyzer: whose doing each word in the FIFO is, the latest last, and the one on the wire. The program may be somewhere else when its turn comes.
    const paths = [];
    let path;
    const { txFIFO } = unit, push = txFIFO.push.bind(txFIFO);
    txFIFO.push = (word) => {
      if (paths.push(this.logic?.path()) > 17) paths.shift(); // 16 wait at most
      push(word);
    };
    const alarm = this.alarm(() => done());
    const after = (bits, next) => {
      done = next;
      alarm.schedule((bits * (unit.sclLowPeriod + unit.sclHighPeriod) * 1e9) / this.mcu.clkSys);
    };
    const trace = (value, ack) => {
      if (!this.logic) return;
      const index = this.mcu.i2c.indexOf(unit);
      const end = parity => this.pins.find(p => p.chip.functionSelect === I2C && this.number(p.name) % 4 === index * 2 + parity)?.name;
      this.logic.i2c(end(0), end(1), this.nanos, (unit.sclLowPeriod + unit.sclHighPeriod) * 1e9 / this.mcu.clkSys, value, ack, path);
    };
    unit.onStart = () => {
      path = paths.at(-txFIFO.itemCount);
      trace('start');
      after(1, () => unit.completeStart());
    };
    unit.onStop = () => {
      trace('stop');
      port?.stop();
      port = null;
      after(1, () => unit.completeStop());
    };
    unit.onConnect = (address, mode) => {
      port = ports.find((p) => p.port.address === address && uses(p.pins, I2C))?.port ?? null;
      trace((address << 1) | (mode === 1), !!port);
      port?.start(mode === 1);
      after(9, () => unit.completeConnect(!!port));
    };
    unit.onWriteByte = (byte) => {
      path = paths.at(-txFIFO.itemCount - 1); // it has left the FIFO
      trace(byte, !!port);
      port.write(byte);
      this.traffic.i2c++;
      after(9, () => unit.completeWrite(true));
    };
    unit.onReadByte = (ack) => {
      path = paths.at(-txFIFO.itemCount - 1);
      this.traffic.i2c++;
      const byte = port.read();
      trace(byte, ack);
      after(9, () => unit.completeRead(byte));
    };
  }

  // Eight pins belong to SPI0, the next eight to SPI1, and so on. Of every four, the first receives, the third is clock, the fourth sends.
  hardSpi({ SCK, MOSI, MISO }, port) {
    const [c, d, q] = [SCK, MOSI, MISO].map((name) => this.number(name));
    const unit = (c >> 3) & 1;
    if (c % 4 !== 2 || d % 4 !== 3 || unit !== ((d >> 3) & 1)) return;
    const answers = q % 4 === 0 && unit === ((q >> 3) & 1) ? [this.pin[MISO].chip] : null;
    this.spiPorts[unit].push({ port, pins: [this.pin[SCK].chip, this.pin[MOSI].chip], answers });
  }

  startSpi(unit, ports) {
    let answer = 0;
    const alarm = this.alarm(() => unit.completeTransmit(answer));
    const trace = (value, reply, bits) => {
      const index = this.mcu.spi.indexOf(unit);
      const end = role => this.pins.find(p => p.chip.functionSelect === SPI && ((this.number(p.name) >> 3) & 1) === index && this.number(p.name) % 4 === role)?.name;
      this.logic.spi(end(2), end(3), end(0), unit.clockFrequency || 1e6, unit.spiMode, value, reply, bits);
    };
    unit.onTransmit = (value) => {
      const bits = unit.dataBits;
      answer = 0;
      for (const { port, pins, answers } of ports) {
        if (!uses(pins, SPI)) continue;
        const said = port.exchange(value, bits);
        if (answers && uses(answers, SPI)) answer |= said;
      }
      if (this.logic) trace(value, answer, bits);
      this.traffic.spi++;
      alarm.schedule((bits * 1e9) / (unit.clockFrequency || 1e6));
    };
    unit.mayAnswer = () => ports.some(({ port, pins, answers }) => answers && port.speaks && uses(pins, SPI) && uses(answers, SPI));
    unit.onBlock = (bytes) => {
      for (const { port, pins } of ports) if (uses(pins, SPI)) port.block(bytes);
      if (this.logic) trace(bytes);
      this.traffic.spi += bytes.length;
    };
  }

  hardI2s({ BCLK, WS, DATA }, { record, wire }) {
    const [clock, ws, data] = [BCLK, WS, DATA].map((name) => this.pin[name]);
    if (clock?.chip && ws?.chip && data?.chip) this.chip.units.machines.sounds.push({ clock, ws, data, wire, ...(record && { drive: (level) => this.drive(DATA, level) }) });
  }

  serialIn(bytes) {
    if (this.usbReady) {
      for (const byte of bytes) this.usb.sendSerialByte(byte);
      return;
    }
    const idle = !this.incoming.length;
    this.incoming.push(...bytes);
    if (idle) this.pumpSerial();
  }

  // One byte per ten bit times, as on the wire.
  pumpSerial() {
    const uart = this.mcu.uart[0];
    if (!this.incoming.length) return;
    if (!uart.enabled) {
      this.incoming.length = 0;
      return;
    }
    uart.feedByte(this.incoming.shift());
    this.serialAlarm.schedule(1e10 / uart.baudRate);
  }

  get baud() {
    const uart = this.mcu.uart[0];
    return uart.enabled ? uart.baudRate : 0;
  }

  // ---- Time --------------------------------------------------------------------------------

  get pc() {
    if (this.chip.units.inUnits || !this.chip.acts) return undefined;
    return this.chip instanceof Rp2 ? this.chip.core.get(this.chip.asking, 15) >>> 0 : this.mcu.core[this.mcu.currentCore ?? 0].pc >>> 0;
  }

  // As in esp32.js. The RISC-V processors of an RP2350 have no part in this.
  follow(table) {
    const calls = table && this.chip instanceof Rp2 && byTable(this.chip, table, THUMB);
    return calls ? () => calls(this.chip.asking) : undefined;
  }

  get nanos() {
    return this.clock.nanos;
  }

  get hz() {
    return this.mcu.clkSys;
  }

  later(ns, fn) {
    this.alarm(fn).schedule(ns);
  }

  // Runs until the chip's own clock reaches `seconds`, or the host's clock reaches `deadline`.
  run(seconds, deadline) {
    this.chip.run(seconds * 1e9, deadline);
    this.chip.units.machines.catchUp(); // somebody will look at the pins now
    const { halted } = this.chip;
    if (halted) this.fault ??= halted.noRom ? this.noRom : (halted.crash ?? `The firmware stopped at a breakpoint (bkpt ${halted.breakpoint}). The Pico SDK does this after a panic.`);
  }
}

// The RP2350 has Arm and RISC-V processors. The image says which it is for, in a block that begins with 0xffffded3 somewhere in its first 4 KB.
function isRiscV(image) {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  for (let at = 0; at + 8 <= Math.min(4096, image.length); at += 4) {
    if (view.getUint32(at, true) !== 0xffffded3) continue;
    const item = view.getUint32(at + 4, true);
    return (item & 0xff) === 0x42 && ((item >> 24) & 7) === 1;
  }
  return false;
}
