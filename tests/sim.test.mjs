import { Bme280, Bmp280, Hcsr04, Mpu6050, Sht40, Vl53l0x, sht4xCrc } from '../hardwire/static/js/sim/sensors.js';
// Runs the demo images on the emulators, with the parts wired up as in their plans, and checks what those parts saw.
//   node tests/sim.test.mjs
// The last checks break an image and take out a wire. If a display still worked then, it would not be coming from the
// firmware, or not through that wire.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { partsOf } from '../hardwire/static/js/plan.js';
import { SerialLog } from '../hardwire/static/js/serial-log.js';
import { Signals } from '../hardwire/static/js/signals.js';
import { Avr } from '../hardwire/static/js/sim/avr.js';
import { BENCHES, PART_TYPES, ROLES } from '../hardwire/static/js/sim/bench.js';
import { Meter } from '../hardwire/static/js/sim/board.js';
import { Ch32 } from '../hardwire/static/js/sim/ch32.js';
import { Esp32 } from '../hardwire/static/js/sim/esp32.js';
import { cleanInputs } from '../hardwire/static/js/sim/i2c-chip.js';
import { readImage } from '../hardwire/static/js/sim/image.js';
import { CARDPUTER_KEYS, cardputerTextSteps, parseCardputerKeys } from '../hardwire/static/js/sim/keyboard.js';
import { Logic, summary } from '../hardwire/static/js/sim/logic.js';
import { OWN } from '../hardwire/static/js/sim/own-parts.js';
import { connect } from '../hardwire/static/js/sim/parts.js';
import { Pico } from '../hardwire/static/js/sim/pico.js';
import { TYPES } from '../hardwire/static/netlist.js';

const CHIPS = { avr: Avr, rp2040: Pico, rp2350: Pico, esp32: Esp32, ch32: Ch32 };
const file = (url) => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const planOf = (demo) => JSON.parse(file(demo.plan));

