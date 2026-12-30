import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partsOf } from '../hardwire/static/js/plan.js';
import { Avr } from '../hardwire/static/js/sim/avr.js';
import { BENCHES } from '../hardwire/static/js/sim/bench.js';
import { Esp32 } from '../hardwire/static/js/sim/esp32.js';
import { readImage } from '../hardwire/static/js/sim/image.js';
import { connect } from '../hardwire/static/js/sim/parts.js';
import { Pico } from '../hardwire/static/js/sim/pico.js';

const CHIPS = { avr: Avr, rp2040: Pico, rp2350: Pico, esp32: Esp32 };
const file = (url) => readFileSync(new URL(`../hardwire${url.replace(/^\/api\/registers\/(.+)/, '/registers/$1.json')}`, import.meta.url));
const planOf = (demo) => JSON.parse(file(demo.plan));
import {Logic, Ring, summary, vcd} from '../hardwire/static/js/sim/logic.js';
import {writeFileSync} from 'node:fs';
function rig(id, index = 0, remove) {
  const bench = BENCHES[id], demo = bench.demos[index];
  const files = Object.fromEntries(Object.entries(bench.engine ?? {}).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  const board = new CHIPS[bench.kind](bench, readImage(demo.name, file(demo.url), bench), files);
  const parts = partsOf(planOf(demo), id).parts.filter(p => p.id !== remove);
  for (const p of parts) {
    const part = connect(board, p);
    if (p.id === 'knob') part.set(50);
    if (p.id === 'temp') part.set(23.4);
  }
  const run = ms => {
    const end = board.nanos + ms * 1e6;
    while (board.nanos < end - 1 && !board.fault) board.run(Math.min(end, board.nanos + 16e6) / 1e9, Infinity);
    assert.equal(board.fault, null);
  };
  const take = (window_ms, decode, channels) => {
    const capture = new Logic(board, parts, {window_ms, decode, channels});
    run(window_ms);
    const trace = capture.finish();
    return {trace, ...summary(trace, {decode})};
  };
  return {board, parts, take, run};
}

let negatives = 0;
function reject(name, check) {
  check();
  console.log('rejected:', name);
  negatives++;
}

// VCD scalar changes must round-trip every timestamp and bit, including simultaneous changes.
function sample(name, {trace, ...report}) {
  const text = vcd(trace);
  assert.match(text, /\$timescale 1 ns \$end/);
  const ids = [...text.matchAll(/^\$var wire 1 (\S) (\w+) \$end$/gm)].map(m => m[1]);
  assert.equal(new Set(ids).size, trace.channels.length);
  let at = -1, mask = 0, index = 0;
  for (const line of text.split('\n')) {
    if (line[0] === '#') {
      assert.ok(+line.slice(1) > at);
      at = +line.slice(1);
    } else if (/^[01]/.test(line)) {
      const i = ids.indexOf(line.slice(1));
      assert.ok(i >= 0);
      mask = (mask & ~(1 << i)) | (Number(line[0]) << i);
      if (mask === trace.masks[index] && at === trace.times[index]) index++;
    }
  }
  assert.equal(at, trace.end_ns);
  assert.equal(index, trace.times.length);
  console.log('ok', name, report.total, 'events,', index, 'VCD states');
  if (process.env.LOGIC_SAMPLES) {
    const base = `${process.env.LOGIC_SAMPLES}/${name}`;
    writeFileSync(base + '.vcd', text);
    writeFileSync(base + '.json', JSON.stringify(report, null, 2) + '\n');
  }
}

const uno = rig('uno');
const oled = uno.take(3, 'i2c');
assert.deepEqual(oled.channels, ['A4', 'A5']);
assert.deepEqual(oled.events.slice(0, 2).map(e => e.type), ['START', 'ADDRESS']);
assert.deepEqual(oled.events[1], {type:'ADDRESS', t_ns:454500, end_ns:474500, address:0x3c, direction:'WRITE', ack:'ACK', hz:400000, pc:'0x00000584'});
assert.deepEqual(oled.events.slice(2, 28).map(e => e.byte), [0,0xae,0xd5,0x80,0xa8,0x3f,0xd3,0,0x40,0x8d,0x14,0x20,0,0xa1,0xc8,0xda,0x12,0x81,0xcf,0xd9,0xf1,0xdb,0x40,0xa4,0xa6,0xaf]);
assert.ok(oled.events.slice(2,28).every(e => e.ack === 'ACK'));
assert.equal(oled.events[28].type, 'STOP');
sample('uno-ssd1306', oled);
const serial = uno.take(300, 'uart', ['D1']);
const bytes = summary(serial.trace, {decode:'uart'}, 4096).events;
assert.deepEqual(bytes.map(e => e.byte), uno.board.serialOut);
assert.match(Buffer.from(uno.board.serialOut).toString(), /Hardwire bench demo, ATmega328P at 16 MHz/);
assert.equal(serial.errors, 0);
sample('uno-uart', serial);
uno.run(97);
const pwm = uno.take(50, 'pwm', ['D9']);
assert.ok(Math.abs(pwm.signals.D9.hz - 976.5625) < 0.01);
assert.ok(Math.abs(pwm.signals.D9.duty_pct - 25) < 0.05);
assert.equal(pwm.signals.D9.pc, undefined);
sample('uno-pwm', pwm);

const weather = rig('pico',3).take(50,'i2c');
assert.deepEqual(weather.channels,['GP4','GP5']);
assert.deepEqual(weather.reconstructed, []); // GP4/GP5 are moved by firmware, not the I2C controller
const bme = weather.events;
assert.deepEqual(bme.slice(0,5).map(e => e.type), ['START','ADDRESS','DATA','RESTART','ADDRESS']);
assert.deepEqual([bme[1].address,bme[1].direction,bme[2].byte,bme[4].address,bme[4].direction],[0x76,'WRITE',0x88,0x76,'READ']);
assert.deepEqual(bme.slice(5,31).map(e => e.byte),[112,107,67,103,24,252,125,142,67,214,208,11,39,11,140,0,249,255,140,60,248,198,112,23,0,75]);
assert.ok(bme.slice(5,30).every(e => e.ack === 'ACK'));
assert.equal(bme[30].ack,'NACK');
assert.equal(bme[31].type,'STOP');
assert.match(bme[1].pc, /^0x1000[0-9a-f]{4}$/);
sample('pico-bme280',weather);
const pico = rig('pico');
pico.run(129.27);
const tft = pico.take(1,'spi');
// Capture a short window instead for the exact window-address sequence (the TFT keeps CS low).
const init = rig('pico');
init.run(129.25);
const analyzer = new Logic(init.board,init.parts,{decode:'spi'});
init.run(0.1);
const trace = analyzer.finish();
const commands = {trace,...summary(trace,{decode:'spi'})};
assert.deepEqual(commands.events.slice(0,16).map(e=>e.mosi), [0x3a,0x55,0x36,0,0x21,0x2a,0,0,0,239,0x2b,0,0,0,239,0x2c]);
assert.equal(commands.events[0].hz,62500000);
assert.match(commands.events[0].pc, /^0x1000[0-9a-f]{4}$/);
sample('pico-tft',commands);
// All that a chip prints from its first microsecond on, with the baud rate that its boot ROM works out for itself from the crystal.
for (const id of ['esp32','esp32-c3','esp32-c6','esp32-s3']) {
  const chip = rig(id), boot = chip.take(400,'uart'), text = Buffer.from(summary(boot.trace,{decode:'uart'},4096).events.map(e=>e.byte)).toString();
  assert.equal(boot.errors,0);
  assert.equal(text,Buffer.from(chip.board.serialOut).toString());
  assert.match(text,/POWERON[^]*moods: calm/);
  console.log('ok',id,'boot messages,',text.length,'bytes at',Math.round(boot.trace.baud),'baud');
}
for (const [id, pair] of [['esp32',[95,111]],['esp32-c3',[0,66]],['esp32-c6',[127,143]],['esp32-s3',[151,127]]]) {
  const frame = rig(id).take(400,'spi');
  assert.ok(frame.total > 3000 && frame.wrapped);
  assert.deepEqual(frame.events.slice(0,16).map(e=>e.mosi),Array(8).fill(pair).flat());
  assert.ok(frame.events.every(e=>e.hz === 40000000 && /^0x[0-9a-f]{8}$/.test(e.pc)));
  sample(id+'-tft',frame);
}
{
  // ESP32-C6 hardware I2C0 ACK (0x3C) + absent 0x55 NACK with causal PC capture.
  const c6 = rig('esp32-c6');
  c6.run(300);
  const {board} = c6, {cpu, unit:{I2C0:i2c, GPIO:gpio, PCR:pcr}, map:{pins:{signals}}} = board;
  const write = (unit, register, value, n = 0) => cpu.poke(unit.block.base + unit.block.at(register, n) * 4, value);
  board.hardI2c({SDA:'GPIO23',SCL:'GPIO22'},{address:0x3c,start(){},write(){},read(){return 0;},stop(){}});
  for (const [pin, sig] of [[23,'I2C0_SDA'],[22,'I2C0_SCL']]) {
    write(gpio.mux,'GPIO#',0x1300,pin);
    write(gpio,'FUNC#_OUT_SEL_CFG',signals[sig],pin);
  }
  write(pcr,'I2C_SCLK_CONF',1<<22); // 40 MHz XTAL
  write(i2c,'SCL_LOW_PERIOD',199);
  write(i2c,'SCL_HIGH_PERIOD',200);
  const capture = new Logic(board,[],{channels:['GPIO23','GPIO22'],decode:'i2c',window_ms:10});
  const xfer = (addr) => {
    write(i2c,'FIFO_CONF',(1<<12)|(1<<13));
    write(i2c,'FIFO_CONF',0);
    write(i2c,'DATA',addr<<1);
    write(i2c,'COMD#',6<<11,0); // START
    write(i2c,'COMD#',(1<<11)|0x100|1,1); // WRITE 1 byte, check ACK
    write(i2c,'COMD#',2<<11,2); // STOP
    write(i2c,'CTR',(1<<4)|(1<<5)); // MS_MODE | TRANS_START
    cpu.time = i2c.done.at;
    cpu.ring(i2c.done);
  };
  xfer(0x3c);
  xfer(0x55);
  const trace = capture.finish(), report = summary(trace,{decode:'i2c'});
  assert.equal(report.errors,1);
  assert.equal(report.events.find(e=>e.type==='ADDRESS' && e.address===0x3c)?.ack,'ACK');
  assert.equal(report.first_error.address,0x55);
  assert.equal(report.first_error.ack,'NACK');
  assert.match(report.first_error.pc,/^0x4080[0-9a-f]{4}$/);
  sample('esp32-c6-i2c-nack',{trace,...report});
}

reject('hardware NACK without SSD1306', () => {
  const missing = rig('uno',0,'oled').take(1,'i2c',['A4','A5']);
  assert.equal(missing.first_error.address,0x3c);
  assert.equal(missing.first_error.ack,'NACK');
  assert.equal(missing.first_error.pc,'0x00000584');
  sample('uno-missing',missing);
});
reject('bit-banged NACK without BME280', () => {
  const missing = rig('pico',3,'air').take(50,'i2c',['GP4','GP5']);
  assert.equal(missing.first_error.address,0x76);
  assert.equal(missing.first_error.ack,'NACK');
  assert.match(missing.first_error.pc, /^0x1000[0-9a-f]{4}$/);
});
reject('overwritten DMA history',()=>{
  assert.equal(tft.wrapped,true);
  assert.ok(tft.start_ns > 129270000 && tft.trace.times.length <= 65536);
});
for (const mode of [1,2,3]) reject(`wrong TFT mode ${mode}`,()=>assert.equal(summary(trace,{decode:'spi',mode}).total,0));
for (const [key, values] of Object.entries({
  channels:[[],['A4','A4'],['GP0'],['A6'],['D20'],['GND'],['__proto__'],['@net'],['A4',null],['d9'],['A4',{}],'A4',null,uno.board.bench.pins.slice(0,9)],
  mode:[-1,4,1.5,'1'],baud:[0,10000001,NaN,'9600'],window_ms:[0,-1,2001,1.2,Infinity],decode:['can','SPI',null]
})) for (const bad of values) reject(`${key}=${JSON.stringify(bad)}`,()=>assert.throws(()=>new Logic(uno.board,uno.parts,{[key]:bad}),/Choose|expected|decoder/));
for (const decode of ['i2c','spi']) reject(`incomplete ${decode} pins`,()=>assert.throws(()=>new Logic(uno.board,uno.parts,{decode,channels:['A4']}),/enough/));
const held = new Ring(32,0,0);
reject('stuck-low I2C',()=>{
  const report = summary(held.trace(['D0','D1'],100000),{decode:'i2c'});
  assert.equal(report.warning,'Bus held low');
  assert.equal(report.total,0);
});
reject('DC is not PWM',()=>assert.equal(summary(held.trace(['D0'],1000)).signals.D0.hz,undefined));
reject('UART stop low',()=>{
  const line = new Ring(32,0,1);
  line.push(200,0);
  const result = summary(line.trace(['D1'],12000),{decode:'uart',baud:1000000});
  assert.deepEqual(result.events.map(e=>e.type),['FRAMING_ERROR']);
});
reject('truncated stop bit',()=>{
  const line = new Ring(32,0,1);
  line.push(200,0);
  assert.equal(summary(line.trace(['D1'],9000),{decode:'uart',baud:1000000}).total,0);
});
for (const mode of [0,1,2,3]) {
  // Independent GPIO vectors: change data on launch and sample on the opposite edge.
  const idle = mode >> 1, bus = new Ring(128,0,4|idle);
  bus.push(20,idle);
  let data = 0;
  for (let i=0;i<8;i++) {
    const t = 100 + 100*i;
    if (mode & 1) bus.push(t,(idle^1)|data);
    data = ((0xa5 >> (7-i)) & 1)*2 + ((0x3c >> (7-i)) & 1)*8;
    bus.push(t+10,(idle^(mode&1))|data);
    if (!(mode&1)) bus.push(t+25,(idle^1)|data);
    bus.push(t+75,idle|data);
  }
  bus.push(905,4|idle|data);
  const frame = bus.trace(['clk','tx','cs','rx'],1000);
  const answer = summary(frame,{decode:'spi',mode});
  assert.equal(answer.total,1);
  assert.deepEqual([answer.events[0].mosi,answer.events[0].miso,answer.events[0].hz],[0xa5,0x3c,1e7]);
  reject(`inactive CS mode ${mode}`,()=>assert.equal(summary({...frame,masks:frame.masks.map(m=>m|4)},{decode:'spi',mode}).total,0));
}
{
  // An ESP32 can wait between a command and the answer: clocks without data. They are in the waveform and in no byte, and the decoder names them.
  // Here through the registers, as a driver does it: command 0x0B at 80 MHz, the dummy phase, and one byte from a part that says 0xA5.
  const {board} = rig('esp32-c3'), {cpu, unit:{SPI2:spi, GPIO:gpio}, map:{pins:{signals}}} = board;
  const write = (unit, register, value, n = 0) => cpu.poke(unit.block.base + unit.block.at(register,n)*4,value);
  const wires = {SCK:'GPIO5',MOSI:'GPIO18',CS:'GPIO19',MISO:'GPIO20'};
  board.hardSpi(wires,{exchange:()=>0xa5});
  for (const [pin, signal] of [[5,'FSPICLK'],[18,'FSPID'],[19,'FSPICS0'],[20,'own']]) {
    write(gpio.mux,'GPIO#',0x1200,pin); // the matrix, and it may be read
    write(gpio,'FUNC#_OUT_SEL_CFG',signals[signal],pin);
  }
  write(gpio,'FUNC#_IN_SEL_CFG',0x40|20,signals.FSPIQ);
  const read = (clocks, mode = 0, more = {}, wait = 1000) => {
    write(spi,'USER',0);
    for (const [field, value] of Object.entries({
      'USER.USR_COMMAND':1,USR_COMMAND_BITLEN:7,USR_COMMAND_VALUE:0x0b,'USER.USR_DUMMY':+(clocks > 0),USR_DUMMY_CYCLELEN:clocks-1,'USER.USR_MISO':1,MS_DATA_BITLEN:7,
      MST_CLK_SEL:1,CLK_EQU_SYSCLK:1,CK_IDLE_EDGE:mode>>1,CK_OUT_EDGE:(mode>>1)^(mode&1),...more
    })) spi.field(field).value = value;
    cpu.time = Math.ceil(cpu.time);
    const capture = new Logic(board,[],{channels:Object.values(wires),decode:'spi',window_ms:1});
    const start = cpu.time += wait;
    write(spi,'CMD',spi.field('CMD.USR').bits);
    cpu.time = spi.done.at;
    cpu.ring(spi.done);
    const trace = capture.finish(), report = summary(trace,{decode:'spi',mode});
    const edges = vcd(trace).split('$end\n').at(-1).split('\n').filter(line => line === (mode>>1 ? '0A' : '1A')); // the first one of each clock, in the file
    return {start,trace,report,said:[report.events.map(e=>[e.t_ns-start,e.dummy_bits ?? [e.mosi,e.miso]]),edges.length,report.warning]};
  };
  // events: [how many clocks come before it, what it says]
  const expected = (mode, events, clocks, warning) => [events.map(([before, what])=>[Math.round((before+(mode&1 ? 0.75 : 0.25))*12.5),what]),clocks,warning];
  for (const mode of [0,1,2,3]) for (const clocks of [0,1,4,8,12,256]) {
    const {start,trace,report,said} = read(clocks,mode), {times,masks} = trace, from = start+103, to = start+100+clocks*12.5;
    assert.deepEqual(said,expected(mode,[[0,[0x0b,0]],...(clocks ? [[8,clocks]] : []),[8+clocks,[0,0xa5]]],16+clocks));
    assert.ok(masks.every((m,i)=>!(m&10) || times[i] < from || times[i] >= to)); // both data lines rest meanwhile
    if (clocks === 8 && !mode) sample('esp32-c3-dummy',{trace,...report});
    if (clocks % 8) reject(`${clocks} dummy clocks as data, mode ${mode}`,()=>assert.notEqual(summary({...trace,dummies:[]},{decode:'spi',mode}).events[1]?.miso,0xa5));
  }
  for (const [name, {said}, ...what] of [
    ['without a clock',read(8,0,{USR_DUMMY_IDLE:1}),[[0,[0x0b,0]],[16,[0,0xa5]]],16],
    ['after half a byte',read(4,0,{USR_DUMMY_IDLE:0,USR_COMMAND_BITLEN:3}),[[4,4],[8,[0,0xa5]]],16,'Partial SPI byte'],
    ['after an address on four lines',read(8,0,{'USER.USR_ADDR':1,USR_ADDR_BITLEN:23,FADDR_QUAD:1}),[[0,[0x0b,0]],[14,8],[22,[0,0xa5]]],24],
    ['cut off by the end',read(8,0,{},1e6-150),[[0,[0x0b,0]]],12,'Open CS frame']
  ]) reject(`dummy phase ${name}`,()=>assert.deepEqual(said,expected(0,...what)));
}
{
  // Straight into the analyzer, as a peripheral does it, at 80 MHz. words: [when, value, bits, reply]. CS falls at `from` and stays low.
  const names = ['SCK','MOSI','CS','MISO'], byte = [200,0x0b,8,0xa5];
  const take = (from, ...words) => {
    const pin = Object.fromEntries(names.map(n=>[n,{line:n === 'CS',edges:[]}])), board = {bench:{pins:names},pin,nanos:0};
    const capture = new Logic(board,[],{channels:names,decode:'spi'});
    for (const [at, value, bits, reply] of words) capture.spi('SCK','MOSI','MISO',80e6,0,value,reply,bits,at);
    pin.CS.edges[0](false,from);
    board.nanos = 1000;
    const trace = capture.finish();
    return {trace,...summary(trace,{decode:'spi'})};
  };
  // A program that moves CS by itself can be late: here it falls in the middle of a dummy phase, and a second transfer follows in the same frame.
  reject('half a dummy phase counted into the next one',()=>assert.deepEqual(
    take(250,[100,0x0b],[200,null],[300,0,8,0x11],[500,0x0c],[600,null],[700,0,8,0xa5]).events.map(e=>[e.t_ns,e.end_ns,e.dummy_bits ?? [e.mosi,e.miso]]),
    [[303,391,[0,0x11]],[503,591,[0x0c,0]],[603,691,8],[703,791,[0,0xa5]]]));
  // What can't be a dummy phase leaves the capture as it is without it, and an answer in one changes nothing.
  for (const [name, word, same] of [['of 65536 clocks',[100,null,65536]],['of 257 clocks',[100,null,257]],['of NaN clocks',[100,null,NaN]],['at NaN ns',[NaN,null]],['with an answer',[100,null,8,0xa5],[100,null]]])
    reject(`dummy phase ${name}`,()=>assert.deepEqual(take(50,word,byte),same ? take(50,same,byte) : take(50,byte)));
}
const picks = uno.board.bench.pins.slice(0,8);
const watched = uno.board.pin.D0.edges.length;
const eight = new Logic(uno.board,uno.parts,{channels:picks},8);
reject('overlapping capture',()=>assert.throws(()=>new Logic(uno.board,uno.parts),/progress/));
for(let i=0;i<40;i++) { uno.board.drive(picks[i%8],!(uno.board.pin[picks[i%8]].line)); uno.run(0.01); }
const wrapped = eight.finish();
reject('old GPIO edges evicted',()=>{
  assert.equal(wrapped.wrapped,true);
  assert.equal(wrapped.times.length,8);
  assert.ok(wrapped.times[0] > eight.start);
  assert.equal(uno.board.pin.D0.edges.length,watched);
});
reject('synthetic ring without pc emits no fake pc', () => {
  const line = new Ring(32, 0, 1);
  line.push(200, 0, NaN);
  line.push(1200, 1, 0xffffffff);
  const res = summary(line.trace(['D1'], 12000), { decode: 'uart', baud: 1000000 });
  assert.equal(res.trace?.pcs, undefined);
  assert.equal(res.signals.D1.pc, undefined);
  assert.ok(res.events.every(e => e.pc === undefined));
});
reject('ESP32-C6 refuses wrong-chip and corrupt boot images', () => {
  const bench = BENCHES['esp32-c6'];
  const c3 = file(BENCHES['esp32-c3'].demos[0].url);
  const files = Object.fromEntries(Object.entries(bench.engine).map(([name, url]) => [name, name === 'registers' ? JSON.parse(file(url)) : file(url)]));
  assert.throws(() => new Esp32(bench, readImage('esp32-c3-face.bin', c3, bench), files), /another chip/);
  const broken = Uint8Array.from(file(bench.demos[0].url));
  broken[0] = 0x00;
  assert.throws(() => new Esp32(bench, readImage('broken-c6.bin', broken, bench), files), /no boot loader/);
});
assert.ok(negatives>=72);
console.log('PASS', negatives, 'negative controls');
