// The boards that run in the browser, the parts that can be emulated, and what is on the bench when a chat has no
// wiring.json. The names of parts, pins and settings are those of a wiring plan, see parts.json. Data only, and it imports nothing: the
// emulator's worker loads this file, and Firefox can't load a JSON module in a worker.

// Pin roles, in the order the emulators report them.
export const ROLES = ['input', 'pull-up', 'pull-down', 'output', 'pwm', 'adc', 'i2c', 'spi', 'uart', 'pio', 'i2s'];
export const ROLE = Object.fromEntries(ROLES.map((name, i) => [name, i]));

const climate = {
  kind: 'input',
  name: 'Climate',
  inputs: {
    temperature: { name: 'Temperature', min: -40, max: 85, step: 0.5, start: 22.5, unit: '°C' },
    humidity: { name: 'Humidity', min: 0, max: 100, step: 1, start: 45, unit: '%' },
    pressure: { name: 'Pressure', min: 870, max: 1085, step: 1, start: 1013, unit: 'hPa' },
  },
};
const byHand = { kind: 'input', name: 'Module', about: 'Hardwire does not know this part. What its outputs give can be set by hand, with simulate' };
const volts = (name) => ({ name, min: 0, max: 5, step: 0.01, start: 1, unit: 'V' });
const microphone = { kind: 'input', name: 'Microphone', min: 0, max: 100, step: 1, start: 0, unit: '%', about: 'hears a test tone of 440 Hz, as loud as its value says' };
const keyboard = {
  kind: 'keyboard',
  name: 'Keyboard',
  start: [],
  about: 'Use simulate: press keyboard.<key> or keyboard.shift+a, set keyboard to a chord or "" to release, or set keyboard.type to text',
};

// kind says what the page shows: a screen, a lamp, a button, or a slider for an input. It doesn't show a chip. A sensor that measures several things has
// `inputs`, and an agent sets one of them as air.humidity. about: what else an agent has to know. stays: a switch stays where you have left it, and an e-paper keeps its picture without power.
export const PART_TYPES = {
  ssd1306: { kind: 'screen', name: 'OLED' },
  sh1106: { kind: 'screen', name: 'OLED' },
  st7735: { kind: 'screen', name: 'TFT' },
  'st7735-large': { kind: 'screen', name: 'TFT' },
  st7789: { kind: 'screen', name: 'TFT' },
  ili9341: { kind: 'screen', name: 'TFT' },
  ili9342c: { kind: 'screen', name: 'TFT' },
  gc9a01: { kind: 'screen', name: 'Round TFT' },
  'gc9a01-touch': { kind: 'screen', name: 'Round TFT' },
  gc9107: { kind: 'screen', name: 'TFT' },
  rm690b0: { kind: 'screen', name: 'AMOLED' },
  co5300: { kind: 'screen', name: 'AMOLED' },
  st77916: { kind: 'screen', name: 'TFT' },
  st77922: { kind: 'screen', name: 'TFT' },
  ssd1680: { kind: 'screen', name: 'E-paper', stays: true },
  ssd1681: { kind: 'screen', name: 'E-paper', stays: true },
  lcd1602: { kind: 'screen', name: 'Character LCD' },
  'lcd1602-i2c': { kind: 'screen', name: 'Character LCD' },
  lcd2004: { kind: 'screen', name: 'Character LCD' },
  'lcd2004-i2c': { kind: 'screen', name: 'Character LCD' },
  '7seg-1': { kind: 'screen', name: '7-segment digit' },
  '7seg-4': { kind: 'screen', name: '7-segment digits' },
  tm1637: { kind: 'screen', name: 'Clock display' },
  'neopixel-ring': { kind: 'lamp', name: 'NeoPixel ring' },
  'neopixel-strip': { kind: 'lamp', name: 'NeoPixel strip' },
  'neopixel-matrix': { kind: 'lamp', name: 'NeoPixel matrix' },
  led: { kind: 'lamp', name: 'LED' },
  'rgb-led': { kind: 'lamp', name: 'RGB LED' },
  relay: { kind: 'lamp', name: 'Relay' },
  sg90: { kind: 'lamp', name: 'SG90 micro servo' },
  drv8833: { kind: 'lamp', name: 'DRV8833' },
  'dc-motor': { kind: 'lamp', name: 'DC motor' },
  buzzer: { kind: 'lamp', name: 'Buzzer' },
  button: { kind: 'button', name: 'Button' },
  switch: { kind: 'button', name: 'Switch', stays: true },
  'cardputer-keyboard': keyboard,
  'tca8418-keyboard': keyboard,
  potentiometer: { kind: 'input', name: 'Knob', min: 0, max: 100, step: 1, start: 50, unit: '%' },
  'light-sensor': { kind: 'input', name: 'Light', min: 0, max: 100, step: 1, start: 60, unit: '%' },
  tmp36: { kind: 'input', name: 'Temperature', min: -40, max: 125, step: 0.5, start: 22.5, unit: '°C' },
  'soil-moisture': { kind: 'input', name: 'Soil moisture', min: 0, max: 100, step: 1, start: 60, unit: '%', about: '0 % is dry air, 100 % is water' },
  bme280: climate,
  'bme280-6pin': climate,
  bmp280: {
    kind: 'input',
    name: 'Climate',
    inputs: {
      temperature: { name: 'Temperature', min: -40, max: 85, step: 0.5, start: 22.5, unit: '°C' },
      pressure: { name: 'Pressure', min: 300, max: 1100, step: 1, start: 1013, unit: 'hPa' },
    },
  },
  sht40: {
    kind: 'input',
    name: 'Climate',
    inputs: {
      temperature: { name: 'Temperature', min: -40, max: 125, step: 0.5, start: 22.5, unit: '°C' },
      humidity: { name: 'Humidity', min: 0, max: 100, step: 1, start: 45, unit: '%' },
      noise: { name: 'Noise scale', min: 0, max: 10, step: 0.1, start: 1, unit: '×' },
    },
  },
  mpu6050: {
    kind: 'input',
    name: 'Motion',
    inputs: {
      roll: { name: 'Tilt sideways', min: -180, max: 180, step: 1, start: 0, unit: '°' },
      pitch: { name: 'Tilt forwards', min: -90, max: 90, step: 1, start: 0, unit: '°' },
      turning: { name: 'Turning', min: -250, max: 250, step: 5, start: 0, unit: '°/s' },
    },
  },
  ads1115: { kind: 'input', name: 'Voltages', inputs: { A0: volts('A0'), A1: volts('A1'), A2: volts('A2'), A3: volts('A3') } },
  vl53l0x: {
    kind: 'input',
    name: 'Distance',
    inputs: {
      distance: { name: 'Distance', min: 30, max: 1400, step: 1, start: 250, unit: 'mm' },
      offset: { name: 'Offset', min: -50, max: 50, step: 1, start: 0, unit: 'mm' },
      noise: { name: 'Noise scale', min: 0, max: 10, step: 0.1, start: 1, unit: '×' },
    },
  },
  hcsr04: {
    kind: 'input',
    name: 'Distance',
    inputs: {
      distance: { name: 'Distance', min: 0, max: 5000, step: 1, start: 250, unit: 'mm' },
      offset: { name: 'Offset', min: -50, max: 50, step: 1, start: 0, unit: 'mm' },
      noise: { name: 'Noise scale', min: 0, max: 10, step: 0.1, start: 1, unit: '×' },
      temperature: { name: 'Air temperature', min: -10, max: 50, step: 0.5, start: 20, unit: '°C' },
    },
  },
  max98357a: { kind: 'lamp', name: 'Loudspeaker' },
  inmp441: microphone,
  'pdm-mic': microphone,
  'i2c-switches': { kind: 'chip', name: 'Chip' },
  module: byHand,
  chip: byHand,
  resistor: { kind: 'chip', name: 'Resistor' },
};