// A board with a demo on it, and parts: those of its plan, unless others are given.
class Bench {
  constructor(id, demo, { image = (bytes) => bytes, parts = partsOf(planOf(demo), id).parts } = {}) {
    const bench = BENCHES[id];
    const files = Object.fromEntries(Object.entries(bench.engine ?? {}).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
    this.board = new CHIPS[bench.kind](bench, image(readImage(demo.name, file(demo.url), bench)), files);
    this.parts = Object.fromEntries(parts.map((spec) => [spec.id, connect(this.board, spec)]));
    this.log = new SerialLog();
    this.seen = {}; // part id -> what it showed last
    this.set('knob', 50);
    this.parts.temp?.set(23.4);
  }

  set(part, value) {
    this.parts[part]?.set(value);
  }

  // Runs for a while, looking at the parts as often as the page does.
  run(ms) {
    const { board } = this;
    for (const end = board.nanos + ms * 1e6; board.nanos < end - 1 && !board.fault; ) {
      board.run(Math.min(end, board.nanos + 16e6) / 1e9, Infinity);
      for (const [id, part] of Object.entries(this.parts)) if (part.used !== false) this.seen[id] = part.look?.(board.nanos) ?? this.seen[id];
    }
    this.log.push(Uint8Array.from(board.serialOut.splice(0)));
    return this;
  }

  tap(part) {
    this.set(part, true);
    this.run(80);
    this.set(part, false);
    this.run(80);
  }

  last(name) {
    return this.log.series.get(name)?.last;
  }
}

const near = (value, want, by, what) => assert.ok(Math.abs(value - want) <= by, `${what}: ${value}, expected about ${want}`);
const lit = ({ image }) => image.filter((value, i) => i % 4 === 1 && value > 40).length;
const bright = ({ colors }) => colors.filter((value) => value > 20).length;

// Every board can be put together with each of its demos, as their files say it. Its pins have the numbers that the catalogue gives them.
for (const [id, { type = id, demos, name, pins, numbers = [] }] of Object.entries(BENCHES)) {
  const called = (n) => [`GPIO${n}`, `GP${n}`].map((chip) => TYPES[type].also[chip]).find(Boolean);
  assert.deepEqual(numbers.filter((n, i) => (called(n) ?? pins[i]) !== pins[i]), [], `${name}: GPIOs of other pins`);
  for (const demo of demos) {
    const plan = planOf(demo);
    plan.parts[0].type = type; // as in virtual.js
    const { parts, missing } = partsOf(plan, type);
    assert.ok(parts.length > 1 && !missing.length && parts.every(({ dead }) => !dead), `${name}, ${demo.title}: ${JSON.stringify({ parts, missing })}`);
    new Bench(id, demo, { parts });
  }
}
console.log('ok   every board with each of its demos');

// The Nano has no plan here: it runs with the standard bench, which has every display connected at once.
for (const [id, screen, pin, more] of [['uno', 'oled', 'D9'], ['pico', 'tft', 'GP3'], ['pico2', 'tft', 'GP3'], ['mega', 'oled', 'D9'], ['nano', 'oled', 'D9', { parts: BENCHES.nano.parts }]]) {
  const bench = new Bench(id, BENCHES[id].demos[0], more).run(1500);

  // Serial: the numbers match what is on the analog pins.
  near(bench.last('temp'), 23.4, 0.5, `${id} temperature`);
  near(bench.last('knob') / (id.startsWith('pico') ? 4095 : 1023), 0.5, 0.02, `${id} knob`);
  assert.ok(bench.last('fps') >= 28, `${id}: ${bench.last('fps')} frames a second`);

  // Display and ring: something is drawn, and it moves.
  const before = bench.seen[screen];
  assert.ok(lit(before) > 400, `${id}: ${lit(before)} lit pixels`);
  assert.ok(bright(bench.seen.ring) > 16, `${id}: the ring is dark`);
  assert.notDeepEqual(bench.run(100).seen[screen].image, before.image, `${id}: the picture stands still`);
  assert.deepEqual(Object.keys(bench.seen).filter((part) => ['oled', 'tft', 'lcd', 'clock'].includes(part)), [screen], `${id}: a display that nobody talks to shows something`);

  // Button B switches the ring to a comet: most of it goes dark. The knob drives the LED.
  bench.tap('b');
  assert.ok(bright(bench.run(200).seen.ring) < 16, `${id}: button B did nothing`);
  near(bench.seen.led.level, 0.25, 0.005, `${id} LED at half`);
  assert.match(bench.board.pin[pin].meter.rhythm(bench.board.nanos), /^(9|11)\d\d Hz, 25% high$/, `${id}: what its pin does`);
  bench.set('knob', 100);
  near(bench.run(200).seen.led.level, 1, 0.001, `${id} LED at full`);
  bench.set('knob', 0);
  near(bench.run(200).seen.led.level, 0, 0.001, `${id} LED at zero`);

  // Serial input reaches the program.
  bench.board.serialIn(new TextEncoder().encode('help\n'));
  assert.match(bench.run(200).log.text(), /commands: help, mode, shape/);
  console.log(`ok   ${bench.board.bench.name}: display, ring, LED, buttons, knob, sensor, serial both ways`);
}

// What the pins of the board on the page show. A bus, a ring of pixels and PWM glow without a break, although the reports of the board catch them in one state after the other, and the glow
// fades when they are done. What the eye can follow, such as a status LED, stays sharp.
{
  const { board } = new Bench('pico', BENCHES.pico.demos[0]);
  const { pins } = board;
  const report = () => ({ seconds: board.nanos / 1e9, level: pins.map(({ line }) => +!!line), changes: pins.map(({ meter }) => meter.count), duty: pins.map(({ meter }) => meter.take(board.nanos)), role: pins.map((pin) => board.role(pin)), traffic: { ...board.traffic } });
  const signals = new Signals();
  const seen = Object.fromEntries(['GP0', 'GP2', 'GP3', 'GP8', 'GP10', 'GP11', 'GP14'].map((name) => [name, []]));
  let quiet = 0; // reports without a byte for the display
  for (let at = 0; at < 2.5; ) {
    board.run((at += 0.014 + 0.004 * Math.sin(at * 997)), Infinity); // as unevenly as the worker
    signals.follow(report());
    if (at > 1) for (const [name, all] of Object.entries(seen)) all.push({ ...signals.pins[pins.indexOf(board.pin[name])] });
    if (at > 1 && !board.traffic.spi) quiet++;
    for (const bus of Object.keys(board.traffic)) board.traffic[bus] = 0;
  }
  assert.ok(quiet > 15, `the display gets its pictures in bursts: ${quiet}`);
  for (const [name, all] of Object.entries(seen)) assert.deepEqual([...new Set(all.map(({ glow }) => glow))], [name === 'GP14' ? 0 : 1], `${name} flickers`);
  const [, percent] = board.pin.GP3.meter.rhythm(board.nanos).match(/([\d.]+)% high/); // measured edge by edge
  assert.ok(seen.GP3.every(({ share, duty }) => Math.abs(share - percent / 100) < 0.006 && duty === Math.round(percent) / 100), `PWM: an even brightness, and a number that is right and stands still: ${percent}`);

  const last = { ...report(), traffic: {} };
  const fade = Array.from({ length: 75 }, (_, i) => {
    signals.follow({ ...last, seconds: last.seconds + (i + 1) * 0.016 });
    return signals.pins[pins.indexOf(board.pin.GP3)].glow;
  });
  assert.ok(fade.every((glow, i) => (fade[i - 1] ?? 1) - glow >= 0 && (fade[i - 1] ?? 1) - glow < 0.09), 'the glow never jumps on its way out');
  near(fade[21], 0.37, 0.05, 'what is left of it 200 ms after it began to fade');
  assert.equal(fade.at(-1), 0);

  const blink = new Signals();
  for (let i = 0; i < 300; i++) {
    const half = Math.floor(i * 0.016 * 8); // 4 Hz
    const level = half % 2;
    blink.follow({ seconds: i * 0.016, level: [level], changes: [half], duty: [level], role: [ROLES.indexOf('output')], traffic: {} });
    assert.deepEqual([blink.pins[0].glow, blink.pins[0].share], [0, level], 'a slow blink is evened out');
  }
  console.log('ok   pins: buses, pixels and PWM glow evenly and fade, a slow blink stays sharp');
}

// Both processors of the Pico 2, and its flash: what a program stores there is still there after a restart. This one starts itself over twice.
{
  const bench = new Bench('pico2', { name: 'pico2-keep.uf2', url: '/static/firmware/pico2-keep.uf2' }, { parts: BENCHES.pico2.parts }).run(400);
  assert.match(bench.log.text(), /starts:1\s+starts:2\s+starts:3\s*$/);
  const again = new Pico(BENCHES.pico2, bench.board.flash.slice(), { wasm: file(BENCHES.pico2.engine.wasm) }); // as after a press on reset
  again.run(0.2, Infinity);
  assert.match(String.fromCharCode(...again.serialOut), /starts:4/);
  console.log('ok   Raspberry Pi Pico 2: both processors, what is in the flash outlasts a restart');
}

// The LED of the Pico W hangs on its wireless chip, so a program has to talk to that. One that switches on the radio stops and says why.
{
  const bench = new Bench('pico-w', { name: 'pico-w-led.uf2', url: '/static/firmware/pico-w-led.uf2' }, { parts: BENCHES['pico-w'].parts }).run(500);
  assert.equal(bench.board.pin.LED.meter.rhythm(bench.board.nanos), '10 Hz, 50% high');
  bench.tap('a');
  assert.match(bench.board.fault, /Pico W has no radio/);
  console.log('ok   Raspberry Pi Pico W: the LED behind its wireless chip, a clear end when the radio is switched on');
}

// The other displays, by what they say.
{
  const bench = new Bench('uno', BENCHES.uno.demos[1]).run(1200);
  const { lcd, lcd20 } = bench.seen;
  assert.match(lcd.text[0], /^\u25a123\.\d°C 12:34:0\d$/, 'LCD on six wires'); // the box is a thermometer the firmware drew
  assert.equal(lcd.text[1].trimEnd().length, 8, 'its bar follows the knob');
  assert.deepEqual([lcd20.text[0], lcd20.text[1]], ['  HARDWIRE DISPLAYS ', 'Knob 512  2.50 V    '], 'LCD behind the I2C backpack');
  assert.ok(lcd20.light, 'its backlight');
  assert.match(bench.seen.clock.text, /^12:?34$/, 'TM1637');
  assert.doesNotMatch(bench.log.text(), /does not answer/, 'the TM1637 acknowledges');
  bench.tap('a');
  assert.match(bench.run(300).seen.clock.text, /^12:?35$/, 'button A sets the clock ahead');
  bench.tap('b');
  near(bench.run(60).seen.buzzer.hz, 659, 5, 'the second note of the tune');
  console.log('ok   Arduino Uno: LCD 16x2 on six wires, LCD 20x4 on I2C, TM1637, buzzer');
}
{
  const bench = new Bench('pico', BENCHES.pico.demos[1]).run(1500);
  const { tft, digits } = bench.seen;
  assert.deepEqual([tft.w, tft.h], [240, 320]);
  assert.ok(lit(tft) > 30_000, `ILI9341: ${lit(tft)} lit pixels`);
  assert.match(digits.text, /^0\.01\.[1-6]$/, 'four digits taking turns');
  bench.tap('a');
  assert.match(bench.run(200).seen.digits.text, /^23\.\dC$/, 'button A shows the temperature');
  console.log('ok   Raspberry Pi Pico: ILI9341 240x320, four multiplexed 7-segment digits');
}

// ESP32 chips, from their boot ROM on. rom: how it begins. knob: what the ADC of the chip reads for 1.65 V. word: the first one in its ROM. code: where the program is.
// again: the register that starts the chip again, and what the ROM says then. bluetooth: a register of that. hash: where its SHA unit is. large: where
// that for large numbers is, its interrupt, and the register and the bit that reset it.
const faces = {
  'esp32-devkitc': { rom: 'ets Jul 29 2019 12:21:46', knob: 1872, word: '0x1049c500', code: '0x4008[0-9a-f]{4}', again: ['0x3ff48000', 'SW_RESET'], bluetooth: '0x3ff71010', hash: 0x3ff03000, large: [0x3ff02000, 51, 0x3ff00020, 4] },
  'esp32-c3-devkitm-1': { rom: 'ESP-ROM:esp32c3-api1-20210207', knob: 2421, word: '0x6910106f', code: '0x4038[0-9a-f]{4}', again: ['0x60008000', 'RTC_SW_SYS_RST'], bluetooth: '0x60031010', hash: 0x6003b000, large: [0x6003c000, 47, 0x600c001c, 8] },
  'esp32-c6-devkitc-1': { rom: 'ESP-ROM:esp32c6-20220919', knob: 1677, word: '0x6800106f', code: '0x4080[0-9a-f]{4}', again: ['0x600b1034', 'LP_SW_HPSYS'], bluetooth: '0x600a1010', hash: 0x60089000, large: [0x6008a000, 75, 0x600960d0, 2] },
  'esp32-s3-devkitc-1': { rom: 'ESP-ROM:esp32s3-20210327', knob: 2023, word: '0x1049c500', code: '0x4037[89a-f][0-9a-f]{3}', again: ['0x60008000', 'RTC_SW_SYS_RST'], bluetooth: '0x60031010', hash: 0x6003b000, large: [0x6003c000, 76, 0x600c0024, 8] },
};
// RSA and elliptic curves: what the unit makes of the same registers as mbedTLS writes, against plain arithmetic with BigInt.
function largeNumbers(bench, [base, source, resets, bit], isFirst) {
  const [M, Z, Y, X, M_PRIME] = [0, 0x200, 0x400, 0x600, 0x800];
  const write = (offset, value) => bench.board.debug({ action: 'write', address: base + offset, value: Number(value) });
  const put = (offset, value, words) => { for (let i = 0; i < words; i++) write(offset + i * 4, (value >> BigInt(32 * i)) & 0xffffffffn); };
  const result = (words) => BigInt(`0x${bench.board.debug({ action: 'read', address: base + Z, count: words }).words.map((word) => word.slice(2)).reverse().join('')}`);
  const number = (name, words) => BigInt(`0x${Array.from({ length: Math.ceil(words / 16) }, (_, i) => createHash('sha512').update(`${name} ${i}`).digest('hex')).join('').slice(0, words * 8)}`);
  const isUp = () => bench.board.matrix[0].active.has(source);
  const [MODE, START, CLEAR] = isFirst ? [0x80c, 0x810, 0x814] : [0x804, 0x810, 0x81c];
  // Starts it, waits, and sees that the interrupt comes, not before the work can be done, and goes.
  const does = (start, words) => {
    write(start, 1);
    assert.ok(!isUp(), 'the interrupt comes too early');
    assert.ok(bench.run(2000) && isUp(), 'no interrupt');
    write(CLEAR, 1);
    assert.ok(!isUp(), 'the interrupt stays');
    return result(words);
  };
  if (!isFirst) write(0x82c, 1); // the first ESP32 always has its interrupt on
  for (const words of isFirst ? [16, 64, 128] : [1, 8, 12, 64, 96, 128]) {
    const R = 1n << BigInt(32 * words);
    const m = number('m', words) | 1n | (R >> 1n);
    const [x, y] = [number('x', words) % m, number('y', words) % m];
    let inverse = 1n;
    for (let i = 0; i < 5; i++) inverse = BigInt.asUintN(32, inverse * (2n - m * inverse));
    const prepare = () => {
      put(M, m, words);
      put(X, x, words);
      put(Y, y, words);
      put(Z, (R * R) % m, words);
      write(M_PRIME, BigInt.asUintN(32, -inverse));
      write(MODE, isFirst ? words / 16 - 1 : words - 1);
    };
    prepare();
    let product = does(START, words);
    if (isFirst) { // it multiplies in two steps
      put(X, y, words);
      product = does(START, words);
    }
    assert.equal(product, (x * y) % m, `x * y mod m with ${words} words`);

    const power = (exponent) => [...exponent.toString(2)].reduce((z, bit) => (((z * z) % m) * (bit === '1' ? x : 1n)) % m, 1n);
    prepare();
    if (isFirst) write(0x804, words / 16 - 1);
    assert.equal(does(isFirst ? 0x808 : 0x80c, words), power(y), `x ** y mod m with ${words} words`);
    if (!isFirst) {
      prepare();
      write(0x824, 1);
      write(0x828, 16); // a search from bit 16 on: only the lowest 17 bits of y count
      assert.equal(does(0x80c, words), power(y & 0x1ffffn), `the same with a search, and ${words} words`);
      write(0x824, 0);
    }

    prepare();
    write(M_PRIME, 0);
    assert.notEqual(does(START, words), isFirst ? product : (x * y) % m, 'a wrong M_PRIME gives a wrong result');

    if (words > 64) continue;
    put(X, x, words);
    put(Z + words * 4, y, words);
    write(MODE, isFirst ? words / 8 + 7 : words * 2 - 1);
    assert.equal(does(isFirst ? START : 0x814, words * 2), x * y, `x * y with ${words} words`);
  }

  // A reset ends what it is doing, and clears its memories.
  put(X, 1n, 1);
  write(START, 1);
  const [before] = bench.board.debug({ action: 'read', address: resets, count: 1 }).words.map(Number);
  for (const value of [before & ~bit, before | bit, before & ~bit]) bench.board.debug({ action: 'write', address: resets, value: value >>> 0 });
  assert.equal(bench.board.debug({ action: 'read', address: base + X, count: 1 }).words[0], '0x00000000', 'a reset clears the memories');
  assert.ok(bench.run(2000) && !isUp(), 'no interrupt after a reset');
}

for (const [id, { rom, knob, word, code, again, bluetooth, hash, large }] of Object.entries(faces)) {
  const bench = new Bench(id, BENCHES[id].demos[0]).run(1500);
  const words = bench.log.text();
  assert.match(words, new RegExp(`^${rom}\\n[^]*rst:0x1 \\(POWERON(_RESET)?\\)[^]*entry 0x[^]*moods: calm happy`), 'the ROM starts the program');
  assert.doesNotMatch(words, /SHA-256 comparison failed/);
  assert.equal(bench.last('fps'), 60);
  near(bench.last('knob'), knob, 3, 'the knob in the middle: 1.65 V, by the calibration of the chip');

  // Where the eyes are, and what colour they have: the average over all bright pixels.
  const eyes = () => {
    const { image, w } = bench.seen.tft;
    const sum = { count: 0, x: 0, red: 0, blue: 0 };
    for (let i = 0; i < image.length; i += 4) {
      if (image[i] + image[i + 1] + image[i + 2] < 380) continue;
      sum.count++;
      sum.x += (i / 4) % w;
      sum.red += image[i];
      sum.blue += image[i + 2];
    }
    return { count: sum.count, x: sum.x / sum.count, red: sum.red / sum.count, blue: sum.blue / sum.count };
  };
  const calm = eyes();
  assert.ok(calm.count > 5000 && calm.blue > calm.red + 60, `eyes: ${JSON.stringify(calm)}`);
  bench.set('knob', 5);
  assert.ok(bench.run(500) && eyes().x < calm.x - 15, 'it looks where the knob says');
  bench.tap('b');
  bench.run(500);
  assert.ok(eyes().red > eyes().blue + 60, 'button B changes its mood');
  assert.ok(bright(bench.seen.ring) > 6, 'the ring is dark');
  bench.board.serialIn(new TextEncoder().encode('grumpy\n'));
  assert.match(bench.run(200).log.text(), /mood: happy\n[^]*mood: grumpy/);

  // What the verb debug shows, and a restart by the program.
  const { registers } = bench.board.debug({ action: 'registers' });
  assert.match(registers.pc, new RegExp(`^${code}$`));
  assert.equal(bench.board.debug({ action: 'read', address: '0x40000000' }).words[0], word);
  bench.board.debug({ action: 'write', address: again[0], value: '0x80000000' });
  const isFirst = id === 'esp32-devkitc'; // the ROM of the first ESP32 doesn't say where the program was, and its SHA unit is another one
  assert.match(bench.run(300).log.text(Infinity), new RegExp(`rst:0x3 \\(${again[1]}\\)${isFirst ? '' : `[^]*Saved PC:${code}\\n`}`));

  const write = (offset, value) => bench.board.debug({ action: 'write', address: hash + offset, value });
  const read = (offset, count) => bench.board.debug({ action: 'read', address: hash + offset, count }).words;
  if (isFirst) {
    // It has registers of its own for each kind: start, go on, show the digest. Here is one block with the text abc.
    for (const [kind, start, size] of [['sha1', 0x80, 16], ['sha256', 0x90, 16], ['sha384', 0xa0, 32], ['sha512', 0xb0, 32]]) {
      for (let i = 0; i < size; i++) write(i * 4, i === 0 ? 0x61626380 : i === size - 1 ? 24 : 0);
      write(start, 1);
      write(start + 8, 1);
      const digest = createHash(kind).update('abc').digest('hex');
      assert.equal(read(0, digest.length / 8).map((word) => word.slice(2)).join(''), digest, kind);
    }
  } else {
    // SHA-256 over DMA. The unit can count 63 blocks of 64 bytes. A program that asks for more must not get a gigabyte: 65 are the same as one.
    const sha = (blocks) => {
      for (const [offset, value] of [[0, 2], [0xc, blocks], [0x1c, 1]]) write(offset, value);
      return read(0x40, 8);
    };
    assert.deepEqual(sha(65), sha(1));
    assert.notDeepEqual(sha(2), sha(1));
  }

  largeNumbers(bench, large, isFirst);

  // Without this, a program that uses an unsupported radio would hang.
  bench.board.debug({ action: 'write', address: bluetooth, value: 1 });
  assert.match(bench.board.fault, /uses (?:Wi-Fi, )?Bluetooth[^]*no radio, so it stops here/);
  console.log(`ok   ${BENCHES[id].name} from its boot ROM: display, ring, buttons, knob, serial both ways, debug, large numbers, restart`);
}

{
  assert.throws(() => new Bench('esp32-c3', BENCHES['esp32-c3'].demos[0], { image: (bytes) => (bytes.set([0x32, 0x54, 0xcd, 0xab], 32), bytes) }), /has no boot loader/);

  // The chip without a board has two serial ports. The ROM prints to both, and it is there once. What only the USB port gets is there too.
  const plain = new Bench('esp32-c3', BENCHES['esp32-c3'].demos[0]).run(400);
  assert.equal(plain.log.text(Infinity).match(/ESP-ROM/g).length, 1);
  plain.board.debug({ action: 'write', address: '0x60043000', value: 0x55 });
  assert.match(plain.run(100).log.text(Infinity), /U$/, 'the USB port alone');

  // A board whose pins have names of their own. Its serial port is that on USB.
  const xiao = new Bench('xiao-esp32-c3', BENCHES['xiao-esp32-c3'].demos[0]).run(1500);
  assert.ok(xiao.last('fps') === 60 && xiao.seen.tft && bright(xiao.seen.ring) > 6, xiao.log.text());
  near(xiao.last('knob'), 2421, 3);
  xiao.tap('b');
  xiao.board.serialIn(new TextEncoder().encode('sleepy\n'));
  assert.match(xiao.run(100).log.text(), /mood: happy\n[^]*mood: sleepy/);
  console.log('ok   ESP32-C3: two serial ports or one, pins with names of their own, no program without a boot loader');
}

{
  // Fail-closed C6 image controls: missing bootloader, wrong chip (C3 image on C6), and truncated/corrupt header.
  assert.throws(() => new Bench('esp32-c6', BENCHES['esp32-c6'].demos[0], { image: (bytes) => (bytes.set([0x32, 0x54, 0xcd, 0xab], 32), bytes) }), /has no boot loader/);
  assert.throws(() => new Bench('esp32-c6', BENCHES['esp32-c3'].demos[0], { parts: [] }), /another chip/);
  assert.throws(() => new Bench('esp32-c6', BENCHES['esp32-c6'].demos[0], { image: (bytes) => ((bytes[0] = 0x00), bytes) }), /has no boot loader/);

  // Dual serial on ESP32-C6 DevKit: ROM prints to both UART0 and USB_DEVICE without duplication; USB-only byte appears too.
  const plain = new Bench('esp32-c6', BENCHES['esp32-c6'].demos[0]).run(400);
  assert.equal(plain.log.text(Infinity).match(/ESP-ROM/g).length, 1);
  plain.board.debug({ action: 'write', address: '0x6000f000', value: 0x55 });
  assert.match(plain.run(100).log.text(Infinity), /U$/, 'C6 USB port alone');

  // Seeed XIAO ESP32-C6: D0..D10 pin mapping and native USB_DEVICE serial both ways.
  const xiao = new Bench('xiao-esp32-c6', BENCHES['xiao-esp32-c6'].demos[0]).run(1500);
  assert.ok(xiao.last('fps') === 60 && xiao.seen.tft && bright(xiao.seen.ring) > 6, xiao.log.text());
  near(xiao.last('knob'), 1677, 3);
  xiao.tap('b');
  xiao.board.serialIn(new TextEncoder().encode('sleepy\n'));
  assert.match(xiao.run(100).log.text(), /mood: happy\n[^]*mood: sleepy/);

  // Waveshare ESP32-C6-LCD-1.47: own parts attach cleanly (172x320 ST7789 at col offset 34, WS2812 RGB LED, BOOT button).
  const wsBench = BENCHES['waveshare-c6-lcd-1-47'];
  const wsFiles = Object.fromEntries(Object.entries(wsBench.engine).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  const wsBoard = new Esp32(wsBench, readImage('esp32-c6-face.bin', file(BENCHES['esp32-c6'].demos[0].url), wsBench), wsFiles);
  const wsParts = Object.fromEntries(OWN['waveshare-c6-lcd-1-47'].map((spec) => [spec.id, connect(wsBoard, spec)]));
  assert.deepEqual([wsParts.screen.width, wsParts.screen.height, wsParts.screen.at], [172, 320, [34, 0]]);
  console.log('ok   ESP32-C6: dual/USB serial, XIAO D0..D10, Waveshare LCD 1.47 parts, and fail-closed image controls');
}

// What some pins are at when the chip starts decides what it does then. A wire of the plan or the BOOT button can hold them so that the program never starts: the boot ROM waits for a download, or the
// flash is out of reach. Letting go is not enough, because only the next start looks at them again.
for (const [id, wires, says, fault] of [
  ['esp32-devkitc', ['GPIO0 GND'], 'boot:0x3 (DOWNLOAD_BOOT(UART0/UART1/SDIO_REI_REO_V2))\nwaiting for download'],
  ['esp32-devkitc', ['GPIO0 GND', 'GPIO2 3V3'], 'boot:0xb (HSPI_FLASH_BOOT)', /^GPIO0 was low and GPIO2 high/],
  ['esp32-devkitc', ['GPIO12 3V3'], 'boot:0x33 (SPI_FAST_FLASH_BOOT)', /^GPIO12 was high/],
  ['esp32-s3-devkitc-1', [], 'boot:0x0 (DOWNLOAD(USB/UART0))\nwaiting for download'], // no wire: by its BOOT button
  ['esp32-c3-devkitm-1', ['GPIO9 GND', 'GPIO8 3V3'], 'boot:0x4 (DOWNLOAD(USB/UART0/1))\nwaiting for download'],
  ['esp32-c6-devkitc-1', [], 'boot:0x0 (USB_BOOT)\nwait usb download'], // the ROM calls it that while GPIO8 is low too
]) {
  const [demo] = BENCHES[id].demos;
  const plan = planOf(demo);
  const ends = wires.map((wire) => wire.split(' '));
  plan.wires.push(...ends.map(([pin, rail]) => ({ from: `mcu:${pin}`, to: `mcu:${rail}` })));
  const bench = new Bench(id, demo, { parts: [...(OWN[id] ?? []), ...partsOf(plan, id).parts] });
  const { board } = bench;
  if (!wires.length) bench.set('boot', true);
  const held = bench.run(300).log.text(Infinity);
  assert.ok(held.trimEnd().endsWith(says), `${id}, ${wires}: ${held}`);
  if (fault) assert.match(board.fault, fault);
  else assert.equal(board.fault, null);

  for (const [pin] of ends) board.pull(pin, null);
  bench.set('boot', false);
  assert.equal(bench.run(50).log.text(Infinity), held, `${id}, ${wires}: it goes on without a reset`);
  board.fault = null;
  board.power(1); // a press on reset
  assert.match(bench.run(400).log.text(Infinity).slice(held.length), /POWERON[^]*moods: calm/, `${id}, ${wires}: after a reset`);
}
console.log('ok   ESP32, S3, C3 and C6: pins that keep the chip from its program at the start, by a wire or the BOOT button, until it is reset without them');

// Busy code of an S3 becomes functions in WebAssembly. They have to do the same as the interpreter, so the picture is the same without them. It also is with room for only
// three: when that is full, all of them are forgotten, and the code that is busy then gets new ones.
{
  const [quick, few, plain] = [1500, 3, 0].map((most) => {
    const bench = new Bench('esp32-s3', BENCHES['esp32-s3'].demos[0]);
    if (most) bench.board.cpu.hot.most = most;
    else bench.board.cpu.hot = null;
    return bench.run(1000);
  });
  const { hot } = few.board.cpu;
  assert.ok(quick.board.cpu.hot.count > 5 && hot.count > 5 && hot.used <= 3, `${quick.board.cpu.hot.count} functions, ${hot.count} with little room, now ${hot.used}`);
  for (const bench of [quick, few]) {
    assert.deepEqual(bench.seen.tft.image, plain.seen.tft.image);
    assert.equal(bench.log.text(), plain.log.text());
  }
  console.log('ok   ESP32-S3: the same picture with generated functions, with few of them, and without');
}

// A program with a mistake can write anything anywhere. Here every register of every unit gets nonsense, one after the other. The chip may ignore it, start again, or stop with a
// message for the user. But its time has to go on, and nothing in the emulator may break.
for (const id of Object.keys(faces)) {
  const { board } = new Bench(id, BENCHES[id].demos[0]).run(300);
  const { cpu, unit } = board;
  const { blocks } = JSON.parse(file(BENCHES[id].engine.registers));
  const goOn = (ms, what) => {
    const end = cpu.time + ms * 1e6;
    for (let tries = 0; tries < 3 && cpu.time < end && !board.fault; tries++) board.run(end / 1e9, performance.now() + 2000); // several, because somebody may stop this test for a while
    assert.ok(cpu.time >= end || board.fault, `${id} hangs after ${what}`);
    board.fault = null;
  };
  for (const value of [0xffffffff, 0x12345678, 0]) {
    for (const [name, { base, like, registers = blocks[like].registers }] of Object.entries(blocks)) {
      if (!unit[name]) continue;
      for (const [register, { offset, row: [, count, step] = [0, 1, 0] }] of Object.entries(registers)) {
        for (const n of new Set([0, count - 1])) {
          const what = `${name}.${register} = 0x${value.toString(16)}`;
          assert.doesNotThrow(() => (cpu.store(Number(base) + Number(offset) + n * Number(step), value, 4), goOn(0.01, what)), what);
        }
      }
      goOn(1, `${name} full of 0x${value.toString(16)}`);
    }
  }
}
console.log('ok   ESP32-C3, C6 and S3: nonsense in every register, and the chip goes on');

// Sleep, with the registers written as ESP-IDF does it. button: what lets button A wake the chip from deep sleep, and which bit of WAKEUP_ENA that is. a: its pin. dc: a pin that the face drives.
// free: two pins that nobody uses, and the registers that hold them.
const naps = {
  'esp32-c3-devkitm-1': { button: [['RTC_CNTL', 'GPIO_WAKEUP', (1 << 30) | (4 << 20)]], bit: 4, a: 1, dc: 'GPIO5', boot: 'GPIO9', free: { 2: ['PAD_HOLD', 1 << 2], 8: ['DIG_PAD_HOLD', 1 << 8] } }, // GPIO1, by a low level
  'esp32-s3-devkitc-1': { button: [['RTC_IO', 'EXT_WAKEUP0', 5 << 27], ['RTC_CNTL', 'EXT_WAKEUP_CONF', 0]], bit: 1, a: 5, dc: 'GPIO14', boot: 'GPIO0', free: { 7: ['PAD_HOLD', 1 << 7], 38: ['DIG_PAD_HOLD', 1 << 17] } }, // GPIO5, the same
};
for (const [id, { button, bit, a, dc, boot, free }] of Object.entries(naps)) {
  const bench = new Bench(id, BENCHES[id].demos[0]).run(1500);
  const { board } = bench;
  const { blocks } = JSON.parse(file(BENCHES[id].engine.registers));
  const at = (unit, register) => Number(blocks[unit].base) + Number((blocks[unit].registers ?? blocks[blocks[unit].like].registers)[register].offset);
  const write = (unit, register, value) => board.debug({ action: 'write', address: at(unit, register), value: value >>> 0 });
  const sleep = (wakes, isDeep, ms = 0) => {
    write('RTC_CNTL', 'SLP_TIMER0', (board.nanos / 1e6 + ms) * 136); // the slow clock has 136 kHz
    write('RTC_CNTL', 'WAKEUP_STATE', wakes << 15);
    write('RTC_CNTL', 'DIG_PWC', isDeep ? 1 << 31 : 0);
    write('RTC_CNTL', 'STATE0', 1 << 31);
  };
  const starts = () => bench.log.text(Infinity).match(/rst:0x\w+/g).join(' ');

  // Half a second of light sleep. A watchdog that restarts the chip after 300 ms has to stand still meanwhile.
  write('TIMG1', 'WDTCONFIG1', 40000 << 16);
  write('TIMG1', 'WDTCONFIG2', 600);
  write('TIMG1', 'WDTCONFIG0', 7 << 29);
  sleep(8, false, 500);
  const before = bench.log.text(Infinity);
  assert.equal(bench.run(450).log.text(Infinity), before, 'silent while it sleeps');
  bench.run(100);
  write('TIMG1', 'WDTCONFIG0', 0);
  bench.run(2000);
  assert.equal(starts(), 'rst:0x1');
  assert.equal(bench.last('fps'), 60);
  const { RTC_CNTL: rtc, TIMG1: group, GPIO: gpio } = board.unit;
  if (group.has('WDT_USE_XTAL')) { // the C3 can take the crystal for this watchdog, and ESP-IDF does. That is half as fast
    write('TIMG1', 'WDTCONFIG0', (7 << 29) | group.field('WDT_USE_XTAL').bits);
    near((group.dog.alarm.at - board.nanos) / 1e6, 600, 1, 'when the watchdog bites');
    write('TIMG1', 'WDTCONFIG0', 0);
  }

  // Text over the serial port ends a light sleep, if the program wants that. While the button that should end it is down already, the chip doesn't fall asleep, and says so.
  sleep(0x40, false);
  bench.run(200);
  assert.ok(rtc.asleep, 'it waits for text');
  board.serialIn(new TextEncoder().encode('hello'));
  assert.deepEqual([rtc.asleep, rtc.field('WAKEUP_CAUSE').value], [null, 0x40]);
  const pin = gpio.at('PIN#', a);
  const before_ = board.cpu.regs[pin];
  board.cpu.regs[pin] = (1 << 10) | (4 << 7); // a low level wakes it
  board.drive(`GPIO${a}`, false);
  write('RTC_CNTL', 'SLP_REJECT_CONF', (1 << 30) | (4 << 12));
  sleep(4, false);
  assert.deepEqual([rtc.asleep, rtc.field('REJECT_CAUSE').value, rtc.field('WAKEUP_CAUSE').value], [null, 4, 0x40]);
  write('RTC_CNTL', 'SLP_REJECT_CONF', 0);
  board.drive(`GPIO${a}`, null);
  board.cpu.regs[pin] = before_;

  // A pin that the program holds stays as it is, whatever comes: another level, deep sleep, and a new start.
  const set = (n, level) => {
    gpio.mux.function[n].value = 1;
    gpio.connect(n);
    const bank = n > 31 ? '1' : '';
    write('GPIO', `OUT${bank}_${level ? 'W1TS' : 'W1TC'}`, 1 << (n & 31));
    write('GPIO', `ENABLE${bank}_W1TS`, 1 << (n & 31));
  };
  const levels = () => Object.keys(free).map((n) => board.strong(`GPIO${n}`));
  for (const n of Object.keys(free)) set(+n, true);
  for (const [register, bits] of Object.values(free)) write('RTC_CNTL', register, bits);
  for (const n of Object.keys(free)) set(+n, false);
  assert.deepEqual(levels(), [true, true], 'held');

  // Deep sleep until somebody presses the button. The pins have no power then, and the program starts from the beginning. The boot button is down too: that only counts at power-on.
  for (const [unit, register, value] of button) write(unit, register, value);
  assert.notEqual(board.strong(dc), null);
  sleep(bit, true);
  bench.run(5000);
  assert.equal(board.strong(dc), null, 'no power on the pins');
  assert.deepEqual(levels(), [true, true], 'held in deep sleep');
  assert.equal(starts(), 'rst:0x1');
  board.drive(boot, false);
  bench.tap('a');
  board.drive(boot, null);
  assert.equal(starts(), 'rst:0x1 rst:0x5');
  bench.run(1500);
  assert.deepEqual(levels(), [true, true], 'held after a new start');
  for (const [register] of Object.values(free)) write('RTC_CNTL', register, 0);
  assert.deepEqual(levels(), [null, null], 'let go');
  assert.equal(bench.log.text(Infinity).match(/moods: calm/g).length, 2);
  assert.equal(bench.last('fps'), 60);

  // A timer keeps what it has counted when the program slows down the chip: 100 ms with 1 MHz, then 100 ms with half of that.
  write('TIMG0', 'T0CONFIG', (3 << 30) | (80 << 13));
  bench.run(100);
  write('SYSTEM', 'SYSCLK_CONF', 0);
  bench.run(100);
  write('TIMG0', 'T0UPDATE', 1 << 31);
  near(Number(board.debug({ action: 'read', address: at('TIMG0', 'T0LO') }).words[0]), 150_000, 100, 'what the timer has counted');
}
console.log('ok   ESP32-C3 and S3: light sleep that the clock or text ends, one that is refused, deep sleep until a button is pressed, pins that are held, and a timer while the clock changes');

// ESP32-C6 PMU sleep, UART wakeup, reject, LP_AON GPIO hold, deep sleep EXT1 wakeup, and PCR timer clock switch.
{
  const id = 'esp32-c6-devkitc-1';
  const bench = new Bench(id, BENCHES[id].demos[0]).run(1500);
  const { board } = bench;
  const { blocks } = JSON.parse(file(BENCHES[id].engine.registers));
  const at = (unit, register) => Number(blocks[unit].base) + Number((blocks[unit].registers ?? blocks[blocks[unit].like].registers)[register].offset);
  const write = (unit, register, value) => board.debug({ action: 'write', address: at(unit, register), value: value >>> 0 });
  const sleep = (wakes, isDeep, ms = 0) => {
    const ticks = Math.floor(((board.nanos / 1e6 + ms) * 136));
    write('LP_TIMER', 'TAR0_LOW', ticks >>> 0);
    write('LP_TIMER', 'TAR0_HIGH', (ms ? (1 << 31) : 0) | Math.floor(ticks / 2 ** 32));
    write('PMU', 'SLP_WAKEUP_CNTL2', wakes);
    write('PMU', 'HP_SLEEP_DIG_POWER', isDeep ? 1 << 31 : 0);
    write('PMU', 'SLP_WAKEUP_CNTL0', 1 << 31);
  };
  const starts = () => bench.log.text(Infinity).match(/rst:0x\w+/g).join(' ');
  const { PMU: pmu, GPIO: gpio } = board.unit;

  // Light sleep woken by LP_TIMER.
  sleep(0x10, false, 300);
  const before = bench.log.text(Infinity);
  assert.equal(bench.run(250).log.text(Infinity), before, 'C6 silent while in light sleep');
  bench.run(100);
  assert.equal(pmu.asleep, null);
  assert.equal(starts(), 'rst:0x1');

  // Light sleep woken by UART0, and sleep rejection when wake pin is already active.
  sleep(0x40, false);
  bench.run(100);
  assert.ok(pmu.asleep, 'C6 waits for UART0 text');
  board.serialIn(new TextEncoder().encode('hi'));
  assert.deepEqual([pmu.asleep, board.cpu.regs[pmu.hasWoken]], [null, 0x40]);

  const pin2 = gpio.at('PIN#', 2);
  const savedPin2 = board.cpu.regs[pin2];
  board.cpu.regs[pin2] = (1 << 10) | (4 << 7); // low level wakes GPIO2
  board.drive('GPIO2', false);
  write('PMU', 'SLP_WAKEUP_CNTL1', (1 << 31) | 4);
  sleep(4, false);
  assert.deepEqual([pmu.asleep, board.cpu.regs[pmu.rejectCause]], [null, 4]);
  write('PMU', 'SLP_WAKEUP_CNTL1', 0);
  write('PMU', 'SLP_WAKEUP_CNTL4', 1 << 31);
  assert.equal(board.cpu.regs[pmu.rejectCause], 0);
  board.drive('GPIO2', null);
  board.cpu.regs[pin2] = savedPin2;

  // LP_AON.GPIO_HOLD0 holds GPIO4 across deep sleep and reboot while unheld GPIO7 loses power, woken by EXT1 on GPIO2.
  const driveOut = (n, level) => {
    gpio.mux.function[n].value = 1;
    gpio.connect(n);
    write('GPIO', level ? 'OUT_W1TS' : 'OUT_W1TC', 1 << n);
    write('GPIO', 'ENABLE_W1TS', 1 << n);
  };
  driveOut(4, true);
  write('LP_AON', 'GPIO_HOLD0', 1 << 4);
  driveOut(4, false);
  assert.equal(board.strong('GPIO4'), true, 'C6 GPIO4 held');

  write('LP_AON', 'EXT_WAKEUP_CNTL', (1 << 14) | ((1 << 2) << 15)); // EXT1 on GPIO2 active low
  sleep(2, true);
  bench.run(2000);
  assert.equal(board.strong('GPIO7'), null, 'C6 unheld pin cut in deep sleep');
  assert.equal(board.strong('GPIO4'), true, 'C6 held pin kept in deep sleep');
  assert.equal(starts(), 'rst:0x1');
  bench.tap('a'); // button A is GPIO2
  assert.equal(starts(), 'rst:0x1 rst:0x5');
  bench.run(1500);
  assert.equal(board.strong('GPIO4'), true, 'C6 held pin kept after wake');
  write('LP_AON', 'GPIO_HOLD0', 0);
  assert.equal(board.strong('GPIO4'), null, 'C6 GPIO4 released');
  assert.equal(bench.last('fps'), 60);

  // TIMG0 keeps its count when PCR switches its clock source between 80 MHz and 40 MHz.
  write('PCR', 'TIMERGROUP0_TIMER_CLK_CONF', (1 << 22) | (1 << 20)); // 80 MHz
  write('TIMG0', 'T0CONFIG', (3 << 30) | (80 << 13)); // 1 MHz
  bench.run(100);
  write('PCR', 'TIMERGROUP0_TIMER_CLK_CONF', 1 << 22); // 40 MHz -> 0.5 MHz
  bench.run(100);
  write('TIMG0', 'T0UPDATE', 1 << 31);
  near(Number(board.debug({ action: 'read', address: at('TIMG0', 'T0LO') }).words[0]), 150_000, 100, 'C6 timer across PCR clock switch');
  console.log('ok   ESP32-C6: PMU light/deep sleep (timer, UART, reject, EXT1), LP_AON GPIO hold, and PCR timer clock switch');
}

// A list of the DMA unit may lead back to itself. The real chip works on that in the background. Here it stops the program and says why, and the page goes on. As long as the
// unit that gets the bytes takes only a certain number, nothing is wrong with such a list.
{
  const bench = new Bench('esp32-s3', BENCHES['esp32-s3'].demos[0]).run(300);
  const { board } = bench;
  const [list, link] = [0x3fcf0000, 0x6003f200]; // RAM that the demo doesn't use, and OUT_LINK of a channel that it doesn't use. OUT_PERI_SEL is 0x28 behind that
  const spi = [[0x60025010, 1 << 27], [0x60025030, 1 << 28], [0x6002501c, 8191], [0x60025000, 1 << 24]]; // SPI3 sends 1 KB
  const lcd = [[0x60041014, (1 << 27) | (1 << 24) | (1 << 13)]]; // LCD_CAM sends until the list ends
  for (const [length, unit, start, fault] of [[64, 1, spi, null], [0, 1, spi, /DMA transfer without an end/], [4095, 5, lcd, /DMA transfer without an end/]]) {
    const descriptor = [[list, (length << 12) | 4095], [list + 4, list + 256], [list + 8, list]]; // the last one is the address of the next descriptor
    for (const [address, value] of [...descriptor, [link + 0x28, unit], [link, (1 << 21) | (list & 0xfffff)], ...start]) board.debug({ action: 'write', address, value });
    if (fault) assert.match(board.fault, fault);
    else assert.equal(board.fault, null);
    board.fault = null;
    bench.run(1); // so that the unit is done with it
  }
  console.log('ok   ESP32-S3: a DMA transfer without an end stops the program, not the page');
}

// The same for the Picos: programs that write some values to some addresses and then go round in a circle. The page has to get its turn, and nothing in the emulator may break.
for (const [id, { watchdog, pll, clocks, force }] of Object.entries({
  pico: { watchdog: 0x40058000, pll: 0x40028000, clocks: 0x40008000, force: 0x4005403c },
  pico2: { watchdog: 0x400d8000, pll: 0x40050000, clocks: 0x40010000, force: 0x400b0044 }, // INTF of the timer: it interrupts until somebody takes that back
})) {
  const wasm = file(BENCHES[id].engine.wasm);
  const first = id === 'pico' ? 0x100 : 0; // where the table of handlers begins. Five of its words are what the boot ROM of the RP2350 wants to find in a program
  const start = (...writes) => {
    const code = Uint16Array.of(0x4770, 0x46c0, 0xa200 + writes.length, ...writes.flatMap(() => [0xca03, 0x6001]), 0xe7fe); // a handler: bx lr. Then adr r2, and for each: ldm r2!, {r0, r1}; str r1, [r0]
    const image = new Uint32Array(256);
    image.set([0x20040000, 0x10000049 + first, 0xffffded3, 0x10210142, 0x1ff, 0, 0xab123579], first / 4);
    image.set([0x10000045 + first, ...new Uint32Array(code.buffer), ...writes.flat()], first / 4 + 16);
    const board = new Pico(BENCHES[id], new Uint8Array(image.buffer), { wasm });
    return Object.assign(board, { circle: 0x1000004a + first + 4 * writes.length });
  };
  const goOn = (board, what) => {
    for (let tries = 0; tries < 5 && board.nanos < 5e7 && !board.fault; tries++) board.run(0.05, performance.now() + 2000);
    assert.ok(board.fault === null && board.nanos >= 5e7, `${id}, ${what}: ${board.nanos} ns, ${board.fault}`);
    return board;
  };
  const isThrough = (board, what) => assert.equal(goOn(board, what).chip.core.get(0, 15) >>> 0, board.circle, `${id}, ${what}: where the program is`);

  // It starts the chip over at once, again and again.
  for (const write of [[0xe000ed0c, 0x05fa0004], [watchdog, 0x80000000]]) {
    const board = start(write);
    const { chip } = board;
    const { reset } = chip;
    let count = 0;
    chip.reset = () => (count++, reset.call(chip));
    for (let tries = 0; tries < 50 && count < 2; tries++) board.run(1, performance.now() + 100);
    assert.ok(count > 1 && board.fault === null, `${id}: ${count} restarts, ${board.fault}`);
  }

  // 3 GHz, while a PIO machine runs. Then 256 MHz, and the longest round of the tick timer: 2^24 microseconds, which are 2^32 cycles.
  const clock = (feedback, divider) => [[pll + 8, feedback], [pll + 12, (divider << 16) | (1 << 12)], [clocks + 0x3c, 1]];
  const fast = start([0x50200000, 1], ...clock(250, 1));
  fast.run(0.05, performance.now() + 2000);
  assert.match(fast.fault, /more than 1 GHz/);
  isThrough(start(...clock(64, 3), [0xe000e014, 0xffffff], [0xe000e018, 0], [0xe000e010, 1]), 'the longest tick');

  // DMA that reads where nothing is, then one that writes there. CTRL says which of the two it was.
  for (const [from, errors] of [[0x30000000, 0b110], [0x20000000, 0b101]]) {
    const board = start([0x50000000, from], [0x50000004, 0x30000000], [0x50000008, 4], [0x5000000c, 0xffffffff]);
    isThrough(board, 'DMA to nowhere');
    const [{ ctrl, active }] = board.mcu.dma.channels;
    assert.deepEqual([ctrl >>> 29, !!active], [errors, false], `${id}: CTRL is 0x${(ctrl >>> 0).toString(16)}`);
  }

  // What one processor has sent the other is gone after a restart: a word, and on the Pico 2 also a ring at the doorbell.
  const { chip, mcu } = start();
  for (const address of id === 'pico' ? [0xd0000054] : [0xd0000054, 0xd0000180]) mcu.writeUint32(address, 1);
  const calls = () => chip.levels[1].filter(Boolean).length; // interrupts that the second one sees
  const before = calls();
  chip.reset();
  assert.deepEqual([before, calls()], [id === 'pico' ? 1 : 2, 0], `${id}: calls for the second processor before and after a restart`);

  // An interrupt that its handler doesn't clear comes back for ever.
  goOn(start([force, 1], [0xe000e100, 1]), 'an interrupt that stays');
}
console.log('ok   Raspberry Pi Pico and Pico 2: restarts without end, 3 GHz, the longest tick, DMA to nowhere, an interrupt that stays, and the page goes on');

// And for the Uno, with what sketches really do: Serial.begin() a second time, a restart by the watchdog in the middle of printing, wdt_enable() in loop(), and printing without a look at whether
// there is room.
{
  const [PIND, DDRD, TCCR0A, TCCR0B, OCR0A, WDTCSR, UCSR0A, UCSR0B, UBRR0L, UDR0] = [0x29, 0x2a, 0x44, 0x45, 0x47, 0x60, 0xc0, 0xc1, 0xc4, 0xc6];
  const put = (address, value) => [0xe080 | ((value & 0xf0) << 4) | (value & 0x0f), 0x9380, address]; // ldi r24, value; sts address, r24
  const until = (bit) => [0x9180, UCSR0A, 0xff80 | bit, 0xcffc]; // lds r24, UCSR0A; sbrs r24, bit; rjmp back
  const [ROOM, SENT] = [5, 6];
  const print = (letter) => [...until(ROOM), ...put(UDR0, letter.charCodeAt(0))];
  const begin = [...put(UCSR0A, 2), ...put(UBRR0L, 16), ...put(UCSR0B, 0x18)]; // 117647 baud
  const start = (once, again = []) => {
    const code = Uint16Array.from([...once, ...again, 0xc000 | (-(again.length + 1) & 0xfff)]); // rjmp
    return new Avr(BENCHES.uno, new Uint8Array(code.buffer), { registers: JSON.parse(file(BENCHES.uno.engine.registers)) });
  };
  const says = (board, ms) => (board.run(ms / 1000, Infinity), String.fromCharCode(...board.serialOut));

  assert.equal(says(start([...begin, ...print('a'), ...until(SENT), ...begin, ...print('b')]), 5), 'ab', 'after a second Serial.begin()');
  const [SREG, RAM] = [0x5f, 0x100];
  const note = [DDRD, SREG].flatMap((address, i) => [0x9180, address, 0x9380, RAM + i]); // lds r24, address; sts RAM + i, r24
  const bites = start([...note, ...begin, ...put(DDRD, 0x40), 0x9478, ...print('s'), ...put(WDTCSR, 0x18), ...put(WDTCSR, 0x08)], print('x')); // sei. After 16 ms
  assert.match(says(bites, 70), /^(sx{180,190}){4}sx+$/, 'the watchdog starts it over');
  assert.deepEqual([...bites.cpu.data.subarray(RAM, RAM + 2)], [0, 0], 'no outputs and no interrupts at the start');

  const flood = start(begin, [...put(WDTCSR, 0x18), ...put(WDTCSR, 0x0f), ...put(UDR0, 0x78)]);
  near(says(flood, 50).length, 588, 5, 'as many bytes as go over the wire in 50 ms');
  let events = 0;
  for (let event = flood.cpu.nextClockEvent; event; event = event.next) events++;
  assert.ok(events < 5, `${events} events wait`);

  // Timer 0 counts what the program does on pin 4, and changes pin 6 with every second pulse.
  const counts = start([...put(DDRD, 0x50), ...put(OCR0A, 1), ...put(TCCR0A, 0x42), ...put(TCCR0B, 7)], put(PIND, 0x10));
  const seen = { D4: 0, D6: 0 };
  for (const pin of Object.keys(seen)) counts.watch(pin, (level) => (seen[pin] += pin === 'D6' || level));
  counts.run(0.001, Infinity);
  assert.ok(seen.D4 > 1000, `${seen.D4} pulses`);
  near(seen.D6, seen.D4 / 2, 1, 'pulses that a timer counts beside a pin that it moves');
  console.log('ok   Arduino Uno: Serial.begin() twice, a restart by the watchdog while it prints, wdt_enable() in loop(), and a timer that counts pulses');
}

// A round display with touch: a face that looks at the finger, and winks when it is poked in the eye.
{
  const pins = { SCK: 'GP10', MOSI: 'GP11', CS: 'GP9', DC: 'GP8', RST: 'GP12', BL: 'VCC', T_SDA: 'GP4', T_SCL: 'GP5', T_INT: 'GP6', T_RST: 'GP7' };
  const demo = { name: 'pico-face.uf2', url: '/static/firmware/pico-face.uf2' };
  const on = (type) => new Bench('pico', demo, { parts: [{ id: 'face', type, size: '240x240', pins }, { id: 'mood', type: 'button', pins: { 1: 'GP14', 2: 'GND' } }] }).run(1200);
  const bench = on('gc9a01-touch');
  const color = (x, y) => [...bench.seen.face.image.slice((y * 240 + x) * 4, (y * 240 + x) * 4 + 4)];
  const isLike = (got, want, what) => got.forEach((value, i) => near(value, want[i], 40, `${what}, ${['red', 'green', 'blue', 'alpha'][i]}`));
  const [CYAN, GOLD, DARK] = [[105, 215, 250, 255], [255, 210, 85, 255], [0, 0, 0, 255]];
  for (const [x, what] of [[76, 'the left eye'], [164, 'the right eye']]) isLike(color(x, 85), CYAN, what);
  for (const [x, y, what] of [[120, 85, 'between the eyes'], [2, 2, 'beside the round glass']]) isLike(color(x, y), DARK, what);

  // A finger on the left eye: the program reads where it is, and shuts that eye.
  bench.set('face', [76.5 / 240, 103.5 / 240]);
  assert.match(bench.run(600).log.text(), /finger 76,103/, 'the program hears of the finger');
  assert.ok(lit({ image: bench.seen.face.image.filter((_, i) => (i >> 2) % 240 < 100 && i >> 2 < 90 * 240) }) === 0, 'the eye under the finger is shut');
  bench.set('face', null);
  bench.tap('mood');
  isLike((bench.run(1000), color(164, 85)), GOLD, 'the button changes its mood');
  assert.ok(bench.last('fps') >= 59, `${bench.last('fps')} pictures a second`);

  // On a display with another controller, the same program gives wrong colours, as it would on a real one.
  const other = on('st7789').seen.face.image;
  assert.ok(other[(85 * 240 + 76) * 4] > other[(85 * 240 + 76) * 4 + 2] + 60, 'a setup for another display gives true colours');
  console.log('ok   Raspberry Pi Pico: GC9A01 round display at 60 pictures a second, CST816S touch');
}

// SPI without DMA, byte after byte. An OLED and a touch panel share the wires. Every byte arrives, also where the engine lets the time of a waiting loop pass at
// once. And what a program writes to the boot ROM at address 0, as TinyUSB does, never gets onto the bus: the panel would seem to answer with zeros.
{
  const bus = { SCK: 'GP18', MOSI: 'GP19' };
  const touch = { T_CLK: bus.SCK, T_DIN: bus.MOSI, T_DO: 'GP16', T_CS: 'GP22', T_IRQ: 'GP26' };
  const parts = [
    { id: 'oled', type: 'ssd1306', size: '128x64', pins: { ...bus, CS: 'GP17', DC: 'GP20', RST: 'GP21' } },
    { id: 'glass', type: 'ili9341', size: '240x320', pins: { SCK: 'GP10', MOSI: 'GP11', CS: 'GP9', DC: 'GP8', RST: 'GP12', ...touch } },
  ];
  const bench = new Bench('pico', { name: 'pico-spi.uf2', url: '/static/firmware/pico-spi.uf2' }, { parts });
  bench.set('glass', [0.25, 0.75]);
  bench.run(500);
  assert.ok(bench.last('pictures') >= 40, `the program hangs after ${bench.last('pictures')} pictures`);
  assert.equal(lit(bench.seen.oled), 128 * 64, 'pixels on the OLED');
  near(bench.last('x'), 2951, 20, 'the finger, across');
  near(bench.last('y'), 2833, 20, 'the finger, down');
  console.log('ok   Raspberry Pi Pico: SPI without DMA, an SSD1306 and an XPT2046 on the same wires');
}

// A weather station on e-paper. Its three sensors share a bus that the program moves by hand, and one of them measures what a knob gives.
{
  const plan = {
    parts: [{ id: 'mcu', type: 'pico' }, { id: 'air', type: 'bme280', address: '0x76' }, { id: 'motion', type: 'mpu6050', address: '0x68' }, { id: 'meter', type: 'ads1115', address: '0x48' }, { id: 'half', type: 'potentiometer' }],
    wires: [['air:SDA', 'mcu:GP4'], ['air:SCL', 'mcu:GP5'], ['motion:SDA', 'mcu:GP4'], ['motion:SCL', 'mcu:GP5'], ['meter:SDA', 'mcu:GP4'], ['meter:SCL', 'mcu:GP5'], ['half:OUT', 'meter:A0']].map(([from, to]) => ({ from, to })),
  };
  for (const [id, power] of [['air', 'VIN'], ['motion', 'VCC'], ['meter', 'VDD'], ['half', 'VCC']]) plan.wires.push({ from: `${id}:${power}`, to: 'mcu:3V3' }, { from: `${id}:GND`, to: 'mcu:GND' });
  const paper = { id: 'paper', type: 'ssd1680', size: '250x122', pins: { SCK: 'GP10', MOSI: 'GP11', CS: 'GP9', DC: 'GP8', RST: 'GP12', BUSY: 'GP13' } };
  const demo = { name: 'pico-weather.uf2', url: '/static/firmware/pico-weather.uf2' };
  const start = () => new Bench('pico', demo, { parts: [paper, ...partsOf(plan, 'pico').parts] });
  const bench = start();
  const weather = (temperature, humidity, pressure, percent) => (bench.set('air', { temperature, humidity, pressure }), bench.set('half', percent));
  const all = [0, 0, 250, 122];
  const [TITLE, DEGREES] = [[0, 0, 180, 15], [0, 20, 180, 76]];
  const ink = ([x0, y0, x1, y1]) => bench.seen.paper.image.filter((value, i) => i % 4 === 1 && value < 100 && (i >> 2) % 250 >= x0 && (i >> 2) % 250 < x1 && i >> 2 >= y0 * 250 && i >> 2 < y1 * 250).length;

  // To show a whole new picture, the paper turns all black and all white first.
  bench.set('motion', { roll: 0, pitch: 0, turning: 0 });
  weather(22.5, 45, 1013, 59.25);
  assert.equal(bench.run(900).seen.paper && ink(all), 250 * 122, 'the paper turns black');
  assert.equal(bench.run(400).seen.paper && ink(all), 0, 'and white');
  assert.match(bench.seen.paper.note, /changing/);
  bench.run(2700);
  assert.equal(bench.seen.paper.note, undefined, 'after four seconds the picture stands');
  for (const [name, want, by] of [['temp', 22.5, 0.11], ['humidity', 45, 1], ['pressure', 1013, 1], ['battery', 3.91, 0.01]]) near(bench.last(name), want, by, name);

  // Then only what is different gets new ink, and nothing flashes.
  const [title, degrees] = [ink(TITLE), ink(DEGREES)];
  assert.ok(title > 2000 && degrees > 1500, `${title} dark pixels in the title, ${degrees} in the temperature`);
  weather(-8.4, 100, 990, 50);
  for (let i = 0; i < 30; i++) assert.equal(bench.run(40).seen.paper && ink(TITLE), title, 'the title flashes');
  assert.ok(Math.abs(ink(DEGREES) - degrees) > 200, 'the temperature is still the old one');

  // The tilt sensor says that it hangs upside down, so the title goes to the other edge.
  bench.set('motion', { roll: 180, pitch: 0, turning: 0 });
  bench.run(1500);
  assert.equal(ink(TITLE.map((v, i) => (i % 2 ? 122 : 250) - v).toSpliced(0, 4, 70, 107, 250, 122)), title, 'its picture is turned');

  // Without power, or while the program starts over, the picture stays.
  const again = start().parts.paper;
  again.keep(bench.parts.paper);
  const { image, note } = again.look(0);
  assert.deepEqual(image, bench.seen.paper.image);
  assert.match(note, /not used it yet/);
  console.log('ok   Raspberry Pi Pico: SSD1680 e-paper, and BME280, MPU-6050 and ADS1115 on one I2C bus moved by hand');
}

// The MPU-6050 measures once, when a read starts. A virtual ESP32 gets all 14 bytes at one instant, and the turning has to be in there, too. Some programs only read one axis.
{
  const board = { nanos: 0, drive() {}, pull() {}, i2c() {} };
  const motion = new Mpu6050({ address: '0x68' });
  motion.attach(board, {});
  const read = (register, count) => {
    motion.start(false), motion.write(register), motion.start(true);
    return Array.from({ length: count }, () => (((motion.read() << 8) | motion.read()) << 16) >> 16);
  };
  motion.start(false), motion.write(0x6b), motion.write(0); // awake
  read(0x3b, 7);
  motion.set({ roll: 15, pitch: 0, turning: 100 });
  board.nanos += 10e6;
  const [, y, z, , rolling, , turning] = read(0x3b, 7);
  near((rolling / 131) * 0.01, (Math.atan2(y, z) * 180) / Math.PI, 0.01, 'how far it has tilted in 10 ms, by the gyroscope and by the acceleration');
  near(turning / 131, 100, 0.1, 'how fast it turns');
  motion.set({ roll: 15, pitch: 0, turning: -50 });
  board.nanos += 10e6;
  near(read(0x47, 1)[0] / 131, -50, 0.1, 'the same, with nothing else read');
  console.log('ok   MPU-6050: tilt and turning from the same moment, all at once or one axis alone');
}

// To save a battery, people power a sensor from a pin of the chip. It works while the program holds that pin high.
{
  const start = (id, demo, end, pin) => {
    const plan = planOf(demo);
    plan.wires.find(({ from }) => from === end).to = `mcu:${pin}`;
    return new Bench(id, demo, { parts: partsOf(plan, id).parts });
  };
  // A pin that is tied to a rail takes nobody the power. A part with nothing but a pin for its ground has none.
  const tied = planOf(BENCHES.uno.demos[0]);
  tied.wires.push({ from: 'mcu:D8', to: 'bb:tp' }, { from: 'mcu:D10', to: 'bb:tn' });
  assert.ok(partsOf(tied, 'uno').parts.every(({ dead, feed }) => !dead && !feed), 'with D8 and D10 on the rails');
  tied.wires.find(({ from }) => from === 'temp:GND').to = 'mcu:D7';
  assert.deepEqual(partsOf(tied, 'uno').parts.filter(({ dead }) => dead).map(({ id }) => id), ['temp'], 'with the ground of the TMP36 on D7');
  // The program lights the lamp on D13 for a moment every second. Without power a TMP36 gives 0 V, which would be 50 degrees below zero.
  const uno = start('uno', BENCHES.uno.demos[0], 'temp:VCC', 'D13').run(3000);
  assert.deepEqual(new Set([...uno.log.series.get('temp').points(0)].map(([, celsius]) => celsius)), new Set([-50, 23.2]), 'the TMP36 on D13');
  // The weather station holds GP12 high from its start on, never touches GP15, and pulls GP8 low for each command to its display.
  const station = (pin) => {
    const pico = start('pico', BENCHES.pico.demos.find(({ name }) => name === 'pico-weather.uf2'), 'air:VIN', pin);
    pico.set('air', { temperature: -8.4, humidity: 80, pressure: 990 });
    return pico.run(1800);
  };
  near(station('GP12').last('temp'), -8.4, 0.11, 'the BME280 on GP12');
  assert.match(station('GP15').log.text(), /There is no BME280/);
  near(station('GP8').last('temp'), 26.5, 0.11, 'the BME280 on GP8 has forgotten its settings and gives what it starts with');
  console.log('ok   sensors that get their power from a pin: a TMP36 on the Arduino Uno, a BME280 on the Raspberry Pi Pico');
}

// A button with a resistor of its own instead of the one in the chip, and a wire to ground that chooses something: the pins read as on a real board.
{
  const plan = planOf(BENCHES.uno.demos[0]);
  plan.parts.push({ id: 'up', type: 'resistor', value: '10k' }, { id: 'down', type: 'resistor', value: '10k' }, { id: 'c', type: 'button', size: '6mm' }, { id: 'd', type: 'button', size: '6mm' });
  const wires = ['up:1 mcu:D8', 'up:2 mcu:5V', 'c:1 mcu:D8', 'c:2 mcu:GND', 'down:1 mcu:D7', 'down:2 mcu:GND', 'd:1 mcu:D7', 'd:2 mcu:5V', 'mcu:D10 mcu:GND', 'mcu:D11 mcu:5V'];
  plan.wires.push(...wires.map((wire) => wire.split(' ')).map(([from, to]) => ({ from, to })));
  const bench = new Bench('uno', BENCHES.uno.demos[0], { parts: partsOf(plan, 'uno').parts }).run(50);
  const read = () => ['D8', 'D7', 'D10', 'D11'].map((pin) => bench.board.level(pin));
  assert.deepEqual(read(), [true, false, false, true]);
  bench.set('c', true);
  bench.set('d', true);
  assert.deepEqual(read(), [false, true, false, true], 'both pressed');
  bench.set('c', false);
  bench.set('d', false);
  assert.deepEqual(read(), [true, false, false, true], 'both let go');
  console.log('ok   Arduino Uno: buttons with a pull-up and a pull-down of their own, pins wired to ground and to the supply');
}

// A parrot: it repeats through an I2S amplifier what it hears through an I2S microphone, but higher. The clock on these wires is so fast that its edges don't go their way
// one by one, but only as long as nobody else is there. With somebody else it has to sound exactly the same.
{
  const parts = [
    { id: 'mic', type: 'inmp441', pins: { SCK: 'GP18', WS: 'GP19', SD: 'GP21', LR: 'GND' } },
    { id: 'amp', type: 'max98357a', pins: { BCLK: 'GP18', LRC: 'GP19', DIN: 'GP20' } },
  ];
  const [alone, watched] = [false, true].map((isWatched) => {
    const bench = new Bench('pico', { name: 'pico-parrot.uf2', url: '/static/firmware/pico-parrot.uf2' }, { parts });
    if (isWatched) bench.board.watch('GP18', () => {});
    bench.set('mic', 30);
    bench.run(300);
    assert.deepEqual([bench.seen.mic.hz, bench.seen.amp.hz, bench.seen.amp.level], [440, 0, 0], 'it listens to the test tone, and says nothing yet');
    near(bench.seen.mic.level, 0.3, 0.01, 'how loud the microphone hears it');
    near(parseFloat(bench.board.pin.GP18.meter.rhythm(bench.board.nanos)), 512e3, 4e3, 'the clock of the bus, in Hz');
    bench.set('mic', 0);
    bench.run(700);
    assert.match(bench.log.text(), /heard:0\.\d/);
    near(bench.seen.amp.hz, 660, 3, 'the voice of the parrot');
    assert.ok(bench.seen.amp.level > 0.5 && bench.seen.amp.rate === 8000 && bench.seen.amp.sound.length > 0, 'it is loud');
    return bench;
  });
  assert.deepEqual(alone.seen.amp, watched.seen.amp);
  assert.equal(alone.log.text(), watched.log.text());
  console.log('ok   Raspberry Pi Pico: INMP441 microphone and MAX98357A amplifier on one I2S bus, the same sound with and without somebody else on it');
}

// The face with the same voice, on a chip with an I2S unit: it hears and speaks at the same time, moves its mouth, and draws as many pictures as without.
{
  const bench = new Bench('esp32-s3-devkitc-1', BENCHES['esp32-s3-devkitc-1'].demos[1]);
  const mouth = () => bench.seen.tft.image.filter((value, i) => i % 4 === 1 && value > 120 && Math.abs(((i >> 2) % 240) - 120) < 40 && Math.abs((i >> 2) / 240 - 175) < 25).length;
  bench.set('mic', 0);
  bench.run(1200);
  const shut = mouth();
  bench.set('mic', 30);
  bench.run(400);
  assert.deepEqual([bench.seen.mic.hz, bench.seen.amp.level], [440, 0], 'it listens to the test tone, and says nothing yet');
  bench.set('mic', 0);
  bench.run(800);
  assert.match(bench.log.text(), /heard:0\.\d/);
  near(bench.seen.amp.hz, 660, 3, 'its voice');
  assert.ok(bench.seen.amp.level > 0.5 && bench.seen.amp.rate === 8000, JSON.stringify(bench.seen.amp));
  assert.ok(shut > 20 && mouth() > shut * 2, `the mouth has ${shut} bright pixels when shut, and ${mouth()} while it speaks`);
  assert.equal(bench.run(1000).last('fps'), 60);
  const flags = ['0x6003f0c8', '0x6003f128'].map((address) => +bench.board.debug({ action: 'read', address }).words[0]);
  assert.deepEqual(flags, [3, 3], 'IN_DONE and IN_SUC_EOF, OUT_DONE and OUT_EOF of DMA channel 1. An ESP32-C3 has other bits for them');

  // A program with a mistake doesn't hang the page: 80 million samples a second, each direction waits for the clock of the other, and an interrupt after each byte.
  for (const [offset, value] of [[0x34, 0x34000001], [0x30, 0x34000001], [0x2c, 0], [0x28, 0], [0x64, 1], [0x24, 0x0808b20c], [0x20, 0x8940c]]) bench.board.debug({ action: 'write', address: 0x6000f000 + offset, value });
  const { nanos } = bench.board;
  const began = performance.now();
  bench.board.run((nanos + 5e6) / 1e9, began + 3000);
  assert.ok(bench.board.nanos > nanos && bench.board.fault === null, `${bench.board.nanos - nanos} ns, ${bench.board.fault}`);
  assert.ok(performance.now() - began < 6000, 'it comes back in time');
  console.log('ok   ESP32-S3: microphone and amplifier on its I2S unit, both at once, with 60 pictures a second');
}

// A program that prints more than fits into the serial port waits for the interrupt that says there is room again. Arduino leaves the limit for it at 0, which means: when none is left.
for (const id of Object.keys(faces)) {
  const { board } = new Bench(id, BENCHES[id].demos[0]).run(300);
  const UART1 = board.unit.UART1.block.base; // the program doesn't use it
  const write = (offset, value) => board.debug({ action: 'write', address: UART1 + offset, value });
  const hasRoom = () => (Number(board.debug({ action: 'read', address: UART1 + 8 }).words[0]) & 2) !== 0;
  write(0x14, 100); // at least 200,000 bits a second
  write(0x24, 0);
  write(0xc, 2);
  for (let i = 0; i < 128; i++) write(0, 65);
  assert.equal(hasRoom(), false, id);
  board.run(board.nanos / 1e9 + 0.01, Infinity);
  assert.equal(hasRoom(), true, `${id}: its program would wait for ever`);
}
console.log('ok   ESP32, C3, C6 and S3: a program that prints more than fits into the serial port goes on');

// USB Serial/JTAG (HWCDC) multi-packet TX on ESP32-C3, ESP32-C6 and ESP32-S3: host IN tokens must wake IN_TOKEN_REC_IN_EP1,
// a full 64-byte packet must leave SERIAL_IN_EP_DATA_FREE=0 across a trailing WR_DONE RMW, and >64-byte writes
// (64, 100, 256 bytes and back-to-back bursts) must drain cleanly via SERIAL_IN_EMPTY wakeups with zero dropped bytes.
for (const id of ['xiao-esp32-c3', 'xiao-esp32-c6', 'xiao-esp32-s3']) {
  const bench = new Bench(id, BENCHES[id].demos[0]).run(300);
  const { board } = bench;
  const usb = board.unit.USB_DEVICE;
  const base = usb.block.base;
  const [EP1, EP1_CONF, INT_RAW, INT_ST, INT_ENA, INT_CLR] = [0x00, 0x04, 0x08, 0x0c, 0x10, 0x14].map((o) => base + o);
  const load = (addr) => board.cpu.load(addr, 4) >>> 0;
  const store = (addr, val) => board.cpu.store(addr, val >>> 0, 4);
  const stepUs = (us) => board.run(board.nanos / 1e9 + us / 1e6, Infinity);

  // Stop the demo from writing to USB_DEVICE while we drive the hardware registers directly.
  board.cpu.core.stall(0, true);
  if (board.rtc.cores.length > 1) board.cpu.core.stall(1, true);
  stepUs(100);
  board.serialOut.length = 0;

  // 1. Periodic host EP1 IN tokens raise IN_TOKEN_REC_IN_EP1_INT (0x100) so Arduino HWCDC sees the host connected.
  store(INT_CLR, 0x7ffff);
  store(INT_ENA, 0x108);
  assert.equal(load(INT_RAW) & 0x100, 0, `${id}: IN_TOKEN cleared`);
  stepUs(2000);
  assert.notEqual(load(INT_RAW) & 0x100, 0, `${id}: IN_TOKEN_REC_IN_EP1_INT_RAW must fire`);
  assert.notEqual(load(INT_ST) & 0x100, 0, `${id}: IN_TOKEN_REC_IN_EP1_INT_ST must fire`);
  store(INT_CLR, 0x100);
  assert.equal(load(INT_RAW) & 0x100, 0, `${id}: IN_TOKEN clears cleanly`);
  stepUs(2000);
  assert.notEqual(load(INT_RAW) & 0x100, 0, `${id}: IN_TOKEN fires again on subsequent frame`);

  // 2. Writing 64 bytes auto-flushes EP1; a trailing WR_DONE read-modify-write must NOT hurry the packet or start a spurious ZLP.
  store(INT_CLR, 0x108);
  const pkt64 = 'A'.repeat(63) + '\n';
  for (let i = 0; i < 64; i++) {
    assert.notEqual(load(EP1_CONF) & 2, 0, `${id}: byte ${i} free`);
    store(EP1, pkt64.charCodeAt(i));
  }
  const confAfter64 = load(EP1_CONF);
  assert.equal(confAfter64 & 2, 0, `${id}: SERIAL_IN_EP_DATA_FREE must be 0 right after 64-byte auto-flush`);
  assert.equal(load(INT_RAW) & 8, 0, `${id}: SERIAL_IN_EMPTY must not fire before host fetch`);
  store(EP1_CONF, confAfter64 | 1); // WR_DONE RMW is a no-op while sending
  stepUs(100);
  assert.notEqual(load(INT_RAW) & 8, 0, `${id}: SERIAL_IN_EMPTY fires after host fetch`);
  assert.notEqual(load(INT_RAW) & 0x100, 0, `${id}: IN_TOKEN fires on host fetch`);
  assert.notEqual(load(EP1_CONF) & 2, 0, `${id}: FIFO free after fetch`);
  // Explicit terminating ZLP on empty FIFO also raises SERIAL_IN_EMPTY.
  store(INT_CLR, 0x108);
  store(EP1_CONF, load(EP1_CONF) | 1);
  assert.equal(load(EP1_CONF) & 2, 0, `${id}: ZLP in flight marks FIFO busy`);
  stepUs(50);
  assert.notEqual(load(INT_RAW) & 8, 0, `${id}: ZLP completion raises SERIAL_IN_EMPTY`);
  assert.equal(String.fromCharCode(...board.serialOut.splice(0)), pkt64, `${id}: 64-byte payload intact`);

  // 3. Multi-packet TX (64, 100, 256 bytes and rapid back-to-back writes) using LL write_txfifo + WR_DONE + IN_EMPTY wakeups.
  const sendLine = (text) => {
    let off = 0;
    let wakeups = 0;
    while (off < text.length) {
      store(INT_CLR, 8);
      let wrote = 0;
      while (off < text.length && (load(EP1_CONF) & 2)) {
        store(EP1, text.charCodeAt(off++));
        wrote++;
      }
      assert.ok(wrote > 0 && wrote <= 64, `${id}: chunk size ${wrote} out of 1..64`);
      store(EP1_CONF, load(EP1_CONF) | 1);
      stepUs(100);
      assert.notEqual(load(INT_RAW) & 8, 0, `${id}: lost SERIAL_IN_EMPTY wakeup at offset ${off}`);
      wakeups++;
    }
    return wakeups;
  };
  const makeLine = (tag, len) => {
    const head = `${tag}_`;
    let body = '';
    while (head.length + body.length + 4 < len) body += String.fromCharCode(97 + ((head.length + body.length) % 26));
    return `${head}${body}END\n`;
  };
  const cases = [
    [makeLine('L64', 64), 1],
    [makeLine('L100', 100), 2],
    [makeLine('L256', 256), 4],
    [makeLine('B1', 70) + makeLine('B2', 95) + makeLine('B3', 64) + makeLine('B4', 130), 6],
  ];
  for (const [payload, minWakeups] of cases) {
    board.serialOut.length = 0;
    const wakeups = sendLine(payload);
    assert.ok(wakeups >= minWakeups, `${id}: expected >=${minWakeups} wakeups, got ${wakeups}`);
    assert.equal(String.fromCharCode(...board.serialOut.splice(0)), payload, `${id}: payload len=${payload.length} dropped bytes`);
  }

  // 4. Tight polling loops (boot ROM / no-driver VFS) still hurry cleanly without stalling.
  store(INT_CLR, 8);
  for (let i = 0; i < 64; i++) store(EP1, 0x58);
  let polls = 0;
  while ((load(EP1_CONF) & 2) === 0 && polls < 5) polls++;
  assert.ok(polls >= 1 && polls <= 3, `${id}: tight poll should hurry on repeated read (polls=${polls})`);
  board.serialOut.length = 0;

  // 5. More than 64 bytes from the computer. A driver takes at most 64 per interrupt, so the rest needs interrupts of its own.
  const sent = makeLine('RX', 150);
  const take = () => {
    store(INT_CLR, 4);
    let packet = '';
    while (packet.length < 64 && load(EP1_CONF) & 4) packet += String.fromCharCode(load(EP1));
    return packet;
  };
  const packets = [];
  store(INT_CLR, 4);
  usb.receive(Buffer.from(sent));
  while (load(INT_RAW) & 4 && packets.length < 9) {
    packets.push(take());
    stepUs(50);
  }
  assert.deepEqual(packets, [sent.slice(0, 64), sent.slice(64, 128), sent.slice(128)], `${id}: 150 bytes from the computer`);
  // A restart while the second packet is on its way: the rest never comes, neither by itself nor in front of the next message.
  usb.receive(Buffer.from(sent));
  take();
  usb.reset();
  stepUs(50);
  assert.equal(load(INT_RAW) & 4, 0, `${id}: a packet from before the restart`);
  usb.receive(Buffer.from('new'));
  assert.equal(take(), 'new', `${id}: the first message after the restart`);
}
console.log('ok   ESP32-C3, C6 and S3: USB Serial/JTAG IN tokens, 64-byte auto-flush, and more than 64 bytes both ways without dropped bytes');

// A servo gets a pulse 50 times a second, and the length of the pulse is the angle. A new angle counts from the next pulse on, so there is always exactly one in each period.
{
  const { board } = new Bench('esp32-s3', BENCHES['esp32-s3'].demos[0]).run(300);
  const write = (values) => values.forEach(([address, value]) => board.debug({ action: 'write', address, value }));
  const run = (ms) => board.run(board.nanos / 1e9 + ms / 1e3, Infinity);
  const servo = (setup, angle) => {
    const pulses = [];
    let rose = 0;
    board.watchDrive('GPIO13', (at) => (board.strong('GPIO13') ? (rose = at) : rose && pulses.push(Math.round((at - rose) / 1e3))));
    write([[0x60009038, 0x1a00], ...setup]);
    for (let i = 0; i < 9; i++) {
      angle(1250);
      run(9);
    }
    angle(625); // in the middle of the fifth pulse
    run(80);
    assert.deepEqual(pulses, [1250, 1250, 1250, 1250, 1250, 625, 625, 625, 625]);
    assert.match(board.pin.GPIO13.meter.rhythm(board.nanos), /^50 Hz, 3.1[23]% high$/);
    angle(0); // no pulse at all, and not one without an end
    run(100);
    assert.ok(pulses.length === 9 && board.strong('GPIO13') === false, String(pulses));
    return pulses;
  };
  // A period has 16,384 steps of 80 MHz / 97.66.
  const pulses = servo([[0x60004588, 73], [0x600190d0, 1], [0x600190a0, (1 << 23) | (25000 << 4) | 14], [0x600190a0, (25000 << 4) | 14]], (us) => write([[0x60019008, ((us * 16384) / 20000) << 4], [0x6001900c, 0x80000000], [0x60019000, 0x14]]));
  // LEDC can also change its duty by itself: here by 512 steps after every second period, and that three times.
  write([[0x60019008, 0], [0x6001900c, 0xc0300a00], [0x60019000, 0x14]]);
  run(200);
  assert.deepEqual(pulses.slice(9, 15), [625, 625, 1250, 1250, 1875, 1875]);
  // A tune on a buzzer, with short rests. It never hears a note that nobody plays.
  const buzzer = connect(board, { id: 'buzzer', type: 'buzzer', pins: { '+': 'GPIO13', '-': 'GND' } });
  const heard = [];
  for (const hz of [523, 659, 784, 1047]) {
    for (const [duty, ms] of [[512, 110], [0, 20]]) {
      write([[0x600190a0, (Math.round(20e6 / hz) << 4) | 10], [0x60019008, duty << 4], [0x6001900c, 0x80000000], [0x60019000, 0x14]]);
      for (let i = 0; i < ms; i += 10) {
        run(10);
        heard.push(buzzer.look(board.nanos)?.hz);
      }
    }
  }
  assert.deepEqual(heard.filter(Boolean), [523, 659, 784, 1047]);
  console.log('ok   ESP32-S3: a servo and a fade on LEDC, and a tune on a buzzer');
}

// On the larger board the touch panel shares its bus with the screen power switch.
{
  const id = 'waveshare-s3-amoled-2-41';
  const { board, parts: { screen, expander } } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
  const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
  send(0x11), send(0x29), send(0x51, 255), send(0x2a, 0, 17, 0, 20), send(0x2b, 0, 2, 0, 3);
  send(0x2c, ...Array(16).fill(255));
  const { image, w, h } = screen.look(board.nanos);
  assert.deepEqual([w, h], [450, 600]);
  for (const y of [2, 3]) assert.deepEqual([1, 2, 3, 4].map((x) => image[4 * (w * y + x)] > 200), [false, true, true, false]);
  screen.set([0.5, 0.5]);
  assert.equal(screen.fingers.address, 0x38);
  assert.deepEqual([...screen.fingers.values.slice(2, 7)], [1, 0, 225, 1, 44]);
  assert.equal(expander.address, 0x20);
  expander.put(3, 0xfd);
  expander.put(1, 0xfd);
  assert.equal(board.end('@power').line, false);
  expander.put(1, 0xff);
  assert.equal(board.end('@power').line, true);
  console.log('ok   RM690B0: 2x2 blocks at column 16, FT6336 touch and TCA9554 screen power');
}

// Its COLMOD counts differently, and its touch panel is on the same chip, with registers of 16 bits. As on the real board, that one answers only once a program
// has set GPIO48 high, and the loudspeaker is silent until GPIO1 is low.
{
  const id = 'hosyond-es3c35p';
  const { board, parts: { screen, codec, speaker } } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
  const link = screen.headed(() => false);
  const send = (fast, op, ...bytes) => (link.select(), link.block(Uint8Array.from([fast ? 0x32 : 2, 0, op, 0, ...bytes])));
  send(0, 0x3a, 1), send(0, 0x21), send(0, 0x11), send(0, 0x29), send(0, 0x2a, 0, 10, 0, 11), send(0, 0x2b, 1, 0, 1, 0);
  send(1, 0x2c, 0xf8, 0, 0, 0x1f);
  screen.backlight = undefined;
  const { image, w, h } = screen.look(board.nanos);
  const at = 4 * (w * 256 + 10);
  assert.deepEqual([w, h, ...image.slice(at, at + 3), ...image.slice(at + 4, at + 7)], [320, 480, 255, 0, 0, 0, 0, 255]);
  const { fingers } = screen;
  const read = (register, n) => (fingers.start(false), fingers.write(register >> 8), fingers.write(register & 0xff), fingers.start(true), Array.from({ length: n }, () => fingers.read()));
  assert.equal(fingers.address, null);
  board.drive('GPIO48', true);
  assert.deepEqual([fingers.address, codec.address, ...read(5, 5), ...read(0x10, 1)], [0x55, 0x18, 1, 64, 1, 224, 5, 0]);
  screen.set([0.9, 0.9]);
  assert.deepEqual([...read(0x10, 1), ...read(0x14, 4)], [8, 0x81, 32, 1, 176]);
  board.drive('GPIO48', false);
  assert.equal(fingers.address, null);
  const { port } = board.ports.i2s.find(({ port }) => port.play);
  const heard = () => (port.play(new Int16Array(480).fill(9000), 24000), speaker.look(board.nanos)?.sound.length ?? 0);
  const silent = heard();
  board.drive('GPIO1', false);
  assert.deepEqual([silent, heard()], [0, 240]);
  console.log('ok   Hosyond ES3C35P: 16-bit pixels at COLMOD 1, touch at 0x55 once GPIO48 is high, a codec at 0x18, sound once GPIO1 is low');
}

// The round glass starts six columns into memory. Touch coordinates start at the glass.
{
  const id = 'waveshare-s3-amoled-1-43';
  const { board, parts: { screen } } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
  const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
  send(0x11), send(0x29), send(0x2a, 0, 237, 0, 240), send(0x2b, 0, 232, 0, 233);
  send(0x2c, ...Array(16).fill(255));
  const { image, w, h } = screen.look(board.nanos);
  assert.deepEqual([w, h], [466, 466]);
  for (const y of [232, 233]) assert.deepEqual([231, 232, 233, 234].map((x) => image[4 * (w * y + x)] > 200), [false, true, true, false]);
  screen.set([0.75, 0.5]);
  assert.equal(screen.fingers.address, 0x38);
  assert.deepEqual([...screen.fingers.values.slice(2, 7)], [1, 1, 93, 0, 233]);
  screen.set(null);
  assert.equal(screen.fingers.values[2], 0);
  console.log('ok   Round AMOLED: 466x466, even blocks at column 6 and FT3168 touch');
}

// It is in reset until a program has let it out with the expander, and it has no touch panel.
{
  const id = 'waveshare-s3-lcd-1-85';
  const { board, parts: { screen, expander } } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
  const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
  expander.put(1, 0), expander.put(3, 0);
  assert.equal(board.end('@reset').line, false);
  expander.put(1, 2);
  assert.equal(board.end('@reset').line, true);
  board.drive('GPIO5', true);
  send(0x3a, 5), send(0x21), send(0x11), send(0x29), send(0x2a, 0, 180, 0, 181), send(0x2b, 0, 180, 0, 180), send(0x2c, 0xf8, 0, 0, 0x1f);
  screen.backlight = undefined;
  const { image, w, h } = screen.look(board.nanos);
  const at = 4 * (w * 180 + 180);
  assert.deepEqual([w, h, ...image.slice(at, at + 3), ...image.slice(at + 4, at + 7)], [360, 360, 255, 0, 0, 0, 0, 255]);
  assert.deepEqual([expander.address, screen.fingers], [0x20, undefined]);
  console.log('ok   Waveshare LCD 1.85: 360x360, reset by the TCA9554, no touch');
}

// Waveshare ESP32-S3-Touch-AMOLED-1.75C (32 MB flash, RST GPIO1, TP_RST GPIO2) and 1.75 (16 MB flash, RST GPIO39, TP_RST GPIO40, TCA9554 0x20):
// round 466x466 CO5300 at column 6, CST9217 16-bit I2C touch (0x5A) with 180-degree touchMirror, AXP2101 (0x34), and fail-closed controls.
{
  const regWrite = (dev, ...bytes) => {
    dev.start(false);
    for (const b of bytes) dev.write(b);
    dev.stop();
  };
  const regRead = (dev, hi, lo, n, repeated = true) => {
    dev.start(false);
    dev.write(hi);
    dev.write(lo);
    if (!repeated) dev.stop();
    dev.start(true);
    const out = Array.from({ length: n }, () => dev.read());
    dev.stop();
    return out;
  };
  for (const [id, wantFlash, rstPin, hasExpander] of [
    ['waveshare-s3-amoled-1-75c', 32 * 0x100000, 'GPIO2', false],
    ['waveshare-s3-amoled-1-75', 16 * 0x100000, 'GPIO40', true],
  ]) {
    const { board, parts: { screen, charger, expander } } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
    assert.equal(board.flash.length, wantFlash, `${id}: flash size`);
    assert.equal(charger.address, 0x34, `${id}: AXP2101 at 0x34`);
    assert.equal(charger.get(0x03), 0x4a, `${id}: AXP2101 chip ID 0x4A`);
    if (hasExpander) {
      assert.equal(expander.address, 0x20, `${id}: TCA9554 at 0x20`);
      assert.equal(expander.get(0) & 0x10, 0, `${id}: TCA9554 EXIO4 (PWR) low at idle`);
    } else {
      assert.equal(expander, undefined, `${id}: no TCA9554 expander`);
    }

    // Round CO5300 466x466 at column 6 keeps only 2x2 even blocks.
    const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
    send(0x11), send(0x29), send(0x51, 255), send(0x2a, 0, 237, 0, 240), send(0x2b, 0, 232, 0, 233);
    send(0x2c, ...Array(16).fill(255));
    const { image, w, h } = screen.look(board.nanos);
    assert.deepEqual([w, h], [466, 466]);
    for (const y of [232, 233]) assert.deepEqual([231, 232, 233, 234].map((x) => image[4 * (w * y + x)] > 200), [false, true, true, false]);

    // CST9217 idle negative control: INT high, 0 fingers, ACK marker 0xAB at byte 6.
    const tp = screen.fingers;
    assert.equal(tp.address, 0x5a);
    assert.equal(board.level('GPIO11'), true, `${id}: TP_INT idle high`);
    const idle = regRead(tp, 0xd0, 0x00, 15, false);
    assert.equal(idle[0], 0x00);
    assert.equal(idle[5] & 0x7f, 0);
    assert.equal(idle[6], 0xab);

    // SensorLib getAttribute() + setMode() handshake over 16-bit big-endian registers.
    regWrite(tp, 0xd1, 0x01);
    const check = regRead(tp, 0xd1, 0xfc, 4);
    assert.equal((check[3] << 8) | check[2], 0xcaca, `${id}: checkcode high word 0xCACA`);
    const res = regRead(tp, 0xd1, 0xf8, 4);
    assert.deepEqual([(res[1] << 8) | res[0], (res[3] << 8) | res[2]], [466, 466]);
    const cid = regRead(tp, 0xd2, 0x04, 4);
    assert.equal((cid[3] << 8) | cid[2], 0x9217, `${id}: chipType 0x9217`);
    const fw = regRead(tp, 0xd2, 0x08, 8);
    assert.notEqual(((fw[3] << 24) | (fw[2] << 16) | (fw[1] << 8) | fw[0]) >>> 0, 0xa5a5a5a5);
    regWrite(tp, 0xd1, 0x1e);
    assert.equal(regRead(tp, 0x00, 0x02, 4)[1], 0x1e);
    regWrite(tp, 0xd1, 0x09);
    assert.equal(regRead(tp, 0x00, 0x02, 2)[1], 0x09);

    // Negative control: unknown 16-bit register returns 0x00 (no fake ACK or chip ID).
    assert.deepEqual(regRead(tp, 0xde, 0xad, 7), [0, 0, 0, 0, 0, 0, 0]);

    // Press at (0.25, 0.75) -> glass (116, 349) -> 180-deg mirrored raw (349, 116), active-low INT, ACK clears INT.
    screen.set([0.25, 0.75]);
    assert.equal(board.level('GPIO11'), false, `${id}: TP_INT asserted low on touch`);
    const pkt = regRead(tp, 0xd0, 0x00, 15);
    assert.equal(pkt[0], 0x06);
    assert.equal((pkt[1] << 4) | (pkt[3] >> 4), 349);
    assert.equal((pkt[2] << 4) | (pkt[3] & 0x0f), 116);
    assert.equal(pkt[5] & 0x7f, 1);
    assert.equal(pkt[6], 0xab);
    regWrite(tp, 0xd0, 0x00, 0xab);
    assert.equal(board.level('GPIO11'), true, `${id}: 0xD000AB ACK releases TP_INT`);

    // Release clears touch packet back to 0 fingers and pulses INT once; ACK releases INT.
    screen.set(null);
    const rel = regRead(tp, 0xd0, 0x00, 15);
    assert.equal(rel[0], 0x00);
    assert.equal(rel[5] & 0x7f, 0);
    assert.equal(rel[6], 0xab);
    regWrite(tp, 0xd0, 0x00, 0xab);
    assert.equal(board.level('GPIO11'), true);

    // Sleep mode (0xD105) hides I2C address until hardware T_RST pulses low -> high.
    regWrite(tp, 0xd1, 0x05);
    assert.equal(tp.address, null, `${id}: asleep CST9217 stops ACKing`);
    board.drive(rstPin, false);
    assert.equal(tp.address, null, `${id}: CST9217 silent while held in reset`);
    board.drive(rstPin, true);
    assert.equal(tp.address, 0x5a, `${id}: CST9217 wakes after T_RST release`);
    assert.equal(regRead(tp, 0x00, 0x02, 2)[1], 0x09);
    board.drive(rstPin, null);
  }
  console.log('ok   Waveshare AMOLED 1.75C (32 MB) and 1.75 (16 MB): round CO5300, CST9217 16-bit I2C touch, 180-deg mirror, AXP2101/TCA9554 and negative controls');
}

// An AMOLED display only keeps whole blocks of 2x2 pixels. What a program draws thinner than that never appears, as on a real one.
{
  const { board } = new Bench('esp32-s3', BENCHES['esp32-s3'].demos[0], { parts: [] });
  const pins = { SCK: 'GPIO47', CS: 'GPIO6', D0: 'GPIO18', D1: 'GPIO7', D2: 'GPIO48', D3: 'GPIO5', RST: 'VCC' };
  const drawn = (...window) => {
    const screen = connect(board, { id: 'screen', type: 'co5300', size: '368x448', pins });
    const [x0, y0, x1, y1] = window;
    const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
    send(0x11), send(0x29), send(0x2a, 0, x0 + 16, 0, x1 + 16), send(0x2b, 0, y0, 0, y1);
    send(0x2c, ...Array((x1 - x0 + 1) * (y1 - y0 + 1) * 2).fill(255));
    const { image, w } = screen.look(board.nanos);
    const at = [...image.keys()].filter((i) => i % 4 === 1 && image[i] > 200).map((i) => [(i >> 2) % w, Math.floor((i >> 2) / w)]);
    return at.length && [...at[0], ...at.at(-1), at.length];
  };
  assert.deepEqual(drawn(100, 100, 139, 119), [100, 100, 139, 119, 800], 'even edges');
  assert.deepEqual(drawn(101, 101, 140, 120), [102, 102, 139, 119, 38 * 18], 'odd edges lose a row and a column on each side');
  assert.equal(drawn(100, 100, 139, 100), 0, 'a line one pixel high');
  assert.equal(drawn(100, 100, 100, 139), 0, 'a line one pixel wide');
  console.log('ok   CO5300: only whole blocks of 2x2 pixels appear');
}

// The displays of M5Stack's boards, set up as M5's own library does it: which way the memory is turned, inversion off or on, and the column and row it begins with.
{
  const { board } = new Bench('esp32-s3', BENCHES['esp32-s3'].demos[0], { parts: [] });
  for (const [id, turn, invert, column, row] of [['m5stack-atoms3', 0x08, 0x20, 0, 32], ['m5stack-cardputer', 0x6c, 0x21, 40, 53], ['m5stack-cardputer-adv', 0x6c, 0x21, 40, 53]]) {
    const own = OWN[id].find((spec) => spec.id === 'screen');
    const screen = connect(board, { ...own, pins: { ...own.pins, BL: 'VCC' } });
    const send = (op, ...bytes) => (screen.command(op), screen.block(Uint8Array.from(bytes)));
    send(0x11), send(0x29), send(invert), send(0x36, turn), send(0x2a, 0, column, 0, column), send(0x2b, 0, row, 0, row), send(0x2c, 0xf8, 0);
    const { image } = screen.look(board.nanos);
    assert.ok(image[0] > 200 && image[1] < 50 && image[2] < 50, `${id}: a red pixel in the corner is ${[...image.slice(0, 3)]}`);
  }
  console.log("ok   M5Stack AtomS3 and Cardputer: true colours in the right place with M5's library");
}

// M5Stack Cardputer 56-key 74HC138 matrix: every key maps cleanly through GPIO8/9/11 -> GPIO13/15/3..7,
// chords scan cleanly, unpressed matrix stays all-high, and unknown keys fail closed.
{
  const { board, parts: { keyboard } } = new Bench('m5stack-cardputer', BENCHES['esp32-s3'].demos[0], { parts: OWN['m5stack-cardputer'] });
  const addr = ['GPIO8', 'GPIO9', 'GPIO11'];
  const cols = ['GPIO13', 'GPIO15', 'GPIO3', 'GPIO4', 'GPIO5', 'GPIO6', 'GPIO7'];
  for (const p of cols) board.pull(p, true);

  // Exact M5Cardputer IOMatrix.cpp forward scan: returns all detected [row, col] pairs.
  const scan = () => {
    const found = [];
    for (let i = 0; i < 8; i++) {
      board.drive(addr[0], !!(i & 1));
      board.drive(addr[1], !!(i & 2));
      board.drive(addr[2], !!(i & 4));
      for (let j = 0; j < 7; j++) {
        if (board.level(cols[j]) === false) {
          const x = i > 3 ? 2 * j : 2 * j + 1;
          const y = 3 - (i > 3 ? i - 4 : i);
          found.push([y, x]);
        }
      }
    }
    return found;
  };

  // Negative control: unpressed matrix reads all 7 columns high across all 8 74HC138 outputs.
  assert.deepEqual(scan(), [], 'unpressed Cardputer matrix has zero ghost keys');

  // Exhaustive 56/56 key bijection check against M5Cardputer _key_value_map[row][col].
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 14; col++) {
      const key = CARDPUTER_KEYS[row][col];
      keyboard.set([key.id]);
      assert.deepEqual(scan(), [[row, col]], `key "${key.id}" scans at (${row},${col})`);
    }
  }

  // Multi-key chords and aliases.
  keyboard.set('shift+a');
  assert.deepEqual(scan().sort(), [[2, 1], [2, 2]], 'shift+a scans both Shift (2,1) and a (2,2)');
  keyboard.set('up');
  assert.deepEqual(scan().sort(), [[2, 0], [2, 11]], 'up scans Fn (2,0) and ; (2,11)');
  keyboard.set('ctrl+shift+z');
  assert.deepEqual(scan().sort(), [[2, 1], [3, 0], [3, 3]], '3-key chord scans without ghosting');

  // Release clears all column drives back to pulled-up high.
  keyboard.set('');
  assert.deepEqual(scan(), [], 'releasing keys returns all columns high');

  // Text-to-chord steps and fail-closed invalid key rejection.
  assert.deepEqual(cardputerTextSteps('Hi!\n\b'), [['shift', 'h'], ['i'], ['shift', '1'], ['enter'], ['del']]);
  assert.deepEqual(parseCardputerKeys('+'), ['shift', '=']);
  assert.deepEqual(parseCardputerKeys('esc'), ['fn', '`']);
  assert.throws(() => parseCardputerKeys('bogus'), /Unknown Cardputer key/);
  assert.throws(() => parseCardputerKeys('++'), /Invalid Cardputer key chord/);
  assert.throws(() => parseCardputerKeys('+a'), /Invalid Cardputer key chord/);
  assert.throws(() => cardputerTextSteps('\x01'), /Unsupported Cardputer character/);
  console.log('ok   M5Stack Cardputer keyboard: all 56 keys on 74HC138 matrix, chords, release, and fail-closed parsing');
}