// ---- Boards --------------------------------------------------------------------------------

const [KB, MB] = [0x400, 0x100000];
const range = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);

// One of everything, so that most example programs just work. Displays are `quiet`: they appear once the program talks to them.
const bench = (at) => [
  { id: 'oled', type: 'ssd1306', size: '128x64', color: 'white', address: '0x3C', quiet: true, pins: { SDA: at.sda, SCL: at.scl } },
  { id: 'lcd', type: 'lcd1602-i2c', size: '16x2', color: 'blue', address: '0x27', quiet: true, pins: { SDA: at.sda, SCL: at.scl } },
  { id: 'tft', type: 'st7789', size: '240x240', quiet: true, pins: at.tft },
  { id: 'clock', type: 'tm1637', color: 'red', quiet: true, pins: { CLK: at.clk, DIO: at.dio } },
  { id: 'ring', type: 'neopixel-ring', count: 16, pins: { DIN: at.ring } },
  { id: 'led', type: 'led', color: 'yellow', pins: { A: at.led, C: 'GND' } },
  { id: 'a', type: 'button', pins: { 1: at.a, 2: 'GND' } },
  { id: 'b', type: 'button', pins: { 1: at.b, 2: 'GND' } },
  { id: 'knob', type: 'potentiometer', pins: { OUT: at.knob } },
  { id: 'temp', type: 'tmp36', pins: { OUT: at.temp } },
];

// A demo is an image and the plan of what is wired up for it, perhaps that of another board with the same pins.
const demo = (title, file, plan = file.split('.')[0]) => ({ title, name: file, url: `/static/firmware/${file}`, plan: `/static/benches/${plan}.json` });

// ports: the names that the chip has for these pins.
const avr = { kind: 'avr', volts: 5, files: ['.hex', '.bin', '.elf'], led: 'D13' };
const atmega328 = {
  ...avr,
  chip: 'ATmega328P',
  flash: 32 * KB,
  engine: { registers: '/api/registers/atmega328p' },
  pins: [...range('D', 0, 13), ...range('A', 0, 5)],
  ports: [...range('PD', 0, 7), ...range('PB', 0, 5), ...range('PC', 0, 5)],
  parts: bench({
    sda: 'A4', scl: 'A5', clk: 'D4', dio: 'D5', ring: 'D6', led: 'D9', a: 'D2', b: 'D3', knob: 'A0', temp: 'A1',
    tft: { SCK: 'D13', MOSI: 'D11', CS: 'D10', DC: 'D8', RST: 'D7' },
  }),
  demos: [demo('OLED, LED ring and controls', 'uno-bench.hex'), demo('Character LCDs, clock and buzzer', 'uno-displays.hex')],
};