// M5Stack Cardputer-Adv 56-key TCA8418 I2C keyboard (0x34 on GPIO8/9, active-low INT on GPIO11):
// register semantics, 10-entry FIFO, interrupt stickiness, 56/56 key press/release bijection, chords, and negative controls.
{
  const { board, parts: { keyboard } } = new Bench('m5stack-cardputer-adv', BENCHES['esp32-s3'].demos[0], { parts: OWN['m5stack-cardputer-adv'] });
  const i2cWrite = (reg, val) => {
    keyboard.start(false);
    keyboard.write(reg);
    keyboard.write(val);
    keyboard.stop?.();
  };
  const i2cRead = (reg) => {
    keyboard.start(false);
    keyboard.write(reg);
    keyboard.start(true);
    const out = keyboard.read();
    keyboard.stop?.();
    return out;
  };
  // Exact M5Cardputer TCA8418.cpp forward decode: returns { pressed, row, col }.
  const decode = (raw) => {
    const pressed = !!(raw & 0x80);
    const buf = (raw & 0x7f) - 1;
    const tcaRow = Math.floor(buf / 10);
    const tcaCol = buf % 10;
    return { pressed, row: (tcaCol + 4) % 4, col: tcaRow * 2 + (tcaCol > 3 ? 1 : 0) };
  };

  // External I2C & INT pull-ups sit high at power-on (required by M5GFX cardputer_family_detector_t).
  assert.equal(keyboard.address, 0x34);
  assert.deepEqual([board.level('GPIO8'), board.level('GPIO9'), board.level('GPIO11')], [true, true, true], 'SDA, SCL, INT idle high');
  assert.deepEqual([i2cRead(0x02), i2cRead(0x03), i2cRead(0x04)], [0, 0, 0], 'idle INT_STAT, KEY_LCK_EC, KEY_EVENT_A are 0');

  // Negative control: before matrix(7, 8) configures KP_GPIO_1/2, key activity queues 0 events and keeps INT high.
  keyboard.set(['a']);
  keyboard.set([]);
  assert.deepEqual([i2cRead(0x03) & 0x0f, i2cRead(0x04), board.level('GPIO11')], [0, 0, true], 'unconfigured matrix emits zero events');

  // Configure matrix(7, 8) and enable interrupts just as M5Cardputer TCA8418KeyboardReader::begin() does.
  i2cWrite(0x1d, 0x7f); // KP_GPIO_1: 7 rows
  i2cWrite(0x1e, 0xff); // KP_GPIO_2: 8 cols
  i2cWrite(0x01, 0x03); // CFG: KE_IEN | GPI_IEN
  assert.equal(board.level('GPIO11'), true, 'INT stays high while FIFO empty');

  // Exhaustive 56/56 key press + release bijection against M5Cardputer _key_value_map[row][col].
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 14; col++) {
      const key = CARDPUTER_KEYS[row][col];
      keyboard.set([key.id]);
      assert.equal(i2cRead(0x03) & 0x0f, 1, `press "${key.id}" queues 1 event`);
      assert.equal(board.level('GPIO11'), false, `press "${key.id}" asserts GPIO11 low`);
      assert.deepEqual(decode(i2cRead(0x04)), { pressed: true, row, col }, `press "${key.id}" decodes to (${row},${col})`);
      i2cWrite(0x02, 0x01); // clear K_INT now that FIFO is empty
      assert.equal(i2cRead(0x02) & 0x01, 0);
      assert.equal(board.level('GPIO11'), true, `clearing empty FIFO releases GPIO11 high`);

      keyboard.set([]);
      assert.equal(i2cRead(0x03) & 0x0f, 1, `release "${key.id}" queues 1 event`);
      assert.equal(board.level('GPIO11'), false);
      assert.deepEqual(decode(i2cRead(0x04)), { pressed: false, row, col }, `release "${key.id}" decodes to (${row},${col})`);
      i2cWrite(0x02, 0x01);
      assert.equal(board.level('GPIO11'), true);
    }
  }

  // Chord ordering & sticky K_INT: shift presses before 'a', 'a' releases before shift; INT_STAT stays set while FIFO non-empty.
  keyboard.set('shift+a');
  assert.equal(i2cRead(0x03) & 0x0f, 2);
  assert.deepEqual(decode(i2cRead(0x05)), { pressed: true, row: 2, col: 2 }, 'KEY_EVENT_B peeks second event without popping');
  assert.deepEqual(decode(i2cRead(0x04)), { pressed: true, row: 2, col: 1 }, 'shift pressed first');
  i2cWrite(0x02, 0x01); // FIFO still has 1 event: K_INT must NOT clear
  assert.deepEqual([i2cRead(0x02) & 0x01, board.level('GPIO11')], [1, false], 'K_INT and GPIO11 stay asserted while FIFO non-empty');
  assert.deepEqual(decode(i2cRead(0x04)), { pressed: true, row: 2, col: 2 }, 'a pressed second');
  i2cWrite(0x02, 0x01);
  assert.deepEqual([i2cRead(0x02) & 0x01, board.level('GPIO11')], [0, true], 'K_INT and GPIO11 clear once FIFO empties');

  keyboard.set('');
  assert.deepEqual(decode(i2cRead(0x04)), { pressed: false, row: 2, col: 2 }, 'a released before shift');
  assert.deepEqual(decode(i2cRead(0x04)), { pressed: false, row: 2, col: 1 }, 'shift released second');
  i2cWrite(0x02, 0x01);
  assert.deepEqual([i2cRead(0x03) & 0x0f, i2cRead(0x04), board.level('GPIO11')], [0, 0, true]);

  // 10-entry FIFO overflow control: 11th event sets OVR_FLOW_INT (0x08) and drops new event when OVR_FLOW_M = 0.
  for (const ch of ['q', 'w', 'e', 'r', 't', 'y']) {
    keyboard.set([ch]);
    keyboard.set([]);
  }
  assert.equal(i2cRead(0x03) & 0x0f, 10, 'FIFO caps at 10 entries');
  assert.equal(i2cRead(0x02) & 0x08, 0x08, 'overflow sets OVR_FLOW_INT');
  // Sequential reads from KEY_EVENT_A with CFG.AI = 0 drain all 10 events in one I2C read transaction.
  keyboard.start(false);
  keyboard.write(0x04);
  keyboard.start(true);
  const drained = Array.from({ length: 11 }, () => keyboard.read());
  assert.equal(drained.slice(0, 10).every((b) => b !== 0), true);
  assert.equal(drained[10], 0, '11th read from empty FIFO returns 0x00');
  i2cWrite(0x02, 0x09); // clear K_INT + OVR_FLOW_INT
  assert.deepEqual([i2cRead(0x02), i2cRead(0x03) & 0x0f, board.level('GPIO11')], [0, 0, true]);
  console.log('ok   M5Stack Cardputer-Adv TCA8418 keyboard: 56/56 I2C FIFO press/release bijection, sticky K_INT, chords, overflow, and negative controls');
}

// WCH's own kind of RISC-V, with its short instructions, its interrupt controller and its tick timer. The demo uses them and says whether they work.
{
  const id = 'xiao-ch32x035';
  const [demo] = BENCHES[id].demos;
  const { parts } = partsOf(planOf(demo), id);
  const bench = new Bench(id, demo, { parts: [...OWN[id], ...parts] }).run(1500);
  const { board, seen } = bench;
  assert.match(bench.log.text(Infinity), /short instructions: ok, software interrupt: ok, OLED: ok/);
  assert.equal(createHash('sha256').update(seen.oled.image).digest('hex').slice(0, 16), '9f69b4d3de9bcfe8', `the picture on the OLED, where ${lit(seen.oled)} pixels are on`);
  assert.deepEqual([...seen.light.colors], [0, 40, 0], 'the RGB LED while the knob is in the middle');

  // From the ADC to the serial port and the PWM. With 0% nothing at all may come out of the pin.
  let edges = 0;
  board.watch('D0', () => edges++);
  let before = [-1, -1];
  for (const percent of [0, 20, 40, 60, 80, 100]) {
    bench.set('knob', percent);
    bench.run(150);
    edges = 0;
    bench.run(150);
    const now = [bench.last('volts'), seen.led.level];
    assert.ok(now.every((value, i) => value > before[i]), `volts and light go up with the knob: ${before} at first, then ${now}`);
    near(now[0], 0.033 * percent, 0.01, `volts at ${percent}%`);
    near(now[1], percent / 100, 0.002, `the LED at ${percent}%`);
    if (percent === 0) assert.deepEqual([edges, now[1]], [0, 0], 'edges and light at 0%');
    before = now;
  }

  board.serialIn(new TextEncoder().encode('red\n'));
  assert.deepEqual([...bench.run(100).seen.light.colors], [40, 0, 0], 'a word on the serial port changes the RGB LED');
  bench.set('a', true);
  assert.equal(bench.run(60).seen.buzzer.hz, 880, 'the button makes it beep');
  assert.equal(board.fault, null);

  // The same with one thing wrong: a display with another address, and a program that is all zeros behind its first jump.
  const other = new Bench(id, demo, { parts: parts.map((part) => (part.id === 'oled' ? { ...part, address: '0x3D' } : part)) }).run(400);
  assert.match(other.log.text(), /OLED: no answer/);
  assert.ok(!other.seen.oled && other.last('volts') > 1.6, 'nothing is on the OLED, and the rest goes on');
  const broken = new Bench(id, demo, { image: (bytes) => bytes.map((byte, i) => (i < 0x40 ? byte : 0)) }).run(100);
  assert.match(broken.board.fault, /crashed at 0x[0-9a-f]{8}: the processor doesn’t know the instruction 0x00000000 there/);
  assert.ok(broken.log.end === 0 && !broken.seen.oled, 'a broken image prints or draws something');

  // Its SPI unit: colour bars in words by DMA, and in the middle a white square, byte after byte. And a sensor on I2C, read in the order in which WCH's library does it.
  const pins = { SCK: 'D8', MOSI: 'D10', CS: 'D3', DC: 'D2', RST: 'VCC' };
  const air = { id: 'air', type: 'bme280', address: '0x76', pins: { SDA: 'D4', SCL: 'D5' } };
  const buses = new Bench(id, { name: 'xiao-ch32x035-tft.bin', url: '/static/firmware/xiao-ch32x035-tft.bin' }, { parts: [{ id: 'tft', type: 'st7789', size: '240x240', pins }, air] });
  buses.set('air', { temperature: 23.4, humidity: 45, pressure: 1013 });
  const { image } = buses.run(250).seen.tft;
  const colorAt = (x, y) => [0, 1, 2].map((i) => (image[(y * 240 + x) * 4 + i] > 127 ? 1 : 0)).join('');
  assert.deepEqual([...Array.from({ length: 8 }, (_, i) => colorAt(15 + 30 * i, 60)), colorAt(135, 135)], ['111', '110', '011', '010', '101', '100', '001', '000', '111'], 'the TFT');
  near(buses.last('celsius'), 23.4, 0.02, 'the BME280');
  console.log('ok   Seeed XIAO CH32X035: OLED, RGB LED, LED, buzzer, knob, serial both ways, SPI with and without DMA, a sensor on I2C, and a clear end when its program is broken');
}

// The same boards with the program knocked out: every instruction after the vectors becomes a NOP.
for (const [id, from, nop] of [['uno', 0x68, [0, 0]], ['pico', 0x1c0, [0xc0, 0x46]]]) {
  const bench = new Bench(id, BENCHES[id].demos[0], { image: (bytes) => bytes.map((byte, i) => (i < from ? byte : nop[i & 1])) }).run(500);
  assert.equal(bench.log.end, 0, `${id}: a broken image still prints`);
  assert.ok(!bench.seen.oled && !bench.seen.tft && !bright(bench.seen.ring), `${id}: a broken image still draws`);
  console.log(`ok   ${bench.board.bench.name}, broken image: no display, no lights, no serial output`);
}

// The plan with one wire less, and with a second ring behind the first.
{
  const [demo] = BENCHES.uno.demos;
  const plan = planOf(demo);
  const without = { ...plan, wires: plan.wires.filter((wire) => wire.from !== 'oled:VCC') };
  const dark = new Bench('uno', demo, { parts: partsOf(without, 'uno').parts }).run(500);
  assert.ok(!dark.seen.oled && dark.seen.ring, 'an OLED without power shows something');

  const soldered = structuredClone(without);
  soldered.parts.push({ id: 'joint', type: 'module', name: 'Solder joint', pins: ['V contact', 'V contact'] });
  soldered.wires.push({ from: 'mcu:5V', to: 'joint:V.1' }, { from: 'joint:V.2', to: 'oled:VCC' });
  const { parts, missing } = partsOf(soldered, 'uno');
  assert.deepEqual([missing, parts.find(({ id }) => id === 'oled').dead], [[], false], 'the OLED gets its power through a solder joint');

  // The same OLED with sockets for a Qwiic cable, as the second one in a row, shows the same picture. Nobody has to know these types by themselves.
  const contacts = ['GND', '3V3', 'SDA', 'SCL'];
  const inRow = structuredClone({ ...plan, wires: plan.wires.filter(({ to }) => !to.startsWith('oled:')) });
  inRow.parts.find(({ id }) => id === 'oled').type = 'ssd1306-stemma-qt';
  inRow.parts.push({ id: 'sht', type: 'sht40-stemma-qt', address: '0x44' });
  inRow.wires.push(...['GND', '5V', 'A4', 'A5'].map((pin, i) => ({ from: `mcu:${pin}`, to: `sht:QWIIC_${contacts[i]}.1` })), ...contacts.map((pin) => ({ from: `sht:QWIIC_${pin}.2`, to: `oled:QWIIC_${pin}.1` })));
  const [usual, last] = [partsOf(plan, 'uno'), partsOf(inRow, 'uno')].map(({ parts, missing }) => [missing, new Bench('uno', demo, { parts }).run(500).seen.oled.image]);
  assert.deepEqual(last, usual, 'an OLED at the end of a row of Qwiic cables');

  // What only the user knows. A probe that gives a voltage takes the place of the knob, and a door contact that of button B. Nobody can imitate a radio.
  const [knob, b] = ['knob:OUT', 'b:1'].map((end) => plan.wires.find(({ to }) => to === end).from);
  const isOld = (end) => /^(knob|b):/.test(end);
  const own = structuredClone({ ...plan, parts: plan.parts.filter(({ id }) => id !== 'knob' && id !== 'b'), wires: plan.wires.filter(({ from, to }) => !isOld(from) && !isOld(to)) });
  for (const [id, ...pins] of [['soil', 'VCC power', 'GND ground', 'AOUT analog'], ['door', 'GND ground', 'S out'], ['radio', 'VCC power', 'GND ground', 'TX uart-tx']]) own.parts.push({ id, type: 'module', name: `My ${id}`, pins });
  own.wires.push(...['mcu:5V soil:VCC', 'mcu:GND soil:GND', `${knob} soil:AOUT`, 'mcu:GND door:GND', `${b} door:S`, 'mcu:5V radio:VCC', 'mcu:GND radio:GND'].map((wire) => wire.split(' ')).map(([from, to]) => ({ from, to })));
  const known = partsOf(own, 'uno');
  assert.deepEqual([known.missing, ...['soil', 'door'].map((id) => known.parts.find((part) => part.id === id).gives)], [['My radio (radio)'], { AOUT: [0, 5] }, { S: 5 }]);
  const hand = new Bench('uno', demo, { parts: known.parts });
  hand.set('soil', { AOUT: 1.5 });
  hand.set('door', { S: 1 });
  near(hand.run(300).last('knob'), (1.5 / 5) * 1023, 2, 'what the probe gives');
  assert.ok(bright(hand.seen.ring) > 16, 'the ring is dark before the door has closed');
  hand.set('door', { S: 0 });
  assert.ok(bright(hand.run(200).seen.ring) < 16, 'the door contact did nothing');

  const longer = structuredClone(plan);
  longer.parts.push({ id: 'ring2', type: 'neopixel-ring', count: 8 });
  longer.wires.push(...[['mcu:GND', 'ring2:GND'], ['mcu:5V', 'ring2:VCC'], ['ring:DOUT', 'ring2:DIN']].map(([from, to]) => ({ from, to })));
  const second = partsOf(longer, 'uno').parts.find((part) => part.id === 'ring2');
  assert.deepEqual([second.pins.DIN, second.skip, second.dead], ['D6', 16, false], 'the second ring gets what the first one passes on');
  console.log('ok   Arduino Uno: no picture without the power wire, power through a solder joint, parts that only the user knows, and a second ring behind the first');
}

// What an agent reads about a pin, so that it needn't look again and again: a beat, a pattern, and nothing once it has stopped.
{
  const after = (rest, ...stretches) => {
    const meter = new Meter();
    let at = 0;
    for (const ms of [...stretches, rest]) {
      meter.set(!meter.on, at);
      at += ms * 1e6;
    }
    return meter.rhythm(at);
  };
  assert.equal(after(400, 1000, 1000, 1000, 1000), '0.5 Hz, 50% high');
  assert.equal(after(650, 100, 100, 100, 700, 100, 100, 100), 'low 700 ms, high 100 ms, low 100 ms, high 100 ms');
  assert.equal(after(3000, 500, 500, 500, 500), undefined);
  console.log('ok   a pin that blinks, one with a pattern, and one that has stopped');
}

// How much of the time a pin is high: the same whenever somebody looks, if it goes on and off too fast to see. What is slower goes on blinking, and of a pattern without a beat nothing is lost.
{
  const shares = (stretches, every) => {
    const meter = new Meter();
    let [next, n] = [0, 0];
    return Array.from({ length: 400 }, (_, i) => {
      const at = (i + 1) * every * 1e6;
      for (; next <= at; next += stretches[n++ % stretches.length] * 1e6) meter.set(!meter.on, next);
      return meter.take(at);
    });
  };
  for (const every of [1, 4.6, 5.3, 16.7]) {
    for (const high of [0.05, 0.256, 0.51, 2.5, 5]) {
      const all = shares([high, 3 * high], every).slice(80); // some periods later
      for (const share of all) near(share, 0.25, 1e-4, `PWM of ${250 / high} Hz, seen every ${every} ms`);
    }
  }
  assert.deepEqual([...new Set(shares([50, 50], 5))], [1, 0], '10 Hz can be seen');
  const burst = shares([...Array(15).fill(0.05), 6.55], 4.6); // eight pulses, and a long rest
  near(burst.reduce((sum, share) => sum + share) / burst.length, (8 * 0.05) / 7.3, 1e-3, 'bursts, on average');
  console.log('ok   the share of a pin on PWM, from 50 Hz to 5 kHz, is the same whenever somebody looks');
}

// The plotter takes the values that a program prints, and not what an ESP32 says while it starts.
{
  const log = new SerialLog();
  const lines = ['configsip: 0, SPIWP:0xee', 'mode:DIO, clock div:2', 'load:0x3fff0040,len:4632', 'I (156) boot.esp32s3: Boot SPI Speed : 80MHz', 'I (392) app_init: App version:      1', 'I (900) garden: moisture: 41 %', 'temperature:21.04'];
  log.push(new TextEncoder().encode(lines.map((line) => `${line}\r\n`).join('')));
  assert.deepEqual([...log.series].map(([name, series]) => [name, series.last]), [['moisture', 41], ['temperature', 21.04]]);

  // A program that never ends its line: the page has to draw only a short one again.
  log.clear();
  for (let i = 0; i < 100; i++) log.push(new TextEncoder().encode('0123456789'.repeat(77)));
  assert.ok(log.lines.every(({ text }) => text.length <= 2000) && log.lines.map(({ text }) => text).join('') === '0123456789'.repeat(7700));
  console.log('ok   the values of a program, without those of a chip that starts, and a line without an end');
}

assert.throws(() => readImage('uno-bench.hex', file(BENCHES.uno.demos[0].url), BENCHES.pico), /another chip/);
{
  const uf2 = Uint8Array.from(file(BENCHES.pico.demos[0].url));
  new DataView(uf2.buffer).setUint32(16, 0xffffffff, true); // how many bytes are in its first block
  assert.throws(() => readImage('pico-bench.uf2', uf2, BENCHES.pico), /damaged/);
}
console.log('ok   an image for the wrong chip is refused, and a damaged one');