const down = (prefix, from, to) => range(prefix, to, from).reverse();
const atmega2560 = {
  ...avr,
  chip: 'ATmega2560',
  flash: 256 * KB,
  engine: { registers: '/api/registers/atmega2560' },
  pins: [...range('D', 0, 53), ...range('A', 0, 15)],
  ports: [
    'PE0', 'PE1', 'PE4', 'PE5', 'PG5', 'PE3', ...range('PH', 3, 6), ...range('PB', 4, 7), 'PJ1', 'PJ0', 'PH1', 'PH0', ...down('PD', 3, 0),
    ...range('PA', 0, 7), ...down('PC', 7, 0), 'PD7', ...down('PG', 2, 0), ...down('PL', 7, 0), ...down('PB', 3, 0), ...range('PF', 0, 7), ...range('PK', 0, 7),
  ],
  parts: bench({
    sda: 'D20', scl: 'D21', clk: 'D4', dio: 'D5', ring: 'D6', led: 'D9', a: 'D2', b: 'D3', knob: 'A0', temp: 'A1',
    tft: { SCK: 'D52', MOSI: 'D51', CS: 'D53', DC: 'D8', RST: 'D7' },
  }),
  demos: [demo('OLED, LED ring and controls', 'mega-bench.hex')],
};

const face = (board) => demo('A face that looks at you', `${board}-face.bin`);

// An ESP32 chip runs its real boot ROM. model: which one, see esp32/chips.js. engine: what it needs besides the program, by address on the server.
// serial: which of its serial ports a computer is connected to. A chip that nobody has said the board of has both.
const esp32 = (model, core) => ({
  kind: 'esp32',
  model,
  chip: model.toUpperCase(),
  volts: 3.3,
  files: ['.bin'],
  engine: { wasm: `/static/js/sim/${core}.wasm`, rom: `/static/vendor/rom/${model}.bin`, registers: `/api/registers/${model}` },
  serial: ['UART0', 'USB_DEVICE'],
  same: {},
  demos: [face(model)],
});

// One of everything that fits on the few pins of a small board. Nothing is on the pin for MISO: Arduino's SPI.begin() takes it away from everybody else, even if no part needs it.
const small = (at) => [
  { id: 'tft', type: 'st7789', size: '240x240', quiet: true, pins: at.tft },
  { id: 'oled', type: 'ssd1306', size: '128x64', color: 'white', address: '0x3C', quiet: true, pins: { SDA: at.sda, SCL: at.scl } },
  { id: 'lcd', type: 'lcd1602-i2c', size: '16x2', color: 'blue', address: '0x27', quiet: true, pins: { SDA: at.sda, SCL: at.scl } },
  { id: 'ring', type: 'neopixel-ring', count: 16, pins: { DIN: at.ring } },
  { id: 'a', type: 'button', pins: { 1: at.a, 2: 'GND' } },
  { id: 'b', type: 'button', pins: { 1: at.b, 2: 'GND' } },
  { id: 'knob', type: 'potentiometer', pins: { OUT: at.knob } },
];

// The real boards are printed with bare numbers.
const printed = (numbers) => Object.fromEntries(numbers.map((n) => [n, `GPIO${n}`]));

const c3 = {
  ...esp32('esp32-c3', 'rv32'),
  same: printed([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 18, 19, 20, 21]),
  pins: [...range('GPIO', 0, 10), ...range('GPIO', 18, 21)],
  parts: [
    ...small({ tft: { SCK: 'GPIO4', MOSI: 'GPIO6', CS: 'GPIO7', DC: 'GPIO2', RST: 'VCC' }, sda: 'GPIO8', scl: 'GPIO9', ring: 'GPIO10', a: 'GPIO1', b: 'GPIO3', knob: 'GPIO0' }),
    { id: 'tof', type: 'vl53l0x', address: '0x29', pins: { SDA: 'GPIO8', SCL: 'GPIO9' } },
  ],
};

const c3Devkit = {
  ...c3,
  type: 'esp32-c3-devkitm-1',
  print: 'C3',
  usb: 'right',
  top: ['GND', '21', '20', 'GND', '9', '8', 'GND', '7', '6', '5', '4', 'GND', '18', '19', 'GND'],
  bottom: ['GND', '3V3', '3V3', '2', '3', 'GND', 'RST', 'GND', '0', '1', '10', 'GND', '5V', '5V', 'GND'],
};

const C6_PINS = [...range('GPIO', 0, 13), ...range('GPIO', 15, 23)]; // GPIO24 to 30 belong to the flash
const c6 = {
  ...esp32('esp32-c6', 'rv32'),
  same: { ...printed(C6_PINS.map((name) => +name.slice(4))), TX: 'GPIO16', RX: 'GPIO17' },
  pins: C6_PINS,
};

const c6Devkit = {
  ...c6,
  type: 'esp32-c6-devkitc-1',
  parts: bench({
    sda: 'GPIO23', scl: 'GPIO22', clk: 'GPIO11', dio: 'GPIO15', ring: 'GPIO10', led: 'GPIO4', a: 'GPIO2', b: 'GPIO3', knob: 'GPIO0', temp: 'GPIO1',
    tft: { SCK: 'GPIO21', MOSI: 'GPIO19', CS: 'GPIO18', DC: 'GPIO7', RST: 'VCC' },
  }),
  print: 'C6',
  usb: 'right',
  top: ['GND', 'TX', 'RX', '15', '23', '22', '21', '20', '19', '18', '9', 'GND', '13', '12', 'GND', 'NC'],
  bottom: ['3V3', 'RST', '4', '5', '6', '7', '0', '1', '8', '10', '11', '2', '3', '5V', 'GND', 'NC'],
};