// Project-local custom I2C devices: full Sensirion SEN66 (0x6B: identity, data-ready, 9-value 0x0300 + CRC-8) and
// DFRobot SEN0466 (0x74: 0x86 CO + 0x87 thermistor temperature + 0x78 mode, 9-byte checksummed frames) on hardware TWI,
// including repeated START, live slider updates, and fail-closed NACK controls.
{
  const crc8 = (a, b) => {
    let c = 0xff;
    for (const byte of [a, b]) {
      c ^= byte;
      for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x31) & 0xff : (c << 1) & 0xff;
    }
    return c;
  };
  const words = (...list) => Uint8Array.from(list.flatMap((n) => [(n >> 8) & 0xff, n & 0xff, crc8((n >> 8) & 0xff, n & 0xff)]));
  const text = (str) => words(...Array.from({ length: 16 }, (_, i) => ((str.charCodeAt(2 * i) || 0) << 8) | (str.charCodeAt(2 * i + 1) || 0)));
  const dfCsum = (f) => ((~f.slice(1, 8).reduce((acc, b) => acc + b, 0)) + 1) & 0xff;
  const adc = (celsius) => {
    const ohms = 10000 * Math.exp(3380.13 * (1 / (celsius + 273.15) - 1 / 298.15));
    return Math.round((1024 * ohms) / (10000 + ohms));
  };

  const dust = (name, start) => ({ name, min: 0, max: 1000, step: 1, start, unit: 'ug/m3' });
  const sen66Mod = {
    inputs: {
      pm1: dust('PM1.0', 8),
      pm25: dust('PM2.5', 12),
      pm4: dust('PM4.0', 14),
      pm10: dust('PM10', 15),
      humidity: { name: 'Humidity', min: 0, max: 100, step: 1, start: 45, unit: '%' },
      temp: { name: 'Temperature', min: -10, max: 50, step: 0.5, start: 22.5, unit: 'C' },
      voc: { name: 'VOC index', min: 1, max: 500, step: 1, start: 100 },
      nox: { name: 'NOx index', min: 1, max: 500, step: 1, start: 1 },
      co2: { name: 'CO2', min: 400, max: 5000, step: 10, start: 650, unit: 'ppm' },
    },
    default({ values: v }) {
      let measuring = false;
      let last = 0;
      const x = (value, times) => Math.round(value * times);
      const answers = {
        0x0202: () => words(measuring ? 1 : 0),
        0x0300: () => words(x(v.pm1, 10), x(v.pm25, 10), x(v.pm4, 10), x(v.pm10, 10), x(v.humidity, 100), x(v.temp, 200), x(v.voc, 10), x(v.nox, 10), x(v.co2, 1)),
        0xd014: () => text('SEN66'),
        0xd033: () => text('SIMULATED'),
        0xd100: () => words(0x0100),
        0xd206: () => words(0, 0),
        0xd210: () => words(0, 0),
      };
      return {
        write(bytes) {
          if (bytes.length < 2) return;
          last = (bytes[0] << 8) | bytes[1];
          if (last === 0x0021) measuring = true;
          else if (last === 0x0104 || last === 0xd304) measuring = false;
        },
        read: () => answers[last]?.() ?? [],
        reset() {
          measuring = false;
          last = 0;
        },
      };
    },
  };

  const sen0466Mod = {
    inputs: {
      co: { name: 'CO', min: 0, max: 1000, step: 1, start: 0, unit: 'ppm' },
      temp: { name: 'Temperature', min: -19, max: 39, step: 1, start: 20, unit: 'C' },
    },
    default({ values }) {
      let reply = new Uint8Array(9);
      return {
        write(bytes) {
          const frame = bytes[0] === 0x00 && bytes.length >= 10 ? bytes.subarray(1, 10) : bytes;
          if (frame.length < 9 || frame[0] !== 0xff || frame[8] !== dfCsum(frame)) return;
          const out = new Uint8Array(9);
          const put = (n) => out.set([(n >> 8) & 0xff, n & 0xff], 2);
          out[0] = 0xff;
          out[1] = frame[2];
          if (frame[2] === 0x86) {
            put(Math.round(values.co * 10));
            out[4] = 0x04;
            out[5] = 0x01;
          } else if (frame[2] === 0x87) put(adc(values.temp));
          else if (frame[2] === 0x78) out[2] = 0x01;
          out[8] = dfCsum(out);
          reply = out;
        },
        read: () => reply,
      };
    },
  };

  const plan = {
    schema: 'hardwire-wiring/1',
    parts: [
      { id: 'mcu', type: 'uno' },
      { id: 'sen66', type: 'module', name: 'Sensirion SEN66', address: '0x6B', sim: 'sim/sen66.js', pins: ['VDD power', 'GND ground', 'SDA i2c-sda', 'SCL i2c-scl'] },
      { id: 'sen0466', type: 'module', name: 'DFRobot SEN0466', address: '0x74', sim: 'sim/sen0466.js', pullups: ['SDA', 'SCL'], pins: ['VCC power', 'GND ground', 'SDA i2c-sda', 'SCL i2c-scl'] }, // enough for both
    ],
    wires: ['mcu:3V3 sen66:VDD', 'mcu:GND sen66:GND', 'mcu:A4 sen66:SDA', 'mcu:A5 sen66:SCL', 'mcu:5V sen0466:VCC', 'mcu:GND sen0466:GND', 'mcu:A4 sen0466:SDA', 'mcu:A5 sen0466:SCL'].map((w) => {
      const [from, to] = w.split(' ');
      return { from, to };
    }),
  };
  const { parts: wiredParts, missing } = partsOf(plan, 'uno');
  assert.deepEqual(missing, [], 'custom I2C sim modules are emulated, not missing');
  const modules = { sen66: sen66Mod, sen0466: sen0466Mod };

  // Real ATmega328P hardware TWI program: SEN66 serial (0xD033), name (0xD014), version (0xD100), start (0x0021),
  // data-ready (0x0202 repeated START), all 9 measured values (0x0300, 27 bytes); SEN0466 CO (0x86) + temp (0x87); absent 0x55 NACK.
  const [DDRC, PORTC, TWBR, TWSR, TWDR, TWCR, RAM] = [0x27, 0x28, 0xb8, 0xb9, 0xbb, 0xbc, 0x100];
  const put = (address, value) => [0xe080 | ((value & 0xf0) << 4) | (value & 0x0f), 0x9380, address];
  const wait = [0x9180, TWCR, 0xff87, 0xcffc];
  const start = [...put(TWCR, 0xa4), ...wait];
  const send = (b) => [...put(TWDR, b), ...put(TWCR, 0x84), ...wait];
  const recv = (ack, at) => [...put(TWCR, ack ? 0xc4 : 0x84), ...wait, 0x9180, TWDR, 0x9380, at];
  const recvMany = (count, base) => Array.from({ length: count }, (_, i) => recv(i + 1 < count, base + i)).flat();
  const stop = [...put(TWCR, 0x94), 0x9180, TWCR, 0xfd84, 0xcffc];
  const status = (at) => [0x9180, TWSR, 0x9380, at];

  const dfCoReq = [0x00, 0xff, 0x01, 0x86, 0, 0, 0, 0, 0, 0x79];
  const dfTempReq = [0x00, 0xff, 0x01, 0x87, 0, 0, 0, 0, 0, 0x78];
  const prog = [
    // 1) SEN66 Serial (0xD033) first 15 bytes (5 words: "SIMULATED\0") -> RAM+0..14; status -> RAM+15
    ...start, ...send((0x6b << 1) | 0), ...status(RAM + 15), ...send(0xd0), ...send(0x33), ...stop,
    ...start, ...send((0x6b << 1) | 1), ...recvMany(15, RAM + 0), ...stop,
    // 2) SEN66 Name (0xD014) first 9 bytes ("SEN66\0") -> RAM+16..24; Version (0xD100) 3 bytes -> RAM+25..27
    ...start, ...send((0x6b << 1) | 0), ...send(0xd0), ...send(0x14), ...stop,
    ...start, ...send((0x6b << 1) | 1), ...recvMany(9, RAM + 16), ...stop,
    ...start, ...send((0x6b << 1) | 0), ...send(0xd1), ...send(0x00), ...stop,
    ...start, ...send((0x6b << 1) | 1), ...recvMany(3, RAM + 25), ...stop,
    // 3) SEN66 Start (0x0021) + Data Ready (0x0202 repeated START, 3 bytes -> RAM+28..30)
    ...start, ...send((0x6b << 1) | 0), ...send(0x00), ...send(0x21), ...stop,
    ...start, ...send((0x6b << 1) | 0), ...send(0x02), ...send(0x02),
    ...start, ...send((0x6b << 1) | 1), ...recvMany(3, RAM + 28), ...stop,
    // 4) SEN66 All 9 Measured Values (0x0300, 27 bytes -> RAM+31..57)
    ...start, ...send((0x6b << 1) | 0), ...send(0x03), ...send(0x00), ...stop,
    ...start, ...send((0x6b << 1) | 1), ...recvMany(27, RAM + 31), ...stop,
    // 5) SEN0466 CO (0x86, with DFRobot leading 0x00 reg byte, 9 bytes -> RAM+58..66)
    ...start, ...send((0x74 << 1) | 0), ...dfCoReq.flatMap(send), ...stop,
    ...start, ...send((0x74 << 1) | 0), ...send(0x00), ...stop,
    ...start, ...send((0x74 << 1) | 1), ...recvMany(9, RAM + 58), ...stop,
    // 6) SEN0466 Temp (0x87, 9 bytes -> RAM+67..75)
    ...start, ...send((0x74 << 1) | 0), ...dfTempReq.flatMap(send), ...stop,
    ...start, ...send((0x74 << 1) | 0), ...send(0x00), ...stop,
    ...start, ...send((0x74 << 1) | 1), ...recvMany(9, RAM + 67), ...stop,
    // 7) Negative control: absent address 0x55 -> RAM+76 must be 0x20 (SLA+W NACK)
    ...start, ...send((0x55 << 1) | 0), ...status(RAM + 76), ...stop,
    0xcfff,
  ];
  const decodeWords = (buf) => {
    const vals = [];
    for (let i = 0; i < buf.length; i += 3) {
      assert.equal(buf[i + 2], crc8(buf[i], buf[i + 1]), `SEN66 word ${i / 3} CRC-8 valid`);
      vals.push((buf[i] << 8) | buf[i + 1]);
    }
    return vals;
  };
  const decodeText = (buf) => decodeWords(buf).flatMap((w) => [w >> 8, w & 0xff]).filter(Boolean).map((c) => String.fromCharCode(c)).join('');
  // pullUps: the weak ones in the chip, which Wire.begin() switches on. rate: 72 is 100 kHz, 12 is 400 kHz. held: a wire that something outside holds low. outputs: what the program has left in DDRC.
  const unoWith = (code) => new Avr(BENCHES.uno, new Uint8Array(Uint16Array.from(code).buffer), { registers: JSON.parse(file(BENCHES.uno.engine.registers)) });
  const runProbe = (updates = {}, cutSen66 = false, { specs = wiredParts, pullUps = false, rate = 72, held, outputs = 0 } = {}) => {
    const board = unoWith([...put(PORTC, pullUps ? 0x30 : 0), ...put(DDRC, outputs), ...put(TWBR, rate), ...prog]);
    const attached = Object.fromEntries(specs.map((spec) => [spec.id, connect(board, spec, modules[spec.id])]));
    if (held) board.drive(held, false);
    for (const [id, vals] of Object.entries(updates)) attached[id].set(vals);
    if (cutSen66) attached.sen66.power(false);
    const analyzer = new Logic(board, specs, { decode: 'i2c', window_ms: 80 });
    board.run(0.08, Infinity);
    return { ram: board.cpu.data.subarray(RAM, RAM + 77), attached, bus: summary(analyzer.finish(), { decode: 'i2c' }) };
  };

  const first = runProbe();
  assert.equal(first.ram[15] & 0xf8, 0x18, 'SEN66 0x6B ACKed SLA+W');
  assert.equal(decodeText(first.ram.subarray(0, 15)), 'SIMULATED', 'SEN66 0xD033 serial number');
  assert.equal(decodeText(first.ram.subarray(16, 25)), 'SEN66', 'SEN66 0xD014 product name');
  assert.deepEqual(decodeWords(first.ram.subarray(25, 28)), [0x0100], 'SEN66 0xD100 firmware version');
  assert.deepEqual(decodeWords(first.ram.subarray(28, 31)), [1], 'SEN66 0x0202 data-ready over repeated START');
  assert.deepEqual(decodeWords(first.ram.subarray(31, 58)), [80, 120, 140, 150, 4500, 4500, 1000, 10, 650], 'SEN66 0x0300 all 9 default values');

  const dfCo1 = [...first.ram.subarray(58, 67)];
  assert.equal(dfCo1[0], 0xff);
  assert.equal(dfCo1[1], 0x86);
  assert.equal((dfCo1[2] << 8) | dfCo1[3], 0, 'SEN0466 default CO = 0.0 ppm');
  assert.equal(dfCo1[4], 0x04);
  assert.equal(dfCo1[5], 0x01);
  assert.equal(dfCo1[8], dfCsum(dfCo1), 'SEN0466 CO checksum valid');

  const dfTemp1 = [...first.ram.subarray(67, 76)];
  assert.equal(dfTemp1[0], 0xff);
  assert.equal(dfTemp1[1], 0x87);
  assert.equal(dfTemp1[8], dfCsum(dfTemp1), 'SEN0466 temp checksum valid');
  const rawAdc = (dfTemp1[2] << 8) | dfTemp1[3];
  const vpd = (3 * rawAdc) / 1024;
  const rth = (vpd * 10000) / (3 - vpd);
  const tempC = 1 / (1 / 298.15 + Math.log(rth / 10000) / 3380.13) - 273.15;
  assert.ok(Math.abs(tempC - 20) < 0.2, `SEN0466 0x87 default temp near 20 C (got ${tempC.toFixed(2)})`);
  assert.equal(first.ram[76] & 0xf8, 0x20, 'absent address 0x55 NACKs');

  // Interactive slider updates propagate across all 9 SEN66 values and SEN0466 CO/temp.
  const moved = runProbe({
    sen66: { pm1: 31, pm25: 55, pm4: 68, pm10: 82, humidity: 61, temp: 27.5, voc: 240, nox: 19, co2: 1230 },
    sen0466: { co: 42, temp: 25 },
  });
  assert.deepEqual(decodeWords(moved.ram.subarray(31, 58)), [310, 550, 680, 820, 6100, 5500, 2400, 190, 1230], 'SEN66 0x0300 all 9 updated values');
  const dfCo2 = [...moved.ram.subarray(58, 67)];
  assert.equal((dfCo2[2] << 8) | dfCo2[3], 420, 'SEN0466 updated CO = 42.0 ppm');
  assert.equal(dfCo2[8], dfCsum(dfCo2));
  const dfTemp2 = [...moved.ram.subarray(67, 76)];
  assert.equal((dfTemp2[2] << 8) | dfTemp2[3], 512, 'SEN0466 25 C thermistor ADC = 512');
  assert.equal(dfTemp2[8], dfCsum(dfTemp2));

  // Negative control: unpowered custom I2C sensor NACKs its own address.
  const dark = runProbe({}, true);
  assert.equal(dark.ram[15] & 0xf8, 0x20, 'unpowered SEN66 NACKs 0x6B');

  // Whether a bus works depends on what pulls up its wires. Here the SEN0466 has no pull-ups. resistors: [pin, where it leads to]
  const wired = (type, [sda, scl], ...resistors) => {
    const parts = [{ id: 'mcu', type }, ...plan.parts.slice(1).map(({ pullups, ...part }) => part), ...resistors.map((_, i) => ({ id: `r${i}`, type: 'resistor', value: '4.7k' }))];
    const wires = plan.wires.map(({ from, to }) => ({ from: from.replace('A4', sda).replace('A5', scl), to }));
    return partsOf({ parts, wires: [...wires, ...resistors.flatMap((ends, i) => ends.map((end, n) => ({ from: `r${i}:${n + 1}`, to: `mcu:${end}` })))] }, type).parts;
  };
  const bare = wired('uno', ['A4', 'A5']);
  for (const [works, warning, options] of [
    [false, /^No pull-up on A4 and A5$/, { specs: bare }],
    [false, /^No pull-up on A5$/, { specs: wired('uno', ['A4', 'A5'], ['A4', '5V']) }],
    [false, /^Bus held low$/, { specs: wired('uno', ['A4', 'A5'], ['A4', 'GND'], ['A5', '5V']), pullUps: true }], // far stronger than the one in the chip
    [true, /^Only the weak pull-ups in the chip on A4 and A5\. Add 4\.7k/, { specs: bare, pullUps: true }],
    [true, /^Only the weak pull-ups in the chip on A4 and A5, too weak for 400 kHz\. Add 4\.7k/, { specs: bare, pullUps: true, rate: 12 }],
    [true, /^undefined$/, { specs: wired('uno', ['A4', 'A5'], ['A4', '5V'], ['A5', '5V']) }],
    [true, /^undefined$/, {}], // the SEN0466 has them
    [false, /^Bus held low$/, { held: 'A4' }], // and they can't help if something holds a wire
    [false, /^Bus held low$/, { held: 'A5' }],
    [true, /^undefined$/, { outputs: 0x30 }], // the unit takes its pins over, whatever DDRC says
  ]) {
    const { ram, bus } = runProbe({}, false, options);
    assert.match(String(bus.warning), warning);
    if (works) assert.deepEqual([ram, bus.first_error.address], [first.ram, '0x55'], `${warning}: only the sensor that isn't there is missing`);
    else assert.deepEqual([ram[15] & 0xf8, bus.total, bus.signals.A4.level & bus.signals.A5.level], [0x20, 0, 0], `${warning}: a NACK, and nothing on the wires`);
  }
  // Every part on I2C goes through the same port, so none of them answers on a wire that is held low, and each does again once it is let go.
  for (const [type, address] of Object.entries({ bme280: '0x76', mpu6050: '0x68', sht40: '0x44', vl53l0x: '0x29', ssd1306: '0x3C', 'lcd1602-i2c': '0x27' })) {
    const board = unoWith([0xcfff]);
    connect(board, { id: 'x', type, address, size: '128x64', pins: { SDA: 'A4', SCL: 'A5' } });
    const [port] = board.i2cPorts, told = [port.address];
    for (const wire of ['A4', 'A5']) for (const level of [false, null]) told.push((board.drive(wire, level), port.address));
    assert.deepEqual(told, [+address, null, +address, null, +address], `${type}: free, SDA low, free, SCL low, free`);
  }

  // Moved by hand, as digitalWrite() and pinMode() do it: the pull-up in the chip goes off first, and only then the pin pulls its wire low.
  {
    const [SDA, SCL, board] = [0x10, 0x20, unoWith([0xcfff])];
    connect(board, bare[0], sen66Mod);
    const analyzer = new Logic(board, bare, { decode: 'i2c', window_ms: 5 });
    const hold = (...steps) => {
      for (const low of steps) {
        board.cpu.writeData(PORTC, 0x30 & ~low);
        board.cpu.writeData(DDRC, low);
        board.run(board.nanos / 1e9 + 5e-6, Infinity);
      }
    };
    hold(0, SDA, SDA | SCL); // start
    for (const low of [0, 0, SDA, 0, SDA, 0, 0, SDA]) hold(SCL | low, low, SCL | low); // 0x6B, to write
    hold(SCL, 0, SCL, SDA | SCL, SDA, 0); // its answer, and stop
    const { events, warning } = summary(analyzer.finish(), { decode: 'i2c' });
    assert.deepEqual([events.length, events[1].address, events[1].ack], [3, '0x6B', 'ACK']);
    assert.match(warning, /^Only the weak pull-ups/);
  }

  // The I2C unit of an ESP32-S3: on the bus of an AMOLED board, which has pull-ups for what is soldered to it, and on two free pins without and with those in the chip.
  {
    const id = 'waveshare-s3-amoled-1-8';
    const { board } = new Bench(id, BENCHES['esp32-s3'].demos[0], { parts: OWN[id] });
    board.run(0.3, Infinity);
    const { cpu, unit: { I2C0: i2c, GPIO: gpio }, map: { pins: { signals } } } = board;
    const write = (unit, register, value, n = 0) => cpu.poke(unit.block.base + unit.block.at(register, n) * 4, value);
    for (const [sda, scl, pad, works, warning, held] of [
      [15, 14, 0x1200, true, /^undefined$/],
      [15, 14, 0x1200, false, /^Bus held low$/, 'GPIO15'],
      [15, 14, 0x1200, false, /^Bus held low$/, 'GPIO14'],
      [15, 14, 0x1200, true, /^undefined$/], // let go
      [17, 18, 0x1200, false, /^No pull-up on GPIO17 and GPIO18$/],
      [17, 18, 0x1300, true, /^Only the weak .* on GPIO17 and GPIO18\. /],
    ]) {
      const specs = wired(id, [`GPIO${sda}`, `GPIO${scl}`]).slice(0, 1);
      connect(board, specs[0], sen66Mod);
      for (const [n, signal] of [[sda, 'I2C0_SDA'], [scl, 'I2C0_SCL']]) {
        write(gpio.mux, 'GPIO#', pad, n);
        write(gpio, 'PIN#', 4, n); // open drain
        write(gpio, 'FUNC#_OUT_SEL_CFG', signals[signal], n);
      }
      if (held) board.drive(held, false);
      const analyzer = new Logic(board, specs, { decode: 'i2c', window_ms: 1 });
      for (const [register, value] of [['SCL_LOW_PERIOD', 199], ['SCL_HIGH_PERIOD', 200], ['DATA', 0x6b << 1]]) write(i2c, register, value);
      [0x3000, 0x901, 0x1000].forEach((command, n) => write(i2c, 'COMD#', command, n)); // start, a byte, stop
      write(i2c, 'CTR', 0x30);
      board.run(board.nanos / 1e9 + 0.001, Infinity);
      const bus = summary(analyzer.finish(), { decode: 'i2c' });
      assert.match(String(bus.warning), warning);
      assert.deepEqual(bus.events.map(({ type, ack }) => ack ?? type), works ? ['START', 'ACK', 'STOP'] : []);
      if (held) board.drive(held, null);
      for (const n of [sda, scl]) write(gpio, 'FUNC#_OUT_SEL_CFG', signals.own, n);
    }
  }
  console.log('ok   I2C pull-ups: none, those in the chip at 100 and 400 kHz and moved by hand, resistors, a module, and the bus of an AMOLED board. Nobody answers while SDA or SCL is held low');

  // Direct verification of the shipped SEN66 & SEN0466 examples in hardwire/skills/sensor-driver.md
  // against ESPHome 2026.12.2 dfrobot_sen0465_i2c frames (0x88 combined, 0x89 alarm ack, bytes 1..6 checksum,
  // 1-byte 0x00 reg-select preservation) and SEN66 0x60D0 idle-only recovery probe.
  {
    const doc = readFileSync(new URL('../hardwire/skills/sensor-driver.md', import.meta.url), 'utf8');
    const blocks = [...doc.matchAll(/```js\n([\s\S]*?)\n```/g)].map((m) => m[1]);
    const loadMod = async (src) => import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
    const sen66Doc = await loadMod(blocks.find((b) => b.includes('0x60d0')));
    const sen0466Doc = await loadMod(blocks.find((b) => b.includes('frame[2] === 0x88')));

    // SEN0466: 0x89 alarm-off exact ESPHome frame + 0x88 combined at 32 ppm & non-zero byte-7 ADC (0x0220 -> checksum 0x30, not 0x10)
    const vals = { co: 32, temp: 25 };
    const coSim = sen0466Doc.default({ values: vals });
    coSim.write(Uint8Array.from([0x00, 0xff, 0x01, 0x89, 0x00, 0x00, 0x00, 0x00, 0x00, 0x76]));
    coSim.write(Uint8Array.from([0x00])); // 1-byte register select must preserve pending reply
    assert.deepEqual([...coSim.read()], [0xff, 0x89, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x76]);

    coSim.write(Uint8Array.from([0x00, 0xff, 0x01, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x77]));
    coSim.write(Uint8Array.from([0x00]));
    assert.deepEqual([...coSim.read()], [0xff, 0x88, 0x01, 0x40, 0x04, 0x01, 0x02, 0x00, 0x30]);

    // Lower temperature so thermistor ADC low byte (byte 7) is non-zero -> checksum MUST exclude byte 7!
    vals.temp = 20;
    coSim.write(Uint8Array.from([0x00, 0xff, 0x01, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x77]));
    coSim.write(Uint8Array.from([0x00]));
    const f20 = [...coSim.read()];
    assert.equal(f20[0], 0xff);
    assert.equal(f20[1], 0x88);
    assert.equal((f20[2] << 8) | f20[3], 320);
    assert.equal(f20[4], 0x04);
    assert.equal(f20[5], 0x01);
    assert.notEqual(f20[7], 0, 'test requires non-zero byte 7 to distinguish bytes 1..6 vs 1..7 checksum');
    const csum1to6 = ((~f20.slice(1, 7).reduce((a, b) => a + b, 0)) + 1) & 0xff;
    const csum1to7 = ((~f20.slice(1, 8).reduce((a, b) => a + b, 0)) + 1) & 0xff;
    assert.equal(f20[8], csum1to6, 'SEN0466 0x88 checksum excludes byte 7 per DFRobot FucCheckSum & ESPHome');
    assert.notEqual(f20[8], csum1to7);

    // SEN66: 0x60D0 returns 18 bytes while idle, empty while measuring, and payload write clears pending reply
    const s66 = sen66Doc.default({ values: Object.fromEntries(Object.entries(sen66Doc.inputs).map(([k, v]) => [k, v.start])) });
    s66.write(Uint8Array.from([0x60, 0xd0]));
    const idleVoc = s66.read();
    assert.equal(idleVoc.length, 18, 'SEN66 0x60D0 returns 6 CRC-protected words while idle');
    assert.equal((idleVoc[0] << 8) | idleVoc[1], 100);
    s66.write(Uint8Array.from([0x60, 0xd0, 0x00, 0x64, 0x20])); // write with payload must not queue read reply
    assert.equal(s66.read().length, 0);
    s66.write(Uint8Array.from([0x00, 0x21])); // start measurement
    s66.write(Uint8Array.from([0x60, 0xd0]));
    assert.equal(s66.read().length, 0, 'SEN66 0x60D0 stays empty while measuring');
    s66.reset();
    s66.write(Uint8Array.from([0x60, 0xd0]));
    assert.equal(s66.read().length, 18, 'SEN66 0x60D0 answers again after reset');

    // cleanInputs preserves optional named slider labels and strips invalid non-array labels
    const cleaned = cleanInputs({
      ...sen66Doc.inputs,
      bad: { name: 'Bad', min: 0, max: 1, step: 1, start: 0, labels: 'not-an-array' },
    });
    assert.deepEqual(cleaned.fault.labels, ['OK', 'Not ready', 'Status', 'Unavailable', 'Bad CRC']);
    assert.equal(cleaned.bad.labels, undefined);

    // SEN66 fault injection (1=not ready, 2=status flags, 3=unavailable sentinels, 4=bad CRC, 0=recovery)
    const s66Vals = Object.fromEntries(Object.entries(sen66Doc.inputs).map(([k, item]) => [k, item.start]));
    const s66f = sen66Doc.default({ values: s66Vals });
    const checkAllCrc = (buf) => {
      assert.equal(buf.length % 3, 0);
      for (let i = 0; i < buf.length; i += 3) assert.equal(buf[i + 2], crc8(buf[i], buf[i + 1]));
    };
    s66f.write(Uint8Array.from([0x00, 0x21])); // start measuring
    s66Vals.fault = 1; // Not ready
    s66f.write(Uint8Array.from([0x02, 0x02]));
    const notReady = s66f.read();
    checkAllCrc(notReady);
    assert.equal((notReady[0] << 8) | notReady[1], 0, 'SEN66 fault=1 forces data-ready=0 while measuring');

    s66Vals.fault = 2; // SEN66 diagnostic status flags (bits 21, 11, 9, 7, 6, 4)
    for (const cmd of [[0xd2, 0x06], [0xd2, 0x10]]) {
      s66f.write(Uint8Array.from(cmd));
      const st = s66f.read();
      checkAllCrc(st);
      const bits = (((st[0] << 8) | st[1]) << 16) | ((st[3] << 8) | st[4]);
      assert.equal(bits >>> 0, 0x00200ad0, 'SEN66 fault=2 raises SEN66 diagnostic bits only');
      for (const b of [4, 6, 7, 9, 11, 21]) assert.equal((bits >>> b) & 1, 1);
      for (const b of [10, 12]) assert.equal((bits >>> b) & 1, 0);
    }

    s66Vals.fault = 3; // Unavailable readings (0xFFFF for PM/CO2 uint16, 0x7FFF for RH/temp/VOC/NOx int16)
    s66f.write(Uint8Array.from([0x03, 0x00]));
    const unavail = s66f.read();
    checkAllCrc(unavail);
    const words9 = Array.from({ length: 9 }, (_, i) => (unavail[3 * i] << 8) | unavail[3 * i + 1]);
    assert.deepEqual(words9, [0xffff, 0xffff, 0xffff, 0xffff, 0x7fff, 0x7fff, 0x7fff, 0x7fff, 0xffff]);

    s66Vals.fault = 4; // Bad CRC-8
    s66f.write(Uint8Array.from([0x03, 0x00]));
    const badCrc = s66f.read();
    assert.notEqual(badCrc[2], crc8(badCrc[0], badCrc[1]), 'SEN66 fault=4 corrupts word-0 CRC-8');

    s66Vals.fault = 0; // Clean recovery
    s66f.write(Uint8Array.from([0x02, 0x02]));
    const recoveredReady = s66f.read();
    checkAllCrc(recoveredReady);
    assert.equal((recoveredReady[0] << 8) | recoveredReady[1], 1);
    s66f.write(Uint8Array.from([0x03, 0x00]));
    const recoveredData = s66f.read();
    checkAllCrc(recoveredData);
    assert.equal((recoveredData[0] << 8) | recoveredData[1], Math.round(s66Vals.pm1 * 10));

    // SEN0466 fault injection (1=bad checksum, 2=unavailable/unconfirmed, 3=all 0xFF, 0=recovery)
    const coVals = { co: 32, temp: 25, fault: 1 };
    const coF = sen0466Doc.default({ values: coVals });
    coF.write(Uint8Array.from([0x00, 0xff, 0x01, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x77]));
    const badCs = [...coF.read()];
    assert.notEqual(badCs[8], ((~badCs.slice(1, 7).reduce((a, b) => a + b, 0)) + 1) & 0xff, 'SEN0466 fault=1 corrupts checksum');

    coVals.fault = 2; // Unavailable gas ID + disconnected thermistor + unconfirmed alarm setup (with valid checksum)
    coF.write(Uint8Array.from([0x00, 0xff, 0x01, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x77]));
    const coUnavail = [...coF.read()];
    assert.equal(coUnavail[4], 0x00);
    assert.equal((coUnavail[6] << 8) | coUnavail[7], 0);
    assert.equal(coUnavail[8], ((~coUnavail.slice(1, 7).reduce((a, b) => a + b, 0)) + 1) & 0xff);
    coF.write(Uint8Array.from([0x00, 0xff, 0x01, 0x89, 0x00, 0x00, 0x00, 0x00, 0x00, 0x76]));
    const alarmRej = [...coF.read()];
    assert.equal(alarmRej[2], 0x00);
    assert.equal(alarmRej[8], ((~alarmRej.slice(1, 7).reduce((a, b) => a + b, 0)) + 1) & 0xff);

    coVals.fault = 3; // All-0xFF bus glitch
    assert.deepEqual([...coF.read()], new Array(9).fill(0xff));

    coVals.fault = 0; // Clean recovery
    coF.write(Uint8Array.from([0x00, 0xff, 0x01, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x77]));
    assert.deepEqual([...coF.read()], [0xff, 0x88, 0x01, 0x40, 0x04, 0x01, 0x02, 0x00, 0x30]);
  }
  console.log('ok   Custom I2C sim: full SEN66 (0x6B identity + 9-value 0x0300) and SEN0466 (0x74 0x86 CO + 0x87 temp), live sliders, and NACK controls');
}