// The first ESP32. GPIO6 to 11 belong to the flash.
const first = {
  ...esp32('esp32', 'xtensa'),
  serial: ['UART0'],
  pins: [...range('GPIO', 0, 5), ...range('GPIO', 12, 19), ...range('GPIO', 21, 23), ...range('GPIO', 25, 27), ...range('GPIO', 32, 36), 'GPIO39'],
};
const firstDevkit = {
  ...first,
  type: 'esp32-devkitc',
  same: { ...printed(first.pins.map((name) => +name.slice(4))), TX: 'GPIO1', RX: 'GPIO3', VP: 'GPIO36', VN: 'GPIO39' },
  parts: bench({
    sda: 'GPIO21', scl: 'GPIO22', clk: 'GPIO25', dio: 'GPIO26', ring: 'GPIO4', led: 'GPIO2', a: 'GPIO32', b: 'GPIO33', knob: 'GPIO34', temp: 'GPIO35',
    tft: { SCK: 'GPIO18', MOSI: 'GPIO23', CS: 'GPIO5', DC: 'GPIO16', RST: 'VCC' },
  }),
  print: 'ESP32',
  usb: 'right',
  top: ['GND', '23', '22', 'TX', 'RX', '21', 'GND', '19', '18', '5', '17', '16', '4', '0', '2', '15', '8', '7', '6'],
  bottom: ['3V3', 'EN', 'VP', 'VN', '34', '35', '32', '33', '25', '26', '27', '14', '12', 'GND', '13', '9', '10', '11', '5V'],
};

const S3_PINS = [...range('GPIO', 0, 21), ...range('GPIO', 35, 48)]; // GPIO26 to 34 belong to the memory
const s3 = {
  ...esp32('esp32-s3', 'xtensa'),
  same: { ...printed(S3_PINS.map((name) => +name.slice(4))), TX: 'GPIO43', RX: 'GPIO44' },
  pins: S3_PINS,
};

const s3Devkit = {
  ...s3,
  type: 'esp32-s3-devkitc-1',
  demos: [...s3.demos, demo('A face that repeats what you say', 'esp32-s3-parrot.bin')],
  flash: 8 * MB, // the one with the module N8R8
  psram: { size: 8 * MB, lines: 8 },
  parts: bench({
    sda: 'GPIO8', scl: 'GPIO9', clk: 'GPIO15', dio: 'GPIO16', ring: 'GPIO21', led: 'GPIO4', a: 'GPIO5', b: 'GPIO6', knob: 'GPIO1', temp: 'GPIO2',
    tft: { SCK: 'GPIO12', MOSI: 'GPIO11', CS: 'GPIO10', DC: 'GPIO14', RST: 'VCC' },
  }),
  print: 'S3',
  usb: 'right',
  top: ['GND', 'TX', 'RX', '1', '2', '42', '41', '40', '39', '38', '37', '36', '35', '0', '45', '48', '47', '21', '20', '19', 'GND', 'GND'],
  bottom: ['3V3', '3V3', 'RST', '4', '5', '6', '7', '15', '16', '17', '18', '8', '3', '46', '9', '10', '11', '12', '13', '14', '5V', 'GND'],
};

// A board with a display and more of its own, see own-parts.js.
const s3Complete = { ...s3, pins: [...range('GPIO', 0, 21), ...range('GPIO', 26, 48)], serial: ['USB_DEVICE'], flash: 16 * MB, parts: [], demos: [], usb: 'left' };

// Pico and Pico 2 have the same pins in the same places.
const pico = {
  volts: 3.3,
  files: ['.uf2', '.elf'],
  engine: { wasm: '/static/js/sim/arm.wasm' },
  pins: range('GP', 0, 28),
  led: 'GP25',
  parts: bench({
    sda: 'GP4', scl: 'GP5', clk: 'GP6', dio: 'GP7', ring: 'GP2', led: 'GP3', a: 'GP14', b: 'GP15', knob: 'GP26', temp: 'GP27',
    tft: { SCK: 'GP10', MOSI: 'GP11', CS: 'GP9', DC: 'GP8', RST: 'GP12' },
  }),
  usb: 'right',
  top: ['GP15', 'GP14', 'GND', 'GP13', 'GP12', 'GP11', 'GP10', 'GND', 'GP9', 'GP8', 'GP7', 'GP6', 'GND', 'GP5', 'GP4', 'GP3', 'GP2', 'GND', 'GP1', 'GP0'],
  bottom: ['GP16', 'GP17', 'GND', 'GP18', 'GP19', 'GP20', 'GP21', 'GND', 'GP22', 'RUN', 'GP26', 'GP27', 'AGND', 'GP28', 'VREF', '3V3', 'EN', 'GND', 'VSYS', 'VBUS'],
  same: {},
};
const rp2040 = {
  ...pico,
  kind: 'rp2040',
  chip: 'RP2040',
  base: 0x10000000,
  flash: 2 * MB,
  families: [0xe48bff56],
  demos: [demo('TFT in 3D, LED ring and controls', 'pico-bench.uf2'), demo('Large TFT and 7-segment digits', 'pico-displays.uf2'), demo('Face that looks at your finger', 'pico-face.uf2'), demo('Weather station on e-paper', 'pico-weather.uf2'), demo('Parrot that repeats what it hears', 'pico-parrot.uf2')],
};
const rp2350 = {
  ...pico,
  kind: 'rp2350',
  chip: 'RP2350',
  base: 0x10000000,
  flash: 4 * MB,
  families: [0xe48bff59, 0xe48bff5a, 0xe48bff5b], // Arm, RISC-V, Arm without the secure state
  demos: [demo('TFT in 3D, LED ring and controls', 'pico2-bench.uf2', 'pico-bench')],
};

// The W boards have a wireless chip on four pins, and their LED hangs on it.
const wireless = {
  wireless: { power: 23, data: 24, select: 25, clock: 29 },
  pins: [...range('GP', 0, 22), ...range('GP', 26, 28), 'LED'],
  led: 'LED',
};

// What boards of one family have in common, whatever chip is on them.
const xiao = {
  led: null,
  parts: small({ tft: { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D6', RST: 'VCC' }, sda: 'D4', scl: 'D5', ring: 'D7', a: 'D2', b: 'D0', knob: 'D1' }),
  demos: [],
  print: 'XIAO',
  usb: 'left',
  same: {},
  top: ['5V', 'GND', '3V3', 'D10', 'D9', 'D8', 'D7'],
  bottom: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
};
const feather = {
  led: null,
  parts: small({ tft: { SCK: 'SCK', MOSI: 'MOSI', CS: 'D10', DC: 'D9', RST: 'VCC' }, sda: 'SDA', scl: 'SCL', ring: 'D6', a: 'D11', b: 'D12', knob: 'A0' }),
  demos: [],
  print: 'FEATHER',
  usb: 'left',
  same: {},
  top: ['', '', '', '', 'BAT', 'EN', 'USB', 'D13', 'D12', 'D11', 'D10', 'D9', 'D6', 'D5', 'SCL', 'SDA'],
};

// top and bottom are the header rows of the real board seen from above, left to right, with the USB socket where
// `usb` says. end is a header with two columns at the other end, from above. Names that aren't in `pins` are power or not simulated. An empty name is a gap.
// type: what it is called in a wiring plan, if that isn't its name here. A chip that nobody has said the board of stands for its DevKit.
// flash: how large it is, in bytes, if not 4 MB. base: its first address, if not 0. psram: { size, lines }, if there is one.
// families: of the .uf2 files that the chip takes.
export const BENCHES = {
  uno: {
    ...atmega328,
    name: 'Arduino Uno',
    print: 'UNO',
    usb: 'left',
    top: ['SCL', 'SDA', 'AREF', 'GND', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8', '', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'D1', 'D0'],
    bottom: ['', '', '', '', '', 'IOREF', 'RST', '3V3', '5V', 'GND', 'GND', 'VIN', '', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
    same: { SCL: 'A5', SDA: 'A4' }, // two holes for one pin
  },
  mega: {
    ...atmega2560,
    name: 'Arduino Mega 2560',
    print: 'MEGA',
    usb: 'left',
    top: ['SCL', 'SDA', 'AREF', 'GND', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8', '', ...down('D', 7, 0), '', ...range('D', 14, 21)],
    bottom: ['', '', '', '', '', 'IOREF', 'RST', '3V3', '5V', 'GND', 'GND', 'VIN', '', ...range('A', 0, 7), '', ...range('A', 8, 15)],
    end: [['5V', '5V'], ...Array.from({ length: 16 }, (_, i) => [`D${22 + 2 * i}`, `D${23 + 2 * i}`]), ['GND', 'GND']],
    same: { SCL: 'D21', SDA: 'D20' },
  },
  nano: {
    ...atmega328,
    name: 'Arduino Nano',
    print: 'NANO',
    usb: 'left',
    top: ['D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'GND', 'RST', 'D0', 'D1'],
    bottom: ['D13', '3V3', 'AREF', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', '5V', 'RST', 'GND', 'VIN'],
    same: {},
  },
  pico: { ...rp2040, name: 'Raspberry Pi Pico', print: 'PICO' },
  'pico-w': { ...rp2040, ...wireless, name: 'Raspberry Pi Pico W', print: 'PICO' },
  pico2: { ...rp2350, name: 'Raspberry Pi Pico 2', print: 'PICO' },
  'pico2-w': { ...rp2350, ...wireless, name: 'Raspberry Pi Pico 2 W', print: 'PICO' },
  'waveshare-rp2040-zero': {
    ...rp2040,
    name: 'Waveshare RP2040-Zero',
    pins: range('GP', 0, 29),
    led: null,
    parts: small({ tft: { SCK: 'GP14', MOSI: 'GP15', CS: 'GP13', DC: 'GP11', RST: 'VCC' }, sda: 'GP4', scl: 'GP5', ring: 'GP2', a: 'GP6', b: 'GP7', knob: 'GP26' }),
    demos: [],
    print: 'ZERO',
    usb: 'left',
    top: ['GP0', 'GP1', 'GP2', 'GP3', 'GP4', 'GP5', 'GP6', 'GP7', 'GP8', '', 'GP9', 'GP10', 'GP11', 'GP12', 'GP13'], // the last five are at the other end of the real one
    bottom: ['5V', 'GND', '3V3', 'GP29', 'GP28', 'GP27', 'GP26', 'GP15', 'GP14'],
  },
  'xiao-rp2040': {
    ...rp2040,
    name: 'Seeed XIAO RP2040',
    pins: [...range('D', 0, 10), 'RED', 'GREEN', 'BLUE', 'NEOPIXEL', 'NEOPIXEL_POWER'],
    numbers: [26, 27, 28, 29, 6, 7, 0, 1, 2, 4, 3, 17, 16, 25, 12, 11],
    ...xiao,
  },
  'xiao-rp2350': {
    ...rp2350,
    name: 'Seeed XIAO RP2350',
    flash: 2 * MB,
    pins: [...range('D', 0, 10), 'LED', 'NEOPIXEL', 'NEOPIXEL_POWER'],
    numbers: [26, 27, 28, 5, 6, 7, 0, 1, 2, 4, 3, 25, 22, 23],
    ...xiao,
  },
  // Its serial ports are those on the pins, because the virtual one has no USB. So the standard bench leaves D6 and D7 to them, and has its buttons at two pads on the back.
  'xiao-ch32x035': {
    ...xiao,
    kind: 'ch32',
    name: 'Seeed XIAO CH32X035',
    chip: 'CH32X035',
    volts: 3.3,
    files: ['.uf2', '.elf'],
    engine: { wasm: '/static/js/sim/qingke.wasm', registers: '/api/registers/ch32x035' },
    base: 0,
    flash: 62 * KB,
    families: [0x699b62ec],
    pins: [...range('D', 0, 17), 'LED', 'NEOPIXEL', 'BAT_EN', 'BAT', 'USER_BTN'],
    ports: ['PA0', 'PA1', 'PA2', 'PA3', 'PC19', 'PC18', 'PB10', 'PB11', 'PA5', 'PA6', 'PA7', 'PC3', 'PB0', 'PB3', 'PB4', 'PB1', 'PB6', 'PB7', 'PA4', 'PB8', 'PB9', 'PC0', 'PB12'],
    serial: ['USART1', 'USART2'],
    parts: small({ tft: { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D2', RST: 'VCC' }, sda: 'D4', scl: 'D5', ring: 'D0', a: 'D11', b: 'D12', knob: 'D1' }),
    demos: [demo('Voltmeter with OLED, LED and buzzer', 'xiao-ch32x035-bench.bin')],
  },
  'feather-rp2040': {
    ...rp2040,
    name: 'Adafruit Feather RP2040',
    flash: 8 * MB,
    pins: [...range('A', 0, 3), 'D24', 'D25', 'SCK', 'MOSI', 'MISO', 'RX', 'TX', 'D4', 'D13', 'D12', 'D11', 'D10', 'D9', 'D6', 'D5', 'SCL', 'SDA', 'NEOPIXEL'],
    numbers: [26, 27, 28, 29, 24, 25, 18, 19, 20, 1, 0, 6, 13, 12, 11, 10, 9, 8, 7, 3, 2, 16],
    ...feather,
    bottom: ['RST', '3V3', '3V3', 'GND', 'A0', 'A1', 'A2', 'A3', 'D24', 'D25', 'SCK', 'MOSI', 'MISO', 'RX', 'TX', 'D4'],
  },
  'esp32-c3': { ...c3Devkit, name: 'ESP32-C3' },
  'esp32-c3-devkitm-1': { ...c3Devkit, name: 'ESP32-C3-DevKitM-1', serial: ['UART0'] },
  'esp32-c3-supermini': {
    ...c3,
    name: 'ESP32-C3 SuperMini',
    pins: [...range('GPIO', 0, 10), 'GPIO20', 'GPIO21'],
    same: { ...printed([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21]), TX: 'GPIO21', RX: 'GPIO20' },
    serial: ['USB_DEVICE'],
    flash: 4 * MB,
    parts: small({ tft: { SCK: 'GPIO4', MOSI: 'GPIO6', CS: 'GPIO7', DC: 'GPIO2', RST: 'VCC' }, sda: 'GPIO8', scl: 'GPIO9', ring: 'GPIO10', a: 'GPIO1', b: 'GPIO3', knob: 'GPIO0' }),
    demos: [],
    print: 'MINI',
    usb: 'left',
    top: ['5V', 'GND', '3V3', '4', '3', '2', '1', '0'],
    bottom: ['5', '6', '7', '8', '9', '10', '20', '21'],
  },
  'xiao-esp32-c3': {
    ...c3,
    name: 'Seeed XIAO ESP32-C3',
    pins: range('D', 0, 10),
    numbers: [2, 3, 4, 5, 6, 7, 21, 20, 8, 9, 10], // of the GPIOs behind these names
    serial: ['USB_DEVICE'],
    parts: small({ tft: { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D6', RST: 'VCC' }, sda: 'D4', scl: 'D5', ring: 'D7', a: 'D2', b: 'D0', knob: 'D1' }),
    demos: [face('xiao-esp32-c3')],
    print: 'XIAO',
    usb: 'left',
    same: {},
    top: ['5V', 'GND', '3V3', 'D10', 'D9', 'D8', 'D7'],
    bottom: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
  },
  'esp32-c6': { ...c6Devkit, name: 'ESP32-C6' },
  'esp32-c6-devkitc-1': { ...c6Devkit, name: 'ESP32-C6-DevKitC-1', flash: 8 * MB }, // two USB connectors: UART bridge and native USB
  'xiao-esp32-c6': {
    ...c6,
    name: 'Seeed XIAO ESP32-C6',
    pins: [...range('D', 0, 10), 'LED', 'BOOT'],
    numbers: [0, 1, 2, 21, 22, 23, 16, 17, 19, 20, 18, 15, 9],
    serial: ['USB_DEVICE'],
    parts: small({ tft: { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D6', RST: 'VCC' }, sda: 'D4', scl: 'D5', ring: 'D7', a: 'D2', b: 'D0', knob: 'D1' }),
    demos: [face('xiao-esp32-c6')],
    print: 'XIAO',
    usb: 'left',
    same: {},
    top: ['5V', 'GND', '3V3', 'D10', 'D9', 'D8', 'D7'],
    bottom: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
  },
  'waveshare-c6-lcd-1-47': {
    ...c6,
    name: 'Waveshare ESP32-C6-LCD-1.47',
    pins: range('GPIO', 0, 23),
    same: { ...printed(Array.from({ length: 24 }, (_, i) => i)), TX: 'GPIO16', RX: 'GPIO17' },
    serial: ['USB_DEVICE'],
    parts: [],
    demos: [],
    print: 'LCD',
    usb: 'right',
    top: ['9', '18', '19', '20', '23', '12', '13', 'RX', 'TX'],
    bottom: ['5', '4', '3', '2', '1', '0', '3V3', 'GND', '5V'],
  },
  esp32: { ...firstDevkit, name: 'ESP32' },
  'esp32-devkitc': { ...firstDevkit, name: 'ESP32-DevKitC' },
  'esp32-s3': { ...s3Devkit, name: 'ESP32-S3' },
  'esp32-s3-devkitc-1': { ...s3Devkit, name: 'ESP32-S3-DevKitC-1' }, // it has a socket for each of its serial ports
  'xiao-esp32-s3': {
    ...s3,
    name: 'Seeed XIAO ESP32-S3',
    pins: [...range('D', 0, 10), 'LED', 'BOOT'],
    numbers: [1, 2, 3, 4, 5, 6, 43, 44, 7, 8, 9, 21, 0],
    serial: ['USB_DEVICE'],
    flash: 8 * MB,
    psram: { size: 8 * MB, lines: 8 },
    parts: small({ tft: { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D6', RST: 'VCC' }, sda: 'D4', scl: 'D5', ring: 'D7', a: 'D2', b: 'D0', knob: 'D1' }),
    demos: [face('xiao-esp32-s3')],
    print: 'XIAO',
    usb: 'left',
    same: {},
    top: ['5V', 'GND', '3V3', 'D10', 'D9', 'D8', 'D7'],
    bottom: ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
  },
  'waveshare-s3-zero': {
    ...s3,
    name: 'Waveshare ESP32-S3-Zero',
    pins: [...range('GPIO', 0, 18), 'GPIO21', ...range('GPIO', 38, 45)],
    serial: ['USB_DEVICE'],
    psram: { size: 2 * MB, lines: 4 },
    parts: small({ tft: { SCK: 'GPIO12', MOSI: 'GPIO11', CS: 'GPIO10', DC: 'GPIO6', RST: 'VCC' }, sda: 'GPIO8', scl: 'GPIO9', ring: 'GPIO7', a: 'GPIO4', b: 'GPIO5', knob: 'GPIO1' }),
    demos: [],
    print: 'ZERO',
    usb: 'left',
    top: ['TX', 'RX', '13', '12', '11', '10', '9', '8', '7'],
    bottom: ['5V', 'GND', '3V3', '1', '2', '3', '4', '5', '6'],
  },
  'esp32-s3-supermini': {
    ...s3,
    name: 'ESP32-S3 SuperMini',
    pins: [...range('GPIO', 0, 18), 'GPIO21', ...range('GPIO', 33, 48)],
    serial: ['USB_DEVICE'],
    psram: { size: 2 * MB, lines: 4 },
    parts: small({ tft: { SCK: 'GPIO12', MOSI: 'GPIO11', CS: 'GPIO10', DC: 'GPIO6', RST: 'VCC' }, sda: 'GPIO8', scl: 'GPIO9', ring: 'GPIO7', a: 'GPIO4', b: 'GPIO5', knob: 'GPIO1' }),
    demos: [],
    print: 'MINI',
    usb: 'left',
    top: ['5V', 'GND', '3V3', '13', '12', '11', '10', '9', '8'],
    bottom: ['TX', 'RX', '1', '2', '3', '4', '5', '6', '7'],
  },
  'nano-esp32': {
    ...s3,
    name: 'Arduino Nano ESP32',
    pins: ['RX', 'TX', ...range('D', 2, 13), ...range('A', 0, 7), 'B0', 'B1', 'BLUE'], // red and green of the RGB LED are on B0 and B1
    numbers: [44, 43, 5, 6, 7, 8, 9, 10, 17, 18, 21, 38, 47, 48, 1, 2, 3, 4, 11, 12, 13, 14, 46, 0, 45],
    serial: ['USB_DEVICE'],
    flash: 16 * MB,
    psram: { size: 8 * MB, lines: 8 },
    parts: small({ tft: { SCK: 'D13', MOSI: 'D11', CS: 'D10', DC: 'D9', RST: 'VCC' }, sda: 'A4', scl: 'A5', ring: 'D6', a: 'D2', b: 'D3', knob: 'A0' }),
    demos: [],
    print: 'NANO',
    usb: 'left',
    same: { D0: 'RX', D1: 'TX' },
    top: ['D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'GND', 'RST', 'RX', 'TX'],
    bottom: ['D13', '3V3', 'B0', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'VBUS', 'B1', 'GND', 'VIN'],
  },
  'feather-esp32-s3': {
    ...s3,
    name: 'Adafruit Feather ESP32-S3',
    pins: [...range('A', 0, 5), 'SCK', 'MOSI', 'MISO', 'RX', 'TX', 'DB', 'D13', 'D12', 'D11', 'D10', 'D9', 'D6', 'D5', 'SCL', 'SDA', 'BOOT', 'NEOPIXEL', 'NEOPIXEL_POWER', 'I2C_POWER'],
    numbers: [18, 17, 16, 15, 14, 8, 36, 35, 37, 38, 39, 43, 13, 12, 11, 10, 9, 6, 5, 4, 3, 0, 33, 21, 7],
    serial: ['USB_DEVICE'],
    psram: { size: 2 * MB, lines: 4 },
    ...feather,
    bottom: ['RST', '3V3', '3V3', 'GND', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'SCK', 'MOSI', 'MISO', 'RX', 'TX', 'DB'],
  },
  'm5stack-cores3': {
    ...s3Complete,
    name: 'M5Stack CoreS3',
    psram: { size: 8 * MB, lines: 4 },
    print: 'CORES3',
    top: ['GND', '5V', '2', '1', '', '8', '9', '5V', 'GND', '', '18', '17', '5V', 'GND'], // its ports A, B and C
    bottom: [],
  },
  'lilygo-t-display-s3': {
    ...s3Complete,
    name: 'LilyGO T-Display-S3',
    psram: { size: 8 * MB, lines: 8 },
    print: 'LILYGO',
    usb: 'right',
    top: ['3V3', '1', '2', '3', '10', '11', '12', '13', '', '', 'GND', '5V'],
    bottom: ['GND', 'GND', 'TX', 'RX', '18', '17', '21', '16', '', 'GND', 'GND', '3V3'],
  },
  'm5stack-atoms3': {
    ...s3Complete,
    name: 'M5Stack AtomS3',
    flash: 8 * MB,
    print: 'ATOMS3',
    top: ['GND', '5V', '2', '1'], // its port. The other pins are on the back
    bottom: ['3V3', '5', '6', '7', '8', '', '39', '38', '5V', 'GND'],
  },
  'm5stack-cardputer': {
    ...s3Complete,
    name: 'M5Stack Cardputer',
    flash: 8 * MB,
    print: 'CARD',
    top: ['GND', '5V', '2', '1'], // its port
    bottom: [],
  },
  'm5stack-cardputer-adv': {
    ...s3Complete,
    name: 'M5Stack Cardputer-Adv',
    flash: 8 * MB,
    print: 'CARD-ADV',
    top: ['GND', '5V', '2', '1'], // its HY2.0-4P port
    bottom: ['3', '4', '6', '8', '9', '13', '15', '', '40', '14', '39', '5', 'GND', '5V'], // EXT 2.54-14P header
  },
  'heltec-lora32-v3': {
    ...s3Complete,
    name: 'Heltec WiFi LoRa 32 V3',
    serial: ['UART0'],
    flash: 8 * MB,
    print: 'HELTEC',
    top: ['GND', '3V3', '3V3', '37', '46', '45', '42', '41', '40', '39', '38', '1', '2', '3', '4', '5', '6', '7'],
    bottom: ['GND', '5V', 'Ve', 'Ve', 'RX', 'TX', 'RST', '0', '36', '35', '34', '33', '47', '48', '26', '21', '20', '19'],
  },
  'waveshare-s3-amoled-1-43': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-Touch-AMOLED-1.43',
    psram: { size: 8 * MB, lines: 8 },
    print: 'AMOLED',
    top: ['1', '0', '2', '7', '3', '17', '5', '16', '6', 'GND', '19', '5V', '20', 'VBAT'],
    bottom: ['45', '3V3', '46', 'TX', '41', 'RX', '40', 'GND', '39', '47', '38', '48', '18', '3V3'],
  },
  'waveshare-s3-amoled-2-41': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-Touch-AMOLED-2.41',
    psram: { size: 8 * MB, lines: 8 },
    print: 'AMOLED',
    top: ['GND', '3V3', '3V3', '46', '45', '42', '48', '47', 'GND', '3V3', 'RX', 'TX', 'EXIO7', 'EXIO6', 'EXIO5', 'GND', 'VBAT'],
    bottom: ['GND', '5V', '19', '20', '41', '40', '39', '38', '18', '8', '7', '6', '5', '4', '2', '1', 'GND'],
  },
  'waveshare-s3-amoled-1-75c': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-Touch-AMOLED-1.75C',
    flash: 32 * MB,
    psram: { size: 8 * MB, lines: 8 },
    print: '1.75C',
    top: ['5V', 'GND', '15', '14', 'TX', 'RX', 'GND', '3V3', 'GND', '42', '41', '40', '39', '18', '17', 'GND', '3V3'], // round pads on its back, inside the case
    bottom: [],
  },
  'waveshare-s3-amoled-1-75': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-Touch-AMOLED-1.75',
    psram: { size: 8 * MB, lines: 8 },
    print: '1.75',
    top: ['5V', 'GND', '3V3', 'TX', 'RX', '16', '17', '18'], // 8-pin header H2
    bottom: [],
  },
  'waveshare-s3-lcd-1-85': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-LCD-1.85',
    psram: { size: 8 * MB, lines: 8 },
    print: 'LCD-1.85',
    top: ['10', '11', '3V3', 'GND', '', 'RX', 'TX', '3V3', 'GND'], // its sockets I2C and UART, each from contact 1 on. The rest is taken by what is on the board
    bottom: [],
  },
  'hosyond-es3c35p': {
    ...s3Complete,
    name: 'Hosyond ES3C35P',
    psram: { size: 8 * MB, lines: 8 },
    print: 'ES3C35P',
    top: ['3V3', 'GND', '46', '45', '', '3V3', 'GND', '39', '38', '', '5V', 'GND', 'TX', 'RX'], // its sockets IO, I2C and UART, each from contact 1 on
    bottom: [],
  },
  'waveshare-s3-amoled-1-8': {
    ...s3Complete,
    name: 'Waveshare ESP32-S3-Touch-AMOLED-1.8',
    psram: { size: 8 * MB, lines: 8 },
    print: 'AMOLED',
    top: ['5V', 'GND', '3V3', 'GND', 'TX', 'RX', '14', '15', '17', '18', '38', '39', '40', '41', '42'], // small pads. The rest is taken by what is on the board
    bottom: [],
  },
};