// VL53L0X time-of-flight sensor: IDs, paged NVM strobe, single-shot/continuous/timed ranging, out-of-range, noise, offset, and 0x8A address change.
{
  const board = { nanos: 0, drive() {}, pull() {}, i2c() {} };
  const tof = new Vl53l0x({ id: 'tof', type: 'vl53l0x', address: '0x29' });
  tof.attach(board, {});
  const wr = (reg, ...bytes) => { tof.start(false); tof.write(reg); for (const b of bytes) tof.write(b); };
  const rd = (reg, n = 1) => {
    tof.start(false); tof.write(reg);
    tof.start(true);
    const out = [];
    for (let i = 0; i < n; i++) out.push(tof.read());

    return n === 1 ? out[0] : out;
  };

  // 1. Model & revision IDs
  assert.deepEqual([rd(0xc0), rd(0xc1), rd(0xc2)], [0xee, 0xaa, 0x10]);

  // 2. Page 0x01 stop_variable & ref peak rate; page-1 0x00 write does not trigger SYSRANGE_START
  wr(0xff, 0x01);
  assert.equal(rd(0x91), 0x3c);
  assert.deepEqual(rd(0xb6, 2), [0x0a, 0x00]);
  wr(0x00, 0x01);
  wr(0xff, 0x00);
  assert.equal(rd(0x13), 0x00);

  // 3. Page 0x07 NVM strobe (0x6B SPAD info: 6 non-aperture SPADs)
  wr(0xff, 0x07);
  wr(0x94, 0x6b);
  wr(0x83, 0x00);
  assert.equal(rd(0x83), 0x01);
  assert.deepEqual(rd(0x90, 4), [0x00, 0x00, 0x06, 0x00]);
  wr(0xff, 0x00);

  // 4. Single-shot ranging across multiple distances (deterministic with noise=0)
  tof.set({ distance: 150, offset: 0, noise: 0 });
  wr(0x00, 0x01);
  assert.equal(rd(0x00) & 1, 0);
  assert.equal(rd(0x13) & 0x07, 0x04);
  const b1 = rd(0x14, 12);
  assert.equal((b1[0] & 0x78) >> 3, 11);
  assert.equal((b1[10] << 8) | b1[11], 150);

  // Offset applied and clamped
  tof.set({ distance: 400, offset: -12, noise: 0 });
  wr(0x00, 0x01);
  const b2 = rd(0x1e, 2);
  assert.equal((b2[0] << 8) | b2[1], 388);

  // Out of range (>1200 mm and <30 mm) -> 8190 + status 4 (Phase Fail)
  for (const d of [1300, 20]) {
    tof.set({ distance: d, offset: 0, noise: 0 });
    wr(0x00, 0x01);
    const oor = rd(0x14, 12);
    assert.equal((oor[0] & 0x78) >> 3, 6);
    assert.equal((oor[10] << 8) | oor[11], 8190);
  }

  // Noise spreads readings around target distance
  tof.set({ distance: 500, offset: 0, noise: 5 });
  const samples = new Set();
  for (let i = 0; i < 20; i++) {
    wr(0x00, 0x01);
    const r = rd(0x1e, 2);
    const mm = (r[0] << 8) | r[1];
    assert.ok(mm >= 30 && mm <= 1200);
    samples.add(mm);
  }
  assert.ok(samples.size > 1, 'gaussian noise produces varied readings');

  // 5. Continuous timed mode & ClearInterruptMask handshake
  tof.set({ distance: 320, offset: 0, noise: 0 });
  const periodTicks = 50 * 984; // 50 ms
  wr(0x04, (periodTicks >>> 24) & 0xff, (periodTicks >>> 16) & 0xff, (periodTicks >>> 8) & 0xff, periodTicks & 0xff);
  wr(0x00, 0x04);
  assert.equal(rd(0x13) & 0x07, 0x04);
  wr(0x0b, 0x01);
  wr(0x0b, 0x00);
  assert.equal(rd(0x13) & 0x07, 0x00, 'interrupt clears immediately for ClearInterruptMask');
  board.nanos += 60e6; // 60 ms later
  assert.equal(rd(0x13) & 0x07, 0x04, 'next timed sample arrives after inter-measurement period');
  const b3 = rd(0x1e, 2);
  assert.equal((b3[0] << 8) | b3[1], 320);

  // 6. Runtime I2C address change (0x8A) and reset restore
  wr(0x8a, 0x30);
  assert.equal(tof.address, 0x30);
  wr(0xbf, 0x00);
  assert.equal(rd(0xc0), 0x00);
  wr(0xbf, 0x01);
  assert.equal(rd(0xc0), 0xee);
  assert.equal(tof.address, 0x29);

  // 7. ESP32-C3 virtual bench includes tof on GPIO8/GPIO9 alongside oled
  const c3Tof = BENCHES['esp32-c3'].parts.find((p) => p.id === 'tof');
  assert.ok(c3Tof && c3Tof.type === 'vl53l0x' && c3Tof.address === '0x29');
  assert.deepEqual(c3Tof.pins, { SDA: 'GPIO8', SCL: 'GPIO9' });
  console.log('ok   VL53L0X: IDs, paged NVM strobe, single-shot/continuous/timed ranging, out-of-range, noise, offset, and 0x8A address change');
}

// VL53L0X defaults calibrated against ruler measurements, and the offset and noise controls.
{
  const { PART_TYPES } = await import('../hardwire/static/js/sim/bench.js');
  const board = { nanos: 0, drive() {}, pull() {}, i2c() {} };
  const tof = new Vl53l0x({ id: 'tof', type: 'vl53l0x', address: '0x29' });
  tof.attach(board, {});
  const sample = () => {
    tof.start(false); tof.write(0x00); tof.write(0x01);
    tof.start(false); tof.write(0x1e);
    tof.start(true);
    return (tof.read() << 8) | tof.read();
  };
  const originalRandom = Math.random;
  let seed = 1492;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const stats = (n = 4000) => {
    let sum = 0, sq = 0;
    for (let i = 0; i < n; i++) { const v = sample(); sum += v; sq += v * v; }
    const mean = sum / n;
    return { mean, sd: Math.sqrt(sq / n - mean * mean) };
  };
  try {
    const controls = PART_TYPES.vl53l0x.inputs;
    assert.equal(controls.offset.start, 0);
    assert.equal(controls.noise.start, 1);
    assert.deepEqual(tof.now, { distance: 250, offset: 0, noise: 1 });

    // Distance, measured mean, measured standard deviation.
    for (const [d, realMean, realSd] of [[50, 55.06, 1.73], [100, 103.58, 1.86], [200, 207.16, 1.31], [400, 412.06, 2.64], [800, 803.68, 5.16]]) {
      tof.set({ distance: d, offset: controls.offset.start, noise: controls.noise.start });
      const s = stats();
      const expectedSd = 1.58 + 5.6e-6 * d * d;
      assert.ok(Math.abs(s.mean - d) < 0.35);
      assert.ok(Math.abs(s.sd - expectedSd) < 0.12 * expectedSd);
      assert.ok(Math.abs(s.sd - realSd) < 0.8);

      // Per-unit offset can reproduce the board that was measured.
      tof.set({ distance: d, offset: 6, noise: 1 });
      assert.ok(Math.abs(stats(1000).mean - (d + 6)) < 0.7);

      tof.set({ distance: d, offset: -3, noise: 2 });
      const doubled = stats();
      assert.ok(Math.abs(doubled.mean - (d - 3)) < 0.6);
      assert.ok(Math.abs(doubled.sd - 2 * expectedSd) < 0.12 * 2 * expectedSd);

      tof.set({ distance: d, offset: 0, noise: 0 });
      assert.equal(sample(), d, 'zero offset and zero noise give the exact distance');
    }
    tof.set({ distance: 1300, offset: 6, noise: 1 });
    assert.equal(sample(), 8190);
    tof.set({ distance: 1200, offset: 6, noise: 0 });
    assert.equal(sample(), 1200, 'positive offset is clamped to the maximum range');
  } finally {
    Math.random = originalRandom;
  }
  console.log('ok   VL53L0X: calibrated default offset and distance-dependent noise, offset and noise-scale controls');
}


// Rover parts: ESP32-C3 SuperMini (active-low GPIO8 blue LED + GPIO9 BOOT), TP4056 LiPo charger, DRV8833 dual H-bridge, and two N20 DC motors.
// Tests TI DRV8833 truth table, fast-decay & slow-decay 20 kHz LEDC PWM, unwired 4-wire nSLEEP default, 5-wire nSLEEP=0 sleep/coast,
// order-independent @-net attachment (motors listed BEFORE driver), direct 2-pin motor drive, and unpowered driver negative control.
{
  const schema = 'hardwire-wiring/1';
  const wires = (...list) => list.map((w) => { const [from, to] = w.split(' '); return { from, to }; });
  // Intentionally declare motors BEFORE drv in parts[] to prove order-independent @-wire binding.
  const roverPlan = {
    schema,
    parts: [
      { id: 'mcu', type: 'esp32-c3-supermini' },
      { id: 'ml', type: 'dc-motor' },
      { id: 'mr', type: 'dc-motor' },
      { id: 'drv', type: 'drv8833' },
      { id: 'chg', type: 'tp4056', volts: 3.7 },
    ],
    wires: wires(
      'chg:OUT+ drv:VM', 'chg:OUT- drv:GND', 'chg:OUT- mcu:GND',
      'mcu:GPIO3 drv:AIN1', 'mcu:GPIO4 drv:AIN2',
      'mcu:GPIO5 drv:BIN1', 'mcu:GPIO6 drv:BIN2',
      'mcu:GPIO7 drv:nSLEEP', 'mcu:GPIO1 drv:nFAULT',
      'drv:AOUT1 ml:+', 'drv:AOUT2 ml:-',
      'drv:BOUT1 mr:+', 'drv:BOUT2 mr:-',
    ),
  };
  const { parts: roverSpecs, missing } = partsOf(roverPlan, 'esp32-c3-supermini');
  assert.deepEqual(missing, []);
  assert.ok(roverSpecs.every((p) => !p.dead), 'TP4056 powers DRV8833 cleanly');
  const drvSpec = roverSpecs.find((p) => p.id === 'drv');
  const mlSpec = roverSpecs.find((p) => p.id === 'ml');
  assert.ok(drvSpec.pins.AOUT1.startsWith('@') && drvSpec.pins.AOUT1 === mlSpec.pins['+'], 'AOUT1 propagates to motor +');
  assert.ok(drvSpec.pins.AOUT2.startsWith('@') && drvSpec.pins.AOUT2 === mlSpec.pins['-'], 'AOUT2 propagates to motor -');

  const bench = BENCHES['esp32-c3-supermini'];
  const files = Object.fromEntries(Object.entries(bench.engine).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  const demo = BENCHES['esp32-c3'].demos[0];
  const board = new Esp32(bench, readImage(demo.name, file(demo.url), bench), files);
  const attached = Object.fromEntries([...OWN['esp32-c3-supermini'], ...roverSpecs].map((spec) => [spec.id, connect(board, spec)]));
  const { cpu, unit: { LEDC: ledc, GPIO: gpio }, map: { pins: { signals } } } = board;
  const write = (unit, reg, val, n = 0) => cpu.poke(unit.block.base + unit.block.at(reg, n) * 4, val >>> 0);
  const step = (ms) => {
    const end = board.nanos + ms * 1e6;
    while (board.nanos < end - 1 && !board.fault) board.run(Math.min(end, board.nanos + 16e6) / 1e9, Infinity);
    assert.equal(board.fault, null);
  };
  step(250);

  // Verify ESP32-C3 SuperMini onboard active-low blue LED on GPIO8, BOOT button on GPIO9, and DRV8833 nFAULT idle-high pull-up on GPIO1.
  assert.equal(board.pin.GPIO1.line, true, 'DRV8833 nFAULT idles high');
  write(gpio.mux, 'GPIO#', 0x1200, 8);
  write(gpio, 'FUNC#_OUT_SEL_CFG', signals.own, 8);
  write(gpio, 'ENABLE_W1TS', 1 << 8);
  write(gpio, 'OUT_W1TC', 1 << 8); // LOW turns active-low blue LED ON
  attached.light.look(board.nanos);
  step(20);
  near(attached.light.look(board.nanos).level, 1, 0.01, 'SuperMini active-low GPIO8 blue LED ON when low');
  write(gpio, 'OUT_W1TS', 1 << 8); // HIGH turns blue LED OFF
  attached.light.look(board.nanos);
  step(20);
  near(attached.light.look(board.nanos).level, 0, 0.01, 'SuperMini active-low GPIO8 blue LED OFF when high');
  attached.boot.set(true);
  assert.equal(board.pin.GPIO9.line, false, 'SuperMini BOOT button pulls GPIO9 low');
  attached.boot.set(false);
  assert.equal(board.pin.GPIO9.line, true, 'SuperMini BOOT button releases GPIO9 high');

  // Route LEDC ch0..ch3 onto GPIO3..GPIO6 at 20 kHz, and GPIO7 (nSLEEP) as plain output.
  for (let i = 0; i < 4; i++) {
    write(gpio.mux, 'GPIO#', 0x1200, 3 + i);
    write(gpio, 'FUNC#_OUT_SEL_CFG', signals[`LEDC${i}`], 3 + i);
  }
  write(gpio.mux, 'GPIO#', 0x1200, 7);
  write(gpio, 'FUNC#_OUT_SEL_CFG', signals.own, 7);
  write(gpio, 'ENABLE_W1TS', 1 << 7);
  write(gpio, 'OUT_W1TS', 1 << 7); // awake (nSLEEP = HIGH)
  write(ledc, 'CONF', 3); // 40 MHz XTAL
  const tUp = ledc.field('TIMER#_CONF.PARA_UP', 0).bits;
  write(ledc, 'TIMER#_CONF', (500 << 4) | 10 | tUp, 0); // 20 kHz, 10-bit
  const setPwm = (ch, duty10) => {
    write(ledc, 'CH#_DUTY', duty10 << 4, ch);
    write(ledc, 'CH#_CONF1', ledc.field('CH#_CONF1.DUTY_START', ch).bits, ch);
    write(ledc, 'CH#_CONF0', ledc.field('CH#_CONF0.SIG_OUT_EN', ch).bits | ledc.field('CH#_CONF0.PARA_UP', ch).bits, ch);
  };

  // Fast-decay 20 kHz PWM: left motor FWD 50% (IN1=512, IN2=0), right motor REV 90% (IN1=0, IN2=922).
  setPwm(0, 512); setPwm(1, 0); setPwm(2, 0); setPwm(3, 922);
  step(20);
  attached.ml.look(board.nanos); attached.mr.look(board.nanos); attached.drv.look(board.nanos);
  step(40);
  const ml1 = attached.ml.look(board.nanos), mr1 = attached.mr.look(board.nanos), drv1 = attached.drv.look(board.nanos);
  assert.equal(ml1.mode, 'fwd'); near(ml1.speed, 0.5, 0.02, 'DRV8833 fast-decay FWD 50%');
  assert.equal(mr1.mode, 'rev'); near(mr1.speed, -0.9, 0.02, 'DRV8833 fast-decay REV 90%');
  assert.equal(drv1.sleep, false); assert.equal(drv1.a.mode, 'fwd'); assert.equal(drv1.b.mode, 'rev');
  step(40);
  const ml2 = attached.ml.look(board.nanos), mr2 = attached.mr.look(board.nanos);
  assert.notEqual(ml2.angle, ml1.angle, 'forward motor shaft spins');
  assert.notEqual(mr2.angle, mr1.angle, 'reverse motor shaft spins');

  // Slow-decay 20 kHz PWM: left motor FWD 75% (IN1=HIGH(1024), IN2=PWM 25%(256)), right motor REV 15% (IN1=PWM 85%(870), IN2=HIGH(1024)).
  setPwm(0, 1024); setPwm(1, 256); setPwm(2, 870); setPwm(3, 1024);
  step(20); attached.ml.look(board.nanos); attached.mr.look(board.nanos);
  step(40);
  const mlSlow = attached.ml.look(board.nanos), mrSlow = attached.mr.look(board.nanos);
  assert.equal(mlSlow.mode, 'fwd'); near(mlSlow.speed, 0.75, 0.02, 'DRV8833 slow-decay FWD 75%');
  assert.equal(mrSlow.mode, 'rev'); near(mrSlow.speed, -0.15, 0.02, 'DRV8833 slow-decay REV 15%');

  // Brake (1,1) vs Coast (0,0) truth table.
  setPwm(0, 1024); setPwm(1, 1024); setPwm(2, 0); setPwm(3, 0);
  step(20); attached.ml.look(board.nanos); attached.mr.look(board.nanos);
  step(30);
  assert.equal(attached.ml.look(board.nanos)?.mode ?? 'brake', 'brake');
  assert.equal(attached.mr.look(board.nanos)?.mode ?? 'coast', 'coast');

  // Active-low nSLEEP=0 forces both active bridges to SLEEP/COAST.
  setPwm(0, 1024); setPwm(1, 0); setPwm(2, 0); setPwm(3, 1024);
  step(20); attached.ml.look(board.nanos); attached.mr.look(board.nanos); attached.drv.look(board.nanos);
  write(gpio, 'OUT_W1TC', 1 << 7); // nSLEEP = LOW
  step(20); attached.ml.look(board.nanos); attached.mr.look(board.nanos); attached.drv.look(board.nanos);
  step(30);
  assert.equal(attached.drv.awake, false);
  assert.equal(attached.ml.meter.state, 'coast');
  assert.equal(attached.mr.meter.state, 'coast');

  // 4-wire setup (unwired nSLEEP defaults awake) + direct 2-pin motor + unpowered DRV8833 negative control.
  const fourWire = connect(board, { id: 'drv4', type: 'drv8833', pins: { AIN1: 'GPIO3', AIN2: 'GPIO4', AOUT1: '@drv4:AOUT1', AOUT2: '@drv4:AOUT2' } });
  const m4 = connect(board, { id: 'm4', type: 'dc-motor', pins: { '+': '@drv4:AOUT1', '-': '@drv4:AOUT2' } });
  const direct = connect(board, { id: 'direct', type: 'dc-motor', pins: { '+': 'GPIO3', '-': 'GPIO4' } });
  const deadDrv = connect(board, { id: 'dead_drv', type: 'drv8833', dead: true, pins: { AIN1: 'GPIO3', AIN2: 'GPIO4', AOUT1: '@dead:A1', AOUT2: '@dead:A2' } });
  const deadM = connect(board, { id: 'dead_m', type: 'dc-motor', pins: { '+': '@dead:A1', '-': '@dead:A2' } });
  assert.equal(deadDrv.dead, true);
  step(30);
  assert.equal(fourWire.awake, true);
  assert.equal(m4.look(board.nanos).mode, 'fwd');
  assert.equal(direct.look(board.nanos).mode, 'fwd');
  assert.equal(deadM.look(board.nanos).mode, 'coast');
  console.log('ok   ESP32-C3 SuperMini + TP4056 + DRV8833 + N20 DC motors: truth table, fast/slow-decay 20 kHz PWM, nSLEEP, order-independent nets, and dead negative control');
}


// HC-SR04 ultrasonic sensor: trigger pulse, echo delay and width, timeout, range, offset, noise, temperature, and busy echo.
{
  // A board that only keeps time, the TRIG edges and the ECHO level.
  const fake = () => {
    const b = { nanos: 0, alarms: [], echo: [], trig: null };
    b.watch = (end, fn) => (b.trig = fn);
    b.give = (end, level) => b.echo.push([b.nanos, level]);
    b.later = (ns, fn) => b.alarms.push({ at: b.nanos + ns, fn });
    b.to = (ns) => {
      for (;;) {
        b.alarms.sort((x, y) => x.at - y.at);
        if (!b.alarms.length || b.alarms[0].at > ns) break;
        const a = b.alarms.shift();
        b.nanos = a.at;
        a.fn();
      }
      b.nanos = ns;
    };
    b.pulse = (us) => {
      b.trig(true, b.nanos);
      b.nanos += us * 1000;
      b.trig(false, b.nanos);
      return b.nanos; // end of the trigger pulse
    };
    return b;
  };
  // One ping: [delay from end of trigger to ECHO high, ECHO high time] in us, or null if ECHO stayed low.
  const ping = (sensor, b, us = 10) => {
    b.echo.length = 0;
    const end = b.pulse(us);
    b.to(b.nanos + 45e6);
    const rise = b.echo.find(([, level]) => level === true);
    const fall = b.echo.find(([at, level]) => level === false && rise && at > rise[0]);
    b.to(b.nanos + 60e6);
    return rise ? [(rise[0] - end) / 1000, (fall[0] - rise[0]) / 1000] : null;
  };
  const b = fake();
  const sonar = new Hcsr04();
  sonar.attach(b, { TRIG: 'TRIG', ECHO: 'ECHO' });
  assert.deepEqual(b.echo, [[0, false]], 'ECHO starts low');
  const usPerMm = 2000 / 343; // round trip, 20 degrees C

  sonar.set({ distance: 250, offset: 0, noise: 0 });
  let [delay, high] = ping(sonar, b);
  assert.ok(Math.abs(delay - 450) < 0.01, 'ECHO rises about 450 us after the trigger');
  assert.ok(Math.abs(high - 250 * usPerMm) < 0.01, '250 mm gives ' + high + ' us');
  assert.ok(Math.abs(high - 1457.7) < 0.1);

  for (const d of [20, 100, 1000, 4000]) {
    sonar.set({ distance: d });
    [, high] = ping(sonar, b);
    assert.ok(Math.abs(high - d * usPerMm) < 0.01, d + ' mm');
  }
  for (const d of [0, 19, 4001, 5000]) {
    sonar.set({ distance: d });
    [, high] = ping(sonar, b);
    assert.ok(Math.abs(high - 38000) < 0.01, d + ' mm is out of range: ECHO high for 38 ms, got ' + high);
  }

  // A trigger shorter than 10 us does nothing.
  sonar.set({ distance: 250 });
  assert.equal(ping(sonar, b, 5), null);
  assert.ok(ping(sonar, b, 10));
  assert.ok(ping(sonar, b, 9.1), 'as short as busy_wait_us(10) on a Pico can be');

  // Offset shifts the distance.
  sonar.set({ distance: 400, offset: -12 });
  [, high] = ping(sonar, b);
  assert.ok(Math.abs(high - 388 * usPerMm) < 0.01);

  // Temperature changes the speed of sound: colder air is slower, so the echo is longer.
  sonar.set({ distance: 1000, offset: 0, temperature: 0 });
  [, high] = ping(sonar, b);
  assert.ok(Math.abs(high - 2e6 / (343 - 0.606 * 20)) < 0.01);
  sonar.set({ temperature: 20 });

  // A trigger while ECHO is still high is ignored.
  b.echo.length = 0;
  b.pulse(10);
  b.to(b.nanos + 1e6);
  b.pulse(10);
  b.to(b.nanos + 45e6);
  assert.equal(b.echo.filter(([, level]) => level === true).length, 1, 'no second echo while busy');
  b.to(b.nanos + 60e6);

  // Without power it forgets what it was about to do. When the power is back, it waits for a new trigger, and answers that one.
  const rises = () => b.echo.filter(([, level]) => level === true).length;
  const off = (us) => (sonar.power(false), b.to(b.nanos + us * 1000), sonar.power(true));
  for (const [us, before] of [[90, 0], [1000, 1]]) { // before ECHO goes high, and while it is high
    b.echo.length = 0;
    b.pulse(10);
    b.to(b.nanos + us * 1000);
    off(100);
    assert.deepEqual([rises(), b.echo.at(-1)[1]], [before, false], 'ECHO is low without power');
    b.to(b.nanos + 45e6);
    assert.equal(rises(), before, 'no echo of a measurement from before');
    assert.ok(ping(sonar, b));
  }
  for (const isEarly of [true, false]) { // a trigger that began before the power went, or before it was back
    b.echo.length = 0;
    if (isEarly) b.trig(true, b.nanos);
    sonar.power(false);
    if (!isEarly) b.trig(true, b.nanos);
    b.to(b.nanos + 20e3);
    sonar.power(true);
    b.trig(false, b.nanos);
    b.to(b.nanos + 45e6);
    assert.equal(rises(), 0);
  }

  // Noise fitted to one unit: sigma = 0.47 + 0.0000023 x d^2 mm at scale 1, doubled at 2, off at 0.
  const originalRandom = Math.random;
  let seed = 4040;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  try {
    const spread = (n = 3000) => {
      const v = [];
      for (let i = 0; i < n; i++) v.push(ping(sonar, b)[1] / usPerMm);
      const mean = v.reduce((x, y) => x + y, 0) / n;
      return { mean, sd: Math.sqrt(v.reduce((x, y) => x + (y - mean) ** 2, 0) / n) };
    };
    sonar.set({ distance: 500, offset: 0, noise: 1, temperature: 20 });
    let s = spread();
    // Distance, measured mean, measured standard deviation. At 1000 mm the noise leaves out short echoes from side reflections.
    for (const [d, realMean, realSd] of [[50, 57.00, 0], [100, 106.48, 1.31], [200, 199.62, 0.49], [400, 404.08, 0.57], [500, null, null], [800, 798.82, 1.79], [1000, 1006.02, 2.88]]) {
      sonar.set({ distance: d, offset: 0, noise: 1, temperature: 20 });
      const one = spread(1000);
      const expected = 0.47 + 2.3e-6 * d * d;
      assert.ok(Math.abs(one.mean - d) < 0.35, JSON.stringify(one));
      assert.ok(Math.abs(one.sd - expected) < 0.12 * expected, d + ' mm: ' + JSON.stringify(one));
      if (realSd !== null) assert.ok(Math.abs(one.sd - realSd) < 1.0, d + ' mm against the real sensor: ' + JSON.stringify(one));
      sonar.set({ offset: 4 });
      assert.ok(Math.abs(spread(500).mean - (d + 4)) < 0.8, 'offset at ' + d + ' mm');
    }
    sonar.set({ distance: 500, offset: 0, noise: 2, temperature: 20 });
    s = spread();
    assert.ok(Math.abs(s.sd - 2 * (0.47 + 2.3e-6 * 500 * 500)) < 0.15, JSON.stringify(s));
    sonar.set({ noise: 0 });
    for (let i = 0; i < 5; i++) assert.ok(Math.abs(ping(sonar, b)[1] / usPerMm - 500) < 0.001);
    const controls = PART_TYPES.hcsr04.inputs;
    assert.deepEqual([controls.distance.start, controls.offset.start, controls.noise.start, controls.temperature.start], [250, 0, 1, 20]);
    assert.deepEqual(new Hcsr04().now, { distance: 250, offset: 0, noise: 1, temperature: 20 });
  } finally {
    Math.random = originalRandom;
  }
  console.log('ok   HC-SR04: trigger pulse, echo delay and width, 38 ms timeout out of range, offset, temperature, busy echo, and noise scale');
}

// SHT40 temperature and humidity sensor: commands, measurement delays and NACK while busy, CRC, serial number, soft reset, heater, read once, noise, and power.
{
  const fake = () => {
    const b = { nanos: 0, alarms: [] };
    b.pull = () => {};
    b.i2c = () => {};
    b.later = (ns, fn) => b.alarms.push({ at: b.nanos + ns, fn });
    b.to = (ns) => {
      for (;;) {
        b.alarms.sort((x, y) => x.at - y.at);
        if (!b.alarms.length || b.alarms[0].at > ns) break;
        const a = b.alarms.shift();
        b.nanos = a.at;
        a.fn();
      }
      b.nanos = ns;
    };
    return b;
  };
  const b = fake();
  const sht = new Sht40({ id: 'sht', type: 'sht40', address: '0x44' });
  sht.attach(b, { SDA: 'SDA', SCL: 'SCL' });
  const cmd = (c) => { sht.start(false); sht.write(c); sht.stop?.(); };
  const read = (n = 6) => {
    if (sht.address === null) return null; // NACK
    sht.start(true);
    const out = [];
    for (let i = 0; i < n; i++) out.push(sht.read());
    sht.stop();
    return out;
  };
  const crcOk = (r) => r !== null && sht4xCrc(r[0], r[1]) === r[2] && sht4xCrc(r[3], r[4]) === r[5];
  const decode = (r) => {
    const t = (r[0] << 8) | r[1], h = (r[3] << 8) | r[4];
    return [-45 + (175 * t) / 65535, Math.max(0, Math.min(100, -6 + (125 * h) / 65535))];
  };
  const measure = (c, ms) => {
    cmd(c);
    b.to(b.nanos + ms * 1e6);
    return read();
  };

  assert.equal(sht4xCrc(0xbe, 0xef), 0x92, 'CRC of the datasheet example');
  assert.equal(sht.address, 0x44);
  assert.equal(new Sht40({ id: 'x', type: 'sht40' }).address, 0x44, 'default address');
  assert.equal(new Sht40({ id: 'x', type: 'sht40', address: '0x45' }).address, 0x45);

  // Serial number 0x89: two words with CRC
  sht.set({ temperature: 22.5, humidity: 45, noise: 0 });
  let r = measure(0x89, 0);
  assert.ok(crcOk(r));
  assert.equal(((r[0] << 24) | (r[1] << 16) | (r[3] << 8) | r[4]) >>> 0, 0x53485434);
  assert.deepEqual((sht.start(true), [sht.read(), sht.read()]), [0xff, 0xff], 'the answer can be read only once');
  sht.stop();

  // Measurement delays: NACK while busy, answer after the longest duration of the datasheet
  for (const [c, ms] of [[0xfd, 8.3], [0xf6, 4.5], [0xe0, 1.6]]) {
    cmd(c);
    assert.equal(sht.address, null, 'busy right after the command');
    b.to(b.nanos + (ms - 0.01) * 1e6);
    assert.equal(read(), null, 'still busy just before ' + ms + ' ms');
    b.to(b.nanos + 0.02 * 1e6);
    assert.equal(sht.address, 0x44);
    r = read();
    assert.ok(crcOk(r), 'CRC of command ' + c.toString(16));
    const [t, h] = decode(r);
    assert.ok(Math.abs(t - 22.5) < 0.003 && Math.abs(h - 45) < 0.002, JSON.stringify([t, h]));
  }

  // Set values across the range, with noise off
  for (const [t, h] of [[-40, 0], [0, 20], [25, 50], [37.2, 63.5], [85, 100], [125, 99]]) {
    sht.set({ temperature: t, humidity: h, noise: 0 });
    const [rt, rh] = decode(measure(0xfd, 9));
    assert.ok(Math.abs(rt - t) < 0.003, t + ' -> ' + rt);
    assert.ok(Math.abs(rh - h) < 0.002, h + ' -> ' + rh);
  }

  // Humidity is cropped to 0 ... 100 %RH
  sht.set({ temperature: 25, humidity: 100, noise: 0 });
  assert.ok(decode(measure(0xfd, 9))[1] <= 100);

  // Heater commands: accepted, answer after the heater time and a high repeatability measurement
  sht.set({ temperature: 25, humidity: 50, noise: 0 });
  for (const [c, ms] of [[0x39, 1008.3], [0x32, 108.3], [0x2f, 1008.3], [0x24, 108.3], [0x1e, 1008.3], [0x15, 108.3]]) {
    cmd(c);
    b.to(b.nanos + (ms - 0.1) * 1e6);
    assert.equal(read(), null, 'heater command ' + c.toString(16) + ' still busy');
    b.to(b.nanos + 0.2 * 1e6);
    r = read();
    assert.ok(crcOk(r));
    assert.ok(Math.abs(decode(r)[0] - 25) < 0.003);
  }

  // Soft reset: busy for at most 1 ms, and forgets an answer
  measure(0xfd, 9);
  cmd(0x94);
  assert.equal(sht.address, null);
  b.to(b.nanos + 1.01 * 1e6);
  assert.equal(sht.address, 0x44);
  sht.start(true);
  assert.equal(sht.read(), 0xff, 'soft reset forgets the answer');
  sht.stop();
  // Soft reset during a measurement aborts it
  cmd(0xfd);
  cmd(0x94);
  b.to(b.nanos + 20 * 1e6);
  sht.start(true);
  assert.equal(sht.read(), 0xff, 'a measurement aborted by soft reset gives no answer');
  sht.stop();

  // Without power it doesn't answer, and forgets what it was doing
  cmd(0xfd);
  sht.power(false);
  assert.equal(sht.address, null);
  sht.power(true);
  b.to(b.nanos + 20 * 1e6);
  assert.equal(sht.address, 0x44);
  sht.start(true);
  assert.equal(sht.read(), 0xff, 'no answer from before the power went');
  sht.stop();

  // Noise: a third of the datasheet repeatability, by repeatability mode; scale 2 doubles it, 0 turns it off
  const originalRandom = Math.random;
  let seed = 4040;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  try {
    const spread = (c, n = 4000) => {
      const ts = [], hs = [];
      for (let i = 0; i < n; i++) {
        const [t, h] = decode(measure(c, 1200));
        ts.push(t);
        hs.push(h);
      }
      const sd = (v) => { const m = v.reduce((x, y) => x + y, 0) / v.length; return [m, Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / v.length)]; };
      return { t: sd(ts), h: sd(hs) };
    };
    sht.set({ temperature: 25, humidity: 50, noise: 1 });
    for (const [c, st, sh] of [[0xfd, 0.04 / 3, 0.08 / 3], [0xf6, 0.07 / 3, 0.15 / 3], [0xe0, 0.1 / 3, 0.25 / 3]]) {
      const s = spread(c);
      assert.ok(Math.abs(s.t[0] - 25) < 0.005 && Math.abs(s.h[0] - 50) < 0.01, JSON.stringify(s));
      assert.ok(Math.abs(s.t[1] - st) < 0.1 * st, 'temperature noise ' + JSON.stringify(s.t));
      assert.ok(Math.abs(s.h[1] - sh) < 0.1 * sh, 'humidity noise ' + JSON.stringify(s.h));
    }
    sht.set({ noise: 2 });
    let s = spread(0xfd);
    assert.ok(Math.abs(s.t[1] - 2 * 0.04 / 3) < 0.1 * 2 * 0.04 / 3 && Math.abs(s.h[1] - 2 * 0.08 / 3) < 0.1 * 2 * 0.08 / 3, JSON.stringify(s));
    sht.set({ noise: 0 });
    s = spread(0xfd, 20);
    assert.ok(s.t[1] < 1e-9);
    assert.ok(s.h[1] < 1e-9);
    const controls = PART_TYPES.sht40.inputs;
    assert.deepEqual([controls.temperature.start, controls.humidity.start, controls.noise.start], [22.5, 45, 1]);
    assert.deepEqual(new Sht40({ id: 'x', type: 'sht40' }).now, { temperature: 22.5, humidity: 45, noise: 1 });
  } finally {
    Math.random = originalRandom;
  }
  console.log('ok   SHT40: commands, delays and NACK while busy, CRC, serial number, soft reset, heater, read once, noise scale, and power');
}

// BMP280 pressure and temperature sensor: chip id 0x58, calibration, reserved humidity registers, forced and normal mode, reset, and the same readings as the BME280.
{
  const board = { nanos: 0, drive() {}, pull() {}, i2c() {} };
  const make = (cls, address) => {
    const chip = new cls({ id: 'p', type: 'bmp280', address });
    chip.attach(board, {});
    return chip;
  };
  const wr = (chip, reg, ...bytes) => { chip.start(false); chip.write(reg); for (const b of bytes) chip.write(b); chip.stop?.(); };
  const rd = (chip, reg, n = 1) => {
    chip.start(false); chip.write(reg);
    chip.start(true);
    const out = [];
    for (let i = 0; i < n; i++) out.push(chip.read());
    chip.stop?.();
    return n === 1 ? out[0] : out;
  };
  const bmp = make(Bmp280, '0x76');
  const bme = make(Bme280, '0x76');
  assert.equal(rd(bmp, 0xd0), 0x58);
  assert.equal(rd(bme, 0xd0), 0x60);
  assert.equal(new Bmp280({ id: 'p', type: 'bmp280', address: '0x77' }).address, 0x77);
  assert.deepEqual(bmp.now, { temperature: 22.5, pressure: 1013 });

  // The same temperature and pressure calibration as the BME280, and no humidity calibration
  assert.deepEqual(rd(bmp, 0x88, 24), rd(bme, 0x88, 24));
  assert.equal(rd(bmp, 0xa1), 0);
  assert.deepEqual(rd(bmp, 0xe1, 7), [0, 0, 0, 0, 0, 0, 0]);

  // Compensation of the Adafruit BMP280 library, from the registers
  const calib = rd(bmp, 0x88, 24);
  const u16 = (i) => calib[i] | (calib[i + 1] << 8);
  const s16 = (i) => (u16(i) << 16) >> 16;
  const [T1, T2, T3] = [u16(0), s16(2), s16(4)];
  const [P1, P2, P3, P4, P5, P6, P7, P8, P9] = [u16(6), s16(8), s16(10), s16(12), s16(14), s16(16), s16(18), s16(20), s16(22)];
  const decode = (chip) => {
    const d = rd(chip, 0xf7, 8);
    const adcP = (d[0] << 12) | (d[1] << 4) | (d[2] >> 4);
    const adcT = (d[3] << 12) | (d[4] << 4) | (d[5] >> 4);
    const v1 = (adcT / 16384 - T1 / 1024) * T2;
    const v2 = (adcT / 131072 - T1 / 8192) ** 2 * T3;
    const fine = v1 + v2;
    let a = fine / 2 - 64000;
    let b = (a * a * P6) / 32768 + a * P5 * 2;
    b = b / 4 + P4 * 65536;
    a = ((P3 * a * a) / 524288 + P2 * a) / 524288;
    a = ((1 + a / 32768) * P1) || 1;
    let p = 1048576 - adcP;
    p = ((p - b / 4096) * 6250) / a;
    a = (P9 * p * p) / 2147483648;
    b = (p * P8) / 32768;
    p = p + (a + b + P7) / 16;
    return { t: (v1 + v2) / 5120, p: p / 100, humidity: d.slice(6), raw: d };
  };

  for (const [t, p] of [[22.5, 1013], [-10, 950], [40, 1050], [0, 300], [85, 1100], [15, 850]]) {
    for (const chip of [bmp, bme]) chip.set({ temperature: t, humidity: 45, pressure: p });
    wr(bmp, 0xf4, 0x25 | 1); // pressure x1, temperature x1, forced
    wr(bme, 0xf2, 0x01);
    wr(bme, 0xf4, 0x25 | 1);
    const a = decode(bmp), b = decode(bme);
    assert.ok(Math.abs(a.t - t) < 0.01, t + ' -> ' + a.t);
    assert.ok(Math.abs(a.p - p) < 0.05, p + ' -> ' + a.p);
    assert.deepEqual(a.raw.slice(0, 6), b.raw.slice(0, 6), 'same pressure and temperature bytes as the BME280');
    assert.deepEqual(a.humidity, [0, 0], 'no humidity data');
    assert.equal(rd(bmp, 0xf4) & 3, 0, 'forced mode goes back to sleep');
  }

  // 0xF2 is reserved: a write does nothing, and it reads as 0
  wr(bmp, 0xf2, 0x05);
  assert.equal(rd(bmp, 0xf2), 0);

  // Neither do writes to the calibration, the chip id, the status and the data, and only 0xB6 resets it. The same on the BME280
  for (const chip of [bmp, bme]) {
    const before = rd(chip, 0x80, 128);
    for (const reg of [0x88, 0xa1, 0xd0, 0xe0, 0xe1, 0xe7, 0xf3, 0xf7, 0xfd, 0xfe]) wr(chip, reg, 0x55);
    assert.deepEqual(rd(chip, 0x80, 128), before);
  }

  // Normal mode: a read measures again
  bmp.set({ temperature: 10, pressure: 900 });
  wr(bmp, 0xf4, 0x27);
  bmp.set({ temperature: 30, pressure: 1000 });
  const n = decode(bmp);
  assert.ok(Math.abs(n.t - 30) < 0.01 && Math.abs(n.p - 1000) < 0.05, JSON.stringify(n));
  assert.equal(rd(bmp, 0xf4) & 3, 3, 'normal mode stays');

  // Standby and filter bits of 0xF5 are kept, as on the BME280
  wr(bmp, 0xf5, 0x2c);
  wr(bme, 0xf5, 0x2c);
  assert.equal(rd(bmp, 0xf5), rd(bme, 0xf5));

  // Several registers in one transfer are pairs of number and value, on both. Reading goes on to the next one
  for (const chip of [bmp, bme]) {
    wr(chip, 0xf5, 0xa0, 0xf4, 0x27);
    assert.deepEqual(rd(chip, 0xf4, 2), [0x27, 0xa0]);
  }

  // Soft reset
  wr(bmp, 0xe0, 0xb6);
  assert.equal(rd(bmp, 0xf4), 0);
  assert.equal(rd(bmp, 0xd0), 0x58);
  assert.deepEqual(rd(bmp, 0xf7, 8), [0x80, 0, 0, 0x80, 0, 0, 0, 0]);

  // Without power it forgets its settings, and the chip id stays 0x58
  wr(bmp, 0xf4, 0x27);
  bmp.power(false);
  assert.equal(bmp.address, null);
  bmp.power(true);
  assert.equal(rd(bmp, 0xf4), 0);
  assert.equal(rd(bmp, 0xd0), 0x58);

  const controls = PART_TYPES.bmp280.inputs;
  assert.deepEqual([controls.temperature.start, controls.pressure.start], [22.5, 1013]);
  assert.equal(controls.humidity, undefined);
  console.log('ok   BMP280: chip id 0x58, calibration, reserved humidity registers, forced and normal mode, reset, power, and the same readings as the BME280');
}

// The voltages and currents of a wiring plan. It ends the process, so it has to be the last.
await import('./test_analog_mna.mjs');
